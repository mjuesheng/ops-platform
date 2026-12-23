'use strict';

/**
 * 技能调试模式：把执行机上的技能切到某个 git 分支，验证完再换回正式版。
 *
 * 这里测的重点不是"能不能装上"（那是执行机的事），而是**拼进远端 shell 的
 * 每一样东西都受控**：
 *   1. branch 是唯一的外部输入，必须同时过白名单和 shell 引用两层；
 *   2. slug 也必须受控（它进了 DEST 路径和仓库地址），只接受工作区技能组里的；
 *   3. 装完必须删 .git 和 skillhub 清单、写标记，否则页面上看不出这是调试版。
 *
 * 用手写的假 runRemote 记录命令，而不是真 SSH——断言的就是命令文本本身。
 */

jest.mock('../../Service/export_service', () => ({
    opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
    hardwareDb: { pool: null },
}));

jest.mock('../../Service/dfx_platform/shenma', () => ({
    bootstrapRuntime: jest.fn(),
    getValidToken: jest.fn(),
}));

jest.mock('../../Service/dfx_platform/skillhub_client', () => ({
    latestVersions: jest.fn().mockResolvedValue({}),
    listItems: jest.fn().mockResolvedValue([]),
    findItem: jest.fn(async (slug) => ({ slug, sourceRepoUrl: `https://git.example.com/u-x/${slug}` })),
}));

jest.mock('../../Service/dfx_platform/agent_baseline', () => ({
    REQUIRED_AGENT: 'codex',
    readDefaultAgent: jest.fn().mockResolvedValue({
        ok: true, agent: 'codex', candidates: { codex: true, csc: true }, message: null,
    }),
    setDefaultAgent: jest.fn().mockResolvedValue({
        ok: true, changed: false, agent: 'codex',
        candidates: { codex: true, csc: true }, message: 'ok',
    }),
    ensure: jest.fn().mockResolvedValue({
        ok: true, changed: false, agent: 'codex',
        candidates: { codex: true, csc: true }, message: 'ok',
    }),
    restartAgent: jest.fn().mockResolvedValue({ ok: true, message: 'ok' }),
    upgrade: jest.fn().mockResolvedValue({ ok: true, upToDate: true, version: '1.2.87', message: 'ok' }),
}));

// skill_sync 只保留 q()（真实的转义实现，正是要测的东西）和 syncSkills/readInstalled 的替身。
// 不能整体 jest.mock 掉，否则 q() 也要自己重写，等于没测到真实现。
jest.mock('../../Service/dfx_platform/skill_sync', () => {
    const actual = jest.requireActual('../../Service/dfx_platform/skill_sync');
    return {
        ...actual,
        syncSkills: jest.fn(),
        readInstalled: jest.fn(),
        probeTools: jest.fn().mockResolvedValue({
            ok: true,
            codex: { installed: true, version: '0.153.4', path: '/usr/bin/codex' },
            cs_cloud: { installed: true, version: '1.2.87', path: '/root/.costrict/bin/cs-cloud' },
        }),
        // runRemote 是真正会 SSH 的那一层：整段换成记录器，命令文本由测试检查
        runRemote: jest.fn(),
    };
});

jest.mock('../../config', () => ({
    validateAgentSkills: () => [],
    loadShenmaConfig: () => ({
        host: '10.0.0.1', user: 'root', ssh_port: 22,
        skill_sync_timeout_ms: 180000,
        workspace_name: 'dfx_env_ops',
        workspace_dir: '/config/data/ops',
        sync_skills: [],
        required_env_vars: [],
    }),
}));

const skillSync = require('../../Service/dfx_platform/skill_sync');
const skillhub = require('../../Service/dfx_platform/skillhub_client');
const skillDebug = require('../../Service/dfx_platform/skill_debug');

const IP = '10.1.1.1';
const PW = 'pw';
const HUB = () => Promise.resolve({ token: 't', workspaceId: 'w' });

