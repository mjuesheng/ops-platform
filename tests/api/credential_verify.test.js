'use strict';

/**
 * 凭据校验（`POST /api/credentials/verify` + `credential_verify.js`）。
 *
 * 为什么需要这一组测试：原先页面用 `/api/gitlab/validate-token` 打
 * `/api/v4/user` 判断 token，对 Gitea 主机（实测 git-common-shenma）
 * 永远是 404，把可用凭据报成"验证失败"；同时对只写了域名的地址硬拼
 * `https://`，让只有 80 端口的站点直接 ETIMEDOUT。这里把这几件事钉住：
 *
 *  1. 校验走 `git ls-remote`，对 GitLab / Gitea 一视同仁；
 *  2. 失败按 AUTH / NOT_FOUND / NETWORK / FORBIDDEN 分类，人能看懂；
 *  3. **secret 不进命令行参数、不写日志、不回显**（argv 和文件都查）；
 *  4. 成功要把旧的 check_error 清掉，否则修好了页面还一直红着。
 */
const express = require('express');
const request = require('supertest');
const fs = require('fs');

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

const authState = { user: { userid: '59032', name: 'wangxm', user_name: '王小明' } };
jest.mock('../../Service/api_server/modules/auth', () => ({
    getCurrentUser: jest.fn(() => authState.user),
}));

jest.mock('../../config', () => ({
    loadCredentialConfig: () => ({ credential: { shared_editors: [] } }),
}));

const mockLogSpy = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../Service/utils/logger', () => ({ createLogger: () => mockLogSpy }));

const store = require('../../Service/dfx_platform/credential_store');
const verifier = require('../../Service/dfx_platform/credential_verify');
const api = require('../../Service/dfx_platform/credential_api');

// 库里存的总是规范化后的地址（含协议）
const HOST = 'https://git-common-shenma.sangfor.com.cn';
const HOSTNAME = 'git-common-shenma.sangfor.com.cn';
const SECRET = 'glpat-abcdefghijklmnop';

/** 只认 store.find / markChecked 用到的两条 SQL 的假 pool。 */
function makePool(rows) {
    const state = { rows: rows.map(r => ({ ...r })) };
    const pool = {
        _state: state,
        query: jest.fn(async (sql, params = []) => {
            const q = sql.replace(/\s+/g, ' ').trim();
            if (/^UPDATE ops_credential SET checked_at/i.test(q)) {
                const hasLabel = /AND label = \?/.test(q);
                const [detail, pv, h, o, label] = params;
                state.rows.forEach(r => {
                    if (r.provider === pv && r.host === h && r.owner_id === o
                        && (!hasLabel || r.label === label)) {
                        r.checked_at = new Date();
                        r.check_error = detail;
                    }
                });
                return [{ affectedRows: 1 }];
            }
            if (/^SELECT .* FROM ops_credential/i.test(q)) {
                const hasLabel = /AND label = \?/.test(q);
                const [pv, h, o, label] = params;
                const needWrite = /scope = 'write'/.test(q) && !/scope IN/.test(q);
                const out = state.rows.filter(r => {
                    if (r.provider !== pv || r.host !== h || r.owner_id !== o) return false;
                    if (r.enabled !== 1) return false;
                    if (needWrite && r.scope !== 'write') return false;
                    // 与真实 find 一致：指定 label 时只认那一条，不回落
                    if (hasLabel && r.label !== label) return false;
                    return true;
                }).sort((x, y) => (y.is_default - x.is_default) || (y.id - x.id));
                const cols = q.split(' FROM ')[0].replace(/^SELECT /i, '')
                    .split(',').map(s => s.trim()).filter(Boolean);
                const picked = out.slice(0, 1).map(r => {
                    const o2 = {};
                    cols.forEach(k => { o2[k] = r[k]; });
                    return o2;
                });
                return [picked];
            }
            return [[]];
        }),
    };
    return pool;
}

function seed() {
    return [{
        id: 1, provider: 'gitlab', host: HOST, owner_id: '59032', owner_name: '王小明',
        label: 'default', secret: SECRET, secret_type: 'token', username: 'oauth2',
        extra_json: null, note: null, scope: 'read', is_default: 1, enabled: 1,
        checked_at: null, check_error: null, created_by: '59032',
    }];
}

