'use strict';

/**
 * 深信服 TD 缺陷管理系统 API 客户端
 * 支持多平台：td (example.internal) 和 cstd (example.internal)
 * 统一通过网关 token 认证，从 ~/.qianliu/config.json 的 qianliu-gateway.token 读取
 * 格式: {"qianliu-gateway":{"token":"<REDACTED>"}}
 * 写操作前自动调用 sessions/current 接口推导当前用户，无需手动配置
 */

const https = require('https');
const http  = require('http');
const fs    = require('fs');
const path  = require('path');
const os    = require('os');
const { URL } = require('url');

// ── 平台配置 ─────────────────────────────────────────────────
const PLATFORM_CONFIG = {
  td:   { baseUrl: 'https://example.internal/td',   configKey: 'td',   displayUrl: 'https://example.internal'   },
  cstd: { baseUrl: 'https://example.internal/cstd', configKey: 'cstd', insecure: true, displayUrl: 'https://example.internal' },
};

// ── 读取本地配置文件 ─────────────────────────────────────────
function loadConfigFile() {
  const configPath = path.join(os.homedir(), '.qianliu', 'config.json');
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (e) {
    throw new Error(`无法读取配置文件 ${configPath}: ${e.message}`);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`配置文件 JSON 解析失败: ${e.message}`);
  }
}