beforeEach(() => {
    skillSync.runRemote.mockReset();
    skillSync.syncSkills.mockReset();
    // 默认：status 报出一个能力目录，让 resolveSkillsDir 走正常分支
    skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
        if (/skillhub status/.test(cmd)) {
            return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
    });
});

/** 取出所有真正执行过的命令文本（跳过 status 探测那条） */
function commandsSent() {
    return skillSync.runRemote.mock.calls
        .map(c => c[2])
        .filter(c => !/skillhub status/.test(c));
}

describe('分支名校验（唯一的外部输入）', () => {
    test('合法分支放行', () => {
        ['main', '79579/scc', 'feature/xxx-1', 'release/2026.11', 'a_b.c-d'].forEach(b => {
            expect(skillDebug.isValidBranch(b)).toBe(true);
        });
    });

    test('注入/越界写法一律拒绝', () => {
        [
            'a;rm -rf /',
            '$(whoami)',
            '`id`',
            '-x',
            '--upload-pack=evil',
            '../etc',
            'a b',
            'a|b',
            'a&&b',
            'a\nb',
            '',
            '   ',
            'a'.repeat(201),
        ].forEach(b => {
            expect(skillDebug.isValidBranch(b)).toBe(false);
        });
    });

    test('listBranchSkills：分支非法时不 SSH', async () => {
        const r = await skillDebug.listBranchSkills({ cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops'], branch: 'a;id' });
        expect(r).toMatchObject({ ok: false, error: 'INVALID_BRANCH' });
        expect(skillSync.runRemote).not.toHaveBeenCalled();
    });

    test('installDebug：分支非法时不 SSH', async () => {
        const r = await skillDebug.installDebug({ cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops'], branch: '$(id)' });
        expect(r).toMatchObject({ ok: false, error: 'INVALID_BRANCH' });
        expect(skillSync.runRemote).not.toHaveBeenCalled();
    });
});

describe('listBranchSkills：一个 SSH 查完所有技能', () => {
    test('只连一次，输出解析成 exists/commit', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            // 模拟 for 循环的输出：三段制表符分隔
            return {
                code: 0,
                stdout: [
                    'env-ops\tok\t3ae3579',
                    'ops-report\tmissing\t',
                ].join('\n'),
                stderr: '',
            };
        });

        const r = await skillDebug.listBranchSkills({
            cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops', 'ops-report'], branch: '79579/scc',
        });
        expect(r.ok).toBe(true);
        expect(r.results).toEqual([
            { slug: 'env-ops', type: 'skill', exists: true, commit: '3ae3579' },
            { slug: 'ops-report', type: 'skill', exists: false, commit: null },
        ]);
        // 一次 status 定位目录 + 一次 for 循环 ls-remote（不是每技能一条）
        expect(commandsSent()).toHaveLength(1);

        const probe = commandsSent()[0];
        // 每个技能都指向自己的仓库，且分支被 shell 引用
        expect(probe).toContain('https://git.example.com/u-x/env-ops');
        expect(probe).toContain('https://git.example.com/u-x/ops-report');
        expect(probe).not.toContain('u-zuUCORCP');
        expect(probe).toContain("git ls-remote --heads");
        expect(probe).toContain("'79579/scc'");
    });

    test('命令整体失败 → PROBE_FAILED，并把所有 slug 标成不可用', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            return { code: 255, stdout: '', stderr: 'ssh: connect to host git-common-shenma port 443: Connection refused' };
        });
        const r = await skillDebug.listBranchSkills({
            cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops'], branch: 'main',
        });
        expect(r.ok).toBe(false);
        expect(r.error).toBe('PROBE_FAILED');
        expect(r.detail).toMatch(/Connection refused/);
        expect(r.results).toEqual([{ slug: 'env-ops', type: 'skill', exists: false, commit: null }]);
    });

    test('SSH 瞬断（kex reset）时只读探测重试一次而不是直接报不可达', async () => {
        let attempts = 0;
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            attempts += 1;
            if (attempts === 1) {
                return {
                    code: 255, stdout: '',
                    stderr: 'kex_exchange_identification: read: Connection reset by peer\nConnection reset by 10.1.1.1 port 22',
                };
            }
            return { code: 0, stdout: 'env-ops\tok\t3ae3579\n', stderr: '' };
        });
        const r = await skillDebug.listBranchSkills({
            cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops'], branch: 'main',
        });
        expect(r.ok).toBe(true);
        expect(r.results).toEqual([{ slug: 'env-ops', type: 'skill', exists: true, commit: '3ae3579' }]);
        expect(skillSync.runRemote.mock.calls.filter(c => /git ls-remote/.test(c[2]))).toHaveLength(2);
    });
});

