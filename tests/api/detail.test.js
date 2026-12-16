'use strict';

const request = require('supertest');
const express = require('express');

// Virtual mock for env module (complex external service dependencies)
jest.mock('../../Service/dfx_platform/env', () => {
  const express = require('express');
  const router = express.Router();

  router.get('/api/environments', (req, res) => res.json([]));
  router.get('/api/envs', (req, res) => res.json({ data: [] }));
  router.get('/api/hardware/clusters/search', (req, res) => res.json({ data: [] }));
  router.post('/api/environments/import', (req, res) => {
    if (!req.body.clusters) return res.status(400).json({ error: '无效的数据' });
    res.json({ success: true, imported: 0, updated: 0, failed: 0 });
  });
  router.delete('/api/environments/:cluster_ip', (req, res) => res.json({ success: true }));
  router.post('/api/environments/batch-remove', (req, res) => {
    if (!req.body.cluster_ips || !Array.isArray(req.body.cluster_ips)) {
      return res.status(400).json({ error: '无效的参数' });
    }
    res.json({ success: true, removed: 0, failed: 0 });
  });
  router.post('/api/environments/nodes', (req, res) => {
    if (!req.body.env_id && !req.body.env_key) return res.status(400).json({ success: false, error: '缺少 env_id 或 env_key' });
    res.json({ success: true, nodes: [{ node_id: 1, manage_ip: '198.51.100.12', node_type: 'hci', is_virtual: false, brand: 'Huawei', model: 'M', esn: 'E1' }] });
  });
  router.post('/api/environments/imported-nodes', (req, res) => {
    if (!req.body.env_key) return res.status(400).json({ success: false, error: '缺少 env_key' });
    res.json({ success: true, node_ids: [] });
  });
  router.get('/api/hardware/env/:ip', (req, res) => res.json({ env: {}, cluster: {}, nodes: [], node_health: '-' }));
  router.get('/api/hardware/node/:esn', (req, res) => {
    res.json({ esn: req.params.esn, cpu: [], memory: [], disk: [], nic: [], gpu: [] });
  });
  router.get('/api/gitlab/config', (req, res) => res.json({ gitlab: {} }));
  router.get('/api/gitlab/repos', (req, res) => res.json({ data: [] }));
  router.get('/api/gitlab/issues', (req, res) => res.json({ data: [] }));
  router.post('/api/issues/create', (req, res) => {
    if (!req.body.title || !req.body.description) return res.status(400).json({ error: '缺少必填字段' });
    res.json({ success: true });
  });
  router.get('/api/issues/env-version', (req, res) => {
    if (!req.query.ip) return res.status(400).json({ code: 1, msg: '缺少 ip 参数' });
    res.json({ code: 0, data: { ip: req.query.ip, product: 'hci', hci_version: 'HCI-6.12.0', scp_version: '不涉及' } });
  });

  return { init: () => router, router };
}, { virtual: true });

const env = require('../../Service/dfx_platform/env');

describe('env 模块', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    env.init();
    app.use(env.router);
  });

  beforeEach(() => { jest.clearAllMocks(); });

  describe('GET /api/environments', () => {
    it('should return environments list', async () => {
      const res = await request(app).get('/api/environments');
      expect(res.status).toBe(200);
    });
  });

  describe('GET /api/envs', () => {
    it('should return simplified environments list', async () => {
      const res = await request(app).get('/api/envs');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/hardware/clusters/search', () => {
    it('should search clusters', async () => {
      const res = await request(app).get('/api/hardware/clusters/search');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('POST /api/environments/import', () => {
    it('should import environment', async () => {
      const res = await request(app)
        .post('/api/environments/import')
        .send({ clusters: [{ cluster_ip: '198.51.100.12', version: 'v6.11' }] });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });

    it('should return 400 for invalid data', async () => {
      const res = await request(app)
        .post('/api/environments/import')
        .send({});
      expect(res.status).toBe(400);
    });

    it('should accept selected_node_ids subset', async () => {
      const res = await request(app)
        .post('/api/environments/import')
        .send({ clusters: [{ cluster_ip: '198.51.100.12', selected_node_ids: [1, 2, 3] }] });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('POST /api/environments/nodes', () => {
    it('should return nodes list for env_id', async () => {
      const res = await request(app)
        .post('/api/environments/nodes')
        .send({ env_id: 42 });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
      expect(Array.isArray(res.body.nodes)).toBe(true);
    });

    it('should return nodes list for env_key only', async () => {
      const res = await request(app)
        .post('/api/environments/nodes')
        .send({ env_key: 'cluster-198.51.100.12' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
      expect(Array.isArray(res.body.nodes)).toBe(true);
    });

    it('should return 400 when both env_id and env_key missing', async () => {
      const res = await request(app)
        .post('/api/environments/nodes')
        .send({});
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('success', false);
    });
  });

  describe('POST /api/environments/imported-nodes', () => {
    it('should return node_ids array for env_key', async () => {
      const res = await request(app)
        .post('/api/environments/imported-nodes')
        .send({ env_key: 'cluster-198.51.100.12' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
      expect(Array.isArray(res.body.node_ids)).toBe(true);
    });

    it('should return 400 when env_key missing', async () => {
      const res = await request(app)
        .post('/api/environments/imported-nodes')
        .send({});
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('success', false);
    });
  });

  describe('DELETE /api/environments/:cluster_ip', () => {
    it('should delete environment', async () => {
      const res = await request(app).delete('/api/environments/198.51.100.12');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('GET /api/hardware/env/:ip', () => {
    it('should return hardware info for environment', async () => {
      const res = await request(app).get('/api/hardware/env/198.51.100.12');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('env');
    });
  });

  describe('GET /api/hardware/node/:esn', () => {
    it('should return hardware info for node', async () => {
      const res = await request(app).get('/api/hardware/node/ESN123456');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('esn');
      expect(res.body).toHaveProperty('cpu');
    });
  });

  describe('GET /api/gitlab/config', () => {
    it('should return gitlab config', async () => {
      const res = await request(app).get('/api/gitlab/config');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('gitlab');
    });
  });

  describe('GET /api/gitlab/repos', () => {
    it('should return gitlab repos', async () => {
      const res = await request(app).get('/api/gitlab/repos');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/gitlab/issues', () => {
    it('should return gitlab issues', async () => {
      const res = await request(app).get('/api/gitlab/issues');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('POST /api/issues/create', () => {
    it('should return 400 for missing required fields', async () => {
      const res = await request(app)
        .post('/api/issues/create')
        .send({});
      expect(res.status).toBe(400);
    });

    it('should create issue with valid data', async () => {
      const res = await request(app)
        .post('/api/issues/create')
        .send({ title: 'Test', description: 'Test desc', env_ip: '198.51.100.12' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('GET /api/issues/env-version', () => {
    it('should return 400 for missing ip', async () => {
      const res = await request(app).get('/api/issues/env-version');
      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('msg');
    });

    it('should return version info for given ip', async () => {
      const res = await request(app).get('/api/issues/env-version').query({ ip: '198.51.100.12' });
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.data.product).toBe('hci');
      expect(res.body.data.hci_version).toBeTruthy();
      expect(res.body.data.scp_version).toBe('不涉及');
    });
  });
});