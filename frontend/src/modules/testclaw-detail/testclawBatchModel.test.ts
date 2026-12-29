/**
 * testclawBatchModel.test.ts — 待办/下发预览/批次历史纯逻辑单测
 *
 * 覆盖旧 tests/api/testclaw_dispatch_preview.test.js 的 6 条口径，以及
 * 待办分组、批次 settled、失败 v2 批次识别、queued v2 计数、批次历史/详情、
 * 投递与处理状态展示、下发/重投/撤回请求与提示文案等。
 */

import { describe, it, expect } from 'vitest';
import { asRec } from './tcTypes';
import type { TcRec } from './tcTypes';
import {
  tcBatchDetailPath,
  tcBatchDetailView,
  tcBatchHistoryEntries,
  tcBatchHistoryRow,
  tcBatchProgressView,
  tcBatchSettled,
  tcBatchesPath,
  tcBatchesV2Path,
  tcDeliveryBadgeView,
  tcDispatchBatchNotice,
  tcDispatchConfirmSteps,
  tcDispatchPreviewCounts,
  tcDispatchPreviewItems,
  tcDispatchPreviewRow,
  tcDispatchTotal,
  tcDispatchV2Notice,
  tcDispatchableItems,
  tcDispositionInfo,
  tcFailedV2Batch,
  tcFmtDateTime,
  tcLastBatch,
  tcPendingActionChips,
  tcPendingCorrections,
  tcPendingGroups,
  tcPendingLists,
  tcPendingRowView,
  tcPreviewRescind,
  tcProcessView,
  tcQueuedV2Actions,
  tcQueuedV2Count,
  tcRedeliverPath,
  tcRedispatchNotice,
  tcRedispatchPath,
  tcShortDesc,
  tcUndoActionsRequest,
  tcApiFailText,
  tcApiReason,
} from './testclawBatchModel';

const catalog: TcRec = {
  actions: [
    { key: 'submit_issue', label: '提 issue' },
    { key: 'submit_exp', label: '沉淀经验' },
    { key: 'diagnose', label: '重新诊断' },
  ],
};

function anomaly(id: number | string, stage: string, itemExtra: Record<string, unknown> = {}): TcRec {
  return {
    id,
    verdict: 'suspected_bug',
    description: `异常 ${String(id)} 的描述`,
    item: { id: Number(id), stage, ...itemExtra },
  };
}

function act(overrides: Record<string, unknown> = {}): TcRec {
  return { id: 1, action: 'submit_exp', state: 'queued', ...overrides };
}

function rv(overrides: Record<string, unknown> = {}): TcRec {
  return { id: 10, status: 'approved', disposition: 'product_issue', ...overrides };
}

describe('tcFmtDateTime / tcShortDesc', () => {
  it('格式化合法时间字符串并保留空值兜底', () => {
    const s = tcFmtDateTime('2026-12-29 10:30:00');
    expect(s).toMatch(/^2026-12-29 10:30:00$/);
    expect(tcFmtDateTime('')).toBe('-');
    expect(tcFmtDateTime(null)).toBe('-');
    expect(tcFmtDateTime('not-a-date')).toBe('not-a-date');
  });

  it('描述压成一行且超过 100 字截断', () => {
    const long = 'a'.repeat(120);
    expect(tcShortDesc({ description: `  ${long}  ` })).toBe(`${'a'.repeat(100)}…`);
    expect(tcShortDesc({ description: '多行\n\n描述  内容' })).toBe('多行 描述 内容');
  });
});

