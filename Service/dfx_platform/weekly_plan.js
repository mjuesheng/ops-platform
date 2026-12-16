const { mapsForProducts } = require('./plan_product');
/**
 * 周计划 API 模块
 *
 * 表结构：
 *   weekly_plan_row   : 年 × 周起始日期 × 人员（一行）
 *   weekly_plan_cell  : 行 × 日（day_of_week 1~7，存当日计划/进展）
 *   weekly_plan_issue : 行 × 日 × 缺陷单条目（issue_no/severity/department）
 *
 * 与 personal_plan 共用 config/team.yaml 的人员列表
 * 表格2 月度计划列：list 接口实时 JOIN personal_plan_cell.okr_content 注入，不入此表，不可编辑
 *
 * 周跨月规则：周起始日期（周一）落在哪个月，该周即属该月
 *
 * 乐观锁：weekly_plan_row.version_lock，每次保存单元格 +1
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const log = logger.createLogger('weekly_plan');
const config = require('../../config');
const { parseOwnerCode } = require('../utils/owner');

let pool = null;
let externalService = null;

function init(dbPool, hardwareDbPool, extService) {
    pool = dbPool;
    externalService = extService;
    return router;
}

const DAYS = [1, 2, 3, 4, 5, 6, 7]; // 1=周一 ... 7=周日
const DAY_NAMES = { 1: '周一', 2: '周二', 3: '周三', 4: '周四', 5: '周五', 6: '周六', 7: '周日' };
const SEVERITIES = ['P1', 'P2', 'P3', 'P4'];
const DEPARTMENTS = ['VT', 'VN', 'VS', 'LMT', 'SCP', '云中台', '其他'];

/**
 * 获取客户端工号
 */
function getEmployeeId(req) {
    try {
        if (externalService && externalService.opsDb && externalService.opsDb.getCurrentUser) {
            const u = externalService.opsDb.getCurrentUser(req);
            if (u && (u.userid || u.name)) return u.userid || u.name;
        }
    } catch (_) { /* ignore */ }
    if (req && req.user && (req.user.userid || req.user.name)) {
        return req.user.userid || req.user.name;
    }
    return null;
}

/**
 * 获取配置中的人员列表
 */
function getPersonnel() {
    const cfg = config.loadPersonalPlanConfig();
    return Array.isArray(cfg.personnel) ? cfg.personnel : [];
}

// ==================== 周日期计算 ====================

/**
 * 获取指定日期所在周的周一（周起始日期）
 * JS getDay(): 0=周日, 1=周一 ... 6=周六
 * 周一为一周起始：偏移 = (getDay() + 6) % 7
 */
function getWeekStart(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    const offset = (d.getDay() + 6) % 7;
    d.setDate(d.getDate() - offset);
    return d;
}

/**
 * 格式化日期 YYYY-MM-DD
 */
function formatDate(d) {
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yyyy}-${mm}-${dd}`;
}

/**
 * 格式化日期 MMDD（用于列名）
 */
function formatMonthDay(d) {
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${mm}${dd}`;
}

/**
 * 列出某年某月的所有周（按周起始日期归属月规则）
 * @param {number} year
 * @param {number} month 1~12
 * @returns {Array<{weekStart: string, weekEnd: string, label: string}>}
 */
function listWeeksInMonth(year, month) {
    const weeks = [];
    // 从该月1号所在周的周一开始遍历，直到周的起始日期超出该月
    const firstOfMonth = new Date(year, month - 1, 1);
    let cursor = getWeekStart(firstOfMonth);

    // 防御：最多遍历 10 周
    for (let i = 0; i < 10; i++) {
        const weekStart = new Date(cursor);
        const weekEnd = new Date(cursor);
        weekEnd.setDate(weekEnd.getDate() + 6);

        // 周起始日期月份 === 入参 month，则属于该月
        if (weekStart.getMonth() + 1 !== month) {
            // 若起始日已超出该月，结束
            if (weekStart > firstOfMonth && weekStart.getMonth() + 1 > month) break;
            cursor.setDate(cursor.getDate() + 7);
            continue;
        }

        weeks.push({
            weekStart: formatDate(weekStart),
            weekEnd: formatDate(weekEnd),
            label: `${formatMonthDay(weekStart)}-${formatMonthDay(weekEnd)}`
        });
        cursor.setDate(cursor.getDate() + 7);
    }
    return weeks;
}

// ==================== 数据组装 ====================

/**
 * 拉取指定周的行 + 单元格 + 缺陷单，组装成前端结构
 * @param {string} weekStart YYYY-MM-DD
 */
