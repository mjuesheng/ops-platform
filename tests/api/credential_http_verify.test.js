'use strict';

/**
 * 排障平台 / Gitea 经验库的只读校验。
 *
 * 这两个主机不是 git 服务（或不该用 git 去探），`git ls-remote` 对它们只会
 * 得到"连不上"。所以按主机名分流：
 *
 *   example.internal         → GET /api/admin/user/profile/info（Bearer）
 *   example.internal → GET /api/v1/user + 经验库仓库元信息（token）
 *
 * 这里钉住四件事：
 *  1. 判定规则（有效 / 无效 / 无权限 / 网络不通）的边界；
 *  2. 请求头格式（Bearer / token），写错了对方只会回 401，很容易误判；
 *  3. **只读**：除 GET 之外不产生任何写操作，也不 clone；
 *  4. 主机名与仓库路径来自配置，不写死在代码里。
 */
const express = require('express');
const request = require('supertest');

jest.mock('../../config', () => ({
    loadCredentialConfig: () => ({ credential: { shared_editors: [] } }),
    loadCollectConfig: () => ({ collect_api: { base_url: 'http://troubleshoot.sangfor.com' } }),
    loadExperienceGitConfig: () => ({
        experience_git: { repo_url: 'https://git-common-shenma.sangfor.com.cn/t-114c2bf3/wiki-ops-experience.git' },
    }),
}));

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

const authState = { user: { userid: '59032', name: 'wangxm', user_name: '王小明' } };
jest.mock('../../Service/api_server/modules/auth', () => ({
    getCurrentUser: jest.fn(() => authState.user),
}));

const mockLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../Service/utils/logger', () => ({ createLogger: () => mockLog }));

const verifier = require('../../Service/dfx_platform/credential_verify');
const api = require('../../Service/dfx_platform/credential_api');

const TROUBLE = 'http://troubleshoot.sangfor.com';
const GITEA = 'https://git-common-shenma.sangfor.com.cn';
const REPO = '/t-114c2bf3/wiki-ops-experience';

/** 记录每次 getJson 的 url/headers，并按 url 返回预设响应 */
function fakeGet(routes) {
    const calls = [];
    const fn = async (url, headers, timeout) => {
        calls.push({ url, headers, timeout });
        for (const [needle, resp] of routes) {
            if (url.includes(needle)) return resp;
        }
        return { status: 404, json: null, text: 'not found' };
    };
    fn.calls = calls;
    return fn;
}

describe('troubleshoot：Bearer + /api/admin/user/profile/info', () => {
    const strat = { kind: 'troubleshoot', hostname: 'troubleshoot.sangfor.com', base: TROUBLE };

    test('200 且 code=200 → 有效，并给出身份', async () => {
        const get = fakeGet([['/api/admin/user/profile/info', {
            status: 200,
            json: { code: 200, msg: 'ok', data: { username: '刘荣飞', nickname: '荣飞', email: 'a@b.com' } },
        }]]);
        const r = await verifier.verifyTroubleshoot(strat, 'jwt-abc', 5000, get);
        expect(r.ok).toBe(true);
        expect(r.transport).toBe('http');
        expect(r.identity).toEqual({ provider: 'collect', username: '刘荣飞', name: '荣飞', email: 'a@b.com' });
        // 请求头必须是 Bearer，且打到正确路径
        expect(get.calls).toHaveLength(1);
        expect(get.calls[0].url).toBe(`${TROUBLE}/api/admin/user/profile/info`);
        expect(get.calls[0].headers).toEqual({ Authorization: 'Bearer jwt-abc' });
    });

    test('401 → AUTH，不谎报成功', async () => {
        const get = fakeGet([['profile/info', { status: 401, json: { msg: 'unauthorized' } }]]);
        const r = await verifier.verifyTroubleshoot(strat, 'bad', 5000, get);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('AUTH');
        expect(r.message).toContain('401');
    });

    test('HTTP 200 但业务 code 不是 200 → 仍判 AUTH', async () => {
        // 真实接口会把错误放在 body 里而 HTTP 仍是 200，只看状态码会误判成有效
        const get = fakeGet([['profile/info', { status: 200, json: { code: 401, msg: 'token 已过期' } }]]);
        const r = await verifier.verifyTroubleshoot(strat, 'expired', 5000, get);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('AUTH');
        expect(r.message).toContain('token 已过期');
    });

    test('连不上 → NETWORK', async () => {
        const get = fakeGet([['profile/info', { status: 0 }]]);
        const r = await verifier.verifyTroubleshoot(strat, 'x', 5000, get);
        expect(r.code).toBe('NETWORK');
    });

    test('其它状态码 → HTTP_ERROR', async () => {
        const get = fakeGet([['profile/info', { status: 502 }]]);
        const r = await verifier.verifyTroubleshoot(strat, 'x', 5000, get);
        expect(r.code).toBe('HTTP_ERROR');
    });
});

