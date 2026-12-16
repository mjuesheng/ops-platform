'use strict';

/**
 * 大报告推送超 50MB 时，body-parser 抛 entity.too.large。
 * 之前统一包成 500，AI 推送脚本会当成服务端故障连续重试；应返回 413。
 */
const fs = require('fs');
const path = require('path');

const SERVER_SRC = fs.readFileSync(
    path.join(__dirname, '../../Service/api_server/server.js'), 'utf8');

describe('请求体超限', () => {
    test('entity.too.large 返回 413，不再伪装成 500', () => {
        expect(SERVER_SRC).toContain("err.type === 'entity.too.large'");
        expect(SERVER_SRC).toContain('res.status(413)');
        expect(SERVER_SRC).toContain("req.headers['content-length']");
        expect(SERVER_SRC).toContain('req.socket && req.socket.remoteAddress');
    });
});
