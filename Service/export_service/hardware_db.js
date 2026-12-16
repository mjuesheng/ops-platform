/**
 * 硬件数据库服务模块
 * 处理 hardware_db 相关的查询操作
 *
 * 新库 schema（fastapi_db @ 198.51.100.38）：
 * - cluster → environment（cluster_ip 仍作为关联键）
 * - node + vnode → node（is_virtual 区分）
 * - component_*.esn → component_*.server_id 外键（JOIN server 拿 esn）
 * - bmc_ip / bmc_usr / bmc_pwd / esn / manage_usr / manage_pwd 移到 server 表
 *
 * 返回值保持旧库字段名 + 旧取值约定，业务层零改动：
 * - product 字段返回小写（hci/scp/hci_sec），按版本号映射 hci_sec
 * - arch 字段返回小写（x86_64/arm/c86）
 * - cluster_status 字段返回旧值（idle/busy/warning）
 * - group_info 字段返回中文旧值（稳定性/性能/可靠性...）
 * - user_info 字段返回 "姓名工号" 拼接字符串
 */

const mysql = require('mysql2/promise');
const config = require('../../config');
const logger = require('../utils/logger');
const log = logger.createLogger('hardware');

// 数据库配置
const hwDbConfig = config.loadDatabaseConfig().hardware_db || {};

// 创建连接池
// idleTimeout: 空闲 60s 主动断开，配合服务端 wait_timeout=600 双保险，避免连接残留堆积
// connectionLimit 50→20：本服务实测峰值 3 个并发，50 远超需求且对上游 DB 不友好
const pool = mysql.createPool({
  host: hwDbConfig.host,
  port: hwDbConfig.port || 3306,
  user: hwDbConfig.user,
  password: hwDbConfig.password,
  database: hwDbConfig.database,
  waitForConnections: true,
  connectionLimit: 20,
  queueLimit: 100,
  connectTimeout: 3000,
  idleTimeout: 60000,
  timezone: '+08:00',
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000
});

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
// 单集群查询
// ============================================================

/**
 * 获取集群信息（旧字段名兼容返回）
 */
async function getClusterInfo(clusterIp) {
  let [rows] = await pool.query(`
    SELECT e.id, e.cluster_ip, e.name, e.env_type, e.node_count, e.status, e.purpose,
           e.cluster_mask, e.cluster_gateway, e.resource_group,
           e.user_id, u.username, u.name AS user_name,
           e.version, e.arch, e.env_scale, e.pool_id, e.is_fixed
    FROM environment e
    LEFT JOIN user u ON e.user_id = u.id
    WHERE e.cluster_ip = ?
  `, [clusterIp]);

  // SINGLE 环境 cluster_ip 为 NULL，回退按 node.manage_ip 反查 environment
  if (rows.length === 0) {
    [rows] = await pool.query(`
      SELECT e.id, e.cluster_ip, e.name, e.env_type, e.node_count, e.status, e.purpose,
             e.cluster_mask, e.cluster_gateway, e.resource_group,
             e.user_id, u.username, u.name AS user_name,
             e.version, e.arch, e.env_scale, e.pool_id, e.is_fixed
      FROM environment e
      LEFT JOIN user u ON e.user_id = u.id
      JOIN node n ON n.environment_id = e.id
      WHERE n.manage_ip = ?
      LIMIT 1
    `, [clusterIp]);
  }

  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    id: r.id,
    cluster_ip: r.cluster_ip,
    name: r.name,
    product: mapProductNewToOld(r.env_type, r.version),
    env_type: r.env_type,
    user_info: buildUserInfo(r.username, r.user_name),
    user_id: r.user_id,
    group_info: mapGroupInfoNewToOld(r.resource_group),
    resource_group: r.resource_group,
    node_count: r.node_count,
    cluster_status: mapStatusNewToOld(r.status),
    status: r.status,
    purpose: r.purpose,
    remark: null, // 新库 environment 表无 remark 字段
    version: r.version,
    arch: r.arch,
    env_scale: r.env_scale,
    pool_id: r.pool_id,
    is_fixed: r.is_fixed
  };
}

/**
 * 获取集群列表（旧字段名兼容返回）
 */
async function getClusterList(filters = {}) {
  let query = `
    SELECT e.id, e.cluster_ip, e.env_type, e.env_scale, e.node_count, e.status, e.purpose,
           e.name AS env_name, e.resource_group, e.user_id, u.username, u.name AS user_name, e.version, e.arch,
           (SELECT n.manage_ip FROM node n WHERE n.environment_id = e.id AND n.manage_ip IS NOT NULL AND n.manage_ip != '' LIMIT 1) AS manage_ip
    FROM environment e
    LEFT JOIN user u ON e.user_id = u.id
    WHERE 1=1
  `;
  const params = [];

  if (filters.cluster_ip) {
    query += ' AND e.cluster_ip LIKE ?';
    params.push(`%${filters.cluster_ip}%`);
  }
  if (filters.user_info) {
    query += ' AND (u.username LIKE ? OR u.name LIKE ? OR CONCAT(u.username, u.name) LIKE ?)';
    const kw = `%${filters.user_info}%`;
    params.push(kw, kw, kw);
  }
  if (filters.group_info) {
    const newGroup = mapGroupInfoOldToNew(filters.group_info) || filters.group_info;
    query += ' AND e.resource_group = ?';
    params.push(newGroup);
  }
  if (filters.purpose) {
    query += ' AND e.purpose LIKE ?';
    params.push(`%${filters.purpose}%`);
  }
  if (filters.cluster_status) {
    const newStatus = mapStatusOldToNew(filters.cluster_status) || filters.cluster_status;
    query += ' AND e.status = ?';
    params.push(newStatus);
  }

  query += ' ORDER BY e.cluster_ip IS NULL, e.cluster_ip ASC, e.id ASC';

  const [rows] = await pool.query(query, params);
  return rows.map(r => ({
    id: r.id,
    cluster_ip: r.cluster_ip,
    manage_ip: r.manage_ip || null,
    env_name: r.env_name || null,
    env_scale: r.env_scale,
    version: r.version || null,
    arch: mapArchNewToOld(r.arch) || r.arch || null,
    product: mapProductNewToOld(r.env_type, r.version),
    sourceProduct: r.env_type ? String(r.env_type).trim().toLowerCase() : null,
    user_info: buildUserInfo(r.username, r.user_name),
    group_info: mapGroupInfoNewToOld(r.resource_group),
    node_count: r.node_count,
    cluster_status: mapStatusNewToOld(r.status),
    purpose: r.purpose,
    remark: null
  }));
}

