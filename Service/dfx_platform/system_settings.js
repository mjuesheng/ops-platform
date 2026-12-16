/**
 * 系统设置模块 - 全局配置项（CRH 同步开关等）
 */

const express = require('express');
const router = express.Router();
const logger = require('../utils/logger');
const log = logger.createLogger('system_settings');

let pool = null;

function init(dbPool) {
    pool = dbPool;
    return { router, getSetting, shouldSyncFailureToCrh };
}

/**
 * GET /api/system-settings
 * 取所有系统设置
 */
router.get('/api/system-settings', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT `key`, `value` FROM system_settings');
        const settings = {};
        for (const row of rows) settings[row.key] = row.value;
        res.json({ data: settings });
    } catch (e) {
        log.error('[系统设置] 读取失败:', e.message);
        res.status(500).json({ error: e.message });
    }
});

/**
 * GET /api/system-settings/:key
 * 取单个设置项
 */
router.get('/api/system-settings/:key', async (req, res) => {
    try {
        const [rows] = await pool.query('SELECT `value` FROM system_settings WHERE `key` = ?', [req.params.key]);
        if (rows.length === 0) return res.json({ data: null });
        res.json({ data: rows[0].value });
    } catch (e) {
        log.error('[系统设置] 读取失败:', e.message);
        res.status(500).json({ error: e.message });
    }
});

/**
 * PUT /api/system-settings
 * body: { settings: { key1: value1, key2: value2 }, update_by }
 * 批量更新设置项（不存在则插入）
 */
router.put('/api/system-settings', async (req, res) => {
    try {
        const { settings, update_by } = req.body;
        if (!settings || typeof settings !== 'object') {
            return res.status(400).json({ error: 'settings 参数必填' });
        }
        const conn = await pool.getConnection();
        try {
            await conn.beginTransaction();
            for (const [k, v] of Object.entries(settings)) {
                if (typeof k !== 'string' || k.length > 64) continue;
                const valueStr = v === null || v === undefined ? null : String(v);
                await conn.query(
                    `INSERT INTO system_settings (\`key\`, \`value\`, \`update_by\`)
                     VALUES (?, ?, ?)
                     ON DUPLICATE KEY UPDATE \`value\` = VALUES(\`value\`), \`update_by\` = VALUES(\`update_by\`)`,
                    [k, valueStr, update_by || null]
                );
            }
            await conn.commit();
            log.info(`[系统设置] 更新成功: keys=${Object.keys(settings).join(',')}`);
            res.json({ success: true });
        } catch (e) {
            await conn.rollback();
            throw e;
        } finally {
            conn.release();
        }
    } catch (e) {
        log.error('[系统设置] 更新失败:', e.message);
        res.status(500).json({ error: e.message });
    }
});

/**
 * 内部工具函数：读取单个设置项的值（供其他模块调用）
 */
async function getSetting(key, defaultValue = null) {
    if (!pool) return defaultValue;
    try {
        const [rows] = await pool.query('SELECT `value` FROM system_settings WHERE `key` = ?', [key]);
        if (rows.length === 0) return defaultValue;
        return rows[0].value;
    } catch (e) {
        log.error('[系统设置] 读取失败:', e.message);
        return defaultValue;
    }
}

/**
 * 内部工具函数：判断是否同步失败分类到 CRH
 * 默认 false（避免全量同步 10000+ 条记录）
 */
async function shouldSyncFailureToCrh() {
    const v = await getSetting('sync_failure_to_crh', 'false');
    return v === 'true' || v === '1';
}

module.exports = { init, router, getSetting, shouldSyncFailureToCrh };