describe('installDebug：拉分支覆盖', () => {
    test('命令包含 depth 1 / branch / clone 到临时目录', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            return { code: 0, stdout: '__DBG_OK__3ae3579', stderr: '' };
        });

        const r = await skillDebug.installDebug({
            cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops'], branch: '79579/scc',
        });
        expect(r).toMatchObject({ ok: true, branch: '79579/scc', dir: '/root/.codex/skills' });
        expect(r.installed).toEqual([{ slug: 'env-ops', type: 'skill', commit: '3ae3579' }]);

        const cmd = commandsSent()[0];
        expect(cmd).toContain('git clone --depth 1 --branch');
        expect(cmd).toContain('mktemp -d');
        expect(cmd).toContain('https://git.example.com/u-x/env-ops');
        // 目标目录必须是 <skills>/<slug>
        expect(cmd).toContain("/root/.codex/skills/env-ops");
    });

    test('装完删 .git、删 skillhub 清单、写标记、校验 SKILL.md', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            return { code: 0, stdout: '__DBG_OK__abc1234', stderr: '' };
        });
        await skillDebug.installDebug({ cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops'], branch: 'main' });

        const cmd = commandsSent()[0];
        expect(cmd).toMatch(/rm -rf "\$TMP\/r\/\.git"/);
        // 两个清单文件都必须删：留着 skillhub 会继续报"已装正式版"
        expect(cmd).toContain('rm -f "$DEST/item.json"');
        expect(cmd).toContain('rm -f "$DEST/.bundle.json"');
        // 标记文件名固定，前端/后端都靠它识别调试态
        expect(cmd).toContain('.debug-branch.json');
        expect(cmd).toMatch(/test -f "\$DEST\/SKILL\.md"/);
    });

    test('覆盖前先清空目标目录，避免分支已删的文件残留', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            return { code: 0, stdout: '__DBG_OK__abc1234', stderr: '' };
        });
        await skillDebug.installDebug({ cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops'], branch: 'main' });
        const cmd = commandsSent()[0];
        const rmIdx = cmd.indexOf('rm -rf "$DEST"/*');
        const cpIdx = cmd.indexOf('cp -a "$TMP/r/." "$DEST/"');
        expect(rmIdx).toBeGreaterThan(-1);
        expect(cpIdx).toBeGreaterThan(rmIdx);
    });

    test('单个技能失败不影响其他技能，失败原文带回去', async () => {
        let n = 0;
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            n += 1;
            if (cmd.includes('ops-report')) {
                return { code: 128, stdout: '', stderr: "fatal: Remote branch bad not found in upstream origin" };
            }
            return { code: 0, stdout: '__DBG_OK__aaa1111', stderr: '' };
        });

        const events = [];
        const r = await skillDebug.installDebug({
            cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops', 'ops-report', 'env-ops'],
            branch: 'main', onProgress: ev => events.push(ev),
        });
        // 去重：env-ops 传了两次只装一次
        expect(n).toBe(2);
        expect(r.ok).toBe(false);
        expect(r.installed).toEqual([{ slug: 'env-ops', type: 'skill', commit: 'aaa1111' }]);
        expect(r.failures).toHaveLength(1);
        expect(r.failures[0]).toMatchObject({ slug: 'ops-report', error: 'FETCH_FAILED' });
        expect(r.failures[0].detail).toMatch(/not found in upstream/);
        // 进度事件里要能看到失败那一条，页面才知道卡在谁身上
        expect(events.some(e => e.phase === 'failed' && e.slug === 'ops-report')).toBe(true);
        expect(events.some(e => e.phase === 'done' && e.slug === 'env-ops')).toBe(true);
    });

    test('没选技能直接返回，不 SSH', async () => {
        const r = await skillDebug.installDebug({ cloudIp: IP, password: PW, hubProvider: HUB, slugs: [], branch: 'main' });
        expect(r).toMatchObject({ ok: false, error: 'NO_SKILLS' });
        expect(skillSync.runRemote).not.toHaveBeenCalled();
    });

    test('status 拿不到目录时退回 codex 约定路径（不让调试整个不可用）', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) return { code: 127, stdout: '', stderr: 'cs-cloud: command not found' };
            return { code: 0, stdout: '__DBG_OK__abc1234', stderr: '' };
        });
        const r = await skillDebug.installDebug({ cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops'], branch: 'main' });
        expect(r.dir).toBe('~/.codex/skills');
        const cmd = commandsSent()[0];
        // ~ 被拼进 shell 赋值时必须展开成 $HOME，单引号里的 ~ 不会展开
        expect(cmd).toContain('$HOME');
        expect(cmd).toContain('/.codex/skills/env-ops');
        expect(cmd).not.toContain("DEST='~");
    });
});