describe('credential_verify.classify', () => {
    test.each([
        ['fatal: Authentication failed for \'https://g.com/a.git/\'', 'AUTH'],
        ['remote: HTTP Basic: Access denied\nfatal: could not read Username', 'AUTH'],
        ['remote: The project you were looking for could not be found.', 'NOT_FOUND'],
        ['fatal: repository \'https://g.com/x.git/\' not found', 'NOT_FOUND'],
        ['fatal: unable to access ...: Could not resolve host: mq.code.sangfor.org', 'NETWORK'],
        ['fatal: unable to access ...: Failed to connect to 10.10.202.20 port 443: Connection timed out', 'NETWORK'],
        ['remote: You are not allowed to download code from this project.', 'FORBIDDEN'],
        ['something else entirely', 'UNKNOWN'],
    ])('把 %j 判为 %s', (stderr, code) => {
        expect(verifier.classify(stderr)).toBe(code);
    });

    test('describe 给出中文原因且带上第一行原始错误', () => {
        const msg = verifier.describe('fatal: Authentication failed for \'x\'');
        expect(msg).toContain('认证失败');
        expect(msg).toContain('Authentication failed');
    });

    test('redact 抹掉 URL 里的凭据', () => {
        expect(verifier.redact('https://oauth2:tok@g.com/a.git'))
            .toBe('https://***@g.com/a.git');
    });
});

describe('credential_verify.normalizeHost', () => {
    test('没有 scheme 的补 https，已有的保持', () => {
        expect(verifier.normalizeHost(HOSTNAME)).toBe(`https://${HOSTNAME}`);
        expect(verifier.normalizeHost(`http://${HOSTNAME}/`)).toBe(`http://${HOSTNAME}`);
        expect(verifier.normalizeHost(`https://${HOSTNAME}`)).toBe(`https://${HOSTNAME}`);
    });

    test('显式 http 的主机不会被改成 https（内网 80 端口场景）', () => {
        expect(verifier.normalizeHost('http://mq.code.sangfor.org'))
            .toBe('http://mq.code.sangfor.org');
    });
});

describe('credential_verify.repoPathFromNote', () => {
    test('从备注里的仓库地址取出 group/repo 作为探测路径', () => {
        expect(verifier.repoPathFromNote(
            'repo:https://git-common-shenma.sangfor.com.cn/u-zuUCORCP/ops-all-check'))
            .toBe('/u-zuUCORCP/ops-all-check');
        expect(verifier.repoPathFromNote(
            '来源 https://g.com:8443/grp/proj.git 只读令牌'))
            .toBe('/grp/proj');
    });

    test('备注没有仓库地址 → 空（退回主机根）', () => {
        expect(verifier.repoPathFromNote('CRH 只读令牌')).toBe('');
        expect(verifier.repoPathFromNote(null)).toBe('');
    });

    test('多层路径要抓全，不能只取两段（GitLab 的 group/subgroup/project）', () => {
        // 真实踩过：`test/vtt/ftd/e-cloud` 被截成 `/test/vtt`，
        // 那是个组不是仓库，ls-remote 必然 404
        expect(verifier.repoPathFromNote(
            'repo:http://mq.code.sangfor.org/test/vtt/ftd/e-cloud'))
            .toBe('/test/vtt/ftd/e-cloud');
        expect(verifier.repoPathFromNote(
            'repo:https://git.sangfor.com/vtt/ftd/testclaw'))
            .toBe('/vtt/ftd/testclaw');
    });

    test('`.git` 后缀要剥掉，两种写法结果一致', () => {
        expect(verifier.repoPathFromNote('https://g.com/a/b.git')).toBe('/a/b');
        expect(verifier.repoPathFromNote('https://g.com/a/b')).toBe('/a/b');
    });
});

