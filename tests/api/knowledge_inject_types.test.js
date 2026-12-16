/**
 * 多类型注入的**组合行为**：类型分桶、逐桶隔离、重启归主流程。
 *
 * knowledge_inject.test.js 覆盖单类型（codex_env）的老行为；各 handler 的细节
 * 在 inject_*.test.js。这里只看主流程：当同一模板声明多种类型时，谁能拖累谁。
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
const agentBaseline = require('../../Service/dfx_platform/agent_baseline');
const ki = require('../../Service/dfx_platform/knowledge_inject');

jest.mock('../../Service/dfx_platform/agent_baseline', () => ({
    restartAgent: jest.fn().mockResolvedValue({ ok: true, message: '已重启 codex' }),
}));

const HOST = '10.0.0.7';
const PW = 'pw';
const EMP = '59032';

/** 内存里的远端"文件系统"，按路径存内容。 */
const remote = new Map();

/** 让 ssh 层模拟一个够用的执行机。 */
function fakeHost(opts = {}) {
    remote.clear();
    ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
        const out = (s) => ({ code: 0, output: s, error: '' });

        // fsguard.probePath
        if (cmd.startsWith('if [ -L')) {
            const m = /if \[ -L '([^']+)' \]/.exec(cmd);
            const p = m ? m[1] : '';
            if (!remote.has(p)) return out('kind=none');
            return out('kind=file\nmode=600 size=10');
        }
        if (cmd.includes('mkdir -p')) return out('rc=0');
        if (cmd.includes('cp -p')) return out('');
        if (cmd.includes('chmod 600')) return out('');
        if (cmd.includes('pgrep -f')) return out(opts.codexPid || '');
        if (cmd.includes('/environ')) {
            const m = /grep -c '\^([A-Za-z_]\w*)=/.exec(cmd);
            return out((opts.liveVars || []).includes(m && m[1]) ? '1' : '0');
        }
        // git
        if (cmd.includes('git config --global --get credential.helper')) {
            return out(opts.gitHelper ? `${opts.gitHelper}\nrc=0` : 'rc=1');
        }
        if (/git config --global credential\.helper store/.test(cmd)) return out('rc=0');
        if (cmd.includes('git credential fill')) {
            const m = /host='([^']+)'/.exec(cmd);
            const host = m ? m[1] : '';
            const line = (remote.get('home/.git-credentials') || '').split('\n')
                .find(l => l.includes('@' + host));
            if (!line || opts.gitFillFails) return out('');
            const mm = /^[a-z]+:\/\/([^:]+):([^@]+)@/.exec(line);
            return out(`protocol=https\nhost=${host}\nusername=${mm[1]}\npassword=${mm[2]}\n`);
        }
        // 通配读取
        if (cmd.startsWith('cat ')) {
            const m = /cat '([^']+)'/.exec(cmd);
            return out(remote.get(m ? m[1] : '') || '');
        }
        if (cmd.includes('rm -f')) {
            const m = /rm -f '([^']+)'/.exec(cmd);
            if (m) remote.delete(m[1]);
            return out('rc=0');
        }
        if (cmd.includes('sha256sum')) {
            const m = /sha256sum '([^']+)'/.exec(cmd);
            const content = remote.get(m ? m[1] : '') || '';
            const h = require('crypto').createHash('sha256').update(content, 'utf8').digest('hex');
            return out(`${h}\n600`);
        }
        if (/restart-agent|cs-cloud/.test(cmd)) return out('rc=0');
        return out('');
    });
    // codex config 与 git-credentials 用同一个远端映射
    const origWrite = ssh.writeRemoteFile;
    origWrite.mockImplementation(async (_h, _u, _p, path, content) => {
        const key = path.startsWith('/') ? path : path;
        remote.set(key, content);
    });
}

/** 让凭据查询按 host 返回不同 token。 */
function fakeCreds(map) {
    jest.spyOn(credentialStore, 'find').mockImplementation(async (host) => {
        const v = map[host];
        if (!v) return null;
        return { secret: v.secret, username: v.username || 'oauth2', owner_id: v.owner || '' };
    });
}

