/**
 * experience_repo.js — 平台侧 testclaw-agents git 工作副本（经验共享方案 · 阶段 1）
 *
 * 职责：平台自己 clone/pull/commit/push 一份 testclaw-agents 工作副本。
 * 技能经验的增删改**只有平台这一个写入汇聚点**；git 是同步出口与审计留痕。
 *
 * 铁律：
 *  - 所有 git 操作**全局串行**（一个工作副本，并发 git 会互相踩）；
 *  - `reset --hard` 只作用于平台自己的克隆，且只能在无本地未推送提交时执行；
 *  - push 前可再 rebase 一次，**冲突即失败，绝不强推**（保护他人提交）；
 *  - 凭证只来自部署注入（私钥文件 / 环境变量），**绝不写日志、绝不入 API 响应**。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

let config = null;
// 默认空实现：本模块可能在没有 init() 的路径被加载（如单测），
// 缺省时打日志不能把业务逻辑带崩。
const NOOP_LOG = { info() {}, error() {}, warn() {}, debug() {} };
let log = NOOP_LOG;

function init(logger) {
    log = logger || NOOP_LOG;
    return module.exports;
}

function cfg() {
    if (!config) {
        config = require('../../config').loadExperienceGitConfig().experience_git || {};
    }
    return config;
}

function resetConfigCache() {
    config = null;
}

// ---------- 串行执行（进程内 Mutex） ----------

let chain = Promise.resolve();

/**
 * 全局串行闸门：所有 git 调用都从这里过。
 * 用 promise 链而不是锁变量，天然排队且不会因异常卡死（链上 catch 后继续）。
 */
function serial(task) {
    const run = chain.then(task, task);
    // 无论成败都让后续任务继续排队，不把 rejection 传下去
    chain = run.then(() => undefined, () => undefined);
    return run;
}

class GitError extends Error {
    constructor(code, message, detail) {
        super(message);
        this.code = code;
        this.detail = detail || null;
    }
}

// ---------- 底层 git 调用 ----------

/** 构造 simple-git 实例；凭证通过环境/配置注入，不进命令行明文。 */
function makeGit(baseDir) {
    const c = cfg();
    const simpleGit = require('simple-git').simpleGit;
    const opts = {
        baseDir,
        timeout: { block: c.timeout_ms || 60000 },
        config: [
            `user.name=${c.user_name || 'dfx-ops-console'}`,
            `user.email=${c.user_email || 'user7@example.com'}`,
            'core.autocrlf=false',
        ],
    };
    if (c.auth_key_path) {
        opts.config.push(`core.sshCommand=ssh -i ${c.auth_key_path} -o StrictHostKeyChecking=accept-new`);
    }
    // 认证必须在 simpleGit() 之前写进 opts：simple-git 构造时就把 config 读走，
    // 构造之后再 push 进去不会生效（这里曾因此导致 token 从未被使用）。
    const token = resolveToken();
    if (token) {
        opts.config.push(`http.${ensureOriginUrl()}/.extraheader=AUTHORIZATION: bearer ${token}`);
    }
    // 后台进程没有终端：禁止 git 去交互式要账号密码，否则会卡到超时，
    // 报错还是 "could not read Username"，看不出是凭证问题。
    // 只能走环境变量——simple-git 拒绝通过 config 设置 core.askPass。
    opts.env = Object.assign({}, opts.env, { GIT_TERMINAL_PROMPT: '0' });
    const git = simpleGit(opts);
    return git;
}

/** 取经验仓库的 HTTPS token：优先配置项，其次环境变量。 */
function resolveToken() {
    const c = cfg();
    if (c.auth_token) return String(c.auth_token).trim();
    if (c.auth_token_env && process.env[c.auth_token_env]) {
        return String(process.env[c.auth_token_env]).trim();
    }
    return '';
}

function ensureOriginUrl() {
    const c = cfg();
    return c.repo_url || '';
}

function workDir() {
    const c = cfg();
    return c.work_dir || path.join(os.tmpdir(), 'dfx-ops-console-experience-repo');
}

