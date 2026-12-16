'use strict';

/**
 * 巡检进度标记解析。
 *
 * env-ops 技能在推进每个步骤时会往会话消息里写一行机器可解析标记：
 *   [[OPS_PROGRESS]] stage=experience-match done=1 total=5 ts=2026-11-05T10:30:00+08:00 [[/OPS_PROGRESS]]
 *
 * 平台读会话消息（GET /api/ai/sessions/:cid/messages）时用这个模块把它抠出来，
 * 从而知道「走到哪了、最后更新在什么时候」。这是巡检看门狗判断假死、
 * 决定要不要向会话发「继续」的唯一依据。
 *
 * 纯函数，不依赖 DB / HTTP，便于单测。
 */

const MARKER_RE = /\[\[OPS_PROGRESS\]\]([\s\S]*?)\[\[\/OPS_PROGRESS\]\]/g;

// stage 白名单：技能约定之外的取值视为脏数据，不采信。
const VALID_STAGES = new Set([
    'init', 'all-check', 'experience-match', 'complex-verify',
    'unmatched-diagnose', 'report', 'done', 'failed',
]);

/** 把一段 key=value key=value 文本解析成对象。 */
function parseKv(body) {
    const out = {};
    const parts = String(body || '').trim().split(/\s+/);
    for (const seg of parts) {
        const i = seg.indexOf('=');
        if (i <= 0) continue;
        const k = seg.slice(0, i);
        const v = seg.slice(i + 1);
        if (k) out[k] = v;
    }
    return out;
}

/**
 * 从一条消息文本里解析出所有进度标记，返回数组（按出现顺序）。
 * @returns {Array<{stage, done, total, ts, tsMs}>}
 */
function parseProgressFromText(text) {
    const out = [];
    if (typeof text !== 'string' || !text) return out;
    // 每次解析前重置 lastIndex，避免全局正则跨调用残留
    MARKER_RE.lastIndex = 0;
    let m;
    while ((m = MARKER_RE.exec(text)) !== null) {
        const kv = parseKv(m[1]);
        if (!kv.stage || !VALID_STAGES.has(kv.stage)) continue;
        const done = Number.parseInt(kv.done, 10);
        const total = Number.parseInt(kv.total, 10);
        const tsMs = kv.ts ? Date.parse(kv.ts) : NaN;
        out.push({
            stage: kv.stage,
            done: Number.isFinite(done) ? done : null,
            total: Number.isFinite(total) ? total : null,
            ts: kv.ts || null,
            tsMs: Number.isNaN(tsMs) ? null : tsMs,
        });
    }
    return out;
}

/** 从 messages 里取一条消息的文本（兼容 {info,parts} 和 {content}/{text}）。 */
function messageTextOf(m) {
    if (!m || typeof m !== 'object') return '';
    if (Array.isArray(m.parts)) {
        return m.parts
            .filter(p => p && (!p.type || p.type === 'text'))
            .map(p => p.text || '')
            .filter(Boolean)
            .join('\n');
    }
    return m.content || m.text || '';
}

/** messages 可能是数组、{messages}/{data}、或数字键对象（与前端归一化一致）。 */
function normalizeMessages(data) {
    if (Array.isArray(data)) return data;
    if (!data || typeof data !== 'object') return [];
    if (Array.isArray(data.messages)) return data.messages;
    if (Array.isArray(data.data)) return data.data;
    return Object.keys(data).filter(k => /^\d+$/.test(k))
        .sort((a, b) => Number(a) - Number(b))
        .map(k => data[k])
        .filter(m => m && typeof m === 'object');
}

/**
 * 从整个会话消息里抽出「最新一条进度」。
 *
 * 取 ts 最大者；若某条没写 ts，则按其在消息流中越靠后越新来比较。
 *
 * @param {object|Array} messagesData  接口原始返回
 * @param {object} [opts]
 * @param {number} [opts.nowMs]  当前时间，用于算 staleSeconds
 * @returns {null|{stage,done,total,ts,tsMs,staleSeconds,found}}
 */
function latestProgress(messagesData, opts) {
    const nowMs = (opts && Number.isFinite(opts.nowMs)) ? opts.nowMs : Date.now();
    const msgs = normalizeMessages(messagesData);
    let best = null;
    let order = -1;
    msgs.forEach((m, idx) => {
        for (const p of parseProgressFromText(messageTextOf(m))) {
            // 有 ts 的比较 ts；没 ts 的用消息序号兜底
            const rankMs = p.tsMs != null ? p.tsMs : -Infinity;
            const better = !best
                || rankMs > best._rankMs
                || (rankMs === best._rankMs && idx > order);
            if (better) {
                best = Object.assign({}, p, { _rankMs: rankMs, _order: idx });
                order = idx;
            }
        }
    });
    if (!best) return null;
    const staleSeconds = best.tsMs != null
        ? Math.max(0, Math.round((nowMs - best.tsMs) / 1000))
        : null;
    return {
        stage: best.stage,
        done: best.done,
        total: best.total,
        ts: best.ts,
        tsMs: best.tsMs,
        staleSeconds,
        found: true,
    };
}

/**
 * 会话消息指纹：只反映「有没有新内容」，不依赖 AI 自述的任何时间。
 *
 * = 消息条数 + 最后一条消息文本的哈希。
 *   - 条数变了 → 有新消息；
 *   - 最后一条文本变了 → 正在输出的那条在增长（流式）。
 * 两者都没变 = 这一轮平台没观测到任何新活动。看门狗据此判断"动没动"。
 *
 * @returns {string} 指纹；无消息时返回固定串
 */
function fingerprint(messagesData) {
    const msgs = normalizeMessages(messagesData);
    const last = msgs.length ? messageTextOf(msgs[msgs.length - 1]) : '';
    let h = 5381;
    for (let i = 0; i < last.length; i++) {
        h = ((h * 33) ^ last.charCodeAt(i)) >>> 0;
    }
    return `${msgs.length}:${h.toString(36)}`;
}

module.exports = {
    parseProgressFromText,
    latestProgress,
    normalizeMessages,
    messageTextOf,
    fingerprint,
    VALID_STAGES,
};
