/**
 * 硬件管理 API 客户端
 *
 * 数据来源：硬件信息平台 REST API（配置见 config/hardware_api.yaml）
 * - 登录：POST /api/v1/auth/login（form: username/password）获取 Bearer token，过期前自动续期，401 时重登一次
 * - 列表：GET /api/v1/environments|nodes|servers|users|external-storages，按 page/page_size 分页拉取全量
 * - 组件：GET /api/v1/servers/{server_id}/components 返回 { server_id, components: {...} }
 * - 全量数据集按 cache_ttl_ms 缓存并合并并发请求；过期后先返回旧缓存并后台刷新；写操作后自动失效
 *
 * 调用方一般不直接使用本模块，而是通过 export_service/hardware_db.js 的旧库字段契约访问。
 */

const config = require('../../config');
const logger = require('../utils/logger');
const log = logger.createLogger('hardware-api');

const REQUEST_TIMEOUT_MS_DEFAULT = 10000;
const CACHE_TTL_MS_DEFAULT = 10000;
const PAGE_SIZE_DEFAULT = 500;
const TOKEN_REFRESH_SKEW_MS = 60000;
const TOKEN_FALLBACK_TTL_MS = 30 * 60 * 1000;
const MAX_PAGES = 1000;
const PAGINATION_CONCURRENCY = 3;
const RETRY_COUNT = 2;
const RETRY_DELAY_MS = 500;
const PAGE_SIZE_OVERRIDES = { servers: 100, components: 500 };
const LIST_CACHE_TTL_MS = {
  environments: 30000,
  nodes: 120000,
  servers: 60000,
  users: 60000,
  external_storages: 60000,
  components: 300000
};

let tokenCache = null; // { token, expiresAt }
let tokenPromise = null;
let datasetCache = null; // { expiresAt, promise, resolved, refresh }
const componentsCache = new Map(); // serverId -> { expiresAt, promise }

function getConfig() {
  if (typeof config.loadHardwareApiConfig === 'function') {
    return config.loadHardwareApiConfig() || {};
  }
  return {};
}

function getTimeoutMs() {
  const value = Number(getConfig().timeout_ms);
  return Number.isFinite(value) && value > 0 ? value : REQUEST_TIMEOUT_MS_DEFAULT;
}

function getPageSize() {
  const value = Number(getConfig().page_size);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : PAGE_SIZE_DEFAULT;
}

function getCacheTtlMs() {
  const value = Number(getConfig().cache_ttl_ms);
  return Number.isFinite(value) && value >= 0 ? value : CACHE_TTL_MS_DEFAULT;
}

