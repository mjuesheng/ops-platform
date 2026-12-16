const { mapsForProducts } = require('./plan_product');
/**
 * 个人月度计划 API 模块
 *
 * 表结构：
 *   personal_plan_row  : 年份 × 人员（一行）
 *   personal_plan_cell: 行 × 月份（一个单元格，okr_content 存 OKR 正文，version_content 保留列由后端实时 JOIN 注入 version_items）
 *
 * 共用 test_plan_year_config 表（按 year 共享可见月份配置）
 * 共用 GET /api/test-plan/year-config 接口
 *
 * 乐观锁：personal_plan_row.version_lock，每次保存单元格 +1
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const log = logger.createLogger('personal_plan');
const config = require('../../config');
const { parseOwnerCode } = require('../utils/owner');

let pool = null;
let externalService = null;

function init(dbPool, hardwareDbPool, extService) {
    pool = dbPool;
    externalService = extService;
    return router;
}

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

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
 * 获取配置中的 16 人列表
 * @returns {Array<{code:string,name:string}>}
 */
function getPersonnel() {
    const cfg = config.loadPersonalPlanConfig();
    return Array.isArray(cfg.personnel) ? cfg.personnel : [];
}

/**
 * 获取配置中的内容模板
 * @returns {string}
 */
function getContentTemplate() {
    const cfg = config.loadPersonalPlanConfig();
    return cfg.content_template || '';
}

// ==================== 数据组装 ====================

/**
 * 批量拉取行 + 单元格，按 row_id / month 聚合
 * @param {Object} filters - { year, months }
 */
async function fetchRowsWithCells(filters = {}) {
    const { year, months } = filters;

    let whereClause = 'WHERE (? IS NULL OR product_code = ?)';
    const params = [filters.productCode || null, filters.productCode || null];
    if (year !== undefined && year !== null && year !== '') {
        whereClause += ' AND year = ?';
        params.push(parseInt(year));
    }

    const [rows] = await pool.query(
        `SELECT id, product_code, year, person_code, person_name, sort, version_lock,
                created_by, updated_by, create_time, update_time
         FROM personal_plan_row ${whereClause}
         ORDER BY sort DESC, id ASC`,
        params
    );

    if (rows.length === 0) return [];

    const rowIds = rows.map(r => r.id);
    const rowIdPlaceholders = rowIds.map(() => '?').join(',');

    let cellWhere = `WHERE row_id IN (${rowIdPlaceholders})`;
    const cellParams = [...rowIds];
    if (months && Array.isArray(months) && months.length > 0) {
        const monthPlaceholders = months.map(() => '?').join(',');
        cellWhere += ` AND month IN (${monthPlaceholders})`;
        cellParams.push(...months.map(m => parseInt(m)));
    }

    const [cells] = await pool.query(
        `SELECT id, row_id, month, okr_content, updated_by, create_time, update_time
         FROM personal_plan_cell ${cellWhere}
         ORDER BY row_id, month`,
        cellParams
    );

    const cellsByRow = {};
    for (const cell of cells) {
        if (!cellsByRow[cell.row_id]) cellsByRow[cell.row_id] = {};
        cellsByRow[cell.row_id][String(cell.month)] = {
            id: cell.id,
            month: cell.month,
            okr_content: cell.okr_content || '',
            updated_by: cell.updated_by,
            update_time: cell.update_time
        };
    }

    return rows.map(row => ({
        id: row.id,
        year: row.year,
        person_code: row.person_code,
        ...(row.product_code ? { product_code: row.product_code } : {}),
        person_name: !filters.productCode && row.product_code ? row.person_name + ' [' + row.product_code + ']' : row.person_name,
        sort: row.sort,
        version_lock: row.version_lock,
        created_by: row.created_by,
        updated_by: row.updated_by,
        create_time: row.create_time,
        update_time: row.update_time,
        cells: cellsByRow[row.id] || {}
    }));
}

// parseOwnerCode 已抽到 Service/utils/owner.js，本文件顶部已 require

/**
 * 状态优先级（聚合时取最高）
 */
