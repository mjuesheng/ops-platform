/**
 * product_library.js — 产品知识库浏览（只读）
 *
 * 数据源是经验仓库（wiki-ops-experience）里的 product/ 目录：
 * active.json 指向当前发布的 release，release 内的 cards.jsonl 是知识卡。
 * 平台只读展示**已发布版本**，staging/ 草稿、sources/ 原文均不暴露；
 * 产品知识的写入与发布仍走产品知识模块（product_knowledge.js）的审核链。
 *
 * 接口：
 *  - K12 GET /api/testclaw/product-library/overview
 *  - K13 GET /api/testclaw/product-library/cards
 *  - K14 GET /api/testclaw/product-library/cards/:knowledgeId
 *  - K15 GET /api/testclaw/product-library/filter-options
 *
 * 铁律：
 *  - 只读；不 commit、不 push；
 *  - 只读 active.json 指向的 release，不遍历仓库其它目录；
 *  - 响应不含 git 凭证；同步失败降级用本地副本并标注 stale。
 */
const express = require('express');
const fs = require('fs');
const { canonicalProduct } = require('../api_server/modules/product-codes');
const path = require('path');
const identity = require('./identity_guard');
const repo = require('./experience_repo');

let log = { info() {}, error() {}, warn() {} };

function init(dbPool, logger) {
    log = logger || log;
    repo.init(log);
    return router;
}

const router = express.Router();

function gitCfg() {
    return require('../../config').loadExperienceGitConfig().experience_git || {};
}

/** product/ 目录（仓库工作副本内，路径由配置指定）。 */
function productDir() {
    return path.resolve(repo.workDir(), gitCfg().product_rel_path || 'product');
}

/** 限制在 base 目录内的绝对路径，越界直接拒绝。 */
function safePath(base, rel) {
    const baseDir = path.resolve(base);
    const target = path.resolve(baseDir, rel);
    if (target !== baseDir && !target.startsWith(baseDir + path.sep)) {
        const e = new Error('路径越界');
        e.code = 'INVALID_REPO_PATH';
        throw e;
    }
    return target;
}

function staleOf(sync) {
    if (!sync || !sync.stale) return { stale: false };
    return {
        stale: true,
        sync_warning: '从远端同步失败，以下内容来自本地副本，可能不是最新。'
            + '稍后点刷新重试即可恢复。',
        sync_error: sync.sync_error,
    };
}

// ---------- 发布版本读取（按 revision + cards_sha256 缓存） ----------

let cache = { key: '', data: null };

function loadActive(baseDir) {
    const base = baseDir || productDir();
    const activeFile = safePath(base, 'active.json');
    const active = JSON.parse(fs.readFileSync(activeFile, 'utf8'));
    const revision = String(active.product_knowledge_revision || '');
    const manifestFile = safePath(base, String(active.manifest || ''));
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const key = revision + '|' + String(manifest.cards_sha256 || '');
    if (cache.key === key && cache.data) return cache.data;

    const cardsFile = safePath(path.dirname(manifestFile), 'cards.jsonl');
    const cards = [];
    fs.readFileSync(cardsFile, 'utf8').split('\n').forEach((line, i) => {
        if (!line.trim()) return;
        try {
            cards.push(JSON.parse(line));
        } catch (e) {
            throw new Error(`cards.jsonl 第 ${i + 1} 行解析失败: ${e.message}`);
        }
    });

    cache = {
        key,
        data: {
            revision,
            built_at: manifest.built_at || null,
            products: Array.isArray(manifest.products) ? manifest.products : [],
            card_count: Number(manifest.card_count) || cards.length,
            excluded_card_count: Number(manifest.excluded_card_count) || 0,
            cards,
        },
    };
    return cache.data;
}

// ---------- 纯函数（导出给单测） ----------