describe('readDebugState：靠标记文件识别调试态', () => {
    test('有标记的解析出 branch/commit，没有的跳过', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            return {
                code: 0,
                stdout: [
                    'env-ops\t{"branch":"79579/scc","commit":"3ae3579","at":"2026-11-10T00:00:00Z"}',
                    'ops-report\t-',
                ].join('\n'),
                stderr: '',
            };
        });
        const r = await skillDebug.readDebugState(IP, PW, ['env-ops', 'ops-report']);
        expect(r.ok).toBe(true);
        expect(r.states['env-ops']).toMatchObject({ branch: '79579/scc', commit: '3ae3579' });
        expect(r.states['ops-report']).toBeUndefined();
        // 一次 SSH 查完
        expect(skillSync.runRemote).toHaveBeenCalledTimes(2);
    });

    test('标记被写坏了也不会把接口搞挂', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            return { code: 0, stdout: 'env-ops\t{"branch":"a/b"', stderr: '' };
        });
        const r = await skillDebug.readDebugState(IP, PW, ['env-ops']);
        expect(r.ok).toBe(true);
        // 解析失败时至少把分支名抠出来，页面不用显示 "?"
        expect(r.states['env-ops']).toEqual({ branch: 'a/b' });
    });

    test('空列表不 SSH', async () => {
        const r = await skillDebug.readDebugState(IP, PW, []);
        expect(r).toEqual({ ok: true, states: {} });
        expect(skillSync.runRemote).not.toHaveBeenCalled();
    });
});