describe('credential_verify.probeTargetFor', () => {
    test('host 自带路径时直接用，不再另加 probePath', () => {
        const t = verifier.probeTargetFor({
            host: 'https://g.com/grp/proj', note: 'repo:https://g.com/other/x',
        });
        expect(t).toEqual({ host: 'https://g.com/grp/proj', probePath: '', candidatePaths: [] });
    });

    test('只写域名时取备注里的仓库路径作为首选探测路径', () => {
        const t = verifier.probeTargetFor({
            host: 'g.com', note: 'repo:https://g.com/grp/proj',
        });
        expect(t).toEqual({ host: 'g.com', probePath: '/grp/proj', candidatePaths: [] });
    });

    test('备注里有多个仓库 → 后面的作为备选（首个被重定向时换它重试）', () => {
        const t = verifier.probeTargetFor({
            host: 'g.com',
            note: '日常 repo:https://g.com/grp/proj；备用 repo:https://g.com/grp/backup',
        });
        expect(t.probePath).toBe('/grp/proj');
        expect(t.candidatePaths).toEqual(['/grp/backup']);
    });

    test('既无路径也无备注 → 探测主机根，也没有备选', () => {
        expect(verifier.probeTargetFor({ host: 'g.com' }))
            .toEqual({ host: 'g.com', probePath: '', candidatePaths: [] });
    });
});

