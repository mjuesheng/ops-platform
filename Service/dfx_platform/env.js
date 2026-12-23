/**
 * 详情页面(detail.html)相关API模块
 * 环境管理、硬件信息、GitLab配置
 */

const productScope = require('./inspection_product_scope');
const { canonicalProduct, nameFor } = require('../api_server/modules/product-codes');
const { nodesOf } = require('../api_server/modules/platform-monitor/env-nodes');
const express = require('express');
const router = express.Router();
const https = require('https');
const net = require('node:net');
const http = require('http');
const config = require('../../config');
const logger = require('../utils/logger');
const log = logger.createLogger('gitlab');
const hwLog = logger.createLogger('hardware');
const { parseVersion } = require('../utils/version');
const hardwareDb = require('../export_service/hardware_db');
const tpProxy = require('./tp_proxy');
const { reposFor, requireRepo, sharedLabels, issueQueries, labelsFor, publicRepos } = require('./issue_product_scope');

const tpLog = logger.createLogger('tp_proxy');
const logProcessor = require('../export_service/log_processor');
const inspectionService = require('../export_service/inspection_service');
const credentialStore = require('./credential_store');

// 数据库连接池和外部服务（从server.js传入）
let pool = null;
let hardwarePool = null;
let externalService = null;

/**
 * 初始化模块
 */
function init(dbPool, hwDbPool, extService) {
  pool = dbPool;
  hardwarePool = hwDbPool;
  externalService = extService;
  credentialStore.init(dbPool);
  require('./issues').init(dbPool, extService, router);
  return router;
}

