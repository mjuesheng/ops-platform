/**
 * 硬件数据库服务模块（数据源：硬件信息平台 REST API）
 * 处理 hardware_db 相关的查询操作
 *
 * 数据来源：硬件信息平台 REST API（配置见 config/hardware_api.yaml），
 * 不再直连 fastapi_db；数据集通过 export_service/hardware_api.js 拉取并按 TTL 缓存。
 *
 * 新平台数据模型（原 fastapi_db）：
 * - cluster → environment（cluster_ip 仍作为关联键）
 * - node + vnode → node（is_virtual 区分）
 * - component_*.esn → component_*.server_id 外键（通过 server 拿 esn）
 * - bmc_ip / bmc_usr / bmc_pwd / esn / manage_usr / manage_pwd 在 server 上
 *
 * 返回值保持旧库字段名 + 旧取值约定，业务层零改动：
 * - product 字段返回小写（hci/scp/hci_sec），按版本号映射 hci_sec
 * - arch 字段返回小写（x86_64/arm/c86）
 * - cluster_status 字段返回旧值（idle/busy/warning）
 * - group_info 字段返回中文旧值（稳定性/性能/可靠性...）
 * - user_info 字段返回 "姓名工号" 拼接字符串
 */

const config = require('../../config');
const logger = require('../utils/logger');
const api = require('./hardware_api');
const log = logger.createLogger('hardware');

// ============================================================
// 字段映射工具：新库 enum → 旧库取值（保持业务代码兼容）
// ============================================================

// 新库 arch (X86/ARM/C86) → 旧库 arch (x86_64/arm/c86)
function mapArchNewToOld(newArch) {
  if (!newArch) return null;
  const map = { X86: 'x86_64', ARM: 'arm', C86: 'c86' };
  return map[newArch] || String(newArch).toLowerCase();
}

// 新库 env_type (HCI/SCP) → 旧库 product 小写
// 同时按版本号映射 hci_sec（6.11.x 是 hci_sec，其他 HCI 是 hci）
function mapProductNewToOld(envType, productVersion) {
  if (!envType) return 'hci';
  const p = String(envType).toLowerCase();
  // 新数据库统一用 HCI/SCP，涉密判断由 detectHciSec 通过前台 sm_mode 字段实时判定，
  // 不再按版本号推断 hci_sec，避免非涉密环境被误判为涉密导致前端展示和巡检用错用户
  if (p === 'scp') return 'scp';
  return 'hci';
}

// 新库 status (ACTIVE/RELEASED/ERROR) → 旧库 cluster_status (busy/idle/warning)
function mapStatusNewToOld(newStatus) {
  if (!newStatus) return null;
  const map = { ACTIVE: 'busy', RELEASED: 'idle', ERROR: 'warning' };
  return map[newStatus] || String(newStatus).toLowerCase();
}

// 新库 resource_group enum → 旧库 group_info 中文
function mapGroupInfoNewToOld(newGroup) {
  if (!newGroup) return null;
  const map = {
    DFX_STABILITY: '稳定性',
    DFX_PERFORMANCE: '性能',
    DFX_RELIABILITY: '可靠性',
    DFX_LARGE_CLUSTER: '大集群',
    AUTOMATION: '自动化',
    PLATFORM: '计算&平台',
    DFX_SCC: '兼容性'
  };
  return map[newGroup] || newGroup;
}

// 旧库 group_info 中文 → 新库 resource_group enum（用于 filters）
function mapGroupInfoOldToNew(oldGroup) {
  if (!oldGroup) return null;
  const map = {
    '稳定性': 'DFX_STABILITY',
    '性能': 'DFX_PERFORMANCE',
    '可靠性': 'DFX_RELIABILITY',
    '大集群': 'DFX_LARGE_CLUSTER',
    '自动化': 'AUTOMATION',
    '计算&平台': 'PLATFORM',
    '兼容性': 'DFX_SCC'
  };
  return map[oldGroup] || oldGroup;
}

// 旧库 cluster_status (idle/busy/warning) → 新库 status (ACTIVE/RELEASED/ERROR)
function mapStatusOldToNew(oldStatus) {
  if (!oldStatus) return null;
  const map = { idle: 'RELEASED', busy: 'ACTIVE', warning: 'ERROR' };
  return map[oldStatus] || oldStatus;
}

// 拼接维护人字符串（旧库 user_info 格式："姓名工号"）
function buildUserInfo(username, name) {
  if (!username && !name) return '';
  return `${name || ''}${username || ''}`;
}

// ============================================================
// 数据集索引（由 hardware_api 拉取后内存归并）
// ============================================================

const COMPONENT_FETCH_CONCURRENCY = 8;

function idKey(value) {
  return value === null || value === undefined ? null : String(value);
}

// 旧 SQL 返回的 id 为数字，硬件 API 为字符串；兼容转换
function numericId(value) {
  if (value === null || value === undefined) return value;
  return /^\d+$/.test(String(value)) ? Number(value) : value;
}

function byIdAsc(a, b) {
  return Number(a.id) - Number(b.id);
}

function nodeStatus(n) {
  if (n.is_idle) return 'idle';
  if (!n.is_healthy) return 'warning';
  return 'online';
}

function locationText(floor, rackColumn, rackNumber) {
  return [floor, rackColumn, rackNumber]
    .filter(v => v !== null && v !== undefined && v !== '')
    .join('-');
}

function buildIndex(ds) {
  const envById = new Map();
  const envByClusterIp = new Map();
  const nodesByEnvId = new Map();
  const nodeByManageIp = new Map();
  const serverById = new Map();
  const serverByEsn = new Map();
  const userById = new Map();

  for (const e of ds.environments) {
    envById.set(idKey(e.id), e);
    if (e.cluster_ip) envByClusterIp.set(e.cluster_ip, e);
  }
  for (const n of ds.nodes) {
    if (n.environment_id !== null && n.environment_id !== undefined) {
      const key = idKey(n.environment_id);
      if (!nodesByEnvId.has(key)) nodesByEnvId.set(key, []);
      nodesByEnvId.get(key).push(n);
    }
    if (n.manage_ip && !nodeByManageIp.has(n.manage_ip)) nodeByManageIp.set(n.manage_ip, n);
  }
  for (const s of ds.servers) {
    serverById.set(idKey(s.id), s);
    if (s.esn && !serverByEsn.has(s.esn)) serverByEsn.set(s.esn, s);
  }
  for (const u of ds.users) userById.set(idKey(u.id), u);

  return { ds, envById, envByClusterIp, nodesByEnvId, nodeByManageIp, serverById, serverByEsn, userById };
}

async function loadIndex() {
  const ds = await api.loadDatasets();
  return buildIndex(ds);
}

function envNodes(idx, envId) {
  const list = idx.nodesByEnvId.get(idKey(envId));
  return list ? list.slice() : [];
}

function envUser(idx, env) {
  const u = env.user_id !== null && env.user_id !== undefined ? idx.userById.get(idKey(env.user_id)) : null;
  if (u) return { username: u.username || null, user_name: u.name || null };
  return { username: null, user_name: null };
}

function envUserInfoString(idx, env) {
  const u = envUser(idx, env);
  return buildUserInfo(u.username, u.user_name) || env.user_name || '';
}

// SINGLE 环境 cluster_ip 为空：优先按 cluster_ip 找，回退按 node.manage_ip 反查
function findEnvByIpOrManageIp(idx, ip) {
  const direct = idx.envByClusterIp.get(ip);
  if (direct) return direct;
  const node = idx.nodeByManageIp.get(ip);
  if (!node || node.environment_id === null || node.environment_id === undefined) return null;
  return idx.envById.get(idKey(node.environment_id)) || null;
}

