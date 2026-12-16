/**
 * hardware_db 适配层 — 与 hardware_db 解耦的对外接口
 *
 * 设计目的：
 *   hardware_db.environment 表结构变动（字段改名/加字段/换主键）时，dfx-ops-console
 *   业务层（platform_db.js / env.js / ops.js）不动，只改本文件。
 *
 * 对外暴露的 envKey 概念：
 *   - 集群环境：envKey = 'cluster-{cluster_ip}'，envType = 'CLUSTER'
 *   - 单节点环境：envKey = 'single-{environment.id}'，envType = 'SINGLE'
 *   调用方只用 envKey，不直接引用 hardware_db 字段名。
 *
 * 当前实现：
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

/**
 * 生成 envKey
 * @param {object} envRow - hardware_db.environment 行（含 id, cluster_ip, env_scale）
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
  if (!envId) return null;
  const pool = hardwareDb.pool;
  const [rows] = await pool.query(
    `SELECT manage_ip FROM node WHERE environment_id = ? AND manage_ip IS NOT NULL AND manage_ip != '' LIMIT 1`,
    [envId]
  );
  return rows.length > 0 ? rows[0].manage_ip : null;
}

/**
 * 列出所有环境（含单节点），统一带 envKey/envType
 * 直接走 hardware_db pool，避免依赖 hardware_db.getClusterList（它过滤了 cluster_ip=null）
 * 单节点环境 displayName 用 node.manage_ip（用户能看到的真实 IP），找不到时回落 environment.name
 * @returns {Promise<Array<{envKey, envType, clusterIp, displayName, id, env_scale, ...}>>}
 */
async function listEnvs() {
  const pool = hardwareDb.pool;
  const [rows] = await pool.query(`
    SELECT e.id, e.cluster_ip, e.env_scale, e.env_type, e.node_count, e.version, e.status, e.purpose, e.arch,
           e.name AS env_name, e.resource_group, e.user_id, u.username, u.name AS user_name,
           (SELECT n.manage_ip FROM node n WHERE n.environment_id = e.id AND n.manage_ip IS NOT NULL AND n.manage_ip != '' LIMIT 1) AS manage_ip
    FROM environment e
    LEFT JOIN user u ON e.user_id = u.id
    ORDER BY e.cluster_ip IS NULL, e.cluster_ip ASC, e.id ASC
  `);
  return rows.map(r => ({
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
    arch: hardwareDb.mapArchNewToOld ? hardwareDb.mapArchNewToOld(r.arch) : (r.arch ? String(r.arch).toLowerCase() : null),
    node_count: r.node_count,
    status: hardwareDb.mapStatusNewToOld ? hardwareDb.mapStatusNewToOld(r.status) : r.status,
    rawStatus: r.status,
    purpose: r.purpose,
    group_info: hardwareDb._mapGroupInfoNewToOld ? hardwareDb._mapGroupInfoNewToOld(r.resource_group) : r.resource_group,
    user_info: r.username || r.user_name ? `${r.user_name || ''}${r.username || ''}` : ''
  }));
}

/**
 * 按 envKey 查单个环境（基础信息）
 * @param {string} envKey
 * @returns {Promise<object|null>}
 */
