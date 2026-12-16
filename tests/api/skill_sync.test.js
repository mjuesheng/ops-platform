/**
 * skill_sync：把技能同步到执行机（SSH + cs-cloud CLI）
 *
 * 全是纯函数 + 一个可 mock 的远端正向路径，不碰真 SSH。
 */
const ssh = require('../../Service/api_server/modules/ssh');
const skillhub = require('../../Service/dfx_platform/skillhub_client');

jest.mock('../../Service/api_server/modules/ssh', () => ({
    execCommand: jest.fn(),
    // skill_sync 的 remotePathPrefix 已委托给 ssh 层；mock 里要给同一实现，
    // 否则探测脚本会丢掉 PATH 前缀（真机上表现为"装了却探不到"）
    remotePathPrefix: jest.fn(() => {
        const dirs = ['~/.costrict/bin', '/usr/local/nodejs/bin', '/usr/bin'];
        const entries = dirs.map(d => (d.startsWith('~/')
            ? `"$HOME"/"${d.replace(/^~\//, '')}"` : `"${d}"`));
        return `export PATH=${entries.join(':')}:"$PATH"; `;
    }),
}));

const skillSync = require('../../Service/dfx_platform/skill_sync');

const IP = '10.0.0.9';
const PW = 'pw';

/** 让 execCommand 按命令内容依次返回预设结果 */
function script(handlers) {
    ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
        for (const h of handlers) {
            if (cmd.includes(h.match)) return h.result;
        }
        // 安装前会先 search 解析编号。绝大多数用例只关心 install 行为，
        // 这里按 search 的关键字造一条可安装条目，省得每处都写 search 分支。
        if (cmd.includes('search') && !cmd.includes('install')) {
            // 还原 q() 的单引号转义：'a'\''b' -> a'b
            const raw = /skillhub search ((?:'[^']*'\\''|'[^']*')+)/.exec(cmd);
            const slug = raw
                ? raw[1].replace(/^'|'$/g, '').replace(/'\\''/g, "'")
                : 'x';
            return { code: 0, error: '', output: JSON.stringify({ items: [hubItem(slug)] }) };
        }
        return { code: 1, output: 'unexpected', error: '' };
    });
}

const statusJson = (items) => ({
    code: 0,
    output: JSON.stringify({ localState: items }),
    error: '',
});

/** search 应答：items 里的条目供 installOne 做绝对匹配取编号 */
const searchJson = (items) => ({ code: 0, output: JSON.stringify({ items }), error: '' });

/** 一条可安装的 hub 条目 */
const hubItem = (slug, extra) => ({
    id: `id-${slug}`, slug, name: slug, itemType: 'skill', status: 'active', ...(extra || {}),
});

/** 按命令里的 search 关键字造一条可安装条目（多数用例只关心 install 行为） */
function autoHub(cmd) {
    const m = /skillhub search '([^']*)'/.exec(String(cmd));
    const kw = m ? m[1] : 'x';
    return [hubItem(kw)];
}

/**
 * 强制重装的完整远端交互：status 带 capabilityDirectory → mv 成功 →
 * install 成功 → 探测 SKILL.md 存在 → 删除备份。
 * 顺序很重要：`mv`/`[ -f` 必须在 `status` 分支之后匹配，避免被误判。
 */
function forceHandlers(overrides) {
    const base = [
        {
            match: 'mv ',
            result: { code: 0, output: 'MOVED', error: '' },
        },
        {
            // diskVerified 走的是 `for f in ...; do [ -f "$f" ] && echo "OK $f"`，
            // 它靠 "OK <路径>" 反解 slug；forceReinstall 的落地探测只要 "OK"。
            // 这里统一返回带路径的形式，两种调用方都能识别。
            match: '[ -f',
            result: { code: 0, output: 'OK s', error: '' },
        },
        {
            match: 'install',
            result: { code: 0, output: '{"installed":true}', error: '' },
        },
        {
            match: 'status',
            result: {
                code: 0,
                output: JSON.stringify({
                    capabilityDirectory: '/root/.codex',
                    localState: [{ slug: 's', localVersion: '1.0' }],
                }),
                error: '',
            },
        },
    ];
    return overrides || base;
}

describe('skill_sync.parseStatus', () => {
    it('解析 localState，兼容 snake_case', () => {
        const v = skillSync.parseStatus(JSON.stringify({
            localState: [{ slug: 'env-ops', localVersion: '1.2.0', status: 'ok' }],
        }));
        expect(v['env-ops'].version).toBe('1.2.0');
    });

    it('snake_case 字段名也能读', () => {
        const v = skillSync.parseStatus(JSON.stringify({
            local_state: [{ slug: 'a', local_version: '0.1' }],
        }));
        expect(v.a.version).toBe('0.1');
    });

    it('输出混了日志行时，截取首尾花括号之间的 JSON', () => {
        const v = skillSync.parseStatus('WARN 打了条日志\n{"localState":[{"slug":"x","localVersion":"9"}]}\nEND');
        expect(v.x.version).toBe('9');
    });

    it('完全不是 JSON 就抛错', () => {
        expect(() => skillSync.parseStatus('command not found')).toThrow('不是 JSON');
    });
});

describe('skill_sync.syncSkills', () => {
    beforeEach(() => ssh.execCommand.mockReset());

    it('缺地址/密码时直接返回错误，不执行 SSH', async () => {
        const r1 = await skillSync.syncSkills({ cloudIp: '', password: PW, agent: 'a', slugs: ['s'] });
        expect(r1.error).toBe('NO_HOST');
        const r2 = await skillSync.syncSkills({ cloudIp: IP, password: '', agent: 'a', slugs: ['s'] });
        expect(r2.error).toBe('NO_CREDENTIAL');
        expect(ssh.execCommand).not.toHaveBeenCalled();
    });

    it('技能组为空时不跑 SSH，直接 ok', async () => {
        const r = await skillSync.syncSkills({ cloudIp: IP, password: PW, agent: 'a', slugs: [] });
        expect(r.ok).toBe(true);
        expect(r.reason).toBe('NO_SKILLS');
        expect(ssh.execCommand).not.toHaveBeenCalled();
    });

    it('已是最新版本时跳过安装', async () => {
        script([{ match: 'status', result: statusJson([{ slug: 's', localVersion: '1.0' }]) }]);
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'dfx_env_ops', slugs: ['s'], expected: { s: '1.0' },
        });
        expect(r.ok).toBe(true);
        expect(r.skipped).toEqual(['s']);
        expect(r.installed).toEqual([]);
        // 只有 status，没有 install
        expect(ssh.execCommand.mock.calls.filter(c => c[3].includes('install'))).toHaveLength(0);
    });

    it('未安装或版本不符时执行 install 并回报变化', async () => {
        let statusCalls = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('install')) return { code: 0, output: '{"ok":true}', error: '' };
            statusCalls++;
            // 第一次 status 是旧版本，安装后第二次读到新版本
            return statusJson([{ slug: 's', localVersion: statusCalls === 1 ? '1.0' : '2.0' }]);
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'dfx_env_ops', slugs: ['s'], expected: { s: '2.0' },
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toEqual(['s']);
        expect(r.changed).toEqual(['s']);
        expect(r.after.s.version).toBe('2.0');
        // install 命令里带着 agent
        const installCall = ssh.execCommand.mock.calls.find(c => c[3].includes('install'));
        expect(installCall[3]).toContain("--agent 'dfx_env_ops'");
        // agent 是调用方给的（后端类型），不是工作区名；这里显式传了才用它
    });

    it('force 时即使版本一致也重装，但版本没变不算 changed', async () => {
        script(forceHandlers());
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'a', slugs: ['s'], expected: { s: '1.0' }, force: true,
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toEqual(['s']);
        expect(r.changed).toEqual([]);
        // 版本没变的重装记在 reinstalled；**不能**同时出现在 skipped——
        // skipped 是"本次没动它"，重装了就不算没动。以前两条都报，自相矛盾。
        expect(r.reinstalled).toEqual(['s']);
        expect(r.skipped).toEqual([]);
    });

    it('force 重装后版本没变 → reinstalled 与 skipped 不重叠', async () => {
        script(forceHandlers());
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'a', slugs: ['s'], force: true,
        });
        const overlap = (r.installed || []).filter(s => (r.skipped || []).includes(s));
        expect(overlap).toEqual([]);
        // 分类要能完整覆盖：装上的 + 跳过的 = 全部
        expect((r.installed || []).length + (r.skipped || []).length).toBe(1);
    });

    it('force 重装会先把目录挪开，否则 cs-cloud 认为已装就直接返回成功', async () => {
        script(forceHandlers());
        await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'a', slugs: ['s'], force: true,
        });
        const cmds = ssh.execCommand.mock.calls.map(c => String(c[3]));
        const mvIdx = cmds.findIndex(c => c.includes('mv ') && c.includes('.bak-'));
        const installIdx = cmds.findIndex(c => c.includes('skillhub install'));
        expect(mvIdx).toBeGreaterThanOrEqual(0);
        expect(installIdx).toBeGreaterThan(mvIdx);
        // 备份路径必须落在同一父目录（同文件系统，mv 才是原子的）
        expect(cmds[mvIdx]).toContain('/root/.codex/skills/s');
    });

    it('force 装完会探测 SKILL.md，没落地就当失败', async () => {
        // 第一次 [ -f 是 diskVerified（要认出来，否则不认为"已安装"）；
        // 第二次才是装完后的落地探测，这里让它返回 MISSING。
        let probeCount = 0;
        script([
            { match: 'mv ', result: { code: 0, output: 'MOVED', error: '' } },
            {
                match: '[ -f', get result() {
                    probeCount++;
                    return probeCount === 1
                        ? { code: 0, output: 'OK s', error: '' }
                        : { code: 0, output: 'MISSING', error: '' };
                },
            },
            { match: 'install', result: { code: 0, output: '{"installed":true}', error: '' } },
            {
                match: 'status', result: {
                    code: 0,
                    output: JSON.stringify({
                        capabilityDirectory: '/root/.codex',
                        localState: [{ slug: 's', localVersion: '1.0' }],
                    }), error: '',
                },
            },
        ]);
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'a', slugs: ['s'], force: true,
        });
        expect(r.ok).toBe(false);
        expect(r.failures[0].error).toBe('NOT_WRITTEN');
    });

    it('force 安装失败时把备份目录挪回来', async () => {
        script([
            { match: 'mv ', result: { code: 0, output: 'MOVED', error: '' } },
            { match: 'install', result: { code: 1, output: '', error: 'hub boom' } },
            {
                match: 'status', result: {
                    code: 0,
                    output: JSON.stringify({
                        capabilityDirectory: '/root/.codex',
                        localState: [{ slug: 's', localVersion: '1.0' }],
                    }), error: '',
                },
            },
        ]);
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'a', slugs: ['s'], force: true,
        });
        expect(r.ok).toBe(false);
        const cmds = ssh.execCommand.mock.calls.map(c => String(c[3]));
        // 回滚命令里要把备份挪回原位
        expect(cmds.some(c => c.includes('mv') && c.includes('.bak-') && /skills\/s'/.test(c))).toBe(true);
    });

    it('拿不到 capabilityDirectory 时不贸然挪目录', async () => {
        script([
            { match: 'status', result: statusJson([{ slug: 's', localVersion: '1.0' }]) },
            { match: 'install', result: { code: 0, output: '{}', error: '' } },
        ]);
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'a', slugs: ['s'], force: true,
        });
        expect(r.ok).toBe(false);
        expect(r.failures[0].error).toBe('UNKNOWN_SKILL_DIR');
        const cmds = ssh.execCommand.mock.calls.map(c => String(c[3]));
        expect(cmds.some(c => c.includes('mv '))).toBe(false);
    });

    it('CLI 不存在时返回 CLI_NOT_FOUND，不误报成安装失败', async () => {
        script([{
            match: 'status',
            result: { code: 127, output: '', error: 'bash: /root/.costrict/bin/cs-cloud: No such file or directory' },
        }]);
        const r = await skillSync.syncSkills({ cloudIp: IP, password: PW, agent: 'a', slugs: ['s'] });
        expect(r.ok).toBe(false);
        expect(r.error).toBe('CLI_NOT_FOUND');
        expect(r.phase).toBe('status');
    });

    it('安装失败时保留已装列表，便于判断部分成功', async () => {
        let statusCalls = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('install')) {
                // 装的是编号，从 id-bad 认出来
                if (cmd.includes('id-bad')) return { code: 1, output: '', error: 'skill not found on hub' };
                return { code: 0, output: '{}', error: '' };
            }
            statusCalls++;
            return statusJson(statusCalls === 1 ? [] : [{ slug: 'good', localVersion: '1' }]);
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'a', slugs: ['good', 'bad'],
        });
        expect(r.ok).toBe(false);
        expect(r.error).toBe('INSTALL_FAILED');
        expect(r.installed).toEqual(['good']);
        expect(r.detail).toContain('not found');
    });

    it('slug 里有单引号也不会破坏命令（转义正确）', async () => {
        // 这条只验 q() 的转义：search / install 都放行，slug 原样用固定应答，
        // 不依赖从命令里反解（反解反而会把被测的转义逻辑混进断言里）
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search')) return searchJson([hubItem("we'ird")]);
            if (cmd.includes('install')) return { code: 0, output: '{}', error: '' };
            return statusJson([]);
        });
        await skillSync.syncSkills({ cloudIp: IP, password: PW, agent: 'a', slugs: ["we'ird"] });
        const searchCmd = ssh.execCommand.mock.calls.map(c => c[3]).find(c => c.includes('search'));
        expect(searchCmd).toContain(`'we'\\''ird'`);
    });
});

