/**
 * 测试计划「整体表格」接口（只存整体 grid 文档，不改动既有 test_plan_row/cell/card 三表）。
 *
 * 接口：
 *  - GET /api/test-plan/grid?year=2026        读取某年份当前产品的整体表格（未保存过返回 grid=null）
 *  - PUT /api/test-plan/grid                  { year, grid } 保存/覆盖整体表格
 *
 * 数据结构：{ version, columns:[{label,width}], rowCount, cells:{"r:c":text}, merges:[{r1,c1,r2,c2}] }
 * 产品维度沿用 req.productCode（platformProducts.scope 注入），与旧测试计划一致。
 */
const express = require('express');
const router = express.Router();
let pool = null;
let log = { info() {}, error() {}, warn() {} };

const GRID_VERSION = 1;
const MAX_ROW_COUNT = 500;
const MAX_COLUMN_COUNT = 50;
const MAX_CELL_TEXT_LENGTH = 5000;
const MAX_MERGE_COUNT = 2000;
const DEFAULT_COLUMN_WIDTH = 140;
const SHEET_KEY = 'overall';
const DEFAULT_COLUMNS = [
    { label: '专项', width: 96 },
    { label: '目标', width: 180 },
    { label: '事项', width: 150 },
    { label: '具体事项', width: 280 },
    { label: '当前阶段', width: 110 },
    { label: '预计完成时间', width: 130 },
    { label: '进度说明', width: 280 },
    { label: '优先级', width: 90 },
    { label: '责任人', width: 120 },
    { label: '备注', width: 180 },
];

function init(dbPool, logger) {
    pool = dbPool;
    if (logger) log = logger;
    return router;
}

function gridError(message, status = 400, code = 'INVALID_GRID') {
    const error = new Error(message);
    error.status = status;
    error.code = code;
    return error;
}

function parseYear(raw) {
    let value;
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        if (!/^\d+$/.test(trimmed)) {
            throw gridError('year 必须是 2000~2100 的整数', 400, 'INVALID_YEAR');
        }
        value = Number(trimmed);
    } else if (typeof raw === 'number') {
        value = raw;
    } else {
        throw gridError('year 必须是 2000~2100 的整数', 400, 'INVALID_YEAR');
    }
    if (!Number.isInteger(value) || value < 2000 || value > 2100) {
        throw gridError('year 必须是 2000~2100 的整数', 400, 'INVALID_YEAR');
    }
    return value;
}

function cellKey(r, c) {
    return `${r}:${c}`;
}

function parseCellKey(key) {
    const match = /^(\d+):(\d+)$/.exec(String(key));
    if (!match) return null;
    return { r: Number(match[1]), c: Number(match[2]) };
}

function createDefaultGridDoc() {
    return {
        version: GRID_VERSION,
        columns: DEFAULT_COLUMNS.map((col) => ({ ...col })),
        rowCount: 6,
        cells: {},
        merges: [],
    };
}

function rectsIntersect(a, b) {
    return a.r1 <= b.r2 && b.r1 <= a.r2 && a.c1 <= b.c2 && b.c1 <= a.c2;
}

function sortMerges(merges) {
    return merges
        .map((m) => ({ r1: m.r1, c1: m.c1, r2: m.r2, c2: m.c2 }))
        .sort((a, b) => a.r1 - b.r1 || a.c1 - b.c1 || a.r2 - b.r2 || a.c2 - b.c2);
}

/**
 * 校验并规范化整体表格文档。结构非法（非对象、列/行数据格式错误或超限）抛 400；
 * 单元格坐标、合并矩形等细节非法项会丢弃，保证返回的文档满足前端渲染不变量。
 */
