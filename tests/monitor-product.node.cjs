'use strict';
// 监控中心产品适配：产品分组与 exporter 端口取值，以及接入组件规划。
const { test } = require('node:test');
const assert = require('node:assert/strict');
// HCI&SCP 合并后硬件产品从硬件信息平台解析，这里注入假的 hardware_db 避免外部请求
const hardwareDbPath = require.resolve('../Service/export_service/hardware_db');
require.cache[hardwareDbPath] = {
    id: hardwareDbPath,
    filename: hardwareDbPath,
    loaded: true,
    exports: { getClusterInfo: async (ip) => ({ product: String(ip) === '10.1.0.2' ? 'scp' : 'hci' }) },
};
const { extractGroups, exporterPortsOfEnv, loadLatestProcessTemplate } = require('../Service/api_server/modules/monitor');
const { hardwareProductOf } = require('../Service/api_server/modules/hardware-product');
const { planEnable, normalizeComponents } = require('../Service/api_server/modules/platform-monitor/component-plan');

test('exporterPortsOfEnv 按产品配置返回端口', () => {
    assert.deepEqual(exporterPortsOfEnv({ platform_product_code: 'hci' }), { node: 9100, process: 9256 });
    assert.deepEqual(exporterPortsOfEnv({ platform_product_code: 'scp' }), { node: 9254, process: 9255 });
    assert.deepEqual(exporterPortsOfEnv({ platform_product_code: 'acg' }), { node: 9100, process: 9257 });
    assert.deepEqual(exporterPortsOfEnv({ platform_product_code: 'ske' }), { node: 9254, process: 9255 });
});

test('exporterPortsOfEnv 缺少产品编码时保持旧 monitor_port 推导', () => {
    assert.deepEqual(exporterPortsOfEnv({ monitor_port: 9254 }), { node: 9254, process: 9255 });
    assert.deepEqual(exporterPortsOfEnv({ monitor_port: 9100 }), { node: 9100, process: 9256 });
    assert.deepEqual(exporterPortsOfEnv(null), { node: 9100, process: 9256 });
});

test('extractGroups 按 env_info 产品编码分组，不把 ACG/SKE 归到 HCI', () => {
    const envs = [
        { cluster_ip: '10.0.0.1', platform_product_code: 'acg', monitor_nodes: '10.0.0.11' },
        { cluster_ip: '10.0.0.2', platform_product_code: 'hci', monitor_nodes: '10.0.0.21' },
        { cluster_ip: '10.0.0.3', platform_product_code: 'scp', node_ips: '10.0.0.31' },
        { cluster_ip: '10.0.0.5', platform_product_code: 'hosted_cloud', monitor_nodes: '10.0.0.51' },
        { cluster_ip: '10.0.0.6', platform_product_code: 'ske', monitor_nodes: '10.0.0.61' },
    ];
    const groups = extractGroups(envs, new Map([
        ['10.0.0.1', 'ACG-2.5.0'], ['10.0.0.2', 'HCI-6.12.0'], ['10.0.0.3', 'SCP-5.0.0'], ['10.0.0.5', '托管云-1.2.0'],
        ['10.0.0.6', 'SKE-2.0.0'],
    ]));
    assert.deepEqual(Object.keys(groups).sort(), ['ACG-2.5.0', 'HCI&SCP-5.0.0', 'HCI&SCP-6.12.0', 'SKE-2.0.0', '托管云-1.2.0']);
    assert.deepEqual(groups['ACG-2.5.0'].nodes, ['10.0.0.11']);
    assert.equal(groups['ACG-2.5.0'].product, 'ACG');
    // HCI 与 SCP 已合并为 HCI&SCP：旧 scp 环境并入同一产品，版本按各自版本分组
    assert.equal(groups['HCI&SCP-6.12.0'].product, 'HCI&SCP');
    assert.equal(groups['HCI&SCP-5.0.0'].product, 'HCI&SCP');
    assert.deepEqual(groups['HCI&SCP-5.0.0'].nodes, ['10.0.0.31']);
    assert.equal(groups['托管云-1.2.0'].product, '托管云');
    assert.equal(groups['SKE-2.0.0'].product, 'SKE');
    assert.deepEqual(groups['SKE-2.0.0'].nodes, ['10.0.0.61']);
});

test('extractGroups 兼容历史版本串（无产品编码）', () => {
    const groups = extractGroups(
        [{ cluster_ip: '10.0.0.4', monitor_nodes: '10.0.0.41' }],
        new Map([['10.0.0.4', 'SCP-5.1.0']])
    );
    assert.deepEqual(Object.keys(groups), ['HCI&SCP-5.1.0']);
});