// 获取环境 HCI/SCP 真实版本信息（复用操作日志 SSH 链路，供泄露/操作日志提交 issue 填充 2.1/2.2 节）
// ?ip=<环境IP>；按 auth-info 的产品类型自动选择 HCI(22/root) 或 SCP(22345/sysadm)
router.get('/api/issues/env-version', async (req, res) => {
  try {
    const { ip } = req.query;
    if (!ip) return res.status(400).json({ code: 1, msg: '缺少 ip 参数' });
    if (req.productCode && !await productScope.ownsEnvironments(pool, [ip])) {
      return res.status(404).json({code: 1, msg: '当前产品下找不到该环境'});
    }
    const authInfo = await hardwareDb.getClusterAuthInfo(ip);
    const product = (authInfo.productType || 'hci').toLowerCase();
    const password = authInfo.password || '';
    let hciVersion = '';
    let scpVersion = '';
    let sshUnreachable = false;
    if (product === 'scp') {
      scpVersion = await inspectionService.getScpVersionInfo(ip, password);
      hciVersion = '不涉及';
    } else {
      hciVersion = await inspectionService.getHciVersionInfo(ip, password);
      scpVersion = '不涉及';
    }
    // SSH 获取失败（环境不可达/关机/账号暂不可用）时，降级为登记版本 + 明确提示，
    // 避免在 Issue 里出现像 bug 一样的 "获取失败: SSH连接超时" 文案
    const isFail = s => (typeof s === 'string' && s.startsWith('获取失败:')) || s === '无法获取HCI版本信息';
    const degradedVersion = async () => {
      try {
        const cluster = await hardwareDb.getClusterInfo(ip);
        const rawVersion = cluster?.version;
        return rawVersion ? `${rawVersion}（SSH未连接，登记版本）` : '';
      } catch (_) {
        return '';
      }
    };
    if (product === 'scp') {
      if (isFail(scpVersion)) {
        sshUnreachable = true;
        scpVersion = (await degradedVersion()) || '无法连接环境获取SCP版本信息';
      }
    } else if (isFail(hciVersion)) {
      sshUnreachable = true;
      hciVersion = (await degradedVersion()) || '无法连接环境获取HCI版本信息';
    }
    res.json({ code: 0, data: { ip, product, hci_version: hciVersion, scp_version: scpVersion, ssh_unreachable: sshUnreachable } });
  } catch (error) {
    log.error('[Issues] 获取环境版本失败:', error.message);
    res.status(500).json({ code: 1, msg: error.message });
  }
});
// ==================== 环境硬件信息 ====================
router.get('/api/hardware/env/:ip', async (req, res) => {
  try {
    const ip = req.params.ip;
    hwLog.info(`[环境硬件] 查询环境: ${ip}`);

    const env = await externalService.opsDb.getEnvironment(ip);

    // 获取集群完整信息
    const cluster = await externalService.hardwareDb.getClusterInfo(ip);

    // 根据产品类型选择节点表
    const product = (cluster?.product || 'hci').toLowerCase();
    const isScp = product.includes('scp');

    // 获取节点信息
    const nodes = isScp
      ? await externalService.hardwareDb.getVnodeInfo(ip)
      : await externalService.hardwareDb.getNodeInfo(ip);

    // 计算节点健康状态（idle 或 in_use 都视为正常状态）
    const totalNodes = nodes.length;
    const normalNodes = nodes.filter(n => {
      const s = (n.status || '').toLowerCase();
      return s === 'idle' || s === 'in_use' || s === 'online';
    }).length;
    const nodeHealth = totalNodes > 0 ? `${normalNodes}/${totalNodes}` : '-';

    hwLog.info(`[环境硬件] 查询结果: product=${product}, nodes=${totalNodes}, health=${nodeHealth}`);

    res.json({
      env,
      cluster: cluster || {},
      nodes: nodes || [],
      node_health: nodeHealth,
      product: cluster?.product || 'HCI'
    });
  } catch (error) {
    hwLog.error('[环境硬件] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 节点硬件详情 ====================
router.get('/api/hardware/node/:esn', async (req, res) => {
  try {
    const esn = req.params.esn;
    hwLog.info(`[硬件查询] 查询ESN: ${esn}`);

    const ids = await scopedHardwareIds(req);
    if (ids) {
      const inScope = await externalService.hardwareDb.isServerInEnvs(esn, ids);
      if (!inScope) return res.status(404).json({error: '当前产品下找不到该节点'});
    }
    const hardware = await externalService.hardwareDb.getNodeHardwareByEsn(esn);

    if (!hardware) {
      hwLog.warn(`[硬件查询] 未找到ESN对应的节点: ${esn}`);
      return res.status(404).json({ error: '未找到该ESN对应的节点' });
    }

    // 统计硬件数量
    const stats = {
      cpu: hardware.cpu?.length || 0,
      memory: hardware.memory?.length || 0,
      disk: hardware.disk?.length || 0,
      nic: hardware.nic?.length || 0,
      gpu: hardware.gpu?.length || 0
    };
    hwLog.info(`[硬件查询] 查询结果:`, stats);

    res.json({
      esn,
      ...hardware
    });
  } catch (error) {
    hwLog.error('[硬件查询] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 机房拓扑 + 单机硬件详情 ====================

// 列出所有有 server 的楼层
router.get('/api/hardware/floors', async (req, res) => {
  try {
    const floors = await externalService.hardwareDb.getFloorList(await scopedHardwareIds(req));
    res.json({ data: floors });
  } catch (e) {
    hwLog.error('[硬件拓扑] 楼层列表失败:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// 某楼层的 server 拓扑（含关联环境）
router.get('/api/hardware/topology/:floor', async (req, res) => {
  try {
    const floor = parseInt(req.params.floor, 10);
    if (isNaN(floor)) return res.status(400).json({ error: '楼层必须是数字' });
    const servers = await externalService.hardwareDb.getServerTopologyByFloor(floor, await scopedHardwareIds(req));
    res.json({ data: servers, floor });
  } catch (e) {
    hwLog.error('[硬件拓扑] 查询失败:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// 单 server 硬件详情（含 nic/hba/cpu/memory/disk）
router.get('/api/hardware/server/:id', async (req, res) => {
  try {
    const serverId = parseInt(req.params.id, 10);
    if (isNaN(serverId)) return res.status(400).json({ error: 'server id 必须是数字' });
    const detail = await externalService.hardwareDb.getServerHardwareDetail(serverId, await scopedHardwareIds(req));
    if (!detail) return res.status(404).json({ error: 'server 不存在' });
    res.json({ data: detail });
  } catch (e) {
    hwLog.error('[硬件详情] 查询失败:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// 按楼层返回存储设备拓扑（机房位置 tab 用）
router.get('/api/hardware/storage-topology/:floor', async (req, res) => {
  try {
    const floor = parseInt(req.params.floor, 10);
    if (isNaN(floor)) return res.status(400).json({ error: '楼层必须是数字' });
    // 存储拓扑同属机房资产，不按产品过滤（2026-11-30 按用户要求放开）
    const data = await externalService.hardwareDb.getStorageTopologyByFloor(floor);
    res.json({ data, floor });
  } catch (e) {
    hwLog.error('[存储拓扑] 查询失败:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// 列出已导入环境的硬件配置汇总（硬件配件 tab 用）
// 请求体：{ cluster_ips: string[] }，由前端从 /api/envs 取后传入
router.post('/api/hardware/imported-summary', async (req, res) => {
  try {
    const ips = req.body?.cluster_ips;
    if (!Array.isArray(ips) || ips.length === 0) {
      return res.json({ data: [] });
    }
    const data = await externalService.hardwareDb.getImportedEnvHardwareSummary(ips);
    res.json({ data });
  } catch (e) {
    hwLog.error('[硬件汇总] 查询失败:', e.message);
    res.status(500).json({ error: e.message });
  }
});

// 已导入环境采用管理员确认的归属，待导入环境采用硬件库明确记录的产品。
async function environmentOwners() {
  const [rows] = await pool.query('SELECT env_key, platform_product_code FROM env_info');
  return new Map(rows.map(row => [row.env_key, row.platform_product_code]));
}

async function scopedHardwareIds(req) {
  if (!req.productCode) return null;
  const [inventory, owners] = await Promise.all([
    require('../export_service/hardware_adapter').listEnvs(), environmentOwners()
  ]);
  return inventory.filter(env => productForEnvironment(owners, env.envKey, env.sourceProduct) === req.productCode)
    .map(env => env.envId);
}

function productForEnvironment(owners, key, hardwareProduct) {
  return owners.has(key) ? owners.get(key) : canonicalProduct(hardwareProduct);
}

function hardwareProduct(row) {
  return canonicalProduct(row && row.sourceProduct) || canonicalProduct(row && row.product);
}

async function environmentRecord(envKey, clusterIp) {
  const [byKey] = await pool.query(
    'SELECT id, env_key, cluster_ip, platform_product_code FROM env_info WHERE env_key = ? LIMIT 1',
    [envKey]
  );
  if (byKey.length) return byKey[0];
  if (!clusterIp) return null;
  const [byIp] = await pool.query(
    'SELECT id, env_key, cluster_ip, platform_product_code FROM env_info WHERE cluster_ip = ? ORDER BY id ASC LIMIT 1',
    [clusterIp]
  );
  return byIp[0] || null;
}

async function environmentLookup() {
  const [rows] = await pool.query(
    'SELECT id, env_key, cluster_ip, platform_product_code FROM env_info'
  );
  const byKey = new Map();
  const byIp = new Map();
  for (const row of rows) {
    byKey.set(row.env_key, row);
    if (row.cluster_ip && !byIp.has(row.cluster_ip)) byIp.set(row.cluster_ip, row);
  }
  return { byKey, byIp };
}

// ==================== 搜索集群 ====================
router.get('/api/hardware/clusters/search', async (req, res) => {
  try {
    const { cluster_ip, user_info, group_info, purpose, cluster_status } = req.query;

    const rows = await externalService.hardwareDb.getClusterList({
      cluster_ip,
      user_info,
      group_info,
      purpose,
      cluster_status
    });

    // 检查是否已在 env_info 中存在（按 env_key 抽象键查找，cluster-{ip} / single-{id}）
    const lookup = await environmentLookup();
    let filteredProductCount = 0;
    const filteredProducts = {};
    const candidates = req.productCode ? rows.filter(row => {
      const key = row.cluster_ip ? 'cluster-' + row.cluster_ip : 'single-' + row.id;
      const owned = lookup.byKey.get(key) || (row.cluster_ip && lookup.byIp.get(row.cluster_ip));
      const product = owned ? canonicalProduct(owned.platform_product_code) : canonicalProduct(hardwareProduct(row));
      if (product === req.productCode) return true;
      filteredProductCount++;
      const label = product || 'unknown';
      filteredProducts[label] = (filteredProducts[label] || 0) + 1;
      return false;
    }) : rows;
    const enrichedRows = await Promise.all(candidates.map(async (row) => {
      let envKey = null;
      if (row.cluster_ip) {
        envKey = `cluster-${row.cluster_ip}`;
      } else if (row.id) {
        envKey = `single-${row.id}`;
      }
      const existing = envKey
        ? (lookup.byKey.get(envKey) || (row.cluster_ip && lookup.byIp.get(row.cluster_ip)))
        : null;
      return {
        ...row,
        env_key: envKey,
        env_type: row.env_scale === 'SINGLE' || !row.cluster_ip ? 'SINGLE' : 'CLUSTER',
        exists: !!existing
      };
    }));

    res.json({ data: enrichedRows, filtered_product_count: filteredProductCount, filtered_products: filteredProducts });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/api/hardware/clusters/sync-all', require('../api_server/modules/platform-session').authorize, async (req, res) => {
  try {
    const hardwareAdapter = require('../export_service/hardware_adapter');
    // 手动同步是全局校正：直接读全量 env_info，避免被当前产品过滤后
    // 看不到已误归到 HCI 的 SCP/ACG 环境。
    const [localRows] = await pool.query(
      'SELECT id, env_key, cluster_ip, platform_product_code, product_version FROM env_info'
    );
    const inventory = await hardwareAdapter.listEnvs();
    const byKey = new Map();
    const byIp = new Map();
    for (const env of inventory) {
      byKey.set(env.envKey, env);
      if (env.clusterIp) byIp.set(env.clusterIp, env);
      if (env.manageIp) byIp.set(env.manageIp, env);
    }
    const missing = [];
    const reclassified = [];
    let synced = 0;
    let updated = 0;
    let productUpdated = 0;
    let historyUpdated = 0;
    let failed = 0;

    for (const row of localRows) {
      const key = row.env_key || (row.cluster_ip ? 'cluster-' + row.cluster_ip : '');
      const source = byKey.get(key) || (row.cluster_ip ? byIp.get(row.cluster_ip) : null);
      if (!source) {
        missing.push(key || String(row.id));
        continue;
      }
      const sourceProduct = canonicalProduct(source.sourceProduct || source.product);
      const currentProduct = canonicalProduct(row.platform_product_code);
      const version = String(source.version || '').trim();
      const productChanged = Boolean(sourceProduct && sourceProduct !== currentProduct);
      const versionChanged = Boolean(version && version !== row.product_version);
      try {
        let migratedHistory = 0;
        if (productChanged || versionChanged) {
          const conn = await pool.getConnection();
          try {
            await conn.beginTransaction();
            const fields = [];
            const params = [];
            if (productChanged) {
              fields.push('platform_product_code = ?');
              params.push(sourceProduct);
            }
            if (versionChanged) {
              fields.push('product_version = ?');
              params.push(version);
            }
            params.push(row.id);
            await conn.query(
              `UPDATE env_info SET ${fields.join(', ')}, update_time = NOW() WHERE id = ?`,
              params
            );
            if (productChanged && currentProduct && row.cluster_ip) {
              for (const target of ENV_PRODUCT_DATA_TABLES) {
                const [result] = await conn.query(
                  `UPDATE ${target.table} SET platform_product_code = ? WHERE ${target.column} = ? AND platform_product_code = ?`,
                  [sourceProduct, row.cluster_ip, currentProduct]
                );
                migratedHistory += result.affectedRows || 0;
              }
            }
            await conn.commit();
          } catch (error) {
            await conn.rollback();
            throw error;
          } finally {
            conn.release();
          }
        }
        if (productChanged) {
          productUpdated++;
          historyUpdated += migratedHistory;
          if (reclassified.length < 20) {
            reclassified.push({ env_key: key, from: currentProduct, to: sourceProduct, history_updated: migratedHistory });
          }
          log.info(`[环境同步] 校正产品归属 ${key}: ${currentProduct || '空'} -> ${sourceProduct}`);
        }
        if (versionChanged) {
          updated++;
        }
        synced++;
      } catch (error) {
        log.warn('[环境同步] 更新环境失败:', error.message);
        failed++;
      }
    }
    res.json({
      success: true, total: localRows.length, synced, updated,
      product_updated: productUpdated, history_updated: historyUpdated, reclassified, missing, failed
    });
  } catch (error) {
    log.warn('[环境同步] 获取环境信息失败:', error.message);
    res.status(502).json({ success: false, error: '读取环境管理平台失败，请稍后重试' });
  }
});

// ==================== 查询环境的节点列表（按 environment_id 或 env_key） ====================
// 支持两种入参：
//   - env_id：hardware_db.environment.id（SINGLE 环境可直接用 /api/envs 返回的 env_id）
//   - env_key：抽象环境键 cluster-{ip} / single-{id}（CLUSTER 环境用，因 /api/envs 的 env_id 是 env_info.id 不是 hardware_db.environment.id）
// 两者都没传 → 400；只传 env_key → 服务端通过 hardware_adapter.getEnvByKey 解析出 hardware_db.environment.id
router.post('/api/environments/nodes', async (req, res) => {
  try {
    let { env_id, env_key } = req.body;
    if (!env_id && !env_key) {
      return res.status(400).json({ success: false, error: '缺少 env_id 或 env_key' });
    }
    // 仅有 env_key（CLUSTER 环境）→ 解析出 hardware_db.environment.id
    if (!env_id && env_key) {
      const hardwareAdapter = require('../export_service/hardware_adapter');
      const envInfo = await hardwareAdapter.getEnvByKey(env_key);
      if (!envInfo || !envInfo.envId) {
        return res.json({ success: true, nodes: [] });
      }
      env_id = envInfo.envId;
    }
    if (req.productCode) {
      const inventory = await require('../export_service/hardware_adapter').listEnvs();
      const target = inventory.find(e => String(e.envId) === String(env_id) && (!env_key || e.envKey === env_key));
      const owners = await environmentOwners();
      if (!target || productForEnvironment(owners, target.envKey, target.sourceProduct) !== req.productCode) {
        return res.status(404).json({success: false, error: '当前产品下找不到该环境'});
      }
    }
    const nodes = await hardwareDb.getNodesByEnvId(env_id);
    res.json({ success: true, nodes });
  } catch (error) {
    log.error('[环境节点查询] env_id=' + (req.body && req.body.env_id) + ' env_key=' + (req.body && req.body.env_key) + ' 失败:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ==================== 查询 env_key 已导入的节点子集 ====================
router.post('/api/environments/imported-nodes', async (req, res) => {
  try {
    const { env_key } = req.body;
    if (!env_key) {
      return res.status(400).json({ success: false, error: '缺少 env_key' });
    }
    const nodeIds = await externalService.opsDb.getImportedNodeIds(env_key);
    res.json({ success: true, node_ids: nodeIds });
  } catch (error) {
    log.error('[已导入节点查询] env_key=' + (req.body && req.body.env_key) + ' 失败:', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

const ENV_PRODUCT_DATA_TABLES = [
  { table: 'inspection_result', column: 'env_ip' },
  { table: 'env_collect_log', column: 'env_ip' },
  { table: 'mysql_proc_check_result', column: 'cluster_ip' },
  { table: 'resource_leak_result', column: 'cluster_ip' },
  { table: 'testclaw_results_new', column: 'cluster_ip' },
];

// ==================== 导入环境 ====================
router.post('/api/environments/import', async (req, res) => {
  try {
    const { clusters } = req.body;

    if (!clusters || !Array.isArray(clusters)) {
      return res.status(400).json({ error: '无效的数据' });
    }

    // 拉取 hardware_adapter.listEnvs，建立 cluster_ip -> envKey / envId / envType 映射
    const hardwareAdapter = require('../export_service/hardware_adapter');
    const inventoryByKey = new Map();
    let envKeyMap = new Map(); // clusterIp -> { envKey, envId, envType }
    let envIdMap = new Map();   // envId -> { envKey, envType, clusterIp }
    try {
      const allEnvs = await hardwareAdapter.listEnvs();
      for (const e of allEnvs) {
        inventoryByKey.set(e.envKey, e);
        if (e.envType === 'CLUSTER' && e.clusterIp) {
          envKeyMap.set(e.clusterIp, { envKey: e.envKey, envId: e.envId, envType: e.envType });
        }
        if (e.envId) {
          // 单节点环境 clusterIp 为 null，但 manageIp 有值，导入时用它填 env_info.cluster_ip
          // 让监控/升级/资源池等按 cluster_ip 走的链路也能找到这条记录
          envIdMap.set(e.envId, { envKey: e.envKey, envType: e.envType, clusterIp: e.clusterIp, manageIp: e.manageIp });
        }
      }
    } catch (e) {
      log.warn('[环境导入] 拉取 hardware_adapter.listEnvs 失败，回退旧逻辑:', e.message);
    }

    let imported = 0;
    let updated = 0;
    let filtered = 0;
    let failed = 0;
    const filteredProducts = {};
    const filteredItems = [];
    const failedItems = [];

    for (const cluster of clusters) {
      try {
        // 兼容字段：cluster.env_key（新）直接用；否则按 cluster_ip 查 envKeyMap；否则 env_id
        let envKey = cluster.env_key;
        let envType = cluster.env_type || 'CLUSTER';
        let clusterIp = cluster.cluster_ip || null;

        if (!envKey) {
          if (cluster.cluster_ip && envKeyMap.has(cluster.cluster_ip)) {
            const m = envKeyMap.get(cluster.cluster_ip);
            envKey = m.envKey;
            envType = m.envType;
          } else if (cluster.env_id && envIdMap.has(cluster.env_id)) {
            const m = envIdMap.get(cluster.env_id);
            envKey = m.envKey;
            envType = m.envType;
            // 单节点环境：cluster_ip 字段在 hardware_db 是 NULL，用 node.manage_ip 填到本地 env_info
            // 这样监控/升级/资源池等按 cluster_ip 走的链路都能找到这条记录
            clusterIp = m.clusterIp || m.manageIp || null;
          } else if (cluster.cluster_ip) {
            // 兜底：按 cluster-{ip} 生成
            envKey = `cluster-${cluster.cluster_ip}`;
          } else if (cluster.env_id) {
            envKey = `single-${cluster.env_id}`;
            envType = 'SINGLE';
          }
        }

        if (!envKey) {
          log.warn('[环境导入] 缺少 env_key/cluster_ip/env_id，跳过:', cluster);
          failed++;
          failedItems.push({ env_key: String(cluster.env_key || cluster.cluster_ip || cluster.env_id || ''), reason: '缺少环境标识' });
          continue;
        }

        // 单节点环境兜底：cluster_ip 仍为 null 时，从 node 表补 manage_ip
        // 这样本地 env_info.cluster_ip 字段就有真实 IP，监控/升级/资源池等链路都能用
        if (envType === 'SINGLE' && !clusterIp && cluster.env_id) {
          try {
            const manageIp = await hardwareAdapter.getSingleNodeManageIp(cluster.env_id);
            if (manageIp) clusterIp = manageIp;
          } catch (e) {
            log.warn(`[环境导入] 取单节点 manage_ip 失败 env_id=${cluster.env_id}:`, e.message);
          }
        }

        const source = inventoryByKey.get(envKey);
        // 产品归属以导入数据里的产品字段为准：前端显式传入 > 环境管理平台记录 > 请求体兼容字段
        const product = canonicalProduct(cluster.source_product)
          || canonicalProduct(source && source.sourceProduct)
          || canonicalProduct(cluster.product);

        const filterItem = reason => {
          filtered++;
          const label = product || 'unknown';
          filteredProducts[label] = (filteredProducts[label] || 0) + 1;
          filteredItems.push({ env_key: envKey, product: product || null, reason });
        };

        if (!product) {
          filterItem('外部环境缺少产品信息');
          continue;
        }
        if (req.productCode && product !== req.productCode) {
          filterItem(`非当前产品（当前 ${nameFor(req.productCode)}）`);
          continue;
        }
        if (!source) {
          failed++;
          failedItems.push({ env_key: envKey, reason: '环境管理平台中找不到该环境' });
          continue;
        }

        const address = source.clusterIp || source.manageIp || null;
        if ((cluster.env_id && String(cluster.env_id) !== String(source.envId)) ||
            (clusterIp && address && clusterIp !== address)) {
          failed++;
          failedItems.push({ env_key: envKey, reason: '环境标识与地址不一致' });
          continue;
        }
        envType = source.envType || envType;
        clusterIp = address || clusterIp;
        if (Array.isArray(cluster.selected_node_ids) && cluster.selected_node_ids.length) {
          const nodes = await hardwareDb.getNodesByEnvId(source.envId);
          const ids = new Set(nodes.map(node => String(node.node_id)));
          if (cluster.selected_node_ids.some(id => !ids.has(String(id)))) {
            failed++;
            failedItems.push({ env_key: envKey, reason: '节点不属于该环境' });
            continue;
          }
        }

        const existing = await environmentRecord(envKey, clusterIp);

        if (existing) {
          const existingProduct = canonicalProduct(existing.platform_product_code);
          if (existingProduct && existingProduct !== product) {
            filtered++;
            filteredProducts[existingProduct] = (filteredProducts[existingProduct] || 0) + 1;
            filteredItems.push({ env_key: envKey, product: existingProduct, reason: '已归属其他产品' });
            continue;
          }
          if (!existingProduct) {
            await pool.query(
              'UPDATE env_info SET platform_product_code=?, update_time=NOW() WHERE id=?',
              [product, existing.id]
            );
          }
          // 本平台只管理监控/采集/巡检配置，环境基础信息全从 hardware_db 获取
          updated++;
        } else {
          await externalService.opsDb.addEnvironment({
            env_key: envKey,
            env_type: envType,
            cluster_ip: clusterIp,
            platform_product_code: product
          });
          imported++;
        }

        // 处理节点子集 selected_node_ids
        // 未传字段 → 跳过（兼容现状）；空数组 → 清空历史选中；非空 → 替换为新的选中子集
        if (Object.prototype.hasOwnProperty.call(cluster, 'selected_node_ids')) {
          const nodeIds = Array.isArray(cluster.selected_node_ids) ? cluster.selected_node_ids : [];
          await externalService.opsDb.setImportedNodes(envKey, nodeIds);
        }
      } catch (e) {
        log.error(`导入环境 ${cluster.cluster_ip || cluster.env_key || cluster.env_id} 失败:`, e.message);
        failed++;
        failedItems.push({ env_key: String(cluster.cluster_ip || cluster.env_key || cluster.env_id || ''), reason: e.message });
      }
    }

    res.json({
      success: true,
      imported, updated, filtered, failed,
      filtered_products: filteredProducts,
      filtered_items: filteredItems.slice(0, 20),
      failed_items: failedItems.slice(0, 20)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== ACG 环境 SSH 接入与探活 ====================
// 列表接口不返回任何口令字段，密码只在接入/编辑提交时写入。
function publicEnvRow(env) {
  if (!env) return env;
  const { acg_password, collect_password, front_password, ...safe } = env;
  return safe;
}
const ACG_ARCH_MAP = { x86_64: 'X86', amd64: 'X86', aarch64: 'ARM', arm64: 'ARM' };

// ACG 环境的「类型」是固定分类，与自由描述的「用途」分开存。
const ACG_CATEGORIES = ['性能', '稳定性', '可靠性', '其他'];

function acgCategory(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (!ACG_CATEGORIES.includes(text)) {
    const error = new Error(`类型只能是 ${ACG_CATEGORIES.join(' / ')}`);
    error.status = 400;
    throw error;
  }
  return text;
}

function acgText(value, max, label) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > max) {
    const error = new Error(`${label}不能超过 ${max} 个字符`);
    error.status = 400;
    throw error;
  }
  return text;
}

function acgPort(value) {
  if (value == null || value === '') return 22;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    const error = new Error('SSH 端口必须是 1-65535 的整数');
    error.status = 400;
    throw error;
  }
  return port;
}

function parseAcgVersion(raw) {
  const lines = String(raw || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  let value = null;
  for (const line of lines) {
    if (/^version\s*=/i.test(line)) { value = line.slice(line.indexOf('=') + 1).trim(); break; }
  }
  if (!value) {
    const eqLine = lines.find(line => line.includes('='));
    value = eqLine ? eqLine.slice(eqLine.indexOf('=') + 1).trim() : (lines[0] || null);
  }
  return value ? value.slice(0, 120) : null;
}

function parseAcgNodeIps(raw) {
  try {
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed?.items) ? parsed.items : [];
    return items.map(node => (node?.status?.addresses || []).find(item => item?.type === 'InternalIP')?.address)
      .filter(Boolean);
  } catch (_) {
    return null;
  }
}

async function probeAcgEnvironment(row) {
  const ssh = require('../api_server/modules/ssh');
  const ip = String(row.cluster_ip || '').trim();
  const port = Number(row.ssh_port) || 22;
  const user = row.ssh_user || 'root';
  const password = row.collect_password || '';
  const steps = [];
  let online = false;
  let error = null;
  let arch = null;
  let version = null;
  let nodeIps = null;

  try {
    const base = await ssh.execCommand(ip, user, password, 'echo ok && hostname && uptime', port, 25000);
    if (base.code === 0) {
      online = true;
      steps.push({ label: 'SSH 连接与认证', ok: true, detail: base.output || '认证成功' });
      const archResult = await ssh.execCommand(ip, user, password, 'uname -m', port, 15000);
      const rawArch = archResult.code === 0 ? archResult.output.trim().toLowerCase() : '';
      arch = ACG_ARCH_MAP[rawArch] || (rawArch ? rawArch : null);
      steps.push({ label: '采集架构 (uname -m)', ok: Boolean(arch), detail: archResult.code === 0 ? (arch || '未识别') : (archResult.error || '执行失败') });

      const versionResult = await ssh.execCommand(ip, user, password, 'cat /var/xaasos/version', port, 15000);
      version = versionResult.code === 0 ? parseAcgVersion(versionResult.output) : null;
      steps.push({ label: '采集版本 (/var/xaasos/version)', ok: Boolean(version), detail: versionResult.code === 0 ? (version || '未取得版本') : (versionResult.error || '执行失败') });

      const nodesResult = await ssh.execCommand(ip, user, password, 'kubectl get nodes -o json', port, 20000);
      nodeIps = nodesResult.code === 0 ? parseAcgNodeIps(nodesResult.output) : null;
      steps.push({ label: '采集节点 (kubectl get nodes)', ok: nodeIps !== null, detail: nodeIps ? `${nodeIps.length} 个节点${nodeIps.length ? ' · ' + nodeIps.join(', ') : ''}` : (nodesResult.error || '未识别集群信息') });
    } else {
      error = base.error || `SSH 退出码 ${base.code}`;
      steps.push({ label: 'SSH 连接与认证', ok: false, detail: error });
    }
  } catch (probeError) {
    error = probeError.message;
    steps.push({ label: 'SSH 连接与认证', ok: false, detail: error });
  }

  const probeStatus = online ? 'online' : 'offline';
  await pool.query(
    'UPDATE env_info SET probe_status=?, probe_at=NOW(), probe_error=?, update_time=NOW() WHERE id=?',
    [probeStatus, error ? String(error).slice(0, 512) : null, row.id]
  );
  if (online) {
    await pool.query(
      `UPDATE env_info SET arch=COALESCE(?, arch), product_version=COALESCE(?, product_version),
         node_ips=COALESCE(?, node_ips), node_count=COALESCE(?, node_count), update_time=NOW() WHERE id=?`,
      [arch, version, nodeIps ? JSON.stringify(nodeIps) : null, nodeIps ? nodeIps.length : null, row.id]
    );
  }
  return { env_key: row.env_key, online, probe_status: probeStatus, probe_at: new Date().toISOString(), probe_error: error, arch, version, node_ips: nodeIps, node_count: nodeIps ? nodeIps.length : null, steps };
}

router.post('/api/environments/acg', async (req, res) => {
  try {
    const product = canonicalProduct(req.productCode);
    if (product !== 'acg') return res.status(400).json({ success: false, error: 'ACG 环境接入仅在 ACG 产品下可用' });
    const body = req.body || {};
    const ip = String(body.cluster_ip || '').trim();
    if (!net.isIP(ip)) return res.status(400).json({ success: false, error: '请输入合法的集群 IP' });
    const envKey = String(body.env_key || `acg-${ip.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '')}`).trim();
    // env_key 不做字符集校验：既有数据里就有带点的键（acg-10.84.48.15），
    // 从参考平台导入的历史环境也保留了原始写法，限制字符集反而会挡住正常录入。
    // 唯一硬限制是 env_info.env_key 列宽 varchar(64)（物理上限，不是这里的校验）。
    const [duplicate] = await pool.query(
      'SELECT id, env_key, cluster_ip, platform_product_code FROM env_info WHERE env_key = ? OR cluster_ip = ? LIMIT 1',
      [envKey, ip]
    );
    if (duplicate.length) {
      return res.status(409).json({ success: false, error: duplicate[0].cluster_ip === ip ? '该 IP 已接入' : '环境标识 env_key 已存在' });
    }
    const envType = String(body.env_type || 'CLUSTER').toUpperCase() === 'SINGLE' ? 'SINGLE' : 'CLUSTER';
    const sshPort = acgPort(body.ssh_port);
    const sshUser = acgText(body.ssh_user, 64, 'SSH 用户') || 'root';
    const envUser = acgText(body.env_user, 128, '使用人');
    const maintainer = acgText(body.maintainer, 128, '维护人') || envUser;
    const [result] = await pool.query(
      `INSERT INTO env_info
        (env_key, env_type, cluster_ip, platform_product_code, ssh_port, ssh_user, collect_password,
         acg_username, acg_password, front_password, env_category, env_usage, env_user, maintainer, product_version, log_server_ip, create_time, update_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [envKey, envType, ip, product, sshPort, sshUser, acgText(body.collect_password, 256, '采集密码'),
       acgText(body.acg_username, 128, 'XASSOS 账号'), acgText(body.acg_password, 256, 'XASSOS 密码'),
       acgText(body.front_password, 256, '前端密码') || 'Admin@123',
       acgCategory(body.env_category),
       acgText(body.env_usage, 256, '用途'), envUser, maintainer,
       acgText(body.product_version, 128, '产品版本'), acgText(body.log_server_ip, 64, '日志服务器 IP')]
    );
    const [rows] = await pool.query('SELECT * FROM env_info WHERE id = ?', [result.insertId]);
    const probe = body.probe === false ? null : await probeAcgEnvironment(rows[0]);
    log.info(`[ACG 接入] ${envKey} ${ip}${probe ? ' 探活=' + probe.probe_status : ''}`);
    res.json({ success: true, env_key: envKey, id: result.insertId, probe });
  } catch (error) {
    log.warn('[ACG 接入] 失败:', error.message);
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

router.patch('/api/environments/acg/:envKey', async (req, res) => {
  try {
    const product = canonicalProduct(req.productCode);
    if (product !== 'acg') return res.status(400).json({ success: false, error: 'ACG 环境编辑仅在 ACG 产品下可用' });
    const envKey = String(req.params.envKey || '').trim();
    const [rows] = await pool.query('SELECT * FROM env_info WHERE env_key = ? AND platform_product_code = ? LIMIT 1', [envKey, product]);
    if (!rows.length) return res.status(404).json({ success: false, error: '当前产品下找不到该环境' });
    const body = req.body || {};
    const fields = [];
    const params = [];
    const push = (column, value) => { fields.push(`${column}=?`); params.push(value); };
    if (body.env_type != null) push('env_type', String(body.env_type).toUpperCase() === 'SINGLE' ? 'SINGLE' : 'CLUSTER');
    if (body.ssh_port != null && body.ssh_port !== '') push('ssh_port', acgPort(body.ssh_port));
    if (body.ssh_user !== undefined) push('ssh_user', acgText(body.ssh_user, 64, 'SSH 用户') || 'root');
    if (body.collect_password) push('collect_password', acgText(body.collect_password, 256, '采集密码'));
    if (body.acg_username !== undefined) push('acg_username', acgText(body.acg_username, 128, 'XASSOS 账号'));
    if (body.acg_password) push('acg_password', acgText(body.acg_password, 256, 'XASSOS 密码'));
    if (body.front_password) push('front_password', acgText(body.front_password, 256, '前端密码'));
    if (body.env_category !== undefined) push('env_category', acgCategory(body.env_category));
    if (body.env_usage !== undefined) push('env_usage', acgText(body.env_usage, 256, '用途'));
    if (body.env_user !== undefined) push('env_user', acgText(body.env_user, 128, '使用人'));
    if (body.maintainer !== undefined) push('maintainer', acgText(body.maintainer, 128, '维护人'));
    if (body.product_version !== undefined) push('product_version', acgText(body.product_version, 128, '产品版本'));
    if (body.log_server_ip !== undefined) push('log_server_ip', acgText(body.log_server_ip, 64, '日志服务器 IP'));
    if (!fields.length) return res.status(400).json({ success: false, error: '没有可更新的字段' });
    params.push(rows[0].id);
    await pool.query(`UPDATE env_info SET ${fields.join(', ')}, update_time=NOW() WHERE id=?`, params);
    const [updated] = await pool.query('SELECT * FROM env_info WHERE id = ?', [rows[0].id]);
    const probe = body.probe === true ? await probeAcgEnvironment(updated[0]) : null;
    log.info(`[ACG 编辑] ${envKey}`);
    res.json({ success: true, env_key: envKey, probe });
  } catch (error) {
    log.warn('[ACG 编辑] 失败:', error.message);
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});

router.post('/api/environments/acg/probe', async (req, res) => {
  try {
    const product = canonicalProduct(req.productCode);
    if (product !== 'acg') return res.status(400).json({ success: false, error: 'ACG 探活仅在 ACG 产品下可用' });
    const body = req.body || {};
    const keys = Array.isArray(body.env_keys) ? body.env_keys.map(String).filter(Boolean)
      : (body.env_key ? [String(body.env_key)] : []);
    let rows;
    if (keys.length) {
      [rows] = await pool.query('SELECT * FROM env_info WHERE platform_product_code = ? AND env_key IN (?) ORDER BY env_key', [product, keys]);
    } else {
      [rows] = await pool.query('SELECT * FROM env_info WHERE platform_product_code = ? AND cluster_ip IS NOT NULL ORDER BY env_key', [product]);
    }
    const results = [];
    for (const row of rows) results.push(await probeAcgEnvironment(row));
    const found = new Set(rows.map(row => row.env_key));
    const missing = keys.filter(key => !found.has(key));
    res.json({ success: true, data: results, probed: results.length, missing });
  } catch (error) {
    log.warn('[ACG 探活] 失败:', error.message);
    res.status(error.status || 500).json({ success: false, error: error.message });
  }
});
// ==================== 删除已导入的环境 ====================
// :envKey 既可以是抽象 env_key（cluster-xxx / single-xxx），也可以兼容旧 cluster_ip
router.delete('/api/environments/:envKey', async (req, res) => {
  try {
    const { envKey } = req.params;
    const removed = await externalService.opsDb.deleteEnvironment(envKey);
    if (!removed) {
      return res.status(404).json({ error: '环境不存在或不属于当前产品' });
    }
    log.info(`[环境管理] 删除环境: ${envKey}`);
    res.json({ success: true });
  } catch (error) {
    log.error('[环境管理] 删除环境失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 批量删除已导入的环境 ====================
router.post('/api/environments/batch-remove', async (req, res) => {
  try {
    const { cluster_ips, env_keys } = req.body || {};
    // 兼容：优先 env_keys，旧前端可传 cluster_ips
    const keys = (env_keys && Array.isArray(env_keys)) ? env_keys : cluster_ips;
    if (!Array.isArray(keys) || keys.length === 0) {
      return res.status(400).json({ error: '请选择要删除的环境' });
    }
    const uniqueKeys = [...new Set(keys.map(key => String(key || '').trim()).filter(Boolean))];
    if (uniqueKeys.length === 0) {
      return res.status(400).json({ error: '请选择要删除的环境' });
    }

    let removed = 0;
    let failed = 0;
    const failedItems = [];
    for (const key of uniqueKeys) {
      try {
        const deleted = await externalService.opsDb.deleteEnvironment(key);
        if (deleted) {
          removed++;
        } else {
          failed++;
          failedItems.push({ env_key: key, reason: '环境不存在或不属于当前产品' });
        }
      } catch (e) {
        log.error(`[环境管理] 删除环境 ${key} 失败:`, e.message);
        failed++;
        failedItems.push({ env_key: key, reason: e.message });
      }
    }

    log.info(`[环境管理] 批量删除环境: 成功 ${removed} 条, 失败 ${failed} 条`);
    res.json({ success: true, removed, failed, failed_items: failedItems.slice(0, 20) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 环境列表（供detail.html使用） ====================
router.get('/api/envs', async (req, res) => {
  try {
    const hardwareAdapter = require('../export_service/hardware_adapter');
    // env_info 行：含 env_key/env_type/cluster_ip（cluster_ip 可能为 NULL）
    const envRows = await externalService.opsDb.getEnvironments();
    // adapter.listEnvs 一次拉全量 hardware_db.environment，建立 envKey → 集群/单节点元信息
    let adapterEnvList = [];
    try {
      adapterEnvList = await hardwareAdapter.listEnvs();
    } catch (e) {
      log.warn('[环境列表] hardware_adapter.listEnvs 失败，单节点环境信息将缺失:', e.message);
    }
    const adapterByEnvKey = new Map();
    const adapterByClusterIp = new Map();
    for (const e of adapterEnvList) {
      adapterByEnvKey.set(e.envKey, e);
      if (e.clusterIp) adapterByClusterIp.set(e.clusterIp, e);
    }

    // 仍保留 clusterMap（从 hardware_db.getClusterList）用于旧字段映射
    const clusterRows = await externalService.hardwareDb.getClusterList({});
    const clusterMap = new Map();
    clusterRows.forEach(c => clusterMap.set(c.cluster_ip, c));

    // 查询节点信息（HCI→node表，SCP→vnode表）— 仅需 status 用于节点健康计算
    // 通过封装层 getAllNodesStatus 一次性返回所有节点（含 is_virtual 标志）
    const allNodes = await hardwareDb.getAllNodesStatus();
    const nodeRows = allNodes.filter(n => n.is_virtual === 0);
    const vnodeRows = allNodes.filter(n => n.is_virtual === 1);

    const nodesByCluster = new Map();
    nodeRows.forEach(n => {
      if (!nodesByCluster.has(n.cluster_ip)) {
        nodesByCluster.set(n.cluster_ip, []);
      }
      nodesByCluster.get(n.cluster_ip).push(n);
    });

    const vnodesByCluster = new Map();
    vnodeRows.forEach(n => {
      if (!vnodesByCluster.has(n.cluster_ip)) {
        vnodesByCluster.set(n.cluster_ip, []);
      }
      vnodesByCluster.get(n.cluster_ip).push(n);
    });

    // 批量预取位置信息：
    // - HCI 环境：节点的机架位置（多节点位置去重，全相同只显示一个）
    // - SCP 环境：宿主 HCI 集群 IP（通过 server_id 反查同物理机 HCI 节点）
    const allClusterIps = envRows.map(e => e.cluster_ip).filter(Boolean);
    const hciLocationMap = allClusterIps.length > 0
      ? await hardwareDb.getBatchClusterLocation(allClusterIps)
      : new Map();
    // 对 SCP，先找宿主 HCI 集群 IP，再拿该 HCI 集群的位置
    const scpClusterIps = envRows.filter(e => {
      const cluster = clusterMap.get(e.cluster_ip) || {};
      const product = (cluster.product || 'hci').toLowerCase();
      return product.includes('scp');
    }).map(e => e.cluster_ip).filter(Boolean);
    const scpHostMap = scpClusterIps.length > 0
      ? await hardwareDb.getBatchScpHostClusterIp(scpClusterIps)
      : new Map();
    const hciHostIps = [...new Set(scpHostMap.values())];
    const hciHostLocationMap = hciHostIps.length > 0
      ? await hardwareDb.getBatchClusterLocation(hciHostIps)
      : new Map();

    const enrichedEnvs = await Promise.all(envRows.map(async env => {
      const adapterInfo = adapterByEnvKey.get(env.env_key) || (env.cluster_ip ? adapterByClusterIp.get(env.cluster_ip) : null);
      const cluster = clusterMap.get(env.cluster_ip) || {};
      const product = (cluster.product || (adapterInfo?.product) || 'hci').toLowerCase();
      const isAcg = canonicalProduct(env.platform_product_code) === 'acg';
      const isScp = product.includes('scp');
      const isSingle = env.env_type === 'SINGLE' || (adapterInfo && adapterInfo.envType === 'SINGLE');

      // 根据产品类型选择节点（单节点环境也走 node 表）
      const nodes = isScp
        ? (vnodesByCluster.get(env.cluster_ip) || [])
        : (nodesByCluster.get(env.cluster_ip) || []);

      // 位置：HCI 直接取本集群节点位置；SCP 取宿主 HCI 集群 IP 及其位置；单节点暂用 '-'
      let location = '-';
      if (isSingle) {
        location = '-';
      } else if (isScp) {
        const hostHciIp = scpHostMap.get(env.cluster_ip);
        if (hostHciIp) {
          const hostLoc = hciHostLocationMap.get(hostHciIp) || '';
          location = hostLoc ? `${hostHciIp} @ ${hostLoc}` : hostHciIp;
        }
      } else {
        location = hciLocationMap.get(env.cluster_ip) || '-';
      }

      // 计算节点健康状态
      // idle/in_use 视为正常；lost 状态如果 env_health 确认在线也算正常
      const envAlerts = env.alerts ? (typeof env.alerts === 'string' ? JSON.parse(env.alerts) : env.alerts) : null;
      const offlineNodes = new Set(envAlerts?.offlineNodes || []);
      const totalNodes = nodes.length;
      const normalNodes = nodes.filter(n => {
        const s = (n.status || '').toLowerCase();
        if (s === 'idle' || s === 'in_use' || s === 'online') return true;
        // lost 节点如果不在 env_health 离线列表中，视为正常
        if (s === 'lost' && !offlineNodes.has(n.manage_ip)) return true;
        return false;
      }).length;
      const nodeHealth = totalNodes > 0 ? `${normalNodes}/${totalNodes}` : '-';

      // 获取版本（从 env_info.product_version 读取，由定时任务从 hardware_db 同步）
      const clusterVersion = env.product_version || '-';

      // 获取架构（HCI 从 component_cpu 取，SCP 暂不支持；单节点从 adapter 取）
      const arch = isAcg
        ? (env.arch || '-')
        : isSingle
          ? (adapterInfo?.arch || '-')
          : await externalService.hardwareDb.getClusterArch(product, env.cluster_ip);

      // 状态映射（单节点环境状态字段在 adapter）
      const statusMap = { 'idle': '空闲', 'busy': '使用中', 'warning': '异常' };
      const envStatus = isAcg
        ? (env.probe_status === 'online' ? '在线' : env.probe_status === 'offline' ? '离线' : '-')
        : isSingle
          ? (statusMap[adapterInfo?.status] || '-')
          : (statusMap[cluster.cluster_status] || '-');

      // 解析告警缓存
      const alerts = env.alerts
        ? (typeof env.alerts === 'string' ? JSON.parse(env.alerts) : env.alerts)
        : null;

      // 单节点环境的 env_id/display_name 用 hardware_db.environment.id（解析自 env_key），
      // 而非 env_info.id（本平台主键）；display_name 优先用 node.manage_ip（用户能看到的真实 IP）
      const hwEnvId = isSingle && adapterInfo?.envId
        ? adapterInfo.envId
        : (env.id != null ? env.id : null);

      return {
        ...env,
        env_id: hwEnvId,
        env_key: env.env_key,
        env_type: env.env_type || (isSingle ? 'SINGLE' : 'CLUSTER'),
        cluster_ip: env.cluster_ip || null,
        env_name: env.env_name || env.display_name || cluster.env_name || adapterInfo?.envName || null,
        display_name: isAcg
          ? (env.display_name || env.cluster_ip || '')
          : isSingle
            ? (adapterInfo?.displayName || adapterInfo?.manageIp || env.cluster_ip || '')
            : (env.cluster_ip || ''),
        version: clusterVersion,
        arch: arch,
        status: envStatus,
        node_count: isAcg ? (Number(env.node_count) || 0) : totalNodes,
        node_health: isAcg ? '-' : nodeHealth,
        user_info: isAcg ? (env.env_user || env.maintainer || '') : (cluster.user_info || (adapterInfo?.user_info || '')),
        group_info: cluster.group_info || (adapterInfo?.group_info || ''),
        tags: cluster.tags || '',
        purpose: isAcg ? (env.env_usage || '') : (cluster.purpose || (adapterInfo?.purpose || '')),
        // ACG 的「类型」是固定分类（性能/稳定性/可靠性/其他），与用途分开存；其余产品留空（沿用硬件库分组列）。
        category: isAcg ? (env.env_category || '') : '',
        remark: cluster.remark || '',
        product: (env.platform_product_code || cluster.product || adapterInfo?.product || 'HCI').toUpperCase(),
        nodes: nodes.slice(0, 5),
        alerts,
        location,
        // 监控字段
        monitor_enabled: env.monitor_enabled || 0,
        // 与监控看板/接入管理同一判据：三个节点列任一有值即视为已采集
        monitor_node_count: nodesOf(env.monitor_nodes, env.node_ips, env.collect_ips).length,
        monitor_port: env.monitor_port || 9100,
        monitor_processes: env.monitor_processes || '',
        last_metric_time: env.last_metric_time || null,
      };
    }));

    // ACG 口令要供环境管理页「编辑」弹窗回填（2026-11-26 按用户要求放开）；
    // 其它产品仍剥离，/api/environments 保持不回传口令。
    res.json({
      data: enrichedEnvs.map(env =>
        (canonicalProduct(env.platform_product_code) === 'acg' ? env : publicEnvRow(env)))
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 环境列表（简单版） ====================
router.get('/api/environments', async (req, res) => {
  try {
    const rows = await externalService.opsDb.getEnvironments();

    // 用 hardware_adapter 批量取，单节点也能拿到维护人/产品/分组/架构
    const hardwareAdapter = require('../export_service/hardware_adapter');
    const envKeys = rows.map(r => r.env_key).filter(Boolean);
    let maintainerMap = new Map();
    let productMap = new Map();
    let groupInfoMap = new Map();
    let archMap = new Map();
    let displayNameMap = new Map();
    if (envKeys.length > 0) {
      try {
        [maintainerMap, productMap, groupInfoMap, archMap, displayNameMap] = await Promise.all([
          hardwareAdapter.getBatchMaintainersByKeys(envKeys),
          // productMap 用 getBatchByKeys 自带的 product 字段
          hardwareAdapter.getBatchByKeys(envKeys).then(m => {
            const r = new Map();
            for (const [k, v] of m) r.set(k, v.product);
            return r;
          }),
          hardwareAdapter.getBatchGroupInfoByKeys(envKeys),
          hardwareAdapter.getBatchArchByKeys(envKeys),
          hardwareAdapter.getBatchByKeys(envKeys).then(m => {
            const r = new Map();
            for (const [k, v] of m) r.set(k, v.displayName || v.manageIp || '');
            return r;
          })
        ]);
      } catch (hwErr) {
        log.warn('[环境] 查询 hardware_adapter 失败:', hwErr.message);
      }
    }

    rows.forEach(env => {
      // 版本从 env_info.product_version 读取（由定时任务从 hardware_db 同步）
      const pv = env.product_version;
      const parsed = parseVersion(pv);
      env.version = pv ? parsed.version : '-';
      env.product = env.platform_product_code || productMap.get(env.env_key) || parsed.product || 'HCI';
      const maintainer = maintainerMap.get(env.env_key) || env.maintainer || env.env_user || '';
      env.maintainer = maintainer;
      env.user_info = maintainer;  // 兼容运维总览前端用 user_info 字段
      env.group_info = groupInfoMap.get(env.env_key) || '';
      env.arch = env.arch || archMap.get(env.env_key) || '-';
      // 单节点环境前端展示用 hardware_db.environment.id（解析自 env_key: single-{id}）
      // env_info.id 是本平台主键，与 hardware_db.id 不一致；前端"单节点 #xxx"用后者才能跟导入弹窗对齐
      if (env.env_key && env.env_key.startsWith('single-')) {
        const hwId = parseInt(env.env_key.slice('single-'.length), 10);
        if (Number.isInteger(hwId)) env.env_id = hwId;
      } else if (env.id != null && env.env_id == null) {
        env.env_id = env.id;
      }
      // 单节点环境 display_name 用 node.manage_ip（用户能看到的真实 IP），不再显示"单节点 #id"
      if (env.env_key && env.env_key.startsWith('single-')) {
        const dn = displayNameMap.get(env.env_key);
        if (dn) env.display_name = dn;
      }
    });

    res.json(rows.map(publicEnvRow));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 日志服务器 ====================

// 更新环境的日志服务器 IP（按 env_key，兼容旧 cluster_ip）
router.put('/api/envs/log-server', async (req, res) => {
  try {
    const { env_key, cluster_ip, log_server_ip } = req.body;
    const whereKey = env_key || cluster_ip;
    if (!whereKey) return res.status(400).json({ error: '缺少 env_key 或 cluster_ip' });

    const isEnvKey = typeof whereKey === 'string' && net.isIP(whereKey) === 0;
    const whereClause = isEnvKey ? 'env_key = ?' : 'cluster_ip = ?';
    await pool.query(
      `UPDATE env_info SET log_server_ip = ?, update_time = NOW() WHERE ${whereClause}${productScope.writeClause()}`,
      [log_server_ip || null, whereKey]
    );
    res.json({ success: true });
  } catch (error) {
    log.error('[日志服务器] 更新失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 垃圾扫描（HCI） ====================

// 列出集群所有存储（阶段一勾选用）
router.get('/api/gc/list/:clusterIp', async (req, res) => {
  try {
    const { clusterIp } = req.params;
    const auth = await externalService.hardwareDb.getNodePassword(clusterIp);
    if (!auth) return res.json({ code: 1, msg: '未找到节点认证信息' });

    const clusterInfo = await externalService.hardwareDb.getClusterInfo(clusterIp);
    const product = (clusterInfo?.product || 'hci').toLowerCase();
    const productConfig = config.loadProductsConfig()[product] || config.loadProductsConfig().hci;
    const frontUser = productConfig.front_user || 'admin';

    const session = externalService.hci.HciSession.getSession(clusterIp, frontUser, auth.password);
    await session.login();
    const { storages, volumes } = await externalService.hci.storage.getAllStorageInfo(clusterIp, auth.ip, auth.password, frontUser);

    const items = [
      ...storages.map(s => ({ id: s.id, name: s.name, type: 'storage' })),
      ...volumes.map(v => ({ id: v.id, name: v.name, type: 'volume' }))
    ];
    res.json({ code: 0, data: items });
  } catch (err) {
    log.error(`[GC] 获取存储列表失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// 触发扫描（后台执行，立即返回 taskId）
router.post('/api/gc/scan', async (req, res) => {
  try {
    const { clusterIp, storageIds } = req.body;
    if (!clusterIp) return res.json({ code: 1, msg: '缺少 clusterIp' });

    const auth = await externalService.hardwareDb.getNodePassword(clusterIp);
    if (!auth) return res.json({ code: 1, msg: '未找到节点认证信息' });

    // 获取全部存储，若指定了 storageIds 则过滤
    const clusterInfo = await externalService.hardwareDb.getClusterInfo(clusterIp);
    const product = (clusterInfo?.product || 'hci').toLowerCase();
    const productConfig = config.loadProductsConfig()[product] || config.loadProductsConfig().hci;
    const frontUser = productConfig.front_user || 'admin';

    const session = externalService.hci.HciSession.getSession(clusterIp, frontUser, auth.password);
    await session.login();
    const { storages, volumes } = await externalService.hci.storage.getAllStorageInfo(clusterIp, auth.ip, auth.password, frontUser);

    let items = [
      ...storages.map(s => ({ id: s.id, name: s.name, type: 'storage' })),
      ...volumes.map(v => ({ id: v.id, name: v.name, type: 'volume' }))
    ];
    if (storageIds && storageIds.length > 0) {
      items = items.filter(i => storageIds.includes(i.id));
    }

    if (items.length === 0) return res.json({ code: 1, msg: '没有要处理的存储' });

    const taskId = externalService.hciGc.startGcTask(clusterIp, auth.ip, auth.password, items);
    log.info(`[GC] 启动任务 clusterIp=${clusterIp} taskId=${taskId}`);
    res.json({ code: 0, msg: `已启动扫描任务，共 ${items.length} 个存储`, data: { taskId } });
  } catch (err) {
    log.error(`[GC] 启动失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// 轮询任务状态
router.get('/api/gc/status/:taskId', async (req, res) => {
  try {
    const { taskId } = req.params;
    const task = externalService.hciGc.getTaskStatus(taskId);
    if (!task) return res.json({ code: 1, msg: '任务不存在或已过期' });

    if (req.productCode && (!task.clusterIp || !await productScope.ownsEnvironments(pool, [task.clusterIp]))) {
      return res.status(404).json({ code: 1, msg: '当前产品下找不到该任务' });
    }
    const done = task.items.every(i => i.step === 'done' || i.step === 'error');
    const totalCleaned = task.items
      .filter(i => i.step === 'done' && i.result?.fileCount > 0)
      .reduce((s, i) => s + i.result.fileCount, 0);
    const totalSize = task.items
      .filter(i => i.step === 'done' && i.result?.totalSize)
      .reduce((s, i) => s + i.result.totalSize, 0);

    res.json({
      code: 0, data: {
        taskId, clusterIp: task.clusterIp,
        status: task.status,
        done,
        summary: done ? { total: task.items.length, cleaned: totalCleaned, freedMB: (totalSize / 1024 / 1024).toFixed(1) } : null,
        items: task.items.map(i => ({
          id: i.id, name: i.name, type: i.type,
          step: i.step, label: externalService.hciGc.STEP_LABELS[i.step],
          message: i.message, result: i.result
        }))
      }
    });
  } catch (err) {
    log.error(`[GC] 查询任务状态失败: ${err.message}`);
    if (!res.headersSent) res.status(500).json({ code: 1, msg: '查询任务状态失败' });
  }
});

// 查询可清理文件列表（用户预览用）
router.get('/api/gc/files', async (req, res) => {
  try {
    const { clusterIp, storageId } = req.query;
    if (!clusterIp || !storageId) return res.json({ code: 1, msg: '缺少参数' });

    const auth = await externalService.hardwareDb.getNodePassword(clusterIp);
    if (!auth) return res.json({ code: 1, msg: '未找到节点认证信息' });

    const files = await externalService.hciGc.getHciGcFiles(clusterIp, storageId, auth.ip, auth.password);
    res.json({ code: 0, data: files });
  } catch (err) {
    log.error(`[GC] 查询文件列表失败: ${err.message}`);
    res.status(500).json({ error: err.message });
  }
});

// ==================== GitLab配置 ====================
router.get('/api/gitlab/config', (req, res) => {
  const gitlabConfig = externalService.gitlab.loadGitlabConfig().gitlab;
  const fullConfig = externalService.gitlab.loadGitlabConfig();

  // project 拼成完整地址（issue_repos 里存的是完整URL）
  const issueRepos = reposFor(fullConfig, req.productCode);
  let projectFullUrl = gitlabConfig.project || '';
  if (projectFullUrl && !projectFullUrl.startsWith('http')) {
    projectFullUrl = (gitlabConfig.base_url || '') + '/' + projectFullUrl;
  }
  // 优先用 issue_repos 里的完整地址
  const dfxRepo = issueRepos.find(r => r.name === 'DFX测试问题' || r.project?.includes('dfx-issues'));
  if (dfxRepo?.project) projectFullUrl = dfxRepo.project;
  if (req.productCode) projectFullUrl = issueRepos.find(repo => !repo.product_label_prefix)?.project || issueRepos[0]?.project || '';

  res.json({
    base_url: req.productCode && projectFullUrl ? new URL(projectFullUrl, gitlabConfig.base_url).origin : gitlabConfig.base_url || '',
    project: projectFullUrl,
    assignee: gitlabConfig.assignee || '',
    labels: gitlabConfig.labels || [],
    issue_repos: publicRepos(issueRepos)
  });
});

// ==================== 团队成员（用于问题页面「仅看团队」过滤） ====================
router.get('/api/team/members', (req, res) => {
  try {
    const teamConfig = config.loadTeamMembersConfig();
    const members = Array.isArray(teamConfig.team_members) ? teamConfig.team_members : [];
    res.json({ members });
  } catch (error) {
    log.error('加载团队成员配置失败:', error.message);
    res.status(500).json({ error: error.message, members: [] });
  }
});

// ==================== 创建 GitLab Issue 核心函数 ====================

// 给 Issue 添加评论（备注）
async function addGitLabIssueNote({ baseUrl, projectPath, token, issueIid, body, client }) {
  const httpClient = client || (baseUrl.startsWith('https') ? https : http);
  const encodedProject = encodeURIComponent(projectPath);
  const url = `${baseUrl}/api/v4/projects/${encodedProject}/issues/${issueIid}/notes`;
  const reqBody = JSON.stringify({ body });
  log.info('[GitLab] 添加评论:', url);
  return new Promise((resolve, reject) => {
    const req = httpClient.request(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Private-Token': token,
        'Content-Length': Buffer.byteLength(reqBody)
      }
    }, (resp) => {
      // 避免多字节字符跨数据块被截断成 U+FFFD
      resp.setEncoding('utf8');
      let data = '';
      resp.on('data', chunk => data += chunk);
      resp.on('end', () => {
        try {
          resolve({ status: resp.statusCode, data: JSON.parse(data) });
        } catch (e) {
          resolve({ status: resp.statusCode, data: { raw: data } });
        }
      });
    });
    req.on('error', reject);
    req.write(reqBody);
    req.end();
  });
}

async function createGitLabIssue({ title, description, baseUrl, project, token, assignee, labels, sourceIssueUrl, sourceIssueIid, sourceRepoName }) {
  if (!title) {
    throw new Error('缺少Issue标题');
  }
  if (!baseUrl || !project || !token) {
    throw new Error('缺少GitLab配置信息');
  }

  // project 可能是完整 URL（如 http://mq.code.sangfor.org/00000/dfx-issues），提取路径部分
  let projectPath = project;
  if (projectPath.startsWith('http://') || projectPath.startsWith('https://')) {
    try {
      const urlObj = new URL(projectPath);
      // strip 前后斜杠：GitLab API /projects/:id 不接受尾斜杠（如 69746/scp-issues/），
      // 否则 encodeURIComponent 后变成 69746%2Fscp-issues%2F，GitLab 返回 404 Project Not Found
      projectPath = urlObj.pathname.replace(/^\/+|\/+$/g, '');
    } catch (_) {}
  } else {
    // 兜底：若调用方直接传 path 也 strip 一下
    projectPath = projectPath.replace(/^\/+|\/+$/g, '');
  }

  const client = baseUrl.startsWith('https') ? https : http;
  const issueUrlOf = p => `${baseUrl}/api/v4/projects/${encodeURIComponent(p)}/issues`;

  const body = {
    title,
    description: description || ''
  };

  // 处理标签 - GitLab API 使用逗号分隔的字符串
  if (labels) {
    let labelList = [];
    if (typeof labels === 'string' && labels.trim()) {
      labelList = labels.split(',').map(l => l.trim()).filter(l => l);
    } else if (Array.isArray(labels) && labels.length > 0) {
      labelList = labels;
    }
    if (labelList.length > 0) {
      body.labels = labelList.join(',');
    }
  }

  log.info('[GitLab] 标签处理结果:', body.labels);

  // 处理指派人 - 需要先查询用户ID
  if (assignee && assignee.trim()) {
    try {
      const wanted = assignee.trim();
      // GitLab 的 username 是登录名（内网 mq 上是纯工号，如 52253），而配置里
      // 习惯写"姓名+工号"（如 刘荣飞52253）：先拿工号查，查不到再退回原值。
      const code = (wanted.match(/\d+/) || [])[0];
      const candidates = code && code !== wanted ? [code, wanted] : [wanted];
      const fetchUsers = (field, value) => new Promise((resolve, reject) => {
        const userUrl = `${baseUrl}/api/v4/users?${field}=${encodeURIComponent(value)}`;
        const req = client.request(userUrl, {
          method: 'GET',
          headers: { 'Private-Token': token }
        }, (resp) => {
          resp.setEncoding('utf8');
          let data = '';
          resp.on('data', chunk => data += chunk);
          resp.on('end', () => {
            try {
              resolve({ status: resp.statusCode, data: JSON.parse(data) });
            } catch (e) {
              reject(e);
            }
          });
        });
        req.on('error', reject);
        req.end();
      });

      for (const username of candidates) {
        // eslint-disable-next-line no-await-in-loop
        const userResult = await fetchUsers('username', username);
        if (userResult.status === 200 && userResult.data.length > 0) {
          body.assignee_ids = [userResult.data[0].id];
          break;
        }
      }
      // 只写了姓名（如「肖延峰」）时 username 查不到，再按姓名搜一次：
      // 精确匹配姓名，退而求其次只在唯一结果时采用，避免指派错人。
      if (!body.assignee_ids) {
        const nameOnly = wanted.replace(/\d+/g, '').trim();
        const search = nameOnly || wanted;
        const found = await fetchUsers('search', search);
        const list = (found.status === 200 && Array.isArray(found.data)) ? found.data : [];
        const exact = list.find(u => u.name === nameOnly || u.name === wanted
          || u.username === search);
        const pick = exact || (list.length === 1 ? list[0] : null);
        if (pick) body.assignee_ids = [pick.id];
      }
      if (!body.assignee_ids) {
        log.error(`[GitLab] 未找到指派人 ${wanted}，issue 将不带 assignee`);
      }
    } catch (e) {
      log.error('[GitLab] 查询用户失败:', e.message);
    }
  }

  const postIssue = (p) => new Promise((resolve, reject) => {
    const reqBody = JSON.stringify(body);
    log.info('[GitLab] 请求URL:', issueUrlOf(p));
    log.info('[GitLab] 请求体:', reqBody);
    const req = client.request(issueUrlOf(p), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Private-Token': token,
        'Content-Length': Buffer.byteLength(reqBody)
      }
    }, (resp) => {
      resp.setEncoding('utf8');
      let data = '';
      resp.on('data', chunk => data += chunk);
      resp.on('end', () => {
        log.info('[GitLab] 响应状态:', resp.statusCode);
        log.info('[GitLab] 响应体:', data);
        try {
          resolve({ status: resp.statusCode, data: JSON.parse(data) });
        } catch (e) {
          resolve({ status: resp.statusCode, data: { raw: data } });
        }
      });
    });
    req.on('error', (e) => {
      log.error('[GitLab] 请求错误:', e.message);
      reject(e);
    });
    req.write(reqBody);
    req.end();
  });

  // 项目路径是否真实存在。只用于下面 /issues 后缀的探测，失败一律当不存在。
  const projectExists = (p) => new Promise((resolve) => {
    const req = client.request(`${baseUrl}/api/v4/projects/${encodeURIComponent(p)}`, {
      method: 'GET',
      headers: { 'Private-Token': token }
    }, (resp) => {
      resp.resume();
      resolve(resp.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.setTimeout(5000, () => { req.destroy(); resolve(false); });
    req.end();
  });

  let result = await postIssue(projectPath);

  // 配置里容易把 issue 列表页当成仓库地址填进来（.../VN-issues/issues）。
  // 直接用会变成 projects/<group>/<repo>/issues → 404 Project Not Found。
  // 但不能无脑去掉 /issues：有的仓库本身就叫 issues（.../sddc/issues）。
  // 所以只在「原路径 404 + 父路径存在」时回退一次。
  if (result.status === 404 && /(?:\/-\/issues|\/issues)$/i.test(projectPath)) {
    const parent = projectPath.replace(/(?:\/-\/issues|\/issues)$/i, '');
    if (parent && await projectExists(parent)) {
      log.warn(`[GitLab] 项目路径 ${projectPath} 不存在，父项目 ${parent} 存在，按父项目重试`);
      projectPath = parent;
      result = await postIssue(projectPath);
    }
  }

  if (result.status === 201) {
    // 同步来源备注（评论）
    if (sourceIssueUrl) {
      const noteBody = `> 🔄 本 Issue 同步自：${sourceIssueUrl}${sourceIssueIid ? ` #${sourceIssueIid}` : ''}${sourceRepoName ? `（${sourceRepoName}）` : ''}`;
      try {
        await addGitLabIssueNote({
          baseUrl, projectPath, token,
          issueIid: result.data.iid,
          body: noteBody,
          client
        });
        log.info('[GitLab] 同步来源评论已添加:', result.data.iid);
      } catch (e) {
        log.error('[GitLab] 添加同步来源评论失败:', e.message);
        // 不阻断主流程，Issue 已创建成功
      }
    }
    return { success: true, issue_url: result.data.web_url, issue: result.data };
  } else if (result.status === 401) {
    const error = new Error('GitLab认证失败，请检查Token');
    error.status = 401;
    throw error;
  } else {
    // 检查是否是 token 无效导致的错误
    const errorStr = JSON.stringify(result.data).toLowerCase();
    if (errorStr.includes('token') || errorStr.includes('unauthorized') || errorStr.includes('invalid_token')) {
      const error = new Error('GitLab Token无效或已过期，请重新配置');
      error.status = 401;
      throw error;
    }

    let errorMsg = '创建Issue失败';
    if (result.data) {
      if (result.data.message) {
        errorMsg = typeof result.data.message === 'string'
          ? result.data.message
          : JSON.stringify(result.data.message);
      } else if (result.data.error) {
        errorMsg = typeof result.data.error === 'string'
          ? result.data.error
          : JSON.stringify(result.data.error);
      }
    }
    log.error('[GitLab] 创建Issue失败:', result.status, JSON.stringify(result.data));
    const error = new Error(errorMsg);
    error.status = 400;
    error.details = result.data;
    throw error;
  }
}

// ==================== 创建 GitLab Issue API ====================
router.post('/api/issues/create', async (req, res) => {
  try {
    const { title, description, baseUrl, project, token, assignee, labels, sourceIssueUrl, sourceIssueIid, sourceRepoName } = req.body;
    log.info('[GitLab] 收到创建Issue请求:', {
      title: title || '(空)',
      baseUrl: baseUrl || '(空)',
      project: project || '(空)',
      assignee: assignee || '(空)',
      labels: labels || '(空)',
      tokenProvided: !!(token && String(token).trim()),
      tokenLength: token ? String(token).length : 0,
      sourceIssueUrl: sourceIssueUrl || '(无)',
      sourceIssueIid: sourceIssueIid || '(无)',
      sourceRepoName: sourceRepoName || '(无)',
      rawBodyKeys: Object.keys(req.body || {})
    });

    if (!token || !String(token).trim()) {
      log.error('[GitLab] 创建Issue失败: 缺少Token');
      res.status(400).json({ error: '缺少Token，请先在「设置 → GitLab Token」配置目标仓库域名对应的Token，或在表单中手动填写' });
      return;
    }
    if (!baseUrl || !project) {
      res.status(400).json({ error: '缺少 baseUrl 或 project 参数' });
      return;
    }

    const repo = requireRepo(externalService.gitlab.loadGitlabConfig(), req.productCode, baseUrl, project);
    const result = await createGitLabIssue({ title, description, baseUrl, project, token, assignee, labels: labelsFor(labels, repo, req.productCode), sourceIssueUrl, sourceIssueIid, sourceRepoName });
    res.json(result);
  } catch (error) {
    log.error('[GitLab] 创建Issue失败:', error.message);
    res.status(error.status || 500).json({ error: error.message, details: error.details });
  }
});

// 获取配置的GitLab仓库列表
router.get('/api/gitlab/repos', (req, res) => {
  try {
    const config = externalService.gitlab.loadGitlabConfig();
    res.json({ data: publicRepos(reposFor(config, req.productCode)) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 渲染 issue 模板（4 种日志类型，复用 log_processor 的模板生成函数）
// 入参: { template_type, log_data, env_ip, ssh_info, version_info }
// template_type: 'hci_ulog' / 'hci_alert' / 'scp_ulog' / 'scp_alert'
// log_data: inspection_log 行（含 hostname/action/state/log_uuid/...）
// env_ip, ssh_info: 用于 2.3 节 SSH_INFO 块
// version_info: HCI/SCP 版本信息（可选，默认 'SSH获取版本信息'）
router.post('/api/issues/render-template', async (req, res) => {
  try {
    const { template_type, log_data, env_ip, ssh_info, version_info } = req.body;
    if (!log_data) {
      return res.status(400).json({ error: 'log_data 不能为空' });
    }
    // inspection_log 表存的字段可能是 JSON 字符串（raw_log）或展开字段
    // 兼容两种情况：如果 log_data 是 string，尝试 JSON.parse
    let primaryLog = log_data;
    if (typeof primaryLog === 'string') {
      try { primaryLog = JSON.parse(primaryLog); } catch (_) { /* 保持原样 */ }
    }
    // 模板函数期望 logs 是数组
    const logs = Array.isArray(log_data) ? log_data : [primaryLog];

    let markdown = '';
    const verInfo = version_info || 'SSH获取版本信息';
    if (template_type === 'hci_ulog') {
      markdown = logProcessor.generateHciUlogTemplate(logs, primaryLog, verInfo, ssh_info);
    } else if (template_type === 'hci_alert') {
      markdown = logProcessor.generateHciAlertTemplate(logs, primaryLog, verInfo, ssh_info);
    } else if (template_type === 'scp_ulog') {
      markdown = await logProcessor.generateScpUlogTemplate(logs, primaryLog, verInfo, ssh_info, env_ip);
    } else if (template_type === 'scp_alert') {
      markdown = await logProcessor.generateScpAlertTemplate(logs, primaryLog, verInfo, ssh_info, env_ip);
    } else {
      return res.status(400).json({ error: '未知模板类型: ' + template_type });
    }
    res.json({ code: 0, markdown });
  } catch (error) {
    log.error('[Issues] 渲染模板失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 获取GitLab Issue列表

// ==================== 千流测试用例 / 测试任务 代理路由 ====================
// 千流 API 不开放公网，前端通过 dfx-ops-console 后端代理调用
// 配置在 config/tp_proxy.yaml（token / projectId / versionId）

// 用例 tab：列目录树子节点

// 版本列表（前端切版本下拉用）

// 用例 tab：列目录下用例（分页）

// 用例 tab：用例详情

// 用例 tab：用例修改历史

// 测试任务 tab：Plan 树

// 测试任务 tab：所有 Plan 元信息列表

// 测试任务 tab：单个 Plan 详情

module.exports = {
  init,
  router,
  createGitLabIssue,
  // ACG 环境探活（供定时任务复用同一套 SSH 探活逻辑）
  probeAcgEnvironment,
  // 说明：问题管理页设置（人员/仓库/责任田）的校验函数随该子系统一起未同步，
  // 这里不再导出，避免模块加载时 ReferenceError（is not defined）。
};

// ==================== 节点认证信息 ====================
/**
 * 获取所有节点的认证信息
 * GET /api/envs/nodes/credentials?clusterIp=xxx
 * 返回平台管理环境的节点管理/BMC凭据
 */
router.get('/api/envs/nodes/credentials', async (req, res) => {
  try {
    const clusterIp = req.query.clusterIp || null;
    const nodes = await externalService.hardwareDb.getAllNodesCredentials(clusterIp, true);
    res.json({ code: 0, data: nodes, total: nodes.length });
  } catch (err) {
    log.error(`[环境] 获取节点凭据失败: ${err.message}`);
    res.json({ code: 1, msg: err.message });
  }
});