describe('Gitea：token 头 + 经验库仓库只读检查', () => {
    const strat = { kind: 'gitea-experience', hostname: 'git-common-shenma.sangfor.com.cn', repoPath: REPO };
    const USER_OK = { status: 200, json: { login: 'u-zuUCORCP', full_name: '郝伟59032', email: 'x@y.com' } };

    test('token 有效且能访问经验库 → 有效', async () => {
        const get = fakeGet([
            ['/api/v1/user', USER_OK],
            [`/api/v1/repos${REPO}`, { status: 200, json: { id: 1, name: 'wiki-ops-experience' } }],
        ]);
        const r = await verifier.verifyGiteaExperience(strat, 'tok123', 5000, get);
        expect(r.ok).toBe(true);
        expect(r.transport).toBe('http');
        expect(r.identity).toEqual({ provider: 'gitea', username: 'u-zuUCORCP', name: '郝伟59032', email: 'x@y.com' });
        // 两次都是 GET + token 头；路径必须是经验库仓库
        expect(get.calls).toHaveLength(2);
        expect(get.calls[1].url).toBe(`${GITEA}/api/v1/repos${REPO}`);
        for (const c of get.calls) expect(c.headers).toEqual({ Authorization: 'token tok123' });
    });

    test('token 无效 → AUTH（在 /api/v1/user 就拦下）', async () => {
        const get = fakeGet([['/api/v1/user', { status: 401, json: { message: 'unauthorized' } }]]);
        const r = await verifier.verifyGiteaExperience(strat, 'bad', 5000, get);
        expect(r.code).toBe('AUTH');
        // token 无效时不必再去探仓库
        expect(get.calls).toHaveLength(1);
    });

    test('token 有效但仓库 404 → FORBIDDEN，不是 AUTH', async () => {
        // 私有仓库对无权者一律回 404；判成 AUTH 会让人以为 token 填错了
        const get = fakeGet([
            ['/api/v1/user', USER_OK],
            [`/api/v1/repos${REPO}`, { status: 404, json: { message: 'Not found.' } }],
        ]);
        const r = await verifier.verifyGiteaExperience(strat, 'tok123', 5000, get);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('FORBIDDEN');
        expect(r.identity.username).toBe('u-zuUCORCP');
    });

    test('仓库探测连不上 → NETWORK', async () => {
        const get = fakeGet([
            ['/api/v1/user', USER_OK],
            [`/api/v1/repos${REPO}`, { status: 0 }],
        ]);
        const r = await verifier.verifyGiteaExperience(strat, 't', 5000, get);
        expect(r.code).toBe('NETWORK');
    });

    test('仓库探测 500 → HTTP_ERROR', async () => {
        const get = fakeGet([
            ['/api/v1/user', USER_OK],
            [`/api/v1/repos${REPO}`, { status: 500 }],
        ]);
        const r = await verifier.verifyGiteaExperience(strat, 't', 5000, get);
        expect(r.code).toBe('HTTP_ERROR');
    });
});

