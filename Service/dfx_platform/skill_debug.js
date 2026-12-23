'use strict';

/**
 * 技能调试模式：把执行机上的技能切到某个 git 分支，验证完再换回正式版。
 *
 * 现有的「技能部署」只能走 cs-cloud skillhub install，装的是云端已发布版本，
 * 没有分支概念（已确认 install 没有 --version / --branch）。技能作者改完一个
 * 分支想上真机验证，只能等发布或手工 SSH。
 *
 * 这里的做法是自己直连 GitLab 拉：
 *   仓库地址不按 group 拼，一律取 hub 条目的 sourceRepoUrl（resolveRepo）。
 *   技能和插件都可能在不同 group，有的条目只有上传包、没有 git 仓库。
 *   拉下来后删掉 .git、删掉 skillhub 的清单文件、写一个 .debug-branch.json 标记。
 *
 * 为什么要删 item.json / .bundle.json：skillhub 靠它们认定"这个目录是已装的
 * xx 版本"。留着的话，页面上那个技能会继续显示正式版本号，看不出已经被换成
 * 分支代码了——调试版本必须能一眼认出来。
 *
 * 为什么不走 skill_sync 的正式链路：调试是旁路。正式同步一旦混进调试逻辑，
 * 出问题时分不清是发布流程还是调试流程的锅。
 */

const skillSync = require('./skill_sync');
const skillhub = require('./skillhub_client');
const log = require('../utils/logger').createLogger('skill_debug');

const { runRemote, q } = skillSync;

/**
 * 调试链路的只读探测：sshd 在并发握手时可能直接 reset（MaxStartups），
 * 一次瞬断不代表执行机不可达。只对只读命令重试一次，写操作不自动重放。
 */
async function runRemoteRead(cloudIp, password, cmd) {
    const r = await runRemote(cloudIp, password, cmd);
    if (r && r.code === 0) return r;
    const out = `${(r && r.stdout) || ''}\n${(r && r.stderr) || ''}`;
    if (!skillSync.isSshTransient(out)) return r;
    log.warn(`[skill_debug] SSH 瞬断，重试只读探测: ${out.trim().split('\n')[0].slice(0, 160)}`);
    await new Promise(resolve => setTimeout(resolve, 600));
    return runRemote(cloudIp, password, cmd);
}

// 仓库地址一律以 hub 条目为准（sourceRepoUrl），不再按 group 拼。技能和插件
// 都可能挂在不同的 GitLab group，甚至有的是上传包、根本没有 git 仓库。
const REPO_CACHE = new Map();
const REPO_TTL_MS = 10 * 60 * 1000;

/**
 * 条目对应的 git 仓库地址。
 * 返回 { url } 或 { error, message }（没有仓库地址时明确说原因，不瞎猜）。
 */
async function resolveRepo(slug, type, hubProvider) {
    if (typeof hubProvider !== 'function') {
        return { error: 'HUB_UNAVAILABLE', message: '未配置 hub 访问，无法获取仓库地址' };
    }
    const hit = REPO_CACHE.get(slug);
    if (hit && Date.now() - hit.at < REPO_TTL_MS) return hit.value;
    try {
        const ctx = await hubProvider();
        if (!ctx || ctx.error) {
            // hubContext 用 error 字段描述具体原因（没有运行时/没有凭据/凭据失效），
            // 直接透传，别盖成一句“登录态不可用”。
            return { error: 'HUB_UNAVAILABLE', message: (ctx && (ctx.error || ctx.message)) || 'hub 登录态不可用' };
        }
        const meta = await skillhub.findItem(slug, {
            token: ctx.token, workspaceId: ctx.workspaceId, type,
        });
        if (!meta) return { error: 'ITEM_NOT_FOUND', message: 'hub 条目不存在' };
        if (!meta.sourceRepoUrl) {
            return { error: 'NO_SOURCE_REPO', message: 'hub 条目没有记录仓库地址（可能是上传包）' };
        }
        const value = { url: meta.sourceRepoUrl };
        REPO_CACHE.set(slug, { value, at: Date.now() });
        return value;
    } catch (e) {
        const msg = String(e.message || '');
        if (/401|403/.test(msg)) {
            return { error: 'HUB_UNAUTH', message: 'hub 登录态已失效，请重新登录后再试' };
        }
        return { error: 'HUB_ERROR', message: `查询 hub 失败：${msg}` };
    }
}