describe('待办分组', () => {
  it('pending 只取非 closed/no_review 且 status=pending 的审核', () => {
    const list = [
      anomaly(1, 'review_pending_diagnosed'),
      anomaly(2, 'closed'),
      anomaly(3, 'no_review'),
      anomaly(4, 'review_pending_diagnosed'),
      anomaly(5, 'queued'),
    ];
    const reviews = {
      '1': rv({ status: 'pending' }),
      '2': rv({ status: 'pending' }),
      '3': rv({ status: 'pending' }),
      '4': rv({ status: 'approved' }),
      '5': rv({ status: 'pending' }),
    };
    const { pending, undelivered } = tcPendingLists(list, reviews);
    expect(pending.map(a => a.id)).toEqual([1, 5]);
    expect(undelivered).toEqual([]);
  });

  it('undelivered 只取已裁决且 delivery_status=failed 且阶段合法的条目', () => {
    const list = [
      anomaly(1, 'queued'),
      anomaly(2, 'queued'),
      anomaly(3, 'closed'),
      anomaly(4, 'queued'),
    ];
    const reviews = {
      '1': rv({ status: 'approved', delivery_status: 'failed' }),
      '2': rv({ status: 'pending', delivery_status: 'failed' }),
      '3': rv({ status: 'approved', delivery_status: 'failed' }),
      '4': rv({ status: 'rejected', delivery_status: 'delivered' }),
    };
    const { undelivered } = tcPendingLists(list, reviews);
    expect(undelivered.map(a => a.id)).toEqual([1]);
  });

  it('tcQueuedV2Actions 只取 queued 且未入批的动作并排除终态/AI 处理中', () => {
    const list = [
      anomaly(1, 'queued', { actions: [act({ id: 1, batch_id: null }), act({ id: 2, batch_id: 99 }), act({ id: 3, state: 'running' })] }),
      anomaly(2, 'ai_processing', { actions: [act({ id: 4 })] }),
      anomaly(3, 'closed', { actions: [act({ id: 5 })] }),
      anomaly(4, 'no_review', { actions: [act({ id: 6 })] }),
      anomaly(5, 'queued', { actions: [act({ id: 7, batch_id: 0 })] }),
    ];
    const groups = tcQueuedV2Actions(list);
    expect(groups.map(g => g.a.id)).toEqual([1, 5]);
    expect(groups[0].acts.map(a => a.id)).toEqual([1]);
    expect(groups[1].acts.map(a => a.id)).toEqual([7]);
    expect(tcQueuedV2Count(list)).toBe(2);
  });

  it('tcPendingCorrections 取 pending 且未入批的纠正，排除已入批与不合阶段', () => {
    const list = [
      anomaly(1, 'queued'),
      anomaly(2, 'queued'),
      anomaly(3, 'queued'),
      anomaly(4, 'closed'),
    ];
    const corrections = {
      '1': { id: 1, status: 'pending', batch_id: null },
      '2': { id: 2, status: 'pending', batch_id: 5 },
      '3': { id: 3, status: 'done' },
      '4': { id: 4, status: 'pending' },
    };
    expect(tcPendingCorrections(list, corrections).map(a => a.id)).toEqual([1]);
  });

  it('tcPendingGroups 汇总四组计数', () => {
    const list = [
      anomaly(1, 'queued', { actions: [act({ id: 1 })] }),
      anomaly(2, 'queued'),
    ];
    const reviews = {
      '1': rv({ status: 'pending' }),
      '2': rv({ status: 'approved', delivery_status: 'failed' }),
    };
    const corrections = { '2': { id: 1, status: 'pending' } };
    const groups = tcPendingGroups(list, reviews, corrections);
    expect(groups.pending.map(a => a.id)).toEqual([1]);
    expect(groups.undelivered.map(a => a.id)).toEqual([2]);
    expect(groups.queued.map(g => g.a.id)).toEqual([1]);
    expect(groups.corrections.map(a => a.id)).toEqual([2]);
    expect(groups.total).toBe(4);
  });

  it('待办行给出趋向标签、颜色、未送达文案与摘要', () => {
    const a = anomaly(7, 'queued');
    const row = tcPendingRowView(a, rv({ disposition: 'product_issue', delivery_status: 'failed', delivery_error: '连接超时' }), true);
    expect(row.id).toBe('7');
    expect(row.badgeLabel).toBe('产品问题');
    expect(row.badgeColor).toContain('var(');
    expect(row.showUndelivered).toBe(true);
    expect(row.undeliveredText).toBe('未送达：连接超时');
    expect(row.desc).toBe('异常 7 的描述');
    const fallback = tcPendingRowView(a, rv({ delivery_error: '' }), true);
    expect(fallback.undeliveredText).toBe('未送达：未知原因');
    const none = tcPendingRowView(a, null, false);
    expect(none.badgeLabel).toBe('-');
    expect(none.showUndelivered).toBe(false);
  });

  it('待办行 chips 用目录标签映射动作', () => {
    const chips = tcPendingActionChips(rv({ pending_actions: [{ action: 'submit_exp' }, { action: 'diagnose' }] }), catalog);
    expect(chips).toEqual(['沉淀经验', '重新诊断']);
    expect(tcPendingActionChips(rv(), catalog)).toEqual([]);
    expect(tcPendingActionChips(null, catalog)).toEqual([]);
  });
});

