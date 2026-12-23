'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const source = path.resolve(__dirname, '..');
function stub(rel, exports) {
    const file=require.resolve(path.join(source,rel));
    require.cache[file]={ id:file,filename:file, loaded:true,exports };
}
stub('Service/utils/logger', { createLogger:()=>({ warn(){}, error(){}, info(){} }) });
for (const file of ['tp_proxy','issue_product_scope','credential_store']) stub('Service/dfx_platform/'+file, { init(){} });
for (const file of ['hardware_db','platform_db','log_processor','inspection_service']) stub('Service/export_service/'+file, {});
let inventory = [
    {envKey:'cluster-a',version:' 7.0.2 '},{envKey:'single-4',version:'5.9'},{envKey:'cluster-scp',version:'3.0.2'},
    {envKey:'cluster-never-imported',version:'3.9'},
];
stub('Service/export_service/hardware_adapter', { listEnvs:async()=>inventory });
stub('Service/api_server/modules/platform-session', { authorize:(req,res,next)=>
    ['operator','admin'].includes(req.get('x-fixture-role')) ? next() : res.status(403).json({success:false})
});

// 同步路由直接读写 env_info（全局校正、不按产品过滤）；用内存表模拟 pool.query 与事务连接。
let envRows = [];
let envUpdates = [];
let connUpdates = [];
let failMigrationUpdate = false;
let rollbackCount = 0;
const MIGRATION_TABLES = ['inspection_result','env_collect_log','mysql_proc_check_result','resource_leak_result','testclaw_results_new'];
function resetRows(rows) {
    envRows = rows;
    envUpdates = [];
    connUpdates = [];
    failMigrationUpdate = false;
    rollbackCount = 0;
}
function updateEnvRow(sql, params = []) {
    envUpdates.push({ sql, params });
    return [{ affectedRows: 1 }];
}
const conn = {
    async beginTransaction() {},
    async commit() {},
    async rollback() { rollbackCount++; },
    release() {},
    async query(sql, params = []) {
        if (/^\s*UPDATE env_info SET/.test(sql)) return updateEnvRow(sql, params);
        if (/^\s*UPDATE \S+ SET platform_product_code = \?/.test(sql)) {
            if (failMigrationUpdate) throw new Error('migration write failed');
            connUpdates.push({ sql, params });
            return [{ affectedRows: 2 }];
        }
        throw new Error(sql);
    },
};
const pool = {
    async query(sql, params = []) {
        if (/^\s*SELECT id, env_key/.test(sql)) return [envRows.map(r => ({ ...r }))];
        if (/^\s*UPDATE env_info SET/.test(sql)) return updateEnvRow(sql, params);
        throw new Error(sql);
    },
    async getConnection() { return conn; },
};
const router=require(path.join(source,'Service/dfx_platform/env')).init(pool,null,{opsDb:{
    getEnvironments:async()=>envRows,
}});
const app=express();
app.use(router);

test('sync checks role, updates only matched changed local version and reports missing',async()=>{
    resetRows([
        { id: 1, env_key: 'cluster-a', cluster_ip: '192.0.2.10', platform_product_code: 'hci', product_version: '7.0.1' },
        { id: 2, env_key: 'single-4', cluster_ip: null, platform_product_code: 'hci', product_version: '5.9' },
        { id: 3, env_key: 'single-404', cluster_ip: null, platform_product_code: 'hci', product_version: '' },
    ]);
    await request(app).post('/api/hardware/clusters/sync-all').set('x-platform-product','hci').expect(403);
    const res=await request(app).post('/api/hardware/clusters/sync-all')
        .set('x-platform-product','hci').set('x-fixture-role','operator').expect(200);
    assert.deepEqual(res.body,{
        success:true,total:3,synced:2,updated:1,
        product_updated:0,history_updated:0,reclassified:[],
        missing:['single-404'],failed:0,
    });
    assert.equal(envUpdates.length,1);
    assert.match(envUpdates[0].sql,/UPDATE env_info SET product_version = \?, update_time = NOW\(\) WHERE id = \?/);
    assert.deepEqual(envUpdates[0].params,['7.0.2',1]);
    assert.equal(connUpdates.length,0);
});

test('sync corrects product ownership and migrates history tables, reporting reclassified items',async()=>{
    inventory = [{ envKey: 'cluster-a', version: '7.0.2', sourceProduct: 'HCI' }];
    resetRows([
        { id: 11, env_key: 'cluster-a', cluster_ip: '192.0.2.10', platform_product_code: 'acg', product_version: '7.0.2' },
    ]);
    const res = await request(app).post('/api/hardware/clusters/sync-all')
        .set('x-platform-product', 'hci').set('x-fixture-role', 'operator').expect(200);
    assert.deepEqual(res.body, {
        success: true, total: 1, synced: 1, updated: 0,
        product_updated: 1, history_updated: 10, // 5 张历史表 × affectedRows 2
        reclassified: [{ env_key: 'cluster-a', from: 'acg', to: 'hci', history_updated: 10 }],
        missing: [], failed: 0,
    });
    // 版本未变，只改产品归属（不写 product_version）
    assert.equal(envUpdates.length, 1);
    assert.match(envUpdates[0].sql, /UPDATE env_info SET platform_product_code = \?, update_time = NOW\(\) WHERE id = \?/);
    assert.deepEqual(envUpdates[0].params, ['hci', 11]);
    assert.equal(connUpdates.length, MIGRATION_TABLES.length);
    for (const [index, table] of MIGRATION_TABLES.entries()) {
        assert.match(connUpdates[index].sql, new RegExp(`UPDATE ${table} SET platform_product_code = \\? WHERE \\w+ = \\? AND platform_product_code = \\?`));
        assert.deepEqual(connUpdates[index].params, ['hci', '192.0.2.10', 'acg']);
    }
    // HCI 与 SCP 已合并：旧的 scp 行与 HCI 属于同一产品，不再触发归属校正
    resetRows([
        { id: 12, env_key: 'cluster-a', cluster_ip: '192.0.2.11', platform_product_code: 'scp', product_version: '7.0.2' },
    ]);
    const merged = await request(app).post('/api/hardware/clusters/sync-all')
        .set('x-platform-product', 'hci').set('x-fixture-role', 'operator').expect(200);
    assert.deepEqual(merged.body.reclassified, []);
    assert.equal(merged.body.product_updated, 0);
    assert.equal(envUpdates.length, 0);
});

test('sync counts failed rows when a product/history update throws and rolls back',async()=>{
    inventory = [{ envKey: 'cluster-a', version: '7.0.2', sourceProduct: 'HCI' }];
    resetRows([
        { id: 21, env_key: 'cluster-a', cluster_ip: '192.0.2.21', platform_product_code: 'acg', product_version: '7.0.1' },
    ]);
    failMigrationUpdate = true;
    const res = await request(app).post('/api/hardware/clusters/sync-all')
        .set('x-platform-product', 'hci').set('x-fixture-role', 'operator').expect(200);
    assert.deepEqual(res.body, {
        success: true, total: 1, synced: 0, updated: 0,
        product_updated: 0, history_updated: 0, reclassified: [],
        missing: [], failed: 1,
    });
    assert.equal(envUpdates.length, 1);
    assert.equal(connUpdates.length, 0);
    assert.equal(rollbackCount, 1);
});