// 分支名会拼进 shell 命令，这是唯一的外部输入。两层防护：
// 先用这个白名单挡掉一切可疑字符，再用 q() 做 shell 引用。
// 合法分支：main、79579/scc、feature/xxx-1、release/2026.11
const BRANCH_RE = /^[A-Za-z0-9._\/-]{1,200}$/;

// 调试标记文件名。放在技能目录里，页面据此判断哪些技能正跑分支代码。
const MARKER = '.debug-branch.json';

// 这些是 skillhub 的清单文件，调试安装时必须删掉，否则会被当成正式版
const HUB_MANIFESTS = ['item.json', '.bundle.json'];

function isValidBranch(branch) {
    const b = String(branch || '').trim();
    return BRANCH_RE.test(b) && !b.includes('..') && !b.startsWith('-') && !b.startsWith('/');
}

/**
 * 解析技能根目录。
 * skillhub 报的是 capabilityDirectory，技能落在 <dir>/skills/<slug>。
 * 拿不到就退回到 codex 的约定路径，不让调试因为一个 status 调用失败就整个不可用。
 */
async function resolveSkillsDir(cloudIp, password) {
    const r = await runRemoteRead(cloudIp, password,
        'cs-cloud skillhub status --json 2>/dev/null | head -c 20000');
    if (r.code === 0) {
        try {
            const doc = JSON.parse(r.stdout);
            const dir = doc.capabilityDirectory || doc.capability_directory
                || (doc.data && (doc.data.capabilityDirectory || doc.data.capability_directory));
            if (dir) return { dir: `${dir}/skills`, source: 'status' };
        } catch (_) { /* 解析失败走兜底 */ }
    }
    return { dir: '~/.codex/skills', source: 'fallback' };
}

/**
 * dir 可能带 ~（兜底路径）。它会被拼进 shell 赋值，而单引号里的 ~ 不展开，
 * 所以把 "~" 换成 "$HOME"、后面的相对部分继续用单引号，既展开又不会被解释。
 */
function shPath(p) {
    const s = String(p);
    if (s === '~') return '"$HOME"';
    if (s.startsWith('~/')) return `"$HOME"${q(s.slice(1))}`;
    return q(s);
}

/** 条目统一成 {slug,type}；字符串按技能处理。 */
function normalizeItems(list) {
    const out = [];
    const seen = new Set();
    for (const raw of (list || [])) {
        const it = typeof raw === 'string' ? { slug: raw } : (raw || {});
        const slug = String(it.slug || it.name || '').trim();
        if (!slug || seen.has(slug)) continue;
        seen.add(slug);
        out.push({ slug, type: it.type === 'plugin' ? 'plugin' : 'skill' });
    }
    return out;
}

/**
 * 算出每个条目在执行机上的实际目录。
 *
 * 技能固定是 `<capabilityDirectory>/skills/<slug>`；插件由 skillhub 自己
 * 决定装在哪（codex 走 marketplace/plugin add），平台**不猜**，只认
 * `status --json` 里的 localPath。还没装过正式版的插件没有目录可用，
 * 调试时直接报错让用户先装正式版，避免往错误位置写文件。
 */
async function resolveDebugTargets(cloudIp, password, items, agent) {
    const skillsDir = (await resolveSkillsDir(cloudIp, password)).dir;
    const list = normalizeItems(items);
    const pluginSlugs = list.filter(it => it.type === 'plugin').map(it => it.slug);
    let status = {};
    if (pluginSlugs.length) {
        const r = await runRemoteRead(cloudIp, password,
            `cs-cloud skillhub status --agent ${q(agent || 'codex')} --json 2>/dev/null | head -c 20000`);
        if (r.code === 0) {
            try { status = skillSync.parseStatus(r.stdout); } catch (_) { status = {}; }
        }
    }
    const targets = await Promise.all(list.map(async it => {
        if (it.type === 'plugin') {
            const info = status[it.slug] || {};
            let dir = absPath(info.installedPath) || absPath(info.localPath);
            // hub 没登记（本地 marketplace 装的、或 git 兜底装的）时问 codex 自己，
            // 否则拉取会被误判成“还没安装正式版”。
            if (!dir) dir = await resolvePluginDirFromCodex(cloudIp, password, it.slug);
            return { slug: it.slug, type: 'plugin', dir };
        }
        return { slug: it.slug, type: 'skill', dir: `${skillsDir}/${it.slug}` };
    }));
    return { targets, skillsDir };
}

