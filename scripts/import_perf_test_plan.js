#!/usr/bin/env node
/**
 * 一次性脚本：解析 /root/workspace/2026-dfx-test-plan-perf.html 的性能测试计划表格
 * 写入 dfx_ops_console_debug 数据库（test_plan_row / cell / card）
 *
 * 卡片字段映射规则：
 *   - status: 全部 'todo'（HTML 中无 status 概念，性能数据都是待执行/进行中）
 *   - status_text: 月计划卡片取"事项N"开头一行作为 status_text（如"事项1："）
 *                  周计划单元格无"事项N"结构，status_text 留空（fallback 到 'todo' 默认 ◐）
 *   - name: 月计划 → 事项的"1）...内容..."（首行后到下一个事项前）
 *          周计划 → 整个单元格文本（如"彭希66513 7470内存分层1d+5480内存分析1d"）
 *   - owner: 从文本中提取"@姓名工号"格式；周计划从"姓名工号"前缀解析
 *   - workload: 月计划从"3）工作量：3人天"解析；周计划从"...3d"、"...5d"累加
 *   - wrap: 月计划多事项 → true；周计划单条 → false
 *
 * placeholder: '/' → 占位符；空格 ' ' → 空单元格（无卡片）
 */

'use strict';

const fs = require('fs');
const path = require('path');
const config = require('../config');
const mysql = require('mysql2/promise');

config.setDebugMode(true);

const HTML_FILE = '/root/workspace/2026-dfx-test-plan-perf.html';
const YEAR = 2026;
const MONTHS = [6, 7, 8, 9, 10, 11, 12];

// TP_OWNER_OPTIONS 中已知的 owner 名 → 工号映射（用于解析周计划里"姓名工号"前缀）
const KNOWN_OWNERS = [
    '瞿佳胜36134', '程祖钊63369', '郝伟59032', '黄京源84417',
    '梁锦荣49275', 'sample-user00000', '罗旭79579', '卢正勇22582',
    '彭希66513', '丘瑞威w62018', '宋俊肖14101', '汪仕鑫00000',
    '吴伟鹏99823', '许昌胜00000', '严由欣50624', '员佳毅00000',
    '朱国方88043'
];

// 把"姓名工号"或"@姓名工号"统一为 "@姓名工号"
function normalizeOwner(raw) {
    if (!raw) return null;
    const s = String(raw).trim();
    if (!s) return null;
    // 匹配 @姓名工号 或 姓名(工号) 或 姓名工号
    const m = s.match(/^@?([^(]+?)\(?([A-Za-z0-9]+)\)?$/);
    if (m && m[1] && m[2]) {
        return `@${m[1]}${m[2]}`;
    }
    return null;
}

// 从周计划文本中提取 owner（文本开头常为 "彭希66513 ..."）
function extractOwnerFromWeekText(text) {
    if (!text || text === '/' || text === ' ') return null;
    const trimmed = text.trim();
    for (const known of KNOWN_OWNERS) {
        // 文本开头是该 known owner
        if (trimmed.startsWith(known)) {
            return '@' + known;
        }
        // 也可能 "@姓名工号" 出现在文本任意位置
        const atIdx = trimmed.indexOf('@' + known);
        if (atIdx !== -1) {
            return '@' + known;
        }
    }
    return null;
}

// 从周计划文本中累加工作量（"3d"、"5d" 等）
// 注意：d 后必须是非字母（边界、标点、空格、字符串尾），避免误匹配 "downtime" 开头的 d
function extractWorkloadFromWeekText(text) {
    if (!text || text === '/' || text === ' ') return null;
    const matches = text.match(/(\d+(?:\.\d+)?)\s*d(?![a-zA-Z])/g);
    if (!matches || matches.length === 0) return null;
    const total = matches.reduce((sum, m) => {
        const n = parseFloat(m);
        return sum + (isNaN(n) ? 0 : n);
    }, 0);
    return total > 0 ? Math.round(total * 10) / 10 : null;
}

// 从月计划单元格文本中提取多张卡片
function parseMonthPlanCards(text) {
    if (!text) return [];
    const trimmed = String(text).trim();
    if (!trimmed || trimmed === '/' || trimmed === ' ') return [];

    // 按"事项N："切分（保留事项内容直到下一个"事项N："前）
    const cards = [];
    // 用正则匹配所有 "事项N：..." 段，N 为 1~99
    const itemRegex = /事项\s*(\d+)\s*：([\s\S]*?)(?=事项\s*\d+\s*：|$)/g;
    let m;
    while ((m = itemRegex.exec(trimmed)) !== null) {
        const itemNum = parseInt(m[1]);
        const body = m[2].trim();

        // 提取 owner：匹配 "责任人：@姓名工号" 或 "@姓名工号"
        let owner = null;
        const ownerMatch = body.match(/责任人[:：]\s*@?([^\s；;,，]+)/);
        if (ownerMatch) {
            owner = normalizeOwner(ownerMatch[1]);
        } else {
            // 退一步：直接找 "@姓名工号"
            const atMatch = body.match(/@([^\s；;,，]+)/);
            if (atMatch) owner = normalizeOwner(atMatch[1]);
        }

        // 提取 workload："3）工作量：3人天"
        let workload = null;
        const wlMatch = body.match(/工作量[:：]\s*(\d+(?:\.\d+)?)\s*人天/);
        if (wlMatch) {
            workload = parseFloat(wlMatch[1]);
        }

        // 提取 name：取 "1）..." 那一行内容（去掉行尾的"；"）
        let name = '';
        const nameMatch = body.match(/^1[）)]\s*([^\n]+)/);
        if (nameMatch) {
            name = nameMatch[1].trim().replace(/[；;]\s*$/, '');
        } else {
            // fallback：取 body 第一行
            const firstLine = body.split('\n')[0];
            name = firstLine ? firstLine.trim() : body.slice(0, 50);
        }
        if (!name) name = `事项${itemNum}`;

        cards.push({
            status: 'todo',
            status_text: '',
            name: name,
            owner: owner,
            workload: workload,
            wrap: false
        });
    }
    return cards;
}

