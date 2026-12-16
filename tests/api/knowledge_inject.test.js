'use strict';

/**
 * 凭据 → 执行机环境变量注入（两层模型）。
 *
 * 设计要点（这些测试就是在钉住它们）：
 *  1. **模板只声明变量**（`required`），**使用方只为这些变量选凭据**（`bindings`）。
 *     平台不认识具体技能；技能读变量名，不需要知道平台。
 *  2. 模板声明了但没绑定 → `NO_BINDING`（是"还没填"，不是配错）；
 *     绑了但凭据查不到 → `NO_CREDENTIAL`。两者必须分开，处置方式不同。
 *  3. 一条失败**不该拖垮其它条**——否则一个没填把整台机器废掉。
 *  4. 返回给上层的对象**不含任何明文**。
 *  5. 执行机上写的是一个带标记的托管块，块外内容原样保留；
 *     重复注入整块替换，不会长出第二个块。
 */

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../Service/api_server/modules/ssh', () => ({
    execCommand: jest.fn(),
    writeRemoteFile: jest.fn(),
}));

jest.mock('../../config', () => {
    const actual = jest.requireActual('../../config');
    return {
        ...actual,
        loadKnowledgeInjectConfig: () => ({
            knowledge_inject: {
                codex_home: '/root/.codex',
                restart_agent: true,
                cs_cloud_bin: '/root/.costrict/bin/cs-cloud',
            },
        }),
        loadShenmaConfig: () => ({ ssh_port: 22, ssh_timeout_ms: 20000 }),
    };
});

const ssh = require('../../Service/api_server/modules/ssh');
const credentialStore = require('../../Service/dfx_platform/credential_store');
const ki = require('../../Service/dfx_platform/knowledge_inject');

const REAL_TOML = `model = "DeepSeek-V4.1-Flash"

[model_providers.costrict]
name = "CoStrict"

[projects."/root"]
trust_level = "trusted"
`;

/** 模板声明：这组技能要两个变量。注意**没有任何凭据信息**。 */
const REQUIRED = [
    { env_var: 'OPS_WIKI_TOKEN', description: '经验库访问 token' },
    { env_var: 'OPS_CHECK_GIT_TOKEN', description: '检查库写入 token' },
];

/** 使用方为它们各选了一条凭据。 */
const BINDINGS = [
    { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'git-common-shenma.sangfor.com.cn', label: '' },
    { env_var: 'OPS_CHECK_GIT_TOKEN', provider: 'gitlab', host: 'git-common-shenma.sangfor.com.cn', label: '检查库' },
];

/** 按 host|label 返回不同凭据 */
function mockCreds(map) {
    return jest.spyOn(credentialStore, 'find').mockImplementation(async (host, opts) => {
        const key = `${host}|${(opts && opts.label) || ''}`;
        return map[key] || null;
    });
}

/**
 * 让 execCommand 模拟真实执行机：读配置返回"已被写入的内容"。
 *
 * 顺序是 cat（读现状）→ scp 写 → chmod → cat（回读）→ restart-agent，
 * 所以回读那次要返回 writeRemoteFile 收到的内容，否则会被判成没写进去。
 */
function mockRemote({ existing = REAL_TOML, restartRc = 0 } = {}) {
    let catCount = 0;
    ssh.execCommand.mockImplementation(async (_ip, _u, _p, cmd) => {
        const c = String(cmd);
        if (c.includes('restart-agent')) return { code: restartRc, output: `rc=${restartRc}`, error: null };
        if (c.startsWith('cat')) {
            catCount += 1;
            if (catCount === 1) return { code: 0, output: existing, error: null };
            const w = ssh.writeRemoteFile.mock.calls.length
                ? ssh.writeRemoteFile.mock.calls[ssh.writeRemoteFile.mock.calls.length - 1][4]
                : existing;
            return { code: 0, output: w, error: null };
        }
        return { code: 0, output: '', error: null };
    });
}

beforeEach(() => {
    jest.restoreAllMocks();
    ssh.execCommand.mockReset();
    ssh.writeRemoteFile.mockReset();
    ssh.writeRemoteFile.mockResolvedValue({ code: 0, output: 'OK', error: null });
    mockRemote();
});