/**
 * 获取节点信息（HCI 节点，is_virtual=0）
 * JOIN server 拿 bmc_ip / esn / manage_usr
 */
async function getNodeInfo(clusterIp) {
  const [rows] = await pool.query(`
    SELECT n.id, n.manage_ip, n.manage_pwd, n.os_info, n.product_version,
           n.node_type, n.arch, n.is_virtual, n.environment_id, n.server_id,
           n.user_id, n.pool_id, n.is_idle, n.is_healthy,
           s.esn, s.bmc_ip, s.bmc_usr, s.bmc_pwd, s.brand, s.vendor, s.model,
           s.manage_usr AS server_manage_usr, s.manage_pwd AS server_manage_pwd,
           s.floor, s.rack_column, s.rack_number,
           e.cluster_ip, e.env_type, e.version AS env_version
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    LEFT JOIN server s ON n.server_id = s.id
    WHERE e.cluster_ip = ? AND n.is_virtual = 0
  `, [clusterIp]);

  return rows.map(r => ({
    ...r,
    product: mapProductNewToOld(r.env_type, r.env_version),
    arch: mapArchNewToOld(r.arch) || r.arch,
    // 兼容旧字段名
    cluster_ip: r.cluster_ip,
    bmc_info: r.bmc_usr && r.bmc_pwd ? `${r.bmc_ip} ${r.bmc_usr}/${r.bmc_pwd}` : null,
    node_type: r.node_type ? String(r.node_type).toLowerCase() : r.node_type,
    location: [r.floor, r.rack_column, r.rack_number].filter(v => v !== null && v !== undefined && v !== '').join('-'),
    // 与 getAllNodesStatus 口径一致：is_idle→idle、!is_healthy→warning、否则 online
    status: r.is_idle ? 'idle' : (!r.is_healthy ? 'warning' : 'online')
  }));
}

/**
 * 按 environment_id 查节点列表（含 brand/model/esn），用于环境导入弹窗展开行
 * 与 getNodeInfo 不同：getNodeInfo 按 cluster_ip 查（单节点 cluster_ip 为 NULL 拿不到）
 */
async function getNodesByEnvId(envId) {
  const [rows] = await pool.query(`
    SELECT n.id AS node_id, n.manage_ip, n.node_type, n.is_virtual,
           s.brand, s.vendor, s.model, s.esn
    FROM node n
    LEFT JOIN server s ON n.server_id = s.id
    WHERE n.environment_id = ?
    ORDER BY n.is_virtual ASC, n.id ASC
  `, [envId]);
  return rows.map(r => ({
    node_id: r.node_id,
    manage_ip: r.manage_ip || null,
    node_type: r.node_type ? String(r.node_type).toLowerCase() : null,
    is_virtual: !!r.is_virtual,
    brand: r.brand || null,
    vendor: r.vendor || null,
    model: r.model || null,
    esn: r.esn || null
  }));
}

/**
 * 获取虚拟节点信息（SCP，is_virtual=1）
 */
async function getVnodeInfo(clusterIp) {
  const [rows] = await pool.query(`
    SELECT n.id, n.manage_ip, n.manage_pwd, n.os_info, n.product_version,
           n.node_type, n.arch, n.is_virtual, n.environment_id, n.server_id,
           n.user_id, n.pool_id, n.is_idle, n.is_healthy,
           s.esn, s.manage_ip AS host_ip,
           s.floor, s.rack_column, s.rack_number,
           e.cluster_ip, e.env_type, e.version AS env_version
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    LEFT JOIN server s ON n.server_id = s.id
    WHERE e.cluster_ip = ? AND n.is_virtual = 1
  `, [clusterIp]);

  return rows.map(r => ({
    ...r,
    product: mapProductNewToOld(r.env_type, r.env_version),
    arch: mapArchNewToOld(r.arch) || r.arch,
    cluster_ip: r.cluster_ip,
    node_type: r.node_type ? String(r.node_type).toLowerCase() : r.node_type,
    location: [r.floor, r.rack_column, r.rack_number].filter(v => v !== null && v !== undefined && v !== '').join('-'),
    // 与 getAllNodesStatus 口径一致：is_idle→idle、!is_healthy→warning、否则 online
    status: r.is_idle ? 'idle' : (!r.is_healthy ? 'warning' : 'online')
  }));
}

/**
 * 批量获取 HCI 集群的位置（多节点位置去重，全相同只返回一个）
 * @param {string[]} clusterIps
 * @returns {Promise<Map<string, string>>} cluster_ip -> location 字符串
 *   - 多节点位置相同：返回单个位置（如 "24-F-A02"）
 *   - 多节点位置不同：返回多个位置用 " | " 分隔（如 "24-F-A02 | 24-F-A03"）
 *   - 无数据：map 中无此 key（调用方 fallback '-'）
 */