const STATUS_PRIORITY = { block: 4, prog: 3, todo: 2, done: 1, neutral: 0 };

/**
 * 批量拉取 DFX 卡片并按 (person_code, month) 聚合成 version_items
 * @param {number} year
 * @param {number[]} months
 * @param {Array<{person_code:string}>} personnelRows
 * @returns {Promise<Object>} { "person_code": { "6": [ {version,type,name,workload,status,status_text,card_ids} ], ... } }
 */
async function buildVersionItemsMap(year, months, personnelRows, product = '') {
    if (!personnelRows.length || !months.length) return {};
    const codeSet = new Set(personnelRows.map(r => r.person_code));

    let monthClause = 'TRUE';
    const params = [parseInt(year), product || null, product || null];
    if (months.length < 12) {
        const placeholders = months.map(() => '?').join(',');
        monthClause = `ce.month IN (${placeholders})`;
        params.push(...months.map(m => parseInt(m)));
    }

    const [cards] = await pool.query(
        `SELECT c.id AS card_id, ce.month, r.version, r.type, c.name, c.owner,
                c.workload, c.status, c.status_text
         FROM test_plan_card c
         JOIN test_plan_cell ce ON c.cell_id = ce.id
         JOIN test_plan_row r  ON ce.row_id = r.id
         WHERE r.year = ? AND (? IS NULL OR r.product_code = ?) AND ${monthClause}
           AND c.owner IS NOT NULL AND c.owner <> ''`,
        params
    );

    const out = {};
    for (const card of cards) {
        const code = parseOwnerCode(card.owner);
        if (!code || !codeSet.has(code)) continue;

        const monthKey = String(card.month);
        if (!out[code]) out[code] = {};
        if (!out[code][monthKey]) out[code][monthKey] = {};

        const aggKey = `${card.version}\u0001${card.type}\u0001${card.name}`;
        if (!out[code][monthKey][aggKey]) {
            out[code][monthKey][aggKey] = {
                version: card.version,
                type: card.type,
                name: card.name,
                workload: 0,
                status: 'neutral',
                status_text: card.status_text || null,
                card_ids: []
            };
        }
        const item = out[code][monthKey][aggKey];
        item.workload += Number(card.workload) || 0;
        if (card.status_text && !item.status_text) item.status_text = card.status_text;
        if ((STATUS_PRIORITY[card.status] || 0) > (STATUS_PRIORITY[item.status] || 0)) {
            item.status = card.status;
        }
        item.card_ids.push(card.card_id);
    }

    const result = {};
    for (const code of Object.keys(out)) {
        result[code] = {};
        for (const mk of Object.keys(out[code])) {
            const items = Object.values(out[code][mk]);
            items.sort((a, b) =>
                a.version < b.version ? -1 : a.version > b.version ? 1
                : a.type < b.type ? -1 : a.type > b.type ? 1
                : a.name.localeCompare(b.name)
            );
            result[code][mk] = items;
        }
    }
    return result;
}

/**
 * 为指定 year 自动补齐配置中所有人员的 row（缺失才建）
 * @param {number} year
 * @param {string} createdBy
 * @returns {Promise<number>} 新建数量
 */
