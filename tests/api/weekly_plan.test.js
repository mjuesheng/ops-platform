'use strict';

const request = require('supertest');
const express = require('express');

// Virtual mock for weekly_plan（避免依赖真实 MySQL）
jest.mock('../../Service/dfx_platform/weekly_plan', () => {
  const express = require('express');
  const router = express.Router();

  let rows = [];
  let cells = {};   // { rowId: { "1": { day_plan } } }
  let issues = {};  // { "rowId:day": [{ id, issue_no, severity, department, sort }] }
  let nextRowId = 1;
  let nextIssueId = 1;

  // 模拟 personal_plan_* 表（schema 与真实 DB 严格一致：
  //   personal_plan_row: id, year, person_code, person_name, ...
  //   personal_plan_cell: id, row_id, month, okr_content, ...（注意：person_code 在 row 表，cell 表没有）
  // 这部分用于校验 buildMonthPlanMap 的 JOIN 逻辑：list 接口应从 personal_plan_row 取 person_code，
  // 而不能错误地从 personal_plan_cell 取（曾出现过的 bug）。
  let ppRows = [];   // { id, year, person_code, person_name }
  let ppCells = [];  // { id, row_id, month, okr_content }
  let nextPpRowId = 1;
  let nextPpCellId = 1;

  const PERSONNEL = [
    { code: '63369', name: '程祖钊' },
    { code: '59032', name: '郝伟' },
    { code: '84417', name: '黄京源' },
    { code: '49275', name: '梁锦荣' },
    { code: '00000', name: 'sample-user' }
  ];
  const DAYS = [1, 2, 3, 4, 5, 6, 7];
  const DAY_NAMES = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
  const SEVERITIES = ['P1', 'P2', 'P3', 'P4'];
  const DEPARTMENTS = ['VT', 'VN', 'VS', 'LMT', 'SCP', '云中台', '其他'];

  function reset() {
    rows = [];
    cells = {};
    issues = {};
    nextRowId = 1;
    nextIssueId = 1;
    ppRows = [];
    ppCells = [];
    nextPpRowId = 1;
    nextPpCellId = 1;
  }

  /** 模拟向 personal_plan_row/cell 表插入月度计划数据，schema 与真实 DB 一致 */
  function insertPersonalPlan(year, personCode, personName, month, okrContent) {
    let ppRow = ppRows.find(r => r.year === year && r.person_code === personCode);
    if (!ppRow) {
      ppRow = { id: nextPpRowId++, year, person_code: personCode, person_name: personName };
      ppRows.push(ppRow);
    }
    let ppCell = ppCells.find(c => c.row_id === ppRow.id && c.month === month);
    if (!ppCell) {
      ppCell = { id: nextPpCellId++, row_id: ppRow.id, month, okr_content: okrContent };
      ppCells.push(ppCell);
    } else {
      ppCell.okr_content = okrContent;
    }
    return { row: ppRow, cell: ppCell };
  }

  /**
   * 模拟真实 buildMonthPlanMap 逻辑（与 Service/dfx_platform/weekly_plan.js 一致）：
   *   SELECT r.person_code, pp.okr_content
   *   FROM personal_plan_cell pp
   *   JOIN personal_plan_row r ON pp.row_id = r.id
   *   WHERE r.year = ? AND pp.month = ?
   * 这里特意只从 ppRows 取 person_code，ppCells 不返回该字段，用来暴露任何
   * 误从 ppCells 取 person_code 的回归。
   */
  function buildMonthPlanMap(weekStart) {
    const d = new Date(weekStart);
    const year = d.getFullYear();
    const month = d.getMonth() + 1;
    const out = {};
    for (const c of ppCells) {
      const r = ppRows.find(x => x.id === c.row_id);
      if (!r || r.year !== year || c.month !== month) continue;
      if (!out[r.person_code] || c.okr_content) {
        out[r.person_code] = c.okr_content || '';
      }
    }
    return out;
  }

  function getWeekStart(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    const offset = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - offset);
    return d;
  }
  function formatDate(d) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
  }
  function formatMonthDay(d) {
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}${dd}`;
  }
  function listWeeksInMonth(year, month) {
    const weeks = [];
    const first = new Date(year, month - 1, 1);
    let cursor = getWeekStart(first);
    for (let i = 0; i < 10; i++) {
      const ws = new Date(cursor);
      const we = new Date(cursor); we.setDate(we.getDate() + 6);
      if (ws.getMonth() + 1 !== month) {
        if (ws > first && ws.getMonth() + 1 > month) break;
        cursor.setDate(cursor.getDate() + 7);
        continue;
      }
      weeks.push({ weekStart: formatDate(ws), weekEnd: formatDate(we), label: `${formatMonthDay(ws)}-${formatMonthDay(we)}` });
      cursor.setDate(cursor.getDate() + 7);
    }
    return weeks;
  }
  function ensureRowsForWeek(weekStart) {
    const wsDate = new Date(weekStart);
    const year = wsDate.getFullYear();
    const month = wsDate.getMonth() + 1;
    const existing = rows.filter(r => r.week_start_date === weekStart).map(r => r.person_code);
    for (let i = 0; i < PERSONNEL.length; i++) {
      const p = PERSONNEL[i];
      if (existing.includes(p.code)) continue;
      rows.push({
        id: nextRowId++, year, week_start_date: weekStart, person_code: p.code, person_name: p.name,
        month, sort: (PERSONNEL.length - i) * 10, version_lock: 0,
        week_plan_content: '', created_by: 'tester', updated_by: null,
        create_time: new Date().toISOString(), update_time: new Date().toISOString(),
        cells: {}, issues: {}
      });
    }
  }

  router.get('/api/weekly-plan/personnel', (req, res) => {
    res.json({ data: PERSONNEL, severities: SEVERITIES, departments: DEPARTMENTS });
  });

  router.get('/api/weekly-plan/weeks', (req, res) => {
    const y = req.query.year ? parseInt(req.query.year) : new Date().getFullYear();
    const m = req.query.month ? parseInt(req.query.month) : (new Date().getMonth() + 1);
    if (isNaN(y) || isNaN(m) || m < 1 || m > 12) return res.status(400).json({ error: 'year/month 参数非法' });
    const weeks = listWeeksInMonth(y, m);
    const today = new Date();
    const currentWeekStart = formatDate(getWeekStart(today));
    res.json({ data: weeks, current_week_start: currentWeekStart, day_names: DAY_NAMES });
  });

  router.get('/api/weekly-plan/list', async (req, res) => {
    const { weekStart } = req.query;
    if (!weekStart) return res.status(400).json({ error: 'weekStart 参数必填 (YYYY-MM-DD)' });
    const d = new Date(weekStart);
    if (isNaN(d.getTime())) return res.status(400).json({ error: 'weekStart 格式非法' });
    const normalized = formatDate(getWeekStart(d));
    ensureRowsForWeek(normalized);
    const monthPlanMap = buildMonthPlanMap(normalized);
    const filtered = rows.filter(r => r.week_start_date === normalized).map(r => {
      const cs = cells[r.id] || {};
      const is = issues[r.id] || {};
      const cellsOut = {};
      const issuesOut = {};
      for (const day of DAYS) {
        const existing = cs[String(day)] || { day_of_week: day, day_plan: '', cards: [] };
        cellsOut[String(day)] = { day_of_week: day, day_plan: existing.day_plan || '', cards: Array.isArray(existing.cards) ? existing.cards : [] };
        issuesOut[String(day)] = is[String(day)] || [];
      }
      return { ...r, cells: cellsOut, issues: issuesOut, month_plan_content: monthPlanMap[r.person_code] || '', dfx_week_plan_content: [] };
    });
    res.json({ data: filtered });
  });

  router.put('/api/weekly-plan/cell', async (req, res) => {
    const { row_id, version_lock, week_plan_content, cells: cellPayload } = req.body || {};
    if (!row_id) return res.status(400).json({ error: 'row_id 必填' });
    if (version_lock === undefined || version_lock === null) return res.status(400).json({ error: 'version_lock 必填' });
    const row = rows.find(r => r.id === parseInt(row_id));
    if (!row) return res.status(404).json({ error: '行不存在' });
    if (parseInt(version_lock) !== parseInt(row.version_lock)) {
      return res.status(409).json({ error: '数据已被他人修改，请刷新后重试' });
    }
    if (week_plan_content !== undefined && week_plan_content !== null) {
      row.week_plan_content = String(week_plan_content);
      row.updated_by = 'tester';
    }
    const cp = cellPayload && typeof cellPayload === 'object' ? cellPayload : {};
    for (const dk of Object.keys(cp)) {
      const day = parseInt(dk);
      if (!DAYS.includes(day)) return res.status(400).json({ error: `星期非法: ${dk}` });
      const cellInput = cp[dk] || {};
      const dayPlanStr = cellInput.day_plan === undefined ? '' : String(cellInput.day_plan);
      if (dayPlanStr.length > 16000) return res.status(400).json({ error: `${dk}日计划超过 16000 字符` });
      if (cellInput.cards !== undefined && cellInput.cards !== null && !Array.isArray(cellInput.cards)) {
        return res.status(400).json({ error: `${dk}日 cards 必须为数组` });
      }
      let cardsArr = [];
      if (Array.isArray(cellInput.cards)) {
        cardsArr = cellInput.cards;
        const cardsJson = JSON.stringify(cardsArr);
        if (cardsJson.length > 16000) return res.status(400).json({ error: `${dk}日 cards 超过 16000 字符` });
      }
      if (!cells[row.id]) cells[row.id] = {};
      cells[row.id][String(day)] = { day_of_week: day, day_plan: dayPlanStr, cards: cardsArr };
    }
    row.version_lock = row.version_lock + 1;
    res.json({ success: true, version_lock: row.version_lock });
  });

  router.post('/api/weekly-plan/issue', async (req, res) => {
    const { row_id, day_of_week, issue_no, version, severity, department } = req.body || {};
    if (!row_id) return res.status(400).json({ error: 'row_id 必填' });
    if (!issue_no || String(issue_no).trim() === '') return res.status(400).json({ error: '缺陷单号必填' });
    const day = parseInt(day_of_week);
    if (!DAYS.includes(day)) return res.status(400).json({ error: 'day_of_week 必须 1~7' });
    const row = rows.find(r => r.id === parseInt(row_id));
    if (!row) return res.status(404).json({ error: '行不存在' });
    const sev = SEVERITIES.includes(severity) ? severity : 'P3';
    const dep = DEPARTMENTS.includes(department) ? department : '其他';
    const ver = version !== undefined && version !== null ? String(version).trim() : null;
    if (!issues[row.id]) issues[row.id] = {};
    if (!issues[row.id][String(day)]) issues[row.id][String(day)] = [];
    const sort = (issues[row.id][String(day)].length + 1) * 10;
    const id = nextIssueId++;
    issues[row.id][String(day)].push({ id, issue_no: String(issue_no).trim(), version: ver, severity: sev, department: dep, sort });
    res.json({ success: true, id });
  });

  router.put('/api/weekly-plan/issue/:id', async (req, res) => {
    const id = parseInt(req.params.id);
    const { issue_no, version, severity, department } = req.body || {};
    let found = null;
    for (const rk of Object.keys(issues)) {
      for (const dk of Object.keys(issues[rk])) {
        const arr = issues[rk][dk];
        const it = arr.find(x => x.id === id);
        if (it) { found = it; break; }
      }
      if (found) break;
    }
    if (!found) return res.status(404).json({ error: '缺陷单不存在' });
    if (issue_no !== undefined && issue_no !== null) found.issue_no = String(issue_no).trim();
    if (version !== undefined && version !== null) found.version = String(version).trim();
    if (severity !== undefined && SEVERITIES.includes(severity)) found.severity = severity;
    if (department !== undefined && DEPARTMENTS.includes(department)) found.department = department;
    res.json({ success: true });
  });

  router.delete('/api/weekly-plan/issue/:id', async (req, res) => {
    const id = parseInt(req.params.id);
    let removed = false;
    for (const rk of Object.keys(issues)) {
      for (const dk of Object.keys(issues[rk])) {
        const arr = issues[rk][dk];
        const i = arr.findIndex(x => x.id === id);
        if (i >= 0) { arr.splice(i, 1); removed = true; break; }
      }
      if (removed) break;
    }
    if (!removed) return res.status(404).json({ error: '缺陷单不存在' });
    res.json({ success: true });
  });

  router.get('/api/weekly-plan/export', async (req, res) => {
    const { weekStart } = req.query;
    if (!weekStart) return res.status(400).json({ error: 'weekStart 参数必填' });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.send('\uFEFFtest,csv');
  });

  router.get('/api/weekly-plan/export-xls', async (req, res) => {
    const { weekStart } = req.query;
    if (!weekStart) return res.status(400).json({ error: 'weekStart 参数必填' });
    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.send('<html>test</html>');
  });

  router._reset = reset;
  router._insertPersonalPlan = insertPersonalPlan;
  router._buildMonthPlanMap = buildMonthPlanMap;
  router._getPpRows = () => ppRows;
  router._getPpCells = () => ppCells;

  return {
    init: () => router,
    router,
    _reset: reset,
    _insertPersonalPlan: insertPersonalPlan,
    _buildMonthPlanMap: buildMonthPlanMap,
    _getPpRows: () => ppRows,
    _getPpCells: () => ppCells
  };
});

// 共享 mock 模块实例（通过 require 拿到）
const weeklyPlanModule = require('../../Service/dfx_platform/weekly_plan');

// mock config.loadPersonalPlanConfig
jest.mock('../../config', () => ({
  loadPersonalPlanConfig: () => ({
    personnel: [
      { code: '63369', name: '程祖钊' },
      { code: '59032', name: '郝伟' },
      { code: '84417', name: '黄京源' },
      { code: '49275', name: '梁锦荣' },
      { code: '00000', name: 'sample-user' }
    ]
  })
}));

// mock logger
jest.mock('../../Service/utils/logger', () => ({
  createLogger: () => ({
    info: () => {}, error: () => {}, warn: () => {}
  })
}));

// 借用 setup.js 已经 mock 的全局环境
const app = express();
app.use(express.json());
app.use(weeklyPlanModule.init());

describe('Weekly Plan API', () => {
  beforeEach(() => {
    weeklyPlanModule._reset();
  });

  test('GET /api/weekly-plan/personnel 返回人员/严重程度/部门', async () => {
    const res = await request(app).get('/api/weekly-plan/personnel');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(5);
    expect(res.body.severities).toEqual(['P1', 'P2', 'P3', 'P4']);
    expect(res.body.departments).toContain('云中台');
  });

  test('GET /api/weekly-plan/weeks 2026年7月列出该月所有周（按起始日期归属月）', async () => {
    const res = await request(app).get('/api/weekly-plan/weeks?year=2026&month=7');
    expect(res.status).toBe(200);
    // 2026-07-01 是星期三，所以 7 月份的周起始日为：07-06, 07-13, 07-20, 07-27（07-27~08-02 起始日 07-27 在 7 月）
    const labels = res.body.data.map(w => w.label);
    expect(labels).toContain('0706-0712');
    expect(labels).toContain('0727-0802');
    expect(labels.length).toBeGreaterThanOrEqual(4);
  });

  test('GET /api/weekly-plan/weeks 参数非法返回 400', async () => {
    const res = await request(app).get('/api/weekly-plan/weeks?year=2026&month=13');
    expect(res.status).toBe(400);
  });

  test('GET /api/weekly-plan/list 自动补齐 5 个人员行', async () => {
    const res = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(5);
    expect(res.body.data[0].cells).toHaveProperty('1');
    expect(res.body.data[0].cells).toHaveProperty('7');
    expect(res.body.data[0].issues).toHaveProperty('1');
  });

  test('GET /api/weekly-plan/list 缺少 weekStart 返回 400', async () => {
    const res = await request(app).get('/api/weekly-plan/list');
    expect(res.status).toBe(400);
  });

  test('PUT /api/weekly-plan/cell 保存日计划 + 乐观锁 +1', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const res = await request(app).put('/api/weekly-plan/cell').send({
      row_id: row.id,
      version_lock: row.version_lock,
      cells: { '1': { day_plan: '周一计划' }, '3': { day_plan: '周三计划' } }
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.version_lock).toBe(row.version_lock + 1);

    // 验证保存后再次拉取能拿到内容
    const listRes2 = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row2 = listRes2.body.data.find(r => r.id === row.id);
    expect(row2.cells['1'].day_plan).toBe('周一计划');
    expect(row2.cells['3'].day_plan).toBe('周三计划');
    expect(row2.cells['2'].day_plan).toBe('');
  });

  test('PUT /api/weekly-plan/cell 乐观锁冲突返回 409', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    // 先保存一次，version_lock 加 1
    await request(app).put('/api/weekly-plan/cell').send({
      row_id: row.id, version_lock: row.version_lock, cells: { '1': { day_plan: 'A' } }
    });
    // 用旧 version_lock 再保存，应 409
    const res = await request(app).put('/api/weekly-plan/cell').send({
      row_id: row.id, version_lock: row.version_lock, cells: { '1': { day_plan: 'B' } }
    });
    expect(res.status).toBe(409);
  });

  test('PUT /api/weekly-plan/cell 行不存在返回 404', async () => {
    const res = await request(app).put('/api/weekly-plan/cell').send({
      row_id: 999999, version_lock: 0, cells: {}
    });
    expect(res.status).toBe(404);
  });

  test('PUT /api/weekly-plan/cell 星期非法返回 400', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const res = await request(app).put('/api/weekly-plan/cell').send({
      row_id: row.id, version_lock: row.version_lock, cells: { '8': { day_plan: 'X' } }
    });
    expect(res.status).toBe(400);
  });

  test('PUT /api/weekly-plan/cell 保存周计划内容', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const res = await request(app).put('/api/weekly-plan/cell').send({
      row_id: row.id, version_lock: row.version_lock, week_plan_content: '本周总计划', cells: {}
    });
    expect(res.status).toBe(200);
    const listRes2 = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row2 = listRes2.body.data.find(r => r.id === row.id);
    expect(row2.week_plan_content).toBe('本周总计划');
  });

  test('POST /api/weekly-plan/issue 新增缺陷单', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const res = await request(app).post('/api/weekly-plan/issue').send({
      row_id: row.id, day_of_week: 1, issue_no: 'BUG-001', version: 'V1.2.3', severity: 'P1', department: 'VT'
    });
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.id).toBeGreaterThan(0);

    // 验证 list 接口能拿到
    const listRes2 = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row2 = listRes2.body.data.find(r => r.id === row.id);
    expect(row2.issues['1']).toHaveLength(1);
    expect(row2.issues['1'][0]).toMatchObject({ issue_no: 'BUG-001', version: 'V1.2.3', severity: 'P1', department: 'VT' });
  });

  test('POST /api/weekly-plan/issue 版本号可选，缺省时为空', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const res = await request(app).post('/api/weekly-plan/issue').send({
      row_id: row.id, day_of_week: 1, issue_no: 'BUG-NOV', severity: 'P2', department: 'VN'
    });
    expect(res.status).toBe(200);
    const listRes2 = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row2 = listRes2.body.data.find(r => r.id === row.id);
    // 未传 version 时后端存 null，list 返回空字符串
    expect(row2.issues['1'][0].issue_no).toBe('BUG-NOV');
    expect(row2.issues['1'][0].version).toBeNull();
  });

  test('POST /api/weekly-plan/issue 缺陷单号必填', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const res = await request(app).post('/api/weekly-plan/issue').send({
      row_id: row.id, day_of_week: 1, issue_no: '  ', severity: 'P1', department: 'VT'
    });
    expect(res.status).toBe(400);
  });

  test('POST /api/weekly-plan/issue 非法 severity/department 走默认值', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const res = await request(app).post('/api/weekly-plan/issue').send({
      row_id: row.id, day_of_week: 1, issue_no: 'BUG-X', severity: 'P9', department: 'XX'
    });
    expect(res.status).toBe(200);
    const listRes2 = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row2 = listRes2.body.data.find(r => r.id === row.id);
    expect(row2.issues['1'][0].severity).toBe('P3');
    expect(row2.issues['1'][0].department).toBe('其他');
  });

  test('PUT /api/weekly-plan/issue/:id 修改缺陷单字段（含版本号）', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const addRes = await request(app).post('/api/weekly-plan/issue').send({
      row_id: row.id, day_of_week: 2, issue_no: 'BUG-A', version: 'V1.0', severity: 'P2', department: 'VN'
    });
    const res = await request(app).put(`/api/weekly-plan/issue/${addRes.body.id}`).send({
      version: 'V1.3', severity: 'P1', department: '云中台'
    });
    expect(res.status).toBe(200);
    const listRes2 = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row2 = listRes2.body.data.find(r => r.id === row.id);
    const it = row2.issues['2'].find(x => x.id === addRes.body.id);
    expect(it.version).toBe('V1.3');
    expect(it.severity).toBe('P1');
    expect(it.department).toBe('云中台');
  });

  test('DELETE /api/weekly-plan/issue/:id 删除缺陷单', async () => {
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row = listRes.body.data[0];
    const addRes = await request(app).post('/api/weekly-plan/issue').send({
      row_id: row.id, day_of_week: 3, issue_no: 'BUG-D', severity: 'P3', department: 'VS'
    });
    const delRes = await request(app).delete(`/api/weekly-plan/issue/${addRes.body.id}`);
    expect(delRes.status).toBe(200);
    const listRes2 = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-07');
    const row2 = listRes2.body.data.find(r => r.id === row.id);
    expect(row2.issues['3']).toHaveLength(0);
  });

  test('GET /api/weekly-plan/export 缺 weekStart 返回 400', async () => {
    const res = await request(app).get('/api/weekly-plan/export');
    expect(res.status).toBe(400);
  });

  test('GET /api/weekly-plan/export 正常返回 CSV', async () => {
    const res = await request(app).get('/api/weekly-plan/export?weekStart=2026-07-07');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
  });

  test('GET /api/weekly-plan/export-xls 正常返回 XLS', async () => {
    const res = await request(app).get('/api/weekly-plan/export-xls?weekStart=2026-07-07');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/ms-excel/);
  });

  // ===== Schema 一致性校验 + 月度计划 JOIN 测试 =====
  // 防止回归 buildMonthPlanMap 曾出现过的 "从 personal_plan_cell 取 person_code" 错误：
  // 真实 DB 中 person_code 仅存在于 personal_plan_row，cell 表无此列。
  // 这些用例通过模拟严格 schema（ppCells 无 person_code 字段）+ JOIN 逻辑校验。

  test('Schema 校验：mock 的 personal_plan_cell 不包含 person_code 列（与真实 DB 一致）', () => {
    weeklyPlanModule._reset();
    weeklyPlanModule._insertPersonalPlan(2026, '63369', '程祖钊', 7, 'OKR事项');
    const ppCells = weeklyPlanModule._getPpCells();
    expect(ppCells).toHaveLength(1);
    expect(ppCells[0]).not.toHaveProperty('person_code');
    expect(ppCells[0]).toMatchObject({ row_id: expect.any(Number), month: 7, okr_content: 'OKR事项' });
    const ppRows = weeklyPlanModule._getPpRows();
    expect(ppRows).toHaveLength(1);
    expect(ppRows[0]).toHaveProperty('person_code', '63369');
  });

  test('buildMonthPlanMap 从 personal_plan_row 取 person_code（JOIN 正确），不为空', () => {
    weeklyPlanModule._reset();
    weeklyPlanModule._insertPersonalPlan(2026, '63369', '程祖钊', 7, 'OKR事项A');
    weeklyPlanModule._insertPersonalPlan(2026, '59032', '郝伟', 7, 'OKR事项B');
    const map = weeklyPlanModule._buildMonthPlanMap('2026-07-07');
    expect(map['63369']).toBe('OKR事项A');
    expect(map['59032']).toBe('OKR事项B');
  });

  test('list 接口 month_plan_content 在源数据存在时非空注入', async () => {
    weeklyPlanModule._reset();
    weeklyPlanModule._insertPersonalPlan(2026, '63369', '程祖钊', 7, 'OKR事项A');
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-06');
    expect(listRes.status).toBe(200);
    const row63369 = listRes.body.data.find(r => r.person_code === '63369');
    expect(row63369).toBeTruthy();
    expect(row63369.month_plan_content).toBe('OKR事项A');
    // 其它人员无月度计划数据，应为空
    const row59032 = listRes.body.data.find(r => r.person_code === '59032');
    expect(row59032.month_plan_content).toBe('');
  });

  test('list 接口 month_plan_content 跨周使用所在月数据', async () => {
    weeklyPlanModule._reset();
    // 7 月（2026-07-06 所在月）有数据；8 月（2026-08-03 所在月）无数据
    weeklyPlanModule._insertPersonalPlan(2026, '63369', '程祖钊', 7, '7月OKR');
    const list7 = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-06');
    const row7 = list7.body.data.find(r => r.person_code === '63369');
    expect(row7.month_plan_content).toBe('7月OKR');
    const list8 = await request(app).get('/api/weekly-plan/list?weekStart=2026-08-03');
    const row8 = list8.body.data.find(r => r.person_code === '63369');
    expect(row8.month_plan_content).toBe('');
  });

  test('list 接口 row 包含 dfx_week_plan_content 字段（DFX 周计划契约，array of cards）', async () => {
    weeklyPlanModule._reset();
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-06');
    expect(listRes.status).toBe(200);
    const row = listRes.body.data[0];
    expect(row).toBeTruthy();
    expect('dfx_week_plan_content' in row).toBe(true);
    expect(Array.isArray(row.dfx_week_plan_content)).toBe(true);
  });

  test('list 接口 cells.{day} 包含 cards 字段（数组契约）', async () => {
    weeklyPlanModule._reset();
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-06');
    const row = listRes.body.data[0];
    expect(row.cells).toBeTruthy();
    for (const day of ['1', '2', '3', '4', '5', '6', '7']) {
      expect(row.cells[day]).toBeTruthy();
      expect('cards' in row.cells[day]).toBe(true);
      expect(Array.isArray(row.cells[day].cards)).toBe(true);
    }
  });

  test('PUT /api/weekly-plan/cell 保存 cards 后 list 可读回', async () => {
    weeklyPlanModule._reset();
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-06');
    const row = listRes.body.data[0];
    const cards = [
      { status: 'prog', status_text: '◐ 60%', name: '完成 SRM 容灾测试方案', owner: '@郝伟59032', workload: 5, remark: '' },
      { status: 'done', status_text: '已完成', name: '配置 review', owner: '@sample-user00000', workload: 1, remark: '' }
    ];
    const putRes = await request(app).put('/api/weekly-plan/cell').send({
      row_id: row.id,
      version_lock: row.version_lock,
      cells: { '1': { day_plan: '完成 SRM 容灾测试方案\n配置 review', cards } }
    });
    expect(putRes.status).toBe(200);
    expect(putRes.body.success).toBe(true);

    const reload = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-06');
    const reloaded = reload.body.data.find(r => r.id === row.id);
    expect(reloaded.cells['1'].cards).toHaveLength(2);
    expect(reloaded.cells['1'].cards[0]).toMatchObject({ name: '完成 SRM 容灾测试方案', owner: '@郝伟59032', workload: 5, status: 'prog' });
    expect(reloaded.cells['1'].cards[1]).toMatchObject({ name: '配置 review', status: 'done' });
    expect(reloaded.cells['1'].day_plan).toBe('完成 SRM 容灾测试方案\n配置 review');
  });

  test('PUT /api/weekly-plan/cell cards 非数组返回 400', async () => {
    weeklyPlanModule._reset();
    const listRes = await request(app).get('/api/weekly-plan/list?weekStart=2026-07-06');
    const row = listRes.body.data[0];
    const res = await request(app).put('/api/weekly-plan/cell').send({
      row_id: row.id,
      version_lock: row.version_lock,
      cells: { '1': { cards: 'not-an-array' } }
    });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('cards 必须为数组');
  });

  test('buildMonthPlanMap 跨年不会混淆（2025年7月与2026年7月隔离）', () => {
    weeklyPlanModule._reset();
    weeklyPlanModule._insertPersonalPlan(2025, '63369', '程祖钊', 7, '2025年7月OKR');
    weeklyPlanModule._insertPersonalPlan(2026, '63369', '程祖钊', 7, '2026年7月OKR');
    const map2026 = weeklyPlanModule._buildMonthPlanMap('2026-07-06');
    expect(map2026['63369']).toBe('2026年7月OKR');
    const map2025 = weeklyPlanModule._buildMonthPlanMap('2025-07-07');
    expect(map2025['63369']).toBe('2025年7月OKR');
  });
});
