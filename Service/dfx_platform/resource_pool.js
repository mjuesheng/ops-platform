/**
 * 资源池管理模块
 * 对应 testclaw/.claude/skills/resource-helper 的 HTTP API 资源管理功能
 *
 * 提供 6 个 RESTful 路由：
 *   GET    /api/resource-pool/list       查询资源列表
 *   GET    /api/resource-pool/schema     查询资源 Schema
 *   POST   /api/resource-pool/register   注册资源（HCI 自动注册流程）
 *   PUT    /api/resource-pool/update     更新资源
 *   POST   /api/resource-pool/unlock      释放资源
 *   DELETE /api/resource-pool/delete     删除资源（支持 dry_run）
 *
 * 集成文档：docs/api/resource-pool.md
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const log = logger.createLogger('resource_pool');
const auth = require('../api_server/modules/auth');

const client = require('./resource_pool/client');
const hciRegister = require('./resource_pool/hci_register');
const mapping = require('./resource_pool/mapping');
const resourceProduct = require('./resource_pool/product');
const {canonicalProduct} = require('../api_server/modules/product-codes');

// 数据库连接池（由 init 注入）
let pool = null;
let extService = null;

/**
 * 初始化模块
 * @param {Pool} dbPool - ops_db 连接池
 * @param {Pool} hwDbPool - hardware_db 连接池（暂未使用）
 * @param {Object} externalService - 外部服务聚合（暂未使用）
 */
function init(dbPool, hwDbPool, externalService) {
  pool = dbPool;
  extService = externalService;
  mapping.init(pool);
  return router;
}

/**
 * 解析当前请求的注册人
 */
function getUpdater(req) {
  try {
    const user = auth.getCurrentUser(req);
    if (user && user.username) return user.username;
  } catch (e) {
    log.warn(`[updater] 解析当前用户失败: ${e.message}`);
  }
  return 'unknown';
}

router.use('/api/resource-pool', async (req,res,next) => {
  if (!req.productCode || req.path==='/schema') return next();
  try {
    const code=req.productCode, body=req.body || {};
    const scope=await resourceProduct.scope(pool,client,code);
    req.resourceProduct=scope;
    const reject=()=>res.status(409).json({success:false,error:'资源与当前产品不匹配'});
    if (req.path==='/register' && !scope.owns({category:body.category,descriptor:body.descriptor})) return reject();
    if (req.path==='/collect' && (code!=='hci' || scope.assigned.get(body.cluster_ip)!==code)) return reject();
    if (req.path==='/search-hci' && !['hci','scp'].includes(code)) return reject();
    if (req.path==='/update' || req.path==='/delete') {
      const id=req.path==='/delete' ? req.query.id || body.id : body.id;
      if (!await scope.ownsId(id)) return reject();
      const dest=resourceProduct.ipOf(body.descriptor);
      if (dest && scope.assigned.has(dest) && scope.assigned.get(dest)!==code) return reject();
      if (body.descriptor?.product && canonicalProduct(body.descriptor.product)!==code) return reject();
    }
    if (req.path==='/unlock') {
      const ids=Array.isArray(body.r_ids) ? body.r_ids : String(body.r_ids || '').split(',').map(s=>s.trim()).filter(Boolean);
      if (ids.length) {
        for (const id of ids) if (!await scope.ownsId(id)) return reject();
      } else if (body.user) {
        const rows=await client.listResources({user:body.user});
        for(const row of rows) {
          const users=Array.isArray(row.user)?row.user:[row.user];
          if (scope.owns(row) && users.includes(body.user)) ids.push(String(row._id));
        }
        if (!ids.length) return res.json({success:true,data:{r_ids:[],total:0}});
      } else return reject();
      body.user='';
      body.r_ids=ids.join(',');
    }
    next();
  } catch (error) { res.status(502).json({error:'无法读取资源的产品归属'}); }
});

// ==================== 1. 查询资源列表 ====================