/** 当前配置的同步分支（只读，供接口展示）。 */
function branchName() {
    return cfg().branch || '';
}

/** 浏览器可直接打开的仓库地址（去掉可能的内联凭证）。 */
function repoUrl() {
    return sanitize(cfg().repo_url || '');
}

/** 工作副本是否已存在（用于区分"首次建副本"与"日常写入"）。 */
function hasWorkCopy() {
    return isRepo();
}

function experienceDir() {
    const c = cfg();
    return path.join(workDir(), c.experience_rel_path || '');
}

function relOf(experienceRelPath) {
    const c = cfg();
    const root = c.experience_rel_path || '';
    const rel = String(experienceRelPath || '').replace(/^\/+/, '');
    if (rel.includes('..')) throw new GitError('PATH_INVALID', '经验文件路径不得包含 ..');
    return root ? path.posix.join(root, rel) : rel;
}

// ---------- 工作副本生命周期 ----------

function isRepo() {
    return fs.existsSync(path.join(workDir(), '.git'));
}

/**
 * 确保工作副本存在且与远端分支一致。
 * - 不存在 → clone（带分支）；clone 失败即失败（没有本地副本可用）
 * - 存在 → fetch + reset --hard origin/<branch>
 *
 * fetch 失败时**不直接报错**：本地已有一份完全可读的副本，页面的读接口
 * （文件树 / 统计 / 提交历史）没必要整页 503。这里降级为「用本地副本继续」，
 * 并在返回值里带上 `stale: true` + `sync_error`，由接口如实告诉页面
 * 「这次没同步上，看到的是本地缓存」。写操作仍会因推不上去而失败，
 * 那是另一条路径，不受这里影响。
 *
 * 返回 {created, head, branch, stale, sync_error}
 */
async function ensureClone() {
    return serial(async () => {
        const c = cfg();
        if (!c.repo_url) throw new GitError('REPO_NOT_CONFIGURED', '未配置 experience_git.repo_url');
        const dir = workDir();
        let created = false;
        if (!isRepo()) {
            // 私有 HTTPS 仓库没有 token 必然失败，且 git 会去等一个永远等不到的
            // 交互输入，最终报 "could not read Username"——那句话看不出是凭证缺失，
            // 排查时容易被误判成仓库地址写错。这里前置拦掉，报出真实原因。
            // 只对需要认证的 https 远端要求 token；本地路径 / file:// 仓库不需要。
            const needsToken = /^https?:\/\//i.test(c.repo_url);
            if (needsToken && !resolveToken()) {
                throw new GitError('CLONE_FAILED',
                    '未能访问经验仓库：未配置 token（experience_git.auth_token 或环境变量 '
                    + `${c.auth_token_env || 'OPS_EXPERIENCE_GIT_TOKEN'}）`);
            }
            fs.mkdirSync(path.dirname(dir), { recursive: true });
            const parent = makeGit(path.dirname(dir));
            try {
                await parent.clone(c.repo_url, dir, ['--branch', c.branch, '--single-branch']);
            } catch (e) {
                throw new GitError('CLONE_FAILED', `克隆失败: ${sanitize(e.message)}`, sanitize(e.message));
            }
            created = true;
            log.info(`[experience-repo] cloned ${c.repo_url}#${c.branch} -> ${dir}`);
        }
        const git = makeGit(dir);
        try {
            await git.fetch(c.remote || 'origin', c.branch);
            await git.reset(['--hard', `${c.remote || 'origin'}/${c.branch}`]);
        } catch (e) {
            const msg = sanitize(e.message);
            // 注入的 logger 不保证有 warn（老调用方/测试），用可选调用兜底
            if (typeof log.warn === 'function') {
                log.warn(`[experience-repo] 同步远端失败，改用本地副本继续：${msg}`);
            }
            const head = await headCommit();
            return { created, head, branch: c.branch, stale: true, sync_error: msg };
        }
        const head = await headCommit();
        return { created, head, branch: c.branch, stale: false, sync_error: null };
    });
}

