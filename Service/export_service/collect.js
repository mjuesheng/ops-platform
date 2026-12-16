/**
 * 日志采集服务模块
 * 处理外部采集平台的API调用
 */

const logger = require('../utils/logger');
const log = logger.createLogger('collect');
const config = require('../../config');

/**
 * 加载采集配置（委托给 config/index.js）
 */
function loadCollectConfig() {
  return config.loadCollectConfig();
}

/**
 * 保存采集配置（委托给 config/index.js）
 */
function saveCollectConfig(cfg) {
  return config.saveCollectConfig(cfg);
}

/**
 * 发送采集请求
 */
async function triggerCollect(collectParams) {
  const config = loadCollectConfig();
  if (!config || !config.collect_api) {
    throw new Error('采集API配置不存在');
  }

  const fetch = (await import('node-fetch')).default;

  const headers = { 'Content-Type': 'application/json' };
  if (config.collect_api.token) {
    headers['Authorization'] = config.collect_api.token;
  }
  if (config.collect_api.cookie) {
    headers['Cookie'] = config.collect_api.cookie;
  }

  const apiUrl = `${config.collect_api.base_url}/api/collect/collect`;
  log.info(`[采集API] 请求地址: ${apiUrl}`);
  log.info(`[采集API] 请求参数: ${JSON.stringify(collectParams).replace(collectParams.password, '******')}`);

  try {
    // 设置30秒超时
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(collectParams),
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    // 检查响应内容类型
    const contentType = response.headers.get('content-type') || '';
    if (!response.ok || !contentType.includes('application/json')) {
      const text = await response.text();
      log.error(`[采集API] 响应异常: HTTP ${response.status}, Content-Type: ${contentType}`);
      log.error(`[采集API] 响应内容: ${text.substring(0, 500)}`);
      throw new Error(`采集API响应异常: HTTP ${response.status}`);
    }

    const result = await response.json();
    log.info(`[采集API] 响应: code=${result.code}, msg=${result.msg}, data=${JSON.stringify(result.data)}`);

    if (result.code === 200) {
      return {
        success: true,
        taskId: result.data
      };
    } else {
      throw new Error(result.msg || result.message || JSON.stringify(result));
    }
  } catch (err) {
    log.error(`[采集API] 请求失败: ${err.message}`);
    throw err;
  }
}

/**
 * 查询采集任务状态
 */
async function getCollectStatus(taskId) {
  const config = loadCollectConfig();
  if (!config || !config.collect_api) {
    throw new Error('采集API配置不存在');
  }

  const fetch = (await import('node-fetch')).default;

  const headers = {};
  if (config.collect_api.token) {
    headers['Authorization'] = config.collect_api.token;
  }
  if (config.collect_api.cookie) {
    headers['Cookie'] = config.collect_api.cookie;
  }

  const apiUrl = `${config.collect_api.base_url}/api/collect/result?task_id=${taskId}`;
  log.info(`[采集状态] 请求: ${apiUrl}`);

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    const response = await fetch(apiUrl, { headers, signal: controller.signal });
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const result = await response.json();
    log.info(`[采集状态] 响应: code=${result.code}, msg=${result.msg}`);

    if (result.code === 200) {
      return {
        success: true,
        status: result.data.status,
        process: result.data.process || 0,
        downloadLink: result.data.description?.data?.download_link || '',
        error: result.data.description?.error || ''
      };
    } else {
      throw new Error(result.msg || '查询状态失败');
    }
  } catch (err) {
    log.error(`[采集状态] 请求失败: ${err.message}`);
    throw err;
  }
}

/**
 * 构建采集参数
 * @param {string} envIp - 环境IP
 * @param {string} productType - 产品类型: hci/hci_sec/scp
 * @param {string} password - 密码
 * @param {string} dateRange - 日期范围，格式: "2024-01-01,2024-01-01"
 * @param {string} collectIps - 采集节点IP列表(逗号分隔)
 * @param {object} customParams - 自定义参数
 */
