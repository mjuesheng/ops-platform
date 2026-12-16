'use strict';

/**
 * GitLab 响应按块拼接时，多字节汉字跨块会被解成 U+FFFD（页面乱码）。
 * 这里用一个故意在汉字中间切块的本地 HTTP 服务验证 makeRequest 的修复。
 */
const http = require('http');
const { makeRequest } = require('../../Service/export_service/gitlab');

function startChunkedServer(payload, splitAt) {
    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            const buf = Buffer.from(payload, 'utf8');
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.write(buf.subarray(0, splitAt));
            // 稍微间隔，确保两个块是分开到达的 data 事件
            setTimeout(() => {
                res.end(buf.subarray(splitAt));
            }, 10);
        });
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}

describe('GitLab 响应 UTF-8 分块', () => {
    test('汉字跨块时不再变成 U+FFFD', async () => {
        const payload = JSON.stringify({
            iid: 1,
            author: { username: '49275', name: '梁锦荣49275' },
            title: '存储删除失败',
            description: '删除NOF存储偶尔失败，报错删除存储设备失败，请稍后重试！',
        });
        const buf = Buffer.from(payload, 'utf8');
        // 切在「锦」的 UTF-8 字节中间
        const splitAt = buf.indexOf(Buffer.from('锦')) + 1;
        const server = await startChunkedServer(payload, splitAt);
        try {
            const { port } = server.address();
            const result = await makeRequest(`http://127.0.0.1:${port}/api/v4/x`, { method: 'GET' });
            expect(result.statusCode).toBe(200);
            expect(result.data.author.name).toBe('梁锦荣49275');
            expect(JSON.stringify(result.data)).not.toContain('\uFFFD');
        } finally {
            await new Promise(r => server.close(r));
        }
    });
});
