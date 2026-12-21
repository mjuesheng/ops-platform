'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const express = require('express');
const request = require('supertest');
const { createRouter } = require('../Service/api_server/modules/platform-monitor');
const { createConfiguration } = require('../Service/api_server/modules/platform-monitor/configuration');

test('管理员可持久配置两项监控地址，测试连接只探本平台数据源', async () => {
    let stored;
    const outbound = [];
    const pool = {
        async query(sql, args) {
            if (sql.includes('INSERT INTO platform_monitor_configuration')) {
                // 参数顺序：prometheus_url, console_url, sync_environments, sync_interval_minutes, sync_products, updated_by
                [stored] = [{ prometheus_url: args[0], console_url: args[1], updated_by: args[5] }];
                return [{ affectedRows: 1 }];
            }
            if (sql.includes('FROM platform_monitor_configuration')) return [stored ? [stored] : []];
            if (sql.includes('FROM env_info')) {
                assert.deepEqual(args, ['hci']);
                return [[{ id: 1, env_key: 'example', cluster_ip: '192.0.2.25', collect_ips: '',
                    monitor_nodes: null, node_ips: null, monitor_enabled: 0, configured: 0 }]];
            }
            if (sql.includes('platform_monitor_attempt')) return [[]];
            if (sql.includes('platform_monitor_alert_ack')) return [[]];
            throw new Error('Unexpected query: ' + sql);
        },
    };
    const configuration = createConfiguration({
        pool,
        env: { OPS_PROMETHEUS_URL: 'http://prometheus.example:9090' },
        readFile: () => ({ console_url: 'https://monitor.example' }),
        async fetchImpl(url, options) {
            assert.equal(options.redirect, 'error');
            outbound.push(url.href);
            if (url.hostname === 'broken.example') return Response.json({ error: 'fixture-secret' }, { status: 502 });
            if (url.pathname.endsWith('/api/v1/query')) return Response.json({ status: 'success', data: { result: [] } });
            if (url.pathname.endsWith('/api/v1/alerts')) return Response.json({ status: 'success', data: { alerts: [] } });
            assert.equal(url.pathname, '/api/health');
            return Response.json({ commit: 'fixture', database: 'ok' });
        },
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const role = req.get('x-role');
        if (role) req.platformActor = { id: 'qa-admin', role };
        req.productCode = req.get('x-platform-product');
        next();
    });
    app.use('/api/platform-monitor', createRouter({ pool, configuration }));
    const api = request(app);
    const endpoint = '/api/platform-monitor/configuration';
    const admin = 'admin';
    const getConfig = () => api.get(endpoint).set('x-role', admin);
    const update = values => api.put(endpoint).set('x-role', admin).send(values);
    const probe = () => api.post(endpoint + '/test').set('x-role', admin).send({});

    await api.get(endpoint).expect(401);
    await api.get(endpoint).set('x-role', 'operator').expect(403);
    await api.put(endpoint).set('x-role', 'operator').send({}).expect(403);
    await api.post(endpoint + '/test').set('x-role', 'viewer').send({}).expect(403);
    await api.post(endpoint + '/test').set('x-role', admin).type('form').send('host=irrelevant').expect(415);
    await getConfig().expect('Cache-Control', 'no-store').expect(200, {
        prometheus_url: 'http://prometheus.example:9090',
        console_url: 'https://monitor.example',
        source: { prometheus_url: 'environment', console_url: 'file' },
        // 同步配置与两项地址同一次读取返回（设置页「采集目标同步」就用这几项）
        sync_environments: true,
        sync_interval_minutes: 30,
        sync_products: 'acg',
        last_sync_at: null,
        last_sync: {},
    });
    await update({ prometheus_url: 'https://prometheus.example/proxy', console_url: 'https://name:secret@console.example' }).expect(400);
    await update({ prometheus_url: 'http://169.254.169.254', console_url: '' }).expect(400);
    await update({ prometheus_url: 'https://prometheus.example?token=secret', console_url: '' }).expect(400);
    await update({ prometheus_url: '', console_url: 'https://monitor.example/proxy' }).expect(400);
    assert.deepEqual(outbound, []);
    assert.equal(stored, undefined);

    // 未识别的字段会被忽略（只认两个地址与同步配置），不是错误
    await update({ prometheus_url: 'https://prometheus.example', console_url: '', extra: true }).expect(200);
    assert.equal(stored.prometheus_url, 'https://prometheus.example');
    assert.equal(stored.console_url, '');
    stored = undefined;

    const view = await update({ prometheus_url: ' https://metrics.example/proxy/ ', console_url: 'https://openapi.example/' }).expect(200);
    assert.equal(stored.updated_by, 'qa-admin');
    assert.deepEqual(view.body, {
        prometheus_url: 'https://metrics.example/proxy',
        console_url: 'https://openapi.example',
        source: { prometheus_url: 'saved', console_url: 'saved' },
        sync_environments: true,
        sync_interval_minutes: 30,
        sync_products: 'acg',
        last_sync_at: null,
        last_sync: {},
    });
    await getConfig().expect(200, view.body);

    const tested = (await probe().expect(200)).body;
    assert.equal(tested.prometheus.ok, true);
    assert.equal(tested.console.ok, true);
    assert.deepEqual(outbound.splice(0).sort(), [
        'https://metrics.example/proxy/api/v1/query?query=vector%281%29',
        'https://openapi.example/api/health',
    ]);

    // 清单与告警：只查本机 Prometheus，不再访问外部监控平台
    await api.get('/api/platform-monitor').set('x-role', 'viewer').set('x-platform-product', 'hci').expect(200);
    await api.get('/api/platform-monitor/alerts').set('x-role', 'viewer').set('x-platform-product', 'hci').expect(200);
    assert.deepEqual(outbound.splice(0).sort(), [
        'https://metrics.example/proxy/api/v1/alerts',
        'https://metrics.example/proxy/api/v1/query?query=vector%281%29',
    ]);

    await update({ prometheus_url: '', console_url: 'https://broken.example' }).expect(200);
    const failed = await probe().expect(200);
    assert.equal(failed.body.prometheus.ok, true);
    assert.equal(failed.body.console.ok, false);
    assert.doesNotMatch(failed.text, /fixture-secret/);

    await update({ prometheus_url: '', console_url: '' }).expect(200);
    const fallback = (await getConfig().expect(200)).body;
    assert.equal(fallback.prometheus_url, 'http://prometheus.example:9090');
    assert.equal(fallback.console_url, 'https://monitor.example');
});