describe('tomlString：值里的特殊字符要正确转义', () => {
    test('引号与反斜杠', () => {
        expect(ki.tomlString('a"b\\c')).toBe('"a\\"b\\\\c"');
    });
    test('普通 token 原样', () => {
        expect(ki.tomlString('glpat-AbC_123-x')).toBe('"glpat-AbC_123-x"');
    });
    test('换行与控制字符不落到裸字节', () => {
        expect(ki.tomlString('a\nb')).toBe('"a\\nb"');
        expect(ki.tomlString('a\tb')).toBe('"a\\tb"');
        expect(ki.tomlString('a\x01b')).toBe('"a\\u0001b"');
    });
});

describe('托管块：只动自己那一块', () => {
    const A = { env_var: 'OPS_WIKI_TOKEN', secret: 'T1' };
    const B = { env_var: 'OPS_CHECK_GIT_TOKEN', secret: 'T2' };

    test('多条一起写进同一张表', () => {
        const out = ki.upsertManagedBlock(REAL_TOML, [A, B]);
        expect(out).toContain('OPS_WIKI_TOKEN = "T1"');
        expect(out).toContain('OPS_CHECK_GIT_TOKEN = "T2"');
        expect((out.match(/\[shell_environment_policy\.set\]/g) || []).length).toBe(1);
    });

    test('块外内容一字不改', () => {
        const out = ki.upsertManagedBlock(REAL_TOML, [A]);
        expect(out.startsWith(REAL_TOML.trimEnd())).toBe(true);
        expect(out).toContain('[model_providers.costrict]');
        expect(out).toContain('[projects."/root"]');
    });

    test('重复注入整块替换，不会长出第二个块', () => {
        const once = ki.upsertManagedBlock(REAL_TOML, [A, B]);
        const twice = ki.upsertManagedBlock(once, [{ env_var: 'OPS_WIKI_TOKEN', secret: 'T9' }]);
        expect((twice.match(/managed, do not edit/g) || []).length).toBe(1);
        // 模板删掉 B 之后，B 不该残留在配置里
        expect(twice).toContain('OPS_WIKI_TOKEN = "T9"');
        expect(twice).not.toContain('OPS_CHECK_GIT_TOKEN');
        expect(twice).not.toContain('T1');
    });

    test('摘块后回到原样', () => {
        const out = ki.upsertManagedBlock(REAL_TOML, [A, B]);
        const back = ki.stripManagedBlock(out);
        expect(back).not.toContain('managed');
        expect(back).not.toContain('OPS_WIKI_TOKEN');
        expect(back).toContain('[projects."/root"]');
        // 幂等：没有块时再摘一次内容不变
        expect(ki.stripManagedBlock(back)).toBe(back);
    });

    test('readManagedVars 只给变量名，不给值', () => {
        const out = ki.upsertManagedBlock(REAL_TOML, [A, B]);
        expect(ki.readManagedVars(out)).toEqual(['OPS_WIKI_TOKEN', 'OPS_CHECK_GIT_TOKEN']);
    });

    test('没有托管块时 readManagedVars 为空', () => {
        expect(ki.readManagedVars(REAL_TOML)).toEqual([]);
    });

    test('用户自己写了同一张表 → 拒绝写入，不制造重复表头', () => {
        // 曾经的做法是"整块追加，块外内容原样保留"，结果同一张表出现两遍，
        // TOML 禁止重复定义，codex 直接起不来。宁可失败也不能写坏。
        const withUser = REAL_TOML + '\n[shell_environment_policy.set]\nMY_VAR = "x"\n';
        expect(() => ki.upsertManagedBlock(withUser, [A])).toThrow(/已存在 \[shell_environment_policy\.set\]/);
        try {
            ki.upsertManagedBlock(withUser, [A]);
        } catch (e) {
            expect(e.code).toBe('FOREIGN_TABLE');
        }
    });
});

