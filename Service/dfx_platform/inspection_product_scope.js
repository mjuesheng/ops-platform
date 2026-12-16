'use strict';

const { AsyncLocalStorage } = require('node:async_hooks');
const pipelineScope = require('./pipeline_product_scope');
const { aliasesFor } = require('../api_server/modules/product-codes');
const context = new AsyncLocalStorage();

const snapshots = new Set(['env_info', 'inspection_result', 'testclaw_results_new', 'env_collect_log',
    'mysql_proc_check_result', 'resource_leak_result']);
const inspectionChildren = new Set(['inspection_items', 'inspection_log']);
const reportChildren = new Set(['ops_review_batch', 'ops_anomaly_review', 'testclaw_anomalies',
    'ops_anomaly_artifact', 'ops_anomaly_item', 'ops_anomaly_correction']);
const pipelineTables = new Set(['pipeline_info', 'pipeline_config', 'pipeline_build', 'case_failure', 'case_result']);
const environmentTables = new Set(['mysql_proc_monitor_target', 'resource_leak_running']);

function current() { return context.getStore() || null; }

function writeClause() {
    const code = current();
    if (!code) return '';
    if (!aliasesFor(code).length) throw new Error('无效的产品代码');
    return " AND platform_product_code='" + code + "'";
}

function rows(table, alias) {
    const code = current();
    if (!code) return table + (alias ? ' ' + alias : '');
    if (!/^[a-z0-9_-]{1,64}$/i.test(code)) throw new Error('无效的产品代码');
    if (pipelineTables.has(table)) return pipelineScope.source(code, table, alias);
    const product = "'" + code.toLowerCase() + "'";
    const envMatch = 'e.platform_product_code=' + product;
    let where;
    if (snapshots.has(table)) where = 's.platform_product_code=' + product;
    else if (inspectionChildren.has(table)) where = 'EXISTS (SELECT 1 FROM inspection_result i WHERE i.id=s.inspection_id AND i.platform_product_code=' + product + ')';
    else if (reportChildren.has(table)) where = 'EXISTS (SELECT 1 FROM testclaw_results_new t WHERE t.result_id=s.result_id AND t.platform_product_code=' + product + ')';
    else if (environmentTables.has(table)) where = 'EXISTS (SELECT 1 FROM env_info e WHERE e.cluster_ip=s.cluster_ip COLLATE utf8mb4_unicode_ci AND ' + envMatch + ')';
    else if (table === 'env_imported_node') where = 'EXISTS (SELECT 1 FROM env_info e WHERE e.env_key=s.env_key COLLATE utf8mb4_unicode_ci AND ' + envMatch + ')';
    else if (table === 'task_info' || table === 'issue_info') {
        const env = table === 'task_info' ? 'e.id=s.env_id' : 'e.cluster_ip=s.env_ip COLLATE utf8mb4_unicode_ci';
        const aliases = aliasesFor(code).map(alias => "'" + alias + "'").join(',');
        where = 'EXISTS (SELECT 1 FROM pipeline_info p WHERE p.id=s.pipeline_id AND LOWER(TRIM(p.product)) IN (' + aliases + ')' +
            ') OR (s.pipeline_id IS NULL AND EXISTS (SELECT 1 FROM env_info e WHERE ' + env + ' AND ' + envMatch + '))';
    } else throw new Error('未知的产品数据表');
    return '(SELECT s.* FROM ' + table + ' s WHERE ' + where + ') ' + (alias || table);
}

async function belongs(pool, table, column, values) {
    const keys = [...new Set(values.filter(v => v != null && v !== '').map(String))];
    if (!keys.length) return true;
    const [found] = await pool.query('SELECT ' + column + ' AS value FROM ' + rows(table) + ' WHERE ' + column + ' IN (?)', [keys]);
    const matched = new Set(found.map(v => String(v.value)));
    return keys.every(key => matched.has(key));
}

async function currentEnvironmentIps(pool, ips) {
    if (!current() || !ips.length) return ips;
    const [found] = await pool.query('SELECT cluster_ip FROM ' + rows('env_info') + ' WHERE cluster_ip IN (?)', [ips]);
    return found.map(row => row.cluster_ip);
}

async function ownsEnvironments(pool, targets) {
    const keys = [...new Set(targets.flat().filter(v => v != null && v !== '').map(String))];
    if (!keys.length) return true;
    const [found] = await pool.query('SELECT env_key, cluster_ip FROM ' + rows('env_info') +
        ' WHERE env_key IN (?) OR cluster_ip IN (?)', [keys, keys]);
    const matched = new Set(found.flatMap(v => [v.env_key, v.cluster_ip]).filter(Boolean));
    return keys.every(key => matched.has(key));
}

const byId = [
    [/^\/api\/ops\/inspections\/(\d+)(?:\/|$)/, 'inspection_result'],
    [/^\/api\/ops\/logs\/(\d+)(?:\/|$)/, 'inspection_log'],
    [/^\/api\/testclaw\/reviews\/(\d+)(?:\/|$)/, 'ops_anomaly_review'],
    [/^\/api\/testclaw\/batches\/(\d+)(?:\/|$)/, 'ops_review_batch'],
    [/^\/api\/testclaw\/artifacts\/(\d+)(?:\/|$)/, 'ops_anomaly_artifact'],
    [/^\/api\/testclaw\/items\/(\d+)(?:\/|$)/, 'ops_anomaly_item'],
    [/^\/api\/testclaw\/corrections\/(\d+)(?:\/|$)/, 'ops_anomaly_correction'],
    [/^\/api\/testclaw\/anomalies\/(\d+)(?:\/|$)/, 'testclaw_anomalies']
];

