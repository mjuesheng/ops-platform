'use strict';

const express = require('express');
const request = require('supertest');
const test_plan_grid = require('../../Service/dfx_platform/test_plan_grid');

const { normalizeGridDoc, createDefaultGridDoc, parseYear } = test_plan_grid;

function makeDoc(overrides = {}) {
  return {
    version: 1,
    columns: [
      { label: '专项', width: 100 },
      { label: '目标', width: 180 },
      { label: '事项', width: 120 },
    ],
    rowCount: 3,
    cells: {},
    merges: [],
    ...overrides,
  };
}

describe('test_plan_grid 纯函数', () => {
  it('createDefaultGridDoc 返回默认列与空文档', () => {
    const doc = createDefaultGridDoc();
    expect(doc.version).toBe(1);
    expect(doc.columns.length).toBe(10);
    expect(doc.columns[0]).toEqual({ label: '专项', width: 96 });
    expect(doc.rowCount).toBe(6);
    expect(doc.cells).toEqual({});
    expect(doc.merges).toEqual([]);
  });

  it('parseYear 校验 2000~2100 整数', () => {
    expect(parseYear('2026')).toBe(2026);
    expect(parseYear(2027)).toBe(2027);
    for (const bad of ['', undefined, null, 'abc', '1999', '2101', '2026.5', '2e3', -1, 1999, 2101, 2026.5, NaN]) {
      expect(() => parseYear(bad)).toThrow();
    }
  });

  it('normalizeGridDoc 合并数量超过 2000 抛 400 错误', () => {
    const columns = Array.from({ length: 50 }, (_, i) => ({ label: `列${i + 1}`, width: 120 }));
    const merges = [];
    outer: for (let r = 0; r < 500; r++) {
      for (let c = 0; c < 50; c += 2) {
        merges.push({ r1: r, c1: c, r2: r, c2: c + 1 });
        if (merges.length === 2001) break outer;
      }
    }
    expect(() => normalizeGridDoc({ columns, rowCount: 500, cells: {}, merges }))
      .toThrow('合并区域数量不能超过 2000');
  });

  it('normalizeGridDoc 拒绝结构非法的输入', () => {
    for (const bad of [null, undefined, 'x', [], 123]) {
      expect(() => normalizeGridDoc(bad)).toThrow('grid 必须是对象');
    }
    expect(() => normalizeGridDoc({ columns: [], rowCount: 1 })).toThrow('columns 必须是非空数组');
    expect(() => normalizeGridDoc({ columns: 'x', rowCount: 1 })).toThrow('columns 必须是非空数组');
    expect(() => normalizeGridDoc({ columns: Array(51).fill('a'), rowCount: 1 })).toThrow('列数量不能超过 50');
    expect(() => normalizeGridDoc({ columns: [{ label: 'a', width: 100 }], rowCount: 0 })).toThrow('rowCount 必须是大于 0 的整数');
    expect(() => normalizeGridDoc({ columns: [{ label: 'a', width: 100 }], rowCount: 501 })).toThrow('行数量不能超过 500');
    expect(() => normalizeGridDoc(makeDoc({ cells: [] }))).toThrow('cells 必须是对象');
    expect(() => normalizeGridDoc(makeDoc({ merges: {} }))).toThrow('merges 必须是数组');
  });

  it('normalizeGridDoc 规范化列宽/列名、清理越界/被覆盖单元格、丢弃非法或重叠合并', () => {
    const doc = normalizeGridDoc({
      columns: [{ label: '  A  ', width: 9999 }, { width: 'bad' }, ' B ', { label: '', width: 10 }],
      rowCount: 3,
      cells: {
        '0:0': 'anchor',
        '1:1': 'covered',
        '2:3': 'keep',
        '3:0': 'out',
        '0:9': 'out',
        bad: 'x',
        '1:0': 123,
        '2:0': '',
      },
      merges: [
        { r1: 0, c1: 0, r2: 1, c2: 1 },
        { r1: 1, c1: 1, r2: 2, c2: 1 }, // 与上一个重叠
        { r1: 2, c1: 2, r2: 2, c2: 2 }, // 单格
        { r1: 2, c1: 2, r2: 2, c2: 9 }, // 越界 c2
        { r1: 2, c1: 1, r2: 2, c2: 2 }, // 合法
        { r1: -1, c1: 0, r2: 1, c2: 1 }, // 负坐标
        'bad',
      ],
    });
    expect(doc.columns).toEqual([
      { label: 'A', width: 800 },
      { label: '列2', width: 140 },
      { label: 'B', width: 140 },
      { label: '列4', width: 40 },
    ]);
    expect(doc.rowCount).toBe(3);
    expect(doc.cells).toEqual({ '0:0': 'anchor', '2:3': 'keep' });
    expect(doc.merges).toEqual([
      { r1: 0, c1: 0, r2: 1, c2: 1 },
      { r1: 2, c1: 1, r2: 2, c2: 2 },
    ]);
  });

  it('normalizeGridDoc 截断超长单元格文本并保持版本号', () => {
    const long = 'x'.repeat(6000);
    const doc = normalizeGridDoc(makeDoc({ cells: { '0:0': long } }));
    expect(doc.cells['0:0'].length).toBe(5000);
    expect(doc.version).toBe(1);
  });
});