describe('历史标记：改过名字的块也必须认得（这次事故的根因）', () => {
    const A = { env_var: 'OPS_WIKI_TOKEN', secret: 'T1' };
    const LEGACY_BLOCK = [
        ki.LEGACY_MARKERS[0].begin,
        '[shell_environment_policy.set]',
        'OPS_WIKI_TOKEN = "OLD"',
        ki.LEGACY_MARKERS[0].end,
        '',
    ].join('\n');

    test('只有历史标记的块时，认得出来是「我的」', () => {
        const text = REAL_TOML + '\n' + LEGACY_BLOCK;
        const blocks = ki.findManagedBlocks(text);
        expect(blocks).toHaveLength(1);
        expect(blocks[0].legacy).toBe(true);
    });

    test('替换时把历史块一并吞掉，不会留下第二份表头', () => {
        const text = REAL_TOML + '\n' + LEGACY_BLOCK;
        const out = ki.upsertManagedBlock(text, [A]);
        expect((out.match(/\[shell_environment_policy\.set\]/g) || []).length).toBe(1);
        expect(out).not.toContain(ki.LEGACY_MARKERS[0].begin);
        expect(out).toContain('OPS_WIKI_TOKEN = "T1"');
        expect(out).not.toContain('OLD');
        expect(out).toContain('[model_providers.costrict]');
    });

    test('新旧两块同时存在（本次事故现场）→ 收敛成一块', () => {
        const both = REAL_TOML + '\n' + LEGACY_BLOCK + '\n'
            + ki.upsertManagedBlock('', [A]).trimEnd() + '\n';
        // 现场确认：两块、同一张表、值相同
        expect((both.match(/\[shell_environment_policy\.set\]/g) || []).length).toBe(2);
        const out = ki.upsertManagedBlock(both, [{ env_var: 'OPS_WIKI_TOKEN', secret: 'NEW' }]);
        expect((out.match(/\[shell_environment_policy\.set\]/g) || []).length).toBe(1);
        expect(out).toContain('NEW');
        expect(out).not.toContain('OLD');
        // TOML 层面可解析（表头唯一）
        expect(out).toContain('[projects."/root"]');
    });

    test('findManagedBlocks 找出全部块，不只第一块', () => {
        const text = REAL_TOML + '\n' + LEGACY_BLOCK + '\n' + ki.upsertManagedBlock('', [A]);
        expect(ki.findManagedBlocks(text)).toHaveLength(2);
    });

    test('只有开头没结尾的坏标记不当成自己的块', () => {
        const broken = REAL_TOML + '\n' + ki.LEGACY_MARKERS[0].begin + '\n[shell_environment_policy.set]\n';
        expect(ki.findManagedBlocks(broken)).toHaveLength(0);
        // 表头在，但不是完整的托管块 → 会被判成"别人的表"，拒绝写入
        expect(ki.hasForeignTable(broken)).toBe(true);
    });

    test('readManagedVars 跨多个块去重', () => {
        const text = REAL_TOML + '\n' + LEGACY_BLOCK + '\n' + ki.upsertManagedBlock('', [A]);
        expect(ki.readManagedVars(text)).toEqual(['OPS_WIKI_TOKEN']);
    });

    test('stripManagedBlock 把历史块也摘干净', () => {
        const text = REAL_TOML + '\n' + LEGACY_BLOCK;
        const out = ki.stripManagedBlock(text);
        expect(out).not.toContain('shell_environment_policy');
        expect(out).toContain('[projects."/root"]');
    });
});