// 解析周计划单元格文本，返回卡片数组（通常 1 张卡片）
function parseWeekCellCards(text) {
    if (!text) return [];
    const trimmed = String(text).trim();
    if (!trimmed || trimmed === '/') {
        // placeholder
        return { placeholder: '/', cards: [] };
    }
    if (trimmed === '' || trimmed === ' ') {
        return { placeholder: null, cards: [] };
    }
    // 处理 "/（说明文字）" 这种情况：以 / 开头但后面有内容，按 / 占位符处理（忽略说明）
    if (trimmed.startsWith('/')) {
        return { placeholder: '/', cards: [] };
    }

    const owner = extractOwnerFromWeekText(trimmed);
    const workload = extractWorkloadFromWeekText(trimmed);
    // name 直接用整段文本（去掉前后空白），保留多行结构（如有）
    const name = trimmed;

    return {
        placeholder: null,
        cards: [{
            status: 'todo',
            status_text: '',
            name: name,
            owner: owner,
            workload: workload,
            wrap: false
        }]
    };
}

// 主函数
async function main() {
    const html = fs.readFileSync(HTML_FILE, 'utf8');

    // 1. 提取所有 <tr data-type="性能" ...>...</tr>
    const rows = [];
    const trRegex = /<tr\s+data-type="([^"]+)"\s+data-version="([^"]+)"\s+data-feature="([^"]+)">([\s\S]*?)<\/tr>/g;
    let trMatch;
    while ((trMatch = trRegex.exec(html)) !== null) {
        const type = trMatch[1];
        const version = trMatch[2];
        const feature = trMatch[3];
        const trBody = trMatch[4];

        // 提取 strategy：第 4 个 fixed-col 单元格
        const fixedTds = [];
        const tdRegex = /<td\s+class="fixed-col[^"]*">([\s\S]*?)<\/td>/g;
        let tdMatch;
        while ((tdMatch = tdRegex.exec(trBody)) !== null) {
            fixedTds.push(tdMatch[1].trim());
        }
        const strategy = fixedTds[3] || '';

        // 提取月份单元格：按 <td data-month="N" ...>text</td> 顺序
        // month 6~12，每个 month 内 td 顺序为：month-plan, week1, week2, ...
        const cellsByMonth = {};
        for (const m of MONTHS) {
            cellsByMonth[m] = { monthPlan: null, weeks: [] };
        }

        // 匹配 <td data-month="N"[ class="month-plan"]>CONTENT</td>（注意 col-hidden 单元格也要跳过）
        // 用更精确的正则：data-month 后可能有 class="month-plan" 或无 class
        const monthTdRegex = /<td\s+data-month="(\d+)"(?:\s+class="([^"]*)")?>([\s\S]*?)<\/td>/g;
        let mTdMatch;
        while ((mTdMatch = monthTdRegex.exec(trBody)) !== null) {
            const m = parseInt(mTdMatch[1]);
            const cls = mTdMatch[2] || '';
            const content = mTdMatch[3];
            // 跳过折叠占位列（data-month="N-collapsed"）— 实际上正则 \d+ 不会匹配 "N-collapsed"
            if (!MONTHS.includes(m)) continue;
            if (cls.includes('month-plan')) {
                cellsByMonth[m].monthPlan = content;
            } else if (cls.includes('col-hidden')) {
                // 折叠占位 td，跳过
                continue;
            } else {
                cellsByMonth[m].weeks.push(content);
            }
        }

        rows.push({ type, version, feature, strategy, cellsByMonth });
    }

    console.log(`解析到 ${rows.length} 行性能数据`);

    // 2. 连接数据库
    const cfg = config.getDatabaseConfig();
    const pool = mysql.createPool(cfg);
    const conn = await pool.getConnection();
    await conn.beginTransaction();

    try {
        // 先删除现有 2026 年性能数据，避免重复插入（每次执行幂等）
        // 必须按 FK 依赖顺序删：card → cell → row
        const [existingRows] = await conn.query(
            'SELECT id FROM test_plan_row WHERE year = ? AND type = ?',
            [YEAR, '性能']
        );
        if (existingRows.length > 0) {
            const rowIds = existingRows.map(r => r.id);
            console.log(`删除现有 ${rowIds.length} 行性能数据（含 cells/cards）...`);
            // 删 card
            await conn.query(
                `DELETE FROM test_plan_card WHERE cell_id IN (SELECT id FROM test_plan_cell WHERE row_id IN (?))`,
                [rowIds]
            );
            await conn.query(
                `DELETE FROM test_plan_cell WHERE row_id IN (?)`,
                [rowIds]
            );
            await conn.query(
                `DELETE FROM test_plan_row WHERE id IN (?)`,
                [rowIds]
            );
        }

        let rowCount = 0, cellCount = 0, cardCount = 0;

        // 3. 逐行插入
        for (const row of rows) {
            // 插入 test_plan_row
            const [rowResult] = await conn.query(
                `INSERT INTO test_plan_row (year, version, type, feature, strategy, sort, version_lock)
                 VALUES (?, ?, ?, ?, ?, ?, 0)`,
                [YEAR, row.version, row.type, row.feature, row.strategy || null, 100 - rowCount, 0]
            );
            rowCount++;
            const rowId = rowResult.insertId;

            // 插入每个月的 cells
            for (const m of MONTHS) {
                const monthData = row.cellsByMonth[m];
                // 月计划 cell (week_seq = 0)
                const monthPlanContent = monthData.monthPlan || '';
                const mpCards = parseMonthPlanCards(monthPlanContent);
                let mpPlaceholder = null;
                if (monthPlanContent.trim() === '/' || monthPlanContent.trim() === '') {
                    if (monthPlanContent.trim() === '/') mpPlaceholder = '/';
                }
                const [mpCellRes] = await conn.query(
                    `INSERT INTO test_plan_cell (row_id, month, week_seq, placeholder)
                     VALUES (?, ?, 0, ?)`,
                    [rowId, m, mpPlaceholder]
                );
                cellCount++;
                const mpCellId = mpCellRes.insertId;
                for (let i = 0; i < mpCards.length; i++) {
                    const c = mpCards[i];
                    try {
                        await conn.query(
                            `INSERT INTO test_plan_card (cell_id, seq, status, status_text, name, owner, workload, wrap)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                            [mpCellId, i, c.status, c.status_text, c.name, c.owner, c.workload, c.wrap ? 1 : 0]
                        );
                        cardCount++;
                    } catch (e) {
                        console.error(`[MP card insert fail] row=${row.feature} month=${m} item=${i+1} name="${String(c.name).slice(0,40)}" owner=${c.owner} workload=${c.workload} err=${e.message}`);
                        throw e;
                    }
                }

                // 周 cells (week_seq = 1..N)
                for (let w = 0; w < monthData.weeks.length; w++) {
                    const weekSeq = w + 1;
                    const weekContent = monthData.weeks[w] || '';
                    const parsed = parseWeekCellCards(weekContent);
                    const placeholder = parsed.placeholder || null;
                    const [wkCellRes] = await conn.query(
                        `INSERT INTO test_plan_cell (row_id, month, week_seq, placeholder)
                         VALUES (?, ?, ?, ?)`,
                        [rowId, m, weekSeq, placeholder]
                    );
                    cellCount++;
                    const wkCellId = wkCellRes.insertId;
                    for (let i = 0; i < parsed.cards.length; i++) {
                        const c = parsed.cards[i];
                        try {
                            await conn.query(
                                `INSERT INTO test_plan_card (cell_id, seq, status, status_text, name, owner, workload, wrap)
                                 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
                                [wkCellId, i, c.status, c.status_text, c.name, c.owner, c.workload, c.wrap ? 1 : 0]
                            );
                            cardCount++;
                        } catch (e) {
                            console.error(`[WK card insert fail] row=${row.feature} month=${m} week=${w+1} item=${i+1} text="${String(c.name).slice(0,80)}" owner=${c.owner} workload=${c.workload} err=${e.message}`);
                            throw e;
                        }
                    }
                }
            }
        }

        await conn.commit();
        console.log(`✅ 插入完成：${rowCount} 行 / ${cellCount} 单元格 / ${cardCount} 卡片`);

        // 4. 验证
        const [verify] = await conn.query(
            `SELECT r.feature, COUNT(DISTINCT c.id) AS cell_count, COUNT(DISTINCT cd.id) AS card_count
             FROM test_plan_row r
             LEFT JOIN test_plan_cell c ON c.row_id = r.id
             LEFT JOIN test_plan_card cd ON cd.cell_id = c.id
             WHERE r.year = 2026 AND r.type = '性能'
             GROUP BY r.id ORDER BY r.sort DESC`
        );
        console.log('=== 验证：每行 cell 和 card 数量 ===');
        console.table(verify);
    } catch (err) {
        await conn.rollback();
        console.error('❌ 失败，已回滚:', err.message);
        console.error(err.stack);
        process.exit(1);
    } finally {
        conn.release();
        await pool.end();
    }
}

main().catch(e => {
    console.error('uncaught:', e);
    process.exit(1);
});
