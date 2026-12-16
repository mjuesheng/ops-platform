const { reportUrl } = require('./report_product');
/**
 * 报告管理模块
 * 提供报告上传、列表查询、内容访问功能
 */

const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

// 配置模块
const config = require('../../config');

// 生产测试实例：对外访问前缀（反向代理 /test）
function publicBase() {
    return (process.env.OPS_PUBLIC_BASE_URL || `http://${config.getLocalIp()}:${config.getApiPort()}`) + (process.env.OPS_PUBLIC_BASE_PATH || '');
}

// 日志模块
const logger = require('../utils/logger');
const log = logger.createLogger('report');

// 数据库连接池（从server.js传入）
let pool = null;

// ==================== 初始化 ====================

/**
 * 初始化模块
 */
function init(dbPool) {
    pool = dbPool;

    // 确保报告目录存在
    const reportDir = config.loadReportConfig().report_dir || '/var/dfx-ops-console/reports';
    if (!fs.existsSync(reportDir)) {
        fs.mkdirSync(reportDir, { recursive: true });
        log.info(`[报告] 创建报告目录: ${reportDir}`);
    }

    return router;
}

// ==================== API路由 ====================

/**
 * 上传报告
 * POST /api/reports
 * Body: { name, content, description?, source? }
 * Response: { success, id, filename, url }
 */