async function getBatchClusterLocation(clusterIps) {
  if (!clusterIps || clusterIps.length === 0) return new Map();
  const placeholders = clusterIps.map(() => '?').join(',');
  const [rows] = await pool.query(`
    SELECT e.cluster_ip, n.id AS node_id, s.floor, s.rack_column, s.rack_number
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    LEFT JOIN server s ON n.server_id = s.id
    WHERE n.is_virtual = 0 AND e.cluster_ip IN (${placeholders})
    ORDER BY e.cluster_ip, n.id ASC
  `, clusterIps);

  const byCluster = new Map();
  rows.forEach(r => {
    if (!byCluster.has(r.cluster_ip)) byCluster.set(r.cluster_ip, []);
    byCluster.get(r.cluster_ip).push(r);
  });

  const result = new Map();
  byCluster.forEach((nodes, ip) => {
    const locations = nodes
      .map(n => [n.floor, n.rack_column, n.rack_number].filter(v => v !== null && v !== undefined && v !== '').join('-'))
      .filter(v => v !== '');
    if (locations.length === 0) return;  // 无位置信息，不加入 map
    const unique = [...new Set(locations)];
    result.set(ip, unique.join(' | '));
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
  if (!scpClusterIps || scpClusterIps.length === 0) return new Map();
  const placeholders = scpClusterIps.map(() => '?').join(',');
  // 思路：
  //   1) 每 SCP 集群取第一个 vnode 的 server_id（按 node.id ASC）
  //   2) 该 server 上找第一个 HCI 节点（is_virtual=0，按 node.id ASC）所属 environment 的 cluster_ip
  // 用子查询逐层取首行，避免 GROUP BY 与 only_full_group_by 冲突
  const [rows] = await pool.query(`
    SELECT scp_e.cluster_ip AS scp_cluster_ip,
           hci_e.cluster_ip AS hci_cluster_ip
    FROM environment scp_e
    JOIN (
      SELECT environment_id, server_id
      FROM (
        SELECT vn.environment_id, vn.server_id, vn.id AS vnode_id,
               ROW_NUMBER() OVER (PARTITION BY vn.environment_id ORDER BY vn.id ASC) AS rn
        FROM node vn
        WHERE vn.is_virtual = 1
      ) AS t
      WHERE rn = 1
    ) AS first_vn ON first_vn.environment_id = scp_e.id
    LEFT JOIN (
      SELECT t.server_id, t.environment_id
      FROM (
        SELECT hn.server_id, hn.environment_id,
               ROW_NUMBER() OVER (PARTITION BY hn.server_id ORDER BY hn.id ASC) AS rn
        FROM node hn
        WHERE hn.is_virtual = 0
      ) AS t
      WHERE t.rn = 1
    ) AS first_hn ON first_hn.server_id = first_vn.server_id
    LEFT JOIN environment hci_e ON hci_e.id = first_hn.environment_id
    WHERE scp_e.cluster_ip IN (${placeholders})
  `, scpClusterIps);

  const result = new Map();
  rows.forEach(r => {
    if (r.hci_cluster_ip) result.set(r.scp_cluster_ip, r.hci_cluster_ip);
  });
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
  const [rows] = await pool.query(`
    SELECT n.id, n.manage_ip, n.manage_pwd, n.os_info, n.product_version,
           n.node_type, n.arch, n.is_virtual, n.environment_id, n.server_id,
           n.user_id, n.pool_id, n.is_idle, n.is_healthy,
           s.esn, s.bmc_ip, s.bmc_usr, s.bmc_pwd, s.brand, s.vendor, s.model,
           s.manage_usr AS server_manage_usr, s.manage_pwd AS server_manage_pwd,
           s.floor, s.rack_column, s.rack_number,
           e.cluster_ip, e.env_type, e.version AS env_version
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    LEFT JOIN server s ON n.server_id = s.id
    WHERE n.environment_id = (
        SELECT n2.environment_id FROM node n2 WHERE n2.manage_ip = ? LIMIT 1
    ) AND n.is_virtual = 0
  `, [manageIp]);

  return rows.map(r => ({
    ...r,
    product: mapProductNewToOld(r.env_type, r.env_version),
    arch: mapArchNewToOld(r.arch) || r.arch,
    cluster_ip: r.cluster_ip,
    bmc_info: r.bmc_usr && r.bmc_pwd ? `${r.bmc_ip} ${r.bmc_usr}/${r.bmc_pwd}` : null,
    node_type: r.node_type ? String(r.node_type).toLowerCase() : r.node_type,
    location: [r.floor, r.rack_column, r.rack_number].filter(v => v !== null && v !== undefined && v !== '').join('-'),
    status: r.is_idle ? 'idle' : (!r.is_healthy ? 'warning' : 'online')
  }));
}

/**
 * 按 manage_ip 反查虚拟节点信息（SINGLE 环境回退路径）
 */
async function getVnodeInfoByManageIp(manageIp) {
  const [rows] = await pool.query(`
    SELECT n.id, n.manage_ip, n.manage_pwd, n.os_info, n.product_version,
           n.node_type, n.arch, n.is_virtual, n.environment_id, n.server_id,
           n.user_id, n.pool_id, n.is_idle, n.is_healthy,
           s.esn, s.manage_ip AS host_ip,
           s.floor, s.rack_column, s.rack_number,
           e.cluster_ip, e.env_type, e.version AS env_version
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    LEFT JOIN server s ON n.server_id = s.id
    WHERE n.environment_id = (
        SELECT n2.environment_id FROM node n2 WHERE n2.manage_ip = ? LIMIT 1
    ) AND n.is_virtual = 1
  `, [manageIp]);

  return rows.map(r => ({
    ...r,
    product: mapProductNewToOld(r.env_type, r.env_version),
    arch: mapArchNewToOld(r.arch) || r.arch,
    cluster_ip: r.cluster_ip,
    node_type: r.node_type ? String(r.node_type).toLowerCase() : r.node_type,
    location: [r.floor, r.rack_column, r.rack_number].filter(v => v !== null && v !== undefined && v !== '').join('-'),
    status: r.is_idle ? 'idle' : (!r.is_healthy ? 'warning' : 'online')
  }));
}

/**
 * 获取集群所有节点IP列表（逗号分隔）
 * SCP 用 is_virtual=1，其他用 is_virtual=0
 */
async function getClusterNodeIps(clusterIp) {
  const cluster = await getClusterInfo(clusterIp);
  const product = (cluster?.product || 'hci').toLowerCase();
  const isVirtual = product === 'scp' ? 1 : 0;

  // SINGLE 环境 cluster_ip 为 NULL，优先用 environment_id 查
  const [rows] = cluster?.id
    ? await pool.query(`
        SELECT manage_ip FROM node WHERE environment_id = ? AND is_virtual = ? AND manage_ip IS NOT NULL AND manage_ip != ''
      `, [cluster.id, isVirtual])
    : await pool.query(`
        SELECT n.manage_ip
        FROM node n
        JOIN environment e ON n.environment_id = e.id
        WHERE e.cluster_ip = ? AND n.is_virtual = ? AND n.manage_ip IS NOT NULL AND n.manage_ip != ''
      `, [clusterIp, isVirtual]);

  return rows.map(r => r.manage_ip).join(',');
}

/**
 * 获取节点密码（HCI，is_virtual=0）
 */
async function getNodePassword(clusterIp) {
  const cluster = await getClusterInfo(clusterIp);
  const [rows] = cluster?.id
    ? await pool.query(`SELECT manage_ip, manage_pwd FROM node WHERE environment_id = ? AND is_virtual = 0 LIMIT 1`, [cluster.id])
    : await pool.query(`
        SELECT n.manage_ip, n.manage_pwd
        FROM node n
        JOIN environment e ON n.environment_id = e.id
        WHERE e.cluster_ip = ? AND n.is_virtual = 0
        LIMIT 1
      `, [clusterIp]);
  return rows.length > 0 ? { ip: rows[0].manage_ip, password: rows[0].manage_pwd } : null;
}

/**
 * 获取虚拟节点密码（SCP，is_virtual=1）
 */
async function getVnodePassword(clusterIp) {
  const cluster = await getClusterInfo(clusterIp);
  const [rows] = cluster?.id
    ? await pool.query(`SELECT manage_ip, manage_pwd FROM node WHERE environment_id = ? AND is_virtual = 1 LIMIT 1`, [cluster.id])
    : await pool.query(`
        SELECT n.manage_ip, n.manage_pwd
        FROM node n
        JOIN environment e ON n.environment_id = e.id
        WHERE e.cluster_ip = ? AND n.is_virtual = 1
        LIMIT 1
      `, [clusterIp]);
  return rows.length > 0 ? { ip: rows[0].manage_ip, password: rows[0].manage_pwd } : null;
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
 * 新库直接读 node.arch，无需 JOIN component_cpu
 */
async function getClusterArch(productType, clusterIp) {
  const product = (productType || 'hci').toLowerCase();

  // HCI 优先读 node.arch（虚拟节点可能无 arch，跳过 is_virtual=0）
  if (product.includes('hci')) {
    const [rows] = await pool.query(`
      SELECT n.arch
      FROM node n
      JOIN environment e ON n.environment_id = e.id
      WHERE e.cluster_ip = ? AND n.is_virtual = 0 AND n.arch IS NOT NULL
      LIMIT 1
    `, [clusterIp]);
    if (rows.length > 0 && rows[0].arch) {
      return mapArchNewToOld(rows[0].arch) || '-';
    }
  }

  // 兜底：从 environment.arch 读（SCP 集群 / HCI 节点无 arch 时）
  const [envRows] = await pool.query(
    `SELECT arch FROM environment WHERE cluster_ip = ? AND arch IS NOT NULL AND arch != '' LIMIT 1`,
    [clusterIp]
  );
  if (envRows.length > 0 && envRows[0].arch) {
    return mapArchNewToOld(envRows[0].arch) || '-';
  }
  return '-';
}

/**
 * 根据 ESN 获取节点硬件信息
 * 新库 component_* 用 server_id 外键，需要 JOIN server
 */
async function getNodeHardwareByEsn(esn) {
  log.info(`[硬件查询] 开始查询ESN: ${esn}`);

  if (!esn) {
    log.warn(`[硬件查询] ESN为空`);
    return null;
  }

  const hwTables = ['cpu', 'disk', 'ex_storage', 'gpu', 'hba', 'memory', 'nic', 'power', 'raid'];
  const result = {};

  for (const table of hwTables) {
    const fullTable = `component_${table}`;
    try {
      const [rows] = await pool.query(
        `SELECT c.* FROM ${fullTable} c JOIN server s ON c.server_id = s.id WHERE s.esn = ?`,
        [esn]
      );
      result[table] = rows;
      if (rows.length > 0) {
        log.info(`[硬件查询] ${fullTable}: 找到 ${rows.length} 条记录`);
      }
    } catch (e) {
      log.error(`[硬件查询] 查询 ${fullTable} 失败: ${e.message}`);
      result[table] = [];
    }
  }

  const stats = Object.entries(result).map(([k, v]) => `${k}=${v.length}`).join(', ');
  log.info(`[硬件查询] 查询结果: ${stats}`);
  return result;
}

/**
 * 获取集群硬件概览
 * 新库：environment → node → server → component_* 三层 JOIN
 * 注意：新库 component_cpu / component_memory 通过 server_id 关联，旧库用 node_ip 关联
 */
async function getClusterHardwareOverview(clusterIp) {
  const cluster = await getClusterInfo(clusterIp);
  if (!cluster) return null;

  const nodes = await getNodeInfo(clusterIp);
  const serverIds = nodes.filter(n => n.server_id).map(n => n.server_id);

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

  const ph = serverIds.map(() => '?').join(',');
  const [cpuRows] = await pool.query(
    `SELECT COALESCE(SUM(cores), 0) as total FROM component_cpu WHERE server_id IN (${ph})`,
    serverIds
  );
  const [memRows] = await pool.query(
    `SELECT COALESCE(SUM(size), 0) as total FROM component_memory WHERE server_id IN (${ph})`,
    serverIds
  );

  return {
    nodeCount: cluster.node_count || nodes.length,
    totalCpuCores: cpuRows[0]?.total || 0,
    totalMemoryGB: Math.round((memRows[0]?.total || 0) / 1024),
    groupInfo: cluster.group_info,
    purpose: cluster.purpose,
    status: cluster.cluster_status
  };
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

  const ph = clusterIps.map(() => '?').join(',');
  const [nodes] = await pool.query(`
    SELECT e.cluster_ip, e.env_type, e.version AS env_version,
           n.manage_ip, n.manage_pwd, n.node_type, n.is_virtual, n.os_info,
           s.bmc_ip, s.bmc_usr, s.bmc_pwd
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    LEFT JOIN server s ON n.server_id = s.id
    WHERE n.manage_ip IS NOT NULL
      AND e.cluster_ip IN (${ph})
    ORDER BY e.cluster_ip, n.manage_ip
  `, clusterIps);

  return nodes.map(row => {
    const bmcUser = row.bmc_usr;
    const bmcPwd = row.bmc_pwd;
    return {
      clusterIp: row.cluster_ip,
      product: mapProductNewToOld(row.env_type, row.env_version),
      manageIp: row.manage_ip,
      manageUser: 'root',
      managePassword: row.manage_pwd ? row.manage_pwd + 'sangfornetwork' : null,
      managePort: row.is_virtual ? 22345 : 22,
      bmcIp: row.bmc_ip,
      bmcUser: bmcUser,
      bmcPassword: bmcPwd,
      bmcPort: 443,
      osInfo: row.os_info,
      nodeType: row.node_type ? String(row.node_type).toLowerCase() : row.node_type
    };
  });
}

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
    idleTimeout: 60000,
    timezone: '+08:00'
  });

  return { pool: opsPoolCache, config: dbConfig.dfx_ops_console };
}