function buildNodeRow(idx, n, opts = {}) {
  const env = n.environment_id !== null && n.environment_id !== undefined
    ? idx.envById.get(idKey(n.environment_id)) || null
    : null;
  const server = n.server_id !== null && n.server_id !== undefined
    ? idx.serverById.get(idKey(n.server_id)) || null
    : null;
  const envObj = env || {};
  const floor = server ? server.floor : null;
  const rackColumn = server ? server.rack_column : null;
  const rackNumber = server ? server.rack_number : null;

  const row = {
    id: n.id,
    manage_ip: n.manage_ip,
    manage_pwd: n.manage_pwd,
    os_info: n.os_info,
    product_version: n.product_version,
    node_type: n.node_type ? String(n.node_type).toLowerCase() : n.node_type,
    arch: mapArchNewToOld(n.arch) || n.arch,
    is_virtual: n.is_virtual ? 1 : 0,
    environment_id: n.environment_id,
    server_id: n.server_id,
    user_id: n.user_id,
    pool_id: n.pool_id,
    is_idle: n.is_idle,
    is_healthy: n.is_healthy,
    esn: server ? server.esn : null
  };

  if (opts.vnode) {
    row.host_ip = server ? server.manage_ip : null;
  } else {
    row.bmc_ip = server ? server.bmc_ip : null;
    row.bmc_usr = server ? server.bmc_usr : null;
    row.bmc_pwd = server ? server.bmc_pwd : null;
    row.brand = server ? server.brand : null;
    row.vendor = server ? server.vendor : null;
    row.model = server ? server.model : null;
    row.server_manage_usr = server ? server.manage_usr : null;
    row.server_manage_pwd = server ? server.manage_pwd : null;
  }

  row.floor = floor;
  row.rack_column = rackColumn;
  row.rack_number = rackNumber;
  row.cluster_ip = env ? env.cluster_ip : null;
  row.env_type = env ? env.env_type : null;
  row.env_version = env ? env.version : null;
  row.product = mapProductNewToOld(envObj.env_type, envObj.version);
  if (!opts.vnode) {
    row.bmc_info = row.bmc_usr && row.bmc_pwd ? `${row.bmc_ip} ${row.bmc_usr}/${row.bmc_pwd}` : null;
  }
  row.location = locationText(floor, rackColumn, rackNumber);
  row.status = nodeStatus(n);
  return row;
}

function emptyComponents() {
  return {
    cpu: [], memory: [], disk: [], nic: [], gpu: [], hba: [], power: [], raid: [], ex_storage: []
  };
}

function pickFields(rows, fields) {
  const list = Array.isArray(rows) ? rows : [];
  return list.map(r => {
    const out = {};
    for (const f of fields) {
      const raw = r[f] === undefined ? null : r[f];
      out[f] = f === 'server_id' ? numericId(raw) : raw;
    }
    return out;
  });
}

const SUMMARY_COMPONENT_PROJECTIONS = {
  nic: ['server_id', 'dev_name', 'model', 'vendor', 'interface_type', 'link_status', 'max_speed', 'optical_module'],
  cpu: ['server_id', 'model', 'vendor', 'core_count', 'thread_count', 'slot', 'max_speed', 'arch'],
  memory: ['server_id', 'model', 'vendor', 'capacity', 'slot', 'speed', 'dev_name'],
  hba: ['server_id', 'dev_name', 'model', 'vendor', 'link_status', 'controller_chip_model', 'firmware_version'],
  disk: ['server_id', 'model', 'vendor', 'capacity', 'type', 'interface_type', 'dev_name']
};

const DETAIL_COMPONENT_PROJECTIONS = {
  nic: ['id', 'dev_name', 'model', 'vendor', 'interface_type', 'link_status', 'max_speed', 'optical_module', 'mac_address'],
  hba: ['id', 'dev_name', 'model', 'vendor', 'link_status', 'controller_chip_model', 'firmware_version'],
  cpu: ['id', 'model', 'vendor', 'core_count', 'thread_count', 'slot', 'max_speed', 'arch'],
  memory: ['id', 'model', 'vendor', 'capacity', 'slot', 'speed', 'dev_name'],
  disk: ['id', 'model', 'vendor', 'capacity', 'type', 'interface_type', 'dev_name']
};

/**
 * 批量拉取多个 server 的组件（并发分批，避免瞬时压力过大）
 * @param {Array<number|string>} serverIds
 * @returns {Promise<Map<string, object>>}
 */
async function fetchComponentsMap(serverIds) {
  const unique = [...new Set(serverIds.filter(v => v !== null && v !== undefined).map(idKey))];
  const map = new Map();
  for (let i = 0; i < unique.length; i += COMPONENT_FETCH_CONCURRENCY) {
    const chunk = unique.slice(i, i + COMPONENT_FETCH_CONCURRENCY);
    const results = await Promise.all(chunk.map(id => api.fetchServerComponents(id)));
    chunk.forEach((id, idx) => map.set(id, results[idx]));
  }
  return map;
}

// 组件内存容量（"64 GB"、"49152 MB"、"2 TB" 或旧数字 MB）→ GB
function capacityToGB(value) {
  if (value === null || value === undefined || value === '') return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value / 1024 : 0;
  const match = String(value).trim().match(/^(-?[\d.]+)\s*([A-Za-z]+)?/);
  if (!match) return 0;
  const num = Number(match[1]);
  if (!Number.isFinite(num)) return 0;
  const unit = (match[2] || 'MB').toUpperCase();
  if (unit === 'TB' || unit === 'T') return num * 1024;
  if (unit === 'GB' || unit === 'G') return num;
  if (unit === 'MB' || unit === 'M') return num / 1024;
  if (unit === 'KB' || unit === 'K') return num / (1024 * 1024);
  return num / 1024;
}

// ============================================================
// 单集群查询
// ============================================================

/**
 * 获取集群信息（旧字段名兼容返回）
 */
async function getClusterInfo(clusterIp) {
  const idx = await loadIndex();
  const env = findEnvByIpOrManageIp(idx, clusterIp);
  if (!env) return null;
  const u = envUser(idx, env);
  return {
    id: env.id,
    cluster_ip: env.cluster_ip,
    name: env.name,
    product: mapProductNewToOld(env.env_type, env.version),
    env_type: env.env_type,
    user_info: buildUserInfo(u.username, u.user_name) || env.user_name || '',
    user_id: env.user_id,
    group_info: mapGroupInfoNewToOld(env.resource_group),
    resource_group: env.resource_group,
    node_count: env.node_count,
    cluster_status: mapStatusNewToOld(env.status),
    status: env.status,
    purpose: env.purpose,
    remark: null,
    version: env.version,
    arch: env.arch,
    env_scale: env.env_scale,
    pool_id: env.pool_id,
    is_fixed: env.is_fixed
  };
}

/**
 * 获取集群列表（旧字段名兼容返回）
 */
