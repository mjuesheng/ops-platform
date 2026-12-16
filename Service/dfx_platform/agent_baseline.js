/**
 * agent_baseline.js —— 保证执行机的 cs-cloud 默认 agent 是 codex
 *
 * 为什么单独一个模块
 * ------------------
 * `cs-cloud` 这几条命令的语义很容易搞混，且**都不可交互**（脚本里必须一次说清）：
 *
 *   config agent            → 只读，打印当前 default_agent 和候选列表
 *   config agent codex      → 只改 `~/.costrict/cs-bridge/config.json` 的
 *                             `default_agent`，**立即返回，不重启任何东西**
 *   restart-agent           → 只换 codex 子进程，daemon 不动
 *   restart                 → 重启 daemon 本身（所有会话中断）
 *   upgrade                 → 查/装新版本；不接受任何参数（`-y`、`-h` 都被忽略）
 *
 * 两个坑必须在这里收口：
 *
 * 1. **`config agent` 是静默的**。rc=0 只代表进程正常退出，不代表 `config.json`
 *    真被改了（文件只读、版本差异都可能让它白跑）。所以 `setDefaultAgent`
 *    写完必须**读回校验**，读回不是目标值就是失败。
 *
 * 2. **`restart` 与 `restart-agent` 只差一个词**，前者重启 daemon。
 *    本模块只暴露 `restartAgent`，不给 `restart` 开口子——load 会话中断的
 *    代价太高，需要 daemon 级重启时必须由人显式操作。
 *
 * 为什么初始化要检查基线
 * ----------------------
 * cs-cloud 的内置默认 agent 是 **csc**（`config agent --unset` 会回到 csc）。
 * 一台机器 codex 装好了、但 `default_agent` 还是 csc，初始化会一路"成功"，
 * 之后所有 AI 会话都跑在 csc 上：技能不加载、`shell_environment_policy`
 * 不生效、注入的环境变量全部落空。所以这里失败要**阻断**初始化。
 *
 * 安全
 * ----
 * 密码不落日志、不进返回对象；只记 agent 名 / rc / 失败码。
 */
const logger = require('../utils/logger');
const log = logger.createLogger('agent_baseline');
const cfg = require('../../config');
const { execCommand } = require('../api_server/modules/ssh');
const skillSync = require('./skill_sync');

/**
 * cs-cloud 的定位与 HOME 对齐都来自 costrict_paths.js（远端 shell 片段）。
 *
 * `config agent` 读的是 `$HOME/.costrict/cs-bridge/config.json`，只认 HOME：
 * 机器若把 CoStrict 装在 /config 那套（HOME=/config），而平台 root@ 登录时
 * HOME=/root，就会读到不存在的 /root/.costrict/... 并回退到内置默认 csc，
 * 报「默认 agent 不是 codex 且无法纠正」。所以执行前先按 cs-cloud 落点对齐 HOME。
 */
const { CS_CLOUD_BIN, HOME_ALIGN } = require('./costrict_paths');
/** 我们要的 agent。写死在这里而不是配置，因为平台的一切都依赖 codex。 */
const REQUIRED_AGENT = 'codex';

/**
 * 修复时执行机连的 shenma 端点。修复是异常排查手段，要连的是**确定的生产端点**，
 * 不能让执行机上残留的旧值或空值决定它连哪（连错环境会得到看似成功的乱结果）。
 */
const DEFAULT_BASE_URL = 'https://shenma.sangfor.com.cn';

/** `config agent` 输出里能识别的候选行，例如 `  codex: installed`。 */
const CANDIDATE_RE = /^\s*([A-Za-z][\w[\]-]*):\s*(installed|not found)/;

function sshOpts() {
    const c = cfg.loadShenmaConfig();
    // 基线检查是轻量命令，超时按 ssh 默认，不用 skill 安装的长超时
    return { port: c.ssh_port || 22, timeout: Math.min(60000, c.ssh_timeout_ms || 20000) };
}

