/**
 * agent_baseline：保证执行机 cs-cloud 的默认 agent 是 codex
 *
 * 覆盖两类东西：
 *   1. 纯函数解析（`config agent` / `upgrade` 的文本 → 结构化）
 *   2. SSH 正向路径（mock execCommand），重点是**静默失败**：
 *      rc=0 但读回不是目标值必须报错，不能当成功。
 */
const ssh = require('../../Service/api_server/modules/ssh');

jest.mock('../../Service/api_server/modules/ssh', () => ({
    execCommand: jest.fn(),
    // skill_sync.remotePathPrefix 已委托给 ssh 层，mock 里给同一实现
    remotePathPrefix: jest.fn(() => 'export PATH="$HOME"/".costrict/bin":"$PATH"; '),
    shellQuote: jest.fn(s => `'${String(s).replace(/'/g, `'\\''`)}'`),
}))

const baseline = require('../../Service/dfx_platform/agent_baseline');

const IP = '10.0.0.9';
const PW = 'pw';

/** `config agent` 的典型输出（带 ANSI 着色，模拟真实 CLI）。 */
const AGENT_OUT = (agent, installed = { codex: true, csc: true }) => [
    '',
    'Default agent',
    `  agent: ${agent}`,
    '  source: config file',
    '  config file: /root/.costrict/cs-bridge/config.json',
    '',
    'Available agents',
    ...Object.entries(installed).map(([k, v]) => `  ${k}: ${v ? 'installed' : 'not found'}`),
    "  → change with 'config agent <name>'",
].join('\n');

/**
 * 按命令内容分发；`state.agent` 是这个 mock 里的"机器现状"，set 命令会改它。
 *
 * 顺序很重要：**读**（`config agent`）要排在**写**（`config agent X`）前面。
 * 读命令的尾部是 `config agent 2>&1`，正则若先用 `\s+(\w+)` 去比，会把 `2>&1`
 * 里的 `2` 当成 agent 名吃掉，于是读命令被误判成写命令 —— 表现为"读回来永远是空"。
 * 所以这里用 `([A-Za-z][\w[\]-]*)` 限定 agent 名必须是字母开头。
 */
function machine(opts = {}) {
    const state = { agent: opts.agent || 'csc', installed: opts.installed || { codex: true, csc: true } };
    const SET_RE = /config agent\s+([A-Za-z][\w[\]-]*)/;
    ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
        // 修复用的是复合命令：`config agent codex; echo rc=$?; config agent`。
        // 必须先判它，否则会被 SET_RE 当成纯写命令、返回空输出，
        // 让「写后读回校验」永远失败——那是 mock 的缺陷，不是被测代码的问题。
        const setThenRead = /config agent\s+([A-Za-z][\w[\]-]*)[\s\S]*echo rc=\$\?[\s\S]*config agent/.exec(cmd);
        if (setThenRead) {
            if (state.installed[setThenRead[1]] !== false) state.agent = setThenRead[1];
            return { code: 0, output: `rc=0\n${AGENT_OUT(state.agent, state.installed)}`, error: '' };
        }
        const set = SET_RE.exec(cmd);
        if (set) {
            if (state.installed[set[1]] !== false) state.agent = set[1];
            return { code: 0, output: '', error: '' };
        }
        if (/config agent/.test(cmd)) {
            return { code: 0, output: AGENT_OUT(state.agent, state.installed), error: '' };
        }
        // 修复的 restart 也带 `echo rc=$?`，要回 rc 而不是 CLI 原文
        if (/restart-agent/.test(cmd)) {
            return { code: 0, output: /echo rc=\$\?/.test(cmd) ? 'rc=0' : '✓ default coding agent restarted', error: '' };
        }
        // 注意顺序：restart 必须在 restart-agent 之后判，否则前缀会先吃掉
        if (/restart(?!-agent)/.test(cmd)) {
            return { code: 0, output: /echo rc=\$\?/.test(cmd) ? 'rc=0' : '✓ daemon restarted', error: '' };
        }
        if (/upgrade/.test(cmd)) {
            return opts.upgradeResult || { code: 0, output: '  ✓ Already up to date (1.2.87)', error: '' };
        }
        return { code: 1, output: '', error: 'unexpected' };
    });
    return state;
}

beforeEach(() => ssh.execCommand.mockReset());

describe('agent_baseline.parseAgentOutput', () => {
    it('解析默认 agent 与候选列表', () => {
        const v = baseline.parseAgentOutput(AGENT_OUT('codex', { codex: true, csc: true, dsh: false }));
        expect(v.agent).toBe('codex');
        expect(v.candidates).toEqual({ codex: true, csc: true, dsh: false });
    });

    it('去掉 ANSI 颜色码后仍能解析', () => {
        const colored = '\x1b[1mDefault agent\x1b[0m\n  \x1b[38;2;176;176;176magent:\x1b[0m codex';
        expect(baseline.parseAgentOutput(colored).agent).toBe('codex');
    });

    it('没有 agent 行时返回 null，不猜', () => {
        expect(baseline.parseAgentOutput('something unexpected').agent).toBeNull();
    });

    it('只解析 Available agents 段内的候选，不把 Default 段算进去', () => {
        const text = 'Default agent\n  agent: codex\n  agent: csc: installed\n';
        const v = baseline.parseAgentOutput(text);
        expect(v.candidates).toEqual({});
    });

    it('认得实验性 agent 的带括号名字', () => {
        const v = baseline.parseAgentOutput(AGENT_OUT('codex', { 'dsh[acp]': false }));
        expect(v.candidates['dsh[acp]']).toBe(false);
    });
});

describe('agent_baseline.readDefaultAgent', () => {
    it('读出 codex 与候选', async () => {
        machine({ agent: 'codex' });
        const r = await baseline.readDefaultAgent(IP, PW);
        expect(r.ok).toBe(true);
        expect(r.agent).toBe('codex');
        expect(r.candidates.codex).toBe(true);
    });

    it('缺 IP/密码不发命令', async () => {
        const r = await baseline.readDefaultAgent('', '');
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NO_HOST');
        expect(ssh.execCommand).not.toHaveBeenCalled();
    });

    it('CLI 没装时报 CLI_NOT_FOUND', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 127, output: '', error: 'bash: cs-cloud: command not found',
        });
        const r = await baseline.readDefaultAgent(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('CLI_NOT_FOUND');
    });

    it('输出无法解析时报 PARSE_FAILED 并带回原文片段', async () => {
        ssh.execCommand.mockResolvedValue({ code: 1, output: 'boom', error: '' });
        const r = await baseline.readDefaultAgent(IP, PW);
        expect(r.code).toBe('PARSE_FAILED');
        expect(r.raw).toContain('boom');
    });

    it('SSH 抛异常时报 CLI_FAILED，不把异常抛给上层', async () => {
        ssh.execCommand.mockRejectedValue(new Error('connect timeout'));
        const r = await baseline.readDefaultAgent(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('CLI_FAILED');
    });

    // `config agent` 判断 agent 装没装是查 PATH 的；非交互 SSH 不读 ~/.bashrc，
    // 所以只读查询必须进 `bash -i`，跟运维手工登录看到的环境一致。
    it('只读查询要求交互式 PATH（否则装了 codex 也报 not found）', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: AGENT_OUT('codex'), error: '' });
        await baseline.readDefaultAgent(IP, PW);
        const cmd = ssh.execCommand.mock.calls[0][3];
        // 交互式语义交给 execCommand 的 path 模式，调用方不再自己包 bash -i
        expect(ssh.execCommand.mock.calls[0][6]).toEqual({ path: 'login' });
        expect(cmd).toContain('config agent');
        expect(cmd).not.toMatch(/^bash -i/);
    });

    it('restart 等写操作进普通 PATH，不加载 .bashrc 的副作用', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: 'rc=0', error: '' });
        await baseline.restartAgent(IP, PW);
        expect(ssh.execCommand.mock.calls[0][6]).toEqual({ path: 'default' });
    });
});

describe('agent_baseline.setDefaultAgent', () => {
    it('已经是 codex 时不写，changed=false', async () => {
        machine({ agent: 'codex' });
        const r = await baseline.setDefaultAgent(IP, PW, 'codex');
        expect(r.ok).toBe(true);
        expect(r.changed).toBe(false);
        const writes = ssh.execCommand.mock.calls.filter(c => /config agent codex/.test(c[3]));
        expect(writes).toHaveLength(0);
    });

    it('csc → codex：写入并读回校验通过', async () => {
        const state = machine({ agent: 'csc' });
        const r = await baseline.setDefaultAgent(IP, PW, 'codex');
        expect(r.ok).toBe(true);
        expect(r.changed).toBe(true);
        expect(r.agent).toBe('codex');
        expect(state.agent).toBe('codex');
    });

    it('**静默失败**：rc=0 但读回仍是 csc → BASELINE_NOT_APPLIED', async () => {
        // config.json 只读：写命令正常退出，但没真改
        ssh.execCommand.mockImplementation(async (h, u, p, cmd) => {
            if (/config agent codex/.test(cmd)) return { code: 0, output: '', error: '' };
            return { code: 0, output: AGENT_OUT('csc'), error: '' };
        });
        const r = await baseline.setDefaultAgent(IP, PW, 'codex');
        expect(r.ok).toBe(false);
        expect(r.code).toBe('BASELINE_NOT_APPLIED');
        expect(r.agent).toBe('csc');
        expect(r.message).toContain('仍');
    });

    it('默认参数就是 codex', async () => {
        machine({ agent: 'csc' });
        const r = await baseline.setDefaultAgent(IP, PW);
        expect(r.agent).toBe('codex');
    });
});

describe('agent_baseline.ensure', () => {
    it('csc 的机器被纠正成 codex', async () => {
        machine({ agent: 'csc' });
        const r = await baseline.ensure(IP, PW);
        expect(r.ok).toBe(true);
        expect(r.changed).toBe(true);
        expect(r.agent).toBe('codex');
    });

    it('目标 agent 没装时报 AGENT_NOT_INSTALLED（不只看配置文件）', async () => {
        // 机器上没装 codex：写命令也不生效，读回仍是 csc。先纠正失败，
        // 再判断"是不是没装"，给出的原因要能直接指导人去装。
        machine({ agent: 'csc', installed: { codex: false, csc: true } });
        const r = await baseline.ensure(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('AGENT_NOT_INSTALLED');
        expect(r.message).toContain('codex');
    });

    it('未安装的 agent 优先报"没装"，不报笼统的未生效', async () => {
        // 即使 config.json 里已经写成 codex 但二进制缺失，也要说清楚是没装
        machine({ agent: 'codex', installed: { codex: false, csc: true } });
        const r = await baseline.ensure(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('AGENT_NOT_INSTALLED');
    });

    it('已经是 codex 且已安装 → ok, changed=false', async () => {
        machine({ agent: 'codex' });
        const r = await baseline.ensure(IP, PW);
        expect(r.ok).toBe(true);
        expect(r.changed).toBe(false);
    });

    it('读不到当前状态时直接失败，不盲写', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: 'garbage', error: '' });
        const r = await baseline.ensure(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('PARSE_FAILED');
        const writes = ssh.execCommand.mock.calls.filter(c => /config agent codex/.test(c[3]));
        expect(writes).toHaveLength(0);
    });
});

describe('agent_baseline.restartAgent', () => {
    it('成功时返回 ok', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: 'rc=0', error: '' });
        const r = await baseline.restartAgent(IP, PW);
        expect(r.ok).toBe(true);
    });

    it('命令里不带任何参数（restart-agent 无 --help，带参数会直接重启）', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: 'rc=0', error: '' });
        await baseline.restartAgent(IP, PW);
        const cmd = ssh.execCommand.mock.calls[0][3];
        expect(cmd).toMatch(/restart-agent\s*>/);
        expect(cmd).not.toMatch(/restart-agent\s+--?\w/);
    });

    it('rc≠0 时报 RESTART_FAILED', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: 'rc=3', error: '' });
        const r = await baseline.restartAgent(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('RESTART_FAILED');
    });

    it('rc=127（CLI 不存在）报 CLI_NOT_FOUND', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: 'rc=127', error: '' });
        const r = await baseline.restartAgent(IP, PW);
        expect(r.code).toBe('CLI_NOT_FOUND');
    });

    it('**绝不调用 restart（daemon 重启）**', async () => {
        ssh.execCommand.mockResolvedValue({ code: 0, output: 'rc=0', error: '' });
        await baseline.restartAgent(IP, PW);
        const cmd = ssh.execCommand.mock.calls[0][3];
        expect(cmd).not.toMatch(/(?<!-)restart(?!-agent)/);
    });

    it('缺 IP/密码不发命令', async () => {
        const r = await baseline.restartAgent('', '');
        expect(r.code).toBe('NO_HOST');
        expect(ssh.execCommand).not.toHaveBeenCalled();
    });
});

describe('agent_baseline.upgrade', () => {
    it('解析 "Already up to date (1.2.87)"', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 0, output: '→ Checking for updates...\n✓ Already up to date (1.2.87)', error: '',
        });
        const r = await baseline.upgrade(IP, PW);
        expect(r.ok).toBe(true);
        expect(r.upToDate).toBe(true);
        expect(r.version).toBe('1.2.87');
    });

    it('解析 version: 形式的版本号', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 0, output: '✓ Upgraded\nversion: 1.2.90', error: '',
        });
        const r = await baseline.upgrade(IP, PW);
        expect(r.ok).toBe(true);
        expect(r.upToDate).toBe(false);
        expect(r.version).toBe('1.2.90');
    });

    it('超时记 UPGRADE_TIMEOUT，不抛', async () => {
        ssh.execCommand.mockResolvedValue({ code: 124, output: '', error: 'Timeout' });
        const r = await baseline.upgrade(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('UPGRADE_TIMEOUT');
    });

    it('CLI 缺失记 CLI_NOT_FOUND', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 127, output: '', error: 'bash: cs-cloud: command not found',
        });
        const r = await baseline.upgrade(IP, PW);
        expect(r.code).toBe('CLI_NOT_FOUND');
    });

    it('命令不认参数时明确报错（这条命令其实没有参数）', async () => {
        ssh.execCommand.mockResolvedValue({
            code: 1, output: 'unknown upgrade argument: --help', error: '',
        });
        const r = await baseline.upgrade(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('UPGRADE_FAILED');
    });

    it('普通失败报 UPGRADE_FAILED 并带原文片段', async () => {
        ssh.execCommand.mockResolvedValue({ code: 2, output: 'network unreachable', error: '' });
        const r = await baseline.upgrade(IP, PW);
        expect(r.code).toBe('UPGRADE_FAILED');
        expect(r.message).toContain('network unreachable');
    });
});

/**
 * 一键修复：upgrade → config agent codex → restart-agent → restart。
 *
 * 这个动作会导致整台机器会话中断，所以测试重点是**顺序**、**export 前缀**
 * 和**失败即中止**——错了会把人正在跑的东西打断或把坏状态固定住。
 */
describe('agent_baseline.repair', () => {
    /** 取第 n 次 SSH 调用执行的命令 */
    const cmdAt = (n) => ssh.execCommand.mock.calls[n][3];
    const allCmds = () => ssh.execCommand.mock.calls.map(c => c[3]);

    it('四步按固定顺序执行', async () => {
        machine({ agent: 'csc' });
        const r = await baseline.repair(IP, PW);
        expect(r.ok).toBe(true);
        expect(r.steps.map(s => s.step))
            .toEqual(['upgrade', 'config_agent', 'restart_agent', 'restart_daemon']);
        const cmds = allCmds();
        expect(cmds[0]).toContain('upgrade');
        expect(cmds[1]).toContain('config agent codex');
        expect(cmds[2]).toContain('restart-agent');
        expect(cmds[3]).toMatch(/restart(?!-agent)/);
    });

    it('每条命令都带 COSTRICT_BASE_URL，且和命令在同一次 SSH 调用里', async () => {
        machine({ agent: 'codex' });
        await baseline.repair(IP, PW);
        for (const cmd of allCmds()) {
            // export 必须与命令同 shell；分两次 SSH 是不生效的
            expect(cmd).toContain("export COSTRICT_BASE_URL='https://shenma.sangfor.com.cn'");
        }
    });

    it('每条命令都要求补 PATH（非交互 SSH 看不到 .bashrc 里的目录）', async () => {
        machine({ agent: 'csc' });
        await baseline.repair(IP, PW);
        for (const call of ssh.execCommand.mock.calls) {
            // 前缀由 execCommand 统一注入（见 ssh.remotePathPrefix）；
            // 调用方必须显式要 PATH，否则 cs-cloud 会把「装了 codex」判成
            // not found，ensure() 直接 AGENT_NOT_INSTALLED，工作区初始化被阻断。
            expect(call[6] && call[6].path).toBeTruthy();
            expect(call[6].path).not.toBe('none');
        }
    });

    it('upgrade 报「已是最新」也算成功（不按 rc 一刀切）', async () => {
        machine({ agent: 'codex' });
        const r = await baseline.repair(IP, PW);
        expect(r.ok).toBe(true);
        expect(r.steps[0].ok).toBe(true);
    });

    it('config agent 写入但读回不是 codex → 中止，不重启', async () => {
        // 文件只读等情形：写命令 rc=0，但值没变。必须靠读回发现
        machine({ agent: 'csc', installed: { codex: true, csc: true } });
        ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
            if (/upgrade/.test(cmd)) return { code: 0, output: '✓ Already up to date (1.2.87)', error: '' };
            if (/config agent codex/.test(cmd)) {
                // 写命令装作成功，但什么都没改
                return { code: 0, output: 'rc=0\n' + AGENT_OUT('csc'), error: '' };
            }
            return { code: 0, output: 'rc=0', error: '' };
        });
        const r = await baseline.repair(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('AGENT_SET_FAILED');
        expect(r.failedStep).toBe('config_agent');
        // 没装好的情况下重启，只会把错误状态固定下来
        expect(allCmds().some(c => /restart/.test(c))).toBe(false);
    });

    it('upgrade 失败 → 立刻中止，后续三步都不执行', async () => {
        machine({ agent: 'codex', upgradeResult: { code: 3, output: 'disk full', error: '' } });
        const r = await baseline.repair(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.failedStep).toBe('upgrade');
        expect(r.code).toBe('UPGRADE_FAILED');
        expect(allCmds()).toHaveLength(1);
        expect(r.steps).toHaveLength(1);
    });

    it('restart-agent 失败 → 不重启 daemon（不把一个坏状态固定下来）', async () => {
        machine({ agent: 'codex' });
        ssh.execCommand.mockImplementation(async (host, user, pass, cmd) => {
            if (/upgrade/.test(cmd)) return { code: 0, output: '✓ Already up to date (1.2.87)', error: '' };
            if (/restart-agent/.test(cmd)) return { code: 0, output: 'rc=5', error: '' };
            if (/config agent codex/.test(cmd)) return { code: 0, output: 'rc=0\n' + AGENT_OUT('codex'), error: '' };
            return { code: 0, output: AGENT_OUT('codex'), error: '' };
        });
        const r = await baseline.repair(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('RESTART_AGENT_FAILED');
        expect(r.failedStep).toBe('restart_agent');
        expect(allCmds().some(c => /restart(?!-agent)/.test(c))).toBe(false);
    });

    it('失败步骤带上原始输出，便于定位', async () => {
        machine({ agent: 'codex', upgradeResult: { code: 1, output: '', error: 'gpg: signature bad' } });
        const r = await baseline.repair(IP, PW);
        expect(r.steps[0].detail).toContain('signature bad');
    });

    it('SSH 异常不吞掉，转成 STEP_ERROR 并中止', async () => {
        ssh.execCommand.mockRejectedValue(new Error('ssh timeout'));
        const r = await baseline.repair(IP, PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('STEP_ERROR');
        expect(r.message).toContain('ssh timeout');
    });

    it('缺 IP/密码 → 不发起 SSH', async () => {
        const r = await baseline.repair('', PW);
        expect(r.ok).toBe(false);
        expect(r.code).toBe('NO_HOST');
        expect(ssh.execCommand).not.toHaveBeenCalled();
    });

    it('可指定 base_url 覆盖（默认是生产端点）', async () => {
        machine({ agent: 'codex' });
        await baseline.repair(IP, PW, { baseUrl: 'https://test.example' });
        expect(cmdAt(0)).toContain("COSTRICT_BASE_URL='https://test.example'");
    });

    it('全部成功时 steps 每项都 ok，消息说清做了什么', async () => {
        machine({ agent: 'csc' });
        const r = await baseline.repair(IP, PW);
        expect(r.steps.every(s => s.ok)).toBe(true);
        expect(r.message).toContain('重启');
        // 最终机器状态确实是 codex
        expect(r.steps[1].message).toContain('codex');
    });
});
