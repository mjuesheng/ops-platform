'use strict';

/**
 * 平台通用凭据（ops_credential）。
 *
 * 重点验证四件容易写错的事：
 *  1. **一个用户一个服务一个地址下可以有多条凭据**（不同 label），取用时按 label/默认挑；
 *  2. **provider 隔离**：gitlab 的凭据不能被 crh 的查询取到，反之亦然；
 *  3. **凭据明文永不出现在列表接口**，只有 resolve 接口对已登录用户返回；
 *  4. 共享凭据只有配置里的维护者能改，且个人凭据不会悄悄串到别人身上。
 *
 * 数据库用假的 pool（只认 SQL 关键字做最小路由），避免测试依赖 MySQL。
 */
const express = require('express');
const request = require('supertest');

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

const authState = { user: { userid: '59032', name: 'wangxm', user_name: '王小明' } };
jest.mock('../../Service/api_server/modules/auth', () => ({
    getCurrentUser: jest.fn(() => authState.user),
}));

const cfgState = { shared_editors: [] };
jest.mock('../../config', () => ({
    loadCredentialConfig: () => ({ credential: cfgState }),
}));

// setup.js 里的 createLogger 每次返回新对象，断言拿不到同一份调用记录；
// 这里换成稳定的单例，才能检查"日志里没有凭据明文"。
const mockLogSpy = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../Service/utils/logger', () => ({ createLogger: () => mockLogSpy }));

const store = require('../../Service/dfx_platform/credential_store');
const api = require('../../Service/dfx_platform/credential_api');

// 库里存的总是规范化后的地址（含协议），这里跟着用真实形态，
// 否则测到的是"库里还有旧格式数据"，而不是查询逻辑本身。
const HOST = 'https://git-common-shenma.sangfor.com.cn';

/**
 * 最小的假 pool：只解析出 provider / host / owner / label / scope 这几个条件，
 * 对内存里的 rows 做过滤排序。够 store 的查询用，也不假装自己是个 SQL 引擎。
 */
