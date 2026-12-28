'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const scope = require('../Service/dfx_platform/ai-product-scope');
const guards = require('../Service/dfx_platform/knowledge-product-scope');

// The isolated test process must never initialize production logging or device adapters.
const logger = require.resolve('../Service/utils/logger');
const quiet = {info() {}, error() {}, warn() {}, debug() {}};
require.cache[logger] = {id:logger, filename:logger, loaded:true, exports:{createLogger:() => quiet}};

function offlineModule(t, relative, exports) {
    const id = require.resolve(relative);
    const previous = require.cache[id];
    require.cache[id] = {id,filename:id,loaded:true,exports};
    t.after(() => { if (previous) require.cache[id]=previous; else delete require.cache[id]; });
    return exports;
}

test('explicit and historical session ownership excludes ambiguity and follows child sessions', async () => {
    const db = {query:async (sql, args) => {
        assert.match(sql, /codex_daemon_id=\?/);
        assert.deepEqual(args, ['e', 'device:d', 'e', 'd']);
        return [[['a','hci'],['b','scp'],['mixed','hci'],['mixed','scp'],['old',null]]
            .map(([session_id,product_code]) => ({session_id,product_code}))];
    }};
    const evidence = await scope.sessionEvidence(db, 'e','device:d','d');
    const rows = [{id:'child',parentID:'a'}, {id:'a'}, {id:'b'}, {id:'mixed'}, {id:'old'},
        {id:'grand',parent_id:'child'}, {id:'cycle1',parentID:'cycle2'}, {id:'cycle2',parentID:'cycle1'}];
    assert.deepEqual(scope.visibleSessions(rows,evidence,'hci').map(it => it.id),['child','a','grand']);
    assert.deepEqual(scope.visibleSessions(rows,evidence,'scp').map(it => it.id),['b']);
});

test('product session records are idempotent and cannot be reassigned', async () => {
    let owner;
    const db = {query:async (sql, args) => {
        assert.deepEqual(args.slice(0,3),['e','device:1','s']);
        if (sql.startsWith('INSERT')) owner ||= args[3];
        return [[{product_code:owner}]];
    }};
    await scope.recordSession(null,null,null,null,null);
    for (let i=0;i<2;i++) await scope.recordSession(db,'e','device:1','s','hci');
    await assert.rejects(scope.recordSession(db,'e','device:1','s','scp'), /归属冲突/);
    await assert.rejects(scope.recordSession(db,'e','device:1',null,'hci'), /会话编号/);
});

test('old assistant conversation keys separate product and actor; unscoped calls retain prior key', () => {
    assert.equal(scope.scopedUser('e',null),'e');
    assert.equal(new Set([['a','hci'],['b','hci'],['a','scp']].map(([u,p]) => scope.scopedUser(u,p))).size,3);
    assert.equal(scope.scopedUser('a','hci'),scope.scopedUser('a','hci'));
    assert.notEqual(scope.assistantBackend(true,'device-a'),scope.assistantBackend(true,'device-b'));
    assert.equal(scope.assistantBackend(false),scope.assistantBackend(false,'ignored'));
});

test('SSE isolates events across split UTF-8, split CRLF, ambiguous and malformed frames', () => {
    const out = [];
    const write = scope.scopedStream('a',part => out.push(part));
    const frame = (key, properties) => 'data: ' + JSON.stringify({type:key,properties}) + '\r\n\r\n';
    const accepted = frame('message.part.updated',{part:{sessionID:'a',text:'中'}});
    const body = Buffer.from(accepted + frame('session.created',{info:{id:'b'}})
        + frame('message.updated',{sessionID:'a',info:{sessionID:'b'}})
        + frame('unknown',{}) + 'data: invalid\n\n: ping\n\n');
    for (const byte of body) write(Buffer.from([byte]));
    assert.deepEqual(out,[accepted.trimEnd()+'\n\n',': keepalive\n\n']);
});

test('experience actions, drafts and direct source anomaly URLs require matching SQL evidence', async () => {
    const app = express();
    const seen = [];
    const db = {query:async (sql,args) => { seen.push(sql); return [args[0]==='own' && (Array.isArray(args[1]) ? args[1].includes('hci_sec') : args[1]==='hci') ? [{id:1}] : []]; }};
    app.use((req,res,next) => {req.productCode = req.get('x-platform-product'); next();});
    guards.guardExperience(app,() => db);
    guards.guardProductDrafts(app,() => db);
    app.use((req,res) => res.sendStatus(200));
    for (const link of ['anomalies/{id}/feedback-events','anomalies/{id}/experience-drafts',
        'experience-drafts/{id}/publish','actions/{id}/retry','product-knowledge/drafts/{id}/review']) {
        const url = '/api/testclaw/' + link;
        await request(app).post(url.replace('{id}','own')).set('x-platform-product','hci').expect(200);
        await request(app).post(url.replace('{id}','own')).set('x-platform-product','scp').expect(404);
        await request(app).get(url.replace('{id}','unknown')).expect(200);
    }
    assert.equal(seen.length,10);
    assert.ok(seen.every(sql => sql.includes('product_id') || sql.includes('platform_product_code')));
});