async function getEnvByKey(envKey) {
  const parsed = parseEnvKey(envKey);
  if (!parsed.kind) return null;
  const pool = hardwareDb.pool;
  let rows;
  if (parsed.kind === 'cluster') {
    [rows] = await pool.query(`
      SELECT e.id, e.cluster_ip, e.env_scale, e.env_type, e.node_count, e.version, e.status, e.purpose,
             e.name AS env_name, e.resource_group, e.user_id, u.username, u.name AS user_name,
             (SELECT n.manage_ip FROM node n WHERE n.environment_id = e.id AND n.manage_ip IS NOT NULL AND n.manage_ip != '' LIMIT 1) AS manage_ip
      FROM environment e LEFT JOIN user u ON e.user_id = u.id
      WHERE e.cluster_ip = ?
    `, [parsed.clusterIp]);
  } else {
    [rows] = await pool.query(`
      SELECT e.id, e.cluster_ip, e.env_scale, e.env_type, e.node_count, e.version, e.status, e.purpose,
             e.name AS env_name, e.resource_group, e.user_id, u.username, u.name AS user_name,
             (SELECT n.manage_ip FROM node n WHERE n.environment_id = e.id AND n.manage_ip IS NOT NULL AND n.manage_ip != '' LIMIT 1) AS manage_ip
      FROM environment e LEFT JOIN user u ON e.user_id = u.id
      WHERE e.id = ?
    `, [parsed.envId]);
  }
  if (rows.length === 0) return null;
  const r = rows[0];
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

/**
 * 按 envKey 批量查基础信息（cluster_ip, env_type, node_count, version）
 * 同时支持集群和单节点（cluster_ip=null）环境
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, {clusterIp, product, node_count, version, envType}>>}
 */
async function getBatchByKeys(envKeys) {
  if (!envKeys || envKeys.length === 0) return new Map();
  const clusterIps = [];
  const envIds = [];
  const keyToKind = new Map();
  for (const k of envKeys) {
    const p = parseEnvKey(k);
    if (!p.kind) continue;
    keyToKind.set(k, p);
    if (p.kind === 'cluster' && p.clusterIp) clusterIps.push(p.clusterIp);
    else if (p.kind === 'single' && p.envId) envIds.push(p.envId);
  }

  const pool = hardwareDb.pool;
  const result = new Map();

  if (clusterIps.length > 0) {
    const ph = clusterIps.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.id, e.cluster_ip, e.env_scale, e.env_type, e.node_count, e.version, e.name AS env_name,
             (SELECT n.manage_ip FROM node n WHERE n.environment_id = e.id AND n.manage_ip IS NOT NULL AND n.manage_ip != '' LIMIT 1) AS manage_ip
      FROM environment e
      WHERE e.cluster_ip IN (${ph})
    `, clusterIps);
    rows.forEach(r => {
      const k = buildEnvKey(r);
      const candidate = r.env_type ? String(r.env_type).trim().toLowerCase() : null;
      const previous = result.get(k);
      const sourceProduct = previous && previous.sourceProduct !== candidate ? null : candidate;
      result.set(k, {
        envKey: k,
        envType: r.env_scale === 'SINGLE' ? 'SINGLE' : 'CLUSTER',
        clusterIp: r.cluster_ip,
        envId: r.id,
        manageIp: r.manage_ip || null,
        displayName: r.cluster_ip || r.manage_ip || r.env_name || `单节点 #${r.id}`,
        sourceProduct,
        product: r.env_type ? String(r.env_type).toLowerCase() : 'hci',
        node_count: r.node_count,
        version: r.version
      });
    });
  }

  if (envIds.length > 0) {
    const ph = envIds.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.id, e.cluster_ip, e.env_scale, e.env_type, e.node_count, e.version, e.name AS env_name,
             (SELECT n.manage_ip FROM node n WHERE n.environment_id = e.id AND n.manage_ip IS NOT NULL AND n.manage_ip != '' LIMIT 1) AS manage_ip
      FROM environment e
      WHERE e.id IN (${ph})
    `, envIds);
    rows.forEach(r => {
      const k = buildEnvKey(r);
      const candidate = r.env_type ? String(r.env_type).trim().toLowerCase() : null;
      const previous = result.get(k);
      const sourceProduct = previous && previous.sourceProduct !== candidate ? null : candidate;
      result.set(k, {
        envKey: k,
        envType: r.env_scale === 'SINGLE' ? 'SINGLE' : 'CLUSTER',
        clusterIp: r.cluster_ip,
        envId: r.id,
        manageIp: r.manage_ip || null,
        displayName: r.cluster_ip || r.manage_ip || r.env_name || `单节点 #${r.id}`,
        sourceProduct,
        product: r.env_type ? String(r.env_type).toLowerCase() : 'hci',
        node_count: r.node_count,
        version: r.version
      });
    });
  }

  return result;
}

/**
 * 按 envKey 批量查维护人（兼容 hardware_db.getBatchClusterMaintainer）
 * 单节点环境的 user_id 直接从 environment 表取
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, string>>}
 */