async function getClusterList(filters = {}) {
  const idx = await loadIndex();
  const list = idx.ds.environments.slice().sort((a, b) => {
    if ((a.cluster_ip === null || a.cluster_ip === undefined) !== (b.cluster_ip === null || b.cluster_ip === undefined)) {
      return a.cluster_ip === null || a.cluster_ip === undefined ? 1 : -1;
    }
    const ipA = a.cluster_ip || '';
    const ipB = b.cluster_ip || '';
    if (ipA !== ipB) return ipA < ipB ? -1 : 1;
    return Number(a.id) - Number(b.id);
  });

  const wantedGroup = filters.group_info
    ? (mapGroupInfoOldToNew(filters.group_info) || filters.group_info)
    : null;
  const wantedStatus = filters.cluster_status
    ? (mapStatusOldToNew(filters.cluster_status) || filters.cluster_status)
    : null;
  const userKw = filters.user_info ? String(filters.user_info) : null;
  const ipKw = filters.cluster_ip ? String(filters.cluster_ip) : null;
  const purposeKw = filters.purpose ? String(filters.purpose) : null;

  const result = [];
  for (const env of list) {
    if (ipKw && !String(env.cluster_ip || '').includes(ipKw)) continue;
    const u = envUser(idx, env);
    if (userKw) {
      const userInfo = buildUserInfo(u.username, u.user_name);
      const concatUserName = `${u.username || ''}${u.user_name || ''}`;
      const hit = [u.username || '', u.user_name || '', concatUserName].some(v => v.includes(userKw));
      if (!hit && !userInfo.includes(userKw)) continue;
    }
    if (wantedGroup && env.resource_group !== wantedGroup) continue;
    if (purposeKw && !String(env.purpose || '').includes(purposeKw)) continue;
    if (wantedStatus && env.status !== wantedStatus) continue;

    const firstManageIp = envNodes(idx, env.id)
      .map(n => n.manage_ip)
      .find(v => v !== null && v !== undefined && v !== '');
    result.push({
      id: env.id,
      cluster_ip: env.cluster_ip,
      manage_ip: firstManageIp || null,
      env_name: env.name || null,
      env_scale: env.env_scale,
      version: env.version || null,
      arch: mapArchNewToOld(env.arch) || env.arch || null,
      product: mapProductNewToOld(env.env_type, env.version),
      sourceProduct: env.env_type ? String(env.env_type).trim().toLowerCase() : null,
      user_info: buildUserInfo(u.username, u.user_name),
      group_info: mapGroupInfoNewToOld(env.resource_group),
      node_count: env.node_count,
      cluster_status: mapStatusNewToOld(env.status),
      purpose: env.purpose,
      remark: null
    });
  }
  return result;
}

/**
 * 获取节点信息（HCI 节点，is_virtual=0）
 * 通过 server 拿 bmc_ip / esn / manage_usr
 */
async function getNodeInfo(clusterIp) {
  const idx = await loadIndex();
  const env = idx.envByClusterIp.get(clusterIp);
  if (!env) return [];
  return envNodes(idx, env.id)
    .filter(n => !n.is_virtual)
    .sort(byIdAsc)
    .map(n => buildNodeRow(idx, n));
}

/**
 * 按 environment_id 查节点列表（含 brand/model/esn），用于环境导入弹窗展开行
 * 与 getNodeInfo 不同：getNodeInfo 按 cluster_ip 查（单节点 cluster_ip 为 NULL 拿不到）
 */
async function getNodesByEnvId(envId) {
  const idx = await loadIndex();
  return envNodes(idx, envId)
    .slice()
    .sort((a, b) => (a.is_virtual ? 1 : 0) - (b.is_virtual ? 1 : 0) || Number(a.id) - Number(b.id))
    .map(n => {
      const server = n.server_id !== null && n.server_id !== undefined
        ? idx.serverById.get(idKey(n.server_id)) || null
        : null;
      return {
        node_id: n.id,
        manage_ip: n.manage_ip || null,
        node_type: n.node_type ? String(n.node_type).toLowerCase() : null,
        is_virtual: !!n.is_virtual,
        brand: server ? server.brand || null : null,
        vendor: server ? server.vendor || null : null,
        model: server ? server.model || null : null,
        esn: server ? server.esn || null : null
      };
    });
}

/**
 * 获取虚拟节点信息（SCP，is_virtual=1）
 */
async function getVnodeInfo(clusterIp) {
  const idx = await loadIndex();
  const env = idx.envByClusterIp.get(clusterIp);
  if (!env) return [];
  return envNodes(idx, env.id)
    .filter(n => !!n.is_virtual)
    .sort(byIdAsc)
    .map(n => buildNodeRow(idx, n, { vnode: true }));
}

/**
 * 批量获取 HCI 集群的位置（多节点位置去重，全相同只返回一个）
 * @param {string[]} clusterIps
 * @returns {Promise<Map<string, string>>} cluster_ip -> location 字符串
 */
async function getBatchClusterLocation(clusterIps) {
  const result = new Map();
  if (!clusterIps || clusterIps.length === 0) return result;
  const idx = await loadIndex();
  const wanted = new Set(clusterIps);
  const byCluster = new Map();
  for (const env of idx.ds.environments) {
    if (!env.cluster_ip || !wanted.has(env.cluster_ip)) continue;
    const nodes = envNodes(idx, env.id)
      .filter(n => !n.is_virtual)
      .sort(byIdAsc);
    for (const n of nodes) {
      const server = n.server_id !== null && n.server_id !== undefined
        ? idx.serverById.get(idKey(n.server_id)) || null
        : null;
      const location = server
        ? locationText(server.floor, server.rack_column, server.rack_number)
        : '';
      if (!byCluster.has(env.cluster_ip)) byCluster.set(env.cluster_ip, []);
      byCluster.get(env.cluster_ip).push(location);
    }
  }
  byCluster.forEach((locations, ip) => {
    const valid = locations.filter(v => v !== '');
    if (valid.length === 0) return;
    result.set(ip, [...new Set(valid)].join(' | '));
  });
  return result;
}

/**
 * 批量获取 SCP 虚拟机部署所在的 HCI 集群 IP
 * 通过 server_id 反查同物理机上的 HCI 节点（is_virtual=0），取第一个（按 node.id ASC）
 * @param {string[]} scpClusterIps
 * @returns {Promise<Map<string, string>>} scp_cluster_ip -> hci_cluster_ip
 */
async function getBatchScpHostClusterIp(scpClusterIps) {
  const result = new Map();
  if (!scpClusterIps || scpClusterIps.length === 0) return result;
  const idx = await loadIndex();
  const wanted = new Set(scpClusterIps);

  // 每个 server 上按 node.id 升序的第一个物理节点
  const firstPhysicalByServer = new Map();
  for (const n of idx.ds.nodes.filter(v => !v.is_virtual).sort(byIdAsc)) {
    if (n.server_id === null || n.server_id === undefined) continue;
    const key = idKey(n.server_id);
    if (!firstPhysicalByServer.has(key)) firstPhysicalByServer.set(key, n);
  }
  // 每个 env 上按 node.id 升序的第一个虚拟节点
  const firstVnodeByEnv = new Map();
  for (const n of idx.ds.nodes.filter(v => !!v.is_virtual).sort(byIdAsc)) {
    if (n.environment_id === null || n.environment_id === undefined) continue;
    if (!firstVnodeByEnv.has(n.environment_id)) firstVnodeByEnv.set(n.environment_id, n);
  }

  for (const env of idx.ds.environments) {
    if (!env.cluster_ip || !wanted.has(env.cluster_ip)) continue;
    const firstVnode = firstVnodeByEnv.get(env.id);
    if (!firstVnode || firstVnode.server_id === null || firstVnode.server_id === undefined) continue;
    const firstPhysical = firstPhysicalByServer.get(idKey(firstVnode.server_id));
    if (!firstPhysical || firstPhysical.environment_id === null || firstPhysical.environment_id === undefined) continue;
    const hostEnv = idx.envById.get(idKey(firstPhysical.environment_id));
    if (hostEnv && hostEnv.cluster_ip) result.set(env.cluster_ip, hostEnv.cluster_ip);
  }
  return result;
}

/**
 * 获取节点信息（通用入口，根据产品类型路由）
 */
async function getNodes(productType, clusterIp) {
  const product = (productType || 'hci').toLowerCase();
  if (product === 'scp') {
    const rows = await getVnodeInfo(clusterIp);
    if (rows.length > 0) return rows;
    return await getVnodeInfoByManageIp(clusterIp);
  }
  const rows = await getNodeInfo(clusterIp);
  if (rows.length > 0) return rows;
  return await getNodeInfoByManageIp(clusterIp);
}