function absPath(p) {
    return typeof p === 'string' && p.startsWith('/') ? p : null;
}

/**
 * 从 codex 自己的安装记录里找插件的落盘目录。
 * 优先 ~/.codex/plugins/cache/<marketplace>/<slug>/<version>（codex 实际加载的副本），
 * 没有再退回本地 marketplace 的 source.path。
 */
async function resolvePluginDirFromCodex(cloudIp, password, slug) {
    if (!/^[a-zA-Z0-9._-]+$/.test(slug)) return null;
    const r = await runRemoteRead(cloudIp, password,
        '$HOME/.costrict/bin/codex plugin list --json 2>/dev/null; true');
    const s = String(r.stdout || '');
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    let doc;
    try { doc = JSON.parse(s.slice(start, end + 1)); } catch (_) { return null; }
    const entries = (doc.installed || []).filter(p =>
        (p.name || String(p.pluginId || '').split('@')[0]) === slug && p.installed !== false);
    if (!entries.length) {
        // codex 的注册可能被执行机重新登录时的 config.toml 重写清掉了，
        // 但缓存目录还在；拉取仍然可以往这个目录里覆盖。
        const d = await runRemoteRead(cloudIp, password,
            `ls -d "$HOME/.codex/plugins/cache/costrict-hub-${slug}/${slug}"/* 2>/dev/null | sort -V | tail -1`);
        return absPath((d.stdout || '').trim());
    }
    const pick = entries.find(p => p.marketplaceName === `costrict-hub-${slug}`) || entries[0];
    const mp = pick.marketplaceName;
    if (mp && /^[a-zA-Z0-9._-]+$/.test(mp)) {
        const d = await runRemoteRead(cloudIp, password,
            `ls -d "$HOME/.codex/plugins/cache/${mp}/${slug}"/* 2>/dev/null | sort -V | tail -1`);
        const dir = absPath((d.stdout || '').trim());
        if (dir) return dir;
    }
    if (pick.source && pick.source.source === 'local') return absPath(pick.source.path);
    return null;
}

/**
 * 查一批条目在某个分支下是否存在，供页面"检查"用。
 *
 * 一次 SSH 里 for 循环跑完，不是每个技能开一次连接——十几个技能逐个连
 * 光握手就要十几秒。每条输出 "slug<TAB>ok|missing<TAB>commit"。
 */
async function listBranchSkills(p) {
    const { cloudIp, password, branch } = p;
    if (!isValidBranch(branch)) {
        return { ok: false, error: 'INVALID_BRANCH', detail: '分支名不合法（只允许字母数字 . _ / -）' };
    }
    const list = normalizeItems(p.items || p.slugs);
    if (!list.length) return { ok: true, results: [] };

    const b = q(String(branch).trim());
    const repos = await Promise.all(list.map(it => resolveRepo(it.slug, it.type, p.hubProvider)));
    const checkable = [];
    list.forEach((it, i) => { if (repos[i].url) checkable.push({ it, url: repos[i].url }); });

    const found = {};
    let r = { code: 0, stdout: '', stderr: '' };
    if (checkable.length) {
        const lines = checkable.map(({ it, url }) =>
            // 输出固定三段，JS 侧按 \t 切，避免依赖中文/分隔符
            `printf '%s\\t' ${q(it.slug)}; ` +
            `out=$(GIT_TERMINAL_PROMPT=0 git ls-remote --heads ${q(url)} ${b} 2>/dev/null); ` +
            `if [ -n "$out" ]; then printf 'ok\\t%s\\n' "$(echo "$out" | cut -f1 | cut -c1-8)"; ` +
            `else printf 'missing\\t\\n'; fi`).join('; ');
        r = await runRemoteRead(cloudIp, password, lines);
        for (const raw of (r.stdout || '').split('\n')) {
            const line = raw.trim();
            if (!line) continue;
            const [slug, state, commit] = line.split('\t');
            if (!slug) continue;
            found[slug] = {
                exists: state === 'ok',
                commit: (commit || '').trim() || null,
            };
        }
    }
    const results = list.map((it, i) => {
        const rp = repos[i];
        if (!rp.url) {
            return {
                slug: it.slug, type: it.type, exists: null, commit: null,
                reason: rp.message || '无法获取仓库地址',
            };
        }
        return Object.assign(
            { slug: it.slug, type: it.type }, found[it.slug] || { exists: false, commit: null });
    });
    // 命令整体失败（比如执行机连不上 GitLab）时，把这些 slug 一并标成不可用并给原因
    if (r.code !== 0 && !Object.keys(found).length) {
        return {
            ok: false, error: 'PROBE_FAILED',
            detail: (r.stderr || '执行机无法访问条目仓库').slice(0, 400),
            results,
        };
    }
    return { ok: true, results };
}

