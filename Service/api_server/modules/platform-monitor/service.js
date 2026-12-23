'use strict';
const net = require('node:net');
const { MonitorError } = require('./client');
const { portsOf } = require('./env-nodes');
const { hardwareProductOf } = require('../hardware-product');
const { historyWindow } = require('./metrics');

const supportedComponents = ['node', 'process', 'k8s'];

function isoText(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

function componentsOf(value) {
    if (!Array.isArray(value) || !value.length || value.some(s => !supportedComponents.includes(s)))
        throw new MonitorError(400, '请选择主机、进程或 K8s 采集组件');
    return [...new Set(value)];
}

/** 节点采集状态汇总：前端「远端状态」列直接展示这行文本。 */
function statusOf(env) {
    const states = Object.values(env.states || {});
    if (!(env.nodes || []).length) return '';
    if (!states.length) return '已登记节点，等待采集状态';
    const total = states.length;
    const nodeOk = states.filter(s => s.nodeExporter === 'ok').length;
    const procOk = states.filter(s => s.processExporter === 'ok').length;
    const bad = states.filter(s => s.nodeExporter === 'failed' || s.processExporter === 'failed').length;
    return `node ${nodeOk}/${total} · process ${procOk}/${total}${bad ? '（' + bad + ' 台异常）' : ''}`;
}

function collectorsOf(env) {
    const states = Object.values(env.states || {});
    const all = kind => states.length > 0 && states.every(s => s[kind] === 'ok');
    return [all('nodeExporter') ? 'node' : '', all('processExporter') ? 'process' : ''].filter(Boolean);
}

/** 重新接入时沿用的采集组件：按上次安装/探测记录推断。 */
function desiredComponents(env) {
    const states = Object.values(env.states || {});
    if (!states.length) return ['node', 'process'];
    const picked = [];
    if (states.some(s => s.nodeExporter && s.nodeExporter !== 'skipped')) picked.push('node');
    if (states.some(s => s.processExporter && s.processExporter !== 'skipped')) picked.push('process');
    return picked.length ? picked : ['node', 'process'];
}

/**
 * 监控健康检查：已绑定环境按采集目标（Prometheus up 指标）判断监控是否正常；
 * 采集目标缺失或 up 不为 1 记为异常，供接入清单提示重新接入或清除。
 */
function healthOf(env, check, ports) {
    if (!env.enabled) return { health: 'unmonitored', health_detail: '' };
    if (!check.available) return { health: 'unknown', health_detail: check.error };
    const nodes = env.nodes || [];
    if (!nodes.length) return { health: 'abnormal', health_detail: '未登记采集节点' };
    const states = env.states || {};
    const stateList = Object.values(states);
    const failedIps = Object.entries(states)
        .filter(([, state]) => state.nodeExporter === 'failed' || state.processExporter === 'failed')
        .map(([ip]) => ip);
    const wantNode = stateList.length === 0 || stateList.some(s => s.nodeExporter === 'ok' || s.nodeExporter === 'failed');
    const wantProcess = stateList.some(s => s.processExporter === 'ok' || s.processExporter === 'failed');
    const expected = [];
    for (const ip of nodes) {
        if (wantNode) expected.push(`${ip}:${ports.node}`);
        if (wantProcess) expected.push(`${ip}:${ports.process}`);
    }
    if (!expected.length) return { health: 'abnormal', health_detail: '未登记采集目标' };
    const down = expected.filter(instance => check.up.get(instance) !== 1);
    if (!down.length) return { health: 'ok', health_detail: '' };
    const reasons = [];
    if (failedIps.length) reasons.push(`采集器安装失败：${failedIps.join('、')}`);
    reasons.push(`采集目标不可达：${down.join('、')}`);
    return { health: 'abnormal', health_detail: reasons.join('；') };
}

/** 监控平台（Grafana）上的同款看板；没配地址就不给跳转。 */
function jumpUrl(base, env) {
    const root = String(base || '').replace(/\/+$/, '');
    if (!root) return '';
    return `${root}/d/monitor-node-process?var-job=${encodeURIComponent(env.cluster_ip)}&refresh=30s`;
}

/**
 * 监控接入服务：全部在本平台完成（本机 Prometheus + 本平台安装采集器）。
 *
 * 唯一真相是 env_info（monitor_enabled / monitor_nodes / node_ips）；
 * 采集器的安装/探测由 monitor.js 负责，本模块只管清单、看板、告警与作业回执。
 */
function createService({ store, connections, environments, enable, disable, saveCredential, alertAcks }) {
    async function owned(product, id) {
        const env = (await environments(product)).find(row => row.id === id);
        if (!env || !net.isIP(env.cluster_ip || '')) throw new MonitorError(404, '在当前产品中找不到此环境');
        return env;
    }
    async function connection() {
        const { metrics, settings } = await connections();
        return { metrics, consoleUrl: String(settings?.console_url || '') };
    }
    async function sourceState() {
        try {
            const { metrics } = await connection();
            await metrics.check();
            return { available: true, error: '' };
        } catch (e) {
            return { available: false, error: e instanceof MonitorError ? e.message : 'Prometheus 数据源不可用' };
        }
    }
    async function overview(product) {
        const [local, attempts, source] = await Promise.all([
            environments(product), store.attempts(product), sourceState(),
        ]);
        let consoleUrl = '';
        try { ({ consoleUrl } = await connection()); } catch { consoleUrl = ''; }
        // 刷新清单时检查已接入环境的监控：只对已绑定且有采集节点的环境查询一次采集目标状态。
        // HCI&SCP 合并后同一产品下 HCI/SCP 端口不同，按环境逐个解析硬件产品。
        const envPorts = new Map();
        for (const env of local) {
            envPorts.set(env.id, portsOf(await hardwareProductOf(env.cluster_ip, product)));
        }
        let check = {
            available: false,
            error: `${source.error || 'Prometheus 数据源不可用'}，无法检查监控状态`,
            up: new Map(),
        };
        if (source.available) {
            const needCheck = local.some(env => env.enabled && (env.nodes || []).length);
            if (!needCheck) {
                check = { available: true, error: '', up: new Map() };
            } else {
                try {
                    const { metrics } = await connection();
                    check = { available: true, error: '', up: await metrics.up() };
                } catch {
                    check = { available: false, error: '无法读取采集目标状态，无法检查监控状态', up: new Map() };
                }
            }
        }
        const items = local.map(env => {
            const { health, health_detail } = healthOf(env, check, envPorts.get(env.id) || portsOf(product));
            return {
                id: env.id,
                env_key: env.env_key,
                cluster_ip: env.cluster_ip,
                configured: !!env.configured,
                // bound 语义：已在本平台登记采集（前端据此显示「查看接入 / 接入监控」）。
                bound: !!env.enabled,
                observed: !!env.enabled,
                monitored: (env.nodes || []).length > 0,
                nodes: env.nodes || [],
                remote_id: null,
                remote_status: statusOf(env),
                collectors: collectorsOf(env),
                // 重新接入时沿用上次的采集组件选择。
                components: desiredComponents(env),
                health,
                health_detail,
                // 不再有远端候选集群；前端「远端集群」下拉因此不渲染。
                candidates: [],
            };
        });
        return {
            items, attempts,
            upstream_available: source.available,
            connection_error: source.error,
            console_url: consoleUrl,
        };
    }
    async function dashboard(product, id, range) {
        if (!Number.isSafeInteger(id) || id < 1) throw new MonitorError(400, '环境 ID 无效');
        const env = await owned(product, id);
        if (!(env.nodes || []).length) throw new MonitorError(404, '当前环境尚未接入监控采集');
        const { metrics, consoleUrl } = await connection();
        const ports = portsOf(await hardwareProductOf(env.cluster_ip, product));
        const board = await metrics.board({
            nodes: env.nodes,
            nodePort: ports.node,
            processPort: ports.process,
        }, range);
        return { ...board, jump_url: jumpUrl(consoleUrl, env) };
    }
    async function alerts(product) {
        const local = await environments(product);
        const addresses = new Set(local.flatMap(env => [env.cluster_ip, ...(env.nodes || [])]).filter(Boolean));
        if (!addresses.size) return [];
        const { metrics } = await connection();
        const list = await metrics.alerts(new Set(), addresses);
        const records = alertAcks ? await alertAcks.list(product) : [];
        const byKey = new Map(records.map(item => [`${item.alert_key}|${item.active_at || ''}`, item]));
        return list.map(alert => {
            const record = byKey.get(`${alert.key}|${alert.active_at || ''}`);
            return {
                ...alert,
                acked: !!record,
                acked_by: record?.actor || '',
                acked_at: isoText(record?.acked_at),
            };
        });
    }
    async function ack(product, actor, input) {
        const key = typeof input?.key === 'string' ? input.key.trim() : '';
        if (!key || key.length > 64) throw new MonitorError(400, '告警标识无效');
        if (!alertAcks) throw new MonitorError(503, '告警确认能力未就绪');
        const alert = (await alerts(product)).find(item => item.key === key);
        if (!alert) throw new MonitorError(404, '告警已恢复，无法确认');
        await alertAcks.record(product, alert, actor);
        const record = (await alertAcks.list(product))
            .find(item => item.alert_key === alert.key && (item.active_at || '') === (alert.active_at || ''));
        return {
            key: alert.key,
            acked: true,
            acked_by: record?.actor || actor,
            acked_at: isoText(record?.acked_at),
        };
    }
    async function alertHistory(product, input = {}) {
        const local = await environments(product);
        const addresses = new Set(local.flatMap(env => [env.cluster_ip, ...(env.nodes || [])]).filter(Boolean));
        if (!addresses.size) return [];
        const { metrics } = await connection();
        const window = historyWindow(input);
        const [items, active, records] = await Promise.all([
            metrics.alertHistory(new Set(), addresses, input),
            metrics.alerts(new Set(), addresses),
            alertAcks ? alertAcks.list(product) : Promise.resolve([]),
        ]);
        const used = new Set();
        const merged = items.map(item => {
            const started = Date.parse(item.active_at);
            const ended = item.resolved_at ? Date.parse(item.resolved_at) : Infinity;
            const index = records.findIndex((entry, i) => {
                if (used.has(i) || entry.alert_key !== item.key) return false;
                const acked = Date.parse(entry.acked_at);
                return Number.isFinite(acked) && acked >= started && (ended === Infinity || acked <= ended + 300000);
            });
            const record = index >= 0 ? records[index] : null;
            if (record) used.add(index);
            return {
                ...item,
                acked: !!record,
                acked_by: record?.actor || '',
                acked_at: isoText(record?.acked_at),
            };
        });
        // 已确认但不在触发历史里的告警（待触发确认或已恢复）也要归入历史告警。
        records.forEach((record, i) => {
            if (used.has(i)) return;
            const activeAlert = active.find(alert => alert.key === record.alert_key && (alert.active_at || '') === (record.active_at || ''));
            const started = Date.parse(record.active_at);
            const acked = Date.parse(record.acked_at);
            const inWindow = (Number.isFinite(started) && started >= window.start * 1000 && started <= window.end * 1000)
                || (Number.isFinite(acked) && acked >= window.start * 1000 && acked <= window.end * 1000);
            if (!inWindow) return;
            const startMs = Number.isFinite(started) ? started : (Number.isFinite(acked) ? acked : window.end * 1000);
            const endMs = activeAlert ? window.end * 1000 : Math.max(startMs, Number.isFinite(acked) ? acked : startMs);
            merged.push({
                key: record.alert_key,
                name: record.alert_name || activeAlert?.name || '未命名告警',
                target: record.target || activeAlert?.target || '',
                severity: record.severity || activeAlert?.severity || '',
                state: activeAlert ? activeAlert.state : 'resolved',
                active_at: new Date(startMs).toISOString(),
                resolved_at: '',
                duration_seconds: Math.max(0, Math.floor((endMs - startMs) / 1000)),
                acked: true,
                acked_by: record.actor || '',
                acked_at: isoText(record?.acked_at),
            });
        });
        merged.sort((a, b) => Date.parse(b.active_at) - Date.parse(a.active_at));
        return merged;
    }

    async function start(product, actor, action, input) {
        if (!['onboard', 'dashboards', 'unlink'].includes(action)) throw new MonitorError(400, '操作无效');
        if (!input || !Number.isSafeInteger(input.env_id) || input.env_id < 1) throw new MonitorError(400, '环境 ID 无效');
        const components = action === 'onboard' ? componentsOf(input.components) : [];
        const replacement = input.collect_password;
        if (replacement !== undefined && (action !== 'onboard' || typeof replacement !== 'string' || !replacement.length || replacement.length > 1024))
            throw new MonitorError(400, '采集口令格式无效');
        const env = await owned(product, input.env_id);
        const id = await store.acquire(product, env, actor, action);
        async function execute() {
            const steps = [];
            async function step(text) {
                steps.push(text);
                await store.save(id, 'running', steps);
            }
            try {
                if (action === 'unlink') {
                    const result = await disable({ env, onStep: step });
                    steps.push(`已停止监控：移除 ${result.nodes} 个采集目标（采集器本身保留）`);
                    await store.save(id, 'succeeded', steps);
                    return;
                }
                if (action === 'dashboards') {
                    if (!env.enabled) throw new MonitorError(409, '请先接入监控');
                    let url = '';
                    try { url = jumpUrl((await connection()).consoleUrl, env); } catch { url = ''; }
                    steps.push(url ? '看板地址：' + url : '未配置监控平台地址，暂不提供看板跳转');
                    await store.save(id, 'succeeded', steps);
                    return;
                }
                const result = await enable({
                    env: replacement ? { ...env, collect_password: replacement } : env,
                    components,
                    onStep: step,
                });
                if (replacement) await saveCredential(env, product, replacement);
                steps.push(`已登记 ${result.installed}/${result.total} 个节点的采集目标`);
                if (result.failed) steps.push(`有 ${result.failed} 个节点未就绪，可稍后重试接入`);
                await store.save(id, result.failed ? 'partial' : 'succeeded', steps);
            } catch (e) {
                steps.push(e instanceof Error ? e.message : '操作未完成，请核对设备状态');
                await store.save(id, 'failed', steps);
            }
        }
        // 回执与占位先落库，再异步执行；前端靠 attempts 轮询进度。
        void execute().catch(() => {});
        return { attempt_id: id };
    }
    return { overview, start, dashboard, alerts, ack, alertHistory };
}
module.exports = { createService, supportedComponents, statusOf, collectorsOf, healthOf, desiredComponents };