/**
 * 按 manage_ip 反查物理节点信息（SINGLE 环境回退路径）
 * SINGLE 环境 hardware_db.environment.cluster_ip 为 NULL，按 cluster_ip 查不到时，
 * 用 env_info.cluster_ip（实际是 manage_ip）反查同 environment_id 下的所有节点。
 */
async function getNodeInfoByManageIp(manageIp) {
  const idx = await loadIndex();
  const ref = idx.nodeByManageIp.get(manageIp);
  if (!ref || ref.environment_id === null || ref.environment_id === undefined) return [];
  const env = idx.envById.get(idKey(ref.environment_id));
  if (!env) return [];
  return envNodes(idx, env.id)
    .filter(n => !n.is_virtual)
    .sort(byIdAsc)
    .map(n => buildNodeRow(idx, n));
}

/**
 * 按 manage_ip 反查虚拟节点信息（SINGLE 环境回退路径）
 */
async function getVnodeInfoByManageIp(manageIp) {
  const idx = await loadIndex();
  const ref = idx.nodeByManageIp.get(manageIp);
  if (!ref || ref.environment_id === null || ref.environment_id === undefined) return [];
  const env = idx.envById.get(idKey(ref.environment_id));
  if (!env) return [];
  return envNodes(idx, env.id)
    .filter(n => !!n.is_virtual)
    .sort(byIdAsc)
    .map(n => buildNodeRow(idx, n, { vnode: true }));
}

/**
 * 获取集群所有节点IP列表（逗号分隔）
 * SCP 用 is_virtual=1，其他用 is_virtual=0
 */
async function getClusterNodeIps(clusterIp) {
  const idx = await loadIndex();
  const env = findEnvByIpOrManageIp(idx, clusterIp);
  if (!env) return '';
  const product = mapProductNewToOld(env.env_type, env.version);
  const wantVirtual = product === 'scp';
  return envNodes(idx, env.id)
    .filter(n => !!n.is_virtual === wantVirtual)
    .filter(n => n.manage_ip !== null && n.manage_ip !== undefined && n.manage_ip !== '')
    .map(n => n.manage_ip)
    .join(',');
}

/**
 * 获取节点密码（HCI，is_virtual=0）
 */
async function getNodePassword(clusterIp) {
  const idx = await loadIndex();
  const env = findEnvByIpOrManageIp(idx, clusterIp);
  if (!env) return null;
  const node = envNodes(idx, env.id)
    .filter(n => !n.is_virtual)
    .sort(byIdAsc)[0];
  return node ? { ip: node.manage_ip, password: node.manage_pwd } : null;
}

/**
 * 获取虚拟节点密码（SCP，is_virtual=1）
 */
async function getVnodePassword(clusterIp) {
  const idx = await loadIndex();
  const env = findEnvByIpOrManageIp(idx, clusterIp);
  if (!env) return null;
  const node = envNodes(idx, env.id)
    .filter(n => !!n.is_virtual)
    .sort(byIdAsc)[0];
  return node ? { ip: node.manage_ip, password: node.manage_pwd } : null;
}

/**
 * 根据集群IP获取产品类型和密码
 * 端口按产品固定：HCI=22，SCP=22345（新库无 manage_port 字段）
 */
async function getClusterAuthInfo(clusterIp) {
  try {
    const cluster = await getClusterInfo(clusterIp);
    if (!cluster) {
      return { productType: 'hci', ssh_user: 'root', ssh_port: 22, password: null };
    }

    const product = (cluster.product || 'hci').toLowerCase();
    const productsConfig = config.loadProductsConfig();
    const productCfg = productsConfig[product] || productsConfig.hci;

    let authInfo = null;
    if (product === 'scp') {
      authInfo = await getVnodePassword(clusterIp);
      return {
        productType: 'scp',
        ssh_user: productCfg.ssh_user,
        ssh_port: productCfg.ssh_port || 22345,
        password: authInfo?.password || null,
        nodeIp: authInfo?.ip || null
      };
    } else {
      authInfo = await getNodePassword(clusterIp);
      return {
        productType: product,
        ssh_user: productCfg.ssh_user,
        ssh_port: productCfg.ssh_port || 22,
        password: authInfo?.password || null,
        nodeIp: authInfo?.ip || null
      };
    }
  } catch (e) {
    log.error('[硬件DB] 获取认证信息失败:', e.message);
    return { productType: 'hci', ssh_user: 'root', ssh_port: 22, password: null };
  }
}

/**
 * 获取集群 CPU 架构
 * 新库直接读 node.arch，无需查 component_cpu
 */
async function getClusterArch(productType, clusterIp) {
  const product = (productType || 'hci').toLowerCase();
  const idx = await loadIndex();

  // HCI 优先读 node.arch（虚拟节点可能无 arch，跳过 is_virtual）
  if (product.includes('hci')) {
    const env = idx.envByClusterIp.get(clusterIp);
    if (env) {
      const node = envNodes(idx, env.id)
        .filter(n => !n.is_virtual && n.arch)
        .sort(byIdAsc)[0];
      if (node && node.arch) return mapArchNewToOld(node.arch) || '-';
    }
  }

  // 兜底：从 environment.arch 读（SCP 集群 / HCI 节点无 arch 时）
  const env = idx.envByClusterIp.get(clusterIp);
  if (env && env.arch) return mapArchNewToOld(env.arch) || '-';
  return '-';
}

/**
 * 根据 ESN 获取节点硬件信息
 * 新库 component_* 用 server_id 外键，通过 server 取组件
 */
async function getNodeHardwareByEsn(esn) {
  log.info(`[硬件查询] 开始查询ESN: ${esn}`);

  if (!esn) {
    log.warn('[硬件查询] ESN为空');
    return null;
  }

  const idx = await loadIndex();
  const server = idx.serverByEsn.get(esn);
  const result = {};
  for (const table of Object.keys(emptyComponents())) {
    result[table] = [];
  }
  if (!server) {
    const stats = Object.entries(result).map(([k, v]) => `${k}=${v.length}`).join(', ');
    log.info(`[硬件查询] 查询结果: ${stats}`);
    return result;
  }

  try {
    const components = await api.fetchServerComponents(server.id);
    for (const table of Object.keys(result)) {
      const rows = Array.isArray(components[table]) ? components[table] : [];
      result[table] = rows;
      if (rows.length > 0) {
        log.info(`[硬件查询] component_${table}: 找到 ${rows.length} 条记录`);
      }
    }
  } catch (e) {
    log.error(`[硬件查询] 查询服务器 ${server.id} 硬件组件失败: ${e.message}`);
  }

  const stats = Object.entries(result).map(([k, v]) => `${k}=${v.length}`).join(', ');
  log.info(`[硬件查询] 查询结果: ${stats}`);
  return result;
}

/**
 * 获取集群硬件概览
 */
async function getClusterHardwareOverview(clusterIp) {
  const idx = await loadIndex();
  const env = idx.envByClusterIp.get(clusterIp);
  if (!env) return null;
  const cluster = {
    id: env.id,
    node_count: env.node_count,
    group_info: mapGroupInfoNewToOld(env.resource_group),
    purpose: env.purpose,
    cluster_status: mapStatusNewToOld(env.status)
  };

  const nodes = envNodes(idx, env.id).filter(n => !n.is_virtual).sort(byIdAsc);
  const serverIds = nodes
    .filter(n => n.server_id !== null && n.server_id !== undefined)
    .map(n => n.server_id);

  if (serverIds.length === 0) {
    return {
      nodeCount: cluster.node_count || nodes.length,
      totalCpuCores: 0,
      totalMemoryGB: 0,
      groupInfo: cluster.group_info,
      purpose: cluster.purpose,
      status: cluster.cluster_status
    };
  }

  const compMap = await fetchComponentsMap(serverIds);
  let totalCores = 0;
  let totalMemoryGB = 0;
  for (const comps of compMap.values()) {
    for (const cpu of comps.cpu || []) {
      const cores = Number.parseInt(String(cpu.core_count ?? ''), 10);
      if (Number.isFinite(cores)) totalCores += cores;
    }
    for (const mem of comps.memory || []) {
      totalMemoryGB += capacityToGB(mem.capacity);
    }
  }

  return {
    nodeCount: cluster.node_count || nodes.length,
    totalCpuCores: totalCores,
    totalMemoryGB: Math.round(totalMemoryGB),
    groupInfo: cluster.group_info,
    purpose: cluster.purpose,
    status: cluster.cluster_status
  };
}