/**
 * 统一模块信息：v2 卡带 module_path，v1 卡只有平铺的 module_id。
 * 返回的 module_path_ids 用于「父节点筛选展开子节点」，v1 为空数组。
 */
function moduleInfo(card) {
    const arr = Array.isArray(card.module_path)
        ? card.module_path.filter(p => p && (p.id || p.name || p.name_cn)) : [];
    const ids = arr.map(p => p.id || '').filter(Boolean);
    const labels = arr.map(p => p.name_cn || p.name || p.id || '').filter(Boolean);
    const moduleId = card.module_id || ids[ids.length - 1] || '';
    const moduleTitle = card.module_title || labels[labels.length - 1] || moduleId;
    const label = labels.length ? labels.join(' / ') : moduleTitle;
    return {
        module_id: moduleId,
        module_title: moduleTitle,
        module_path: arr,
        module_label: label,
        module_sort_key: label || moduleId,
        module_level: Number(card.level) || arr.length || 1,
        parent_module_id: card.parent_module_id
            || (ids.length > 1 ? ids[ids.length - 2] : null),
        module_path_ids: ids,
    };
}

function textOf(card) {
    const mi = moduleInfo(card);
    return [
        card.title,
        card.module_id,
        card.knowledge_id,
        mi.module_title,
        mi.module_label,
        ...mi.module_path_ids,
        ...(card.source_statements || []),
    ].join('\n').toLowerCase();
}

function matches(card, opt) {
    // 表头筛选是多选：空数组表示不筛，非空表示命中任一即可
    if (opt.products.length && opt.products.indexOf(card.product_id || '') === -1) return false;
    if (opt.modules.length) {
        const mi = moduleInfo(card);
        // 默认父节点展开子节点；module_mode=exact 时退回旧版精确匹配
        const hit = opt.module_mode === 'exact'
            ? opt.modules.indexOf(mi.module_id) !== -1
            : opt.modules.indexOf(mi.module_id) !== -1
                || mi.module_path_ids.some(id => opt.modules.indexOf(id) !== -1);
        if (!hit) return false;
    }
    if (opt.kinds.length && opt.kinds.indexOf(card.kind || '') === -1) return false;
    if (opt.tokens && opt.tokens.length) {
        const hay = textOf(card);
        if (!opt.tokens.every(t => hay.includes(t))) return false;
    }
    return true;
}

const SORT_KEYS = ['product', 'module', 'title', 'kind', 'approved_at'];

function sortCards(list, sort, order) {
    const dir = order === 'desc' ? -1 : 1;
    const byProduct = (a, b) => String(a.product_id || '').localeCompare(String(b.product_id || ''));
    const byModule = (a, b) => {
        const ma = moduleInfo(a);
        const mb = moduleInfo(b);
        return ma.module_sort_key.localeCompare(mb.module_sort_key, 'zh-Hans-CN')
            || ma.module_id.localeCompare(mb.module_id);
    };
    const byTitle = (a, b) => String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN');
    return list.slice().sort((a, b) => {
        let n = 0;
        if (sort === 'module') n = byModule(a, b) || byProduct(a, b) || byTitle(a, b);
        else if (sort === 'title') n = byTitle(a, b);
        else if (sort === 'kind') n = String(a.kind || '').localeCompare(String(b.kind || '')) || byProduct(a, b);
        else if (sort === 'approved_at') n = (Date.parse(a.approved_at) || 0) - (Date.parse(b.approved_at) || 0);
        else n = byProduct(a, b) || byModule(a, b) || byTitle(a, b);
        return n * dir;
    });
}

