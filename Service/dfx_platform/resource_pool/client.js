/**
 * 资源池 HTTP API 客户端
 * 对应 testclaw/.claude/skills/resource-helper/scripts/controller.py 的 Resource 类
 *
 * 通过 HTTP 调用资源管理服务，支持 6 个核心操作：
 *   - list     查询资源列表（POST operate=list）
 *   - schema   查询资源 Schema（GET ?category=）
 *   - create   注册资源（POST operate=create）
 *   - update   更新资源（POST operate=update）
 *   - release  释放资源（POST operate=release）
 *   - delete   删除资源（POST operate=delete）
 */

const logger = require('../../utils/logger');
const log = logger.createLogger('resource_pool');
const config = require('../../../config');

/**
 * 加载资源池配置
 */
function loadCfg() {
  return config.loadResourcePoolConfig().resource_pool || {};
}

/**
 * 获取 API 地址
 */
function getApiUrl() {
  return loadCfg().api_url || 'http://atest.sangfor.com/api/tools/resource';
}

/**
 * 获取请求超时（毫秒）
 */
function getRequestTimeout() {
  return Number(loadCfg().request_timeout || 30000);
}

/**
 * 发送 POST 请求（operate 模式）
 * 失败时抛出 Error，由调用方处理
 */
async function request(operate, body = {}) {
  const fetch = (await import('node-fetch')).default;
  const url = getApiUrl();
  const timeoutMs = getRequestTimeout();

  const payload = { operate, ...body };

  log.info(`[ResourceAPI] POST ${url} operate=${operate}`);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`资源服务返回 HTTP ${resp.status}: ${text.substring(0, 200)}`);
    }

    const result = await resp.json();
    if (result.code !== 0) {
      throw new Error(`资源操作失败: ${result.msg || '未知错误'}`);
    }
    return result;
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      throw new Error(`请求资源服务超时（${timeoutMs}ms）`);
    }
    log.error(`[ResourceAPI] 请求失败 operate=${operate}: ${err.message}`);
    throw err;
  }
}

/**
 * 发送 GET 请求（查询 Schema）
 */
async function getSchema(category = 'ALL_RESOURCE') {
  const fetch = (await import('node-fetch')).default;
  const url = getApiUrl();
  const timeoutMs = getRequestTimeout();

  log.info(`[ResourceAPI] GET ${url}?category=${category}`);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const resp = await fetch(`${url}?category=${encodeURIComponent(category)}`, {
      method: 'GET',
      headers: { 'Accept': 'application/json' },
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`资源服务返回 HTTP ${resp.status}: ${text.substring(0, 200)}`);
    }

    const result = await resp.json();
    if (result.code !== 0) {
      throw new Error(`获取Schema失败: ${result.msg || '未知错误'}`);
    }
    return result.data || [];
  } catch (err) {
    clearTimeout(timeoutId);
    if (err.name === 'AbortError') {
      throw new Error(`请求资源服务超时（${timeoutMs}ms）`);
    }
    log.error(`[ResourceAPI] 查询Schema失败 category=${category}: ${err.message}`);
    throw err;
  }
}

/**
 * 查询资源列表
 * @param {Object} queryFilter - 过滤条件，如 { "descriptor.product": "hci" }
 * @returns {Promise<Array>} 资源列表
 */
async function listResources(queryFilter = {}) {
  const result = await request('list', { filter: queryFilter });
  return result.resources || [];
}

/**
 * 注册资源
 * @param {string} category - 资源类别（RESOURCE/NODE/STORAGE/...）
 * @param {Object} descriptor - 资源描述符
 * @param {string} updater - 注册人
 * @returns {Promise<string>} 注册成功的第一个资源 ID
 */
async function registerResource(category, descriptor, updater) {
  const body = { category, ...descriptor };
  if (updater) body.updater = updater;
  const result = await request('create', body);
  const rIds = result.r_ids || [];
  return rIds[0] || '';
}

/**
 * 更新资源
 * @param {string} id - 资源 ID
 * @param {Object} update - 更新内容
 * @param {Object} options - { force, updater }
 * @returns {Promise<Object>} { r_ids, msg }
 */
async function updateResource(id, update, options = {}) {
  const body = {
    r_ids: id,
    descriptor: JSON.stringify(update),
    version: ''
  };
  if (options.force) body.force = true;
  if (options.updater) body.updater = options.updater;
  return request('update', body);
}

/**
 * 释放资源
 * @param {Object} params - { user, r_ids }
 * @returns {Promise<Object>} { r_ids, msg }
 */
async function releaseResource({ user = '', r_ids = '' } = {}) {
  return request('release', { user, r_ids });
}

/**
 * 删除资源
 * @param {string} id - 资源 ID
 * @returns {Promise<Object>} { r_ids, msg }
 */
async function deleteResource(id) {
  return request('delete', { r_ids: id });
}

module.exports = {
  request,
  getSchema,
  listResources,
  registerResource,
  updateResource,
  releaseResource,
  deleteResource
};