async function fetchWeekData(weekStart, product = '') {
    const [rows] = await pool.query(
        `SELECT id, product_code, year, week_start_date, person_code, person_name, month, sort, version_lock,
                week_plan_content, created_by, updated_by, create_time, update_time
         FROM weekly_plan_row
         WHERE week_start_date = ? AND (? IS NULL OR product_code = ?)
         ORDER BY sort DESC, id ASC`,
        [weekStart, product || null, product || null]
    );

    if (rows.length === 0) return [];

    const rowIds = rows.map(r => r.id);
    const rowIdPlaceholders = rowIds.map(() => '?').join(',');

    const [cells] = await pool.query(
        `SELECT id, row_id, day_of_week, day_plan, cards, updated_by, create_time, update_time
         FROM weekly_plan_cell
         WHERE row_id IN (${rowIdPlaceholders})
         ORDER BY row_id, day_of_week`,
        rowIds
    );

    const [issues] = await pool.query(
        `SELECT id, row_id, day_of_week, issue_no, version, severity, department, sort, created_by, create_time, update_time
         FROM weekly_plan_issue
         WHERE row_id IN (${rowIdPlaceholders})
         ORDER BY row_id, day_of_week, sort ASC, id ASC`,
        rowIds
    );

    const cellsByRow = {};
    for (const c of cells) {
        if (!cellsByRow[c.row_id]) cellsByRow[c.row_id] = {};
        let cardsArr = [];
        if (c.cards) {
            try {
                const parsed = typeof c.cards === 'string' ? JSON.parse(c.cards) : c.cards;
                if (Array.isArray(parsed)) cardsArr = parsed;
            } catch (e) {
                cardsArr = [];
            }
        }
        cellsByRow[c.row_id][String(c.day_of_week)] = {
            id: c.id,
            day_of_week: c.day_of_week,
            day_plan: c.day_plan || '',
            cards: cardsArr,
            updated_by: c.updated_by,
            update_time: c.update_time
        };
    }

    const issuesByRow = {};
    for (const it of issues) {
        if (!issuesByRow[it.row_id]) issuesByRow[it.row_id] = {};
        const dayKey = String(it.day_of_week);
        if (!issuesByRow[it.row_id][dayKey]) issuesByRow[it.row_id][dayKey] = [];
        issuesByRow[it.row_id][dayKey].push({
            id: it.id,
            issue_no: it.issue_no,
            version: it.version || '',
            severity: it.severity,
            department: it.department,
            sort: it.sort
        });
    }

    return rows.map(row => ({
        id: row.id,
        year: row.year,
        week_start_date: row.week_start_date,
        person_code: row.person_code,
        ...(row.product_code ? { product_code: row.product_code } : {}),
        person_name: !product && row.product_code ? row.person_name + ' [' + row.product_code + ']' : row.person_name,
        month: row.month,
        sort: row.sort,
        version_lock: row.version_lock,
        week_plan_content: row.week_plan_content || '',
        created_by: row.created_by,
        updated_by: row.updated_by,
        create_time: row.create_time,
        update_time: row.update_time,
        cells: groupCellsByDay(cellsByRow[row.id]),
        issues: groupIssuesByDay(issuesByRow[row.id])
    }));
}

function groupCellsByDay(map) {
    const out = {};
    for (const day of DAYS) {
        const c = map && map[String(day)];
        out[String(day)] = c || { day_of_week: day, day_plan: '', cards: [] };
    }
    return out;
}

function groupIssuesByDay(map) {
    const out = {};
    for (const day of DAYS) {
        out[String(day)] = (map && map[String(day)]) || [];
    }
    return out;
}

/**
 * 为指定周自动补齐配置中所有人员的 row（缺失才建）
 * @param {string} weekStart YYYY-MM-DD
 * @param {string} createdBy
 */
