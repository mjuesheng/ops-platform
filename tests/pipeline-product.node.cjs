'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { source, ownsEnvironments } = require('../Service/dfx_platform/pipeline_product_scope');
const { createPipelineProductGuard } = require('../Service/dfx_platform/pipeline_product_guard');
const { reposFor, requireRepo, publicRepos, labelsFor, issueQueries } = require('../Service/dfx_platform/issue_product_scope');

function fixture() {
    const db = new DatabaseSync(':memory:');
    db.function('FIND_IN_SET', (needle, list) => String(list || '').split(',').indexOf(needle) + 1);
    db.exec(`
        CREATE TABLE pipeline_info(id INTEGER, pipeline_id TEXT, product TEXT, name TEXT);
        INSERT INTO pipeline_info VALUES(1,'alpha','HCI','same'), (2,'beta','SCP','other'),(3,'gamma','HCI_SEC','gamma'),(4,'ske-p','SKE_BUSINESS','ske'),(5,'acg-p','ACG','acg');
        CREATE TABLE case_failure(id INTEGER, pipeline_id TEXT);
        INSERT INTO case_failure VALUES(11,'alpha'),(12,'beta'),(13,'unknown'),(14,'gamma'),(15,'ske-p'),(16,'acg-p');
        CREATE TABLE pipeline_config(id INTEGER, pipeline_id TEXT, pipeline_name TEXT);
        INSERT INTO pipeline_config VALUES(1,'beta','other'),(2,'alpha','same'),(3,'gamma','gamma'),(4,'acg-p','acg');
        CREATE TABLE tp_plan_pipeline_link(id INTEGER, pipeline_id INTEGER, pipeline_name TEXT, tp_project_id TEXT);
        INSERT INTO tp_plan_pipeline_link VALUES(7,1,'same','301'),(8,1,'other',''),(9,1,'',''),(10,3,'gamma','301');
        CREATE TABLE test_scene(id INTEGER, platform_product_code TEXT, env_ips TEXT);
        INSERT INTO test_scene VALUES(1,NULL,''),(2,NULL,''),(3,'hci',''),(4,NULL,''),(5,NULL,'192.0.2.2'),(6,'acg','');
        CREATE TABLE test_scene_pipeline(scene_id INTEGER, pipeline_id TEXT);
        INSERT INTO test_scene_pipeline VALUES(1,'alpha'),(1,'beta'),(2,'alpha');
        CREATE TABLE env_info(id INTEGER, cluster_ip TEXT, env_key TEXT, platform_product_code TEXT);
        INSERT INTO env_info VALUES(1,'192.0.2.1','cluster-a','hci'),(2,'192.0.2.2','cluster-b','hci'),(3,'192.0.2.4','cluster-d','acg');
    `);
    const pool = { async query(sql, params) {
        let index = 0;
        sql = sql.replace(/\?/g, () => {
            const value = params[index++];
            return Array.isArray(value) ? value.map(() => '?').join(',') : '?';
        });
        return [db.prepare(sql.replaceAll('utf8mb4_unicode_ci', 'NOCASE')).all(...params.flat())];
    }};
    return { db, pool };
}

test('流水线、历史场景以及有歧义的旧 Plan 绑定随产品查询（HCI&SCP 合并）', () => {
    const { db } = fixture();
    const list = (product, table) => db.prepare('SELECT id FROM ' + source(product,table).replaceAll('utf8mb4_unicode_ci','NOCASE') + ' ORDER BY id').all().map(r => r.id);
    try {
        assert.deepEqual(list('hci','case_failure'),[11,12,14]);
        // HCI 与 SCP 已合并：历史编码 scp 归一为 hci，查询口径一致
        assert.deepEqual(list('scp','case_failure'),[11,12,14]);
        assert.deepEqual(list('acg','case_failure'),[16]);
        // SKE 独立成产品：旧 SKE_BUSINESS 归属 ske
        assert.deepEqual(list('ske','case_failure'),[15]);
        assert.deepEqual(list(null,'case_failure'),[11,12,13,14,15,16]);
        assert.deepEqual(list('hci','test_scene'),[1,2,3,5]);
        assert.deepEqual(list('scp','test_scene'),[1,2,3,5]);
        assert.deepEqual(list('acg','test_scene'),[6]);
        assert.deepEqual(list(null,'test_scene'),[1,2,3,4,5,6]);
        assert.deepEqual(list('hci','tp_plan_pipeline_link'),[7,8,10]);
        assert.deepEqual(list(null,'tp_plan_pipeline_link'),[7,8,9,10]);
        db.exec("INSERT INTO pipeline_info VALUES(9,'alpha','ACG','duplicate')");
        assert.deepEqual(list('hci','case_failure'),[12,14]);
        assert.deepEqual(list('ske','case_failure'),[15]);
        assert.throws(() => source("a' OR 1=1", 'pipeline_info'));
    } finally { db.close(); }
});