describe('restoreDebug：先删调试目录，再走正式重装', () => {
    test('只删带标记的目录，不误删普通技能', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            // env-ops 有标记 → 删；ops-report 没标记 → 跳过
            if (cmd.includes('env-ops') && cmd.includes('.debug-branch.json')) {
                return { code: 0, stdout: '__RM__', stderr: '' };
            }
            return { code: 0, stdout: '__SKIP__', stderr: '' };
        });
        skillSync.syncSkills.mockResolvedValue({ ok: true, installed: ['env-ops'], skipped: [], changed: [] });

        const r = await skillDebug.restoreDebug({
            cloudIp: IP, password: PW, hubProvider: HUB, slugs: ['env-ops', 'ops-report'],
        });
        expect(r.ok).toBe(true);
        expect(r.removed).toEqual(['env-ops']);

        // 删除命令必须先用 -f 判标记，再 rm -rf
        const del = commandsSent().find(c => c.includes('__RM__'));
        expect(del).toMatch(/if \[ -f "\$DEST\/\.debug-branch\.json" \]; then/);

        // 重装只针对真的被删掉的那些，且 force 保证 skillhub 不认为"版本没变"而跳过
        expect(skillSync.syncSkills).toHaveBeenCalledTimes(1);
        const arg = skillSync.syncSkills.mock.calls[0][0];
        expect(arg).toMatchObject({ items: [{ slug: 'env-ops', type: 'skill' }], force: true });
        expect(arg.password).toBe(PW);
    });

    test('没有技能处于调试状态 → 不重装，明确告知未做修改', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            return { code: 0, stdout: '__SKIP__', stderr: '' };
        });
        skillSync.syncSkills.mockResolvedValue({ ok: true, installed: [], skipped: ['env-ops'], changed: [] });
        const r = await skillDebug.restoreDebug({ cloudIp: IP, password: PW, slugs: ['env-ops'] });
        expect(r.removed).toEqual([]);
        expect(r.note).toMatch(/未做任何修改/);
        // 不装：否则每次点"恢复"都会触发一轮无谓的下载
        expect(skillSync.syncSkills).not.toHaveBeenCalled();
    });

    test('重装失败要如实返回 ok=false（此时技能目录是空的）', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }), stderr: '' };
            }
            return { code: 0, stdout: '__RM__', stderr: '' };
        });
        skillSync.syncSkills.mockResolvedValue({ ok: false, error: 'RATE_LIMITED', installed: [], failures: [{ slug: 'env-ops' }] });

        const r = await skillDebug.restoreDebug({ cloudIp: IP, password: PW, slugs: ['env-ops'] });
        expect(r.ok).toBe(false);
        expect(r.removed).toEqual(['env-ops']);
        expect(r.sync.error).toBe('RATE_LIMITED');
    });
});

describe('resolveSkillsDir', () => {
    test('优先用 skillhub status 报的 capabilityDirectory', async () => {
        const r = await skillDebug.resolveSkillsDir(IP, PW);
        expect(r).toEqual({ dir: '/root/.codex/skills', source: 'status' });
    });

    test('status 输出非 JSON 也能兜底', async () => {
        skillSync.runRemote.mockResolvedValue({ code: 0, stdout: 'not json at all', stderr: '' });
        const r = await skillDebug.resolveSkillsDir(IP, PW);
        // 兜底用 ~，不写死 /root，避免执行机换 SSH 用户后路径分叉
        expect(r).toEqual({ dir: '~/.codex/skills', source: 'fallback' });
    });
});

/**
 * 插件调试：插件目录由 skillhub 的 marketplace 布局决定，平台只认 status 的
 * localPath；没装正式版就没有可写的目录，必须明确报错而不是猜一个路径。
 */