beforeEach(() => {
    ssh.execCommand.mockReset();
    ssh.writeRemoteFile.mockReset();
    credentialStore.find = jest.fn();
    agentBaseline.restartAgent.mockClear();
    agentBaseline.restartAgent.mockResolvedValue({ ok: true, message: '已重启 codex' });
});

describe('按类型分桶', () => {
    test('三种类型同时注入：各走各的落点', async () => {
        fakeHost();
        fakeCreds({
            'wiki.internal': { secret: 'WIKI' },
            'gitlab.internal': { secret: 'GIT' },
        });
        const required = [
            { env_var: 'OPS_WIKI_TOKEN', type: 'codex_env' },
            { env_var: 'OPS_FILE_TOKEN', type: 'file', path: '/root/.ops-experience/token' },
            { env_var: 'OPS_GIT_TOKEN', type: 'git_config' },
        ];
        const bindings = [
            { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'wiki.internal', label: '' },
            { env_var: 'OPS_FILE_TOKEN', provider: 'gitlab', host: 'wiki.internal', label: '' },
            { env_var: 'OPS_GIT_TOKEN', provider: 'gitlab', host: 'gitlab.internal', label: '' },
        ];
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, required, bindings, restart: false,
        });

        // codex_env 落到 config.toml
        expect(remote.get('/root/.codex/config.toml')).toContain('OPS_WIKI_TOKEN');
        // file 落到指定路径，内容是纯 secret
        expect(remote.get('/root/.ops-experience/token')).toBe('WIKI\n');
        // git 落到 .git-credentials
        expect(remote.get('"$HOME/.git-credentials"') || remote.get('$HOME/.git-credentials'))
            .toBeTruthy();

        // by_type 三种都有
        expect(Object.keys(r.by_type).sort()).toEqual(['codex_env', 'file', 'git_config']);
        expect(r.by_type.file.ok).toBe(1);
        expect(r.by_type.codex_env.ok).toBe(1);
    });

    test('by_type 汇总每类的进度', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [
                { env_var: 'X', type: 'codex_env' },
                { env_var: 'Y', type: 'file', path: '/root/y' },
            ],
            bindings: [{ env_var: 'X', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(r.by_type.codex_env).toMatchObject({ type: 'codex_env', count: 1, ok: 1 });
        // Y 没绑 → 不进任何桶，by_type 里没有 file
        expect(r.by_type.file).toBeUndefined();
        const y = r.entries.find(e => e.env_var === 'Y');
        expect(y.code).toBe('NO_BINDING');
    });

    test('entries 保持模板声明顺序（不按类型分组打乱）', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [
                { env_var: 'FIRST', type: 'git_config' },
                { env_var: 'SECOND', type: 'codex_env' },
                { env_var: 'THIRD', type: 'file', path: '/root/t' },
            ],
            bindings: [
                { env_var: 'FIRST', provider: 'gitlab', host: 'a.internal', label: '' },
                { env_var: 'SECOND', provider: 'gitlab', host: 'a.internal', label: '' },
                { env_var: 'THIRD', provider: 'gitlab', host: 'a.internal', label: '' },
            ],
        });
        expect(r.entries.map(e => e.env_var)).toEqual(['FIRST', 'SECOND', 'THIRD']);
    });
});

