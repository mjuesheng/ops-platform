/**
 * experience_stats.js — 经验库统计（页面「统计」展示用）
 *
 * 口径对齐 ops-experience-manage 技能的 analyze_experience_stats.py：
 *  - 经验条目计数：简单库按 `### 名称` 标题数，99/98 按 .md 文件数（排除 00_*索引）
 *     —— 直接复用 experience_index.js 的 scan()，与平台索引口径完全一致。
 *  - 结论分布：解析「结论类型」列，一条经验可命中多个结论（各自计一次）。
 *  - 环境类型（产品）分布：读每条 `**环境类型**` 字段，归一 hci/scp/acg；
 *    「所有/全部/通用/all」展开为三产品各计一次（故三段合计可能 > 总数）。
 *  - 按人归因：每条经验按其**首次出现**的 commit 的 author 归入三类之一。
 *
 * 与技能脚本的差异（刻意）：技能的「新增/修改」是逐 commit 段落级 diff 重算，
 * 一次统计上百次 git 调用，不适合放在页面接口里同步跑。这里按人活跃度改用
 * commit 级近似——每条 commit 若改动经验相关文件，计入该作者在该时段的
 * 新增/修改计数（新增=首次新增该文件，修改=其余）。口径在响应里标注，
 * 页面照实展示，不冒充段落级精确数字。
 *
 * 纯只读：不写任何文件。
 */
const fs = require('fs');
const path = require('path');
const idx = require('./experience_index');

const ENV_TYPES = ['hci', 'scp', 'acg'];
const ENV_ALIASES = {
    hci: 'hci', HCI: 'hci',
    scp: 'scp', SCP: 'scp',
    acg: 'acg', ACG: 'acg',
};
const ENV_ALL_KEYWORDS = ['所有', '全部', '通用', 'all', 'ALL'];

const CATEGORY_SIMPLE = '简单经验';
const CATEGORY_COMPLEX = '复杂经验';
const CATEGORY_TEMP = '临时经验';
const CATEGORY_ORDER = [CATEGORY_SIMPLE, CATEGORY_COMPLEX, CATEGORY_TEMP];

// 作者别名归一：历史 commit 里的自动化账号/工号写法统一显示成 service account，
// 避免「按人」表格里同一个人被拆成多行。键为小写 author 名。
const AUTHOR_ALIASES = {
    'platform-batch-23': 'dfx-ops-console',
    'costrict-admin': 'dfx-ops-console',
    '郝伟59032': '郝伟',
};

/**
 * 收集「工号 → 人名」，供只有工号的 author 反查。
 *
 * 同一个人在 git 里有三种常见写法：`张三1234`、`张三`、`1234`。
 * 前两种可以直接去掉尾部工号；只有纯工号时，需要从别处的
 * `张三1234` 或 `工号@sangfor.com` 反查。自动化账号不参与，避免
 * 把 dfx-ops-console 的工号映射成人名。
 */
function buildAuthorDirectory(commits) {
    const idToName = {};
    for (const c of commits || []) {
        const raw = String(c.author || '').trim();
        if (!raw || AUTHOR_ALIASES[raw.toLowerCase()]) continue;
        // 纯工号本身学不到人名；它的映射由别处的「人名+工号」或工号邮箱提供
        if (/^\d{3,}$/.test(raw)) continue;
        let id = '';
        let name = raw;
        const m = raw.match(/^(.+?)(\d{3,})$/);
        if (m) {
            name = m[1].trim();
            id = m[2];
        } else {
            const local = String(c.authorEmail || '').split('@')[0].trim();
            if (/^\d{3,}$/.test(local)) id = local;
        }
        if (id && name && !idToName[id]) idToName[id] = name;
    }
    return idToName;
}

/**
 * 把 git 的 author 名归一为展示用名字。
 * directory 由 buildAuthorDirectory() 生成；不传时只做「人名+工号」裁剪，
 * 纯工号保持原样（没有上下文可反查）。
 */
function normalizeAuthor(name, directory) {
    const raw = String(name || '').trim();
    if (!raw) return '(未知)';
    const alias = AUTHOR_ALIASES[raw.toLowerCase()];
    if (alias) return alias;
    if (/^\d{3,}$/.test(raw)) return (directory && directory[raw]) || raw;
    const m = raw.match(/^(.+?)(\d{3,})$/);
    return m ? m[1].trim() : raw;
}

/** 解析 `**环境类型**` 字段，归一为产品集合；「所有/通用」展开为全部。 */
function envTypesOf(body) {
    const raw = idx.attrOf(body, '环境类型');
    if (!raw) return [];
    const hits = new Set();
    const tokens = String(raw).split(/[,，/、\s]+/).map(s => s.trim()).filter(Boolean);
    for (const t of tokens) {
        if (ENV_ALL_KEYWORDS.includes(t)) { ENV_TYPES.forEach(e => hits.add(e)); continue; }
        const norm = ENV_ALIASES[t];
        if (norm) hits.add(norm);
    }
    return [...hits];
}

