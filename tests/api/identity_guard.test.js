'use strict';

/**
 * identity_guard — 人工审核入口的身份门禁。
 *
 * 背景：门禁曾经只看环境变量 OPS_REVIEW_AUTH_READY，而没有任何部署配置设置它，
 * 导致经验维护库/经验草稿审核/产品知识审核从上线起一直 403——哪怕人刚从
 * IDTrust 登录成功、真实工号就在 idtrust_user cookie 里。
 *
 * 现在的判定：显式开关 '0' 硬关、'1' 强行放行，未设时按 cookie 里的真实身份判。
 * 这里锁住三种情况：真实登录放行、bypass mock 拦住、没有登录态 401。
 */
const express = require('express');
const request = require('supertest');

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../config', () => ({
    getApiPort: () => 8099,
    setDebugMode: jest.fn(),
    getIdtrustConfig: () => ({
        enabled: true,
        bypass_ips: [],
        bypass_mock_user: {
            username: 'test', userid: '99999', name: 'test', user_name: 'test',
            group: 'test/test/test', desc: '', role: '',
        },
    }),
    loadRolesConfig: () => ({ roles: {} }),
}));

const identity = require('../../Service/dfx_platform/identity_guard');

/** 把用户对象塞进 idtrust_user cookie（getCurrentUser 就是读它）。 */
function cookieFor(user) {
    return `idtrust_user_test_sso=${encodeURIComponent(encodeURIComponent(JSON.stringify(user)))}`;
}

const REAL_USER = { username: '郝伟', userid: '59032', name: '59032', user_name: '郝伟' };
const MOCK_USER = { username: 'test', userid: '99999', name: 'test', user_name: 'test' };

function appWith(h) {
    const app = express();
    app.get('/protected', h, (req, res) => res.json({ ok: true, reviewer: req.reviewer || null }));
    return app;
}

describe('identity_guard · requireVerifiedHuman', () => {
    const origFlag = process.env.OPS_REVIEW_AUTH_READY;

    afterEach(() => {
        if (origFlag === undefined) delete process.env.OPS_REVIEW_AUTH_READY;
        else process.env.OPS_REVIEW_AUTH_READY = origFlag;
    });

    test('未设开关 + 真实 IDTrust 登录（有工号）→ 放行', async () => {
        delete process.env.OPS_REVIEW_AUTH_READY;
        const r = await request(appWith(identity.requireVerifiedHuman))
            .get('/protected').set('Cookie', cookieFor(REAL_USER));
        expect(r.status).toBe(200);
        expect(r.body.reviewer.userid).toBe('59032');
    });

    test('未设开关 + bypass mock 身份 → 403 REVIEW_AUTH_BYPASS_MOCK', async () => {
        // 从内网白名单 IP 访问时服务端拿到的就是这个身份，谁都能"登录"成它。
        delete process.env.OPS_REVIEW_AUTH_READY;
        const r = await request(appWith(identity.requireVerifiedHuman))
            .get('/protected').set('Cookie', cookieFor(MOCK_USER));
        expect(r.status).toBe(403);
        expect(r.body.error).toBe('REVIEW_AUTH_BYPASS_MOCK');
    });

    test('未设开关 + 没有登录态 → 401，不是 403', async () => {
        delete process.env.OPS_REVIEW_AUTH_READY;
        const r = await request(appWith(identity.requireVerifiedHuman)).get('/protected');
        expect(r.status).toBe(401);
        expect(r.body.error).toBe('UNAUTHENTICATED');
    });

    test('开关硬关（0）→ 真实登录也拦，返回 REVIEW_AUTH_NOT_READY', async () => {
        process.env.OPS_REVIEW_AUTH_READY = '0';
        const r = await request(appWith(identity.requireVerifiedHuman))
            .get('/protected').set('Cookie', cookieFor(REAL_USER));
        expect(r.status).toBe(403);
        expect(r.body.error).toBe('REVIEW_AUTH_NOT_READY');
    });

    test('开关强行放行（1）→ 即便是 mock 身份也放行（测试/调试用）', async () => {
        process.env.OPS_REVIEW_AUTH_READY = '1';
        const r = await request(appWith(identity.requireVerifiedHuman))
            .get('/protected').set('Cookie', cookieFor(MOCK_USER));
        expect(r.status).toBe(200);
    });
});

describe('identity_guard · isVerifiedLoginReady 判定规则', () => {
    test('工号必须是纯数字，非数字的主体不算已验证', () => {
        expect(identity.isVerifiedIdentity({ username: 'x', userid: 'abc' })).toBe(false);
        expect(identity.isVerifiedIdentity({ username: 'x', name: 'editor-1' })).toBe(false);
        expect(identity.isVerifiedIdentity({ username: '郝伟', userid: '59032' })).toBe(true);
    });

    test('bypass mock 永远不算已验证', () => {
        expect(identity.isBypassMockUser({ username: 'test', userid: '99999' })).toBe(true);
        expect(identity.isVerifiedIdentity({ username: 'test', userid: '99999' })).toBe(false);
    });

    test('没有用户名不算已验证', () => {
        expect(identity.isVerifiedIdentity({ userid: '59032' })).toBe(false);
        expect(identity.isVerifiedIdentity(null)).toBe(false);
    });
});