async function ensureRowsForYear(year, createdBy, product = '') {
    const personnel = getPersonnel();
    if (personnel.length === 0) return 0;

    const [existing] = await pool.query(
        'SELECT person_code FROM personal_plan_row WHERE year = ? AND product_code = ?',
        [year,product]
    );
    const existSet = new Set(existing.map(r => r.person_code));

    let created = 0;
    // sort: 按 personnel 顺序倒序（越靠前 sort 越大），保证列表顺序稳定
    for (let i = 0; i < personnel.length; i++) {
        const p = personnel[i];
        if (existSet.has(p.code)) continue;
        const sort = (personnel.length - i) * 10;
        await pool.query(
            `INSERT INTO personal_plan_row (product_code, year, person_code, person_name, sort, version_lock, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, 0, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
            [product, year, p.code, p.name, sort, createdBy, createdBy]
        );
        created++;
    }
    return created;
}

// ==================== 路由 ====================

/**
 * 查询人员列表
 * GET /api/personal-plan/personnel
 */
router.get('/api/personal-plan/personnel', (req, res) => {
    try {
        res.json({ data: getPersonnel(), content_template: getContentTemplate() });
    } catch (error) {
        log.error('[PersonalPlan] 获取人员列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 查询年度计划列表
 * GET /api/personal-plan/list?year=2026&months=6,7
 * 自动补齐缺失人员行（仅当前 year）
 */
router.get('/api/personal-plan/list', async (req, res) => {
    try {
        const { year, months } = req.query;
        const filters = { productCode: req.productCode || '' };
        if (year !== undefined && year !== null && year !== '') {
            const parsedYear = parseInt(year);
            if (isNaN(parsedYear)) return res.status(400).json({ error: 'year 参数必须是整数' });
            filters.year = parsedYear;
        } else {
            filters.year = new Date().getFullYear();
        }
        if (months) {
            filters.months = String(months).split(',').map(m => parseInt(m)).filter(m => MONTHS.includes(m));
        }

        // 当前用户作为创建者（补齐用）
        const createdBy = getEmployeeId(req);
        // 自动补齐人员行（不影响已有数据）
        try {
            await ensureRowsForYear(filters.year, createdBy, req.productCode || '');
        } catch (e) {
            log.warn('[PersonalPlan] 自动补齐人员行失败:', e.message);
        }

        const data = await fetchRowsWithCells(filters);

        // 注入 version_items（实时 JOIN test_plan_card）
        let versionMap = new Map();
        try {
            const months = (filters.months && filters.months.length > 0)
                ? filters.months
                : MONTHS.slice();
            versionMap = await mapsForProducts(data, product => buildVersionItemsMap(filters.year, months, data, product));
        } catch (e) {
            log.error('[PersonalPlan] 构建版本事项汇总失败:', e.message);
            // 失败时返回空 version_items，不阻断 OKR 区
        }
        for (const row of data) {
            const rowMap = versionMap.get(row.product_code || '')?.[row.person_code] || {};
            if (!row.cells) row.cells = {};
            // 先把 rowMap 中存在但 row.cells 缺失的月份 cell 补齐（无 okr_content，仅展示版本事项）
            for (const mk of Object.keys(rowMap)) {
                if (!row.cells[mk]) {
                    row.cells[mk] = {
                        id: null,
                        month: parseInt(mk),
                        okr_content: '',
                        version_items: rowMap[mk],
                        updated_by: null,
                        update_time: null
                    };
                }
            }
            for (const mk of Object.keys(row.cells)) {
                row.cells[mk].version_items = rowMap[mk] || [];
            }
        }

        res.json({ data });
    } catch (error) {
        log.error('[PersonalPlan] 获取列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 批量保存单元格（按行）
 * PUT /api/personal-plan/cell
 * Body: { row_id, version_lock, cells: { "1": { okr_content }, "2": { okr_content } } }
 * 显式忽略 version_content / version_items 字段，不允许通过此接口写入
 * 乐观锁校验，成功后 version_lock +1
 */
router.put('/api/personal-plan/cell', async (req, res) => {
    let conn;
    try {
        const { row_id, version_lock, cells } = req.body || {};
        if (!row_id) return res.status(400).json({ error: 'row_id 必填' });
        if (version_lock === undefined || version_lock === null) {
            return res.status(400).json({ error: 'version_lock 必填' });
        }
        const rowId = parseInt(row_id);
        if (isNaN(rowId)) return res.status(400).json({ error: 'row_id 必须是整数' });

        const cellPayload = cells && typeof cells === 'object' ? cells : {};
        // 校验月份
        for (const mk of Object.keys(cellPayload)) {
            const m = parseInt(mk);
            if (!MONTHS.includes(m)) return res.status(400).json({ error: `月份非法: ${mk}` });
            const c = cellPayload[mk] || {};
            if (c.okr_content !== undefined && c.okr_content !== null && String(c.okr_content).length > 16000) {
                return res.status(400).json({ error: `${m}月内容超过 16000 字符` });
            }
            // 显式忽略 version_content / version_items 字段，不允许通过此接口写入
        }

        conn = await pool.getConnection();
        await conn.beginTransaction();

        // 乐观锁校验（FOR UPDATE：并发事务串行化，避免快照读绕过 version_lock 校验）
        const [rows] = await conn.query(
            'SELECT version_lock FROM personal_plan_row WHERE id = ? AND (? IS NULL OR product_code = ?) FOR UPDATE',
            [rowId, req.productCode || null, req.productCode || null]
        );
        if (rows.length === 0) {
            await conn.rollback(); conn.release();
            const err = new Error('行不存在'); err.code = 'NOT_FOUND';
            throw err;
        }
        if (parseInt(version_lock) !== parseInt(rows[0].version_lock)) {
            await conn.rollback(); conn.release();
            const err = new Error('数据已被他人修改，请刷新后重试'); err.code = 'VERSION_CONFLICT';
            throw err;
        }

        const updatedBy = getEmployeeId(req);
        let savedCells = 0;
        for (const mk of Object.keys(cellPayload)) {
            const month = parseInt(mk);
            const c = cellPayload[mk] || {};
            const okrContent = c.okr_content === undefined ? null : String(c.okr_content);

            // upsert（只写 okr_content 列；version_content 列不允许通过此接口写入）
            const [r] = await conn.query(
                `INSERT INTO personal_plan_cell (row_id, month, okr_content, updated_by)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE okr_content = VALUES(okr_content), updated_by = VALUES(updated_by)`,
                [rowId, month, okrContent, updatedBy]
            );
            savedCells++;
        }

        // 更新乐观锁
        await conn.query(
            'UPDATE personal_plan_row SET version_lock = version_lock + 1, update_time = NOW(), updated_by = ? WHERE id = ?',
            [updatedBy, rowId]
        );
        const [updated] = await conn.query(
            'SELECT version_lock FROM personal_plan_row WHERE id = ?',
            [rowId]
        );

        await conn.commit();
        conn.release();

        log.info(`[PersonalPlan] 保存单元格成功: row=${rowId}, cells=${savedCells}`);
        res.json({ success: true, version_lock: updated[0].version_lock });
    } catch (error) {
        if (conn) { try { await conn.rollback(); } catch (_) {} try { conn.release(); } catch (_) {} }
        log.error('[PersonalPlan] 保存单元格失败:', error.message);
        if (error.code === 'NOT_FOUND') return res.status(404).json({ error: error.message });
        if (error.code === 'VERSION_CONFLICT') return res.status(409).json({ error: error.message });
        res.status(500).json({ error: error.message });
    }
});

// ==================== CSV 导出/导入 ====================

const PP_EXPORT_HEADERS = ['人员', '月份', 'OKR事项', '版本事项'];
const PP_IMPORT_TEMPLATE_HEADERS = ['人员', '月份', 'OKR事项'];

function csvEscape(value) {
    if (value === null || value === undefined) return '';
    const s = String(value);
    if (/[",\r\n\t]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
}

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
 * 导出 CSV
 * GET /api/personal-plan/export?year=2026&months=6,7
 */
router.get('/api/personal-plan/export', async (req, res) => {
    try {
        const { year, months } = req.query;
        const filters = { productCode: req.productCode || '' };
        if (year) {
            const py = parseInt(year);
            if (isNaN(py)) return res.status(400).json({ error: 'year 参数必须是整数' });
            filters.year = py;
        } else {
            filters.year = new Date().getFullYear();
        }
        if (months) {
            filters.months = String(months).split(',').map(m => parseInt(m)).filter(m => MONTHS.includes(m));
        }

        const data = await fetchRowsWithCells(filters);

        // 注入 version_items（实时 JOIN test_plan_card）
        let versionMap = new Map();
        try {
            const monthsForVersion = (filters.months && filters.months.length > 0)
                ? filters.months
                : MONTHS.slice();
            versionMap = await mapsForProducts(data, product => buildVersionItemsMap(filters.year, monthsForVersion, data, product));
        } catch (e) {
            log.error('[PersonalPlan] 导出构建版本事项汇总失败:', e.message);
        }
        for (const row of data) {
            const rowMap = versionMap.get(row.product_code || '')?.[row.person_code] || {};
            if (!row.cells) row.cells = {};
            // 先把 rowMap 中存在但 row.cells 缺失的月份 cell 补齐（无 okr_content，仅展示版本事项）
            for (const mk of Object.keys(rowMap)) {
                if (!row.cells[mk]) {
                    row.cells[mk] = {
                        id: null,
                        month: parseInt(mk),
                        okr_content: '',
                        version_items: rowMap[mk],
                        updated_by: null,
                        update_time: null
                    };
                }
            }
            for (const mk of Object.keys(row.cells)) {
                row.cells[mk].version_items = rowMap[mk] || [];
            }
        }

        // 未指定 months 用全年配置
        let monthList = filters.months && filters.months.length > 0
            ? filters.months.slice().sort((a, b) => a - b) : null;
        if (!monthList || monthList.length === 0) {
            monthList = MONTHS.slice();
        }

        const out = [];
        for (const row of data) {
            for (const m of monthList) {
                const cell = (row.cells && row.cells[String(m)]) || {};
                const okr = cell.okr_content || '';
                const versionLines = (cell.version_items || []).map(v =>
                    `${v.version} · ${v.type} · ${v.name} · ${v.workload}人天 · ${v.status_text || v.status}`
                ).join('\n');
                out.push([
                    `${row.person_name}(${row.person_code})`,
                    m,
                    okr,
                    versionLines
                ]);
            }
        }
        const csvText = [PP_EXPORT_HEADERS, ...out].map(r => r.map(csvEscape).join(',')).join('\r\n');
        const bom = '\uFEFF';
        const filename = `personal-plan-${filters.year}-${new Date().toISOString().slice(0, 10)}.csv`;
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
        res.send(bom + csvText);
        log.info(`[PersonalPlan] 导出 CSV: rows=${data.length}, year=${filters.year}`);
    } catch (error) {
        log.error('[PersonalPlan] 导出 CSV 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 导出 XLS（HTML 伪 xls）
 * GET /api/personal-plan/export-xls?year=2026&months=6,7
 * 行=人员，列=月份，单元格=content 文本
 */
router.get('/api/personal-plan/export-xls', async (req, res) => {
    try {
        const { year, months } = req.query;
        const filters = { productCode: req.productCode || '' };
        if (year) {
            const py = parseInt(year);
            if (isNaN(py)) return res.status(400).json({ error: 'year 参数必须是整数' });
            filters.year = py;
        } else {
            filters.year = new Date().getFullYear();
        }
        if (months) {
            filters.months = String(months).split(',').map(m => parseInt(m)).filter(m => MONTHS.includes(m));
        }

        const data = await fetchRowsWithCells(filters);

        // 注入 version_items（实时 JOIN test_plan_card）
        let versionMap = new Map();
        try {
            const monthsForVersion = (filters.months && filters.months.length > 0)
                ? filters.months
                : MONTHS.slice();
            versionMap = await mapsForProducts(data, product => buildVersionItemsMap(filters.year, monthsForVersion, data, product));
        } catch (e) {
            log.error('[PersonalPlan] 导出 XLS 构建版本事项汇总失败:', e.message);
        }
        for (const row of data) {
            const rowMap = versionMap.get(row.product_code || '')?.[row.person_code] || {};
            if (!row.cells) row.cells = {};
            // 先把 rowMap 中存在但 row.cells 缺失的月份 cell 补齐（无 okr_content，仅展示版本事项）
            for (const mk of Object.keys(rowMap)) {
                if (!row.cells[mk]) {
                    row.cells[mk] = {
                        id: null,
                        month: parseInt(mk),
                        okr_content: '',
                        version_items: rowMap[mk],
                        updated_by: null,
                        update_time: null
                    };
                }
            }
            for (const mk of Object.keys(row.cells)) {
                row.cells[mk].version_items = rowMap[mk] || [];
            }
        }

        let monthList = filters.months && filters.months.length > 0
            ? filters.months.slice().sort((a, b) => a - b) : null;
        if (!monthList || monthList.length === 0) {
            monthList = MONTHS.slice();
        }

        let html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">';
        html += '<head><meta charset="utf-8"><!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet><x:Name>个人月度计划</x:Name><x:WorksheetOptions><x:Selected/><x:FreezePanes/><x:FrozenNoSplit/><x:SplitHorizontal>1</x:SplitHorizontal><x:TopRowBottomPane>1</x:TopRowBottomPane><x:ActivePane>2</x:ActivePane><x:ProtectContents>False</x:ProtectContents></x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--><style>';
        html += 'td,th{font-family:"Microsoft YaHei",sans-serif;font-size:11px;vertical-align:middle;}';
        html += 'th{background:#4a5568;color:#fff;font-weight:700;text-align:center;padding:8px 10px;border:1px solid #2d3748;white-space:nowrap;}';
        html += 'td{padding:6px 10px;border:1px solid #dfe3e8;white-space:pre-wrap;word-break:break-word;line-height:1.5;color:#1f2d3d;text-align:left;}';
        html += '</style></head><body>';
        html += '<table border="1" cellspacing="0" cellpadding="0" style="border-collapse:collapse">';

        // 表头
        html += '<thead><tr>';
        html += '<th style="width:140px">人员</th>';
        for (const m of monthList) {
            html += `<th style="width:320px">${m}月</th>`;
        }
        html += '</tr></thead><tbody>';

        for (const row of data) {
            html += '<tr>';
            html += `<td>${xlsEscape(`${row.person_name}(${row.person_code})`)}</td>`;
            for (const m of monthList) {
                const cell = (row.cells && row.cells[String(m)]) || {};
                const okrHtml = xlsEscape(cell.okr_content || '');
                const versionLines = (cell.version_items || []).map(v =>
                    `${v.version} · ${v.type} · ${v.name} · ${v.workload}人天 · ${v.status_text || v.status}`
                );
                const versionHtml = versionLines.length === 0
                    ? '<span style="color:#999">暂无版本事项</span>'
                    : versionLines.map(l => xlsEscape(l)).join('<br>');
                html += `<td>${okrHtml}<hr style="border:0;border-top:1px solid #dfe3e8;margin:6px 0">${versionHtml}</td>`;
            }
            html += '</tr>';
        }
        html += '</tbody></table></body></html>';

        const filename = `personal-plan-${filters.year}-${new Date().toISOString().slice(0, 10)}.xls`;
        res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
        res.send(html);
        log.info(`[PersonalPlan] 导出 XLS: rows=${data.length}, year=${filters.year}`);
    } catch (error) {
        log.error('[PersonalPlan] 导出 XLS 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * CSV 行解析（支持引号转义、单元格内换行）
 */
function parseCsvLine(line) {
    const out = [];
    let cur = '';
    let inQuote = false;
    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuote) {
            if (ch === '"') {
                if (line[i + 1] === '"') { cur += '"'; i++; }
                else { inQuote = false; }
            } else { cur += ch; }
        } else {
            if (ch === ',') { out.push(cur); cur = ''; }
            else if (ch === '"') { inQuote = true; }
            else { cur += ch; }
        }
    }
    out.push(cur);
    return out;
}

function sanitizeCsvValue(v) {
    if (typeof v !== 'string') return v;
    const trimmed = v.trim();
    if (/^[=+\-@]/.test(trimmed) && /[a-zA-Z(]/.test(trimmed)) return "'" + trimmed;
    return v;
}

/**
 * 下载导入模板
 * GET /api/personal-plan/import-template
 */
router.get('/api/personal-plan/import-template', (req, res) => {
    const examples = [
        ['sample-user(00000)', '1', '1、OKR事项：事项1：OS内核热点测试技术探索 事项2：'],
        ['sample-user(00000)', '2', '']
    ];
    const csvText = [PP_IMPORT_TEMPLATE_HEADERS, ...examples].map(r => r.map(csvEscape).join(',')).join('\r\n');
    const bom = '\uFEFF';
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="personal-plan-import-template.csv"');
    res.send(bom + csvText);
});

/**
 * 批量导入 CSV
 * POST /api/personal-plan/import
 * Body: { year, mode:'merge'|'replace', csv }
 * CSV 列：人员 姓名(工号), 月份, OKR事项  (可选第 4 列 版本事项，永远忽略，版本由 DFX 实时 JOIN)
 * 兼容旧表头 '月度计划内容'，按 'OKR事项' 列写入 okr_content
 */
router.post('/api/personal-plan/import', async (req, res) => {
    let conn;
    try {
        const { year, mode, csv } = req.body || {};
        if (!csv || typeof csv !== 'string' || csv.trim() === '') {
            return res.status(400).json({ error: 'CSV 内容不能为空' });
        }
        const yearVal = year !== undefined && year !== null && year !== '' ? parseInt(year) : new Date().getFullYear();
        if (isNaN(yearVal)) return res.status(400).json({ error: 'year 参数必须是整数' });
        const mergeMode = mode !== 'replace';

        // 去除 BOM，拆逻辑行
        const text = csv.replace(/^\uFEFF/, '');
        const rawLines = [];
        let curLine = '';
        let inQuote = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuote) {
                curLine += ch;
                if (ch === '"') {
                    if (text[i + 1] === '"') { curLine += '"'; i++; }
                    else { inQuote = false; }
                }
            } else {
                if (ch === '\r') continue;
                if (ch === '\n') { rawLines.push(curLine); curLine = ''; }
                else { curLine += ch; if (ch === '"') inQuote = true; }
            }
        }
        if (curLine !== '') rawLines.push(curLine);
        const lines = rawLines.filter(l => l.trim() !== '');
        if (lines.length < 2) return res.status(400).json({ error: 'CSV 至少需要表头 + 1 行数据' });

        const headers = parseCsvLine(lines[0]).map(h => h.trim());
        // 识别列下标：人员 / 月份 / OKR事项（兼容旧 '月度计划内容'） / 版本事项（可选，永远忽略）
        const personIdx = headers.findIndex(h => h.includes('人员'));
        const monthIdx = headers.findIndex(h => h.includes('月份'));
        const okrIdx = headers.findIndex(h => h === 'OKR事项' || h === '月度计划内容');
        const versionIdx = headers.findIndex(h => h === '版本事项'); // 可选列，永远忽略
        if (personIdx < 0 || monthIdx < 0 || okrIdx < 0) {
            return res.status(400).json({ error: 'CSV 表头必须含 人员 / 月份 / OKR事项 列' });
        }
        const minCols = Math.max(personIdx, monthIdx, okrIdx, versionIdx >= 0 ? versionIdx : 0) + 1;
        if (headers.length < minCols) {
            return res.status(400).json({ error: `CSV 列数不足, 至少需要 ${minCols} 列` });
        }

        const personnel = getPersonnel();
        const codeMap = new Map(personnel.map(p => [p.code, p.name]));
        const nameMap = new Map(personnel.map(p => [p.name, p.code]));
        const errors = [];
        const parsedRows = []; // { code, name, cells: { "1": okr_content } }
        const rowMap = new Map();

        for (let li = 1; li < lines.length; li++) {
            const cells = parseCsvLine(lines[li]).map(sanitizeCsvValue);
            if (cells.length < minCols) {
                errors.push({ row: li + 1, message: `列数不足, 期望 ${minCols} 列` });
                continue;
            }
            const personRaw = cells[personIdx];
            const monthRaw = cells[monthIdx];
            const okrContent = cells[okrIdx];
            // versionIdx 列永远忽略，不读取
            // 解析 "姓名(工号)" 或单独 "工号" / "姓名"
            const pm = String(personRaw || '').trim();
            let personName = '', personCode = '';
            const m = pm.match(/^(.+?)\(([^)]+)\)$/);
            if (m) { personName = m[1].trim(); personCode = m[2].trim(); }
            else if (codeMap.has(pm)) { personCode = pm; personName = codeMap.get(pm); }
            else if (nameMap.has(pm)) { personName = pm; personCode = nameMap.get(pm); }
            else {
                errors.push({ row: li + 1, message: `人员无法识别: ${pm}` });
                continue;
            }
            const month = parseInt(monthRaw);
            if (isNaN(month) || month < 1 || month > 12) {
                errors.push({ row: li + 1, message: `月份非法: ${monthRaw}` });
                continue;
            }
            const cContent = String(okrContent || '');
            const productTag = personName.match(/ \[([a-z0-9_-]{1,64})\]$/);
            const product = productTag?.[1] || req.productCode || '';
            if (productTag && req.productCode && product !== req.productCode) {
                return res.status(400).json({ error: '导入的人员行属于其他产品' });
            }
            if (productTag) personName = personName.slice(0, productTag.index);
            const key = product + ':' + personCode;
            let pIdx = rowMap.get(key);
            if (pIdx === undefined) {
                pIdx = parsedRows.length;
                rowMap.set(key, pIdx);
                parsedRows.push({ code: personCode, name: personName, product, cells: {} });
            }
            parsedRows[pIdx].cells[String(month)] = cContent;
        }

        if (parsedRows.length === 0) {
            return res.status(400).json({ error: '没有可导入的有效数据行', errors });
        }

        const createdBy = getEmployeeId(req);
        conn = await pool.getConnection();
        await conn.beginTransaction();

        if (!mergeMode) {
            await conn.query('DELETE FROM personal_plan_row WHERE year = ? AND (? IS NULL OR product_code = ?)', [yearVal, req.productCode || null, req.productCode || null]);
        }

        // 当前所有人员 row
        const [existing] = await conn.query(
            'SELECT id, person_code, product_code, version_lock FROM personal_plan_row WHERE year = ? AND (? IS NULL OR product_code = ?)',
            [yearVal, req.productCode || null, req.productCode || null]
        );
        const existMap = new Map(existing.map(r => [(r.product_code || '') + ':' + r.person_code, r]));

        let newRows = 0, updatedCells = 0;
        for (const pRow of parsedRows) {
            let rowId;
            const key = pRow.product + ':' + pRow.code;
            if (existMap.has(key)) {
                rowId = existMap.get(key).id;
            } else {
                const sort = (personnel.findIndex(p => p.code === pRow.code) >= 0
                    ? (personnel.length - personnel.findIndex(p => p.code === pRow.code)) * 10 : 0);
                const [r] = await conn.query(
                    `INSERT INTO personal_plan_row (product_code, year, person_code, person_name, sort, version_lock, created_by, updated_by)
                     VALUES (?, ?, ?, ?, ?, 0, ?, ?)`,
                    [pRow.product, yearVal, pRow.code, pRow.name, sort, createdBy, createdBy]
                );
                rowId = r.insertId;
                newRows++;
            }
            for (const mk of Object.keys(pRow.cells)) {
                const month = parseInt(mk);
                const okrContent = pRow.cells[mk];
                await conn.query(
                    `INSERT INTO personal_plan_cell (row_id, month, okr_content, updated_by)
                     VALUES (?, ?, ?, ?)
                     ON DUPLICATE KEY UPDATE okr_content = VALUES(okr_content), updated_by = VALUES(updated_by)`,
                    [rowId, month, okrContent, createdBy]
                );
                updatedCells++;
            }
            await conn.query(
                'UPDATE personal_plan_row SET version_lock = version_lock + 1, updated_by = ? WHERE id = ?',
                [createdBy, rowId]
            );
        }

        await conn.commit();
        conn.release();
        log.info(`[PersonalPlan] 导入成功(mode=${mergeMode ? 'merge' : 'replace'}): 新建行${newRows} 更新单元格${updatedCells} 错误${errors.length}`);
        res.json({ success: true, summary: { newRows, updatedCells, errors: errors.length }, errors });
    } catch (error) {
        if (conn) { try { await conn.rollback(); } catch (_) {} try { conn.release(); } catch (_) {} }
        log.error('[PersonalPlan] 导入失败:', error.message);
        if (error.code === 'ER_DUP_ENTRY') return res.status(400).json({ error: '存在重复的人员行（同年份下唯一）' });
        res.status(500).json({ error: error.message });
    }
});

module.exports = { init, router };
