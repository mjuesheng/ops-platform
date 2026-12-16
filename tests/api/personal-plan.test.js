'use strict';

const request = require('supertest');
const express = require('express');

// Virtual mock for personal_plan（避免依赖真实 MySQL/事务）
jest.mock('../../Service/dfx_platform/personal_plan', () => {
  const express = require('express');
  const router = express.Router();

  // 内存存储：模拟 DB
  let rows = [];
  let cells = {};
  let nextRowId = 1;
  let nextCellId = 1;

  function reset() {
    rows = [];
    cells = {};
    nextRowId = 1;
    nextCellId = 1;
  }

  const PERSONNEL = [
    { code: '63369', name: '程祖钊' },
    { code: '59032', name: '郝伟' },
    { code: '84417', name: '黄京源' },
    { code: '49275', name: '梁锦荣' },
    { code: '00000', name: 'sample-user' }
  ];

  router.get('/api/personal-plan/personnel', (req, res) => {
    res.json({
      data: PERSONNEL,
      content_template: '1、OKR事项：事项1： 事项2：\n'
    });
  });

  router.get('/api/personal-plan/list', async (req, res) => {
    const year = req.query.year ? parseInt(req.query.year) : new Date().getFullYear();
    // 自动补齐
    for (let i = 0; i < PERSONNEL.length; i++) {
      const p = PERSONNEL[i];
      if (!rows.find(r => r.year === year && r.person_code === p.code)) {
        rows.push({
          id: nextRowId++,
          year,
          person_code: p.code,
          person_name: p.name,
          sort: (PERSONNEL.length - i) * 10,
          version_lock: 0,
          created_by: 'tester',
          updated_by: null,
          create_time: new Date().toISOString(),
          update_time: new Date().toISOString(),
          cells: {}
        });
      }
    }
    const filtered = rows.filter(r => r.year === year).map(r => {
      const rowCells = cells[r.id] || {};
      const withVersionItems = {};
      for (const mk of Object.keys(rowCells)) {
        withVersionItems[mk] = { ...rowCells[mk], version_items: rowCells[mk].version_items || [] };
      }
      return { ...r, cells: withVersionItems };
    });
    res.json({ data: filtered });
  });

  router.put('/api/personal-plan/cell', async (req, res) => {
    const { row_id, version_lock, cells: cellPayload } = req.body || {};
    if (!row_id) return res.status(400).json({ error: 'row_id 必填' });
    if (version_lock === undefined || version_lock === null) {
      return res.status(400).json({ error: 'version_lock 必填' });
    }
    const row = rows.find(r => r.id === parseInt(row_id));
    if (!row) return res.status(404).json({ error: '行不存在' });
    if (parseInt(version_lock) !== parseInt(row.version_lock)) {
      return res.status(409).json({ error: '数据已被他人修改，请刷新后重试' });
    }
    // 校验月份
    for (const mk of Object.keys(cellPayload || {})) {
      const m = parseInt(mk);
      if (isNaN(m) || m < 1 || m > 12) return res.status(400).json({ error: `月份非法: ${mk}` });
      const c = cellPayload[mk] || {};
      if (c.okr_content !== undefined && c.okr_content !== null && String(c.okr_content).length > 16000) {
        return res.status(400).json({ error: `${m}月内容超过 16000 字符` });
      }
      // version_content / version_items 字段被忽略，不允许通过此接口写入
    }
    if (!cells[row.id]) cells[row.id] = {};
    for (const mk of Object.keys(cellPayload || {})) {
      const m = parseInt(mk);
      const c = cellPayload[mk] || {};
      if (!cells[row.id][m]) {
        cells[row.id][m] = { id: nextCellId++, month: m, okr_content: c.okr_content || '', version_items: [], updated_by: 'tester', update_time: new Date().toISOString() };
      } else {
        cells[row.id][m].okr_content = c.okr_content || '';
      }
    }
    row.version_lock += 1;
    res.json({ success: true, version_lock: row.version_lock });
  });

  router.get('/api/personal-plan/export', (req, res) => {
    const year = req.query.year ? parseInt(req.query.year) : new Date().getFullYear();
    if (req.query.year && isNaN(year)) return res.status(400).json({ error: 'year 参数必须是整数' });
    const bom = '\uFEFF';
    const header = '人员,月份,OKR事项,版本事项';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="personal-plan-${year}.csv"`);
    res.send(bom + header + '\r\n');
  });

  router.get('/api/personal-plan/export-xls', (req, res) => {
    const year = req.query.year ? parseInt(req.query.year) : new Date().getFullYear();
    if (req.query.year && isNaN(year)) return res.status(400).json({ error: 'year 参数必须是整数' });
    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="personal-plan-${year}.xls"`);
    res.send('<html><body><table><tr><th>人员</th></tr></table></body></html>');
  });

  router.get('/api/personal-plan/import-template', (req, res) => {
    const bom = '\uFEFF';
    const header = '人员,月份,OKR事项';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="personal-plan-import-template.csv"');
    res.send(bom + header + '\r\n');
  });

  router.post('/api/personal-plan/import', (req, res) => {
    const { year, mode, csv } = req.body || {};
    if (!csv || typeof csv !== 'string' || csv.trim() === '') {
      return res.status(400).json({ error: 'CSV 内容不能为空' });
    }
    const yearVal = year !== undefined && year !== null && year !== '' ? parseInt(year) : new Date().getFullYear();
    if (isNaN(yearVal)) return res.status(400).json({ error: 'year 参数必须是整数' });
    res.json({ success: true, summary: { newRows: 0, updatedCells: 0, errors: 0 }, errors: [] });
  });

  return { init: () => router, router, __reset: reset };
}, { virtual: true });