test('normalizeComponents 未传组件默认主机+进程，过滤未知组件', () => {
    assert.deepEqual(normalizeComponents([]), ['node', 'process']);
    assert.deepEqual(normalizeComponents(['k8s', 'node']), ['k8s', 'node']);
    assert.deepEqual(normalizeComponents(['bad']), ['node', 'process']);
});

test('planEnable 使用模板进程并可安装进程采集器', () => {
    const plan = planEnable({ product: 'hci', components: ['node', 'process'], processNames: ['mysqld', ' mysqld ', 'prometheus'] });
    assert.equal(plan.wantNode, true);
    assert.equal(plan.canInstallProcess, true);
    assert.deepEqual(plan.processNames, ['mysqld', 'prometheus']);
    assert.deepEqual(plan.steps, []);
});

test('planEnable 进程模板缺失与 K8s 组件提示', () => {
    const plan = planEnable({ product: 'acg', components: ['process', 'k8s'], processNames: [] });
    assert.equal(plan.canInstallProcess, false);
    assert.equal(plan.wantK8s, true);
    assert.equal(plan.wantNode, true);
    assert.equal(plan.wantProcess, true);
    assert.ok(plan.steps.some(s => s.includes('K8s 集群')));
});

test('planEnable K8s 组件按集群节点部署主机与进程采集器', () => {
    const plan = planEnable({ product: 'acg', components: ['k8s'], processNames: ['mysqld'] });
    assert.equal(plan.wantNode, true);
    assert.equal(plan.wantProcess, true);
    assert.equal(plan.canInstallProcess, true);
    assert.deepEqual(plan.wanted.sort(), ['k8s', 'node', 'process']);
});

test('planEnable ACG 有进程模板时允许安装进程采集器', () => {
    const plan = planEnable({ product: 'acg', components: ['process'], processNames: ['mysqld'] });
    assert.equal(plan.canInstallProcess, true);
    assert.equal(plan.wantNode, false);
});

test('getNodeProcessCount 按节点所属产品解析进程采集器端口', async () => {
    const resourceLeak = require('../Service/api_server/modules/resource_leak');
    const rows = [
        { cluster_ip: '10.1.0.1', monitor_nodes: '10.1.0.1', node_ips: null, collect_ips: null, platform_product_code: 'acg' },
        { cluster_ip: '10.1.0.2', monitor_nodes: '10.1.0.2', node_ips: null, collect_ips: null, platform_product_code: 'hci' },
    ];
    const pool = {
        async query(sql) {
            if (sql.includes('platform_product_code')) return [rows];
            return [[], []];
        },
    };
    const mod = resourceLeak.init(pool, null);
    const originalFetch = global.fetch;
    const urls = [];
    global.fetch = async (url) => {
        urls.push(String(url));
        return { json: async () => ({ status: 'success', data: { result: [{ metric: { groupname: 'a' } }, { metric: { groupname: 'b' } }] } }) };
    };
    try {
        const acgCount = await mod.getNodeProcessCount('10.1.0.1');
        assert.equal(acgCount, 2);
        assert.ok(urls.some(u => decodeURIComponent(u).includes('10.1.0.1:9257')), 'ACG 节点应查询 9257 端口');
        urls.splice(0);
        const scpCount = await mod.getNodeProcessCount('10.1.0.2');
        assert.equal(scpCount, 2);
        assert.ok(urls.some(u => decodeURIComponent(u).includes('10.1.0.2:9255')), 'SCP 节点应查询 9255 端口');
        urls.splice(0);
        await mod.getNodeProcessCount('10.9.9.9');
        assert.ok(urls.some(u => decodeURIComponent(u).includes('10.9.9.9:9256')), '未匹配节点应回退 9256 端口');
    } finally {
        global.fetch = originalFetch;
    }
});

test('loadLatestProcessTemplate 子产品沿用父产品进程模板', () => {
    const scp = loadLatestProcessTemplate('scp');
    assert.ok(scp && Array.isArray(scp.essential) && scp.essential.length > 0);
    assert.deepEqual(loadLatestProcessTemplate('ske'), scp);
    assert.deepEqual(loadLatestProcessTemplate('ske_business'), scp);
    assert.equal(loadLatestProcessTemplate('unknown_product'), null);
});

test('hardwareProductOf 仅平台范围 hci 时查硬件产品，其余直接返回平台编码', async () => {
    assert.equal(await hardwareProductOf('10.1.0.2', 'hci'), 'scp');
    assert.equal(await hardwareProductOf('10.1.0.1', 'hci'), 'hci');
    assert.equal(await hardwareProductOf('10.1.0.2', 'ske'), 'ske');
    assert.equal(await hardwareProductOf('10.1.0.2', 'ske_business'), 'ske');
    assert.equal(await hardwareProductOf('10.1.0.2', 'hosted_cloud'), 'hosted_cloud');
    assert.equal(await hardwareProductOf('', 'hci'), 'hci');
});