describe('tcDispatchableItems', () => {
  it('已裁决 approved/rejected 且未处理未入批计入', () => {
    const list = [
      anomaly(1, 'queued'),
      anomaly(2, 'queued'),
      anomaly(3, 'queued'),
      anomaly(4, 'queued'),
    ];
    const reviews = {
      '1': rv({ status: 'approved' }),
      '2': rv({ status: 'rejected', processing_state: 'pending' }),
      '3': rv({ status: 'approved', processing_state: 'done' }),
      '4': rv({ status: 'approved', batch_id: 9 }),
    };
    expect(tcDispatchableItems(list, reviews).map(a => a.id)).toEqual([1, 2]);
  });

  it('有 pending_actions 或 pending 状态及终态阶段不计入', () => {
    const list = [
      anomaly(1, 'queued'),
      anomaly(2, 'queued'),
      anomaly(3, 'closed'),
      anomaly(4, 'no_review'),
      anomaly(5, 'ai_processing'),
      anomaly(6, 'queued'),
    ];
    const reviews = {
      '1': rv({ pending_actions: [{ action: 'submit_exp' }] }),
      '2': rv({ status: 'pending' }),
      '3': rv(),
      '4': rv(),
      '5': rv(),
      '6': rv(),
    };
    expect(tcDispatchableItems(list, reviews).map(a => a.id)).toEqual([6]);
  });
});

describe('tcDispatchPreviewItems 6 条口径', () => {
  it('无审核时不下发、预览为空、计数为 0', () => {
    const list = [anomaly(1, 'queued')];
    const items = tcDispatchPreviewItems(list, {}, {});
    expect(items).toEqual([]);
    expect(tcDispatchTotal(list, {}, {})).toBe(0);
    expect(tcDispatchPreviewCounts(items)).toEqual({ issue: 0, experience: 0, rediagnose: 0 });
  });

  it('部分裁决只计有审核行的那条', () => {
    const list = [anomaly(1, 'queued'), anomaly(2, 'queued')];
    const reviews = { '1': rv({ status: 'approved', disposition: 'product_issue' }) };
    const items = tcDispatchPreviewItems(list, reviews, {});
    expect(items.map(it => asRec(it.a).id)).toEqual([1]);
    expect(tcDispatchPreviewCounts(items)).toEqual({ issue: 1, experience: 0, rediagnose: 0 });
  });

  it('已入批或已处理的不计', () => {
    const list = [anomaly(1, 'queued'), anomaly(2, 'queued')];
    const reviews = {
      '1': rv({ batch_id: 3 }),
      '2': rv({ processing_state: 'done' }),
    };
    expect(tcDispatchPreviewItems(list, reviews, {})).toEqual([]);
  });

  it('已选动作与待纠正即使没有裁决也计入', () => {
    const list = [
      anomaly(1, 'queued', { actions: [act({ id: 11 })] }),
      anomaly(2, 'queued'),
    ];
    const corrections = { '2': { id: 1, status: 'pending', next_action: 'diagnose' } };
    const items = tcDispatchPreviewItems(list, {}, corrections);
    expect(items.map(it => asRec(it.a).id)).toEqual([1, 2]);
    expect(tcDispatchPreviewCounts(items)).toEqual({ issue: 1, experience: 1, rediagnose: 0 });
  });

  it('closed / no_review / ai_processing 不计且其审核/动作/纠正一并忽略', () => {
    const list = [
      anomaly(1, 'closed', { actions: [act({ id: 1 })] }),
      anomaly(2, 'no_review'),
      anomaly(3, 'ai_processing', { actions: [act({ id: 2 })] }),
    ];
    const reviews = {
      '1': rv(),
      '2': rv(),
      '3': rv(),
    };
    const corrections = {
      '1': { id: 1, status: 'pending' },
      '2': { id: 2, status: 'pending' },
      '3': { id: 3, status: 'pending' },
    };
    expect(tcDispatchPreviewItems(list, reviews, corrections)).toEqual([]);
  });

  it('同来源（动作 + 纠正 + 审核）合并为同一行不重复', () => {
    const list = [anomaly(1, 'queued', { actions: [act({ id: 11 }), act({ id: 12 })] })];
    const reviews = { '1': rv({ status: 'approved' }) };
    const corrections = { '1': { id: 1, status: 'pending' } };
    const items = tcDispatchPreviewItems(list, reviews, corrections);
    expect(items).toHaveLength(1);
    expect(items[0].acts.map(a => a.id)).toEqual([11, 12]);
    expect(items[0].corr).not.toBeNull();
    expect(items[0].rv).not.toBeNull();
  });

  it('同一异常多个 queued 动作合并且已入批动作不计入', () => {
    const list = [anomaly(1, 'queued', { actions: [
      act({ id: 11, batch_id: null }),
      act({ id: 12, batch_id: null }),
      act({ id: 13, batch_id: 7 }),
    ] })];
    const items = tcDispatchPreviewItems(list, {}, {});
    expect(items).toHaveLength(1);
    expect(items[0].acts.map(a => a.id)).toEqual([11, 12]);
  });
});

