import { linkSync } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
const PROGRESS_INTERVAL_MS = 500;
const MIN_SEGMENT_BYTES = 4 * 1024 * 1024;
const identityHeaders = { 'Accept-Encoding': 'identity' };
export function partialDownloadPath(dir, id) {
    return join(dir, `.ops-download-${id}.part`);
}
function contentLength(response) {
    const raw = response.headers.get('content-length');
    if (!raw || !/^\d+$/.test(raw))
        return null;
    const length = Number(raw);
    return Number.isSafeInteger(length) ? length : null;
}
function isIdentity(response) {
    const encoding = response.headers.get('content-encoding');
    return encoding === null || encoding.toLowerCase() === 'identity';
}
function contentRange(response) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('content-range') ?? '');
    if (!match)
        return null;
    const start = Number(match[1]);
    const end = Number(match[2]);
    const total = Number(match[3]);
    if (![start, end, total].every(Number.isSafeInteger) || start > end || end >= total)
        return null;
    return { start, end, total };
}
function strongEtag(response) {
    const value = response.headers.get('etag');
    return value?.startsWith('"') ? value : null;
}
async function probeRemote(url, fetchImpl, signal) {
    try {
        const head = await fetchImpl(url, { method: 'HEAD', headers: identityHeaders, signal, redirect: 'follow' });
        await head.body?.cancel().catch(() => undefined);
        const length = contentLength(head);
        if (head.ok && isIdentity(head) && length !== null) {
            return {
                total: length,
                ranges: head.headers.get('accept-ranges')?.trim().toLowerCase() === 'bytes',
                etag: strongEtag(head),
            };
        }
    }
    catch {
        signal.throwIfAborted();
    }
    const probe = await fetchImpl(url, {
        headers: { ...identityHeaders, Range: 'bytes=0-0' }, signal, redirect: 'follow',
    });
    await probe.body?.cancel().catch(() => undefined);
    const range = contentRange(probe);
    if (probe.status === 206 && isIdentity(probe) && range?.start === 0 && range.end === 0) {
        return { total: range.total, ranges: true, etag: strongEtag(probe) };
    }
    if (probe.status === 416 && probe.headers.get('content-range') === 'bytes */0') {
        return { total: 0, ranges: false, etag: null };
    }
    if (!probe.ok)
        throw new Error(`下载失败：HTTP ${probe.status}`);
    return { total: probe.status === 200 && isIdentity(probe) ? contentLength(probe) : null, ranges: false, etag: strongEtag(probe) };
}
function splitChunks(total, segments) {
    const size = Math.ceil(total / segments);
    const chunks = [];
    for (let start = 0; start < total; start += size) {
        chunks.push({ start, end: Math.min(start + size, total) - 1 });
    }
    return chunks;
}
export async function downloadToFile({ url, destDir, destName, partialId = randomUUID(), segments = 4, signal, fetchImpl = fetch, onProgress, publish, }) {
    if (!Number.isInteger(segments) || segments < 1 || segments > 16) {
        throw new Error('下载分片数必须在 1 至 16 之间');
    }
    const workers = new AbortController();
    const requestSignal = signal ? AbortSignal.any([signal, workers.signal]) : workers.signal;
    await mkdir(destDir, { recursive: true });
    const destPath = join(destDir, destName);
    const partialPath = partialDownloadPath(destDir, partialId);
    const probe = await probeRemote(url, fetchImpl, requestSignal);
    const chunks = probe.ranges && probe.total !== null && segments > 1 && probe.total >= MIN_SEGMENT_BYTES
        ? splitChunks(probe.total, segments)
        : [null];
    let totalBytes = probe.total;
    let bytesDone = 0;
    let lastReported = 0;
    const report = () => {
        lastReported = Date.now();
        onProgress?.({ bytesDone, totalBytes });
    };
    const handle = await open(partialPath, 'wx');
    try {
        const pull = async (range) => {
            const headers = { ...identityHeaders };
            if (range)
                headers.Range = `bytes=${range.start}-${range.end}`;
            if (probe.etag)
                headers['If-Match'] = probe.etag;
            const response = await fetchImpl(url, { headers, signal: requestSignal, redirect: 'follow' });
            const expected = range ? range.end - range.start + 1 : totalBytes;
            const receivedRange = range ? contentRange(response) : null;
            const etag = strongEtag(response);
            if (!response.body || !isIdentity(response) || (probe.etag && etag && etag !== probe.etag) ||
                (range
                    ? response.status !== 206 || receivedRange?.start !== range.start || receivedRange?.end !== range.end ||
                        receivedRange?.total !== totalBytes
                    : response.status !== 200)) {
                await response.body?.cancel().catch(() => undefined);
                throw new Error(range ? `下载分片响应无效：HTTP ${response.status}` : `下载响应无效：HTTP ${response.status}`);
            }
            const length = contentLength(response);
            if (length !== null && expected !== null && length !== expected) {
                await response.body.cancel().catch(() => undefined);
                throw new Error('下载响应长度与预期不一致');
            }
            if (!range && totalBytes === null)
                totalBytes = length;
            const limit = expected ?? length;
            const reader = response.body.getReader();
            let received = 0;
            try {
                for (;;) {
                    requestSignal.throwIfAborted();
                    const { done, value } = await reader.read();
                    if (done)
                        break;
                    if (limit !== null && received + value.length > limit)
                        throw new Error('下载内容超过预期长度');
                    let offset = 0;
                    while (offset < value.length) {
                        const { bytesWritten } = await handle.write(value, offset, value.length - offset, (range?.start ?? 0) + received);
                        if (bytesWritten === 0)
                            throw new Error('下载文件写入不完整');
                        offset += bytesWritten;
                        received += bytesWritten;
                        bytesDone += bytesWritten;
                    }
                    if (Date.now() - lastReported >= PROGRESS_INTERVAL_MS)
                        report();
                }
                if (limit !== null && received !== limit)
                    throw new Error('下载内容短于预期长度');
            }
            finally {
                await reader.cancel().catch(() => undefined);
                reader.releaseLock();
            }
        };
        let firstError;
        await Promise.all(chunks.map(async (range) => {
            try {
                await pull(range);
            }
            catch (cause) {
                firstError ??= { cause };
                workers.abort();
            }
        }));
        if (firstError)
            throw firstError.cause;
        await handle.close();
        requestSignal.throwIfAborted();
        report();
        requestSignal.throwIfAborted();
        const commitFile = () => linkSync(partialPath, destPath);
        if (publish)
            publish(commitFile, { bytesDone, totalBytes });
        else
            commitFile();
        return destPath;
    }
    finally {
        await handle.close().catch(() => undefined);
        await rm(partialPath, { force: true }).catch(() => undefined);
    }
}
