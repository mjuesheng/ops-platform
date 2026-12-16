'use strict';

/**
 * 运维详情表格改成真分页后，筛选/排序/状态口径都在服务端。
 *
 * 这里锁三件事：
 *   1. 列筛选只进 SQL 参数，不把用户输入拼进语句；
 *   2. 状态筛选按「展示文案」反查，组合维度要参与，不能只按 stage 匹配；
 *   3. 排序白名单外的列不会被当成可排序列（前端不给箭头、后端退回默认）。
 */
const {
    parseFilterJson, buildAnomalyWhere, anomalyStatusLabel, anomalyOrderBy,
} = require('../../Service/dfx_platform/testclaw');

describe('详情表服务端分页 · WHERE 构造', () => {
    test('列筛选全部走占位符', () => {
        const { where, params } = buildAnomalyWhere('task_1', {
            source: ['专项检查'], type: ['宕机检查'], verdict: ['pending'],
            disposition: ['product_issue'], pid: ['12', '13'],
        }, '');
        expect(where).toContain('a.source IN (?)');
        expect(where).toContain('a.type IN (?)');
        expect(where).toContain('a.verdict IN (?)');
        expect(where).toContain('a.disposition IN (?)');
        expect(where).toContain('CAST(a.id AS CHAR) IN (?,?)');
        expect(params).toEqual([
            'task_1', '专项检查', '宕机检查', 'pending', 'product_issue', '12', '13',
        ]);
    });

    test('多选的 IN 占位符数量与值一致', () => {
        const { where, params } = buildAnomalyWhere('task_1', { source: ['a', 'b', 'c'] }, '');
        expect(where).toContain('a.source IN (?,?,?)');
        expect(params.filter(v => ['a', 'b', 'c'].includes(v))).toHaveLength(3);
    });

    test('搜索对 pid / 来源 / 类型 / 结论 / 描述 生效，全部参数化', () => {
        const { where, params } = buildAnomalyWhere('task_1', {}, 'SI 宕机');
        expect(where).toContain('CAST(a.id AS CHAR) LIKE ?');
        expect(where).toContain('a.description LIKE ?');
        expect(params).toContain('%SI 宕机%');
        expect(params.filter(v => v === '%SI 宕机%')).toHaveLength(5);
    });

    test('非法 filters 不会抛错、也不会拼进 SQL', () => {
        expect(parseFilterJson('{oops')).toEqual({});
        expect(parseFilterJson(null)).toEqual({});
        const { where } = buildAnomalyWhere('task_1', 'not-an-object', '');
        expect(where).toBe('WHERE a.result_id = ? AND a.is_current = 1');
    });

    test('状态筛选：未知文案退化为 1=0，不会把整表放出来', () => {
        const { where } = buildAnomalyWhere('task_1', { status: ['瞎写的状态'] }, '');
        expect(where).toContain('1=0');
    });
});

describe('详情表服务端分页 · 状态口径', () => {
    test('执行态文案与前端一致', () => {
        expect(anomalyStatusLabel('queued')).toBe('待下发');
        expect(anomalyStatusLabel('ai_processing')).toBe('AI 处理中');
        expect(anomalyStatusLabel('reject_fixing')).toBe('需重新指示');
        expect(anomalyStatusLabel('closed')).toBe('已闭环');
        // supplement 不在覆盖表里，按两个维度拼，和行内显示保持一致
        expect(anomalyStatusLabel('supplement', 'pending', 'none')).toBe('待处理 · 未诊断');
    });

    test('两个维度组合出不同文案（这正是不能只按 stage 筛的原因）', () => {
        expect(anomalyStatusLabel('no_review', 'none_needed', 'none')).toBe('无需处理 · 未诊断');
        expect(anomalyStatusLabel('no_review', 'none_needed', 'settled')).toBe('无需处理 · 诊断有结论');
        expect(anomalyStatusLabel('no_review', 'none_needed', 'undetermined')).toBe('无需处理 · 诊断无结论');
        // 待人工处理是待办，不是"无需处理"
        expect(anomalyStatusLabel('no_review', 'none_needed', 'none', 'manual_processing'))
            .toBe('待人工处理');
        expect(anomalyStatusLabel('no_review', 'none_needed', 'none', 'known_non_bug'))
            .toBe('无需处理 · 未诊断');
        const { where: manual } = buildAnomalyWhere('t', { status: ['待人工处理'] }, '');
        expect(manual).toContain("i.stage = 'no_review'");
        expect(manual).toContain("a.verdict = 'manual_processing'");
        const { where: none } = buildAnomalyWhere('t', { status: ['无需处理 · 未诊断'] }, '');
        const { where: settled } = buildAnomalyWhere('t', { status: ['无需处理 · 诊断有结论'] }, '');
        expect(none).not.toBe(settled);
        expect(none).toContain("IFNULL(i.diagnose_state, 'none') = 'none'");
        expect(settled).toContain("IFNULL(i.diagnose_state, 'none') = 'settled'");
    });

    test('待处理 · 诊断有结论：按两个维度匹配，不限定具体阶段', () => {
        // review_pending_diagnosed / approve_pending 只要维度是 pending+settled 都该命中
        const { where } = buildAnomalyWhere('t', { status: ['待处理 · 诊断有结论'] }, '');
        expect(where).toContain("IFNULL(i.process_state, 'pending') = 'pending'");
        expect(where).toContain("IFNULL(i.diagnose_state, 'none') = 'settled'");
    });

    test('没有 item 阶段的行不属于任何状态（与行内 '-' 一致）', () => {
        const { where } = buildAnomalyWhere('t', { status: ['待处理 · 未诊断'] }, '');
        expect(where).toContain('i.stage IS NOT NULL');
    });
});

describe('详情表服务端分页 · 排序', () => {
    test('白名单列映射到固定表达式', () => {
        expect(anomalyOrderBy('pid')).toBe('a.id');
        expect(anomalyOrderBy('source')).toBe('a.source');
        expect(anomalyOrderBy('status')).toBe("IFNULL(i.stage, '')");
    });

    test('派生列/未知列一律退回默认排序，不允许拼表达式', () => {
        expect(anomalyOrderBy('object')).toBe('a.id');
        expect(anomalyOrderBy('risk_level')).toBe('a.id');
        expect(anomalyOrderBy("a.id; DROP TABLE x")).toBe('a.id');
        expect(anomalyOrderBy(undefined)).toBe('a.id');
    });
});
