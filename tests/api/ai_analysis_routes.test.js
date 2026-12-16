// AI 分析路由单元测试
// 用 supertest + mock ai_failure_analysis 模块，验证路由参数校验和响应结构

const request = require('supertest');
const express = require('express');

// Mock ai_failure_analysis 模块（在 require ops.js 之前）
// 变量名必须以 mock 开头（jest.mock 工厂不允许引用外部变量除非前缀 mock）
const mockAiFailureAnalysis = {
  init: jest.fn(),
  analyzeInspectionFailures: jest.fn(),
  getFailuresByPipelineAndTime: jest.fn(),
  groupBySignature: jest.fn(),
  analyzeSignatureGroup: jest.fn(),
  getRunningStatus: jest.fn()
};
jest.mock('../../Service/utils/ai_failure_analysis', () => mockAiFailureAnalysis);

// Mock pipeline 模块（ops.js 依赖）
jest.mock('../../Service/dfx_platform/pipeline', () => {
  const express = require('express');
  return {
    init: jest.fn(),
    router: express.Router(),
    syncPipelines: jest.fn(),
    syncBuilds: jest.fn(),
    runPipelineSync: jest.fn(),
    normalizeFailureReason: jest.fn(r => r || '')
  };
});

// Mock 经验库
jest.mock('../../Service/dfx_platform/experience', () => {
  const express = require('express');
  return { init: jest.fn(), router: express.Router() };
});

// Mock 其他外部依赖
jest.mock('../../Service/export_service', () => ({
  opsDb: { initDatabase: jest.fn().mockResolvedValue() },
  hardwareDb: { pool: null, getClusterAuthInfo: jest.fn(), getClusterNodeIps: jest.fn(), getClusterInfo: jest.fn() }
}), { virtual: true });

jest.mock('../../Service/api_server/modules/resource_leak', () => ({ init: jest.fn() }));
jest.mock('../../Service/export_service/run_inspection', () => ({
  executeInspection: jest.fn(),
  updateInspectionResult: jest.fn()
}));
jest.mock('../../Service/dfx_platform/upgrade', () => ({ init: jest.fn() }));
jest.mock('../../Service/dfx_platform/env', () => ({ init: jest.fn() }));

// 现在加载 ops.js
const ops = require('../../Service/dfx_platform/ops');

// 构造测试 app
const app = express();
app.use(express.json());
const opsRouter = ops.init({}, {}, {});
app.use(opsRouter);  // ops.js 路由自带 /api/ops 前缀，不需要外层再挂

describe('POST /api/ops/inspections/:id/analyze-failures', () => {
  beforeEach(() => {
    mockAiFailureAnalysis.analyzeInspectionFailures.mockReset();
  });

  test('无效 ID 返回 400', async () => {
    const r = await request(app).post('/api/ops/inspections/abc/analyze-failures').send({});
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/巡检 ID/);
  });

  test('ID = 0 返回 400', async () => {
    const r = await request(app).post('/api/ops/inspections/0/analyze-failures').send({});
    expect(r.status).toBe(400);
  });

  test('合法 ID 调用 analyzeInspectionFailures', async () => {
    mockAiFailureAnalysis.analyzeInspectionFailures.mockResolvedValue({
      total: 5, analyzed: 3, skipped: 1, failed: 1
    });
    const r = await request(app).post('/api/ops/inspections/1764/analyze-failures').send({});
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(5);
    expect(mockAiFailureAnalysis.analyzeInspectionFailures).toHaveBeenCalledWith(1764, { force: false });
  });

  test('force=true 透传', async () => {
    mockAiFailureAnalysis.analyzeInspectionFailures.mockResolvedValue({ total: 0, analyzed: 0, skipped: 0, failed: 0 });
    await request(app).post('/api/ops/inspections/1764/analyze-failures').send({ force: true });
    expect(mockAiFailureAnalysis.analyzeInspectionFailures).toHaveBeenCalledWith(1764, { force: true });
  });

  test('analyzeInspectionFailures 返回 error 时路由返回 400', async () => {
    mockAiFailureAnalysis.analyzeInspectionFailures.mockResolvedValue({ error: '巡检不存在' });
    const r = await request(app).post('/api/ops/inspections/9999/analyze-failures').send({});
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('巡检不存在');
  });

  test('analyzeInspectionFailures 抛错时路由返回 500', async () => {
    mockAiFailureAnalysis.analyzeInspectionFailures.mockRejectedValue(new Error('db down'));
    const r = await request(app).post('/api/ops/inspections/1764/analyze-failures').send({});
    expect(r.status).toBe(500);
    expect(r.body.error).toMatch(/db down/);
  });
});

describe('GET /api/ops/inspections/:id/analyze-status', () => {
  beforeEach(() => {
    mockAiFailureAnalysis.getRunningStatus = jest.fn();
  });

  test('无效 ID 返回 400', async () => {
    const r = await request(app).get('/api/ops/inspections/abc/analyze-status');
    expect(r.status).toBe(400);
  });

  test('未运行时返回 running=false', async () => {
    mockAiFailureAnalysis.getRunningStatus.mockReturnValue(null);
    const r = await request(app).get('/api/ops/inspections/1764/analyze-status');
    expect(r.status).toBe(200);
    expect(r.body.running).toBe(false);
    expect(r.body.progress).toBeNull();
  });

  test('运行中返回 running=true + 进度', async () => {
    const progress = { startedAt: new Date(), total: 5, analyzed: 2, skipped: 1, failed: 0, currentGroups: [] };
    mockAiFailureAnalysis.getRunningStatus.mockReturnValue(progress);
    const r = await request(app).get('/api/ops/inspections/1764/analyze-status');
    expect(r.status).toBe(200);
    expect(r.body.running).toBe(true);
    expect(r.body.progress.total).toBe(5);
  });
});

describe('GET /api/ops/inspections/:id/ai-analysis', () => {
  // 注入 mock pool.query 到 ops 模块的 pool 变量
  // ops.js init(dbPool) 把 pool 设成 dbPool，我们传一个 mock 进去
  const mockPool = {
    query: jest.fn()
  };

  beforeEach(() => {
    ops.init(mockPool, {}, {});
    mockPool.query.mockReset();
  });

  test('无效 ID 返回 400', async () => {
    const r = await request(app).get('/api/ops/inspections/abc/ai-analysis');
    expect(r.status).toBe(400);
  });

  test('合法 ID 调用 pool.query 返回数据', async () => {
    mockPool.query.mockResolvedValue([[{ id: 1, pipeline_id: 'p1', signature: 'sig1', failure_count: 5 }]]);
    const r = await request(app).get('/api/ops/inspections/1764/ai-analysis');
    expect(r.status).toBe(200);
    expect(r.body.data.length).toBe(1);
    expect(r.body.total).toBe(1);
    expect(mockPool.query).toHaveBeenCalled();
  });

  test('pool.query 抛错返回 500', async () => {
    mockPool.query.mockRejectedValue(new Error('db error'));
    const r = await request(app).get('/api/ops/inspections/1764/ai-analysis');
    expect(r.status).toBe(500);
  });
});