describe('逐桶隔离', () => {
    test('**一类失败不拖累其它类**：git helper 冲突时 codex 照常注入', async () => {
        fakeHost({ gitHelper: 'cache' });
        fakeCreds({
            'wiki.internal': { secret: 'WIKI' },
            'gitlab.internal': { secret: 'GIT' },
        });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [
                { env_var: 'OPS_WIKI_TOKEN', type: 'codex_env' },
                { env_var: 'OPS_GIT_TOKEN', type: 'git_config' },
            ],
            bindings: [
                { env_var: 'OPS_WIKI_TOKEN', provider: 'gitlab', host: 'wiki.internal', label: '' },
                { env_var: 'OPS_GIT_TOKEN', provider: 'gitlab', host: 'gitlab.internal', label: '' },
            ],
        });
        const wiki = r.entries.find(e => e.env_var === 'OPS_WIKI_TOKEN');
        const git = r.entries.find(e => e.env_var === 'OPS_GIT_TOKEN');
        expect(wiki.ok).toBe(true);
        expect(git.ok).toBe(false);
        expect(git.code).toBe('GIT_HELPER_CONFLICT');
        // 整体不算全注入，但确实有进展
        expect(r.injected).toBe(false);
        expect(r.message).toContain('1/2');
    });

    test('一类全部失败另一类全成功时，顶层 code 报失败那个的原因', async () => {
        fakeHost({ gitHelper: 'manager' });
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [
                { env_var: 'OK', type: 'file', path: '/root/ok' },
                { env_var: 'BAD', type: 'system_env' },
            ],
            bindings: [
                { env_var: 'OK', provider: 'gitlab', host: 'a.internal', label: '' },
                { env_var: 'BAD', provider: 'gitlab', host: 'a.internal', label: '' },
            ],
        });
        expect(r.entries.find(e => e.env_var === 'OK').ok).toBe(true);
        // system_env 写了文件但进程没拿到 → WRITTEN_NOT_LIVE，不算成功
        expect(r.entries.find(e => e.env_var === 'BAD').code).toBe('WRITTEN_NOT_LIVE');
        expect(r.injected).toBe(false);
    });
});