function normalizeGridDoc(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw gridError('grid 必须是对象');
    }
    if (!Array.isArray(raw.columns) || raw.columns.length === 0) {
        throw gridError('columns 必须是非空数组');
    }
    if (raw.columns.length > MAX_COLUMN_COUNT) {
        throw gridError(`列数量不能超过 ${MAX_COLUMN_COUNT}`);
    }
    const columns = raw.columns.map((col, index) => {
        if (typeof col === 'string') {
            return { label: col.trim().slice(0, 60) || `列${index + 1}`, width: DEFAULT_COLUMN_WIDTH };
        }
        if (!col || typeof col !== 'object' || Array.isArray(col)) {
            throw gridError(`第 ${index + 1} 列格式非法`);
        }
        const label = typeof col.label === 'string' && col.label.trim()
            ? col.label.trim().slice(0, 60)
            : `列${index + 1}`;
        const widthNum = Number(col.width);
        const width = Number.isFinite(widthNum)
            ? Math.min(800, Math.max(40, Math.round(widthNum)))
            : DEFAULT_COLUMN_WIDTH;
        return { label, width };
    });

    const rowCount = Number(raw.rowCount);
    if (!Number.isInteger(rowCount) || rowCount < 1) {
        throw gridError('rowCount 必须是大于 0 的整数');
    }
    if (rowCount > MAX_ROW_COUNT) {
        throw gridError(`行数量不能超过 ${MAX_ROW_COUNT}`);
    }

    if (raw.cells !== undefined && raw.cells !== null
        && (typeof raw.cells !== 'object' || Array.isArray(raw.cells))) {
        throw gridError('cells 必须是对象');
    }
    const cells = {};
    if (raw.cells && typeof raw.cells === 'object') {
        for (const [key, value] of Object.entries(raw.cells)) {
            const pos = parseCellKey(key);
            if (!pos || pos.r >= rowCount || pos.c >= columns.length) continue;
            if (typeof value !== 'string' || value === '') continue;
            cells[cellKey(pos.r, pos.c)] = value.slice(0, MAX_CELL_TEXT_LENGTH);
        }
    }

    if (raw.merges !== undefined && raw.merges !== null && !Array.isArray(raw.merges)) {
        throw gridError('merges 必须是数组');
    }
    const merges = [];
    if (Array.isArray(raw.merges)) {
        if (raw.merges.length > MAX_MERGE_COUNT) {
            throw gridError(`合并区域数量不能超过 ${MAX_MERGE_COUNT}`);
        }
        for (const item of raw.merges) {
            if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
            const nums = [item.r1, item.c1, item.r2, item.c2];
            if (!nums.every((n) => Number.isInteger(n) && n >= 0)) continue;
            const r1 = Math.min(item.r1, item.r2);
            const r2 = Math.max(item.r1, item.r2);
            const c1 = Math.min(item.c1, item.c2);
            const c2 = Math.max(item.c1, item.c2);
            if (r1 === r2 && c1 === c2) continue;
            if (r2 >= rowCount || c2 >= columns.length) continue;
            if (merges.some((existing) => rectsIntersect(existing, { r1, c1, r2, c2 }))) continue;
            merges.push({ r1, c1, r2, c2 });
        }
    }
    for (const merge of merges) {
        for (let r = merge.r1; r <= merge.r2; r++) {
            for (let c = merge.c1; c <= merge.c2; c++) {
                if (r === merge.r1 && c === merge.c1) continue;
                delete cells[cellKey(r, c)];
            }
        }
    }
    return { version: GRID_VERSION, columns, rowCount, cells, merges: sortMerges(merges) };
}

function actorOf(req) {
    const user = req && req.user;
    if (user && (user.userid || user.name)) return String(user.userid || user.name);
    return null;
}

router.get('/api/test-plan/grid', async (req, res) => {
    try {
        const year = parseYear(req.query.year);
        if (!pool) throw gridError('数据库未初始化', 503, 'DB_NOT_READY');
        const productCode = req.productCode || '';
        const [rows] = await pool.query(
            'SELECT content, update_time AS updated_at, updated_by FROM test_plan_grid WHERE product_code = ? AND year = ? AND sheet_key = ? LIMIT 1',
            [productCode, year, SHEET_KEY],
        );
        let grid = null;
        let corrupt = false;
        if (rows.length && rows[0].content) {
            try {
                grid = normalizeGridDoc(JSON.parse(rows[0].content));
            } catch (e) {
                corrupt = true;
                log.error(`[TestPlanGrid] 已保存的整体表格数据无法解析: year=${year}, ${e.message}`);
            }
        }
        res.json({
            success: true,
            year,
            grid,
            corrupt,
            updated_at: rows.length ? rows[0].updated_at || null : null,
            updated_by: rows.length ? rows[0].updated_by || null : null,
        });
    } catch (error) {
        log.error('[TestPlanGrid] 读取失败:', error.message);
        res.status(error.status || 500).json({
            success: false,
            error: error.code || 'GRID_READ_FAILED',
            detail: error.message,
        });
    }
});

router.put('/api/test-plan/grid', async (req, res) => {
    try {
        const body = req.body || {};
        const year = parseYear(body.year);
        const grid = normalizeGridDoc(body.grid);
        if (!pool) throw gridError('数据库未初始化', 503, 'DB_NOT_READY');
        const productCode = req.productCode || '';
        const actor = actorOf(req);
        const content = JSON.stringify(grid);
        await pool.query(
            'INSERT INTO test_plan_grid (product_code, year, sheet_key, content, created_by, updated_by) '
            + 'VALUES (?, ?, ?, ?, ?, ?) '
            + 'ON DUPLICATE KEY UPDATE content = VALUES(content), updated_by = VALUES(updated_by)',
            [productCode, year, SHEET_KEY, content, actor, actor],
        );
        const [rows] = await pool.query(
            'SELECT update_time AS updated_at FROM test_plan_grid WHERE product_code = ? AND year = ? AND sheet_key = ? LIMIT 1',
            [productCode, year, SHEET_KEY],
        );
        res.json({
            success: true,
            year,
            updated_at: rows.length ? rows[0].updated_at || null : null,
            updated_by: actor,
            grid,
        });
    } catch (error) {
        log.error('[TestPlanGrid] 保存失败:', error.message);
        res.status(error.status || 500).json({
            success: false,
            error: error.code || 'GRID_WRITE_FAILED',
            detail: error.message,
        });
    }
});

module.exports = {
    init,
    router,
    normalizeGridDoc,
    createDefaultGridDoc,
    parseYear,
};
