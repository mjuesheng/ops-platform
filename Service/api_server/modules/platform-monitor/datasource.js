'use strict';

/**
 * 监控数据源地址的唯一来源。
 *
 * 设置页「监控接入」保存的值在数据库（platform_monitor_configuration），
 * 而 targets / 泄露检测 / 环境监控这些老模块是同步读配置的，不能每次 await 查库。
 * 这里做一层缓存：启动时读一次库，设置页保存后刷新一次；读取点同步取值。
 * 库不可用或没配时回退 yaml / 环境变量，保持原有兜底行为。
 */

const config = require('../../../../config');

const DEFAULT_URL = 'http://localhost:9090';

let pool = null;
let cached = '';

function fallback() {
    const fromEnv = process.env.PROMETHEUS_URL;
    if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
    try {
        const fromFile = config.loadMonitorConfig().prometheus_url;
        if (typeof fromFile === 'string' && fromFile.trim()) return fromFile.trim();
    } catch { /* 配置读取失败走默认值 */ }
    return DEFAULT_URL;
}

/** 同步读取当前生效地址：永远是最近一次刷新的结果，不会查库。 */
function url() {
    return cached || fallback();
}

/** 重新从数据库读取；失败时保留上一值（首次失败则用兜底值）。 */
async function refresh() {
    if (!pool) {
        cached = fallback();
        return cached;
    }
    try {
        const [rows] = await pool.query(
            'SELECT prometheus_url FROM platform_monitor_configuration WHERE id=1'
        );
        const saved = typeof rows[0]?.prometheus_url === 'string' ? rows[0].prometheus_url.trim() : '';
        // 留空表示恢复服务端默认，此时回退 yaml / 环境变量
        cached = saved || fallback();
    } catch (err) {
        if (!cached) cached = fallback();
    }
    return cached;
}

function setPool(value) {
    pool = value;
}

module.exports = { url, refresh, setPool };
