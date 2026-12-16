/**
 * experience_library.js — 经验库浏览（只读）
 *
 * 平台对经验仓库**只读**：经验的增删改一律由执行机上的技能
 * （ops-experience-manage）在自己那份克隆里提交并推送，平台不参与写入。
 *
 * 平台只做两件事：把远端同步到本地工作副本，然后把文件树/内容/统计/
 * 提交历史读出来给页面显示。因此这里没有任何写接口——
 * 曾经存在的任务队列（POST /jobs + runJob + applyOp）已移除，
 * 它和只读的同步逻辑共用同一个工作副本，会在 commit 与 push 之间
 * 被 ensureClone 的 reset --hard 冲掉未推送的提交。
 *
 * 接口：
 *  - A16 GET /api/testclaw/experience-library/files        列经验文件树
 *  - A17 GET /api/testclaw/experience-library/files/*path  读文件内容
 *  - A18 GET /api/testclaw/experience-library/commits      提交历史
 *  - A19 GET /api/testclaw/experience-library/stats        统计
 *  - A20 GET /api/testclaw/experience-library/search       搜索
 *
 * 铁律：
 *  - 响应不含 git 凭证；
 *  - 同步失败不清空页面，降级用本地副本并标注 stale。
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const identity = require('./identity_guard');
const repo = require('./experience_repo');
const idx = require('./experience_index');
const stats = require('./experience_stats');
const experienceSync = require('./experience_sync');
const modelLibrary = require('./model_library');

let pool = null;
let log = null;


function init(dbPool, logger) {
    pool = dbPool;
    log = logger || { info() {}, error() {}, warn() {} };
    repo.init(log);
    experienceSync.init(dbPool, log);
    return router;
}

const router = express.Router();

/**
 * A18 GET /api/testclaw/skill-targets/:id/knowledge-status
 * 返回该 target 当前 commit sha 与平台最新 sha，供派发前比对与页面展示。
 */