/**
 * skillhub status 读的是注册表，不是文件系统：目录被删掉后它照样报
 * status=Downloaded + 原版本号。不校验磁盘就会误报"已是最新"，
 * 用户看到的现象正是"明明没装，点更新还说已是最新 2 个"。
 */
describe('skill_sync 磁盘校验（注册表说装了但文件不在）', () => {
    beforeEach(() => ssh.execCommand.mockReset());

    /** status 说 s 在，磁盘探测结果由 disk 参数决定 */
    function mockWithDisk({ items, diskSlugs, dir = '/root/.codex' }) {
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('install')) return { code: 0, output: '{"installed":true}', error: '' };
            if (cmd.includes('skillhub status')) {
                return { code: 0, output: JSON.stringify({
                    capabilityDirectory: dir,
                    localState: items,
                }), error: '' };
            }
            if (cmd.includes('[ -f ')) {
                // 真实命令末尾有 `; true`，退出码恒为 0
                return { code: 0, output: diskSlugs.map(s => `OK ${s}`).join('\n'), error: '' };
            }
            return { code: 1, output: '', error: 'unexpected' };
        });
    }

    it('注册表报已装但磁盘没有 → 视为未安装并重装', async () => {
        let installCount = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('install')) { installCount++; return { code: 0, output: '{"installed":true}', error: '' }; }
            if (cmd.includes('skillhub status')) {
                return { code: 0, output: JSON.stringify({
                    capabilityDirectory: '/root/.codex',
                    localState: [{ slug: 'env-ops', localVersion: '8.0.0' }],
                }), error: '' };
            }
            if (cmd.includes('[ -f ')) {
                // 第一次探磁盘为空（被删了），装完之后才出现
                return { code: 0, output: installCount ? 'OK env-ops' : '', error: '' };
            }
            return { code: 1, output: '', error: 'unexpected' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['env-ops'], expected: { 'env-ops': '8.0.0' },
        });
        expect(installCount).toBe(1);
        expect(r.ok).toBe(true);
        expect(r.installed).toEqual(['env-ops']);
        // 补装成功才叫"修好"
        expect(r.repaired).toEqual(['env-ops']);
    });

    it('磁盘上确实有文件 → 正常跳过，且不报"修复"', async () => {
        mockWithDisk({
            items: [{ slug: 'env-ops', localVersion: '8.0.0' }],
            diskSlugs: ['env-ops'],
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['env-ops'], expected: { 'env-ops': '8.0.0' },
        });
        expect(r.ok).toBe(true);
        expect(r.skipped).toEqual(['env-ops']);
        // 回归：文件一直在时，每次点更新都不能显示"修复/补装"
        expect(r.repaired).toEqual([]);
        expect(ssh.execCommand.mock.calls.filter(c => c[3].includes('install'))).toHaveLength(0);
    });

    it('连续同步时，第二次不再报补装（不会每次都显示修复）', async () => {
        // 第一次：磁盘空 → 装 → 有；第二次：磁盘有 → 跳过
        let installs = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('install')) { installs++; return { code: 0, output: '{"installed":true}', error: '' }; }
            if (cmd.includes('skillhub status')) {
                return { code: 0, output: JSON.stringify({
                    capabilityDirectory: '/root/.codex',
                    localState: [{ slug: 'env-ops', localVersion: '8.0.0' }],
                }), error: '' };
            }
            if (cmd.includes('[ -f ')) {
                return { code: 0, output: installs ? 'OK env-ops' : '', error: '' };
            }
            return { code: 1, output: '', error: 'unexpected' };
        });
        const args = { cloudIp: IP, password: PW, agent: 'codex', slugs: ['env-ops'], expected: { 'env-ops': '8.0.0' } };
        const first = await skillSync.syncSkills(args);
        expect(first.repaired).toEqual(['env-ops']);
        const second = await skillSync.syncSkills(args);
        expect(second.repaired).toEqual([]);
        expect(second.skipped).toEqual(['env-ops']);
        expect(installs).toBe(1);
    });

    it('磁盘探测失败（SSH 抖动）时退回信任注册表，不误报补装', async () => {
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('skillhub status')) {
                return { code: 0, output: JSON.stringify({
                    capabilityDirectory: '/root/.codex',
                    localState: [{ slug: 'env-ops', localVersion: '8.0.0' }],
                }), error: '' };
            }
            if (cmd.includes('[ -f ')) return { code: 255, output: '', error: 'Connection reset' };
            return { code: 1, output: '', error: 'unexpected' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['env-ops'], expected: { 'env-ops': '8.0.0' },
        });
        expect(r.ok).toBe(true);
        expect(r.skipped).toEqual(['env-ops']);
        expect(r.repaired).toEqual([]);
    });

    it('install 报成功但文件仍不在 → 报 INSTALL_FAILED，不能谎报成功', async () => {
        mockWithDisk({
            items: [{ slug: 'env-ops', localVersion: '8.0.0' }],
            diskSlugs: [],       // 装完磁盘上依然没有
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['env-ops'],
        });
        expect(r.ok).toBe(false);
        expect(r.error).toBe('INSTALL_FAILED');
        expect(r.phase).toBe('verify');
        expect(r.detail).toContain('/root/.codex/skills');
    });

    it('磁盘探测命令带 `; true`，避免最后一条 [ -f ] 为假时退出码 1 被误判为失败', async () => {
        mockWithDisk({ items: [], diskSlugs: [] });
        await skillSync.syncSkills({ cloudIp: IP, password: PW, agent: 'codex', slugs: ['x'] });
        const probe = ssh.execCommand.mock.calls.map(c => c[3]).find(c => c.includes('[ -f '));
        expect(probe.trim().endsWith('; true')).toBe(true);
    });
});