/**
 * 把选中的技能拉成指定分支。
 *
 * @param {object} p
 * @param {string} p.cloudIp
 * @param {string} p.password
 * @param {string[]} p.slugs
 * @param {string} p.branch
 * @param {function} [p.onProgress] 进度回调 { phase, slug, message }
 */
async function installDebug(p) {
    const { cloudIp, password, branch } = p;
    const list = normalizeItems(p.items || p.slugs);
    const emit = (ev) => { if (typeof p.onProgress === 'function') { try { p.onProgress(ev); } catch (_) {} } };

    if (!isValidBranch(branch)) {
        return { ok: false, error: 'INVALID_BRANCH', detail: '分支名不合法（只允许字母数字 . _ / -）' };
    }
    if (!list.length) return { ok: false, error: 'NO_SKILLS', detail: '没有选择条目' };

    const br = String(branch).trim();
    emit({ phase: 'prepare', message: '定位执行机上的安装目录…' });
    const { targets, skillsDir } = await resolveDebugTargets(cloudIp, password, list, p.agent);

    const done = [];
    const failures = [];
    for (const t of targets) {
        const { slug, type } = t;
        if (!t.dir) {
            const detail = '插件还没安装正式版，找不到它的安装目录；请先在「技能部署」里安装正式版再调试';
            failures.push({ slug, type, error: 'NOT_INSTALLED', detail });
            emit({ phase: 'failed', slug, message: `${slug} 无法调试：${detail}` });
            continue;
        }
        const repo = await resolveRepo(slug, type, p.hubProvider);
        if (!repo.url) {
            const detail = repo.message || '无法获取仓库地址';
            failures.push({ slug, type, error: 'NO_REPO', detail });
            emit({ phase: 'failed', slug, message: `${slug} 无法调试：${detail}` });
            continue;
        }
        emit({ phase: 'fetch', slug, message: `拉取 ${slug}@${br} …` });

        // 逐条一条命令。技能直接覆盖目录；插件改走暂存目录 + 备份后整体替换，
        // 因为插件目录由 skillhub 的 marketplace 布局管理，失败时必须能原样回滚。
        const common = [
            `set -o pipefail`,
            `DEST=${shPath(t.dir)}`,
            `TMP=$(mktemp -d)`,
            // 分支名同时用在 git 参数和 shell 里；q() 已经包好引号，
            // 前面 isValidBranch 也挡掉了 - 开头之类会被当成 git 选项的写法
            // stderr 留着：分支不存在 / 仓库地址不对时，页面能显示 git 的原话
            `GIT_TERMINAL_PROMPT=0 git clone --depth 1 --branch ${q(br)} ${q(repo.url)} "$TMP/r" >/dev/null`,
            `COMMIT=$(git -C "$TMP/r" rev-parse --short HEAD)`,
            // 仓库的 .git 不该留在安装目录里：skillhub 装出来的目录本来就没有
            `rm -rf "$TMP/r/.git"`,
        ];

        let cmd;
        if (type === 'plugin') {
            cmd = common.concat([
                `BAK="$DEST.debug-backup"`,
                // 暂存目录必须像点样子，否则这个分支根本不是插件内容
                `test -n "$(ls -A "$TMP/r" 2>/dev/null)"`,
                `printf '{"branch":"%s","commit":"%s","at":"%s","type":"plugin","backup":"%s"}' ${q(br)} "$COMMIT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$BAK" > "$TMP/r/${MARKER}"`,
                // 只备份第一次被覆盖的正式版；重复调试时别把正式版备份冲掉
                `if [ ! -d "$BAK" ] && [ -d "$DEST" ]; then mv "$DEST" "$BAK" || exit 4; fi`,
                // 已有 backup 时，DEST 是上一轮调试内容，直接丢弃
                `if [ -d "$DEST" ]; then rm -rf "$DEST" || exit 4; fi`,
                `mkdir -p "$(dirname "$DEST")"`,
                // 同盘 mv；跨盘时 mv 会退化成拷贝，语义不变
                `mv "$TMP/r" "$DEST"`,
                `echo "__DBG_OK__$COMMIT"`,
                `rm -rf "$TMP"`,
            ]).join(' && ');
        } else {
            cmd = common.concat([
                `mkdir -p "$DEST"`,
                // 用仓库里的文件整份覆盖；先把旧内容清掉，避免分支已经删除的文件残留
                `rm -rf "$DEST"/* "$DEST"/.[!.]* 2>/dev/null || true`,
                `cp -a "$TMP/r/." "$DEST/"`,
                // 关键：删掉 skillhub 的清单文件，否则 status 仍把它当正式版
                HUB_MANIFESTS.map(f => `rm -f "$DEST/${f}"`).join('; '),
                // 调试标记：页面靠它显示"调试中"以及当前分支/commit
                `printf '{"branch":"%s","commit":"%s","at":"%s","type":"skill"}' ${q(br)} "$COMMIT" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$DEST/${MARKER}"`,
                // SKILL.md 是技能能被识别的凭据，缺了说明这个分支不是合法技能
                `test -f "$DEST/SKILL.md"`,
                `echo "__DBG_OK__$COMMIT"`,
                `rm -rf "$TMP"`,
            ]).join(' && ');
        }

        const r = await runRemote(cloudIp, password, cmd);
        const ok = r.code === 0 && /__DBG_OK__/.test(r.stdout || '');
        const commit = ((r.stdout || '').match(/__DBG_OK__([0-9a-f]+)/) || [])[1] || null;
        if (ok) {
            done.push({ slug, type, commit });
            emit({ phase: 'done', slug, message: `${slug} → ${br}@${commit}` });
        } else {
            // 插件可能已经把原目录挪到 backup 了，失败时先还原，别让它停在半截状态
            if (type === 'plugin') {
                await runRemote(cloudIp, password,
                    `DEST=${shPath(t.dir)}; BAK="$DEST.debug-backup"; ` +
                    `if [ ! -d "$DEST" ] && [ -d "$BAK" ]; then mv "$BAK" "$DEST"; fi; true`);
            }
            // 把 stderr 原文带给用户：常见是分支不存在、执行机连不上 GitLab、
            // 或者这个分支里没有 SKILL.md
            const detail = (r.stderr || r.stdout || '').slice(-500);
            failures.push({ slug, type, error: 'FETCH_FAILED', detail });
            emit({ phase: 'failed', slug, message: `${slug} 拉取失败：${detail.split('\n')[0] || '未知原因'}` });
        }
    }

    return {
        ok: failures.length === 0,
        branch: br,
        dir: skillsDir,
        installed: done,
        failures,
    };
}