describe('resolveEntries：模板驱动，不绑定不算错', () => {
    test('模板要求两个、只绑了一个：另一个是 NO_BINDING', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'S', username: 'oauth2' } });
        const r = await ki.resolveEntries(REQUIRED, [BINDINGS[0]], '59032');
        expect(r.map(e => e.env_var)).toEqual(['OPS_WIKI_TOKEN', 'OPS_CHECK_GIT_TOKEN']);
        expect(r[0].ok).toBe(true);
        expect(r[1].ok).toBe(false);
        expect(r[1].code).toBe('NO_BINDING');
        // 未绑定的那条不应去查库
        expect(credentialStore.find).toHaveBeenCalledTimes(1);
    });

    test('绑了但凭据查不到：NO_CREDENTIAL，且带上是哪条 host/label', async () => {
        mockCreds({});
        const r = await ki.resolveEntries(REQUIRED, BINDINGS, '59032');
        expect(r[0].code).toBe('NO_CREDENTIAL');
        expect(r[1].code).toBe('NO_CREDENTIAL');
        expect(r[1].label).toBe('检查库');
        expect(r[0].message).toContain('git-common-shenma.sangfor.com.cn');
    });

    test('遮蔽凭据标 shared，明文只在 secret 字段里', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'S', shared: true } });
        const r = await ki.resolveEntries([REQUIRED[0]], [BINDINGS[0]], '59032');
        expect(r[0].shared).toBe(true);
        expect(r[0].secret).toBe('S');
    });

    test('查库异常只影响那一条（LOOKUP_FAILED）', async () => {
        jest.spyOn(credentialStore, 'find').mockRejectedValue(new Error('db down'));
        const r = await ki.resolveEntries(REQUIRED, BINDINGS, '59032');
        expect(r[0].code).toBe('LOOKUP_FAILED');
        expect(r[0].message).toContain('db down');
    });
});

describe('resolveEntries：字面值（平台直接给值，不查凭据）', () => {
    const IDENT = [
        { env_var: 'OPS_USER_NAME', description: '提交人姓名（平台登录态注入）' },
        { env_var: 'OPS_USER_EMAIL', description: '提交人邮箱（平台登录态注入）' },
    ];

    test('给了字面值就直通，不碰凭据表', async () => {
        const find = mockCreds({});
        const r = await ki.resolveEntries(IDENT, [], '59032', {
            OPS_USER_NAME: '郝伟', OPS_USER_EMAIL: '59032@sangfor.com',
        });
        expect(r.every(e => e.ok)).toBe(true);
        expect(r.map(e => e.secret)).toEqual(['郝伟', '59032@sangfor.com']);
        expect(r.every(e => e.provider === 'literal')).toBe(true);
        expect(find).not.toHaveBeenCalled();
    });

    test('字面值不需要绑定；没给值的那条才报 NO_BINDING', async () => {
        mockCreds({});
        const r = await ki.resolveEntries(IDENT, [], '59032', { OPS_USER_NAME: '郝伟' });
        expect(r[0].code).toBeNull();
        expect(r[1].code).toBe('NO_BINDING');
    });

    test('字面值为空串 → EMPTY_LITERAL（不静默当成功）', async () => {
        mockCreds({});
        const r = await ki.resolveEntries([IDENT[0]], [], '1', { OPS_USER_NAME: '   ' });
        expect(r[0].ok).toBe(false);
        expect(r[0].code).toBe('EMPTY_LITERAL');
    });

    test('同一变量既绑了凭据又给了字面值 → 字面值优先（平台权威）', async () => {
        const find = mockCreds({
            'git-common-shenma.sangfor.com.cn|': { secret: 'FROM_DB', username: 'oauth2' },
        });
        const r = await ki.resolveEntries(
            [{ env_var: 'OPS_WIKI_TOKEN' }], [BINDINGS[0]], '59032',
            { OPS_WIKI_TOKEN: 'FROM_PLATFORM' }
        );
        expect(r[0].secret).toBe('FROM_PLATFORM');
        expect(r[0].host).toBe('');
        expect(find).not.toHaveBeenCalled();
    });

    test('没给 literals 时行为与从前完全一致', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'S', username: 'oauth2' } });
        const r = await ki.resolveEntries([REQUIRED[0]], [BINDINGS[0]], '59032');
        expect(r[0].ok).toBe(true);
        expect(r[0].secret).toBe('S');
        expect(r[0].literal).toBeFalsy();
    });
});

