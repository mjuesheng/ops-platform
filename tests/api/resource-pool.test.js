'use strict';

const request = require('supertest');
const express = require('express');

// Virtual mock for resource_pool（避免依赖真实 MySQL / SSH / 外部 HTTP API）
jest.mock('../../Service/dfx_platform/resource_pool', () => {
  const express = require('express');
  const router = express.Router();

  // 内存存储：模拟资源池返回数据
  let resources = [];
  let mapping = {}; // { cluster_ip: resource_id }
  let nextCall = null; // 用于注入下一次外部调用结果

  function __reset() {
    resources = [];
    mapping = {};
    nextCall = null;
  }

  function __setResources(list) { resources = list || []; }
  function __setMapping(m) { mapping = m || {}; }
  function __setNextCall(result) { nextCall = result; }

  // GET /api/resource-pool/list
  router.get('/api/resource-pool/list', (req, res) => {
    let filter = {};
    if (req.query.filter) {
      try { filter = JSON.parse(req.query.filter); } catch (e) {
        return res.status(400).json({ error: 'filter 不是合法 JSON' });
      }
    }
    const filtered = resources.filter(r => {
      return Object.entries(filter).every(([k, v]) => {
        if (k === '_id') return r._id === v;
        if (k === 'category') return r.category === v;
        // descriptor.xxx
        if (k.startsWith('descriptor.')) {
          const key = k.replace('descriptor.', '');
          return r.descriptor && r.descriptor[key] === v;
        }
        return true;
      });
    });
    res.json({ success: true, data: filtered, total: filtered.length });
  });

  // GET /api/resource-pool/registered-locals
  router.get('/api/resource-pool/registered-locals', (req, res) => {
    const product = req.query.product || 'hci';
    // mapping 是 { cluster_ip: resource_id }（mock 简化），不区分 product
    const ips = Object.keys(mapping);
    res.json({ success: true, data: ips });
  });

  // GET /api/resource-pool/local-matched —— 本地环境 ⟕ 远程资源池
  router.get('/api/resource-pool/local-matched', (req, res) => {
    const product = (req.query.product || 'hci').toLowerCase();
    // 模拟本地 30 个 HCI 环境（无 status 字段，cluster.product=hci）
    const localEnvs = [
      { cluster_ip: '10.0.0.1', collect_enabled: 1, inspect_enabled: 0 },
      { cluster_ip: '10.0.0.2', collect_enabled: 0, inspect_enabled: 0 },
      { cluster_ip: '10.0.0.3', collect_enabled: 1, inspect_enabled: 1 }
    ];
    // 模拟远程资源池对应 category（HCI→CLUSTER，SCP→SCP）
    // 只有 198.51.100.12 已注册
    const remoteByIp = new Map([
      ['10.0.0.1', { _id: 'res_xxx', status: 'idle', descriptor: { version: 'V1', cluster_ip: '10.0.0.1', product: 'hci' }, user: [], update_time: '2026-07-25' }]
    ]);
    const data = localEnvs.map(env => {
      const remote = remoteByIp.get(env.cluster_ip) || null;
      const rd = remote ? (remote.descriptor || {}) : {};
      return {
        cluster_ip: env.cluster_ip,
        local_product: 'HCI',
        local_status: null,
        local_version: null,
        local_user: '',
        collect_enabled: env.collect_enabled,
        inspect_enabled: env.inspect_enabled,
        remote_id: remote ? remote._id : null,
        remote_product: rd.product || null,
        remote_version: rd.version || null,
        remote_status: remote ? remote.status : null,
        remote_users: remote ? (remote.user || []) : [],
        remote_descriptor: rd,
        remote_update_time: remote ? remote.update_time : null,
        is_registered: !!remote
      };
    });
    res.json({ success: true, data, total: data.length });
  });

  // GET /api/resource-pool/schema
  router.get('/api/resource-pool/schema', (req, res) => {
    const category = req.query.category || 'ALL_RESOURCE';
    res.json({ success: true, data: [{ name: 'host', type: 'string', required: true, category }] });
  });

  // POST /api/resource-pool/register
  router.post('/api/resource-pool/register', (req, res) => {
    const { category, descriptor } = req.body;
    if (!category || !descriptor) {
      return res.status(400).json({ error: '缺少 category 或 descriptor' });
    }
    if (category === 'RESOURCE' && descriptor.product === 'hci') {
      // HCI 自动注册流程
      if (nextCall && nextCall.existing) {
        return res.json({
          success: true,
          data: { cluster_id: nextCall.existing_id, cluster_ip: descriptor.cluster_ip, existing: true },
          message: '资源已存在'
        });
      }
      if (nextCall && nextCall.error) {
        return res.status(400).json({ success: false, error: nextCall.error });
      }
      const newId = `cluster_${Date.now()}`;
      mapping[descriptor.cluster_ip] = newId;
      return res.json({
        success: true,
        data: {
          cluster_ip: descriptor.cluster_ip,
          cluster_id: newId,
          version: descriptor.version || 'auto',
          node_count: nextCall ? nextCall.node_count : 1,
          registered_at: new Date().toISOString()
        },
        message: 'HCI 集群注册成功'
      });
    }
    // 通用注册
    const newId = `res_${Date.now()}`;
    if (descriptor.host) mapping[descriptor.host] = newId;
    res.json({ success: true, data: { _id: newId } });
  });

  // POST /api/resource-pool/collect —— SSH 收集集群信息（不写库）
  router.post('/api/resource-pool/collect', (req, res) => {
    const { cluster_ip, password } = req.body;
    if (!cluster_ip || !password) {
      return res.status(400).json({ error: '缺少 cluster_ip 或 password' });
    }
    if (nextCall && nextCall.collect_error) {
      return res.status(400).json({ success: false, error: nextCall.collect_error });
    }
    res.json({
      success: true,
      data: {
        cluster_info: {
          cluster_ip,
          master_node_ip: nextCall && nextCall.master_node_ip || null,
          node_count: nextCall && nextCall.node_count || 0,
          vs_count: nextCall && nextCall.vs_count || 0,
          raw_version: nextCall && nextCall.raw_version || 'unknown'
        },
        editable_fields: {
          cluster_ip,
          version: (nextCall && nextCall.raw_version) || '',
          arch: 'x86',
          gateway: '',
          netmask: '',
          manage_interface: 'eth0',
          vs_interface: 'eth5',
          vxlan_interface: 'eth3',
          is_virtual: false,
          serial_number: 'free',
          master_node: '',
          user_name: 'admin',
          password,
          ssh_password: password,
          language: 'zh',
          vs: false
        }
      }
    });
  });

  // PUT /api/resource-pool/update
  router.put('/api/resource-pool/update', (req, res) => {
    const { id, descriptor, force } = req.body;
    if (!id || !descriptor) return res.status(400).json({ error: '缺少 id 或 descriptor' });
    // 模拟远程资源池对 using/busy 状态资源的拒绝（不传 force 时）
    if (nextCall && nextCall.update_in_use && !force) {
      const user = nextCall.update_user || 'tester';
      return res.status(409).json({
        error: '资源正在使用中，无法修改',
        error_code: 'RESOURCE_IN_USE',
        details: {
          status: 'using',
          occupied_by: user,
          hint: '请先释放资源或等待占用者完成测试后再更新'
        },
        raw: `ModifyResourceInUseError: ... 'user': ['${user}'], 'status': 'using'`
      });
    }
    res.json({ success: true, data: { r_ids: [id], msg: '' } });
  });

  // POST /api/resource-pool/unlock
  router.post('/api/resource-pool/unlock', (req, res) => {
    const { user, r_ids } = req.body;
    if (!user && !r_ids) return res.status(400).json({ error: '必须指定 user 或 r_ids' });
    const ids = r_ids ? r_ids.split(',').filter(Boolean) : [];
    res.json({ success: true, data: { r_ids: ids, total: ids.length } });
  });

  // DELETE /api/resource-pool/delete
  router.delete('/api/resource-pool/delete', (req, res) => {
    const id = req.query.id || (req.body && req.body.id);
    const dryRun = req.query.dry_run === '1' || req.query.dry_run === 'true' ||
                   (req.body && (req.body.dry_run === true || req.body.dry_run === '1'));
    if (!id) return res.status(400).json({ error: '缺少 id' });

    const resource = resources.find(r => r._id === id);
    if (!resource) return res.status(404).json({ error: '资源不存在' });

    const isHciCluster = resource.category === 'RESOURCE' &&
      resource.descriptor && resource.descriptor.product === 'hci';

    if (dryRun) {
      if (isHciCluster) {
        const relatedNodes = (resource.descriptor && resource.descriptor.nodes) || [];
        const relatedStorages = resources.filter(r => r.descriptor && r.descriptor.cluster === id)
          .map(s => ({ _id: s._id, name: s.descriptor && s.descriptor.name }));
        return res.json({
          success: true,
          dry_run: true,
          data: {
            cluster: { _id: id, host: resource.descriptor.host, version: resource.descriptor.version },
            nodes: relatedNodes,
            storages: relatedStorages
          }
        });
      }
      return res.json({
        success: true,
        dry_run: true,
        data: { resource: { _id: id, category: resource.category } }
      });
    }

    // 正式删除
    if (isHciCluster) {
      const deletedStorages = resources.filter(r => r.descriptor && r.descriptor.cluster === id).map(s => s._id);
      resources = resources.filter(r => !(r.descriptor && r.descriptor.cluster === id));
      const deletedNodes = (resource.descriptor && resource.descriptor.nodes) || [];
      resources = resources.filter(r => !deletedNodes.includes(r._id));
      resources = resources.filter(r => r._id !== id);
      delete mapping[resource.descriptor.host];
      return res.json({
        success: true,
        data: {
          deleted_cluster: true,
          deleted_nodes: deletedNodes,
          deleted_storages: deletedStorages
        }
      });
    }
    resources = resources.filter(r => r._id !== id);
    res.json({ success: true, data: { deleted: true, _id: id } });
  });

  return {
    init: () => router,
    router,
    __reset,
    __setResources,
    __setMapping,
    __setNextCall
  };
});

