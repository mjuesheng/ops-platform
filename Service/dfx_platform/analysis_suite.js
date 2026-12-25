/**
 * 分析测试套配置 - 失败分析页「需要分析的测试套」白名单
 *
 * 背景：本系统里「测试套」与「流水线」是同一实体（pipeline_info 一行 = 一个测试套 = 一条流水线），
 * 因此本模块只维护一份 pipeline_id 白名单，名称等元信息实时 JOIN pipeline_info 取，
 * 避免名称漂移（测试套改名后白名单里存的名字就过期了）。
 *
 * 表结构见 database/migrations/20261223_110000_analysis_suite.sql
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const log = logger.createLogger('analysis_suite');

// 配置上限：白名单过长会让 recent-builds 的 IN 列表膨胀，且页面上也没法选
const MAX_SUITES = 100;

let pool = null;

function init(dbPool) {
    pool = dbPool;
    return { router, listSuites, getSuiteIds };
}

/**
 * 读取白名单（带 pipeline_info 元信息）
 * @param {Object} currentPool 可选，不传用模块级 pool
 * @returns {Promise<Array>} [{ pipeline_id, pipeline_name, product, version, suite_type, enabled, sort_order }]
 */
async function listSuites(currentPool = null) {
    const conn = currentPool || pool;
    if (!conn) return [];
    const [rows] = await conn.query(
        `SELECT a.pipeline_id,
                a.sort_order,
                a.enabled,
                COALESCE(p.name, '') AS pipeline_name,
                COALESCE(p.product, '') AS product,
                COALESCE(p.version, '') AS version,
                COALESCE(p.suite_type, '') AS suite_type
         FROM analysis_suite a
         LEFT JOIN pipeline_info p ON p.pipeline_id = a.pipeline_id COLLATE utf8mb4_unicode_ci
         ORDER BY a.sort_order ASC, a.id ASC`
    );
    return rows.map((r) => ({
        pipeline_id: r.pipeline_id == null ? '' : String(r.pipeline_id),
        pipeline_name: r.pipeline_name || '',
        product: r.product || '',
        version: r.version || '',
        suite_type: r.suite_type || '',
        enabled: Number(r.enabled) === 1,
        sort_order: Number(r.sort_order) || 0,
        // 白名单里的 id 在 pipeline_info 里查不到（被删/同步掉了）时给出标记，页面提示用户
        missing: !r.pipeline_name,
    }));
}

/**
 * 取启用中的 pipeline_id 列表（供 recent-builds 等查询过滤用）
 */
async function getSuiteIds(currentPool = null) {
    const suites = await listSuites(currentPool);
    return suites.filter((s) => s.enabled && !s.missing).map((s) => s.pipeline_id);
}

/**
 * GET /api/analysis-suites
 * 返回白名单 + 全部可选测试套（供页面「增加」时的下拉选项）
 */
router.get('/api/analysis-suites', async (req, res) => {
    try {
        const data = await listSuites();
        // 全部可选：来自 pipeline_info，按产品过滤（沿用 header 里的产品域）
        const product = req.productCode;
        let allSql = `SELECT pipeline_id, name, product, version, COALESCE(suite_type,'') AS suite_type
                      FROM pipeline_info`;
        const params = [];
        if (product) {
            const { aliasesFor, canonicalProduct } = require('../api_server/modules/product-codes');
            const codes = aliasesFor(canonicalProduct(product));
            if (codes.length) {
                allSql += ` WHERE LOWER(TRIM(product)) IN (${codes.map(() => '?').join(',')})`;
                params.push(...codes.map((c) => c.toLowerCase()));
            }
        }
        allSql += ' ORDER BY id ASC';
        const [allRows] = await pool.query(allSql, params);
        const available = allRows.map((r) => ({
            pipeline_id: r.pipeline_id == null ? '' : String(r.pipeline_id),
            pipeline_name: r.name || '',
            product: r.product || '',
            version: r.version || '',
            suite_type: r.suite_type || '',
        }));
        res.json({ data, available, max: MAX_SUITES });
    } catch (e) {
        log.error('[分析测试套] 读取失败:', e.message);
        res.status(500).json({ error: e.message });
    }
});

/**
 * POST /api/analysis-suites
 * body: { pipeline_id }  追加一个测试套
 */
router.post('/api/analysis-suites', async (req, res) => {
    try {
        const pipelineId = String(req.body?.pipeline_id ?? '').trim();
        if (!pipelineId) return res.status(400).json({ error: 'pipeline_id 必填' });

        // 必须真实存在于 pipeline_info，避免手填脏 id
        const [exist] = await pool.query(
            'SELECT pipeline_id FROM pipeline_info WHERE pipeline_id = ? LIMIT 1',
            [pipelineId]
        );
        if (exist.length === 0) {
            return res.status(404).json({ error: `测试套不存在: ${pipelineId}` });
        }

        const [cnt] = await pool.query('SELECT COUNT(*) AS n FROM analysis_suite');
        if (Number(cnt[0]?.n) >= MAX_SUITES) {
            return res.status(400).json({ error: `最多配置 ${MAX_SUITES} 个测试套` });
        }

        // 已存在则只重新启用，不报错（用户重复添加是常见操作）
        await pool.query(
            `INSERT INTO analysis_suite (pipeline_id, sort_order, enabled)
             VALUES (?, (SELECT COALESCE(MAX(sort_order),0)+1 FROM analysis_suite AS t), 1)
             ON DUPLICATE KEY UPDATE enabled = 1`,
            [pipelineId]
        );
        log.info(`[分析测试套] 添加: ${pipelineId}`);
        const data = await listSuites();
        res.json({ success: true, data });
    } catch (e) {
        log.error('[分析测试套] 添加失败:', e.message);
        res.status(500).json({ error: e.message });
    }
});

/**
 * DELETE /api/analysis-suites/:pipelineId
 * 从白名单移除
 */
router.delete('/api/analysis-suites/:pipelineId', async (req, res) => {
    try {
        const pipelineId = String(req.params.pipelineId ?? '').trim();
        if (!pipelineId) return res.status(400).json({ error: 'pipeline_id 必填' });
        const [r] = await pool.query('DELETE FROM analysis_suite WHERE pipeline_id = ?', [pipelineId]);
        log.info(`[分析测试套] 移除: ${pipelineId} (affected=${r.affectedRows})`);
        const data = await listSuites();
        res.json({ success: true, data });
    } catch (e) {
        log.error('[分析测试套] 移除失败:', e.message);
        res.status(500).json({ error: e.message });
    }
});

module.exports = { init, router, listSuites, getSuiteIds, MAX_SUITES };