describe('skill_sync 默认 agent', () => {
    it('默认 agent 是 codex（技能落在 ~/.codex/skills），不是 csc 也不是工作区名', () => {
        // 测试环境把 loadShenmaConfig mock 成空对象，这里验的是代码内的兜底值。
        // 必须是 codex：csc 的后端目录是 ~/.costrict/skills，codex 不读那里。
        expect(skillSync.defaultAgent()).toBe('codex');
    });

    it('syncSkills 未指定 agent 时，install 命令用默认后端类型', async () => {
        ssh.execCommand.mockReset();
        script([{ match: 'status', result: statusJson([]) }, { match: 'install', result: { code: 0, output: '{}' } }]);
        await skillSync.syncSkills({ cloudIp: IP, password: PW, slugs: ['s'] });
        const cmd = ssh.execCommand.mock.calls.find(c => c[3].includes('install'))[3];
        expect(cmd).toContain("--agent 'codex'");
    });

    it('readInstalled 未指定 agent 时也用默认后端，不能把 undefined 拼进命令', async () => {
        // 实机踩过：/skill-status 调 readInstalled 不传 agent，命令里就出现字面量
        // 'undefined'，CLI 报 "default agent 「undefined」 has no registered
        // capability activation layout"，页面显示 CLI_FAILED。
        ssh.execCommand.mockReset();
        script([{ match: 'status', result: statusJson([{ slug: 'a', localVersion: '1.0' }]) }]);
        const r = await skillSync.readInstalled(IP, PW, undefined, ['a']);
        const cmd = ssh.execCommand.mock.calls[0][3];
        expect(cmd).toContain("--agent 'codex'");
        expect(cmd).not.toContain('undefined');
        expect(r.ok).toBe(true);
        expect(r.agent).toBe('codex');
        expect(r.versions.a.version).toBe('1.0');
    });
});

describe('skill_sync.diffSkills', () => {
    beforeEach(() => ssh.execCommand.mockReset());

    it('列出每项的本机版本、期望版本与是否需要更新', async () => {
        script([{ match: 'status', result: statusJson([
            { slug: 'a', localVersion: '1.0' },
            { slug: 'b', localVersion: '0.9' },
        ]) }]);
        const r = await skillSync.diffSkills(IP, PW, 'agent', ['a', 'b', 'c'], { a: '1.0', b: '1.0', c: '3.0' });
        expect(r.ok).toBe(true);
        const by = Object.fromEntries(r.items.map(i => [i.slug, i]));
        expect(by.a.up_to_date).toBe(true);
        expect(by.b.up_to_date).toBe(false);
        expect(by.c.installed).toBe(false);
        expect(by.c.local_version).toBeNull();
    });

    it('读状态失败时把错误透传出去', async () => {
        script([{ match: 'status', result: { code: 1, output: '', error: 'permission denied' } }]);
        const r = await skillSync.diffSkills(IP, PW, 'agent', ['a'], {});
        expect(r.ok).toBe(false);
        expect(r.error).toBe('CLI_FAILED');
    });
});

describe('skill_sync.probeTools', () => {
    beforeEach(() => ssh.execCommand.mockReset());

    // 探测脚本的应答格式：__PATH_<名字>=<绝对路径|MISS>，随后 __VER_<名字>__ 起是版本输出
    const RICH = [
        '__PATH_codex=/usr/local/bin/codex',
        '__PATH_cs-cloud=/root/.costrict/bin/cs-cloud',
        '__VER_codex__',
        'codex-cli 0.153.4',
        '__VER_cs-cloud__',
        '\x1b[36mcs-cloud version: 1.2.87\x1b[0m',
    ].join('\n');

    it('同时探到 codex 与 cs-cloud 的路径与版本', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: RICH, error: '' });
        const t = await skillSync.probeTools(IP, PW);
        expect(t.ok).toBe(true);
        expect(t.codex).toEqual({ installed: true, version: '0.153.4', path: '/usr/local/bin/codex' });
        expect(t.cs_cloud.version).toBe('1.2.87');
        expect(t.cs_cloud.path).toBe('/root/.costrict/bin/cs-cloud');
    });

    it('codex 不存在时 ok=false（初始化要据此拒绝）', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 0,
            output: [
                '__PATH_codex=MISS',
                '__PATH_cs-cloud=/root/.costrict/bin/cs-cloud',
                '__VER_cs-cloud__',
                'version: 1.2.87',
            ].join('\n'),
            error: '',
        });
        const t = await skillSync.probeTools(IP, PW);
        expect(t.ok).toBe(false);
        expect(t.codex.installed).toBe(false);
        expect(t.cs_cloud.installed).toBe(true);
    });

    it('有路径但版本取不到，不算装上', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 0,
            output: ['__PATH_codex=/usr/local/bin/codex', '__VER_codex__', ''].join('\n'),
            error: '',
        });
        const t = await skillSync.probeTools(IP, PW);
        expect(t.codex.path).toBe('/usr/local/bin/codex');
        expect(t.codex.installed).toBe(false);
    });

    it('只有版本没有路径，不算装上', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 0,
            output: ['__PATH_codex=MISS', '__VER_codex__', 'codex-cli 1.0.0'].join('\n'),
            error: '',
        });
        const t = await skillSync.probeTools(IP, PW);
        expect(t.codex.installed).toBe(false);
    });

    it('登录 shell 的横幅噪声不影响解析（只认哨兵行）', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 0,
            output: [
                'Welcome to Ubuntu 22.04 LTS',
                '*** System restart required ***',
                '__PATH_codex=/usr/bin/codex',
                '__VER_codex__',
                'codex-cli 0.150.0',
                'motd: have a nice day',
            ].join('\n'),
            error: '',
        });
        const t = await skillSync.probeTools(IP, PW);
        expect(t.codex).toEqual({ installed: true, version: '0.150.0', path: '/usr/bin/codex' });
    });

    it('缺地址或密码时不执行 SSH', async () => {
        expect((await skillSync.probeTools('', PW)).ok).toBe(false);
        expect((await skillSync.probeTools(IP, '')).ok).toBe(false);
        expect(ssh.execCommand).not.toHaveBeenCalled();
    });

    it('SSH 抛错时返回未安装，不向外抛', async () => {
        ssh.execCommand.mockRejectedValue(new Error('timed out'));
        const t = await skillSync.probeTools(IP, PW);
        expect(t.ok).toBe(false);
        expect(t.codex.installed).toBe(false);
    });

    it('ANSI 颜色码不影响版本解析', () => {
        expect(skillSync.parseCsCloudVersion('\x1b[32mcs-cloud version: 2.0.1\x1b[0m')).toBe('2.0.1');
        expect(skillSync.parseCodexVersion('\x1b[1mcodex-cli 0.9.0\x1b[0m')).toBe('0.9.0');
    });

    // 判定口径：运维手工 SSH 登录后能用就算装好。平台发的非交互 SSH 不读
    // ~/.bashrc（codex 常只写在里面），所以探测必须进 `bash -i` 跑。
    it('探测走交互 shell（对齐人工登录看到的环境）', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: RICH, error: '' });
        await skillSync.probeTools(IP, PW);
        const cmd = ssh.execCommand.mock.calls[0][3];
        // 最外层是 HOME 对齐前缀（runRemote 统一前置），探测体仍然是交互 shell
        expect(cmd).toMatch(/bash -i -c '/);
        expect(cmd).toContain('2>/dev/null');
    });

    it('用 type -P 而不是 command -v（后者会把 alias 当成路径）', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: RICH, error: '' });
        await skillSync.probeTools(IP, PW);
        const cmd = ssh.execCommand.mock.calls[0][3];
        // 只约束交互 shell 内的探测体：外层 HOME 对齐前缀用 command -v 找
        // cs-cloud 是为了定位安装根，不是用来解析 codex 的路径
        const body = cmd.slice(cmd.indexOf("bash -i -c '"));
        expect(cmd).toContain('type -P codex');
        expect(cmd).toContain('type -P cs-cloud');
        expect(body).not.toContain('command -v');
    });

    it('按名字查 PATH，再回落家目录（不把路径喂给 command -v）', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: RICH, error: '' });
        await skillSync.probeTools(IP, PW);
        const cmd = ssh.execCommand.mock.calls[0][3];
        // 先按名字查，查不到再逐个候选目录看 -x
        expect(cmd).toContain('for d in "$HOME/.costrict/bin"');
        expect(cmd).toContain('[ -x "$d/codex" ]');
        expect(cmd).not.toMatch(/\/root\//);
        // 绝不能把带斜杠的路径喂给 command -v（那样它只检查那一个文件）
        expect(cmd).not.toMatch(/command -v\s+['"]?\//);
    });

    it('一次 SSH 取回路径+版本（避免交互 shell 反复启动）', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: RICH, error: '' });
        await skillSync.probeTools(IP, PW);
        expect(ssh.execCommand).toHaveBeenCalledTimes(1);
    });

    // PATH 前缀的构造细节已迁到 ssh 层，断言集中放在
    // tests/api/ssh_remote_path.test.js（那里跑的是真实实现，不是 mock）。
    it('remotePathPrefix 委托给 ssh 层，不再自己读配置', () => {
        skillSync.remotePathPrefix();
        expect(ssh.remotePathPrefix).toHaveBeenCalled();
    });
});

describe('skill_sync 429 限流重试', () => {
    beforeEach(() => {
        ssh.execCommand.mockReset();
        jest.useRealTimers();
    });

    it('安装遇到 429 只尝试一次，不重试', async () => {
        let installs = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('status')) return statusJson([]);
            if (cmd.includes('search')) return searchJson([hubItem('big-skill')]);
            if (cmd.includes('install')) {
                installs++;
                return { code: 1, output: '', error: 'api error: 429 {"message": "Too Many Requests"}' };
            }
            return { code: 1, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['big-skill'],
            expected: { 'big-skill': '1.0' },
        });
        expect(installs).toBe(1);
        expect(r.ok).toBe(false);
        expect(r.error).toBe('RATE_LIMITED');
    }, 30000);

    it('429 直接报 RATE_LIMITED，且保留原始输出', async () => {
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('status')) return statusJson([]);
            if (cmd.includes('search')) return searchJson([hubItem('big-skill')]);
            if (cmd.includes('install')) {
                return { code: 1, output: '', error: 'api error: 429 {"message": "Too Many Requests"}' };
            }
            return { code: 1, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['big-skill'],
            expected: { 'big-skill': '1.0' },
        });
        expect(r.ok).toBe(false);
        expect(r.error).toBe('RATE_LIMITED');
        expect(r.detail).toMatch(/429/);
    }, 30000);

    it('非 429 的安装失败不重试', async () => {
        let installs = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('status')) return statusJson([]);
            if (cmd.includes('search')) return searchJson([hubItem('nope')]);
            if (cmd.includes('install')) {
                installs++;
                return { code: 1, output: '', error: 'boom' };
            }
            return { code: 1, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['nope'],
            expected: { nope: '1.0' },
        });
        expect(installs).toBe(1);
        expect(r.ok).toBe(false);
        expect(r.error).toBe('INSTALL_FAILED');
    });
});