// ============================================================
// 平台库连接（env_info 查询）
// ============================================================

/**
 * 获取 dfx_ops_console 数据库连接池
 */
let opsPoolCache = null;
async function getOpsPool() {
  if (opsPoolCache) return { pool: opsPoolCache, config: null };

  const dbConfig = config.loadDatabaseConfig();
  const MySQL = require('mysql2/promise');
  opsPoolCache = MySQL.createPool({
    host: dbConfig.platform_db.production.host,
    port: dbConfig.platform_db.production.port || 3306,
    user: dbConfig.platform_db.production.user,
    password: dbConfig.platform_db.production.password,
    database: dbConfig.platform_db.production.database,
    waitForConnections: true,
    connectionLimit: 3,
    queueLimit: 0,
    connectTimeout: 3000,
    idleTimeout: 60000,
    timezone: '+08:00'
  });

  return { pool: opsPoolCache, config: dbConfig.dfx_ops_console };
}

/**
 * 获取所有节点的认证信息
 */
async function getAllNodesCredentials(clusterIp = null, fromOpsPlatform = true) {
  let clusterIps = [];

  if (fromOpsPlatform) {
    const { pool: opsPool } = await getOpsPool();
    const scope = require('../dfx_platform/inspection_product_scope');
    let query = `SELECT cluster_ip FROM ${scope.rows('env_info')} WHERE 1=1`;
    const params = [];
    if (clusterIp) {
      query += ' AND cluster_ip = ?';
      params.push(clusterIp);
    }
    const [rows] = await opsPool.query(query, params);
    clusterIps = rows.map(r => r.cluster_ip);
  } else if (clusterIp) {
    clusterIps = [clusterIp];
  }

  if (clusterIps.length === 0) {
    return [];
  }

  const idx = await loadIndex();
  const wanted = new Set(clusterIps);
  const rows = [];
  for (const env of idx.ds.environments) {
    if (!env.cluster_ip || !wanted.has(env.cluster_ip)) continue;
    for (const n of envNodes(idx, env.id)) {
      if (n.manage_ip === null || n.manage_ip === undefined) continue;
      rows.push({ env, node: n });
    }
  }

  rows.sort((a, b) => {
    if (a.env.cluster_ip !== b.env.cluster_ip) return a.env.cluster_ip < b.env.cluster_ip ? -1 : 1;
    const ipA = a.node.manage_ip || '';
    const ipB = b.node.manage_ip || '';
    if (ipA !== ipB) return ipA < ipB ? -1 : 1;
    return Number(a.node.id) - Number(b.node.id);
  });

  return rows.map(({ env, node }) => {
    const server = node.server_id !== null && node.server_id !== undefined
      ? idx.serverById.get(idKey(node.server_id)) || null
      : null;
    return {
      clusterIp: env.cluster_ip,
      product: mapProductNewToOld(env.env_type, env.version),
      manageIp: node.manage_ip,
      manageUser: 'root',
      managePassword: node.manage_pwd ? node.manage_pwd + 'sangfornetwork' : null,
      managePort: node.is_virtual ? 22345 : 22,
      bmcIp: server ? server.bmc_ip : null,
      bmcUser: server ? server.bmc_usr : null,
      bmcPassword: server ? server.bmc_pwd : null,
      bmcPort: 443,
      osInfo: node.os_info,
      nodeType: node.node_type ? String(node.node_type).toLowerCase() : node.node_type
    };
  });
}

// ============================================================
// 批量查询
// ============================================================

/**
 * 按 IP 批量查环境信息（统一适配集群 + 单节点）
 *
 * @param {string[]} ips - 想查的 IP 列表（cluster_ip 或 manage_ip）
 * @param {string[]} fields - 从 'maintainer'|'product'|'basicInfo'|'arch'|'groupInfo' 里选
 * @returns {Promise<Map<string, object>>} Map<ip, {...requestedFields}>
 */
async function getBatchEnvInfoByIps(ips, fields) {
  const result = new Map();
  if (!ips || ips.length === 0 || !fields || fields.length === 0) return result;

  const idx = await loadIndex();
  const want = new Set(fields);
  const ipSet = new Set(ips);

  const applyRow = (env, node) => {
    const hitIp = env.cluster_ip || (node ? node.manage_ip : null);
    if (!hitIp) return;
    let entry = result.get(hitIp);
    if (!entry) {
      entry = {};
      result.set(hitIp, entry);
    }
    const u = envUser(idx, env);
    if (want.has('maintainer') && entry.maintainer === undefined) {
      entry.maintainer = buildUserInfo(u.username, u.user_name) || null;
    }
    if (want.has('product') && entry.product === undefined) {
      entry.product = mapProductNewToOld(env.env_type, env.version);
    }
    if (want.has('basicInfo') && entry.basicInfo === undefined) {
      entry.basicInfo = {
        product: mapProductNewToOld(env.env_type, env.version),
        node_count: env.node_count
      };
    }
    if (want.has('groupInfo') && entry.groupInfo === undefined) {
      entry.groupInfo = mapGroupInfoNewToOld(env.resource_group) || '';
    }
    // arch 取第一个非空且物理节点（与旧 getBatchClusterArch 一致）
    if (want.has('arch') && entry.arch === undefined && node && !node.is_virtual && node.arch) {
      entry.arch = mapArchNewToOld(node.arch);
    }
  };

  for (const env of idx.ds.environments) {
    const nodes = envNodes(idx, env.id);
    const clusterMatched = !!(env.cluster_ip && ipSet.has(env.cluster_ip));
    if (nodes.length === 0) {
      if (clusterMatched) applyRow(env, null);
      continue;
    }
    for (const n of nodes) {
      const nodeMatched = !!(n.manage_ip && ipSet.has(n.manage_ip));
      if (clusterMatched || nodeMatched) applyRow(env, n);
    }
  }
  return result;
}

/**
 * 批量获取环境产品版本（从 node 取 node.product_version，含 is_virtual=0/1）
 */
async function getBatchEnvVersion(clusterIps) {
  const versionMap = new Map();
  if (!clusterIps || clusterIps.length === 0) return versionMap;
  const idx = await loadIndex();
  const wanted = new Set(clusterIps);
  for (const env of idx.ds.environments) {
    if (!env.cluster_ip || !wanted.has(env.cluster_ip)) continue;
    for (const n of envNodes(idx, env.id)) {
      if (n.product_version) versionMap.set(env.cluster_ip, String(n.product_version).trim());
    }
  }
  return versionMap;
}

/**
 * 批量获取集群基础信息（product + node_count）
 */
async function getBatchClusterBasicInfo(clusterIps) {
  const full = await getBatchEnvInfoByIps(clusterIps, ['basicInfo']);
  const result = new Map();
  for (const [ip, info] of full) {
    if (info.basicInfo) result.set(ip, info.basicInfo);
  }
  return result;
}

/**
 * 批量获取集群 CPU 架构（直接读 node.arch）
 */