/** 拉取远端分支最新（不改本地工作树）。 */
async function fetch() {
    return serial(async () => {
        const c = cfg();
        const git = makeGit(workDir());
        try {
            await git.fetch(c.remote || 'origin', c.branch);
            const ref = await git.revparse([`${c.remote || 'origin'}/${c.branch}`]);
            return { head: ref.trim(), branch: c.branch };
        } catch (e) {
            throw new GitError('FETCH_FAILED', `fetch 失败: ${sanitize(e.message)}`, sanitize(e.message));
        }
    });
}

/** 本地 HEAD 的 commit sha。 */
async function headCommit() {
    const git = makeGit(workDir());
    try {
        const sha = await git.revparse(['HEAD']);
        return sha.trim();
    } catch (e) {
        throw new GitError('HEAD_UNAVAILABLE', '无法读取 HEAD', sanitize(e.message));
    }
}

/**
 * 最近的提交历史（经验库页展示用）。
 *
 * 一条命令拿全：`git log -n N --name-only --format=<分隔符拼接的字段>`，
 * 避免每提交再 show 一次。字段用 \x1f（单元分隔）与 \x1e（记录分隔）切分，
 * 这两个字符不会出现在 commit message 里，解析比按行切可靠。
 *
 * 返回 [{ sha, shortSha, author, authorEmail, date, subject, body, files:[...] }]。
 */
async function commitLog(maxCount) {
    const git = makeGit(workDir());
    const n = Math.min(Math.max(parseInt(maxCount, 10) || 30, 1), 200);
    // 用 -z 让 git 以 NUL 分隔：每条 commit 的格式化字段 + 其文件名都各自独立成段，
    // 多行 body、带空格/中文的文件名都不会被切错。这比按换行/自定义分隔符解析稳。
    // -c core.quotepath=false 关掉非 ASCII 路径的八进制转义，中文文件名原样输出。
    const format = ['%H', '%h', '%an', '%ae', '%aI', '%s', '%b'].join('%x1f');
    let raw;
    try {
        raw = await git.raw(['-c', 'core.quotepath=false',
                             'log', `-n${n}`, '-z', '--name-only', `--format=${format}`]);
    } catch (e) {
        throw new GitError('LOG_FAILED', '读取提交历史失败', sanitize(e.message));
    }
    // -z 分段：每段以 NUL 结束；一条 commit 的格式化字段段之后，紧跟若干文件名段，
    // 直到下一段是"下一个格式化字段"（以 40 位 hex + \x1f 开头）为止。
    const parts = String(raw).split('\0');
    const SEP = '\x1f';
    const isHeader = s => /^[0-9a-f]{40}\x1f/.test(s);
    const commits = [];
    for (let i = 0; i < parts.length; i++) {
        const seg = parts[i];
        if (!isHeader(seg)) continue;
        const [sha, shortSha, author, authorEmail, date, subject, body] = seg.split(SEP);
        const files = [];
        // 收集紧随其后的文件名段（非空、非下一条 header），直到遇到下一条 commit。
        // -z 下 body 段与文件名段之间会残留换行，逐段 trim 掉。
        for (let j = i + 1; j < parts.length; j++) {
            const f = parts[j].replace(/^\n+/, '').replace(/\n+$/, '');
            if (f === '') continue;
            if (isHeader(f)) break;
            files.push(f);
        }
        commits.push({
            sha, shortSha, author, authorEmail,
            date,
            subject: subject || '',
            body: (body || '').trim(),
            files,
        });
    }
    return commits;
}

/**
 * 逐 commit 计算「条目级」增删。
 *
 * 为什么不能只数文件：简单经验是一个合集文件里挂多条条目
 * （01–04 四个文件承载全部简单条目），文件级计数会把「一次提交里
 * 往同一个文件加了 10 条」算成「新增 1」。要按条目统计，
 * 必须比较每个 commit 里该文件的**条目标题集合**相对其父提交的变化。
 *
 * 用集合差而不是 diff 行数统计：改一条经验的正文会让 diff 显示
 * 删 3 行 + 增 3 行，按行算就成了「删一条增一条」。集合差里标题没变，
 * 只计为修改，不会虚增新增数。
 *
 * @param {Array<{sha:string}>} commits commitLog() 的结果（倒序，最新在前）
 * @returns {Promise<Object>} { [sha]: { add, modify } }
 *        add = 该 commit 相对父提交新出现的条目数（新增文件里的全部条目也算）
 *        modify = 该 commit 里存在、但标题在父提交里也有的条目数
 */
