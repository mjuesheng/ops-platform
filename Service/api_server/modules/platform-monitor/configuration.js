'use strict';

const config = require('../../../../config');
const { MonitorError } = require('./client');
const { createMetrics } = require('./metrics');
const { assertProducts } = require('./sync');
const datasource = require('./datasource');

const sources = {
    prometheus_url: {
        field: 'Prometheus 地址',
        env: 'OPS_PROMETHEUS_URL',
        defaultValue: 'http://localhost:9090',
    },
    console_url: {
        field: '监控平台地址',
        env: 'OPS_ACG_CONSOLE_URL',
        defaultValue: '',
    },
};

/** 采集目标同步的默认值：默认关闭自动同步，只同步 ACG（其它产品由平台自己安装采集器）。 */
const SYNC_DEFAULTS = {
    sync_environments: true,
    sync_interval_minutes: 30,
    sync_products: 'acg',
};

function normalizeAddress(key, value) {
    const field = sources[key].field;
    if (typeof value !== 'string') throw new MonitorError(400, field + '必须是文本');
    const input = value.trim();
    if (!input) return '';
    try {
        if (input.length > 512 || !/^https?:\/\//i.test(input) || /[\s\\]/u.test(input)) throw new Error();
        const url = new URL(input);
        const host = url.hostname.replace(/\.$/, '');
        if (!host || url.username || url.password || input.includes('?') || input.includes('#')) throw new Error();
        if (/^169\.254\./.test(host) || /^\[(?:fe[89ab][a-f0-9]|::ffff:)/i.test(host) ||
            host === '[fd00:ec2::254]' || host === 'metadata.google.internal' || host === 'metadata.goog' || host === 'instance-data.ec2.internal') {
            throw new Error();
        }
        if (key === 'console_url' && url.pathname !== '/') throw new Error();
        return key === 'console_url' ? url.origin : url.origin + url.pathname.replace(/\/+$/, '');
    } catch {
        const detail = key === 'console_url' ? '请填写 HTTP/HTTPS 服务根地址' : '请填写 HTTP/HTTPS 地址';
        throw new MonitorError(400, field + '无效，' + detail + '，且不能包含凭据、查询参数或锚点');
    }
}

function normalizeSyncEnabled(value) {
    if (value === undefined) return null;
    if (typeof value === 'boolean') return value ? 1 : 0;
    if (value === 1 || value === 0) return value;
    if (typeof value === 'string' && ['true', '1', 'false', '0'].includes(value.trim())) {
        return ['true', '1'].includes(value.trim()) ? 1 : 0;
    }
    throw new MonitorError(400, '采集目标同步开关不合法');
}

function normalizeInterval(value) {
    if (value === undefined) return null;
    const minutes = Number(value);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
        throw new MonitorError(400, '同步周期必须是 1~1440 之间的整数分钟');
    }
    return minutes;
}

function syncView(row) {
    let parsed = {};
    if (row?.last_sync_report) {
        try { parsed = JSON.parse(row.last_sync_report) || {}; } catch { parsed = {}; }
    }
    return {
        sync_environments: row?.sync_environments === undefined || row?.sync_environments === null
            ? SYNC_DEFAULTS.sync_environments
            : row.sync_environments === 1,
        sync_interval_minutes: Number(row?.sync_interval_minutes) || SYNC_DEFAULTS.sync_interval_minutes,
        sync_products: row?.sync_products || SYNC_DEFAULTS.sync_products,
        last_sync_at: row?.last_sync_at ? new Date(row.last_sync_at).toISOString() : null,
        last_sync: parsed,
    };
}

function createConfiguration({ pool, env = process.env, readFile = config.loadMonitorConfig, fetchImpl = globalThis.fetch }) {
    function effective(saved = {}) {
        const file = readFile();
        const source = {};
        const result = { source };
        for (const [key, spec] of Object.entries(sources)) {
            const selected = [
                ['saved', saved[key]], ['environment', env[spec.env]], ['file', file[key]],
                ['default', spec.defaultValue],
            ].find(([, value]) => typeof value === 'string' && value.trim());
            source[key] = selected?.[0] || 'unset';
            try { result[key] = normalizeAddress(key, selected?.[1] || ''); }
            catch { result[key] = ''; }
        }
        return result;
    }

    async function read() {
        const [rows] = await pool.query(
            `SELECT prometheus_url, console_url, sync_environments, sync_interval_minutes,
                    sync_products, last_sync_at, last_sync_report
               FROM platform_monitor_configuration WHERE id=1`
        );
        // effective() 只处理两个地址；同步配置单独叠加，互不影响。
        return { ...effective(rows[0]), ...syncView(rows[0]) };
    }

    async function save(input, actor) {
        if (!input || typeof input !== 'object') {
            throw new MonitorError(400, '请提交 Prometheus 地址和监控平台地址');
        }
        if (!('prometheus_url' in input) && !('console_url' in input)) {
            throw new MonitorError(400, '请提交 Prometheus 地址和监控平台地址');
        }
        // 地址是必填两项；同步配置可单独提交（缺省沿用库里现值）。
        const [current] = await pool.query(
            `SELECT sync_environments, sync_interval_minutes, sync_products
               FROM platform_monitor_configuration WHERE id=1`
        );
        const base = current ? syncView(current[0]) : syncView(null);
        const saved = {
            prometheus_url: 'prometheus_url' in input
                ? normalizeAddress('prometheus_url', input.prometheus_url)
                : null,
            console_url: 'console_url' in input
                ? normalizeAddress('console_url', input.console_url)
                : null,
        };
        const syncEnabled = normalizeSyncEnabled(input.sync_environments);
        const interval = normalizeInterval(input.sync_interval_minutes);
        const products = input.sync_products === undefined
            ? null
            : assertProducts(input.sync_products);
        if (products !== null && !products.length) {
            throw new MonitorError(400, '请至少选择一个要同步的产品');
        }
        // 地址留空表示恢复服务端默认，写空串；未提交的字段沿用现值。
        const next = {
            prometheus_url: saved.prometheus_url === null ? '' : saved.prometheus_url,
            console_url: saved.console_url === null ? '' : saved.console_url,
            sync_environments: syncEnabled === null ? (base.sync_environments ? 1 : 0) : syncEnabled,
            sync_interval_minutes: interval === null ? base.sync_interval_minutes : interval,
            sync_products: products === null ? base.sync_products : products.join(','),
        };
        await pool.query(`
            INSERT INTO platform_monitor_configuration
                (id,prometheus_url,console_url,sync_environments,sync_interval_minutes,sync_products,updated_by)
            VALUES (1,?,?,?,?,?,?)
            ON DUPLICATE KEY UPDATE
                prometheus_url=VALUES(prometheus_url), console_url=VALUES(console_url),
                sync_environments=VALUES(sync_environments),
                sync_interval_minutes=VALUES(sync_interval_minutes),
                sync_products=VALUES(sync_products), updated_by=VALUES(updated_by)
        `, [next.prometheus_url, next.console_url, next.sync_environments,
            next.sync_interval_minutes, next.sync_products, actor]);
        // 地址改动要立刻对诊断工具（targets / 泄露检测 / 环境监控）生效
        await datasource.refresh();
        return read();
    }

    async function recordSync(report) {
        const payload = {
            at: report.at,
            actor: report.actor || '',
            products: report.products || [],
            remote_clusters: report.remote_clusters || 0,
            environments: report.environments || 0,
            nodes: report.nodes || 0,
        };
        await pool.query(
            `UPDATE platform_monitor_configuration
                SET last_sync_at=NOW(), last_sync_report=? WHERE id=1`,
            [JSON.stringify(payload)]
        );
    }

    function forSettings(settings) {
        return { metrics: createMetrics(() => settings.prometheus_url, fetchImpl) };
    }

    async function connections() {
        const settings = await read();
        return { ...forSettings(settings), settings };
    }

    async function test() {
        const settings = await read();
        const { metrics } = forSettings(settings);
        async function probe(url, run, success, failure) {
            if (!url) return { ok:false, message:'未配置有效的服务地址' };
            try {
                await run();
                return { ok:true, message:success };
            } catch {
                return { ok:false, message:failure };
            }
        }
        // 平台自建监控后只剩一个数据源要测；监控平台地址（Grafana）只用来跳转，
        // 配了就用 /api/health 探一下，没配也不算错。
        const [prometheus, console] = await Promise.all([
            probe(settings.prometheus_url, metrics.check, '已连接 Prometheus', '无法读取 Prometheus，请核对地址与服务状态'),
            probe(settings.console_url, () => probeGrafana(settings.console_url),
                '已连接监控平台', '无法读取监控平台，请核对地址与服务状态'),
        ]);
        return { prometheus, console };
    }

    async function probeGrafana(base) {
        const response = await fetchImpl(new URL('/api/health', new URL(base)), { redirect:'error', signal:AbortSignal.timeout(8000) });
        if (!response.ok) throw new Error('HTTP ' + response.status);
    }

    return { read, save, test, connections, recordSync };
}

module.exports = { createConfiguration };
