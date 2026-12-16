/**
 * 测试计划 API 模块
 * 提供测试计划行/单元格/卡片三表的 CRUD 和批量保存
 *
 * 表结构：
 *   test_plan_row  : 版本 × 测试类型 × 特性（一行）
 *   test_plan_cell : 行 × 月份 × 周序号（一个单元格）
 *   test_plan_card : 单元格内多卡片
 *
 * 乐观锁：test_plan_row.version_lock，每次修改单元格 +1
 */

const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const logger = require('../utils/logger');
const log = logger.createLogger('test_plan');
const config = require('../../config');

let pool = null;
let externalService = null;

function init(dbPool, hardwareDbPool, extService) {
    pool = dbPool;
    externalService = extService;
    return router;
}

function releaseProduct(version) {
    const code = String(version || '').trim().match(/^(hci_sec|ske_business|hci|scp|acg|ske)[ _-]*v?\d/i)?.[1].toLowerCase();
    return { hci_sec: 'hci', ske: 'scp', ske_business: 'scp' }[code] || code || '';
}

function importKey(row) {
    return JSON.stringify([row.version, row.type, row.feature]);
}

async function existingImportRows(conn, year, product, incoming, replace) {
    const where = 'WHERE year = ? AND (? IS NULL OR product_code = ?)';
    const params = [year, product || null, product || null];
    const [rows] = await conn.query('SELECT id, product_code, version, type, feature FROM test_plan_row ' + where + ' FOR UPDATE', params);
    const indexes = new Map();
    for (const row of rows) {
        const key = importKey(row);
        indexes.set(key, indexes.has(key) ? null : row);
    }
    if (incoming.some(row => indexes.get(importKey(row)) === null)) {
        throw Object.assign(new Error('多个产品有相同的版本、类型与特性，请选择产品后再导入'), { status: 409 });
    }
    if (replace) await conn.query('DELETE FROM test_plan_row ' + where, params);
    return indexes;
}

// 合法状态枚举
const VALID_STATUSES = ['done', 'prog', 'block', 'todo'];

// 月份范围（1~12，全年支持）
const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

// 默认展示月份：2026 年保持 6~12 月，其他年份默认 1~12 月
const DEFAULT_MONTHS_2026 = [6, 7, 8, 9, 10, 11, 12];
const DEFAULT_MONTHS_FULL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

function getDefaultMonths(year) {
    return parseInt(year) === 2026 ? DEFAULT_MONTHS_2026 : DEFAULT_MONTHS_FULL;
}

// ==================== 工具函数 ====================

/**
 * 校验卡片字段
 * @param {Object} card - { status, status_text, name, owner, workload, wrap }
 * @returns {string|null} 错误信息，null 表示通过
 */
function validateCard(card) {
    if (!card || typeof card !== 'object') {
        return '卡片数据无效';
    }
    if (card.status !== undefined && !VALID_STATUSES.includes(card.status)) {
        return `卡片状态非法: ${card.status}`;
    }
    if (card.name === undefined || card.name === null || String(card.name).trim() === '') {
        return '卡片事项描述不能为空';
    }
    // owner / workload 可空：表结构是 DEFAULT NULL，种子存量卡与周计划编辑器
    // （Web_UI/pages/test-plan.js:1161「责任人 和 工作量 为可选字段」）都按可选提交。
    // 原来在这里硬性必填，会让“省略责任人/工作量”的格子保存必 400（PUT /api/test-plan/cell）。
    // 只保留“给了就必须合法”的校验。
    if (card.workload !== undefined && card.workload !== null && card.workload !== '') {
        const w = Number(card.workload);
        if (isNaN(w) || w < 0 || w > 999.9) {
            return '卡片工作量必须为 0~999.9 之间的数字';
        }
    }
    if (card.wrap !== undefined && ![0, 1, true, false].includes(card.wrap)) {
        return '卡片 wrap 字段必须为 0 或 1';
    }
    if (card.remark !== undefined && card.remark !== null && String(card.remark).length > 500) {
        return '卡片备注 remark 长度不能超过 500 字符';
    }
    return null;
}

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
    // 从 auth 模块获取（若已挂载到 req）
    if (req && req.user && (req.user.userid || req.user.name)) {
        return req.user.userid || req.user.name;
    }
    return null;
}

// ==================== 数据组装 ====================

/**
 * 批量拉取行 + 单元格 + 卡片，应用层按 row_id/cell_id 分组
 * @param {Object} filters - { version, type, feature, months }
 * @returns {Promise<Array>} 行数组，每行含 cells（按 month+week_seq 嵌套）
 */
async function fetchRowsWithCells(filters = {}) {
    const { year, version, type, feature, months } = filters;

    // 1. 查询行
    let whereClause = 'WHERE 1=1';
    const params = [];
    if (filters.productCode) {
        whereClause += ' AND product_code = ?';
        params.push(filters.productCode);
    }
    if (year !== undefined && year !== null && year !== '') {
        whereClause += ' AND year = ?';
        params.push(parseInt(year));
    }
    if (version) {
        const versions = String(version).split(',').map(v => v.trim()).filter(Boolean);
        if (versions.length === 1) {
            whereClause += ' AND version = ?';
            params.push(versions[0]);
        } else if (versions.length > 1) {
            whereClause += ` AND version IN (${versions.map(() => '?').join(',')})`;
            params.push(...versions);
        }
    }
    if (type) {
        const types = String(type).split(',').map(t => t.trim()).filter(Boolean);
        if (types.length === 1) {
            whereClause += ' AND type = ?';
            params.push(types[0]);
        } else if (types.length > 1) {
            whereClause += ` AND type IN (${types.map(() => '?').join(',')})`;
            params.push(...types);
        }
    }
    if (feature) {
        whereClause += ' AND feature LIKE ?';
        params.push(`%${feature}%`);
    }

    const [rows] = await pool.query(
        `SELECT id, year, version, type, feature, strategy, sort, version_lock,
                created_by, updated_by, create_time, update_time
         FROM test_plan_row ${whereClause}
         ORDER BY version, type, sort DESC, feature, id ASC`,
        params
    );

    if (rows.length === 0) {
        return [];
    }

    const rowIds = rows.map(r => r.id);
    const rowIdPlaceholders = rowIds.map(() => '?').join(',');

    // 2. 查询单元格（按月份过滤）
    let cellWhere = `WHERE row_id IN (${rowIdPlaceholders})`;
    const cellParams = [...rowIds];
    if (months && Array.isArray(months) && months.length > 0) {
        const monthPlaceholders = months.map(() => '?').join(',');
        cellWhere += ` AND month IN (${monthPlaceholders})`;
        cellParams.push(...months.map(m => parseInt(m)));
    }

    const [cells] = await pool.query(
        `SELECT id, row_id, month, week_seq, placeholder, create_time, update_time
         FROM test_plan_cell ${cellWhere}
         ORDER BY row_id, month, week_seq`,
        cellParams
    );

    // 3. 查询卡片（通过 cell_id）
    let cards = [];
    if (cells.length > 0) {
        const cellIds = cells.map(c => c.id);
        const cellIdPlaceholders = cellIds.map(() => '?').join(',');
        [cards] = await pool.query(
            `SELECT id, cell_id, seq, status, status_text, remark, name, owner, workload, wrap, create_time, update_time
             FROM test_plan_card
             WHERE cell_id IN (${cellIdPlaceholders})
             ORDER BY cell_id, seq`,
            cellIds
        );
    }

    // 4. 应用层分组：cards by cell_id
    const cardsByCell = {};
    for (const card of cards) {
        if (!cardsByCell[card.cell_id]) cardsByCell[card.cell_id] = [];
        cardsByCell[card.cell_id].push({
            id: card.id,
            seq: card.seq,
            status: card.status,
            status_text: card.status_text,
            remark: card.remark,
            name: card.name,
            owner: card.owner,
            workload: card.workload !== null ? Number(card.workload) : null,
            wrap: !!card.wrap
        });
    }

    // 5. 应用层分组：cells by row_id，再按 month/week_seq 嵌套
    const cellsByRow = {};
    for (const cell of cells) {
        if (!cellsByRow[cell.row_id]) cellsByRow[cell.row_id] = {};
        const key = `${cell.month}`;
        if (!cellsByRow[cell.row_id][key]) cellsByRow[cell.row_id][key] = {};
        cellsByRow[cell.row_id][key][cell.week_seq] = {
            id: cell.id,
            month: cell.month,
            week_seq: cell.week_seq,
            placeholder: cell.placeholder,
            cards: cardsByCell[cell.id] || []
        };
    }

    // 6. 组装结果
    return rows.map(row => ({
        id: row.id,
        year: row.year,
        version: row.version,
        type: row.type,
        feature: row.feature,
        strategy: row.strategy,
        sort: row.sort,
        version_lock: row.version_lock,
        created_by: row.created_by,
        updated_by: row.updated_by,
        create_time: row.create_time,
        update_time: row.update_time,
        cells: cellsByRow[row.id] || {}
    }));
}

/**
 * 查询单行详情（含单元格和卡片）
 */
