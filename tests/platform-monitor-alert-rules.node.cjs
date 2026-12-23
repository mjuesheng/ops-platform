'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');
const yaml = require('js-yaml');
const { createRouter } = require('../Service/api_server/modules/platform-monitor');
const {
    createAlertRules,
    writeDefaultRules,
    DEFAULT_RULES,
    RULES_FILE,
} = require('../Service/api_server/modules/platform-monitor/alert-rules');

function tempDir(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-alerts-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

function fakePool(initial = []) {
    const rows = new Map(initial.map(row => [row.rule_key, { ...row }]));
    return {
        rows,
        async query(sql, args) {
            if (sql.includes('SELECT rule_key')) return [[...rows.values()]];
            if (sql.includes('INSERT INTO platform_monitor_alert_rule')) {
                const [key, enabled, threshold, severity, duration, updatedBy] = args;
                rows.set(key, {
                    rule_key: key, enabled, threshold, severity, duration,
                    updated_by: updatedBy, updated_at: new Date('2026-12-21T10:00:00Z'),
                });
                return [{ affectedRows: 1 }];
            }
            throw new Error('Unexpected query: ' + sql);
        },
    };
}

function fixture(t, { baseUrl = 'http://prom.example:9090', fetchImpl, pool } = {}) {
    const dir = tempDir(t);
    const db = pool || fakePool();
    const outbound = [];
    const rules = createAlertRules({
        pool: db,
        rulesDir: dir,
        baseUrl: () => baseUrl,
        fetchImpl: fetchImpl || (async (url, options) => {
            outbound.push({ url: String(url), options });
            return { ok: true, status: 200, text: async () => '' };
        }),
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        const role = req.get('x-role');
        if (role) req.platformActor = { id: role === 'admin' ? 'qa-admin' : 'qa-viewer', role };
        req.productCode = req.get('x-platform-product');
        next();
    });
    app.use('/api/platform-monitor', createRouter({ pool: db, alertRules: rules }));
    const api = request(app);
    const get = () => api.get('/api/platform-monitor/alert-rules')
        .set('x-platform-product', 'hci');
    const put = (role, body) => api.put('/api/platform-monitor/alert-rules')
        .set('x-platform-product', 'hci').set('x-role', role).send(body);
    return { dir, db, outbound, rules, api, get, put };
}

test('部署脚本写入默认规则文件：包含全部启用规则且可被 YAML 解析', t => {
    const dir = tempDir(t);
    const file = writeDefaultRules(dir);
    assert.equal(file, path.join(dir, RULES_FILE));
    const parsed = yaml.load(fs.readFileSync(file, 'utf8'));
    const rules = parsed.groups[0].rules;
    assert.equal(rules.length, DEFAULT_RULES.length);
    const cpu = rules.find(rule => rule.labels.ops_rule === 'node_cpu_high');
    assert.match(cpu.expr, /> 85$/);
    assert.equal(cpu.for, '5m');
    assert.equal(cpu.labels.severity, 'warning');
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /\{t\}/);
    const down = rules.find(rule => rule.labels.ops_rule === 'node_down');
    assert.equal(down.expr, 'up{instance=~".*:(9100|9254)"} == 0');
    assert.equal(down.labels.severity, 'critical');
    const procCpu = rules.find(rule => rule.labels.ops_rule === 'process_cpu_high');
    assert.equal(
        procCpu.expr,
        'sum by (instance, groupname, nodename) (rate(namedprocess_namegroup_cpu_seconds_total[5m])) * 100'
            + ' / on (nodename) group_left count by (nodename) (node_cpu_seconds_total{mode="idle"}) > 80',
    );
    assert.match(procCpu.annotations.summary, /占主机总 CPU/);
    for (const rule of rules) {
        const summary = rule.annotations.summary;
        if (!summary.includes('$value')) continue;
        assert.match(summary, /printf "%\.2f" \$value/, `${rule.labels.ops_rule} 摘要应保留两位小数`);
        assert.doesNotMatch(summary, /\{\{ \$value \}\}/, `${rule.labels.ops_rule} 摘要不应直接输出原始值`);
    }
});