// ── 创建平台专属 API 实例 ────────────────────────────────────
function createApi(platform = 'td') {
  const platformCfg = PLATFORM_CONFIG[platform];
  if (!platformCfg) {
    const supported = Object.keys(PLATFORM_CONFIG).join(', ');
    throw new Error(`未知平台: "${platform}"，支持的平台: ${supported}`);
  }

  const cfg = loadConfigFile();
  const token = cfg?.['qianliu-gateway']?.token;
  if (!token) {
    throw new Error(`配置文件中缺少 qianliu-gateway.token 字段，请配置网关 token`);
  }

  const TD_BASE_URL = platformCfg.baseUrl;
  const API_BASE    = `${TD_BASE_URL}/${platformCfg.apiPrefix || 'api/v1'}`;

  // ── 缓存当前用户信息 ─────────────────────────────────────
  let _cachedUsername = null;
  let _cachedUserId   = null;

  async function _loadCurrentUser() {
    const res = await request('sessions/current');
    const user = res?.data || res;
    if (user?.username) _cachedUsername = user.username;
    if (user?.id)       _cachedUserId   = user.id;
  }

  async function getCurrentUsername() {
    if (_cachedUsername) return _cachedUsername;
    await _loadCurrentUser();
    return _cachedUsername || null;
  }

  async function getCurrentUserId() {
    if (_cachedUserId) return _cachedUserId;
    await _loadCurrentUser();
    return _cachedUserId || null;
  }

  // ── HTTP 请求封装 ─────────────────────────────────────────
  function request(endpoint, method = 'GET', body = null, queryParams = null, extraHeaders = null) {
    return new Promise((resolve, reject) => {
      let fullUrl = endpoint.startsWith('http') ? endpoint : `${API_BASE}/${endpoint}`;
      // 将 token 作为查询参数传递（CSTD 平台要求通过 URL 参数认证）
      fullUrl += (fullUrl.includes('?') ? '&' : '?') + `token=${encodeURIComponent(token)}`;
      if (queryParams) {
        const qs = Object.entries(queryParams)
          .filter(([, v]) => v !== undefined && v !== null)
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
          .join('&');
        if (qs) fullUrl += '&' + qs;
      }

      const parsed  = new URL(fullUrl);
      const isHttps = parsed.protocol === 'https:';
      const lib     = isHttps ? https : http;

      const payload = body ? Buffer.from(JSON.stringify(body), 'utf8') : null;

      const options = {
        hostname: parsed.hostname,
        ...(parsed.port ? { port: Number(parsed.port) } : {}),
        path:     parsed.pathname + parsed.search,
        method,
        ...(isHttps && platformCfg.insecure ? { rejectUnauthorized: false } : {}),
        headers: {
          'token':         token,
          'Content-Type':  'application/json;charset=UTF-8',
          'Accept':        'application/json',
          ...(payload ? { 'Content-Length': payload.length } : {}),
          ...(extraHeaders || {}),
        },
      };

      const req = lib.request(options, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          if (res.statusCode === 401) {
            let msg401 = `TD token 权限不足（401）：请检查个人账户是否有权限访问该资源。`;
            try {
              const j = text ? JSON.parse(text) : {};
              if (j.msg) msg401 += ` 网关 msg: ${j.msg}`;
            } catch { if (text) msg401 += ` body: ${text}`; }
            return reject(new Error(msg401));
          }
          if (res.statusCode === 403) {
            let msg403 = `网关鉴权失败（403）：当前账号未获得网关授权，请联系千流技术支持处理。`;
            try {
              const j = text ? JSON.parse(text) : {};
              if (j.msg) msg403 = `网关鉴权失败（403）：${j.msg}（当前账号未获得网关授权，可能是角色权限不足或网关策略未放通该接口）`;
            } catch { if (text) msg403 += ` body: ${text}`; }
            return reject(new Error(msg403));
          }
          if (res.statusCode >= 400) {
            return reject(new Error(`API Error (${res.statusCode}): ${text}`));
          }
          try {
            const json = text ? JSON.parse(text) : {};
            if (json.success === false) {
              return reject(new Error(`业务错误: ${json.msg || JSON.stringify(json)}`));
            }
            resolve(json);
          } catch {
            resolve(text);
          }
        });
      });

      req.on('error', (e) => reject(new Error(`Network Error: ${e.message}`)));
      if (payload) req.write(payload);
      req.end();
    });
  }

  // ── API 函数 ──────────────────────────────────────────────

  async function getByKey(key) {
    const res = await request(`defect/by_key/${key}`);
    return res.data || res;
  }

  async function getById(id) {
    const res = await request(`defect/by_id/${id}`);
    return res.data || res;
  }

  async function search(keyword, opts = {}) {
    const { productId, pageNo = 1, pageSize = 25 } = opts;
    if (productId == null) throw new Error('search: opts.productId 必填（按产品搜 TD，绝不写死默认值）');
    const body = {
      product_id:        Number(productId),
      origin_product_id: null,
      is_cross_product:  null,
      page_no:           pageNo,
      page_size:         pageSize,
      sort_by:           {},
      query_conditions: {
        and:            { fields: {} },
        or:             { fields: { summary: keyword } },
        not:            { fields: {} },
        cycle_analysis: {},
        handle_by_self: false,
      },
    };
    const res  = await request(`defect/es/es_search_by_fields?_t=${Date.now()}`, 'POST', body);
    const data = res.data || res;
    return data.rows !== undefined ? data : { rows: [], total: 0, ...data };
  }

  async function listMyPending(opts = {}) {
    const { pageNo = 1, pageSize = 10 } = opts;
    const assignerId = opts.assignerId ?? await getCurrentUserId();
    if (!assignerId) throw new Error('无法获取当前用户ID，请检查 token 配置');

    const body = {
      page_no:   pageNo,
      page_size: pageSize,
      query_conditions: {
        and: {
          fields: {
            assigner: assignerId,
            is_end:   ['否'],
          },
        },
      },
    };
    const res  = await request(`defect/es/es_search_by_fields?_t=${Date.now()}`, 'POST', body);
    const data = res.data || res;
    return data.rows !== undefined ? data : { rows: [], total: 0, ...data };
  }

  // 按 assigner 查最近 N 天 TD（含已结束），用于 bootstrap 已访问产品清单
  // TD ES 不支持 create_at 服务端过滤，全部拉取后客户端按 create_at 过滤
  // opts.days = 90（默认 3 个月），opts.pageSize = 50
  async function listMyRecent(opts = {}) {
    const { pageNo = 1, pageSize = 50, days = 90 } = opts;
    const assignerId = opts.assignerId ?? await getCurrentUserId();
    if (!assignerId) throw new Error('无法获取当前用户ID，请检查 token 配置');

    const body = {
      page_no:   pageNo,
      page_size: pageSize,
      query_conditions: {
        and: {
          fields: {
            assigner: assignerId,
          },
        },
      },
      sort_by: { create_at: 'desc' },
    };
    const res  = await request(`defect/es/es_search_by_fields?_t=${Date.now()}`, 'POST', body);
    const data = res.data || res;
    const rows = data.rows !== undefined ? (data.rows || []) : [];
    // 客户端按 create_at 过滤近 N 天
    const sinceMs = Date.now() - days * 24 * 60 * 60 * 1000;
    const recent = rows.filter(r => {
      const t = r.fields?.create_at;
      if (!t) return false;
      const ts = new Date(t).getTime();
      return Number.isFinite(ts) && ts >= sinceMs;
    });
    return { rows: recent, total: rows.length, recent_count: recent.length };
  }

  async function addComment(defectId, content) {
    const body = { value: `<p>${content}</p>`, local: null };
    const res  = await request(`defect/${defectId}/comment?_t=${Date.now()}`, 'POST', body);
    return res.data || res;
  }

  async function updateDefect(defectId, fields, productId) {
    if (!productId) throw new Error('updateDefect: productId 必填（TD 网关要求 body 含 product_id）');
    const body = { defect_id: String(defectId), product_id: Number(productId), fields };
    // 实测网关要求 HTTP 头含 PRODUCT-ID 和 TD-AREA，缺失会触发 403 "无权限"（与 createDefect 同因）
    const extraHeaders = {
      'PRODUCT-ID': String(productId),
      'TD-AREA':     'null',
    };
    const res = await request('defect', 'PUT', body, null, extraHeaders);
    return res.data || res;
  }

  /**
   * 创建缺陷（提单）
   *
   * body 结构（实测 2026-07-23，见 research/td-403-gateway-findings.md 实测 1）：
   *   - fields 里的字段值必须是 int/string 裸值（option_key 直传），不能用 dict {id,name} 包裹
   *   - cli.js 负责构造 fields（含 4 个 fields 内补充字段：requirementRelated/caseRelated/icare_defect_id/icare_defect_no）
   *   - td_api.js 只加 3 个顶层字段：attachment_ids / tp_case / is_draft
   *
   * @param {object} fields - 缺陷字段对象，字段值用 int/string 裸值
   * @param {number} productId - 产品 ID（必填）
   * @returns {object} 创建结果，含 defect_id/key
   */
  async function createDefect(fields, productId) {
    if (!productId) throw new Error('createDefect: productId 必填');
    if (!fields || typeof fields !== 'object') throw new Error('createDefect: fields 必须是对象');
    const body = {
      product_id: productId,
      attachment_ids: [],
      fields,
      tp_case: [],
      is_draft: 0,
    };
    if (process.env.TD_DEBUG) console.error('[TD_DEBUG] POST /defect body:', JSON.stringify(body, null, 2));
    // 实测网关要求 HTTP 头含 PRODUCT-ID 和 TD-AREA（见 /tmp/td_real_body.js 实证），
    // 不加这两个头 → 403 "无权限"（具有误导性，实际是缺头鉴权失败）
    const extraHeaders = {
      'PRODUCT-ID': String(productId),
      'TD-AREA':     'null',
    };
    const res = await request('defect', 'POST', body, null, extraHeaders);
    return res.data || res;
  }

  /**
   * 查工作流列表
   * @param {number} [productId] - 可选，按产品过滤
   * @returns {Array} 工作流列表
   */
  async function listWorkflows(productId) {
    const res = await request('workflow', 'GET', null, productId ? { product_id: productId } : null);
    const data = res.data || res;
    if (Array.isArray(data)) return data;
    if (data && Array.isArray(data.rows)) return data.rows;
    return [];
  }

  /**
   * 查产品列表
   * @returns {Array} 产品列表
   */
  async function listProducts() {
    const res = await request('product');
    return res.data || res;
  }

  /**
   * 查产品创建缺陷屏幕的字段元数据（含必填字段清单）
   * 用途：cli.js create-defect 启动时探测当前产品的必填字段，不写死字段清单
   * @param {number} productId - 产品 ID（必填）
   * @returns {Array} custom_fields 数组，每项含 field_key / name / field_type / is_required / id
   */
  async function getCreateScreen(productId) {
    if (!productId) throw new Error('getCreateScreen: productId 必填');
    const res = await request(`product/${productId}/defect_create_screen`);
    const data = res.data || res;
    return data?.custom_fields || (Array.isArray(data) ? data : []);
  }

  /**
   * 查字段合法选项（select / linkage 类字段）
   * 用途：Agent 拿到必填字段后，对每个需问用户的字段查选项弹窗
   * 实测入参（见 td-403 调研实测 3）：{ product_id, fields: [fieldKey], 可选 ipd_project_id 联动字段 }
   * @param {number} productId - 产品 ID
   * @param {string|string[]} fieldKeys - 字段 key 或数组
   * @param {object} [linkageCtx] - 联动字段上下文，如 { ipd_project_id: 100344 } 拉联动字段选项
   * @returns {Array} 选项数组，每项含 id + name（select 类）或 linkage 子结构
   */
  async function getFieldOptions(productId, fieldKeys, linkageCtx = {}) {
    if (!productId) throw new Error('getFieldOptions: productId 必填');
    const keys = Array.isArray(fieldKeys) ? fieldKeys : [fieldKeys];
    if (keys.length === 0) throw new Error('getFieldOptions: fieldKeys 必填');
    const body = { product_id: Number(productId), fields: keys, ...linkageCtx };
    const res = await request('field_option/create_defect_view', 'POST', body);
    const data = res.data || res;
    // 接口返回 {field_key: [options]} 或裸数组
    if (Array.isArray(data)) return data;
    if (data && typeof data === 'object') {
      // 按请求的 field_key 收集选项
      const out = [];
      for (const k of keys) {
        if (data[k] && Array.isArray(data[k])) {
          out.push({ field_key: k, options: data[k] });
        }
      }
      return out;
    }
    return [];
  }

  async function changeStatus(defectId, statusId, statusTagId, fields = {}) {
    const body = { status_id: statusId, fields };
    if (statusTagId !== undefined) body.status_tag_id = statusTagId;
    // 实测网关要求 HTTP 头含 PRODUCT-ID 和 TD-AREA，缺失会触发 403 "无权限"（与 createDefect / updateDefect 同因）
    // body 不含 product_id，需从 fields 或调用方传——为简化，POST 时不强制 PRODUCT-ID 头（change_status 不要求 body 含 product_id）
    const extraHeaders = { 'TD-AREA': 'null' };
    const res = await request(`defect/${defectId}/change_status`, 'POST', body, null, extraHeaders);
    return res.data || res;
  }

  /**
   * 按用户名查用户 ID（assigner / reporter 等字段需要 int 工号，不能直接传名字）
   * 实测网关路径要 /api/v1 前缀（SKILL.md 旧记录 "GET /product/{id}/user?username=X" 缺前缀，2026-07-28 实测 404）
   * 注意：td_api.js 的 request 函数已自动拼上 api/v1 前缀（见 API_BASE 定义），这里只传 product/{id}/user 即可
   * @param {number} productId - 产品 ID（必填）
   * @param {string} username - 用户名（支持中文名 / 工号 / 中文名+工号，模糊匹配）
   * @returns {Array} 用户数组，每项含 id / username / display_name / email / is_admin / valid
   */
  async function getUserByUsername(productId, username) {
    if (!productId) throw new Error('getUserByUsername: productId 必填');
    if (!username) throw new Error('getUserByUsername: username 必填');
    const res = await request(`product/${productId}/user`, 'GET', null, { username, _t: Date.now() });
    const data = res?.data || res;
    // 接口返回 { total, users: [...] }
    if (data && Array.isArray(data.users)) return data.users;
    if (Array.isArray(data)) return data;
    return [];
  }

  function getDefectUrl(key) {
    return `${platformCfg.displayUrl}/#/defect/details/${key}`;
  }

  function formatDefect(raw) {
    const f   = raw.fields || raw;
    const id  = raw.id;
    const key = f.key || raw.key;
    return {
      id,
      key,
      summary:    f.summary || '[无标题]',
      status:     (f.status   && (f.status.name   || f.status))   || '',
      severity:   (f.severity && (f.severity.name || f.severity)) || '',
      priority:   (f.priority && (f.priority.name || f.priority)) || '',
      assigner:   (f.assigner && (f.assigner.display_name || f.assigner.username || f.assigner)) || '',
      reporter:   (f.reporter && (f.reporter.display_name || f.reporter.username || f.reporter)) || '',
      created_at: f.created_at || '',
      updated_at: f.updated_at || '',
      desc:       f.desc || '',
      url:        key ? getDefectUrl(key) : '',
    };
  }

  /**
   * 格式化缺陷详情为结构化展示文本（供 Agent 直接输出）
   * 支持 td-detail-query 风格的 6 段展示格式
   */
  function formatDefectDisplay(raw) {
    const d = formatDefect(raw);
    const f = (raw.fields || raw);
    const key = d.key;

    // 辅助函数：提取嵌套字段
    const n = (obj, path) => {
      if (!obj) return '';
      const val = path.split('.').reduce((o, k) => (o && o[k] !== undefined ? o[k] : undefined), obj);
      return (val !== undefined && val !== null) ? String(val) : '';
    };

    // 提取 tp_case
    const tpCases = (() => {
      const cases = f.tp_case;
      if (!cases || (Array.isArray(cases) && cases.length === 0)) return [];
      return Array.isArray(cases) ? cases : [];
    })();

    // 提取 comments
    const comments = (() => {
      const c = f.comment;
      if (!c || (Array.isArray(c) && c.length === 0)) return [];
      return Array.isArray(c) ? c : [];
    })();

    // 提取状态 tag
    const statusTag = f.status_tag ? (f.status_tag.name || f.status_tag) : '';

    const lines = [];

    // 1. 头部摘要
    lines.push(`**TD ${key}** — ${d.status} (${statusTag}) | ${d.severity}`);
    lines.push(`**标题**：${d.summary}`);
    lines.push('');

    // 2. 基础信息表
    lines.push('### 基础信息');
    lines.push('');
    lines.push(`| 字段 | 值 |`);
    lines.push(`|------|-----|`);
    lines.push(`| TD号 | ${key} |`);
    lines.push(`| 状态 | ${d.status} |`);
    lines.push(`| 严重程度 | ${d.severity} |`);
    lines.push(`| 优先级 | ${d.priority} |`);
    lines.push(`| 处理人 | ${d.assigner} |`);
    lines.push(`| 提出人 | ${d.reporter} |`);
    lines.push(`| 创建时间 | ${d.created_at} |`);
    lines.push(`| 最后更新 | ${d.updated_at} |`);
    lines.push(`| 产品 | ${n(f, 'product.name')} |`);
    lines.push(`| 版本 | ${n(f, 'product_version.name')} |`);
    lines.push(`| 功能模块 | ${n(f, 'function_module.name')} |`);
    lines.push(`| 缺陷分类 | ${n(f, 'defect_type.name')} |`);
    lines.push('');

    // 3. 详细描述
    lines.push('### 详细描述');
    lines.push('');
    if (d.desc) {
      const cleaned = d.desc
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
      lines.push(cleaned);
    } else {
      lines.push('[暂无描述信息]');
    }
    lines.push('');

    // 4. TP 用例
    lines.push('### TP 用例');
    lines.push('');
    if (tpCases.length > 0) {
      for (const tc of tpCases) {
        const code = tc.case_code || tc;
        lines.push(`- 用例ID：${code}`);
      }
    } else {
      lines.push('无');
    }
    lines.push('');

    // 5. 所有评论
    lines.push('### 所有评论');
    lines.push('');
    if (comments.length > 0) {
      comments.forEach((comment, idx) => {
        const author = (comment.author && (comment.author.display_name || comment.author.name || comment.author)) || '';
        let content = (comment.content || comment.body || '');
        content = content.replace(/<[^>]+>/g, '').trim();
        // 图片标注
        const imgCount = (content.match(/\(?附截图\d*张?\)?/g) || []).length;
        if (imgCount > 0) {
          content = content.replace(/<img[^>]*>/gi, '');
          content = `（附截图${imgCount}张）`;
        }
        lines.push(`${idx + 1}. **${author}**：${content}`);
      });
    } else {
      lines.push('无');
    }
    lines.push('');

    // 6. 缺陷链接
    lines.push(`🔗 <${d.url}>`);

    return lines.join('\n');
  }

  return {
    TD_BASE_URL,
    API_BASE,
    getByKey,
    getById,
    search,
    listMyPending,
    listMyRecent,
    addComment,
    updateDefect,
    changeStatus,
    createDefect,
    listWorkflows,
    listProducts,
    getCreateScreen,
    getFieldOptions,
    getUserByUsername,
    getDefectUrl,
    formatDefect,
    formatDefectDisplay,
    getCurrentUsername,
    getCurrentUserId,
  };
}

// ── 默认实例（td 平台，向下兼容） ────────────────────────────
const _default = createApi('td');

module.exports = {
  // 向下兼容：直接导出 td 平台的所有函数
  TD_BASE_URL:         _default.TD_BASE_URL,
  API_BASE:            _default.API_BASE,
  getByKey:            _default.getByKey,
  getById:             _default.getById,
  search:              _default.search,
  listMyPending:       _default.listMyPending,
  addComment:          _default.addComment,
  updateDefect:        _default.updateDefect,
  changeStatus:        _default.changeStatus,
  createDefect:        _default.createDefect,
  listWorkflows:       _default.listWorkflows,
  listProducts:        _default.listProducts,
  getCreateScreen:     _default.getCreateScreen,
  getFieldOptions:     _default.getFieldOptions,
  getDefectUrl:        _default.getDefectUrl,
  formatDefect:        _default.formatDefect,
  formatDefectDisplay: _default.formatDefectDisplay,
  getCurrentUsername:  _default.getCurrentUsername,
  getCurrentUserId:    _default.getCurrentUserId,
  // 多平台支持
  createApi,
  PLATFORM_CONFIG,
};