/**
 * 安装前用名字做绝对匹配拿编号。
 *
 * 实机踩过：`skillhub install <slug>` 对部分技能按名字解析不到
 * （ops-all-check / ops-experience-match / ops-complex-verify 报
 * `no visible cloud item matches`），但同一批技能 `search` 能搜到、
 * 按编号能查到也能装。所以平台自己先解析，且只认 slug 完全相等的那条。
 */
describe('skill_sync.resolveSkillId 绝对匹配', () => {
    beforeEach(() => { ssh.execCommand.mockReset(); });
    const reply = (items) => {
        ssh.execCommand.mockResolvedValue(searchJson(items));
    };

    it('slug 完全相等才取，返回编号', async () => {
        reply([hubItem('ops-report')]);
        const r = await skillSync.resolveSkillId(IP, PW, 'ops-report');
        expect(r).toEqual({ ok: true, id: 'id-ops-report' });
    });

    it('模糊命中的相邻技能不取（前缀相同的别的技能）', async () => {
        // search 是模糊的，会带回 ops-report-x；目标 ops-report 不在结果里
        reply([hubItem('ops-report-x'), hubItem('ops-reporting')]);
        const r = await skillSync.resolveSkillId(IP, PW, 'ops-report');
        expect(r).toEqual({ ok: true, id: null });
    });

    it('同名但未发布的不算可安装', async () => {
        reply([hubItem('s1', { status: 'draft' })]);
        const r = await skillSync.resolveSkillId(IP, PW, 's1');
        expect(r.ok).toBe(false);
        expect(r.error).toBe('SKILL_NOT_AVAILABLE');
        expect(r.detail).toContain('skill/draft');
    });

    it('同名但是 plugin 的不算可安装', async () => {
        reply([hubItem('s1', { itemType: 'plugin' })]);
        const r = await skillSync.resolveSkillId(IP, PW, 's1');
        expect(r.ok).toBe(false);
        expect(r.error).toBe('SKILL_NOT_AVAILABLE');
    });

    it('同 slug 出现多条时优先取 active 的 skill', async () => {
        reply([hubItem('s1', { id: 'old', status: 'archived' }), hubItem('s1', { id: 'new' })]);
        const r = await skillSync.resolveSkillId(IP, PW, 's1');
        expect(r.id).toBe('new');
    });

    it('search 失败原样带出，不默默当成"没有"', async () => {
        ssh.execCommand.mockResolvedValue({ code: 1, output: '', error: 'network down' });
        const r = await skillSync.resolveSkillId(IP, PW, 's1');
        expect(r.ok).toBe(false);
        expect(r.error).toBe('SEARCH_FAILED');
    });

    it('返回非 JSON 时明确报错', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: '<html>oops</html>', error: '' });
        const r = await skillSync.resolveSkillId(IP, PW, 's1');
        expect(r.ok).toBe(false);
        expect(r.error).toBe('SEARCH_BAD_JSON');
    });

    it('不在 hub 里 → 装的时候报 SKILL_NOT_FOUND，且不调用 install', async () => {
        reply([]);
        const r = await skillSync.installOne(IP, PW, 'codex', 'missing-skill');
        expect(r.ok).toBe(false);
        expect(r.error).toBe('SKILL_NOT_FOUND');
        const calledInstall = ssh.execCommand.mock.calls.some(c => String(c[3]).includes('install'));
        expect(calledInstall).toBe(false);
    });

    it('install 传的是编号，不是 slug', async () => {
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => (
            cmd.includes('search')
                ? searchJson([hubItem('ops-all-check')])
                : { code: 0, output: '{}', error: '' }
        ));
        await skillSync.installOne(IP, PW, 'codex', 'ops-all-check');
        const installCmd = ssh.execCommand.mock.calls.map(c => String(c[3])).find(c => c.includes('install'));
        expect(installCmd).toContain("install 'id-ops-all-check'");
        expect(installCmd).not.toContain("install 'ops-all-check'");
    });
});

/**
 * SSH 传输层抖动不能判成"技能装不上"。
 *
 * 执行机 sshd 默认 MaxStartups 10:30:100，未认证连接偏多时直接断开握手，
 * 报 `kex_exchange_identification: read: Connection reset by peer`。
 * 重连一次通常就好了；以前这类错误被当成 INSTALL_FAILED 直接抛给用户。
 */
describe('skill_sync SSH 抖动重试', () => {
    beforeEach(() => { ssh.execCommand.mockReset(); });

    it('识别常见的 SSH 抖动报错', () => {
        const t = skillSync.isSshTransient;
        expect(t('kex_exchange_identification: read: Connection reset by peer')).toBe(true);
        expect(t('Connection reset by 10.103.94.203 port 22')).toBe(true);
        expect(t('Connection closed by 10.103.94.203 port 22')).toBe(true);
        expect(t('Broken pipe')).toBe(true);
        // 业务错误不能被误判成抖动
        expect(t('no visible cloud item matches "x"')).toBe(false);
        expect(t('429 Too Many Requests')).toBe(false);
        expect(t('')).toBe(false);
    });

    it('install 撞上连接重置 → 重试后成功', async () => {
        let installCalls = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search')) return searchJson([hubItem('s1')]);
            installCalls++;
            if (installCalls === 1) {
                return { code: 255, output: '',
                    error: 'kex_exchange_identification: read: Connection reset by peer' };
            }
            return { code: 0, output: '{}', error: '' };
        });
        const r = await skillSync.installOne(IP, PW, 'codex', 's1');
        expect(r.ok).toBe(true);
        expect(installCalls).toBe(2);
    });

    it('一直抖动 → SSH_UNREACHABLE，而不是 INSTALL_FAILED', async () => {
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search')) return searchJson([hubItem('s1')]);
            return { code: 255, output: '',
                error: 'kex_exchange_identification: read: Connection reset by peer' };
        });
        const r = await skillSync.installOne(IP, PW, 'codex', 's1');
        expect(r.ok).toBe(false);
        expect(r.error).toBe('SSH_UNREACHABLE');
    });

    it('search 步骤抖动也重试', async () => {
        let searches = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search')) {
                searches++;
                if (searches === 1) {
                    return { code: 255, output: '', error: 'Connection closed by 1.2.3.4 port 22' };
                }
                return searchJson([hubItem('s1')]);
            }
            return { code: 0, output: '{}', error: '' };
        });
        const r = await skillSync.installOne(IP, PW, 'codex', 's1');
        expect(r.ok).toBe(true);
        expect(searches).toBe(2);
    });

    it('业务错误不重试（省时间，也避免掩盖真问题）', async () => {
        let installCalls = 0;
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (cmd.includes('search')) return searchJson([hubItem('s1')]);
            installCalls++;
            return { code: 1, output: '', error: 'no visible cloud item matches "s1"' };
        });
        const r = await skillSync.installOne(IP, PW, 'codex', 's1');
        expect(r.ok).toBe(false);
        expect(installCalls).toBe(1);
        expect(r.error).toBe('INSTALL_FAILED');
    });
});

/**
 * 各技能互不影响：一个失败不能中断后面的。
 *
 * 实机踩过：技能组里排在最前的是 `ops-unmatched-diagnose`（上千个资产文件，
 * 逐条下载必撞 429），旧实现遇到第一个失败就 return，于是后面 3 个本来
 * 能装的全都没尝试——表现就是"永远差那 4 个"。
 */