describe('resolveEntries：来源 platform（平台按登录态给值）', () => {
    const REQ = [
        { env_var: 'OPS_USER_NAME', description: '姓名', source: 'platform', platform: 'employee_name' },
    ];

    test('给了字面值 → ok，provider=platform，不碰凭据表', async () => {
        const find = mockCreds({});
        const r = await ki.resolveEntries(REQ, [], '59032', { OPS_USER_NAME: '郝伟' });
        expect(r[0].ok).toBe(true);
        expect(r[0].secret).toBe('郝伟');
        expect(r[0].provider).toBe('platform');
        expect(r[0].platform).toBe('employee_name');
        expect(find).not.toHaveBeenCalled();
    });

    test('不需要绑定：没绑凭据也不报 NO_BINDING', async () => {
        mockCreds({});
        const r = await ki.resolveEntries(REQ, [], '59032', { OPS_USER_NAME: '郝伟' });
        expect(r[0].code).toBeNull();
    });

    test('字段不在白名单 → UNKNOWN_PLATFORM_FIELD（不是 NO_BINDING）', async () => {
        mockCreds({});
        const r = await ki.resolveEntries(
            [{ env_var: 'BAD', source: 'platform', platform: 'password' }], [], '1', {});
        expect(r[0].ok).toBe(false);
        expect(r[0].code).toBe('UNKNOWN_PLATFORM_FIELD');
        expect(r[0].message).toContain('employee_name'); // 提示可用字段
    });

    test('声明 platform 但没写字段名 → NO_PLATFORM_FIELD', async () => {
        mockCreds({});
        const r = await ki.resolveEntries(
            [{ env_var: 'BAD', source: 'platform' }], [], '1', {});
        expect(r[0].code).toBe('NO_PLATFORM_FIELD');
    });

    test('字段合法但取不到值 → EMPTY_LITERAL（不静默成功）', async () => {
        mockCreds({});
        const r = await ki.resolveEntries(REQ, [], '59032', {});
        expect(r[0].ok).toBe(false);
        expect(r[0].code).toBe('EMPTY_LITERAL');
    });
});