async function fetchRowDetail(rowId, product = null) {
    const [rows] = await pool.query(
        `SELECT id, year, version, type, feature, strategy, sort, version_lock,
                created_by, updated_by, create_time, update_time
         FROM test_plan_row WHERE id = ? AND (? IS NULL OR product_code = ?)`,
        [rowId, product || null, product || null]
    );
    if (rows.length === 0) return null;

    const row = rows[0];
    const [cells] = await pool.query(
        `SELECT id, row_id, month, week_seq, placeholder, create_time, update_time
         FROM test_plan_cell WHERE row_id = ?
         ORDER BY month, week_seq`,
        [rowId]
    );

    const cellIds = cells.map(c => c.id);
    let cardsByCell = {};
    if (cellIds.length > 0) {
        const cellIdPlaceholders = cellIds.map(() => '?').join(',');
        const [cards] = await pool.query(
            `SELECT id, cell_id, seq, status, status_text, remark, name, owner, workload, wrap
             FROM test_plan_card
             WHERE cell_id IN (${cellIdPlaceholders})
             ORDER BY cell_id, seq`,
            cellIds
        );
        for (const card of cards) {
            if (!cardsByCell[card.cell_id]) cardsByCell[card.cell_id] = [];
            cardsByCell[card.cell_id].push({
                id: card.id,
                seq: card.seq,
                status: card.status,
                status_text: card.status_text,
                remark: card.remark,
                name: card.name,
                owner: card.owner,
                workload: card.workload !== null ? Number(card.workload) : null,
                wrap: !!card.wrap
            });
        }
    }

    const cellsByMonth = {};
    for (const cell of cells) {
        const key = `${cell.month}`;
        if (!cellsByMonth[key]) cellsByMonth[key] = {};
        cellsByMonth[key][cell.week_seq] = {
            id: cell.id,
            month: cell.month,
            week_seq: cell.week_seq,
            placeholder: cell.placeholder,
            cards: cardsByCell[cell.id] || []
        };
    }

    return {
        id: row.id,
        year: row.year,
        version: row.version,
        type: row.type,
        feature: row.feature,
        strategy: row.strategy,
        sort: row.sort,
        version_lock: row.version_lock,
        created_by: row.created_by,
        updated_by: row.updated_by,
        create_time: row.create_time,
        update_time: row.update_time,
        cells: cellsByMonth
    };
}

// ==================== 事务工具 ====================

/**
 * 事务：级联删除行（card → cell → row）
 * 利用外键 ON DELETE CASCADE 也可，但显式删除更可控
 */
async function deleteRowCascade(conn, rowId, product = null) {
    if (product) {
        const [owned] = await conn.query('SELECT id FROM test_plan_row WHERE id=? AND product_code=? FOR UPDATE', [rowId,product]);
        if (!owned.length) return 0;
    }
    // 先删卡片（通过 JOIN cell 找到）
    await conn.query(
        `DELETE c FROM test_plan_card c
         INNER JOIN test_plan_cell ce ON c.cell_id = ce.id
         WHERE ce.row_id = ?`,
        [rowId]
    );
    // 再删单元格
    await conn.query('DELETE FROM test_plan_cell WHERE row_id = ?', [rowId]);
    // 最后删行
    const [result] = await conn.query('DELETE FROM test_plan_row WHERE id = ?', [rowId]);
    return result.affectedRows;
}

/**
 * 事务：批量保存单元格卡片
 * @param {Object} conn - 数据库连接（事务内）
 * @param {number} rowId - 行 ID
 * @param {Object} payload - { version_lock, cells: { month: { week_seq: { placeholder, cards: [...] } } } }
 * @returns {Promise<number>} 新的 version_lock
 */
