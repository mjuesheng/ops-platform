/**
 * hardware_db 适配层 — 与 hardware_db 解耦的对外接口
 *
 * 设计目的：
 *   hardware_db.environment 表结构/数据源变动（字段改名/加字段/换主键/换 API）时，dfx-ops-console
 *   业务层（platform_db.js / env.js / ops.js）不动，只改本文件。
 *
 * 对外暴露的 envKey 概念：
 *   - 集群环境：envKey = 'cluster-{cluster_ip}'，envType = 'CLUSTER'
 *   - 单节点环境：envKey = 'single-{environment.id}'，envType = 'SINGLE'
 *   调用方只用 envKey，不直接引用 hardware_db 字段名。
 *
 * 当前实现（数据源为硬件信息平台 REST API，经 hardware_db 暴露的环境/节点记录）：
 *   - listEnvs：返回所有环境（含单节点），统一带 envKey/envType/clusterIp/displayName
 *   - getEnvByKey：按 envKey 查单个环境
 *   - getBatchByKeys：按 envKey 列表批量查
 *   - 各 getBatch*Info 函数：返回 Map<envKey, ...>
 *
 * 字段映射集中在 hardware_db.js 的 map* 函数，本层只做键的翻译。
 */

const hardwareDb = require('./hardware_db');

// envKey 前缀，与迁移脚本回填规则一致
const CLUSTER_PREFIX = 'cluster-';
const SINGLE_PREFIX = 'single-';

const ARCH_MAP = { X86: 'x86_64', ARM: 'arm', C86: 'c86' };
const GROUP_MAP = {
  DFX_STABILITY: '稳定性', DFX_PERFORMANCE: '性能', DFX_RELIABILITY: '可靠性',
  DFX_LARGE_CLUSTER: '大集群', AUTOMATION: '自动化', PLATFORM: '计算&平台', DFX_SCC: '兼容性'
};

function idKey(value) {
  return value === null || value === undefined ? null : String(value);
}

function mapArch(arch) {
  if (!arch) return null;
  return ARCH_MAP[arch] || String(arch).toLowerCase();
}

function mapStatus(status) {
  return typeof hardwareDb.mapStatusNewToOld === 'function' ? hardwareDb.mapStatusNewToOld(status) : status;
}

function buildUserInfoOf(r) {
  return r.username || r.user_name ? `${r.user_name || ''}${r.username || ''}` : '';
}

function compareEnvRows(a, b) {
  const aNull = a.cluster_ip === null || a.cluster_ip === undefined;
  const bNull = b.cluster_ip === null || b.cluster_ip === undefined;
  if (aNull !== bNull) return aNull ? 1 : -1;
  const ipA = a.cluster_ip || '';
  const ipB = b.cluster_ip || '';
  if (ipA !== ipB) return ipA < ipB ? -1 : 1;
  return Number(a.id) - Number(b.id);
}

/**
 * 生成 envKey
 * @param {object} envRow - hardware_db 环境行（含 id, cluster_ip, env_scale）
 * @returns {string}
 */
function buildEnvKey(envRow) {
  if (envRow && envRow.env_scale === 'SINGLE') {
    return `${SINGLE_PREFIX}${envRow.id}`;
  }
  if (envRow && envRow.cluster_ip) {
    return `${CLUSTER_PREFIX}${envRow.cluster_ip}`;
  }
  // 兜底：cluster_ip 为空又不是 SINGLE，按 id 当单节点处理
  return envRow && envRow.id ? `${SINGLE_PREFIX}${envRow.id}` : '';
}

/**
 * 从 envKey 解析出 hardware_db.environment.id 或 cluster_ip
 * @param {string} envKey
 * @returns {{ kind: 'cluster'|'single', clusterIp: string|null, envId: number|null }}
 */
function parseEnvKey(envKey) {
  if (!envKey) return { kind: null, clusterIp: null, envId: null };
  if (envKey.startsWith(CLUSTER_PREFIX)) {
    return { kind: 'cluster', clusterIp: envKey.slice(CLUSTER_PREFIX.length), envId: null };
  }
  if (envKey.startsWith(SINGLE_PREFIX)) {
    const id = parseInt(envKey.slice(SINGLE_PREFIX.length), 10);
    return { kind: 'single', clusterIp: null, envId: Number.isInteger(id) ? id : null };
  }
  return { kind: null, clusterIp: null, envId: null };
}

/**
 * 单节点环境的显示 IP：取 node.manage_ip（environment.id → node.environment_id）
 * @param {number} envId
 * @returns {Promise<string|null>}
 */
async function getSingleNodeManageIp(envId) {
  return hardwareDb.getSingleNodeManageIp(envId);
}

async function listEnvRecords() {
  return hardwareDb.listEnvRecords();
}

async function listNodeRecords() {
  return hardwareDb.listNodeRecords();
}