test('跨产品批量目标、定时任务以及失效选择在原执行器调用前被拒绝', async () => {
    const { db, pool } = fixture();
    const guard = createPipelineProductGuard(pool);
    async function run(method,path,body,productCode='hci') {
        return new Promise((resolve,reject) => guard.handle(
            { method, url:path, body, productCode, query:{} },
            { status(code) { this.code=code; return this; }, json() { resolve(this.code); } },
            err => err ? reject(err) : resolve(200)
        ));
    }
    try {
        // HCI&SCP 合并后，旧 SCP 流水线与环境归属同一产品
        assert.equal(await run('POST','/api/batch-ops/execute',{env_ips:['192.0.2.1','192.0.2.2']}),200);
        assert.equal(await run('POST','/api/batch-ops/execute',{env_ips:['192.0.2.1','192.0.2.4']}),409);
        assert.equal(await run('POST','/api/batch-ops/upload',{env_ips:['192.0.2.1']}),200);
        assert.equal(await run('POST','/api/batch-ops/vm-clean',{env_ips:['192.0.2.2']},null),200);
        assert.equal(await run('DELETE','/api/pipelines/5',{}),409);
        assert.equal(await run('DELETE','/api/pipelines/2',{}),200);
        assert.equal(await run('PUT','/api/failures/new',{pipeline_id:'alpha'}),200);
        assert.equal(await run('PUT','/api/failures/new',{pipeline_id:'acg-p'}),409);
        assert.equal(await run('POST','/api/failures/batch-mark',{case_ids:[11,12]}),200);
        assert.equal(await run('POST','/api/failures/batch-mark',{case_ids:[11,16]}),409);
        assert.equal(await run('POST','/api/pipelines/batch-edit',{pipeline_ids:[1],action:'update_timed_tasks',
            timed_tasks:[{variables:[{name:'ENV_VERSION',value:'192.0.2.2'}]}]}),200);
        assert.equal(await run('POST','/api/pipelines/batch-edit',{pipeline_ids:[1],action:'update_timed_tasks',
            timed_tasks:[{variables:[{name:'ENV_VERSION',value:'192.0.2.4'}]}]}),409);
        // HCI 与 SCP 已合并为同一产品：alpha(HCI) 与 beta(SCP) 可以同批同步；
        // 跨产品应使用独立的 acg-p。
        assert.equal(await run('POST','/api/pipelines/sync-builds-batch',{pipeline_ids:['alpha','beta']}),200);
        assert.equal(await run('GET','/api/pipelines/beta/spec-results',{}),200);
        assert.equal(await run('POST','/api/pipelines/sync-builds-batch',{pipeline_ids:['alpha','acg-p']}),409);
        assert.equal(await run('GET','/api/pipelines/acg-p/spec-results',{}),409);
        assert.equal(await run('POST','/api/pipelines/sync-builds-batch',{pipeline_ids:Array.from({length:51},(_,i)=>`p-${i}`)}),409);
        assert.equal(await run('PUT','/api/test-scenes/1',{}),200);
        assert.equal(await run('PUT','/api/test-scenes/6',{}),409);
        assert.equal(await run('PUT','/api/test-scenes/2',{}),200);
        assert.equal(await ownsEnvironments(pool,'hci','cluster-a stability_192.0.2.1'),true);
        assert.equal(await ownsEnvironments(pool,'hci','192.0.2.4'),false);
        assert.equal(await ownsEnvironments(pool,'scp','192.0.2.2'),true);
    } finally { db.close(); }
});

