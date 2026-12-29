'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const test = require('node:test');
const express = require('express');
const request = require('supertest');
const config = require('../config');
const products = require('../Service/api_server/modules/platform-products');
const session = require('../Service/api_server/modules/platform-session');

test('测试登录只在本机启用，按配置发放权限并在退出时撤销', async t => {
    const logDir = mkdtempSync(path.join(tmpdir(), 'dfx-test-auth-log-'));
    t.mock.method(config, 'loadLogConfig', () => ({ log_dir: logDir, console: false }));
    const { init } = require('../Service/api_server/modules/auth');
    const stored = new Map();
    const pool = {
        async query(sql, params = []) {
            if (sql.includes('DELETE FROM platform_module_session WHERE expires_at')) return [{}];
            if (sql.includes('INSERT INTO platform_module_session')) {
                stored.set(params[0], params[1]);
                return [{}];
            }
            if (sql.includes('SELECT subject FROM platform_module_session')) {
                const subject = stored.get(params[0]);
                return [subject ? [{ subject }] : []];
            }
            if (sql.includes('DELETE FROM platform_module_session WHERE token_hash')) {
                stored.delete(params[0]);
                return [{}];
            }
            if (sql.startsWith('SELECT id,env_key')) return [[]];
            throw Error(sql);
        }
    };

    const app = express();
    app.use(express.json());
    app.use(products.scope);
    app.use('/api/auth', init(pool));
    app.use('/api/platform-products', products.router(pool));
    app.post('/operator-action', session.authorize, (req, res) => res.json(req.platformActor));
    app.get('/strict-action', session.requireAuthenticated, (req, res) => res.json(req.platformActor));
    const server = await new Promise(resolve => {
        const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));

    const client = request(server);
    const loginPath = '/api/auth/test-login';
    const base = 'http://127.0.0.1:' + server.address().port;
    const sessionPath = '/api/platform-products/session';
    const login = () => client.post(loginPath).set('Origin', base).send({ role: 'admin', subject: 'qa-admin' });
    const getCookie = res => res.headers['set-cookie'].find(cookie => cookie.startsWith('dfx_platform_session=')).split(';')[0];

    await login().expect(404);
    await client.get('/strict-action').expect(401);
    session.init(pool, { testRole: 'viewer' });
    await client.post(loginPath).set('Host', 'remote.example').set('Origin', base).send({}).expect(404);
    await client.post(loginPath).set('Origin', 'https://remote.example').send({}).expect(403);
    await client.post(loginPath).set('Origin', base).type('form').send('role=admin').expect(403);
    assert.equal(session.canTestLogin({
        socket: { localAddress: '192.0.2.1', remoteAddress: '192.0.2.50', localPort: server.address().port },
        get: () => new URL(base).host,
    }), false);
    assert.equal(stored.size, 0);

    const loginResponse = await login().expect(200);
    assert.equal(loginResponse.body.data.role, 'viewer');
    assert.match(loginResponse.headers['set-cookie'].find(cookie => cookie.startsWith('dfx_platform_session=')), /HttpOnly; SameSite=Lax/);
    assert.ok(loginResponse.headers['set-cookie'].some(cookie => cookie.startsWith('idtrust_user_test_sso=')));
    const viewer = getCookie(loginResponse);
    await client.get(sessionPath).set('Cookie', viewer).expect(200, { actor: { id: 'dfx-test:viewer', role: 'viewer' } });
    await client.post('/operator-action').set('Cookie', viewer).send({}).expect(403);

    session.init(pool, { testRole: 'operator' });
    // 角色切换后旧测试会话失效；无主站身份时 authorize 回退 anonymous/admin（与生产口径一致）
    const staleViewer = await client.get(sessionPath).set('Cookie', viewer).expect(200);
    assert.deepEqual(staleViewer.body.actor, { id: 'anonymous', role: 'admin' });
    const operator = getCookie(await login().expect(200));
    await client.post('/operator-action').set('Cookie', operator).send({}).expect(200, { id: 'dfx-test:operator', role: 'operator' });
    await client.get('/strict-action').set('Cookie', operator).expect(200, { id: 'dfx-test:operator', role: 'operator' });
    await client.get('/api/platform-products/assignments').set('Cookie', operator).expect(403);

    session.init(pool, { testRole: 'admin' });
    const admin = getCookie(await login().expect(200));
    await client.get('/api/platform-products/assignments').set('Cookie', admin).expect(200);
    session.init(pool);
    const disabledTest = await client.get(sessionPath).set('Cookie', admin).expect(200);
    assert.deepEqual(disabledTest.body.actor, { id: 'anonymous', role: 'admin' });
    await login().expect(404);
    session.init(pool, { testRole: 'admin' });
    await client.post('/api/auth/logout').set('Cookie', admin).send({}).expect(200);
    const afterLogout = await client.get(sessionPath).set('Cookie', admin).expect(200);
    assert.deepEqual(afterLogout.body.actor, { id: 'anonymous', role: 'admin' });
});
