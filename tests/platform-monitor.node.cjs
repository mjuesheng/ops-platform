'use strict';
// 监控中心：平台自建接入（本机 Prometheus + 本平台安装/登记采集器）的接口契约。
// 前端只用这些字段，形状变了页面就坏，所以这里逐项锁住。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const express = require('express');
const { MonitorError } = require('../Service/api_server/modules/platform-monitor/client');
const { createService } = require('../Service/api_server/modules/platform-monitor/service');
const { createRouter } = require('../Service/api_server/modules/platform-monitor');

async function listen(t, app) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); });
    return 'http://127.0.0.1:' + server.address().port;
}

function fixture(t, options = {}) {
    const jobs = new Map();
    const calls = [];
    const env = {
        id: 11, env_key: 'acg-192.0.2.5', cluster_ip: '192.0.2.5', product: 'hci',
        configured: true, enabled: false, nodes: ['192.0.2.5'],
        states: { '192.0.2.5': { nodeExporter: 'ok', processExporter: 'ok' } },
    };
    const store = {
        async acquire(product, current, actor, operation) {
            if ([...jobs.values()].some(j => j.env_id === current.id && j.state === 'running'))
                throw new MonitorError(409, '此环境已有接入操作');
            const id = randomUUID();
            jobs.set(id, { id, product, env_id: current.id, actor, operation, state: 'running', steps: [] });
            return id;
        },
        async save(id, state, steps) { Object.assign(jobs.get(id), { state, steps: [...steps] }); },
        async attempts(product) { return [...jobs.values()].filter(j => j.product === product); },
    };
    const { rangeWindow } = require('../Service/api_server/modules/platform-monitor/metrics');
    const upMap = options.upMap || new Map([['192.0.2.5:9100', 1], ['192.0.2.5:9256', 1], ['192.0.2.5:9254', 1], ['192.0.2.5:9255', 1]]);
    const metrics = {
        async check() {
            if (options.dataSourceDown) throw new MonitorError(502, '无法读取 Prometheus 数据，请检查监控数据源');
        },
        async up() { calls.push(['up']); return new Map(upMap); },
        async board(scope, input) {
            // 用真实的时间范围校验，保证 400 契约与生产一致
            const window = rangeWindow(input || {});
            calls.push(['board', scope]);
            return {
                start: window.start, end: window.end, step: window.step, data_available: true,
                panels: Array.from({ length: 10 }, (_, i) => ({
                    key: 'p' + i, title: '面板' + i, unit: '%',
                    series: [{ labels: { name: '192.0.2.5:9100' }, points: [['2024-01-01T00:00:00.000Z', 12]] }],
                })),
            };
        },
        async alerts(clusters, addresses) {
            return [...addresses].includes('192.0.2.5')
                ? [{ name: '本产品告警', target: '192.0.2.5', severity: 'P1', state: 'firing', summary: '', active_at: '' }]
                : [];
        },
    };
    const enable = options.enable || (async ({ components, onStep }) => {
        calls.push(['enable', components]);
        await onStep('已登记 1 个节点');
        env.enabled = true;
        return { total: 1, installed: 1, failed: 0, nodes: {} };
    });
    const disable = async ({ onStep }) => {
        calls.push(['disable']);
        await onStep('已移除 1 个采集目标');
        env.enabled = false;
        return { nodes: 1 };
    };
    const service = createService({
        store,
        connections: async () => ({ metrics, settings: { console_url: 'http://monitor.example' } }),
        environments: async p => (p === env.product ? [{ ...env, nodes: [...env.nodes], states: { ...env.states } }] : []),
        enable,
        disable,
        saveCredential: async (e, p, value) => { calls.push(['saved', p, value]); },
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.productCode = req.headers['x-platform-product'];
        req.platformActor = req.headers['x-test-role'] ? { id: 'qa', role: req.headers['x-test-role'] } : null;
        next();
    });
    app.use('/api/platform-monitor', createRouter({ service }));
    let api;
    async function request(path = '', data, product = 'hci', role = 'operator') {
        return fetch(api + '/api/platform-monitor' + path, {
            method: data ? 'POST' : 'GET',
            headers: {
                'content-type': 'application/json',
                'x-platform-product': product,
                ...(role ? { 'x-test-role': role } : {}),
            },
            body: data && JSON.stringify(data),
        });
    }
    async function final(id) {
        for (let i = 0; i < 100; i++) {
            const row = jobs.get(id);
            if (row && row.state !== 'running') return row;
            await new Promise(done => setTimeout(done, 10));
        }
        assert.fail('attempt did not finish');
    }
    return {
        request, final, calls, env, jobs, upMap,
        async start() { api = await listen(t, app); return api; },
        reassign: p => { env.product = p; },
    };
}