test('告警规则接口：权限、校验与默认只读视图', async t => {
    const f = fixture(t);

    await f.api.get('/api/platform-monitor/alert-rules').expect(401);
    const viewer = await f.get().set('x-role', 'viewer').expect(200);
    assert.equal(viewer.headers['cache-control'], 'no-store');
    assert.equal(viewer.body.can_edit, false);
    assert.equal(viewer.body.rules.length, DEFAULT_RULES.length);
    assert.equal(viewer.body.rules_file, path.join(f.dir, RULES_FILE));
    assert.equal(viewer.body.updated_at, null);
    const cpu = viewer.body.rules.find(rule => rule.key === 'node_cpu_high');
    assert.deepEqual(
        { enabled: cpu.enabled, threshold: cpu.threshold, min: cpu.threshold_min, max: cpu.threshold_max, unit: cpu.threshold_unit, severity: cpu.severity, duration: cpu.duration, defaultThreshold: cpu.default_threshold },
        { enabled: true, threshold: 85, min: 1, max: 100, unit: '%', severity: 'warning', duration: '5m', defaultThreshold: 85 },
    );
    const down = viewer.body.rules.find(rule => rule.key === 'node_down');
    assert.equal(down.threshold, null);

    const admin = await f.get().set('x-role', 'admin').expect(200);
    assert.equal(admin.body.can_edit, true);

    await f.put('viewer', { rules: [] }).expect(403);
    await f.api.put('/api/platform-monitor/alert-rules').set('x-platform-product', 'hci')
        .set('x-role', 'admin').type('form').send('a=1').expect(415);
    await f.put('admin', {}).expect(400, { error: '请提交告警规则列表' });
    await f.put('admin', { rules: [{ key: 'not-exist' }] }).expect(400, { error: '未知的告警规则：not-exist' });
    await f.put('admin', { rules: [{ key: 'node_cpu_high' }, { key: 'node_cpu_high' }] })
        .expect(400, { error: '告警规则重复：主机 CPU 使用率过高' });
    await f.put('admin', { rules: [{ key: 'node_cpu_high', threshold: 0 }] })
        .expect(400, { error: '主机 CPU 使用率过高的阈值需在 1~100 之间' });
    await f.put('admin', { rules: [{ key: 'node_cpu_high', threshold: '90' }] })
        .expect(400, { error: '主机 CPU 使用率过高的阈值必须是数值' });
    await f.put('admin', { rules: [{ key: 'node_down', threshold: 1 }] })
        .expect(400, { error: '主机采集不可达不支持阈值配置' });
    await f.put('admin', { rules: [{ key: 'node_cpu_high', severity: 'info' }] })
        .expect(400, { error: '主机 CPU 使用率过高的级别不合法' });
    await f.put('admin', { rules: [{ key: 'node_cpu_high', duration: '2h' }] })
        .expect(400, { error: '主机 CPU 使用率过高的持续时长不合法' });
    await f.put('admin', { rules: [{ key: 'node_cpu_high', enabled: 'yes' }] })
        .expect(400, { error: '启用状态不合法' });
    assert.equal(f.outbound.length, 0);
    assert.equal(fs.existsSync(path.join(f.dir, RULES_FILE)), false);
});