async function getBatchMaintainersByKeys(envKeys) {
  if (!envKeys || envKeys.length === 0) return new Map();
  const clusterIps = [];
  const envIds = [];
  for (const k of envKeys) {
    const p = parseEnvKey(k);
    if (p.kind === 'cluster' && p.clusterIp) clusterIps.push(p.clusterIp);
    else if (p.kind === 'single' && p.envId) envIds.push(p.envId);
  }

  const pool = hardwareDb.pool;
  const result = new Map();

  if (clusterIps.length > 0) {
    const ph = clusterIps.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.cluster_ip, e.id, e.env_scale, u.username, u.name AS user_name
      FROM environment e LEFT JOIN user u ON e.user_id = u.id
      WHERE e.cluster_ip IN (${ph})
    `, clusterIps);
    rows.forEach(r => {
      const v = `${r.user_name || ''}${r.username || ''}`;
      // 同时按 cluster-{ip} 与 single-{id} 写入，兼容 env_info.env_type 与 environment.env_scale 不一致的情形
      const kByIp = r.cluster_ip ? 'cluster-' + r.cluster_ip : null;
      const kById = r.id != null ? 'single-' + r.id : null;
      if (kByIp && !result.has(kByIp)) result.set(kByIp, v);
      if (kById && !result.has(kById)) result.set(kById, v);
    });
  }

  if (envIds.length > 0) {
    const ph = envIds.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.cluster_ip, e.id, e.env_scale, u.username, u.name AS user_name
      FROM environment e LEFT JOIN user u ON e.user_id = u.id
      WHERE e.id IN (${ph})
    `, envIds);
    rows.forEach(r => {
      const v = `${r.user_name || ''}${r.username || ''}`;
      const kByIp = r.cluster_ip ? 'cluster-' + r.cluster_ip : null;
      const kById = r.id != null ? 'single-' + r.id : null;
      if (kByIp && !result.has(kByIp)) result.set(kByIp, v);
      if (kById && !result.has(kById)) result.set(kById, v);
    });
  }

  return result;
}

/**
 * 按 envKey 批量查产品版本
 * 集群走 node.product_version（hardware_db.getBatchEnvVersion 逻辑）
 * 单节点也走同样的 node 表（单节点也有 node 行，is_virtual=0）
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, string>>}
 */
async function getBatchVersionByKeys(envKeys) {
  if (!envKeys || envKeys.length === 0) return new Map();
  const clusterIps = [];
  const envIds = [];
  for (const k of envKeys) {
    const p = parseEnvKey(k);
    if (p.kind === 'cluster' && p.clusterIp) clusterIps.push(p.clusterIp);
    else if (p.kind === 'single' && p.envId) envIds.push(p.envId);
  }

  const pool = hardwareDb.pool;
  const result = new Map();

  if (clusterIps.length > 0) {
    const ph = clusterIps.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.cluster_ip, e.id, e.env_scale, n.product_version
      FROM node n JOIN environment e ON n.environment_id = e.id
      WHERE e.cluster_ip IN (${ph}) AND n.product_version IS NOT NULL AND n.product_version != ''
    `, clusterIps);
    rows.forEach(r => {
      const k = buildEnvKey(r);
      if (r.product_version && !result.has(k)) {
        result.set(k, String(r.product_version).trim());
      }
    });
  }

  if (envIds.length > 0) {
    const ph = envIds.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.cluster_ip, e.id, e.env_scale, n.product_version
      FROM node n JOIN environment e ON n.environment_id = e.id
      WHERE e.id IN (${ph}) AND n.product_version IS NOT NULL AND n.product_version != ''
    `, envIds);
    rows.forEach(r => {
      const k = buildEnvKey(r);
      if (r.product_version && !result.has(k)) {
        result.set(k, String(r.product_version).trim());
      }
    });
  }

  return result;
}

/**
 * 按 envKey 批量查架构（HCI/SCP 的 arch）
 * 单节点也可能有 arch，从 node 表取
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, string>>}
 */
async function getBatchArchByKeys(envKeys) {
  if (!envKeys || envKeys.length === 0) return new Map();
  const clusterIps = [];
  const envIds = [];
  for (const k of envKeys) {
    const p = parseEnvKey(k);
    if (p.kind === 'cluster' && p.clusterIp) clusterIps.push(p.clusterIp);
    else if (p.kind === 'single' && p.envId) envIds.push(p.envId);
  }

  const pool = hardwareDb.pool;
  const result = new Map();

  const processRows = (rows) => {
    rows.forEach(r => {
      const k = buildEnvKey(r);
      if (r.arch && !result.has(k)) {
        // arch 映射：新库 X86/ARM/C86 → 旧库 x86_64/arm/c86
        const archMap = { X86: 'x86_64', ARM: 'arm', C86: 'c86' };
        result.set(k, archMap[r.arch] || String(r.arch).toLowerCase());
      }
    });
  };

  if (clusterIps.length > 0) {
    const ph = clusterIps.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.cluster_ip, MIN(e.id) AS id, MIN(e.env_scale) AS env_scale, n.arch
      FROM node n JOIN environment e ON n.environment_id = e.id
      WHERE e.cluster_ip IN (${ph}) AND n.is_virtual = 0 AND n.arch IS NOT NULL AND n.arch != ''
      GROUP BY e.cluster_ip, n.arch
    `, clusterIps);
    processRows(rows);
  }

  if (envIds.length > 0) {
    const ph = envIds.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT MIN(e.cluster_ip) AS cluster_ip, e.id, MIN(e.env_scale) AS env_scale, n.arch
      FROM node n JOIN environment e ON n.environment_id = e.id
      WHERE e.id IN (${ph}) AND n.is_virtual = 0 AND n.arch IS NOT NULL AND n.arch != ''
      GROUP BY e.id, n.arch
    `, envIds);
    processRows(rows);
  }

  return result;
}

