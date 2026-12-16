/**
 * knowledge_inject.js — 把平台凭据注入执行机
 *
 * 平台**不认识任何具体技能**。要注入什么变量，由模板的 `required_env_vars`
 * 声明（`[{env_var, description, type, path?}]`），使用方为每个变量在
 * `env_bindings` 里挑一条凭据（`[{env_var, provider, host, label}]`）。
 * 本模块只负责：按每条声明从 `ops_credential` 取明文 → 交给对应类型的
 * handler 落到执行机 → 回读校验。
 *
 * 为什么分类型（用户明确要求"不同环境变量类型用不同注入方式"）
 * --------------------------------------------------------------
 * "把凭据给到执行机上的程序"不止一种物理路径，各路径生效机制差别很大：
 *
 *   codex_env   写 codex 配置的 [shell_environment_policy.set]，codex 拉起技能
 *               子进程时施加。写配置 + 重启 codex 子进程即生效。
 *   file        写成一个文件（权限 600），技能按约定路径读。写文件即生效。
 *   git_config  写 ~/.git-credentials + credential.helper=store，git 命令自动带凭据。
 *               命令级生效，不用重启。
 *   system_env  写 /etc/profile.d/*.sh。**codex 继承的是 daemon 的环境，
 *               daemon 不重读 profile.d，所以必须重启 daemon 才生效**
 *               —— 会中断该机器所有会话，风险最高。
 *
 * 所以主流程不写死任何一种，而是按 type 分桶、交给注册表里的 handler。
 * 加新类型 = 在 HANDLERS 里加一项，主流程不动。
 *
 * 逐条隔离
 * --------
 * 桶与桶之间、桶内条目之间都互不拖累：一个 git helper 冲突不该让 codex 变量
 * 也写不进去。失败的那条单独报 code，其余照常。
 *
 * 安全
 * ----
 * - 明文只在「平台 → 执行机」这条 SSH 链路上出现；返回给上层的对象**不含明文**，
 *   日志只记 host / 变量名 / ok / code。
 * - 回读校验用 sha256 比对，不把明文读回来。
 * - 平台不留 token 副本：每次注入都从 `ops_credential` 现取。
 */
const logger = require('../utils/logger');
const log = logger.createLogger('knowledge_inject');
const cfg = require('../../config');
const credentialStore = require('./credential_store');
const { execCommand, writeRemoteFile } = require('../api_server/modules/ssh');

const codexEnv = require('./inject/codex_env');
const systemIdentity = require('./inject/system_identity');
const fileHandler = require('./inject/file');
const gitConfig = require('./inject/git_config');
const systemEnv = require('./inject/system_env');
const fsguard = require('./inject/fsguard');

/** 合法落点类型。新增类型要同步这里、前端下拉、docs。 */
const TYPES = ['codex_env', 'file', 'git_config', 'system_env'];
const DEFAULT_TYPE = 'codex_env';

/**
 * 合法的值来源。
 *   - `credential`：用户选一条凭据，平台去 ops_credential 取 secret（默认）
 *   - `platform`  ：平台按 aTrust 登录态直接给值（如提交人姓名），不需要凭据
 *
 * 来源和落点是**正交**的两个维度：`source` 说"值从哪来"，`type` 说"写到哪去"。
 * 早先把它们塞进一个 type 里（platform_identity）是错的，这里已经拆开。
 */
const SOURCES = ['credential', 'platform'];
const DEFAULT_SOURCE = 'credential';

/** 类型 → handler 工厂。新增类型只加这一行，主流程不动。 */
const HANDLER_FACTORIES = {
    codex_env: codexEnv.create,
    file: fileHandler.create,
    git_config: gitConfig.create,
    system_env: systemEnv.create,
};

/**
 * 每种类型的中文短名。
 *
 * **单一来源是 handler 的 `describe().label`**，这里只是取值后的缓存：
 * 之前这里和 handler 各写一份，改了一处另一处就漂了（`系统变量` vs
 * `系统环境变量`）。页面也走这份，别在前端再写一张表。
 */
const TYPE_LABELS = {};
/** 从各 handler 的 `describe().label` 填充（幂等，可重复调用）。 */
function ensureTypeLabels() {
    Object.entries(HANDLER_FACTORIES).forEach(([type, create]) => {
        try {
            const d = create({}).describe();
            TYPE_LABELS[type] = (d && d.label) || type;
        } catch (_) {
            TYPE_LABELS[type] = type;
        }
    });
    return TYPE_LABELS;
}
ensureTypeLabels();

/**
 * 类型描述表（页面展示用）：label / target（落点）/ 是否危险 / 生效范围。
 * 不含凭据，可安全下发。
 */
function typesDescribe() {
    const out = {};
    Object.entries(HANDLER_FACTORIES).forEach(([type, create]) => {
        try {
            const d = create({}).describe();
            out[type] = {
                type,
                label: d.label,
                target: d.target || null,
                notes: d.notes || null,
                needs_restart: !!d.needs_restart,
                restart_scope: d.restart_scope || (d.needs_restart ? 'agent' : null),
                dangerous: !!d.dangerous,
                effective_scope: d.effective_scope || null,
            };
        } catch (_) {
            out[type] = { type, label: type, target: null, notes: null };
        }
    });
    return out;
}