// ============================================================
// 批量查询
// ============================================================

/**
 * 按 IP 批量查环境信息（统一适配集群 + 单节点）
 *
 * 旧实现 getBatchCluster* 系列用 `WHERE e.cluster_ip IN (...)`，
 * 单节点环境 cluster_ip=NULL、IP 落在 node.manage_ip，全部漏掉。
 * 这里一条 SQL LEFT JOIN node，集群/单节点都能命中，hit_ip 作 key 返回。
 *
 * @param {string[]} ips - 想查的 IP 列表（cluster_ip 或 manage_ip）
 * @param {string[]} fields - 想要的字段，从 'maintainer'|'product'|'basicInfo'|'arch'|'groupInfo' 里选
 * @returns {Promise<Map<string, object>>} Map<ip, {...requestedFields}>
 */
async function getBatchEnvInfoByIps(ips, fields) {
  const result = new Map();
  if (!ips || ips.length === 0 || !fields || fields.length === 0) return result;

  const want = new Set(fields);
  const ph = ips.map(() => '?').join(',');

  // 一条 SQL：cluster_ip 或 manage_ip 任一命中即返回；LEFT JOIN node/user 拿齐所有可能字段
  const [rows] = await pool.query(`
    SELECT
      COALESCE(e.cluster_ip, n.manage_ip) AS hit_ip,
      e.env_type, e.version, e.node_count, e.resource_group, e.user_id,
      n.arch, n.is_virtual,
      u.username, u.name AS user_name
    FROM environment e
    LEFT JOIN node n ON n.environment_id = e.id
    LEFT JOIN user u ON e.user_id = u.id
    WHERE e.cluster_ip IN (${ph}) OR n.manage_ip IN (${ph})
  `, [...ips, ...ips]);

  // 集群 env 因 LEFT JOIN node 产生多行（每节点一行），用 Map 按 hit_ip 去重，先到先得
  // 同一 env 的 env_type/version/node_count/resource_group/user_id 跨行相同，安全
  // arch 是 per-node 字段，单独"取第一个非空"（与旧 getBatchClusterArch 的 is_virtual=0 语义一致）
  for (const r of rows) {
    if (!r.hit_ip) continue;
    const ip = r.hit_ip;
    let entry = result.get(ip);
    if (!entry) {
      entry = {};
      result.set(ip, entry);
    }
    if (want.has('maintainer') && entry.maintainer === undefined) {
      entry.maintainer = buildUserInfo(r.username, r.user_name) || null;
    }
    if (want.has('product') && entry.product === undefined) {
      entry.product = mapProductNewToOld(r.env_type, r.version);
    }
    if (want.has('basicInfo') && entry.basicInfo === undefined) {
      entry.basicInfo = {
        product: mapProductNewToOld(r.env_type, r.version),
        node_count: r.node_count
      };
    }
    if (want.has('groupInfo') && entry.groupInfo === undefined) {
      entry.groupInfo = mapGroupInfoNewToOld(r.resource_group) || '';
    }
    // arch 取第一个非空且 is_virtual=0 的（与旧 getBatchClusterArch 一致）
    if (want.has('arch') && entry.arch === undefined && r.is_virtual === 0 && r.arch) {
      entry.arch = mapArchNewToOld(r.arch);
    }
  }
  return result;
}