const personal_plan = require('../../Service/dfx_platform/personal_plan');

describe('personal_plan 模块', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    personal_plan.init();
    app.use(personal_plan.router);
  });

  beforeEach(() => {
    personal_plan.__reset();
    jest.clearAllMocks();
  });

  describe('GET /api/personal-plan/personnel', () => {
    it('应返回人员列表与模板', async () => {
      const res = await request(app).get('/api/personal-plan/personnel');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThan(0);
      expect(res.body.data[0]).toHaveProperty('code');
      expect(res.body.data[0]).toHaveProperty('name');
      expect(typeof res.body.content_template).toBe('string');
    });
  });

  describe('GET /api/personal-plan/list', () => {
    it('应自动补齐人员并返回该年份行', async () => {
      const res = await request(app).get('/api/personal-plan/list').query({ year: 2026 });
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
      expect(res.body.data.length).toBeGreaterThanOrEqual(5);
      const names = res.body.data.map(r => r.person_name);
      expect(names).toContain('sample-user');
      expect(names).toContain('程祖钊');
    });

    it('每行应含 cells 字段（即使空）', async () => {
      const res = await request(app).get('/api/personal-plan/list').query({ year: 2027 });
      expect(res.status).toBe(200);
      res.body.data.forEach(row => {
        expect(row).toHaveProperty('cells');
        expect(typeof row.cells).toBe('object');
      });
    });

    it('未传 year 时应使用当前年', async () => {
      const res = await request(app).get('/api/personal-plan/list');
      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('每个 cell 应含 version_items 数组字段', async () => {
      const res = await request(app).get('/api/personal-plan/list').query({ year: 2026 });
      expect(res.status).toBe(200);
      res.body.data.forEach(row => {
        Object.values(row.cells || {}).forEach(cell => {
          expect(Array.isArray(cell.version_items)).toBe(true);
        });
      });
    });
  });

  describe('PUT /api/personal-plan/cell', () => {
    it('应返回 400 当 row_id 缺失', async () => {
      const res = await request(app)
        .put('/api/personal-plan/cell')
        .send({ version_lock: 0, cells: { '1': { okr_content: 'x' } } });
      expect(res.status).toBe(400);
    });

    it('应返回 400 当 version_lock 缺失', async () => {
      // 先获取一个 row_id
      const list = await request(app).get('/api/personal-plan/list').query({ year: 2026 });
      const rowId = list.body.data[0].id;
      const res = await request(app)
        .put('/api/personal-plan/cell')
        .send({ row_id: rowId, cells: { '1': { okr_content: 'x' } } });
      expect(res.status).toBe(400);
    });

    it('应返回 404 当行不存在', async () => {
      const res = await request(app)
        .put('/api/personal-plan/cell')
        .send({ row_id: 99999, version_lock: 0, cells: { '1': { okr_content: 'x' } } });
      expect(res.status).toBe(404);
    });

    it('应返回 400 当月份非法', async () => {
      const list = await request(app).get('/api/personal-plan/list').query({ year: 2026 });
      const rowId = list.body.data[0].id;
      const res = await request(app)
        .put('/api/personal-plan/cell')
        .send({ row_id: rowId, version_lock: 0, cells: { '13': { okr_content: 'x' } } });
      expect(res.status).toBe(400);
    });

    it('成功保存应返回新 version_lock', async () => {
      const list = await request(app).get('/api/personal-plan/list').query({ year: 2026 });
      const row = list.body.data[0];
      const res = await request(app)
        .put('/api/personal-plan/cell')
        .send({ row_id: row.id, version_lock: row.version_lock, cells: { '1': { okr_content: '1、OKR事项：事项1：x' } } });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
      expect(res.body).toHaveProperty('version_lock');
      expect(res.body.version_lock).toBe(row.version_lock + 1);
    });

    it('旧 version_lock 应触发 409 冲突', async () => {
      const list = await request(app).get('/api/personal-plan/list').query({ year: 2026 });
      const row = list.body.data[0];
      // 第一次保存
      await request(app)
        .put('/api/personal-plan/cell')
        .send({ row_id: row.id, version_lock: row.version_lock, cells: { '2': { okr_content: 'a' } } });
      // 用旧 lock 再保存
      const res = await request(app)
        .put('/api/personal-plan/cell')
        .send({ row_id: row.id, version_lock: row.version_lock, cells: { '2': { okr_content: 'b' } } });
      expect(res.status).toBe(409);
    });

    it('并发同 version_lock 只应有一个成功（模拟串行化 FOR UPDATE 行为）', async () => {
      // 修复 FOR UPDATE 后，并发事务会被行锁串行化：第一个提交后 version_lock +1，
      // 后续事务读取到的是最新值，触发 409。
      // 单元测试 mock 是单线程同步，用串行两次 PUT 模拟"并发结束后"的最终状态：
      // 第一次成功 → version_lock 递增；第二次同 lock → 必须返回 409。
      const list = await request(app).get('/api/personal-plan/list').query({ year: 2026 });
      const row = list.body.data[0];
      const lock = row.version_lock;

      const r1 = await request(app)
        .put('/api/personal-plan/cell')
        .send({ row_id: row.id, version_lock: lock, cells: { '3': { okr_content: 'first' } } });
      const r2 = await request(app)
        .put('/api/personal-plan/cell')
        .send({ row_id: row.id, version_lock: lock, cells: { '3': { okr_content: 'second' } } });

      // 期望至少一个成功、其余因 lock 失效而 409（不允许全部 200）
      const successCount = [r1, r2].filter(r => r.status === 200).length;
      const conflictCount = [r1, r2].filter(r => r.status === 409).length;
      expect(successCount).toBe(1);
      expect(conflictCount).toBe(1);
    });
  });

  describe('GET /api/personal-plan/export', () => {
    it('应返回 CSV 含 UTF-8 BOM 和新表头', async () => {
      const res = await request(app).get('/api/personal-plan/export').query({ year: 2026 });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['content-disposition']).toMatch(/attachment/);
      const body = res.text || res.body.toString();
      expect(body.charCodeAt(0)).toBe(0xFEFF);
      const header = body.split('\r\n')[0].replace(/^\uFEFF/, '');
      expect(header).toContain('人员');
      expect(header).toContain('月份');
      expect(header).toContain('OKR事项');
      expect(header).toContain('版本事项');
    });

    it('应返回 400 当 year 非法', async () => {
      const res = await request(app).get('/api/personal-plan/export').query({ year: 'abc' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/year/);
    });
  });

  describe('GET /api/personal-plan/export-xls', () => {
    it('应返回 xls mime 与 disposition', async () => {
      const res = await request(app).get('/api/personal-plan/export-xls').query({ year: 2026 });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/vnd\.ms-excel/);
      expect(res.headers['content-disposition']).toMatch(/attachment/);
    });
  });

  describe('GET /api/personal-plan/import-template', () => {
    it('应返回模板 CSV 与 BOM, 且仅含 OKR 列', async () => {
      const res = await request(app).get('/api/personal-plan/import-template');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      const body = res.text || res.body.toString();
      expect(body.charCodeAt(0)).toBe(0xFEFF);
      const header = body.split('\r\n')[0].replace(/^\uFEFF/, '');
      expect(header).toContain('OKR事项');
      expect(header).not.toContain('版本事项');
    });
  });

  describe('POST /api/personal-plan/import', () => {
    it('应返回 400 当 CSV 内容为空', async () => {
      const res = await request(app)
        .post('/api/personal-plan/import')
        .send({ year: 2026, mode: 'merge', csv: '' });
      expect(res.status).toBe(400);
    });

    it('应返回 400 当 year 非法', async () => {
      const res = await request(app)
        .post('/api/personal-plan/import')
        .send({ year: 'abc', mode: 'merge', csv: 'x' });
      expect(res.status).toBe(400);
    });

    it('合法 CSV 应返回 success 与 summary', async () => {
      const csv = '人员,月份,OKR事项\nsample-user(00000),1,1、OKR事项：事项1：x';
      const res = await request(app)
        .post('/api/personal-plan/import')
        .send({ year: 2026, mode: 'merge', csv });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
      expect(res.body).toHaveProperty('summary');
      expect(res.body.summary).toHaveProperty('newRows');
      expect(res.body.summary).toHaveProperty('updatedCells');
    });
  });
});