router.post('/api/reports', async (req, res) => {
    log.info(`[报告] 收到上传请求: name=${req.body.name}, source=${req.body.source}`);
    try {
        const { name, content, description, source } = req.body;

        // 参数校验
        if (!content) {
            return res.status(400).json({ error: '缺少报告内容' });
        }

        // 大小限制检查
        const maxSizeMB = config.loadReportConfig().max_file_size_mb || 5;
        const contentSize = Buffer.byteLength(content, 'utf8');
        if (contentSize > maxSizeMB * 1024 * 1024) {
            return res.status(400).json({ error: `报告内容超过限制(${maxSizeMB}MB)` });
        }

        // 生成报告ID和文件名
        const timestamp = new Date().toISOString().replace(/[-:T]/g, '').substring(0, 14);
        const randomId = crypto.randomBytes(4).toString('hex');
        const reportId = `${timestamp}_${randomId}`;

        // 用户指定名称则使用，否则生成默认名称
        const safeName = (name || 'report').replace(/[^\w\u4e00-\u9fa5\-]/g, '_').substring(0, 50);
        const filename = `${reportId}_${safeName}.html`;

        // 保存文件
        const reportDir = config.loadReportConfig().report_dir || '/var/dfx-ops-console/reports';
        const filePath = path.join(reportDir, filename);
        fs.writeFileSync(filePath, content, 'utf8');

        // 记录到数据库
        try {
            await pool.query(
                `INSERT INTO report_info (report_id, filename, name, description, source, file_size, create_time, product_code)
                 VALUES (?, ?, ?, ?, ?, ?, NOW(), ?)`,
                [reportId, filename, name || safeName, description || null, source || null, contentSize, req.productCode || '']
            );
        } catch (error) {
            fs.unlinkSync(filePath);
            throw error;
        }

        // 构造访问URL
        const host = config.getLocalIp();
        const port = config.getApiPort();
        const url = reportUrl(`${publicBase()}/reports/${filename}`, req.productCode);

        log.info(`[报告] 上传成功: ${filename}, 大小: ${contentSize}字节`);

        res.json({
            success: true,
            id: reportId,
            filename: filename,
            url: url,
            size: contentSize
        });
    } catch (error) {
        log.error('[报告] 上传失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取报告列表
 * GET /api/reports
 * Query: page, limit, source
 */
router.get('/api/reports', async (req, res) => {
    try {
        const { page = 1, limit = 20, source } = req.query;
        const offset = (parseInt(page) - 1) * parseInt(limit);

        let whereClause = 'WHERE 1=1';
        const params = [];

        if (req.productCode) {
            whereClause += ' AND product_code = ?';
            params.push(req.productCode);
        }
        if (source) {
            whereClause += ' AND source = ?';
            params.push(source);
        }

        // 查询数据
        const [rows] = await pool.query(
            `SELECT id, report_id, filename, name, description, source, file_size, create_time
             FROM report_info
             ${whereClause}
             ORDER BY create_time DESC
             LIMIT ? OFFSET ?`,
            [...params, parseInt(limit), offset]
        );

        // 查询总数
        const [countRows] = await pool.query(
            `SELECT COUNT(*) as total FROM report_info ${whereClause}`,
            params
        );

        // 构造URL
        const host = config.getLocalIp();
        const port = config.getApiPort();
        const data = rows.map(row => ({
            ...row,
            url: reportUrl(`${publicBase()}/reports/${row.filename}`, req.productCode)
        }));

        res.json({
            data: data,
            total: countRows[0].total,
            page: parseInt(page),
            limit: parseInt(limit)
        });
    } catch (error) {
        log.error('[报告] 获取列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取单个报告信息
 * GET /api/reports/:id
 */
router.get('/api/reports/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const [rows] = await pool.query(
            `SELECT id, report_id, filename, name, description, source, file_size, create_time
             FROM report_info
             WHERE (report_id = ? OR id = ?) AND (? IS NULL OR product_code = ?)`,
            [id, parseInt(id) || 0, req.productCode || null, req.productCode || null]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: '报告不存在' });
        }

        const row = rows[0];
        const host = config.getLocalIp();
        const port = config.getApiPort();

        res.json({
            ...row,
            url: reportUrl(`${publicBase()}/reports/${row.filename}`, req.productCode)
        });
    } catch (error) {
        log.error('[报告] 获取报告信息失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 删除报告
 * DELETE /api/reports/:id
 */
router.delete('/api/reports/:id', async (req, res) => {
    try {
        const { id } = req.params;

        // 查询报告
        const [rows] = await pool.query(
            `SELECT filename FROM report_info WHERE (report_id = ? OR id = ?) AND (? IS NULL OR product_code = ?)`,
            [id, parseInt(id) || 0, req.productCode || null, req.productCode || null]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: '报告不存在' });
        }

        const filename = rows[0].filename;
        const reportDir = config.loadReportConfig().report_dir || '/var/dfx-ops-console/reports';
        const filePath = path.join(reportDir, filename);

        // 删除文件
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }

        // 删除数据库记录
        await pool.query(
            `DELETE FROM report_info WHERE (report_id = ? OR id = ?) AND (? IS NULL OR product_code = ?)`,
            [id, parseInt(id) || 0, req.productCode || null, req.productCode || null]
        );

        log.info(`[报告] 删除成功: ${filename}`);
        res.json({ success: true });
    } catch (error) {
        log.error('[报告] 删除失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// ==================== 定时清理 ====================

/**
 * 清理超过指定天数的报告文件及数据库记录
 * @param {number} retentionDays - 保留天数，默认30天
 * @returns {Object} { deleted: number, errors: number }
 */
async function cleanupExpiredReports(retentionDays) {
    const days = retentionDays || config.loadReportConfig().retention_days || 30;
    let deleted = 0;
    let errors = 0;

    try {
        // 查询过期报告
        const [rows] = await pool.query(
            `SELECT id, filename FROM report_info WHERE create_time < NOW() - INTERVAL ? DAY`,
            [days]
        );

        if (rows.length === 0) {
            log.info(`[报告清理] 没有超过 ${days} 天的报告需要清理`);
            return { deleted: 0, errors: 0 };
        }

        log.info(`[报告清理] 发现 ${rows.length} 个超过 ${days} 天的报告，开始清理`);

        const reportDir = config.loadReportConfig().report_dir || '/var/dfx-ops-console/reports';

        for (const row of rows) {
            try {
                // 删除文件
                const filePath = path.join(reportDir, row.filename);
                if (fs.existsSync(filePath)) {
                    fs.unlinkSync(filePath);
                }

                // 删除数据库记录
                await pool.query('DELETE FROM report_info WHERE id = ?', [row.id]);
                deleted++;
            } catch (err) {
                errors++;
                log.error(`[报告清理] 删除报告失败: ${row.filename}`, err.message);
            }
        }

        log.info(`[报告清理] 完成: 删除 ${deleted} 个, 失败 ${errors} 个`);
    } catch (error) {
        log.error('[报告清理] 查询过期报告失败:', error.message);
        errors++;
    }

    return { deleted, errors };
}

async function guardStaticProduct(req, res, next) {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!req.productCode) return next();
    let filename;
    try { filename = req.params.filename || decodeURIComponent(req.path.slice(1)); } catch { return res.sendStatus(400); }
    if (!filename || /[\\\\/]/.test(filename)) return res.sendStatus(404);
    try {
        const [rows] = await pool.query('SELECT id FROM report_info WHERE filename = ? AND product_code = ? LIMIT 1', [filename, req.productCode]);
        if (!rows.length) return res.sendStatus(404);
        return next();
    } catch (error) {
        log.error('[报告] 文件归属查询失败:', error.message);
        return res.sendStatus(503);
    }
}

module.exports = {
    guardStaticProduct,
    init,
    router,
    cleanupExpiredReports
};