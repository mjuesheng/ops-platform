/**
 * skill_sync.js —— 把 hub 上的技能同步到某台执行机（通用能力）
 *
 * **不绑定"环境运维"**：任何需要"这台机器上要装哪些技能、装哪个版本"的场景都用它。
 * 目前两个调用方：
 *   1. `experience_sync.gateBeforeDispatch` —— 运维任务下发前的门禁（自动）；
 *   2. `workspace_agent` 工作区卡片上的「更新技能到执行机」（手动）。
 *
 * 实现方式：**SSH 到执行机执行 cs-cloud CLI**，不是派发动作等 worker 认领。
 * 执行机上有 `~/.costrict/bin/cs-cloud`（CoStrict 客户端自带），命令：
 *   cs-cloud skillhub status  --agent <agent> --json     # 读本机已装版本
 *   cs-cloud skillhub install <slug> --agent <agent> --json
 *
 * 为什么不用 ops_ai_action 派发：worker 侧的 `experience_worker.py` 目前没有
 * 从平台拉取动作的能力（main() 直接返回 NO_ACTION_SOURCE），派发的动作没人认领、
 * 必然超时。SSH 是当前唯一能真正把技能装上去的路径。
 *
 * 铁律：
 *  - 只做"查版本 / 装技能"，不猜路径、不改别的配置；
 *  - 每次操作返回结构化结果（已装版本、变了哪些、失败阶段与原始输出），便于页面展示；
 *  - 密码不落日志、不进响应。
 */
const logger = require('../utils/logger');
const log = logger.createLogger('skill_sync');
const ssh = require('../api_server/modules/ssh');
const { execCommand } = ssh;
const cfg = require('../../config');
const skillhub = require('./skillhub_client');

/**
 * CLI 路径与执行超时。
 *
 * 三个常量都是**远端 shell 片段**，由远端展开，不是本进程路径。
 * 定位规则集中在 costrict_paths.js：PATH 优先，再按候选目录兜底，并从落点反推
 * codex / hub。这样既覆盖装在 $HOME/.costrict 的常规机器（生产既有场景），
 * 也覆盖装在 /config/.costrict 的机器（root@ 登录时 $HOME=/root 推不到）。
 */
const { CS_CLOUD_BIN, CODEX_BIN, HUB_DIR, HOME_ALIGN, CS_ROOT, CS_HOME } = require('./costrict_paths');

function sshOpts() {
    const c = cfg.loadShenmaConfig();
    return { port: c.ssh_port || 22, timeout: c.skill_sync_timeout_ms || 180000 };
}

/** 429 / SSH 抖动退避重试：次数与基数来自配置 */
function retryOpts() {
    const c = cfg.loadShenmaConfig();
    return {
        retry: Math.max(0, Number(c.skill_sync_install_retry ?? 3)),
        backoffMs: Math.max(0, Number(c.skill_sync_retry_backoff_ms ?? 5000)),
    };
}

/**
 * SSH 传输层的瞬时错误——不是业务失败，重连即可。
 *
 * 典型：执行机 sshd 默认 `MaxStartups 10:30:100`，同一时刻未认证连接偏多时
 * 会直接断开握手，报 `kex_exchange_identification: read: Connection reset by peer`
 * 或 `Connection closed by <ip> port 22`。198.51.100.34 实测并发 15 起就开始出现。
 *
 * 这类错误以前会被判成 `INSTALL_FAILED`，表现成"某个技能莫名装不上"，
 * 而重跑一次往往就好了。
 */
function isSshTransient(text) {
    return /kex_exchange_identification|Connection reset by|Connection closed by .* port 22|Broken pipe|Connection timed out/i
        .test(String(text || ''));
}

/**
 * `--agent` 的默认值：cs-cloud 认的是**后端类型**（csc / codex / dsh …），
 * 不是工作区名。传工作区名会报 "has no registered capability activation layout"。
 *
 * 必须是 codex：cs-cloud 的 codex agent 映射到 `~/.codex`，技能落在
 * `~/.codex/skills`（codex 真正读取的目录）；`csc` 映射到 `~/.costrict/skills`。
 */
function defaultAgent() {
    return cfg.loadShenmaConfig().skill_sync_agent || 'codex';
}

/** 单引号包裹参数，避免 slug/agent 里的字符被 shell 解释。 */
function q(s) {
    return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

/** 在远端执行一条命令，返回 { code, stdout, stderr }。 */
async function runRemote(cloudIp, password, command) {
    const o = sshOpts();
    // PATH 默认由 execCommand 注入（见 ssh.remotePathPrefix）。
    // HOME 必须先对齐到 CoStrict 的安装根：登录态（share/auth.json）、hub 缓存、
    // 能力目录都挂在 $HOME 下。root@ 登录时 HOME=/root，而机器可能装在 /config
    // ——不对齐就会报 `not logged in; run cs-bridge login first`（10.103.93.186 实测）。
    const r = await execCommand(cloudIp, 'root', password, HOME_ALIGN + command, o.port, o.timeout);
    return {
        code: typeof r.code === 'number' ? r.code : (r.error ? 1 : 0),
        stdout: (r.output || '').trim(),
        stderr: (r.error || '').trim(),
    };
}

/**
 * 判断失败是不是"CLI 根本没装"。
 * 不能只看 "not found" —— hub 上没有某个技能时也会说 "skill not found"，
 * 那是安装失败，不是 CLI 缺失。这里只认 shell 层面的找不到可执行文件。
 */
function isCliMissing(detail) {
    return /cs-cloud[^\n]*: (No such file|command not found)/i.test(detail)
        || /^(bash|sh): .*cs-cloud.*not found/i.test(detail);
}

/** 把 CLI 的 JSON 输出解析成 { slug: {版本等} }。结构兼容 snake/camel 两种写法。 */
function parseStatus(stdout) {
    let doc;
    try {
        doc = JSON.parse(stdout);
    } catch (e) {
        const start = stdout.indexOf('{');
        const end = stdout.lastIndexOf('}');
        if (start < 0 || end <= start) throw new Error('CLI 输出不是 JSON');
        doc = JSON.parse(stdout.slice(start, end + 1));
    }
    const items = doc.localState || doc.local_state || [];
    const out = {};
    for (const it of items) {
        const slug = it.slug;
        if (!slug) continue;
        out[slug] = {
            version: it.localVersion || it.local_version || null,
            status: it.status || null,
            favorited: !!it.favorited,
            // 插件与技能共用同一张注册表；类型和落盘目录由 CLI 给出。
            // 插件的目录布局由 CLI 自己决定（marketplace/plugin add），
            // 平台不猜——只认 localPath。
            type: it.itemType || it.item_type || 'skill',
            localPath: it.localPath || it.local_path || null,
            // 插件安装回执里的真实目录；有它就按目录验，不必再问 codex。
            installedPath: (it.receipt && it.receipt.installedPath)
                || (it.receipt && it.receipt.installed_path) || null,
        };
    }
    return out;
}

/** 从 status 输出里取该 agent 的技能根目录（capabilityDirectory）。 */
function parseDir(stdout) {
    try {
        const doc = JSON.parse(stdout);
        return doc.capabilityDirectory || doc.capability_directory || null;
    } catch (e) {
        const m = /"capabilityDirectory"\s*:\s*"([^"]+)"/.exec(stdout);
        return m ? m[1] : null;
    }
}

/**
 * 校验 status 说"已装"的技能**文件是否真的在磁盘上**。
 *
 * 为什么必须做：`skillhub status` 读的是 cs-cloud 自己的注册表，不是文件系统。
 * 目录被人删掉后它仍然报 `status=Downloaded` + 原版本号（已实测），
 * 于是同步会误判"已是最新"直接跳过——用户看到的正是"都没有的情况还报已是最新"。
 *
 * 返回实际存在的 slug 集合；`dir` 未知时无法判断，返回 null 表示"不做磁盘校验"。
 */