function cardSummary(card) {
    const refs = Array.isArray(card.source_refs) ? card.source_refs : [];
    const first = refs[0] || {};
    const firstStmt = (card.source_statements || [])[0] || '';
    const mi = moduleInfo(card);
    return {
        knowledge_id: card.knowledge_id,
        product_id: card.product_id || '',
        module_id: mi.module_id,
        module_title: mi.module_title,
        module_path: mi.module_path,
        module_label: mi.module_label,
        parent_module_id: mi.parent_module_id,
        level: mi.module_level,
        card_role: card.card_role || '',
        content_status: card.content_status || 'filled',
        legacy_module_id: card.legacy_module_id || null,
        kind: card.kind || '',
        title: card.title || '',
        status: card.status || '',
        source_role: card.source_role || '',
        normative_basis: !!card.normative_basis,
        approved_at: card.approved_at || null,
        source_id: first.source_id || '',
        source_count: refs.length,
        statement_count: (card.source_statements || []).length,
        summary: firstStmt.length > 160 ? firstStmt.slice(0, 160) + '…' : firstStmt,
    };
}

/** 模块筛选项：含祖先节点，count 为直接卡片数，total_count 含子节点。 */
function moduleOptions(cards) {
    const map = {};
    for (const card of cards) {
        const mi = moduleInfo(card);
        const path = mi.module_path;
        const ids = mi.module_path_ids;
        if (ids.length) {
            ids.forEach((id, i) => {
                const labels = path.slice(0, i + 1).map(p => p.name_cn || p.name || p.id);
                if (!map[id]) {
                    map[id] = {
                        value: id, label: labels.join(' / '), level: i + 1,
                        parent: i > 0 ? ids[i - 1] : null, path: labels,
                        count: 0, total_count: 0,
                    };
                }
                map[id].total_count += 1;
                if (id === mi.module_id) map[id].count += 1;
            });
        } else if (mi.module_id) {
            if (!map[mi.module_id]) {
                map[mi.module_id] = {
                    value: mi.module_id, label: mi.module_title || mi.module_id,
                    level: 1, parent: null,
                    path: mi.module_title ? [mi.module_title] : [],
                    count: 0, total_count: 0,
                };
            }
            map[mi.module_id].count += 1;
            map[mi.module_id].total_count += 1;
        }
    }
    return Object.keys(map).map(k => map[k]).sort((a, b) =>
        a.label.localeCompare(b.label, 'zh-Hans-CN') || a.value.localeCompare(b.value));
}

function selectedRelease(data, product) {
    if (!product) return data;
    const scope = canonicalProduct(product) || product;
    const cards = data.cards.filter(card => canonicalProduct(card.product_id) === scope);
    // Only published cards have product evidence. The manifest exclusion count is release-wide.
    return { ...data, cards, card_count: cards.length, excluded_card_count: null };
}

function parseListQuery(q) {
    const page = Math.max(parseInt(q.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(q.limit, 10) || 50, 1), 200);
    const sort = SORT_KEYS.includes(q.sort) ? q.sort : 'product';
    const order = q.order === 'desc' ? 'desc' : 'asc';
    const tokens = String(q.search || q.q || '').toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    let filters = {};
    try {
        filters = JSON.parse(q.filters || '{}') || {};
    } catch (e) {
        filters = {};
    }
    const list = (v) => (Array.isArray(v) ? v : (v == null || v === '' ? [] : [v]))
        .map(String).filter(Boolean);
    return {
        page,
        limit,
        sort,
        order,
        tokens,
        products: list(filters.product != null ? filters.product : q.product),
        modules: list(filters.module != null ? filters.module : q.module),
        kinds: list(filters.kind != null ? filters.kind : q.kind),
        module_mode: (filters.module_mode || q.module_mode) === 'exact' ? 'exact' : 'expand',
    };
}

// ---------- 路由 ----------