describe('插件调试（localPath 来自 skillhub status）', () => {
    const LOCAL = '/root/.codex/plugins/cosknow';

    function mockWithPlugin(extra) {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return {
                    code: 0, stderr: '',
                    stdout: JSON.stringify({
                        capabilityDirectory: '/root/.codex',
                        localState: extra.localPath === null ? [] : [{
                            slug: 'cosknow', itemType: 'plugin',
                            localVersion: '2.6.24', localPath: extra.localPath || LOCAL,
                        }],
                    }),
                };
            }
            if (extra.handler) return extra.handler(cmd);
            return { code: 0, stdout: '', stderr: '' };
        });
    }

    test('listBranchSkills 结果带 type=plugin（仓库不存在时 exists=false）', async () => {
        const r = await skillDebug.listBranchSkills({
            cloudIp: IP, password: PW, hubProvider: HUB, branch: '79579/scc',
            items: [{ slug: 'cosknow', type: 'plugin' }],
        });
        expect(r.ok).toBe(true);
        expect(r.results).toEqual([{ slug: 'cosknow', type: 'plugin', exists: false, commit: null }]);
    });

    test('installDebug 写到 localPath，用 .debug-backup 暂存原目录', async () => {
        mockWithPlugin({
            handler: (cmd) => (/git clone/.test(cmd)
                ? { code: 0, stdout: '__DBG_OK__abc1234', stderr: '' }
                : { code: 0, stdout: '', stderr: '' }),
        });
        const r = await skillDebug.installDebug({
            cloudIp: IP, password: PW, hubProvider: HUB, branch: '79579/scc',
            items: [{ slug: 'cosknow', type: 'plugin' }],
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toEqual([{ slug: 'cosknow', type: 'plugin', commit: 'abc1234' }]);
        const cmd = commandsSent().find(c => /git clone/.test(c));
        expect(cmd).toContain(`DEST='${LOCAL}'`);
        expect(cmd).toContain('.debug-backup');
        expect(cmd).toContain('"type":"plugin"');
        expect(cmd).not.toContain('/skills/cosknow');
    });

    test('重复调试不冲掉第一次备份的正式版', async () => {
        mockWithPlugin({
            handler: (cmd) => (/git clone/.test(cmd)
                ? { code: 0, stdout: '__DBG_OK__abc1234', stderr: '' }
                : { code: 0, stdout: '', stderr: '' }),
        });
        await skillDebug.installDebug({
            cloudIp: IP, password: PW, hubProvider: HUB, branch: '79579/scc',
            items: [{ slug: 'cosknow', type: 'plugin' }],
        });
        const cmd = commandsSent().find(c => /git clone/.test(c));
        // 只有"备份不存在"时才挪目录；无条件 rm -rf BAK 会把正式版冲掉
        expect(cmd).toContain('if [ ! -d "$BAK" ] && [ -d "$DEST" ]');
        expect(cmd).not.toMatch(/rm -rf "\$BAK"/);
    });

    test('installDebug：插件没装正式版时报 NOT_INSTALLED，不 clone', async () => {
        mockWithPlugin({ localPath: null });
        const r = await skillDebug.installDebug({
            cloudIp: IP, password: PW, hubProvider: HUB, branch: '79579/scc',
            items: [{ slug: 'cosknow', type: 'plugin' }],
        });
        expect(r.ok).toBe(false);
        expect(r.failures[0]).toMatchObject({ slug: 'cosknow', type: 'plugin', error: 'NOT_INSTALLED' });
        expect(commandsSent().some(c => /git clone/.test(c))).toBe(false);
    });

    test('restoreDebug：有 .debug-backup 时整体还原，再按插件类型重装正式版', async () => {
        mockWithPlugin({
            handler: (cmd) => (/__RM_RESTORE__|__RM__|__SKIP__/.test(cmd)
                ? { code: 0, stdout: '__RM_RESTORE__', stderr: '' }
                : { code: 0, stdout: '', stderr: '' }),
        });
        skillSync.syncSkills.mockResolvedValue({ ok: true, installed: ['cosknow'] });
        const r = await skillDebug.restoreDebug({
            cloudIp: IP, password: PW, hubProvider: HUB, items: [{ slug: 'cosknow', type: 'plugin' }],
        });
        expect(r.ok).toBe(true);
        expect(r.removed).toEqual(['cosknow']);
        const del = commandsSent().find(c => /debug-backup/.test(c));
        expect(del).toContain(LOCAL);
        expect(skillSync.syncSkills).toHaveBeenCalledWith(expect.objectContaining({
            items: [{ slug: 'cosknow', type: 'plugin' }], force: true,
        }));
    });

    test('readDebugState 插件按 localPath 读标记', async () => {
        mockWithPlugin({
            handler: (cmd) => (/\.debug-branch\.json/.test(cmd)
                ? { code: 0, stdout: 'cosknow\t{"branch":"79579/scc","commit":"abc1234","type":"plugin"}', stderr: '' }
                : { code: 0, stdout: '', stderr: '' }),
        });
        const r = await skillDebug.readDebugState(IP, PW, [{ slug: 'cosknow', type: 'plugin' }]);
        expect(r.states.cosknow).toMatchObject({ branch: '79579/scc', commit: 'abc1234', type: 'plugin' });
        const cmd = skillSync.runRemote.mock.calls.map(c => c[2]).find(c => /\.debug-branch\.json/.test(c));
        expect(cmd).toContain(LOCAL);
    });
});