/**
 * 批量获取环境产品版本（从 node 表，含 is_virtual=0/1）
 */
async function getBatchEnvVersion(clusterIps) {
  if (!clusterIps || clusterIps.length === 0) return new Map();
  const ph = clusterIps.map(() => '?').join(',');
  const [rows] = await pool.query(`
    SELECT e.cluster_ip, n.product_version
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    WHERE e.cluster_ip IN (${ph}) AND n.product_version IS NOT NULL AND n.product_version != ''
  `, clusterIps);

  const versionMap = new Map();
  rows.forEach(r => {
    if (r.product_version) versionMap.set(r.cluster_ip, r.product_version.trim());
  });
  return versionMap;
}

/**
 * 批量获取集群基础信息（product + node_count）
 * 单节点兼容：通过 getBatchEnvInfoByIps 统一查询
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
 * 批量获取集群 CPU 架构（新库直接读 node.arch）
 * 单节点兼容：通过 getBatchEnvInfoByIps 统一查询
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
 * 单节点兼容：通过 getBatchEnvInfoByIps 统一查询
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
 * 批量获取集群产品类型（小写返回，按版本号映射 hci_sec）
 * 单节点兼容：通过 getBatchEnvInfoByIps 统一查询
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
 * 单节点兼容：通过 getBatchEnvInfoByIps 统一查询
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
 * 新库 node_list 字段取消，从 node 表反查 GROUP_CONCAT
 */
async function getClusterProductAndNodeList(clusterIp) {
  const [rows] = await pool.query(`
    SELECT e.env_type, e.version,
           (SELECT GROUP_CONCAT(n.manage_ip) FROM node n
            WHERE n.environment_id = e.id AND n.manage_ip IS NOT NULL) AS node_list
    FROM environment e
    WHERE e.cluster_ip = ?
  `, [clusterIp]);

  if (rows.length === 0) return null;
  return {
    product: mapProductNewToOld(rows[0].env_type, rows[0].version),
    node_list: rows[0].node_list || ''
  };
}

/**
 * 按 manage_ip 反查集群产品类型 + 节点 IP 列表
 * 用于 SINGLE 环境：hardware_db.environment.cluster_ip 为 NULL，
 * 但 env_info.cluster_ip 填的是 manage_ip，按 cluster_ip 查不到时回退用 manage_ip 查。
 */
async function getClusterProductAndNodeListByManageIp(manageIp) {
  const [rows] = await pool.query(`
    SELECT e.id, e.env_type, e.version,
           (SELECT GROUP_CONCAT(n2.manage_ip) FROM node n2
            WHERE n2.environment_id = e.id AND n2.manage_ip IS NOT NULL) AS node_list
    FROM environment e
    JOIN node n ON n.environment_id = e.id AND n.manage_ip = ?
    LIMIT 1
  `, [manageIp]);

  if (rows.length === 0) return null;
  return {
    product: mapProductNewToOld(rows[0].env_type, rows[0].version),
    node_list: rows[0].node_list || ''
  };
}

/**
 * 批量获取集群节点数（新库 node.is_virtual 区分 HCI/SCP）
 */
