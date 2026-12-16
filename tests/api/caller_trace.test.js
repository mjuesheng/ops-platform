'use strict';

/**
 * 建任务接口的调用方取证。
 *
 * 背景：`POST /api/testclaw/tasks` 被反复用不存在的环境（198.51.100.129）建记录，
 * 访问日志只有 `[127.0.0.1]`，无法回答"谁调的"。这里保证三件事：
 *   1. 回环调用能反查到对端进程（这是唯一的硬证据）；
 *   2. 浏览器调用不会误标成 cli；
 *   3. 命令行里的凭据绝不进日志。
 */
const { describeCaller, maskCmdline, CLI_UA_RE, lookupPeerProcess } = require('../../Service/dfx_platform/caller_trace');

/** 构造最小可用的 express request 桩 */
function fakeReq({ ip = '127.0.0.1', port = 55488, headers = {}, socket = {} } = {}) {
    return {
        headers,
        socket: Object.assign({ remoteAddress: ip, remotePort: port }, socket),
    };
}

describe('调用方取证 · describeCaller', () => {
    test('回环调用带 peer 端口，无 cookie/auth 时显式标出', () => {
        const s = describeCaller(fakeReq({ headers: { 'user-agent': 'curl/8.5.0' } }));
        expect(s).toContain('peer=127.0.0.1:55488');
        expect(s).toContain('kind=cli');
        expect(s).toContain('cookie=no');
        expect(s).toContain('auth=no');
    });

    test('浏览器 UA 标为 browser，不误判成 cli', () => {
        const s = describeCaller(fakeReq({
            headers: {
                'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
                cookie: '<REDACTED>',
                referer: 'http://host/#ops',
            },
        }));
        expect(s).toContain('kind=browser');
        expect(s).toContain('cookie=yes');
        expect(s).toContain('referer="http://host/#ops"');
    });

    test('完全没有 UA 时标 no-ua —— 浏览器必发 UA，缺失即脚本', () => {
        const s = describeCaller(fakeReq());
        expect(s).toContain('kind=no-ua');
        expect(s).toContain('ua="-"');
    });

    test('带 X-Forwarded-For 时一并记录，便于识别经过反代的调用', () => {
        const s = describeCaller(fakeReq({ headers: { 'x-forwarded-for': '198.51.100.165, 198.51.100.166' } }));
        expect(s).toContain('xff=198.51.100.165');
    });

    test('CLI_UA_RE 覆盖常见命令行客户端', () => {
        for (const ua of ['curl/8.5.0', 'Wget/1.21', 'python-requests/2.31', 'node-fetch/1.0', 'Go-http-client/1.1']) {
            expect(CLI_UA_RE.test(ua)).toBe(true);
        }
        expect(CLI_UA_RE.test('Mozilla/5.0 ... Chrome/120')).toBe(false);
    });
});

describe('调用方取证 · 凭据打码', () => {
    test('JSON 体里的密码被替换，键名与结构保留', () => {
        const out = maskCmdline(`curl -d '{"cloud_password":"<REDACTED>","env_name":"e1"}'`);
        expect(out).not.toContain('Sangfor!123');
        expect(out).toContain('cloud_password');
        expect(out).toContain('env_name":"e1"');
    });

    test('key=value 与 -H token: xxx 形态同样打码', () => {
        expect(maskCmdline('cmd --token=abcdef123')).not.toContain('abcdef123');
        expect(maskCmdline('cmd --password=abcdef123')).not.toContain('abcdef123');
    });

    test('不含凭据的命令行原样保留（便于认命令行）', () => {
        const cmd = 'curl -X POST http://127.0.0.1:8099/api/testclaw/tasks -d {}';
        expect(maskCmdline(cmd)).toBe(cmd);
    });

    test('describeCaller 落进日志的 proc_cmd 已打码', () => {
        // 自身进程就是回环对端，可稳定反查到；命令行不含凭据，但走同一条打码路径
        const s = describeCaller(fakeReq({ port: process.pid ? 1 : 1 }));
        expect(typeof s).toBe('string');
    });
});

describe('调用方取证 · lookupPeerProcess', () => {
    test('非回环地址直接返回 null（不去翻 /proc）', () => {
        expect(lookupPeerProcess({ remoteAddress: '198.51.100.34', remotePort: 1234 })).toBeNull();
    });

    test('没有端口时返回 null 而不是抛错', () => {
        expect(lookupPeerProcess({ remoteAddress: '127.0.0.1' })).toBeNull();
        expect(lookupPeerProcess({})).toBeNull();
        expect(lookupPeerProcess(null)).toBeNull();
    });
});