/**
 * 收集每条经验的正文（用于解析环境类型）。
 * scan() 的 entries 不带 body，这里按 file 重新读，或直接用 scanDir 的 items。
 * 返回 [{ kind, file, name, body }]，顺序与 scan().entries 一致。
 */
function collectEntriesWithBody(expRoot) {
    const out = [];
    // 简单库：沿 SIMPLE_FILES 顺序拆条目，同 splitEntries 规则
    for (const { file } of idx.SIMPLE_FILES) {
        const full = path.join(expRoot, idx.EXP_DIR, file);
        const md = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
        for (const it of idx.splitEntries(md)) {
            out.push({ kind: 'simple', file: `${idx.EXP_DIR}/${file}`, name: it.name, body: it.body });
        }
    }
    for (const dir of [idx.COMPLEX_DIR, idx.TEMP_DIR]) {
        const kind = dir === idx.COMPLEX_DIR ? 'complex' : 'temp';
        const res = idx.scanDir(expRoot, dir);
        for (const it of res.items) {
            out.push({ kind, file: it.file, name: it.name, body: it.body });
        }
    }
    return out;
}

/** 判断路径是否属于经验条目文件（用于 commit 级活跃度过滤）。 */
function isExperiencePath(p) {
    const s = String(p || '');
    if (!s.includes(idx.EXP_DIR)) return false;
    if (!/\.md$/i.test(s)) return false;
    if (/\/00_[^/]*索引\.md$/i.test(s) || /\/(经验查询|经验维护)\.md$/.test(s)) return false;
    return true;
}

function categoryOfKind(kind) {
    return kind === 'simple' ? CATEGORY_SIMPLE
        : kind === 'complex' ? CATEGORY_COMPLEX : CATEGORY_TEMP;
}

/** 由经验文件路径判断分类；用于文件级近似统计。 */
function kindOfExperiencePath(p) {
    const s = String(p || '');
    if (s.includes(idx.COMPLEX_DIR)) return 'complex';
    if (s.includes(idx.TEMP_DIR)) return 'temp';
    return 'simple';
}

/**
 * 条目身份键。file 用相对 expRoot 的路径（与 scan().entries[].file 同形），
 * 这样 repo 层（仓库根相对）和 stats 层（经验根相对）能对上同一条经验。
 */
function entryKey(kind, file, name) {
    return `${kind}\u0000${file}\u0000${name}`;
}

/** 时间窗口定义（天）。页面用窗口键切换，避免把「多少天」散落各处。 */
const RECENT_WINDOWS = [
    { key: '7d', days: 7, label: '近一周' },
    { key: '30d', days: 30, label: '近一月' },
];

/**
 * 按时间窗口统计「新增 / 修改」（commit 级近似，与 by_author_activity 同口径）。
 *
 * 与全量 by_author_activity 的区别：只把 `now - days` 之后的 commit 计入；
 * 「新增/修改」的判定仍按经验文件的**全局首次出现**——窗口内第一次改某个
 * 老文件仍算“修改”，只有窗口内首次出现的文件才算“新增”。这样跨窗口口径一致。
 *
 * 分类计数只算**窗口内新增**的条目（修改不改变归属），这样时间筛选
 * 对「简单 / 复杂 / 临时」列同样生效，而不是只动「新增/修改」。
 *
 * @returns {{ [windowKey]: { add, modify, commits, by_author, by_author_category } }}
 */