/**
 * 读当前哪些技能处于调试状态。
 * 直接看技能目录里有没有标记文件；顺手把标记内容带回去，页面显示分支名用。
 */
async function readDebugState(cloudIp, password, items, agent) {
    if (!normalizeItems(items).length) return { ok: true, states: {} };
    const { targets } = await resolveDebugTargets(cloudIp, password, items, agent);
    const present = targets.filter(t => t.dir);
    if (!present.length) return { ok: true, states: {} };
    const cmd = present.map(t => {
        const m = shPath(`${t.dir}/${MARKER}`);
        return `printf '%s\\t' ${q(t.slug)}; if [ -f ${m} ]; then cat ${m}; echo; else echo '-'; fi`;
    }).join('; ');
    const r = await runRemoteRead(cloudIp, password, cmd);
    const states = {};
    for (const raw of (r.stdout || '').split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        const idx = line.indexOf('\t');
        if (idx < 0) continue;
        const slug = line.slice(0, idx);
        const rest = line.slice(idx + 1).trim();
        if (!rest || rest === '-') continue;
        try {
            states[slug] = JSON.parse(rest);
        } catch (_) {
            states[slug] = { branch: unknownBranch(rest) };
        }
    }
    return { ok: true, states };
}

/**
 * 恢复正式版：删掉调试目录（连同标记），再让正式同步重新装一遍。
 *
 * 只删不放任：如果 syncSkills 装失败，这个技能会处于"目录都没了"的状态，
 * 所以要把同步结果一并带回去，页面才能提示"恢复失败，请重试"。
 */