describe('重启归主流程', () => {
    test('codex_env 有改动 → 调 restartAgent（agent 级）', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: true,
            required: [{ env_var: 'V', type: 'codex_env' }],
            bindings: [{ env_var: 'V', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(r.restarted).toBe(true);
        expect(agentBaseline.restartAgent).toHaveBeenCalledWith(HOST, PW);
    });

    test('只有 file / git_config → **不重启**（命令级生效）', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: true,
            required: [{ env_var: 'F', type: 'file', path: '/root/f' }],
            bindings: [{ env_var: 'F', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
    });

    test('**system_env 需要 daemon 级重启 → 平台不自动做，只如实告知**', async () => {
        fakeHost({ codexPid: '7', liveVars: [] });
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: true,
            required: [{ env_var: 'S', type: 'system_env' }],
            bindings: [{ env_var: 'S', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(r.restarted).toBe(false);
        expect(r.restart_scope).toBe('daemon');
        expect(r.restart_message).toContain('daemon');
        expect(r.restart_message).toContain('中断');
        // 一次 restart-agent 都不该发
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
    });

    test('restart=false 时即使 codex_env 有改动也不重启', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [{ env_var: 'V', type: 'codex_env' }],
            bindings: [{ env_var: 'V', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(r.restarted).toBe(false);
        expect(r.message).toContain('下次启动');
        expect(agentBaseline.restartAgent).not.toHaveBeenCalled();
    });
});

describe('status 的多类型判据', () => {
    test('codex_env 与 file 都到各自最高档 → injected=true', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        // 先用 inject 把两台"机器"写到正确状态
        await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [
                { env_var: 'C', type: 'codex_env' },
                { env_var: 'F', type: 'file', path: '/root/f' },
            ],
            bindings: [
                { env_var: 'C', provider: 'gitlab', host: 'a.internal', label: '' },
                { env_var: 'F', provider: 'gitlab', host: 'a.internal', label: '' },
            ],
        });
        const st = await ki.status({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW,
            required: [
                { env_var: 'C', type: 'codex_env' },
                { env_var: 'F', type: 'file', path: '/root/f' },
            ],
            bindings: [
                { env_var: 'C', provider: 'gitlab', host: 'a.internal', label: '' },
                { env_var: 'F', provider: 'gitlab', host: 'a.internal', label: '' },
            ],
        });
        expect(st.entries.every(e => e.ok)).toBe(true);
        expect(st.injected).toBe(true);
    });

    test('**system_env 只写了文件 → 整体 injected 必须为 false**', async () => {
        fakeHost({ codexPid: '7', liveVars: [] });
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const req = [
            { env_var: 'C', type: 'codex_env' },
            { env_var: 'S', type: 'system_env' },
        ];
        const bind = [
            { env_var: 'C', provider: 'gitlab', host: 'a.internal', label: '' },
            { env_var: 'S', provider: 'gitlab', host: 'a.internal', label: '' },
        ];
        await ki.inject({ employeeId: EMP, cloudIp: HOST, cloudPassword: PW, required: req, bindings: bind, restart: false });
        const st = await ki.status({ employeeId: EMP, cloudIp: HOST, cloudPassword: PW, required: req, bindings: bind });
        const s = st.entries.find(e => e.env_var === 'S');
        expect(s.ok).toBe(false);
        expect(s.state).toBe('written_not_live');
        expect(st.injected).toBe(false);
        expect(st.message).toContain('重启 daemon');
    });

    test('status 把 DUPLICATE_BLOCK 提到顶层 code（这类问题要显眼）', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        // 手工造坏配置：两个托管块
        const block = ki.upsertManagedBlock('', [{ env_var: 'C', secret: 'A' }]);
        remote.set('/root/.codex/config.toml', block + '\n' + block);
        const st = await ki.status({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW,
            required: [{ env_var: 'C', type: 'codex_env' }],
            bindings: [{ env_var: 'C', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(st.code).toBe('DUPLICATE_BLOCK');
        expect(st.injected).toBe(false);
        expect(st.entries[0].ok).toBe(false);
    });
});

describe('类型白名单与兼容', () => {
    test('老数据没有 type → 按 codex_env 处理', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [{ env_var: 'OLD' }],              // 没有 type 字段
            bindings: [{ env_var: 'OLD', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(r.entries[0].type).toBe('codex_env');
        expect(remote.get('/root/.codex/config.toml')).toContain('OLD');
    });

    test('未知类型 → 退回 codex_env（读取兜底，不中断注入）', async () => {
        // 设计选择：读取路径对未知 type 兜底成默认值，而不是让整份模板失效。
        // 手改数据库写坏一个 type 不该让这台机器的注入全停；校验在写入路径做
        // （normalizeRequiredEnvVars），读到脏数据时按老数据的 codex_env 处理。
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [
                { env_var: 'WEIRD', type: 'quantum_teleport' },
                { env_var: 'FINE', type: 'codex_env' },
            ],
            bindings: [
                { env_var: 'WEIRD', provider: 'gitlab', host: 'a.internal', label: '' },
                { env_var: 'FINE', provider: 'gitlab', host: 'a.internal', label: '' },
            ],
        });
        expect(r.entries.find(e => e.env_var === 'WEIRD').type).toBe('codex_env');
        expect(r.entries.find(e => e.env_var === 'FINE').ok).toBe(true);
    });

    test('normalizeType 是纯函数，能单独校验', () => {
        expect(ki.normalizeType({ env_var: 'A', type: 'file', path: '/root/a' }))
            .toEqual({
                env_var: 'A', description: '', type: 'file', path: '/root/a',
                source: 'credential', platform: null,
            });
        expect(ki.normalizeType({ env_var: 'A', type: 'nope' }).type).toBe('codex_env');
        expect(ki.normalizeType({ env_var: 'A' }).type).toBe('codex_env');
        // 非 file 类型的 path 被丢掉
        expect(ki.normalizeType({ env_var: 'A', type: 'git_config', path: '/x' }).path).toBeNull();
    });

    test('file 类型的 path 会透传到 entries（页面要显示写到哪）', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [{ env_var: 'F', type: 'file', path: '/root/x/y/token' }],
            bindings: [{ env_var: 'F', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(r.entries[0].path).toBe('/root/x/y/token');
        expect(r.paths).toContain('/root/x/y/token');
    });

    test('非 file 类型即使存了 path 也不用它（避免跨类型误用）', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'A' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [{ env_var: 'C', type: 'codex_env', path: '/root/ignored' }],
            bindings: [{ env_var: 'C', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        expect(r.entries[0].path).toBeNull();
        expect(remote.has('/root/ignored')).toBe(false);
    });
});

describe('不泄漏明文', () => {
    test('inject 的返回对象里没有任何 secret 值', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'SUPER_SECRET_VALUE' } });
        const r = await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [
                { env_var: 'C', type: 'codex_env' },
                { env_var: 'F', type: 'file', path: '/root/f' },
            ],
            bindings: [
                { env_var: 'C', provider: 'gitlab', host: 'a.internal', label: '' },
                { env_var: 'F', provider: 'gitlab', host: 'a.internal', label: '' },
            ],
        });
        expect(JSON.stringify(r)).not.toContain('SUPER_SECRET_VALUE');
    });

    test('status 的返回对象里也没有 secret', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'SUPER_SECRET_VALUE' } });
        const req = [{ env_var: 'F', type: 'file', path: '/root/f' }];
        const bind = [{ env_var: 'F', provider: 'gitlab', host: 'a.internal', label: '' }];
        await ki.inject({ employeeId: EMP, cloudIp: HOST, cloudPassword: PW, required: req, bindings: bind, restart: false });
        const st = await ki.status({ employeeId: EMP, cloudIp: HOST, cloudPassword: PW, required: req, bindings: bind });
        expect(JSON.stringify(st)).not.toContain('SUPER_SECRET_VALUE');
    });

    test('日志里不出现 secret（只记变量名/code）', async () => {
        fakeHost();
        fakeCreds({ 'a.internal': { secret: 'SUPER_SECRET_VALUE' } });
        const logger = require('../../Service/utils/logger');
        const spy = jest.spyOn(logger.createLogger('knowledge_inject'), 'info');
        await ki.inject({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW, restart: false,
            required: [{ env_var: 'C', type: 'codex_env' }],
            bindings: [{ env_var: 'C', provider: 'gitlab', host: 'a.internal', label: '' }],
        });
        const all = spy.mock.calls.map(c => String(c[0])).join('\n');
        expect(all).not.toContain('SUPER_SECRET_VALUE');
        spy.mockRestore();
    });
});

