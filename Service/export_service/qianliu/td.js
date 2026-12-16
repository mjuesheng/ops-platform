/**
 * TD 缺陷平台服务模块
 * 封装 TD 平台的 HTTP API 调用（替代 td_query.py）
 */

const https = require('https');
const http = require('http');
const path = require('path');
const fs = require('fs');
const logger = require('../../utils/logger');
const log = logger.createLogger('td_client');

// ==================== 配置 ====================

const SESSION_FILE = path.join(__dirname, '../../../config/td_session.json');
const GATEWAY_BASE = 'https://qianliu-gateway.sangfor.com/td';
const DIRECT_BASE = 'https://td.sangfor.com';

const HTTP_HEADERS = {
  'Accept': 'application/json, text/plain, */*',
  'Content-Type': 'application/json;charset=UTF-8',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
};

// ==================== Session 管理 ====================

function loadSession() {
  if (!fs.existsSync(SESSION_FILE)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(SESSION_FILE, 'utf8'));
  } catch (err) {
    log.warn('[td] 读取 td_session.json 失败:', err.message);
    return null;
  }
}

function saveSession(data) {
  try {
    fs.writeFileSync(SESSION_FILE, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    log.error('[td] 写入 td_session.json 失败:', err.message);
  }
}

// ==================== HTTP 请求封装 ====================

function httpRequest(options, body) {
  return new Promise((resolve, reject) => {
    const client = options.baseUrl.startsWith('https://') ? https : http;
    const req = client.request(options, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() });
        } catch {
          reject(new Error('Failed to parse response'));
        }
      });
    });
    req.on('error', reject);
    req.setTimeout(60000, () => {
      req.destroy();
      reject(new Error('Request timeout'));
    });
    if (body) req.write(body);
    req.end();
  });
}

function tdRequest(baseUrl, path, method, query, body, session) {
  const fullUrl = baseUrl + '/' + path.replace(/^\//, '');
  const urlObj = new URL(fullUrl);
  if (query) {
    Object.entries(query).forEach(([k, v]) => urlObj.searchParams.set(k, v));
  }
  const isHttps = baseUrl.startsWith('https://');
  const options = {
    hostname: urlObj.hostname,
    port: urlObj.port || (isHttps ? 443 : 80),
    path: urlObj.pathname + urlObj.search,
    method,
    headers: { ...HTTP_HEADERS },
  };

  // 认证头
  if (session.auth_mode === 'API Token' && session.api_token) {
    options.headers['token'] = session.api_token;
  } else {
    // JWT Cookie
    const cookieObj = session.cookie || {};
    const cookieKey = cookieObj.key || 'ep_jwt_token';
    const cookieValue = cookieObj.value || '';
    if (cookieValue) {
      options.headers['Cookie'] = `${cookieKey}=${cookieValue}`;
      options.headers['Origin'] = DIRECT_BASE;
      options.headers['Referer'] = DIRECT_BASE + '/';
    }
  }
  if (session.product_id) {
    options.headers['PRODUCT-ID'] = String(session.product_id);
  }

  if (body) {
    options.headers['Content-Length'] = Buffer.byteLength(body);
  }

  return httpRequest(options, body);
}

// ==================== 核心 API ====================

/**
 * 连接 TD（设置认证凭据）
 */
async function connect(token, productId) {
  const session = require('http').Agent ? {} : {};
  // 简化的连接逻辑：直接写 session 文件
  const isNewSession = loadSession() === null;

  // 验证 token 类型
  const stripped = token.trim();
  let authMode = 'JWT';
  let baseUrl = DIRECT_BASE;
  let apiToken = null;

  if (stripped.startsWith('eyJ') && stripped.includes('.') && stripped.length > 50) {
    // JWT token
    authMode = 'JWT';
    baseUrl = DIRECT_BASE;
  } else if (stripped.length === 36 && stripped.split('-').length === 5) {
    // API Token (UUID)
    authMode = 'API Token';
    baseUrl = GATEWAY_BASE;
    apiToken = stripped;
  } else {
    // 完整 Cookie 字符串
    authMode = 'JWT';
    baseUrl = DIRECT_BASE;
  }

  const newConfig = {
    auth_mode: authMode,
    product_id: productId || loadSession()?.product_id,
    cookie: { key: 'ep_jwt_token', value: stripped },
    default_filters: { ...((loadSession() || {}).default_filters || {}) },
  };

  if (authMode === 'API Token') {
    newConfig.api_token = stripped;
    delete newConfig.cookie;
  }

  saveSession(newConfig);
  log.info('[td] connect: auth_mode=' + authMode + ', base_url=' + baseUrl);
  return { success: true, auth_mode: authMode, base_url: baseUrl };
}

/**
 * 断开 TD 连接
 */
function disconnect() {
  try {
    if (fs.existsSync(SESSION_FILE)) fs.unlinkSync(SESSION_FILE);
  } catch {}
  return { success: true };
}

/**
 * 搜索缺陷列表
 * @param {Object} params
 * @param {string} params.keyword - 标题关键词（模糊）
 * @param {string} params.version - 版本名（精确）
 * @param {string} params.severity - 严重程度 (severity1-4)
 * @param {string} params.status - 状态
 * @param {string} params.assignee - 指派人（模糊）
 * @param {string} params.creator - 创建人
 * @param {string} params.startDate - 开始日期 YYYY-MM-DD
 * @param {number} params.pageNo - 页码
 * @param {number} params.pageSize - 每页数量
 */
async function searchDefects(params) {
  const session = loadSession();
  if (!session) {
    return { success: false, error: 'TD 未登录' };
  }

  if (params.productId != null) session.product_id = params.productId;
  const { keyword, version, severity, status, assignee, creator, startDate, pageNo, pageSize } = params;
  const defFilters = session.default_filters || {};

  // 默认值回退
  const kw = keyword || defFilters.keyword || '';
  const ver = version || defFilters.version || '';
  const sev = severity || '';
  const st = status || '';
  const asn = assignee || '';

  const query = {
    product_id: session.product_id,
    page_no: pageNo || 1,
    page_size: pageSize || 50,
    query_conditions: {
      and: { fields: {} },
      or: { fields: {} },
      not: { fields: {} },
    },
  };

  if (kw) query.query_conditions.or.fields.summary = '*' + kw + '*';
  if (ver) query.query_conditions.and.fields.td_v2_version = ver;
  if (sev) query.query_conditions.and.fields.severity = sev;
  if (st) query.query_conditions.and.fields.workflow_name = st;
  if (asn) query.query_conditions.or.fields['assigner.display_name'] = '*' + asn + '*';

  const baseUrl = session.auth_mode === 'API Token' ? GATEWAY_BASE : DIRECT_BASE;
  const body = JSON.stringify(query);
  let resp;

  // 最多重试 3 次
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      resp = await tdRequest(baseUrl, 'defect/es/es_search_by_fields', 'POST', null, body, session);
      if (resp.status >= 200 && resp.status < 300) break;
      log.warn('[td] search attempt ' + (attempt + 1) + ' failed, status=' + resp.status);
    } catch (err) {
      log.warn('[td] search attempt ' + (attempt + 1) + ' error:', err.message);
    }
    if (attempt < 2) await sleep(2000);
  }

  if (!resp || resp.status < 200 || resp.status >= 300) {
    return { success: false, error: 'Request failed with status ' + (resp?.status || 'unknown') };
  }

  let apiResult;
  try { apiResult = JSON.parse(resp.body); } catch {
    return { success: false, error: 'Failed to parse TD response' };
  }

  if (!apiResult.success) {
    return { success: false, error: JSON.stringify(apiResult) };
  }

  const rows = (apiResult.data || {}).rows || [];
  const total = (apiResult.data || {}).total || rows.length;

  // 后处理过滤：日期
  let filtered = rows;
  if (startDate) {
    filtered = filtered.filter(r => {
      const t = (r.fields?.create_at || '').slice(0, 10);
      return t >= startDate;
    });
  }

  // 后处理过滤：创建人
  const creators = creator ? [creator] : (defFilters.creators || []);
  if (creators.length > 0) {
    filtered = filtered.filter(r => {
      const creatorName = (r.fields?.creator || {}).display_name || '';
      return creators.includes(creatorName);
    });
  }

  const items = filtered.map(r => ({
    key: String(r.fields?.key || ''),
    summary: r.fields?.summary || '',
    severity: (r.fields?.severity || {}).key || '',
    status: r.fields?.workflow_name || '',
    assigner: (r.fields?.assigner || {}).display_name || '',
    creator: (r.fields?.creator || {}).display_name || '',
    responsible_person: (r.fields?.responsible_person || {}).display_name || '',
    department: (r.fields?.custom_field_10521 || {}).name || '',
    version: (r.fields?.td_v2_version || {}).name || '',
    create_time: (r.fields?.create_at || '').slice(0, 10),
  }));

  return { success: true, data: items, ...(params.productId != null ? { sourceTotal: Number(total) } : {}), total: items.length, page: pageNo, page_size: pageSize };
}