async function saveCellsTransaction(conn, rowId, payload, product = null) {
    const { version_lock, cells } = payload;

    // 1. 校验乐观锁（FOR UPDATE：并发事务串行化，避免快照读绕过 version_lock 校验）
    const [rows] = await conn.query(
        'SELECT version_lock FROM test_plan_row WHERE id = ? AND (? IS NULL OR product_code = ?) FOR UPDATE',
        [rowId, product || null, product || null]
    );
    if (rows.length === 0) {
        const err = new Error('行不存在');
        err.code = 'NOT_FOUND';
        throw err;
    }
    if (parseInt(version_lock) !== parseInt(rows[0].version_lock)) {
        const err = new Error('数据已被他人修改，请刷新后重试');
        err.code = 'VERSION_CONFLICT';
        throw err;
    }

    // 2. 遍历单元格
    const cellPayload = cells || {};
    for (const monthKey of Object.keys(cellPayload)) {
        const month = parseInt(monthKey);
        if (!MONTHS.includes(month)) {
            const err = new Error(`月份非法: ${month}`);
            err.code = 'INVALID_MONTH';
            throw err;
        }
        const weekPayload = cellPayload[monthKey] || {};
        for (const weekSeqKey of Object.keys(weekPayload)) {
            const weekSeq = parseInt(weekSeqKey);
            if (weekSeq < 0 || weekSeq > 5) {
                const err = new Error(`周序号非法: ${weekSeq}`);
                err.code = 'INVALID_WEEK_SEQ';
                throw err;
            }
            const cellData = weekPayload[weekSeqKey] || {};
            const { placeholder, cards } = cellData;

            // upsert test_plan_cell
            const [cellResult] = await conn.query(
                `INSERT INTO test_plan_cell (row_id, month, week_seq, placeholder)
                 VALUES (?, ?, ?, ?)
                 ON DUPLICATE KEY UPDATE placeholder = VALUES(placeholder)`,
                [rowId, month, weekSeq, placeholder || null]
            );
            // 获取 cell_id（插入时为 insertId，更新时需查询）
            let cellId;
            if (cellResult.insertId && cellResult.insertId > 0) {
                cellId = cellResult.insertId;
            } else {
                const [existing] = await conn.query(
                    'SELECT id FROM test_plan_cell WHERE row_id = ? AND month = ? AND week_seq = ?',
                    [rowId, month, weekSeq]
                );
                if (existing.length === 0) {
                    const err = new Error(`单元格不存在: row=${rowId}, month=${month}, week_seq=${weekSeq}`);
                    err.code = 'CELL_NOT_FOUND';
                    throw err;
                }
                cellId = existing[0].id;
            }

            // 校验所有卡片
            const cardList = Array.isArray(cards) ? cards : [];
            for (const card of cardList) {
                const err = validateCard(card);
                if (err) {
                    const e = new Error(err);
                    e.code = 'INVALID_CARD';
                    throw e;
                }
            }

            // 先删后插卡片
            await conn.query('DELETE FROM test_plan_card WHERE cell_id = ?', [cellId]);
            for (let i = 0; i < cardList.length; i++) {
                const card = cardList[i];
                const workloadVal = (card.workload !== undefined && card.workload !== null && card.workload !== '')
                    ? Number(card.workload) : null;
                await conn.query(
                    `INSERT INTO test_plan_card (cell_id, seq, status, status_text, remark, name, owner, workload, wrap)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        cellId,
                        card.seq !== undefined ? card.seq : i,
                        card.status || 'todo',
                        card.status_text || null,
                        card.remark || null,
                        card.name,
                        card.owner || null,
                        workloadVal,
                        card.wrap ? 1 : 0
                    ]
                );
            }
        }
    }

    // 3. 更新乐观锁
    await conn.query(
        'UPDATE test_plan_row SET version_lock = version_lock + 1, update_time = NOW() WHERE id = ?',
        [rowId]
    );

    // 4. 返回新的 version_lock
    const [updated] = await conn.query(
        'SELECT version_lock FROM test_plan_row WHERE id = ?',
        [rowId]
    );
    return updated[0].version_lock;
}

// ==================== 路由：行 CRUD ====================

/**
 * 查询所有行（含单元格和卡片）
 * GET /api/test-plan/list
 * Query: version, type, feature, months (逗号分隔，如 "6,7,8")
 */
router.get('/api/test-plan/list', async (req, res) => {
    try {
        const { year, version, type, feature, months } = req.query;
        const filters = { productCode: req.productCode };
        if (year !== undefined && year !== null && year !== '') {
            const parsedYear = parseInt(year);
            if (isNaN(parsedYear)) {
                return res.status(400).json({ error: 'year 参数必须是整数' });
            }
            filters.year = parsedYear;
        }
        if (version) filters.version = version;
        if (type) filters.type = type;
        if (feature) filters.feature = feature;
        if (months) {
            filters.months = String(months).split(',').map(m => parseInt(m)).filter(m => MONTHS.includes(m));
        }
        const data = await fetchRowsWithCells(filters);
        res.json({ data });
    } catch (error) {
        log.error('[TestPlan] 获取列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== CSV 导出 ====================

const TP_EXPORT_HEADERS = ['版本', '类型', '特性', '总体策略', '月份', '周序号', '事项描述', '责任人', '工作量', '状态/进展', '备注'];

const TP_STATUS_LABEL = {
    done: '已完成',
    prog: '进行中',
    block: '阻塞',
    todo: '待办'
};

/**
 * CSV 字段转义：包含逗号/引号/换行/制表符时用双引号包裹，内部双引号翻倍
 * @param {any} value
 * @returns {string}
 */
function csvEscape(value) {
    if (value === null || value === undefined) return '';
    const s = String(value);
    if (/[",\r\n\t]/.test(s)) {
        return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
}

/**
 * 把行数据按"月份 → 周序号 → 卡片"维度扁平化为 CSV 行数组
 * - 每行（特性）针对每个展示月份的每个周（含 week_seq=0 月计划）输出一行
 * - 单元格无卡片时输出一条空字段行（保留月份/周序号信息，事项字段留空）
 * - placeholder = '/' 的单元格同样输出一行，事项字段留空（视为空单元格）
 * @param {Array} rows - fetchRowsWithCells 返回的行数组
 * @param {Array<number>} months - 展示月份列表（已排序）
 * @returns {Array<Array<string>>} 二维数组（不含表头）
 */
function buildCsvRows(rows, months) {
    const out = [];
    for (const row of rows) {
        // strategy 只在该行首条数据行输出
        let strategyEmitted = false;
        const strategyOnce = () => { if (!strategyEmitted) { strategyEmitted = true; return row.strategy || ''; } return ''; };
        const version = row.version || '';
        const type = row.type || '';
        const feature = row.feature || '';
        for (const m of months) {
            const monthCells = (row.cells && row.cells[String(m)]) || {};
            const weekSeqs = Object.keys(monthCells).map(n => parseInt(n)).sort((a, b) => a - b);
            if (weekSeqs.length === 0) {
                out.push([version, type, feature, strategyOnce(), m, 0, '', '', '', '', '']);
                continue;
            }
            for (const ws of weekSeqs) {
                const cell = monthCells[String(ws)];
                const weekLabel = ws === 0 ? '月计划' : `第${ws}周`;
                if (!cell || !Array.isArray(cell.cards) || cell.cards.length === 0) {
                    out.push([version, type, feature, strategyOnce(), m, weekLabel, '', '', '', '', '']);
                    continue;
                }
                // 同一单元格多张卡: 各字段用 \n 拼接, 放同一行(CSV 单元格内换行, 双引号包裹)
                const names = [], owners = [], workloads = [], sps = [], remarks = [];
                for (const card of cell.cards) {
                    const statusLabel = TP_STATUS_LABEL[card.status] || card.status || '';
                    const progressText = card.status_text || '';
                    const sp = (statusLabel && progressText) ? `${statusLabel} ${progressText}` : (statusLabel || progressText);
                    names.push(card.name || '');
                    owners.push(card.owner || '');
                    workloads.push(card.workload !== null && card.workload !== undefined ? String(card.workload) : '');
                    sps.push(sp);
                    remarks.push(card.remark || '');
                }
                out.push([
                    version, type, feature, strategyOnce(),
                    m, weekLabel,
                    names.join('\n'),
                    owners.join('\n'),
                    workloads.join('\n'),
                    sps.join('\n'),
                    remarks.join('\n')
                ]);
            }
        }
    }
    return out;
}

/**
 * 导出 CSV
 * GET /api/test-plan/export?year=2026&version=&type=&feature=&months=6,7
 * 响应：text/csv; charset=utf-8 + Content-Disposition: attachment
 */
router.get('/api/test-plan/export', async (req, res) => {
    try {
        const { year, version, type, feature, months } = req.query;
        const filters = { productCode: req.productCode };
        if (year !== undefined && year !== null && year !== '') {
            const parsedYear = parseInt(year);
            if (isNaN(parsedYear)) {
                return res.status(400).json({ error: 'year 参数必须是整数' });
            }
            filters.year = parsedYear;
        }
        if (version) filters.version = version;
        if (type) filters.type = type;
        if (feature) filters.feature = feature;
        if (months) {
            filters.months = String(months).split(',').map(m => parseInt(m)).filter(m => MONTHS.includes(m));
        }
        const data = await fetchRowsWithCells(filters);

        // 未指定 months 时使用年份展示月份配置（与前端一致）
        let monthList = filters.months && filters.months.length > 0
            ? filters.months.slice().sort((a, b) => a - b)
            : null;
        if (!monthList || monthList.length === 0) {
            const yearVal = filters.year || new Date().getFullYear();
            monthList = getDefaultMonths(yearVal).slice().sort((a, b) => a - b);
        }

        const csvRows = buildCsvRows(data, monthList);
        const csvText = [TP_EXPORT_HEADERS, ...csvRows]
            .map(row => row.map(csvEscape).join(','))
            .join('\r\n');

        // UTF-8 BOM 防 Excel 乱码
        const bom = '\uFEFF';
        const filename = `test-plan-${filters.year || ''}-${new Date().toISOString().slice(0, 10)}.csv`;
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
        res.send(bom + csvText);
        log.info(`[TestPlan] 导出 CSV: rows=${data.length}, csvLines=${csvRows.length}, year=${filters.year || ''}`);
    } catch (error) {
        log.error('[TestPlan] 导出 CSV 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 查询单行详情
 * GET /api/test-plan/row/:id
 */
// HTML 转义(用于 xls 单元格)
function xlsEscape(value) {
    if (value === null || value === undefined) return '';
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/\n/g, '<br>');  // 单元格内换行 -> <br>
}

/**
 * 导出 Excel(HTML 伪 xls, 带格式: 自动换行/表头加粗底色冻结/列宽/斑马纹)
 * GET /api/test-plan/export-xls?year=2026&version=&type=&feature=&months=6,7
 * 零依赖, Excel/WPS 可直接打开
 */
/**
 * 计算某年某月的所有周（按周一开始，周日结束）—— 与前端 computeWeeksOfMonth 一致
 * 第1周 = 该月第一个完整周一~周日段, 最后一周可能跨入下月(如 6.29~7.5)
 * @returns {Array<{seq:number, start:Date, end:Date}>}
 */
function computeWeeks(year, month) {
    const firstDay = new Date(year, month - 1, 1);
    const dayOfWeek = firstDay.getDay(); // 0=周日, 1=周一
    const offsetToFirstMonday = (8 - dayOfWeek) % 7;
    const firstMonday = new Date(year, month - 1, 1 + offsetToFirstMonday);

    const nextMonthFirstDay = new Date(year, month, 1);
    const nextDayOfWeek = nextMonthFirstDay.getDay();
    const nextOffset = (8 - nextDayOfWeek) % 7;
    const nextFirstMonday = new Date(year, month, 1 + nextOffset);

    const totalDays = Math.round((nextFirstMonday - firstMonday) / 86400000);
    const weekCount = Math.round(totalDays / 7);

    const weeks = [];
    for (let i = 0; i < weekCount; i++) {
        const start = new Date(firstMonday.getTime() + i * 7 * 86400000);
        const end = new Date(start.getTime() + 6 * 86400000);
        weeks.push({ seq: i + 1, start, end });
    }
    return { weeks };
}

/**
 * 生成第 N 周表头文案 —— 与前端 tpWeekLabel 一致
 * @param {Array<{seq:number,start:Date,end:Date}>} weeks 该月周列表
 */
function tpWeekLabelStatic(year, month, seq, weeks) {
    const w = (weeks || []).find(x => x.seq === seq);
    if (!w) return `第${seq}周`;
    const label = `${w.start.getMonth() + 1}.${w.start.getDate()}~${w.end.getMonth() + 1}.${w.end.getDate()}`;
    return `第${seq}周<br>${label}`;
}

// 下载导入模板(透视表 HTML xls, 与页面展示表格格式一致, 列含 版本/类型/特性/总体策略 + 每月 月计划/各周)
// 单元格内多卡片用换行, 卡片格式: 事项【责任人】Nd [状态 进展] 备注:xxx
router.get('/api/test-plan/import-template', (req, res) => {
    // 模板固定按 2026 年默认展示月份 6~12 月展开; 周数与周标签与页面 computeWeeksOfMonth 一致
    const templateMonths = [6, 7, 8, 9, 10, 11, 12];
    const weekSeqsByMonth = {};
    const weekLabelsByMonth = {};
    for (const m of templateMonths) {
        const { weeks } = computeWeeks(2026, m);
        const seqs = [0]; // 月计划必有
        for (const w of weeks) seqs.push(w.seq);
        seqs.sort((a, b) => a - b);
        weekSeqsByMonth[m] = seqs;
        weekLabelsByMonth[m] = weeks;
    }

    // 示例行(固定, 非真实数据): 与页面展示卡片文本格式一致
    const exampleRows = [
        {
            version: 'HCI7.0.0', type: '稳定性', feature: 'Epic1 双活功能',
            strategy: '可靠性基线测试+混沌故障测试+指标测试',
            cells: {
                // 6月: 月计划多卡 + 第2周单卡
                '6': { '0': ['存储双活基线测试【张三】3d [已完成] 备注:容灾切换验证\n混沌故障注入测试【李四】2d [进行中 50%] 备注:脑裂场景'], '2': ['可靠性指标采集【王五】1d [待办] 备注:RTO/RPO测量'] },
                // 7月: 月计划空(占位), 第1周多卡
                '7': { '1': ['4K随机读IOPS基线【孙七】3d [进行中 40%]\n混合读写长稳【孙七】2d [待办]'] }
            }
        }
    ];

    const fixedHeaders = ['版本', '类型', '特性', '总体策略'];
    const fixedWidths = [120, 90, 200, 360];
    const mpWidth = 400;
    const weekWidth = 200;

    let html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">';
    html += '<head><meta charset="utf-8"><!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet><x:Name>导入模板</x:Name><x:WorksheetOptions><x:Selected/><x:FreezePanes/><x:FrozenNoSplit/><x:SplitHorizontal>2</x:SplitHorizontal><x:TopRowBottomPane>2</x:TopRowBottomPane><x:ActivePane>2</x:ActivePane><x:ProtectContents>False</x:ProtectContents></x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--><style>';
    html += 'td,th{font-family:"Microsoft YaHei",sans-serif;font-size:11px;vertical-align:middle;}';
    html += 'th{background:#4a5568;color:#fff;font-weight:700;text-align:center;padding:8px 10px;border:1px solid #2d3748;white-space:nowrap;}';
    html += 'td{padding:6px 10px;border:1px solid #dfe3e8;white-space:pre-wrap;word-break:break-word;line-height:1.5;color:#1f2d3d;}';
    html += 'td.month-plan-cell{background:#f0f7ff;}';
    html += '</style></head><body>';
    html += `<p style="font-size:12px;color:#666;margin:4px 0 8px">模板说明: 每行对应一"版本×测试类型×特性"记录; 每月含"月计划"列与各周计划; 单元格内多卡片用换行, 卡片格式: "事项【责任人】工作量d [状态 进展] 备注:xxx", 状态支持: 已完成/进行中/阻塞/待办。请删除示例行后填写或按此结构扩展。</p>`;
    html += '<table border="1" cellspacing="0" cellpadding="0" style="border-collapse:collapse">';

    // === 表头第一行: 固定列 rowspan2 + 月份 colspan ===
    html += '<thead><tr>';
    fixedHeaders.forEach((h, i) => {
        html += `<th rowspan="2" style="width:${fixedWidths[i]}px">${xlsEscape(h)}</th>`;
    });
    templateMonths.forEach(m => {
        const ws = weekSeqsByMonth[m];
        html += `<th colspan="${ws.length}">${m}月</th>`;
    });
    html += '</tr>';
    // === 表头第二行: 每月 月计划 + 各周 ===
    html += '<tr>';
    templateMonths.forEach(m => {
        const ws = weekSeqsByMonth[m];
        for (const seq of ws) {
            const label = seq === 0 ? '月计划' : tpWeekLabelStatic(2026, m, seq, weekLabelsByMonth[m]);
            const isMp = seq === 0;
            html += `<th style="width:${isMp ? mpWidth : weekWidth}px">${label}</th>`;
        }
    });
    html += '</tr></thead><tbody>';

    // === 数据行: 每个特性一行, 单元格聚合该(月,周)所有卡片 ===
    for (const row of exampleRows) {
        html += '<tr>';
        html += `<td>${xlsEscape(row.version)}</td>`;
        html += `<td>${xlsEscape(row.type)}</td>`;
        html += `<td>${xlsEscape(row.feature)}</td>`;
        html += `<td>${xlsEscape(row.strategy)}</td>`;
        for (const m of templateMonths) {
            const mc = row.cells[String(m)] || {};
            for (const ws of weekSeqsByMonth[m]) {
                const cards = mc[String(ws)] || [];
                const cls = ws === 0 ? ' class="month-plan-cell"' : '';
                html += `<td${cls}>${xlsEscape(cards.join('\n'))}</td>`;
            }
        }
        html += '</tr>';
    }
    html += '</tbody></table></body></html>';

    res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="test-plan-import-template.xls"`);
    res.send(html);
    log.info('[TestPlan] 下载导入模板(透视表 xls)');
});

// 真实二进制 Excel(.xls/.xlsx) 导入: 收文件 -> python3 转 HTML 表格 -> 返回给前端复用 tpParsePivotXls
const xlsUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 20 * 1024 * 1024 },
});