router.get('/api/resource-pool/list', async (req, res) => {
  try {
    let filter = {};
    if (req.query.filter) {
      try {
        filter = JSON.parse(req.query.filter);
      } catch (e) {
        return res.status(400).json({ error: 'filter 不是合法 JSON' });
      }
    }
    log.info(`[list] filter=${JSON.stringify(filter)}`);
    const found = await client.listResources(filter);
    const resources = req.productCode ? found.filter(req.resourceProduct.owns) : found;
    res.json({ success: true, data: resources, total: resources.length });
  } catch (error) {
    log.error('[list] 查询失败:', error.message);
    res.status(502).json({ error: error.message });
  }
});

// ==================== 2. 查询资源 Schema ====================

router.get('/api/resource-pool/schema', async (req, res) => {
  try {
    const category = req.query.category || 'ALL_RESOURCE';
    log.info(`[schema] category=${category}`);
    const schema = await client.getSchema(category);
    res.json({ success: true, data: schema });
  } catch (error) {
    log.error('[schema] 查询失败:', error.message);
    res.status(502).json({ error: error.message });
  }
});

// ==================== 2.1 查询本地已注册到资源池的 cluster_ip ====================
// 数据来源：本地 resource_pool_mapping 表（不查远程资源池 API，开销极小）
// 用于前端本地环境视图判断"注册到资源池"按钮状态