function toEnvListItem(r, extra = {}) {
  return {
    envKey: buildEnvKey(r),
    envType: r.env_scale === 'SINGLE' ? 'SINGLE' : 'CLUSTER',
    clusterIp: r.cluster_ip || null,
    envId: r.id,
    manageIp: r.manage_ip || null,
    displayName: r.cluster_ip || r.manage_ip || r.env_name || `单节点 #${r.id}`,
    envName: r.env_name || null,
    sourceProduct: r.env_type ? String(r.env_type).trim().toLowerCase() : null,
    product: r.env_type ? String(r.env_type).toLowerCase() : 'hci',
    version: r.version,
    arch: mapArch(r.arch),
    node_count: r.node_count,
    status: mapStatus(r.status),
    rawStatus: r.status,
    purpose: r.purpose,
    group_info: r.resource_group,
    user_info: buildUserInfoOf(r),
    ...extra
  };
}

function toBatchItem(r, sourceProduct) {
  return {
    envKey: buildEnvKey(r),
    envType: r.env_scale === 'SINGLE' ? 'SINGLE' : 'CLUSTER',
    clusterIp: r.cluster_ip,
    envId: r.id,
    manageIp: r.manage_ip || null,
    displayName: r.cluster_ip || r.manage_ip || r.env_name || `单节点 #${r.id}`,
    sourceProduct,
    product: r.env_type ? String(r.env_type).toLowerCase() : 'hci',
    node_count: r.node_count,
    version: r.version
  };
}

/**
 * 列出所有环境（含单节点），统一带 envKey/envType
 * @returns {Promise<Array<{envKey, envType, clusterIp, displayName, id, env_scale, ...}>>}
 */
async function listEnvs() {
  const rows = await listEnvRecords();
  return rows.slice().sort(compareEnvRows).map(r => toEnvListItem(r));
}

/**
 * 按 envKey 查单个环境（基础信息）
 * @param {string} envKey
 * @returns {Promise<object|null>}
 */
async function getEnvByKey(envKey) {
  const parsed = parseEnvKey(envKey);
  if (!parsed.kind) return null;
  const rows = await listEnvRecords();
  let r = null;
  if (parsed.kind === 'cluster') {
    r = rows.find(x => x.cluster_ip === parsed.clusterIp) || null;
  } else {
    const target = idKey(parsed.envId);
    r = rows.find(x => idKey(x.id) === target) || null;
  }
  if (!r) return null;
  return {
    envKey: buildEnvKey(r),
    envType: r.env_scale === 'SINGLE' ? 'SINGLE' : 'CLUSTER',
    clusterIp: r.cluster_ip || null,
    envId: r.id,
    manageIp: r.manage_ip || null,
    displayName: r.cluster_ip || r.manage_ip || r.env_name || `单节点 #${r.id}`,
    sourceProduct: r.env_type ? String(r.env_type).trim().toLowerCase() : null,
    product: r.env_type ? String(r.env_type).toLowerCase() : 'hci',
    version: r.version,
    node_count: r.node_count,
    status: r.status,
    purpose: r.purpose
  };
}

function collectKeys(envKeys) {
  const clusterIps = [];
  const envIds = [];
  for (const k of envKeys || []) {
    const p = parseEnvKey(k);
    if (p.kind === 'cluster' && p.clusterIp) clusterIps.push(p.clusterIp);
    else if (p.kind === 'single' && p.envId) envIds.push(p.envId);
  }
  return { clusterIps, envIds };
}

function matchEnvRows(rows, clusterIps, envIds) {
  const ipSet = new Set(clusterIps);
  const idSet = new Set(envIds.map(idKey));
  const byCluster = rows.filter(r => r.cluster_ip && ipSet.has(r.cluster_ip));
  const byId = rows.filter(r => idSet.has(idKey(r.id)));
  return { byCluster, byId };
}

/**
 * 按 envKey 批量查基础信息（cluster_ip, env_type, node_count, version）
 * 同时支持集群和单节点（cluster_ip=null）环境
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, {clusterIp, product, node_count, version, envType}>>}
 */
async function getBatchByKeys(envKeys) {
  const result = new Map();
  if (!envKeys || envKeys.length === 0) return result;
  const { clusterIps, envIds } = collectKeys(envKeys);
  const rows = await listEnvRecords();
  const { byCluster, byId } = matchEnvRows(rows, clusterIps, envIds);

  const apply = (r) => {
    const k = buildEnvKey(r);
    const candidate = r.env_type ? String(r.env_type).trim().toLowerCase() : null;
    const previous = result.get(k);
    const sourceProduct = previous && previous.sourceProduct !== candidate ? null : candidate;
    result.set(k, toBatchItem(r, sourceProduct));
  };
  byCluster.forEach(apply);
  byId.forEach(apply);
  return result;
}

/**
 * 按 envKey 批量查维护人（兼容 hardware_db.getBatchClusterMaintainer）
 * 单节点环境的 user_id 直接从 environment 表取
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, string>>}
 */
