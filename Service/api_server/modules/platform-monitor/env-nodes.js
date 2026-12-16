'use strict';
const net = require('node:net');
const config = require('../../../../config');

/**
 * 解析节点列表：兼容 JSON 数组、{nodes:{ip:...}} 对象、逗号串三种历史写法。
 */
function ipList(value) {
    let parsed = value;
    if (typeof parsed === 'string') {
        const text = parsed.trim();
        if (text.startsWith('[') || text.startsWith('{')) {
            try { parsed = JSON.parse(text); } catch { parsed = text; }
        }
    }
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') return Object.keys(parsed.nodes || parsed);
    return String(parsed || '').split(',');
}

/**
 * 环境在数据源里的节点：优先采集器登记的 monitor_nodes，其次 node_ips / collect_ips。
 * 只保留合法 IP，避免把脏数据拼进 PromQL。
 */
function nodesOf(monitorNodes, nodeIps, collectIps) {
    const registered = ipList(monitorNodes).map(ip => String(ip).trim());
    const listed = registered.some(ip => ip)
        ? registered
        : ipList(nodeIps).concat(ipList(collectIps));
    return [...new Set(listed.map(ip => String(ip).trim()).filter(ip => net.isIP(ip)))];
}

/**
 * 产品的采集器端口，唯一来源是 config/products.yaml 的 exporter_ports：
 * HCI 9100/9256、SCP 9254/9255、ACG 9100/9257。
 * 不再按 env_info.monitor_port 推导——那一列有历史脏值（部分 SCP 环境写成 9100）。
 */
function portsOf(product) {
    return config.getExporterPorts(product || 'hci');
}

module.exports = { nodesOf, portsOf };