async function diskVerified(cloudIp, password, dir, items) {
    if (!items || !items.length) return null;
    const entries = items
        .map(it => (typeof it === 'string' ? { slug: it, type: 'skill' } : it))
        .filter(it => it && it.slug);
    if (!entries.length) return null;

    const checks = [];
    // 插件如果 status 没给 localPath，就没有可靠的落盘位置可验；
    // 这种情况信任注册表（和以前技能没 dir 时的口径一致），否则每次同步
    // 都会把"已装"判成"没装"而反复重装。
    const trusted = new Set();
    const pluginSlugs = [];
    for (const it of entries) {
        if (it.type === 'plugin') {
            // 不论 status 给没给落盘路径，都让 codex 确认一次注册：目录可能
            // 还在，但 config.toml 被重写后注册丢了（重新登录 shenma 常见），
            // 这时插件在会话里根本调不起来，必须重扫本地 marketplace。
            pluginSlugs.push(it.slug);
            if (!it.localPath) {
                // 注册表没给落盘路径时仍然信任它，避免目录探测失败就重装
                trusted.add(it.slug);
                continue;
            }
            // 安装回执给了真实目录就按目录验。codex plugin list 会顺带请求
            // 远端 marketplace，外网不通时可能返回 installed:[]，目录检查
            // 保证这种情况下仍算已装、不会触发重装。
            if (it.installedPath && String(it.installedPath).startsWith('/')) {
                checks.push(`[ -d ${q(it.installedPath)} ] && echo "OK ${it.slug}"`);
                continue;
            }
            // 插件目录是 CLI 装的，平台不猜布局：localPath 是绝对路径就按它验。
            if (it.localPath.startsWith('/')) {
                checks.push(`[ -d ${q(it.localPath)} ] && echo "OK ${it.slug}"`);
                continue;
            }
            // 实际落盘时 CLI 给的是 "plugin:<slug>@<marketplace>"，不是路径，
            // 拿它做 [ -d ] 永远为假 —— 于是插件每次都被判成没装、反复重装
            // （大插件重装就是反复 429）。这类交给 `codex plugin list` 验。
            continue;
        }
        if (!dir) return null;
        checks.push(`[ -f ${q(`${dir}/skills/${it.slug}/SKILL.md`)} ] && echo "OK ${it.slug}"`);
    }
    if (!checks.length && !pluginSlugs.length) {
        return { present: trusted, meta: new Map(), codexInstalled: new Set() };
    }
    const present = new Set(trusted);
    // slug -> git 兜底安装时写的版本信息（codex 注册表不带版本）
    const meta = new Map();
    // codex 明确报 installed 的插件。只有它们才允许在注册表缺失时补进
    // versions；注册表没有、codex 也说没装的，仍然要装。
    const codexInstalled = new Set();
    if (checks.length) {
        // 末尾 `; true` 必须留着：最后一条 [ -f ] 为假时整个命令退出码是 1，
        // 会被当成"探测失败"而退回信任注册表——那正是要避免的行为。
        const cmd = `${checks.join('; ')}; true`;
        let r;
        try {
            r = await runRemote(cloudIp, password, cmd);
        } catch (e) {
            return null;
        }
        if (r.code !== 0) return null;
        for (const line of String(r.stdout || '').split('\n')) {
            const m = /^OK (.+)$/.exec(line.trim());
            if (m) present.add(m[1]);
        }
    }
    if (pluginSlugs.length) {
        let info = await codexPluginState(cloudIp, password);
        if (info) {
            // 文件还在、codex 注册丢了（执行机重新登录 shenma 后 config.toml
            // 被整体重写是常见原因）。重扫本地 marketplace 只要几秒，
            // 不要为此去 hub 重新下载——大插件会卡 3 分钟。
            const missing = pluginSlugs.filter(s => {
                const rec = info.get(s);
                return !rec || !rec.installed;
            });
            if (missing.length) {
                let fixed = 0;
                for (const s of missing) {
                    if (await reregisterPlugin(cloudIp, password, s)) fixed += 1;
                }
                if (fixed) {
                    const again = await codexPluginState(cloudIp, password);
                    if (again) info = again;
                }
            }
        }
        if (!info) {
            // 查不到 codex 状态时信任注册表：宁可漏装也不要把已装的反复重装。
            pluginSlugs.forEach(slug => present.add(slug));
        } else {
            const dirChecks = [];
            for (const slug of pluginSlugs) {
                const rec = info.get(slug);
                if (!rec || !rec.installed) continue;
                codexInstalled.add(slug);
                // 本地 marketplace 的目录被删了，插件也就没法再物化，视为没装
                if (rec.localDir) {
                    dirChecks.push(`[ -d ${q(rec.localDir)} ] && echo "OKP ${slug}"`);
                    // git 兜底装的插件不在 cs-cloud 注册表里，版本从我们写的
                    // .ops-install-meta.json 补，否则每次同步都会误判成旧版本
                    const mp = `${rec.localDir}/.ops-install-meta.json`;
                    dirChecks.push(`[ -f ${q(mp)} ] && echo "META ${slug} $(base64 -w0 ${q(mp)} 2>/dev/null || base64 ${q(mp)} 2>/dev/null)"`);
                } else present.add(slug);
            }
            if (dirChecks.length) {
                try {
                    const r = await runRemote(cloudIp, password, `${dirChecks.join('; ')}; true`);
                    for (const line of String(r.stdout || '').split('\n')) {
                        const t = line.trim();
                        const m = /^OKP (.+)$/.exec(t);
                        if (m) present.add(m[1]);
                        const mm = /^META (\S+) (\S+)$/.exec(t);
                        if (mm) {
                            try {
                                meta.set(mm[1], JSON.parse(Buffer.from(mm[2], 'base64').toString('utf8')));
                            } catch (_) { /* 损坏的标记文件忽略 */ }
                        }
                    }
                } catch (e) {
                    pluginSlugs.forEach(slug => present.add(slug));
                }
            }
        }
    }
    return { present, meta, codexInstalled };
}

/**
 * 读 codex 自己的插件注册表。
 * `codex plugin list` 会在 stdout 前面掺一行远端 catalog 警告，所以从第一个 `{` 开始截。
 * 返回 Map<slug, {installed, localDir}>；命令失败或输出不可解析时返回 null（调用方信任注册表）。
 */
async function codexPluginState(cloudIp, password) {
    const cmd = `${CODEX_BIN} plugin list --json 2>/dev/null; true`;
    try {
        const r = await runRemote(cloudIp, password, cmd);
        const s = String(r.stdout || '');
        const start = s.indexOf('{');
        const end = s.lastIndexOf('}');
        if (start < 0 || end <= start) return null;
        const doc = JSON.parse(s.slice(start, end + 1));
        const out = new Map();
        for (const p of (doc.installed || [])) {
            const src = p.marketplaceSource || {};
            out.set(p.name || String(p.pluginId || '').split('@')[0], {
                installed: p.installed !== false,
                localDir: src.sourceType === 'local' ? src.source : null,
            });
        }
        return out;
    } catch (e) {
        return null;
    }
}

/**
 * 插件的文件还在（本地 marketplace 目录 + 元数据），但 codex 的注册丢了。
 * 执行机重新登录 shenma 时 config.toml 会被整体重写，git 兜底装进去的
 * `[marketplaces]` / `[plugins]` 会一起消失。重扫本地 marketplace 只要几秒，
 * 不要为此去 hub 重新下载——大插件会卡 3 分钟。
 */