router.get('/api/testclaw/skill-targets/:id/knowledge-status',
    identity.requireVerifiedHuman, async (req, res) => {
    try {
        const st = await experienceSync.knowledgeStatus(req.params.id);
        if (!st) return res.status(404).json({ success: false, error: 'TARGET_NOT_FOUND' });
        res.json({ success: true, ...st });
    } catch (e) {
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

/**
 * 把 ensureClone 的同步结果转成响应字段。
 * 同步失败时页面照常展示本地副本，只提示「可能不是最新」——
 * 不让一次网络抖动把整页数据清空。
 */
function staleOf(sync) {
    if (!sync || !sync.stale) return { stale: false };
    return {
        stale: true,
        sync_warning: '从远端同步失败，以下内容来自本地副本，可能不是最新。'
            + '稍后点刷新重试即可恢复。',
        sync_error: sync.sync_error,
    };
}

/** A16 列经验文件树（先确保工作副本可用）。 */
router.get('/api/testclaw/experience-library/files',
    identity.requireVerifiedHuman, async (req, res) => {
    try {
        const sync = await repo.ensureClone();
        const files = repo.listFiles();
        const head = await repo.headCommit();
        res.json({ success: true, head, branch: repo.branchName(),
                   files, ...staleOf(sync) });
    } catch (e) {
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

/**
 * A16.2 提交历史（页面「提交历史」区块用）。
 *
 * GET /api/testclaw/experience-library/commits?limit=20（最多 20，超出按 20）
 *
 * 直接读工作副本的 git log，展示谁、什么时候、改了哪些文件、提交信息是什么。
 * 与写任务表（A15）不同，这是**仓库真实提交**——它才是审计留痕的权威来源。
 */
router.get('/api/testclaw/experience-library/commits',
    identity.requireVerifiedHuman, async (req, res) => {
    // 只做概览：最多 20 条，更多记录引导用户去仓库页面看
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 20);
    try {
        const sync = await repo.ensureClone();
        const commits = await repo.commitLog(limit);
        const head = await repo.headCommit();
        res.json({ success: true, head, branch: repo.branchName(), commits,
                   repo_url: repo.repoUrl(), limit,
                   ...staleOf(sync) });
    } catch (e) {
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

/**
 * A16.3 经验统计（页面「统计」区块用）。
 *
 * GET /api/testclaw/experience-library/stats
 *
 * 口径对齐 ops-experience-manage 技能的 analyze_experience_stats.py：
 * 类别计数/结论分布直接复用索引扫描（与三处索引同源），
 * 产品覆盖读每条 `**环境类型**`，按人归因取首次出现 commit 的 author。
 * 活跃度按**条目**统计：逐 commit 比对条目标题集合相对父提交的变化，
 * 与「简单 39/复杂 15」同量纲。commit 数很少（个位数），开销可接受。
 */
router.get('/api/testclaw/experience-library/stats',
    identity.requireVerifiedHuman, async (req, res) => {
    try {
        const sync = await repo.ensureClone();
        const expRoot = repo.experienceDir();
        // 取足够长的历史做按人归因；上限 500，一般远超经验库提交数
        const commits = await repo.commitLog(500);
        // 条目级增删：逐 commit 读该文件的父版本与当前版本，比对标题集合。
        // 失败（如浅克隆拿不到父提交）时降级为文件级并在 note 里说明，
        // 不让整页统计因为这一项挂掉。
        let entryDelta = null;
        try { entryDelta = await repo.entryDeltaByCommit(commits); }
        catch (e) { /* 降级，computeStats 会按文件级返回 */ }
        // 「按人」的类别列归因：逐 commit 的首次出现条目，必须和上面的
        // 条目级新增/修改同一口径，否则会出现「简单 0 却新增 2」的矛盾。
        let newEntries = null;
        try { newEntries = await repo.newEntriesByCommit(commits); }
        catch (e) { /* 降级，computeStats 退回文件级归因 */ }
        const result = stats.computeStats(expRoot, commits, { entryDelta, newEntries });
        res.json({ success: true, head: await repo.headCommit(),
                   branch: repo.branchName(), ...staleOf(sync), ...result });
    } catch (e) {
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

/**
 * A16.5 模糊搜索经验库内容。
 *
 * GET /experience-library/search?q=关键词&limit=50
 *
 * 只搜"正文里写了什么"，不搜路径。匹配规则刻意宽松：把查询按空白切成词，
 * 全部命中才算匹配（AND），每个词不区分大小写、按子串匹配——这样
 * "日志 超时" 能搜到两词都出现的条目，比整串精确匹配实用。
 * 返回每个命中文件的若干上下文片段，页面直接展示，不必逐个打开。
 */
router.get('/api/testclaw/experience-library/search',
    identity.requireVerifiedHuman, async (req, res) => {
    const q = String(req.query.q || '').trim();
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
    if (!q) return res.status(400).json({ success: false, error: 'MISSING_QUERY' });

    const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
    try {
        await repo.ensureClone();
        const files = repo.listFiles();
        const hits = [];
        for (const f of files) {
            // 只搜经验正文：待审登记 .json 不是经验内容，搜出来只会干扰
            if (!/\.md$/i.test(f.path)) continue;
            let content;
            try { content = repo.readFile(f.path); } catch { continue; }
            const hay = String(content).toLowerCase();
            if (!terms.every(t => hay.includes(t))) continue;

            hits.push({
                path: f.path,
                size: f.size,
                // 取第一个命中词的上下文，最多 3 段
                snippets: collectSnippets(content, terms[0], 3),
            });
            if (hits.length >= limit) break;
        }
        res.json({ success: true, query: q, terms, total: hits.length, hits });
    } catch (e) {
        res.status(503).json({ success: false, error: e.code || 'SEARCH_FAILED',
                               detail: repo.sanitize(e.message) });
    }
});

/**
 * 从正文里摘出命中位置的上下文片段。
 * 前后各留 CONS 行/字符，避免把整篇正文塞给前端。
 */
function collectSnippets(content, term, maxSnippets) {
    const text = String(content);
    const lines = text.split('\n');
    const out = [];
    const needle = String(term || '').toLowerCase();
    if (!needle) return out;
    const CONTEXT = 40;
    for (let i = 0; i < lines.length && out.length < maxSnippets; i++) {
        const idx = lines[i].toLowerCase().indexOf(needle);
        if (idx < 0) continue;
        const start = Math.max(0, idx - CONTEXT);
        const end = Math.min(lines[i].length, idx + needle.length + CONTEXT);
        out.push({
            line: i + 1,
            text: (start > 0 ? '…' : '') + lines[i].slice(start, end).trim() + (end < lines[i].length ? '…' : ''),
        });
    }
    return out;
}

/**
 * A16.6 经验 ID 索引。
 *
 * GET /api/testclaw/experience-library/ids
 *
 * 只认正文表格里的「| **经验ID** | xxxxxxxx |」行，返回 id -> 文件路径。
 * 前端用它判断哪些 8 位 hex 是经验（避免把 commit/thread id 误标成链接），
 * 以及在打开 `#experience-library?expId=...` 时定位到文件。
 */
function parseExperienceIds(content) {
    const out = [];
    const re = /^\|\s*\*\*经验ID\*\*\s*\|\s*([0-9a-f]{8})\s*\|/gim;
    let m;
    while ((m = re.exec(String(content || '')))) {
        const id = m[1].toLowerCase();
        if (!out.includes(id)) out.push(id);
    }
    return out;
}

let experienceIdsCache = { sha: null, ids: null };

async function loadExperienceIds() {
    const sha = await repo.headCommit().catch(() => '');
    if (experienceIdsCache.sha === sha && experienceIdsCache.ids) {
        return experienceIdsCache.ids;
    }
    const ids = {};
    for (const f of repo.listFiles()) {
        if (!/\.md$/i.test(f.path)) continue;
        let content;
        try { content = repo.readFile(f.path); } catch { continue; }
        for (const id of parseExperienceIds(content)) {
            // 同一 ID 出现在多个文件时保留第一个，作为跳转入口
            if (!ids[id]) ids[id] = f.path;
        }
    }
    experienceIdsCache = { sha, ids };
    return ids;
}

router.get('/api/testclaw/experience-library/ids',
    identity.requireVerifiedHuman, async (req, res) => {
    try {
        await repo.ensureClone();
        const ids = await loadExperienceIds();
        res.json({ success: true, count: Object.keys(ids).length, ids });
    } catch (e) {
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

/**
 * A17 读文件内容。
 * 用正则路由而不是 `*path`：Express 4 的具名通配不匹配含 `/` 的多级路径。
 */
router.get(/^\/api\/testclaw\/experience-library\/files\/(.+)$/,
    identity.requireVerifiedHuman, async (req, res) => {
    const m = req.path.match(/\/experience-library\/files\/(.+)$/);
    let rel = null;
    try {
        rel = m ? decodeURIComponent(m[1]) : null;
    } catch (_) {
        // 畸形 %xx：解码失败属客户端输入错误，回 400，绝不让 URIError 冒到 express
        return res.status(400).json({ success: false, error: 'INVALID_PATH' });
    }
    if (!rel) {
        return res.status(400).json({ success: false, error: 'MISSING_PATH' });
    }
    try {
        await repo.ensureClone();
        const content = repo.readFile(rel);
        const head = await repo.headCommit();
        res.json({ success: true, path: rel, head, content });
    } catch (e) {
        if (e.code === 'FILE_NOT_FOUND') {
            return res.status(404).json({ success: false, error: 'FILE_NOT_FOUND' });
        }
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

// ---------- 模型库（只读） ----------

/**
 * 模型库目录与统计。readonly：不提供任何写接口。
 *
 * **不按当前产品过滤**（2026-11-30 修复）：
 * 模型库数据来自 test-models 的 `_generated.json`，其中**没有 acg 产品的 spec**
 * （取值只有 hci / scp / eds / ext_storage / vm_inner）。一旦按当前产品过滤，
 * ACG 产品下就过滤成 0 条，页面一片空白；hci / scp 恰好有数据所以看着正常。
 * 生产一直是不过滤的，需求口径也写明「知识库、模型库暂不做产品分类，保持现状」。
 * `modelLibrary.buildCatalog(product)` 的过滤能力保留，将来要做按产品分类，
 * 在这里把 req.productCode 传回去即可。
 */
router.get('/api/testclaw/model-library', identity.requireVerifiedHuman,
    async (req, res) => {
        try {
            res.json({ success: true, data: modelLibrary.buildCatalog() });
        } catch (e) {
            res.status(e.status || 500).json({
                success: false,
                error: e.code || 'MODEL_LIBRARY_UNAVAILABLE',
                message: e.message,
            });
        }
    });

/** 读取单个 spec 的完整定义（接口与 Input/Output 字段）。 */
router.get('/api/testclaw/model-library/spec', identity.requireVerifiedHuman,
    async (req, res) => {
        try {
            // 同上：不按产品过滤，否则列表里能看到的条目点开可能 404
            const spec = modelLibrary.getSpec(req.query.id);
            res.json({ success: true, data: spec });
        } catch (e) {
            res.status(e.status || 500).json({
                success: false,
                error: e.code || 'MODEL_SPEC_UNAVAILABLE',
                message: e.message,
            });
        }
    });

// ---------- 工具 ----------


module.exports = {
    init,
    router,
    parseExperienceIds,
};
