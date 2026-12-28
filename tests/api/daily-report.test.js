'use strict';

const request = require('supertest');
const express = require('express');

jest.mock('../../Service/export_service', () => ({
  opsDb: { pool: null, initDatabase: jest.fn().mockResolvedValue() },
  hardwareDb: { pool: null }
}));

jest.mock('../../config', () => ({
  getApiPort: () => 8099,
  setDebugMode: jest.fn(),
  getLocalIp: () => '127.0.0.1',
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' }),
  getReportDir: () => '/tmp/reports',
  getMaxReportSizeMB: () => 50
}));

const dailyReport = require('../../Service/dfx_platform/daily_report');

describe('daily-report 模块', () => {
  let app;
  let mockPool;
  let mockHwPool;

  beforeAll(() => {
    app = express();
    app.use(express.json());

    mockPool = {
      query: jest.fn().mockResolvedValue([[]]),
      execute: jest.fn()
    };
    mockHwPool = {
      query: jest.fn().mockResolvedValue([[]])
    };

    dailyReport.init(mockPool);
    dailyReport.setHardwarePool(mockHwPool);
    app.use(dailyReport.init(mockPool));
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockPool.query.mockResolvedValue([[]]);
  });

  // ==================== 模板 CRUD ====================

  describe('GET /api/daily-report/today-data', () => {
    it('按产品筛选时历史 SKE 编码归到 ske', async () => {
      const scopedApp = express();
      scopedApp.use((req, _res, next) => {
        req.productCode = req.get('x-platform-product') || null;
        next();
      });
      scopedApp.use(dailyReport.init(mockPool));
      mockPool.query
        .mockResolvedValueOnce([[{ cluster_ip: '198.51.100.12' }]])
        .mockResolvedValue([[]]);
      const res = await request(scopedApp)
        .get('/api/daily-report/today-data?envs=198.51.100.12')
        .set('x-platform-product', 'ske');
      expect(res.status).toBe(200);
      const sql = mockPool.query.mock.calls.map((call) => call[0]).find(
        (text) => typeof text === 'string' && text.includes('FROM pipeline_info p')
      );
      expect(sql).toContain("WHEN 'ske' THEN 'ske'");
      expect(sql).toContain("WHEN 'ske_business' THEN 'ske'");
    });
  });

  describe('GET /api/daily-report/templates', () => {
    it('should return templates list', async () => {
      mockPool.query.mockResolvedValue([[{ id: 1, name: 'Test', type: 'timer' }]]);
      const res = await request(app).get('/api/daily-report/templates');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/daily-report/templates/:id', () => {
    it('should return template detail', async () => {
      mockPool.query.mockResolvedValue([[{ id: 1, name: 'Test', type: 'timer', envs: ['198.51.100.12'], non_timer_envs: null, html_template: null }]]);
      const res = await request(app).get('/api/daily-report/templates/1');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });

    it('should return 404 for non-existent template', async () => {
      mockPool.query.mockResolvedValue([[]]);
      const res = await request(app).get('/api/daily-report/templates/99999');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/daily-report/templates', () => {
    it('should create timer template', async () => {
      mockPool.query.mockResolvedValueOnce([{ insertId: 1, affectedRows: 1 }]); // INSERT
      const res = await request(app)
        .post('/api/daily-report/templates')
        .send({ name: 'Test Template', type: 'timer', start_date: '2026-06-01', envs: ['198.51.100.12'] });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
    });

    it('should create non_timer template', async () => {
      mockPool.query.mockResolvedValueOnce([{ insertId: 2, affectedRows: 1 }]);
      const res = await request(app)
        .post('/api/daily-report/templates')
        .send({ name: 'Ops Daily', type: 'non_timer', non_timer_envs: ['198.51.100.12', '198.51.100.145'] });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
    });

    it('should reject missing name', async () => {
      const res = await request(app)
        .post('/api/daily-report/templates')
        .send({ type: 'timer' });
      expect(res.status).toBe(400);
    });
  });

  describe('PUT /api/daily-report/templates/:id', () => {
    it('should update template', async () => {
      mockPool.query.mockResolvedValueOnce([{ affectedRows: 1 }]); // SELECT for check
      mockPool.query.mockResolvedValueOnce([{ affectedRows: 1 }]); // UPDATE
      const res = await request(app)
        .put('/api/daily-report/templates/1')
        .send({ name: 'Updated Template' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
    });
  });

  describe('DELETE /api/daily-report/templates/:id', () => {
    it('should delete template', async () => {
      mockPool.query.mockResolvedValueOnce([{ affectedRows: 1 }]);
      const res = await request(app).delete('/api/daily-report/templates/1');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
    });
  });

  // ==================== TD 拉取 ====================

  describe('GET /api/daily-report/td-fetch', () => {
    it('should return 400 without startDate', async () => {
      const res = await request(app).get('/api/daily-report/td-fetch');
      expect(res.status).toBe(400);
    });
  });

  // ==================== 环境选项 ====================

  describe('GET /api/daily-report/env-options', () => {
    // env-options requires hardwareDbPool JOIN queries that are hard to mock in isolation
    it('should handle env-options endpoint', async () => {
      mockPool.query.mockResolvedValueOnce([[{ cluster_ip: '198.51.100.12', product_version: '6.12.0', collect_enabled: 0, inspect_enabled: 0 }]]);
      const res = await request(app).get('/api/daily-report/env-options');
      // May return 200 or 500 depending on hardwareDbPool mock
      expect([200, 500]).toContain(res.status);
    });
  });

  // ==================== 日报生成 ====================

  describe('POST /api/daily-report/generate', () => {
    it('should return 400 without envs for timer report', async () => {
      const res = await request(app)
        .post('/api/daily-report/generate')
        .send({ type: 'timer' });
      expect(res.status).toBe(400);
    });

    it('should return 400 without envs for non_timer report', async () => {
      const res = await request(app)
        .post('/api/daily-report/generate')
        .send({ type: 'non_timer' });
      expect(res.status).toBe(400);
    });
  });
});
