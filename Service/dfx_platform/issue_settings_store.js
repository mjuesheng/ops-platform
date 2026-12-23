'use strict';

/**
 * 问题管理设置（仓库/责任田/人员）的数据库存储。
 *
 * 复用已有 `config` 表（key/value，value 存 JSON 数组），不新建表。
 * YAML 只作为首次启动的默认值：init 时缺行才写入，之后页面保存只写 DB。
 * 读走内存 snapshot，保证 config/index.js 里的同步读取（loadTeamConfig 等）
 * 不用改成异步。
 */

const KEYS = {
    members: 'issue_settings.members',
    repos: 'issue_settings.repos',
    responsibility: 'issue_settings.responsibility',
};
const KEY_LIST = Object.values(KEYS);

let pool = null;
let log = { info() {}, warn() {}, error() {} };
let snapshot = null;

function parseArray(value) {
    try {
        const parsed = typeof value === 'string' ? JSON.parse(value) : value;
        return Array.isArray(parsed) ? parsed : null;
    } catch (_) {
        return null;
    }
}

function defaultsOf(defaults) {
    const out = {};
    for (const name of Object.keys(KEYS)) {
        out[name] = Array.isArray(defaults && defaults[name]) ? defaults[name] : [];
    }
    return out;
}

/**
 * 加载 DB 值；缺行用 defaults bootstrap。返回 snapshot 的副本。
 * 任何 DB 错误都只记录并返回内存默认值，调用方自动回退 YAML。
 */
async function init(dbPool, defaults, logger) {
    pool = dbPool;
    if (logger) log = logger;
    snapshot = defaultsOf(defaults);

    const rowsOut = await query('SELECT `key`, value FROM `config` WHERE `key` IN (?, ?, ?)', KEY_LIST);
    if (!rowsOut) return { ...snapshot };
    const [rows] = rowsOut;

    const byKey = new Map(rows.map(r => [r.key, r.value]));
    const toBootstrap = {};
    for (const [name, key] of Object.entries(KEYS)) {
        if (!byKey.has(key)) {
            toBootstrap[name] = snapshot[name];
            continue;
        }
        const parsed = parseArray(byKey.get(key));
        if (parsed) {
            snapshot[name] = parsed;
        } else {
            log.warn(`[IssueSettings] ${key} 不是合法 JSON 数组，用默认值覆盖`);
            toBootstrap[name] = snapshot[name];
        }
    }

    if (Object.keys(toBootstrap).length) {
        const saved = await setMany(toBootstrap);
        if (!saved) log.warn('[IssueSettings] 默认值落库失败，本次仅使用内存默认值');
    }
    return { ...snapshot };
}

async function query(sql, params) {
    if (!pool) {
        log.warn('[IssueSettings] DB 未初始化');
        return null;
    }
    try {
        return await pool.query(sql, params);
    } catch (e) {
        log.warn(`[IssueSettings] 查询失败: ${e.message}`);
        return null;
    }
}

function get(key) {
    return snapshot ? snapshot[key] : undefined;
}

function getAll() {
    return snapshot ? { ...snapshot } : undefined;
}

function isReady() {
    return !!snapshot;
}

/**
 * 批量保存（事务）。只处理数组字段；成功返回新 snapshot，失败返回 undefined。
 */
async function setMany(obj) {
    if (!pool || !obj) return undefined;
    const entries = [];
    for (const [name, key] of Object.entries(KEYS)) {
        if (Array.isArray(obj[name])) entries.push([name, key, JSON.stringify(obj[name])]);
    }
    if (!entries.length) return snapshot ? { ...snapshot } : undefined;

    let conn;
    try {
        conn = await pool.getConnection();
        await conn.beginTransaction();
        for (const [, key, value] of entries) {
            await conn.query(
                'INSERT INTO `config` (`key`, value) VALUES (?, ?) '
                + 'ON DUPLICATE KEY UPDATE value = VALUES(value)',
                [key, value]
            );
        }
        await conn.commit();
    } catch (e) {
        if (conn) {
            try { await conn.rollback(); } catch (_) { /* ignore */ }
        }
        log.error(`[IssueSettings] 保存失败: ${e.message}`);
        return undefined;
    } finally {
        if (conn) conn.release();
    }

    if (!snapshot) snapshot = {};
    for (const [name, , value] of entries) snapshot[name] = JSON.parse(value);
    return { ...snapshot };
}

/** 测试用：重置模块状态。 */
function reset() {
    pool = null;
    snapshot = null;
    log = { info() {}, warn() {}, error() {} };
}

module.exports = {
    KEYS,
    init,
    get,
    getAll,
    isReady,
    setMany,
    reset,
};
