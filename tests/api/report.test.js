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
  getMaxReportSizeMB: () => 50,
  loadReportConfig: () => ({ report_dir: '/tmp/reports', max_file_size_mb: 5, retention_days: 30 })
}));

const report = require('../../Service/dfx_platform/report');

describe('report 模块', () => {
  let app;
  let mockPool;

  beforeAll(() => {
    app = express();
    app.use(express.json());

    mockPool = {
      query: jest.fn().mockImplementation((sql) => {
        if (sql.includes('INSERT INTO report_info')) {
          return Promise.resolve([{ insertId: 1, affectedRows: 1 }, []]);
        }
        if (sql.includes('COUNT(*)')) {
          return Promise.resolve([[{ total: 0 }], []]);
        }
        return Promise.resolve([[], []]);
      }),
      execute: jest.fn()
    };
    report.init(mockPool);
    app.use(report.router);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockPool.query.mockImplementation((sql) => {
      if (sql.includes('INSERT INTO report_info')) {
        return Promise.resolve([{ insertId: 1, affectedRows: 1 }, []]);
      }
      if (sql.includes('COUNT(*)')) {
        return Promise.resolve([[{ total: 0 }], []]);
      }
      return Promise.resolve([[], []]);
    });
  });

  describe('GET /api/reports', () => {
    it('should return reports list', async () => {
      const res = await request(app).get('/api/reports');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/reports/:id', () => {
    it('should return 404 for non-existent report', async () => {
      const res = await request(app).get('/api/reports/99999');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/reports', () => {
    it('should create report with valid data', async () => {
      const res = await request(app)
        .post('/api/reports')
        .send({ title: 'Test Report', content: 'Report content' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('id');
    });
  });

  describe('DELETE /api/reports/:id', () => {
    it('should return 404 for non-existent report', async () => {
      const res = await request(app).delete('/api/reports/99999');
      expect(res.status).toBe(404);
    });
  });
});