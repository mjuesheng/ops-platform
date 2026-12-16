'use strict';

const { isIP } = require('node:net');

function nodeAddresses(env) {
    let value = env.monitor_nodes;
    if (Buffer.isBuffer(value)) value = value.toString();
    if (typeof value === 'string') {
        try { value = JSON.parse(value); } catch { return []; }
    }
    return Object.keys(value?.nodes || value || {}).filter(ip => isIP(ip));
}

// The legacy detail page sends full expressions. Match its exact metric set for
// the nodes stored on this environment before forwarding a scoped query.
function permittedExpression(env, expression, nodeIp) {
    const nodePort = Number(env.monitor_port) || 9100;
    const processPort = nodePort === 9254 ? 9255 : 9256;
    for (const ip of nodeAddresses(env)) {
        if (nodeIp && nodeIp !== ip) continue;
        const host = `instance="${ip}:${nodePort}"`;
        const proc = `instance="${ip}:${processPort}"`;
        const allowed = [
            `100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle",${host}}[5m]))) * 100`,
            `(1 - node_memory_MemAvailable_bytes{${host}} / node_memory_MemTotal_bytes{${host}}) * 100`,
            `(1 - node_filesystem_avail_bytes{${host},fstype=~"ext4|xfs"} / node_filesystem_size_bytes{${host},fstype=~"ext4|xfs"}) * 100`,
            `rate(node_network_receive_bytes_total{${host},device!="lo"}[5m]) / 1024 / 1024`,
            `rate(node_network_transmit_bytes_total{${host},device!="lo"}[5m]) / 1024 / 1024`,
            `rate(node_disk_io_time_seconds_total{${host}}[5m]) * 100`,
            `node_load1{${host}}`,
            `node_netstat_tcp_CurrentEstablishes{${host}}`,
            `sum by (groupname) (rate(namedprocess_namegroup_cpu_seconds_total{${proc}}[5m]))`
        ];
        if (allowed.includes(expression)) return expression;
        if (nodeIp && /^[a-zA-Z_:][a-zA-Z0-9_:]*$/.test(expression)) return `${expression}{${host}}`;
    }
    return null;
}

module.exports = { nodeAddresses, permittedExpression };