/**
 * 按 envKey 批量查 group_info
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, string>>}
 */
async function getBatchGroupInfoByKeys(envKeys) {
  if (!envKeys || envKeys.length === 0) return new Map();
  const clusterIps = [];
  const envIds = [];
  for (const k of envKeys) {
    const p = parseEnvKey(k);
    if (p.kind === 'cluster' && p.clusterIp) clusterIps.push(p.clusterIp);
    else if (p.kind === 'single' && p.envId) envIds.push(p.envId);
  }

  const pool = hardwareDb.pool;
  const groupMap = {
    DFX_STABILITY: '稳定性', DFX_PERFORMANCE: '性能', DFX_RELIABILITY: '可靠性',
    DFX_LARGE_CLUSTER: '大集群', AUTOMATION: '自动化', PLATFORM: '计算&平台', DFX_SCC: '兼容性'
  };
  const result = new Map();

  const processRows = (rows) => {
    rows.forEach(r => {
      const k = buildEnvKey(r);
      result.set(k, groupMap[r.resource_group] || r.resource_group || '');
    });
  };

  if (clusterIps.length > 0) {
    const ph = clusterIps.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.cluster_ip, e.id, e.env_scale, e.resource_group
      FROM environment e WHERE e.cluster_ip IN (${ph})
    `, clusterIps);
    processRows(rows);
  }

  if (envIds.length > 0) {
    const ph = envIds.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.cluster_ip, e.id, e.env_scale, e.resource_group
      FROM environment e WHERE e.id IN (${ph})
    `, envIds);
    processRows(rows);
  }

  return result;
}

/**
 * 按 envKey 批量查节点数 + 虚拟节点数
 * @param {string[]} envKeys
 * @returns {Promise<Map<string, {node_count, vnode_count}>>}
 */
async function getBatchNodeCountByKeys(envKeys) {
  if (!envKeys || envKeys.length === 0) return new Map();
  const clusterIps = [];
  const envIds = [];
  for (const k of envKeys) {
    const p = parseEnvKey(k);
    if (p.kind === 'cluster' && p.clusterIp) clusterIps.push(p.clusterIp);
    else if (p.kind === 'single' && p.envId) envIds.push(p.envId);
  }

  const pool = hardwareDb.pool;
  const result = new Map();

  const processRows = (rows) => {
    rows.forEach(r => {
      const k = buildEnvKey(r);
      if (!result.has(k)) result.set(k, { node_count: 0, vnode_count: 0 });
      if (r.is_virtual) result.get(k).vnode_count = r.cnt;
      else result.get(k).node_count = r.cnt;
    });
  };

  if (clusterIps.length > 0) {
    const ph = clusterIps.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT e.cluster_ip, MIN(e.id) AS id, MIN(e.env_scale) AS env_scale, n.is_virtual, COUNT(*) AS cnt
      FROM node n JOIN environment e ON n.environment_id = e.id
      WHERE e.cluster_ip IN (${ph}) GROUP BY e.cluster_ip, n.is_virtual
    `, clusterIps);
    processRows(rows);
  }

  if (envIds.length > 0) {
    const ph = envIds.map(() => '?').join(',');
    const [rows] = await pool.query(`
      SELECT MIN(e.cluster_ip) AS cluster_ip, e.id, MIN(e.env_scale) AS env_scale, n.is_virtual, COUNT(*) AS cnt
      FROM node n JOIN environment e ON n.environment_id = e.id
      WHERE e.id IN (${ph}) GROUP BY e.id, n.is_virtual
    `, envIds);
    processRows(rows);
  }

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
