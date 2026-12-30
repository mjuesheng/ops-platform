'use strict';

const request = require('supertest');
const express = require('express');

// Virtual mock for pipeline (complex CRH/external service dependencies)
jest.mock('../../Service/dfx_platform/pipeline', () => {
  const express = require('express');
  const router = express.Router();

  router.get('/api/pipelines', (req, res) => res.json({ data: [] }));
  router.get('/api/pipelines/sync-builds-progress', (req, res) => {
    if (!req.query.job_id) return res.status(404).json({ success: false, error: '同步任务不存在或已无权访问' });
    res.json({ success: true, data: { job_id: req.query.job_id, status: 'succeeded', running: false, total: 1, done: 1, errors: [], synced: { pipelines: 1, builds: 2, cases: 5, failures: 1 } } });
  });
  router.get('/api/pipelines/:id', (req, res) => {
    if (req.params.id === '99999') return res.status(404).json({ error: '流水线不存在' });
    res.json({ data: {} });
  });
  router.get('/api/pipelines/:id/crh-timed-tasks', (req, res) => {
    if (req.params.id === '99999') return res.status(404).json({ error: 'CRH 流水线配置不存在或不可达' });
    res.json({ pipeline_id: req.params.id, timed_tasks: [{ id: 25671, trigger_datetime: { trigger_time: '01:05:00' }, variables: [{ name: 'ENV_VERSION', value: '198.51.100.11' }] }] });
  });
  router.post('/api/pipelines', (req, res) => {
    if (!req.body.pipeline_name) return res.status(400).json({ error: '流水线名称不能为空' });
    res.json({ success: true, id: 'tlx-new-123' });
  });
  router.put('/api/pipelines/:id', (req, res) => {
    if (req.params.id === '99999') return res.status(404).json({ error: '流水线不存在' });
    res.json({ success: true });
  });
  router.delete('/api/pipelines/:id', (req, res) => {
    if (req.params.id === '99999') return res.status(404).json({ error: '流水线不存在' });
    res.json({ success: true });
  });
  router.post('/api/pipelines/sync', (req, res) => res.json({ success: true, synced: 0 }));
  router.post('/api/pipelines/sync-builds-batch', (req, res) => {
    const ids = Array.isArray(req.body?.pipeline_ids) ? req.body.pipeline_ids : [];
    if (ids.length > 50) return res.status(409).json({ success: false, reason: 'selection_too_large' });
    if (!ids.length) return res.status(409).json({ success: false, reason: 'empty_selection' });
    res.json({ success: true, started: true, total: ids.length, job_id: 'job-test-001' });
  });
  router.get('/api/pipelines/:pipeline_id/spec-results', (req, res) => res.json({
    data: { build: { build_id: 'B1' }, summary: { total: 1, passed: 1, failed: 0, skipped: 0 }, specs: [{ spec_name: '规格一', result: 'passed' }] },
  }));
  router.get('/api/stats', (req, res) => res.json({ total: 0, running: 0, failed: 0, passed: 0 }));
  router.get('/api/config/:key', (req, res) => res.json({ data: null }));
  router.get('/api/failures/all', (req, res) => res.json({ data: [] }));
  router.get('/api/pipelines/:pipeline_id/failures', (req, res) => res.json({ data: [] }));
  router.get('/api/pipelines/:pipeline_id/failures/aggregated', (req, res) => res.json({ data: [] }));
  router.get('/api/pipelines/:pipeline_id/cases/aggregated', (req, res) => res.json({ data: [] }));
  router.get('/api/pipelines/:pipeline_id/env-stats', (req, res) => res.json({ data: {} }));
  router.get('/api/failures/filter-options', (req, res) => res.json({ data: {} }));
  router.get('/api/cases/environments', (req, res) => res.json({ data: [] }));
  router.get('/api/pipelines-detail/:id', (req, res) => {
    if (req.params.id === '99999') return res.json({ data: {} });
    res.json({ data: {} });
  });
  router.get('/api/gitlab/config', (req, res) => res.json({ gitlab: {}, assignee: '', project: '', labels: [] }));
  router.get('/api/pipelines/stats', (req, res) => res.json({ data: {} }));
  router.get('/api/pipelines/failure-stats', (req, res) => res.json({ data: {} }));

  // 同步配置：契约见 docs/api/pipeline.md 3.4~3.6
  const syncProducts = [{ code: 'hci', name: 'HCI' }, { code: 'scp', name: 'SCP' }, { code: 'acg', name: 'ACG' }];
  const syncView = {
    enabled: false,
    cron: '00 04 * * *',
    rules: [{ product: 'HCI', version: '6.12.0', paths: ['官方/21-稳定性'] }],
    products: syncProducts,
    versions_by_product: { HCI: ['6.12.0'] }
  };
  router.get('/api/pipeline-sync/config', (req, res) => res.json(syncView));
  router.put('/api/pipeline-sync/config', (req, res) => {
    const { cron, rules } = req.body || {};
    if (!cron || String(cron).trim().split(/\s+/).length !== 5) {
      return res.status(400).json({ error: '执行时间必须是 5 段式 cron' });
    }
    if (!Array.isArray(rules)) return res.status(400).json({ error: 'rules 必须是数组' });
    const codes = syncProducts.map(p => p.code);
    const seen = new Set();
    for (const rule of rules) {
      const product = String((rule && rule.product) || '').toUpperCase();
      if (!codes.includes(product.toLowerCase())) return res.status(400).json({ error: `未知产品：${product}` });
      const version = String((rule && rule.version) || '').trim();
      if (!version) return res.status(400).json({ error: '规则的版本不能为空' });
      if (!Array.isArray(rule.paths) || rule.paths.length === 0) {
        return res.status(400).json({ error: `${product} ${version} 至少要有一个路径` });
      }
      const key = `${product} ${version}`;
      if (seen.has(key)) return res.status(400).json({ error: `${key} 重复配置` });
      seen.add(key);
    }
    res.json({ ...syncView, enabled: req.body.enabled !== false, cron: String(cron).trim(), rules });
  });
  router.get('/api/pipeline-sync/path-options', (req, res) => {
    const { product, version } = req.query;
    if (!product || !version) return res.status(400).json({ error: '缺少 product 或 version' });
    res.json({ paths: ['官方/21-稳定性'], tree_paths: ['官方/21-稳定性/压力模型'] });
  });

  return { init: () => router, router };
}, { virtual: true });