const DEFAULTS = {
    // 执行机上 codex 的配置目录。
    // **只作为探测失败时的兜底**：真正用哪个目录由 `resolveRuntimeHome()` 现场探，
    // 因为 SSH 会话的 HOME 与 codex daemon 的 HOME 可以不同（实测一台机器上
    // 分别是 /root 和 /config），写错家目录的注入"看着成功、实际不生效"。
    codex_home: '/root/.codex',
    // 部署级「平台固定变量」：变量名 → 值，注入时一并发到执行机。
    // 典型用途：COP_BASE（技能 push_to_dfx.py 回推报告的地址）。
    // 换部署只改这里，模板与技能都不用动。
    platform_env: {},
    // 变量 → 额外落一份凭据文件（路径支持 `~`，按探测到的执行机 HOME 展开）。
    // 技能约定：知识库 token 以 `~/.ops-experience/token` 优先、环境变量兜底，
    // 所以只写环境变量不够——文件留着旧 token 时技能会用它，反而认证失败。
    token_files: {},
    // 注入后是否重启 codex 子进程让配置立刻生效
    restart_agent: true,
    // cs-cloud 可执行文件（restart-agent 用）
    cs_cloud_bin: '/root/.costrict/bin/cs-cloud',
};

function conf() {
    let file = {};
    try {
        const c = cfg.loadKnowledgeInjectConfig && cfg.loadKnowledgeInjectConfig();
        file = (c && c.knowledge_inject) || {};
    } catch (e) {
        log.warn(`[环境注入] 读配置失败，用默认值: ${e.message}`);
    }
    return Object.assign({}, DEFAULTS, file);
}

/** 把平台自己的 ops 连接池交给 credential_store（幂等）。 */
function ensureCredentialStore() {
    try {
        const { opsDb } = require('../export_service');
        if (opsDb && opsDb.pool) credentialStore.init(opsDb.pool);
    } catch (_) {
        // 拿不到池子就让 find 自己报错，别在这里吞成"未初始化"
    }
}

function codexConfigPath(c, home) {
    const dir = home ? `${String(home).replace(/\/+$/, '')}/.codex` : String(c.codex_home);
    return `${dir.replace(/\/+$/, '')}/config.toml`;
}

/** 把 `~/x` 展开成 `<home>/x`；非 `~` 开头的原样返回（必须是绝对路径）。 */
function expandHome(p, home) {
    const raw = String(p == null ? '' : p).trim();
    if (!raw || !home) return raw;
    if (raw === '~') return String(home);
    if (raw.startsWith('~/')) return `${String(home).replace(/\/+$/, '')}/${raw.slice(2)}`;
    return raw;
}

/**
 * 探测执行机上 **codex 看到的那份 HOME**。
 *
 * 为什么要探：同一台机器上 SSH 会话和 codex daemon 的 HOME 可以不一样
 * （实测 10.103.93.186：SSH=root→/root，daemon HOME=/config）。平台的
 * codex_env 与 `~/.ops-experience/token` 都必须落在 daemon 那侧，否则一个
 * 写进没人读的 config.toml、一个写到技能不看的路径。
 *
 * 取不到（codex 没在跑、非 Linux、procfs 不可读）就返回 null，上层回落配置值。
 */
// 探测结果按执行机缓存：每次注入/查状态都跑 2 条 SSH（实测 0.38s/条）会
// 让 knowledge-status 这类接口凭空多 0.76s。只缓存成功结果，失败仍每次重试。
const HOME_CACHE = new Map();          // cloudIp → { home, at }
const HOME_TTL_MS = 10 * 60 * 1000;

async function resolveRuntimeHome(cloudIp, password, c) {
    const hit = HOME_CACHE.get(cloudIp);
    if (hit && Date.now() - hit.at < HOME_TTL_MS) return hit.home;
    try {
        const r = await run(cloudIp, password,
            "pid=$(pgrep -f 'codex app-server' 2>/dev/null | head -1); "
            + 'if [ -n "$pid" ] && [ -r "/proc/$pid/environ" ]; then '
            + "tr '\\0' '\\n' < /proc/$pid/environ 2>/dev/null "
            + "| sed -n 's/^HOME=//p' | head -1; fi");
        const home = String(r.output || '').trim().split('\n')[0].trim();
        if (home !== '' && home.startsWith('/')) {
            const probe = await run(cloudIp, password,
                `test -d ${fsguard.shq(home + '/.codex')} && echo yes || echo no`);
            if (String(probe.output || '').trim() === 'yes') {
                HOME_CACHE.set(cloudIp, { home, at: Date.now() });
                return home;
            }
        }
    } catch (e) {
        log.warn(`[环境注入] 探测执行机 codex HOME 失败，用配置值 ${c.codex_home}: ${e.message}`);
    }
    return null;
}

/**
 * 补齐一条声明。老数据没有 `type`/`source`，读出来必须是
 * codex_env + credential（零迁移）。
 *
 * @param {object} req 模板声明的一条
 * @returns {{env_var:string, description:string, type:string, source:string,
 *            platform:string|null, path:string|null}}
 */
function normalizeType(req) {
    const r = req || {};
    const type = TYPES.includes(r.type) ? r.type : DEFAULT_TYPE;
    const source = SOURCES.includes(r.source) ? r.source : DEFAULT_SOURCE;
    return {
        env_var: r.env_var,
        description: r.description || '',
        type,
        source,
        // source=platform 时指明取哪个平台字段（白名单见 system_identity）
        platform: source === 'platform' ? (r.platform || null) : null,
        // 只有 file 用得上；其余类型忽略（存了也不用，避免跨类型误用）
        path: type === 'file' ? (r.path || null) : null,
    };
}

