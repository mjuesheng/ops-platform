'use strict';
const express = require('express');
const logger = require('../../../utils/logger');
const { MonitorError } = require('./client');
const { createStore } = require('./store');
const { createService } = require('./service');
const { createConfiguration } = require('./configuration');
const { createSync } = require('./sync');
const { createAlertRules } = require('./alert-rules');
const { createAlertAcks } = require('./alert-acks');
const { nodesOf } = require('./env-nodes');
const monitor = require('../monitor');
const targets = require('../targets');

const log = logger.createLogger('platform-monitor');

/** 同步巡检间隔：每分钟看一次是否到点，周期改动不需要重启。 */
const SYNC_TICK_MS = 60 * 1000;

/** monitor_nodes 里的采集状态，供清单「远端状态 / 采集组件」两列使用。 */
function statesOf(value) {
    let parsed = value;
    if (typeof parsed === 'string') {
        try { parsed = JSON.parse(parsed); } catch { return {}; }
    }
    const nodes = parsed && typeof parsed === 'object' ? parsed.nodes || {} : {};
    const result = {};
    for (const [ip, state] of Object.entries(nodes)) {
        if (!state || typeof state !== 'object') continue;
        result[ip] = { nodeExporter: state.nodeExporter || '', processExporter: state.processExporter || '' };
    }
    return result;
}

function createRouter({ pool, service, metrics, configuration, alertRules }) {
    const router = express.Router();
    const settings = configuration || (pool && createConfiguration({ pool }));
    const rules = alertRules || (pool ? createAlertRules({ pool }) : null);
    if (!service) {
        service = createService({
            store: createStore(pool),
            async connections() {
                const current = await settings.connections();
                return { metrics: metrics || current.metrics, settings: current.settings };
            },
            async environments(product) {
                const [rows] = await pool.query(`SELECT id,env_key,cluster_ip,collect_ips,monitor_port,monitor_nodes,node_ips,
                    monitor_enabled,IF(COALESCE(collect_password,'')='',0,1) configured FROM env_info
                    WHERE platform_product_code=? ORDER BY env_key,id`, [product]);
                return rows.map(({ collect_ips, monitor_nodes, node_ips, monitor_enabled, ...env }) => ({ ...env,
                    enabled: monitor_enabled === 1,
                    nodes: nodesOf(monitor_nodes, node_ips, collect_ips),
                    states: statesOf(monitor_nodes) }));
            },
            async saveCredential(env, product, value) {
                const [result] = await pool.query(
                    'UPDATE env_info SET collect_password=? WHERE id=? AND cluster_ip=? AND platform_product_code=?',
                    [value, env.id, env.cluster_ip, product]
                );
                if (!result.affectedRows) throw new MonitorError(409, '环境归属已变更，请重新选择环境');
            },
            enable: monitor.enableEnvMonitoring,
            disable: monitor.disableEnvMonitoring,
            alertAcks: createAlertAcks(pool),
        });
    }
    function handle(fn, { admin = false } = {}) {
        return (req,res) => Promise.resolve().then(() => {
            if (!req.platformActor?.id) throw new MonitorError(401,'请先登录');
            if (admin) {
                if (req.platformActor.role !== 'admin') throw new MonitorError(403, '需要管理员权限');
                if (req.method !== 'GET' && req.method !== 'HEAD' && !req.is('application/json'))
                    throw new MonitorError(415, '请以 JSON 提交监控配置');
            } else if (!req.productCode || !/^[a-z][a-z0-9_-]{0,63}$/.test(req.productCode) || req.productCode === 'all') {
                throw new MonitorError(400,'请先选择具体产品');
            }
            return fn(req,res);
        }).catch(e => {
            const status = e instanceof MonitorError ? e.status : 500;
            if (status === 500) log.error(`[platform-monitor] ${e.message}`);
            res.status(status).json({error:status === 500 ? '监控接入服务异常' : e.message});
        });
    }

    const sync = pool && settings ? createSync({ pool, settings, writeTargets: targets }) : null;

    if (settings) {
        const admin = { admin:true };
        router.get('/configuration', handle(async (_req,res) => {
            res.set('Cache-Control', 'no-store').json(await settings.read());
        }, admin));
        router.put('/configuration', handle(async (req,res) => {
            res.json(await settings.save(req.body, String(req.platformActor.id)));
        }, admin));
        router.post('/configuration/test', handle(async (_req,res) => {
            res.json(await settings.test());
        }, admin));
        /** 立即同步：把本平台已登记采集的环境写成本机 Prometheus 采集目标。 */
        router.post('/configuration/sync', handle(async (req,res) => {
            if (!sync) throw new MonitorError(503, '同步能力未就绪');
            res.json(await sync.run(String(req.platformActor.id)));
        }, admin));
    }

    if (sync && process.env.OPS_DISABLE_SCHEDULER !== '1') {
        let ticking = false;
        const timer = setInterval(async () => {
            if (ticking) return;
            ticking = true;
            try {
                const current = await settings.read();
                if (!current.sync_environments) return;
                const interval = Math.max(1, Number(current.sync_interval_minutes) || 30) * 60 * 1000;
                const last = current.last_sync_at ? Date.parse(current.last_sync_at) : 0;
                if (Date.now() - last < interval) return;
                const report = await sync.run('scheduler');
                log.info(`[采集目标同步] 环境 ${report.environments} 个 / 节点 ${report.nodes} 个`);
            } catch (e) {
                log.warn(`[采集目标同步] 失败：${e.message}`);
            } finally {
                ticking = false;
            }
        }, SYNC_TICK_MS);
        if (typeof timer.unref === 'function') timer.unref();
    } else if (sync) {
        log.warn('[采集目标同步] 定时同步已关闭（OPS_DISABLE_SCHEDULER=1），可在设置页手动同步');
    }

    if (rules) {
        router.get('/alert-rules', handle(async (req,res) => {
            res.set('Cache-Control', 'no-store').json({
                ...(await rules.list()),
                can_edit: req.platformActor.role === 'admin',
            });
        }));
        router.put('/alert-rules', handle(async (req,res) => {
            res.json({
                ...(await rules.save(req.body, String(req.platformActor.id))),
                can_edit: true,
            });
        }, { admin: true }));
    }

    router.get('/', handle(async (req,res) => {
        const data = await service.overview(req.productCode);
        res.json({...data,can_write:['operator','admin'].includes(req.platformActor.role)});
    }));
    router.get('/host-dashboard/:id', handle(async (req,res) => {
        res.json(await service.dashboard(req.productCode, Number(req.params.id), req.query));
    }));
    router.get('/alerts/history', handle(async (req,res) => {
        res.json(await service.alertHistory(req.productCode, req.query));
    }));
    router.post('/alerts/ack', handle(async (req,res) => {
        if (!['operator','admin'].includes(req.platformActor.role)) throw new MonitorError(403,'需要操作员权限');
        res.json(await service.ack(req.productCode, String(req.platformActor.id), req.body));
    }));
    router.get('/alerts', handle(async (req,res) => {
        res.json(await service.alerts(req.productCode));
    }));
    router.post('/:action',handle(async (req,res) => {
        if (!['operator','admin'].includes(req.platformActor.role)) throw new MonitorError(403,'需要操作员权限');
        res.status(202).json(await service.start(req.productCode,String(req.platformActor.id),req.params.action,req.body));
    }));
    return router;
}
module.exports = {createRouter};
