'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { createMetrics, alertKey, historyWindow } = require('../Service/api_server/modules/platform-monitor/metrics');

function fetchWith(series, alerts = []) {
    const urls = [];
    const fetchImpl = async (url) => {
        urls.push(url);
        if (String(url).includes('/api/v1/alerts')) return Response.json({ status: 'success', data: { alerts } });
        return Response.json({ status: 'success', data: { result: series } });
    };
    return { urls, fetchImpl };
}

test('告警身份：标签顺序无关，忽略状态与内部标签', () => {
    const a = alertKey({ __name__: 'ALERTS', alertname: '主机 CPU 使用率过高', instance: '10.0.0.1:9100', alertstate: 'firing', severity: 'warning' });
    const b = alertKey({ severity: 'warning', instance: '10.0.0.1:9100', alertname: '主机 CPU 使用率过高', alertstate: 'pending' });
    const c = alertKey({ alertname: '主机 CPU 使用率过高', instance: '10.0.0.2:9100', severity: 'warning' });
    assert.match(a, /^[0-9a-f]{40}$/);
    assert.equal(a, b);
    assert.notEqual(a, c);
    assert.notEqual(alertKey({ alertname: 'A', severity: 'warning' }), alertKey({ alertname: 'A', severity: 'critical' }));
});

test('历史告警：按 1.5 步长聚合为一次触发，区分已恢复与仍在触发，按范围过滤', async () => {
    const base = 1700000000;
    const end = base + 7 * 86400;
    const { urls, fetchImpl } = fetchWith([
        { metric: { alertname: '主机 CPU 使用率过高', severity: 'warning', instance: '10.0.0.1:9100' }, values: [[base, '1'], [base + 300, '1'], [base + 600, '1'], [end - 300, '1'], [end, '1']] },
        { metric: { alertname: '进程采集不可达', severity: 'critical', instance: '10.0.0.2:9256' }, values: [[end - 300, '1'], [end, '1']] },
        { metric: { alertname: '别的环境', severity: 'warning', instance: '10.0.0.9:9100' }, values: [[end - 300, '1']] },
        { metric: { alertname: '零值', severity: 'warning', instance: '10.0.0.1:9100' }, values: [[base, '0']] },
    ]);
    const metrics = createMetrics(() => 'http://prometheus.example', fetchImpl);
    const items = await metrics.alertHistory(new Set(), new Set(['10.0.0.1', '10.0.0.2']), { start: base, end });

    assert.equal(items.length, 3);
    assert.ok(items.every(item => item.name !== '别的环境' && item.name !== '零值'));
    assert.deepEqual(items.map(item => item.state), ['firing', 'firing', 'resolved']);

    const ongoing = items.find(item => item.state === 'firing' && item.name === '主机 CPU 使用率过高');
    assert.equal(ongoing.active_at, new Date((end - 300) * 1000).toISOString());
    assert.equal(ongoing.resolved_at, '');
    assert.equal(ongoing.duration_seconds, 300);

    const resolved = items.find(item => item.state === 'resolved');
    assert.equal(resolved.active_at, new Date(base * 1000).toISOString());
    assert.equal(resolved.resolved_at, new Date((base + 600) * 1000).toISOString());
    assert.equal(resolved.duration_seconds, 600);
    assert.match(resolved.key, /^[0-9a-f]{40}$/);

    const query = new URL(urls[0]).searchParams;
    assert.equal(query.get('query'), 'ALERTS{alertstate="firing"}');
    assert.equal(query.get('step'), '300');
    assert.equal(query.get('start'), String(base));
    assert.equal(query.get('end'), String(end));
});

test('历史告警：cluster 标签优先，空范围不发请求', async () => {
    const { urls, fetchImpl } = fetchWith([
        { metric: { alertname: '集群告警', severity: 'warning', cluster: 'c1' }, values: [[1700000000, '1']] },
        { metric: { alertname: '非本集群', severity: 'warning', cluster: 'c2' }, values: [[1700000000, '1']] },
    ]);
    const metrics = createMetrics(() => 'http://prometheus.example', fetchImpl);
    const items = await metrics.alertHistory(new Set(['c1']), new Set(), { start: 1700000000, end: 1700086400 });
    assert.equal(items.length, 1);
    assert.equal(items[0].name, '集群告警');
    assert.equal(items[0].target, 'c1');

    const before = urls.length;
    assert.deepEqual(await metrics.alertHistory(new Set(), new Set(), { start: 1700000000, end: 1700086400 }), []);
    assert.equal(urls.length, before);
});

test('实时告警：带告警身份并按范围过滤', async () => {
    const { fetchImpl } = fetchWith([], [
        { labels: { alertname: '主机 CPU 使用率过高', severity: 'warning', instance: '10.0.0.1:9100' }, state: 'firing', activeAt: '2026-12-21T08:00:00Z', annotations: { summary: '说明' } },
        { labels: { alertname: '无关告警', severity: 'warning', instance: '10.0.0.9:9100' }, state: 'firing', activeAt: '' },
    ]);
    const metrics = createMetrics(() => 'http://prometheus.example', fetchImpl);
    const items = await metrics.alerts(new Set(), new Set(['10.0.0.1']));
    assert.equal(items.length, 1);
    assert.equal(items[0].key, alertKey({ alertname: '主机 CPU 使用率过高', severity: 'warning', instance: '10.0.0.1:9100' }));
    assert.equal(items[0].summary, '说明');
});

test('历史告警时间窗口：默认近 7 天，步长不超过 5 分钟，超过 30 天报错', () => {
    const now = 1700611200 * 1000;
    const window = historyWindow({}, now);
    assert.equal(window.step, 300);
    assert.equal(window.end, 1700611200);
    assert.equal(window.start, 1700611200 - 7 * 86400);

    assert.equal(historyWindow({ start: 1700000000, end: 1700086400 }).step, 300);
    assert.throws(() => historyWindow({ start: 1700000000, end: 1700000000 + 31 * 86400 }), /监控查询范围不能超过 30 天/);
    assert.throws(() => historyWindow({ start: 1700086400, end: 1700000000 }), /请选择有效的监控时间范围/);
});
