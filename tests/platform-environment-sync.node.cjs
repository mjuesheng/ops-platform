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
let currentScope, writes = [];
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
const router=require(path.join(source,'Service/dfx_platform/env')).init({},null,{opsDb:{
    getEnvironments:async()=>currentScope==='hci' ?
        [{env_key:'cluster-a',product_version:'7.0.1'},{env_key:'single-4',product_version:'5.9'},{env_key:'single-404'}] : [],
    batchUpdateEnvVersion:async versions=>writes.push([...versions]),
}});
const app=express();
app.use((req,_res,next)=>{currentScope=req.get('x-platform-product');next()});
app.use(router);
test('sync checks role, updates only matched changed local version and reports missing',async()=>{
    await request(app).post('/api/hardware/clusters/sync-all').set('x-platform-product','hci').expect(403);
    const res=await request(app).post('/api/hardware/clusters/sync-all')
        .set('x-platform-product','hci').set('x-fixture-role','operator').expect(200);
    assert.deepEqual(res.body,{success:true,total:3,synced:2,updated:1,missing:['single-404'],failed:0});
    assert.deepEqual(writes,[[['cluster-a','7.0.2']]]);
});
