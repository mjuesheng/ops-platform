'use strict';

const request = require('supertest');
const express = require('express');

jest.mock('../../Service/export_service', () => ({
  opsDb: {
    pool: null,
    initDatabase: jest.fn().mockResolvedValue()
  }
}));

jest.mock('../../config', () => ({
  getApiPort: () => 8099,
  getLocalIp: () => '127.0.0.1',
  setDebugMode: jest.fn(),
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' })
}));

const dashboard = require('../../Service/dfx_platform/dashboard');

describe('dashboard 模块', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());

    const mockPool = {
      query: jest.fn((sql) => {
        if (sql.includes('COUNT(*)') || sql.includes('SUM(')) {
          return Promise.resolve([[{ total: 5, running: 2, completed: 3 }], []]);
        }
        return Promise.resolve([[], []]);
      }),
      execute: jest.fn()
    };
    const mockExternalService = {
      opsDb: {
        getDashboardSummary: jest.fn().mockResolvedValue({}),
        getEnvironments: jest.fn().mockResolvedValue([])
      }
    };

    dashboard.init(mockPool, mockExternalService);
    app.use(dashboard.router);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('GET /api/dashboard/summary', () => {
    it('should return dashboard summary', async () => {
      const res = await request(app).get('/api/dashboard/summary');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('suite');
      expect(res.body).toHaveProperty('env');
      expect(res.body).toHaveProperty('issue');
    });
  });

  describe('GET /api/dashboard/overview', () => {
    it('should return dashboard overview', async () => {
      const res = await request(app).get('/api/dashboard/overview');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('totalEnvs');
      expect(res.body).toHaveProperty('idleEnvs');
    });
  });

  describe('GET /api/issues', () => {
    it('should return issues list', async () => {
      const res = await request(app).get('/api/issues');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/dashboard/recent-tasks', () => {
    it('should return recent tasks', async () => {
      const res = await request(app).get('/api/dashboard/recent-tasks');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/dashboard/env-trend', () => {
    it('should return environment trend', async () => {
      const res = await request(app).get('/api/dashboard/env-trend');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/dashboard/executors', () => {
    it('should return executors', async () => {
      const res = await request(app).get('/api/dashboard/executors');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/dashboard/compare', () => {
    it('should return compare data', async () => {
      const res = await request(app).get('/api/dashboard/compare');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/dashboard/recent-activities', () => {
    it('should return recent activities', async () => {
      const res = await request(app).get('/api/dashboard/recent-activities');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/dashboard/env-status', () => {
    it('should return environment status', async () => {
      const res = await request(app).get('/api/dashboard/env-status');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('stats');
      expect(res.body).toHaveProperty('notInspectedEnvs');
    });
  });

  describe('GET /api/dashboard/issue-stats', () => {
    it('should return issue statistics', async () => {
      const res = await request(app).get('/api/dashboard/issue-stats');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('recent');
      expect(res.body).toHaveProperty('total');
    });
  });
});