/**
 * 把「模板声明的变量」和「使用方选定的凭据」对起来，逐条取明文。
 *
 * 以**模板声明**为驱动：模板说要什么，就必须注入什么。对每个变量：
 *   - 使用方没选凭据 → `NO_BINDING`（不是错误配置，是还没填）；
 *   - 选了某条凭据但查不到 → `NO_CREDENTIAL`；
 *   - 查到了 → 取明文。
 *
 * 某一条失败**不让整体失败**：其它变量照常注入，失败的那条单独报错。
 * 否则一条没填就把整台机器的环境废掉。
 *
 * @param {Array<{env_var:string,description?:string,type?:string,path?:string}>} required
 * @param {Array<{env_var:string,provider:string,host:string,label:string}>} bindings
 * @param {string} employeeId
 * @returns {Promise<Array<object>>} 每条含 env_var/type/ok/code/message，成功时含 secret+username
 */
/**
 * 部署级「平台固定变量」：来自 `config/knowledge_inject.yaml` 的 `platform_env`。
 *
 * 为什么需要单独一类
 * ------------------
 * 模板的 `required_env_vars` 是**所有使用方共用**的变量清单，而 `platform_env` 描述的是
 * **这台部署自己的事实**——最典型的就是 `COP_BASE`（执行机回推报告的平台地址）。
 * 技能 `push_to_dfx.py` 只认这个环境变量，不设就落回内置默认 `http://cop.sangfor.com`；
 * 测试环境部署在 `/test` 前缀下，报告会被推到生产根地址，那边没有这条 task_id →
 * 409 TASK_NOT_FOUND，报告不入库、列表一直等到超时（2026-11-26 线上就是这个问题）。
 *
 * 所以它只能由部署配置给：换部署（测试 / 生产 / 别的端口）只改 yaml，不动模板、不动技能。
 *
 * 模板已声明的变量一律跳过——同一变量两处来源会打架，以模板为准。
 */
function platformEnvEntries(c, required) {
    const map = (c && c.platform_env) || {};
    const declared = new Set((required || []).map(r => r && r.env_var).filter(Boolean));
    const out = [];
    Object.keys(map).forEach((envVar) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(envVar)) {
            log.warn(`[环境注入] platform_env 里的变量名不合法，已跳过: ${envVar}`);
            return;
        }
        if (declared.has(envVar)) return;
        const value = String(map[envVar] == null ? '' : map[envVar]).trim();
        if (!value) return;
        out.push({
            env_var: envVar,
            description: '平台固定变量（部署配置 platform_env）',
            type: DEFAULT_TYPE,
            source: 'platform',
            platform: null,
            path: null,
            provider: 'platform',
            host: '',
            label: '',
            ok: true,
            literal: true,
            secret: value,
            code: null,
            message: null,
        });
    });
    return out;
}

async function resolveEntries(required, bindings, employeeId, literals) {
    ensureCredentialStore();
    const byVar = {};
    (bindings || []).forEach(b => { if (b && b.env_var) byVar[b.env_var] = b; });
    // 字面值：平台直接给值，不查凭据（如提交人姓名/邮箱）。
    // 优先于凭据绑定——同一变量既声明了字面值又绑了凭据时，字面值说话。
    const lit = literals && typeof literals === 'object' ? literals : {};
    const out = [];
    for (const raw of (required || [])) {
        const req = normalizeType(raw);
        const envVar = req.env_var;
        const b = byVar[envVar];
        const row = {
            env_var: envVar,
            description: req.description,
            type: req.type,
            // 值的来源（credential / platform）必须带下去，否则对外视图
            // 一律显示成 credential，平台提供的变量会被当成"缺凭据"
            source: req.source,
            platform: req.platform || null,
            path: req.path,
            provider: (b && b.provider) || 'gitlab',
            host: (b && b.host) || '',
            label: (b && b.label) || '',
            ok: false,
            code: null,
            message: null,
        };
        // ── 来源：平台给值 ────────────────────────────────────────────
        // 不看凭据，直接取平台算好的字面值。三件事分开报：
        //   1. 模板写了 platform 但字段不在白名单 → UNKNOWN_PLATFORM_FIELD
        //   2. 字段合法但当前用户身上取不到值     → EMPTY_LITERAL
        //   3. 正常                              → ok
        if (req.source === 'platform') {
            row.provider = 'platform';
            row.host = '';
            row.label = '';
            row.shared = false;
            row.username = '';
            row.platform = req.platform || null;
            if (!req.platform) {
                row.code = 'NO_PLATFORM_FIELD';
                row.message = '来源是 platform，但没有指明取哪个平台字段'
                    + `（可选：${systemIdentity.exposedFields().join(', ')}）`;
                out.push(row);
                continue;
            }
            if (!systemIdentity.isExposedField(req.platform)) {
                row.code = 'UNKNOWN_PLATFORM_FIELD';
                row.message = `平台不提供字段 ${req.platform}`
                    + `（可选：${systemIdentity.exposedFields().join(', ')}）`;
                out.push(row);
                continue;
            }
            const v = Object.prototype.hasOwnProperty.call(lit, envVar)
                ? lit[envVar] : null;
            if (v === undefined || v === null || String(v).trim() === '') {
                row.code = 'EMPTY_LITERAL';
                row.message = `平台取不到 ${req.platform} 的值（登录态里没有）`;
                out.push(row);
                continue;
            }
            row.ok = true;
            row.literal = true;
            row.secret = String(v);
            out.push(row);
            continue;
        }
        // ── 来源：凭据（默认路径，行为与从前一致）─────────────────────
        // 调用方显式传了 literals 覆盖某变量时，仍允许它优先（保留旧能力）
        if (Object.prototype.hasOwnProperty.call(lit, envVar)) {
            const v = lit[envVar];
            row.provider = 'literal';
            row.host = '';
            row.label = '';
            row.shared = false;
            row.username = '';
            if (v === undefined || v === null || String(v).trim() === '') {
                row.code = 'EMPTY_LITERAL';
                row.message = '平台提供的字面值为空';
                out.push(row);
                continue;
            }
            row.ok = true;
            row.literal = true;
            row.secret = String(v);
            out.push(row);
            continue;
        }
        if (!b || !b.host) {
            row.code = 'NO_BINDING';
            row.message = '模板要求这个变量，但这台机器还没选凭据';
            out.push(row);
            continue;
        }
        let cred = null;
        try {
            cred = await credentialStore.find(b.host, {
                provider: row.provider,
                ownerId: employeeId,
                label: row.label || undefined,
            });
        } catch (e) {
            row.code = 'LOOKUP_FAILED';
            row.message = `查凭据失败：${e.message}`;
            out.push(row);
            continue;
        }
        if (!cred || !cred.secret) {
            row.code = 'NO_CREDENTIAL';
            row.message = `没有可用于 ${b.host} 的凭据`
                + `${row.label ? `（label=${row.label}）` : '（个人默认或平台共享）'}`;
            out.push(row);
            continue;
        }
        // 共享凭据只体现在 owner_id 为空串上。曾误读 cred.shared（该字段不存在），
        // 结果页面的"共享"标记从未生效过。
        row.shared = cred.owner_id === '' || cred.owner_id === null || cred.owner_id === undefined;
        // git_config 需要用户名拼 https://user:token@host
        row.username = cred.username || '';
        row.ok = true;
        row.secret = cred.secret;
        out.push(row);
    }
    return out;
}