describe('主机分流', () => {
    test('两个主机都从配置里认出来', () => {
        const hosts = verifier.httpOnlyStrategies().map(s => s.hostname).sort();
        expect(hosts).toEqual(['git-common-shenma.sangfor.com.cn', 'troubleshoot.sangfor.com']);
    });

    test('经验库仓库路径从 repo_url 解析（去掉 .git 和末尾斜杠）', () => {
        const s = verifier.httpOnlyStrategies().find(x => x.kind === 'gitea-experience');
        expect(s.repoPath).toBe(REPO);
    });

    test('带协议 / 端口 / 大小写的地址都能识别', () => {
        expect(verifier.isHttpOnlyHost('http://troubleshoot.sangfor.com/')).toBe(true);
        expect(verifier.isHttpOnlyHost('TROUBLESHOOT.sangfor.com')).toBe(true);
        expect(verifier.isHttpOnlyHost('https://git-common-shenma.sangfor.com.cn:443')).toBe(true);
    });

    test('其它主机不归它管（继续走 git 校验）', () => {
        expect(verifier.isHttpOnlyHost('https://git.sangfor.com')).toBe(false);
        expect(verifier.isHttpOnlyHost('')).toBe(false);
        expect(verifier.isHttpOnlyHost(null)).toBe(false);
    });

    test('verifyViaHttpProvider 对未知主机返回 null', async () => {
        const get = fakeGet([]);
        expect(await verifier.verifyViaHttpProvider('https://git.sangfor.com', 'x', 5000, get)).toBeNull();
        expect(get.calls).toHaveLength(0);
    });
});

describe('verifyCredential 分流后不再调用 git', () => {
    test('排障平台：走 HTTP 校验，runGit 一次都不调', async () => {
        const runGit = jest.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
        const get = fakeGet([['profile/info', { status: 200, json: { code: 200, data: { username: 'u1' } } }]]);
        const r = await verifier.verifyCredential({
            host: TROUBLE, secret: 'jwt', runGit, getJson: get,
        });
        expect(r.ok).toBe(true);
        expect(r.transport).toBe('http');
        expect(runGit).not.toHaveBeenCalled();
    });

    test('Gitea：走 HTTP 校验，runGit 一次都不调（即不 clone）', async () => {
        const runGit = jest.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
        const get = fakeGet([
            ['/api/v1/user', { status: 200, json: { login: 'u' } }],
            [`/api/v1/repos${REPO}`, { status: 200, json: {} }],
        ]);
        const r = await verifier.verifyCredential({
            host: GITEA, secret: 'tok', runGit, getJson: get,
        });
        expect(r.ok).toBe(true);
        expect(runGit).not.toHaveBeenCalled();
    });
});

describe('POST /api/credentials/verify：这两个主机的 can_write 是 null 而不是 false', () => {
    const app = express();
    app.use(express.json());
    app.use(api.router);

    test('排障平台校验成功 → can_write=null 且标注不涉及写权限', async () => {
        const store = require('../../Service/dfx_platform/credential_store');
        store.init({ query: jest.fn(async () => [[]]) });
        const spy = jest.spyOn(verifier, 'verifyCredential').mockResolvedValue({
            ok: true, message: '凭据有效', host: TROUBLE, transport: 'http',
            identity: { provider: 'collect', username: 'u1' },
            can_write: null, write_check: 'not_applicable',
        });
        const res = await request(app).post('/api/credentials/verify')
            .send({ provider: 'collect', host: TROUBLE, secret: 'jwt' });
        expect(res.status).toBe(200);
        expect(res.body.ok).toBe(true);
        expect(res.body.can_write).toBeNull();
        expect(res.body.write_check).toBe('not_applicable');
        expect(res.body.can_write_message).toContain('不涉及');
        spy.mockRestore();
    });
});

// ---------------------------------------------------------------------------
// 写权限：Gitea 能从仓库元信息判出来，排障平台则是"不涉及"
// ---------------------------------------------------------------------------

