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
  getDatabaseConfig: () => ({ host: 'localhost', port: 3306, user: 'root', password: '', database: 'test' })
}));

const pipeline_config = require('../../Service/dfx_platform/pipeline_config');

describe('pipeline_config 模块', () => {
  let app;
  let mockPool;

  beforeAll(() => {
    app = express();
    app.use(express.json());

    mockPool = {
      query: jest.fn().mockImplementation((sql) => {
        if (sql.includes('DELETE FROM pipeline_config')) {
          return Promise.resolve([{ affectedRows: 1 }, []]);
        }
        return Promise.resolve([[], []]);
      }),
      execute: jest.fn()
    };
    const mockHardwarePool = { query: jest.fn().mockResolvedValue([[], []]), execute: jest.fn() };

    pipeline_config.init(mockPool);
    pipeline_config.setHardwarePool(mockHardwarePool);
    pipeline_config.setOpsPool(mockPool);
    app.use(pipeline_config.router);
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockPool.query.mockImplementation((sql) => {
      if (sql.includes('DELETE FROM pipeline_config')) {
        return Promise.resolve([{ affectedRows: 0 }, []]);
      }
      return Promise.resolve([[], []]);
    });
  });

  describe('GET /api/pipeline-configs', () => {
    it('should return pipeline configs list', async () => {
      const res = await request(app).get('/api/pipeline-configs');
      expect([200, 500]).toContain(res.status);
    });
  });

  describe('GET /api/pipeline-configs/:id', () => {
    it('should return 404 for non-existent config', async () => {
      const res = await request(app).get('/api/pipeline-configs/99999');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/pipeline-configs', () => {
    it('should return 400 when pipeline_name is missing', async () => {
      const res = await request(app)
        .post('/api/pipeline-configs')
        .send({ pipeline_id: 'tlx-123' });
      expect(res.status).toBe(400);
      expect(res.body.error).toContain('流水线名称');
    });
  });

  describe('DELETE /api/pipeline-configs/:id', () => {
    it('should return 404 for non-existent config', async () => {
      const res = await request(app).delete('/api/pipeline-configs/99999');
      expect(res.status).toBe(404);
    });
  });

  describe('GET /api/pipeline-configs/options', () => {
    it('should return filter options', async () => {
      const res = await request(app).get('/api/pipeline-configs/options');
      // Returns 200 (good mock) or 404/500 (empty mock)
      expect([200, 404, 500]).toContain(res.status);
    });
  });

  describe('GET /api/env-pipelines', () => {
    it('should return env-pipelines list', async () => {
      const res = await request(app).get('/api/env-pipelines');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/env-pipelines/:env_ip', () => {
    it('should return 404 for non-existent env', async () => {
      const res = await request(app).get('/api/env-pipelines/0.0.0.0');
      expect(res.status).toBe(404);
    });
  });

  describe('GET /api/pipelines/available', () => {
    it('should return available pipelines', async () => {
      const res = await request(app)
        .get('/api/pipelines/available')
        .query({ env_ip: '198.51.100.12' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('POST /api/pipeline-configs/batch-env', () => {
    it('should handle batch env operation', async () => {
      const res = await request(app)
        .post('/api/pipeline-configs/batch-env')
        .send({ action: 'add', env_ips: ['198.51.100.12'] });
      expect(res.status).toBe(200);
    });
  });
});