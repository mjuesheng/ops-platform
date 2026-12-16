'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const config = require('../config');
const { tdProductScope, tdRows, searchScopedDefects } = require('../Service/dfx_platform/report_product');

test('TD aliases, pagination, and exact versions isolate shared upstream IDs', async () => {
    const session = { platform_product_ids: { acg: [10291] }, platform_product_versions: { scp: ['SCP7'], acg: ['ACG9'] } };
    const scope = tdProductScope('scp', session);
    assert.deepEqual(scope.ids, [10291]);
    assert.deepEqual(tdRows([{ version: 'SCP7' }, { version: 'ACG9' }, { version: 'SCP70' }], scope), [{ version: 'SCP7' }]);
    assert.throws(() => tdProductScope('acg', {}), /产品 ID/);
    assert.throws(() => tdProductScope('scp', { ...session, platform_product_versions: { scp: ['V1'], acg: ['V1'] } }), /版本/);
    const calls = [];
    const items = await searchScopedDefects(tdProductScope('hci', {}), { pageSize: 1 }, { async searchDefects({ productId, pageNo }) {
        calls.push([productId, pageNo]);
        return { success: true, sourceTotal: 2, data: [{ key: pageNo === 1 ? 'common' : String(productId) }] };
    }});
    assert.deepEqual(calls, [[10290,1],[10290,2],[10292,1],[10292,2]]);
    assert.deepEqual(items.map(row=>row.key), ['common','10290','10292']);
    assert.equal(tdProductScope(null, session), null);
});