async function getBatchClusterArch(clusterIps) {
  const full = await getBatchEnvInfoByIps(clusterIps, ['arch']);
  const result = new Map();
  for (const [ip, info] of full) {
    if (info.arch) result.set(ip, info.arch);
  }
  return result;
}

/**
 * 批量获取集群维护人（拼接 user.username + user.name 保持旧格式）
 */
async function getBatchClusterMaintainer(clusterIps) {
  const full = await getBatchEnvInfoByIps(clusterIps, ['maintainer']);
  const result = new Map();
  for (const [ip, info] of full) {
    if (info.maintainer) result.set(ip, info.maintainer);
  }
  return result;
}

/**
 * 批量获取集群产品类型（小写返回）
 */
async function getBatchClusterProduct(clusterIps) {
  const full = await getBatchEnvInfoByIps(clusterIps, ['product']);
  const result = new Map();
  for (const [ip, info] of full) {
    result.set(ip, info.product);
  }
  return result;
}

/**
 * 批量获取集群分组信息（resource_group → 中文 group_info 兼容）
 */
async function getBatchClusterGroupInfo(clusterIps) {
  const full = await getBatchEnvInfoByIps(clusterIps, ['groupInfo']);
  const result = new Map();
  for (const [ip, info] of full) {
    result.set(ip, info.groupInfo);
  }
  return result;
}

/**
 * 获取集群产品类型 + 节点 IP 列表
 */
async function getClusterProductAndNodeList(clusterIp) {
  const idx = await loadIndex();
  const env = idx.envByClusterIp.get(clusterIp);
  if (!env) return null;
  return {
    product: mapProductNewToOld(env.env_type, env.version),
    node_list: envNodes(idx, env.id)
      .filter(n => n.manage_ip !== null && n.manage_ip !== undefined)
      .map(n => n.manage_ip)
      .join(',')
  };
}

/**
 * 按 manage_ip 反查集群产品类型 + 节点 IP 列表
 * 用于 SINGLE 环境：hardware_db.environment.cluster_ip 为 NULL
 */
async function getClusterProductAndNodeListByManageIp(manageIp) {
  const idx = await loadIndex();
  const ref = idx.nodeByManageIp.get(manageIp);
  if (!ref || ref.environment_id === null || ref.environment_id === undefined) return null;
  const env = idx.envById.get(idKey(ref.environment_id));
  if (!env) return null;
  return {
    product: mapProductNewToOld(env.env_type, env.version),
    node_list: envNodes(idx, env.id)
      .filter(n => n.manage_ip !== null && n.manage_ip !== undefined)
      .map(n => n.manage_ip)
      .join(',')
  };
}

/**
 * 批量获取集群节点数（node.is_virtual 区分 HCI/SCP）
 */
async function getBatchNodeCount(clusterIps) {
  const result = new Map();
  if (!clusterIps || clusterIps.length === 0) return result;
  clusterIps.forEach(ip => result.set(ip, { node_count: 0, vnode_count: 0 }));

  const idx = await loadIndex();
  const wanted = new Set(clusterIps);
  for (const env of idx.ds.environments) {
    if (!env.cluster_ip || !wanted.has(env.cluster_ip)) continue;
    const nodes = envNodes(idx, env.id);
    const nodeCount = nodes.filter(n => !n.is_virtual).length;
    const vnodeCount = nodes.filter(n => !!n.is_virtual).length;
    result.set(env.cluster_ip, { node_count: nodeCount, vnode_count: vnodeCount });
  }
  return result;
}

/**
 * 获取单集群节点的 product_version（fallback 用）
 */
async function getNodeProductVersion(clusterIp) {
  const idx = await loadIndex();
  const env = idx.envByClusterIp.get(clusterIp);
  if (!env) return null;
  const node = envNodes(idx, env.id)
    .filter(n => n.product_version !== null && n.product_version !== undefined)
    .sort(byIdAsc)[0];
  if (!node) return null;
  return node.product_version || null;
}

/**
 * 按 cluster_ip 批量查 environment.version（HCI 集群版本号）
 */
async function getBatchEnvVersionByClusterIp(clusterIps) {
  const result = new Map();
  if (!clusterIps || clusterIps.length === 0) return result;
  const idx = await loadIndex();
  const wanted = new Set(clusterIps);
  for (const env of idx.ds.environments) {
    if (env.cluster_ip && wanted.has(env.cluster_ip) && env.version) {
      result.set(env.cluster_ip, String(env.version).trim());
    }
  }
  return result;
}

/**
 * 获取集群节点列表含 CPU 架构（用于监控页面）
 */
async function getNodesWithArch(clusterIp) {
  const idx = await loadIndex();
  const env = idx.envByClusterIp.get(clusterIp);
  if (!env) return [];
  return envNodes(idx, env.id)
    .filter(n => !n.is_virtual)
    .sort(byIdAsc)
    .map(n => buildNodeRow(idx, n));
}

/**
 * 批量获取集群完整信息（用于流水线同步规则列表）
 */
async function getBatchClusterFullInfo(clusterIps) {
  const result = new Map();
  if (!clusterIps || clusterIps.length === 0) return result;
  const idx = await loadIndex();
  const wanted = new Set(clusterIps);
  for (const env of idx.ds.environments) {
    if (!env.cluster_ip || !wanted.has(env.cluster_ip)) continue;
    const u = envUser(idx, env);
    result.set(env.cluster_ip, {
      cluster_ip: env.cluster_ip,
      cluster_status: mapStatusNewToOld(env.status),
      status: env.status,
      purpose: env.purpose,
      remark: null,
      product: mapProductNewToOld(env.env_type, env.version),
      user_info: buildUserInfo(u.username, u.user_name),
      group_info: mapGroupInfoNewToOld(env.resource_group),
      node_count: env.node_count
    });
  }
  return result;
}

/**
 * 获取单集群完整信息（用于流水线同步规则 CRUD）
 */
async function getClusterFullInfo(clusterIp) {
  const idx = await loadIndex();
  const env = idx.envByClusterIp.get(clusterIp);
  if (!env) return null;
  const u = envUser(idx, env);
  return {
    cluster_ip: env.cluster_ip,
    cluster_status: mapStatusNewToOld(env.status),
    status: env.status,
    purpose: env.purpose,
    remark: null,
    product: mapProductNewToOld(env.env_type, env.version),
    user_info: buildUserInfo(u.username, u.user_name),
    group_info: mapGroupInfoNewToOld(env.resource_group),
    node_count: env.node_count,
    node_list: envNodes(idx, env.id)
      .filter(n => n.manage_ip !== null && n.manage_ip !== undefined)
      .map(n => n.manage_ip)
      .join(',')
  };
}

/**
 * 获取所有节点的 manage_ip + status + cluster_ip
 */
async function getAllNodesStatus() {
  const idx = await loadIndex();
  const rows = [];
  for (const env of idx.ds.environments) {
    for (const n of envNodes(idx, env.id)) {
      if (n.manage_ip === null || n.manage_ip === undefined || n.manage_ip === '') continue;
      rows.push({
        manage_ip: n.manage_ip,
        status: nodeStatus(n),
        cluster_ip: env.cluster_ip,
        is_virtual: n.is_virtual ? 1 : 0
      });
    }
  }
  return rows;
}

/**
 * 获取所有外置存储列表
 */