async function getBatchNodeCount(clusterIps) {
  const result = new Map();
  if (!clusterIps || clusterIps.length === 0) return result;
  const ph = clusterIps.map(() => '?').join(',');

  clusterIps.forEach(ip => result.set(ip, { node_count: 0, vnode_count: 0 }));

  const [rows] = await pool.query(`
    SELECT e.cluster_ip, n.is_virtual, COUNT(*) AS cnt
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    WHERE e.cluster_ip IN (${ph})
    GROUP BY e.cluster_ip, n.is_virtual
  `, clusterIps);

  rows.forEach(r => {
    if (!result.has(r.cluster_ip)) {
      result.set(r.cluster_ip, { node_count: 0, vnode_count: 0 });
    }
    if (r.is_virtual === 1 || r.is_virtual === true) {
      result.get(r.cluster_ip).vnode_count = r.cnt;
    } else {
      result.get(r.cluster_ip).node_count = r.cnt;
    }
  });

  return result;
}

/**
 * 获取单集群节点的 product_version（fallback 用）
 */
async function getNodeProductVersion(clusterIp) {
  const [rows] = await pool.query(`
    SELECT n.product_version
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    WHERE e.cluster_ip = ? AND n.product_version IS NOT NULL
    LIMIT 1
  `, [clusterIp]);
  if (rows.length === 0) return null;
  return rows[0].product_version || null;
}

/**
 * 按 cluster_ip 批量查 environment.version（HCI 集群版本号，varchar(64)）
 * 用于 SCP issue 模板里 az_name（HCI 集群 IP）→ HCI 版本填充
 * 单节点 env cluster_ip=NULL 不会命中，az_name 是集群 IP 时用得到
 */
async function getBatchEnvVersionByClusterIp(clusterIps) {
  const result = new Map();
  if (!clusterIps || clusterIps.length === 0) return result;
  const ph = clusterIps.map(() => '?').join(',');
  const [rows] = await pool.query(`
    SELECT cluster_ip, version
    FROM environment
    WHERE cluster_ip IN (${ph}) AND version IS NOT NULL AND version != ''
  `, clusterIps);
  rows.forEach(r => {
    if (r.version) result.set(r.cluster_ip, r.version.trim());
  });
  return result;
}

/**
 * 获取集群节点列表含 CPU 架构（用于监控页面）
 * 新库直接读 node.arch，无需 JOIN component_cpu
 */
async function getNodesWithArch(clusterIp) {
  const [rows] = await pool.query(`
    SELECT n.*, n.arch,
           s.esn, s.bmc_ip, s.bmc_usr, s.bmc_pwd, s.brand, s.vendor, s.model,
           e.cluster_ip, e.env_type, e.version AS env_version
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    LEFT JOIN server s ON n.server_id = s.id
    WHERE e.cluster_ip = ? AND n.is_virtual = 0
  `, [clusterIp]);

  return rows.map(r => ({
    ...r,
    arch: mapArchNewToOld(r.arch) || r.arch,
    cluster_ip: r.cluster_ip,
    product: mapProductNewToOld(r.env_type, r.env_version)
  }));
}

/**
 * 批量获取集群完整信息（用于流水线同步规则列表）
 */
async function getBatchClusterFullInfo(clusterIps) {
  const result = new Map();
  if (!clusterIps || clusterIps.length === 0) return result;
  const ph = clusterIps.map(() => '?').join(',');
  const [rows] = await pool.query(`
    SELECT e.cluster_ip, e.env_type, e.version, e.status, e.purpose,
           e.resource_group, e.user_id, e.node_count,
           u.username, u.name AS user_name
    FROM environment e
    LEFT JOIN user u ON e.user_id = u.id
    WHERE e.cluster_ip IN (${ph})
  `, clusterIps);
  rows.forEach(r => {
    result.set(r.cluster_ip, {
      cluster_ip: r.cluster_ip,
      cluster_status: mapStatusNewToOld(r.status),
      status: r.status,
      purpose: r.purpose,
      remark: null,
      product: mapProductNewToOld(r.env_type, r.version),
      user_info: buildUserInfo(r.username, r.user_name),
      group_info: mapGroupInfoNewToOld(r.resource_group),
      node_count: r.node_count
    });
  });
  return result;
}

/**
 * 获取单集群完整信息（用于流水线同步规则 CRUD）
 */
async function getClusterFullInfo(clusterIp) {
  const [rows] = await pool.query(`
    SELECT e.cluster_ip, e.env_type, e.version, e.status, e.purpose,
           e.resource_group, e.user_id, e.node_count,
           u.username, u.name AS user_name,
           (SELECT GROUP_CONCAT(n.manage_ip) FROM node n
            WHERE n.environment_id = e.id AND n.manage_ip IS NOT NULL) AS node_list
    FROM environment e
    LEFT JOIN user u ON e.user_id = u.id
    WHERE e.cluster_ip = ?
  `, [clusterIp]);

  if (rows.length === 0) return null;
  const r = rows[0];
  return {
    cluster_ip: r.cluster_ip,
    cluster_status: mapStatusNewToOld(r.status),
    status: r.status,
    purpose: r.purpose,
    remark: null,
    product: mapProductNewToOld(r.env_type, r.version),
    user_info: buildUserInfo(r.username, r.user_name),
    group_info: mapGroupInfoNewToOld(r.resource_group),
    node_count: r.node_count,
    node_list: r.node_list || ''
  };
}

/**
 * 获取所有节点的 manage_ip + status + cluster_ip
 * 新库 node.is_idle + node.is_healthy 两个布尔字段，需映射到旧 status 字符串
 * 旧 status 取值：online/offline/idle 等（业务代码主要判断是否 idle）
 */
async function getAllNodesStatus() {
  const [rows] = await pool.query(`
    SELECT n.manage_ip, n.is_idle, n.is_healthy, n.is_virtual,
           e.cluster_ip
    FROM node n
    JOIN environment e ON n.environment_id = e.id
    WHERE n.manage_ip IS NOT NULL AND n.manage_ip != ''
  `);

  // 映射 is_idle/is_healthy → 旧 status 字符串
  return rows.map(r => {
    let status;
    if (r.is_idle) status = 'idle';
    else if (!r.is_healthy) status = 'warning';
    else status = 'online';
    return {
      manage_ip: r.manage_ip,
      status: status,
      cluster_ip: r.cluster_ip,
      is_virtual: r.is_virtual ? 1 : 0
    };
  });
}