describe('下发预览行与计数', () => {
  function previewOne(overrides: {
    acts?: TcRec[];
    corr?: TcRec | null;
    review?: TcRec | null;
    itemExtra?: Record<string, unknown>;
  } = {}) {
    const a = anomaly(5, 'queued', overrides.itemExtra || {});
    return tcDispatchPreviewRow(
      { a, acts: overrides.acts || [], corr: overrides.corr ?? null, rv: overrides.review ?? null },
      catalog,
    );
  }

  it('动作行用目录标签且备注取自动作 note', () => {
    const row = previewOne({
      acts: [act({ id: 1, action: 'submit_exp', note: '沉淀到经验库' })],
    });
    expect(row.execParts).toEqual([{ kind: 'chip', text: '沉淀经验' }]);
    expect(row.note).toBe('沉淀到经验库');
    expect(row.noteTitle).toBe('沉淀到经验库');
    expect(row.typeTitle).toBe('异常 5 的描述');
  });

  it('纠正行展示「补做诊断：动作」并回退 reason', () => {
    const row = previewOne({ corr: { id: 1, status: 'pending', next_action: ['diagnose'], reason: '现场证据不足' } });
    expect(row.execParts).toEqual([{ kind: 'correction', text: '补做诊断：重新诊断' }]);
    expect(row.note).toBe('现场证据不足');
  });

  it('动作与纠正同时存在时两段都显示（对齐旧实现独立渲染）', () => {
    const row = previewOne({
      acts: [act({ id: 1, action: 'submit_exp', note: '沉淀到经验库' })],
      corr: { id: 2, status: 'pending', next_action: ['diagnose'], reason: '现场证据不足' },
      review: rv({ status: 'rejected' }),
    });
    expect(row.execParts).toEqual([
      { kind: 'chip', text: '沉淀经验' },
      { kind: 'correction', text: '补做诊断：重新诊断' },
    ]);
    expect(row.note).toBe('沉淀到经验库');
  });

  it('无动作无纠正时按裁决与趋向给出口径', () => {
    expect(previewOne({ review: rv({ status: 'rejected' }) }).execParts)
      .toEqual([{ kind: 'legacy', text: '按意见重新排查' }]);
    expect(previewOne({ review: rv({ disposition: 'non_product_issue' }) }).execParts)
      .toEqual([{ kind: 'legacy', text: '沉淀经验' }]);
    expect(previewOne({ review: rv({ disposition: 'product_issue' }) }).execParts)
      .toEqual([{ kind: 'legacy', text: '提 issue' }]);
    expect(previewOne().note).toBe('—');
    expect(previewOne().noteTitle).toBe('');
  });

  it('裁决文案与颜色取 core tcPreviewVerdict', () => {
    const rejected = previewOne({ review: rv({ status: 'rejected' }) });
    expect(rejected.verdict).toEqual({ text: '驳回·重查', color: 'var(--r)' });
    const exp = previewOne({ review: rv(), acts: [act({ action: 'submit_exp' })] });
    expect(exp.verdict.text).toBe('通过·沉淀经验');
    const inspect = previewOne({ acts: [act({ action: 'diagnose' })] });
    expect(inspect.verdict.text).toBe('未裁决');
  });

  it('撤回信息：无动作为空，多动作同组走 groupId，跨组为空', () => {
    expect(previewOne().rescind.visible).toBe(false);
    const sameGroup = previewOne({ acts: [act({ id: 1, group_id: 'g1' }), act({ id: 2, group_id: 'g1' })] });
    expect(sameGroup.rescind.visible).toBe(true);
    expect(sameGroup.rescind.groupId).toBe('g1');
    expect(sameGroup.rescind.ids).toBe('1,2');
    expect(sameGroup.rescind.itemId).toBe('5');
    expect(sameGroup.rescind.title).toContain('ID 1,2');
    const mixed = previewOne({ acts: [act({ id: 1, group_id: 'g1' }), act({ id: 2, group_id: 'g2' })] });
    expect(mixed.rescind.groupId).toBe('');
    const noItem = tcDispatchPreviewRow(
      { a: { id: 9, item: null }, acts: [act({ id: 1 })], corr: null, rv: null },
      catalog,
    );
    expect(noItem.rescind.itemId).toBe('0');
  });

  it('计数口径：rejected 记重查；动作含 diagnose 记重查；仅 exp 记沉淀；其余记提 issue', () => {
    const items = [
      { a: anomaly(1, 'queued'), acts: [act({ action: 'submit_issue' })], corr: null, rv: rv({ status: 'rejected' }) },
      { a: anomaly(2, 'queued'), acts: [act({ action: 'diagnose' })], corr: null, rv: rv() },
      { a: anomaly(3, 'queued'), acts: [act({ action: 'submit_exp' })], corr: null, rv: rv() },
      { a: anomaly(4, 'queued'), acts: [act({ action: 'submit_issue' })], corr: null, rv: rv() },
      { a: anomaly(5, 'queued'), acts: [], corr: null, rv: rv({ disposition: 'non_product_issue' }) },
      { a: anomaly(6, 'queued'), acts: [], corr: null, rv: rv({ disposition: 'product_issue' }) },
      { a: anomaly(7, 'queued'), acts: [act({ action: 'submit_issue' }), act({ action: 'submit_exp' })], corr: null, rv: rv() },
    ];
    expect(tcDispatchPreviewCounts(items)).toEqual({ issue: 3, experience: 2, rediagnose: 2 });
  });

  it('确认下发步骤：legacy=可下发审核+待纠正，v2=queued 动作组数；两者互不重叠', () => {
    const list = [
      anomaly(1, 'queued'),
      anomaly(2, 'queued'),
      anomaly(3, 'queued', { actions: [act({ id: 9 })] }),
    ];
    const reviews = {
      '1': rv({ status: 'approved' }),
      '2': rv({ status: 'rejected', batch_id: 2 }),
    };
    const corrections = { '2': { id: 1, status: 'pending' }, '1': { id: 2, status: 'done' } };
    expect(tcDispatchConfirmSteps(list, reviews, corrections)).toEqual({ legacy: 2, v2: 1, total: 3 });
  });
});