function computeRecentActivity(commits, now, entryDelta, authorDir) {
    const nowMs = now instanceof Date ? now.getTime() : Date.now();
    const chron = [...commits].reverse();
    const entryLevel = !!entryDelta;

    // 文件级近似需要的「首次出现」标记
    const firstSeenMs = {}; // file -> 首次出现时间（毫秒）
    if (!entryLevel) {
        for (const c of chron) {
            const t = Date.parse(c.date);
            if (Number.isNaN(t)) continue;
            for (const f of (c.files || [])) {
                if (!isExperiencePath(f)) continue;
                if (firstSeenMs[f] == null) firstSeenMs[f] = t;
            }
        }
    }

    const out = {};
    for (const w of RECENT_WINDOWS) {
        const since = nowMs - w.days * 24 * 60 * 60 * 1000;
        const rec = {
            add: 0, modify: 0, commits: 0,
            by_author: {}, by_author_category: {},
        };
        const touched = new Set(); // 文件级近似：同一文件窗口内只算一次
        for (const c of chron) {
            const t = Date.parse(c.date);
            if (Number.isNaN(t) || t < since) continue;
            const expFiles = (c.files || []).filter(isExperiencePath);
            if (!expFiles.length) continue;
            const author = normalizeAuthor(c.author, authorDir);
            const a = rec.by_author[author] || { add: 0, modify: 0 };
            // 键用和全量 by_author_category 一致的分类名（简单经验/复杂经验/临时经验），
            // 前端才能同一套 order 直接取值
            const cat = rec.by_author_category[author] || {
                [CATEGORY_SIMPLE]: 0, [CATEGORY_COMPLEX]: 0, [CATEGORY_TEMP]: 0,
            };
            if (entryLevel) {
                // 条目级：commit 自身就带好了增删数，窗口内直接累加
                const d = entryDelta[c.sha];
                if (!d) continue;
                rec.commits += 1;
                rec.add += d.add; a.add += d.add;
                rec.modify += d.modify; a.modify += d.modify;
                if (d.add_by_kind) {
                    cat[CATEGORY_SIMPLE] += d.add_by_kind.simple || 0;
                    cat[CATEGORY_COMPLEX] += d.add_by_kind.complex || 0;
                    cat[CATEGORY_TEMP] += d.add_by_kind.temp || 0;
                }
            } else {
                rec.commits += 1;
                for (const f of expFiles) {
                    if (touched.has(f)) continue;
                    touched.add(f);
                    if (firstSeenMs[f] != null && firstSeenMs[f] >= since) {
                        rec.add += 1; a.add += 1;
                        cat[categoryOfKind(kindOfExperiencePath(f))] += 1;
                    } else {
                        rec.modify += 1; a.modify += 1;
                    }
                }
            }
            rec.by_author[author] = a;
            rec.by_author_category[author] = cat;
        }
        out[w.key] = rec;
    }
    return out;
}

/**
 * 计算统计。
 * @param {string} expRoot 经验库根（experience_rel_path 指向的目录）
 * @param {Array}  commits  commitLog() 的结果（仓库根相对路径，倒序：最新在前）
 * @param {Object} [opts]
 * @param {Date|number} [opts.now] 计算「最近 N 天」的基准时间，默认当前；测试可注入
 */