function makePool(rows) {
    const state = { rows, log: [] };
    const pool = {
        _state: state,
        query: jest.fn(async (sql, params = []) => {
            const q = sql.replace(/\s+/g, ' ').trim();
            state.log.push({ sql: q, params });

            if (/^DELETE FROM ops_credential/i.test(q)) {
                // params: [provider, host, owner] 或 [provider, host, owner, label]
                const [pv, h, o, label] = params;
                const before = state.rows.length;
                state.rows = state.rows.filter(r =>
                    !(r.provider === pv && r.host === h && r.owner_id === o &&
                      (label === undefined || r.label === label)));
                return [{ affectedRows: before - state.rows.length }];
            }

            if (/^UPDATE ops_credential SET is_default = 0/i.test(q)) {
                const [pv, h, o] = params;
                state.rows.forEach(r => {
                    if (r.provider === pv && r.host === h && r.owner_id === o) r.is_default = 0;
                });
                return [{ affectedRows: 1 }];
            }

            if (/^UPDATE ops_credential SET checked_at/i.test(q)) {
                const [detail, pv, h, o] = params;
                state.rows.forEach(r => {
                    if (r.provider === pv && r.host === h && r.owner_id === o) {
                        r.checked_at = new Date();
                        r.check_error = detail;
                    }
                });
                return [{ affectedRows: 1 }];
            }

            if (/^INSERT INTO ops_credential/i.test(q)) {
                const [provider, host, ownerId, ownerName, label, secret, secretType,
                    username, extraJson, scope, isDefault, note, createdBy] = params;
                const found = state.rows.find(r =>
                    r.provider === provider && r.host === host
                    && r.owner_id === ownerId && r.label === label);
                const rec = {
                    id: found ? found.id : state.rows.length + 1,
                    provider, host, owner_id: ownerId, owner_name: ownerName, label,
                    secret, secret_type: secretType, username, extra_json: extraJson,
                    scope, is_default: isDefault,
                    note: note != null ? note : (found ? found.note : null),
                    enabled: 1, checked_at: null, check_error: null,
                    created_by: createdBy, update_time: new Date(),
                };
                if (found) Object.assign(found, rec);
                else state.rows.push(rec);
                return [{ affectedRows: 1 }];
            }

            if (/^SELECT .* FROM ops_credential/i.test(q)) {
                // list() 用 owner_id IN (?, '') / owner_id = ''；find() 用等值条件
                const inList = /owner_id IN \(\?, ''\)/.test(q) || /owner_id = ''/.test(q);
                const conds = {
                    provider: /provider = \?/.test(q),
                    host: /host = \?/.test(q),
                    owner: /owner_id = \?/.test(q),
                    label: /label = \?/.test(q),
                };
                let pv, h, o, label;
                if (inList) {
                    [pv, o] = params;
                    if (params.length === 1) { pv = undefined; o = params[0]; }
                } else if (conds.label) {
                    [pv, h, o, label] = params;
                } else {
                    [pv, h, o] = params;
                }
                // 与真实 SQL 一致：解析 `scope IN ('a','b')` 的白名单，
                // 不再假设只有 "= 'write'" 一种写法
                const scopeIn = q.match(/scope IN \(([^)]+)\)/);
                const allowedScopes = scopeIn
                    ? scopeIn[1].split(',').map(s => s.trim().replace(/'/g, ''))
                    : null;
                const cols = q.split(' FROM ')[0];
                let out = state.rows.filter(r => {
                    if (conds.provider && r.provider !== pv) return false;
                    if (inList) {
                        if (!(r.owner_id === o || r.owner_id === '')) return false;
                    } else {
                        if (conds.host && r.host !== h) return false;
                        if (conds.owner && r.owner_id !== o) return false;
                    }
                    if (allowedScopes && !allowedScopes.includes(r.scope)) return false;
                    if (conds.label && r.label !== label) return false;
                    return true;
                });
                // 要写权限时"已确认可写"优先（见 store 里的 orderSql）
                if (/\(scope = 'write'\) DESC/.test(q)) {
                    out = out.sort((a, b) => ((b.scope === 'write') - (a.scope === 'write'))
                        || (b.is_default - a.is_default) || (b.id - a.id));
                } else if (/is_default DESC/.test(q)) {
                    out = out.sort((a, b) => (b.is_default - a.is_default) || (b.id - a.id));
                }
                if (/LIMIT 1/.test(q)) out = out.slice(0, 1);
                // 只返回 SELECT 列表里点名的列，模拟真实 SQL 不会多给 secret
                const wanted = cols.replace(/^SELECT /i, '')
                    .split(',').map(s => s.trim()).filter(Boolean);
                return [out.map(r => {
                    const o2 = {};
                    wanted.forEach(k => { o2[k] = r[k]; });
                    return o2;
                })];
            }

            return [[]];
        }),
    };
    return pool;
}

function seed() {
    return [
        // 59032 在同一 gitlab 域名下有两份凭据
        { id: 1, provider: 'gitlab', host: HOST, owner_id: '59032', owner_name: '王小明',
          label: '日常', secret: 'glpat-personal-day-1111', secret_type: 'token',
          username: 'oauth2', scope: 'read', is_default: 1, enabled: 1, note: null,
          extra_json: null, checked_at: null, check_error: null,
          created_by: '59032', update_time: new Date() },
        { id: 2, provider: 'gitlab', host: HOST, owner_id: '59032', owner_name: '王小明',
          label: '某项目', secret: 'glpat-personal-proj-2222', secret_type: 'token',
          username: 'oauth2', scope: 'write', is_default: 0, enabled: 1, note: null,
          extra_json: null, checked_at: null, check_error: null,
          created_by: '59032', update_time: new Date() },
        // 别人的
        { id: 3, provider: 'gitlab', host: HOST, owner_id: '88888', owner_name: '李四',
          label: 'default', secret: 'glpat-other-3333', secret_type: 'token',
          username: 'oauth2', scope: 'read', is_default: 0, enabled: 1, note: null,
          extra_json: null, checked_at: null, check_error: null,
          created_by: '88888', update_time: new Date() },
        // 平台共享（gitlab）
        { id: 4, provider: 'gitlab', host: HOST, owner_id: '', owner_name: null,
          label: 'default', secret: 'glpat-shared-4444', secret_type: 'token',
          username: 'oauth2', scope: 'read', is_default: 0, enabled: 1, note: null,
          extra_json: null, checked_at: null, check_error: null,
          created_by: '59032', update_time: new Date() },
        // 同一 host 但 provider 不同（crh），验证 provider 隔离
        { id: 5, provider: 'crh', host: HOST, owner_id: '', owner_name: null,
          label: 'default', secret: 'crh-secret-5555', secret_type: 'password',
          username: '', scope: 'read', is_default: 0, enabled: 1, note: null,
          extra_json: '{"scope":"/api"}', checked_at: null, check_error: null,
          created_by: '59032', update_time: new Date() },
    ];
}

describe('credential_store.find（一个用户多个凭据）', () => {
    let pool;
    beforeEach(() => {
        pool = makePool(seed());
        store.init(pool);
    });

    test('不指定 label 时按 is_default 取本人那条', async () => {
        const c = await store.find(HOST, { ownerId: '59032' });
        expect(c.secret).toBe('glpat-personal-day-1111');
        expect(c.label).toBe('日常');
        expect(c.provider).toBe('gitlab');
    });

    test('指定 label 时精确取那一条（哪怕不是默认）', async () => {
        const c = await store.find(HOST, { ownerId: '59032', label: '某项目' });
        expect(c.secret).toBe('glpat-personal-proj-2222');
        expect(c.scope).toBe('write');
    });

    test('指定 label 但本人没有 → 不回落到本人别的凭据', async () => {
        const c = await store.find(HOST, { ownerId: '59032', label: '不存在' });
        expect(c).toBeNull();
    });

    test('要 write 时优先本人 write 的那条（而非默认的 read）', async () => {
        const c = await store.find(HOST, { ownerId: '59032', scope: 'write' });
        expect(c.label).toBe('某项目');
        expect(c.scope).toBe('write');
    });

    test('本人只有 read、却要 write → 不回退到共享 read', async () => {
        pool._state.rows = pool._state.rows.filter(r => r.id !== 2);
        pool._state.rows.forEach(r => { r.scope = 'read'; });
        const c = await store.find(HOST, { ownerId: '59032', scope: 'write' });
        expect(c).toBeNull();
    });

    test('本人完全没有凭据 → 用共享凭据', async () => {
        const c = await store.find(HOST, { ownerId: '77777' });
        expect(c.secret).toBe('glpat-shared-4444');
    });

    test('不传 ownerId → 只找共享凭据，拿不到别人的', async () => {
        const c = await store.find(HOST, {});
        expect(c.secret).toBe('glpat-shared-4444');
    });

    test('provider 隔离：查 crh 取不到 gitlab 的凭据', async () => {
        const c = await store.find(HOST, { provider: 'crh' });
        expect(c.secret).toBe('crh-secret-5555');
    });

    test('provider 隔离：查一个不存在的 provider 返回 null', async () => {
        const c = await store.find(HOST, { provider: 'qianliu' });
        expect(c).toBeNull();
    });

    test('非 gitlab 的 provider 不受 scope 过滤影响', async () => {
        // crh 那条 scope 是默认 read，即便要 write 也应能取到（scope 是 git 语境）
        const c = await store.find(HOST, { provider: 'crh', scope: 'write' });
        expect(c.secret).toBe('crh-secret-5555');
    });
});

describe('credential_store.upsert / list / remove', () => {
    let pool;
    beforeEach(() => {
        pool = makePool(seed());
        store.init(pool);
    });

    test('同 provider+host+owner+label 重复保存是更新，不新增行', async () => {
        const before = pool._state.rows.length;
        await store.upsert({ host: HOST, secret: 'glpat-new', ownerId: '59032', label: '日常' });
        expect(pool._state.rows.length).toBe(before);
        const c = await store.find(HOST, { ownerId: '59032', label: '日常' });
        expect(c.secret).toBe('glpat-new');
    });

    test('新 label 会让同一人同域名下多一条', async () => {
        const before = pool._state.rows.length;
        await store.upsert({ host: HOST, secret: 'glpat-third', ownerId: '59032', label: '只读' });
        expect(pool._state.rows.length).toBe(before + 1);
    });

    test('不同 provider 同样的 host+label 互不覆盖', async () => {
        const before = pool._state.rows.length;
        await store.upsert({
            provider: 'crh', host: HOST, secret: 'crh-new', ownerId: '59032', label: '日常',
        });
        expect(pool._state.rows.length).toBe(before + 1);
        const g = await store.find(HOST, { ownerId: '59032', label: '日常' });
        expect(g.secret).toBe('glpat-personal-day-1111');
        expect(g.provider).toBe('gitlab');
    });

    test('设新默认时把同一归属的其他默认清掉', async () => {
        await store.upsert({
            host: HOST, secret: 'glpat-proj2', ownerId: '59032',
            label: '某项目', isDefault: true,
        });
        const defaults = pool._state.rows.filter(
            r => r.provider === 'gitlab' && r.host === HOST
                && r.owner_id === '59032' && r.is_default);
        expect(defaults.map(r => r.label)).toEqual(['某项目']);
    });

    test('list 带 label/is_default 且不含 secret 明文', async () => {
        const rows = await store.list({ ownerId: '59032' });
        expect(rows.some(r => r.label === '日常')).toBe(true);
        expect(rows.every(r => r.secret === undefined)).toBe(true);
        expect(rows.some(r => r.owner_id === '88888')).toBe(false);
    });

    test('list 可按 provider 过滤', async () => {
        const git = await store.list({ ownerId: '59032', provider: 'gitlab' });
        expect(git.every(r => r.provider === 'gitlab')).toBe(true);
        const crh = await store.list({ ownerId: '59032', provider: 'crh' });
        expect(crh.every(r => r.provider === 'crh')).toBe(true);
        expect(crh.some(r => r.secret !== undefined)).toBe(false);
    });

    test('remove 指定 label 只删那一条', async () => {
        const ok = await store.remove(HOST, '59032', '某项目');
        expect(ok).toBe(true);
        const left = pool._state.rows.filter(
            r => r.provider === 'gitlab' && r.owner_id === '59032');
        expect(left.map(r => r.label)).toEqual(['日常']);
    });

    test('remove 不指定 label 删该归属全部', async () => {
        await store.remove(HOST, '59032');
        expect(pool._state.rows.filter(
            r => r.provider === 'gitlab' && r.owner_id === '59032')).toEqual([]);
    });

    test('remove 只删指定 provider，不动同 host 的其他 provider', async () => {
        await store.remove(HOST, '', null, { provider: 'crh' });
        expect(pool._state.rows.some(r => r.provider === 'crh')).toBe(false);
        expect(pool._state.rows.some(r => r.provider === 'gitlab')).toBe(true);
    });

    test('markChecked 入库前把带凭据的 URL 脱敏', async () => {
        await store.markChecked(HOST, '59032',
            false, 'fatal: https://oauth2:glpat-secret@g.com/a.git denied');
        const bad = pool._state.rows.filter(
            r => r.provider === 'gitlab' && r.owner_id === '59032' && r.check_error);
        expect(bad.length).toBe(2);
        bad.forEach(r => {
            expect(r.check_error).not.toContain('glpat-secret');
            expect(r.check_error).toContain('***');
        });
    });

    test('upsert 缺 secret → 400', async () => {
        await expect(store.upsert({ host: HOST, ownerId: '59032' }))
            .rejects.toMatchObject({ status: 400 });
    });

    test('upsert gitlab 缺 domain → 400', async () => {
        await expect(store.upsert({ provider: 'gitlab', secret: 'x', ownerId: '59032' }))
            .rejects.toMatchObject({ status: 400 });
    });

    test('upsert 非 gitlab 允许空 host（单例密钥）', async () => {
        const r = await store.upsert({
            provider: 'smtp', secret: 'mail-pw', label: 'default', secretType: 'password',
        });
        expect(r.host).toBe('');
        expect(r.provider).toBe('smtp');
    });
});

describe('credential_api', () => {
    let app, pool;
    beforeEach(() => {
        authState.user = { userid: '59032', name: 'wangxm', user_name: '王小明' };
        cfgState.shared_editors = [];
        pool = makePool(seed());
        app = express();
        app.use(express.json());
        api.init(pool);
        app.use(api.router);
    });

    test('未登录 → 401', async () => {
        authState.user = null;
        const r = await request(app).get('/api/credentials');
        expect(r.status).toBe(401);
    });

    test('列表不含明文，只给自己的和共享的', async () => {
        const r = await request(app).get('/api/credentials');
        expect(r.status).toBe(200);
        const body = JSON.stringify(r.body);
        expect(body).not.toContain('glpat-');
        expect(body).not.toContain('crh-secret');
        const keys = r.body.credentials.map(t => `${t.provider}:${t.owner_id}:${t.label}`);
        expect(keys).toEqual(expect.arrayContaining(
            ['gitlab:59032:日常', 'gitlab:59032:某项目', 'gitlab::default', 'crh::default']));
        expect(keys.some(k => k.includes('88888'))).toBe(false);
    });

    test('列表可按 provider 过滤', async () => {
        const r = await request(app).get('/api/credentials?provider=crh');
        expect(r.status).toBe(200);
        expect(r.body.credentials.every(c => c.provider === 'crh')).toBe(true);
        expect(r.body.credentials.length).toBe(1);
    });

    test('列表标出 mine / is_default', async () => {
        const r = await request(app).get('/api/credentials?provider=gitlab');
        const day = r.body.credentials.find(t => t.label === '日常');
        expect(day.mine).toBe(true);
        expect(day.is_default).toBe(true);
    });

    test('POST 保存第二个 label → 本人多一条', async () => {
        const r = await request(app).post('/api/credentials')
            .send({ host: HOST, secret: 'glpat-brand-new-9999', label: '新项目' });
        expect(r.status).toBe(200);
        expect(r.body.label).toBe('新项目');
        expect(r.body.owner_id).toBe('59032');
        expect(r.body.provider).toBe('gitlab');
        const c = await store.find(HOST, { ownerId: '59032', label: '新项目' });
        expect(c.secret).toBe('glpat-brand-new-9999');
    });

    test('POST 可写其他 provider（不限于 gitlab）', async () => {
        const r = await request(app).post('/api/credentials')
            .send({ provider: 'qianliu', host: 'https://qianliu.example.com',
                secret: 'ql-secret', secret_type: 'password' });
        expect(r.status).toBe(200);
        expect(r.body.provider).toBe('qianliu');
        const c = await store.find('qianliu.example.com', {
            provider: 'qianliu', ownerId: '59032',
        });
        expect(c.secret).toBe('ql-secret');
    });

    test('POST 纯域名（没写协议）→ 400 NO_SCHEME，并给出该怎么写', async () => {
        // 只填域名时无法判断对面是 http 还是 https：猜错要么连不上，
        // 要么把 token 送上明文通道。所以保存这一步就拒绝，不让库里
        // 躺一条不知道怎么连的记录。
        const r = await request(app).post('/api/credentials')
            .send({ host: 'git.example.com', secret: 'x' });
        expect(r.status).toBe(400);
        expect(r.body.error).toBe('NO_SCHEME');
        expect(r.body.message).toContain('https://git.example.com');
    });

    test('POST 显式 http:// 正常保存（有人故意选明文通道时要放行）', async () => {
        const r = await request(app).post('/api/credentials')
            .send({ host: 'http://mq.example.com', secret: 'x' });
        expect(r.status).toBe(200);
        expect(r.body.host).toBe('http://mq.example.com');
    });

    test('POST 缺 secret → 400', async () => {
        const r = await request(app).post('/api/credentials').send({ host: HOST });
        expect(r.status).toBe(400);
    });

    test('POST 写共享凭据但不在维护者列表 → 403', async () => {
        const r = await request(app).post('/api/credentials')
            .send({ host: HOST, secret: 'x', shared: true });
        expect(r.status).toBe(403);
    });

    test('POST 写共享凭据且是维护者 → 成功，owner_id 为空', async () => {
        cfgState.shared_editors = ['59032'];
        const r = await request(app).post('/api/credentials')
            .send({ host: HOST, secret: 'glpat-shared-new', shared: true, label: 'default' });
        expect(r.status).toBe(200);
        expect(r.body.owner_id).toBe('');
    });

    test('DELETE 指定 label 只删那一条', async () => {
        const r = await request(app).delete(
            `/api/credentials?host=${encodeURIComponent(HOST)}&label=${encodeURIComponent('某项目')}`);
        expect(r.status).toBe(200);
        expect(r.body.success).toBe(true);
        expect(pool._state.rows.filter(
            r2 => r2.provider === 'gitlab' && r2.owner_id === '59032').map(r2 => r2.label))
            .toEqual(['日常']);
    });

    test('DELETE 共享凭据非维护者 → 403；维护者可删且只动该 provider', async () => {
        const r = await request(app).delete(`/api/credentials?host=${encodeURIComponent(HOST)}&provider=crh&shared=1`);
        expect(r.status).toBe(403);
        cfgState.shared_editors = ['59032'];
        const r2 = await request(app).delete(`/api/credentials?host=${encodeURIComponent(HOST)}&provider=crh&shared=1`);
        expect(r2.status).toBe(200);
        expect(pool._state.rows.some(r3 => r3.provider === 'crh')).toBe(false);
        expect(pool._state.rows.some(r3 => r3.provider === 'gitlab')).toBe(true);
    });

    test('resolve 返回明文，且是本人的默认那条', async () => {
        const r = await request(app).get(`/api/credentials/resolve?host=${HOST}`);
        expect(r.status).toBe(200);
        expect(r.body.secret).toBe('glpat-personal-day-1111');
        expect(r.body.label).toBe('日常');
    });

    test('resolve 支持按 label 取指定项目凭据', async () => {
        const r = await request(app)
            .get(`/api/credentials/resolve?host=${HOST}&label=${encodeURIComponent('某项目')}`);
        expect(r.status).toBe(200);
        expect(r.body.secret).toBe('glpat-personal-proj-2222');
        expect(r.body.scope).toBe('write');
    });

    test('resolve 带 provider 取对应服务的凭据（含 extra 透传）', async () => {
        const r = await request(app).get(`/api/credentials/resolve?host=${HOST}&provider=crh`);
        expect(r.status).toBe(200);
        expect(r.body.secret).toBe('crh-secret-5555');
        expect(r.body.provider).toBe('crh');
        expect(r.body.extra).toEqual({ scope: '/api' });
    });

    test('resolve 日志里不出现凭据明文', async () => {
        mockLogSpy.info.mockClear();
        await request(app).get(`/api/credentials/resolve?host=${HOST}`);
        const all = mockLogSpy.info.mock.calls.map(c => String(c[0])).join('\n');
        expect(all).toContain(HOST);
        expect(all).toContain('by=59032');
        expect(all).not.toContain('glpat-');
    });

    test('POST/DELETE 日志脱敏', async () => {
        mockLogSpy.info.mockClear();
        await request(app).post('/api/credentials')
            .send({ host: HOST, secret: 'glpat-verysecret-0000', label: '日志测试' });
        await request(app).delete(
            `/api/credentials?host=${encodeURIComponent(HOST)}&label=${encodeURIComponent('日志测试')}`);
        const all = mockLogSpy.info.mock.calls.map(c => String(c[0])).join('\n');
        expect(all).not.toContain('glpat-verysecret-0000');
        expect(all).toContain('glpa***0000');
    });

    test('resolve 没凭据 → 404 NO_CREDENTIAL', async () => {
        const r = await request(app)
            .get('/api/credentials/resolve?host=unknown.example.com');
        expect(r.status).toBe(404);
        expect(r.body.error).toBe('NO_CREDENTIAL');
    });

    test('resolve 缺 host → 400', async () => {
        const r = await request(app).get('/api/credentials/resolve');
        expect(r.status).toBe(400);
    });

    test('resolve 未登录 → 401，不泄露凭据', async () => {
        authState.user = null;
        const r = await request(app).get(`/api/credentials/resolve?host=${HOST}`);
        expect(r.status).toBe(401);
        const body = JSON.stringify(r.body);
        expect(body).not.toContain('glpat-');
        expect(body).not.toContain('crh-secret');
    });

    test('provider 缺省时按 gitlab 处理', async () => {
        const r = await request(app).post('/api/credentials')
            .send({ host: HOST, secret: 'glpat-default-provider', label: '缺省' });
        expect(r.body.provider).toBe('gitlab');
    });
});

describe('credential_store 辅助函数', () => {
    test('mask 只留前4后4', () => {
        expect(store.mask('glpat-abcdefghijkl')).toBe('glpa***ijkl');
        expect(store.mask('short')).toBe('***');
        expect(store.mask('')).toBe('');
    });

    test('hostOf 解析域名，非法地址返回 null', () => {
        expect(store.hostOf('https://git.example.com/a/b.git')).toBe('git.example.com');
        expect(store.hostOf('not a url')).toBeNull();
    });

    test('redactUrl 抹掉 URL 里的凭据', () => {
        expect(store.redactUrl('https://oauth2:tok@g.com/a.git'))
            .toBe('https://***@g.com/a.git');
    });

    test('normProvider 归一为空时返回默认', () => {
        expect(store.normProvider('')).toBe('gitlab');
        expect(store.normProvider(null)).toBe('gitlab');
        expect(store.normProvider('  CRH ')).toBe('crh');
    });

    test('normHost：补默认 https、保留显式 http、保留端口与子路径', () => {
        expect(store.normHost('git.sangfor.com')).toBe('https://git.sangfor.com');
        // 显式 http 必须保留：内网 443 不通是常态（实测 example.internal）
        expect(store.normHost('http://mq.code.sangfor.org')).toBe('http://mq.code.sangfor.org');
        expect(store.normHost('http://MQ.Code.Sangfor.ORG/')).toBe('http://mq.code.sangfor.org');
        expect(store.normHost('git.sangfor.com:8443')).toBe('https://git.sangfor.com:8443');
        // 子路径是地址的一部分，且路径**不**小写
        expect(store.normHost('https://h.com/Group/Repo/')).toBe('https://h.com/Group/Repo');
        expect(store.normHost('')).toBe('');
    });

    test('normHost 幂等：规范化结果再规范化不变', () => {
        const once = store.normHost('git.sangfor.com:8443/Group/Repo');
        expect(store.normHost(once)).toBe(once);
        const http = store.normHost('http://H.com/a');
        expect(store.normHost(http)).toBe(http);
    });

    test('显式 http 与默认 https 是两条不同记录，不会互相覆盖', async () => {
        const pool = makePool([]);
        store.init(pool);
        await store.upsert({ host: 'h.com', secret: 'a', ownerId: '1', label: 'x' });
        await store.upsert({ host: 'http://h.com', secret: 'b', ownerId: '1', label: 'x' });
        expect(pool._state.rows.length).toBe(2);
        expect((await store.find('https://h.com', { ownerId: '1' })).secret).toBe('a');
        expect((await store.find('http://h.com', { ownerId: '1' })).secret).toBe('b');
    });

    test('withAuth：按协议+端口匹配，`https://h:8443` 存的凭据能被找到', async () => {
        const pool = makePool([]);
        store.init(pool);
        await store.upsert({
            host: 'https://git.example.com:8443', secret: 'tok-8443', ownerId: '59032',
        });
        const r = await store.withAuth('https://git.example.com:8443/grp/proj.git', {
            ownerId: '59032',
        });
        expect(r.error).toBeUndefined();
        expect(r.url).toContain('tok-8443@git.example.com:8443');
        expect(r.source.host).toBe('https://git.example.com:8443');
    });

    test('withAuth 注入凭据到 URL', async () => {
        const pool = makePool(seed());
        store.init(pool);
        const r = await store.withAuth(`${HOST}/a/b.git`, { ownerId: '59032' });
        expect(r.url).toContain('oauth2:glpat-personal-day-1111@');
        expect(r.source.host).toBe(HOST);
    });

    test('withAuth 取不到时返回 error 而不抛异常', async () => {
        const pool = makePool(seed());
        store.init(pool);
        const r = await store.withAuth('https://nope.example.com/a.git', {});
        expect(r.error).toContain('nope.example.com');
        expect(r.url).toBeUndefined();
    });
});