router.post('/api/test-plan/import-excel', xlsUpload.single('file'), async (req, res) => {
    try {
        if (!req.file) {
            return res.status(400).json({ code: 1, msg: '未接收到文件参数 file' });
        }
        const originalName = (req.file.originalname || '').toLowerCase();
        const extOk = originalName.endsWith('.xls') || originalName.endsWith('.xlsx');
        if (!extOk) {
            return res.status(400).json({ code: 1, msg: '仅支持 .xls / .xlsx 文件' });
        }
        // 识别二进制 Excel: OLE2 魔数(D0 CF 11 E0 ...) 或 xlsx 的 zip 头(PK)
        const head = req.file.buffer.slice(0, 8);
        const ole2 = Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]);
        const isOle2 = req.file.buffer.length >= 8 && head.equals(ole2);
        const isZip = req.file.buffer.length >= 2 && head[0] === 0x50 && head[1] === 0x4B; // PK
        if (!isOle2 && !isZip) {
            return res.status(400).json({ code: 1, msg: '该文件不是有效的 Excel(.xls/.xlsx)文件：请使用「下载模板」下载的模板填写后导入' });
        }
        // 落盘临时文件(转 html 用)
        const tmpDir = os.tmpdir();
        const tmpPath = path.join(tmpDir, `tp_excel_${Date.now()}_${Math.random().toString(36).slice(2)}_${path.basename(req.file.originalname || 'import.xls')}`);
        fs.writeFileSync(tmpPath, req.file.buffer);
        const scriptPath = path.join(__dirname, '../../scripts/xls2html.py');
        let out;
        try {
            out = await new Promise((resolve, reject) => {
                execFile('python3', [scriptPath, tmpPath], { timeout: 30000, maxBuffer: 10 * 1024 * 1024 }, (err, stdout, stderr) => {
                    if (err) return reject(new Error((stderr || err.message || '').trim().slice(-500)));
                    return resolve(stdout);
                });
            });
        } finally {
            fs.unlink(tmpPath, () => {});
        }
        let parsed;
        try {
            parsed = JSON.parse(out);
        } catch (_) {
            return res.status(500).json({ code: 1, msg: 'Excel 转换结果解析失败' });
        }
        if (parsed.error) {
            return res.status(400).json({ code: 1, msg: parsed.error });
        }
        if (!parsed.html) {
            return res.status(400).json({ code: 1, msg: '未识别到表格内容，请使用「下载模板」的模板格式' });
        }
        return res.json({ code: 0, data: { html: parsed.html, months: parsed.months || [] } });
    } catch (error) {
        log.error('[TestPlan] import-excel 转换失败:', error.message);
        return res.status(500).json({ code: 1, msg: 'Excel 解析失败: ' + error.message });
    }
});

