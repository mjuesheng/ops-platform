'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const scope = require('../Service/dfx_platform/inspection_product_scope');
const { permittedExpression } = require('../Service/api_server/modules/product_monitor_nodes');

function fixture() {
    const db = new DatabaseSync(':memory:');
    db.exec(`
        CREATE TABLE env_info(id INTEGER, env_key TEXT, cluster_ip TEXT, platform_product_code TEXT);
        CREATE TABLE inspection_result(id INTEGER, env_ip TEXT, platform_product_code TEXT);
        CREATE TABLE inspection_log(id INTEGER, inspection_id INTEGER);
        CREATE TABLE testclaw_results_new(id INTEGER, result_id TEXT, platform_product_code TEXT);
        CREATE TABLE testclaw_anomalies(id INTEGER, result_id TEXT);
        CREATE TABLE env_collect_log(id INTEGER, task_id TEXT, platform_product_code TEXT);
        INSERT INTO env_info VALUES (1,'cluster-A','A','hci'),(2,'cluster-B','B','scp');
        INSERT INTO inspection_result VALUES (1,'A','hci'),(2,'B','scp'),(3,'B',NULL),(4,'B','hci');
        INSERT INTO inspection_log VALUES(11,1),(12,2),(13,3),(14,4);
        INSERT INTO testclaw_results_new VALUES(1,'taskA','hci'),(2,'taskB','scp');
        INSERT INTO testclaw_anomalies VALUES(30,'taskA'),(31,'taskB');
        INSERT INTO env_collect_log VALUES(1,'collectA','hci'),(2,'collectB','scp');
    `);
    const pool = {
        async query(query, args) {
            const params = [];
            const sql = query.replace(/\?/g, () => {
                const arg = args.shift();
                if (Array.isArray(arg)) {
                    params.push(...arg);
                    return arg.map(() => '?').join(',');
                }
                params.push(arg);
                return '?';
            });
            return [db.prepare(sql).all(...params)];
        }
    };
    const guard = scope.middleware(pool);
    async function request(product, path, method = 'GET', body = {}, operation = () => 'allowed') {
        return guard({path, method, body, productCode: product, query: {}},
            {status(value) { return {json: () => value}; }}, async err => {
                if (err) throw err;
                await new Promise(resolve => setImmediate(resolve));
                return operation();
            });
    }
    return {db, request};
}

test('parallel product requests isolate count, pagination and historical detail even after an IP changes owner', async () => {
    const {db, request} = fixture();
    const fetch = product => request(product, '/api/ops/inspections', 'GET', {}, () => {
        const source = scope.rows('inspection_result', 'ir');
        return [db.prepare('SELECT COUNT(*) n FROM '+source).get().n,
            ...db.prepare('SELECT ir.id FROM '+source+' ORDER BY ir.id DESC LIMIT 1 OFFSET 1').all().map(v => v.id)];
    });
    assert.deepEqual(await Promise.all([fetch('hci'), fetch('scp'), fetch(null)]), [[2,1],[1],[4,3]]);
    assert.equal(await request('hci', '/api/ops/inspections/4'), 'allowed');
    assert.equal(await request('scp', '/api/ops/inspections/4'), 404);
    assert.equal(await request('hci', '/api/ops/logs/13'), 404);
    assert.equal(await request(null, '/api/ops/logs/13'), 'allowed');
    db.close();
});

test('direct links, nested anomalies, destination environments and mixed bulk writes use one scope', async () => {
    const {db, request} = fixture();
    assert.equal(await request('hci','/api/testclaw/results/1/anomalies/31/position'),404);
    assert.equal(await request('hci','/api/testclaw/results/taskA/reviews'),'allowed');
    assert.equal(await request('scp','/api/testclaw/tasks/taskA/status','PATCH'),404);
    assert.equal(await request('hci','/api/collect/status/collectB'),404);
    assert.equal(await request('hci','/api/testclaw/env-crons','PATCH',{updates:[{env_key:'cluster-A'},{env_key:'cluster-B'}]}),404);
    assert.equal(await request('scp','/api/ops/inspection','POST',{env_ip:'B'}),'allowed');
    assert.equal(await request('scp','/api/ops/inspection','POST',{env_ip:'A'}),404);
    assert.equal(await request('hci','/api/ops/inspections/%32/confirm','POST'),404);
    assert.equal(await request('hci','/api/ops/inspections/filter-options'),'allowed');
    db.close();
});

test('the detail-page query only runs against a recorded node and its exporter port', () => {
    const env = {monitor_nodes:{nodes:{'192.0.2.4':{}}},monitor_port:9254};
    const expr = 'node_load1{instance="192.0.2.4:9254"}';
    assert.equal(permittedExpression(env,expr),expr);
    assert.equal(permittedExpression(env,'up','192.0.2.4'),'up{instance="192.0.2.4:9254"}');
    for (const other of [expr.replace('.4:', '.5:'), expr.replace(':9254',':9100'), expr+' or up', 'up']) {
        assert.equal(permittedExpression(env,other),null);
    }
});