/** K12 概览：版本、数量、产品/种类分布。 */
router.get('/api/testclaw/product-library/overview',
    identity.requireVerifiedHuman, async (req, res) => {
    try {
        const sync = await repo.ensureClone();
        const data = selectedRelease(loadActive(), req.productCode);
        const productCounts = {};
        const kindCounts = {};
        for (const c of data.cards) {
            productCounts[c.product_id || ''] = (productCounts[c.product_id || ''] || 0) + 1;
            kindCounts[c.kind || ''] = (kindCounts[c.kind || ''] || 0) + 1;
        }
        const options = (obj) => Object.keys(obj).sort()
            .map(id => ({ value: id, count: obj[id] }));
        res.json({
            success: true,
            revision: data.revision,
            built_at: data.built_at,
            card_count: data.card_count,
            excluded_card_count: data.excluded_card_count,
            products: options(productCounts),
            kinds: options(kindCounts),
            modules: moduleOptions(data.cards),
            head: await repo.headCommit(),
            branch: repo.branchName(),
            ...staleOf(sync),
        });
    } catch (e) {
        log.error(`[产品知识库] 概览读取失败: ${e.message}`);
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

/** K13 知识卡列表（服务端筛选/排序/分页）。 */
router.get('/api/testclaw/product-library/cards',
    identity.requireVerifiedHuman, async (req, res) => {
    try {
        const sync = await repo.ensureClone();
        const data = selectedRelease(loadActive(), req.productCode);
        const opt = parseListQuery(req.query);
        const filtered = data.cards.filter(c => matches(c, opt));
        const sorted = sortCards(filtered, opt.sort, opt.order);
        const start = (opt.page - 1) * opt.limit;
        res.json({
            success: true,
            revision: data.revision,
            total: sorted.length,
            page: opt.page,
            limit: opt.limit,
            data: sorted.slice(start, start + opt.limit).map(cardSummary),
            ...staleOf(sync),
        });
    } catch (e) {
        log.error(`[产品知识库] 列表读取失败: ${e.message}`);
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

/** K14 单张知识卡详情。 */
router.get('/api/testclaw/product-library/cards/:knowledgeId',
    identity.requireVerifiedHuman, async (req, res) => {
    try {
        const sync = await repo.ensureClone();
        const data = selectedRelease(loadActive(), req.productCode);
        const card = data.cards.find(c => c.knowledge_id === req.params.knowledgeId);
        if (!card) {
            return res.status(404).json({ success: false, error: 'CARD_NOT_FOUND' });
        }
        res.json({ success: true, revision: data.revision, card, ...staleOf(sync) });
    } catch (e) {
        log.error(`[产品知识库] 详情读取失败: ${e.message}`);
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

/** K15 筛选项：产品、模块、种类（带数量）。 */
router.get('/api/testclaw/product-library/filter-options',
    identity.requireVerifiedHuman, async (req, res) => {
    try {
        const sync = await repo.ensureClone();
        const data = selectedRelease(loadActive(), req.productCode);
        const products = {};
        const kinds = {};
        for (const c of data.cards) {
            const p = c.product_id || '';
            const k = c.kind || '';
            if (p) products[p] = (products[p] || 0) + 1;
            if (k) kinds[k] = (kinds[k] || 0) + 1;
        }
        const options = (obj) => Object.keys(obj).sort()
            .map(id => ({ value: id, count: obj[id] }));
        res.json({
            success: true,
            revision: data.revision,
            products: options(products),
            modules: moduleOptions(data.cards),
            kinds: options(kinds),
            ...staleOf(sync),
        });
    } catch (e) {
        log.error(`[产品知识库] 筛选项读取失败: ${e.message}`);
        res.status(503).json({ success: false, error: e.code || 'REPO_UNAVAILABLE',
                               detail: repo.sanitize(e.message) });
    }
});

module.exports = {
    init,
    // 供单测
    _loadActive: loadActive,
    _selectedRelease: selectedRelease,
    _parseListQuery: parseListQuery,
    _matches: matches,
    _sortCards: sortCards,
    _cardSummary: cardSummary,
    _moduleInfo: moduleInfo,
    _moduleOptions: moduleOptions,
    _productDir: productDir,
    _safePath: safePath,
    _resetCache: () => { cache = { key: '', data: null }; },
};