describe('接口错误与提示文案', () => {
  it('tcApiReason 兼容字符串 detail、对象 detail、message/error', () => {
    expect(tcApiReason('x')).toBe('');
    expect(tcApiReason({ detail: '  细节原因 ' })).toBe('细节原因');
    expect(tcApiReason({ detail: { message: '嵌套原因' } })).toBe('嵌套原因');
    expect(tcApiReason({ detail: ['a'] })).toBe('');
    expect(tcApiReason({ message: ' 消息 ', error: '错误' })).toBe('消息');
    expect(tcApiReason({ error: '错误' })).toBe('错误');
    expect(tcApiReason(null)).toBe('');
  });

  it('tcApiFailText 在 reason 与 msg 不同时拼接', () => {
    expect(tcApiFailText({ message: '下发失败', detail: '原因' }, '兜底')).toBe('下发失败：原因');
    expect(tcApiFailText({ message: '原因', detail: '原因' }, '兜底')).toBe('原因');
    expect(tcApiFailText(null, '兜底')).toBe('兜底');
    expect(tcApiFailText({}, '兜底')).toBe('兜底');
  });

  it('旧审核批次下发响应提示：送达成功 / 未送达警告 / 失败错误', () => {
    expect(tcDispatchBatchNotice({ success: true, delivery: { status: 'delivered' }, batch: { total: 3 } }))
      .toEqual({ type: 'success', text: '已下发 3 条，执行机开始处理' });
    expect(tcDispatchBatchNotice({ success: true, delivery: { status: 'failed', message: '连不上' }, batch: { total: 2 } }))
      .toEqual({ type: 'warning', text: '批次已建（2 条），但未能送达执行机：连不上' });
    expect(tcDispatchBatchNotice({ success: false, message: '无权限' }))
      .toEqual({ type: 'error', text: '无权限' });
    expect(tcDispatchBatchNotice({ success: false }))
      .toEqual({ type: 'error', text: '下发失败' });
  });

  it('v2 批次下发响应提示：合并上次失败批次 / 新批次 / 未送达', () => {
    expect(tcDispatchV2Notice({ success: true, merged: 2, delivery: { status: 'delivered' }, batch: { total: 5 } }))
      .toEqual({ type: 'success', text: '已把 2 条新动作并入上次失败的批次，共 5 个动作已送达' });
    expect(tcDispatchV2Notice({ success: true, merged: 0, delivery: { status: 'delivered' }, batch: { total: 4 } }))
      .toEqual({ type: 'success', text: '已下发 4 个动作，执行机开始处理' });
    expect(tcDispatchV2Notice({ success: true, delivery: { status: 'pending' }, batch: { total: 1 } }))
      .toEqual({ type: 'warning', text: '动作批次已建（1 个），但未送达：未知原因' });
    expect(tcDispatchV2Notice({ success: false, message: '坏请求' }))
      .toEqual({ type: 'error', text: '坏请求' });
  });

  it('重投响应提示：合并新增 / 普通重投 / 警告', () => {
    expect(tcRedispatchNotice({ success: true, merged: 3, total: 8 }))
      .toEqual({ type: 'success', text: '已合并 3 条新增动作，重新投递（共 8 个动作）' });
    expect(tcRedispatchNotice({ success: true, merged: 0 }))
      .toEqual({ type: 'success', text: '已重新投递' });
    expect(tcRedispatchNotice({ success: false, message: '失败', detail: '原因' }))
      .toEqual({ type: 'warning', text: '失败：原因' });
  });

  it('撤销动作请求：唯一 groupId 走 DELETE，否则 POST rescind', () => {
    const grouped = tcUndoActionsRequest(12, 'g-1');
    expect(grouped.method).toBe('DELETE');
    expect(grouped.path).toBe('/api/testclaw/items/12/actions/g-1');
    expect(grouped.body).toBeUndefined();
    expect(grouped.confirmText).toContain('撤销这一组动作？');
    const single = tcUndoActionsRequest(12, '');
    expect(single.method).toBe('POST');
    expect(single.path).toBe('/api/testclaw/items/12/actions/rescind');
    expect(single.body).toEqual({ reason: '人工撤回' });
    expect(single.confirmText).toContain('撤回这条上还没下发的动作？');
  });

  it('撤回预览信息：无动作隐藏，单组按组撤，多组退回按 item 撤', () => {
    const a = { id: 5, item: { id: 12 } };
    const empty = tcPreviewRescind({ a, acts: [], corr: null, rv: null });
    expect(empty.visible).toBe(false);
    expect(empty.itemId).toBe('12');
    const single = tcPreviewRescind({
      a,
      acts: [{ id: 101, group_id: 'g1' }, { id: 102, group_id: 'g1' }],
      corr: null,
      rv: null,
    });
    expect(single.visible).toBe(true);
    expect(single.groupId).toBe('g1');
    expect(single.ids).toBe('101,102');
    expect(single.title).toBe('撤回这些动作（ID 101,102），回到选动作之前');
    const multi = tcPreviewRescind({
      a,
      acts: [{ id: 201, group_id: 'g1' }, { id: 202, group_id: 'g2' }],
      corr: null,
      rv: null,
    });
    expect(multi.groupId).toBe('');
    expect(multi.ids).toBe('201,202');
  });

  it('接口路径拼装对 id 做 URL 编码', () => {
    expect(tcBatchesPath(5)).toBe('/api/testclaw/results/5/batches');
    expect(tcBatchesV2Path('a/b')).toBe('/api/testclaw/results/a%2Fb/batches-v2');
    expect(tcBatchDetailPath(7)).toBe('/api/testclaw/batches/7');
    expect(tcRedispatchPath(7)).toBe('/api/testclaw/batches/7/redispatch');
    expect(tcRedeliverPath(9)).toBe('/api/testclaw/reviews/9/redeliver');
  });
});