router.get('/api/test-plan/export-xls', async (req, res) => {
    try {
        const { year, version, type, feature, months } = req.query;
        const filters = { productCode: req.productCode };
        if (year !== undefined && year !== null && year !== '') {
            const parsedYear = parseInt(year);
            if (isNaN(parsedYear)) return res.status(400).json({ error: 'year 参数必须是整数' });
            filters.year = parsedYear;
        }
        if (version) filters.version = version;
        if (type) filters.type = type;
        if (feature) filters.feature = feature;
        if (months) {
            filters.months = String(months).split(',').map(m => parseInt(m)).filter(m => MONTHS.includes(m));
        }
        const data = await fetchRowsWithCells(filters);

        let monthList = filters.months && filters.months.length > 0
            ? filters.months.slice().sort((a, b) => a - b) : null;
        if (!monthList || monthList.length === 0) {
            const yearVal = filters.year || new Date().getFullYear();
            monthList = getDefaultMonths(yearVal).slice().sort((a, b) => a - b);
        }

        // 透视表结构: 每月固定 月计划(0) + 第1-4周(1-4), 取并集(数据有更多周则扩展)
        // 计算每月实际 week_seq 列
        const weekSeqsByMonth = {};
        for (const m of monthList) {
            const set = new Set([0]); // 月计划必有
            for (const row of data) {
                const mc = (row.cells && row.cells[String(m)]) || {};
                Object.keys(mc).forEach(ws => set.add(parseInt(ws)));
            }
            // 0,1,2,3,4,5,6 排序; 固定至少含 0-4
            [0,1,2,3,4].forEach(x => set.add(x));
            weekSeqsByMonth[m] = Array.from(set).sort((a,b) => a - b);
        }

        const fixedHeaders = ['版本', '类型', '特性', '总体策略'];
        const fixedWidths = [120, 90, 200, 360];
        const weekWidth = 130;

        let html = '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">';
        html += '<head><meta charset="utf-8"><!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet><x:Name>测试计划</x:Name><x:WorksheetOptions><x:Selected/><x:FreezePanes/><x:FrozenNoSplit/><x:SplitHorizontal>2</x:SplitHorizontal><x:TopRowBottomPane>2</x:TopRowBottomPane><x:ActivePane>2</x:ActivePane><x:ProtectContents>False</x:ProtectContents></x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--><style>';
        html += 'td,th{font-family:"Microsoft YaHei",sans-serif;font-size:11px;vertical-align:middle;}';
        html += 'th{background:#4a5568;color:#fff;font-weight:700;text-align:center;padding:8px 10px;border:1px solid #2d3748;white-space:nowrap;}';
        html += 'td{padding:6px 10px;border:1px solid #dfe3e8;white-space:pre-wrap;word-break:break-word;line-height:1.5;color:#1f2d3d;}';
        
        html += '</style></head><body>';
        html += '<table border="1" cellspacing="0" cellpadding="0" style="border-collapse:collapse">';

        // === 表头第一行: 固定列 rowspan2 + 月份 colspan + (操作可省) ===
        html += '<thead><tr>';
        fixedHeaders.forEach((h, i) => {
            html += `<th rowspan="2" style="width:${fixedWidths[i]}px">${xlsEscape(h)}</th>`;
        });
        monthList.forEach(m => {
            const ws = weekSeqsByMonth[m];
            html += `<th colspan="${ws.length}">${m}月</th>`;
        });
        html += '</tr>';
        // === 表头第二行: 每月 月计划 + 第1-4周 ===
        html += '<tr>';
        monthList.forEach(m => {
            for (const ws of weekSeqsByMonth[m]) {
                const label = ws === 0 ? '月计划' : `第${ws}周`;
                html += `<th style="width:${weekWidth}px">${label}</th>`;
            }
        });
        html += '</tr></thead><tbody>';

        // === 数据行: 每个特性一行, 单元格聚合该(月,周)所有卡片 ===
        for (const row of data) {
            html += '<tr>';
            html += `<td>${xlsEscape(row.version)}</td>`;
            html += `<td>${xlsEscape(row.type)}</td>`;
            html += `<td>${xlsEscape(row.feature)}</td>`;
            html += `<td>${xlsEscape(row.strategy)}</td>`;
            for (const m of monthList) {
                const mc = (row.cells && row.cells[String(m)]) || {};
                for (const ws of weekSeqsByMonth[m]) {
                    const cell = mc[String(ws)];
                    const cards = (cell && Array.isArray(cell.cards)) ? cell.cards : [];
                    let txt = '';
                    for (const c of cards) {
                        const st = TP_STATUS_LABEL[c.status] || c.status || '';
                        const prog = c.status_text || '';
                        const sp = (st && prog) ? `${st} ${prog}` : (st || prog);
                        const parts = [
                            c.name || '',
                            c.owner ? `【${c.owner}】` : '',
                            (c.workload !== null && c.workload !== undefined) ? `${c.workload}d` : '',
                            sp ? `[${sp}]` : '',
                            c.remark ? `备注:${c.remark}` : ''
                        ].filter(Boolean);
                        txt += (txt ? '\n' : '') + parts.join(' ');
                    }
                    html += `<td>${xlsEscape(txt)}</td>`;
                }
            }
            html += '</tr>';
        }
        html += '</tbody></table></body></html>';

        const filename = `test-plan-${filters.year || ''}-${new Date().toISOString().slice(0, 10)}.xls`;
        res.setHeader('Content-Type', 'application/vnd.ms-excel; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(filename)}"`);
        res.send(html);
        log.info(`[TestPlan] 导出 XLS(HTML): rows=${data.length}, year=${filters.year || ''}`);
    } catch (error) {
        log.error('[TestPlan] 导出 XLS 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

router.get('/api/test-plan/row/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        if (!id || isNaN(id)) {
            return res.status(400).json({ error: '无效的行 ID' });
        }
        const row = await fetchRowDetail(id, req.productCode);
        if (!row) {
            return res.status(404).json({ error: '行不存在' });
        }
        res.json({ data: row });
    } catch (error) {
        log.error('[TestPlan] 获取行详情失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 新增行
 * POST /api/test-plan/row
 * Body: { version, type, feature, strategy, sort }
 */
router.post('/api/test-plan/row', async (req, res) => {
    try {
        const { year, version, type, feature, strategy, sort } = req.body;
        if (!version || !type || !feature) {
            return res.status(400).json({ error: '版本、测试类型、特性名称均必填' });
        }
        const yearVal = year !== undefined && year !== null && year !== '' ? parseInt(year) : new Date().getFullYear();
        const createdBy = getEmployeeId(req);
        const [result] = await pool.query(
            `INSERT INTO test_plan_row (product_code, year, version, type, feature, strategy, sort, version_lock, created_by, updated_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
            [
                req.productCode || releaseProduct(version), yearVal,
                version,
                type,
                feature,
                strategy || null,
                sort !== undefined ? parseInt(sort) : 0,
                createdBy,
                createdBy
            ]
        );
        log.info(`[TestPlan] 新增行成功: id=${result.insertId}, year=${yearVal}, version=${version}, type=${type}, feature=${feature}`);
        res.json({ success: true, id: result.insertId });
    } catch (error) {
        log.error('[TestPlan] 新增行失败:', error.message);
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: '同年份同版本同测试类型下特性名称已存在' });
        }
        res.status(500).json({ error: error.message });
    }
});

/**
 * 修改行（含乐观锁校验）
 * PUT /api/test-plan/row/:id
 * Body: { version, type, feature, strategy, sort, version_lock }
 */
router.put('/api/test-plan/row/:id', async (req, res) => {
    let conn;
    try {
        const id = parseInt(req.params.id);
        if (!id || isNaN(id)) {
            return res.status(400).json({ error: '无效的行 ID' });
        }
        const { year, version, type, feature, strategy, sort, version_lock } = req.body;
        if (!version || !type || !feature) {
            return res.status(400).json({ error: '版本、测试类型、特性名称均必填' });
        }
        if (version_lock === undefined || version_lock === null) {
            return res.status(400).json({ error: '缺少 version_lock 乐观锁字段' });
        }

        const yearVal = year !== undefined && year !== null && year !== '' ? parseInt(year) : new Date().getFullYear();
        const updatedBy = getEmployeeId(req);

        conn = await pool.getConnection();
        await conn.beginTransaction();

        // 校验乐观锁（FOR UPDATE：并发事务串行化，避免快照读绕过 version_lock 校验）
        const [rows] = await conn.query(
            'SELECT version_lock FROM test_plan_row WHERE id = ? AND (? IS NULL OR product_code = ?) FOR UPDATE',
            [id, req.productCode || null, req.productCode || null]
        );
        if (rows.length === 0) {
            await conn.rollback(); conn.release();
            return res.status(404).json({ error: '行不存在' });
        }
        if (parseInt(version_lock) !== parseInt(rows[0].version_lock)) {
            await conn.rollback(); conn.release();
            return res.status(409).json({ error: '数据已被他人修改，请刷新后重试', version_lock: rows[0].version_lock });
        }

        await conn.query(
            `UPDATE test_plan_row
             SET year = ?, version = ?, type = ?, feature = ?, strategy = ?, sort = ?, version_lock = version_lock + 1, updated_by = ?, update_time = NOW()
             WHERE id = ?`,
            [
                yearVal,
                version,
                type,
                feature,
                strategy || null,
                sort !== undefined ? parseInt(sort) : 0,
                updatedBy,
                id
            ]
        );

        const [updated] = await conn.query('SELECT version_lock FROM test_plan_row WHERE id = ?', [id]);
        await conn.commit();
        conn.release();
        log.info(`[TestPlan] 更新行成功: id=${id}`);
        res.json({ success: true, version_lock: updated[0].version_lock });
    } catch (error) {
        if (conn) {
            try { await conn.rollback(); } catch (_) {}
            try { conn.release(); } catch (_) {}
        }
        log.error('[TestPlan] 更新行失败:', error.message);
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: '同年份同版本同测试类型下特性名称已存在' });
        }
        res.status(500).json({ error: error.message });
    }
});

/**
 * 删除行（事务级联删 cell+card）
 * DELETE /api/test-plan/row/:id
 */
router.delete('/api/test-plan/row/:id', async (req, res) => {
    let conn;
    try {
        const id = parseInt(req.params.id);
        if (!id || isNaN(id)) {
            return res.status(400).json({ error: '无效的行 ID' });
        }
        conn = await pool.getConnection();
        await conn.beginTransaction();
        const affected = await deleteRowCascade(conn, id, req.productCode);
        if (affected === 0) {
            await conn.rollback();
            conn.release();
            return res.status(404).json({ error: '行不存在' });
        }
        await conn.commit();
        conn.release();
        log.info(`[TestPlan] 删除行成功: id=${id}`);
        res.json({ success: true });
    } catch (error) {
        if (conn) {
            try { await conn.rollback(); } catch (_) {}
            try { conn.release(); } catch (_) {}
        }
        log.error('[TestPlan] 删除行失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 路由：单元格批量保存 ====================

/**
 * 批量保存单元格卡片
 * PUT /api/test-plan/cell
 * Body: { row_id, version_lock, cells: { month: { week_seq: { placeholder, cards: [...] } } } }
 * 响应: { success: true, version_lock: <新值> }
 */
router.put('/api/test-plan/cell', async (req, res) => {
    let conn;
    try {
        const { row_id, version_lock, cells } = req.body;
        if (!row_id || isNaN(parseInt(row_id))) {
            return res.status(400).json({ error: '缺少 row_id' });
        }
        if (version_lock === undefined || version_lock === null) {
            return res.status(400).json({ error: '缺少 version_lock 乐观锁字段' });
        }
        if (!cells || typeof cells !== 'object') {
            return res.status(400).json({ error: 'cells 必须是对象' });
        }

        conn = await pool.getConnection();
        await conn.beginTransaction();
        const newVersionLock = await saveCellsTransaction(conn, parseInt(row_id), { version_lock, cells }, req.productCode);
        await conn.commit();
        conn.release();
        res.json({ success: true, version_lock: newVersionLock });
    } catch (error) {
        if (conn) {
            try { await conn.rollback(); } catch (_) {}
            try { conn.release(); } catch (_) {}
        }
        if (error.code === 'VERSION_CONFLICT') {
            return res.status(409).json({ error: error.message });
        }
        if (error.code === 'NOT_FOUND') {
            return res.status(404).json({ error: error.message });
        }
        if (error.code === 'INVALID_CARD' || error.code === 'INVALID_MONTH' || error.code === 'INVALID_WEEK_SEQ') {
            return res.status(400).json({ error: error.message });
        }
        log.error('[TestPlan] 批量保存单元格失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 路由：选项 ====================

/**
 * 部分更新卡片：只允许修改 status + status_text（用于周计划页 DFX 卡片编辑进度）
 * PUT /api/test-plan/card/:id
 * 请求体：{ status, status_text }
 *   - status: done/prog/block/todo/neutral
 *   - status_text: prog 状态保留百分比（如 "60%"）；其它状态自动清空
 * 响应：{ success: true, status, status_text }
 */
router.put('/api/test-plan/card/:id', async (req, res) => {
    try {
        const id = parseInt(req.params.id);
        if (!id || isNaN(id)) return res.status(400).json({ error: 'id 非法' });
        const { status, status_text } = req.body || {};
        if (!status) return res.status(400).json({ error: 'status 必填' });
        const VALID = ['done', 'prog', 'block', 'todo', 'neutral'];
        if (!VALID.includes(status)) return res.status(400).json({ error: 'status 非法' });

        // status_text 清洗：done/block/todo/neutral 清空；prog 保留百分比
        let finalStatusText = '';
        if (status === 'prog') {
            finalStatusText = (status_text || '').trim();
        }

        const [result] = await pool.query(
            'UPDATE test_plan_card c JOIN test_plan_cell ce ON ce.id=c.cell_id JOIN test_plan_row r ON r.id=ce.row_id SET c.status=?, c.status_text=? WHERE c.id=? AND (? IS NULL OR r.product_code=?)',
            [status, finalStatusText, id, req.productCode || null, req.productCode || null]
        );
        if (result.affectedRows === 0) return res.status(404).json({ error: '卡片不存在' });

        res.json({ success: true, status, status_text: finalStatusText });
    } catch (err) {
        log.error('[TestPlan] 更新卡片进度失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

/**
 * 获取版本和类型列表（DISTINCT 聚合）
 * GET /api/test-plan/options
 */
router.get('/api/test-plan/options', async (req, res) => {
    try {
        const { year } = req.query;
        let yearClause = '';
        const params = [];
        if (year !== undefined && year !== null && year !== '') {
            yearClause = 'WHERE year = ?';
            params.push(parseInt(year));
        }
        if (req.productCode) {
            yearClause += (yearClause ? ' AND ' : 'WHERE ') + 'product_code = ?';
            params.push(req.productCode);
        }
        const [versions] = await pool.query(
            `SELECT DISTINCT version FROM test_plan_row ${yearClause} ORDER BY version`,
            params
        );
        const [types] = await pool.query(
            `SELECT DISTINCT type FROM test_plan_row ${yearClause} ORDER BY type`,
            params
        );
        res.json({
            versions: versions.map(v => v.version),
            types: types.map(t => t.type)
        });
    } catch (error) {
        log.error('[TestPlan] 获取选项失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 路由：年份展示月份配置 ====================

/**
 * 获取某年份的展示月份配置
 * GET /api/test-plan/year-config?year=2026
 * Query: year (必填)
 * 响应: { year, months: [...] }
 * Fallback: 2026 年无配置 → [6..12]，其他年无配置 → [1..12]
 */
router.get('/api/test-plan/year-config', async (req, res) => {
    try {
        const { year } = req.query;
        if (year === undefined || year === null || year === '') {
            return res.status(400).json({ error: '缺少 year 参数' });
        }
        const yearInt = parseInt(year);
        const [rows] = await pool.query(
            'SELECT year, months FROM test_plan_year_config WHERE year = ? AND product_code = ?',
            [yearInt, req.productCode || '']
        );
        if (rows.length === 0) {
            // Fallback
            const defaultMonths = getDefaultMonths(yearInt);
            return res.json({ year: yearInt, months: defaultMonths });
        }
        // 解析 months 字段 "1,6,7,8" → [1,6,7,8]
        const months = rows[0].months.split(',')
            .map(m => parseInt(m.trim()))
            .filter(m => MONTHS.includes(m));
        res.json({ year: rows[0].year, months });
    } catch (error) {
        log.error('[TestPlan] 获取年份配置失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 保存/更新某年份的展示月份配置
 * PUT /api/test-plan/year-config
 * Body: { year, months: [1, 6, 7, 8, ...] }
 * 响应: { success: true }
 */
router.put('/api/test-plan/year-config', async (req, res) => {
    try {
        const { year, months } = req.body;
        if (year === undefined || year === null || year === '') {
            return res.status(400).json({ error: '缺少 year 字段' });
        }
        const yearInt = parseInt(year);
        if (!Array.isArray(months) || months.length === 0) {
            return res.status(400).json({ error: 'months 必须是非空数组' });
        }
        // 校验每个月份在 1~12 范围内
        const validMonths = months
            .map(m => parseInt(m))
            .filter(m => MONTHS.includes(m));
        if (validMonths.length === 0) {
            return res.status(400).json({ error: 'months 中没有有效月份（1~12）' });
        }
        const monthsStr = validMonths.sort((a, b) => a - b).join(',');

        // Upsert: 存在则更新，不存在则插入
        await pool.query(
            `INSERT INTO test_plan_year_config (year, months, product_code)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE months = VALUES(months), update_time = NOW()`,
            [yearInt, monthsStr, req.productCode || '']
        );
        log.info(`[TestPlan] 保存年份配置: year=${yearInt}, months=${monthsStr}`);
        res.json({ success: true, year: yearInt, months: validMonths });
    } catch (error) {
        log.error('[TestPlan] 保存年份配置失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 路由：种子数据（仅 debug） ====================

/**
 * 灌入种子数据（仅 debug 模式）
 * POST /api/test-plan/seed
 * 允许重复执行（先清空再插入）
 */
router.post('/api/test-plan/seed', async (req, res) => {
    if (!config.isDebugMode()) {
        return res.status(403).json({ error: '仅调试环境可执行种子数据灌入' });
    }
    let conn;
    try {
        const seedData = require('./test_plan_seed');
        if (req.productCode && req.productCode !== 'hci') return res.status(400).json({ error: '内置计划仅包含 HCI 示例数据' });
        conn = await pool.getConnection();
        await conn.beginTransaction();

        // 当前产品的单元格和卡片随计划行级联删除。
        await conn.query('DELETE FROM test_plan_row WHERE product_code = ?', [req.productCode || '']);

        let rowCount = 0;
        let cellCount = 0;
        let cardCount = 0;

        for (let i = 0; i < seedData.length; i++) {
            const row = seedData[i];
            const yearVal = row.year || new Date().getFullYear();
            if (!req.productCode) {
                await conn.query('DELETE FROM test_plan_row WHERE product_code = ? AND year = ? AND version = ? AND type = ? AND feature = ?',
                    ['hci', yearVal, row.version, row.type, row.feature]);
            }
            const [rowResult] = await conn.query(
                `INSERT INTO test_plan_row (product_code, year, version, type, feature, strategy, sort, version_lock)
                 VALUES (?, ?, ?, ?, ?, ?, ?, 0)`,
                ['hci', yearVal, row.version, row.type, row.feature, row.strategy || null, row.sort || (seedData.length - i)]
            );
            rowCount++;
            const rowId = rowResult.insertId;

            for (const monthKey of Object.keys(row.cells || {})) {
                const month = parseInt(monthKey);
                const weekPayload = row.cells[monthKey] || {};
                for (const weekSeqKey of Object.keys(weekPayload)) {
                    const weekSeq = parseInt(weekSeqKey);
                    const cellData = weekPayload[weekSeqKey] || {};
                    const { placeholder, cards } = cellData;

                    const [cellResult] = await conn.query(
                        `INSERT INTO test_plan_cell (row_id, month, week_seq, placeholder)
                         VALUES (?, ?, ?, ?)`,
                        [rowId, month, weekSeq, placeholder || null]
                    );
                    cellCount++;
                    const cellId = cellResult.insertId;

                    const cardList = Array.isArray(cards) ? cards : [];
                    for (let j = 0; j < cardList.length; j++) {
                        const card = cardList[j];
                        const workloadVal = (card.workload !== undefined && card.workload !== null && card.workload !== '')
                            ? Number(card.workload) : null;
                        await conn.query(
                            `INSERT INTO test_plan_card (cell_id, seq, status, status_text, remark, name, owner, workload, wrap)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                            [
                                cellId,
                                card.seq !== undefined ? card.seq : j,
                                card.status || 'neutral',
                                card.status_text || null,
                                card.remark || null,
                                card.name,
                                card.owner || null,
                                workloadVal,
                                card.wrap ? 1 : 0
                            ]
                        );
                        cardCount++;
                    }
                }
            }
        }

        await conn.commit();
        conn.release();
        log.info(`[TestPlan] 种子数据灌入成功: ${rowCount} 行, ${cellCount} 单元格, ${cardCount} 卡片`);
        res.json({ success: true, rows: rowCount, cells: cellCount, cards: cardCount });
    } catch (error) {
        if (conn) {
            try { await conn.rollback(); } catch (_) {}
            try { conn.release(); } catch (_) {}
        }
        log.error('[TestPlan] 种子数据灌入失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 路由：批量导入 CSV ====================

/**
 * 批量导入测试计划（CSV）
 * POST /api/test-plan/import
 * Body: { year, mode: 'merge'|'replace', csv: '<CSV文本>' }
 * CSV 格式 = 导出格式: 版本,类型,特性,总体策略,月份,周序号,状态,事项描述,责任人,工作量,进展,备注
 * 周序号: "月计划"=0, "第N周"=N
 * 状态: 已完成/进行中/阻塞/待办
 * mode=merge: 按 version+type+feature 匹配, 行已存在则更新strategy+追加卡片, 不存在则新建
 * mode=replace: 先删除该 year 下所有行, 再全量插入
 */
const TP_STATUS_LABEL_REV = { '已完成': 'done', '进行中': 'prog', '阻塞': 'block', '待办': 'todo' };

// CSV 单行解析（支持引号包裹、引号内逗号、双引号转义）
function parseCsvLine(line) {
    const cells = [];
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
            if (ch === '"') inQuote = true;
            else if (ch === ',') { cells.push(cur); cur = ''; }
            else cur += ch;
        }
    }
    cells.push(cur);
    return cells;
}

// CSV 注入防护：剥离 Excel 公式前缀
function sanitizeCsvValue(v) {
    if (typeof v !== 'string') return v;
    const trimmed = v.trim();
    if (/^[=+\-@]/.test(trimmed) && /[a-zA-Z(]/.test(trimmed)) {
        return "'" + trimmed;
    }
    return v;
}

function parseWeekSeq(raw) {
    if (raw === undefined || raw === null || raw === '') return null;
    const s = String(raw).trim();
    if (s === '月计划' || s === '0') return 0;
    const m = s.match(/第(\d+)周/);
    if (m) return parseInt(m[1]);
    const n = parseInt(s);
    if (!isNaN(n) && n >= 0) return n;
    return null;
}

// ==================== 路由：批量导入(透视表结构化JSON) ====================
/**
 * POST /api/test-plan/import-pivot
 * Body: { year, mode:'merge'|'replace', rows:[{version,type,feature,strategy,cells:{month:{week:[cards]}}}]}
 * 接收前端解析透视 xls 后的结构化数据, 智能合并入库
 */
router.post('/api/test-plan/import-pivot', async (req, res) => {
    let conn;
    try {
        const { year, mode, rows } = req.body || {};
        if (!Array.isArray(rows) || rows.length === 0) {
            return res.status(400).json({ error: 'rows 数据为空或格式不对' });
        }
        const yearVal = year !== undefined && year !== null && year !== '' ? parseInt(year) : new Date().getFullYear();
        if (isNaN(yearVal)) return res.status(400).json({ error: 'year 参数必须是整数' });
        const mergeMode = mode !== 'replace';

        const errors = [];
        const createdBy = getEmployeeId(req);

        // 校验所有卡片
        for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (!r.version || !r.type || !r.feature) {
                errors.push({ row: i + 1, message: '版本/类型/特性不能为空' });
            }
            if (r.cells) {
                for (const mk of Object.keys(r.cells)) {
                    for (const wk of Object.keys(r.cells[mk])) {
                        for (const c of r.cells[mk][wk]) {
                            const err = validateCard(c);
                            if (err) errors.push({ row: i + 1, message: `${mk}月${wk===0?'月计划':'第'+wk+'周'}: ${err}` });
                        }
                    }
                }
            }
        }

        conn = await pool.getConnection();
        await conn.beginTransaction();

        let newRows = 0, updatedRows = 0, newCells = 0, newCards = 0;
        const existMap = await existingImportRows(conn, yearVal, req.productCode, rows, !mergeMode);

        for (const pRow of rows) {
            if (!pRow.version || !pRow.type || !pRow.feature) continue;
            const key = importKey(pRow);
            let rowId;
            if (mergeMode && existMap.has(key)) {
                const ex = existMap.get(key);
                rowId = ex.id;
                if (pRow.strategy !== null && pRow.strategy !== undefined) {
                    await conn.query('UPDATE test_plan_row SET strategy = ?, version_lock = version_lock + 1, updated_by = ? WHERE id = ?', [pRow.strategy, createdBy, rowId]);
                }
                updatedRows++;
            } else {
                const [r] = await conn.query(
                    `INSERT INTO test_plan_row (product_code, year, version, type, feature, strategy, sort, version_lock, created_by, updated_by)
                     VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
                    [req.productCode || existMap.get(key)?.product_code || releaseProduct(pRow.version), yearVal, pRow.version, pRow.type, pRow.feature, pRow.strategy || null, createdBy, createdBy]
                );
                rowId = r.insertId;
                newRows++;
            }

            if (!pRow.cells) continue;
            for (const mk of Object.keys(pRow.cells)) {
                const month = parseInt(mk);
                if (isNaN(month) || month < 1 || month > 12) continue;
                for (const wk of Object.keys(pRow.cells[mk])) {
                    const weekSeq = parseInt(wk);
                    if (isNaN(weekSeq) || weekSeq < 0) continue;
                    const cards = pRow.cells[mk][wk];
                    if (!Array.isArray(cards) || cards.length === 0) continue;

                    let cellId;
                    if (mergeMode) {
                        const [exCells] = await conn.query('SELECT id FROM test_plan_cell WHERE row_id = ? AND month = ? AND week_seq = ?', [rowId, month, weekSeq]);
                        if (exCells.length) cellId = exCells[0].id;
                    }
                    if (!cellId) {
                        const [c] = await conn.query('INSERT INTO test_plan_cell (row_id, month, week_seq, placeholder) VALUES (?, ?, ?, null)', [rowId, month, weekSeq]);
                        cellId = c.insertId;
                        newCells++;
                    }
                    const [maxSeq] = await conn.query('SELECT COALESCE(MAX(seq), -1) AS m FROM test_plan_card WHERE cell_id = ?', [cellId]);
                    let seq = maxSeq[0].m;
                    for (const card of cards) {
                        const wv = (card.workload !== undefined && card.workload !== null && card.workload !== '') ? Number(card.workload) : null;
                        const cardErr = validateCard(card);
                        if (cardErr) {
                            errors.push({ row: null, message: `${month}月${weekSeq===0?'月计划':'第'+weekSeq+'周'}: ${cardErr}` });
                            continue;
                        }
                        seq++;
                        await conn.query(
                            `INSERT INTO test_plan_card (cell_id, seq, status, status_text, remark, name, owner, workload, wrap)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
                            [cellId, seq, card.status || 'todo', card.status_text || null, card.remark || null, card.name, card.owner || null, wv]
                        );
                        newCards++;
                    }
                }
            }
        }

        await conn.commit();
        conn.release();
        log.info(`[TestPlan] 透视导入成功(mode=${mergeMode?'merge':'replace'}): 新建行${newRows} 更新行${updatedRows} 新建单元格${newCells} 新建卡片${newCards} 错误${errors.length}`);
        res.json({ success: true, summary: { newRows, updatedRows, newCells, newCards, errors: errors.length }, errors });
    } catch (error) {
        if (conn) { try { await conn.rollback(); } catch (_) {} try { conn.release(); } catch (_) {} }
        log.error('[TestPlan] 透视导入失败:', error.message);
        if (error.status) return res.status(error.status).json({ error: error.message });
        if (error.code === 'ER_DUP_ENTRY') return res.status(400).json({ error: '存在重复的 版本+类型+特性 组合' });
        res.status(500).json({ error: error.message });
    }
});

router.post('/api/test-plan/import', async (req, res) => {
    let conn;
    try {
        const { year, mode, csv } = req.body || {};
        if (!csv || typeof csv !== 'string' || csv.trim() === '') {
            return res.status(400).json({ error: 'CSV 内容不能为空' });
        }
        const yearVal = year !== undefined && year !== null && year !== '' ? parseInt(year) : new Date().getFullYear();
        if (isNaN(yearVal)) return res.status(400).json({ error: 'year 参数必须是整数' });
        const mergeMode = mode !== 'replace'; // 默认 merge

        // 去掉 BOM, 按行拆分
        const text = csv.replace(/^﻿/, '');
        // CSV 逻辑行拆分: 引号内的换行不拆(单元格内多行), 引号外换行才拆
        const rawLines = [];
        let curLine = '';
        let inQuote = false;
        for (let i = 0; i < text.length; i++) {
            const ch = text[i];
            if (inQuote) {
                curLine += ch;
                if (ch === '"') {
                    if (text[i + 1] === '"') { curLine += '"'; i++; }  // 双引号转义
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
        if (lines.length < 2) {
            return res.status(400).json({ error: 'CSV 至少需要表头 + 1 行数据' });
        }

        // 校验表头
        const headers = parseCsvLine(lines[0]).map(h => h.trim());
        const expectHeaders = TP_EXPORT_HEADERS;
        if (headers.length < expectHeaders.length) {
            return res.status(400).json({ error: `CSV 列数不足, 期望 ${expectHeaders.length} 列, 实际 ${headers.length} 列` });
        }

        // 解析 + 校验所有数据行
        const errors = [];
        const parsedRows = []; // { version, type, feature, strategy, cells: {month: {week: [cards]}} }
        const rowMap = new Map(); // key=version|type|feature -> index

        for (let li = 1; li < lines.length; li++) {
            const cells = parseCsvLine(lines[li]).map(sanitizeCsvValue);
            // 新列序: 版本,类型,特性,总体策略,月份,周序号,事项描述,责任人,工作量,状态/进展,备注
            const [version, type, feature, strategy, monthRaw, weekRaw, name, owner, workload, statusProgress, remark] = cells;
            // 从"状态/进展"拆出状态文案与进展: 已知状态词优先匹配
            const _sp = String(statusProgress || '').trim();
            let statusLabel = '', statusText = '';
            const knownStatuses = ['已完成', '进行中', '阻塞', '待办'];
            const matched = knownStatuses.find(st => _sp.startsWith(st));
            if (matched) {
                statusLabel = matched;
                statusText = _sp.slice(matched.length).trim();
            } else {
                // 无状态词前缀, 整列当进展(如纯百分比/◐)
                statusText = _sp;
            }

            if (!version || !type || !feature) {
                errors.push({ row: li + 1, message: '版本/类型/特性不能为空' });
                continue;
            }
            const month = parseInt(monthRaw);
            if (isNaN(month) || month < 1 || month > 12) {
                errors.push({ row: li + 1, message: `月份非法: ${monthRaw}` });
                continue;
            }
            const weekSeq = parseWeekSeq(weekRaw);
            if (weekSeq === null) {
                errors.push({ row: li + 1, message: `周序号非法: ${weekRaw}` });
                continue;
            }

            const key = `${version}|${type}|${feature}`;
            let pIdx = rowMap.get(key);
            if (pIdx === undefined) {
                pIdx = parsedRows.length;
                rowMap.set(key, pIdx);
                parsedRows.push({ version, type, feature, strategy: strategy || null, cells: {} });
            } else if (strategy && !parsedRows[pIdx].strategy) {
                parsedRows[pIdx].strategy = strategy;
            }

            // 每格一行: 事项/责任人/工时/状态进展/备注 用 \n 拆成多卡, 按下标对应
            const names = String(name || '').split('\n');
            const owners = String(owner || '').split('\n');
            const workloads = String(workload || '').split('\n');
            const sps = String(statusProgress || '').split('\n');
            const remarks = String(remark || '').split('\n');
            const cardCount = names.filter(x => x.trim() !== '').length;
            if (cardCount === 0) continue;  // 空单元格占位

            const cellKey = String(month);
            if (!parsedRows[pIdx].cells[cellKey]) parsedRows[pIdx].cells[cellKey] = {};
            if (!parsedRows[pIdx].cells[cellKey][String(weekSeq)]) parsedRows[pIdx].cells[cellKey][String(weekSeq)] = [];

            for (let ci = 0; ci < names.length; ci++) {
                const cname = (names[ci] || '').trim();
                if (!cname) continue;  // 空行跳过
                const cowner = (owners[ci] || '').trim();
                const cwl = (workloads[ci] || '').trim();
                const csp = (sps[ci] || '').trim();
                const crem = (remarks[ci] || '').trim();
                // 拆状态/进展
                let cstatusLabel = '', cstatusText = '';
                const cmatched = knownStatuses.find(st => csp.startsWith(st));
                if (cmatched) { cstatusLabel = cmatched; cstatusText = csp.slice(cmatched.length).trim(); }
                else { cstatusText = csp; }
                const cardErr = validateCard({ status: TP_STATUS_LABEL_REV[cstatusLabel] || 'todo', name: cname, owner: cowner, workload: cwl, remark: crem });
                if (cardErr) { errors.push({ row: li + 1, message: `第${ci+1}条: ${cardErr}` }); continue; }
                parsedRows[pIdx].cells[cellKey][String(weekSeq)].push({
                    status: TP_STATUS_LABEL_REV[cstatusLabel] || 'todo',
                    name: cname,
                    owner: cowner,
                    workload: cwl === '' ? null : Number(cwl),
                    status_text: cstatusText || null,
                    remark: crem || null
                });
            }
        }

        if (parsedRows.length === 0) {
            return res.status(400).json({ error: '没有可导入的有效数据行', errors });
        }

        // 有错误时仍允许导入（跳过错误行），但返回错误清单
        const createdBy = getEmployeeId(req);

        conn = await pool.getConnection();
        await conn.beginTransaction();

        let newRows = 0, updatedRows = 0, newCells = 0, newCards = 0;
        const existMap = await existingImportRows(conn, yearVal, req.productCode, parsedRows, !mergeMode);

        for (const pRow of parsedRows) {
            const key = importKey(pRow);
            let rowId;

            if (mergeMode && existMap.has(key)) {
                // 行已存在: 更新 strategy
                const ex = existMap.get(key);
                rowId = ex.id;
                if (pRow.strategy !== null && pRow.strategy !== undefined) {
                    await conn.query(
                        'UPDATE test_plan_row SET strategy = ?, version_lock = version_lock + 1, updated_by = ? WHERE id = ?',
                        [pRow.strategy, createdBy, rowId]
                    );
                }
                updatedRows++;
            } else {
                // 新建行
                const [r] = await conn.query(
                    `INSERT INTO test_plan_row (product_code, year, version, type, feature, strategy, sort, version_lock, created_by, updated_by)
                     VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
                    [req.productCode || existMap.get(key)?.product_code || releaseProduct(pRow.version), yearVal, pRow.version, pRow.type, pRow.feature, pRow.strategy, createdBy, createdBy]
                );
                rowId = r.insertId;
                newRows++;
            }

            // 处理 cells/cards
            for (const monthKey of Object.keys(pRow.cells)) {
                const month = parseInt(monthKey);
                for (const weekKey of Object.keys(pRow.cells[monthKey])) {
                    const weekSeq = parseInt(weekKey);
                    const cards = pRow.cells[monthKey][weekKey];
                    if (!cards.length) continue;

                    // 查现有 cell
                    let cellId;
                    if (mergeMode) {
                        const [exCells] = await conn.query(
                            'SELECT id FROM test_plan_cell WHERE row_id = ? AND month = ? AND week_seq = ?',
                            [rowId, month, weekSeq]
                        );
                        if (exCells.length) cellId = exCells[0].id;
                    }
                    if (!cellId) {
                        const [c] = await conn.query(
                            'INSERT INTO test_plan_cell (row_id, month, week_seq, placeholder) VALUES (?, ?, ?, null)',
                            [rowId, month, weekSeq]
                        );
                        cellId = c.insertId;
                        newCells++;
                    }

                    // 追加卡片: seq 取当前最大+1
                    const [maxSeq] = await conn.query(
                        'SELECT COALESCE(MAX(seq), -1) AS m FROM test_plan_card WHERE cell_id = ?', [cellId]
                    );
                    let seq = maxSeq[0].m;
                    for (const card of cards) {
                        seq++;
                        await conn.query(
                            `INSERT INTO test_plan_card (cell_id, seq, status, status_text, remark, name, owner, workload, wrap)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)`,
                            [cellId, seq, card.status, card.status_text, card.remark, card.name, card.owner, card.workload]
                        );
                        newCards++;
                    }
                }
            }
        }

        await conn.commit();
        conn.release();

        log.info(`[TestPlan] 导入成功(mode=${mergeMode ? 'merge' : 'replace'}): 新建行${newRows} 更新行${updatedRows} 新建单元格${newCells} 新建卡片${newCards} 错误${errors.length}`);
        res.json({
            success: true,
            summary: { newRows, updatedRows, newCells, newCards, errors: errors.length },
            errors
        });
    } catch (error) {
        if (conn) {
            try { await conn.rollback(); } catch (_) {}
            try { conn.release(); } catch (_) {}
        }
        log.error('[TestPlan] 批量导入失败:', error.message);
        if (error.status) return res.status(error.status).json({ error: error.message });
        if (error.code === 'ER_DUP_ENTRY') {
            return res.status(400).json({ error: '存在重复的 版本+类型+特性 组合（同年份下唯一）' });
        }
        res.status(500).json({ error: error.message });
    }
});

module.exports = { init, router };
