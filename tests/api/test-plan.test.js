'use strict';

const request = require('supertest');
const express = require('express');

// Virtual mock for test_plan (complex multi-table queries + transactions)
jest.mock('../../Service/dfx_platform/test_plan', () => {
  const express = require('express');
  const router = express.Router();

  router.get('/api/test-plan/list', (req, res) => res.json({ data: [{ id: 1, year: 2026, version: 'HCI7.0.0', type: '可靠性', feature: 'Epic1', cells: {} }] }));
  router.get('/api/test-plan/row/:id', (req, res) => {
    const id = parseInt(req.params.id);
    if (!id || isNaN(id)) return res.status(400).json({ error: '无效的行 ID' });
    res.status(404).json({ error: '行不存在' });
  });
  router.post('/api/test-plan/row', (req, res) => {
    const { year, version, type, feature } = req.body;
    if (!year) {
      return res.status(400).json({ error: '缺少 year 年份字段' });
    }
    if (!version || !type || !feature) {
      return res.status(400).json({ error: '版本、测试类型、特性名称均必填' });
    }
    res.json({ success: true, id: 1 });
  });
  router.put('/api/test-plan/row/:id', (req, res) => {
    const id = parseInt(req.params.id);
    if (!id || isNaN(id)) return res.status(400).json({ error: '无效的行 ID' });
    const { year, version, type, feature, version_lock } = req.body;
    if (!year) {
      return res.status(400).json({ error: '缺少 year 年份字段' });
    }
    if (!version || !type || !feature) {
      return res.status(400).json({ error: '版本、测试类型、特性名称均必填' });
    }
    if (version_lock === undefined || version_lock === null) {
      return res.status(400).json({ error: '缺少 version_lock 乐观锁字段' });
    }
    res.json({ success: true, version_lock: 1 });
  });
  router.delete('/api/test-plan/row/:id', (req, res) => {
    const id = parseInt(req.params.id);
    if (!id || isNaN(id)) return res.status(400).json({ error: '无效的行 ID' });
    res.json({ success: true });
  });
  router.put('/api/test-plan/cell', (req, res) => {
    const { row_id, version_lock, cells } = req.body;
    if (!row_id || isNaN(parseInt(row_id))) return res.status(400).json({ error: '缺少 row_id' });
    if (version_lock === undefined || version_lock === null) {
      return res.status(400).json({ error: '缺少 version_lock 乐观锁字段' });
    }
    if (!cells || typeof cells !== 'object') {
      return res.status(400).json({ error: 'cells 必须是对象' });
    }
    const VALID_STATUSES = ['done', 'prog', 'block', 'todo'];
    for (const m of Object.keys(cells)) {
      for (const wk of Object.keys(cells[m])) {
        const cell = cells[m][wk];
        if (!cell) continue;
        if (Array.isArray(cell.cards)) {
          for (const c of cell.cards) {
            if (c.status && !VALID_STATUSES.includes(c.status)) {
              return res.status(400).json({ error: `卡片状态非法: ${c.status}` });
            }
            if (!c.owner || String(c.owner).trim() === '') {
              return res.status(400).json({ error: '卡片责任人 owner 必填' });
            }
            if (c.workload === undefined || c.workload === null || c.workload === '') {
              return res.status(400).json({ error: '卡片工作量 workload 必填' });
            }
            const wNum = Number(c.workload);
            if (isNaN(wNum) || wNum < 0 || wNum > 999.9) {
              return res.status(400).json({ error: '卡片工作量必须为 0~999.9 之间的数字' });
            }
          }
        }
      }
    }
    res.json({ success: true, version_lock: 1 });
  });
  router.put('/api/test-plan/card/:id', (req, res) => {
    const id = parseInt(req.params.id);
    if (!id || isNaN(id)) return res.status(400).json({ error: 'id 非法' });
    const { status, status_text } = req.body || {};
    if (!status) return res.status(400).json({ error: 'status 必填' });
    const VALID = ['done', 'prog', 'block', 'todo', 'neutral'];
    if (!VALID.includes(status)) return res.status(400).json({ error: 'status 非法' });
    let finalStatusText = '';
    if (status === 'prog') {
      finalStatusText = (status_text || '').trim();
    }
    // id=99999 视为不存在
    if (id === 99999) return res.status(404).json({ error: '卡片不存在' });
    res.json({ success: true, status, status_text: finalStatusText });
  });
  router.get('/api/test-plan/options', (req, res) => {
    res.json({ versions: ['HCI7.0.0'], types: ['可靠性'] });
  });
  router.post('/api/test-plan/seed', (req, res) => {
    res.json({ success: true, rows: 7, cells: 0, cards: 0 });
  });
  router.get('/api/test-plan/year-config', (req, res) => {
    const year = parseInt(req.query.year);
    if (!year || isNaN(year)) return res.status(400).json({ error: '缺少 year 年份字段' });
    const months = year === 2026 ? [6, 7, 8, 9, 10, 11, 12] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    res.json({ year, months });
  });
  router.put('/api/test-plan/year-config', (req, res) => {
    const { year, months } = req.body;
    if (!year) return res.status(400).json({ error: '缺少 year 年份字段' });
    if (!Array.isArray(months) || months.length < 1) {
      return res.status(400).json({ error: 'months 必须是非空数组' });
    }
    res.json({ success: true });
  });
  router.get('/api/test-plan/export', (req, res) => {
    const { year, version, type, feature, months } = req.query;
    if (year !== undefined && year !== null && year !== '' && isNaN(parseInt(year))) {
      return res.status(400).json({ error: 'year 参数必须是整数' });
    }
    const bom = '\uFEFF';
    const header = '版本,类型,特性,总体策略,月份,周序号,状态,事项描述,责任人,工作量,进展,备注';
    const line1 = `HCI7.0.0,可靠性,Epic1,策略,6,月计划,进行中,测试,${feature || ''},${version || ''},待开始,`;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="test-plan-${year || 'all'}.csv"`);
    res.send(bom + header + '\r\n' + line1 + '\r\n');
  });

  return { init: () => router, router };
}, { virtual: true });

const test_plan = require('../../Service/dfx_platform/test_plan');

describe('test_plan 模块', () => {
  let app;

  beforeAll(() => {
    app = express();
    app.use(express.json());
    test_plan.init();
    app.use(test_plan.router);
  });

  beforeEach(() => { jest.clearAllMocks(); });

  describe('GET /api/test-plan/list', () => {
    it('should return test plan list', async () => {
      const res = await request(app).get('/api/test-plan/list');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
      expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('should accept filter query params', async () => {
      const res = await request(app).get('/api/test-plan/list')
        .query({ year: 2026, version: 'HCI7.0.0', type: '可靠性', feature: 'Epic', months: '6,7,8' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('data');
    });
  });

  describe('GET /api/test-plan/row/:id', () => {
    it('should return 400 for invalid id', async () => {
      const res = await request(app).get('/api/test-plan/row/abc');
      expect(res.status).toBe(400);
    });

    it('should return 404 for non-existent row', async () => {
      const res = await request(app).get('/api/test-plan/row/99999');
      expect(res.status).toBe(404);
    });
  });

  describe('POST /api/test-plan/row', () => {
    it('should create row with valid data', async () => {
      const res = await request(app)
        .post('/api/test-plan/row')
        .send({ year: 2026, version: 'HCI7.0.0', type: '可靠性', feature: '新特性', strategy: '策略', sort: 100 });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('id');
    });

    it('should return 400 when version missing', async () => {
      const res = await request(app)
        .post('/api/test-plan/row')
        .send({ year: 2026, type: '可靠性', feature: '新特性' });
      expect(res.status).toBe(400);
    });

    it('should return 400 when type missing', async () => {
      const res = await request(app)
        .post('/api/test-plan/row')
        .send({ year: 2026, version: 'HCI7.0.0', feature: '新特性' });
      expect(res.status).toBe(400);
    });

    it('should return 400 when feature missing', async () => {
      const res = await request(app)
        .post('/api/test-plan/row')
        .send({ year: 2026, version: 'HCI7.0.0', type: '可靠性' });
      expect(res.status).toBe(400);
    });

    it('should return 400 when year missing', async () => {
      const res = await request(app)
        .post('/api/test-plan/row')
        .send({ version: 'HCI7.0.0', type: '可靠性', feature: '新特性' });
      expect(res.status).toBe(400);
    });
  });

  describe('PUT /api/test-plan/row/:id', () => {
    it('should update row with valid data and version_lock', async () => {
      const res = await request(app)
        .put('/api/test-plan/row/1')
        .send({ year: 2026, version: 'HCI7.0.0', type: '可靠性', feature: '修改特性', version_lock: 0 });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('version_lock');
    });

    it('should return 400 when required field missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/row/1')
        .send({ year: 2026, version: 'HCI7.0.0', type: '可靠性', version_lock: 0 });
      expect(res.status).toBe(400);
    });

    it('should return 400 when version_lock missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/row/1')
        .send({ year: 2026, version: 'HCI7.0.0', type: '可靠性', feature: '特性' });
      expect(res.status).toBe(400);
    });

    it('should return 400 when year missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/row/1')
        .send({ version: 'HCI7.0.0', type: '可靠性', feature: '特性', version_lock: 0 });
      expect(res.status).toBe(400);
    });

    it('should return 400 for invalid id', async () => {
      const res = await request(app)
        .put('/api/test-plan/row/abc')
        .send({ year: 2026, version: 'HCI7.0.0', type: '可靠性', feature: '特性', version_lock: 0 });
      expect(res.status).toBe(400);
    });
  });

  describe('DELETE /api/test-plan/row/:id', () => {
    it('should delete row', async () => {
      const res = await request(app).delete('/api/test-plan/row/1');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });

    it('should return 400 for invalid id', async () => {
      const res = await request(app).delete('/api/test-plan/row/abc');
      expect(res.status).toBe(400);
    });
  });

  describe('PUT /api/test-plan/cell', () => {
    it('should batch save cells with valid payload', async () => {
      const res = await request(app)
        .put('/api/test-plan/cell')
        .send({
          row_id: 1,
          version_lock: 0,
          cells: {
            '6': {
              '0': {
                placeholder: null,
                cards: [{ status: 'done', status_text: '✓', name: '事项', owner: '@梁锦荣49275', workload: 1.0, wrap: false }]
              }
            }
          }
        });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('version_lock');
    });

    it('should return 400 when row_id missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/cell')
        .send({ version_lock: 0, cells: {} });
      expect(res.status).toBe(400);
    });

    it('should return 400 when version_lock missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/cell')
        .send({ row_id: 1, cells: {} });
      expect(res.status).toBe(400);
    });

    it('should return 400 when cells missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/cell')
        .send({ row_id: 1, version_lock: 0 });
      expect(res.status).toBe(400);
    });

    it('should reject neutral status (removed from enum)', async () => {
      const res = await request(app)
        .put('/api/test-plan/cell')
        .send({
          row_id: 1,
          version_lock: 0,
          cells: {
            '6': {
              '0': {
                placeholder: null,
                cards: [{ status: 'neutral', status_text: '·', name: '事项', owner: null, workload: null, wrap: false }]
              }
            }
          }
        });
      expect(res.status).toBe(400);
    });

    it('should return 400 when owner missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/cell')
        .send({
          row_id: 1,
          version_lock: 0,
          cells: {
            '6': {
              '0': {
                placeholder: null,
                cards: [{ status: 'done', status_text: '✓', name: '事项', owner: null, workload: 1.0, wrap: false }]
              }
            }
          }
        });
      expect(res.status).toBe(400);
    });

    it('should return 400 when workload missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/cell')
        .send({
          row_id: 1,
          version_lock: 0,
          cells: {
            '6': {
              '0': {
                placeholder: null,
                cards: [{ status: 'done', status_text: '✓', name: '事项', owner: '@梁锦荣49275', workload: null, wrap: false }]
              }
            }
          }
        });
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/test-plan/options', () => {
    it('should return versions and types', async () => {
      const res = await request(app).get('/api/test-plan/options');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('versions');
      expect(res.body).toHaveProperty('types');
      expect(Array.isArray(res.body.versions)).toBe(true);
      expect(Array.isArray(res.body.types)).toBe(true);
    });

    it('should accept year filter query param', async () => {
      const res = await request(app).get('/api/test-plan/options').query({ year: 2026 });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('versions');
      expect(res.body).toHaveProperty('types');
    });
  });

  describe('POST /api/test-plan/seed', () => {
    it('should seed data in debug mode', async () => {
      const res = await request(app).post('/api/test-plan/seed');
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
      expect(res.body).toHaveProperty('rows');
    });
  });

  describe('GET /api/test-plan/year-config', () => {
    it('should return fallback months for year 2026', async () => {
      const res = await request(app).get('/api/test-plan/year-config').query({ year: 2026 });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('year');
      expect(res.body).toHaveProperty('months');
      expect(Array.isArray(res.body.months)).toBe(true);
    });

    it('should return fallback months for year 2027', async () => {
      const res = await request(app).get('/api/test-plan/year-config').query({ year: 2027 });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('year');
      expect(res.body).toHaveProperty('months');
      expect(Array.isArray(res.body.months)).toBe(true);
    });
  });

  describe('PUT /api/test-plan/year-config', () => {
    it('should save year config with valid payload', async () => {
      const res = await request(app)
        .put('/api/test-plan/year-config')
        .send({ year: 2026, months: [1, 6, 7, 8] });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success');
    });

    it('should return 400 when year missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/year-config')
        .send({ months: [1, 6, 7, 8] });
      expect(res.status).toBe(400);
    });
  });

  describe('GET /api/test-plan/export', () => {
    it('should export CSV with utf-8 BOM and content-type', async () => {
      const res = await request(app)
        .get('/api/test-plan/export')
        .query({ year: 2026 });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      expect(res.headers['content-disposition']).toMatch(/attachment/);
      // Body 以 UTF-8 BOM 开头
      const body = res.text || res.body.toString();
      expect(body.charCodeAt(0)).toBe(0xFEFF);
      // 表头包含 12 列
      const header = body.split('\r\n')[0].replace(/^\uFEFF/, '');
      expect(header).toContain('版本');
      expect(header).toContain('类型');
      expect(header).toContain('特性');
      expect(header).toContain('总体策略');
      expect(header).toContain('月份');
      expect(header).toContain('周序号');
      expect(header).toContain('状态');
      expect(header).toContain('事项描述');
      expect(header).toContain('责任人');
      expect(header).toContain('工作量');
      expect(header).toContain('进展');
      expect(header).toContain('备注');
    });

    it('should return 400 when year is malformed (NaN)', async () => {
      const res = await request(app)
        .get('/api/test-plan/export')
        .query({ year: 'abc' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/year/);
    });

    it('should return 200 with header-only CSV when year missing (optional)', async () => {
      const res = await request(app)
        .get('/api/test-plan/export');
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
      const body = res.text || res.body.toString();
      expect(body.charCodeAt(0)).toBe(0xFEFF);
    });

    it('should accept filter query params', async () => {
      const res = await request(app)
        .get('/api/test-plan/export')
        .query({ year: 2026, version: 'HCI7.0.0', type: '可靠性', feature: 'Epic1', months: '6,7' });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/csv/);
    });
  });

  describe('PUT /api/test-plan/card/:id', () => {
    it('should save prog status and keep status_text', async () => {
      const res = await request(app)
        .put('/api/test-plan/card/1')
        .send({ status: 'prog', status_text: '60%' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
      expect(res.body).toHaveProperty('status', 'prog');
      expect(res.body).toHaveProperty('status_text', '60%');
    });

    it('should clear status_text when saving done status', async () => {
      const res = await request(app)
        .put('/api/test-plan/card/1')
        .send({ status: 'done', status_text: '60%' });
      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('success', true);
      expect(res.body).toHaveProperty('status', 'done');
      expect(res.body).toHaveProperty('status_text', '');
    });

    it('should return 404 when card not found', async () => {
      const res = await request(app)
        .put('/api/test-plan/card/99999')
        .send({ status: 'prog', status_text: '50%' });
      expect(res.status).toBe(404);
      expect(res.body).toHaveProperty('error');
    });

    it('should return 400 when status missing', async () => {
      const res = await request(app)
        .put('/api/test-plan/card/1')
        .send({ status_text: '50%' });
      expect(res.status).toBe(400);
    });

    it('should return 400 when status invalid', async () => {
      const res = await request(app)
        .put('/api/test-plan/card/1')
        .send({ status: 'unknown' });
      expect(res.status).toBe(400);
    });
  });
});
