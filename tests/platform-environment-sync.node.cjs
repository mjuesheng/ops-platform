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
stub('Service/export_service/hardware_adapter', {
    listEnvs:async()=>[
        {envKey:'cluster-a',version:' 7.0.2 '},{envKey:'single-4',version:'5.9'},{envKey:'cluster-scp',version:'3.0.2'},
        {envKey:'cluster-never-imported',version:'3.9'},
    ]
});
stub('Service/api_server/modules/platform-session', { authorize:(req,res,next)=>
    ['operator','admin'].includes(req.get('x-fixture-role')) ? next() : res.status(403).json({success:false})
});
// 同步路由现在直接读写 env_info（全局校正、不按产品过滤）；用内存表模拟 pool.query 与事务连接。
const envRows = [
    { id: 1, env_key: 'cluster-a', cluster_ip: '192.0.2.10', platform_product_code: 'hci', product_version: '7.0.1' },
    { id: 2, env_key: 'single-4', cluster_ip: null, platform_product_code: 'hci', product_version: '5.9' },
    { id: 3, env_key: 'single-404', cluster_ip: null, platform_product_code: 'hci', product_version: '' },
];
const envUpdates = [];
const conn = {
    async beginTransaction() {}, async commit() {}, async rollback() {}, release() {},
    async query(sql, params = []) {
        if (/^\s*UPDATE env_info SET/.test(sql)) {
            envUpdates.push({ sql, params });
            return [{ affectedRows: 1 }];
        }
        throw new Error(sql);
    },
};
const pool = {
    async query(sql, params = []) {
        if (/^\s*SELECT id, env_key/.test(sql)) return [envRows.map(r => ({ ...r }))];
        if (/^\s*UPDATE env_info SET/.test(sql)) {
            envUpdates.push({ sql, params });
            return [{ affectedRows: 1 }];
        }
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
});