function buildUrl(path, params) {
  const baseUrl = String(getConfig().base_url || '').replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('硬件 API 未配置 base_url（config/hardware_api.yaml）');
  }
  const url = new URL(baseUrl + path);
  if (params) {
    for (const [key, value] of Object.entries(params)) {
      if (value !== undefined && value !== null) {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return url;
}

/**
 * 带超时的请求：超时覆盖连接与响应体读取全过程
 * @returns {Promise<{ ok: boolean, status: number, text: string }>}
 */
async function fetchWithTimeout(url, options = {}) {
  const timeoutMs = getTimeoutMs();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const text = await res.text();
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    if (controller.signal.aborted || (err && err.name === 'AbortError')) {
      throw new Error(`硬件 API 请求超时(${timeoutMs}ms): ${url.pathname}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function decodeJwtExp(token) {
  try {
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.exp === 'number' ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

function errorDetailFromText(text) {
  if (!text) return '';
  try {
    const data = JSON.parse(text);
    if (data && typeof data.detail === 'string') return data.detail;
    if (data && data.detail !== undefined) return JSON.stringify(data.detail);
    return text.slice(0, 300);
  } catch {
    return text.slice(0, 300);
  }
}

async function login() {
  const cfg = getConfig();
  const form = new URLSearchParams({ username: String(cfg.username || ''), password: String(cfg.password || '') });
  const url = buildUrl('/api/v1/auth/login');
  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form.toString()
  });
  const text = res.text;
  if (!res.ok) {
    throw new Error(`硬件 API 登录失败 (HTTP ${res.status}): ${errorDetailFromText(text)}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('硬件 API 登录响应不是 JSON');
  }
  if (!data || !data.access_token) {
    throw new Error('硬件 API 登录响应缺少 access_token');
  }
  const exp = decodeJwtExp(data.access_token);
  tokenCache = { token: data.access_token, expiresAt: exp || (Date.now() + TOKEN_FALLBACK_TTL_MS) };
  return tokenCache.token;
}

async function getToken() {
  if (tokenCache && tokenCache.expiresAt - Date.now() > TOKEN_REFRESH_SKEW_MS) {
    return tokenCache.token;
  }
  if (!tokenPromise) {
    tokenPromise = login().finally(() => { tokenPromise = null; });
  }
  return tokenPromise;
}

/**
 * 发送已鉴权请求；401 时清除 token 重试一次
 * @param {string} method HTTP 方法
 * @param {string} path API 路径
 * @param {object} options { params, body }
 */
async function request(method, path, { params, body, pageSize } = {}) {
  const url = buildUrl(path, params);
  const baseHeaders = { Accept: 'application/json' };
  if (body !== undefined) baseHeaders['Content-Type'] = 'application/json';

  const doFetch = async () => {
    const token = await getToken();
    return fetchWithTimeout(url, {
      method,
      headers: { ...baseHeaders, Authorization: `Bearer ${token}` },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  };

  const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
  let res;
  for (let attempt = 0; ; attempt += 1) {
    try {
      res = await doFetch();
      if (res.status === 401) {
        tokenCache = null;
        res = await doFetch();
      }
      if (res.status >= 500 && attempt < RETRY_COUNT) {
        await sleep(RETRY_DELAY_MS * (attempt + 1));
        continue;
      }
      break;
    } catch (err) {
      if (attempt < RETRY_COUNT) {
        await sleep(RETRY_DELAY_MS * (attempt + 1));
        continue;
      }
      throw err;
    }
  }
  const text = res.text;
  if (!res.ok) {
    throw new Error(`硬件 API ${method} ${path} 失败 (HTTP ${res.status}): ${errorDetailFromText(text)}`);
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`硬件 API ${method} ${path} 响应不是 JSON`);
  }
}

function resolvePageSize(path) {
  const base = String(path || '');
  for (const [key, value] of Object.entries(PAGE_SIZE_OVERRIDES)) {
    if (base.endsWith(`/${key}`)) return value;
  }
  return getPageSize();
}

async function fetchAllPages(path, params = {}) {
  const pageSize = resolvePageSize(path);
  const fetchPage = async (page) => {
    const data = await request('GET', path, { params: { ...params, page, page_size: pageSize }, pageSize });
    const list = Array.isArray(data) ? data : (Array.isArray(data && data.items) ? data.items : []);
    const total = data ? Number(data.total) : NaN;
    return { list, total };
  };
  const first = await fetchPage(1);
  const items = [...first.list];
  const total = first.total;
  if (!first.list.length || first.list.length < pageSize) return items;
  if (Number.isFinite(total)) {
    const totalPages = Math.ceil(total / pageSize);
    if (totalPages <= 1) return items;
    const pages = [];
    for (let p = 2; p <= totalPages && p <= MAX_PAGES; p += 1) pages.push(p);
    for (let i = 0; i < pages.length; i += PAGINATION_CONCURRENCY) {
      const batch = pages.slice(i, i + PAGINATION_CONCURRENCY);
      const results = await Promise.all(batch.map(p => fetchPage(p)));
      for (const r of results) items.push(...r.list);
    }
    return items;
  }
  let page = 2;
  let last = first;
  while (last.list.length >= pageSize && page <= MAX_PAGES) {
    last = await fetchPage(page);
    items.push(...last.list);
    page += 1;
  }
  return items;
}

/**
 * 加载全量数据集（environment/node/server/user），带 TTL 缓存与并发合并
 * @returns {Promise<{environments: object[], nodes: object[], servers: object[], users: object[]}>}
 */
let nodesCache = null; // { expiresAt, promise }

const NODES_STALE_TTL_MS = 30 * 60 * 1000;

function loadNodesCached() {
  const ttl = LIST_CACHE_TTL_MS.nodes || getCacheTtlMs();
  if (nodesCache && nodesCache.expiresAt > Date.now()) {
    return nodesCache.promise;
  }
  const stale = nodesCache && nodesCache.promise ? nodesCache.promise.catch(() => null) : Promise.resolve(null);
  const promise = fetchAllPages('/api/v1/nodes');
  if (ttl > 0) {
    nodesCache = { expiresAt: Date.now() + ttl, promise };
    promise.catch(() => {
      // 硬件 API /api/v1/nodes 偶发 30s+ 超时：刷新失败时退回最近一次成功数据，避免整页 500
      if (nodesCache && nodesCache.promise === promise) {
        nodesCache = null;
      }
    });
  }
  return promise.catch(async (err) => {
    const prev = await stale;
    if (Array.isArray(prev)) {
      if (ttl > 0) {
        // 保留陈旧数据 30 分钟，避免每次请求都重拉失败的 nodes 接口
        nodesCache = { expiresAt: Date.now() + NODES_STALE_TTL_MS, promise: Promise.resolve(prev) };
      }
      log.warn(`[硬件API] /api/v1/nodes 刷新失败，使用陈旧缓存: ${err.message}`);
      return prev;
    }
    throw err;
  });
}

/**
 * 拉取全量数据集（environment/node/server/user）
 * @returns {Promise<{environments: object[], nodes: object[], servers: object[], users: object[]}>}
 */
function fetchDatasets() {
  return (async () => {
    const [environments, nodes, servers, users] = await Promise.all([
      fetchAllPages('/api/v1/environments'),
      loadNodesCached(),
      fetchAllPages('/api/v1/servers'),
      fetchAllPages('/api/v1/users')
    ]);
    return { environments, nodes, servers, users };
  })();
}

function makeDatasetCacheEntry(ttl, promise, resolved) {
  return { expiresAt: Date.now() + ttl, promise, resolved, refresh: null };
}

/**
 * 加载全量数据集（environment/node/server/user），并发合并
 * 缓存有效期内复用结果；过期后先返回旧缓存并后台刷新（stale-while-revalidate），
 * 刷新失败保留旧缓存、下次请求重试；无缓存时等待首次加载。
 * @returns {Promise<{environments: object[], nodes: object[], servers: object[], users: object[]}>}
 */
function loadDatasets() {
  const ttl = getCacheTtlMs();
  const now = Date.now();
  if (ttl <= 0) {
    return fetchDatasets();
  }

  const cache = datasetCache;
  if (cache) {
    if (cache.expiresAt > now || !cache.resolved) {
      return cache.promise;
    }
    if (!cache.refresh) {
      const refresh = fetchDatasets()
        .then((ds) => {
          if (datasetCache === cache) {
            datasetCache = makeDatasetCacheEntry(ttl, Promise.resolve(ds), true);
          }
          return ds;
        })
        .catch((err) => {
          log.warn(`[硬件管理 API] 数据集后台刷新失败，继续使用旧缓存: ${err.message}`);
        })
        .finally(() => {
          if (datasetCache === cache) cache.refresh = null;
        });
      cache.refresh = refresh;
    }
    return cache.promise;
  }

  const entry = { expiresAt: now + ttl, resolved: false, refresh: null, promise: null };
  entry.promise = fetchDatasets().then(
    (ds) => {
      entry.resolved = true;
      return ds;
    },
    (err) => {
      if (datasetCache === entry) datasetCache = null;
      throw err;
    }
  );
  datasetCache = entry;
  return entry.promise;
}

/**
 * 加载全部外部存储
 */
function fetchExternalStorages() {
  return fetchAllPages('/api/v1/external-storages');
}

/**
 * 加载单个服务器的硬件组件（cpu/memory/disk/nic/gpu/hba/power/raid/ex_storage），带 TTL 缓存
 */
function fetchServerComponents(serverId) {
  const key = String(serverId);
  const ttl = getCacheTtlMs();
  if (componentsCache.has(key)) {
    const cached = componentsCache.get(key);
    if (cached.expiresAt > Date.now()) return cached.promise;
    componentsCache.delete(key);
  }
  const promise = (async () => {
    const data = await request('GET', `/api/v1/servers/${encodeURIComponent(key)}/components`);
    const comps = (data && data.components) || {};
    const pick = (name) => (Array.isArray(comps[name]) ? comps[name] : []);
    return {
      cpu: pick('cpu'),
      memory: pick('memory'),
      disk: pick('disk'),
      nic: pick('nic'),
      gpu: pick('gpu'),
      hba: pick('hba'),
      power: pick('power'),
      raid: pick('raid'),
      ex_storage: pick('ex_storage')
    };
  })();
  if (ttl > 0) {
    componentsCache.set(key, { expiresAt: Date.now() + ttl, promise });
    promise.catch(() => { componentsCache.delete(key); });
  }
  return promise;
}

/**
 * 清空数据集与组件缓存（token 保留）
 */
function invalidateDataCache() {
  datasetCache = null;
  nodesCache = null;
  componentsCache.clear();
}

/**
 * 更新环境字段（PATCH /api/v1/environments/{env_id}），成功后清空数据集缓存
 */
async function updateEnvironment(envId, body) {
  const data = await request('PATCH', `/api/v1/environments/${encodeURIComponent(String(envId))}`, { body });
  invalidateDataCache();
  return data;
}

/**
 * 清空 token 与缓存（配置变更/测试用）
 */
function resetCache() {
  tokenCache = null;
  tokenPromise = null;
  invalidateDataCache();
}

module.exports = {
  loadDatasets,
  loadNodesCached,
  fetchExternalStorages,
  fetchServerComponents,
  updateEnvironment,
  resetCache,
  request
};