describe('类型描述下发（页面靠它显示落点，不能再写死 config.toml）', () => {
    test('四种类型都带 label 与 target，且 target 各不相同', () => {
        const d = ki.typesDescribe();
        for (const t of ki.TYPES) {
            expect(d[t]).toBeTruthy();
            expect(typeof d[t].label).toBe('string');
            expect(typeof d[t].target).toBe('string');
            expect(d[t].target.length).toBeGreaterThan(0);
        }
        const targets = ki.TYPES.map(t => d[t].target);
        expect(new Set(targets).size).toBe(targets.length);
        // 只有 codex_env 落在 config.toml——页面上别处不能统一这么写
        expect(d.codex_env.target).toContain('config.toml');
        expect(d.system_env.target).toContain('/etc/profile.d');
        expect(d.git_config.target).toContain('.git-credentials');
    });

    test('label 单一来源：TYPE_LABELS 与 describe().label 一致', () => {
        const d = ki.typesDescribe();
        for (const t of ki.TYPES) {
            expect(ki.TYPE_LABELS[t]).toBe(d[t].label);
        }
        // 含糊的旧短名不该再出现
        expect(ki.TYPE_LABELS.system_env).toBe('系统环境变量');
        expect(ki.TYPE_LABELS.codex_env).toBe('codex 环境变量');
    });

    test('system_env 标记为危险 + daemon 级重启，其余不需要重启 daemon', () => {
        const d = ki.typesDescribe();
        expect(d.system_env.dangerous).toBe(true);
        expect(d.system_env.restart_scope).toBe('daemon');
        expect(d.codex_env.restart_scope).toBe('agent');
        expect(d.file.needs_restart).toBe(false);
        expect(d.git_config.needs_restart).toBe(false);
    });

    test('status 响应带 types，页面不用自己维护一张表', async () => {
        fakeHost();
        const st = await ki.status({
            employeeId: EMP, cloudIp: HOST, cloudPassword: PW,
            required: [{ env_var: 'A', type: 'codex_env' }], bindings: [],
        });
        expect(st.types).toBeTruthy();
        expect(st.types.codex_env.target).toContain('config.toml');
        expect(st.types.system_env.dangerous).toBe(true);
    });
});
