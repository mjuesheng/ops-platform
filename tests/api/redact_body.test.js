'use strict';

/**
 * 访问日志的请求体脱敏（redact_body.js）。
 *
 * 这段逻辑出过一次**真实泄漏**：凭据接口用 `secret` 字段，而老的实现只逐项
 * 列举了 password / ssh_password / token，于是明文直接写进了
 * /var/log/dfx-ops-console/dfx-ops-console.log。这组用例就是防止再犯。
 */
const { redactBody } = require('../../Service/api_server/redact_body');

describe('redactBody —— 凭据字段打码', () => {
    test('secret 会被打码（曾漏掉的字段）', () => {
        const out = redactBody({ provider: 'gitlab', host: 'g.com', secret: 'glpat-REAL' });
        expect(out.secret).toBe('***');
        expect(out.provider).toBe('gitlab');
        expect(out.host).toBe('g.com');
        expect(JSON.stringify(out)).not.toContain('glpat-REAL');
    });

    test('历史字段仍然打码', () => {
        const out = redactBody({ password: 'p', ssh_password: 'sp', token: 't' });
        expect(out).toEqual({ password: '***', ssh_password: '***', token: '***' });
    });

    test('各种命名变体都覆盖', () => {
        const out = redactBody({
            passwd: 'a', pwd: 'b', client_secret: 'c', credential: 'd',
            api_key: 'e', apiKey: 'f', private_key: 'g', access_key: 'h',
            Authorization: 'Bearer x', Cookie: 'sid=1', session: 's',
        });
        Object.values(out).forEach(v => expect(v).toBe('***'));
    });

    test('名字里含 token/secret 的组合也会打码', () => {
        const out = redactBody({ qianliu_secret: 'a', gitlab_token: 'b', myToken: 'c' });
        Object.values(out).forEach(v => expect(v).toBe('***'));
    });

    test('嵌套对象里的凭据也打码', () => {
        const out = redactBody({ auth: { token: 'inner', user: 'u' } });
        expect(out.auth.token).toBe('***');
        expect(out.auth.user).toBe('u');
    });

    test('数组元素里的凭据也打码', () => {
        const out = redactBody({ items: [{ api_key: 'k' }, { private_key: 'pk' }] });
        expect(out.items[0].api_key).toBe('***');
        expect(out.items[1].private_key).toBe('***');
    });

    test('普通字段不受影响（避免过度打码把日志打废）', () => {
        const out = redactBody({
            name: 'ok', count: 3, host: 'g.com', user: 'u',
            label: '日常', scope: 'read', is_default: true,
        });
        expect(out).toEqual({
            name: 'ok', count: 3, host: 'g.com', user: 'u',
            label: '日常', scope: 'read', is_default: true,
        });
    });

    test('空值不打码——日志里要能看出"没传"', () => {
        const out = redactBody({ secret: '', token: null });
        expect(out.secret).toBe('');
        expect(out.token).toBeNull();
    });

    test('不修改入参', () => {
        const body = { secret: 'keep-me' };
        redactBody(body);
        expect(body.secret).toBe('keep-me');
    });

    test('原始类型与 null 原样返回', () => {
        expect(redactBody(null)).toBeNull();
        expect(redactBody('text')).toBe('text');
        expect(redactBody(42)).toBe(42);
        expect(redactBody(undefined)).toBeUndefined();
    });

    test('超深嵌套不会被无限递归', () => {
        let deep = { secret: 'x' };
        for (let i = 0; i < 20; i += 1) deep = { child: deep };
        expect(() => redactBody(deep)).not.toThrow();
    });

    test('真实凭据接口的请求体整体不泄漏明文', () => {
        const body = {
            provider: 'gitlab',
            host: 'git-common-shenma.sangfor.com.cn',
            secret: 'glpat-abcdefghijklmnop',
            label: '日常',
            scope: 'read',
            is_default: true,
        };
        const serialized = JSON.stringify(redactBody(body));
        expect(serialized).not.toContain('glpat-');
        expect(serialized).toContain('git-common-shenma.sangfor.com.cn');
        expect(serialized).toContain('日常');
    });
});