function computeStats(expRoot, commits, opts) {
    const now = opts && opts.now != null ? opts.now : new Date();
    // 条目级增删（{ sha: {add, modify} }）。传了就按条目统计，
    // 没传退回文件级近似——后者会让「新增」明显偏小，仅供兼容。
    const entryDelta = opts && opts.entryDelta ? opts.entryDelta : null;
    // 逐 commit 的「首次出现条目」，按人归因用；没传退回文件级
    const newEntries = opts && opts.newEntries ? opts.newEntries : null;
    // 工号 → 人名：同一个人可能写成「张三1234 / 张三 / 1234」，统一成人名
    const authorDir = buildAuthorDirectory(commits);
    const seenFiles = new Set();
    const seenFallback = new Set();
    const scanned = idx.scan(expRoot);
    const withBody = collectEntriesWithBody(expRoot);

    // ---- 总览：类别计数 + 产品覆盖 ----
    const category = {
        [CATEGORY_SIMPLE]: 0,
        [CATEGORY_COMPLEX]: scanned.complex.count,
        [CATEGORY_TEMP]: scanned.temp.count,
    };
    for (const s of Object.values(scanned.simple)) category[CATEGORY_SIMPLE] += s.count;
    const total = category[CATEGORY_SIMPLE] + category[CATEGORY_COMPLEX] + category[CATEGORY_TEMP];

    const envDist = { hci: 0, scp: 0, acg: 0 };
    const categoryEnv = {};
    for (const c of CATEGORY_ORDER) categoryEnv[c] = { hci: 0, scp: 0, acg: 0 };
    for (const e of withBody) {
        const envs = envTypesOf(e.body);
        const cat = categoryOfKind(e.kind);
        for (const env of envs) {
            envDist[env] += 1;
            categoryEnv[cat][env] += 1;
        }
    }

    const conclusionDist = scanned.conclusionDist;

    // ---- 按人归因：每条经验归给**它首次出现的那次提交**的 author ----
    //
    // 口径必须和「新增」列（entryDeltaByCommit）一致：两列都按条目、都按 commit
    // author 计，否则会出现「简单 0 / 复杂 1，新增却是 2」这种自相矛盾。
    // 简单经验不能按「合集文件首次出现」归因——四份合集从建库起就在，
    // 往里新加条目的人也永远记不到自己头上。所以由调用方传入
    // newEntriesByCommit()（逐 commit 的标题集合差），这里只管落地。
    //
    // 没传（老调用方/测试）时退回文件级：能跑，但简单条目会归给建库者，仅供参考。
    const byAuthorCategory = {}; // { author: {简单: n, 复杂: n, 临时: n} }
    const chron = [...commits].reverse();
    const authorOfEntry = {};   // entryKey(kind, file, name) -> author
    if (newEntries) {
        for (const c of chron) {
            const fresh = newEntries[c.sha];
            if (!fresh || !fresh.length) continue;
            const author = normalizeAuthor(c.author, authorDir);
            for (const it of fresh) {
                const k = entryKey(it.kind, it.file, it.name);
                if (!authorOfEntry[k]) authorOfEntry[k] = author;
            }
        }
    }
    // 文件级兜底：只在没拿到条目级数据时使用
    const firstAuthorOfFile = {};
    for (const c of chron) {
        for (const f of (c.files || [])) {
            if (!isExperiencePath(f)) continue;
            if (!firstAuthorOfFile[f]) firstAuthorOfFile[f] = normalizeAuthor(c.author, authorDir);
        }
    }
    for (const e of withBody) {
        const cat = categoryOfKind(e.kind);
        let author;
        if (newEntries) {
            const k = entryKey(e.kind, e.file, e.name);
            author = authorOfEntry[k];
        }
        if (!author) {
            // 该条目在历史里没被扫到首次出现：大概率是浅克隆拿不到早期提交，
            // 或建库时带进来的。退回文件首次作者而不是记「未知」。
            const matched = Object.keys(firstAuthorOfFile).find(f => f.endsWith(e.file));
            author = matched ? firstAuthorOfFile[matched] : '(未知)';
        }
        byAuthorCategory[author] = byAuthorCategory[author]
            || { [CATEGORY_SIMPLE]: 0, [CATEGORY_COMPLEX]: 0, [CATEGORY_TEMP]: 0 };
        byAuthorCategory[author][cat] += 1;
    }

    // ---- 按人活跃度（条目级）----
    //
    // 单位是「经验条目」，不是文件。调用方需传入 entryDelta
    // （entryDeltaByCommit 的结果）；没传就退回文件级近似，并在响应里标明。
    //
    // 为什么必须按条目：简单经验是一个合集文件挂多条（01–04 四个文件承载
    // 全部简单条目），文件级会把「一次往同一文件加 10 条」算成「新增 1」，
    // 和页面上「简单 39」这种条目数根本没法一起看。
    const byAuthorActivity = {}; // { author: { add: n, modify: n, lastAt } }
    const entryLevel = !!entryDelta;
    for (const c of chron) {
        const expFiles = (c.files || []).filter(isExperiencePath);
        if (!expFiles.length) continue;
        let d;
        if (entryLevel) {
            d = entryDelta[c.sha];
            if (!d) continue; // 该 commit 没有条目变化（如只动索引）
        } else {
            // 文件级近似（兼容旧调用方/测试）
            d = { add: 0, modify: 0 };
            if (!seenFallback.has(c.sha)) {
                seenFallback.add(c.sha);
                for (const f of expFiles) {
                    if (seenFiles.has(f)) d.modify += 1;
                    else { seenFiles.add(f); d.add += 1; }
                }
            }
        }
        if (!d.add && !d.modify) continue;
        const author = normalizeAuthor(c.author, authorDir);
        const rec = byAuthorActivity[author] || { add: 0, modify: 0, lastAt: null };
        rec.add += d.add;
        rec.modify += d.modify;
        rec.lastAt = c.date || rec.lastAt; // chron 递增，最后写到的即最新
        byAuthorActivity[author] = rec;
    }

    return {
        total,
        category,
        category_order: CATEGORY_ORDER,
        conclusion_dist: conclusionDist,
        env_dist: envDist,
        category_env: categoryEnv,
        env_types: ENV_TYPES,
        by_author_category: byAuthorCategory,
        by_author_activity: byAuthorActivity,
        recent_activity: computeRecentActivity(commits, now, entryDelta, authorDir),
        recent_windows: RECENT_WINDOWS.map(w => ({ key: w.key, days: w.days, label: w.label })),
        activity_unit: entryLevel ? 'entry' : 'file',
        // 单位是经验条目：比较每个 commit 里条目标题集合相对父提交的变化，
        // 新出现的标题算新增、标题没变的算修改。和页面上「简单 39/复杂 15」
        // 是同一个量纲，可以直接对照。
        activity_note: entryLevel
            ? '活跃度按经验条目统计：新出现的条目标题计新增，改动已有条目计修改。'
            : '（文件级近似，未启用条目统计）',
    };
}

module.exports = {
    computeStats, computeRecentActivity, envTypesOf, isExperiencePath,
    normalizeAuthor, buildAuthorDirectory, AUTHOR_ALIASES,
    CATEGORY_ORDER, RECENT_WINDOWS,
};