async function getBatchMaintainersByKeys(envKeys) {
  const result = new Map();
  if (!envKeys || envKeys.length === 0) return result;
  const { clusterIps, envIds } = collectKeys(envKeys);
  const rows = await listEnvRecords();
  const { byCluster, byId } = matchEnvRows(rows, clusterIps, envIds);

  const apply = (r) => {
    const v = `${r.user_name || ''}${r.username || ''}`;
    // 同时按 cluster-{ip} 与 single-{id} 写入，兼容 env_info.env_type 与 environment.env_scale 不一致的情形
    const kByIp = r.cluster_ip ? CLUSTER_PREFIX + r.cluster_ip : null;
    const kById = r.id != null ? SINGLE_PREFIX + r.id : null;
    if (kByIp && !result.has(kByIp)) result.set(kByIp, v);
    if (kById && !result.has(kById)) result.set(kById, v);
  };
  byCluster.forEach(apply);
  byId.forEach(apply);
  return result;
}

function nodesByEnvMap(nodeRows) {
  const map = new Map();
  for (const n of nodeRows) {
    const key = idKey(n.environment_id);
    if (key === null) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(n);
  }
  return map;
}

/**
 * 按 envKey 批量查产品版本
 * 集群走 node.product_version（hardware_db.getBatchEnvVersion 逻辑）
 * 单节点也走同样的 node 表（单节点也有 node 行，is_virtual=0）
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, string>>}
 */
async function getBatchVersionByKeys(envKeys) {
  const result = new Map();
  if (!envKeys || envKeys.length === 0) return result;
  const { clusterIps, envIds } = collectKeys(envKeys);
  const rows = await listEnvRecords();
  const nodesByEnv = nodesByEnvMap(await listNodeRecords());
  const { byCluster, byId } = matchEnvRows(rows, clusterIps, envIds);

  const apply = (r) => {
    const k = buildEnvKey(r);
    for (const n of nodesByEnv.get(idKey(r.id)) || []) {
      if (n.product_version && !result.has(k)) {
        result.set(k, String(n.product_version).trim());
      }
    }
  };
  byCluster.forEach(apply);
  byId.forEach(apply);
  return result;
}

/**
 * 按 envKey 批量查架构（HCI/SCP 的 arch）
 * 单节点也可能有 arch，从 node 表取
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, string>>}
 */
async function getBatchArchByKeys(envKeys) {
  const result = new Map();
  if (!envKeys || envKeys.length === 0) return result;
  const { clusterIps, envIds } = collectKeys(envKeys);
  const rows = await listEnvRecords();
  const nodesByEnv = nodesByEnvMap(await listNodeRecords());
  const { byCluster, byId } = matchEnvRows(rows, clusterIps, envIds);

  const apply = (r) => {
    const k = buildEnvKey(r);
    for (const n of nodesByEnv.get(idKey(r.id)) || []) {
      if (n.is_virtual) continue;
      if (n.arch && !result.has(k)) {
        result.set(k, ARCH_MAP[n.arch] || String(n.arch).toLowerCase());
      }
    }
  };
  byCluster.forEach(apply);
  byId.forEach(apply);
  return result;
}

/**
 * 按 envKey 批量查 group_info
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, string>>}
 */
async function getBatchGroupInfoByKeys(envKeys) {
  const result = new Map();
  if (!envKeys || envKeys.length === 0) return result;
  const { clusterIps, envIds } = collectKeys(envKeys);
  const rows = await listEnvRecords();
  const { byCluster, byId } = matchEnvRows(rows, clusterIps, envIds);

  const apply = (r) => {
    const k = buildEnvKey(r);
    result.set(k, GROUP_MAP[r.resource_group] || r.resource_group || '');
  };
  byCluster.forEach(apply);
  byId.forEach(apply);
  return result;
}

/**
 * 按 envKey 批量查节点数 + 虚拟节点数
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, {node_count, vnode_count}>>}
 */
async function getBatchNodeCountByKeys(envKeys) {
  const result = new Map();
  if (!envKeys || envKeys.length === 0) return result;
  const { clusterIps, envIds } = collectKeys(envKeys);
  const rows = await listEnvRecords();
  const nodesByEnv = nodesByEnvMap(await listNodeRecords());
  const { byCluster, byId } = matchEnvRows(rows, clusterIps, envIds);

  const apply = (r) => {
    const key = idKey(r.id);
    if (!nodesByEnv.has(key)) return;
    const k = buildEnvKey(r);
    if (!result.has(k)) result.set(k, { node_count: 0, vnode_count: 0 });
    for (const n of nodesByEnv.get(key) || []) {
      if (n.is_virtual) result.get(k).vnode_count += 1;
      else result.get(k).node_count += 1;
    }
  };
  byCluster.forEach(apply);
  byId.forEach(apply);
  return result;
}

module.exports = {
  buildEnvKey,
  parseEnvKey,
  listEnvs,
  getEnvByKey,
  getSingleNodeManageIp,
  getBatchByKeys,
  getBatchMaintainersByKeys,
  getBatchVersionByKeys,
  getBatchArchByKeys,
  getBatchGroupInfoByKeys,
  getBatchNodeCountByKeys
};