async function restoreDebug(p) {
    const { cloudIp, password, agent } = p;
    const list = normalizeItems(p.items || p.slugs);
    const emit = (ev) => { if (typeof p.onProgress === 'function') { try { p.onProgress(ev); } catch (_) {} } };
    if (!list.length) return { ok: false, error: 'NO_SKILLS', detail: '没有选择条目' };

    emit({ phase: 'prepare', message: '定位安装目录…' });
    const { targets } = await resolveDebugTargets(cloudIp, password, list, agent);

    const removed = [];
    for (const t of targets) {
        if (!t.dir) continue;
        // 只动带标记的目录：没被调试过的条目不该被这条命令整个删掉。
        // 插件调试时原目录被挪到 .debug-backup；有备份就整体还原，
        // 比"删掉再让 CLI 重装"稳——CLI 可能认为它已装而跳过下载。
        const cmd = `DEST=${shPath(t.dir)}; BAK="$DEST.debug-backup"; ` +
            `if [ -f "$DEST/${MARKER}" ]; then ` +
            `  if [ -d "$BAK" ]; then rm -rf "$DEST" && mv "$BAK" "$DEST" && echo __RM_RESTORE__; ` +
            `  else rm -rf "$DEST" && echo __RM__; fi; ` +
            `else echo __SKIP__; fi`;
        const r = await runRemote(cloudIp, password, cmd);
        if (/__RM_RESTORE__|__RM__/.test(r.stdout || '')) {
            removed.push({ slug: t.slug, type: t.type });
            emit({ phase: 'removed', slug: t.slug, message: `已清除 ${t.slug} 的调试版本` });
        } else {
            emit({ phase: 'skip', slug: t.slug, message: `${t.slug} 不在调试状态，跳过` });
        }
    }

    // 一个都没删就没有要重装的东西——去掉目录再重装一遍会白跑一轮下载。
    if (!removed.length) {
        return { ok: true, removed: [], sync: null, note: '没有处于调试状态的条目，未做任何修改' };
    }

    // 交给正式链路重新装。force 保证即使 skillhub 认为版本没变也会重装。
    emit({ phase: 'install', message: '从 skillhub 重新安装正式版…' });
    const sync = await skillSync.syncSkills({
        cloudIp, password,
        agent: agent || undefined,
        items: removed,
        force: true,
        onProgress: p.onProgress,
    });
    log.info(`[skill_debug] 恢复正式版: ${removed.map(x => x.slug).join(', ')} ok=${sync.ok}`);
    return { ok: sync.ok, removed: removed.map(x => x.slug), sync };
}

function unknownBranch(raw) {
    const m = String(raw).match(/"branch"\s*:\s*"([^"]*)"/);
    return m ? m[1] : '?';
}

module.exports = {
    listBranchSkills,
    installDebug,
    restoreDebug,
    readDebugState,
    resolveSkillsDir,
    resolveDebugTargets,
    resolvePluginDirFromCodex,
    isValidBranch,
    resolveRepo,
    MARKER,
    BRANCH_RE,
};