async function getStorageList() {
  const items = await api.fetchExternalStorages();
  return items
    .slice()
    .sort((a, b) => {
      const typeA = a.storage_type || '';
      const typeB = b.storage_type || '';
      if (typeA !== typeB) return typeA < typeB ? -1 : 1;
      const codeA = a.asset_code || '';
      const codeB = b.asset_code || '';
      if (codeA !== codeB) return codeA < codeB ? -1 : 1;
      return Number(a.id) - Number(b.id);
    })
    .map(r => ({
      id: r.id,
      asset_code: r.asset_code,
      storage_type: r.storage_type,
      manage_ip: r.manage_ip,
      asset_owner: r.asset_owner,
      resource_group: r.resource_group,
      location: locationText(r.floor, r.rack_column, r.rack_number),
      floor: r.floor,
      rack_column: r.rack_column,
      rack_number: r.rack_number,
      status: r.status,
      remark: r.remark,
      created_at: r.created_at,
      updated_at: r.updated_at
    }));
}

// ==================== 机房拓扑 + 硬件详情 ====================

function rackSortKey(column, number, id) {
  const c = column === null || column === undefined ? '' : String(column);
  const n = number === null || number === undefined ? Number.MAX_SAFE_INTEGER : Number(number);
  return [c, Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER, Number(id)];
}