function sshOpts() {
    const c = cfg.loadShenmaConfig();
    return { port: c.ssh_port || 22, timeout: Math.min(30000, c.ssh_timeout_ms || 20000) };
}

async function run(cloudIp, password, command) {
    const o = sshOpts();
    const r = await execCommand(cloudIp, 'root', password, command, o.port, o.timeout);
    return {
        code: typeof r.code === 'number' ? r.code : (r.error ? 1 : 0),
        output: (r.output || '').trim(),
        error: (r.error || '').trim(),
    };
}

/**
 * 重启 codex 子进程，让新配置被读取。
 *
 * **不动 daemon**。这条命令没有 --help，带任何参数都会直接执行重启——所以
 * 实现在 agent_baseline，命令拼装集中在那一处。
 */
const agentBaseline = require('./agent_baseline');
async function restartAgent(cloudIp, password) {
    return agentBaseline.restartAgent(cloudIp, password);
}

/**
 * 建 handler 实例。每个 handler 共享同一个 `ctx`（都走同一条 SSH 通道）。
 *
 * `ctx` 里只放 handler 需要的最小能力，不让它们各自拼 SSH：
 *   run(cmd) → {code,output,error}
 *   readFile(path) → 远端文件内容（不存在给空串）
 *   writeRemote(path, content) → scp 覆盖写
 *   codexConfigPath() → codex 配置的绝对路径
 *   conf() → 配置
 */
function makeContext(cloudIp, password, c, home) {
    const readFile = async (path) => {
        // 用 `cat` 而不是 SFTP：文件不存在时 SFTP 会抛，而各 handler 的惯例是"不存在=空"
        const r = await run(cloudIp, password, `cat ${shellQuotePath(path)} 2>/dev/null || true`);
        return r.output || '';
    };
    return {
        cloudIp,
        password,
        conf: c,
        run: (cmd) => run(cloudIp, password, cmd),
        readFile,
        writeRemote: (path, content) =>
            writeRemoteFile(cloudIp, 'root', password, path, content),
        home: home || null,
        codexConfigPath: () => codexConfigPath(c, home),
    };
}