test('published card summary and model list/detail scope to actual product metadata', () => {
    const { _selectedRelease } = require('../Service/dfx_platform/product_library');
    const data = {cards:[{product_id:'HCI'},{product_id:'hci_sec'},{product_id:'ske_business'},{}],card_count:4,excluded_card_count:6};
    assert.equal(_selectedRelease(data,null),data);
    // HCI&SCP 合并：HCI、HCI_SEC 归 HCI&SCP；SKE_BUSINESS 归独立产品 SKE
    assert.deepEqual(_selectedRelease(data,'hci'),{cards:[{product_id:'HCI'},{product_id:'hci_sec'}],card_count:2,excluded_card_count:null});
    assert.deepEqual(_selectedRelease(data,'scp'),_selectedRelease(data,'hci'));
    assert.deepEqual(_selectedRelease(data,'ske'),{cards:[{product_id:'ske_business'}],card_count:1,excluded_card_count:null});
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'catalog-product-'));
    const modelLib = require.resolve('../Service/dfx_platform/model_library');
    const previous = process.env.MODEL_LIBRARY_DIR;
    try {
        process.env.MODEL_LIBRARY_DIR = dir;
        fs.writeFileSync(path.join(dir,'_generated.json'),JSON.stringify([{name:'ops',typed_ops:[
            {name:'both',products:['hci','ske']},{name:'hci',products:['hci']},{name:'old'}]}]));
        delete require.cache[modelLib];
        const lib = require(modelLib);
        assert.equal(lib.buildCatalog().summary.specs,3);
        assert.equal(lib.buildCatalog('scp').summary.specs,2);
        assert.equal(lib.buildCatalog('ske').summary.specs,1);
        assert.equal(lib.buildCatalog('hosted_cloud').summary.specs,0);
        assert.equal(lib.buildCatalog('acg').summary.models,0);
        assert.equal(lib.getSpec('ops/both','scp').name,'both');
        assert.equal(lib.getSpec('ops/both','ske').name,'both');
        assert.equal(lib.getSpec('ops/hci','scp').name,'hci');
        assert.throws(() => lib.getSpec('ops/hci','acg'),error => error.status === 404);
    } finally {
        if (previous === undefined) delete process.env.MODEL_LIBRARY_DIR;
        else process.env.MODEL_LIBRARY_DIR = previous;
        delete require.cache[modelLib];
        fs.unlinkSync(path.join(dir,'_generated.json'));
        fs.rmdirSync(dir);
    }
});

test('legacy experience execution denies foreign environments and logs before reading credentials', async () => {
    const experience = require('../Service/dfx_platform/experience');
    const db = {query:async (sql,args) => {
        if (sql.includes('FROM env_info')) return [args[0]==='env-a' ? [{cluster_ip:'env-a',collect_ips:''}] : []];
        assert.match(sql,/inspection_result/);
        assert.deepEqual(args,[12,'env-a','hci',14]);
        return [[]];
    }};
    experience.init(db);
    const app = express();
    app.use(express.json(),(req,res,next) => {req.productCode = 'hci';next();},experience.router);
    await request(app).post('/api/experience/execute').send({env_ip:'foreign'}).expect(404);
    await request(app).post('/api/experience/execute').send({env_ip:'env-a',inspection_id:12,log_id:14}).expect(404);
});