describe('仓库地址动态取自 hub 条目', () => {
    const GIT_BASE = 'https://git-common-shenma.sangfor.com.cn/u-zuUCORCP';

    beforeEach(() => { skillhub.findItem.mockClear(); });

    test('技能和插件都用 hub 的 sourceRepoUrl', async () => {
        skillhub.findItem.mockImplementation(async (slug) => ({
            slug, sourceRepoUrl: `https://git.example.com/u-${slug}/${slug}`,
        }));
        const r = await skillDebug.listBranchSkills({
            cloudIp: IP, password: PW, branch: 'main', hubProvider: HUB,
            items: [
                { slug: 'skill-repo-a', type: 'skill' },
                { slug: 'plugin-repo-b', type: 'plugin' },
            ],
        });
        expect(r.ok).toBe(true);
        const cmd = commandsSent().find(c => /ls-remote/.test(c));
        expect(cmd).toContain('https://git.example.com/u-skill-repo-a/skill-repo-a');
        expect(cmd).toContain('https://git.example.com/u-plugin-repo-b/plugin-repo-b');
        expect(cmd).not.toContain(GIT_BASE);
        expect(skillhub.findItem).toHaveBeenCalledWith('skill-repo-a', expect.objectContaining({ type: 'skill' }));
        expect(skillhub.findItem).toHaveBeenCalledWith('plugin-repo-b', expect.objectContaining({ type: 'plugin' }));
    });

    test('hub 没有仓库地址时明确说原因，不再猜地址', async () => {
        skillhub.findItem.mockImplementation(async (slug) => ({ slug }));
        const r = await skillDebug.listBranchSkills({
            cloudIp: IP, password: PW, branch: 'main', hubProvider: HUB,
            items: [{ slug: 'upload-only', type: 'skill' }],
        });
        expect(r.results).toEqual([{
            slug: 'upload-only', type: 'skill', exists: null, commit: null,
            reason: 'hub 条目没有记录仓库地址（可能是上传包）',
        }]);
        expect(commandsSent().some(c => /ls-remote/.test(c))).toBe(false);
    });

    test('hub 登录态的原因原样透传，不盖成“登录态不可用”', async () => {
        const r = await skillDebug.listBranchSkills({
            cloudIp: IP, password: PW, branch: 'main',
            hubProvider: () => Promise.resolve({ error: 'shenma 登录凭据已失效，请重新登录或重新初始化执行机后再比对版本' }),
            items: [{ slug: 'no-hub-context', type: 'skill' }],
        });
        expect(r.results[0]).toMatchObject({
            slug: 'no-hub-context', exists: null,
            reason: 'shenma 登录凭据已失效，请重新登录或重新初始化执行机后再比对版本',
        });
        expect(commandsSent().some(c => /ls-remote/.test(c))).toBe(false);
    });

    test('hub 返回 401 时提示重新登录', async () => {
        skillhub.findItem.mockImplementation(async () => { throw new Error('hub items 401'); });
        const r = await skillDebug.listBranchSkills({
            cloudIp: IP, password: PW, branch: 'main', hubProvider: HUB,
            items: [{ slug: 'hub-401', type: 'skill' }],
        });
        expect(r.results[0].reason).toBe('hub 登录态已失效，请重新登录后再试');
    });

    test('installDebug 从 sourceRepoUrl clone', async () => {
        skillhub.findItem.mockImplementation(async (slug) => ({
            slug, sourceRepoUrl: `https://git.example.com/u-${slug}/${slug}`,
        }));
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return {
                    code: 0, stderr: '',
                    stdout: JSON.stringify({
                        capabilityDirectory: '/root/.codex',
                        localState: [{ slug: 'plug-clone', itemType: 'plugin', localPath: '/root/.codex/plugins/plug-clone' }],
                    }),
                };
            }
            if (/git clone/.test(cmd)) return { code: 0, stdout: '__DBG_OK__abc1234', stderr: '' };
            return { code: 0, stdout: '', stderr: '' };
        });
        const r = await skillDebug.installDebug({
            cloudIp: IP, password: PW, branch: '79579/scc', hubProvider: HUB,
            items: [{ slug: 'plug-clone', type: 'plugin' }],
        });
        expect(r.ok).toBe(true);
        const cmd = commandsSent().find(c => /git clone/.test(c));
        expect(cmd).toContain('https://git.example.com/u-plug-clone/plug-clone');
        expect(cmd).not.toContain(GIT_BASE);
    });
});