describe('test_plan_grid 接口', () => {
  let app;
  let pool;

  beforeEach(() => {
    pool = { query: jest.fn() };
    test_plan_grid.init(pool, { info() {}, error() {}, warn() {} });
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.productCode = 'hci';
      req.user = { userid: 'tester' };
      next();
    });
    app.use(test_plan_grid.router);
  });

  it('GET 未保存过返回 grid=null，并按 product/year/sheet_key 查询', async () => {
    pool.query.mockResolvedValue([[]]);
    const res = await request(app).get('/api/test-plan/grid?year=2026');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, year: 2026, grid: null, corrupt: false });
    expect(pool.query).toHaveBeenCalledWith(
      expect.stringContaining('FROM test_plan_grid'),
      ['hci', 2026, 'overall'],
    );
  });

  it('GET 已保存数据：解析规范化后返回，并附带 updated_at/updated_by', async () => {
    const saved = makeDoc({
      cells: { '0:0': 'A', '0:1': 'B' },
      merges: [{ r1: 0, c1: 0, r2: 0, c2: 1 }],
    });
    pool.query.mockResolvedValue([[{
      content: JSON.stringify(saved),
      updated_at: '2026-12-16T10:00:00.000Z',
      updated_by: 'tester',
    }]]);
    const res = await request(app).get('/api/test-plan/grid?year=2026');
    expect(res.status).toBe(200);
    expect(res.body.grid.merges).toEqual([{ r1: 0, c1: 0, r2: 0, c2: 1 }]);
    expect(res.body.grid.cells).toEqual({ '0:0': 'A' });
    expect(res.body.updated_by).toBe('tester');
    expect(res.body.updated_at).toBe('2026-12-16T10:00:00.000Z');
  });

  it('GET 已保存内容损坏时返回 grid=null 且 corrupt=true，不抛错', async () => {
    pool.query.mockResolvedValue([[{ content: '{bad', updated_at: null, updated_by: null }]]);
    const res = await request(app).get('/api/test-plan/grid?year=2026');
    expect(res.status).toBe(200);
    expect(res.body.grid).toBeNull();
    expect(res.body.corrupt).toBe(true);
  });

  it('GET year 非法返回 400 INVALID_YEAR', async () => {
    const res = await request(app).get('/api/test-plan/grid?year=abc');
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, error: 'INVALID_YEAR' });
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('GET 数据库错误返回 500 GRID_READ_FAILED', async () => {
    pool.query.mockRejectedValue(new Error('db down'));
    const res = await request(app).get('/api/test-plan/grid?year=2026');
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ success: false, error: 'GRID_READ_FAILED', detail: 'db down' });
  });

  it('PUT 保存：规范化后 upsert，参数正确并返回更新后的时间/记录人', async () => {
    const saved = makeDoc({
      cells: { '0:0': 'A', '1:1': 'covered' },
      merges: [{ r1: 0, c1: 0, r2: 1, c2: 1 }],
    });
    pool.query
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([[{ updated_at: '2026-12-16T11:00:00.000Z' }]]);
    const res = await request(app)
      .put('/api/test-plan/grid')
      .send({ year: 2026, grid: saved });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.grid.cells).toEqual({ '0:0': 'A' });
    expect(res.body.updated_by).toBe('tester');
    expect(res.body.updated_at).toBe('2026-12-16T11:00:00.000Z');
    const firstCall = pool.query.mock.calls[0];
    expect(firstCall[0]).toContain('INSERT INTO test_plan_grid');
    expect(firstCall[0]).toContain('ON DUPLICATE KEY UPDATE');
    const params = firstCall[1];
    expect(params.slice(0, 3)).toEqual(['hci', 2026, 'overall']);
    expect(JSON.parse(params[3])).toMatchObject({ rowCount: 3, merges: [{ r1: 0, c1: 0, r2: 1, c2: 1 }] });
    expect(params.slice(4)).toEqual(['tester', 'tester']);
  });

  it('PUT 校验失败返回 400 INVALID_GRID/INVALID_YEAR，不访问数据库', async () => {
    let res = await request(app).put('/api/test-plan/grid').send({ year: 2026, grid: { columns: [], rowCount: 1 } });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, error: 'INVALID_GRID' });
    res = await request(app).put('/api/test-plan/grid').send({ year: 'x', grid: makeDoc() });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ success: false, error: 'INVALID_YEAR' });
    expect(pool.query).not.toHaveBeenCalled();
  });

  it('PUT 数据库错误返回 500 GRID_WRITE_FAILED', async () => {
    pool.query.mockRejectedValue(new Error('deadlock'));
    const res = await request(app).put('/api/test-plan/grid').send({ year: 2026, grid: makeDoc() });
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ success: false, error: 'GRID_WRITE_FAILED', detail: 'deadlock' });
  });

  it('pool 未初始化时返回 503 DB_NOT_READY', async () => {
    test_plan_grid.init(null, { info() {}, error() {}, warn() {} });
    const getRes = await request(app).get('/api/test-plan/grid?year=2026');
    expect(getRes.status).toBe(503);
    expect(getRes.body).toMatchObject({ success: false, error: 'DB_NOT_READY' });
    const putRes = await request(app).put('/api/test-plan/grid').send({ year: 2026, grid: makeDoc() });
    expect(putRes.status).toBe(503);
    expect(putRes.body).toMatchObject({ success: false, error: 'DB_NOT_READY' });
  });
});
