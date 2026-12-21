'use strict';

/**
 * 环境接入采集组件规划（纯函数，供 unit test 与 enableEnvMonitoring 复用）。
 * 组件取值：node 主机 / process 进程 / k8s K8s 集群；未传组件时按主机+进程。
 * K8s 集群通过集群节点上的 node_exporter + process_exporter 采集节点/进程指标。
 */
function normalizeComponents(components = []) {
    const list = Array.isArray(components) ? components.filter(c => ['node', 'process', 'k8s'].includes(c)) : [];
    return list.length ? [...new Set(list)] : ['node', 'process'];
}

function planEnable({ product, components = [], processNames = [] }) {
    const wanted = normalizeComponents(components);
    const set = new Set(wanted);
    const productCode = String(product || 'hci').toLowerCase();
    const names = [...new Set((processNames || []).map(p => String(p).trim()).filter(Boolean))];
    const wantK8s = set.has('k8s');
    const wantNode = set.has('node') || wantK8s;
    const wantProcess = set.has('process') || wantK8s;
    const canInstallProcess = wantProcess && names.length > 0;
    const steps = [];
    if (wantProcess && names.length === 0) {
        steps.push(`未找到 ${productCode} 进程模板，跳过进程采集器安装`);
    }
    if (wantK8s) steps.push('K8s 集群：在集群节点部署主机与进程采集器，采集节点指标');
    return {
        wanted: [...new Set([...(wantNode ? ['node'] : []), ...(wantProcess ? ['process'] : []), ...(wantK8s ? ['k8s'] : [])])],
        wantNode,
        wantProcess,
        wantK8s,
        canInstallProcess,
        processNames: names,
        nodePortKey: 'node',
        processPortKey: 'process',
        steps,
    };
}

module.exports = { normalizeComponents, planEnable };