async function entryDeltaByCommit(commits) {
    const git = makeGit(workDir());
    const out = {};
    for (const c of (commits || [])) {
        // 只看经验条目文件。索引文件不承载条目，排除以免干扰计数。
        const files = (c.files || []).filter(f => isExperienceFile(f));
        const emptyKinds = () => ({ simple: 0, complex: 0, temp: 0 });
        if (!files.length) {
            out[c.sha] = { add: 0, modify: 0, add_by_kind: emptyKinds(), modify_by_kind: emptyKinds() };
            continue;
        }
        let add = 0;
        let modify = 0;
        const addByKind = emptyKinds();
        const modifyByKind = emptyKinds();
        for (const f of files) {
            const complex = /\/99_复杂经验库\//.test(f);
            const temp = /\/98_临时经验库\//.test(f);
            const kind = complex ? 'complex' : temp ? 'temp' : 'simple';
            const before = await entryTitlesAt(git, `${c.sha}^`, f);
            const after = await entryTitlesAt(git, c.sha, f);
            for (const t of after) {
                if (before.has(t)) {
                    modify += 1;
                    modifyByKind[kind] += 1;
                } else {
                    add += 1;
                    addByKind[kind] += 1;
                }
            }
        }
        out[c.sha] = {
            add, modify,
            add_by_kind: addByKind,
            modify_by_kind: modifyByKind,
        };
    }
    return out;
}

/**
 * 逐 commit 计算「哪次提交让哪些条目首次出现」。
 *
 * 用途是按人归因：每条经验归给**它首次出现的那次提交**的 author。
 * 不能用文件首次出现代替——简单经验的四份合集文件从建库起就存在，
 * 往 04 里新加一条仍然是「郝伟新增的」，按文件归因会全部记到建库那个账号头上
 * （这也是「简单 0 / 复杂 1」却「新增 2」自相矛盾的来源）。
 *
 * 遍历顺序：从最早到最新。跨探的顺序不是必要条件（标题在历史上可能被复用），
 * 但取最早那次才符合「首次出现」语义。
 *
 * 返回条目带 {kind, file, name}，file **相对 experience_rel_path**，
 * 与 experience_stats 的 scan().entries[].file 同形，两边能直接对键。
 *
 * @param {Array<{sha:string, author:string, date:string}>} commits commitLog() 结果（倒序）
 * @returns {Promise<Object>} { [sha]: [{kind, file, name}, ...] }
 */
async function newEntriesByCommit(commits) {
    const git = makeGit(workDir());
    const relRoot = (cfg().experience_rel_path || '').replace(/\/+$/, '');
    const chron = [...(commits || [])].reverse();
    const out = {};
    for (const c of chron) {
        const files = (c.files || []).filter(f => isExperienceFile(f));
        if (!files.length) continue;
        const fresh = [];
        for (const f of files) {
            const complex = /\/99_复杂经验库\//.test(f);
            const temp = /\/98_临时经验库\//.test(f);
            const before = await entryTitlesAt(git, `${c.sha}^`, f);
            const after = await entryTitlesAt(git, c.sha, f);
            for (const t of after) {
                if (before.has(t)) continue;
                fresh.push({
                    kind: complex ? 'complex' : temp ? 'temp' : 'simple',
                    file: relRoot && f.startsWith(relRoot + '/') ? f.slice(relRoot.length + 1) : f,
                    name: t,
                });
            }
        }
        if (fresh.length) out[c.sha] = fresh;
    }
    return out;
}

/**
 * 判断是否经验条目文件（排除索引/查询类）。
 * 与 experience_stats.isExperiencePath 同规则，放在这里是为了 repo 层自洽。
 */