describe('批次状态与批次历史', () => {
  it('tcBatchSettled：pending 无论投递结果都未结束，其余仅三种终态算结束', () => {
    expect(tcBatchSettled(null)).toBe(true);
    expect(tcBatchSettled({ status: 'pending' })).toBe(false);
    expect(tcBatchSettled({ status: 'pending', delivery_status: 'failed' })).toBe(false);
    expect(tcBatchSettled({ status: 'completed' })).toBe(true);
    expect(tcBatchSettled({ status: 'partial_failed' })).toBe(true);
    expect(tcBatchSettled({ status: 'cancelled' })).toBe(true);
    expect(tcBatchSettled({ status: 'processing' })).toBe(false);
  });

  it('tcFailedV2Batch 只识别 v2 + pending + 投递失败', () => {
    expect(tcFailedV2Batch(null)).toBeNull();
    const target = { id: 2, model: 'v2', status: 'pending', delivery_status: 'failed' };
    const list = [
      { id: 1, model: 'v1', status: 'pending', delivery_status: 'failed' },
      { id: 3, model: 'v2', status: 'pending', delivery_status: 'delivered' },
      { id: 4, model: 'v2', status: 'completed', delivery_status: 'failed' },
      target,
    ];
    expect(tcFailedV2Batch(list)).toBe(target);
    expect(tcFailedV2Batch([{ id: 9, model: 'v1', status: 'pending', delivery_status: 'failed' }])).toBeNull();
  });

  it('tcLastBatch 优先未结束批次，否则取最新一条，空为 null', () => {
    const first = { id: 5, status: 'completed' };
    const second = { id: 4, status: 'pending' };
    expect(tcLastBatch([first, second])).toBe(second);
    expect(tcLastBatch([first, { id: 3, status: 'cancelled' }])).toBe(first);
    expect(tcLastBatch([])).toBeNull();
    expect(tcLastBatch(null)).toBeNull();
  });

  it('tcBatchProgressView：失败 pending 追加新增数并给重投文案', () => {
    const v = tcBatchProgressView(
      { id: 3, batch_no: 2, status: 'pending', delivery_status: 'failed', total: 5, done_count: 1, failed_count: 2 },
      4,
    );
    expect(v.title).toBe('批次 #3（第 2 次下发）');
    expect(v.progressText).toBe(`批次 ${v.statusText} 1/5 · 2 失败`);
    expect(v.pendingExtra).toBe(4);
    expect(v.redispatchText).toBe('重投（+4 新增）');
    expect(v.showRedispatch).toBe(true);
  });

  it('tcBatchProgressView：正常 pending 不加新增数，重投文案无括号', () => {
    const v = tcBatchProgressView({ id: 1, batch_no: 1, status: 'pending', delivery_status: 'delivered', total: 2, done_count: 0 }, 4);
    expect(v.pendingExtra).toBe(0);
    expect(v.redispatchText).toBe('重投');
    expect(v.showRedispatch).toBe(false);
    expect(v.progressText).toBe(`批次 ${v.statusText} 0/2`);
  });

  it('tcBatchHistoryEntries：无批次 / 只有进行中 / 进行中+历史 / 只有历史', () => {
    expect(tcBatchHistoryEntries([])).toMatchObject({ total: 0, showLink: false, showLive: false, live: null });
    const live = { id: 2, status: 'pending' };
    expect(tcBatchHistoryEntries([live])).toMatchObject({
      total: 1, liveCount: 1, settledCount: 0, live, linkText: '', showLink: false, showLive: true,
    });
    const withSettled = tcBatchHistoryEntries([live, { id: 1, status: 'completed' }]);
    expect(withSettled.linkText).toBe('历次下发（2）');
    expect(withSettled.showLink).toBe(true);
    expect(withSettled.live).toBe(live);
    const settledOnly = tcBatchHistoryEntries([{ id: 1, status: 'completed' }, { id: 0, status: 'partial_failed' }]);
    expect(settledOnly.live).toBeNull();
    expect(settledOnly.linkText).toBe('历次下发（2）');
    expect(settledOnly.showLink).toBe(true);
    expect(settledOnly.showLive).toBe(false);
  });

  it('tcBatchHistoryRow：行 id、次序、进度、失败数与是否可重投', () => {
    const b = { id: 8, batch_no: 3, status: 'pending', delivery_status: 'failed', total: 4, done_count: 2, failed_count: 1, create_time: '2026-12-29 10:00:00' };
    const row = tcBatchHistoryRow(b);
    expect(row.rowId).toBe('tc-batch-row-8');
    expect(row.orderText).toBe('第 3 次');
    expect(row.progressText).toBe('2/4 · 1 失败');
    expect(row.canRedispatch).toBe(true);
    expect(row.detailText).toBe('详情');
    expect(row.redispatchText).toBe('重投');
    expect(row.createTime).toBe('2026-12-29 10:00:00');
    const completed = tcBatchHistoryRow({ id: 7, batch_no: 1, status: 'completed', delivery_status: 'failed', total: 1, done_count: 1 });
    expect(completed.canRedispatch).toBe(false);
    expect(completed.progressText).toBe('1/1');
  });

  it('tcBatchDetailView：actions 分支含失败/不符原因/定位与备注', () => {
    const view = tcBatchDetailView({
      success: true,
      data: {
        actions: [
          { id: 21, anomaly_id: 5, action: 'submit_issue', note: '补充说明', state: 'done' },
          { id: 22, anomaly_id: 6, action: 'diagnose', state: 'failed', error: '执行机超时' },
          { id: 23, anomaly_id: 7, action: 'submit_exp', state: 'running', diverged: true, diverged_reason: '结论相反' },
        ],
      },
    }, catalog);
    expect(view.kind).toBe('actions');
    expect(view.headers.anomaly).toBe('问题ID');
    expect(view.actions[0]).toMatchObject({
      anomalyLabel: '#5', hasAnomaly: true, actionLabel: '提 issue', note: '补充说明', hasNote: true,
      failed: false, errorText: '', jumpText: '定位',
    });
    expect(view.actions[1]).toMatchObject({ failed: true, errorText: '执行机超时', note: '—', hasNote: false });
    expect(view.actions[2].errorText).toBe('结论不符：结论相反');
    expect(view.actions[2].failed).toBe(false);
    const fallback = tcBatchDetailView({ actions: [{ id: 30, anomaly_id: 8, action: 'diagnose', diverged: true }] }, catalog);
    expect(fallback.actions[0].errorText).toBe('结论不符：与人工要求不一致');
  });

  it('tcBatchDetailView：无 actions 时 items+corrections 走旧结构，空批次给提示', () => {
    const legacy = tcBatchDetailView({
      items: [{ anomaly_id: 1, processing_state: 'done', process_error: '错误A' }],
      corrections: [{ anomaly_id: 2, delivery_status: 'failed', delivery_error: '错误B' }],
    }, catalog);
    expect(legacy.kind).toBe('legacy');
    expect(legacy.legacy.map(r => [r.anomalyId, r.state, r.errorText])).toEqual([
      ['1', 'done', '错误A'],
      ['2', 'failed', '错误B'],
    ]);
    const empty = tcBatchDetailView({ success: true }, catalog);
    expect(empty.kind).toBe('empty');
    expect(empty.emptyText).toBe('这一批没有可展示的下发明细');
  });

  it('投递徽标：none / not_required / delivered / failed / 未知', () => {
    expect(tcDeliveryBadgeView(null).kind).toBe('none');
    expect(tcDeliveryBadgeView({ id: 1, delivery_status: 'not_required' }).text).toBe('— 无需下发执行机');
    const delivered = tcDeliveryBadgeView({ id: 1, delivery_status: 'delivered', delivered_at: '2026-12-29 10:00:00' });
    expect(delivered).toMatchObject({ kind: 'delivered', text: '✓ 已送达执行机', canRedeliver: false });
    expect(delivered.title).toContain('送达时间：2026-12-29 10:00:00');
    const failed = tcDeliveryBadgeView({ id: 2, delivery_status: 'failed', delivery_error: '网络拒绝' });
    expect(failed).toMatchObject({ kind: 'failed', text: '⚠ 未送达：网络拒绝', canRedeliver: true, reviewId: '2' });
    expect(tcDeliveryBadgeView({ id: 3, delivery_status: 'failed' }).text).toBe('⚠ 未送达：未知原因');
    expect(tcDeliveryBadgeView({ id: 4, delivery_status: 'weird' }).kind).toBe('unknown');
  });

  it('处理状态块：空 / failed / processing / done 摘要 / done 空摘要', () => {
    expect(tcProcessView(null).visible).toBe(false);
    expect(tcProcessView({ processing_state: 'not_required' }).visible).toBe(false);
    const failed = tcProcessView({ processing_state: 'failed', process_error: '浏览器崩了', processed_at: '2026-12-29 10:00:00' });
    expect(failed).toMatchObject({ visible: true, mode: 'failed', text: '浏览器崩了', processedAt: '2026-12-29 10:00:00' });
    expect(tcProcessView({ processing_state: 'failed' }).text).toBe('处理失败');
    const running = tcProcessView({ processing_state: 'processing' });
    expect(running.mode).toBe('running');
    expect(running.text).toBe('执行机正在按处置路径处理，完成后会自动更新');
    const done = tcProcessView({ processing_state: 'done', result_summary: '# 标题\n- 列表' });
    expect(done).toMatchObject({ mode: 'done', isMarkdown: true, text: '# 标题\n- 列表' });
    expect(tcProcessView({ processing_state: 'done', result_summary: '普通摘要' }).isMarkdown).toBe(false);
    expect(tcProcessView({ processing_state: 'done' })).toMatchObject({ mode: 'doneEmpty', text: '已处理完成（无摘要）' });
  });

  it('定性趋向块：有趋向带置信度/路径/审核标签/证据，无趋向区分待确认与经验匹配', () => {
    const noDispPending = tcDispositionInfo({ id: 1, verdict: 'pending' }, null);
    expect(noDispPending).toMatchObject({ hasDisposition: false, isPendingVerdict: true, label: '缺失', color: 'var(--y)' });
    const noDispCmp = tcDispositionInfo({ id: 1, verdict: 'known_non_bug' }, null);
    expect(noDispCmp).toMatchObject({ hasDisposition: false, isPendingVerdict: false, label: '经验匹配结论' });
    const info = tcDispositionInfo({
      id: 2,
      disposition: 'product_issue',
      disposition_confidence: 'high',
      disposition_evidence: ['证据一', { k: 1 }],
      diagnosis_note: '诊断说明',
    }, rv({ status: 'pending' }));
    expect(info.label).toBe('产品问题 · 高可信');
    expect(info.color).toContain('var(');
    expect(info.path).toContain('处置路径：');
    expect(info.reviewLabel).toBe('审核：待审核');
    expect(info.showDelivery).toBe(false);
    expect(info.diagnosisNote).toBe('诊断说明');
    expect(info.evidence).toEqual(['证据一', '{"k":1}']);
    const decided = tcDispositionInfo({ id: 2, disposition: 'product_issue' }, rv({ status: 'approved' }));
    expect(decided.showDelivery).toBe(true);
    expect(decided.diagnosisNote).toBe('（未给出）');
    expect(decided.evidence).toEqual([]);
  });
});