test('old AI chat routes keep product continuations and task IDs apart using offline adapters', async t => {
    const openclaw = offlineModule(t,'../Service/export_service/openclaw', {init() {},chat() {}});
    const csc = offlineModule(t,'../Service/export_service/csc', {chat() {}});
    offlineModule(t,'../Service/export_service/local_csc', {});
    offlineModule(t,'../Service/dfx_platform/shenma', {});
    const cfg = require('../config');
    const upstreamUsers = [];
    t.mock.method(cfg, 'loadAiConfig', () => ({agents:{}}));
    t.mock.method(openclaw, 'init', () => {});
    t.mock.method(openclaw, 'chat', async ({user}) => {upstreamUsers.push(user); return {content:'ok'};});
    const remote = t.mock.method(csc, 'chat', async ({sessionId}) => ({success:true,sessionId:sessionId || 'test-cid',content:'ok'}));
    const db = {query:async(sql, args) => {
        if (sql.startsWith('INSERT')) {assert.equal(args[3],'hci'); return [{}];}
        if (sql.startsWith('SELECT product_code')) return [[{product_code:'hci'}]];
        if (sql.startsWith('SELECT session_id')) return [[{session_id:'test-cid',product_code:'hci'}]];
        assert.match(sql,/testclaw_results_new/);
        return [[]];
    }};
    const ai = require('../Service/dfx_platform/ai');
    const app = express();
    ai.init(db);
    app.use(express.json(),(req,res,next) => {req.productCode=req.get('x-platform-product');next();},ai.router);
    const send = (body,p) => {
        const req = request(app).post('/api/ai/chat').send({message:'test',...body});
        return p ? req.set('x-platform-product',p) : req;
    };
    const body = {backend:'csc',cloud_ip:'mock',cloud_password:'mock',plugin_path:'mock'};
    await send(body,'hci').expect(200);
    await send({...body,session_id:'test-cid'},'scp').expect(404);
    await send({...body,session_id:'test-cid',task_id:'foreign'},'hci').expect(404);
    await send({...body,session_id:'test-cid'},'hci').expect(200);
    assert.equal(remote.mock.callCount(),2);
    for (const p of ['hci','scp',null]) await send({base_url:'mock',hook_token:'mock'},p).expect(200);
    assert.equal(new Set(upstreamUsers).size,3);
});

test('device list, direct message, batch deletion, event stream and create use the same product', async t => {
    const base = '../Service/dfx_platform/';
    const cfg = require('../config');
    const history = new Map([['a','hci'],['b','scp']]);
    const rows = [{id:'a'},{id:'b'},{id:'child',parentID:'a'},{id:'unknown'}];
    const paths = [];
    offlineModule(t,'../Service/api_server/modules/auth',{getCurrentUser:() => ({userid:'actor'})});
    t.mock.method(cfg,'loadShenmaConfig',() => ({device_proxy_prefix:'/device'}));
    offlineModule(t,base+'codex_recovery',{init() {},withCodexRecovery:(_id,fn) => fn()});
    offlineModule(t,base+'permission_auto_approve',{touchDevice() {},noteRequest() {},registerOwnedSession() {}});
    offlineModule(t,base+'workspace_agent',{
        getBuiltinTemplate:async () => ({id:7}),
        getMyRuntime:async () => ({workspace_id:'work',daemon_id:'d',init_status:'ok',workspace_path:'/work'})
    });
    offlineModule(t,base+'shenma',{
        getValidToken:async () => ({token:'fake'}),
        shenmaRequest:async (url, options) => {
            paths.push([options.method || 'GET',url]);
            if (url.endsWith('/messages')) return {status:200,json:[{text:'own'}]};
            if (options.method === 'POST') {rows.push({id:'new'}); return {status:201,json:{id:'new'}};}
            return {status:200,json:{sessions:rows}};
        }
    });
    const id = require.resolve(base+'ai_session');
    const previous = require.cache[id]; delete require.cache[id];
    t.after(() => {if (previous) require.cache[id]=previous; else delete require.cache[id];});
    const db = {query:async (sql,args) => {
        if (sql.startsWith('SELECT session_id')) return [[...history].map(([session_id,product_code])=>({session_id,product_code}))];
        if (sql.startsWith('INSERT INTO ops_ai_session_product')) {history.set(args[2],args[3]);return [{}];}
        if (sql.startsWith('SELECT product_code')) return [[{product_code:history.get(args[2])}]];
        return [[]];
    }};
    const app = express();
    app.use(express.json(),(req,res,next) => {req.productCode=req.get('x-platform-product');next();},require(id).init(db));
    const api='/api/ai/sessions';
    const list=await request(app).get(api).set('x-platform-product','hci').expect(200);
    assert.deepEqual(list.body.conversations.map(row=>row.id),['a','child']);
    await request(app).get(api+'/child/messages').set('x-platform-product','hci').expect(200);
    await request(app).get(api+'/b/messages').set('x-platform-product','hci').expect(404);
    await request(app).get(api+'/events').set('x-platform-product','hci').expect(404);
    await request(app).post(api+'/batch-delete').set('x-platform-product','hci').send({cids:['a','b']}).expect(404);
    assert.ok(!paths.some(([method,url])=>method==='DELETE' || url.includes('/b/messages')));
    await request(app).post(api).set('x-platform-product','hci').send({parentID:'b'}).expect(404);
    await request(app).post(api).set('x-platform-product','hci').send({}).expect(200);
    assert.equal(history.get('new'),'hci');
    const all=await request(app).get(api).expect(200);
    assert.ok(all.body.sessions.some(row=>row.id==='unknown'));
});
