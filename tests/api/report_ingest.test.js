/**
 * P-C / S02-S03：报告稳定关联接收（纯逻辑，无 DB）。
 * 覆盖 T05-T08/T31/T32：协议版本去重与冲突、canonical/alias 键、业务 hash 稳定、
 * 事务外校验（缺失/重复 UUID → 422）。
 */
const ri = require('../../Service/dfx_platform/report_ingest');

describe('report_ingest 纯逻辑', () => {
    describe('canonical keys', () => {
        test('uuid 项 → uuid:<uuid>', () => {
            expect(ri.sourceItemKey({ uuid: 'ABCDEF01-1234-5678-9abc-def012345678' }, 5))
                .toBe('uuid:abcdef01-1234-5678-9abc-def012345678');
        });
        test('无 uuid 项 → legacy:<id>（不按描述/序号合并）', () => {
            expect(ri.sourceItemKey({ description: 'x' }, 42)).toBe('legacy:42');
            expect(ri.sourceItemKey({ description: 'x' }, 43)).toBe('legacy:43');
        });
        test('从 raw_data.uuid 提取', () => {
            expect(ri.extractUuid({ raw_data: { uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } }))
                .toBe('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
        });
    });

    describe('protocol 去重与冲突', () => {
        const withReport = (row) => ({ raw_report: '{"anomalies":[]}', ...row });
        test('同协议同修订同 hash → 幂等', () => {
            const row = withReport({ report_protocol_version: 'v2', source_report_revision: 3, report_hash: 'h1' });
            const r = ri.checkProtocol(row, 'v2', 3, 'h1');
            expect(r.ok).toBe(true);
            expect(r.idempotent).toBe(true);
        });
        test('同协议同修订不同 hash → REPORT_REVISION_CONFLICT 409', () => {
            const row = withReport({ report_protocol_version: 'v2', source_report_revision: 3, report_hash: 'h1' });
            const r = ri.checkProtocol(row, 'v2', 3, 'h2');
            expect(r.ok).toBe(false);
            expect(r.httpStatus).toBe(409);
            expect(r.code).toBe('REPORT_REVISION_CONFLICT');
        });
        test('v2 对 legacy → 首次升级建基线', () => {
            const row = withReport({ report_protocol_version: 'legacy', source_report_revision: 0 });
            const r = ri.checkProtocol(row, 'v2', 1, 'h');
            expect(r.ok).toBe(true);
            expect(r.idempotent).toBe(false);
        });
        test('legacy 对 v2 → PROTOCOL_DOWNGRADE 409', () => {
            const row = withReport({ report_protocol_version: 'v2', source_report_revision: 2, report_hash: 'h' });
            const r = ri.checkProtocol(row, 'legacy', 3, 'h');
            expect(r.ok).toBe(false);
            expect(r.code).toBe('PROTOCOL_DOWNGRADE');
        });
        test('同协议更高修订 → 接受', () => {
            const row = withReport({ report_protocol_version: 'v2', source_report_revision: 2, report_hash: 'h' });
            const r = ri.checkProtocol(row, 'v2', 5, 'h2');
            expect(r.ok).toBe(true);
            expect(r.idempotent).toBe(false);
        });
        test('同协议更低修订 → REPORT_REVISION_STALE 409', () => {
            const row = withReport({ report_protocol_version: 'v2', source_report_revision: 5, report_hash: 'h' });
            const r = ri.checkProtocol(row, 'v2', 3, 'h');
            expect(r.ok).toBe(false);
            expect(r.code).toBe('REPORT_REVISION_STALE');
        });
        test('行内无报告时忽略残留元数据，按基线接收', () => {
            const row = { raw_report: null, report_protocol_version: 'v2',
                          source_report_revision: 3, report_hash: 'old' };
            const r = ri.checkProtocol(row, 'v2', 1, 'new');
            expect(r.ok).toBe(true);
            expect(r.idempotent).toBe(false);
        });
        test('legacy 新行 revision=0 同 hash 不判幂等/冲突', () => {
            const row = { raw_report: null, report_protocol_version: 'legacy',
                          source_report_revision: 0, report_hash: null };
            const r = ri.checkProtocol(row, 'legacy', 0, 'h');
            expect(r.ok).toBe(true);
            expect(r.idempotent).toBe(false);
        });
    });

    describe('业务 hash', () => {
        test('同内容同环境 → hash 稳定', () => {
            const report = { anomalies: [{ uuid: 'a' }], report_time: 'x' };
            const env = { cluster_ip: '198.51.100.161', product_version: '6.0' };
            const h1 = ri.businessReportHash(report, env, { total: 1 }, 'kr_1');
            const h2 = ri.businessReportHash(report, env, { total: 1 }, 'kr_1');
            expect(h1).toBe(h2);
        });
        test('排除传输修订/发送时间：report_time 变化不影响 hash', () => {
            const base = { anomalies: [{ uuid: 'a' }] };
            const env = { cluster_ip: '198.51.100.161' };
            const h1 = ri.businessReportHash({ ...base, report_time: 'T1' }, env, {}, null);
            const h2 = ri.businessReportHash({ ...base, report_time: 'T2' }, env, {}, null);
            expect(h1).toBe(h2);
        });
        test('知识版本变化 → hash 变', () => {
            const report = { anomalies: [{ uuid: 'a' }] };
            const env = { cluster_ip: '198.51.100.161' };
            expect(ri.businessReportHash(report, env, {}, 'kr_1'))
                .not.toBe(ri.businessReportHash(report, env, {}, 'kr_2'));
        });
        test('businessReportHash 把 issue/experience 草稿算进业务 hash', () => {
            const item = { uuid: 'u1', description: 'd', verdict: 'fail', type: 'x' };
            const env = { cluster_ip: '1.1.1.1', product_version: 'v', env_name: 'e' };
            const base = ri.businessReportHash({ anomalies: [item] }, env, 'complete', 0);
            const issue = ri.businessReportHash({
                anomalies: [{ ...item, issue_draft: { title: 't' } }],
            }, env, 'complete', 0);
            const exp = ri.businessReportHash({
                anomalies: [{ ...item, experience_draft: { title: 't' } }],
            }, env, 'complete', 0);
            expect(issue).not.toBe(base);
            expect(exp).not.toBe(base);
        });
    });

    describe('事务外校验（§6.5 步骤7）', () => {
        test('v2 缺失 uuid → 422 且定位条目', () => {
            const r = ri.validateReport({ anomalies: [{ description: 'no uuid' }] }, 'v2');
            expect(r.ok).toBe(false);
            expect(r.httpStatus).toBe(422);
            expect(r.detail.errors[0]).toMatchObject({ index: 0, reason: 'missing_uuid' });
        });
        test('v2 重复 uuid → 422 且指出首现位置', () => {
            const u = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
            const r = ri.validateReport({ anomalies: [{ uuid: u }, { uuid: u }] }, 'v2');
            expect(r.ok).toBe(false);
            expect(r.detail.errors[0]).toMatchObject({ index: 1, reason: 'duplicate_uuid', first_index: 0 });
        });
        test('legacy 允许无 uuid', () => {
            const r = ri.validateReport({ anomalies: [{ description: 'x' }] }, 'legacy');
            expect(r.ok).toBe(true);
        });
    });

    describe('canonical 字节与技能侧一致', () => {
        test('键排序、无空格', () => {
            const b = ri.canonicalBytes({ b: 1, a: 2 });
            expect(b.toString('utf8')).toBe('{"a":2,"b":1}');
        });
    });
});

describe('pending 缺诊断 → 告警不拒收（诊断漏跑要能在页面上看到）', () => {
    const U = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    test('缺趋向四字段 → 入库成功并给 warning', () => {
        const r = ri.validateReport({ anomalies: [{ uuid: U, verdict: 'pending' }] }, 'v2');
        expect(r.ok).toBe(true);
        expect(r.httpStatus).toBeUndefined();
        expect(r.warnings).toHaveLength(1);
        expect(r.warnings[0]).toMatchObject({
            index: 0, uuid: U, reason: 'pending_missing_disposition_fields',
        });
        expect(r.warnings[0].missing).toEqual([
            'disposition', 'disposition_confidence',
            'disposition_evidence', 'diagnosis_note',
        ]);
    });

    test('四字段齐全 → 无 warning', () => {
        const r = ri.validateReport({ anomalies: [{
            uuid: U, verdict: 'pending',
            disposition: 'product_issue', disposition_confidence: 'high',
            disposition_evidence: ['oom'], diagnosis_note: '内存泄漏',
        }] }, 'v2');
        expect(r.ok).toBe(true);
        expect(r.warnings).toHaveLength(0);
    });

    test('非 pending 已诊断但缺 argument → 422，不落库', () => {
        const r = ri.validateReport({
            anomalies: [{ uuid: U, verdict: 'known_bug', disposition: 'known_issue' }],
        }, 'v2');
        expect(r.ok).toBe(false);
        expect(r.httpStatus).toBe(422);
        expect(r.code).toBe('DIAGNOSIS_ARGUMENT_REQUIRED');
        expect(r.detail.errors[0]).toMatchObject({
            index: 0, uuid: U, reason: 'missing_disposition_argument',
        });
    });

    test('已诊断且 argument 缺 claim/derivation → 422', () => {
        const r = ri.validateReport({ anomalies: [{
            uuid: U, verdict: 'suspected_bug', disposition: 'product_issue',
            disposition_argument: { evidence: ['x'] },
        }] }, 'v2');
        expect(r.ok).toBe(false);
        expect(r.code).toBe('DIAGNOSIS_ARGUMENT_REQUIRED');
        expect(r.detail.errors[0].reason).toBe('incomplete_disposition_argument');
        expect(r.detail.errors[0].missing).toEqual(['claim', 'derivation']);
    });

    test('规范 argument（claim + derivation）→ 通过', () => {
        const r = ri.validateReport({ anomalies: [{
            uuid: U, verdict: 'suspected_bug', disposition: 'product_issue',
            disposition_confidence: 'high', disposition_evidence: ['oom'], diagnosis_note: '内存泄漏',
            disposition_argument: { claim: '内存泄漏', derivation: ['内存持续上涨'] },
        }] }, 'v2');
        expect(r.ok).toBe(true);
    });

    test('uuid 缺失仍硬拒（脏数据不能借这个口子混进来）', () => {
        const r = ri.validateReport({ anomalies: [{ verdict: 'pending' }] }, 'v2');
        expect(r.ok).toBe(false);
        expect(r.httpStatus).toBe(422);
    });
});

describe('ingestReportedDrafts · 诊断草稿随报告入库', () => {
    const U = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

    function fakeConn(disposition) {
        const inserted = [];
        const conn = {
            // item id 与 anomaly id 刻意不同：两者混用会把草稿挂到不相干的异常上，
            // 详情页按 anomaly_id 查就永远查不到（曾真实出现过）。
            query: async (sql, params) => {
                if (/FROM ops_anomaly_item/.test(sql)) {
                    return [[{ id: 77, anomaly_id: 5 }]];
                }
                if (/FROM testclaw_anomalies/.test(sql)) {
                    return [[{ id: 5, source_uuid: U, verdict: 'pending',
                                disposition }]];
                }
                if (/INSERT INTO ops_anomaly_artifact/.test(sql)) {
                    inserted.push(params);
                    return [{ insertId: inserted.length }];
                }
                return [[], {}];
            },
            inserted,
        };
        return conn;
    }

    const ISSUE = { title: '【组件】OOM', body_md: '## 现象\nOOM' };
    const EXP = { title: 'OOM 排查', body_md: '## 适用场景\n内存告警' };

    test('product_issue 两个草稿都落库', async () => {
        const c = fakeConn('product_issue');
        await ri.ingestReportedDrafts(c, 9, [
            { uuid: U, verdict: 'pending', issue_draft: ISSUE, experience_draft: EXP },
        ]);
        expect(c.inserted).toHaveLength(2);
    });

    test('只带 issue 草稿时只落一条', async () => {
        const c = fakeConn('product_issue');
        await ri.ingestReportedDrafts(c, 9, [
            { uuid: U, verdict: 'pending', issue_draft: ISSUE },
        ]);
        expect(c.inserted).toHaveLength(1);
    });

    test('没有草稿的条目什么都不落', async () => {
        const c = fakeConn('product_issue');
        await ri.ingestReportedDrafts(c, 9, [{ uuid: U, verdict: 'pending' }]);
        expect(c.inserted).toHaveLength(0);
    });

    test('non_product_issue 带 issue_draft 作为备选保留，两个草稿都落库', async () => {
        const c = fakeConn('non_product_issue');
        await ri.ingestReportedDrafts(c, 9, [
            { uuid: U, verdict: 'pending', issue_draft: ISSUE, experience_draft: EXP },
        ]);
        expect(c.inserted).toHaveLength(2);
        // INSERT 参数第 8 个是 kind
        expect(c.inserted.map(p => p[7]).sort()).toEqual(['experience', 'issue']);
    });

    test('undetermined 带的 issue_draft 也保留', async () => {
        const c = fakeConn('undetermined');
        await ri.ingestReportedDrafts(c, 9, [
            { uuid: U, verdict: 'pending', issue_draft: ISSUE },
        ]);
        expect(c.inserted).toHaveLength(1);
        expect(c.inserted[0][7]).toBe('issue');
    });

    test('没有 title 的草稿跳过（空壳不渲染）', async () => {
        const c = fakeConn('product_issue');
        await ri.ingestReportedDrafts(c, 9, [
            { uuid: U, verdict: 'pending', issue_draft: { body_md: 'x' } },
        ]);
        expect(c.inserted).toHaveLength(0);
    });

    test('产物挂到 anomaly_id 上，不是 item id', async () => {
        const c = fakeConn('product_issue');
        await ri.ingestReportedDrafts(c, 9, [
            { uuid: U, verdict: 'pending', issue_draft: ISSUE },
        ]);
        // INSERT 参数顺序：anomaly_id, result_id, batch_id, review_id, correction_id,
        //                  action_id, receipt_id, kind, payload, envelope
        expect(c.inserted[0][0]).toBe(5);   // anomaly.id
        expect(c.inserted[0][0]).not.toBe(77);  // item.id —— 挂错这个详情页就查不到
    });
});

/**
 * 报告来源校验：`/api/reports/json` 没有鉴权，任何脚本都能打。
 *
 * 真实事故：执行机上的探针把 name 直接填成 "probe_key_task_id"、"revision probe
 * content {}" 推上来，接口照单全收，运维列表里就多了 10 条"巡检记录"——
 * 环境、统计全空，跟真实巡检长得一模一样，只有点进去才发现是垃圾。
 *
 * 规则：这份报告必须指向一个真实环境，四种证据满足其一。
 */
describe('looksLikeRealReport：只放行指向真实环境的报告', () => {
    const L = ri.looksLikeRealReport;

    describe('放行：真实巡检报告', () => {
        test('task_id + 指向环境 → 通过（存在性由入库事务校验）', () => {
            expect(L({
                taskId: 'task_20261110191016_1ab61b5f',
                envCtx: { cluster_ip: '198.51.100.127' },
            }).ok).toBe(true);
        });

        test('只有 task_id、没有环境指向 → 拒收', () => {
            expect(L({ taskId: 'task_20261110191016_1ab61b5f' }).ok).toBe(false);
        });

        test('env_context 里有 cluster_ip', () => {
            const r = L({ envCtx: { cluster_ip: '198.51.100.127' } });
            expect(r.ok).toBe(true);
            expect(r.reason).toBe('env_context_ip');
        });

        test('env_context 里只有 init_ip / master_ip 也算', () => {
            expect(L({ envCtx: { init_ip: '198.51.100.13' } }).ok).toBe(true);
            expect(L({ envCtx: { master_ip: '198.51.100.189' } }).ok).toBe(true);
        });

        test('节点列表里有合法 IP', () => {
            expect(L({ envCtx: { nodes: [{ role: 'master', ip: '198.51.100.13' }] } }).ok).toBe(true);
        });

        test('标准环境名 hci-<ip> / eds-<ip>', () => {
            expect(L({ envName: 'hci-198.51.100.127 20261110_010155 运维报告' }).ok).toBe(true);
            expect(L({ envName: 'eds-198.51.100.13' }).ok).toBe(true);
        });

        test('名字就是纯 IP', () => {
            expect(L({ envName: '198.51.100.128' }).ok).toBe(true);
        });
    });

    describe('拒收：探针报告', () => {
        // 这四条是从库里抄的真实探针数据
        const PROBES = [
            'probe_key_task_id',
            'probe_base',
            'probe_no_anomalies',
            'revision probe reliability_helper环境运维',
            'revision probe content {}',
            'revision probe content {"a":1}',
            'revision probe content []',
            'revision probe dfx revision probe',
        ];

        test.each(PROBES)('name=%s 且无 IP → 拒收', (name) => {
            expect(L({ envName: name, envCtx: {} }).ok).toBe(false);
        });

        test('探针借用了真实 IP，但名字对不上 → 拒收（name_mismatch）', () => {
            // probe_base 的 env_context.env_name 是 hci-198.51.100.128，name 是 probe_base
            const r = L({
                envName: 'probe_base',
                clusterIp: '198.51.100.128',
                envCtx: { env_name: 'hci-198.51.100.128', cluster_ip: '198.51.100.128' },
            });
            expect(r.ok).toBe(false);
            expect(r.reason).toBe('name_mismatch');
        });

        test('什么都不带 → 拒收', () => {
            expect(L({}).ok).toBe(false);
            expect(L({ envCtx: {} }).ok).toBe(false);
            expect(L({ envName: '', envCtx: {} }).ok).toBe(false);
        });
    });

    describe('IP 校验不能太宽松', () => {
        test('越界数字不算 IP', () => {
            expect(ri.isIpv4('999.1.1.1')).toBe(false);
            expect(ri.isIpv4('10.1.1.256')).toBe(false);
        });
        test('非字符串 / 畸形不算 IP', () => {
            expect(ri.isIpv4(null)).toBe(false);
            expect(ri.isIpv4('10.1.1')).toBe(false);
            expect(ri.isIpv4('10.1.1.1.1')).toBe(false);
            expect(ri.isIpv4('abc')).toBe(false);
        });
        test('正常 IP 通过', () => {
            expect(ri.isIpv4('198.51.100.127')).toBe(true);
            expect(ri.isIpv4(' 198.51.100.13 ')).toBe(true);
        });
    });

    describe('task_id 不是环境证据', () => {
        test('task_id 不能给探针命名兜底', () => {
            expect(L({ taskId: 'task_x', envName: 'probe_whatever', envCtx: {} }).ok).toBe(false);
        });

        test('字符串 "None" 视为没有 task_id', () => {
            expect(ri.normalizeTaskId('None')).toBe(null);
            expect(ri.normalizeTaskId('null')).toBe(null);
            expect(ri.normalizeTaskId('task_x')).toBe('task_x');
        });

        test('从报告名里提取 IP', () => {
            expect(ri.extractIpFromText('hci-198.51.100.127 20261110_010155 运维报告'))
                .toBe('198.51.100.127');
            expect(ri.extractIpFromText('probe_base')).toBe(null);
        });
    });
});

/**
 * 路由层：接口真的会拒收，而且是 400 + 明确 code。
 * 光有纯函数测试挡不住"忘了在路由里调用它"。
 */
describe('/api/reports/json 真的会拒收探针（真实请求）', () => {
    // 上一条只有纯函数测试，测不出"路由忘了调它"或"调用条件被改坏"。
    // 这里把 router 挂到 express 上真实发请求。
    const express = require('express');
    const request = require('supertest');
    const testclaw = require('../../Service/dfx_platform/testclaw');

    let app;
    let pool;
    beforeEach(() => {
        // 一旦走到写库就记一笔；被拒的请求不该有任何 query
        pool = { query: jest.fn(async () => [[], []]), execute: jest.fn(async () => [{}, []]) };
        testclaw.init(pool, { query: jest.fn() }, {
            loadReportConfig: () => ({ max_file_size_mb: 50 }),
        });
        app = express();
        app.use(express.json());
        app.use(testclaw.router);
    });

    const post = (body) => request(app).post('/api/reports/json').send(body);

    test('探针 probe_key_task_id → 400，且没写库', async () => {
        const res = await post({
            name: 'probe_key_task_id',
            content: JSON.stringify({ foo: 'bar' }),
        });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('NOT_AN_INSPECTION_REPORT');
        expect(pool.query).not.toHaveBeenCalled();
    });

    test('revision probe content {} → 400', async () => {
        const res = await post({
            name: 'revision probe content {}',
            content: JSON.stringify({ a: 1 }),
        });
        expect(res.status).toBe(400);
    });

    test('借真实 IP 但名字对不上 → 400', async () => {
        const res = await post({
            name: 'probe_base',
            content: JSON.stringify({ env_context: { env_name: 'hci-198.51.100.128', cluster_ip: '198.51.100.128' } }),
        });
        expect(res.status).toBe(400);
        expect(res.body.reason).toBe('name_mismatch');
    });

    test('带不存在的 task_id → 409，且只做存在性查询、不写库', async () => {
        const res = await post({
            name: 'hci-198.51.100.127 20261110_010155 运维报告',
            task_id: 'task_20261110191016_1ab61b5f',
            content: JSON.stringify({ env_context: { cluster_ip: '198.51.100.127' } }),
        });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('TASK_NOT_FOUND');
        expect(pool.query).toHaveBeenCalledTimes(1);
        expect(String(pool.query.mock.calls[0][0])).toContain('SELECT');
    });

    test('legacy 报告内容里带真实 task_id → 按任务回填，不再新增一条', async () => {
        const taskRow = { id: 1, result_id: 'task_20261110191016_1ab61b5f' };
        const conn = {
            beginTransaction: jest.fn(async () => {}),
            query: jest.fn(async () => [{}, []]),
            commit: jest.fn(async () => {}),
            rollback: jest.fn(async () => {}),
            release: jest.fn(),
        };
        const scopedPool = {
            query: jest.fn(async (sql) => {
                if (/WHERE result_id = \?/.test(String(sql))) return [[taskRow], []];
                return [[], []];
            }),
            getConnection: jest.fn(async () => conn),
        };
        testclaw.init(scopedPool, { query: jest.fn(async () => [[], []]) }, {
            loadReportConfig: () => ({ max_file_size_mb: 50 }),
        });
        const scopedApp = express();
        scopedApp.use(express.json());
        scopedApp.use(testclaw.router);

        const res = await request(scopedApp).post('/api/reports/json').send({
            name: 'hci-198.51.100.127 20261110_010155 运维报告',
            content: JSON.stringify({
                task_id: 'task_20261110191016_1ab61b5f',
                env_context: { cluster_ip: '198.51.100.127' },
                stats: {}, anomalies: [],
            }),
        });
        expect(res.status).toBe(200);
        expect(res.body.updated).toBe(true);
        const updateSql = conn.query.mock.calls
            .map(c => String(c[0]))
            .find(s => /UPDATE testclaw_results_new/.test(s));
        expect(updateSql).toBeTruthy();
        expect(updateSql).toContain('source_task_id = COALESCE');
    });

    test('legacy 报告带 AI 诊断 → 走规范 upsert，disposition/diagnosis_note 落库，旧重复行退场', async () => {
        const taskRow = { id: 1, result_id: 'task_20261110191016_1ab61b5f' };
        const conn = {
            beginTransaction: jest.fn(async () => {}),
            query: jest.fn(async (sql) => {
                const s = String(sql);
                if (/^\s*INSERT INTO testclaw_anomalies/i.test(s)) return [{ insertId: 9, affectedRows: 1 }, []];
                if (/^\s*SELECT/i.test(s)) return [[], []];
                return [{ affectedRows: 1 }, []];
            }),
            commit: jest.fn(async () => {}),
            rollback: jest.fn(async () => {}),
            release: jest.fn(),
        };
        const scopedPool = {
            query: jest.fn(async (sql) => (/WHERE result_id = \?/.test(String(sql)) ? [[taskRow], []] : [[], []])),
            getConnection: jest.fn(async () => conn),
        };
        testclaw.init(scopedPool, { query: jest.fn(async () => [[], []]) }, {
            loadReportConfig: () => ({ max_file_size_mb: 50 }),
        });
        const scopedApp = express();
        scopedApp.use(express.json());
        scopedApp.use(testclaw.router);

        const res = await request(scopedApp).post('/api/reports/json').send({
            name: 'hci-198.51.100.127 20261110_010155 运维报告',
            content: JSON.stringify({
                task_id: 'task_20261110191016_1ab61b5f',
                env_context: { cluster_ip: '198.51.100.127' },
                stats: {},
                anomalies: [{
                    source: '专项检查', verdict: 'suspected_bug', verdict_label: '疑似缺陷',
                    is_actionable: true,
                    disposition: 'product_issue', disposition_confidence: 0.9,
                    disposition_evidence: ['e1'], diagnosis_note: '磁盘告警阈值偏低',
                    raw_data: { uuid: 'u-1', raw_check: { 名称: '检查A', description: '检查A失败' } },
                }],
            }),
        });
        expect(res.status).toBe(200);
        const ins = conn.query.mock.calls
            .map(c => ({ sql: String(c[0]), params: c[1] }))
            .find(c => /INSERT INTO testclaw_anomalies/.test(c.sql));
        expect(ins).toBeTruthy();
        expect(ins.params[11]).toBe('product_issue');
        expect(String(ins.params[15])).toContain('磁盘告警阈值偏低');
        const retire = conn.query.mock.calls.map(c => String(c[0]))
            .find(s => /UPDATE testclaw_anomalies SET is_current = 0/.test(s));
        // NULL 行必须能退场，否则旧接口重推的重复异常会一直显示
        expect(retire).toContain('source_item_key IS NULL OR source_item_key NOT IN');
    });

    test('合法环境名但库中未登记 → 422，不落库', async () => {
        const res = await post({
            name: 'hci-198.51.100.127 20261110_010155 运维报告',
            content: JSON.stringify({ env_context: { cluster_ip: '198.51.100.127' }, summaries: [] }),
        });
        expect(res.status).toBe(422);
        expect(res.body.code).toBe('UNKNOWN_ENVIRONMENT');
    });

    test('X-Ops-Report-Mode: validate-only → 只校验，不落库', async () => {
        const res = await request(app)
            .post('/api/reports/json')
            .set('X-Ops-Report-Mode', 'validate-only')
            .send({
                name: 'hci-198.51.100.127 20261110_010155 运维报告',
                content: JSON.stringify({ env_context: { cluster_ip: '198.51.100.127' }, summaries: [] }),
            });
        expect(res.status).toBe(200);
        expect(res.body.persisted).toBe(false);
        expect(res.body.dry_run).toBe(true);
        expect(pool.query).not.toHaveBeenCalled();
    });
});

describe('异常类型字段提取（多产品操作日志）', () => {
    test('SCP 操作日志：/ulogs 没有 type，取 action', () => {
        const f = ri.extractMachineFields(
            { source: '操作日志' },
            { raw_log: { object_type: '虚拟机', object_name: 'vm-1', action: '创建虚拟机', description: 'x' } });
        expect(f.type).toBe('创建虚拟机');
    });
    test('SCP 操作日志：只有对象类型时退到 object_type', () => {
        const f = ri.extractMachineFields(
            { source: '操作日志' }, { raw_log: { object_type: '虚拟机', description: 'x' } });
        expect(f.type).toBe('虚拟机');
    });
    test('HCI 操作日志仍优先 raw_log.type，不被 action 抢走', () => {
        const f = ri.extractMachineFields(
            { source: '操作日志' },
            { raw_log: { type: '批量创建聚合口', otype: '聚合口', action: '其他' } });
        expect(f.type).toBe('批量创建聚合口');
    });
    test('ACG 控制台日志：取 api_type', () => {
        const f = ri.extractMachineFields(
            { source: '操作日志' }, { raw_log: { api_type: 'login', path: '/api/v1/login' } });
        expect(f.type).toBe('login');
    });
    test('只识别规范字段 disposition_argument，不接受 argument 别名', () => {
        const a = ri.extractMachineFields({ source: '告警', argument: { claim: 'x' } }, {});
        expect(a.disposition_argument).toBeNull();
        const b = ri.extractMachineFields({ source: '告警', disposition_argument: { claim: 'y' } }, {});
        expect(JSON.parse(b.disposition_argument)).toEqual({ claim: 'y' });
    });
});

describe('trigger_type 来源落库', () => {
    test('normalizeTriggerType 只认四种来源', () => {
        expect(ri.normalizeTriggerType('scheduled')).toBe('scheduled');
        expect(ri.normalizeTriggerType('RERUN')).toBe('rerun');
        expect(ri.normalizeTriggerType('debug', null)).toBe(null);
        expect(ri.normalizeTriggerType(undefined, 'manual')).toBe('manual');
    });

    test('v2 插入列数与参数数一致，且写入 trigger_type', async () => {
        const conn = {
            beginTransaction: jest.fn(async () => {}),
            query: jest.fn(async (sql, params) => {
                const s = String(sql);
                if (/FROM env_info/.test(s)) return [[{ ok: 1 }], []];
                if (/INSERT INTO testclaw_results_new/.test(s)) {
                    const q = (s.match(/\?/g) || []).length;
                    expect(q).toBe(params.length);
                    return [{ affectedRows: 1 }];
                }
                return [[], []];
            }),
            execute: jest.fn(async () => [{}, []]),
            commit: jest.fn(async () => {}),
            rollback: jest.fn(async () => {}),
            release: jest.fn(),
        };
        const pool = { getConnection: jest.fn(async () => conn), query: jest.fn(async () => [[], []]) };
        const r = await ri.ingestReport({ pool, log: { info() {}, warn() {} } }, {
            raw_report: {
                task_id: null,
                env_context: { cluster_ip: '198.51.100.127' },
                stats: {}, anomalies: [],
            },
            protocol_version: 'v2', report_revision: 1,
            task_id: null, env_name: 'hci-198.51.100.127', trigger_type: 'scheduled',
        });
        expect(r.httpStatus).toBe(200);
        const insert = conn.query.mock.calls
            .map(c => [String(c[0]), c[1]])
            .find(([s]) => /INSERT INTO testclaw_results_new/.test(s));
        expect(insert).toBeTruthy();
        expect(insert[0]).toContain('trigger_type');
        expect(insert[1]).toContain('scheduled');
    });
});

describe('buildResultListRow 状态映射', () => {
    const testclaw = require('../../Service/dfx_platform/testclaw');
    const row = (env_status) => testclaw.buildResultListRow(
        { env_status, cluster_ip: '198.51.100.13' }, {}, {}, new Map());
    test('error / incomplete → failed', () => {
        expect(row('error').test_status).toBe('failed');
        expect(row('incomplete').test_status).toBe('failed');
    });
    test('test_running → running', () => {
        expect(row('test_running').test_status).toBe('running');
    });
    test('真实失败态原样保留', () => {
        expect(row('failed').test_status).toBe('failed');
        expect(row('timeout').test_status).toBe('timeout');
        expect(row('pending').test_status).toBe('pending');
    });
});

describe('重跑覆盖：协议元数据必须先重置', () => {
    test('未重置：同协议同 revision 且同 hash → 幂等，不更新', () => {
        const v = ri.checkProtocol(
            { raw_report: '{"anomalies":[]}', report_protocol_version: 'legacy', source_report_revision: 1, report_hash: 'h' },
            'legacy', 1, 'h');
        expect(v.ok).toBe(true);
        expect(v.idempotent).toBe(true);
    });
    test('未重置：同协议同 revision 但 hash 不同 → 409 冲突', () => {
        const v = ri.checkProtocol(
            { raw_report: '{"anomalies":[]}', report_protocol_version: 'legacy', source_report_revision: 1, report_hash: 'old' },
            'legacy', 1, 'new');
        expect(v.httpStatus).toBe(409);
        expect(v.code).toBe('REPORT_REVISION_CONFLICT');
    });
    test('覆盖重置后（hash=null, rev=0, proto=null）→ 接受新报告', () => {
        const v = ri.checkProtocol(
            { raw_report: null, report_protocol_version: null, source_report_revision: 0, report_hash: null },
            'legacy', 1, 'new');
        expect(v.ok).toBe(true);
        expect(v.idempotent).toBe(false);
    });
    test('覆盖重置后即使元数据未清（raw_report=null）→ 仍接受新报告', () => {
        const v = ri.checkProtocol(
            { raw_report: null, report_protocol_version: 'legacy', source_report_revision: 1, report_hash: 'old' },
            'legacy', 1, 'new');
        expect(v.ok).toBe(true);
        expect(v.idempotent).toBe(false);
    });
});

describe('幂等重推补投草稿', () => {
    test('同协议同修订同 hash 重推：不涨 machine_revision，但仍把报告里的 issue_draft 落库', async () => {
        const uuid = '38b6642a-8473-5edb-abe9-4a05664f145b';
        const anomaly = {
            uuid,
            source_item_key: `S|10.84.48.66|${uuid}`,
            verdict: 'known_non_bug',
            disposition: 'non_product_issue',
            disposition_confidence: 'high',
            disposition_evidence: [{ desc: '日志' }],
            diagnosis_note: '非产品问题',
            disposition_argument: { claim: 'systemd 检查失败', derivation: ['环境服务异常'] },
            issue_draft: { title: '【SCP】10.84.48.66 失败', body_md: '正文' },
        };
        const raw_report = {
            env_context: { cluster_ip: '10.84.48.66', env_name: 'SCP' },
            stats: { total: 1 },
            anomalies: [anomaly],
        };
        const envCtx = raw_report.env_context;
        const stats = raw_report.stats;
        const businessHash = ri.businessReportHash(raw_report, envCtx,
            { status: envCtx.status, total: stats.total, check_completeness: 'unknown' }, null);
        const row = {
            result_id: 'agg-1-20261216050513-ujp2', raw_report: JSON.stringify(raw_report),
            report_protocol_version: 'v2', source_report_revision: 4, machine_revision: 4,
            report_hash: businessHash,
        };
        const sqls = [];
        let insParams = null;
        const conn = {
            async beginTransaction() {},
            async commit() { sqls.push('COMMIT'); },
            async rollback() { sqls.push('ROLLBACK'); },
            release() {},
            async query(sql, params) {
                sqls.push(sql);
                if (/^SELECT \* FROM testclaw_results_new WHERE result_id = \? FOR UPDATE/.test(sql)) {
                    return [[row]];
                }
                if (/FROM ops_anomaly_item WHERE result_id = \?/.test(sql)) {
                    return [[{ id: 501, anomaly_id: 116955 }]];
                }
                if (/FROM testclaw_anomalies\s+WHERE result_id = \? AND is_current = 1/.test(sql)) {
                    return [[{ id: 116955, source_uuid: uuid }]];
                }
                if (/^INSERT INTO ops_anomaly_artifact/.test(sql)) {
                    insParams = params;
                    return [{ insertId: 9001, affectedRows: 1 }];
                }
                return [[]];
            },
        };
        const pool = { async getConnection() { return conn; } };
        const res = await ri.ingestReport({ pool, log: { info() {}, warn() {}, error() {} } }, {
            raw_report, envCtx, stats,
            protocol_version: 'v2', report_revision: 4,
            task_id: 'agg-1-20261216050513-ujp2',
        });
        expect(res.httpStatus).toBe(200);
        expect(res.body.idempotent).toBe(true);
        expect(res.body.machine_revision).toBe(4);
        expect(sqls.some(s => /^INSERT INTO ops_anomaly_artifact/.test(s))).toBe(true);
        // 诊断草稿 receipt_id 带 result_id，避免跨报告复用 uuid 撞唯一键
        expect(insParams && insParams[6]).toBe(`diagnosis:agg-1-20261216050513-ujp2:${uuid}:issue`);
        expect(sqls).toContain('COMMIT');
        expect(sqls).not.toContain('ROLLBACK');
    });
});
