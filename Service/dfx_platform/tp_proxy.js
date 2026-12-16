'use strict';

/**
 * 千流 TP（tp.sangfor.com）API 代理模块
 * 把千流测试平台的 case_tree / cases / case / case_history / plan_tree / plan_statistics /
 * execution_by_user / plan_stats_by_path 接口封装成本地 HTTP 路由，前端不直接调千流。
 *
 * 配置：config/tp_proxy.yaml（token / projectId / versionId / baseUrl）
 */

const fs = require('fs');
const path = require('path');
const https = require('https');
const { URL } = require('url');
const logger = require('../utils/logger');
const log = logger.log || logger.default || console;

// ── 配置（独立 yaml，避免改动 config/index.js 的加载机制）─────
const CFG_PATH = path.join(__dirname, '../../config/tp_proxy.yaml');
function loadConfig() {
  try {
    const raw = fs.readFileSync(CFG_PATH, 'utf-8');
    // 简易 yaml 解析（避免依赖 js-yaml 重复 require 风险，直接走 config 模块）
    const yaml = require('js-yaml');
    return yaml.load(raw) || {};
  } catch (e) {
    log.warn && log.warn('[tp_proxy] 配置加载失败: ' + e.message);
    return {};
  }
}

const CFG = loadConfig();
function createProxy(settings, scoped) {
  const TP_BASE_URL = settings.baseUrl || 'https://tp.sangfor.com';
  const API_BASE    = `${TP_BASE_URL}/api/v1`;
  const TOKEN       = settings.token;
  const PROJECT_ID  = settings.projectId || settings.project_id;
  const VERSION_ID  = settings.versionId || settings.version_id;

  if (!TOKEN || !PROJECT_ID || !VERSION_ID) {
    log.warn && log.warn('[tp_proxy] 千流配置不完整，请在 config/tp_proxy.yaml 配置 token / projectId / versionId');
  }

  // ── HTTP 请求封装（支持重定向） ─────────────────────────────
  function doRequest(urlStr, method, payload, { omitProjectId = false, customVid = null } = {}, redirectCount = 0) {
    return new Promise((resolve, reject) => {
      if (redirectCount > 5) return reject(new Error('重定向次数过多'));
      const parsed = new URL(urlStr);
      const isHttps = parsed.protocol === 'https:';
      const lib = isHttps ? https : require('http');
      const headers = {
        'token': TOKEN,
        'version-id': String(customVid != null ? customVid : VERSION_ID),
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      };
      if (!omitProjectId) headers['project-id'] = String(PROJECT_ID);
      const options = {
        hostname: parsed.hostname,
        ...(parsed.port ? { port: Number(parsed.port) } : {}),
        path: parsed.pathname + parsed.search,
        method,
        headers,
      };
      const req = lib.request(options, (res) => {
        if (res.statusCode === 301 || res.statusCode === 302) {
          const loc = res.headers.location;
          if (!loc) return reject(new Error('重定向缺少 Location 头'));
          res.resume();
          const target = new URL(loc, parsed);
          if (target.origin !== parsed.origin) return reject(new Error('千流重定向地址与配置的服务不一致'));
          resolve(doRequest(target.href, method, payload, { omitProjectId, customVid }, redirectCount + 1));
          return;
        }
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode >= 400) {
            reject(new Error(`千流返回 ${res.statusCode}: ${body.slice(0, 300)}`));
            return;
          }
          try { resolve(JSON.parse(body)); }
          catch (e) { reject(new Error(`千流返回非 JSON: ${body.slice(0, 200)}`)); }
        });
      });
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  // ── GET / POST 便捷方法 ───────────────────────────────────
  // vid 覆盖：单次请求用其他 versionId（前端切版本时使用）
  function get(p, { vid } = {}) {
    const path = vid != null ? p.replace(`/versions/${VERSION_ID}/`, `/versions/${vid}/`) : p;
    return doRequest(API_BASE + path, 'GET', null, vid != null ? { customVid: vid } : {});
  }
  function post(p, body, opts = {}) {
    const vid = opts.vid;
    const path = vid != null ? p.replace(`/versions/${VERSION_ID}/`, `/versions/${vid}/`) : p;
    return doRequest(API_BASE + path, 'POST', JSON.stringify(body || {}), vid != null ? { customVid: vid, ...opts } : opts);
  }

  // ── 用例相关 ───────────────────────────────────────────────

  /**
   * 列目录树子节点（folder）
   * GET /api/v1/versions/{vid}/case_tree/?node_id={dir_code}
   * node_id=-1 表示根目录
   */
  async function getCaseTree(nodeId, { vid } = {}) {
    const r = await get(`/versions/${VERSION_ID}/case_tree/?node_id=${encodeURIComponent(nodeId)}&version_id=${vid || VERSION_ID}&{}&_=${Date.now()}`, { vid });
    return Array.isArray(r) ? r : (r && r.data) || [];
  }

  /**
   * 列目录下用例（分页）
   * POST /api/v1/versions/{vid}/cases/search/  body: { path_list, sortBy, order, page_size, page, last_run_at, create_at, node_id, case_code }
   * 注意：千流网关对这个 endpoint 有限制，需要 omitProjectId（不带 project-id 头）
   */
  async function getCasesByDir(dirCodes, { page = 1, pageSize = 50, sortBy = 'create_at', order = false, vid } = {}) {
    const body = {
      path_list: Array.isArray(dirCodes) ? dirCodes : [dirCodes],
      sortBy,
      order,
      page_size: pageSize,
      page,
      last_run_at: '',
      create_at: '',
      node_id: -1,
      case_code: '',
    };
    return post(`/versions/${VERSION_ID}/cases/search/`, body, { vid });
  }

  /**
   * 用例详情
   * GET /api/v1/versions/{vid}/cases/{id}/
   */
  async function getCase(caseId, { vid } = {}) {
    return get(`/versions/${VERSION_ID}/cases/${caseId}/`, { vid });
  }

  /**
   * 用例搜索（按 case_code 关键词，在 version_id 范围内全局搜）
   */
  async function searchCases(keyword, { page = 1, pageSize = 50, sortBy = 'create_at', order = false, vid } = {}) {
    const body = {
      path_list: ['-1'],
      sortBy,
      order,
      page_size: pageSize,
      page,
      last_run_at: '',
      create_at: '',
      node_id: -1,
      case_code: keyword,
    };
    return post(`/versions/${VERSION_ID}/cases/search/`, body, { vid });
  }

  /**
   * 用例修改历史
   * GET /api/v1/versions/{vid}/cases/{id}/modification/
   */
  async function getCaseHistory(caseId, { vid } = {}) {
    return get(`/versions/${VERSION_ID}/cases/${caseId}/modification/`, { vid });
  }

  // ── Plan / 测试任务相关 ─────────────────────────────────────

  /**
   * 列版本（按 projectId）
   * GET /api/v1/versions/?project_id={pid}
   * 前端切版本用，返回所有版本元信息（id/name/status）
   */
  async function getVersions(projectId = PROJECT_ID) {
    const r = await get(`/versions/?project_id=${projectId}&page=1&page_size=1000`);
    if (Array.isArray(r)) return r;
    if (r && Array.isArray(r.results)) return r.results;
    if (r && Array.isArray(r.data)) return r.data;
    return [];
  }

  /**
   * 列 Plan 树（folder + plan 节点）
   * POST /api/v1/versions/{vid}/plan_tree/?node_id={id}  body: {}
   * node_id=0 表示根
   */
  async function getPlanTree(nodeId, { vid } = {}) {
    const r = await post(`/versions/${VERSION_ID}/plan_tree/?node_id=${encodeURIComponent(nodeId)}&version_id=${vid || VERSION_ID}`, {}, { vid });
    return Array.isArray(r) ? r : (r && r.data) || [];
  }

  /**
   * 列 Plan 元信息（plan_id → name/status/creator/assign_to/duration/progress）
   * GET /api/v1/plans/?version_id={vid}&projectId={pid}
   * 返回所有 Plan 完整元信息（含 creator/assign_to/duration/progress/ipd 信息）
   */
  async function getPlanList({ vid } = {}) {
    const url = vid != null
      ? `/plans/?version_id=${vid}&projectId=${PROJECT_ID}`
      : `/plans/?version_id=${VERSION_ID}&projectId=${PROJECT_ID}`;
    return get(url, { vid });
  }

  /**
   * 单个 Plan 元信息
   * GET /api/v1/plans/{planId}/
   */
  async function requirePlan(planId, vid) {
    await requireVersion(vid);
    const list = await getPlanList({ vid });
    const rows = Array.isArray(list) ? list : list?.results || list?.data?.results || list?.data || [];
    if (!Array.isArray(rows) || !rows.some(row => String(row.plan_id ?? row.id) === String(planId))) {
      throw Object.assign(new Error('当前产品版本中找不到该测试任务'), { status: 404 });
    }
  }
  async function getPlan(planId, { vid } = {}) {
    if (scoped) await requirePlan(planId, vid);
    return get(`/plans/${planId}/`, { vid });
  }
  let versions;
  let checkedAt = 0;
  async function requireVersion(vid) {
    if (!scoped || vid == null || String(vid) === String(VERSION_ID)) return;
    if (!versions || Date.now() - checkedAt > 60000) {
      versions = new Set((await getVersions()).map(row => String(row.id)));
      checkedAt = Date.now();
    }
    if (!versions.has(String(vid))) throw Object.assign(new Error('版本不属于当前产品的千流项目'), { status: 409 });
  }


  /**
   * 按执行人查执行明细
   */
  async function getExecutionByUser({ dateRange = 'all', planName = '' } = {}) {
    const now = new Date();
    const pad = d => String(d).padStart(2, '0');
    const fmt = dt => `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())}`;
    let dateFilter = null;
    if (dateRange === 'today') {
      dateFilter = { gte: fmt(now), lte: fmt(now) };
    } else if (dateRange === 'week') {
      const weekStart = new Date(now);
      weekStart.setDate(now.getDate() - 6);
      dateFilter = { gte: fmt(weekStart), lte: fmt(now) };
    }
    const body = {
      projectId: Number(PROJECT_ID),
      versionId: Number(VERSION_ID),
      dateFilter,
      planName,
      isDesc: true,
    };
    return post('/execution_by_user/', body);
  }

  /**
   * 按 plan path 查统计
   * GET /api/v1/plan_stats_by_path/?path=...
   */
  async function getPlanStatsByPath(planPath) {
    return get(`/plan_stats_by_path/?path=${encodeURIComponent(planPath)}&version_id=${VERSION_ID}`);
  }

  return {
    projectId: String(PROJECT_ID),
    defaultVersionId: Number(VERSION_ID),
    requireVersion,
    requirePlan,
    getCaseTree,
    getCasesByDir,
    getCase,
    searchCases,
    getCaseHistory,
    getVersions,
    getPlanTree,
    getPlanList,
    getPlan,
    getExecutionByUser,
    getPlanStatsByPath,
  };
}
const legacy = createProxy(CFG, false);
const proxies = new Map();
function forProduct(code) {
  if (!code) return legacy;
  if (!proxies.has(code)) {
    const mapping = CFG.productProjects?.[code] || (code === 'hci' ? CFG : null);
    if (!mapping?.projectId || !mapping?.versionId) {
      throw Object.assign(new Error('请在 config/tp_proxy.yaml 的 productProjects 中配置该产品的 projectId 和 versionId'), { status: 409 });
    }
    proxies.set(code, createProxy({ ...CFG, ...mapping }, true));
  }
  return proxies.get(code);
}
module.exports = { ...legacy, forProduct };