async function allows(pool, req) {
    // Express decodes each route parameter. Use the same decoded segments for
    // lookups and reject encoded slashes that would change segment boundaries.
    const parts = req.path.split('/').map(decodeURIComponent);
    if (parts.some(part => part.includes('/'))) return false;
    const path = parts.join('/').replace(/\/$/, '');
    const body = req.body || {};
    const query = req.query || {};
    if (/^\/api\/(?:ops\/(?:inspections|logs)|testclaw\/(?:reviews|batches|artifacts|items|corrections|anomalies))\/[^/]+/.test(path)) {
        const id = parts[4];
        if (!/^\d+$/.test(id) && !(parts[3] === 'inspections' && ['latest-logs','filter-options'].includes(id))) return false;
    }
    for (const [pattern, table] of byId) {
        const match = pattern.exec(path);
        if (match && !await belongs(pool, table, 'id', [match[1]])) return false;
    }
    const result = /^\/api\/testclaw\/(?:results|report)\/([^/]+)(?:\/|$)/.exec(path);
    if (result && result[1] !== 'filter-options') {
        const id = result[1];
        if (!await belongs(pool, 'testclaw_results_new', /^\d+$/.test(id) ? 'id' : 'result_id', [id])) return false;
        const nested = /\/anomalies\/(\d+)/.exec(path);
        if (nested && !await belongs(pool, 'testclaw_anomalies', 'id', [nested[1]])) return false;
        for (const [key, table] of [['review_ids', 'ops_anomaly_review'], ['correction_ids', 'ops_anomaly_correction'], ['anomaly_ids','testclaw_anomalies']]) {
            if (Array.isArray(body[key]) && !await belongs(pool, table, 'id', body[key])) return false;
        }
    }
    const task = /^\/api\/testclaw\/tasks\/([^/]+)\/status/.exec(path);
    if (task && !await belongs(pool, 'testclaw_results_new', 'result_id', [task[1]])) return false;
    const collect = /^\/api\/collect\/status\/([^/]+)/.exec(path);
    if (collect && !await belongs(pool, 'env_collect_log', 'task_id', [collect[1]])) return false;
    if (!/^\/api\/(?:ops|collect|testclaw|environments|envs|gc|monitor|mysql-monitor|hardware|batch-ops)(?:\/|$)/.test(path)) return true;
    if (['/api/environments/import', '/api/environments/nodes', '/api/environments/acg', '/api/hardware/clusters/search',
        '/api/monitor/custom-env', '/api/monitor/enable', '/api/testclaw/products'].includes(path)) return true;
    const targets = [body.env_ip, body.env_ips, body.cluster_ip, body.cluster_ips, body.clusterIp, body.env_key, body.env_keys,
        query.clusterIp, query.cluster_ip, query.envIp, query.env_key];
    if (path === '/api/collect/env-info') targets.push(query.ip);
    if (path === '/api/ops/detect-hci-sec') targets.push(query.env_ip);
    const pathEnv = /^\/api\/(?:monitor\/(?:status|stats|nodes|metrics)|hardware\/env|gc\/list)\/([^/]+)/.exec(path);
    if (pathEnv) targets.push(pathEnv[1]);
    if (req.method === 'DELETE' && /^\/api\/environments\/[^/]+$/.test(path)) targets.push(parts.at(-1));
    for (const list of [body.configs, body.updates]) {
        if (Array.isArray(list)) targets.push(list.flatMap(v => [v.env_ip, v.env_key, v.cluster_ip]));
    }
    if (path === '/api/testclaw/tasks' && req.method === 'POST' && !body.cluster_ip) return false;
    return ownsEnvironments(pool, targets);
}

/**
 * 这些接口由执行机调用，不带产品上下文，不能参与产品域过滤。
 *
 * /api/reports/json  巡检报告上报（testclaw.js，v2 协议）
 * /api/reports       旧版上报入口（report.js）
 *
 * 用完整路径精确匹配，不做前缀匹配——避免把 /api/testclaw/* 这类
 * 供页面使用的接口一起放出去。
 */
const UN_SCOPED_PATHS = new Set([
    '/api/reports/json',
    '/api/reports',
]);

function middleware(pool) {
    return (req, res, next) => {
        // 执行机上报：不建立产品上下文，查询按裸表名走，task_id 一定能命中
        if (UN_SCOPED_PATHS.has(req.path)) return context.run(null, next);
        return context.run(req.productCode || null, async () => {
            if (!current()) return next();
            try {
                if (await allows(pool, req)) return next();
                return res.status(404).json({ success: false, error: '当前产品下找不到该资源', message: '当前产品下找不到该资源' });
            } catch (err) { return next(err); }
        });
    };
}

module.exports = { current, rows, writeClause, belongs, currentEnvironmentIps, ownsEnvironments, middleware };