async function reregisterPlugin(cloudIp, password, slug) {
    const safe = String(slug || '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!safe) return false;
    const mp = `${HUB_DIR}/codex-plugin-marketplaces/${safe}`;
    const pluginId = `${safe}@costrict-hub-${safe}`;
    const cmd = `[ -f ${mp}/.claude-plugin/marketplace.json ] || exit 9; `
        + `${CODEX_BIN} plugin marketplace add ${mp} >/dev/null 2>&1; `
        + `${CODEX_BIN} plugin add ${q(pluginId)} >/dev/null 2>&1; `
        + `echo REREG=$?`;
    try {
        const r = await runRemote(cloudIp, password, cmd);
        const m = /REREG=(\d+)/.exec(String(r.stdout || ''));
        return !!(m && m[1] === '0');
    } catch (_) {
        return false;
    }
}

/**
 * 读执行机上某 agent 已安装的技能版本。
 *
 * `versions` 只包含**磁盘上真实存在**的技能——status 报了但文件不在的，
 * 视为未安装，下次同步会重装（并把原因放进 `stale`）。
 *
 * @param {string[]} [slugs] 只校验这些 slug 的落盘；不传则校验 status 里全部
 * @returns {Promise<{ok:true, versions:object, dir:string|null, stale:string[]}|{ok:false, ...}>}
 */
async function readInstalled(cloudIp, password, agent, items) {
    if (!cloudIp) return { ok: false, phase: 'status', error: 'NO_HOST', detail: '缺少执行机地址' };
    if (!password) return { ok: false, phase: 'status', error: 'NO_CREDENTIAL', detail: '缺少 SSH 密码' };
    // 不传 agent 时要落到配置的默认后端（codex），不能把 undefined 拼进命令——
    // 那样远端收到的是字面量 'undefined'，CLI 报
    // "default agent \"undefined\" has no registered capability activation layout"。
    // syncSkills 有自己的兜底，这里必须同样处理，否则只有"查状态"这一路会挂。
    const backend = agent || defaultAgent();
    const cmd = `${CS_CLOUD_BIN} skillhub status --agent ${q(backend)} --json`;
    let r;
    try {
        r = await runRemote(cloudIp, password, cmd);
    } catch (e) {
        return { ok: false, phase: 'status', error: 'SSH_FAILED', detail: e.message };
    }
    if (r.code !== 0) {
        const detail = (r.stderr || r.stdout || `exit ${r.code}`).slice(0, 1000);
        return { ok: false, phase: 'status', error: isCliMissing(detail) ? 'CLI_NOT_FOUND' : 'CLI_FAILED', detail };
    }
    let versions, dir;
    try {
        versions = parseStatus(r.stdout);
        dir = parseDir(r.stdout);
    } catch (e) {
        return { ok: false, phase: 'status', error: 'BAD_JSON', detail: (r.stdout || r.stderr).slice(0, 500) };
    }

    // 注册表说有，磁盘上未必有。技能逐个确认 SKILL.md，插件确认 localPath。
    // 字符串条目不带类型：以 status 里的 itemType 为准（插件/技能都可能被这样传入）
    const wanted = (items || []).filter(Boolean).map(it => (
        typeof it === 'string' ? { slug: it } : it
    ));
    const claimed = wanted.length
        ? wanted.map(it => ({
            slug: it.slug,
            type: it.type || (versions[it.slug] && versions[it.slug].type) || 'skill',
            localPath: versions[it.slug] ? versions[it.slug].localPath : null,
            installedPath: versions[it.slug] ? versions[it.slug].installedPath : null,
        }))
        : Object.keys(versions).map(slug => versions[slug]);
    const verified = await diskVerified(cloudIp, password, dir, claimed);
    const present = verified ? verified.present : null;
    const stale = [];
    if (present) {
        // 只对本次要校验的条目判 stale。查状态时只传了期望能力，
        // 已装但不在期望列表里的技能不能被当成过期删掉。
        const claimedSlugs = new Set(claimed.map(it => it && it.slug).filter(Boolean));
        for (const slug of Object.keys(versions)) {
            if (claimedSlugs.size && !claimedSlugs.has(slug)) continue;
            if (!present.has(slug)) {
                stale.push(slug);
                delete versions[slug];
            }
        }
        // codex 说装了、但 cs-cloud 注册表没登记的插件（git 兜底或本地
        // marketplace 装的）。不补回来的话，syncSkills 复验会误报
        // 「CLI 报安装成功，但执行机上找不到该插件的安装目录」。
        for (const it of claimed) {
            if (!it || !it.slug || it.type !== 'plugin') continue;
            if (!present.has(it.slug)) continue;
            // 只认 codex 明确报 installed 的；注册表没有、codex 也说没装的
            // 仍按未安装处理，否则第一次同步就会误以为装好了
            if (!verified.codexInstalled.has(it.slug)) continue;
            const m = verified.meta.get(it.slug) || {};
            const cur = versions[it.slug];
            // 有本地标记就以标记版本为准，覆盖 cs-cloud 可能过期的版本；
            // 没有标记且注册表已有记录时保持原样
            if (!m.version && cur) continue;
            versions[it.slug] = {
                ...(cur || {}),
                type: 'plugin',
                version: m.version || (cur && cur.version) || null,
                localPath: null,
                source: 'codex',
                registered: Boolean(cur),
            };
        }
    }
    // 带上真正用的 backend，页面/日志能看出查的是 .codex 还是 .costrict
    return { ok: true, versions, dir, stale, agent: backend };
}

/**
 * 在 hub 里按**名字绝对匹配**查出条目编号。
 *
 * 为什么不能直接把 slug 交给 `install`：`skillhub install <slug>` 的名字解析
 * 会匹配不到部分技能（2026-11 实测 ops-all-check / ops-experience-match /
 * ops-complex-verify：`search` 能搜到、`show`/`install` 按名字却报
 * `no visible cloud item matches`），但**按编号能查到也能装**。
 *
 * 这里只认 `slug` 与目标完全相等、且为已发布技能的条目；模糊命中的相邻技能
 * （比如 ops-report 之于 ops-report-x）一律不取。找不到就返回 null，
 * 由调用方报「hub 里没有这个技能」，不退回模糊匹配——宁可报错也不装错东西。
 */
async function resolveSkillId(cloudIp, password, slug, type) {
    const cmd = `${CS_CLOUD_BIN} skillhub search ${q(slug)} --json`;
    // 这一步同样走 SSH，会撞上 sshd 握手的瞬时重置；抖动时重连，别让
    // "查名字"这一步把整个技能判成装不上。
    // hub 限流时 search 本身也会 429——限流不重试，交给调用方走 git 兜底。
    const { retry, backoffMs } = retryOpts();
    let r = null;
    for (let attempt = 0; attempt <= retry; attempt++) {
        try {
            r = await runRemote(cloudIp, password, cmd);
        } catch (e) {
            r = { code: -1, stdout: '', stderr: e.message };
        }
        if (r.code === 0) break;
        const out = r.stderr || r.stdout || '';
        if (isRateLimited(out) || !isSshTransient(out) || attempt === retry) break;
        await new Promise(done => setTimeout(done, backoffMs * (attempt + 1)));
    }
    if (!r || r.code === -1) {
        return { ok: false, error: 'SSH_UNREACHABLE', detail: String((r || {}).stderr || '').slice(0, 500) };
    }
    if (r.code !== 0) {
        const out = r.stderr || r.stdout || `exit ${r.code}`;
        return { ok: false,
            error: isRateLimited(out) ? 'RATE_LIMITED'
                 : isSshTransient(out) ? 'SSH_UNREACHABLE'
                 : 'SEARCH_FAILED',
            detail: out.slice(0, 500) };
    }
    let items = [];
    try {
        items = (JSON.parse(r.stdout).items) || [];
    } catch (e) {
        return { ok: false, error: 'SEARCH_BAD_JSON', detail: e.message };
    }
    const want = type === 'plugin' ? 'plugin' : 'skill';
    const exact = items.filter(x => x && x.slug === slug);
    if (!exact.length) return { ok: true, id: null };
    const usable = exact.find(x => (x.itemType || 'skill') === want && x.status === 'active');
    if (!usable) {
        const found = exact.map(x => `${x.itemType || 'skill'}/${x.status}`).join(', ');
        const kind = want === 'plugin' ? '插件' : '技能';
        return { ok: false, error: 'SKILL_NOT_AVAILABLE',
            detail: `hub 里存在 ${slug}，但不是可安装的${kind}（${found}）` };
    }
    return { ok: true, id: usable.id };
}

/**
 * 强制重装一个技能：把现有目录整个挪开 → install → 成功则删备份，失败则挪回来。
 *
 * 为什么必须这么做：`skillhub install` 只要 state.json 里记着这个 slug 就
 * 直接返回 `installed:true`，不比对磁盘、不重新下载——`--version` 也一样
 * （已实测：改坏文件后 install 返回成功但文件纹丝不动）。目录不在了它才会
 * 真正去下载，所以「强制」只能靠先挪走目录来实现。
 *
 * 备份放在同一父目录下（同一文件系统，mv 是原子的），失败时必定能挪回来；
 * 万一连 mv 回来都失败，至少把备份路径报给用户，不至于丢数据。
 *
 * @returns {Promise<{ok:boolean, error?:string, detail?:string, backup?:string}>}
 */
async function forceReinstall(cloudIp, password, agent, slug, onProgress, type, hubProvider) {
    const dirRes = await runRemote(cloudIp,
        password, `${CS_CLOUD_BIN} skillhub status --agent ${q(agent)} --json`);
    const root = parseDir(dirRes.stdout);
    const installed = (() => {
        try { return parseStatus(dirRes.stdout); } catch (e) { return {}; }
    })();
    const info = installed[slug] || {};
    const isPlugin = type === 'plugin' || info.type === 'plugin';
    // 插件目录是 CLI 按它自己的 marketplace 布局装的，不能用 skills/<slug> 猜；
    // status 没给 localPath 时就没有可挪的目录，退化成普通 install。
    const dir = isPlugin ? info.localPath : (root ? `${root}/skills/${slug}` : null);

    if (!dir) {
        if (isPlugin) return installOne(cloudIp, password, agent, slug, onProgress, false, 'plugin', hubProvider);
        return { ok: false, error: 'UNKNOWN_SKILL_DIR',
            detail: '拿不到 capabilityDirectory，无法安全地备份技能目录' };
    }

    const backup = `${dir}.bak-${Date.now()}`;
    const moved = await runRemote(cloudIp, password,
        `if [ -d ${q(dir)} ]; then mv ${q(dir)} ${q(backup)} && echo MOVED || echo MV_FAILED; ` +
        `else echo NOT_PRESENT; fi`);

    if (/MV_FAILED/.test(moved.stdout)) {
        return { ok: false, error: 'BACKUP_FAILED',
            detail: `无法移动 ${dir}，已放弃强制覆盖以免丢文件` };
    }
    const hadBackup = /MOVED/.test(moved.stdout);

    const r = await installOne(cloudIp, password, agent, slug, onProgress, false, isPlugin ? 'plugin' : 'skill', hubProvider);
    if (!r.ok) {
        if (hadBackup) {
            const back = await runRemote(cloudIp, password,
                `rm -rf ${q(dir)}; mv ${q(backup)} ${q(dir)} && echo RESTORED || echo RESTORE_FAILED`);
            if (/RESTORE_FAILED/.test(back.stdout)) {
                return { ...r, backup,
                    detail: `${r.detail || ''}\n还原失败，原文件在 ${backup}` };
            }
        }
        return r;
    }

    // 装完了还要确认文件真落地：cs-cloud 会谎报成功（见上）。
    // 技能验 SKILL.md；插件没给路径就只信注册表，给了就验目录存在。
    let verified;
    if (isPlugin) {
        // 与 diskVerified 同理：status 给的 localPath 是 "plugin:<slug>@<marketplace>"，
        // 不是路径，[ -d ] 必假；以 codex 注册表为准，本地 marketplace 目录存在性另验。
        const info = await codexPluginState(cloudIp, password);
        const rec = info && info.get(slug);
        if (info) {
            verified = !!(rec && rec.installed && (!rec.localDir
                || /OK/.test((await runRemote(cloudIp, password,
                    `[ -d ${q(rec.localDir)} ] && echo OK || echo MISSING`)).stdout)));
        } else {
            // codex 注册表读不到时退回 status：localPath 是真路径才验目录，
            // "plugin:" 标识没法验，只能信注册表。
            const re = await runRemote(cloudIp,
                password, `${CS_CLOUD_BIN} skillhub status --agent ${q(agent)} --json`);
            let after = {};
            try { after = parseStatus(re.stdout); } catch (e) { after = {}; }
            const a = after[slug];
            const realPath = !!a && typeof a.localPath === 'string' && a.localPath.startsWith('/');
            verified = !!a && (!a.localPath || (realPath && /OK/.test((await runRemote(cloudIp, password,
                `[ -d ${q(a.localPath)} ] && echo OK || echo MISSING`)).stdout)));
        }
    } else {
        verified = /OK/.test((await runRemote(cloudIp, password,
            `[ -f ${q(`${dir}/SKILL.md`)} ] && echo OK || echo MISSING`)).stdout);
    }
    if (!verified) {
        if (hadBackup) {
            await runRemote(cloudIp, password,
                `rm -rf ${q(dir)}; mv ${q(backup)} ${q(dir)}`);
        }
        return { ok: false, error: 'NOT_WRITTEN',
            detail: isPlugin
                ? `${slug} 报告安装成功，但执行机上找不到对应插件目录`
                : `${slug} 报告安装成功，但 ${dir}/SKILL.md 不存在` };
    }

    if (hadBackup) {
        await runRemote(cloudIp, password, `rm -rf ${q(backup)}`);
    }
    return { ok: true };
}

function parseLocalState(stdout) {
    let doc;
    try {
        doc = JSON.parse(stdout);
    } catch (e) {
        const start = stdout.indexOf('{');
        const end = stdout.lastIndexOf('}');
        if (start < 0 || end <= start) return [];
        try {
            doc = JSON.parse(stdout.slice(start, end + 1));
        } catch (e2) {
            return [];
        }
    }
    return doc.localState || doc.local_state || [];
}

/**
 * 列出插件自带的技能 slug。
 *
 * codex plugin list --json 只给 marketplace/名称/版本，不给技能清单；插件的
 * 实际落盘位置是 ~/.codex/plugins/cache/<marketplace>/<plugin>/<version>/skills。
 * hub 下载目录作为兜底（git 兜底安装时也可能只有这一份）。
 */
async function pluginSkillSlugs(cloudIp, password, pluginSlug) {
    const cmd = [
        `for root in "$HOME"/.codex/plugins/cache/*/${q(pluginSlug)}/* ` +
        `"$HOME"/.costrict/cs-bridge/hub/downloads/plugin/${q(pluginSlug)}; do`,
        '  [ -d "$root/skills" ] || continue',
        '  for s in "$root"/skills/*/; do',
        '    [ -f "$s/SKILL.md" ] && basename "${s%/}"',
        '  done',
        'done | sort -u',
    ].join('\n');
    const r = await runRemote(cloudIp, password, cmd);
    if (r.code !== 0) return [];
    return String(r.stdout || '').split('\n').map(s => s.trim()).filter(Boolean);
}

/**
 * 插件装好后，清掉执行机上同名、独立安装的技能。
 *
 * 为什么必须清：codex 会把 ~/.codex/skills/<slug>（独立安装）和插件技能
 * 都放进候选列表，同名时到底加载哪一份取决于目录扫描顺序，经常命中旧的
 * 独立副本——表现为"插件更新了但行为没变"。
 *
 * 只动 status 里 itemType=skill、origin=direct、且名字在插件清单里的条目；
 * 用户自己装的其它技能一律不碰。失败只记警告，不影响插件安装结果。
 */
async function removeDuplicateStandaloneSkills(cloudIp, password, agent, pluginSlug, onProgress) {
    const emit = typeof onProgress === 'function' ? onProgress : () => {};
    const out = { removed: [], failed: [] };
    const slugs = await pluginSkillSlugs(cloudIp, password, pluginSlug);
    if (!slugs.length) return out;

    const st = await runRemote(cloudIp, password,
        `${CS_CLOUD_BIN} skillhub status --agent ${q(agent)} --json`);
    if (st.code !== 0) return out;
    const root = parseDir(st.stdout);
    const items = parseLocalState(st.stdout);
    const dup = items.filter(it =>
        it.slug && slugs.includes(it.slug)
        && (it.itemType || it.item_type) === 'skill'
        && (it.origin === 'direct'));

    for (const it of dup) {
        const slug = it.slug;
        emit({ phase: 'cleanup', slug,
            message: `删除同名独立技能 ${slug}（已由插件 ${pluginSlug} 提供）` });
        await runRemote(cloudIp, password,
            `printf 'y\\n' | ${CS_CLOUD_BIN} skillhub delete ${q(slug)} --agent ${q(agent)} 2>&1; true`);

        const localPath = it.localPath || it.local_path
            || (root ? `${root}/skills/${slug}` : null);
        const gone = localPath
            ? await runRemote(cloudIp, password,
                `[ -e ${q(localPath)} ] && echo EXISTS || echo GONE`)
            : { stdout: 'GONE' };
        if (/GONE/.test(gone.stdout || '')) {
            out.removed.push(slug);
            continue;
        }

        // CLI 删了注册表但目录还在：只在路径确实是 <skills>/<slug> 时才兜底 rm
        const safePath = !!root && !!localPath
            && localPath.replace(/\/+$/, '')
                === `${String(root).replace(/\/+$/, '')}/skills/${slug}`;
        if (safePath) {
            await runRemote(cloudIp, password, `rm -rf ${q(localPath)}`);
            out.removed.push(slug);
        } else {
            out.failed.push({ slug, detail: `目录仍在：${localPath || '(未知)'}` });
            emit({ phase: 'cleanup-failed', slug,
                message: `同名独立技能 ${slug} 删除失败，请手动处理` });
        }
    }
    return out;
}

/**
 * 装/升级一个技能。
 * @param {boolean} [force] true 时先挪开目录再装，绕开 cs-cloud 的“已装即跳过”
 * @returns {Promise<{ok:boolean, phase?:string, error?:string, detail?:string}>}
 */
async function installOne(cloudIp, password, agent, slug, onProgress, force, type, hubProvider) {
    if (force) return forceReinstall(cloudIp, password, agent, slug, onProgress, type, hubProvider);
    const emit = (ev) => {
        if (typeof onProgress !== 'function') return;
        try { onProgress(ev); } catch (_) {}
    };
    // 插件优先 git：hub 资产接口对大插件会逐个下载并撞 429（实测
    // spec-developer 卡 181s、cloud-dfx-ops 148s），cs-cloud 又只会在
    // 命令超时后才轮到兜底，初始化白白多等 3 分钟。仓库地址本来就能从
    // hub 条目接口取到，直接 git clone 只要几秒；取不到仓库或装不上时
    // 才退回 hub 安装。
    let gitAttempt = null;
    const tryGit = async (first) => {
        if (gitAttempt) return gitAttempt;
        emit({ phase: 'install', slug, message: first
            ? `git clone 安装插件 ${slug}…`
            : `hub 安装未成功，改用 git clone 安装插件 ${slug}…` });
        gitAttempt = await gitInstallPlugin(cloudIp, password, slug, hubProvider);
        return gitAttempt;
    };
    if (type === 'plugin' && typeof hubProvider === 'function') {
        const fb = await tryGit(true);
        if (fb.ok) return fb;
        emit({ phase: 'install', slug,
            message: `git 安装未成功（${fb.detail || fb.error || '未知原因'}），改用 hub 安装 ${slug}…` });
    }
    // 先用绝对匹配拿编号；拿到就用编号装，拿不到说明 hub 里确实没有
    const resolved = await resolveSkillId(cloudIp, password, slug, type);
    if (resolved.ok === false) {
        // 搜索这一步就 429 了：不再重试，插件直接试 git clone
        if (type === 'plugin' && resolved.error === 'RATE_LIMITED') {
            const fb = await tryGit(false);
            if (fb.ok) return fb;
        }
        return { ok: false, phase: 'install', error: resolved.error, detail: resolved.detail };
    }
    if (!resolved.id) {
        const kind = type === 'plugin' ? '插件' : '技能';
        return { ok: false, phase: 'install', error: 'SKILL_NOT_FOUND',
            detail: `hub 里没有名为 ${slug} 的${kind}` };
    }
    const target = resolved.id;
    const cmd = `${CS_CLOUD_BIN} skillhub install ${q(target)} --agent ${q(agent)} --json`;
    // hub 逐条下载资产，大技能（references 下几百个文件）必触发 429 限流。
    // 429 是单连接配额，cs-cloud 又不续传，重试只会从头再撞一次；所以限流
    // 一次就放弃外层重试，插件直接走下面的 git clone 兜底。SSH 抖动才重试。
    const { retry, backoffMs } = retryOpts();
    let r = null;
    let lastTransient = null;
    for (let attempt = 0; attempt <= retry; attempt++) {
        try {
            r = await runRemote(cloudIp, password, cmd);
        } catch (e) {
            lastTransient = e.message;
            r = null;
        }
        if (r && r.code === 0) return { ok: true };

        const out = r ? (r.stderr || r.stdout || '') : String(lastTransient || '');
        // 两类瞬时错误都值得退避重试：
        //   429 —— hub 对同一连接的资产请求数有上限（实测第 65 个文件开始 429），
        //          换个连接（重新执行）能过，但 cs-cloud 每次都会从第一个资产重新下载，
        //          所以短退避只够消化偶发限流；插件这么大（>60 个文件）重试也过不去。
        //   SSH 抖动 —— sshd 的 MaxStartups 会在未认证连接过多时直接断开握手
        //              （kex_exchange_identification: read: Connection reset by peer），
        //              隔一两秒重连就好，不该判成"技能装不上"。
        // 超时不是“重连就好”：命令跑了 3 分钟没返回，重试只会再等 3 分钟。
        // 插件交给下面的 git 兜底，其他类型直接报失败。
        const transient = !r || (isSshTransient(out) && !isRateLimited(out));
        if (!transient || attempt === retry || isCommandTimeout(lastTransient)) break;
        emit({ phase: 'retry', slug, attempt,
            message: `SSH 连接被重置，第 ${attempt + 1} 次重试 ${slug}…` });
        await new Promise(done => setTimeout(done, backoffMs * (attempt + 1)));
    }

    if (!r) {
        const reason = String(lastTransient || '').slice(0, 1000);
        // 命令超时说明连接还在、是 CLI 自己卡住了（hub 资产接口不返回）。
        // 插件在进 hub 之前已经试过 git；没有 hubProvider 时才在这里补一次。
        if (type === 'plugin' && isCommandTimeout(reason)) {
            const fb = await tryGit(false);
            if (fb.ok) return fb;
            return { ok: false, phase: 'install', error: 'SSH_UNREACHABLE',
                detail: `${reason}\n[git 安装也失败] ${fb.detail || ''}`.slice(0, 1000) };
        }
        return { ok: false, phase: 'install', error: 'SSH_UNREACHABLE', detail: reason };
    }
    const detail = (r.stderr || r.stdout || `exit ${r.code}`).slice(0, 1000);
    // 插件撞 429 是死路：hub 按单连接限制资产请求（~64 个），cs-cloud 又不续传，
    // 重试只会从头再来。从 hub 条目接口取到 sourceRepoUrl 后，直接让 codex
    // 用 git clone 装（不经 hub 资产接口）。
    // CLI 无输出退出（常见于卡死后 ssh 超时返回 255）同理：重试只是再卡一遍。
    if (type === 'plugin' && (isRateLimited(detail) || isOpaqueCliFailure(r, detail))) {
        const fb = await tryGit(false);
        if (fb.ok) return fb;
        return { ok: false, phase: 'install',
            error: isRateLimited(detail) ? 'RATE_LIMITED' : 'INSTALL_FAILED',
            detail: `${detail}\n[git 安装也失败] ${fb.detail || ''}`.slice(0, 1000) };
    }
    return { ok: false, phase: 'install',
        error: isCliMissing(detail) ? 'CLI_NOT_FOUND'
             : isRateLimited(detail) ? 'RATE_LIMITED'
             : isSshTransient(detail) ? 'SSH_UNREACHABLE'
             : 'INSTALL_FAILED',
        detail };
}

/**
 * 用 codex 自己的 git 安装插件（插件安装的首选路径）。
 *
 * hub 资产接口对插件是逐个文件下载，大插件要几分钟且必撞 429；而仓库地址
 * 本来就能从 hub 条目接口按 slug 查到（sourceRepoUrl）。写一份本地
 * marketplace 描述后 codex 直接 git clone（183 个文件约 0.4 秒），完全不经过
 * hub 资产接口，也不依赖执行机上是否留下 install.json/state.json。
 * 条目没有记录仓库地址（上传包）时返回失败，由调用方退回 hub 安装。
 */
async function gitInstallPlugin(cloudIp, password, slug, hubProvider) {
    const safe = String(slug || '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!safe) return { ok: false, error: 'GIT_FALLBACK_FAILED', detail: 'slug 非法' };

    // 仓库地址从 hub 的条目接口取（sourceRepoUrl），不猜、也不读执行机上的
    // install.json/state.json —— 那是安装产物，限流或旧安装时经常缺。
    // 条目接口是公开读，登录态只是可选增强，取不到也照样能查。
    const hub = typeof hubProvider === 'function'
        ? await Promise.resolve().then(hubProvider).catch(() => null)
        : hubProvider;
    const opts = { type: 'plugin' };
    if (hub && hub.token) opts.token = hub.token;
    if (hub && hub.workspaceId) opts.workspaceId = hub.workspaceId;
    let meta = null;
    try {
        meta = await skillhub.findItem(safe, opts);
    } catch (e) {
        return { ok: false, error: 'GIT_FALLBACK_FAILED',
            detail: `查询 hub 条目失败: ${e.message}` };
    }
    if (!meta || !meta.sourceRepoUrl) {
        return { ok: false, error: 'GIT_FALLBACK_FAILED',
            detail: `hub 条目 ${safe} 没有 sourceRepoUrl（来源不是 git 仓库）` };
    }
    const sourceRepoUrl = meta.sourceRepoUrl;
    const ref = meta.sourceRepoRef || 'main';
    // 按分支取当前 HEAD，避免 hub 条目里的 sha 比分支落后
    let head = '';
    try {
        // GIT_TERMINAL_PROMPT=0：仓库要鉴权时立刻失败，不能让 git 等输入
        // 卡到 SSH 命令超时（那和 hub 安装一样慢）。
        const lr = await runRemote(cloudIp, password,
            `GIT_TERMINAL_PROMPT=0 git ls-remote ${q(sourceRepoUrl)} ${q(`refs/heads/${ref}`)} 2>/dev/null | head -1 | cut -f1`);
        if (lr.code === 0) head = String(lr.stdout || '').trim();
    } catch (_) {}
    const sha = /^[0-9a-f]{7,40}$/.test(head) ? head : (meta.gitSha || '');

    const market = `costrict-hub-${safe}`;
    const mpDir = `"${HUB_DIR}/codex-plugin-marketplaces/${safe}"`;
    const desc = {
        name: market,
        plugins: [{
            name: safe,
            source: {
                source: 'url',
                url: sourceRepoUrl,
                ref,
                sha: sha || undefined,
            },
        }],
    };
    const b64 = Buffer.from(JSON.stringify(desc, null, 2)).toString('base64');
    try {
        const w = await runRemote(cloudIp, password,
            `mkdir -p ${mpDir}/.claude-plugin && echo '${b64}' | base64 -d > ${mpDir}/.claude-plugin/marketplace.json`);
        if (w.code !== 0) {
            return { ok: false, error: 'GIT_FALLBACK_FAILED', detail: String(w.stderr || '').slice(0, 500) };
        }
        // 已注册过的 marketplace 再 add 会报错，忽略；以 plugin add 的结果为准
        await runRemote(cloudIp, password, `${CODEX_BIN} plugin marketplace add ${mpDir} >/dev/null 2>&1 || true`);
        const add = await runRemote(cloudIp, password,
            `GIT_TERMINAL_PROMPT=0 ${CODEX_BIN} plugin add ${q(safe)}@${q(market)} 2>&1`);
        if (add.code !== 0) {
            return { ok: false, error: 'GIT_FALLBACK_FAILED',
                detail: String(add.stderr || add.stdout || '').slice(0, 800) };
        }
        const info = await codexPluginState(cloudIp, password);
        const rec = info && info.get(safe);
        if (!rec || !rec.installed) {
            return { ok: false, error: 'GIT_FALLBACK_FAILED', detail: 'codex 没有报告该插件已安装' };
        }
        // 版本号自己拼，不再回写 cs-cloud 的 state.json：那台机器可能根本
        // 没走 cs-cloud 安装，往它的注册表里写版本会让状态看起来像 cs-cloud
        // 装的。版本只放本地标记文件，平台复验时以 codex 状态 + 标记为准。
        const base = meta.version ? String(meta.version).split('+')[0] : '';
        const version = base && sha ? `${base}+${sha.slice(0, 7)}`
            : (sha ? `git+${sha.slice(0, 7)}` : 'git');
        // 留个版本标记供后续 readInstalled 识别，避免每次同步都误判成
        // 未安装/旧版本
        try {
            const metaB64 = Buffer.from(JSON.stringify({
                slug: safe, version, repo: sourceRepoUrl, ref,
                gitSha: sha || null, installedAt: new Date().toISOString(),
            })).toString('base64');
            await runRemote(cloudIp, password,
                `echo '${metaB64}' | base64 -d > ${mpDir}/.ops-install-meta.json`);
        } catch (_) { /* 标记写失败不影响安装结果 */ }
        return { ok: true, via: 'git', version };
    } catch (e) {
        return { ok: false, error: 'GIT_FALLBACK_FAILED', detail: e.message };
    }
}


/** hub 限流（429）——可重试，与技能资产数量正相关 */
function isRateLimited(text) {
    return /429|Too Many Requests/i.test(String(text || ''));
}

/**
 * CLI 挂了但什么都没说：退出码 255（ssh 层报错）或只有 "exit N"。
 * cs-cloud 卡在 hub 资产接口时就是这种表现，重试 N 次也一样。
 */
function isOpaqueCliFailure(r, detail) {
    if (!r) return false;
    const d = String(detail || '').trim();
    return r.code === 255 || !d || /^exit \d+$/i.test(d);
}

function isCommandTimeout(text) {
    return /命令执行超时|timed? ?out/i.test(String(text || ''));
}

/**
 * 把 skills 同步到执行机，使本机版本对齐 hub 上的最新版本。
 *
 * @param {object} p
 * @param {string} p.cloudIp     执行机地址
 * @param {string} p.password    SSH 密码
 * @param {string} p.agent       技能装给哪个 agent（工作区名，如 dfx_env_ops）
 * @param {string[]} p.slugs     要同步的技能 slug
 * @param {object} [p.expected]  期望版本 { slug: version }；不传则只比对"是否已装"
 * @param {boolean} [p.force]    true 时即使版本一致也重装（用于"修复"/强制刷新）
 *
 * @returns {Promise<{
 *   ok: boolean,
 *   agent: string,
 *   before?: object, after?: object,
 *   changed: string[],
 *   skipped: string[],
 *   installed: string[],
 *   reason?: string,
 *   phase?: string, error?: string, detail?: string
 * }>}
 */
async function syncSkills(p) {
    const agent = p.agent || defaultAgent();
    // items 是带 type 的完整条目；slugs 是旧接口，按技能处理。
    const items = [];
    const seen = new Set();
    for (const raw of (p.items || p.slugs || [])) {
        const it = typeof raw === 'string' ? { slug: raw } : (raw || {});
        const slug = String(it.slug || it.name || '').trim();
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        items.push({ slug, type: it.type === 'plugin' ? 'plugin' : 'skill' });
    }
    const slugs = items.map(i => i.slug);
    const result = { ok: false, agent, changed: [], skipped: [], installed: [] };
    // 进度回调：同步一个技能要几十秒（大技能几百个资产 + 429 退避），
    // 不给进度的话页面只能干等。回调失败不能影响同步本身。
    const emit = (ev) => {
        if (typeof p.onProgress !== 'function') return;
        try { p.onProgress(ev); } catch (_) {}
    };
    if (!slugs.length) return Object.assign(result, { ok: true, reason: 'NO_SKILLS' });

    emit({ phase: 'status', message: '读取执行机上已装版本…' });
    const before = await readInstalled(p.cloudIp, p.password, agent, items);
    if (!before.ok) return Object.assign(result, before);
    result.dir = before.dir;
    result.before = before.versions;
    // status 说有、磁盘上没有的：只是"需要重装"的内部信号。
    // 不要直接当成"修复了 N 个"往上报 —— 装完复验通过才算真的修好，
    // 否则每次点更新都会显示"修复"，哪怕文件一直都在。
    const staleBefore = new Set(before.stale || []);
    result.repaired = [];

    // 决定哪些需要装：版本与期望不一致 / 未安装 / force
    const need = [];
    for (const slug of slugs) {
        const cur = before.versions[slug];
        const want = p.expected ? p.expected[slug] : null;
        const upToDate = isUpToDate(cur, want);
        if (p.force || !upToDate) need.push(slug);
        else result.skipped.push(slug);
    }

    result.need = need.slice();
    result.total = need.length;
    if (!need.length) {
        emit({ phase: 'install', done: 0, total: 0, message: '全部已是最新，无需安装' });
    }

    // 各技能**互不影响**：一个失败不能中断后面的。
    // 之前是遇到第一个失败就 return，于是"技能组里排在最前的大技能撞 429"
    // 会连带后面几个明明能装的也一个都装不上——表现就是"永远只差那 N 个"。
    result.failures = [];
    for (let i = 0; i < need.length; i++) {
        const slug = need[i];
        emit({
            phase: 'install', slug, index: i + 1, done: i, total: need.length,
            message: `安装 ${slug}（${i + 1}/${need.length}）`,
        });
        // force 时只对「本来就装着」的技能做先挪后装；全新安装没目录可挪，
        // 直接走普通 install 即可（它也认不出这是新装，没区别但少一次 mv）。
        const item = items.find(x => x.slug === slug) || { slug, type: 'skill' };
        const isInstalled = !!before.versions[slug];
        let r;
        try {
            r = await installOne(p.cloudIp, p.password, agent, slug, emit,
                p.force && isInstalled, item.type, p.hubProvider);
        } catch (e) {
            r = { ok: false, phase: 'install', error: 'EXCEPTION', detail: String((e && e.message) || e) };
        }
        if (!r.ok) {
            result.failures.push({
                slug, error: r.error, phase: r.phase, detail: r.detail,
            });
            emit({ phase: 'failed', slug, done: i, total: need.length,
                message: `${slug} 安装失败（${r.error || '未知错误'}），继续下一个` });
            continue;
        }
        result.installed.push(slug);
        emit({ phase: 'installed', slug, done: i + 1, total: need.length,
            message: `已安装 ${slug}（${i + 1}/${need.length}）` });
    }

    if (result.installed.length) {
        emit({ phase: 'verify', message: '复验磁盘上的文件…' });
        // 只复验真的装过的；失败的那些不参与，避免把"没装成"混进"装了但没落盘"
        const done = result.installed;
        const after = await readInstalled(p.cloudIp, p.password, agent,
            items.filter(it => done.includes(it.slug)));
        if (after.ok) result.after = after.versions;
        // 装了却仍不在磁盘上 —— CLI 报成功但文件没落下来，算失败
        const missingAfter = done.filter(s => !(result.after && result.after[s]));
        if (missingAfter.length) {
            for (const slug of missingAfter) {
                const it = items.find(x => x.slug === slug) || {};
                result.failures.push({
                    slug, error: 'INSTALL_FAILED', phase: 'verify',
                    detail: it.type === 'plugin'
                        ? 'CLI 报安装成功，但执行机上找不到该插件的安装目录'
                        : `CLI 报安装成功，但 SKILL.md 不在 ${before.dir}/skills 下`,
                });
            }
            result.installed = done.filter(s => !missingAfter.includes(s));
        }
        // 只有"同步前磁盘上确实没有、同步后有了"才算修复；
        // 文件一直在的情况（比如 SSH 抖动导致上次误判）不算。
        result.repaired = result.installed.filter(s => staleBefore.has(s) && result.after && result.after[s]);
        result.changed = result.installed.filter(s => {
            const b = before.versions[s];
            const a = result.after ? result.after[s] : null;
            if (!a) return false;
            return !b || String(b.version) !== String(a.version);
        });
        // 装了但版本没变（force 重装同一版本）的，记进 `reinstalled` 而不是 `skipped`。
        // 以前这里 push 进 skipped，导致同一个技能同时出现在 installed 和
        // skipped ——"装了 1 个、跳过 1 个"两条都报，自相矛盾，页面也数不对。
        // skipped 的语义是"本次没动它"；重装过就不是没动。
        result.reinstalled = result.installed.filter(s => !result.changed.includes(s));
    }

    // 插件和独立安装的技能同名时，codex 可能加载到旧的那份。插件存在
    // （本来就在或本次装好）就检查一轮，把 origin=direct 的同名技能删掉。
    result.duplicatesRemoved = [];
    result.cleanupFailures = [];
    for (const it of items.filter(x => x.type === 'plugin')) {
        const present = !!before.versions[it.slug] || result.installed.includes(it.slug);
        if (!present) continue;
        try {
            const c = await removeDuplicateStandaloneSkills(
                p.cloudIp, p.password, agent, it.slug, emit);
            for (const slug of c.removed) {
                result.duplicatesRemoved.push({ slug, plugin: it.slug });
                emit({ phase: 'cleanup', slug,
                    message: `已删除同名独立技能 ${slug}（插件 ${it.slug} 已提供）` });
            }
            for (const f of c.failed) result.cleanupFailures.push({ ...f, plugin: it.slug });
        } catch (e) {
            result.cleanupFailures.push({ plugin: it.slug, detail: e.message });
        }
    }

    // 有失败就是部分成功：ok=false，但 installed 里的确实装上了，
    // 页面两者都要显示，别让用户以为一个都没成。
    if (result.failures.length) {
        const first = result.failures[0];
        return Object.assign(result, {
            ok: false, phase: first.phase, error: first.error, detail: first.detail,
            message: `成功 ${result.installed.length} 个，失败 ${result.failures.length} 个`,
        });
    }

    result.ok = true;
    return result;
}

/**
 * 只比对、不安装：返回每项的本机版本 / 期望版本 / 是否需要更新。
 * 供页面展示"当前状态"。
 */
/**
 * 版本是否算最新。
 *
 * 严格相等是常规口径；但 git 兜底装的是分支当前 HEAD，hub 条目里的
 * `version` 带的是 hub 上次解析的 sha，可能落后于 HEAD。同一主版本下
 * （`2.0.0+<sha>` 的 `2.0.0` 相同）不把 `+sha` 当成"需更新"，否则每次
 * 同步都会重装一遍，页面永远提示"需要更新"。
 */
function baseVersion(v) {
    return String(v == null ? '' : v).split('+')[0];
}

function cmpBase(a, b) {
    const pa = baseVersion(a).split('.').map(n => parseInt(n, 10) || 0);
    const pb = baseVersion(b).split('.').map(n => parseInt(n, 10) || 0);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pa[i] || 0) - (pb[i] || 0);
        if (d) return d > 0 ? 1 : -1;
    }
    return 0;
}