describe('skill_sync 部分失败不中断', () => {
    beforeEach(() => { ssh.execCommand.mockReset(); });

    it('第一个 429 失败后，后面的继续装', async () => {
        // 用一个"谁装过谁就在 registry 里"的假机器。status 输出不带
        // capabilityDirectory，因此不做磁盘探测、直接信任 registry——
        // 这里要验的是"失败不中断"，不是落盘校验（那个另有专门用例）。
        const onDisk = new Set();
        const SLUGS = ['ops-unmatched-diagnose', 'a', 'b', 'c'];
        ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('search')) return searchJson(SLUGS.map(s => hubItem(s)));
            const inst = /install '([^']+)'/.exec(cmd);
            if (inst) {
                // 装的是编号，反查回 slug
                const slug = inst[1].replace(/^id-/, '');
                if (slug === 'ops-unmatched-diagnose') {
                    return { code: 1, output: '', error: 'api error: 429 Too Many Requests' };
                }
                onDisk.add(slug);
                return { code: 0, output: '{}', error: '' };
            }
            return statusJson([...onDisk].map(s => ({ slug: s, localVersion: '1.0' })));
        });

        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            slugs: ['ops-unmatched-diagnose', 'a', 'b', 'c'],
        });

        // 整体失败（有失败项），但不是"全都没装"——后面 3 个确实装上了
        expect(r.ok).toBe(false);
        expect(r.installed).toEqual(['a', 'b', 'c']);
        expect(r.failures).toHaveLength(1);
        expect(r.failures[0]).toMatchObject({ slug: 'ops-unmatched-diagnose', error: 'RATE_LIMITED' });
    });

    it('失败项的 error/detail 原样带出，供页面展示', async () => {
        ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('search')) return searchJson([hubItem('x')]);
            if (cmd.includes('install')) return { code: 1, output: '', error: 'api error: 429 Too Many Requests' };
            return statusJson([]);
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['x'],
        });
        expect(r.ok).toBe(false);
        expect(r.failures[0].detail).toContain('429');
        expect(r.message).toContain('0 个');
    });

    it('全部成功时 failures 为空数组，ok=true', async () => {
        // 初始为空、装完才有 —— 否则会被判为"已是最新"直接 skip
        const installed = new Set();
        ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('search')) return searchJson([hubItem('a')]);
            if (cmd.includes('install')) { installed.add('a'); return { code: 0, output: '{}', error: '' }; }
            return statusJson([...installed].map(s => ({ slug: s, localVersion: '1.0' })));
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['a'],
        });
        expect(r.ok).toBe(true);
        expect(r.failures).toEqual([]);
        expect(r.installed).toEqual(['a']);
    });

    it('CLI 报成功但文件没落盘 → 计入 failures，不算 installed', async () => {
        ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
            if (cmd.includes('search') && !cmd.includes('install')) return searchJson(autoHub(cmd));
            if (cmd.includes('search')) return searchJson([hubItem('ghost')]);
            if (cmd.includes('install')) return { code: 0, output: '{}', error: '' };
            // status 始终不返回该 slug、磁盘探测也找不到
            return statusJson([]);
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex', slugs: ['ghost'],
        });
        expect(r.ok).toBe(false);
        expect(r.installed).toEqual([]);
        expect(r.failures[0]).toMatchObject({ slug: 'ghost', error: 'INSTALL_FAILED', phase: 'verify' });
    });
});

/**
 * 插件：hub 条目类型是 plugin，落盘位置由 skillhub 的 marketplace 布局决定，
 * 平台只认 status --json 的 localPath，不按 skills/<slug> 猜。
 */