test('接入：调用本平台安装/登记，回执可查，清单显示已采集', async t => {
    const f = fixture(t);
    await f.start();
    const res = await f.request('/onboard', { env_id: 11, components: ['node', 'process'] });
    assert.equal(res.status, 202);
    const receipt = await f.final((await res.json()).attempt_id);
    assert.equal(receipt.state, 'succeeded');
    assert.deepEqual(f.calls.find(c => c[0] === 'enable'), ['enable', ['node', 'process']]);
    assert.ok(receipt.steps.includes('已登记 1 个节点'));

    const view = await (await f.request()).json();
    assert.equal(view.items[0].bound, true);
    assert.equal(view.items[0].monitored, true);
    assert.deepEqual(view.items[0].nodes, ['192.0.2.5']);
    assert.deepEqual(view.items[0].candidates, []);
    assert.match(view.items[0].remote_status, /node 1\/1/);
    assert.equal(view.upstream_available, true);
    assert.equal(view.console_url, 'http://monitor.example');
    assert.equal(view.can_write, true);
    assert.equal(view.attempts.length, 1);
    assert.equal(view.items[0].health, 'ok');
    assert.equal(view.items[0].health_detail, '');
    assert.deepEqual(view.items[0].components, ['node', 'process']);
    // 平台自建：不再有任何外部监控平台调用
    assert.equal(f.calls.filter(c => c[0] === 'install' || c[0] === 'dashboard').length, 0);
});

test('接入清单刷新检查监控：采集目标不可达标为异常，恢复后正常，清除后未接入', async t => {
    const f = fixture(t, { upMap: new Map([['192.0.2.5:9100', 1], ['192.0.2.5:9254', 1]]) });
    await f.start();
    const onboard = await f.request('/onboard', { env_id: 11, components: ['node', 'process'] });
    await f.final((await onboard.json()).attempt_id);

    const abnormal = await (await f.request()).json();
    assert.equal(abnormal.items[0].health, 'abnormal');
    assert.match(abnormal.items[0].health_detail, /采集目标不可达：192\.0\.2\.5:9256/);
    assert.deepEqual(abnormal.items[0].components, ['node', 'process']);
    assert.ok(f.calls.some(c => c[0] === 'up'));

    f.upMap.set('192.0.2.5:9256', 1);
    const ok = await (await f.request()).json();
    assert.equal(ok.items[0].health, 'ok');
    assert.equal(ok.items[0].health_detail, '');

    const undo = await f.request('/unlink', { env_id: 11 });
    await f.final((await undo.json()).attempt_id);
    const cleared = await (await f.request()).json();
    assert.equal(cleared.items[0].health, 'unmonitored');
    assert.equal(cleared.items[0].bound, false);
});

test('接入清单刷新检查监控：数据源不可用时记无法检查，不误判异常', async t => {
    const f = fixture(t, { dataSourceDown: true });
    await f.start();
    const onboard = await f.request('/onboard', { env_id: 11, components: ['node', 'process'] });
    await f.final((await onboard.json()).attempt_id);

    const view = await (await f.request()).json();
    assert.equal(view.upstream_available, false);
    assert.equal(view.items[0].health, 'unknown');
    assert.match(view.items[0].health_detail, /无法读取 Prometheus 数据，请检查监控数据源，无法检查监控状态/);
    assert.equal(f.calls.filter(c => c[0] === 'up').length, 0);
});