/**
 * 通过 TD 号查询详情
 */
async function getDefectByKey(tdKey) {
  const session = loadSession();
  if (!session) return { success: false, error: 'TD 未登录' };

  const baseUrl = session.auth_mode === 'API Token' ? GATEWAY_BASE : DIRECT_BASE;
  const resp = await tdRequest(baseUrl, 'defect/by_key/' + tdKey, 'GET', null, null, session);

  if (resp.status < 200 || resp.status >= 300) {
    return { success: false, error: 'HTTP ' + resp.status };
  }

  let apiResult;
  try { apiResult = JSON.parse(resp.body); } catch {
    return { success: false, error: 'Parse error' };
  }

  if (!apiResult.success) return { success: false, error: JSON.stringify(apiResult) };

  const data = apiResult.data;
  const f = data.fields || {};
  return {
    success: true,
    data: {
      id: data.id,
      key: String(f.key || tdKey),
      summary: f.summary || '',
      severity: (f.severity || {}).key || '',
      status: f.workflow_name || '',
      assigner: (f.assigner || {}).display_name || '',
      version: f.version_name || '',
      ipd_project: f.ipd_project_name || '',
      create_time: (f.create_at || data.create_time || '').slice(0, 10),
      desc: f.desc || '',
    },
  };
}

/**
 * 获取产品列表
 */
async function listProducts(keyword) {
  const session = loadSession();
  if (!session) return { success: false, error: 'TD 未登录' };

  const baseUrl = session.auth_mode === 'API Token' ? GATEWAY_BASE : DIRECT_BASE;
  const queryParams = keyword ? { keyword } : undefined;
  const resp = await tdRequest(baseUrl, 'product', 'GET', queryParams, null, session);

  if (resp.status < 200 || resp.status >= 300) {
    return { success: false, error: 'HTTP ' + resp.status };
  }

  let apiResult;
  try { apiResult = JSON.parse(resp.body); } catch {
    return { success: false, error: 'Parse error' };
  }

  if (!apiResult.success) return { success: false, error: JSON.stringify(apiResult) };

  const data = apiResult.data || [];
  const items = data.map(p => ({ id: p.id, name: p.name || '' }));
  return { success: true, data: items, total: items.length };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

module.exports = {
  connect,
  disconnect,
  searchDefects,
  getDefectByKey,
  listProducts,
};