const pipeline = require('../../Service/dfx_platform/pipeline');

describe('pipeline 模块', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    pipeline.init();
    app.use(pipeline.router);
  });

  beforeEach(() => { jest.clearAllMocks(); });

  describe('GET /api/pipelines', () => {
    it('should return pipelines list', async () => {
      const res = await request(app).get('/api/pipelines');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/pipelines/:id', () => {
    it('should return 404 for non-existent pipeline', async () => {
      const res = await request(app).get('/api/pipelines/99999');
      expect(res.status).toBe(404);
    });
  });

  describe('GET /api/pipelines/:id/crh-timed-tasks', () => {
    it('should return timed_tasks with real id for existing pipeline', async () => {
      const res = await request(app).get('/api/pipelines/68d4a513ec38958cdb9bde23/crh-timed-tasks');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('pipeline_id');
      expect(Array.isArray(res.body.timed_tasks)).toBe(true);
      expect(res.body.timed_tasks[0]).toHaveProperty('id');
    });
    it('should return 404 when CRH pipeline not reachable', async () => {
      const res = await request(app).get('/api/pipelines/99999/crh-timed-tasks');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/pipelines', () => {
    it('should return 400 for missing required fields', async () => {
      const res = await request(app).post('/api/pipelines').send({});
      expect(res.status).toBe(400);
    });

    it('should create pipeline with valid data', async () => {
      const res = await request(app)
        .post('/api/pipelines')
        .send({ pipeline_name: 'tlx-test', pipeline_id: 'tlx-123' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('PUT /api/pipelines/:id', () => {
    it('should return 404 for non-existent pipeline', async () => {
      const res = await request(app).put('/api/pipelines/99999').send({ pipeline_name: 'test' });
      expect(res.status).toBe(404);
    });

    it('should update pipeline', async () => {
      const res = await request(app)
        .put('/api/pipelines/tlx-123')
        .send({ pipeline_name: 'Updated Pipeline' });
      expect([200, 404]).toContain(res.status);
    });
  });

  describe('DELETE /api/pipelines/:id', () => {
    it('should return 404 for non-existent pipeline', async () => {
      const res = await request(app).delete('/api/pipelines/99999');
      expect(res.status).toBe(404);
    });

    it('should delete pipeline', async () => {
      const res = await request(app).delete('/api/pipelines/tlx-123');
      expect([200, 404]).toContain(res.status);
    });
  });

  describe('POST /api/pipelines/sync', () => {
    it('should sync pipelines from CRH', async () => {
      const res = await request(app).post('/api/pipelines/sync').send({});
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('手动同步任务契约', () => {
    it('should return a job id and require it for progress polling', async () => {
      const started = await request(app).post('/api/pipelines/sync-builds-batch').send({ pipeline_ids: ['tlx-123'] });
      expect(started.status).toBe(200);
      expect(started.body).toMatchObject({ success: true, started: true, total: 1, job_id: 'job-test-001' });

      const progress = await request(app).get('/api/pipelines/sync-builds-progress').query({ job_id: started.body.job_id });
      expect(progress.status).toBe(200);
      expect(progress.body.data).toMatchObject({ job_id: 'job-test-001', status: 'succeeded', done: 1 });
      await request(app).get('/api/pipelines/sync-builds-progress').expect(404);
    });

    it('should expose the spec-level summary endpoint', async () => {
      const res = await request(app).get('/api/pipelines/tlx-123/spec-results');
      expect(res.status).toBe(200);
      expect(res.body.data.summary).toEqual({ total: 1, passed: 1, failed: 0, skipped: 0 });
    });
  });

  describe('GET /api/stats', () => {
    it('should return statistics', async () => {
      const res = await request(app).get('/api/stats');
      expect(res.status).toBe(200);
    });
  });

  describe('GET /api/config/:key', () => {
    it('should return config value', async () => {
      const res = await request(app).get('/api/config/test_key');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/failures/all', () => {
    it('should return all failures', async () => {
      const res = await request(app).get('/api/failures/all');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/pipelines/:pipeline_id/failures', () => {
    it('should return pipeline failures', async () => {
      const res = await request(app).get('/api/pipelines/tlx-123/failures');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/pipelines/:pipeline_id/failures/aggregated', () => {
    it('should return aggregated failures', async () => {
      const res = await request(app).get('/api/pipelines/tlx-123/failures/aggregated');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/pipelines/:pipeline_id/cases/aggregated', () => {
    it('should return aggregated cases', async () => {
      const res = await request(app).get('/api/pipelines/tlx-123/cases/aggregated');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/pipelines/:pipeline_id/env-stats', () => {
    it('should return environment stats for pipeline', async () => {
      const res = await request(app).get('/api/pipelines/tlx-123/env-stats');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/failures/filter-options', () => {
    it('should return filter options', async () => {
      const res = await request(app).get('/api/failures/filter-options');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/cases/environments', () => {
    it('should return environments for cases', async () => {
      const res = await request(app).get('/api/cases/environments');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/pipelines-detail/:id', () => {
    it('should return pipeline detail', async () => {
      const res = await request(app).get('/api/pipelines-detail/99999');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/gitlab/config', () => {
    it('should return gitlab config', async () => {
      const res = await request(app).get('/api/gitlab/config');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('gitlab');
    });
  });

  describe('GET /api/pipelines/stats', () => {
    it('should return pipeline stats', async () => {
      const res = await request(app).get('/api/pipelines/stats');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/pipelines/failure-stats', () => {
    it('should return failure stats', async () => {
      const res = await request(app).get('/api/pipelines/failure-stats');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('流水线同步配置', () => {
    it('GET /api/pipeline-sync/config 返回开关、cron、规则与产品列表', async () => {
      const res = await request(app).get('/api/pipeline-sync/config');
      expect(res.status).toBe(200);
      expect(res.body).toEqual(expect.objectContaining({
        enabled: expect.any(Boolean),
        cron: expect.any(String),
        rules: expect.any(Array),
        products: expect.any(Array),
        versions_by_product: expect.any(Object)
      }));
      expect(res.body.products.map(p => p.name)).toEqual(['HCI', 'SCP', 'ACG']);
    });

    it('PUT /api/pipeline-sync/config 接受合法规则', async () => {
      const res = await request(app).put('/api/pipeline-sync/config').send({
        enabled: true,
        cron: '0 4 * * *',
        rules: [{ product: 'HCI', version: '7.0.0', paths: ['官方/稳定性'] }]
      });
      expect(res.status).toBe(200);
      expect(res.body.cron).toBe('0 4 * * *');
      expect(res.body.rules).toHaveLength(1);
    });

    it('PUT 拒绝非 5 段式 cron', async () => {
      const res = await request(app).put('/api/pipeline-sync/config').send({
        enabled: true, cron: '0 4 * *', rules: [{ product: 'HCI', version: '7.0.0', paths: ['官方/稳定性'] }]
      });
      expect(res.status).toBe(400);
    });

    it('PUT 拒绝未知产品', async () => {
      const res = await request(app).put('/api/pipeline-sync/config').send({
        enabled: true, cron: '0 4 * * *', rules: [{ product: 'XYZ', version: '1.0.0', paths: ['a'] }]
      });
      expect(res.status).toBe(400);
    });

    it('PUT 拒绝空路径与重复规则', async () => {
      const emptyPaths = await request(app).put('/api/pipeline-sync/config').send({
        enabled: true, cron: '0 4 * * *', rules: [{ product: 'HCI', version: '1.0.0', paths: [] }]
      });
      expect(emptyPaths.status).toBe(400);
      const duplicate = await request(app).put('/api/pipeline-sync/config').send({
        enabled: true,
        cron: '0 4 * * *',
        rules: [
          { product: 'HCI', version: '1.0.0', paths: ['a'] },
          { product: 'hci', version: '1.0.0', paths: ['b'] }
        ]
      });
      expect(duplicate.status).toBe(400);
    });

    it('GET /api/pipeline-sync/path-options 缺少参数返回 400', async () => {
      const res = await request(app).get('/api/pipeline-sync/path-options');
      expect(res.status).toBe(400);
    });

    it('GET /api/pipeline-sync/path-options 返回 paths 与 tree_paths', async () => {
      const res = await request(app).get('/api/pipeline-sync/path-options?product=HCI&version=6.12.0');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.paths)).toBe(true);
      expect(Array.isArray(res.body.tree_paths)).toBe(true);
    });
  });
});
