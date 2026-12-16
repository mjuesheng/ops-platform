'use strict';
const { MonitorError } = require('./client');
const { nodesOf, portsOf } = require('./env-nodes');

const SYNCABLE_PRODUCTS = ['hci', 'scp', 'acg'];

/** 产品清单：接受数组或逗号串，只保留受支持的编码。 */
function normalizeProducts(value) {
    const list = Array.isArray(value) ? value : String(value || '').split(',');
    return [...new Set(list.map(item => String(item).trim().toLowerCase()).filter(Boolean))];
}

function assertProducts(value) {
    const products = normalizeProducts(value);
    const unknown = products.filter(code => !SYNCABLE_PRODUCTS.includes(code));
    if (unknown.length) throw new MonitorError(400, `不支持同步的产品：${unknown.join('、')}`);
    return products;
}

/**
 * 把本平台已登记采集的环境写成本机 Prometheus 的采集目标。
 *
 * 平台自建监控后不再有「监控平台清单」可抄：直接以 env_info 为准对账，
 * 保证 targets 与库里的环境一一对应（幂等，重复跑结果不变）。
 */
function createSync({ pool, settings, writeTargets, now = () => new Date() }) {
    let running = false;

    async function run(actor = '') {
        if (running) throw new MonitorError(409, '已有同步任务在执行，请稍后再试');
        const current = await settings.read();
        const products = assertProducts(current.sync_products);
        if (!products.length) throw new MonitorError(400, '请先选择要同步的产品');

        running = true;
        try {
            const [rows] = await pool.query(
                `SELECT env_key, cluster_ip, platform_product_code, node_ips, monitor_nodes, collect_ips
                   FROM env_info
                  WHERE platform_product_code IN (?)
                    AND (monitor_enabled = 1 OR COALESCE(node_ips, '') <> '')
                  ORDER BY env_key, id`,
                [products]);

            const written = new Set();
            const matched = [];
            for (const env of rows) {
                const localIps = nodesOf(env.monitor_nodes, env.node_ips, env.collect_ips);
                if (!localIps.length && env.cluster_ip) localIps.push(env.cluster_ip);
                if (!localIps.length) continue;
                const ports = portsOf(env.platform_product_code);
                for (const ip of localIps) {
                    await writeTargets.writeNodeTarget(ip, env.env_key, ports.node);
                    // 进程目标已存在时保留其 process_names，避免覆盖采集侧的选择。
                    const previous = await writeTargets.readTarget(ip, 'process');
                    await writeTargets.writeProcessTarget(ip, env.env_key, previous.process_names || '', ports.process);
                    written.add(ip);
                }
                matched.push({ env_key: env.env_key, nodes: localIps.length });
            }

            await writeTargets.reloadPrometheus();
            const report = {
                at: now().toISOString(),
                actor,
                products,
                // 平台自建后没有「监控平台集群」；保留字段以免前端同步摘要变形。
                remote_clusters: 0,
                environments: matched.length,
                nodes: written.size,
            };
            await settings.recordSync(report);
            return { ...report, items: matched };
        } finally {
            running = false;
        }
    }

    return { run };
}

module.exports = { createSync, assertProducts };