/**
 * 获取所有外置存储列表（external_storage 表）
 * 直接展示新库数据，无需导入/转换
 */
async function getStorageList() {
  const [rows] = await pool.query(`
    SELECT id, asset_code, storage_type, manage_ip, asset_owner, resource_group,
           floor, rack_column, rack_number, status, remark,
           created_at, updated_at
    FROM external_storage
    ORDER BY storage_type, asset_code
  `);
  return rows.map(r => ({
    id: r.id,
    asset_code: r.asset_code,
    storage_type: r.storage_type,
    manage_ip: r.manage_ip,
    asset_owner: r.asset_owner,
    resource_group: r.resource_group,
    location: [r.floor, r.rack_column, r.rack_number].filter(v => v !== null && v !== undefined && v !== '').join('-'),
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

/**
 * 按楼层返回所有 server 的拓扑位置 + 关联环境
 * @param {number} floor - 楼层（如 24）
 * @returns {Array} server 列表，每项含 server_id/manage_ip/esn/model/floor/rack_column/rack_number/status/arch
 *                  + 关联的 environment（cluster_ip, name）+ 节点（node_type, arch, is_healthy）
 */
async function getServerTopologyByFloor(floor, envIds = null) {
  if (envIds && !envIds.length) return [];
  const sql = `
    SELECT s.id AS server_id, s.esn, s.asset_code, s.model, s.brand, s.manage_ip, s.arch,
           s.floor, s.rack_column, s.rack_number, s.status, s.resource_group,
           n.id AS node_id, n.node_type, n.is_virtual, n.is_healthy, n.is_idle,
           n.product_version, n.arch AS node_arch,
           e.id AS env_id, e.cluster_ip, e.name AS env_name, e.purpose AS env_purpose
      FROM server s
      LEFT JOIN node n ON n.server_id = s.id
      LEFT JOIN environment e ON e.id = n.environment_id
     WHERE s.floor = ?
       AND s.status != 'RETIRED' ${envIds ? 'AND e.id IN (?)' : ''}
     ORDER BY s.rack_column, s.rack_number, s.id, n.id`;
  const [rows] = await pool.query(sql, envIds ? [floor, envIds] : [floor]);
  // 一台物理机可能有多个 node（关联多个环境），按 server_id 去重，只取第一个非虚拟节点 + 第一个环境
  const seen = new Map();
  rows.forEach(r => {
    if (seen.has(r.server_id)) {
      // 已存在，只在当前没有非虚拟节点且这个是非虚拟节点时替换
      const existing = seen.get(r.server_id);
      if (!existing.node_id || existing.is_virtual) {
        if (r.node_id && !r.is_virtual) {
          seen.set(r.server_id, r);
        }
      }
      return;
    }
    seen.set(r.server_id, r);
  });
  return Array.from(seen.values()).map(r => ({
    server_id: r.server_id,
    esn: r.esn,
    asset_code: r.asset_code,
    model: r.model,
    brand: r.brand,
    manage_ip: r.manage_ip,
    arch: r.arch,
    floor: r.floor,
    rack_column: r.rack_column,
    rack_number: r.rack_number,
    status: r.status,
    resource_group: r.resource_group,
    node_id: r.node_id,
    node_type: r.node_type,
    is_virtual: !!r.is_virtual,
    is_healthy: !!r.is_healthy,
    is_idle: !!r.is_idle,
    product_version: r.product_version,
    env_id: r.env_id,
    cluster_ip: r.cluster_ip,
    env_name: r.env_name,
    env_purpose: r.env_purpose
  }));
}

/**
 * 列出所有有 server 的楼层（去重，升序）
 */
async function getFloorList(envIds = null) {
  if (envIds) {
    if (!envIds.length) return [];
    const [rows] = await pool.query(`SELECT DISTINCT s.floor AS floor_no FROM server s JOIN node n ON n.server_id=s.id
       WHERE n.environment_id IN (?) AND s.floor > 0 AND s.status != 'RETIRED' ORDER BY s.floor`,[envIds]);
    return rows.map(r => r.floor_no);
  }
  const [rows] = await pool.query(
    `SELECT DISTINCT floor AS floor_no FROM server WHERE floor IS NOT NULL AND floor > 0 AND status != 'RETIRED' ORDER BY floor`
  );
  return rows.map(r => r.floor_no);
}

/**
 * 按楼层返回所有存储设备的拓扑位置
 * @param {number} floor - 楼层
 * @returns {Array} storage 列表，每项含 id/asset_code/storage_type/manage_ip/floor/rack_column/rack_number/status
 */
async function getStorageTopologyByFloor(floor) {
  const [rows] = await pool.query(
    `SELECT id, asset_code, storage_type, manage_ip, asset_owner, resource_group,
            floor, rack_column, rack_number, status, remark
       FROM external_storage
      WHERE floor = ?
        AND status != 'RETIRED'
      ORDER BY rack_column, rack_number, asset_code`,
    [floor]
  );
  return rows;
}

/**
 * 列出指定 cluster_ip 集合对应的硬件配置（按节点/server 聚合）
 * 用于「硬件配件」tab 横向对比所有导入环境每个节点的网卡/CPU/内存/HBA/磁盘配置
 *
 * @param {string[]} clusterIps - 已导入环境的 cluster_ip 集合
 * @returns {Array} 每项代表一个节点（server），含 cluster_ip, env_name, env_purpose, env_type,
 *                  node_id, node_type, is_virtual, is_healthy, server_id, manage_ip, esn, model, arch,
 *                  nics[], cpus[], mems[], hbas[], disks[]（仅本节点的硬件）
 */
async function getImportedEnvHardwareSummary(clusterIps) {
  if (!clusterIps || clusterIps.length === 0) return [];
  // 1. environment 表取 envRows
  const placeholders = clusterIps.map(() => '?').join(',');
  const [envRows] = await pool.query(
    `SELECT id, cluster_ip, name AS env_name, purpose AS env_purpose, env_type, node_count
       FROM environment
      WHERE cluster_ip IN (${placeholders})`,
    clusterIps
  );
  if (envRows.length === 0) return [];

  // 2. node + server + environment 关联，按节点（server）展开
  const envIds = envRows.map(e => e.id);
  const envIdPh = envIds.map(() => '?').join(',');
  const [nodeRows] = await pool.query(
    `SELECT n.id AS node_id, n.node_type, n.is_virtual, n.is_healthy, n.environment_id,
            s.id AS server_id, s.esn, s.manage_ip, s.model, s.brand, s.arch
       FROM node n
       JOIN server s ON s.id = n.server_id
      WHERE n.environment_id IN (${envIdPh})
        AND n.server_id IS NOT NULL`,
    envIds
  );

  const envMap = new Map();
  envRows.forEach(e => envMap.set(e.id, e));

  if (nodeRows.length === 0) {
    // 环境没有节点关联硬件，返回环境级空记录
    return envRows.map(e => ({
      cluster_ip: e.cluster_ip,
      env_name: e.env_name,
      env_purpose: e.env_purpose,
      env_type: e.env_type,
      node_count: e.node_count,
      node_id: null, node_type: null, is_virtual: null, is_healthy: null,
      server_id: null, manage_ip: null, esn: null, model: null, arch: null,
      nics: [], cpus: [], mems: [], hbas: [], disks: []
    }));
  }

  const allServerIds = nodeRows.map(n => n.server_id);
  const serverPh = allServerIds.map(() => '?').join(',');
  const [nicRows] = await pool.query(
    `SELECT server_id, dev_name, model, vendor, interface_type, link_status, max_speed, optical_module
       FROM component_nic WHERE server_id IN (${serverPh})`,
    allServerIds
  );
  const [cpuRows] = await pool.query(
    `SELECT server_id, model, vendor, core_count, thread_count, slot, max_speed, arch
       FROM component_cpu WHERE server_id IN (${serverPh})`,
    allServerIds
  );
  const [memRows] = await pool.query(
    `SELECT server_id, model, vendor, capacity, slot, speed, dev_name
       FROM component_memory WHERE server_id IN (${serverPh})`,
    allServerIds
  );
  const [hbaRows] = await pool.query(
    `SELECT server_id, dev_name, model, vendor, link_status, controller_chip_model, firmware_version
       FROM component_hba WHERE server_id IN (${serverPh})`,
    allServerIds
  );
  const [diskRows] = await pool.query(
    `SELECT server_id, model, vendor, capacity, type, interface_type, dev_name
       FROM component_disk WHERE server_id IN (${serverPh})`,
    allServerIds
  );

  // server_id → components 分组
  const nicsByServer = new Map();
  const cpusByServer = new Map();
  const memsByServer = new Map();
  const hbasByServer = new Map();
  const disksByServer = new Map();
  const groupBy = (m, key, row) => {
    if (!m.has(key)) m.set(key, []);
    m.set(key, [...m.get(key), row]);
  };
  nicRows.forEach(r => groupBy(nicsByServer, r.server_id, r));
  cpuRows.forEach(r => groupBy(cpusByServer, r.server_id, r));
  memRows.forEach(r => groupBy(memsByServer, r.server_id, r));
  hbaRows.forEach(r => groupBy(hbasByServer, r.server_id, r));
  diskRows.forEach(r => groupBy(disksByServer, r.server_id, r));

  // 4. 每个节点一行，带 environment 信息 + 本节点的硬件
  return nodeRows.map(n => {
    const e = envMap.get(n.environment_id) || {};
    return {
      cluster_ip: e.cluster_ip,
      env_name: e.env_name,
      env_purpose: e.env_purpose,
      env_type: e.env_type,
      node_count: e.node_count,
      node_id: n.node_id,
      node_type: n.node_type,
      is_virtual: !!n.is_virtual,
      is_healthy: !!n.is_healthy,
      server_id: n.server_id,
      manage_ip: n.manage_ip,
      esn: n.esn,
      model: n.model,
      arch: n.arch,
      nics: nicsByServer.get(n.server_id) || [],
      cpus: cpusByServer.get(n.server_id) || [],
      mems: memsByServer.get(n.server_id) || [],
      hbas: hbasByServer.get(n.server_id) || [],
      disks: disksByServer.get(n.server_id) || []
    };
  });
}

/**
 * 单 server 的硬件详情（含 nic/hba/cpu/memory 聚合）
 */
async function getServerHardwareDetail(serverId, envIds = null) {
  if (envIds && !envIds.length) return null;
  // 基础信息
  const [serverRows] = await pool.query(
    `SELECT id, esn, asset_code, model, brand, manage_ip, arch, floor, rack_column, rack_number, status, resource_group
       FROM server WHERE id = ?`, [serverId]
  );
  if (serverRows.length === 0) return null;
  const server = serverRows[0];

  // 关联环境
  const [nodeRows] = await pool.query(
    `SELECT n.id, n.node_type, n.is_virtual, n.is_healthy, n.product_version, n.arch,
            e.id AS env_id, e.cluster_ip, e.name AS env_name, e.purpose AS env_purpose
       FROM node n LEFT JOIN environment e ON e.id = n.environment_id
       WHERE n.server_id = ? ${envIds ? 'AND n.environment_id IN (?)' : ''}`, envIds ? [serverId, envIds] : [serverId]
  );
  if (envIds && !nodeRows.length) return null;
  const node = nodeRows[0] || null;

  // 网卡
  const [nics] = await pool.query(
    `SELECT id, dev_name, model, vendor, interface_type, link_status, max_speed, optical_module, mac_address
       FROM component_nic WHERE server_id = ?`, [serverId]
  );

  // HBA
  const [hbas] = await pool.query(
    `SELECT id, dev_name, model, vendor, link_status, controller_chip_model, firmware_version
       FROM component_hba WHERE server_id = ?`, [serverId]
  );

  // CPU
  const [cpus] = await pool.query(
    `SELECT id, model, vendor, core_count, thread_count, slot, max_speed, arch
       FROM component_cpu WHERE server_id = ?`, [serverId]
  );

  // 内存
  const [mems] = await pool.query(
    `SELECT id, model, vendor, capacity, slot, speed, dev_name
       FROM component_memory WHERE server_id = ?`, [serverId]
  );

  // 磁盘
  const [disks] = await pool.query(
    `SELECT id, model, vendor, capacity, type, interface_type, dev_name
       FROM component_disk WHERE server_id = ?`, [serverId]
  );

  return {
    server,
    node: node ? {
      ...node,
      is_virtual: !!node.is_virtual,
      is_healthy: !!node.is_healthy
    } : null,
    nics,
    hbas,
    cpus,
    mems,
    disks
  };
}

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
  mapArchNewToOld
};