async function ensureRowsForWeek(weekStart, createdBy, product = '') {
    const personnel = getPersonnel();
    if (personnel.length === 0) return 0;

    const [existing] = await pool.query(
        'SELECT person_code FROM weekly_plan_row WHERE week_start_date = ? AND product_code = ?',
        [weekStart,product]
    );
    const existSet = new Set(existing.map(r => r.person_code));

    const weekStartDate = new Date(weekStart);
    const year = weekStartDate.getFullYear();
    const month = weekStartDate.getMonth() + 1;

    let created = 0;
    for (let i = 0; i < personnel.length; i++) {
        const p = personnel[i];
        if (existSet.has(p.code)) continue;
        const sort = (personnel.length - i) * 10;
        await pool.query(
            `INSERT INTO weekly_plan_row (product_code, year, week_start_date, person_code, person_name, month, sort, version_lock, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
            [product, year, weekStart, p.code, p.name, month, sort, createdBy, createdBy]
        );
        created++;
    }
    return created;
}

/**
 * 状态优先级（version_items 聚合时取最高，与 personal_plan.js 一致）
 */
const STATUS_PRIORITY = { block: 4, prog: 3, todo: 2, done: 1, neutral: 0 };

/**
 * 拉取该周所在月的个人月度计划数据，按 person_code 聚合
 * 用于表格2 月度计划列只读展示
 *   - okr_content：来自 personal_plan_cell，可编辑 OKR 文本
 *   - version_items：来自 test_plan_card 实时 JOIN（按 owner 工号归属），只读
 *
 * 与 personal_plan.js#buildVersionItemsMap 聚合规则一致（同版本+同类型+同事项合并 workload，
 * 取最高状态）。结果顺序：version asc, type asc, name asc。
 *
 * @param {string} weekStart
 * @returns {Promise<Object>} { "person_code": { okr_content, version_items: [{version,type,name,workload,status,status_text,card_ids}] } }
 */
async function buildMonthPlanMap(weekStart, product = '') {
    const weekStartDate = new Date(weekStart);
    const year = weekStartDate.getFullYear();
    const month = weekStartDate.getMonth() + 1;

    const [cells] = await pool.query(
        `SELECT r.person_code, pp.okr_content
         FROM personal_plan_cell pp
         JOIN personal_plan_row r ON pp.row_id = r.id
         WHERE r.year = ? AND r.product_code = ? AND pp.month = ?`,
        [year, product, month]
    );
    const out = {};
    for (const c of cells) {
        if (!out[c.person_code]) out[c.person_code] = { okr_content: '', version_items: [] };
        if (c.okr_content) out[c.person_code].okr_content = c.okr_content;
    }

    // 注入 version_items（与 personal_plan.js#buildVersionItemsMap 一致）
    // codeSet 用 16 人配置（非 personal_plan_cell 已存在记录），保证未填写 OKR 的人员也能展示版本事项
    const personnel = getPersonnel();
    const codeSet = new Set(personnel.map(p => p.code));
    if (codeSet.size === 0) return out;
    // 确保所有团队成员在 out 中都有条目
    for (const code of codeSet) {
        if (!out[code]) out[code] = { okr_content: '', version_items: [] };
    }

    const [cards] = await pool.query(
        `SELECT c.id AS card_id, ce.month, r.version, r.type, c.name, c.owner,
                c.workload, c.status, c.status_text
         FROM test_plan_card c
         JOIN test_plan_cell ce ON c.cell_id = ce.id
         JOIN test_plan_row r  ON ce.row_id = r.id
         WHERE r.year = ? AND (? IS NULL OR r.product_code = ?) AND ce.month = ?
           AND c.owner IS NOT NULL AND c.owner <> ''`,
        [year, product || null, product || null, month]
    );

    const agg = {}; // person_code -> aggKey -> item
    for (const card of cards) {
        const code = parseOwnerCode(card.owner);
        if (!code || !codeSet.has(code)) continue;

        if (!out[code].version_items.length) {
            // 占位，确保该人员有 version_items 字段（即便无卡片也是空数组）
        }

        const aggKey = `${card.version}\u0001${card.type}\u0001${card.name}`;
        if (!agg[code]) agg[code] = {};
        if (!agg[code][aggKey]) {
            agg[code][aggKey] = {
                version: card.version,
                type: card.type,
                name: card.name,
                workload: 0,
                status: 'neutral',
                status_text: card.status_text || null,
                card_ids: []
            };
        }
        const item = agg[code][aggKey];
        item.workload += Number(card.workload) || 0;
        if (card.status_text && !item.status_text) item.status_text = card.status_text;
        if ((STATUS_PRIORITY[card.status] || 0) > (STATUS_PRIORITY[item.status] || 0)) {
            item.status = card.status;
        }
        item.card_ids.push(card.card_id);
    }

    for (const code of Object.keys(agg)) {
        const items = Object.values(agg[code]);
        items.sort((a, b) =>
            a.version < b.version ? -1 : a.version > b.version ? 1
            : a.type < b.type ? -1 : a.type > b.type ? 1
            : a.name.localeCompare(b.name)
        );
        out[code].version_items = items;
    }

    return out;
}

/**
 * 拉取该周对应的 DFX 测试计划"第N周计划"卡片，按 person_code 聚合
 * 用于表格2 周计划列的只读展示部分，复用前端 renderCard 卡片样式
 *
 * 匹配规则：
 *   1. 周起始日所在 (year, month) 按"周一起日所在月"归属规则
 *   2. 用 listWeeksInMonth 找出 weekStart 在该月的序号 idx，week_seq = idx + 1
 *   3. 查 test_plan_cell WHERE month=? AND week_seq=? 关联 test_plan_card
 *   4. 用 parseOwnerCode(card.owner) 与 weekly_plan_row.person_code 匹配
 *
 * 返回结构化卡片数组，前端按 renderCard 样式渲染：
 *   [{ version, type, name, owner, workload, status, status_text }]
 *
 * @param {string} weekStart YYYY-MM-DD
 * @returns {Promise<Object>} { "person_code": [card, ...] }
 */
async function buildWeekPlanFromDfx(weekStart, product = '') {
    if (!weekStart) return {};
    const weekStartDate = new Date(weekStart);
    const year = weekStartDate.getFullYear();
    const month = weekStartDate.getMonth() + 1;

    const weeks = listWeeksInMonth(year, month);
    const wsStr = formatDate(weekStartDate);
    const idx = weeks.findIndex(w => w.weekStart === wsStr);
    if (idx < 0) return {};
    const weekSeq = idx + 1;

    const [cards] = await pool.query(
        `SELECT c.id, r.version, r.type, c.name, c.owner, c.workload, c.status, c.status_text
         FROM test_plan_card c
         JOIN test_plan_cell ce ON c.cell_id = ce.id
         JOIN test_plan_row r  ON ce.row_id = r.id
         WHERE r.year = ? AND (? IS NULL OR r.product_code = ?) AND ce.month = ? AND ce.week_seq = ?
           AND c.owner IS NOT NULL AND c.owner <> ''`,
        [year, product || null, product || null, month, weekSeq]
    );

    const out = {};
    for (const card of cards) {
        const code = parseOwnerCode(card.owner);
        if (!code) continue;
        if (!out[code]) out[code] = [];
        out[code].push({
            id: card.id,
            version: card.version,
            type: card.type,
            name: card.name,
            owner: card.owner,
            workload: card.workload,
            status: card.status,
            status_text: card.status_text
        });
    }
    return out;
}

/**
 * 把行 month_plan_content + month_plan_cards 拼成多行文本，用于 CSV/Excel export
 * 上半部分为 okr_content，下半部分为 version_items（与个人月度计划 sheet 导出一致）
 */
function monthPlanToText(row) {
    const parts = [];
    if (row.month_plan_content) parts.push(row.month_plan_content);
    if (Array.isArray(row.month_plan_cards) && row.month_plan_cards.length) {
        for (const v of row.month_plan_cards) {
            const statusLabel = v.status_text || (v.status && v.status !== 'neutral' ? v.status : '');
            const wl = v.workload == null ? 0 : v.workload;
            const line = [v.version, v.type, v.name, `${wl}人天`];
            if (statusLabel) line.push(statusLabel);
            parts.push(line.join(' · '));
        }
    }
    return parts.join('\n');
}

/**
 * 把 buildWeekPlanFromDfx 的卡片数组拼接成多行文本，用于 CSV/Excel export
 * 格式：版本·类型·name·workload人天·状态Text，多条 \n 分隔
 */
function dfxCardsToText(cards) {
    if (!Array.isArray(cards) || cards.length === 0) return '';
    return cards.map(card => {
        const parts = [card.version, card.type, card.name];
        if (card.workload != null) parts.push(`${card.workload}人天`);
        if (card.status_text) parts.push(card.status_text);
        else if (card.status && card.status !== 'neutral') parts.push(card.status);
        return parts.join(' · ');
    }).join('\n');
}

/**
 * 把 weekly_plan_cell.cards 数组拼接成多行文本，用于 CSV/Excel export
 * 格式：name · owner · workload人天 · 状态Text，多条 \n 分隔
 * 兼容：cards 为空时回退到 day_plan 文本
 */
function weeklyCardsToText(cell) {
    if (!cell) return '';
    if (Array.isArray(cell.cards) && cell.cards.length > 0) {
        return cell.cards.map(card => {
            const parts = [card.name || ''];
            if (card.owner) parts.push(card.owner);
            if (card.workload != null && card.workload !== '') parts.push(`${card.workload}人天`);
            if (card.status === 'done') parts.push('已完成');
            else if (card.status === 'block') parts.push('阻塞');
            else if (card.status === 'prog') parts.push((card.status_text || '').replace(/^◐\s*/, '') || '进行中');
            else if (card.status === 'todo') parts.push('待办');
            if (card.remark) parts.push(`备注:${card.remark}`);
            return parts.filter(Boolean).join(' · ');
        }).join('\n');
    }
    return cell.day_plan || '';
}

// ==================== 路由 ====================

/**
 * 查询人员列表（复用 personal_plan 配置）
 * GET /api/weekly-plan/personnel
 */
router.get('/api/weekly-plan/personnel', (req, res) => {
    try {
        res.json({
            data: getPersonnel(),
            severities: SEVERITIES,
            departments: DEPARTMENTS
        });
    } catch (error) {
        log.error('[WeeklyPlan] 获取人员列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 列出某年某月的所有周
 * GET /api/weekly-plan/weeks?year=2026&month=7
 */
router.get('/api/weekly-plan/weeks', (req, res) => {
    try {
        const { year, month } = req.query;
        const y = year ? parseInt(year) : new Date().getFullYear();
        const m = month ? parseInt(month) : (new Date().getMonth() + 1);
        if (isNaN(y) || isNaN(m) || m < 1 || m > 12) {
            return res.status(400).json({ error: 'year/month 参数非法' });
        }
        const weeks = listWeeksInMonth(y, m);

        // 标记当前周
        const today = new Date();
        const currentWeekStart = formatDate(getWeekStart(today));
        res.json({
            data: weeks,
            current_week_start: currentWeekStart,
            day_names: DAY_NAMES
        });
    } catch (error) {
        log.error('[WeeklyPlan] 列出周失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 查询某周的所有人员数据
 * GET /api/weekly-plan/list?weekStart=2026-07-07
 * 自动补齐缺失人员行
 * 表格2 月度计划列由后端 JOIN personal_plan_cell 注入（只读）
 */
router.get('/api/weekly-plan/list', async (req, res) => {
    try {
        const { weekStart } = req.query;
        if (!weekStart) return res.status(400).json({ error: 'weekStart 参数必填 (YYYY-MM-DD)' });

        // 校验日期格式
        const d = new Date(weekStart);
        if (isNaN(d.getTime())) return res.status(400).json({ error: 'weekStart 格式非法' });
        // 归一化到周一
        const normalized = formatDate(getWeekStart(d));

        const createdBy = getEmployeeId(req);
        try {
            await ensureRowsForWeek(normalized, createdBy, req.productCode || '');
        } catch (e) {
            log.warn('[WeeklyPlan] 自动补齐人员行失败:', e.message);
        }

        const data = await fetchWeekData(normalized, req.productCode || '');

        // 注入月度计划列（只读）：okr_content 文本 + version_items 卡片汇总
        let monthPlanMap = new Map();
        try {
            monthPlanMap = await mapsForProducts(data, product => buildMonthPlanMap(normalized, product));
        } catch (e) {
            log.error('[WeeklyPlan] 拉取月度计划失败:', e.message);
        }
        for (const row of data) {
            const mp = monthPlanMap.get(row.product_code || '')?.[row.person_code] || {};
            row.month_plan_content = mp.okr_content || '';
            row.month_plan_cards = mp.version_items || [];
        }

        // 注入 DFX 周计划列（只读）
        let dfxWeekMap = new Map();
        try {
            dfxWeekMap = await mapsForProducts(data, product => buildWeekPlanFromDfx(normalized, product));
        } catch (e) {
            log.error('[WeeklyPlan] 拉取 DFX 周计划失败:', e.message);
        }
        for (const row of data) {
            row.dfx_week_plan_content = dfxWeekMap.get(row.product_code || '')?.[row.person_code] || '';
        }

        res.json({ data });
    } catch (error) {
        log.error('[WeeklyPlan] 获取列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 批量保存单元格（按行）
 * PUT /api/weekly-plan/cell
 * Body: { row_id, version_lock, week_plan_content?, cells: { "1": { day_plan }, ... } }
 * 乐观锁：成功后 version_lock +1
 */
router.put('/api/weekly-plan/cell', async (req, res) => {
    let conn;
    try {
        const { row_id, version_lock, week_plan_content, cells } = req.body || {};
        if (!row_id) return res.status(400).json({ error: 'row_id 必填' });
        if (version_lock === undefined || version_lock === null) {
            return res.status(400).json({ error: 'version_lock 必填' });
        }
        const rowId = parseInt(row_id);
        if (isNaN(rowId)) return res.status(400).json({ error: 'row_id 必须是整数' });

        const cellPayload = cells && typeof cells === 'object' ? cells : {};
        for (const dk of Object.keys(cellPayload)) {
            const day = parseInt(dk);
            if (!DAYS.includes(day)) return res.status(400).json({ error: `星期非法: ${dk}` });
            const c = cellPayload[dk] || {};
            if (c.day_plan !== undefined && c.day_plan !== null && String(c.day_plan).length > 16000) {
                return res.status(400).json({ error: `${day}日计划超过 16000 字符` });
            }
            if (c.cards !== undefined && c.cards !== null) {
                if (!Array.isArray(c.cards)) {
                    return res.status(400).json({ error: `${day}日 cards 必须为数组` });
                }
                try {
                    const cardsJson = JSON.stringify(c.cards);
                    if (cardsJson.length > 16000) {
                        return res.status(400).json({ error: `${day}日 cards 超过 16000 字符` });
                    }
                } catch (e) {
                    return res.status(400).json({ error: `${day}日 cards 序列化失败: ${e.message}` });
                }
            }
        }

        if (week_plan_content !== undefined && week_plan_content !== null
            && String(week_plan_content).length > 16000) {
            return res.status(400).json({ error: '周计划内容超过 16000 字符' });
        }

        conn = await pool.getConnection();
        await conn.beginTransaction();

        const [rows] = await conn.query(
            'SELECT version_lock FROM weekly_plan_row WHERE id = ? AND (? IS NULL OR product_code = ?) FOR UPDATE',
            [rowId, req.productCode || null, req.productCode || null]
        );
        if (rows.length === 0) {
            await conn.rollback(); conn.release();
            const err = new Error('行不存在'); err.code = 'NOT_FOUND'; throw err;
        }
        if (parseInt(version_lock) !== parseInt(rows[0].version_lock)) {
            await conn.rollback(); conn.release();
            const err = new Error('数据已被他人修改，请刷新后重试'); err.code = 'VERSION_CONFLICT'; throw err;
        }

        const updatedBy = getEmployeeId(req);

        // 更新 week_plan_content（仅当传入）
        if (week_plan_content !== undefined && week_plan_content !== null) {
            await conn.query(
                'UPDATE weekly_plan_row SET week_plan_content = ?, updated_by = ? WHERE id = ?',
                [String(week_plan_content), updatedBy, rowId]
            );
        }

        let savedCells = 0;
        for (const dk of Object.keys(cellPayload)) {
            const day = parseInt(dk);
            const c = cellPayload[dk] || {};
            const dayPlan = c.day_plan === undefined ? null : String(c.day_plan);
            const cardsJson = c.cards === undefined ? null : (c.cards === null ? null : JSON.stringify(c.cards));
            await conn.query(
                `INSERT INTO weekly_plan_cell (row_id, day_of_week, day_plan, cards, updated_by)
                 VALUES (?, ?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE day_plan = VALUES(day_plan), cards = VALUES(cards), updated_by = VALUES(updated_by)`,
                [rowId, day, dayPlan, cardsJson, updatedBy]
            );
            savedCells++;
        }

        await conn.query(
            'UPDATE weekly_plan_row SET version_lock = version_lock + 1, update_time = NOW(), updated_by = ? WHERE id = ?',
            [updatedBy, rowId]
        );
        const [updated] = await conn.query(
            'SELECT version_lock FROM weekly_plan_row WHERE id = ?',
            [rowId]
        );

        await conn.commit();
        conn.release();
        log.info(`[WeeklyPlan] 保存单元格成功: row=${rowId}, cells=${savedCells}`);
        res.json({ success: true, version_lock: updated[0].version_lock });
    } catch (error) {
        if (conn) { try { await conn.rollback(); } catch (_) {} try { conn.release(); } catch (_) {} }
        log.error('[WeeklyPlan] 保存单元格失败:', error.message);
        if (error.code === 'NOT_FOUND') return res.status(404).json({ error: error.message });
        if (error.code === 'VERSION_CONFLICT') return res.status(409).json({ error: error.message });
        res.status(500).json({ error: error.message });
    }
});

/**
 * 新增缺陷单条目
 * POST /api/weekly-plan/issue
 * Body: { row_id, day_of_week, issue_no, version, severity, department }
 */
router.post('/api/weekly-plan/issue', async (req, res) => {
    let conn;
    try {
        const { row_id, day_of_week, issue_no, version, severity, department } = req.body || {};
        if (!row_id) return res.status(400).json({ error: 'row_id 必填' });
        if (!issue_no || String(issue_no).trim() === '') return res.status(400).json({ error: '缺陷单号必填' });
        const day = parseInt(day_of_week);
        if (!DAYS.includes(day)) return res.status(400).json({ error: 'day_of_week 必须 1~7' });
        const sev = SEVERITIES.includes(severity) ? severity : 'P3';
        const dep = DEPARTMENTS.includes(department) ? department : '其他';

        const createdBy = getEmployeeId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        // 校验 row 存在
        const [rows] = await conn.query(
            'SELECT id, version_lock FROM weekly_plan_row WHERE id = ? AND (? IS NULL OR product_code = ?) FOR UPDATE',
            [parseInt(row_id), req.productCode || null, req.productCode || null]
        );
        if (rows.length === 0) {
            await conn.rollback(); conn.release();
            return res.status(404).json({ error: '行不存在' });
        }

        // 取当前 max(sort)
        const [maxRows] = await conn.query(
            'SELECT COALESCE(MAX(sort), 0) AS max_sort FROM weekly_plan_issue WHERE row_id = ? AND day_of_week = ?',
            [parseInt(row_id), day]
        );
        const nextSort = (maxRows[0].max_sort || 0) + 10;

        const [r] = await conn.query(
            `INSERT INTO weekly_plan_issue (row_id, day_of_week, issue_no, version, severity, department, sort, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [parseInt(row_id), day, String(issue_no).trim(), version !== undefined && version !== null ? String(version).trim() : null, sev, dep, nextSort, createdBy]
        );

        // 更新 row 的 updated_by（不动 version_lock，缺陷单编辑不抢锁）
        await conn.query(
            'UPDATE weekly_plan_row SET update_time = NOW(), updated_by = ? WHERE id = ?',
            [createdBy, parseInt(row_id)]
        );

        await conn.commit();
        conn.release();
        log.info(`[WeeklyPlan] 新增缺陷单: id=${r.insertId}, row=${row_id}, day=${day}`);
        res.json({ success: true, id: r.insertId });
    } catch (error) {
        if (conn) { try { await conn.rollback(); } catch (_) {} try { conn.release(); } catch (_) {} }
        log.error('[WeeklyPlan] 新增缺陷单失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 修改缺陷单条目
 * PUT /api/weekly-plan/issue/:id
 * Body: { issue_no?, version?, severity?, department? }
 */
router.put('/api/weekly-plan/issue/:id', async (req, res) => {
    let conn;
    try {
        const id = parseInt(req.params.id);
        if (isNaN(id)) return res.status(400).json({ error: 'id 非法' });
        const { issue_no, version, severity, department } = req.body || {};

        const sets = [];
        const params = [];
        if (issue_no !== undefined && issue_no !== null) {
            if (String(issue_no).trim() === '') return res.status(400).json({ error: '缺陷单号不能为空' });
            sets.push('issue_no = ?');
            params.push(String(issue_no).trim());
        }
        if (version !== undefined && version !== null) {
            sets.push('version = ?');
            params.push(String(version).trim());
        }
        if (severity !== undefined && severity !== null) {
            if (!SEVERITIES.includes(severity)) return res.status(400).json({ error: 'severity 非法' });
            sets.push('severity = ?');
            params.push(severity);
        }
        if (department !== undefined && department !== null) {
            if (!DEPARTMENTS.includes(department)) return res.status(400).json({ error: 'department 非法' });
            sets.push('department = ?');
            params.push(department);
        }
        if (sets.length === 0) return res.status(400).json({ error: '未提供更新字段' });
        params.push(id);

        conn = await pool.getConnection();
        await conn.beginTransaction();
        const [r] = await conn.query(
            `UPDATE weekly_plan_issue SET ${sets.join(', ')} WHERE id = ? AND row_id IN (SELECT id FROM weekly_plan_row WHERE (? IS NULL OR product_code = ?))`,
            [...params, req.productCode || null, req.productCode || null]
        );
        if (r.affectedRows === 0) {
            await conn.rollback(); conn.release();
            return res.status(404).json({ error: '缺陷单不存在' });
        }
        await conn.commit();
        conn.release();
        log.info(`[WeeklyPlan] 修改缺陷单: id=${id}`);
        res.json({ success: true });
    } catch (error) {
        if (conn) { try { await conn.rollback(); } catch (_) {} try { conn.release(); } catch (_) {} }
        log.error('[WeeklyPlan] 修改缺陷单失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 删除缺陷单条目
 * DELETE /api/weekly-plan/issue/:id
 */
router.delete('/api/weekly-plan/issue/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        if (isNaN(id)) return res.status(400).json({ error: 'id 非法' });
        const [r] = await pool.query('DELETE FROM weekly_plan_issue WHERE id = ? AND row_id IN (SELECT id FROM weekly_plan_row WHERE (? IS NULL OR product_code = ?))', [id, req.productCode || null, req.productCode || null]);
        if (r.affectedRows === 0) return res.status(404).json({ error: '缺陷单不存在' });
        log.info(`[WeeklyPlan] 删除缺陷单: id=${id}`);
        res.json({ success: true });
    } catch (error) {
        log.error('[WeeklyPlan] 删除缺陷单失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== CSV 导出 ====================

const WP_EXPORT_HEADERS = ['人员', '日期', '严重程度', '开发部门', '缺陷单号', '版本号', '周计划', '当日计划', '月度计划', 'DFX周计划'];

function csvEscape(value) {
    if (value === null || value === undefined) return '';
    const s = String(value);
    if (/[",\r\n\t]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}

/**
 * 导出 CSV
 * GET /api/weekly-plan/export?weekStart=2026-07-07
 */
router.get('/api/weekly-plan/export', async (req, res) => {
    try {
        const { weekStart } = req.query;
        if (!weekStart) return res.status(400).json({ error: 'weekStart 参数必填' });
        const d = new Date(weekStart);
        if (isNaN(d.getTime())) return res.status(400).json({ error: 'weekStart 格式非法' });
        const normalized = formatDate(getWeekStart(d));

        const data = await fetchWeekData(normalized, req.productCode || '');
        let monthPlanMap = new Map();
        try { monthPlanMap = await mapsForProducts(data, product => buildMonthPlanMap(normalized, product)); } catch (e) { log.warn('[周计划] 取月度计划失败 ' + normalized + ': ' + e.message); }
        for (const row of data) {
            const mp = monthPlanMap.get(row.product_code || '')?.[row.person_code] || {};
            row.month_plan_content = mp.okr_content || '';
            row.month_plan_cards = mp.version_items || [];
        }

        let dfxWeekMap = new Map();
        try { dfxWeekMap = await mapsForProducts(data, product => buildWeekPlanFromDfx(normalized, product)); } catch (e) { log.warn('[周计划] 取DFX周计划失败 ' + normalized + ': ' + e.message); }
        for (const row of data) row.dfx_week_plan_content = dfxWeekMap.get(row.product_code || '')?.[row.person_code] || [];

        const out = [];
        for (const row of data) {
            for (const day of DAYS) {
                const cell = (row.cells && row.cells[String(day)]) || {};
                const issues = (row.issues && row.issues[String(day)]) || [];
                const dateLabel = `${normalized} ${DAY_NAMES[day]}`;
                const monthPlanText = monthPlanToText(row);
                if (issues.length === 0) {
                    out.push([
                        `${row.person_name}(${row.person_code})`,
                        dateLabel,
                        '', '', '', '',
                        row.week_plan_content || '',
                        weeklyCardsToText(cell),
                        monthPlanText,
                        dfxCardsToText(row.dfx_week_plan_content)
                    ]);
                } else {
                    for (const it of issues) {
                        out.push([
                            `${row.person_name}(${row.person_code})`,
                            dateLabel,
                            it.severity,
                            it.department,
                            it.issue_no,
                            it.version || '',
                            row.week_plan_content || '',
                            weeklyCardsToText(cell),
                            monthPlanText,
                            dfxCardsToText(row.dfx_week_plan_content)
                        ]);
                    }
                }
            }
        }
        const csvText = [WP_EXPORT_HEADERS, ...out].map(r => r.map(csvEscape).join(',')).join('\r\n');
        const bom = '\uFEFF';
        const filename = `weekly-plan-${normalized}.csv`;
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
        res.send(bom + csvText);
        log.info(`[WeeklyPlan] 导出 CSV: rows=${data.length}, week=${normalized}`);
    } catch (error) {
        log.error('[WeeklyPlan] 导出 CSV 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

function xlsEscape(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/\n/g, '<br>');
}

/**
 * 导出 XLS（HTML 伪 xls，两个表格分开）
 * GET /api/weekly-plan/export-xls?weekStart=2026-07-07
 */
router.get('/api/weekly-plan/export-xls', async (req, res) => {
    try {
        const { weekStart } = req.query;
        if (!weekStart) return res.status(400).json({ error: 'weekStart 参数必填' });
        const d = new Date(weekStart);
        if (isNaN(d.getTime())) return res.status(400).json({ error: 'weekStart 格式非法' });
        const normalized = formatDate(getWeekStart(d));

        const data = await fetchWeekData(normalized, req.productCode || '');
        let monthPlanMap = new Map();
        try { monthPlanMap = await mapsForProducts(data, product => buildMonthPlanMap(normalized, product)); } catch (e) { log.warn('[周计划] 取月度计划失败 ' + normalized + ': ' + e.message); }
        for (const row of data) {
            const mp = monthPlanMap.get(row.product_code || '')?.[row.person_code] || {};
            row.month_plan_content = mp.okr_content || '';
            row.month_plan_cards = mp.version_items || [];
        }

        let dfxWeekMap = new Map();
        try { dfxWeekMap = await mapsForProducts(data, product => buildWeekPlanFromDfx(normalized, product)); } catch (e) { log.warn('[周计划] 取DFX周计划失败 ' + normalized + ': ' + e.message); }
        for (const row of data) row.dfx_week_plan_content = dfxWeekMap.get(row.product_code || '')?.[row.person_code] || '';

        const weekStartD = new Date(normalized);
        const weekEndD = new Date(weekStartD); weekEndD.setDate(weekEndD.getDate() + 6);
        const titleRange = `${formatMonthDay(weekStartD)}-${formatMonthDay(weekEndD)}`;
        const titleMonth = weekStartD.getMonth() + 1;
        const titleYear = weekStartD.getFullYear();
        const titleText = `周计划 ${titleYear}年${titleMonth}月 ${titleRange}`;

        const dayHeaders = DAYS.map(day => {
            const dd = new Date(weekStartD); dd.setDate(dd.getDate() + day - 1);
            return `${formatMonthDay(dd)} ${DAY_NAMES[day]}`;
        });

        let html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">';
        html += '<head><meta charset="utf-8"><style>';
        html += 'td,th{font-family:"Microsoft YaHei",sans-serif;font-size:11px;vertical-align:middle;}';
        html += 'th{background:#4a5568;color:#fff;font-weight:700;text-align:center;padding:8px 10px;border:1px solid #2d3748;white-space:nowrap;}';
        html += 'td{padding:6px 10px;border:1px solid #dfe3e8;white-space:pre-wrap;word-break:break-word;line-height:1.5;color:#1f2d3d;text-align:left;}';
        html += '.title{font-size:16px;font-weight:bold;padding:10px 0;}';
        html += '</style></head><body>';
        html += `<div class="title">${xlsEscape(titleText)}</div>`;

        // 表格1：缺陷单
        html += '<h3>表格1 缺陷单</h3>';
        html += '<table border="1" cellspacing="0" cellpadding="0" style="border-collapse:collapse">';
        html += '<thead><tr><th>人员</th>';
        for (const h of dayHeaders) html += `<th>${xlsEscape(h)}</th>`;
        html += '</tr></thead><tbody>';
        for (const row of data) {
            html += '<tr>';
            html += `<td>${xlsEscape(`${row.person_name}(${row.person_code})`)}</td>`;
            for (const day of DAYS) {
                const issues = (row.issues && row.issues[String(day)]) || [];
                const cell = issues.length === 0
                    ? ''
                    : issues.map(it => `${xlsEscape(it.issue_no)}${it.version ? `（${xlsEscape(it.version)}）` : ''} [${xlsEscape(it.severity)}] ${xlsEscape(it.department)}`).join('<br>');
                html += `<td>${cell}</td>`;
            }
            html += '</tr>';
        }
        html += '</tbody></table>';

        // 表格2：今日计划
        html += '<h3 style="margin-top:20px">表格2 今日计划/进展</h3>';
        html += '<table border="1" cellspacing="0" cellpadding="0" style="border-collapse:collapse">';
        html += '<thead><tr><th>人员</th><th>月度计划</th><th>周计划</th><th>DFX周计划</th>';
        for (const h of dayHeaders) html += `<th>${xlsEscape(h)}</th>`;
        html += '</tr></thead><tbody>';
        for (const row of data) {
            html += '<tr>';
            html += `<td>${xlsEscape(`${row.person_name}(${row.person_code})`)}</td>`;
            html += `<td>${xlsEscape(monthPlanToText(row))}</td>`;
            html += `<td>${xlsEscape(row.week_plan_content || '')}</td>`;
            html += `<td>${xlsEscape(dfxCardsToText(row.dfx_week_plan_content))}</td>`;
            for (const day of DAYS) {
                const cell = (row.cells && row.cells[String(day)]) || {};
                html += `<td>${xlsEscape(weeklyCardsToText(cell))}</td>`;
            }
            html += '</tr>';
        }
        html += '</tbody></table>';

        html += '</body></html>';

        const filename = `weekly-plan-${normalized}.xls`;
        res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
        res.send(html);
        log.info(`[WeeklyPlan] 导出 XLS: rows=${data.length}, week=${normalized}`);
    } catch (error) {
        log.error('[WeeklyPlan] 导出 XLS 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

module.exports = { init, router };