/**
 * 在远端执行一条 cs-cloud 命令。
 *
 * @param {object} [opts]
 * @param {boolean} [opts.loginShell] 用 `bash -i` 执行（只用于**只读查询**）。
 *
 * 为什么需要 loginShell：`config agent` 判断某个 agent 装没装是查 PATH 的
 * （打印的 installed / not found 就是这么来的）。平台发的非交互 SSH 不读
 * ~/.bashrc，而 codex 的安装目录恰恰常只写在里面——于是装了也报 not found。
 * 用 `bash -i` 跑查询，和运维人员手工 SSH 登录看到的环境一致。
 *
 * 写操作（restart / upgrade）**不**走 loginShell：它们只需要找到 cs-cloud 本身
 * （绝对路径），多加载一遍 .bashrc 只会引入无关副作用。
 */
async function run(cloudIp, password, command, timeout, opts) {
    const o = sshOpts();
    // PATH 与交互式 shell 语义都由 execCommand 统一处理（ssh.remotePathPrefix），
    // 这里不再自己拼前缀，也不再自己包 bash -i。
    const pathMode = (opts && opts.loginShell) ? 'login' : 'default';
    // 先按 cs-cloud 落点对齐 HOME，再执行：cs-cloud 的 config.json 路径只看 HOME
    const r = await execCommand(cloudIp, 'root', password, HOME_ALIGN + command, o.port,
        timeout || o.timeout, { path: pathMode });
    return {
        code: typeof r.code === 'number' ? r.code : (r.error ? 1 : 0),
        output: (r.output || '').trim(),
        error: (r.error || '').trim(),
    };
}

/**
 * 从 `config agent` 的文本里解析出默认 agent 与候选列表。
 *
 * 输出形如：
 *   Default agent
 *     agent: codex
 *     source: config file
 *   Available agents
 *     csc: installed
 *     codex: installed
 */
function parseAgentOutput(text) {
    const clean = stripAnsi(text);
    const m = /^\s*agent:\s*([A-Za-z][\w[\]-]*)\s*$/m.exec(clean);
    const agent = m ? m[1] : null;

    const candidates = {};
    let inAvailable = false;
    for (const line of clean.split('\n')) {
        if (/Available agents/i.test(line)) { inAvailable = true; continue; }
        if (!inAvailable) continue;
        const cm = CANDIDATE_RE.exec(line);
        if (cm) candidates[cm[1]] = cm[2] === 'installed';
    }
    return { agent, candidates };
}

