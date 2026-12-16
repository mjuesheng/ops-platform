/**
 * skillhub_client.js — 平台侧查询 hub 上的技能版本（经验共享 · 阶段 6）
 *
 * 只做读：拿 workspace 下各技能的当前版本，供派发前与执行机已装版本比对。
 * 真正的安装由执行机侧 cs-cloud skillhub 完成，平台不直接写设备。
 *
 * 认证复用 csc 绑定里的用户 token（auth.json），因为 hub 的 items 接口要求登录态。
 */
const logger = require('../utils/logger');
const cfg = require('../../config');

const log = logger.createLogger('ai');

const ITEMS_API = '/workflow-web/api/items';
// 列表接口不带完整 install 元数据时，用详情接口补（与页面同一个接口）
const ITEM_DETAIL_API = '/workflow-backend/api/items';
// hub 单个 workspace 有 4000+ 技能，必须靠 search 收敛，不能全量翻页
const PAGE_SIZE = 100;

/**
 * 用运行时内建 fetch（Node 18+）。不走 node-fetch：这里只用 GET + 超时，
 * 内建版足够，且不依赖动态 import（Jest 下无法执行）。
 */
function getFetch() {
    return globalThis.fetch;
}

function hubHeaders(token) {
    const c = cfg.loadShenmaConfig();
    const headers = { accept: 'application/json' };
    if (c.costrict_header) headers['x-costrict'] = c.costrict_header;
    if (token) headers['Authorization'] = `Bearer ${token}`;
    return headers;
}

/**
 * 按关键词查条目（分页取完该关键词下的全部结果）。
 * 技能与插件是同一套 hub 条目，用 `type` 区分（skill / plugin）。
 * @param {string} [search] 关键词；不传则列全量（很慢，慎用）
 * @param {string} [type] skill（默认）或 plugin
 * @returns {Promise<Array<{slug:string, version:string, itemType:string}>>}
 */
async function fetchItems(token, workspaceId, opts) {
    const c = cfg.loadShenmaConfig();
    const fetch = getFetch();
    const o = opts || {};
    const maxPage = o.maxPage || 20;
    const type = o.type === 'plugin' ? 'plugin' : 'skill';
    const search = o.search ? `&search=${encodeURIComponent(o.search)}` : '';
    const out = [];
    // 条目接口是公开读，workspace_id 不是必填；有就带上，兼容私有 registry
    const ws = workspaceId ? `workspace_id=${encodeURIComponent(workspaceId)}&` : '';
    for (let page = 1; page <= maxPage; page++) {
        const url = `${c.base_url}${ITEMS_API}?${ws}`
            + `type=${type}&page=${page}&pageSize=${PAGE_SIZE}${search}`;
        const res = await fetch(url, {
            headers: hubHeaders(token),
            timeout: c.http_timeout_ms,
        });
        if (!res.ok) {
            throw new Error(`hub items ${res.status}`);
        }
        const body = await res.json();
        const items = body.items || [];
        out.push(...items);
        if (!body.hasMore || !items.length) break;
    }
    return out;
}

async function listItems(token, workspaceId, opts) {
    const raw = await fetchItems(token, workspaceId, opts);
    const type = (opts && opts.type === 'plugin') ? 'plugin' : 'skill';
    const out = [];
    for (const it of raw) {
        if (it.slug && it.version) {
            out.push({
                slug: it.slug,
                version: it.version,
                itemType: it.itemType || it.item_type || type,
            });
        }
    }
    return out;
}

/**
 * 按 slug 取 hub 条目的完整元数据（含 sourceRepoUrl/ref/gitSha）。
 *
 * git 兜底要的仓库地址以 hub 条目为准，不猜、也不读执行机上的安装产物。
 * 条目接口本身是公开读，token/workspaceId 都可选（有则带上，兼容私有
 * registry）；列表接口正常就带 sourceRepoUrl，没带的再用详情接口补。
 *
 * @param {string} slug
 * @param {{token?:string, workspaceId?:string, type?:string}} [opts]
 * @returns {Promise<object|null>}
 */
async function findItem(slug, opts) {
    const o = opts || {};
    const type = o.type === 'plugin' ? 'plugin' : 'skill';
    const raw = await fetchItems(o.token, o.workspaceId, { ...o, search: slug, type });
    const hit = raw.find(it => it.slug === slug && (it.itemType || it.item_type || type) === type);
    if (!hit) return null;
    if (hit.sourceRepoUrl || !hit.id) return hit;

    const c = cfg.loadShenmaConfig();
    const res = await getFetch()(`${c.base_url}${ITEM_DETAIL_API}/${encodeURIComponent(hit.id)}`, {
        headers: hubHeaders(o.token),
        timeout: c.http_timeout_ms,
    });
    if (!res.ok) return hit;
    const body = await res.json();
    const detail = (body && (body.item || body.data)) || body || {};
    return Object.assign({}, hit, detail);
}

/**
 * 取指定技能在 hub 上的最新版本。
 *
 * 逐个 slug 用 search 精确查：整库 4000+ 条，全量翻页既慢又可能被 maxPage 截断，
 * 而 search 只返回匹配项（slug 本身唯一，正常只命中 1 条）。
 *
 * @param {(string|{slug:string,type?:string})[]} slugs 字符串按技能处理
 * @param {object} [opts] { token, workspaceId }
 * @returns {Promise<Record<string,string>>} slug → version；查不到的 slug 不出现在结果里
 */
async function latestVersions(slugs, opts) {
    const o = opts || {};
    if (!o.token) throw new Error('缺少 shenma token，无法查询 hub 版本');
    if (!o.workspaceId) throw new Error('缺少 workspace_id，无法查询 hub 版本');
    const wanted = (slugs || []).map(it => (
        typeof it === 'string'
            ? { slug: it, type: 'skill' }
            : { slug: it.slug || it.name, type: it.type === 'plugin' ? 'plugin' : 'skill' }
    )).filter(it => it.slug);
    const out = {};
    for (const want of wanted) {
        const items = await listItems(o.token, o.workspaceId, { ...o, search: want.slug, type: want.type });
        // search 是模糊匹配，slug 可能命中别的条目，必须精确比对；
        // 同名同 slug 的技能/插件理论上是两条，类型也要对上，避免把插件版本
        // 当成技能的期望版本。
        const hit = items.find(it => it.slug === want.slug && it.itemType === want.type);
        if (hit) out[want.slug] = hit.version;
    }
    if (wanted.length && !Object.keys(out).length) {
        log.warn(`[skillhub] hub 上未找到条目: ${wanted.map(x => x.slug).join(',')}`);
    }
    return out;
}

/**
 * 判断一个 slug 在 hub 上是技能还是插件（加条目时自动识别类型用）。
 * 先查技能再查插件；同名同 slug 时按技能处理，与旧行为一致。
 * @returns {Promise<{type:string, version:string}|null>}
 */
async function probeItem(slug, opts) {
    const o = opts || {};
    for (const type of ['skill', 'plugin']) {
        const items = await listItems(o.token, o.workspaceId, { ...o, search: slug, type });
        const hit = items.find(it => it.slug === slug && it.itemType === type);
        if (hit) return { type, version: hit.version };
    }
    return null;
}

module.exports = { latestVersions, listItems, probeItem, findItem };