describe('Gitea 写权限取自仓库 permissions', () => {
    const strat = { kind: 'gitea-experience', hostname: 'git-common-shenma.sangfor.com.cn', repoPath: REPO };
    const USER_OK = { status: 200, json: { login: 'u-zuUCORCP', full_name: '郝伟59032' } };
    const repoWith = perms => ({
        status: 200,
        json: perms === undefined ? { id: 1 } : { id: 1, permissions: perms },
    });

    test('permissions.push=true → can_write=true（只说不写）', async () => {
        const get = fakeGet([
            ['/api/v1/user', USER_OK],
            [`/api/v1/repos${REPO}`, repoWith({ admin: false, push: true, pull: true })],
        ]);
        const r = await verifier.verifyGiteaExperience(strat, 'tok', 5000, get);
        expect(r.ok).toBe(true);
        expect(r.can_write).toBe(true);
        expect(r.write_check).toBe('repo_permissions');
        expect(r.message).toContain('可推送');
        // 仍然只有两次只读 GET，没有 push
        expect(get.calls).toHaveLength(2);
    });

    test('permissions.push=false → can_write=false（判出只读，不是"测不了"）', async () => {
        const get = fakeGet([
            ['/api/v1/user', USER_OK],
            [`/api/v1/repos${REPO}`, repoWith({ admin: false, push: false, pull: true })],
        ]);
        const r = await verifier.verifyGiteaExperience(strat, 'tok', 5000, get);
        expect(r.ok).toBe(true);
        expect(r.can_write).toBe(false);
        expect(r.message).toContain('只读');
    });

    test('仓库信息没带 permissions → can_write=null，但标记为"缺字段"而非不涉及', async () => {
        const get = fakeGet([
            ['/api/v1/user', USER_OK],
            [`/api/v1/repos${REPO}`, repoWith(undefined)],
        ]);
        const r = await verifier.verifyGiteaExperience(strat, 'tok', 5000, get);
        expect(r.ok).toBe(true);
        expect(r.can_write).toBeNull();
        expect(r.write_check).toBe('repo_permissions');
    });

    test('权限字段类型不对（字符串）时不瞎猜', async () => {
        const get = fakeGet([
            ['/api/v1/user', USER_OK],
            [`/api/v1/repos${REPO}`, repoWith({ push: 'true' })],
        ]);
        const r = await verifier.verifyGiteaExperience(strat, 'tok', 5000, get);
        expect(r.can_write).toBeNull();
    });
});

describe('排障平台：写权限不涉及', () => {
    const strat = { kind: 'troubleshoot', hostname: 'troubleshoot.sangfor.com', base: TROUBLE };

    test('校验成功时明确标记 not_applicable，不是"没测出来"', async () => {
        const get = fakeGet([['profile/info', { status: 200, json: { code: 200, data: { username: 'u1' } } }]]);
        const r = await verifier.verifyTroubleshoot(strat, 'jwt', 5000, get);
        expect(r.ok).toBe(true);
        expect(r.can_write).toBeNull();
        expect(r.write_check).toBe('not_applicable');
    });
});

describe('writeCheckability：列表接口据此决定权限列怎么写', () => {
    test('两个主机 + 普通 git 主机各归各的', () => {
        expect(verifier.writeCheckability(TROUBLE)).toBe('not_applicable');
        expect(verifier.writeCheckability(GITEA)).toBe('repo_permissions');
        expect(verifier.writeCheckability('https://git.sangfor.com')).toBe('git_probe');
        expect(verifier.writeCheckability('')).toBe('git_probe');
        expect(verifier.writeCheckability(null)).toBe('git_probe');
    });
});

describe('POST /api/credentials/verify：Gitea 判出可写要回写 scope', () => {
    const app = express();
    app.use(express.json());
    app.use(api.router);

    test('can_write=true → 响应带上结论，scope 写回 write', async () => {
        const store = require('../../Service/dfx_platform/credential_store');
        store.init({ query: jest.fn(async () => [[]]) });
        jest.spyOn(store, 'find').mockResolvedValue({
            host: GITEA, secret: 'tok', label: 'default', owner_id: '59032',
            username: '', note: '', scope: 'read',
        });
        const setScope = jest.spyOn(store, 'setScope').mockResolvedValue(true);
        jest.spyOn(store, 'markChecked').mockResolvedValue(true);
        const spy = jest.spyOn(verifier, 'verifyCredential').mockResolvedValue({
            ok: true, message: '凭据有效', host: GITEA, transport: 'http',
            identity: { provider: 'gitea', username: 'u' },
            can_write: true, write_check: 'repo_permissions',
        });

        const res = await request(app).post('/api/credentials/verify')
            .send({ provider: 'gitlab', host: GITEA, label: 'default' });

        expect(res.status).toBe(200);
        expect(res.body.ok).toBe(true);
        expect(res.body.can_write).toBe(true);
        expect(res.body.write_check).toBe('repo_permissions');
        expect(res.body.can_write_message).toContain('permissions');
        expect(setScope).toHaveBeenCalledWith(GITEA, '59032', 'write', expect.anything());
        spy.mockRestore();
        setScope.mockRestore();
    });

    test('排障平台成功 → write_check=not_applicable，不写 scope', async () => {
        const store = require('../../Service/dfx_platform/credential_store');
        store.init({ query: jest.fn(async () => [[]]) });
        jest.spyOn(store, 'find').mockResolvedValue({
            host: TROUBLE, secret: 'jwt', label: 'default', owner_id: '59032',
            username: '', note: '', scope: null,
        });
        const setScope = jest.spyOn(store, 'setScope').mockResolvedValue(true);
        jest.spyOn(store, 'markChecked').mockResolvedValue(true);
        const spy = jest.spyOn(verifier, 'verifyCredential').mockResolvedValue({
            ok: true, message: '凭据有效', host: TROUBLE, transport: 'http',
            identity: { provider: 'collect', username: 'u1' },
            can_write: null, write_check: 'not_applicable',
        });

        const res = await request(app).post('/api/credentials/verify')
            .send({ provider: 'collect', host: TROUBLE, label: 'default' });

        expect(res.body.write_check).toBe('not_applicable');
        expect(res.body.can_write).toBeNull();
        expect(res.body.can_write_message).toContain('不涉及');
        // "不涉及"不是结论，绝不能把已有 scope 覆盖成只读
        expect(setScope).not.toHaveBeenCalled();
        spy.mockRestore();
        setScope.mockRestore();
    });
});