test('archives, raw downloads, templates, daily data and plan routes isolate two products', async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-report-plan-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    config.loadReportConfig = () => ({ report_dir: dir, max_file_size_mb: 5 });
    config.loadWeeklyReportConfig = () => ({ template_dir: dir });
    config.loadPersonalPlanConfig = () => ({ personnel: [] });
    config.loadLogConfig = () => ({ log_dir: dir, debug_log_dir: dir, logs: {} });
    const db = new DatabaseSync(':memory:');
    t.after(() => db.close());
    db.function('NOW', () => '2026-11-23 15:00:00');
    db.function('CURDATE', () => '2026-11-23');
    db.exec(`
        CREATE TABLE report_info (id INTEGER PRIMARY KEY, report_id, filename, name, description, source, file_size, create_time, content_type, product_code);
        CREATE TABLE config (key PRIMARY KEY, value);
        CREATE TABLE env_info (cluster_ip, platform_product_code, collect_enabled, inspect_enabled, product_version);
        INSERT INTO env_info VALUES ('192.0.2.1','hci',1,1,'HCI7'), ('192.0.2.2','scp',1,1,'SCP3');
        CREATE TABLE pipeline_info (id,pipeline_id,name,version,suite_type,tester,status,last_execution_time,success_rate,env_ip,product,update_time,cpu_type);
        INSERT INTO pipeline_info (id,name,env_ip,product) VALUES (1,'H','192.0.2.1',' HCI '),(2,'S','192.0.2.1','SCP'),(3,'HS','192.0.2.1','HCI_SEC');
        CREATE TABLE case_result (pipeline_id,case_name,real_case_name,status,start_time,end_time,execute_time,env_info);
        UPDATE pipeline_info SET pipeline_id = id;
        INSERT INTO case_result (pipeline_id, case_name, status, env_info) VALUES (1,'H-case','success','192.0.2.1'), (2,'S-case','failed','192.0.2.1');
        CREATE TABLE pipeline_build (pipeline_id,build_number,start_time,end_time,duration);
        CREATE TABLE inspection_result (id,env_ip,start_time,end_time,total_ulog,success_ulog,fail_ulog,timeout_ulog,total_alert,status,inspector,create_time,platform_product_code);
        INSERT INTO inspection_result (id,env_ip,create_time,platform_product_code) VALUES (1,'192.0.2.1','2026-11-23','hci'),(2,'192.0.2.1','2026-11-23','scp'),(3,'192.0.2.1','2026-11-23',NULL);
        CREATE TABLE report_template (id INTEGER PRIMARY KEY, name,type,start_date,envs,td_keyword,td_version,td_creators,td_product_name,email_enabled,email_time,email_subject,email_to,email_cc,non_timer_envs,html_template,created_by,create_time,update_time,product_code);
        CREATE TABLE test_plan_row (id INTEGER PRIMARY KEY,product_code,year,version,type,feature,strategy,sort,version_lock,created_by,updated_by,create_time,update_time);
        INSERT INTO test_plan_row (id,product_code,year,version,type,feature,sort,version_lock) VALUES (1,'hci',2026,'HCI7','test','f',1,0),(2,'scp',2026,'SCP7','test','f',1,0),(3,'',2026,'unknown','test','f',1,0);
        CREATE TABLE test_plan_year_config (product_code,year,months,update_time, UNIQUE(year,product_code));
        CREATE TABLE personal_plan_row (id INTEGER PRIMARY KEY,product_code,year,person_code,person_name,sort,version_lock,created_by,updated_by,create_time,update_time);
        INSERT INTO personal_plan_row (id,product_code,year,person_code,person_name) VALUES (1,'hci',2026,'P','Name'), (2,'scp',2026,'P','Name'), (3,'',2026,'P','Name');
        CREATE TABLE personal_plan_cell (id,row_id,month,okr_content,updated_by,create_time,update_time);
        INSERT INTO personal_plan_cell (id,row_id,month,okr_content) VALUES (1,1,11,'H plan'),(2,2,11,'S plan');
        CREATE TABLE weekly_plan_row (id INTEGER PRIMARY KEY,product_code,year,week_start_date,person_code,person_name,month,sort,version_lock,week_plan_content,created_by,updated_by,create_time,update_time);
        INSERT INTO weekly_plan_row (id,product_code,year,week_start_date,person_code,person_name) VALUES (1,'hci',2026,'2026-11-23','P','Name'),(2,'scp',2026,'2026-11-23','P','Name');
        CREATE TABLE weekly_plan_cell (id,row_id,day_of_week,day_plan,cards,updated_by,create_time,update_time);
        CREATE TABLE weekly_plan_issue (id,row_id,day_of_week,issue_no,version,severity,department,sort,created_by,create_time,update_time);
        INSERT INTO weekly_plan_issue (id,row_id,day_of_week,issue_no) VALUES (11,1,1,'H'),(12,2,1,'S');
        CREATE TABLE test_plan_cell (id,row_id,month,week_seq,placeholder,create_time,update_time);
        CREATE TABLE test_plan_card (id,cell_id,seq,status,status_text,name,owner,workload,wrap,remark);
    `);
    const pool = {
        async getConnection() { return this; },
        async beginTransaction() { db.exec('BEGIN'); }, async rollback() { db.exec('ROLLBACK'); },
        async commit() { db.exec('COMMIT'); }, release() {},
        async query(sql, args = []) {
            const translated = sql.replace(/ FOR UPDATE/g, '').replace('ON DUPLICATE KEY UPDATE value = ?', 'ON CONFLICT(key) DO UPDATE SET value = ?');
            const stmt = db.prepare(translated);
            return [/^\s*SELECT/i.test(sql) ? stmt.all(...args) : (() => {
                const r = stmt.run(...args); return { insertId: Number(r.lastInsertRowid), affectedRows: r.changes };
            })()];
        }
    };
    const app = express();
    app.use(express.json(), (req, res, next) => { req.productCode = req.get('X-Test-Product') || null; next(); });
    const archive = require('../Service/dfx_platform/report');
    app.use(archive.init(pool));
    app.use('/reports', archive.guardStaticProduct, express.static(dir));
    for (const name of ['daily_report', 'report/weekly', 'test_plan', 'personal_plan', 'weekly_plan']) {
        app.use(require('../Service/dfx_platform/' + name).init(pool));
    }
    const call = (method, url, product) => {
        const task = request(app)[method](url);
        return product ? task.set('X-Test-Product', product) : task;
    };
    for (const product of ['hci', 'scp', null]) {
        const answer = await call('post', '/api/reports', product).send({ name: product || 'legacy', source: 'weekly_report', content: '<p>saved</p>' }).expect(200);
        await call('get', '/reports/' + answer.body.filename, product).expect(200);
        if (product === 'hci') {
            assert.match(answer.body.url, /platform_product=hci/);
            await call('get', '/reports/' + answer.body.filename, 'scp').expect(404);
            await call('delete', '/api/reports/' + answer.body.id, 'scp').expect(404);
        }
    }
    assert.equal((await call('get', '/api/reports', 'hci').expect(200)).body.total, 1);
    assert.equal((await call('get', '/api/reports').expect(200)).body.total, 3);
    assert.equal((await call('get', '/api/report/weekly/history', 'scp').expect(200)).body.history.length, 1);
    await call('post', '/api/report/weekly/config', 'hci').send({config:{versions:[{name:'H'}]}}).expect(200);
    assert.equal((await call('get', '/api/report/weekly/config', 'hci').expect(200)).body.config.versions[0].name, 'H');
    assert.equal((await call('get', '/api/report/weekly/config', 'scp').expect(200)).body.config.versions[0].name, '');
    await call('post', '/api/daily-report/templates', 'hci').send({name:'H',envs:['192.0.2.2']}).expect(400);
    const tpl = (await call('post', '/api/daily-report/templates', 'hci').send({name:'H',envs:['192.0.2.1']}).expect(200)).body.id;
    await call('get', '/api/daily-report/templates/'+tpl, 'scp').expect(404);
    await call('put', '/api/daily-report/templates/'+tpl, 'scp').send({name:'changed'}).expect(404);
    await call('delete', '/api/daily-report/templates/'+tpl, 'scp').expect(404);
    const today = (await call('get', '/api/daily-report/today-data?envs=192.0.2.1', 'hci').expect(200)).body;
    assert.deepEqual(today.suites.map(r=>r.name).sort(), ['H','HS']);
    assert.deepEqual(today.inspections.map(r=>r.id), [1]);
    await call('get', '/api/daily-report/today-data?envs=192.0.2.2', 'hci').expect(400);
    const generated = (await call('post', '/api/daily-report/generate', 'hci').send({envs:['192.0.2.1'],startDate:'2026-11-01'}).expect(200)).body;
    assert.ok(generated.html);
    await call('post', '/api/daily-report/generate', 'scp').send({envs:['192.0.2.1'],startDate:'2026-11-01'}).expect(400);
    assert.deepEqual((await call('get', '/api/test-plan/options?year=2026', 'scp').expect(200)).body.versions, ['SCP7']);
    assert.equal((await call('get', '/api/test-plan/options?year=2026').expect(200)).body.versions.length, 3);
    await call('delete', '/api/test-plan/row/1', 'scp').expect(404);
    const replaced = (await call('post','/api/test-plan/import-pivot','scp').send({
        year:2026,mode:'replace',rows:[{version:'R3',type:'test',feature:'new',cells:{}}]
    }).expect(200)).body;
    assert.equal(replaced.summary.newRows, 1);
    assert.deepEqual((await call('get','/api/test-plan/options?year=2026','hci').expect(200)).body.versions, ['HCI7']);
    assert.deepEqual((await call('get','/api/test-plan/options?year=2026','scp').expect(200)).body.versions, ['R3']);
    const plan = (await call('get', '/api/personal-plan/list?year=2026&months=11', 'hci').expect(200)).body.data;
    assert.equal(plan.length, 1);
    assert.equal(plan[0].cells['11'].okr_content, 'H plan');
    assert.equal((await call('get', '/api/personal-plan/list?year=2026&months=11').expect(200)).body.data.length, 3);
    const week = (await call('get', '/api/weekly-plan/list?weekStart=2026-11-23', 'scp').expect(200)).body.data;
    assert.equal(week.length, 1);
    assert.equal(week[0].issues['1'][0].issue_no, 'S');
    await call('delete','/api/weekly-plan/issue/11','scp').expect(404);
    const exported = await call('get','/api/personal-plan/export?year=2026&months=11','hci').expect(200);
    assert.match(exported.text, /H plan/);
    assert.doesNotMatch(exported.text, /S plan/);
});