test('产品隔离、登录、写权限与组件校验', async t => {
    const f = fixture(t);
    await f.start();
    assert.equal((await f.request('', undefined, 'hci', null)).status, 401);
    assert.equal((await f.request('/onboard', { env_id: 11, components: ['node'] }, 'hci', 'viewer')).status, 403);
    assert.equal((await f.request('/onboard', { env_id: 11, components: ['node'] }, 'scp')).status, 404);
    assert.equal((await f.request('/onboard', { env_id: 11, components: ['shell'] })).status, 400);
    assert.equal((await f.request('/onboard', { env_id: 11 })).status, 400);
    assert.deepEqual((await (await f.request('', undefined, 'scp')).json()).items, []);
    assert.equal(f.calls.filter(c => c[0] === 'enable').length, 0);
});

test('接入失败只留失败回执，不改口令', async t => {
    const f = fixture(t, { enable: async ({ onStep }) => { await onStep('SSH 不可达'); throw new Error('环境节点均未配置密码'); } });
    await f.start();
    const res = await f.request('/onboard', { env_id: 11, components: ['node'], collect_password: 'fixture-password' });
    const receipt = await f.final((await res.json()).attempt_id);
    assert.equal(receipt.state, 'failed');
    assert.ok(receipt.steps.some(s => s.includes('未配置密码')));
    assert.equal(f.calls.filter(c => c[0] === 'saved').length, 0);
    assert.doesNotMatch(JSON.stringify(receipt), /fixture-password/);
});

test('接入成功后才保存新口令，且清单与回执都不回显口令', async t => {
    const f = fixture(t);
    await f.start();
    const res = await f.request('/onboard', { env_id: 11, components: ['node'], collect_password: 'onboard-fixture' });
    assert.equal((await f.final((await res.json()).attempt_id)).state, 'succeeded');
    assert.deepEqual(f.calls.find(c => c[0] === 'saved'), ['saved', 'hci', 'onboard-fixture']);
    assert.doesNotMatch(await (await f.request()).text(), /onboard-fixture/);
});

test('解除绑定：只移采集目标，提示采集器保留', async t => {
    const f = fixture(t);
    await f.start();
    const onboard = await f.request('/onboard', { env_id: 11, components: ['node'] });
    await f.final((await onboard.json()).attempt_id);
    const undo = await f.request('/unlink', { env_id: 11 });
    const receipt = await f.final((await undo.json()).attempt_id);
    assert.equal(receipt.state, 'succeeded');
    assert.ok(receipt.steps.some(s => s.includes('采集器本身保留')));
    assert.equal(f.calls.filter(c => c[0] === 'disable').length, 1);
});

test('看板：未接入返回 404，接入后 10 个面板并带上监控平台跳转', async t => {
    const f = fixture(t);
    await f.start();
    f.env.nodes.length = 0;
    assert.equal((await f.request('/host-dashboard/11')).status, 404);

    f.env.nodes.push('192.0.2.5');
    const onboard = await f.request('/onboard', { env_id: 11, components: ['node'] });
    await f.final((await onboard.json()).attempt_id);

    const query = '/host-dashboard/11?start=1710000000&end=1710003600';
    assert.equal((await f.request(query, undefined, 'scp', 'viewer')).status, 404);
    assert.equal((await f.request(query, undefined, 'hci', null)).status, 401);
    assert.equal((await f.request('/host-dashboard/11?start=1&end=3000000')).status, 400);

    const board = await (await f.request(query, undefined, 'hci', 'viewer')).json();
    assert.equal(board.panels.length, 10);
    assert.equal(board.panels[0].series[0].points[0][1], 12);
    assert.match(board.jump_url, /^http:\/\/monitor\.example\/d\/monitor-node-process\?var-job=192\.0\.2\.5/);
});

test('看板同步只校验并给出地址，不调用外部平台', async t => {
    const f = fixture(t);
    await f.start();
    const onboard = await f.request('/onboard', { env_id: 11, components: ['node'] });
    await f.final((await onboard.json()).attempt_id);
    const res = await f.request('/dashboards', { env_id: 11 });
    const receipt = await f.final((await res.json()).attempt_id);
    assert.equal(receipt.state, 'succeeded');
    assert.ok(receipt.steps.some(s => s.startsWith('看板地址：http://monitor.example/d/monitor-node-process')));
});