describe('插件调试目录定位', () => {
    const statusCmd = c => /skillhub status --agent/.test(c);
    const skillsDirCmd = c => /skillhub status --json/.test(c) && !/--agent/.test(c);
    const codexListCmd = c => /codex plugin list --json/.test(c);
    const cacheCmd = c => /plugins\/cache\//.test(c) && /^ls -d/.test(c);

    test('优先用 hub status 的 installedPath', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (skillsDirCmd(cmd)) return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }) };
            if (statusCmd(cmd)) return {
                code: 0,
                stdout: JSON.stringify({
                    localState: [{
                        slug: 'plug-a', itemType: 'plugin', localPath: 'plugin:plug-a@mp',
                        receipt: { installedPath: '/root/.codex/plugins/cache/mp/plug-a/1.0.0' },
                    }],
                }),
            };
            return { code: 0, stdout: '' };
        });
        const { targets } = await skillDebug.resolveDebugTargets(IP, PW, [{ slug: 'plug-a', type: 'plugin' }]);
        expect(targets[0].dir).toBe('/root/.codex/plugins/cache/mp/plug-a/1.0.0');
    });

    test('hub 没登记时从 codex 的本地 marketplace 取 source.path', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (skillsDirCmd(cmd)) return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }) };
            if (statusCmd(cmd)) return { code: 0, stdout: JSON.stringify({ localState: [] }) };
            if (codexListCmd(cmd)) return {
                code: 0,
                stdout: JSON.stringify({
                    installed: [{
                        name: 'plug-b', installed: true, marketplaceName: 'spec-developer-local',
                        source: { source: 'local', path: '/config/data/ops/.mp/plugins/plug-b' },
                    }],
                }),
            };
            if (cacheCmd(cmd)) return { code: 0, stdout: '' };
            return { code: 0, stdout: '' };
        });
        const { targets } = await skillDebug.resolveDebugTargets(IP, PW, [{ slug: 'plug-b', type: 'plugin' }]);
        expect(targets[0].dir).toBe('/config/data/ops/.mp/plugins/plug-b');
    });

    test('git 安装的插件取 codex 缓存目录', async () => {
        skillSync.runRemote.mockImplementation(async (ip, pw, cmd) => {
            if (skillsDirCmd(cmd)) return { code: 0, stdout: JSON.stringify({ capabilityDirectory: '/root/.codex' }) };
            if (statusCmd(cmd)) return { code: 0, stdout: JSON.stringify({ localState: [] }) };
            if (codexListCmd(cmd)) return {
                code: 0,
                stdout: JSON.stringify({
                    installed: [{
                        name: 'plug-c', installed: true, marketplaceName: 'costrict-hub-plug-c',
                        source: { source: 'git', url: 'https://git.example/u-x/plug-c' },
                    }],
                }),
            };
            if (cacheCmd(cmd)) return { code: 0, stdout: '/root/.codex/plugins/cache/costrict-hub-plug-c/plug-c/0.1.3\n' };
            return { code: 0, stdout: '' };
        });
        const { targets } = await skillDebug.resolveDebugTargets(IP, PW, [{ slug: 'plug-c', type: 'plugin' }]);
        expect(targets[0].dir).toBe('/root/.codex/plugins/cache/costrict-hub-plug-c/plug-c/0.1.3');
    });
});