/** 远端路径引用（用于拼命令）。handler 里需要引号时用 fsguard.shq。 */
function shellQuotePath(p) {
    return `'${String(p == null ? '' : p).replace(/'/g, `'\\''`)}'`;
}

/** 建立本次调用要用的全部 handler 实例（惰性：只建实际用到的）。 */
function makeHandlers(ctx) {
    const cache = {};
    return (type) => {
        if (!HANDLER_FACTORIES[type]) return null;
        if (!cache[type]) cache[type] = HANDLER_FACTORIES[type](ctx);
        return cache[type];
    };
}

/** 按 type 分桶，保持模板声明顺序。 */
function bucketByType(entries) {
    const buckets = new Map();
    for (const e of entries) {
        const t = e.type || DEFAULT_TYPE;
        if (!buckets.has(t)) buckets.set(t, []);
        buckets.get(t).push(e);
    }
    return buckets;
}

/**
 * 把工作区配置的映射注入执行机。
 *
 * @param {{employeeId:string, cloudIp:string, cloudPassword:string,
 *          required:Array<{env_var,description,type,path}>,
 *          bindings:Array<{env_var,provider,host,label}>,
 *          literals?:object, restart?:boolean}} p
 *   literals: 平台直接给值的变量（env_var → 值），优先于凭据绑定，不查 ops_credential。
 * @returns {Promise<object>} 状态对象（**不含任何明文**）
 */
async function inject(p = {}) {
    ensureTypeLabels();
    const c = conf();
    const out = {
        codex_config: codexConfigPath(c),
        injected: false,
        code: null,
        message: null,
        // 每个变量的结果：变量名 / 类型 / 来源凭据地址 / 是否成功 / 失败原因
        entries: [],
        by_type: {},
        paths: [],
        restarted: false,
        restart_message: null,
        checked_at: new Date().toISOString(),
    };
    if (!p.cloudIp || !p.cloudPassword) {
        out.code = 'NO_HOST';
        out.message = '缺少执行机 IP 或密码，无法注入';
        return out;
    }
    const required = (p.required || []).filter(e => e && e.env_var);
    if (!required.length) {
        out.code = 'NO_REQUIREMENT';
        out.message = '模板没有声明需要任何环境变量，跳过注入';
        return out;
    }

    const resolved = await resolveEntries(required, p.bindings, p.employeeId, p.literals);
    // 平台固定变量（部署级，如 COP_BASE）：不随模板与个人凭据变化，追加进来。
    // 必须在 good 之前追加 —— 否则"模板凭据一个都没配"时它也跟着不落地。
    resolved.push(...platformEnvEntries(c, required));
    // 对外只给"怎么取到的"，不给明文。
    // **例外：`source=platform` 的条目把值也回传**——那是姓名/工号/邮箱/所属组，
    // 本来就是当前登录人自己的信息、页面上随处可见，不是秘密；页面要把它
    // 显示出来，否则人只看到"平台自动提供"，不知道实际注入的是什么。
    // 凭据类的 secret 仍然绝不下发。
    const publicView = r => ({
        env_var: r.env_var, description: r.description, type: r.type, path: r.path,
        provider: r.provider, host: r.host, label: r.label,
        // source: 'credential' | 'platform'。platform 的变量不需要用户选凭据，
        // 页面要据此隐藏下拉、显示实际值。
        source: r.source || DEFAULT_SOURCE,
        platform: r.platform || null,
        literal: !!r.literal,
        value: (r.source === 'platform' && r.literal) ? r.secret : null,
        shared: !!r.shared, ok: r.ok, code: r.code, message: r.message,
    });

    const good = resolved.filter(r => r.ok);
    if (!good.length) {
        out.entries = resolved.map(publicView);
        const noBind = resolved.filter(r => r.code === 'NO_BINDING').length;
        out.code = noBind === resolved.length ? 'NO_BINDING' : 'ALL_FAILED';
        out.message = noBind === resolved.length
            ? `模板要求 ${resolved.length} 个变量，这台机器一个都还没选凭据`
            : `${resolved.length} 个变量全部取不到凭据，未做任何改动`;
        log.info(`[环境注入] host=${p.cloudIp} by=${p.employeeId} 全部失败 code=${out.code}`);
        return out;
    }

    // ---- 核心：按 type 分桶，每桶交给自己的 handler ----
    // 先探一次执行机上 codex 的 HOME：codex 配置与 `~` 展开都以它为准
    const detected = await resolveRuntimeHome(p.cloudIp, p.cloudPassword, c);
    // 探不到就按配置的 codex_home 反推（/root/.codex → /root）：
    // 否则 `~/...` 展不开，file 处理器会以 PATH_NOT_ABSOLUTE 拒绝
    const home = detected
        || String(c.codex_home || '/root/.codex').replace(/\/\.codex\/?$/, '')
        || '/root';
    if (detected) out.codex_config = codexConfigPath(c, detected);
    const ctx = makeContext(p.cloudIp, p.cloudPassword, c, detected);
    const getHandler = makeHandlers(ctx);
    const buckets = bucketByType(good);
    const resultByVar = new Map();   // env_var → {ok, code, message}
    const paths = [];
    let changed = false;
    let needsRestart = false;
    let restartScope = 'agent';

    for (const [type, items] of buckets.entries()) {
        const h = getHandler(type);
        if (!h) {
            // 白名单外（老数据/手改库），不能静默跳过——否则用户以为注入了
            items.forEach(it => resultByVar.set(it.env_var, {
                ok: false, code: 'UNSUPPORTED_TYPE', message: `不支持的注入类型：${type}`,
            }));
            out.by_type[type] = { ok: false, count: items.length, code: 'UNSUPPORTED_TYPE' };
            continue;
        }
        let r;
        try {
            r = await h.inject(items.map(it => ({
                env_var: it.env_var, secret: it.secret, host: it.host,
                label: it.label, username: it.username, path: expandHome(it.path, home),
            })), { restart: p.restart });
        } catch (e) {
            // 桶的外层兜底：handler 本该自己 try，但万一漏了也不能拖累别的桶
            r = {
                changed: false, needs_restart: false, paths: [],
                entries: items.map(it => ({
                    env_var: it.env_var, ok: false, code: 'WRITE_FAILED',
                    message: `${type} 处理器异常：${e.message}`,
                })),
            };
        }
        (r.entries || []).forEach(e => resultByVar.set(e.env_var, e));
        (r.paths || []).forEach(pp => { if (!paths.includes(pp)) paths.push(pp); });
        if (r.changed) changed = true;
        if (r.needs_restart) {
            needsRestart = true;
            // system_env 要 daemon 级，优先级高于 agent 级
            if (r.restart_scope === 'daemon') restartScope = 'daemon';
        }
        const okCount = (r.entries || []).filter(e => e.ok).length;
        out.by_type[type] = {
            type,
            label: TYPE_LABELS[type] || type,
            count: items.length,
            ok: okCount,
            changed: !!r.changed,
            needs_restart: !!r.needs_restart,
            restart_scope: r.restart_scope || (r.needs_restart ? 'agent' : null),
        };
    }

    // ---- 镜像：技能按文件读的变量，再把同一个值写到约定文件 ----
    // 为什么不省：技能的文件优先于环境变量，文件里留着旧 token 时环境变量再新也没用
    // （2026-11-26 线上事故：知识库 token 注入"成功"，巡检仍在步骤 0 报认证失败）。
    // 归属由配置声明，所以这里允许覆盖（force）——这个文件本来就是我们管的。
    const mirrors = c.token_files || {};
    const mirrorItems = good
        .filter(it => mirrors[it.env_var])
        .map(it => ({
            env_var: it.env_var,
            secret: it.secret,
            path: expandHome(mirrors[it.env_var], home),
            force: true,
        }));
    if (mirrorItems.length) {
        const fh = getHandler('file');
        let mr = null;
        try {
            mr = await fh.inject(mirrorItems);
        } catch (e) {
            mr = {
                entries: mirrorItems.map(it => ({
                    env_var: it.env_var, ok: false, code: 'WRITE_FAILED',
                    message: `写 ${it.path} 失败：${e.message}`,
                })),
            };
        }
        (mr.entries || []).forEach(e => {
            const prev = resultByVar.get(e.env_var) || {};
            resultByVar.set(e.env_var, {
                ok: !!prev.ok && !!e.ok,
                code: e.ok ? prev.code : (e.code || 'MIRROR_FAILED'),
                message: e.ok ? prev.message
                    : `${e.message || '镜像文件写入失败'}（技能读文件优先，这一条没落文件等于没注入）`,
            });
        });
        (mr.paths || []).forEach(pp => { if (!paths.includes(pp)) paths.push(pp); });
        // 写文件不需要重启 codex，needsRestart 保持原样
    }

    // 按模板声明顺序合并结果
    out.entries = resolved.map(r => {
        const v = publicView(r);
        if (!r.ok) return v;                       // 取凭据阶段就失败的，保留原 code
        const got = resultByVar.get(r.env_var);
        if (got) {
            v.ok = !!got.ok;
            v.code = got.code || null;
            v.message = got.message || null;
        } else {
            v.ok = false;
            v.code = 'NOT_PROCESSED';
            v.message = '这个变量没有被任何处理器处理（不应发生，请报问题）';
        }
        return v;
    });
    out.paths = paths;

    const okEntries = out.entries.filter(e => e.ok);
    out.injected = okEntries.length === resolved.length;

    if (!okEntries.length) {
        // 顶层 code 用"首个失败条目"的具体原因（VERIFY_FAILED / FOREIGN_TABLE …），
        // 比笼统的 ALL_FAILED 有用；逐条明细在 entries 里
        const first = out.entries.find(e => e.code);
        out.code = (first && first.code) || 'ALL_FAILED';
        out.all_failed = true;
        // message 里要带上真实原因（permission denied / 已存在…），
        // 否则页面只显示一串错误码，用户还是不知道为什么
        out.message = `全部 ${resolved.length} 个变量未注入`
            + (first
                ? `（首个失败：${first.env_var} ${first.code}${first.message ? `：${first.message}` : ''}）`
                : '');
    } else if (out.injected) {
        out.message = `已注入 ${okEntries.length}/${resolved.length} 个变量`;
    } else {
        // 部分成功：这是**正常状态**，用户可能还没给某些变量选凭据
        out.message = `已注入 ${okEntries.length}/${resolved.length} 个变量，其余见逐条说明`;
    }

    // ---- 重启：只在实际有改动、且类型需要重启时做 ----
    if (changed && needsRestart) {
        if (restartScope === 'daemon') {
            // **不自动做**。daemon 重启会中断该机器所有会话，必须由人决定。
            // 这里只如实告知，页面会把这个类型标成危险。
            out.restarted = false;
            out.restart_scope = 'daemon';
            out.restart_message = 'system_env 已写入，但需要重启 daemon 才生效；'
                + 'daemon 重启会中断该机器上所有会话，平台不会自动执行';
            out.message += '；系统变量需重启 daemon 后生效';
        } else {
            const wantRestart = p.restart !== undefined ? !!p.restart : !!c.restart_agent;
            if (wantRestart) {
                const rs = await restartAgent(p.cloudIp, p.cloudPassword);
                out.restarted = rs.ok;
                out.restart_message = rs.message;
                if (!rs.ok) out.message += `；但${rs.message}，需手动重启 codex 才生效`;
            } else {
                out.message += '；未重启 codex，下次启动才生效';
            }
        }
    }

    log.info(`[环境注入] host=${p.cloudIp} by=${p.employeeId} `
        + `vars=${out.entries.map(e => `${e.env_var}:${e.type}:${e.ok}`).join(',')} `
        + `ok=${out.injected} code=${out.code || '-'}`);
    return out;
}

/**
 * 只**探测**执行机上当前的注入状态（不写任何东西）。
 * 页面打开时用它显示"已注入 / 未注入"，避免每次刷新都重写一遍文件。
 *
 * 每种类型的"已注入"判据不同（文件在不在、进程拿没拿到…），由各 handler 给。
 * `injected` 只有在**所有条目都达到各自最高档**时才为 true。
 */
async function status(p = {}) {
    ensureTypeLabels();
    const c = conf();
    const out = {
        // codex_config 只为兼容旧前端保留；落点已改成按类型下发（types[type].target）
        codex_config: codexConfigPath(c),
        injected: false,
        code: null,
        message: null,
        present: [],
        entries: [],
        by_type: {},
        // 每种类型的 label / 落点 / 是否危险 / 生效范围。页面据此逐条显示落点，
        // 不再在页脚统一写一句"写入 config.toml"（那只对 codex_env 成立）。
        types: typesDescribe(),
        checked_at: new Date().toISOString(),
    };
    if (!p.cloudIp || !p.cloudPassword) {
        out.code = 'NO_HOST';
        out.message = '缺少执行机 IP 或密码';
        return out;
    }
    // 即便不写文件，也要让人看到"每条声明各自能不能取到凭据"
    const resolved = p.required && p.required.length
        ? await resolveEntries(p.required, p.bindings, p.employeeId, p.literals)
        : [];
    resolved.push(...platformEnvEntries(c, p.required));
    const publicView = r => ({
        env_var: r.env_var, description: r.description, type: r.type, path: r.path,
        provider: r.provider, host: r.host, label: r.label,
        // source: 'credential' | 'platform'。platform 的变量不需要用户选凭据，
        // 页面要据此隐藏下拉、显示实际值。
        source: r.source || DEFAULT_SOURCE,
        platform: r.platform || null,
        literal: !!r.literal,
        // 与 inject() 的 publicView 一致：platform 条目回传值，凭据类不回传。
        value: (r.source === 'platform' && r.literal) ? r.secret : null,
        shared: !!r.shared, ok: r.ok, code: r.code, message: r.message,
    });
    const home = await resolveRuntimeHome(p.cloudIp, p.cloudPassword, c);
    if (home) out.codex_config = codexConfigPath(c, home);
    const ctx = makeContext(p.cloudIp, p.cloudPassword, c, home);
    const getHandler = makeHandlers(ctx);

    if (!resolved.length) {
        // 模板没声明变量，但执行机上可能还留着以前注入的东西（或配置是坏的）。
        // 仍然要求 codex_env 探一次，好让页面能发现历史残留 / DUPLICATE_BLOCK。
        out.message = '模板没有声明需要任何环境变量';
        const h = getHandler('codex_env');
        if (h) {
            try {
                const r = await h.status([]);
                out.present = r.present || [];
                out.code = r.code || null;
                out.message = r.code
                    ? `${out.message}；但执行机配置有问题：${r.message}`
                    : (out.present.length
                        ? `${out.message}；执行机上仍有历史残留：${out.present.join(', ')}`
                        : out.message);
                out.by_type.codex_env = {
                    type: 'codex_env', label: TYPE_LABELS.codex_env,
                    count: 0, ok: 0, code: r.code || null,
                };
            } catch (e) {
                out.message = `${out.message}；探测执行机配置失败：${e.message}`;
            }
        }
        return out;
    }

    // 只把"取到凭据"的条目交给 handler 探测；取不到的直接带 NO_BINDING/NO_CREDENTIAL
    // status 入参**不含 secret**（凭据不出服务端也没必要），但 file/git 的内容比对
    // 需要 secret —— 这里给上，仅用于本地 sha256/对比，不下发。
    const good = resolved.filter(r => r.ok);
    const statusByVar = new Map();
    const buckets = bucketByType(good);
    for (const [type, items] of buckets.entries()) {
        const h = getHandler(type);
        if (!h) {
            items.forEach(it => statusByVar.set(it.env_var, {
                state: 'unknown', ok: false, code: 'UNSUPPORTED_TYPE', message: `不支持的注入类型：${type}`,
            }));
            out.by_type[type] = { type, count: items.length, ok: 0, code: 'UNSUPPORTED_TYPE' };
            continue;
        }
        let r;
        try {
            r = await h.status(items.map(it => ({
                env_var: it.env_var, host: it.host, path: expandHome(it.path, home),
                secret: it.secret, username: it.username,
            })));
        } catch (e) {
            r = {
                entries: items.map(it => ({
                    env_var: it.env_var, state: 'unknown', ok: false, code: 'STATUS_FAILED',
                    message: `${type} 处理器探测异常：${e.message}`,
                })),
                present: [],
            };
        }
        (r.entries || []).forEach(e => statusByVar.set(e.env_var, e));
        (r.present || []).forEach(v => { if (!out.present.includes(v)) out.present.push(v); });
        const okCount = (r.entries || []).filter(e => e.ok).length;
        out.by_type[type] = {
            type, label: TYPE_LABELS[type] || type,
            count: items.length, ok: okCount, code: r.code || null,
        };
    }

    out.entries = resolved.map(r => {
        const v = publicView(r);
        if (!r.ok) {
            // 没凭据：给 handler 一样的状态短语，页面只认 state
            v.state = 'absent';
            return v;
        }
        const got = statusByVar.get(r.env_var);
        if (r.literal) {
            // 字面值（平台自给，如 OPS_USER_NAME）：`ok` 的含义是"值算得出来"，
            // 而不是"已经写进执行机"。这两个问题分开：
            //   - 值算出来了 → ok 恒为 true，页面不该把它当"没备好凭据"；
            //   - 写没写进去    → 只看 state。还没重新注入时 state=absent，
            //     属于"待注入"，不是"缺配置"。
            v.ok = true;
            v.state = got ? (got.state || (got.ok ? 'live' : 'absent')) : 'absent';
            if (got && got.code) v.code = got.code;
            v.message = got && got.message
                ? got.message
                : (v.state === 'live' ? '已写入执行机' : '平台自动提供，等待注入');
            v.code = v.state === 'live' ? null : v.code;
            return v;
        }
        if (got) {
            v.ok = !!got.ok;
            v.state = got.state || (got.ok ? 'live' : 'absent');
            v.code = got.code || null;
            v.message = got.message || null;
        } else {
            v.ok = false;
            v.state = 'unknown';
            v.code = 'NOT_PROCESSED';
            v.message = '状态未探测（不应发生，请报问题）';
        }
        return v;
    });

    // "已生效"看 state（真的写进执行机了），不看 ok：
    // 字面值的 ok 只代表"值算得出来"，不代表已注入。
    const live = e => e.state === 'live';
    const allLive = out.entries.length > 0 && out.entries.every(live);
    out.injected = allLive;
    const okCount = out.entries.filter(live).length;
    if (allLive) {
        out.message = `已生效（${okCount}/${out.entries.length}）`;
    } else {
        const notLive = out.entries.filter(e => !live(e) && e.state === 'written_not_live').length;
        out.message = `${okCount}/${out.entries.length} 已生效`
            + (notLive ? `；${notLive} 个已写入但进程未拿到（系统变量需重启 daemon）` : '');
        if (okCount === 0 && !notLive) {
            const nb = out.entries.filter(e => e.state === 'absent' || e.state === 'pending').length;
            if (nb === out.entries.length) out.message = '未注入：执行机上没有找到平台写入的内容';
        }
    }
    // 保留首个错误码，便于上层判断（例如 DUPLICATE_BLOCK 要显眼提示）
    // 顶层 code：优先报"执行机配置本身不安全"这类必须人工处理的（DUPLICATE_BLOCK /
    // FOREIGN_TABLE），其次才是逐条缺凭据；页面据此显示醒目警告
    const byTypeBad = Object.values(out.by_type).find(t => t.code);
    const firstBad = out.entries.find(e => e.code);
    if (byTypeBad) out.code = byTypeBad.code;
    else if (firstBad) out.code = firstBad.code;
    return out;
}

/**
 * 移除平台写入的内容（下线机器、清空映射时）。
 *
 * 按类型分发：codex_env 删托管块、file 删指定文件、git_config 删对应 host 行、
 * system_env 删 profile.d 里的托管块。
 */
async function revoke(p = {}) {
    ensureTypeLabels();
    const c = conf();
    const out = {
        codex_config: codexConfigPath(c),
        injected: false, code: null, message: null,
        results: [], checked_at: new Date().toISOString(),
    };
    if (!p.cloudIp || !p.cloudPassword) {
        out.code = 'NO_HOST';
        out.message = '缺少执行机 IP 或密码';
        return out;
    }
    const required = (p.required || []).filter(e => e && e.env_var);
    const home = await resolveRuntimeHome(p.cloudIp, p.cloudPassword, c);
    if (home) out.codex_config = codexConfigPath(c, home);
    const ctx = makeContext(p.cloudIp, p.cloudPassword, c, home);
    const getHandler = makeHandlers(ctx);

    if (!required.length) {
        // 没有声明也要能清理："清空映射"就是这种情况——模板不再要求任何变量，
        // 但执行机上的托管块还在。就地摘掉它，否则残留永远清不掉。
        const h = getHandler('codex_env');
        if (!h) {
            out.message = '没有声明任何变量，无需移除';
            return out;
        }
        try {
            const r = await h.revoke([]);
            out.injected = false;
            out.message = (r && r.message) || null;
            out.results.push({ type: 'codex_env', ok: !!(r && r.ok), message: out.message });
        } catch (e) {
            out.results.push({ type: 'codex_env', ok: false, message: `codex_env 处理器异常：${e.message}` });
        }
        return out;
    }

    // **不查凭据**：要删什么完全由模板声明（type + path + host）决定。
    // 凭据可能已经被用户在设置页删掉了，此时仍然应该能把执行机上的残留清干净——
    // 否则"删了凭据但文件还在"会成为无人能收拾的状态。
    const bindingByVar = {};
    (p.bindings || []).forEach(b => { if (b && b.env_var) bindingByVar[b.env_var] = b; });
    const items = required.map(raw => {
        const r = normalizeType(raw);
        const b = bindingByVar[r.env_var] || {};
        return {
            env_var: r.env_var, type: r.type, path: r.path,
            host: b.host || '', label: b.label || '',
        };
    });

    let anyChanged = false;
    for (const [type, group] of bucketByType(items).entries()) {
        const h = getHandler(type);
        if (!h) {
            out.results.push({ type, ok: false, message: `不支持的注入类型：${type}` });
            continue;
        }
        try {
            const r = await h.revoke(group.map(it => ({
                env_var: it.env_var, host: it.host, path: expandHome(it.path, home),
            })));
            if (r && r.changed) anyChanged = true;
            out.results.push({ type, ok: !!(r && r.ok), message: (r && r.message) || null });
        } catch (e) {
            out.results.push({ type, ok: false, message: `${type} 处理器异常：${e.message}` });
        }
    }
    out.message = anyChanged ? '已移除平台写入的内容' : '没有需要移除的内容';
    out.injected = false;
    return out;
}

module.exports = {
    inject, status, revoke, resolveEntries,
    normalizeType, restartAgent,
    TYPES, DEFAULT_TYPE, TYPE_LABELS, ensureTypeLabels, typesDescribe,
    SOURCES, DEFAULT_SOURCE,
    // 纯函数导出供单测（codex_env 的托管块逻辑）
    upsertManagedBlock: codexEnv.upsertManagedBlock,
    stripManagedBlock: codexEnv.stripManagedBlock,
    readManagedVars: codexEnv.readManagedVars,
    tomlString: codexEnv.tomlString,
    findManagedBlocks: codexEnv.findManagedBlocks,
    removeManagedBlocks: codexEnv.removeManagedBlocks,
    hasForeignTable: codexEnv.hasForeignTable,
    BLOCK_BEGIN: codexEnv.BLOCK_BEGIN,
    BLOCK_END: codexEnv.BLOCK_END,
    LEGACY_MARKERS: codexEnv.LEGACY_MARKERS,
    MANAGED_TABLE: codexEnv.MANAGED_TABLE,
};
