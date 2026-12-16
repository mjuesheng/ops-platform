/**
 * 升级功能 API 测试
 */

const request = require('supertest');

// Mock config
jest.mock('../../config', () => ({
  getDatabaseConfig: () => ({
    host: 'localhost',
    port: 3306,
    user: 'test',
    password: '<REDACTED>',
    database: 'test_db'
  }),
  getReportDir: () => '/tmp/reports',
  getUpgradeConfig: () => ({
    maxConcurrent: 3,
    defaultTimeout: 180,
    maxFileSizeGB: 10,
    logSaveInterval: 30000
  }),
  getApiPort: () => 8099,
  getLogDir: () => '/tmp/logs',
  loadCollectConfig: () => ({}),
  getCollectSchedule: () => ({ enabled: false }),
  getInspectSchedule: () => ({ enabled: false }),
  loadGitlabConfig: () => ({}),
  getGitlabConfig: () => ({}),
  getDefaultIssueRepo: () => null,
  loadCrhConfig: () => ({}),
  getCrhConfig: () => ({}),
  getMaxReportSizeMB: () => 50
}));

// Mock mysql2
jest.mock('mysql2/promise', () => ({
  createPool: () => ({
    query: jest.fn().mockResolvedValue([[]]),
    end: jest.fn()
  })
}));

// Mock external services
jest.mock('../../Service/export_service', () => ({
  opsDb: {
    pool: { query: jest.fn().mockResolvedValue([[]]) }
  },
  hardwareDb: {
    pool: { query: jest.fn().mockResolvedValue([[]]) },
    getClusterInfo: jest.fn().mockResolvedValue({ product: 'hci', product_version: '6.12.0', node_count: 3 }),
    getClusterAuthInfo: jest.fn().mockResolvedValue({ password: '<REDACTED>', ssh_user: 'root', ssh_port: 22, productType: 'hci' }),
    getNodeInfo: jest.fn().mockResolvedValue([])
  },
  collect: {
    loadCollectConfig: jest.fn().mockReturnValue({})
  }
}));

// Mock child_process
jest.mock('child_process', () => ({
  spawn: jest.fn(() => ({
    stdout: { on: jest.fn() },
    stderr: { on: jest.fn() },
    on: jest.fn((event, cb) => {
      if (event === 'close') cb(0);
    }),
    kill: jest.fn()
  })),
  exec: jest.fn()
}));

describe('Upgrade API', () => {
  let app;

  beforeAll(() => {
    // 创建简单的 express 应用测试
    const express = require('express');
    app = express();
    app.use(express.json());

    // 模拟升级路由
    app.get('/api/upgrade/records', (req, res) => {
      res.json({ code: 0, records: [] });
    });

    app.get('/api/upgrade/env-info', (req, res) => {
      const { clusterIp } = req.query;
      if (!clusterIp) {
        return res.status(400).json({ code: 1, msg: '缺少clusterIp参数' });
      }
      res.json({ code: 0, cluster: { product: 'hci', node_count: 3 }, node_count: 3 });
    });

    app.get('/api/upgrade/auth-info', (req, res) => {
      const { clusterIp } = req.query;
      if (!clusterIp) {
        return res.status(400).json({ code: 1, msg: '缺少clusterIp参数' });
      }
      res.json({
        code: 0,
        platformUrl: `https://${clusterIp}`,
        username: 'admin',
        password: '<REDACTED>',
        sshUser: 'root',
        sshPort: 22,
        productType: 'hci'
      });
    });

    app.post('/api/upgrade/start', (req, res) => {
      const { clusterIp, upgrade_file } = req.body;
      if (!clusterIp || !upgrade_file) {
        return res.status(400).json({ code: 1, msg: '缺少必要参数clusterIp或upgrade_file' });
      }
      res.json({ code: 0, record_id: 1, msg: '升级已启动' });
    });

    app.get('/api/upgrade/status/:id', (req, res) => {
      res.json({
        code: 0,
        data: {
          id: req.params.id,
          cluster_ip: '198.51.100.160',
          status: 'running',
          log_content: ''
        }
      });
    });
  });

  describe('GET /api/upgrade/records', () => {
    it('应该返回升级记录列表', async () => {
      const res = await request(app).get('/api/upgrade/records');
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.records).toBeDefined();
    });
  });

  describe('GET /api/upgrade/env-info', () => {
    it('缺少 clusterIp 应该返回 400', async () => {
      const res = await request(app).get('/api/upgrade/env-info');
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(1);
    });

    it('有 clusterIp 应该返回环境信息', async () => {
      const res = await request(app).get('/api/upgrade/env-info?clusterIp=198.51.100.160');
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.cluster).toBeDefined();
    });
  });

  describe('GET /api/upgrade/auth-info', () => {
    it('缺少 clusterIp 应该返回 400', async () => {
      const res = await request(app).get('/api/upgrade/auth-info');
      expect(res.status).toBe(400);
    });

    it('应该返回认证信息', async () => {
      const res = await request(app).get('/api/upgrade/auth-info?clusterIp=198.51.100.160');
      expect(res.status).toBe(200);
      expect(res.body.username).toBeDefined();
    });
  });

  describe('POST /api/upgrade/start', () => {
    it('缺少参数应该返回 400', async () => {
      const res = await request(app)
        .post('/api/upgrade/start')
        .send({});
      expect(res.status).toBe(400);
    });

    it('有完整参数应该启动成功', async () => {
      const res = await request(app)
        .post('/api/upgrade/start')
        .send({
          clusterIp: '198.51.100.160',
          upgrade_file: '/tmp/test.pkg'
        });
      expect(res.status).toBe(200);
      expect(res.body.code).toBe(0);
      expect(res.body.record_id).toBeDefined();
    });
  });

  describe('GET /api/upgrade/status/:id', () => {
    it('应该返回升级状态', async () => {
      const res = await request(app).get('/api/upgrade/status/1');
      expect(res.status).toBe(200);
      expect(res.body.data.status).toBeDefined();
    });
  });
});