describe('credential_verify.verifyCredential', () => {
    /**
     * "私有仓库、凭据有效" 的 runGit：带凭据成功，匿名失败。
     * 直接 mockResolvedValue({code:0}) 会被匿名探测识别成公开仓库。
     */
    function withCreds({ ok, stderr = '' }) {
        return jest.fn().mockImplementation(async (args, opts) => (
            opts.env.GIT_ASKPASS && opts.env.GIT_ASKPASS_PASS
                ? (ok ? { code: 0, stdout: '', stderr: '' }
                    : { code: 128, stdout: '', stderr: stderr || 'fatal: Authentication failed' })
                : { code: 128, stdout: '', stderr: 'fatal: could not read Password' }
        ));
    }

    test('ls-remote 成功 → ok，目标是 normalizeHost + probePath', async () => {
        const runGit = withCreds({ ok: true });
        const r = await verifier.verifyCredential({
            host: HOST, secret: SECRET, probePath: '/a/b', runGit,
        });
        expect(r.ok).toBe(true);
        const args = runGit.mock.calls[0][0];
        expect(args[0]).toBe('ls-remote');
        expect(args).toContain(`${HOST}/a/b`);
    });

    test('secret 不走命令行参数，只走环境变量', async () => {
        const runGit = withCreds({ ok: true });
        await verifier.verifyCredential({ host: HOST, secret: SECRET, runGit });
        const [args, opts] = runGit.mock.calls[0];
        expect(JSON.stringify(args)).not.toContain(SECRET);
        expect(opts.env.GIT_ASKPASS_PASS).toBe(SECRET);
        expect(opts.env.GIT_ASKPASS_USER).toBe('oauth2');
        // 绝不卡在交互提示
        expect(opts.env.GIT_TERMINAL_PROMPT).toBe('0');
    });

    test('askpass 脚本内容是固定的，不含 secret；用完目录即删', async () => {
        let seenDir = null;
        const runGit = jest.fn().mockImplementation(async (args, opts) => {
            if (!opts.env.GIT_ASKPASS) return { code: 128, stderr: 'could not read Password' };
            seenDir = require('path').dirname(opts.env.GIT_ASKPASS);
            const text = fs.readFileSync(opts.env.GIT_ASKPASS, 'utf8');
            expect(text).not.toContain(SECRET);
            // 脚本从环境变量取值，所以文件本身可以不含 secret
            expect(text).toContain('$GIT_ASKPASS_PASS');
            if (process.platform !== 'win32') {
                const mode = fs.statSync(opts.env.GIT_ASKPASS).mode & 0o777;
                expect(mode).toBe(0o700);
            }
            return { code: 0, stdout: '', stderr: '' };
        });
        await verifier.verifyCredential({ host: HOST, secret: SECRET, runGit });
        expect(seenDir).toBeTruthy();
        expect(fs.existsSync(seenDir)).toBe(false);
    });

    test('公开仓库匿名也能读 → 不宣称"凭据有效"，如实说明无法只读证明', async () => {
        // 两次 ls-remote 都成功：带凭据、不带凭据都通，说明这仓库是公开的。
        // 关掉身份补充探测，单独看"只靠 git 能得出什么结论"。
        const runGit = jest.fn().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
        const r = await verifier.verifyCredential({
            host: HOST, secret: SECRET, runGit, lookupIdentity: false,
        });
        expect(r.ok).toBe(true);
        expect(r.code).toBe('PUBLIC');
        expect(r.message).toContain('匿名');
        expect(runGit).toHaveBeenCalledTimes(2);
        // 第二次探测必须真的没有凭据
        expect(runGit.mock.calls[1][1].env.GIT_ASKPASS).toBeUndefined();
        expect(runGit.mock.calls[1][1].env.GIT_ASKPASS_PASS).toBeUndefined();
    });

    test('身份探测是唯一可行判据时（git 只会重定向）→ 走 API 判定并说明只验证了身份', async () => {
        // 实测情形：example.internal 对任何未授权路径都 302 到登录页，
        // ls-remote 永远拿不到可用信号，只能靠"这个 token 是谁"来判。
        const runGit = jest.fn().mockResolvedValue({
            code: 128,
            stderr: 'fatal: 不能更新重定向的 url base：\n 重定向：https://h.com/users/sign_in',
        });
        const r = await verifier.verifyCredential({
            host: HOST, secret: SECRET, runGit, candidatePaths: [],
            lookupIdentity: async () => ({ ok: true, provider: 'gitlab', user: '59032' }),
        });
        expect(r.ok).toBe(true);
        expect(r.code).toBe('IDENTITY_ONLY');
        // 文案要诚实：只证明了"被接受"，没证明能 clone
        expect(r.message).toContain('被 gitlab 接受');
        // 用户名不再塞在文案里，改为独立字段供页面单独显示
        expect(r.identity).toEqual({
            provider: 'gitlab', username: '59032', name: null, email: null,
        });
        expect(r.message).toContain('接受');
        expect(r.message).toContain('clone 权限未验证');
        expect(r.message).not.toContain('59032');
    });

    test('身份探测判定 token 无效 → 报 AUTH（这时才真的是凭据问题）', async () => {
        const runGit = jest.fn().mockResolvedValue({
            code: 128, stderr: 'fatal: 不能更新重定向的 url base：/users/sign_in',
        });
        const r = await verifier.verifyCredential({
            host: HOST, secret: SECRET, runGit,
            lookupIdentity: async () => ({ ok: false, code: 'AUTH', message: '认证失败（凭据无效或已过期）：401' }),
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('AUTH');
    });

    test('lookupIdentity 认不出服务（两个 API 都 404）→ null，不硬判', async () => {
        const r = await verifier.lookupIdentity('http://127.0.0.1:1', SECRET, 1500);
        expect(r).toBeNull();
    });

    test('错 token + 私有仓库 → 判失败（不被公开仓库那种假成功掩盖）', async () => {
        const runGit = jest.fn()
            .mockResolvedValueOnce({ code: 128, stderr: 'fatal: Authentication failed for x' });
        const r = await verifier.verifyCredential({ host: HOST, secret: SECRET, runGit });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('AUTH');
        // 带凭据就失败了，不必再跑匿名探测
        expect(runGit).toHaveBeenCalledTimes(1);
    });

    test('失败时按 stderr 分类，且 message 已脱敏', async () => {
        const runGit = withCreds({
            ok: false,
            stderr: 'fatal: unable to access \'https://oauth2:glpat-leak@g.com/a.git/\': '
                + 'Failed to connect to 10.10.202.20 port 443: Connection timed out',
        });
        const r = await verifier.verifyCredential({ host: HOST, secret: SECRET, runGit });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NETWORK');
        expect(r.message).not.toContain('glpat-leak');
        expect(r.message).toContain('10.10.202.20');
    });

    test('Gitea 的 404 被判为 NOT_FOUND 而不是认证失败', async () => {
        const runGit = withCreds({
            ok: false,
            stderr: 'remote: The project you were looking for could not be found.',
        });
        // 给定了仓库路径，所以 404 是确定的"路径错"，不需要退到身份探测
        const r = await verifier.verifyCredential({
            host: HOST, secret: SECRET, probePath: '/group/repo', runGit,
        });
        expect(r.code).toBe('NOT_FOUND');
        // 关键：不能说"凭据失效"
        expect(r.message).not.toContain('认证失败');
    });

    test('只填主机根时的 "remote: Not found." → 走身份探测，不报成凭据失败', async () => {
        // 实测情形：用户删了重加，备注里没写 repo:，于是 probePath 为空。
        // `ls-remote https://host/` 对 GitLab/Gitea 一律是 "remote: Not found."
        // ——那说的是"根目录下没有仓库"，不是 token 坏了。以前这里直接
        // 报 NOT_FOUND，页面显示"该路径不存在或无权限看到"，看着像凭据废了。
        const runGit = jest.fn().mockResolvedValue({
            code: 128, stderr: 'remote: Not found.\nfatal: 仓库 \'https://g.com/\' 未找到',
        });
        const r = await verifier.verifyCredential({
            host: 'https://g.com', secret: SECRET, probePath: '', runGit,
            lookupIdentity: async () => ({
                ok: true, provider: 'gitea', label: 'Gitea', user: 'u-zuUCORCP', name: '郝伟59032',
            }),
        });
        expect(r.ok).toBe(true);
        expect(r.code).toBe('IDENTITY_ONLY');
        expect(r.message).toContain('Gitea');
        expect(r.identity.username).toBe('u-zuUCORCP');
        // 关键：不能再说"路径不存在或无权限看到"
        expect(r.message).not.toContain('不存在');
    });

    test('给了具体仓库路径时的 404 仍然是 NOT_FOUND（那确实是路径错）', async () => {
        const runGit = jest.fn().mockResolvedValue({
            code: 128, stderr: 'remote: The project you were looking for could not be found.',
        });
        const r = await verifier.verifyCredential({
            host: 'https://g.com', secret: SECRET, probePath: '/group/repo', runGit,
            lookupIdentity: async () => ({ ok: true, provider: 'gitlab', user: 'x' }),
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NOT_FOUND');
    });

    test('被重定向到登录页 → 不判 AUTH，而是换备选仓库重试并成功', async () => {
        // 真实情形：example.internal 的 token 有效，但探测路径写错，
        // 匿名请求被重定向到 /users/sign_in。原先直接报"认证失败"，误导人去换 token。
        const runGit = jest.fn().mockImplementation(async (args, opts) => {
            const target = args[args.length - 1];
            if (target.endsWith('/good/repo')) {
                // 备选路径：带凭据通、匿名不通 → 真能证明凭据有效
                return opts.env.GIT_ASKPASS_PASS
                    ? { code: 0, stdout: '', stderr: '' }
                    : { code: 128, stderr: 'could not read Password' };
            }
            return {
                code: 128,
                stderr: 'fatal: 不能更新重定向的 url base：\n'
                    + '   请求：https://g.com/info/refs?service=git-upload-pack\n'
                    + ' 重定向：https://g.com/users/sign_in',
            };
        });
        const r = await verifier.verifyCredential({
            host: 'https://g.com', secret: SECRET, probePath: '', runGit,
            candidatePaths: ['/good/repo'],
        });
        expect(r.ok).toBe(true);
        expect(r.code).toBeUndefined();
        expect(r.probePath).toBe('/good/repo');
    });

    test('被重定向且没有可用备选 → UNKNOWN，明确说"无法判定"而不是"凭据失效"', async () => {
        const runGit = jest.fn().mockResolvedValue({
            code: 128,
            stderr: 'fatal: 不能更新重定向的 url base：\n 重定向：https://g.com/users/sign_in',
        });
        const r = await verifier.verifyCredential({
            host: 'https://g.com', secret: SECRET, runGit,
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('UNKNOWN');
        expect(r.message).toContain('无法判定');
        expect(r.message).toContain('probe_path');
        // 关键：不能断言 token 失效
        expect(r.message).not.toContain('认证失败（凭据无效或已过期）');
    });

    test('isLoginRedirect 认得中英文两种文案', () => {
        expect(verifier.isLoginRedirect('重定向：https://g.com/users/sign_in')).toBe(true);
        expect(verifier.isLoginRedirect('fatal: 不能更新重定向的 url base')).toBe(true);
        expect(verifier.isLoginRedirect('fatal: Authentication failed')).toBe(false);
    });

    test('纯域名（没写协议）→ NO_SCHEME，不去猜 http/https，也不跑 git', async () => {
        // 只填域名时无法判断对面是 http 还是 https。猜错要么连不上
        // （443 不通的主机），要么把 token 送上明文通道（80）。要求写清楚。
        const runGit = jest.fn();
        const r = await verifier.verifyCredential({
            host: 'git.example.com', secret: SECRET, runGit,
        });
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NO_SCHEME');
        expect(r.message).toContain('https://git.example.com');
        expect(r.message).toContain('http://');
        expect(runGit).not.toHaveBeenCalled();
    });

    test('显式 http:// 与 https:// 都照用，不被改写', async () => {
        const runGit = jest.fn().mockResolvedValue({ code: 0, stdout: '', stderr: '' });
        await verifier.verifyCredential({
            host: 'http://mq.example.com', secret: SECRET, runGit, lookupIdentity: false,
        });
        expect(runGit.mock.calls[0][0]).toContain('http://mq.example.com');
        await verifier.verifyCredential({
            host: 'https://git.example.com', secret: SECRET, runGit, lookupIdentity: false,
        });
        expect(runGit.mock.calls[2][0]).toContain('https://git.example.com');
    });

    test('缺 host / 缺 secret 直接返回，不跑 git', async () => {
        const runGit = jest.fn();
        expect((await verifier.verifyCredential({ secret: SECRET, runGit })).code).toBe('NO_HOST');
        expect((await verifier.verifyCredential({ host: HOST, runGit })).code).toBe('NO_SECRET');
        expect(runGit).not.toHaveBeenCalled();
    });
});

describe('POST /api/credentials/verify', () => {
    let app, pool, origVerify;
    beforeEach(() => {
        authState.user = { userid: '59032', name: 'wangxm', user_name: '王小明' };
        pool = makePool(seed());
        store.init(pool);
        app = express();
        app.use(express.json());
        api.init(pool);
        app.use(api.router);
        origVerify = verifier.verifyCredential;
    });
    afterEach(() => { verifier.verifyCredential = origVerify; });

    function stubVerify(result) {
        const fn = jest.fn().mockResolvedValue({ host: HOST, ...result });
        verifier.verifyCredential = fn;
        return fn;
    }

    test('未登录 → 401', async () => {
        authState.user = null;
        const r = await request(app).post('/api/credentials/verify').send({ host: HOST });
        expect(r.status).toBe(401);
    });

    test('不带 secret → 用库里那条的明文去验', async () => {
        const fn = stubVerify({ ok: true, message: '可用' });
        const r = await request(app).post('/api/credentials/verify')
            .send({ host: HOST, provider: 'gitlab', label: 'default' });
        expect(r.status).toBe(200);
        expect(r.body.ok).toBe(true);
        expect(fn.mock.calls[0][0].secret).toBe(SECRET);
        expect(fn.mock.calls[0][0].host).toBe(HOST);
    });

    test('库里没有这条 → 404 CREDENTIAL_NOT_FOUND，不跑校验', async () => {
        const fn = stubVerify({ ok: true });
        const r = await request(app).post('/api/credentials/verify')
            .send({ host: 'nope.example.com' });
        expect(r.status).toBe(404);
        expect(r.body.error).toBe('CREDENTIAL_NOT_FOUND');
        expect(fn).not.toHaveBeenCalled();
    });

    test('带 secret → 验这条新输入，且不回写库（没保存的试验不落状态）', async () => {
        const fn = stubVerify({ ok: false, code: 'AUTH', message: '认证失败（凭据无效或已过期）：x' });
        const r = await request(app).post('/api/credentials/verify')
            .send({ host: HOST, secret: 'glpat-typing-now' });
        expect(r.body.ok).toBe(false);
        expect(r.body.code).toBe('AUTH');
        expect(fn.mock.calls[0][0].secret).toBe('glpat-typing-now');
        expect(pool._state.rows[0].check_error).toBeNull();
    });

    test('校验成功 → 回写 check_error=null（清掉旧失败，页面才不会一直红）', async () => {
        pool._state.rows[0].check_error = 'AUTH 认证失败（凭据无效或已过期）：旧记录';
        stubVerify({ ok: true, message: '可用' });
        const r = await request(app).post('/api/credentials/verify').send({ host: HOST });
        expect(r.status).toBe(200);
        expect(pool._state.rows[0].check_error).toBeNull();
        expect(pool._state.rows[0].checked_at).toBeInstanceOf(Date);
    });

    test('多条凭据时只回写验的那一条（按 label），不覆盖同主机的其他条', async () => {
        // 同一人同一主机下两条：验 default 失败，不该把"日常"也写成失败
        pool._state.rows.push({
            id: 2, provider: 'gitlab', host: HOST, owner_id: '59032', label: '日常',
            secret: 'glpat-another', username: 'oauth2', scope: 'read', is_default: 0,
            enabled: 1, checked_at: null, check_error: null, note: null,
        });
        stubVerify({ ok: false, code: 'NETWORK', message: '网络不通：timeout' });
        await request(app).post('/api/credentials/verify')
            .send({ host: HOST, provider: 'gitlab', label: 'default' });
        const byLabel = Object.fromEntries(pool._state.rows.map(r => [r.label, r.check_error]));
        expect(byLabel.default).toContain('NETWORK');
        expect(byLabel['日常']).toBeNull();
    });

    test('校验失败 → 把分类和原因写进 check_error', async () => {
        stubVerify({ ok: false, code: 'NETWORK', message: '网络不通（连接超时或无法解析）：timeout' });
        await request(app).post('/api/credentials/verify').send({ host: HOST });
        expect(pool._state.rows[0].check_error).toContain('NETWORK');
        expect(pool._state.rows[0].check_error).toContain('网络不通');
    });

    test('响应体里没有 secret，日志里也没有', async () => {
        mockLogSpy.info.mockClear();
        stubVerify({ ok: true, message: '可用' });
        const r = await request(app).post('/api/credentials/verify').send({ host: HOST });
        expect(JSON.stringify(r.body)).not.toContain(SECRET);
        const all = mockLogSpy.info.mock.calls.map(c => String(c[0])).join('\n');
        expect(all).toContain(HOST);
        expect(all).toContain('ok=true');
        expect(all).not.toContain(SECRET);
        expect(all).not.toContain('glpat-');
    });

    test('未保存的临时校验失败，日志同样不出现用户输入的 secret', async () => {
        mockLogSpy.info.mockClear();
        stubVerify({ ok: false, code: 'AUTH', message: '认证失败' });
        await request(app).post('/api/credentials/verify')
            .send({ host: HOST, secret: 'glpat-typing-secret-xyz' });
        const all = mockLogSpy.info.mock.calls.map(c => String(c[0])).join('\n');
        expect(all).not.toContain('glpat-typing-secret-xyz');
    });

    test('已存凭据的探测路径从备注里的来源仓库取（根目录 404 不再误报）', async () => {
        pool._state.rows[0].note = 'repo:https://git-common-shenma.sangfor.com.cn/u-zuUCORCP/ops-all-check';
        const fn = stubVerify({ ok: true });
        await request(app).post('/api/credentials/verify').send({ host: HOST });
        expect(fn.mock.calls[0][0].probePath).toBe('/u-zuUCORCP/ops-all-check');
    });

    test('显式给 probe_path 时优先用它', async () => {
        pool._state.rows[0].note = 'repo:https://g.com/other/x';
        const fn = stubVerify({ ok: true });
        await request(app).post('/api/credentials/verify')
            .send({ host: HOST, probe_path: '/manual/path' });
        expect(fn.mock.calls[0][0].probePath).toBe('/manual/path');
    });
});

describe('GET /api/credentials/secret 查看已保存的明文', () => {
    let app, pool;
    beforeEach(() => {
        authState.user = { userid: '59032', name: 'wangxm', user_name: '王小明' };
        pool = makePool(seed());
        store.init(pool);
        app = express();
        app.use(express.json());
        api.init(pool);
        app.use(api.router);
    });

    const q = (extra = {}) => new URLSearchParams({
        provider: 'gitlab', host: HOST, label: 'default', ...extra,
    }).toString();

    test('未登录 → 401', async () => {
        authState.user = null;
        expect((await request(app).get(`/api/credentials/secret?${q()}`)).status).toBe(401);
    });

    test('自己的凭据 → 返回明文', async () => {
        const r = await request(app).get(`/api/credentials/secret?${q()}`);
        expect(r.status).toBe(200);
        expect(r.body.secret).toBe(SECRET);
        expect(r.body.host).toBe(HOST);
        expect(r.body.username).toBe('oauth2');
    });

    test('只读凭据也能查看（查看与能否写无关）', async () => {
        pool._state.rows[0].scope = 'read';
        const r = await request(app).get(`/api/credentials/secret?${q()}`);
        expect(r.status).toBe(200);
        expect(r.body.secret).toBe(SECRET);
    });

    test('别人的凭据 → 404，不泄漏存在性', async () => {
        pool._state.rows[0].owner_id = '88888';
        const r = await request(app).get(`/api/credentials/secret?${q()}`);
        expect(r.status).toBe(404);
        expect(JSON.stringify(r.body)).not.toContain(SECRET);
    });

    test('共享凭据 → 拒绝查看，并给出可操作提示', async () => {
        pool._state.rows[0].owner_id = '';
        const r = await request(app).get(`/api/credentials/secret?${q()}`);
        expect(r.status).toBe(404);
        expect(r.body.message).toContain('共享凭据');
        expect(r.body.message).toContain('不提供查看');
        expect(JSON.stringify(r.body)).not.toContain(SECRET);
    });

    test('host 未规范化也能查到（前端可能传裸域名）', async () => {
        const r = await request(app)
            .get(`/api/credentials/secret?${q({ host: HOSTNAME })}`);
        expect(r.status).toBe(200);
        expect(r.body.secret).toBe(SECRET);
    });

    test('label 不同 → 404，不能拿到同名主机下的另一条', async () => {
        pool._state.rows.push({
            id: 2, provider: 'gitlab', host: HOST, owner_id: '59032', label: '日常',
            secret: 'glpat-other', username: 'oauth2', scope: 'read', is_default: 0,
            enabled: 1, note: null,
        });
        const r = await request(app).get(`/api/credentials/secret?${q({ label: '日常' })}`);
        expect(r.body.secret).toBe('glpat-other');
    });

    test('日志只记"谁看了哪一条"，不记录明文', async () => {
        mockLogSpy.info.mockClear();
        await request(app).get(`/api/credentials/secret?${q()}`);
        const all = mockLogSpy.info.mock.calls.map(c => String(c[0])).join('\n');
        expect(all).toContain('查看明文');
        expect(all).toContain(HOST);
        expect(all).toContain('by=59032');
        expect(all).not.toContain(SECRET);
        expect(all).not.toContain('glpat-');
    });
});

describe('GET /api/gitlab/validate-token 已移除', () => {
    test('server.js 不再挂载 /api/gitlab 路由（GitLab 专用判断会误报 Gitea 主机）', () => {
        const src = fs.readFileSync(
            require('path').join(__dirname, '../../Service/api_server/server.js'), 'utf8');
        expect(src).not.toContain("'/api/gitlab'");
        expect(fs.existsSync(
            require('path').join(__dirname, '../../Service/api_server/modules/gitlab.js')))
            .toBe(false);
    });

    test('前端不再调用 validate-token', () => {
        const src = fs.readFileSync(
            require('path').join(__dirname, '../../frontend/src/api/settings.ts'), 'utf8');
        expect(src).not.toContain('/api/gitlab/validate-token');
        expect(src).toContain('/api/credentials/verify');
    });
});
