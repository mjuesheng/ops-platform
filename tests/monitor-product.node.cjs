'use strict';
// 监控中心产品适配：产品分组与 exporter 端口取值，以及接入组件规划。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { extractGroups, exporterPortsOfEnv } = require('../Service/api_server/modules/monitor');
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

test('extractGroups 按 env_info 产品编码分组，不把 ACG 归到 HCI', () => {
    const envs = [
        { cluster_ip: '10.0.0.1', platform_product_code: 'acg', monitor_nodes: '10.0.0.11' },
        { cluster_ip: '10.0.0.2', platform_product_code: 'hci', monitor_nodes: '10.0.0.21' },
        { cluster_ip: '10.0.0.3', platform_product_code: 'scp', node_ips: '10.0.0.31' },
    ];
    const groups = extractGroups(envs, new Map([
        ['10.0.0.1', 'ACG-2.5.0'], ['10.0.0.2', 'HCI-6.12.0'], ['10.0.0.3', 'SCP-5.0.0'],
    ]));
    assert.deepEqual(Object.keys(groups).sort(), ['ACG-2.5.0', 'HCI-6.12.0', 'SCP-5.0.0']);
    assert.deepEqual(groups['ACG-2.5.0'].nodes, ['10.0.0.11']);
    assert.equal(groups['ACG-2.5.0'].product, 'ACG');
});

test('extractGroups 兼容历史版本串（无产品编码）', () => {
    const groups = extractGroups(
        [{ cluster_ip: '10.0.0.4', monitor_nodes: '10.0.0.41' }],
        new Map([['10.0.0.4', 'SCP-5.1.0']])
    );
    assert.deepEqual(Object.keys(groups), ['SCP-5.1.0']);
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
        { monitor_nodes: '10.1.0.1', node_ips: null, collect_ips: null, platform_product_code: 'acg' },
        { monitor_nodes: '10.1.0.2', node_ips: null, collect_ips: null, platform_product_code: 'scp' },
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