describe('GET /api/credentials：每行带 write_check', () => {
    const app = express();
    app.use(express.json());
    app.use(api.router);

    test('排障平台 not_applicable / Gitea repo_permissions / 普通 git 主机 git_probe', async () => {
        const store = require('../../Service/dfx_platform/credential_store');
        store.init({ query: jest.fn(async () => [[]]) });
        jest.spyOn(store, 'list').mockResolvedValue([
            { id: 1, provider: 'collect', host: TROUBLE, owner_id: '59032', enabled: 1 },
            { id: 2, provider: 'gitlab', host: GITEA, owner_id: '59032', enabled: 1 },
            { id: 3, provider: 'gitlab', host: 'https://git.sangfor.com', owner_id: '59032', enabled: 1 },
        ]);

        const res = await request(app).get('/api/credentials');
        const byId = Object.fromEntries(res.body.credentials.map(c => [c.id, c]));
        expect(byId[1].write_check).toBe('not_applicable');
        expect(byId[2].write_check).toBe('repo_permissions');
        expect(byId[3].write_check).toBe('git_probe');
    });
});

describe('前端权限列（credentialScopeView）', () => {
    const fs = require('fs');
    const path = require('path');
    const vm = require('vm');
    const SETTINGS_SRC = fs.readFileSync(
        path.join(__dirname, '../../Web_UI/pages/settings.js'), 'utf8');

    function pick(name) {
        const start = SETTINGS_SRC.indexOf(`function ${name}(`);
        expect(start).toBeGreaterThan(-1);
        let i = SETTINGS_SRC.indexOf('{', start);
        let depth = 0;
        for (; i < SETTINGS_SRC.length; i++) {
            if (SETTINGS_SRC[i] === '{') depth++;
            else if (SETTINGS_SRC[i] === '}') {
                depth--;
                if (depth === 0) return SETTINGS_SRC.slice(start, i + 1);
            }
        }
        throw new Error('unbalanced');
    }

    const sandbox = {};
    vm.createContext(sandbox);
    const view = vm.runInContext(`${pick('credentialScopeView')}; credentialScopeView`, sandbox);

    test('排障平台显示"不涉及"，不是"未测"', () => {
        expect(view({ host: TROUBLE, write_check: 'not_applicable', checked_at: '2026-11-10' }).text)
            .toBe('不涉及');
    });

    test('已判出的 scope 优先于判定方式', () => {
        expect(view({ write_check: 'repo_permissions', scope: 'read', checked_at: 'x' }).text).toBe('只读');
        expect(view({ write_check: 'repo_permissions', scope: 'write', checked_at: 'x' }).text).toBe('可写');
        expect(view({ write_check: 'not_applicable', scope: 'read', checked_at: 'x' }).text).toBe('只读');
    });

    test('Gitea 验过但仓库没返回 permissions → 说的是缺字段，不是缺仓库', () => {
        const v = view({ host: GITEA, write_check: 'repo_permissions', checked_at: '2026-11-10' });
        expect(v.text).toBe('未测（仓库未返回权限）');
        expect(v.text).not.toContain('缺仓库');
    });

    test('Gitea 还没验过 → 待验证', () => {
        expect(view({ host: GITEA, write_check: 'repo_permissions' }).text).toBe('待验证');
    });

    test('普通 git 主机仍沿用"缺仓库"的说法', () => {
        expect(view({ host: 'https://git.sangfor.com', write_check: 'git_probe', checked_at: 'x' }).text)
            .toBe('未测（缺仓库）');
        expect(view({ host: 'https://git.sangfor.com', write_check: 'git_probe' }).text).toBe('待验证');
    });
});

