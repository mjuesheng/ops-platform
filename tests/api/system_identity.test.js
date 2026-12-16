'use strict';

/**
 * 平台可暴露字段（Service/dfx_platform/inject/system_identity.js）。
 *
 * 关键约束：aTrust 用户对象字段不少，但**只有白名单里的能下发到执行机**。
 * 模板写了白名单外的字段必须被拒，否则等于给执行机开了一条读任意用户字段的路。
 */

const si = require('../../Service/dfx_platform/inject/system_identity');

// 一份典型的 aTrust 身份（auth.js 归一化后的形状）
const ID = { userid: '59032', username: '郝伟', group: 'dfx/ops', desc: '某描述' };

describe('白名单', () => {
    test('暴露的是姓名/工号/邮箱/组四个安全字段', () => {
        expect(si.exposedFields().sort()).toEqual(
            ['employee_email', 'employee_group', 'employee_id', 'employee_name']);
    });

    test('白名单外的字段一律不认', () => {
        ['password', 'token', 'userid', 'desc', '', null, undefined, 'constructor']
            .forEach(f => expect(si.isExposedField(f)).toBe(false));
    });

    test('原型链上的键不会被误认（防 __proto__ 之类）', () => {
        expect(si.isExposedField('__proto__')).toBe(false);
        expect(si.isExposedField('toString')).toBe(false);
    });
});

describe('valueOf · 取值', () => {
    test('姓名 / 工号 / 邮箱 / 组', () => {
        expect(si.valueOf('employee_name', ID)).toBe('郝伟');
        expect(si.valueOf('employee_id', ID)).toBe('59032');
        expect(si.valueOf('employee_email', ID)).toBe('59032@sangfor.com');
        expect(si.valueOf('employee_group', ID)).toBe('dfx/ops');
    });

    test('没有姓名时用工号兜底（至少不是机器账号）', () => {
        expect(si.valueOf('employee_name', { userid: '59032' })).toBe('59032');
        expect(si.valueOf('employee_name', { name: '59032' })).toBe('59032');
    });

    test('邮箱用工号拼，不用姓名（姓名可能重名或含空格）', () => {
        expect(si.valueOf('employee_email', { userid: '59032', username: '郝 伟' }))
            .toBe('59032@sangfor.com');
    });

    test('取不到就返回空串，不报错', () => {
        expect(si.valueOf('employee_email', {})).toBe('');
        expect(si.valueOf('employee_name', {})).toBe('');
        expect(si.valueOf('employee_group', {})).toBe('');
        expect(si.valueOf('employee_name', null)).toBe('');
    });

    test('白名单外的字段返回空串（不会意外泄出 desc 之类）', () => {
        expect(si.valueOf('desc', ID)).toBe('');
        expect(si.valueOf('password', ID)).toBe('');
    });

    test('空白被去掉', () => {
        expect(si.valueOf('employee_name', { username: '  郝伟  ' })).toBe('郝伟');
    });
});

describe('literalsFor · 按模板声明算值', () => {
    const REQ = [
        { env_var: 'OPS_USER_NAME', source: 'platform', platform: 'employee_name' },
        { env_var: 'OPS_USER_EMAIL', source: 'platform', platform: 'employee_email' },
        { env_var: 'OPS_WIKI_TOKEN', source: 'credential' },
    ];

    test('只算 source=platform 的，credential 的不碰', () => {
        const l = si.literalsFor(REQ, ID);
        expect(l).toEqual({
            OPS_USER_NAME: '郝伟',
            OPS_USER_EMAIL: '59032@sangfor.com',
        });
    });

    test('platform 字段不在白名单 → 不产出（由注入层报错）', () => {
        const l = si.literalsFor([
            { env_var: 'BAD', source: 'platform', platform: 'password' },
        ], ID);
        expect(l).toEqual({});
    });

    test('取不到值 → 不放进结果（注入层据此报 EMPTY_LITERAL）', () => {
        const l = si.literalsFor([
            { env_var: 'OPS_USER_NAME', source: 'platform', platform: 'employee_name' },
        ], {});
        expect(l).toEqual({});
    });

    test('没声明 platform / 空列表 → 空对象', () => {
        expect(si.literalsFor([], ID)).toEqual({});
        expect(si.literalsFor(undefined, ID)).toEqual({});
        expect(si.literalsFor([{ env_var: 'X', source: 'credential' }], ID)).toEqual({});
    });

    test('老数据没有 source 字段 → 当成 credential，不产出', () => {
        expect(si.literalsFor([{ env_var: 'X', platform: 'employee_name' }], ID)).toEqual({});
    });
});