function isExperienceFile(p) {
    const s = String(p || '');
    if (!/\.md$/i.test(s)) return false;
    if (!/00_ops_exp\//.test(s)) return false;
    if (/\/00_[^/]*索引\.md$/i.test(s)) return false;
    if (/\/(经验查询|经验维护)\.md$/.test(s)) return false;
    return true;
}

/**
 * 取某个 revision 下某文件的条目标题集合。
 *
 * 简单库：按 `### 标题` 切；
 * 复杂/临时：一个文件就是一条经验，标题取文件名（去掉 .md），
 * 这样文件从未存在 → 出现即「新增 1 条」，符合条目语义。
 */
async function entryTitlesAt(git, rev, file) {
    const set = new Set();
    if (/\/99_复杂经验库\/|\/98_临时经验库\//.test(file)) {
        // 单文件即单条目：判断该 revision 里文件是否存在
        try {
            await git.raw(['cat-file', '-e', `${rev}:${file}`]);
            set.add(file.replace(/^.*\//, '').replace(/\.md$/i, ''));
        } catch (_) { /* 不存在（如首个提交的父）→ 空集 */ }
        return set;
    }
    let content;
    try {
        content = await git.raw(['show', `${rev}:${file}`]);
    } catch (_) {
        return set; // 父提交里没有这个文件
    }
    for (const line of String(content).split('\n')) {
        const m = /^###\s+(?!#)(.+)$/.exec(line);
        if (m) set.add(m[1].trim());
    }
    return set;
}

/** 远端分支最新 commit sha（不落本地）。 */
async function remoteHead() {
    try {
        const r = await fetch();
        return r.head;
    } catch (e) {
        if (isRepo()) return headCommit();
        throw e;
    }
}

/** 拉取到指定 commit（供平台记录"要同步到哪个版本"）。 */
async function resolveCommit(sha) {
    const git = makeGit(workDir());
    try {
        const out = await git.raw(['rev-parse', '--verify', `${sha}^{commit}`]);
        return out.trim();
    } catch (_) {
        return null;
    }
}

// ---------- 工作副本内的文件读写（经验库正文） ----------

function safeJoin(relPath) {
    const full = path.resolve(workDir(), relOf(relPath));
    const root = path.resolve(workDir());
    if (!full.startsWith(root + path.sep) && full !== root) {
        throw new GitError('PATH_INVALID', '路径越出工作副本');
    }
    return full;
}

function readFile(relPath) {
    const full = safeJoin(relPath);
    if (!fs.existsSync(full)) throw new GitError('FILE_NOT_FOUND', `文件不存在: ${relPath}`);
    return fs.readFileSync(full, 'utf8');
}

function listFiles() {
    const root = experienceDir();
    const out = [];
    function walk(dir) {
        if (!fs.existsSync(dir)) return;
        for (const name of fs.readdirSync(dir)) {
            if (name === '.git') continue;
            const full = path.join(dir, name);
            const st = fs.statSync(full);
            if (st.isDirectory()) walk(full);
            else out.push({ path: path.relative(root, full).split(path.sep).join('/'),
                            size: st.size });
        }
    }
    walk(root);
    return out.sort((a, b) => a.path.localeCompare(b.path));
}

// ---------- 工具 ----------

/** 去掉消息里可能出现的 URL 凭证片段，避免写日志/响应时泄漏。 */
function sanitize(msg) {
    return String(msg || '')
        .replace(/\/\/[^/@\s]*:[^/@\s]*@/g, '//***:***@')
        .replace(/AUTHORIZATION:\s*\S+/gi, 'AUTHORIZATION: ***');
}

module.exports = {
    init,
    serial,
    GitError,
    ensureClone,
    fetch,
    headCommit,
    commitLog,
    entryDeltaByCommit,
    newEntriesByCommit,
    remoteHead,
    resolveCommit,
    readFile,
    listFiles,
    workDir,
    experienceDir,
    branchName,
    repoUrl,
    hasWorkCopy,
    relOf,
    sanitize,
    resetConfigCache,
};
