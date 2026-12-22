'use strict';
// 环境流水线视图：env_version 带别名前缀（如 acg_stability_10.103.243.100）时也要按 IP 关联到已导入环境，
// 否则运行总览会因为所有环境都没有流水线而显示全 0。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const express = require('express');
const hardwareDb = require('../Service/export_service/hardware_db');
const pipelineConfig = require('../Service/dfx_platform/pipeline_config');
const { stripEnvAlias } = require('../Service/dfx_platform/pipeline_product_scope');

async function listen(t, app) {
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); return new Promise(done => server.close(done)); });
    return 'http://127.0.0.1:' + server.address().port;
}

test('env_version 别名前缀剥离后关联到已导入环境', async (t) => {
    assert.equal(stripEnvAlias('acg_stability_10.103.243.100'), '10.103.243.100');
    assert.equal(stripEnvAlias('stability_200.201.11.22'), '200.201.11.22');
    assert.equal(stripEnvAlias('10.84.48.10'), '10.84.48.10');
    assert.equal(stripEnvAlias('acg_version_202'), 'acg_version_202');

    const envIp = '10.103.243.100';
    const opsPool = {
        async query(sql) {
            if (sql.includes('FROM env_info')) return [[{ cluster_ip: envIp }]];
            throw new Error('Unexpected ops query: ' + sql);
        },
    };
    const pool = {
        async query(sql) {
            if (sql.includes('FROM pipeline_config')) {
                return [[{
                    pipeline_name: '稳定性流水线',
                    timed_tasks: null,
                    env_version: 'acg_stability_10.103.243.100 non_ip_alias',
                    catalog: '稳定性',
                    version: '1.0',
                    is_active: 1,
                }]];
            }
            if (sql.includes('FROM pipeline_build')) {
                return [[{ name: '稳定性流水线', status: 'success', start_time: '2026-12-22 10:00:00' }]];
            }
            throw new Error('Unexpected query: ' + sql);
        },
    };
    const originalCluster = hardwareDb.getBatchClusterFullInfo;
    const originalVersion = hardwareDb.getBatchEnvVersion;
    hardwareDb.getBatchClusterFullInfo = async () => new Map([[envIp, { cluster_status: 'idle', purpose: '', remark: '', product: 'ACG', user_info: '', group_info: '' }]]);
    hardwareDb.getBatchEnvVersion = async () => new Map([[envIp, '7.0.1']]);
    t.after(() => {
        hardwareDb.getBatchClusterFullInfo = originalCluster;
        hardwareDb.getBatchEnvVersion = originalVersion;
    });

    pipelineConfig.init(pool);
    pipelineConfig.setOpsPool(opsPool);
    pipelineConfig.setHardwarePool({});
    const app = express();
    app.use(express.json());
    app.use(pipelineConfig.router);
    const base = await listen(t, app);

    const res = await fetch(base + '/api/env-pipelines?limit=200');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.data.length, 1);
    const env = body.data[0];
    assert.equal(env.env_ip, envIp);
    assert.equal(env.pipeline_count, 1);
    assert.equal(env.pipelines[0].name, '稳定性流水线');
    assert.equal(env.pipelines[0].status, 'success');
    assert.equal(env.catalogs[0].name, '稳定性');
});