test('共享仓库按历史来源、产品标签筛选和提单，专属仓库与域名精确匹配', async () => {
    const cfg = { gitlab:{base_url:'https://git.test'}, issue_repos:[
        {project:'https://git.test/shared',product_label_prefix:'product::',token:'hidden'},
        {project:'https://git.test/scp',products:['scp']},
        {project:'https://git.test/other'}
    ]};
    assert.equal(reposFor(cfg,null).length,3);
    // 未标注产品范围的历史仓库归 HCI&SCP；products:['scp'] 归一后同样归 HCI&SCP
    assert.equal(reposFor(cfg,'hci').length,3);
    assert.equal(reposFor(cfg,'acg').length,1);
    const shared = requireRepo(cfg,'hci','https://git.test','shared');
    assert.equal(labelsFor('bug',shared,'hci'),'bug,product::hci');
    assert.throws(() => labelsFor('product::scp',shared,'hci'));
    assert.throws(() => requireRepo(cfg,'acg','https://git.test','scp'));
    assert.equal(requireRepo(cfg,'hci','https://git.test','scp').project,'https://git.test/scp');
    assert.throws(() => requireRepo(cfg,'hci','https://other.test','https://git.test/shared'));
    assert.equal(publicRepos([shared])[0].token,undefined);
    const mock = { query:async (sql, params) => {
        assert.match(sql,/case_failure/);
        assert.match(sql,/inspection_result/);
        assert.deepEqual(params,['hci']);
        return [[{issue_url:'https://git.test/shared/-/issues/19'},{issue_url:'https://git.test/unrelated/-/issues/21'}]];
    }};
    const queries = await issueQueries(mock,shared,'hci','https://git.test','bug');
    // 共享仓库的旧产品标签按别名归属：hci 含 hci_sec/scp，ske 含 ske_business
    assert.deepEqual(queries.map(q => q.get('labels')), ['bug,product::hci','bug,product::hci_sec','bug,product::scp','bug']);
    assert.deepEqual(queries.flatMap(q => q.getAll('iids[]')), ['19']);
    assert.equal(labelsFor('bug',shared,'ske'),'bug,product::ske');
    assert.throws(() => labelsFor('product::ske_business',shared,'ske'));
    const skeMock = { query:async (sql, params) => {
        assert.deepEqual(params,['ske']);
        return [[]];
    }};
    const skeQueries = await issueQueries(skeMock,shared,'ske','https://git.test','bug');
    assert.deepEqual(skeQueries.map(q => q.get('labels')), ['bug,product::ske','bug,product::ske_business']);
});



test('千流按产品绑定项目、版本以及 Plan，缺少映射时提示配置', async t => {
    const { EventEmitter } = require('node:events');
    const calls = [];
    const transport = (options, callback) => {
        calls.push(options);
        const request = new EventEmitter();
        request.end = () => {
            const response = new EventEmitter();
            response.statusCode=200;
            response.headers={};
            callback(response);
            const data = options.path.includes('/plans/?') ? [{id:23}] : [{id:86},{id:89}];
            response.emit('data',Buffer.from(JSON.stringify(data)));
            response.emit('end');
        };
        request.write = () => {};
        return request;
    };
    t.mock.method(require('node:https'),'request',transport);
    t.mock.method(require('node:http'),'request',transport);
    const fs = require('node:fs');
    const read = fs.readFileSync;
    t.mock.method(fs,'readFileSync', (file,...args) => String(file).endsWith('tp_proxy.yaml')
        ? 'baseUrl: https://tp.test\nprojectId: 301\nversionId: 89\ntoken: test' : read(file,...args));
    const tp = require('../Service/dfx_platform/tp_proxy');
    assert.throws(() => tp.forProduct('scp'), {status:409});
    const hci = tp.forProduct('hci');
    await hci.requireVersion(86);
    await assert.rejects(hci.requireVersion(900), {status:409});
    await hci.getCase(12,{vid:86});
    assert.equal(calls.at(-1).headers['project-id'],'301');
    assert.equal(calls.at(-1).headers['version-id'],'86');
    assert.match(calls.at(-1).path,/versions\/86\/cases\/12/);
    await assert.rejects(hci.requirePlan(88,86),{status:404});
    await hci.requirePlan(23,86);
});