function isUpToDate(cur, want) {
    if (!cur) return false;
    if (!want) return true;
    if (String(cur.version) === String(want)) return true;
    // git 装的是分支 HEAD：同一主版本（或本地更新）就算最新。
    // 主版本落后才需要更新，避免 HEAD 与 hub 记录的 sha 不一致导致
    // 页面永远显示"需要更新"、每次同步都重装。
    return cur.source === 'codex'
        && Boolean(baseVersion(cur.version))
        && cmpBase(cur.version, want) >= 0;
}

async function diffSkills(cloudIp, password, agent, slugs, expected) {
    const r = await readInstalled(cloudIp, password, agent);
    if (!r.ok) return r;
    return {
        ok: true,
        agent,
        items: (slugs || []).map(slug => {
            const cur = r.versions[slug] || null;
            const want = expected ? expected[slug] : null;
            return {
                slug,
                local_version: cur ? cur.version : null,
                expected_version: want || null,
                installed: !!cur,
                up_to_date: isUpToDate(cur, want),
            };
        }),
    };
}

/** 去掉 CLI 输出里的 ANSI 颜色码（cs-cloud version 带终端着色）。 */
function stripAnsi(s) {
    return String(s || '').replace(/\x1b\[[0-9;]*m/g, '');
}

/** 从 `cs-cloud version` 的文本里取版本号（"version: 1.2.87"）。 */
function parseCsCloudVersion(text) {
    const m = /version:\s*([0-9][^\s]*)/i.exec(stripAnsi(text));
    return m ? m[1] : null;
}

/** 从 `codex --version` 的文本里取版本号（"codex-cli 0.153.4"）。 */
function parseCodexVersion(text) {
    const m = /codex(?:-cli)?\s+v?([0-9][0-9.\w-]*)/i.exec(stripAnsi(text));
    return m ? m[1] : null;
}

/**
 * 执行机探测命令的 PATH 前置。
 *
 * 实现已统一到 `ssh.remotePathPrefix()`：PATH 只在一个地方维护，否则
 * "体检/安装/技能同步"会各有一套口径，同一台机器给出不同结论
 * （198.51.100.130 就出现过体检说没装 csc、安装却能装上）。
 * 这里保留函数名，避免调用方改动；语义与 ssh 层完全一致。
 */
function remotePathPrefix() {
    return ssh.remotePathPrefix();
}

/**
 * 定位一个可执行文件：先走交互 shell 的 PATH，再回落到 CoStrict 安装目录。
 *
 * 为什么用 `type -P` 而不是 `command -v`：
 *   `command -v` 会把 alias / 函数也吐出来（实测 198.51.100.32 上 `csc` 就是一条
 *   alias），拿去当路径执行会失败。`type -P` 只返回 PATH 里的真实可执行文件。
 *
 * 为什么先 `type -P <名字>` 而不是直接给路径：
 *   `command -v` / `type -P` 收到带斜杠的路径时只检查那一个文件、不走 PATH。
 *   198.51.100.34 的 codex 在 /config/.local/nodejs/bin（PATH 里），
 *   198.51.100.32 的在 ~/.costrict/bin（PATH 外）——按名字查 + 家目录兜底两头都覆盖。
 */
function resolveBinCmd(name) {
    // 候选安装落点：$HOME 优先保持一致，再补 COSTRICT_HOME 与 /config。
    // root@ 登录时 HOME=/root，但机器上 CoStrict 可能装在 /config（HOME=/config 那套），
    // 只认 ~/.costrict/bin 会把「装好且正在跑」误判成「没装」（10.103.93.186 实测）。
    const dirs = '"$HOME/.costrict/bin" "${COSTRICT_HOME:-/nonexistent}/.costrict/bin" "/config/.costrict/bin"';
    return `p=$(type -P ${name} 2>/dev/null || true); `
        + `if [ -z "$p" ]; then for d in ${dirs}; do if [ -x "$d/${name}" ]; then p="$d/${name}"; break; fi; done; fi; `
        + `echo "__PATH_${name}=${'${p:-MISS}'}"`;
}

/**
 * 探测执行机上的工具链：codex 与 cs-cloud 是否存在、版本多少。
 *
 * 初始化工作区时用它做前置检查——工作区最终跑的是 codex 会话，
 * codex 不存在的话初始化成功也没有意义。
 *
 * **判定口径：运维人员手工 SSH 登录后能用，就算装好了。**
 * 所以探测放在 `bash -i` 里跑，跟人登录拿到同一份 PATH；而平台发的
 * 非交互 SSH 默认不读 ~/.bashrc，装好了也会报"没装"（198.51.100.32 实测）。
 *
 * `bash -i` 的副作用要收掉：.bashrc 可能打印横幅、交互 shell 会抱怨
 * 没有 job control，这些噪声走 stderr 丢弃；结果用 `__PATH_<名字>=` 哨兵行
 * 输出，解析时只认哨兵行，横幅混进来也不影响判断。
 */
const TOOL_NAMES = ['codex', 'cs-cloud'];

/** 各工具取版本用的参数（写死在常量里，不来自外部输入）。 */
const VERSION_ARGS = { codex: '--version', 'cs-cloud': 'version', csc: '--version' };

/**
 * 枚举执行机上**所有** codex 落点及其版本，用于发现「多份 codex 版本不一致」。
 *
 * 一台机器上可能同时存在多份（各自独立文件，不是硬链）：
 *   $CS_ROOT/bin/codex            —— 平台升级会写这份
 *   $CS_HOME/codex/bin/codex      —— .bashrc 里常把它的目录置顶，登录 shell 优先用这份
 *   /usr/local/bin/codex          —— 指向上面某一份的软链
 *   $HOME/.codex/packages/...     —— cs-bridge 自己管理的 app-server 版本，daemon 实际跑这份
 * 平台升级只更新第一份，其余不会动，于是「体检显示已升级、daemon 仍在旧版本」。
 * 这里只读探测，不修任何东西；不一致由体检页面报警。
 */
async function probeCodexCandidates(cloudIp, password) {
    const body = [
        'cx() {',
        '  p="$1"',
        '  [ -n "$p" ] && [ -x "$p" ] || return 0',
        '  v=$(\"$p\" --version 2>/dev/null | grep -oE \'[0-9]+\\.[0-9]+\\.[0-9]+\' | head -1)',
        '  echo "__CX__${p}|${v:-unknown}"',
        '}',
        'cx "$ROOT/bin/codex"',
        'cx "$CHOME/codex/bin/codex"',
        'cx "$HOME/codex/bin/codex"',
        'cx "/usr/local/bin/codex"',
        'for f in "$ROOT"/.codex/packages/app-server-daemon/releases/*/bin/codex; do cx "$f"; done',
        'for f in "$CHOME"/.codex/packages/app-server-daemon/releases/*/bin/codex; do cx "$f"; done',
        'for f in "$HOME"/.codex/packages/app-server-daemon/releases/*/bin/codex; do cx "$f"; done',
    ].join('\n');
    // ROOT/CHOME 先算出来（找不到 cs-cloud 时会为空，下面用 if 跳过对应目录）
    const prelude = 'export ROOT="' + CS_ROOT + '"; export CHOME="' + CS_HOME + '"; ';
    const cmd = prelude + HOME_ALIGN + `bash -lc ${q(body)} 2>/dev/null`;
    const r = await runRemote(cloudIp, password, cmd);
    const text = stripAnsi(r.stdout);
    const seen = new Set();
    const list = [];
    for (const raw of text.split('\n')) {
        const m = /^__CX__(.+)\|(.+)$/.exec(raw.trim());
        if (!m) continue;
        const path = m[1].trim();
        if (!path || seen.has(path)) continue;
        seen.add(path);
        list.push({ path, version: m[2].trim() === 'unknown' ? null : m[2].trim() });
    }
    return list;
}
/**
 * 在交互 shell 里定位若干可执行文件，返回 `{ 名字: 绝对路径 }`（找不到的不出现）。
 *
 * 供体检页等"只想知道位置"的调用方使用，与 probeTools 同一套判定口径。
 */
async function locateBins(cloudIp, password, names) {
    const found = await probeOnce(cloudIp, password, names);
    const out = {};
    for (const [name, f] of Object.entries(found)) {
        if (f && f.path) out[name] = f.path;
    }
    return out;
}

/**
 * 一次 SSH 同时取回「路径 + 版本」，返回 `{ 名字: { path, versionRaw } }`。
 *
 * 合并成一次往返：198.51.100.32 的 .bashrc 很重，`bash -i` 单次要 1.8~2.5s，
 * 分三次发就是七八秒；同一次 shell 里把版本也取完，只花一次交互启动的代价。
 */
async function probeOnce(cloudIp, password, names) {
    // PATH 不需要在这里拼：runRemote 走 execCommand 的统一注入，
    // 前缀会加在最外层，`bash -i -c` 在其之上叠加（内层只追加、不清空）。
    const body = names.map(name => {
        const argLine = VERSION_ARGS[name]
            ? `if [ -n "$p" ]; then echo "__VER_${name}__"; "$p" ${VERSION_ARGS[name]} 2>&1 || true; fi`
            : '';
        return [resolveBinCmd(name), argLine].filter(Boolean).join('\n');
    }).join('\n');

    const cmd = `bash -i -c ${q(body)} 2>/dev/null`;
    const r = await runRemote(cloudIp, password, cmd);
    const text = stripAnsi(r.stdout);

    const found = {};
    let current = null;   // 当前处于哪个工具的版本输出段
    for (const raw of text.split('\n')) {
        const line = raw.trim();
        const pm = /^__PATH_([\w.-]+)=(.*)$/.exec(line);
        if (pm) {
            found[pm[1]] = { path: pm[2] === 'MISS' ? null : pm[2], versionRaw: '' };
            current = null;
            continue;
        }
        const vm = /^__VER_([\w.-]+)__$/.exec(line);
        if (vm) { current = vm[1]; continue; }
        if (current && found[current]) found[current].versionRaw += line + '\n';
    }
    return found;
}

async function probeTools(cloudIp, password) {
    const mk = () => ({ installed: false, version: null, path: null });
    const out = { ok: false, codex: mk(), cs_cloud: mk() };
    if (!cloudIp || !password) return out;

    let found;
    try {
        found = await probeOnce(cloudIp, password, TOOL_NAMES);
    } catch (e) {
        return out;
    }

    const pick = (name, parser) => {
        const f = found[name] || {};
        const version = parser(f.versionRaw || '');
        return { path: f.path || null, version, installed: !!(f.path && version) };
    };

    out.codex = pick('codex', parseCodexVersion);
    out.cs_cloud = pick('cs-cloud', parseCsCloudVersion);
    // ok 以 codex 为准：没有 codex 就不能算这台机器可用
    out.ok = out.codex.installed;
    return out;
}

module.exports = {
    syncSkills, diffSkills, readInstalled, installOne, resolveSkillId, parseStatus, defaultAgent,
    isUpToDate, gitInstallPlugin,
    pluginSkillSlugs, removeDuplicateStandaloneSkills,
    parseLocalState,
    isSshTransient, isRateLimited,
    probeTools, locateBins, probeCodexCandidates, remotePathPrefix,
    parseCsCloudVersion, parseCodexVersion,
    // 供 skill_debug 复用，避免调试链路另写一套 SSH 调用
    runRemote, sshOpts, q,
};