function buildCollectParams(envIp, productType, password, dateRange, collectIps = '', customParams = {}) {
  const config = loadCollectConfig();

  // scp类型使用scp_params，hci和hci_sec使用hci_params
  const productTypeLower = (productType || 'hci').toLowerCase();
  const paramsTemplate = productTypeLower === 'scp'
    ? (config?.scp_params || config?.hci_params || {})
    : (config?.hci_params || {});

  // SSH用户和端口：scp使用sysadm/22345，hci/hci_sec使用root/22
  const ssh_user = productTypeLower === 'scp' ? 'sysadm' : 'root';
  const ssh_port = productTypeLower === 'scp' ? 22345 : 22;

  return {
    td_number: '',
    ip: envIp,
    product_id: paramsTemplate.product_id || (productType === 'scp' ? 2 : 1),
    username: paramsTemplate.username || 'admin',
    password: password,
    http_port: paramsTemplate.http_port || 443,
    ssh_user: ssh_user,
    ssh_port: ssh_port,
    login_type: paramsTemplate.login_type || 2,
    collect_type: paramsTemplate.collect_type || 1,
    collect_ips: collectIps,
    collect_log_date_range: dateRange,
    collect_log_ids: paramsTemplate.collect_log_ids || 'ALL',
    ske_machine_ids: paramsTemplate.ske_machine_ids || '',
    only_ske_machine: paramsTemplate.only_ske_machine || 0,
    special_collect_ids: paramsTemplate.special_collect_ids || '',
    special_collect_params: paramsTemplate.special_collect_params || '',
    spc_collect_specials: paramsTemplate.spc_collect_specials || '',
    ...customParams
  };
}

/**
 * 获取环境基础信息
 * 用于确认环境状态、core文件、专项列表等
 * @param {object} params - 环境参数
 * @param {string} params.ip - 环境IP（集群VIP）
 * @param {string} params.password - 密码
 * @param {string} params.productType - 产品类型: hci/hci_sec/scp
 * @param {object} customParams - 自定义参数覆盖
 * @returns {Promise<object>} 环境信息
 */
async function getEnvInfo(params, customParams = {}) {
  const config = loadCollectConfig();
  if (!config || !config.collect_api) {
    throw new Error('采集API配置不存在');
  }

  const fetch = (await import('node-fetch')).default;

  const headers = {};
  if (config.collect_api.token) {
    headers['Authorization'] = config.collect_api.token;
  }
  if (config.collect_api.cookie) {
    headers['Cookie'] = config.collect_api.cookie;
  }

  // 构建请求参数
  const productTypeLower = (params.productType || 'hci').toLowerCase();
  const ssh_user = productTypeLower === 'scp' ? 'sysadm' : 'root';
  const ssh_port = productTypeLower === 'scp' ? 22345 : 22;

  const requestParams = {
    td_number: params.td_number || '',
    ip: params.ip,
    product_id: params.product_id || (productTypeLower === 'scp' ? 2 : 1),
    username: params.username || 'admin',
    password: params.password,
    http_port: params.http_port || 443,
    ssh_user: ssh_user,
    ssh_port: ssh_port,
    login_type: params.login_type || 2,
    ...customParams
  };

  // POST请求，参数放在请求体中
  const apiUrl = `${config.collect_api.base_url}/api/env/info`;

  log.info(`[环境信息] 请求: ${apiUrl}, 参数: ${JSON.stringify(requestParams).replace(params.password, '******')}`);

  try {
    // 设置30秒超时
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    const response = await fetch(apiUrl, {
      headers: { ...headers, 'Content-Type': 'application/json' },
      method: 'POST',
      body: JSON.stringify(requestParams),
      signal: controller.signal
    });
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const result = await response.json();

    log.info(`[环境信息] 响应: code=${result.code}, msg=${result.msg}`);

    if (result.code === 200) {
      return {
        success: true,
        data: result.data
      };
    } else {
      throw new Error(result.msg || '获取环境信息失败');
    }
  } catch (err) {
    log.error(`[环境信息] 请求失败: ${err.message}`);
    throw err;
  }
}

module.exports = {
  loadCollectConfig,
  saveCollectConfig,
  triggerCollect,
  getCollectStatus,
  buildCollectParams,
  getEnvInfo
};