describe('验证完成后权限列立即更新（runVerifyForRow）', () => {
    const fs = require('fs');
    const path = require('path');
    const vm = require('vm');
    const SETTINGS_SRC = fs.readFileSync(
        path.join(__dirname, '../../Web_UI/pages/settings.js'), 'utf8');

    /** 抽函数，优先匹配 async 声明，否则 await 会变成语法错误。 */
    function pickFn(name) {
        let start = SETTINGS_SRC.indexOf(`async function ${name}(`);
        if (start < 0) start = SETTINGS_SRC.indexOf(`function ${name}(`);
        expect(start).toBeGreaterThan(-1);
        // 参数里可能有默认值对象（opts = {}），函数体要从参数列表的右括号之后找
        let p = SETTINGS_SRC.indexOf('(', start);
        let pd = 0;
        for (; p < SETTINGS_SRC.length; p++) {
            if (SETTINGS_SRC[p] === '(') pd++;
            else if (SETTINGS_SRC[p] === ')') {
                pd--;
                if (pd === 0) break;
            }
        }
        let i = SETTINGS_SRC.indexOf('{', p);
        let depth = 0;
        for (; i < SETTINGS_SRC.length; i++) {
            if (SETTINGS_SRC[i] === '{') depth++;
            else if (SETTINGS_SRC[i] === '}') {
                depth--;
                if (depth === 0) return SETTINGS_SRC.slice(start, i + 1);
            }
        }
        throw new Error('unbalanced');
    }

    async function runVerify(row, result) {
        let rendered = 0;
        const sandbox = {
            tokenRowKey: () => 'k',
            gitlabUsersCache: {},
            API_BASE: '',
            updateGitLabUserDisplay: () => {},
            renderCredentialTable: () => { rendered++; },
            verifyDisplay: () => ({ kind: 'ok' }),
            fetch: async () => ({ ok: true, json: async () => result }),
            console,
        };
        vm.createContext(sandbox);
        const fn = vm.runInContext(`${pickFn('runVerifyForRow')}; runVerifyForRow`, sandbox);
        await fn(row);
        return rendered;
    }

    test('Gitea 判出只读 → 权限列当场变"只读"，不用刷新整页', async () => {
        const row = { host: GITEA, provider: 'gitlab', label: 'default' };
        const rendered = await runVerify(row, {
            success: true, ok: true, can_write: false, write_check: 'repo_permissions',
        });
        expect(row.scope).toBe('read');
        expect(row.write_check).toBe('repo_permissions');
        expect(rendered).toBeGreaterThan(0);
    });

    test('Gitea 判出可写 → write', async () => {
        const row = { host: GITEA, provider: 'gitlab', label: 'default', scope: 'read' };
        await runVerify(row, { success: true, ok: true, can_write: true, write_check: 'repo_permissions' });
        expect(row.scope).toBe('write');
    });

    test('排障平台"不涉及" → 不改动已有的 scope', async () => {
        const row = { host: TROUBLE, provider: 'collect', label: 'default', scope: null };
        await runVerify(row, {
            success: true, ok: true, can_write: null, write_check: 'not_applicable',
        });
        expect(row.scope).toBeNull();
        expect(row.write_check).toBe('not_applicable');
    });

    test('判不了（null 且不是不涉及）→ 保留原 scope，不降级成只读', async () => {
        const row = { host: 'https://git.sangfor.com', provider: 'gitlab', scope: 'write' };
        await runVerify(row, { success: true, ok: true, can_write: null, write_check: 'git_probe' });
        expect(row.scope).toBe('write');
    });
});