describe('skill_sync：插件安装', () => {
    beforeEach(() => ssh.execCommand.mockReset());

    it('按 itemType=plugin 取编号并安装，校验 localPath 存在', async () => {
        const cmds = [];
        let didInstall = false;
        ssh.execCommand.mockImplementation(async (_ip, _user, _pw, cmd) => {
            cmds.push(String(cmd));
            if (/skillhub search/.test(cmd)) {
                return searchJson([hubItem('cosknow', { itemType: 'plugin' })]);
            }
            if (/skillhub install/.test(cmd)) {
                didInstall = true;
                return { code: 0, output: '{"installed":true}', error: '' };
            }
            if (/skillhub status/.test(cmd)) {
                // 安装前执行机上是空的，安装后 status 才给出 localPath
                return didInstall
                    ? statusJson([{ slug: 'cosknow', localVersion: '2.7.0', itemType: 'plugin',
                        localPath: '/root/.codex/plugins/cosknow' }])
                    : statusJson([]);
            }
            if (/\[ -d/.test(cmd)) return { code: 0, output: 'OK cosknow', error: '' };
            if (/\[ -f/.test(cmd)) return { code: 0, output: 'MISSING', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cosknow', type: 'plugin' }],
            expected: { cosknow: '2.7.0' },
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toEqual(['cosknow']);
        const search = cmds.find(c => /skillhub search/.test(c));
        expect(search).toContain("'cosknow'");
        // 每条命令都带 HOME 对齐前缀（含 `[ -d "$H" ]`），所以按 localPath 找那条校验命令
        const probe = cmds.find(c => c.includes("'/root/.codex/plugins/cosknow'"));
        expect(probe).toContain('[ -d');
        expect(probe).toContain('/root/.codex/plugins/cosknow');
    });

    it('有 hub 访问时插件优先 git clone，不再等 hub 逐个下载', async () => {
        const findItem = jest.spyOn(skillhub, 'findItem').mockResolvedValue({
            slug: 'cloud-dfx-ops',
            sourceRepoUrl: 'https://git.example.com/u-x/cloud-dfx-ops',
            sourceRepoRef: 'main',
            gitSha: '19c082f0e1e9adbcc6fe8e8eaf2abf310352dbad',
        });
        let installed = false;
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            cmds.push(c);
            if (/skillhub status/.test(c)) {
                return statusJson(installed ? [{
                    slug: 'cloud-dfx-ops', itemType: 'plugin', localVersion: '2.0.0+5d968fe',
                    localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                }] : []);
            }
            if (/git ls-remote/.test(c)) {
                return { code: 0, output: '5d968fe0e1e9adbcc6fe8e8eaf2abf310352dbad', error: '' };
            }
            if (/plugin marketplace add/.test(c)) return { code: 0, output: '', error: '' };
            if (/plugin add /.test(c)) { installed = true; return { code: 0, output: 'installed', error: '' }; }
            if (/plugin list --json/.test(c)) {
                return { code: 0, output: JSON.stringify(installed ? {
                    installed: [{
                        name: 'cloud-dfx-ops', pluginId: 'cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                        installed: true,
                        marketplaceSource: { sourceType: 'local', source: '/root/.costrict/cs-bridge/hub/codex-plugin-marketplaces/cloud-dfx-ops' },
                    }],
                } : { installed: [] }), error: '' };
            }
            if (/\[ -d/.test(c)) return { code: 0, output: 'OKP cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
            expected: { 'cloud-dfx-ops': '2.0.0' },
            hubProvider: () => ({ token: 't', workspaceId: 'w' }),
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toContain('cloud-dfx-ops');
        expect(findItem).toHaveBeenCalledWith('cloud-dfx-ops',
            expect.objectContaining({ token: 't', workspaceId: 'w', type: 'plugin' }));
        expect(cmds.some(c => /git ls-remote/.test(c))).toBe(true);
        expect(cmds.some(c => /plugin add .*cloud-dfx-ops.*costrict-hub-cloud-dfx-ops/.test(c))).toBe(true);
        // 关键：根本不进 hub 安装（大插件会卡 3 分钟）
        expect(cmds.some(c => /skillhub search|skillhub install/.test(c))).toBe(false);
        findItem.mockRestore();
    });

    it('hub 条目没有仓库地址时，插件退回 hub 安装', async () => {
        const findItem = jest.spyOn(skillhub, 'findItem').mockResolvedValue({
            slug: 'cosknow',
        });
        let didInstall = false;
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            cmds.push(c);
            if (/skillhub search/.test(c)) return searchJson([hubItem('cosknow', { itemType: 'plugin' })]);
            if (/skillhub install/.test(c)) {
                didInstall = true;
                return { code: 0, output: '{"installed":true}', error: '' };
            }
            if (/skillhub status/.test(c)) {
                return didInstall
                    ? statusJson([{ slug: 'cosknow', localVersion: '2.7.0', itemType: 'plugin',
                        localPath: '/root/.codex/plugins/cosknow' }])
                    : statusJson([]);
            }
            if (/\[ -d/.test(c)) return { code: 0, output: 'OK cosknow', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cosknow', type: 'plugin' }],
            expected: { cosknow: '2.7.0' },
            hubProvider: () => ({ token: 't', workspaceId: 'w' }),
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toContain('cosknow');
        expect(cmds.filter(c => /skillhub install/.test(c))).toHaveLength(1);
        expect(cmds.some(c => /plugin add /.test(c))).toBe(false);
        findItem.mockRestore();
    });

    it('插件 localPath 是 plugin:<slug>@<marketplace> 时用 codex 注册表校验，不误判没装', async () => {
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _user, _pw, cmd) => {
            cmds.push(String(cmd));
            if (/skillhub status/.test(cmd)) {
                return statusJson([{
                    slug: 'cloud-dfx-ops', itemType: 'plugin', localVersion: '2.0.0+19c082f',
                    localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                }]);
            }
            if (/plugin list --json/.test(cmd)) {
                // 真实输出前面会掺一行远端 catalog 警告
                return { code: 0, output: 'Warning: failed to refresh remote catalog\n' + JSON.stringify({
                    installed: [{
                        name: 'cloud-dfx-ops', pluginId: 'cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                        installed: true,
                        marketplaceSource: { sourceType: 'local', source: '/root/.costrict/cs-bridge/hub/codex-plugin-marketplaces/cloud-dfx-ops' },
                    }],
                }), error: '' };
            }
            if (/\[ -d/.test(cmd)) return { code: 0, output: 'OKP cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
            expected: { 'cloud-dfx-ops': '2.0.0+19c082f' },
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toEqual([]);
        // 不能拿 "plugin:..." 去做 [ -d ]，否则永远判成没装、反复重装
        expect(cmds.some(c => /\[ -d [^;]*plugin:cloud-dfx-ops/.test(c))).toBe(false);
        expect(cmds.some(c => /plugin list --json/.test(c))).toBe(true);
        expect(cmds.some(c => /\[ -d [^;]*codex-plugin-marketplaces\/cloud-dfx-ops/.test(c))).toBe(true);
    });

    it('codex 注册表查不到时信任注册表，不反复重装', async () => {
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _user, _pw, cmd) => {
            cmds.push(String(cmd));
            if (/skillhub status/.test(cmd)) {
                return statusJson([{
                    slug: 'cloud-dfx-ops', itemType: 'plugin', localVersion: '2.0.0+19c082f',
                    localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                }]);
            }
            if (/plugin list --json/.test(cmd)) return { code: 1, output: '', error: 'codex: not found' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
            expected: { 'cloud-dfx-ops': '2.0.0+19c082f' },
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toEqual([]);
        expect(cmds.some(c => /skillhub install/.test(c))).toBe(false);
    });

    it('插件安装 429 时改用 codex git clone（仓库地址从 hub 条目接口取）', async () => {
        const cfg = require('../../config');
        jest.spyOn(cfg, 'loadShenmaConfig').mockReturnValue({ skill_sync_install_retry: 0 });
        const findItem = jest.spyOn(skillhub, 'findItem').mockResolvedValue({
            slug: 'cloud-dfx-ops',
            sourceRepoUrl: 'https://git-common-shenma.sangfor.com.cn/u-zuUCORCP/cloud-dfx-ops',
            sourceRepoRef: 'main',
            gitSha: '19c082f0e1e9adbcc6fe8e8eaf2abf310352dbad',
        });
        let installed = false;
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            cmds.push(c);
            if (/skillhub status/.test(c)) {
                return statusJson(installed ? [{
                    slug: 'cloud-dfx-ops', itemType: 'plugin', localVersion: '2.0.0+19c082f',
                    localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                }] : []);
            }
            if (/skillhub search/.test(c)) return searchJson([hubItem('cloud-dfx-ops', { itemType: 'plugin' })]);
            if (/skillhub install/.test(c)) {
                return { code: 1, output: '', error: 'api error: 429 {"message":"Too Many Requests"}' };
            }
            if (/git ls-remote/.test(c)) {
                return { code: 0, output: '5d968fe0e1e9adbcc6fe8e8eaf2abf310352dbad', error: '' };
            }
            if (/python3 - .*cloud-dfx-ops/.test(c)) {
                return { code: 0, output: '2.0.0+5d968fe\n', error: '' };
            }
            if (/plugin marketplace add/.test(c)) return { code: 0, output: '', error: '' };
            if (/plugin add /.test(c)) { installed = true; return { code: 0, output: 'installed', error: '' }; }
            if (/plugin list --json/.test(c)) {
                return { code: 0, output: JSON.stringify(installed ? {
                    installed: [{
                        name: 'cloud-dfx-ops', pluginId: 'cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                        installed: true,
                        marketplaceSource: { sourceType: 'local', source: '/root/.costrict/cs-bridge/hub/codex-plugin-marketplaces/cloud-dfx-ops' },
                    }],
                } : { installed: [] }), error: '' };
            }
            if (/\[ -d/.test(c)) return { code: 0, output: 'OKP cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
        });
        expect(findItem).toHaveBeenCalledWith('cloud-dfx-ops',
            expect.objectContaining({ type: 'plugin' }));
        findItem.mockRestore();
        expect(r.ok).toBe(true);
        expect(r.installed).toContain('cloud-dfx-ops');
        // 写 marketplace.json + codex 的两个命令都要有
        expect(cmds.some(c => /base64 -d .*marketplace\.json/.test(c))).toBe(true);
        expect(cmds.some(c => /plugin add .*cloud-dfx-ops.*costrict-hub-cloud-dfx-ops/.test(c))).toBe(true);
        // 429 只试一次，失败立刻走 clone，不再重试 hub 安装
        expect(cmds.filter(c => /skillhub install/.test(c))).toHaveLength(1);
        // 不能用 install.json 里过期的 sha，要取分支当前 HEAD
        const mpCmd = cmds.find(c => /base64 -d .*marketplace\.json/.test(c));
        const b64 = mpCmd.match(/echo '([A-Za-z0-9+/=]+)'/)[1];
        const mp = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
        expect(mp.plugins[0].source.sha).toBe('5d968fe0e1e9adbcc6fe8e8eaf2abf310352dbad');
        // 版本只写本地标记，不碰 cs-cloud 的 state.json（那台机器可能根本
        // 没走 cs-cloud 装过）
        expect(cmds.some(c => /base64 -d > .*ops-install-meta\.json/.test(c))).toBe(true);
        expect(cmds.some(c => /python3 - .*cloud-dfx-ops.*5d968fe/.test(c))).toBe(false);
    });

    it('插件安装无输出退出 255（CLI 卡死）时也走 git clone', async () => {
        const cfg = require('../../config');
        jest.spyOn(cfg, 'loadShenmaConfig').mockReturnValue({ skill_sync_install_retry: 0 });
        jest.spyOn(skillhub, 'findItem').mockResolvedValue({
            slug: 'cloud-dfx-ops',
            sourceRepoUrl: 'https://git-common-shenma.sangfor.com.cn/u-zuUCORCP/cloud-dfx-ops',
            sourceRepoRef: 'main',
            gitSha: '19c082f0e1e9adbcc6fe8e8eaf2abf310352dbad',
        });
        let installed = false;
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            cmds.push(c);
            if (/skillhub status/.test(c)) {
                return statusJson(installed ? [{
                    slug: 'cloud-dfx-ops', itemType: 'plugin', localVersion: '2.0.0+5d968fe',
                    localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                }] : []);
            }
            if (/skillhub search/.test(c)) return searchJson([hubItem('cloud-dfx-ops', { itemType: 'plugin' })]);
            if (/skillhub install/.test(c)) return { code: 255, output: '', error: '' };
            if (/git ls-remote/.test(c)) return { code: 0, output: '5d968fe0e1e9adbcc6fe8e8eaf2abf310352dbad', error: '' };
            if (/python3 - .*cloud-dfx-ops/.test(c)) return { code: 0, output: '2.0.0+5d968fe\n', error: '' };
            if (/plugin marketplace add/.test(c)) return { code: 0, output: '', error: '' };
            if (/plugin add /.test(c)) { installed = true; return { code: 0, output: 'installed', error: '' }; }
            if (/plugin list --json/.test(c)) {
                return { code: 0, output: JSON.stringify(installed ? {
                    installed: [{
                        name: 'cloud-dfx-ops', pluginId: 'cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                        installed: true,
                        marketplaceSource: { sourceType: 'local', source: '/root/.costrict/cs-bridge/hub/codex-plugin-marketplaces/cloud-dfx-ops' },
                    }],
                } : { installed: [] }), error: '' };
            }
            if (/\[ -d/.test(c)) return { code: 0, output: 'OKP cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
        });
        expect(r.ok).toBe(true);
        expect(r.installed).toContain('cloud-dfx-ops');
        expect(cmds.filter(c => /skillhub install/.test(c))).toHaveLength(1);
        expect(cmds.some(c => /plugin add .*cloud-dfx-ops.*costrict-hub-cloud-dfx-ops/.test(c))).toBe(true);
    });

    it('安装命令超时不重试，直接走 git clone', async () => {
        const cfg = require('../../config');
        jest.spyOn(cfg, 'loadShenmaConfig').mockReturnValue({ skill_sync_install_retry: 3 });
        jest.spyOn(skillhub, 'findItem').mockResolvedValue({
            slug: 'cloud-dfx-ops',
            sourceRepoUrl: 'https://git-common-shenma.sangfor.com.cn/u-zuUCORCP/cloud-dfx-ops',
            sourceRepoRef: 'main',
            gitSha: '19c082f0e1e9adbcc6fe8e8eaf2abf310352dbad',
        });
        let installed = false;
        let installCalls = 0;
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            if (/skillhub status/.test(c)) {
                return statusJson(installed ? [{
                    slug: 'cloud-dfx-ops', itemType: 'plugin', localVersion: '2.0.0+5d968fe',
                    localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                }] : []);
            }
            if (/skillhub search/.test(c)) return searchJson([hubItem('cloud-dfx-ops', { itemType: 'plugin' })]);
            if (/skillhub install/.test(c)) {
                installCalls++;
                throw new Error('命令执行超时（180000ms）');
            }
            if (/git ls-remote/.test(c)) return { code: 0, output: '5d968fe0e1e9adbcc6fe8e8eaf2abf310352dbad', error: '' };
            if (/python3 - .*cloud-dfx-ops/.test(c)) return { code: 0, output: '2.0.0+5d968fe\n', error: '' };
            if (/plugin marketplace add/.test(c)) return { code: 0, output: '', error: '' };
            if (/plugin add /.test(c)) { installed = true; return { code: 0, output: 'installed', error: '' }; }
            if (/plugin list --json/.test(c)) {
                return { code: 0, output: JSON.stringify(installed ? {
                    installed: [{
                        name: 'cloud-dfx-ops', pluginId: 'cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                        installed: true,
                        marketplaceSource: { sourceType: 'local', source: '/root/.costrict/cs-bridge/hub/codex-plugin-marketplaces/cloud-dfx-ops' },
                    }],
                } : { installed: [] }), error: '' };
            }
            if (/\[ -d/.test(c)) return { code: 0, output: 'OKP cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
        });
        expect(installCalls).toBe(1);
        expect(r.ok).toBe(true);
        expect(r.installed).toContain('cloud-dfx-ops');
    });

    it('git 装完但 cs-cloud 注册表没登记：以 codex 状态+版本标记为准，不误报找不到安装目录', async () => {
        const findItem = jest.spyOn(skillhub, 'findItem').mockResolvedValue({
            slug: 'cloud-dfx-ops',
            sourceRepoUrl: 'https://git-common-shenma.sangfor.com.cn/u-zuUCORCP/cloud-dfx-ops',
            sourceRepoRef: 'main', gitSha: '19c082f0e1e9adbcc6fe8e8eaf2abf310352dbad',
        });
        let installed = false;
        const marker = Buffer.from(JSON.stringify({
            slug: 'cloud-dfx-ops', version: '2.0.0+5d968fe', gitSha: '5d968fe0e1e9adbcc6fe8e8eaf2abf310352dbad',
        })).toString('base64');
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            if (/skillhub status/.test(c)) {
                // 注册表始终不认这个插件（codex 直接装的）
                return statusJson([]);
            }
            if (/skillhub search/.test(c)) return searchJson([hubItem('cloud-dfx-ops', { itemType: 'plugin' })]);
            if (/skillhub install/.test(c)) {
                return { code: 1, output: '', error: 'api error: 429 {"message":"Too Many Requests"}' };
            }
            if (/git ls-remote/.test(c)) {
                return { code: 0, output: '5d968fe0e1e9adbcc6fe8e8eaf2abf310352dbad', error: '' };
            }
            if (/python3 - .*cloud-dfx-ops/.test(c)) return { code: 0, output: '2.0.0+5d968fe\n', error: '' };
            if (/plugin marketplace add/.test(c)) return { code: 0, output: '', error: '' };
            if (/plugin add /.test(c)) { installed = true; return { code: 0, output: 'installed', error: '' }; }
            if (/base64 -d > .*ops-install-meta\.json/.test(c)) return { code: 0, output: '', error: '' };
            if (/plugin list --json/.test(c)) {
                return { code: 0, output: JSON.stringify(installed ? {
                    installed: [{
                        name: 'cloud-dfx-ops', pluginId: 'cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                        installed: true,
                        marketplaceSource: { sourceType: 'local', source: '/root/.costrict/cs-bridge/hub/codex-plugin-marketplaces/cloud-dfx-ops' },
                    }],
                } : { installed: [] }), error: '' };
            }
            if (/\[ -d/.test(c)) {
                return { code: 0, output: `OKP cloud-dfx-ops\nMETA cloud-dfx-ops ${marker}`, error: '' };
            }
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
        });
        findItem.mockRestore();
        expect(r.ok).toBe(true);
        expect(r.installed).toContain('cloud-dfx-ops');
        expect(r.after['cloud-dfx-ops']).toEqual(expect.objectContaining({
            type: 'plugin', version: '2.0.0+5d968fe', source: 'codex',
        }));
    });

    it('搜索阶段就 429：插件同样直接走 git clone', async () => {
        const findItem = jest.spyOn(skillhub, 'findItem').mockResolvedValue({
            slug: 'cloud-dfx-ops',
            sourceRepoUrl: 'https://git-common-shenma.sangfor.com.cn/u-zuUCORCP/cloud-dfx-ops',
            sourceRepoRef: 'main', gitSha: '19c082f0e1e9adbcc6fe8e8eaf2abf310352dbad',
        });
        let installed = false;
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            cmds.push(c);
            if (/skillhub search/.test(c)) {
                return { code: 1, output: '', error: 'api error: 429 {"message":"Too Many Requests"}' };
            }
            if (/skillhub status/.test(c)) {
                return statusJson(installed ? [{
                    slug: 'cloud-dfx-ops', itemType: 'plugin', localVersion: '2.0.0+19c082f',
                    localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                }] : []);
            }
            if (/plugin marketplace add/.test(c)) return { code: 0, output: '', error: '' };
            if (/plugin add /.test(c)) { installed = true; return { code: 0, output: 'installed', error: '' }; }
            if (/plugin list --json/.test(c)) {
                return { code: 0, output: JSON.stringify(installed ? {
                    installed: [{
                        name: 'cloud-dfx-ops', installed: true,
                        marketplaceSource: { sourceType: 'local', source: '/x' },
                    }],
                } : { installed: [] }), error: '' };
            }
            if (/\[ -d/.test(c)) return { code: 0, output: 'OKP cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
        });
        findItem.mockRestore();
        expect(r.ok).toBe(true);
        expect(r.installed).toContain('cloud-dfx-ops');
        expect(cmds.filter(c => /skillhub search/.test(c))).toHaveLength(1);
        expect(cmds.some(c => /plugin add .*cloud-dfx-ops/.test(c))).toBe(true);
    });

    it('hub 上同名条目类型不匹配时拒绝安装（不把技能当插件装）', async () => {
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _user, _pw, cmd) => {
            cmds.push(String(cmd));
            if (/skillhub search/.test(cmd)) return searchJson([hubItem('cosknow')]);   // itemType: skill
            if (/skillhub status/.test(cmd)) return statusJson([]);
            return { code: 0, output: '{}', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cosknow', type: 'plugin' }],
        });
        expect(r.ok).toBe(false);
        expect(r.failures[0].detail).toContain('不是可安装的插件');
        expect(cmds.some(c => /skillhub install/.test(c))).toBe(false);
    });

    it('强制覆盖插件时用 localPath 备份/还原，不用 skills/<slug>', async () => {
        const cmds = [];
        const LOCAL = '/root/.codex/plugins/cosknow';
        ssh.execCommand.mockImplementation(async (_ip, _user, _pw, cmd) => {
            cmds.push(String(cmd));
            if (/skillhub search/.test(cmd)) return searchJson([hubItem('cosknow', { itemType: 'plugin' })]);
            if (/mv /.test(cmd)) return { code: 0, output: 'MOVED', error: '' };
            // 只认针对这个插件目录的探测：每条命令都带 HOME 对齐前缀，
            // 前缀里的 `[ -d "$H" ]` 会把 status/install 也一起吞掉
            if (cmd.includes(`[ -d '${LOCAL}' ]`)) return { code: 0, output: 'OK cosknow', error: '' };
            if (/skillhub install/.test(cmd)) return { code: 0, output: '{"installed":true}', error: '' };
            if (/skillhub status/.test(cmd)) {
                return statusJson([{ slug: 'cosknow', localVersion: '2.6.24', itemType: 'plugin', localPath: LOCAL }]);
            }
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cosknow', type: 'plugin' }],
            expected: { cosknow: '2.7.0' }, force: true,
        });
        expect(r.ok).toBe(true);
        const mv = cmds.find(c => /mv /.test(c));
        expect(mv).toContain(LOCAL);
        expect(mv).not.toContain('/skills/cosknow');
    });

    it('status 没给 localPath 时信任注册表，不误判成未安装', async () => {
        ssh.execCommand.mockImplementation(async () => statusJson([
            { slug: 'p', localVersion: '1.0', itemType: 'plugin' },
        ]));
        const r = await skillSync.readInstalled(IP, PW, 'codex', [{ slug: 'p', type: 'plugin' }]);
        expect(r.ok).toBe(true);
        expect(r.versions.p.version).toBe('1.0');
        expect(r.stale).toEqual([]);
        // 没路径时不瞎猜 skills/p；额外两次是问 codex 要插件状态、以及在
        // codex 注册缺失时重扫本地 marketplace（这里目录不存在，命令秒退），
        // 不影响"信任注册表"的结论
        expect(ssh.execCommand).toHaveBeenCalledTimes(3);
    });

    it('插件有 receipt.installedPath 时按目录验；codex 报未注册也不误判成未安装', async () => {
        const cmds = [];
        const INSTALLED = '/root/.codex/plugins/cache/hub/cloud-dfx-ops/2.1.2';
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            cmds.push(String(cmd));
            if (/skillhub status/.test(cmd)) {
                return statusJson([{
                    slug: 'cloud-dfx-ops', localVersion: '2.1.2', itemType: 'plugin',
                    localPath: 'plugin:cloud-dfx-ops@hub',
                    receipt: { installedPath: INSTALLED },
                }]);
            }
            if (/\[ -d/.test(cmd)) return { code: 0, output: 'OK cloud-dfx-ops', error: '' };
            if (/plugin list/.test(cmd)) return { code: 0, output: '{"installed":[]}', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.readInstalled(IP, PW, 'codex', [
            { slug: 'cloud-dfx-ops', type: 'plugin' },
        ]);
        expect(r.versions['cloud-dfx-ops'].version).toBe('2.1.2');
        expect(r.stale).toEqual([]);
        expect(cmds.some(c => c.includes(INSTALLED))).toBe(true);
        // 仍会问一次 codex 注册状态（注册丢失时要重扫），但目录在就不算没装
        expect(cmds.some(c => /plugin list/.test(c))).toBe(true);
    });

    it('codex 注册丢失但文件还在时，快速重扫 marketplace 而不是重装', async () => {
        let listCalls = 0;
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            cmds.push(c);
            if (/skillhub status/.test(c)) return statusJson([]);
            if (/plugin list/.test(c)) {
                listCalls += 1;
                return listCalls === 1
                    ? { code: 0, output: '{"installed":[]}', error: '' }
                    : {
                        code: 0,
                        output: JSON.stringify({
                            installed: [{
                                name: 'spec-developer',
                                pluginId: 'spec-developer@costrict-hub-spec-developer',
                                installed: true,
                                marketplaceName: 'costrict-hub-spec-developer',
                                marketplaceSource: {
                                    sourceType: 'local',
                                    source: '/root/.costrict/cs-bridge/hub/codex-plugin-marketplaces/spec-developer',
                                },
                            }],
                        }),
                        error: '',
                    };
            }
            if (/plugin marketplace add/.test(c)) return { code: 0, output: 'REREG=0', error: '' };
            if (/ops-install-meta/.test(c)) {
                const b64 = Buffer.from('{"version":"0.1.3+6cce566"}').toString('base64');
                return { code: 0, output: `OKP spec-developer\nMETA spec-developer ${b64}`, error: '' };
            }
            if (/\[ -d/.test(c)) return { code: 0, output: 'OKP spec-developer', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.readInstalled(IP, PW, 'codex', [{ slug: 'spec-developer', type: 'plugin' }]);
        expect(r.ok).toBe(true);
        expect(r.versions['spec-developer'].version).toBe('0.1.3+6cce566');
        expect(r.stale).toEqual([]);
        expect(cmds.some(c => /plugin marketplace add .*spec-developer/.test(c))).toBe(true);
        expect(cmds.some(c => /skillhub install/.test(c))).toBe(false);
    });

    it('有 installedPath 但 codex 注册丢失时，同样重扫 marketplace 而不是重装', async () => {
        let listCalls = 0;
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            const c = String(cmd);
            cmds.push(c);
            if (/skillhub status/.test(c)) {
                return statusJson([{
                    slug: 'cloud-dfx-ops', localVersion: '2.1.2', itemType: 'plugin',
                    localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                    receipt: { installedPath: '/root/.codex/plugins/cache/costrict-hub-cloud-dfx-ops/cloud-dfx-ops/2.1.2' },
                }]);
            }
            if (/plugin list/.test(c)) {
                listCalls += 1;
                return listCalls === 1
                    ? { code: 0, output: '{"installed":[]}', error: '' }
                    : {
                        code: 0,
                        output: JSON.stringify({
                            installed: [{
                                name: 'cloud-dfx-ops',
                                pluginId: 'cloud-dfx-ops@costrict-hub-cloud-dfx-ops',
                                installed: true,
                                marketplaceName: 'costrict-hub-cloud-dfx-ops',
                                marketplaceSource: {
                                    sourceType: 'local',
                                    source: '/root/.costrict/cs-bridge/hub/codex-plugin-marketplaces/cloud-dfx-ops',
                                },
                            }],
                        }),
                        error: '',
                    };
            }
            if (/plugin marketplace add/.test(c)) return { code: 0, output: 'REREG=0', error: '' };
            if (/\[ -d/.test(c)) return { code: 0, output: 'OK cloud-dfx-ops\nOKP cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.readInstalled(IP, PW, 'codex', [
            { slug: 'cloud-dfx-ops', type: 'plugin' },
        ]);
        expect(r.ok).toBe(true);
        expect(r.versions['cloud-dfx-ops'].version).toBe('2.1.2');
        expect(r.stale).toEqual([]);
        expect(cmds.some(c => /plugin marketplace add .*cloud-dfx-ops/.test(c))).toBe(true);
        expect(cmds.some(c => /skillhub install/.test(c))).toBe(false);
    });

    it('receipt 目录被删掉时才算过期', async () => {
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return statusJson([{
                    slug: 'cloud-dfx-ops', localVersion: '2.1.2', itemType: 'plugin',
                    localPath: 'plugin:cloud-dfx-ops@hub',
                    receipt: { installedPath: '/root/.codex/plugins/cache/hub/cloud-dfx-ops' },
                }]);
            }
            // codex 也说没注册，插件才算真的过期（注册在就信任，不重复安装）
            if (/plugin list --json/.test(cmd)) return { code: 0, output: '{"installed":[]}', error: '' };
            if (/\[ -d/.test(cmd)) return { code: 0, output: '', error: '' };
            return { code: 0, output: '{}', error: '' };
        });
        const r = await skillSync.readInstalled(IP, PW, 'codex', [
            { slug: 'cloud-dfx-ops', type: 'plugin' },
        ]);
        expect(r.versions['cloud-dfx-ops']).toBeUndefined();
        expect(r.stale).toEqual(['cloud-dfx-ops']);
    });

    it('只查期望能力时，已装但不在期望列表里的技能不算过期', async () => {
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            if (/skillhub status/.test(cmd)) {
                return statusJson([
                    {
                        slug: 'cloud-dfx-ops', localVersion: '2.1.2', itemType: 'plugin',
                        localPath: 'plugin:cloud-dfx-ops@hub',
                        receipt: { installedPath: '/root/.codex/plugins/cache/hub/cloud-dfx-ops' },
                    },
                    {
                        slug: 'qianliu-ci', localVersion: '0.3.0', itemType: 'skill',
                        localPath: '/root/.codex/skills/qianliu-ci',
                    },
                ]);
            }
            if (/\[ -d/.test(cmd)) return { code: 0, output: 'OK cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.readInstalled(IP, PW, 'codex', [
            { slug: 'cloud-dfx-ops', type: 'plugin' },
        ]);
        expect(r.versions['qianliu-ci'].version).toBe('0.3.0');
        expect(r.versions['cloud-dfx-ops'].version).toBe('2.1.2');
        expect(r.stale).toEqual([]);
    });
});

describe('插件安装后的同名独立技能清理', () => {
    it('只删除插件清单里同名、origin=direct 的技能', async () => {
        const del = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            if (String(cmd).includes('plugins/cache')) {
                return { code: 0, output: 'env-ops\nops-report\n', error: '' };
            }
            if (/skillhub status/.test(cmd)) {
                return statusJson([
                    { slug: 'env-ops', itemType: 'skill', origin: 'direct', localPath: '/root/.codex/skills/env-ops' },
                    { slug: 'qianliu-ci', itemType: 'skill', origin: 'direct', localPath: '/root/.codex/skills/qianliu-ci' },
                    { slug: 'ops-report', itemType: 'skill', origin: 'hub', localPath: '/root/.codex/skills/ops-report' },
                    { slug: 'cloud-dfx-ops', itemType: 'plugin', origin: 'direct', localPath: 'plugin:cloud-dfx-ops@x' },
                ]);
            }
            if (/skillhub delete/.test(cmd)) {
                del.push(String(cmd));
                return { code: 0, output: '', error: '' };
            }
            if (/\[ -e/.test(cmd)) return { code: 0, output: 'GONE', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.removeDuplicateStandaloneSkills(IP, PW, 'codex', 'cloud-dfx-ops');
        expect(r.removed).toEqual(['env-ops']);
        expect(r.failed).toEqual([]);
        expect(del).toHaveLength(1);
        expect(del[0]).toContain("'env-ops'");
        // 非同名、非直接安装、插件本身都不能碰
        expect(del.some(c => c.includes('qianliu-ci'))).toBe(false);
        expect(del.some(c => c.includes('ops-report'))).toBe(false);
        expect(del.some(c => c.includes('cloud-dfx-ops'))).toBe(false);
    });

    it('CLI 删完目录仍在时，只对 skills/<slug> 兜底 rm', async () => {
        const rm = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            if (String(cmd).includes('plugins/cache')) {
                return { code: 0, output: 'env-ops\n', error: '' };
            }
            if (/skillhub status/.test(cmd)) {
                return {
                    code: 0,
                    output: JSON.stringify({
                        capabilityDirectory: '/root/.codex',
                        localState: [{ slug: 'env-ops', itemType: 'skill', origin: 'direct', localPath: '/root/.codex/skills/env-ops' }],
                    }),
                    error: '',
                };
            }
            if (/skillhub delete/.test(cmd)) return { code: 1, output: '', error: 'locked' };
            if (/\[ -e/.test(cmd)) return { code: 0, output: 'EXISTS', error: '' };
            if (/rm -rf/.test(cmd)) { rm.push(String(cmd)); return { code: 0, output: '', error: '' }; }
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.removeDuplicateStandaloneSkills(IP, PW, 'codex', 'cloud-dfx-ops');
        expect(r.removed).toEqual(['env-ops']);
        expect(rm).toHaveLength(1);
        expect(rm[0]).toContain('/root/.codex/skills/env-ops');
    });

    it('读不到插件技能清单时不做任何删除', async () => {
        const calls = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            calls.push(String(cmd));
            if (String(cmd).includes('plugins/cache')) return { code: 1, output: '', error: 'no dir' };
            if (/skillhub status|skillhub delete/.test(cmd)) throw new Error('不该走到这里');
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.removeDuplicateStandaloneSkills(IP, PW, 'codex', 'cloud-dfx-ops');
        expect(r).toEqual({ removed: [], failed: [] });
        expect(calls.some(c => /skillhub delete/.test(c))).toBe(false);
    });

    it('syncSkills 对已存在的插件也执行清理，并汇总到结果里', async () => {
        const cmds = [];
        ssh.execCommand.mockImplementation(async (_ip, _u, _pw, cmd) => {
            cmds.push(String(cmd));
            if (/skillhub status/.test(cmd)) {
                return statusJson([
                    { slug: 'cloud-dfx-ops', itemType: 'plugin', localVersion: '2.0.0+19c082f',
                      localPath: 'plugin:cloud-dfx-ops@costrict-hub-cloud-dfx-ops' },
                    { slug: 'env-ops', itemType: 'skill', origin: 'direct', localPath: '/root/.codex/skills/env-ops' },
                ]);
            }
            if (/plugin list --json/.test(cmd)) {
                return { code: 0, output: JSON.stringify({ installed: [{
                    name: 'cloud-dfx-ops', installed: true }] }), error: '' };
            }
            if (/plugins\/cache/.test(cmd)) return { code: 0, output: 'env-ops\n', error: '' };
            if (/skillhub delete/.test(cmd)) return { code: 0, output: '', error: '' };
            if (/\[ -e/.test(cmd)) return { code: 0, output: 'GONE', error: '' };
            if (/\[ -d/.test(cmd)) return { code: 0, output: 'OKP cloud-dfx-ops', error: '' };
            return { code: 0, output: '', error: '' };
        });
        const r = await skillSync.syncSkills({
            cloudIp: IP, password: PW, agent: 'codex',
            items: [{ slug: 'cloud-dfx-ops', type: 'plugin' }],
            expected: { 'cloud-dfx-ops': '2.0.0+19c082f' },
        });
        expect(r.duplicatesRemoved).toEqual([{ slug: 'env-ops', plugin: 'cloud-dfx-ops' }]);
        expect(cmds.some(c => /skillhub delete/.test(c))).toBe(true);
    });

});

describe('isUpToDate：同步后不再反复提示需要更新', () => {
    test('版本字符串完全一致', () => {
        expect(skillSync.isUpToDate({ version: '2.0.0+abc1234' }, '2.0.0+abc1234')).toBe(true);
    });

    test('codex git 安装：同主版本忽略 +sha 差异', () => {
        // HEAD 是 f4a1539，hub 条目里还是 19c082f，不应判成需更新
        expect(skillSync.isUpToDate(
            { version: '2.0.0+f4a1539', source: 'codex' }, '2.0.0+19c082f')).toBe(true);
    });

    test('codex git 安装：本地主版本更新也算最新', () => {
        expect(skillSync.isUpToDate(
            { version: '2.1.0+aaaaaaa', source: 'codex' }, '2.0.0+bbbbbbb')).toBe(true);
    });

    test('codex git 安装：主版本落后才提示更新', () => {
        expect(skillSync.isUpToDate(
            { version: '1.9.0+aaaaaaa', source: 'codex' }, '2.0.0+bbbbbbb')).toBe(false);
    });

    test('cs-cloud 安装仍要求完全一致', () => {
        expect(skillSync.isUpToDate(
            { version: '2.0.0+f4a1539', source: 'hub' }, '2.0.0+19c082f')).toBe(false);
    });
});
