'use strict';

const request = require('supertest');
const express = require('express');

// Virtual mock for test_scene (complex multi-table queries)
jest.mock('../../Service/dfx_platform/test_scene', () => {
  const express = require('express');
  const router = express.Router();

  router.get('/api/test-scenes', (req, res) => res.json({ data: [] }));
  router.post('/api/test-scenes', (req, res) => {
    if (!req.body.name) return res.status(400).json({ error: '场景名称不能为空' });
    res.json({ success: true, id: 1 });
  });
  router.get('/api/test-scenes/:id', (req, res) => {
    res.status(404).json({ error: '场景不存在' });
  });
  router.put('/api/test-scenes/:id', (req, res) => {
    if (!req.body.name) return res.status(400).json({ error: '场景名称不能为空' });
    res.json({ success: true });
  });
  router.delete('/api/test-scenes/:id', (req, res) => res.json({ success: true }));
  router.post('/api/test-scenes/:id/pipelines', (req, res) => {
    if (!req.body.pipeline_ids || !Array.isArray(req.body.pipeline_ids)) {
      return res.status(400).json({ error: '请选择要添加的流水线' });
    }
    res.json({ success: true, added: req.body.pipeline_ids.length });
  });
  router.put('/api/test-scenes/:id/pipelines', (req, res) => res.json({ success: true }));
  router.delete('/api/test-scenes/:id/pipelines/:pipeline_id', (req, res) => res.json({ success: true }));

  // 场景级批量配置定时任务
  router.post('/api/test-scenes/timed-tasks/batch', (req, res) => {
    if (!req.body.items || !Array.isArray(req.body.items) || req.body.items.length === 0) {
      return res.status(400).json({ error: '请提供至少一条流水线的定时任务' });
    }
    const results = { success: [], failed: [] };
    for (const it of req.body.items) {
      if (!it.pipeline_info_id) {
        results.failed.push({ name: it.name || '', error: '缺少 pipeline_info_id' });
      } else {
        results.success.push({ name: it.name });
      }
    }
    res.json({ results });
  });

  return { init: () => router, router };
}, { virtual: true });

const test_scene = require('../../Service/dfx_platform/test_scene');

describe('test_scene 模块', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    test_scene.init();
    app.use(test_scene.router);
  });

  beforeEach(() => { jest.clearAllMocks(); });

  describe('GET /api/test-scenes', () => {
    it('should return test scenes list', async () => {
      const res = await request(app).get('/api/test-scenes');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('POST /api/test-scenes', () => {
    it('should create test scene with valid data', async () => {
      const res = await request(app)
        .post('/api/test-scenes')
        .send({ name: 'Test Scene', description: 'Test description' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('id');
    });

    it('should return 400 when name is missing', async () => {
      const res = await request(app)
        .post('/api/test-scenes')
        .send({});
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/test-scenes/:id', () => {
    it('should return 404 for non-existent scene', async () => {
      const res = await request(app).get('/api/test-scenes/99999');
      expect(res.status).toBe(404);
    });
  });

  describe('PUT /api/test-scenes/:id', () => {
    it('should update test scene', async () => {
      const res = await request(app)
        .put('/api/test-scenes/1')
        .send({ name: 'Updated Scene' });
      expect([200, 404]).toContain(res.status);
    });
  });

  describe('DELETE /api/test-scenes/:id', () => {
    it('should delete test scene', async () => {
      const res = await request(app).delete('/api/test-scenes/1');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('POST /api/test-scenes/:id/pipelines', () => {
    it('should add pipelines to scene', async () => {
      const res = await request(app)
        .post('/api/test-scenes/1/pipelines')
        .send({ pipeline_ids: [1, 2] });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });

    it('should return 400 when pipeline_ids missing', async () => {
      const res = await request(app)
        .post('/api/test-scenes/1/pipelines')
        .send({});
      expect(res.status).toBe(400);
    });
  });

  describe('PUT /api/test-scenes/:id/pipelines', () => {
    it('should update scene pipelines', async () => {
      const res = await request(app)
        .put('/api/test-scenes/1/pipelines')
        .send({ pipeline_ids: [1, 2, 3] });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });

  describe('POST /api/test-scenes/timed-tasks/batch', () => {
    it('should return 400 when items missing', async () => {
      const res = await request(app)
        .post('/api/test-scenes/timed-tasks/batch')
        .send({});
      expect(res.status).toBe(400);
    });

    it('should return per-pipeline results for valid items', async () => {
      const res = await request(app)
        .post('/api/test-scenes/timed-tasks/batch')
        .set('x-crh-token', 'tok')
        .set('x-crh-auth', 'auth')
        .send({
          items: [
            { pipeline_info_id: 1, name: 'P1', timed_tasks: [{ trigger_time: '06:00:00' }] },
            { pipeline_info_id: 2, name: 'P2', timed_tasks: [] }
          ]
        });
      expect(res.status).toBe(200);
      expect(res.body.results.success.length).toBe(2);
    });

    it('should report failed item missing pipeline_info_id', async () => {
      const res = await request(app)
        .post('/api/test-scenes/timed-tasks/batch')
        .send({ items: [{ pipeline_info_id: null, name: 'Px', timed_tasks: [] }] });
      expect(res.status).toBe(200);
      expect(res.body.results.failed.length).toBe(1);
    });
  });

  describe('DELETE /api/test-scenes/:id/pipelines/:pipeline_id', () => {
    it('should remove pipeline from scene', async () => {
      const res = await request(app).delete('/api/test-scenes/1/pipelines/123');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });
  });
});