/** 与 `skill_sync.stripAnsi` 同义；后者未导出，这里keep一份小实现避免额外 API。 */
function stripAnsi(s) {
    return String(s || '').replace(/\x1b\[[0-9;]*m/g, '');
}

/**
 * 记一次失败：统一种子，便于上层按 code 分支。
 * @param {string} code
 * @param {string} message
 * @param {object} [extra]
 */
function failure(code, message, extra) {
    return Object.assign({ ok: false, code, message }, extra || {});
}

/**
 * 读当前默认 agent（只读，不动机器）。
 *
 * @param {string} cloudIp
 * @param {string} password
 * @returns {Promise<{ok:boolean, code?:string, message?:string,
 *                    agent:string|null, candidates:object}>}
 */
async function readDefaultAgent(cloudIp, password) {
    if (!cloudIp || !password) {
        return Object.assign(failure('NO_HOST', '缺少执行机 IP 或密码'),
            { agent: null, candidates: {} });
    }
    let r;
    try {
        // 只读查询：用登录 shell 跑，判定口径与 probeTools / 人工登录一致
        r = await run(cloudIp, password, `${CS_CLOUD_BIN} config agent 2>&1`, undefined,
            { loginShell: true });
    } catch (e) {
        return Object.assign(failure('CLI_FAILED', `读取默认 agent 失败：${e.message}`),
            { agent: null, candidates: {} });
    }

    const text = stripAnsi(`${r.output}\n${r.error || ''}`);
    const parsed = parseAgentOutput(text);
    const cliMissing = /No such file|command not found/i.test(text);

    if (cliMissing) {
        return Object.assign(
            failure('CLI_NOT_FOUND', '执行机上没找到 cs-cloud（CoStrict 未安装）'),
            { agent: null, candidates: {} });
    }
    if (!parsed.agent) {
        return Object.assign(
            failure('PARSE_FAILED', `无法从 config agent 输出中解析默认 agent${r.code !== 0 ? `（rc=${r.code}）` : ''}`),
            { agent: null, candidates: parsed.candidates, raw: text.slice(0, 500) });
    }
    return { ok: true, agent: parsed.agent, candidates: parsed.candidates, message: null };
}

/**
 * 把默认 agent 设为 `name`，写完**读回校验**。
 *
 * 幂等：已经是目标值就不再发命令（省一次 SSH，也避免无意义的写）。
 *
 * @param {string} cloudIp
 * @param {string} password
 * @param {string} [name='codex']
 * @returns {Promise<{ok:boolean, changed:boolean, agent:string|null,
 *                    code?:string, message?:string, candidates:object}>}
 */
async function setDefaultAgent(cloudIp, password, name) {
    const target = name || REQUIRED_AGENT;
    const before = await readDefaultAgent(cloudIp, password);
    if (!before.ok) {
        return Object.assign({ changed: false, agent: before.agent, candidates: before.candidates }, before);
    }
    if (before.agent === target) {
        return {
            ok: true, changed: false, agent: before.agent,
            candidates: before.candidates, message: `默认 agent 已经是 ${target}`,
        };
    }

    let r;
    try {
        r = await run(cloudIp, password, `${CS_CLOUD_BIN} config agent ${target} 2>&1`);
    } catch (e) {
        return Object.assign(
            failure('WRITE_FAILED', `设置默认 agent 失败：${e.message}`),
            { changed: false, agent: before.agent, candidates: before.candidates });
    }

    // rc=0 不足信：config.json 只读时命令也可能正常退出。必须读回。
    const after = await readDefaultAgent(cloudIp, password);
    if (!after.ok) {
        return Object.assign(
            failure('VERIFY_FAILED', `写入后读回失败：${after.message}`),
            { changed: true, agent: after.agent, candidates: after.candidates });
    }
    if (after.agent !== target) {
        const detail = r.code !== 0 ? `，rc=${r.code}，输出：${stripAnsi(r.error || r.output).slice(0, 300)}` : '';
        return Object.assign(
            failure('BASELINE_NOT_APPLIED',
                `已执行 config agent ${target}，但读回仍是 ${after.agent}${detail}`),
            { changed: true, agent: after.agent, candidates: after.candidates });
    }

    log.info(`[基线] ${cloudIp} 默认 agent：${before.agent} → ${target}`);
    return {
        ok: true, changed: true, agent: after.agent,
        candidates: after.candidates, message: `默认 agent 已从 ${before.agent} 改为 ${target}`,
    };
}

/**
 * 检查并纠正基线。失败即认为初始化不能继续（上层据此报 BASELINE_FAILED）。
 *
 * "检查"与"纠正"合成一个动作，因为分开没有意义：基线不对就必须改，
 * 改了不生效就得报错，而不是留给用户一个"能跑但跑错引擎"的工作区。
 *
 * @returns {Promise<{ok:boolean, agent:string|null, changed:boolean,
 *                    candidates:object, code?:string, message?:string}>}
 */
async function ensure(cloudIp, password, name) {
    const target = name || REQUIRED_AGENT;
    const r = await setDefaultAgent(cloudIp, password, target);

    // 先看"目标 agent 有没有装"：没装的话 config.json 写对了也跑不起来，
    // 而且写命令往往白跑（读回还是旧值）。这时报"未生效"是在误导人，
    // 该说的是"去装 codex"。
    const installed = r.candidates && r.candidates[target];
    if (installed === false) {
        return Object.assign(
            failure('AGENT_NOT_INSTALLED',
                `执行机上没找到 ${target} 可执行文件（安装 CoStrict 客户端后再初始化）`),
            { agent: r.agent, changed: r.changed, candidates: r.candidates });
    }
    return r;
}

/**
 * 重启 codex 子进程，让新配置被读取。**不动 daemon**。
 *
 * 注意：`restart-agent` 没有 --help，带任何参数都会直接执行重启。
 * 这里只传裸命令。
 *
 * @returns {Promise<{ok:boolean, message:string, code?:string}>}
 */
async function restartAgent(cloudIp, password) {
    if (!cloudIp || !password) {
        return failure('NO_HOST', '缺少执行机 IP 或密码');
    }
    let r;
    try {
        r = await run(cloudIp, password,
            `if [ -x ${CS_CLOUD_BIN} ] || command -v ${CS_CLOUD_BIN} >/dev/null 2>&1; then `
            + `${CS_CLOUD_BIN} restart-agent >/dev/null 2>&1; echo rc=$?; `
            + 'else echo rc=127; fi');
    } catch (e) {
        return failure('CLI_FAILED', `重启 codex 失败：${e.message}`);
    }
    const m = /rc=(\d+)/.exec(r.output);
    const rc = m ? Number(m[1]) : 1;
    if (rc === 127) {
        return failure('CLI_NOT_FOUND', '执行机上没找到 cs-cloud，无法重启 codex');
    }
    if (rc !== 0) {
        return failure('RESTART_FAILED', `重启 codex 失败（restart-agent rc=${rc}）`);
    }
    log.info(`[基线] ${cloudIp} 已重启 codex 子进程`);
    return { ok: true, message: '已重启 codex（daemon 未动）' };
}

/**
 * 可选升级。**默认不跑**：执行机上 `auto-upgrade` 默认是 on，daemon 自己会查。
 *
 * `upgrade` 不接受任何参数，输出形如
 *   → Checking for updates...
 *   ✓ Already up to date (1.2.87)
 * 或升级到新版本。失败只报告，由调用方决定是否阻断（初始化不阻断）。
 *
 * @returns {Promise<{ok:boolean, upToDate:boolean, version:string|null,
 *                    message:string, code?:string}>}
 */
async function upgrade(cloudIp, password, timeoutMs) {
    if (!cloudIp || !password) {
        return failure('NO_HOST', '缺少执行机 IP 或密码', { upToDate: false, version: null });
    }
    const c = cfg.loadShenmaConfig();
    const t = timeoutMs || c.agent_upgrade_timeout_ms || 120000;
    let r;
    try {
        r = await run(cloudIp, password, `${CS_CLOUD_BIN} upgrade 2>&1`, t);
    } catch (e) {
        return failure('UPGRADE_FAILED', `升级检查失败：${e.message}`,
            { upToDate: false, version: null });
    }
    const text = stripAnsi(`${r.output}\n${r.error || ''}`);
    if (r.code === 124 || /timed? ?out/i.test(text)) {
        return failure('UPGRADE_TIMEOUT', `升级检查超时（${t}ms）`,
            { upToDate: false, version: null });
    }
    if (/No such file|command not found/i.test(text)) {
        return failure('CLI_NOT_FOUND', '执行机上没找到 cs-cloud',
            { upToDate: false, version: null });
    }
    if (/unknown .*argument/i.test(text)) {
        return failure('UPGRADE_FAILED', `upgrade 参数不被接受：${text.slice(0, 200)}`,
            { upToDate: false, version: null });
    }

    const upToDate = /already up to date/i.test(text);
    const version = skillSync.parseCsCloudVersion(text)
        || (/\(([0-9][0-9.]*)\)/.exec(text) || [])[1] || null;

    if (r.code !== 0 && !upToDate) {
        return failure('UPGRADE_FAILED', `升级失败（rc=${r.code}）：${text.slice(0, 300)}`,
            { upToDate: false, version });
    }
    return {
        ok: true, upToDate, version,
        message: upToDate ? `已是最新版本${version ? ` ${version}` : ''}` : `已升级${version ? ` 到 ${version}` : ''}`,
    };
}

/**
 * 一键修复：把升级、基线纠正、重启按顺序跑一遍。
 *
 * 只给"已经不正常"的执行机用，**不是**初始化路径的一部分——它会导致整台机器
 * 的会话中断（最后一步是 daemon 级 restart），所以必须由人在页面上显式点，
 * 且带二次确认。
 *
 * 顺序不是随便排的：
 *   1. upgrade        先升版本。新版本可能改了 config.json 的字段或默认值，
 *                     先 config 后 upgrade 的话纠正结果可能被 upgrade 覆盖。
 *   2. config agent   升完再纠正基线——这是唯一能在 upgrade 之后生效的次序。
 *   3. restart-agent  先只换 codex 子进程，让它读新配置。这一步通常就够用了。
 *   4. restart        最后才重启 daemon。daemon 的环境变量（如
 *                     COSTRICT_BASE_URL、profile.d 里的注入）只有重启才重读，
 *                     而 restart-agent 动不了 daemon 环境。
 *
 * 每条命令前都 `export COSTRICT_BASE_URL`：修复要连的是生产 shenma，
 * 不能让执行机上可能存在的旧值或空值决定端点。export 必须和命令在**同一个
 * shell** 里（`export X=1; cmd`），分两次 SSH 调用是不生效的。
 *
 * 任一步失败**立即中止**并如实回报，不"继续往下试试"。理由：后面每一步都建立在
 * 前一步成功之上（没装上 codex 就重启，只会把一个错的状态固定下来）。
 *
 * @returns {Promise<{ok:boolean, steps:Array<{step:string, ok:boolean,
 *                    message:string, code?:string, detail?:string}>,
 *                    message:string, code?:string}>}
 */
async function repair(cloudIp, password, opts) {
    const o = opts || {};
    const results = [];
    if (!cloudIp || !password) {
        return Object.assign(failure('NO_HOST', '缺少执行机 IP 或密码'), { steps: results });
    }

    const base = o.baseUrl || DEFAULT_BASE_URL;
    // 单引号包住 URL：它是常量，不该让远端 shell 变量展开；也防注入
    const exportPart = `export COSTRICT_BASE_URL='${base}'; `;

    const plan = [
        {
            step: 'upgrade',
            timeout: cfg.loadShenmaConfig().agent_upgrade_timeout_ms || 120000,
            cmd: `${CS_CLOUD_BIN} upgrade 2>&1`,
            // upgrade 的"已是最新"也算成功，不能按 rc 一刀切
            judge: (r) => {
                const text = stripAnsi(`${r.output}\n${r.error || ''}`);
                if (/already up to date/i.test(text)) {
                    return { ok: true, message: `已是最新版${parseVersionSuffix(text)}` };
                }
                if (r.code === 124 || /timed? ?out/i.test(text)) {
                    return { ok: false, code: 'UPGRADE_TIMEOUT',
                        message: `升级超时（${cfg.loadShenmaConfig().agent_upgrade_timeout_ms || 120000}ms）` };
                }
                if (/No such file|command not found/i.test(text)) {
                    return { ok: false, code: 'CLI_NOT_FOUND', message: '执行机上没找到 cs-cloud' };
                }
                if (r.code !== 0) {
                    return { ok: false, code: 'UPGRADE_FAILED',
                        message: `升级失败（rc=${r.code}）：${text.slice(0, 200)}` };
                }
                return { ok: true, message: `已升级${parseVersionSuffix(text)}` };
            },
        },
        {
            step: 'config_agent',
            timeout: null,
            // 与 setDefaultAgent 一致：写完必须读回校验，rc=0 不代表生效
            cmd: `${CS_CLOUD_BIN} config agent ${REQUIRED_AGENT} >/dev/null 2>&1; echo rc=$?; `
                + `${CS_CLOUD_BIN} config agent 2>&1`,
            judge: (r) => {
                const text = stripAnsi(r.output);
                const after = parseAgentOutput(text);
                if (after.agent === REQUIRED_AGENT) {
                    return { ok: true, message: `默认 agent 已是 ${REQUIRED_AGENT}` };
                }
                return { ok: false, code: after.agent ? 'AGENT_SET_FAILED' : 'AGENT_READ_FAILED',
                    message: `已执行 config agent ${REQUIRED_AGENT}，但读回是 `
                        + `${after.agent || '（无法解析）'}` };
            },
        },
        {
            step: 'restart_agent',
            timeout: null,
            cmd: `${CS_CLOUD_BIN} restart-agent >/dev/null 2>&1; echo rc=$?`,
            judge: (r) => {
                const m = /rc=(\d+)/.exec(r.output);
                const rc = m ? Number(m[1]) : 1;
                if (rc === 127) {
                    return { ok: false, code: 'CLI_NOT_FOUND', message: '没找到 cs-cloud' };
                }
                return rc === 0
                    ? { ok: true, message: '已重启 codex 子进程' }
                    : { ok: false, code: 'RESTART_AGENT_FAILED', message: `重启 codex 失败（rc=${rc}）` };
            },
        },
        {
            step: 'restart_daemon',
            timeout: null,
            cmd: `${CS_CLOUD_BIN} restart >/dev/null 2>&1; echo rc=$?`,
            judge: (r) => {
                const m = /rc=(\d+)/.exec(r.output);
                const rc = m ? Number(m[1]) : 1;
                if (rc === 127) {
                    return { ok: false, code: 'CLI_NOT_FOUND', message: '没找到 cs-cloud' };
                }
                // daemon 重启会让 SSH 下的命令可能回不来，rc 非 0 未必真失败，
                // 但这里不猜：如实报 rc，让人看日志
                return rc === 0
                    ? { ok: true, message: '已重启 daemon（会话已中断）' }
                    : { ok: false, code: 'RESTART_DAEMON_FAILED', message: `重启 daemon 失败（rc=${rc}）` };
            },
        },
    ];

    for (const p of plan) {
        let r;
        try {
            r = await run(cloudIp, password, exportPart + p.cmd, p.timeout || undefined);
        } catch (e) {
            results.push({ step: p.step, ok: false, code: 'STEP_ERROR',
                message: `${p.step} 执行异常：${e.message}` });
            return {
                ok: false, code: 'STEP_ERROR', steps: results,
                message: `${p.step} 执行异常，已中止后续步骤：${e.message}`,
                failedStep: p.step,
            };
        }
        const v = p.judge(r);
        results.push(Object.assign({ step: p.step }, v,
            v.ok ? {} : { detail: stripAnsi(`${r.output}\n${r.error || ''}`).slice(0, 400) }));
        if (!v.ok) {
            return {
                ok: false, code: v.code, steps: results,
                message: `${p.step} 失败，已中止后续步骤：${v.message}`,
                failedStep: p.step,
            };
        }
        log.info(`[修复] ${cloudIp} ${p.step} 完成`);
    }

    log.info(`[修复] ${cloudIp} 全部完成`);
    return { ok: true, steps: results, message: '已升级、纠正基线、重启 codex 与 daemon' };
}

/** 从 upgrade 输出里取 `(1.2.87)` 这类版本号后缀，取不到返回空串 */
function parseVersionSuffix(text) {
    const m = /\(([0-9][0-9.]*)\)/.exec(text);
    return m ? ` ${m[1]}` : '';
}

module.exports = {
    REQUIRED_AGENT,
    DEFAULT_BASE_URL,
    parseAgentOutput,
    readDefaultAgent,
    setDefaultAgent,
    ensure,
    restartAgent,
    upgrade,
    repair,
};