router.get('/api/resource-pool/registered-locals', async (req, res) => {
  try {
    const product = req.query.product || 'hci';
    const rows = req.productCode ? (await mapping.list({})).filter(r=>canonicalProduct(r.product)===req.productCode &&
      req.resourceProduct.assigned.get(r.cluster_ip)===req.productCode) : await mapping.list({ product });
    const clusterIps = rows.map(r => r.cluster_ip);
    res.json({ success: true, data: clusterIps });
  } catch (error) {
    log.error('[registered-locals] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 2.2 本地环境 ⟕ 远程资源池（左连接视图） ====================
// 数据来源：本地 env_info + hardware_db.cluster + 远程资源池 API
// 返回"本地所有环境" + "远程资源池中匹配的 descriptor"（按 cluster_ip / ip 匹配）
// 用于前端资源池视图：已注册的环境显示资源池信息，未注册的显示"注册到资源池"按钮

// 本地 product → 远程资源池 category 的映射
// - HCI 集群在远程资源池里 category=CLUSTER（不是 RESOURCE）
// - SCP 在远程资源池里 category=SCP
// - RESOURCE 类目是其他独立资源（acg/fastgpt 等），不是本地环境的对照表
const PRODUCT_TO_REMOTE_CATEGORY = {
  hci: 'CLUSTER',
  scp: 'SCP'
};

router.get('/api/resource-pool/local-matched', async (req, res) => {
  try {
    const product = (req.query.product || 'hci').toLowerCase();
    // HCI&SCP 合并后平台编码为 hci，前端按硬件产品分别传 hci / scp 查询
    if (req.productCode && (canonicalProduct(product) || product) !== req.productCode) return res.json({success:true,data:[],total:0});
    if (!extService || !extService.opsDb || !extService.hardwareDb) {
      throw new Error('外部服务未初始化');
    }

    // 1. 查本地 env_info 所有环境（含 collect_enabled / inspect_enabled 等运维配置）
    const envRows = await extService.opsDb.getEnvironments();
    // 2. 查 hardware_db.cluster 所有集群基础信息（含 product / cluster_status / user_info / tags）
    const clusterRows = await extService.hardwareDb.getClusterList({});
    const clusterMap = new Map();
    clusterRows.forEach(c => clusterMap.set(c.cluster_ip, c));

    // 3. 过滤本地指定 product 的环境（按 cluster.product 字段）
    const localEnvs = envRows.filter(env => {
      if (req.productCode) return req.resourceProduct.assigned.get(env.cluster_ip)===req.productCode;
      const cluster = clusterMap.get(env.cluster_ip) || {};
      const p = (cluster.product || 'hci').toLowerCase();
      return p === product;
    });

    if (localEnvs.length === 0) {
      return res.json({ success: true, data: [], total: 0 });
    }

    // 4. 按本地 product 映射到远程资源池 category，一次性查所有条目
    //    - HCI → CLUSTER（HCI 集群在资源池里属于 CLUSTER 类目）
    //    - SCP → SCP
    //    - 其他 product → 直接用 product 名作为 category
    const remoteCategory = PRODUCT_TO_REMOTE_CATEGORY[product] || product.toUpperCase();
    let remoteResources = [];
    if (req.productCode === 'acg') {
      try {
        remoteResources = await client.listResources({ category: 'RESOURCE', 'descriptor.product': 'acg' });
      } catch (e) {
        log.warn(`[local-matched] 远程资源池 RESOURCE 查询失败，仅返回本地环境: ${e.message}`);
      }
    } else if (req.productCode === 'hci') {
      // HCI&SCP 合并：HCI 集群在资源池 category=CLUSTER，SCP 在 category=SCP，两类都要对照
      for (const category of ['CLUSTER', 'SCP']) {
        try {
          remoteResources.push(...await client.listResources({ category }));
        } catch (e) {
          log.warn(`[local-matched] 远程资源池 ${category} 查询失败，仅返回本地环境: ${e.message}`);
        }
      }
    } else {
      try {
        remoteResources = await client.listResources({ category: remoteCategory });
      } catch (e) {
        log.warn(`[local-matched] 远程资源池 ${remoteCategory} 查询失败，仅返回本地环境: ${e.message}`);
      }
    }
    log.info(`[local-matched] product=${product}, remote_category=${req.productCode === 'hci' ? 'CLUSTER,SCP' : remoteCategory}, remote_count=${remoteResources.length}`);

    // 5. 按远程 descriptor.cluster_ip / host / ip 与本地 cluster_ip 建立索引
    //    HCI 用 descriptor.cluster_ip，SCP 用 descriptor.ip（参考用户反馈）
    const remoteByIp = new Map();
    for (const r of remoteResources) {
      if (req.productCode && !req.resourceProduct.owns(r)) continue;
      const d = r.descriptor || {};
      const ip = d.cluster_ip || d.host || d.ip;
      if (ip) {
        // 同一 IP 多条远程记录时保留最新 update_time
        const existing = remoteByIp.get(ip);
        if (!existing || (r.update_time || '') > (existing.update_time || '')) {
          remoteByIp.set(ip, r);
        }
      }
    }

    // 6. Left join：本地每条环境 + 远程匹配条目（若有）
    const matched = localEnvs.map(env => {
      const cluster = clusterMap.get(env.cluster_ip) || {};
      const remote = remoteByIp.get(env.cluster_ip) || null;
      const remoteDescriptor = remote ? (remote.descriptor || {}) : {};
      return {
        // 本地信息
        cluster_ip: env.cluster_ip,
        local_product: cluster.product || 'HCI',
        local_status: cluster.cluster_status || null,
        local_user: cluster.user_info || '',
        local_group: cluster.group_info || '',
        local_tags: cluster.tags || '',
        local_version: env.product_version || cluster.version || null,
        collect_enabled: env.collect_enabled,
        inspect_enabled: env.inspect_enabled,
        // 远程资源池信息（未注册时为 null）
        remote_id: remote ? remote._id : null,
        remote_product: remoteDescriptor.product || null,
        remote_version: remoteDescriptor.version || null,
        remote_status: remote ? remote.status : null,
        remote_users: remote ? (remote.user || []) : [],
        remote_descriptor: remoteDescriptor,
        remote_update_time: remote ? remote.update_time : null,
        is_registered: !!remote
      };
    });

    log.info(`[local-matched] local=${localEnvs.length}, remote=${remoteResources.length}, registered=${matched.filter(m => m.is_registered).length}`);
    res.json({ success: true, data: matched, total: matched.length });
  } catch (error) {
    log.error('[local-matched] 查询失败:', error.message);
    res.status(502).json({ error: error.message });
  }
});

// ==================== 3. 注册资源 ====================

router.post('/api/resource-pool/register', async (req, res) => {
  try {
    const { category, descriptor } = req.body;
    if (!category || !descriptor) {
      return res.status(400).json({ error: '缺少 category 或 descriptor' });
    }
    const updater = getUpdater(req);

    // HCI 集群注册流程（前端传 category=CLUSTER 或旧的 category=RESOURCE + product=hci）
    const isHci = (category === 'CLUSTER') ||
                  (category === 'RESOURCE' && descriptor.product === 'hci');
    if (isHci) {
      log.info(`[register] HCI 集群注册: ${descriptor.cluster_ip}, updater=${updater}`);
      const result = await hciRegister.registerHci(descriptor, updater, mapping);
      if (!result.success) {
        return res.status(400).json({ success: false, error: result.error });
      }
      return res.json({
        success: true,
        data: result.data,
        message: result.message
      });
    }

    // SCP 注册流程
    if (category === 'SCP') {
      log.info(`[register] SCP 注册: ${descriptor.ip}, updater=${updater}`);
      const result = await hciRegister.registerScp(descriptor, updater, mapping);
      if (!result.success) {
        return res.status(400).json({ success: false, error: result.error });
      }
      return res.json({
        success: true,
        data: result.data,
        message: result.message
      });
    }

    // 通用注册流程
    log.info(`[register] category=${category}, updater=${updater}`);
    const resourceId = await client.registerResource(category, descriptor, updater);
    // 写入映射表（若 descriptor.host 存在）
    if (descriptor.host && resourceId) {
      await mapping.upsert(descriptor.host, resourceId, descriptor.product || 'unknown', updater);
    }
    res.json({ success: true, data: { _id: resourceId } });
  } catch (error) {
    log.error('[register] 注册失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 3.1 SSH 收集集群信息（不写库） ====================
// 用户在"注册到资源池"模态中输入 SSH 密码后调用，返回收集到的集群 descriptor，
// 前端预填到表单供用户编辑确认，再调 POST /api/resource-pool/register 注册。

router.post('/api/resource-pool/collect', async (req, res) => {
  try {
    const { cluster_ip, password } = req.body;
    if (!cluster_ip || !password) {
      return res.status(400).json({ error: '缺少 cluster_ip 或 password' });
    }
    const updater = getUpdater(req);
    log.info(`[collect] SSH 收集集群信息: ${cluster_ip}, updater=${updater}`);
    const result = await hciRegister.collectHci(cluster_ip, password);
    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }
    res.json({ success: true, data: result.data });
  } catch (error) {
    log.error('[collect] 收集失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 3.2 按 cluster_ip 查询已注册的 HCI CLUSTER 资源 ====================
// 用于 SCP 注册时关联 HCI UUID：用户输入 HCI IP，本接口返回该 HCI 在资源池中的 _id
router.post('/api/resource-pool/search-hci', async (req, res) => {
  try {
    const { cluster_ip } = req.body;
    if (!cluster_ip) {
      return res.status(400).json({ error: '缺少 cluster_ip' });
    }
    log.info(`[search-hci] 查询 HCI CLUSTER: ${cluster_ip}`);
    const resources = await client.listResources({
      category: 'CLUSTER',
      'descriptor.cluster_ip': cluster_ip
    });
    if (!resources || resources.length === 0) {
      return res.json({ success: true, data: null, message: '未找到该 HCI 集群，请先注册 HCI' });
    }
    // 同一 IP 多条记录时保留最新 update_time
    const target = resources.reduce((a, b) =>
      (b.update_time || '') > (a.update_time || '') ? b : a, resources[0]);
    res.json({
      success: true,
      data: {
        _id: target._id,
        cluster_ip: target.descriptor && target.descriptor.cluster_ip,
        version: target.descriptor && target.descriptor.version,
        status: target.status,
        update_time: target.update_time
      }
    });
  } catch (error) {
    log.error('[search-hci] 查询失败:', error.message);
    res.status(502).json({ error: error.message });
  }
});

// ==================== 4. 更新资源 ====================

router.put('/api/resource-pool/update', async (req, res) => {
  try {
    const { id, descriptor, force } = req.body;
    if (!id || !descriptor) {
      return res.status(400).json({ error: '缺少 id 或 descriptor' });
    }
    const updater = getUpdater(req);
    log.info(`[update] id=${id}, updater=${updater}, force=${!!force}`);
    const result = await client.updateResource(id, descriptor, { force: !!force, updater });
    res.json({ success: true, data: result });
  } catch (error) {
    log.error('[update] 更新失败:', error.message);
    // 远程资源池对 using/busy 状态的资源拒绝修改，返回结构化错误便于前端提示
    const msg = error.message || '';
    if (msg.includes('ModifyResourceInUseError') || msg.includes('正在使用的资源不允许被修改')) {
      // 尝试从错误消息中提取占用者信息
      const userMatch = msg.match(/'user':\s*\[([^\]]*)\]/);
      const statusMatch = msg.match(/'status':\s*'([^']+)'/);
      return res.status(409).json({
        error: '资源正在使用中，无法修改',
        error_code: 'RESOURCE_IN_USE',
        details: {
          status: statusMatch ? statusMatch[1] : 'using',
          occupied_by: userMatch ? userMatch[1] : '未知',
          hint: '请先释放资源或等待占用者完成测试后再更新；也可在前端调用"释放"按钮强制释放后重试'
        },
        raw: msg.substring(0, 500)
      });
    }
    res.status(500).json({ error: msg });
  }
});

// ==================== 5. 释放资源 ====================

router.post('/api/resource-pool/unlock', async (req, res) => {
  try {
    const { user, r_ids } = req.body;
    if (!user && !r_ids) {
      return res.status(400).json({ error: '必须指定 user 或 r_ids' });
    }
    log.info(`[unlock] user=${user || '-'}, r_ids=${r_ids || '-'}`);
    const result = await client.releaseResource({ user: user || '', r_ids: r_ids || '' });
    const releasedIds = result.r_ids || [];
    res.json({ success: true, data: { r_ids: releasedIds, total: releasedIds.length } });
  } catch (error) {
    log.error('[unlock] 释放失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 6. 删除资源（支持 dry_run） ====================

router.delete('/api/resource-pool/delete', async (req, res) => {
  try {
    const id = req.query.id || req.body?.id;
    const dryRun = (req.query.dry_run === '1' || req.query.dry_run === 'true' ||
                    req.body?.dry_run === true || req.body?.dry_run === '1');

    if (!id) {
      return res.status(400).json({ error: '缺少 id' });
    }

    // 先查询资源，判断是否为 HCI 集群
    const resources = await client.listResources({ _id: id });
    if (!resources || resources.length === 0) {
      return res.status(404).json({ error: '资源不存在' });
    }
    const resource = resources[0];
    // HCI 集群在资源池里 category=CLUSTER（不是 RESOURCE，RESOURCE 是 acg/scp 等独立资源）
    // 注意：CLUSTER 类目的 descriptor 不一定有 product 字段（远程实际数据没有），
    // category=CLUSTER 本身就标识是 HCI 集群，所以不再强制判断 descriptor.product
    const isHciCluster = resource.category === 'CLUSTER';

    // dry_run：返回关联资源列表，不执行删除
    if (dryRun) {
      if (isHciCluster) {
        const related = await hciRegister.getRelatedResources(id);
        return res.json({
          success: true,
          dry_run: true,
          data: {
            cluster: {
              _id: id,
              cluster_ip: resource.descriptor.cluster_ip,
              host: resource.descriptor.cluster_ip || resource.descriptor.host,
              version: resource.descriptor.version
            },
            nodes: related.nodes,
            storages: related.storages.map(s => ({ _id: s._id, name: s.descriptor && s.descriptor.name }))
          }
        });
      }
      return res.json({
        success: true,
        dry_run: true,
        data: {
          resource: { _id: id, category: resource.category }
        }
      });
    }

    // 正式删除
    log.info(`[delete] id=${id}, hci_cluster=${isHciCluster}`);
    if (isHciCluster) {
      const result = await hciRegister.cascadeDeleteHci(id);
      // 删除映射表记录
      await mapping.removeByResourceId(id);
      return res.json({
        success: true,
        data: {
          deleted_cluster: result.deleted_cluster,
          deleted_nodes: result.deleted_nodes,
          deleted_storages: result.deleted_storages
        }
      });
    }

    // 通用资源删除
    await client.deleteResource(id);
    await mapping.removeByResourceId(id);
    res.json({ success: true, data: { deleted: true, _id: id } });
  } catch (error) {
    log.error('[delete] 删除失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

module.exports = { init, router };
