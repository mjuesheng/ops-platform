/**
 * 列表页行组装：待人工处理计数来自 anomalies 聚合，不在 testclaw_results_new 上。
 */
const { buildResultListRow } = require('../../Service/dfx_platform/testclaw');

const base = {
    id: 16, result_id: '20261026191603_18f7d2de', env_name: 'env',
    test_type: 'CSC-Codex可靠性巡检', cluster_ip: '198.51.100.13',
    report_time: '2026-10-26T11:16:00.000Z', env_status: 'completed',
    total: 28, not_bug: 22, suspected_bug: 0, bug: 0, pending: 2,
    actionable_count: 0, confirm_status: 'unconfirmed', product_version: '7.0.0',
    create_time: '2026-10-26T03:16:03.000Z', codex_thread_id: null,
};

describe('buildResultListRow', () => {
    test('待人工处理计数取自聚合结果，而不是结果表字段', () => {
        const row = buildResultListRow(base, {}, { '20261026191603_18f7d2de': 4 });
        expect(row.manual_processing).toBe(4);
        // 其余四个计数沿用结果表（历史字段）
        expect(row.not_bug).toBe(22);
        expect(row.pending).toBe(2);
        expect(row.bug).toBe(0);
        expect(row.suspected_bug).toBe(0);
    });

    test('没有待人工处理结果时计 0，不是 undefined', () => {
        const row = buildResultListRow(base, {}, {});
        expect(row.manual_processing).toBe(0);
        expect(row.manual_processing).not.toBeUndefined();
    });

    test('维护人按集群 IP 取', () => {
        const row = buildResultListRow(base, { '198.51.100.13': '张三' }, {});
        expect(row.maintainer).toBe('张三');
    });

    test('env_status 非标准值但有报告数据 → completed', () => {
        const row = buildResultListRow({ ...base, env_status: 'ready' }, {}, {});
        expect(row.test_status).toBe('completed');
    });

    test('进行中：有开始时间无结束时间且无报告数据', () => {
        const row = buildResultListRow({
            ...base, env_status: 'ready', report_time: null, total: 0,
            env_context: JSON.stringify({ test_execution_time: { execution_start: '2026-10-26T03:00:00Z' } }),
        }, {}, {});
        expect(row.test_status).toBe('running');
    });

    test('env_context 是坏 JSON 时不抛错，保持原状态', () => {
        const row = buildResultListRow({ ...base, env_status: 'pending', env_context: '{bad' }, {}, {});
        expect(row.test_status).toBe('pending');
    });

    test('无会话时 codex_thread_id 为 null（页面不给死链）', () => {
        const row = buildResultListRow(base, {}, {});
        expect(row.codex_thread_id).toBeNull();
    });
});

describe('buildResultListRow · 审核状态六字段', () => {
    test('不传 stageMap 时字段为 null（表示没算出来，页面显示 —）', () => {
        const row = buildResultListRow(base, {}, {});
        expect(row.review_pending).toBeNull();
        expect(row.review_untouched).toBeNull();
        expect(row.review_followup).toBeNull();
        expect(row.review_queued).toBeNull();
        expect(row.review_processing).toBeNull();
        expect(row.review_done).toBeNull();
        expect(row.review_without_item).toBeNull();
    });

    test('stageMap 里有该 result 时按值填', () => {
        const stageMap = new Map([['r1', {
            pending: 3, untouched: 1, followup: 1, queued: 1,
            processing: 2, done: 17, without_item: 1,
        }]]);
        const row = buildResultListRow({ ...base, result_id: 'r1' }, {}, {}, stageMap);
        expect(row.review_pending).toBe(3);
        expect(row.review_untouched).toBe(1);
        expect(row.review_followup).toBe(1);
        expect(row.review_queued).toBe(1);
        expect(row.review_processing).toBe(2);
        expect(row.review_done).toBe(17);
        expect(row.review_without_item).toBe(1);
        expect(row.review_pending + row.review_processing + row.review_done).toBe(22);
    });

    test('stageMap 里查不到该 result（比如没有任何异常）→ null', () => {
        const stageMap = new Map([['other', {
            pending: 1, untouched: 1, followup: 0, queued: 0,
            processing: 0, done: 0, without_item: 0,
        }]]);
        const row = buildResultListRow({ ...base, result_id: 'r1' }, {}, {}, stageMap);
        expect(row.review_pending).toBeNull();
    });

    test('全零是 0 而不是 null（0 与"没算出来"必须能分清）', () => {
        const stageMap = new Map([['r1', {
            pending: 0, untouched: 0, followup: 0, queued: 0,
            processing: 0, done: 0, without_item: 0,
        }]]);
        const row = buildResultListRow({ ...base, result_id: 'r1' }, {}, {}, stageMap);
        expect(row.review_pending).toBe(0);
        expect(row.review_pending).not.toBeNull();
    });

    test('原有五个判定字段保持不变（详情总览还在用）', () => {
        const row = buildResultListRow(base, {}, {});
        for (const k of ['suspected_bug', 'pending', 'manual_processing', 'bug', 'not_bug']) {
            expect(k in row).toBe(true);
        }
    });
});