test('管理员保存告警规则：写入 YAML、持久化覆盖值并重载 Prometheus', async t => {
    const f = fixture(t, { baseUrl: 'http://prom.example:9090/proxy/' });
    const saved = await f.put('admin', {
        rules: [
            { key: 'node_cpu_high', enabled: true, threshold: 90, severity: 'critical', duration: '10m' },
            { key: 'node_load_high', enabled: false },
        ],
    }).expect(200);
    assert.equal(saved.body.applied, true);
    assert.equal(saved.body.apply_error, '');
    assert.equal(saved.body.can_edit, true);
    const cpu = saved.body.rules.find(rule => rule.key === 'node_cpu_high');
    assert.equal(cpu.threshold, 90);
    assert.equal(cpu.severity, 'critical');
    assert.equal(cpu.duration, '10m');
    assert.equal(saved.body.rules.find(rule => rule.key === 'node_load_high').enabled, false);
    assert.equal(saved.body.updated_by, 'qa-admin');
    assert.equal(saved.body.updated_at, '2026-12-21T10:00:00.000Z');

    const dbCpu = f.db.rows.get('node_cpu_high');
    assert.deepEqual(
        { enabled: dbCpu.enabled, threshold: dbCpu.threshold, severity: dbCpu.severity, duration: dbCpu.duration, updated_by: dbCpu.updated_by },
        { enabled: 1, threshold: 90, severity: 'critical', duration: '10m', updated_by: 'qa-admin' },
    );
    assert.equal(f.db.rows.get('node_load_high').enabled, 0);

    const parsed = yaml.load(fs.readFileSync(path.join(f.dir, RULES_FILE), 'utf8'));
    const rules = parsed.groups[0].rules;
    assert.equal(rules.length, DEFAULT_RULES.length - 1);
    const cpuRule = rules.find(rule => rule.labels.ops_rule === 'node_cpu_high');
    assert.equal(cpuRule.expr, '(1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m]))) * 100 > 90');
    assert.equal(cpuRule.for, '10m');
    assert.equal(cpuRule.labels.severity, 'critical');
    assert.match(cpuRule.annotations.summary, /阈值 90%/);
    assert.match(cpuRule.annotations.summary, /printf "%\.2f" \$value/);
    assert.equal(rules.find(rule => rule.labels.ops_rule === 'node_load_high'), undefined);

    assert.equal(f.outbound.length, 1);
    assert.equal(f.outbound[0].url, 'http://prom.example:9090/proxy/-/reload');
    assert.equal(f.outbound[0].options.method, 'POST');
    assert.equal(f.outbound[0].options.redirect, 'error');

    // 再次读取与保存返回一致
    const reread = await f.get().set('x-role', 'viewer').expect(200);
    assert.equal(reread.body.updated_by, 'qa-admin');
    assert.equal(reread.body.rules.find(rule => rule.key === 'node_cpu_high').threshold, 90);
    assert.equal(reread.body.rules.find(rule => rule.key === 'node_load_high').enabled, false);
});

test('保存后重载失败仍返回已保存结果并告知失败原因', async t => {
    const f = fixture(t, {
        fetchImpl: async () => ({ ok: false, status: 500, text: async () => '  invalid rule file  ' }),
    });
    const saved = await f.put('admin', { rules: [{ key: 'node_cpu_high', threshold: 90 }] }).expect(200);
    assert.equal(saved.body.applied, false);
    assert.equal(saved.body.apply_error, 'invalid rule file');
    assert.equal(saved.body.rules.find(rule => rule.key === 'node_cpu_high').threshold, 90);
    assert.equal(f.db.rows.get('node_cpu_high').threshold, 90);
});

test('规则文件写入失败时不修改数据库', async t => {
    const blocked = tempDir(t);
    const notDir = path.join(blocked, 'not-a-dir');
    fs.writeFileSync(notDir, 'x');
    const db = fakePool();
    const rules = createAlertRules({
        pool: db,
        rulesDir: notDir,
        baseUrl: () => 'http://prom.example:9090',
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => '' }),
    });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
        req.platformActor = { id: 'qa-admin', role: 'admin' };
        req.productCode = 'hci';
        next();
    });
    app.use('/api/platform-monitor', createRouter({ pool: db, alertRules: rules }));
    await request(app).put('/api/platform-monitor/alert-rules')
        .send({ rules: [{ key: 'node_cpu_high', threshold: 90 }] })
        .expect(500, { error: '监控接入服务异常' });
    assert.equal(db.rows.size, 0);
});
