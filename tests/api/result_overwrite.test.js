'use strict';

/**
 * 「覆盖原记录」的硬清理。
 *
 * 覆盖的语义是这一轮结果连同审核链路整单作废，而不是把旧异常藏起来：
 * 新一轮报告必须从零重建，页面不能残留上一轮的待审核/待下发。
 */

const overwrite = require('../../Service/dfx_platform/result_overwrite');
const reportIngest = require('../../Service/dfx_platform/report_ingest');

function fakeConn(results) {
    const calls = [];
    let i = 0;
    return {
        calls,
        query: jest.fn(async (sql, params) => {
            calls.push({ sql, params });
            // UPDATE 的返回值是 ResultSetHeader（对象），SELECT 是行数组
            const r = results ? results[i++] : { affectedRows: 1 };
            return [r, []];
        }),
    };
}

describe('clearResultWorkflow：按子表到主表顺序硬删除', () => {
    test('覆盖结果的全部审核过程表', async () => {
        const conn = fakeConn();
        const out = await overwrite.clearResultWorkflow(conn, 'task_x');

        const sqls = conn.calls.map(c => c.sql.replace(/\s+/g, ' '));
        for (const table of [
            'ops_action_receipt', 'ops_anomaly_action', 'ops_anomaly_artifact',
            'ops_anomaly_item', 'ops_anomaly_review', 'ops_anomaly_correction',
            'ops_review_batch', 'anomaly_experience_draft', 'anomaly_feedback_event',
            'ops_ai_action', 'testclaw_anomaly_machine_snapshot', 'testclaw_anomalies',
        ]) {
            expect(sqls.some(s => s.includes(`DELETE FROM ${table}`))).toBe(true);
        }
        expect(Object.keys(out)).toHaveLength(sqls.length);
        expect(Object.values(out).every(v => v === 1)).toBe(true);
        // 每个删除都按 result_id（或子查询）定位，不做全表清空
        expect(conn.calls.every(c => Array.isArray(c.params) && c.params[0] === 'task_x')).toBe(true);
    });

    test('先删挂靠表再删主表：回执→动作→问题项→异常', async () => {
        const conn = fakeConn();
        await overwrite.clearResultWorkflow(conn, 'task_x');
        const pos = name => conn.calls.findIndex(c => c.sql.includes(`DELETE FROM ${name}`));
        expect(pos('ops_action_receipt')).toBeLessThan(pos('ops_anomaly_action'));
        expect(pos('ops_anomaly_action')).toBeLessThan(pos('ops_anomaly_item'));
        expect(pos('ops_anomaly_item')).toBeLessThan(pos('testclaw_anomalies'));
    });

    test('不动结果行、外部问题单与审计事件', async () => {
        const conn = fakeConn();
        await overwrite.clearResultWorkflow(conn, 'task_x');
        const all = conn.calls.map(c => c.sql).join('\n');
        for (const keep of ['testclaw_results_new', 'issue_info', 'gitlab_issues',
            'ops_run_event', 'weekly_plan_issue']) {
            expect(all).not.toMatch(new RegExp(`DELETE FROM ${keep}\\b`, 'i'));
        }
    });
});

describe('hasActiveWork：正在执行的活不能覆盖', () => {
    test('汇总批次/动作/AI 任务三类在途数量', async () => {
        const conn = fakeConn([[{ c: 2 }], [{ c: 0 }], [{ c: 3 }]]);
        const out = await overwrite.hasActiveWork(conn, 'task_x');
        expect(out).toEqual({ batches: 2, actions: 0, ai_actions: 3 });
        expect(conn.calls.map(c => c.sql).join('\n')).toMatch(/status IN \('processing','dispatched'\)/);
        expect(conn.calls.map(c => c.sql).join('\n')).toMatch(/ac\.state = 'running'/);
        expect(conn.calls.map(c => c.sql).join('\n')).toMatch(/ai\.status IN \('claimed','running','leased'\)/);
    });
});

describe('invalidateStaleWorkflow：追加报告后旧异常的在途工作作废', () => {
    test('旧异常的 pending 审核/纠正/排队动作被终结，空批次取消', async () => {
        const conn = fakeConn([
            { affectedRows: 3 }, { affectedRows: 1 },
            { affectedRows: 2 }, { affectedRows: 1 },
        ]);
        const out = await reportIngest.invalidateStaleWorkflow(conn, 'task_x');

        expect(out).toEqual({ reviews: 3, corrections: 1, actions: 2, batches: 1 });
        const sqls = conn.calls.map(c => c.sql.replace(/\s+/g, ' '));
        expect(sqls[0]).toMatch(/UPDATE ops_anomaly_review.*status = 'superseded'.*a\.is_current = 0.*r\.status = 'pending'/);
        expect(sqls[1]).toMatch(/UPDATE ops_anomaly_correction.*status = 'cancelled'.*a\.is_current = 0.*c\.status = 'pending'/);
        expect(sqls[2]).toMatch(/UPDATE ops_anomaly_action.*state = 'cancelled'.*a\.is_current = 0.*ac\.state = 'queued'/);
        expect(sqls[3]).toMatch(/UPDATE ops_review_batch.*status = 'cancelled'/);
        expect(conn.calls.every(c => c.params[0] === 'task_x')).toBe(true);
    });
});