describe('inject：按模板逐个变量注入', () => {
    test('两个都取到 → 都写进去，返回里没有明文', async () => {
        mockCreds({
            'git-common-shenma.sangfor.com.cn|': { secret: 'SEC_A', username: 'oauth2', label: 'default' },
            'git-common-shenma.sangfor.com.cn|检查库': { secret: 'SEC_B', username: 'oauth2', label: '检查库' },
        });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: REQUIRED, bindings: BINDINGS,
        });
        expect(r.injected).toBe(true);
        expect(r.code).toBe(null);
        expect(r.entries.map(e => e.env_var)).toEqual(['OPS_WIKI_TOKEN', 'OPS_CHECK_GIT_TOKEN']);
        expect(r.entries.every(e => e.ok)).toBe(true);
        expect(r.message).toContain('2/2');
        // 明文绝不外泄
        expect(JSON.stringify(r)).not.toContain('SEC_A');
        expect(JSON.stringify(r)).not.toContain('SEC_B');
        const written = ssh.writeRemoteFile.mock.calls[0][4];
        expect(written).toContain('OPS_WIKI_TOKEN = "SEC_A"');
        expect(written).toContain('OPS_CHECK_GIT_TOKEN = "SEC_B"');
    });

    test('platform 条目对外回传 value；凭据条目 value 恒为 null', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'SEC_A', username: 'oauth2' } });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [
                ...REQUIRED,
                { env_var: 'OPS_USER_NAME', source: 'platform', platform: 'employee_name' },
            ],
            bindings: [BINDINGS[0]], literals: { OPS_USER_NAME: '郝伟' },
        });
        const byVar = Object.fromEntries(r.entries.map(e => [e.env_var, e]));
        // 身份字段本来就在页面上，回传给人看到底注入了什么
        expect(byVar.OPS_USER_NAME.value).toBe('郝伟');
        // 凭据类的明文绝不回传
        expect(byVar.OPS_WIKI_TOKEN.value).toBeNull();
        expect(JSON.stringify(r.entries)).not.toContain('SEC_A');
    });

    test('模板要求两个、只绑一个 → 仍注入绑好的那个，另一个报 NO_BINDING', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'SEC_A', username: 'oauth2' } });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: REQUIRED, bindings: [BINDINGS[0]],
        });
        // injected 的含义是"模板要的全都在"。只完成一半不算——否则页面会显示
        // 一台"已注入"却只有一个变量的执行机，用户不会去看第二条
        expect(r.injected).toBe(false);
        expect(r.entries[0].ok).toBe(true);
        expect(r.entries[1].ok).toBe(false);
        expect(r.entries[1].code).toBe('NO_BINDING');
        expect(r.message).toContain('1/2');
        const written = ssh.writeRemoteFile.mock.calls[0][4];
        expect(written).toContain('OPS_WIKI_TOKEN');
        expect(written).not.toContain('OPS_CHECK_GIT_TOKEN');
    });

    test('绑了但凭据查不到 → 其它条照常注入，失败那条单独报 NO_CREDENTIAL', async () => {
        mockCreds({
            'git-common-shenma.sangfor.com.cn|': { secret: 'SEC_A', username: 'oauth2' },
            // 检查库 那条没有
        });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: REQUIRED, bindings: BINDINGS,
        });
        // 一条成功一条失败：整体不算注入完成，但成功那条确实写了
        expect(r.injected).toBe(false);
        expect(r.entries[0].ok).toBe(true);
        expect(r.entries[1].code).toBe('NO_CREDENTIAL');
    });

    test('一个都没绑定 → NO_BINDING，一个字节都不写、不重启', async () => {
        const spy = jest.spyOn(credentialStore, 'find');
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: REQUIRED, bindings: [],
        });
        expect(r.injected).toBe(false);
        expect(r.code).toBe('NO_BINDING');
        expect(r.message).toContain('一个都还没选凭据');
        expect(spy).not.toHaveBeenCalled();
        expect(ssh.writeRemoteFile).not.toHaveBeenCalled();
        expect(ssh.execCommand.mock.calls.some(c => String(c[3]).includes('restart-agent'))).toBe(false);
    });

    test('全绑了但全查不到 → ALL_FAILED（与"没填"区分开）', async () => {
        mockCreds({});
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: REQUIRED, bindings: BINDINGS,
        });
        expect(r.injected).toBe(false);
        expect(r.code).toBe('ALL_FAILED');
        expect(ssh.writeRemoteFile).not.toHaveBeenCalled();
    });

    test('模板没声明任何变量 → NO_REQUIREMENT，跳过注入（不是错误）', async () => {
        const spy = jest.spyOn(credentialStore, 'find');
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [], bindings: [],
        });
        expect(r.code).toBe('NO_REQUIREMENT');
        expect(spy).not.toHaveBeenCalled();
        expect(ssh.writeRemoteFile).not.toHaveBeenCalled();
    });

    test('缺主机/密码 → NO_HOST，连凭据都不查', async () => {
        const spy = jest.spyOn(credentialStore, 'find');
        const r = await ki.inject({ employeeId: '59032', required: REQUIRED, bindings: BINDINGS });
        expect(r.code).toBe('NO_HOST');
        expect(spy).not.toHaveBeenCalled();
    });

    test('注入成功后重启 codex（不动 daemon）', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]], restart: true,
        });
        expect(r.injected).toBe(true);
        expect(r.restarted).toBe(true);
        const restartCall = ssh.execCommand.mock.calls.find(c => String(c[3]).includes('restart-agent'));
        expect(restartCall).toBeTruthy();
        // 必须用 restart-agent，绝不能是整只 daemon 重启
        expect(String(restartCall[3])).not.toMatch(/systemctl|kill\s+-9|pkill/);
    });

    test('restart=false 时不重启，并说明"下次启动才生效"', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]], restart: false,
        });
        expect(r.injected).toBe(true);
        expect(r.restarted).toBe(false);
        expect(r.message).toContain('未重启');
        expect(ssh.execCommand.mock.calls.some(c => String(c[3]).includes('restart-agent'))).toBe(false);
    });

    test('回读缺变量 → VERIFY_FAILED（不谎报成功，也不重启）', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        ssh.execCommand.mockImplementation(async () => ({ code: 0, output: REAL_TOML, error: null }));
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]], restart: true,
        });
        expect(r.injected).toBe(false);
        expect(r.code).toBe('VERIFY_FAILED');
        expect(ssh.execCommand.mock.calls.some(c => String(c[3]).includes('restart-agent'))).toBe(false);
    });

    test('重启失败时如实说明，不把"已写入"说成"已生效"', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        mockRemote({ restartRc: 1 });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]], restart: true,
        });
        expect(r.injected).toBe(true);
        expect(r.restarted).toBe(false);
        expect(r.message).toContain('需手动重启');
    });

    test('写文件失败 → WRITE_FAILED，不抛出', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        ssh.writeRemoteFile.mockRejectedValue(new Error('scp: permission denied'));
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]], restart: true,
        });
        expect(r.injected).toBe(false);
        expect(r.code).toBe('WRITE_FAILED');
        expect(r.message).toContain('permission denied');
    });

    test('配置里有别人写的同一张表 → FOREIGN_TABLE，一个字节都不写、不重启', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        mockRemote({ existing: REAL_TOML + '\n[shell_environment_policy.set]\nMY_VAR = "x"\n' });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]], restart: true,
        });
        expect(r.injected).toBe(false);
        expect(r.code).toBe('FOREIGN_TABLE');
        expect(r.message).toContain('已存在');
        expect(ssh.writeRemoteFile).not.toHaveBeenCalled();
        expect(ssh.execCommand.mock.calls.some(c => String(c[3]).includes('restart-agent'))).toBe(false);
    });

    test('执行机上是历史标记的旧块 → 正常替换，不会写坏', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        const legacy = REAL_TOML + '\n' + [
            ki.LEGACY_MARKERS[0].begin,
            '[shell_environment_policy.set]',
            'OPS_WIKI_TOKEN = "OLD"',
            ki.LEGACY_MARKERS[0].end,
            '',
        ].join('\n');
        mockRemote({ existing: legacy });
        const r = await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]], restart: false,
        });
        expect(r.injected).toBe(true);
        const written = ssh.writeRemoteFile.mock.calls[0][4];
        expect((written.match(/\[shell_environment_policy\.set\]/g) || []).length).toBe(1);
    });

    test('写下去的是 600 权限', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        await ki.inject({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]], restart: false,
        });
        expect(ssh.execCommand.mock.calls.some(c => String(c[3]).includes('chmod 600'))).toBe(true);
    });
});

