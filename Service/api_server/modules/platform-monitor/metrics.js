'use strict';
const net = require('node:net');
const { createHash } = require('node:crypto');
const { MonitorError } = require('./client');
const { HOST_PANELS } = require('./host-panels');

function rangeWindow(input, now = Date.now()) {
    const end = input.end === undefined ? Math.floor(now / 1000) : Number(input.end);
    const start = input.start === undefined ? end - 3600 : Number(input.start);
    if (![start, end].every(value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000) || end <= start)
        throw new MonitorError(400, '请选择有效的监控时间范围');
    if (end - start > 30 * 86400) throw new MonitorError(400, '监控查询范围不能超过 30 天');
    return { start, end, step: Math.max(15, Math.ceil((end - start) / 240)) };
}

/**
 * 环境在数据源里的标签：优先用本平台采集器登记的节点 IP（instance="ip:port"），
 * 没有节点时退回监控平台的 cluster 标签。expressions 模板只替换 cluster 匹配段。
 */
function selectorOf(scope, metricPort) {
    const nodes = Array.isArray(scope?.nodes) ? scope.nodes.filter(ip => net.isIP(String(ip))) : [];
    if (nodes.length) {
        const port = metricPort === 'process' ? scope.processPort : scope.nodePort;
        return 'instance=~"' + nodes.map(ip => `${ip}:${port}`).join('|') + '"';
    }
    if (!scope?.cluster) throw new MonitorError(404, '当前环境没有可用的监控节点');
    const cluster = String(scope.cluster).replace(/[\\"]/g, '\\$&');
    return `cluster="${cluster}"`;
}

/** instance 去掉端口与 IPv6 方括号，得到主机地址。 */
function instanceAddress(instance) {
    return String(instance || '').replace(/^\[([^\]]+)\]:\d+$/, '$1').replace(/^(\d+(?:\.\d+){3}):\d+$/, '$1');
}

/** 告警范围过滤：优先 cluster 标签，否则 instance 主机落在环境地址集合内。 */
function inScope(labels, clusters, addresses) {
    return labels?.cluster ? clusters.has(labels.cluster) : addresses.has(instanceAddress(labels?.instance));
}

/** 告警身份：同一组标签（去掉内部标签与状态）视为同一条告警，用于确认与历史匹配。 */
function alertKey(labels) {
    const pairs = Object.entries(labels || {})
        .filter(([key, value]) => !key.startsWith('__') && key !== 'alertstate' && value !== undefined && value !== null && value !== '')
        .map(([key, value]) => `${key}=${value}`)
        .sort();
    return createHash('sha1').update(pairs.join('|')).digest('hex');
}

/** 历史告警窗口：默认近 7 天，步长不超过 5 分钟。 */
function historyWindow(input = {}, now = Date.now()) {
    const end = input.end === undefined ? Math.floor(now / 1000) : Number(input.end);
    const start = input.start === undefined ? end - 7 * 86400 : Number(input.start);
    const window = rangeWindow({ start, end }, now);
    return { ...window, step: Math.min(window.step, 300) };
}

function createMetrics(baseUrl, fetchImpl = globalThis.fetch) {
    async function get(path, params) {
        try {
            const origin = new URL(baseUrl());
            if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password) throw new Error();
            const url = new URL(origin);
            url.pathname = origin.pathname.replace(/\/$/, '') + '/api/v1/' + path;
            url.search = new URLSearchParams(params).toString();
            const response = await fetchImpl(url, { signal: AbortSignal.timeout(12000), redirect: 'error' });
            const body = await response.json();
            if (!response.ok || body.status !== 'success') throw new Error();
            return body.data;
        } catch {
            throw new MonitorError(502, '无法读取 Prometheus 数据，请检查监控数据源');
        }
    }

    async function board(scope, input) {
        const window = rangeWindow(input);
        const nodeSelector = selectorOf(scope, 'node');
        const processSelector = selectorOf(scope, 'process');
        const panels = await Promise.all(HOST_PANELS.map(async def => {
            // 进程面板走进程采集器端口，其余走节点采集器端口。
            const selector = def.exprs.some(expr => expr.includes('namedprocess_')) ? processSelector : nodeSelector;
            const results = await Promise.all(def.exprs.map(expr =>
                get('query_range', { ...window, query:expr.replaceAll('cluster=~"$cluster"', () => selector) })
            ));
            const series = results.flatMap((result, i) => (result?.result || []).map(item => {
                const names = def.name_labels.map(key => item.metric?.[key]);
                const name = [...names, def.expr_labels?.[i]].filter(Boolean).join(' ') || '序列';
                const points = (item.values || []).filter(([ts]) => Number.isFinite(ts)).map(([ts, val]) => {
                    const n = Number(val) * def.scale;
                    return [new Date(ts * 1000).toISOString(), Number.isFinite(n) ? n : null];
                });
                return { labels:{name}, points };
            }));
            return { key:def.key, title:def.title, unit:def.unit, threshold:def.threshold, series };
        }));
        return {
            start:window.start, end:window.end, step:window.step,
            // 面板全空说明该环境在窗口内没有采样，与「查询失败」分开提示。
            data_available:panels.some(panel => panel.series.some(series => series.points.length > 0)),
            panels,
        };
    }

    async function alerts(clusters, addresses) {
        if (!clusters.size && !addresses.size) return [];
        const data = await get('alerts');
        return (data?.alerts || []).filter(item => inScope(item.labels || {}, clusters, addresses)).map(item => ({
            key:alertKey(item.labels),
            name:item.labels?.alertname || '未命名告警',
            target:item.labels?.cluster || item.labels?.instance || '',
            severity:item.labels?.severity || '',
            state:item.state || '',
            summary:item.annotations?.summary || item.annotations?.description || '',
            active_at:item.activeAt || '',
        }));
    }

    /**
     * 历史告警：查询 Prometheus ALERTS{alertstate="firing"} 的区间，按采样点聚合为「一次触发」：
     * 相邻采样间隔超过 1.5 步长视为新的一次；窗口末尾仍在触发记为 firing，否则记为 resolved。
     */
    async function alertHistory(clusters, addresses, input) {
        if (!clusters.size && !addresses.size) return [];
        const window = historyWindow(input);
        const data = await get('query_range', {
            start:window.start, end:window.end, step:window.step, query:'ALERTS{alertstate="firing"}',
        });
        const gap = window.step * 1.5;
        const items = [];
        for (const item of data?.result || []) {
            const labels = item.metric || {};
            if (!inScope(labels, clusters, addresses)) continue;
            const points = (item.values || [])
                .map(([ts, value]) => [Number(ts), Number(value)])
                .filter(([ts, value]) => Number.isFinite(ts) && value > 0)
                .sort((a, b) => a[0] - b[0]);
            if (!points.length) continue;
            const key = alertKey(labels);
            const name = labels.alertname || '未命名告警';
            const severity = labels.severity || '';
            const target = labels.cluster || labels.instance || '';
            let start = points[0][0];
            let last = points[0][0];
            const push = end => {
                const ongoing = end >= window.end - gap;
                items.push({
                    key, name, target, severity,
                    state:ongoing ? 'firing' : 'resolved',
                    active_at:new Date(start * 1000).toISOString(),
                    resolved_at:ongoing ? '' : new Date(end * 1000).toISOString(),
                    duration_seconds:Math.max(0, end - start),
                });
            };
            for (let i = 1; i < points.length; i++) {
                const [ts] = points[i];
                if (ts - last > gap) {
                    push(last);
                    start = ts;
                }
                last = ts;
            }
            push(last);
        }
        items.sort((a, b) => Date.parse(b.active_at) - Date.parse(a.active_at));
        return items;
    }

    async function check() {
        const result = await get('query', { query:'vector(1)' });
        if (!Array.isArray(result?.result)) throw new MonitorError(502, 'Prometheus 查询响应无效');
    }

    /** 采集目标真实可达性：Prometheus 的 up 指标（instance="ip:port"）。 */
    async function up() {
        const result = await get('query', { query:'up' });
        const map = new Map();
        for (const item of result?.result || []) {
            const instance = item.metric?.instance;
            const value = Number(item.value?.[1]);
            if (instance && Number.isFinite(value)) map.set(instance, value);
        }
        return map;
    }

    return { board, alerts, alertHistory, check, up };
}
module.exports = { createMetrics, rangeWindow, alertKey, historyWindow };