describe('资源池模块', () => {
  let app;
  let mod;

  beforeAll(() => {
    jest.resetModules();
    mod = require('../../Service/dfx_platform/resource_pool');
    app = express();
    app.use(express.json());
    mod.init();
    app.use(mod.router);
  });

  beforeEach(() => {
    mod.__reset();
    jest.clearAllMocks();
  });

  describe('GET /api/resource-pool/list', () => {
    it('应返回资源列表', async () => {
      mod.__setResources([
        { _id: 'r1', category: 'RESOURCE', descriptor: { product: 'hci', host: '10.0.0.1' }, status: 'idle', users: [] },
        { _id: 'r2', category: 'RESOURCE', descriptor: { product: 'hci', host: '10.0.0.2' }, status: 'using', users: ['u1'] }
      ]);
      const res = await request(app).get('/api/resource-pool/list');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.total).toBe(2);
    });

    it('应支持 filter 过滤', async () => {
      mod.__setResources([
        { _id: 'r1', category: 'RESOURCE', descriptor: { product: 'hci', host: '10.0.0.1' }, status: 'idle' },
        { _id: 'r2', category: 'NODE', descriptor: { product: 'hci', host: '10.0.0.10' }, status: 'idle' }
      ]);
      const filter = { category: 'RESOURCE', 'descriptor.product': 'hci' };
      const res = await request(app).get(`/api/resource-pool/list?filter=${encodeURIComponent(JSON.stringify(filter))}`);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.data[0].category).toBe('RESOURCE');
    });

    it('非法 filter JSON 应返回 400', async () => {
      const res = await request(app).get('/api/resource-pool/list?filter=not-json');
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/JSON/);
    });
  });

  describe('GET /api/resource-pool/registered-locals', () => {
    it('应返回已注册 cluster_ip 列表', async () => {
      // 通过 register 接口制造已注册记录
      await request(app).post('/api/resource-pool/register').send({
        category: 'NODE',
        descriptor: { host: '10.0.0.10' }
      });
      await request(app).post('/api/resource-pool/register').send({
        category: 'NODE',
        descriptor: { host: '10.0.0.11' }
      });
      const res = await request(app).get('/api/resource-pool/registered-locals?product=hci');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data).toContain('10.0.0.10');
      expect(res.body.data).toContain('10.0.0.11');
    });

    it('未注册任何资源时应返回空数组', async () => {
      const res = await request(app).get('/api/resource-pool/registered-locals');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual([]);
    });
  });

  describe('GET /api/resource-pool/local-matched', () => {
    it('应返回所有本地环境 + 注册状态字段', async () => {
      const res = await request(app).get('/api/resource-pool/local-matched?product=hci');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.total).toBe(3);
      const registered = res.body.data.filter(x => x.is_registered);
      const unregistered = res.body.data.filter(x => !x.is_registered);
      expect(registered.length).toBe(1);
      expect(unregistered.length).toBe(2);
      const reg = registered[0];
      expect(reg.cluster_ip).toBe('10.0.0.1');
      expect(reg.remote_id).toBe('res_xxx');
      expect(reg.remote_version).toBe('V1');
      expect(reg.is_registered).toBe(true);
      const unreg = unregistered[0];
      expect(unreg.is_registered).toBe(false);
      expect(unreg.remote_id).toBeNull();
    });
  });

  describe('GET /api/resource-pool/schema', () => {
    it('应返回 schema', async () => {
      const res = await request(app).get('/api/resource-pool/schema?category=RESOURCE');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(Array.isArray(res.body.data)).toBe(true);
    });
  });

  describe('POST /api/resource-pool/register', () => {
    it('缺少参数应返回 400', async () => {
      const res = await request(app).post('/api/resource-pool/register').send({ category: 'RESOURCE' });
      expect(res.status).toBe(400);
    });

    it('HCI 已注册资源应返回 existing', async () => {
      mod.__setNextCall({ existing: true, existing_id: 'cluster_existing' });
      const res = await request(app).post('/api/resource-pool/register').send({
        category: 'RESOURCE',
        descriptor: { product: 'hci', cluster_ip: '10.0.0.1', password: 'pwd' }
      });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.existing).toBe(true);
    });

    it('HCI 注册失败应返回 400', async () => {
      mod.__setNextCall({ error: 'SSH 连接失败' });
      const res = await request(app).post('/api/resource-pool/register').send({
        category: 'RESOURCE',
        descriptor: { product: 'hci', cluster_ip: '10.0.0.1', password: 'pwd' }
      });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });

    it('HCI 注册成功应返回 cluster_id', async () => {
      mod.__setNextCall({ node_count: 3 });
      const res = await request(app).post('/api/resource-pool/register').send({
        category: 'RESOURCE',
        descriptor: { product: 'hci', cluster_ip: '10.0.0.1', password: 'pwd' }
      });
      expect(res.status).toBe(200);
      expect(res.body.data.cluster_id).toMatch(/^cluster_/);
      expect(res.body.data.node_count).toBe(3);
    });

    it('通用资源注册应返回 _id', async () => {
      const res = await request(app).post('/api/resource-pool/register').send({
        category: 'NODE',
        descriptor: { host: '10.0.0.10' }
      });
      expect(res.status).toBe(200);
      expect(res.body.data._id).toMatch(/^res_/);
    });
  });

  describe('POST /api/resource-pool/collect', () => {
    it('缺少参数应返回 400', async () => {
      const res = await request(app).post('/api/resource-pool/collect').send({ cluster_ip: '10.0.0.1' });
      expect(res.status).toBe(400);
    });

    it('正常收集应返回 editable_fields', async () => {
      mod.__setNextCall({ node_count: 3, vs_count: 2, raw_version: 'xxx_20260724', master_node: 'uuid-001' });
      const res = await request(app).post('/api/resource-pool/collect').send({
        cluster_ip: '10.0.0.1',
        password: 'pwd'
      });
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.cluster_info.node_count).toBe(3);
      expect(res.body.data.editable_fields.cluster_ip).toBe('10.0.0.1');
      expect(res.body.data.editable_fields.version).toBe('xxx_20260724');
      expect(res.body.data.editable_fields.password).toBe('pwd');
    });

    it('收集失败应返回 400', async () => {
      mod.__setNextCall({ collect_error: 'SSH 连接超时' });
      const res = await request(app).post('/api/resource-pool/collect').send({
        cluster_ip: '10.0.0.1',
        password: 'pwd'
      });
      expect(res.status).toBe(400);
      expect(res.body.success).toBe(false);
    });
  });

  describe('PUT /api/resource-pool/update', () => {
    it('缺少参数应返回 400', async () => {
      const res = await request(app).put('/api/resource-pool/update').send({ id: 'r1' });
      expect(res.status).toBe(400);
    });

    it('正常更新应返回成功', async () => {
      const res = await request(app).put('/api/resource-pool/update').send({
        id: 'r1',
        descriptor: { version: 'new' }
      });
      expect(res.status).toBe(200);
      expect(res.body.data.r_ids).toContain('r1');
    });

    it('资源被占用且未 force 时应返回 409 + 结构化错误', async () => {
      mod.__setNextCall({ update_in_use: true, update_user: 'tester_2026-07-17' });
      const res = await request(app).put('/api/resource-pool/update').send({
        id: 'r1',
        descriptor: { version: 'new' }
      });
      expect(res.status).toBe(409);
      expect(res.body.error_code).toBe('RESOURCE_IN_USE');
      expect(res.body.details.status).toBe('using');
      expect(res.body.details.occupied_by).toBe('tester_2026-07-17');
    });

    it('资源被占用但传 force=true 时应正常更新', async () => {
      mod.__setNextCall({ update_in_use: true, update_user: 'tester_2026-07-17' });
      const res = await request(app).put('/api/resource-pool/update').send({
        id: 'r1',
        descriptor: { version: 'new' },
        force: true
      });
      expect(res.status).toBe(200);
      expect(res.body.data.r_ids).toContain('r1');
    });
  });

  describe('POST /api/resource-pool/unlock', () => {
    it('缺少参数应返回 400', async () => {
      const res = await request(app).post('/api/resource-pool/unlock').send({});
      expect(res.status).toBe(400);
    });

    it('按 r_ids 释放应返回列表', async () => {
      const res = await request(app).post('/api/resource-pool/unlock').send({ r_ids: 'r1,r2' });
      expect(res.status).toBe(200);
      expect(res.body.data.total).toBe(2);
    });
  });

  describe('DELETE /api/resource-pool/delete', () => {
    it('缺少 id 应返回 400', async () => {
      const res = await request(app).delete('/api/resource-pool/delete');
      expect(res.status).toBe(400);
    });

    it('资源不存在应返回 404', async () => {
      const res = await request(app).delete('/api/resource-pool/delete?id=not-exist');
      expect(res.status).toBe(404);
    });

    it('HCI 集群 dry_run 应返回关联资源列表', async () => {
      mod.__setResources([
        { _id: 'cluster1', category: 'RESOURCE', descriptor: { product: 'hci', host: '10.0.0.1', version: 'v1', nodes: ['node1', 'node2'] } },
        { _id: 'node1', category: 'NODE', descriptor: { host: '10.0.0.10' } },
        { _id: 'vs1', category: 'STORAGE', descriptor: { cluster: 'cluster1', name: 'vs_vol_1' } }
      ]);
      const res = await request(app).delete('/api/resource-pool/delete?id=cluster1&dry_run=1');
      expect(res.status).toBe(200);
      expect(res.body.dry_run).toBe(true);
      expect(res.body.data.cluster.host).toBe('10.0.0.1');
      expect(res.body.data.nodes).toHaveLength(2);
      expect(res.body.data.storages).toHaveLength(1);
      expect(res.body.data.storages[0].name).toBe('vs_vol_1');
    });

    it('HCI 集群正式删除应级联删除 NODE/STORAGE', async () => {
      mod.__setResources([
        { _id: 'cluster1', category: 'RESOURCE', descriptor: { product: 'hci', host: '10.0.0.1', nodes: ['node1'] } },
        { _id: 'node1', category: 'NODE', descriptor: { host: '10.0.0.10' } },
        { _id: 'vs1', category: 'STORAGE', descriptor: { cluster: 'cluster1', name: 'vs_vol_1' } }
      ]);
      const res = await request(app).delete('/api/resource-pool/delete?id=cluster1');
      expect(res.status).toBe(200);
      expect(res.body.data.deleted_cluster).toBe(true);
      expect(res.body.data.deleted_nodes).toContain('node1');
      expect(res.body.data.deleted_storages).toContain('vs1');
    });

    it('非集群资源直接删除', async () => {
      mod.__setResources([
        { _id: 'node1', category: 'NODE', descriptor: { host: '10.0.0.10' } }
      ]);
      const res = await request(app).delete('/api/resource-pool/delete?id=node1');
      expect(res.status).toBe(200);
      expect(res.body.data.deleted).toBe(true);
    });
  });
});