describe('status：只读，不写文件', () => {
    test('三层信息都给：逐变量结论 / 执行机上有的变量 / 配置文件路径', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        ssh.execCommand.mockResolvedValue({
            code: 0,
            output: ki.upsertManagedBlock(REAL_TOML, [{ env_var: 'OPS_WIKI_TOKEN', secret: 'A' }]),
            error: null,
        });
        const r = await ki.status({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: REQUIRED, bindings: BINDINGS,
        });
        // 第二个变量凭据查不到 → 整体不算"已注入"，但第一个是真的
        expect(r.injected).toBe(false);
        expect(r.present).toEqual(['OPS_WIKI_TOKEN']);
        expect(r.codex_config).toBe('/root/.codex/config.toml');
        expect(r.entries[0].ok).toBe(true);
        expect(r.entries[1].code).toBe('NO_CREDENTIAL');
        expect(ssh.writeRemoteFile).not.toHaveBeenCalled();
        // 只读接口同样不能回明文
        expect(JSON.stringify(r)).not.toContain('"A"');
    });

    test('status 的 platform 条目也回传 value（页面靠它显示实际值）', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        ssh.execCommand.mockResolvedValue({
            code: 0,
            output: ki.upsertManagedBlock(REAL_TOML, [{ env_var: 'OPS_WIKI_TOKEN', secret: 'A' }]),
            error: null,
        });
        const r = await ki.status({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [{ env_var: 'OPS_USER_ID', source: 'platform', platform: 'employee_id' }],
            bindings: [], literals: { OPS_USER_ID: '59032' },
        });
        expect(r.entries[0].value).toBe('59032');
    });

    test('执行机上没有托管块 → injected=false，但凭据可用性照样给', async () => {
        mockCreds({ 'git-common-shenma.sangfor.com.cn|': { secret: 'A', username: 'oauth2' } });
        ssh.execCommand.mockResolvedValue({ code: 0, output: REAL_TOML, error: null });
        const r = await ki.status({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [REQUIRED[0]], bindings: [BINDINGS[0]],
        });
        expect(r.injected).toBe(false);
        expect(r.present).toEqual([]);
        // 凭据有、只是执行机上没写 → 这是"待注入"，不是"没凭据"
        expect(r.entries[0].ok).toBe(false);
        expect(r.entries[0].code).toBe('NOT_WRITTEN');
        expect(r.entries[0].host).toBe(BINDINGS[0].host);
        expect(ssh.writeRemoteFile).not.toHaveBeenCalled();
    });

    test('模板没声明变量时仍读执行机（好让页面发现历史残留）', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 0,
            output: ki.upsertManagedBlock(REAL_TOML, [{ env_var: 'OLD_VAR', secret: 'A' }]),
            error: null,
        });
        const r = await ki.status({
            employeeId: '59032', cloudIp: '10.0.0.1', cloudPassword: 'p',
            required: [], bindings: [],
        });
        expect(r.entries).toEqual([]);
        expect(r.present).toEqual(['OLD_VAR']);
        // 模板不要求任何变量 ≠ "已注入"。有残留反而要提醒用户去清。
        expect(r.injected).toBe(false);
        expect(r.message).toContain('历史残留');
        expect(r.message).toContain('OLD_VAR');
    });

    test('执行机上有两个托管块（表被重复定义）→ 绝不能报已注入', async () => {
        // 事故现场：文件里有两块，块里确实有变量名，旧逻辑据此回答"已注入"，
        // 但 codex 因重复表头根本起不来
        const both = REAL_TOML + '\n' + [
            ki.LEGACY_MARKERS[0].begin,
            '[shell_environment_policy.set]',
            'OPS_WIKI_TOKEN = "DUP"',
            ki.LEGACY_MARKERS[0].end,
            '',
            ki.BLOCK_BEGIN,
            '[shell_environment_policy.set]',
            'OPS_WIKI_TOKEN = "DUP"',
            ki.BLOCK_END,
            '',
        ].join('\n');
        ssh.execCommand.mockResolvedValue({ code: 0, output: both, error: null });
        const r = await ki.status({
            cloudIp: '10.0.0.1', cloudPassword: 'p', required: [], bindings: [],
        });
        expect(r.injected).toBe(false);
        expect(r.code).toBe('DUPLICATE_BLOCK');
        expect(r.message).toContain('重复定义');
    });

    test('缺主机/密码 → NO_HOST', async () => {
        const r = await ki.status({ required: REQUIRED, bindings: BINDINGS });
        expect(r.code).toBe('NO_HOST');
    });

    test('读配置失败 → READ_FAILED，不抛出', async () => {
        ssh.execCommand.mockRejectedValue(new Error('connect timeout'));
        const r = await ki.status({
            cloudIp: '10.0.0.1', cloudPassword: 'p', required: [], bindings: [],
        });
        expect(r.code).toBe('READ_FAILED');
        expect(r.message).toContain('connect timeout');
    });
});

describe('revoke：只摘托管块', () => {
    test('写回的内容不含托管块，其它配置保留', async () => {
        const injected = ki.upsertManagedBlock(REAL_TOML, [{ env_var: 'OPS_WIKI_TOKEN', secret: 'T' }]);
        ssh.execCommand.mockResolvedValue({ code: 0, output: injected, error: null });
        const r = await ki.revoke({ cloudIp: '10.0.0.1', cloudPassword: 'p' });
        expect(r.injected).toBe(false);
        const written = ssh.writeRemoteFile.mock.calls[0][4];
        expect(written).not.toContain('OPS_WIKI_TOKEN');
        expect(written).toContain('[projects."/root"]');
    });

    test('缺主机 → NO_HOST，不写文件', async () => {
        const r = await ki.revoke({});
        expect(r.code).toBe('NO_HOST');
        expect(ssh.writeRemoteFile).not.toHaveBeenCalled();
    });
});