function compareTuple(a, b) {
  for (let i = 0; i < a.length; i++) {
    if (a[i] === b[i]) continue;
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

/**
 * 按楼层返回所有 server 的拓扑位置 + 关联环境
 */
async function getServerTopologyByFloor(floor, envIds = null) {
  if (envIds && !envIds.length) return [];
  const idx = await loadIndex();
  const envIdSet = envIds ? new Set(envIds.map(idKey)) : null;

  const servers = idx.ds.servers
    .filter(s => s.status !== null && s.status !== undefined && s.status !== 'RETIRED')
    .filter(s => String(s.floor) === String(floor))
    .sort((a, b) => compareTuple(rackSortKey(a.rack_column, a.rack_number, a.id), rackSortKey(b.rack_column, b.rack_number, b.id)));

  const nodesByServer = new Map();
  for (const n of idx.ds.nodes.slice().sort(byIdAsc)) {
    if (n.server_id === null || n.server_id === undefined) continue;
    const key = idKey(n.server_id);
    if (!nodesByServer.has(key)) nodesByServer.set(key, []);
    nodesByServer.get(key).push(n);
  }

  const seen = new Map();
  for (const s of servers) {
    const serverNodes = nodesByServer.get(idKey(s.id)) || [];
    const rows = serverNodes.length > 0 ? serverNodes : [null];
    for (const n of rows) {
      const env = n && n.environment_id !== null && n.environment_id !== undefined
        ? idx.envById.get(idKey(n.environment_id)) || null
        : null;
      if (envIdSet && (!env || !envIdSet.has(idKey(env.id)))) continue;

      const row = {
        server_id: numericId(s.id),
        esn: s.esn,
        asset_code: s.asset_code,
        model: s.model,
        brand: s.brand,
        manage_ip: s.manage_ip,
        arch: s.arch,
        floor: s.floor,
        rack_column: s.rack_column,
        rack_number: s.rack_number,
        status: s.status,
        resource_group: s.resource_group,
        node_id: n ? n.id : null,
        node_type: n ? n.node_type : null,
        is_virtual: n ? !!n.is_virtual : false,
        is_healthy: n ? !!n.is_healthy : false,
        is_idle: n ? !!n.is_idle : false,
        product_version: n ? n.product_version : null,
        env_id: env ? env.id : null,
        cluster_ip: env ? env.cluster_ip : null,
        env_name: env ? env.name : null,
        env_purpose: env ? env.purpose : null
      };

      if (!seen.has(s.id)) {
        seen.set(s.id, row);
        continue;
      }
      const existing = seen.get(s.id);
      if (!existing.node_id || existing.is_virtual) {
        if (row.node_id && !row.is_virtual) seen.set(s.id, row);
      }
    }
  }
  return Array.from(seen.values());
}

/**
 * 列出所有有 server 的楼层（去重，升序）
 */
async function getFloorList(envIds = null) {
  const idx = await loadIndex();
  const activeServers = idx.ds.servers.filter(s =>
    s.status !== null && s.status !== undefined && s.status !== 'RETIRED' &&
    s.floor !== null && s.floor !== undefined && Number(s.floor) > 0
  );
  if (envIds) {
    if (!envIds.length) return [];
    const envIdSet = new Set(envIds.map(idKey));
    const floors = new Set();
    for (const n of idx.ds.nodes) {
      if (n.environment_id === null || n.environment_id === undefined) continue;
      if (!envIdSet.has(idKey(n.environment_id))) continue;
      if (n.server_id === null || n.server_id === undefined) continue;
      const s = idx.serverById.get(idKey(n.server_id));
      if (s && s.status !== null && s.status !== undefined && s.status !== 'RETIRED' &&
          s.floor !== null && s.floor !== undefined && Number(s.floor) > 0) {
        floors.add(s.floor);
      }
    }
    return [...floors].sort((a, b) => Number(a) - Number(b));
  }
  const floors = new Set(activeServers.map(s => s.floor));
  return [...floors].sort((a, b) => Number(a) - Number(b));
}

/**
 * 按楼层返回所有存储设备的拓扑位置
 */
async function getStorageTopologyByFloor(floor) {
  const items = await api.fetchExternalStorages();
  return items
    .filter(s => s.status !== null && s.status !== undefined && s.status !== 'RETIRED')
    .filter(s => String(s.floor) === String(floor))
    .sort((a, b) => compareTuple(
      rackSortKey(a.rack_column, a.rack_number, a.asset_code || ''),
      rackSortKey(b.rack_column, b.rack_number, b.asset_code || '')
    ))
    .map(r => ({
      id: r.id,
      asset_code: r.asset_code,
      storage_type: r.storage_type,
      manage_ip: r.manage_ip,
      asset_owner: r.asset_owner,
      resource_group: r.resource_group,
      floor: r.floor,
      rack_column: r.rack_column,
      rack_number: r.rack_number,
      status: r.status,
      remark: r.remark
    }));
}

/**
 * 列出指定 cluster_ip 集合对应的硬件配置（按节点/server 聚合）
 * 用于「硬件配件」tab 横向对比所有导入环境每个节点的网卡/CPU/内存/HBA/磁盘配置
 */
async function getImportedEnvHardwareSummary(clusterIps) {
  if (!clusterIps || clusterIps.length === 0) return [];
  const idx = await loadIndex();
  const ipSet = new Set(clusterIps);
  const envRows = idx.ds.environments.filter(e => e.cluster_ip && ipSet.has(e.cluster_ip));
  if (envRows.length === 0) return [];

  const nodeRows = [];
  for (const e of envRows) {
    for (const n of envNodes(idx, e.id)) {
      if (n.server_id !== null && n.server_id !== undefined) nodeRows.push(n);
    }
  }

  if (nodeRows.length === 0) {
    return envRows.map(e => ({
      cluster_ip: e.cluster_ip,
      env_name: e.name,
      env_purpose: e.purpose,
      env_type: e.env_type,
      node_count: e.node_count,
      node_id: null,
      node_type: null,
      is_virtual: null,
      is_healthy: null,
      server_id: null,
      manage_ip: null,
      esn: null,
      model: null,
      arch: null,
      nics: [],
      cpus: [],
      mems: [],
      hbas: [],
      disks: []
    }));
  }

  const envMap = new Map(envRows.map(e => [idKey(e.id), e]));
  const compMap = await fetchComponentsMap(nodeRows.map(n => n.server_id));

  return nodeRows.map(n => {
    const e = envMap.get(idKey(n.environment_id)) || {};
    const server = idx.serverById.get(idKey(n.server_id)) || {};
    const comps = compMap.get(idKey(n.server_id)) || emptyComponents();
    return {
      cluster_ip: e.cluster_ip,
      env_name: e.name,
      env_purpose: e.purpose,
      env_type: e.env_type,
      node_count: e.node_count,
      node_id: n.id,
      node_type: n.node_type,
      is_virtual: !!n.is_virtual,
      is_healthy: !!n.is_healthy,
      server_id: numericId(server.id),
      manage_ip: server.manage_ip,
      esn: server.esn,
      model: server.model,
      arch: server.arch,
      nics: pickFields(comps.nic, SUMMARY_COMPONENT_PROJECTIONS.nic),
      cpus: pickFields(comps.cpu, SUMMARY_COMPONENT_PROJECTIONS.cpu),
      mems: pickFields(comps.memory, SUMMARY_COMPONENT_PROJECTIONS.memory),
      hbas: pickFields(comps.hba, SUMMARY_COMPONENT_PROJECTIONS.hba),
      disks: pickFields(comps.disk, SUMMARY_COMPONENT_PROJECTIONS.disk)
    };
  });
}

/**
 * 单 server 的硬件详情（含 nic/hba/cpu/memory 聚合）
 */
async function getServerHardwareDetail(serverId, envIds = null) {
  if (envIds && !envIds.length) return null;
  const idx = await loadIndex();
  const serverRaw = idx.serverById.get(idKey(serverId));
  if (!serverRaw) return null;

  const envIdSet = envIds ? new Set(envIds.map(idKey)) : null;
  let nodeRows = idx.ds.nodes
    .filter(n => n.server_id !== null && n.server_id !== undefined && idKey(n.server_id) === idKey(serverId))
    .sort(byIdAsc);
  if (envIdSet) {
    nodeRows = nodeRows.filter(n =>
      n.environment_id !== null && n.environment_id !== undefined && envIdSet.has(idKey(n.environment_id))
    );
  }
  if (envIdSet && !nodeRows.length) return null;
  const node = nodeRows[0] || null;
  const env = node && node.environment_id !== null && node.environment_id !== undefined
    ? idx.envById.get(idKey(node.environment_id)) || null
    : null;

  const comps = await api.fetchServerComponents(serverRaw.id);

  return {
    server: {
      id: serverRaw.id,
      esn: serverRaw.esn,
      asset_code: serverRaw.asset_code,
      model: serverRaw.model,
      brand: serverRaw.brand,
      manage_ip: serverRaw.manage_ip,
      arch: serverRaw.arch,
      floor: serverRaw.floor,
      rack_column: serverRaw.rack_column,
      rack_number: serverRaw.rack_number,
      status: serverRaw.status,
      resource_group: serverRaw.resource_group
    },
    node: node ? {
      id: node.id,
      node_type: node.node_type,
      is_virtual: !!node.is_virtual,
      is_healthy: !!node.is_healthy,
      product_version: node.product_version,
      arch: node.arch,
      env_id: env ? env.id : null,
      cluster_ip: env ? env.cluster_ip : null,
      env_name: env ? env.name : null,
      env_purpose: env ? env.purpose : null
    } : null,
    nics: pickFields(comps.nic, DETAIL_COMPONENT_PROJECTIONS.nic),
    hbas: pickFields(comps.hba, DETAIL_COMPONENT_PROJECTIONS.hba),
    cpus: pickFields(comps.cpu, DETAIL_COMPONENT_PROJECTIONS.cpu),
    mems: pickFields(comps.memory, DETAIL_COMPONENT_PROJECTIONS.memory),
    disks: pickFields(comps.disk, DETAIL_COMPONENT_PROJECTIONS.disk)
  };
}

// ============================================================
// 适配层/模块辅助接口
// ============================================================

/**
 * 旧 SQL 形态的环境行（供 hardware_adapter 使用）
 */
async function listEnvRecords() {
  const idx = await loadIndex();
  return idx.ds.environments.map(e => {
    const u = envUser(idx, e);
    const manageIp = envNodes(idx, e.id)
      .map(n => n.manage_ip)
      .find(v => v !== null && v !== undefined && v !== '');
    return {
      id: e.id,
      cluster_ip: e.cluster_ip || null,
      env_scale: e.env_scale,
      env_type: e.env_type,
      node_count: e.node_count,
      version: e.version,
      status: e.status,
      purpose: e.purpose,
      arch: e.arch,
      env_name: e.name || null,
      resource_group: e.resource_group,
      user_id: e.user_id,
      username: u.username,
      user_name: u.user_name,
      manage_ip: manageIp || null,
      created_at: e.created_at,
      updated_at: e.updated_at
    };
  });
}

/**
 * 节点精简记录（供 hardware_adapter 使用）
 */
async function listNodeRecords() {
  const idx = await loadIndex();
  return idx.ds.nodes.map(n => ({
    id: n.id,
    environment_id: n.environment_id,
    manage_ip: n.manage_ip || null,
    is_virtual: !!n.is_virtual,
    arch: n.arch || null,
    product_version: n.product_version || null
  }));
}

/**
 * 按 environment_id 取单节点首个 manage_ip
 */
async function getSingleNodeManageIp(envId) {
  if (envId === null || envId === undefined) return null;
  const idx = await loadIndex();
  const node = envNodes(idx, envId)
    .sort(byIdAsc)
    .find(n => n.manage_ip !== null && n.manage_ip !== undefined && n.manage_ip !== '');
  return node ? node.manage_ip : null;
}

/**
 * 校验 ESN 对应 server 的节点是否属于指定 environment 集合（产品范围守卫）
 */
async function isServerInEnvs(esn, envIds) {
  if (!esn || !envIds || !envIds.length) return false;
  const idx = await loadIndex();
  const server = idx.serverByEsn.get(esn);
  if (!server) return false;
  const envIdSet = new Set(envIds.map(idKey));
  return idx.ds.nodes.some(n =>
    n.server_id !== null && n.server_id !== undefined && idKey(n.server_id) === idKey(server.id) &&
    n.environment_id !== null && n.environment_id !== undefined && envIdSet.has(idKey(n.environment_id))
  );
}

/**
 * 更新环境用途（PATCH /api/v1/environments/{id}）；其余旧字段（remark/user_info）API 不支持，忽略
 */
async function updateClusterPurpose(clusterIp, purpose) {
  const idx = await loadIndex();
  const env = idx.envByClusterIp.get(clusterIp);
  if (!env) return false;
  await api.updateEnvironment(env.id, { purpose });
  return true;
}

// 可用性标记：旧代码以 hardwareDb.pool 是否为真判断硬件数据源是否可用
const pool = { kind: 'hardware-api' };

module.exports = {
  pool,
  getClusterInfo,
  getClusterList,
  getNodeInfo,
  getNodesByEnvId,
  getNodes,
  getVnodeInfo,
  getClusterNodeIps,
  getNodePassword,
  getVnodePassword,
  getClusterAuthInfo,
  getNodeHardwareByEsn,
  getClusterHardwareOverview,
  getClusterArch,
  getAllNodesCredentials,
  getBatchEnvInfoByIps,
  getBatchEnvVersion,
  getBatchClusterBasicInfo,
  getBatchClusterArch,
  getBatchClusterMaintainer,
  getBatchClusterProduct,
  getBatchClusterGroupInfo,
  getClusterProductAndNodeList,
  getClusterProductAndNodeListByManageIp,
  getBatchNodeCount,
  getNodeProductVersion,
  getBatchEnvVersionByClusterIp,
  getNodesWithArch,
  getBatchClusterFullInfo,
  getClusterFullInfo,
  getAllNodesStatus,
  getBatchClusterLocation,
  getBatchScpHostClusterIp,
  getStorageList,
  getServerTopologyByFloor,
  getFloorList,
  getServerHardwareDetail,
  getImportedEnvHardwareSummary,
  getStorageTopologyByFloor,
  mapStatusNewToOld,
  mapArchNewToOld,
  listEnvRecords,
  listNodeRecords,
  getSingleNodeManageIp,
  isServerInEnvs,
  updateClusterPurpose
};
