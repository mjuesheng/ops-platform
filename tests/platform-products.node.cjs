'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const request=require('supertest');
const session=require('../Service/api_server/modules/platform-session');
const products=require('../Service/api_server/modules/platform-products');
test('产品目录、会话验证、并发归属更新和硬件旧编码',async()=>{
    const envs=[{id:1,env_key:'first',platform_product_code:null},{id:2,env_key:'missing',platform_product_code:null}];
    const sessions=new Map();
    const pool={async query(sql,params=[]) {
        if (sql.includes('DELETE FROM platform_module_session WHERE expires_at')) return [{}];
        if (sql.includes('INSERT INTO platform_module_session')) { sessions.set(params[0],params[1]); return [{}]; }
        if (sql.includes('SELECT subject FROM')) return [sessions.has(params[0])?[{subject:sessions.get(params[0])}]:[]];
        if (sql.includes('DELETE FROM platform_module_session WHERE token_hash')) {sessions.delete(params[0]);return [{}];}
        if (sql.startsWith('SELECT id,env_key')) return [envs.filter(e=>!sql.includes('IS NULL') || !e.platform_product_code)];
        if (sql.startsWith('UPDATE env_info')) {
            const row=envs.find(e=>e.id===params[1]);
            const valid=row && (sql.includes('<=>')? row.platform_product_code===params[2] : row.env_key===params[2] && !row.platform_product_code);
            if(valid)row.platform_product_code=params[0];
            return [{affectedRows:valid?1:0}];
        }
        throw Error(sql);
    }};
    session.init(pool);
    const app=express(); app.use(express.json()); app.use(products.scope);
    app.get('/begin',(req,res)=>res.json({state:session.begin(req,res)}));
    app.post('/finish',async(req,res)=>{await session.issue(req,res,req.body.state,req.body.user);res.end();});
    app.post('/exit',async(req,res)=>{await session.revoke(req,res);res.end();});
    app.use('/products',products.router(pool,{getBatchByKeys:async()=>new Map([['first',{sourceProduct:'SKE_BUSINESS'}],['missing',{product:'hci',sourceProduct:null}]])}));
    const oldAdmin=process.env.OPS_PLATFORM_ADMIN_IDS;
    process.env.OPS_PLATFORM_ADMIN_IDS='qa-admin';
    try {
        const client=request.agent(app);
        const all=await client.get('/products').expect(200);
        assert.deepEqual(all.body.items.map(p=>p.code),['hci','scp','acg']);
        await client.get('/products?platform_product=scp').set('X-Platform-Product','hci').expect(400);
        await client.get('/products?platform_product=unknown').expect(400);
        await client.get('/products/assignments').expect(401);
        await client.get('/begin');
        await client.post('/finish').send({state:'a'.repeat(64),user:'qa-admin'});
        await client.get('/products/session').expect(401);
        const login=async(who)=>{const start=await client.get('/begin');await client.post('/finish').send({state:start.body.state,user:who});};
        await login('qa-viewer');
        await client.get('/products/assignments').expect(403);
        await login('qa-admin');
        const synced=await client.post('/products/sync').send({}).expect(200);
        assert.deepEqual(synced.body,{assigned:1,remaining:1});
        assert.equal(envs[0].platform_product_code,'scp');
        await client.put('/products/assignments/1').send({previous:null,code:'acg'}).expect(409);
        await client.put('/products/assignments/1').send({previous:'scp',code:'acg'}).expect(200);
        await client.post('/exit');
        await client.get('/products/session').expect(401);
    } finally {if(oldAdmin===undefined)delete process.env.OPS_PLATFORM_ADMIN_IDS;else process.env.OPS_PLATFORM_ADMIN_IDS=oldAdmin;}
});