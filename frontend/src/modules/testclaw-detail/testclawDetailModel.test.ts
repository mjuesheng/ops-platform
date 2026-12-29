/**
 * 单元测试：testclawDetailModel.ts
 *
 * 职责：校验从旧 `Web_UI/pages/testclaw-detail.js` 迁移出的纯逻辑模型，
 * 逐分支守住值、文案、默认值与判定口径，与旧静态测试口径保持一致。
 * 口径：所有用例不依赖 DOM / 全局状态，时间断言按本地时区构造输入，跨时区稳定。
 */

import { describe, it, expect } from 'vitest';
import {
  TC_COLUMNS,
  TC_COLUMNS_DEFAULT,
  ANOMALY_SERVER_SORTABLE,
  TC_DETAIL_PAGE_SIZE,
  USER_SUBMIT_KEYS,
  TC_VERDICT_LABELS,
  TC_VERDICT_COLORS,
  TC_STATUS_LABELS,
  TC_STAGE_LABELS,
  TC_STAGE_COLORS,
  TC_STAGE_OWNER,
  TC_STAGE_OVERRIDES,
  TC_DISPOSITION_LABELS,
  TC_DISPOSITION_COLORS,
  TC_DISPOSITION_PATH,
  TC_CORRECTION_STATUS_LABELS,
  TC_CORRECTION_STATUS_COLORS,
  TC_ACTION_LABELS_FALLBACK,
  TC_BULK_CLOSE_STAGES,
  parseRaw,
  getAnomalyType,
  getAnomalyDesc,
  tcAnomalyBrief,
  tcFactText,
  tcNodeFirstLine,
  tcCountVerdicts,
  tcFormatNodes,
  tcFormatVersion,
  tcFmtShortTime,
  tcFmtBuildTime,
  tcSuiteRunningText,
  tcCanBulkClose,
  tcPruneSelection,
  tcReviewOf,
  tcCorrectionOf,
  tcEvidenceList,
  tcSpecialCheckMeta,
  tcStageActions,
  tcActionLabel,
  tcParseActions,
  tcDescribeActions,
  tcCanCorrect,
  tcHasDisposition,
  tcReviewSettled,
  tcReviewBuckets,
  tcReviewCounts,
  tcStatusText,
  tcStageOf,
  tcFollowupTag,
  tcVerdictOf,
  tcPreviewVerdict,
  tcProcessTip,
  tcInFlightState,
} from './testclawDetailModel';
import type { TcRec } from './testclawDetailModel';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

describe('页面常量', () => {
  it('TC_COLUMNS 保持旧 14 列结构与顺序', () => {
    expect(TC_COLUMNS.map(c => c.key)).toEqual([
      'pid', 'source', 'type', 'object', 'occurrence_count', 'description',
      'verdict', 'disposition', 'status', 'uuid', 'affected_targets',
      'match_percent', 'host', 'risk_level',
    ]);
    expect(TC_COLUMNS[0]).toEqual({
      key: 'pid', label: '问题ID', width: '80px', sortable: true, filterable: true, filterType: 'text',
    });
    expect(TC_COLUMNS.length).toBe(14);
  });

  it('TC_COLUMNS_DEFAULT 为旧 9 列默认展示列', () => {
    expect(TC_COLUMNS_DEFAULT).toEqual([
      'pid', 'source', 'type', 'object', 'occurrence_count',
      'description', 'verdict', 'disposition', 'status',
    ]);
    const keys = new Set(TC_COLUMNS.map(c => c.key));
    for (const k of TC_COLUMNS_DEFAULT) expect(keys.has(k)).toBe(true);
  });

  it('ANOMALY_SERVER_SORTABLE 只放行旧 6 个可排序列', () => {
    expect(Object.keys(ANOMALY_SERVER_SORTABLE)).toHaveLength(6);
    for (const k of ['pid', 'source', 'type', 'verdict', 'disposition', 'status']) {
      expect(ANOMALY_SERVER_SORTABLE[k]).toBe(true);
    }
    expect(ANOMALY_SERVER_SORTABLE.description).toBeUndefined();
  });

  it('分页大小与用户提交 key 保持旧值', () => {
    expect(TC_DETAIL_PAGE_SIZE).toBe(20);
    expect(USER_SUBMIT_KEYS).toEqual(['submit_user_issue', 'submit_user_exp']);
  });

  it('判定标签与颜色逐字一致', () => {
    expect(TC_VERDICT_LABELS).toEqual({
      'known_non_bug': '✅ 已知非BUG',
      'suspected_bug': '🔴 疑似BUG',
      'known_bug': '🐛 已知BUG',
      'pending': '⚠️ 待确认',
      'manual_processing': '🟠 待人工处理',
    });
    expect(TC_VERDICT_COLORS).toEqual({
      suspected_bug: 'var(--r)', pending: 'var(--y)',
      known_bug: 'var(--b)', known_non_bug: 'var(--g)',
      manual_processing: 'var(--pl)',
    });
  });

  it('定性趋向标签、颜色与处置路径保持旧值', () => {
    expect(TC_DISPOSITION_LABELS).toEqual({
      product_issue: '产品问题', non_product_issue: '非产品问题', undetermined: '待定',
    });
    expect(TC_DISPOSITION_COLORS).toEqual({
      product_issue: 'var(--r)', non_product_issue: 'var(--g)', undetermined: 'var(--y)',
    });
    expect(TC_DISPOSITION_PATH).toEqual({
      product_issue: '提 issue', non_product_issue: '沉淀经验', undetermined: '提 issue',
    });
  });

  it('阶段标签、颜色、说明与覆盖集合完整', () => {
    expect(TC_STAGE_LABELS).toEqual({
      supplement: '可补充处理', queued: '待下发', ai_processing: 'AI 处理中',
      reject_fixing: '需重新指示', closed: '已闭环',
    });
    expect(TC_STAGE_COLORS.reject_fixing).toBe('#e05252');
    expect(TC_STAGE_COLORS.queued).toBe('var(--p)');
    expect(TC_STAGE_COLORS.ai_processing).toBe('#2f7fd6');
    expect(Object.keys(TC_STAGE_OWNER)).toHaveLength(7);
    expect([...TC_STAGE_OVERRIDES]).toEqual(['queued', 'ai_processing', 'reject_fixing', 'closed']);
  });

  it('TC_STATUS_LABELS 键值均为中文显示文案且共 12 项', () => {
    expect(Object.keys(TC_STATUS_LABELS)).toHaveLength(12);
    for (const [k, v] of Object.entries(TC_STATUS_LABELS)) expect(k).toBe(v);
    expect(TC_STATUS_LABELS['待人工处理']).toBe('待人工处理');
    expect(TC_STATUS_LABELS['待处理 · 未诊断']).toBe('待处理 · 未诊断');
    expect(TC_STATUS_LABELS['无需处理 · 诊断无结论']).toBe('无需处理 · 诊断无结论');
  });

  it('纠正状态与动作兜底标签保持旧值', () => {
    expect(TC_CORRECTION_STATUS_LABELS).toEqual({
      pending: '待下发', dispatched: '已下达', resolved: '已重查', dismissed: '已撤回',
    });
    expect(TC_CORRECTION_STATUS_COLORS).toEqual({
      pending: 'var(--y)', dispatched: 'var(--c)', resolved: 'var(--g)', dismissed: 'var(--t2)',
    });
    expect(TC_ACTION_LABELS_FALLBACK.diagnose).toBe('让AI重新诊断');
    expect(TC_ACTION_LABELS_FALLBACK.close_ignore).toBe('直接关闭');
    expect(Object.keys(TC_ACTION_LABELS_FALLBACK)).toHaveLength(9);
  });

  it('批量关闭放行阶段列表保持旧 5 项', () => {
    expect(TC_BULK_CLOSE_STAGES).toEqual([
      'review_pending_undiagnosed', 'review_pending_diagnosed',
      'supplement', 'approve_pending', 'reject_fixing',
    ]);
  });
});

describe('parseRaw 与异常类型/描述提取', () => {
  it('parseRaw 解析对象与 JSON 字符串', () => {
    expect(parseRaw('{"a":1}')).toEqual({ a: 1 });
    const obj = { x: 'y' };
    expect(parseRaw(obj)).toBe(obj);
  });

  it('parseRaw 对非法 JSON、空值与非对象统一返回空对象', () => {
    expect(parseRaw('not-json')).toEqual({});
    expect(parseRaw('')).toEqual({});
    expect(parseRaw(null)).toEqual({});
    expect(parseRaw(undefined)).toEqual({});
    expect(parseRaw('[1,2]')).toEqual({});
    expect(parseRaw(123)).toEqual({});
    expect(parseRaw(true)).toEqual({});
  });

  it('getAnomalyType 顶层 type 优先于 raw_data', () => {
    expect(getAnomalyType({ type: 'cpu', raw_data: '{"raw_log":{"type":"disk"}}' })).toBe('cpu');
  });

  it('getAnomalyType 操作日志依次兜底 type/otype/alert_type/action/api_type/object_type', () => {
    const wrap = (inner: TcRec) => ({ source: '操作日志', raw_data: JSON.stringify({ raw_log: inner }) });
    expect(getAnomalyType(wrap({ type: 't' }))).toBe('t');
    expect(getAnomalyType(wrap({ alert_type: 'at' }))).toBe('at');
    expect(getAnomalyType(wrap({ action: 'act' }))).toBe('act');
    expect(getAnomalyType(wrap({ api_type: 'api' }))).toBe('api');
    expect(getAnomalyType(wrap({ object_type: 'obj' }))).toBe('obj');
  });

  it('getAnomalyType 前台告警取 type/alert_type/object_type', () => {
    expect(getAnomalyType({ source: '前台告警', raw_data: '{"raw_alert":{"type":"alert-x"}}' })).toBe('alert-x');
    expect(getAnomalyType({ source: '前台告警', raw_data: '{"raw_alert":{"object_type":"vm"}}' })).toBe('vm');
  });

  it('getAnomalyType 专项检查取名称/name，其它来源为空串', () => {
    expect(getAnomalyType({ source: '专项检查', raw_data: '{"raw_check":{"名称":"巡检A"}}' })).toBe('巡检A');
    expect(getAnomalyType({ source: '专项检查', raw_data: '{"raw_check":{"name":"checkB"}}' })).toBe('checkB');
    expect(getAnomalyType({ source: '其他', raw_data: '{}' })).toBe('');
    expect(getAnomalyType({ source: '操作日志', raw_data: '{}' })).toBe('');
  });

  it('getAnomalyType 空项返回空串', () => {
    expect(getAnomalyType({})).toBe('');
    expect(getAnomalyType(null as unknown as TcRec)).toBe('');
  });

  it('getAnomalyDesc 顶层 description 优先，其次 all_descriptions 与 raw.description', () => {
    expect(getAnomalyDesc({ description: '直接描述' })).toBe('直接描述');
    expect(getAnomalyDesc({ raw_data: '{"all_descriptions":["第一条","第二条"]}' })).toBe('第一条');
    // 旧实现 (raw.all_descriptions || [])[0] 对字符串取的是首字符，保持等价
    expect(getAnomalyDesc({ raw_data: '{"all_descriptions":"单条"}' })).toBe('单');
    expect(getAnomalyDesc({ raw_data: '{"description":"兜底描述"}' })).toBe('兜底描述');
    expect(getAnomalyDesc({ raw_data: '{}' })).toBe('');
    expect(getAnomalyDesc(null as unknown as TcRec)).toBe('');
  });
});

describe('tcAnomalyBrief 摘要', () => {
  it('普通异常压缩空白并按默认 120 截断', () => {
    const long = 'x'.repeat(130);
    expect(tcAnomalyBrief({ description: '  a\n  b  ' })).toBe('a b');
    expect(tcAnomalyBrief({ description: long })).toBe('x'.repeat(120) + '…');
    expect(tcAnomalyBrief({ description: long }, 10)).toBe('x'.repeat(10) + '…');
  });

  it('专项检查生成 序号+名称+节点统计', () => {
    const item = {
      source: '专项检查',
      raw_data: JSON.stringify({
        raw_check: { 序号: 7, 名称: '存储巡检', nodes: [{ passed: false }, { passed: true }, { passed: false }] },
      }),
    };
    expect(tcAnomalyBrief(item)).toBe('#7 存储巡检 · 2/3 节点未通过');
  });

  it('专项检查缺序号/节点时省略对应片段，缺名称退回专项检查', () => {
    const noSeq = { source: '专项检查', raw_data: JSON.stringify({ raw_check: { 名称: '磁盘', nodes: [] } }) };
    expect(tcAnomalyBrief(noSeq)).toBe('磁盘');
    const bare = { source: '专项检查', raw_data: '{}' };
    expect(tcAnomalyBrief(bare)).toBe('专项检查');
  });

  it('tcAnomalyBrief 空项返回空串', () => {
    expect(tcAnomalyBrief(null as unknown as TcRec)).toBe('');
  });
});

describe('tcFactText 与 tcNodeFirstLine', () => {
  it('tcFactText 数组过滤空值并用斜杠连接', () => {
    expect(tcFactText(['a', null, '', 0, 'b'])).toBe('a / 0 / b');
    expect(tcFactText([])).toBe('');
  });

  it('tcFactText 对象展开键值，标量转字符串', () => {
    expect(tcFactText({ a: 'x', b: 2 })).toBe('a x；b 2');
    expect(tcFactText(12)).toBe('12');
    expect(tcFactText(null)).toBe('');
    expect(tcFactText(undefined)).toBe('');
    expect(tcFactText(false)).toBe('false');
  });

  it('tcNodeFirstLine 取 error 优先于 output 的第一行', () => {
    expect(tcNodeFirstLine({ error: '错误A', output: '输出B' })).toBe('错误A');
    expect(tcNodeFirstLine({ output: '\n  第一行 \n第二行' })).toBe('第一行');
  });

  it('tcNodeFirstLine 超长首行截 140 加省略号', () => {
    const long = 'z'.repeat(200);
    expect(tcNodeFirstLine({ output: long })).toBe('z'.repeat(140) + '…');
  });

  it('tcNodeFirstLine 空输出按 passed 区分无输出与通过', () => {
    expect(tcNodeFirstLine({ passed: false })).toBe('无输出');
    expect(tcNodeFirstLine({ passed: true })).toBe('通过');
    expect(tcNodeFirstLine({})).toBe('通过');
    expect(tcNodeFirstLine(null)).toBe('通过');
  });
});

describe('tcCountVerdicts / tcFormatNodes / tcFormatVersion', () => {
  it('tcCountVerdicts 按判定分布计数，未知与空判定归 pending', () => {
    const list: TcRec[] = [
      { verdict: 'suspected_bug' }, { verdict: 'pending' }, { verdict: 'known_bug' },
      { verdict: 'known_non_bug' }, { verdict: 'manual_processing' }, { verdict: 'weird' }, {},
    ];
    expect(tcCountVerdicts(list)).toEqual({
      suspected_bug: 1, pending: 3, known_bug: 1, known_non_bug: 1, manual_processing: 1,
    });
  });

  it('tcCountVerdicts 空入参返回全零', () => {
    expect(tcCountVerdicts(null)).toEqual({
      suspected_bug: 0, pending: 0, known_bug: 0, known_non_bug: 0, manual_processing: 0,
    });
    expect(tcCountVerdicts(undefined)).toEqual({
      suspected_bug: 0, pending: 0, known_bug: 0, known_non_bug: 0, manual_processing: 0,
    });
  });

  it('tcFormatNodes 最多展示 3 个节点再报数', () => {
    expect(tcFormatNodes([])).toBe('');
    expect(tcFormatNodes('1.2.3.4')).toBe('');
    expect(tcFormatNodes(null)).toBe('');
    expect(tcFormatNodes(['a', 'b'])).toBe('a、b');
    expect(tcFormatNodes(['a', 'b', 'c'])).toBe('a、b、c');
    expect(tcFormatNodes(['a', 'b', 'c', 'd', 'e'])).toBe('a、b、c 等 5 个');
  });

  it('tcFormatVersion 依次取 d.product_version、ctx.version、ctx.product_version', () => {
    expect(tcFormatVersion({ product_version: '1.0' }, { version: '2.0' })).toBe('1.0');
    expect(tcFormatVersion({}, { version: '2.0', product_version: '3.0' })).toBe('2.0');
    expect(tcFormatVersion({}, { product_version: '3.0' })).toBe('3.0');
    expect(tcFormatVersion({}, null)).toBe('');
    expect(tcFormatVersion({})).toBe('');
  });
});

describe('时间与套件运行文案', () => {
  it('tcFmtShortTime 输出本地时区 MM-DD HH:mm', () => {
    const d = new Date(2026, 10, 23, 21, 4, 5);
    const input = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    expect(tcFmtShortTime(input)).toBe(`${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(21)}:${pad2(4)}`);
  });

  it('tcFmtShortTime 非法值与空值原样返回', () => {
    expect(tcFmtShortTime('not-a-date')).toBe('not-a-date');
    expect(tcFmtShortTime('')).toBe('');
    expect(tcFmtShortTime(null)).toBe('');
  });

  it('tcFmtBuildTime 保留秒，非法值与空值原样返回', () => {
    const d = new Date(2026, 0, 2, 3, 4, 5);
    const input = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
    expect(tcFmtBuildTime(input)).toBe(`${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(3)}:${pad2(4)}:${pad2(5)}`);
    expect(tcFmtBuildTime('bad')).toBe('bad');
    expect(tcFmtBuildTime(undefined)).toBe('');
  });

  it('tcSuiteRunningText 识别两种运行字段，其它为非运行', () => {
    expect(tcSuiteRunningText({ vstone_running: true })).toBe('运行中');
    expect(tcSuiteRunningText({ vstone_runc_running: true })).toBe('运行中');
    expect(tcSuiteRunningText({})).toBe('未运行');
    expect(tcSuiteRunningText(null)).toBe('');
    expect(tcSuiteRunningText('x')).toBe('');
  });
});

describe('tcCanBulkClose 与 tcPruneSelection', () => {
  const row = (stage: string, extra: TcRec = {}, id: unknown = 'a1'): TcRec => ({
    id, item: { stage }, ...extra,
  });

  it('待人工处理（no_review + manual_processing）可批量关闭', () => {
    expect(tcCanBulkClose(row('no_review', { verdict: 'manual_processing' }))).toBe(true);
  });

  it('普通 no_review 不可批量关闭', () => {
    expect(tcCanBulkClose(row('no_review', { verdict: 'known_non_bug' }))).toBe(false);
    expect(tcCanBulkClose(row('no_review'))).toBe(false);
  });

  it('待处理阶段（审核/补充/批准/驳回修复）可批量关闭', () => {
    for (const stage of TC_BULK_CLOSE_STAGES) {
      expect(tcCanBulkClose(row(stage))).toBe(true);
    }
  });

  it('已闭环、排队、执行中不可批量关闭，空项不可', () => {
    expect(tcCanBulkClose(row('closed'))).toBe(false);
    expect(tcCanBulkClose(row('queued'))).toBe(false);
    expect(tcCanBulkClose(row('ai_processing'))).toBe(false);
    expect(tcCanBulkClose(null as unknown as TcRec)).toBe(false);
  });

  it('审核行处于处理中时不可批量关闭', () => {
    const r = row('supplement', {}, 'x1');
    expect(tcCanBulkClose(r, { x1: { id: 1, processing_state: 'processing' } })).toBe(false);
    expect(tcCanBulkClose(r, { x1: [{ id: 1, processing_state: 'done' }] })).toBe(true);
  });

  it('tcPruneSelection 移除本轮不可关闭的勾选、保留跨页 id 且不改入参', () => {
    const selected = new Set<string | number>(['a', 'b', 'other-page']);
    const rows: TcRec[] = [
      { id: 'a', item: { stage: 'supplement' } },
      { id: 'b', item: { stage: 'closed' } },
    ];
    const out = tcPruneSelection(selected, rows);
    expect([...out].sort()).toEqual(['a', 'other-page']);
    expect(selected.size).toBe(3);
    expect(tcPruneSelection(new Set<string | number>(), rows).size).toBe(0);
    const reviewed = new Set<string | number>(['a']);
    expect(tcPruneSelection(reviewed, rows, { a: { processing_state: 'processing' } }).size).toBe(0);
  });
});

describe('审核/纠正记录查询与证据链', () => {
  it('tcReviewOf 数组取最后一条，空数组与缺失返回 null', () => {
    const rv1 = { id: 1, status: 'pending' };
    const rv2 = { id: 2, status: 'approved' };
    expect(tcReviewOf('a', { a: [rv1, rv2] })).toBe(rv2);
    expect(tcReviewOf('a', { a: rv1 })).toBe(rv1);
    expect(tcReviewOf('a', { a: [] })).toBeNull();
    expect(tcReviewOf('a', {})).toBeNull();
    expect(tcReviewOf(123, { 123: rv1 })).toBe(rv1);
  });

  it('tcCorrectionOf 命中返回纠正行，缺失/空值返回 null', () => {
    const corr = { id: 9, status: 'pending' };
    expect(tcCorrectionOf('a', { a: corr })).toBe(corr);
    expect(tcCorrectionOf('a', {})).toBeNull();
    expect(tcCorrectionOf('a', { a: null })).toBeNull();
    expect(tcCorrectionOf(7, { 7: corr })).toBe(corr);
  });

  it('tcEvidenceList 兼容数组、JSON 数组字符串与非法值', () => {
    expect(tcEvidenceList(['e1'])).toEqual(['e1']);
    expect(tcEvidenceList('["e1","e2"]')).toEqual(['e1', 'e2']);
    expect(tcEvidenceList('{"a":1}')).toEqual([]);
    expect(tcEvidenceList('bad-json')).toEqual([]);
    expect(tcEvidenceList('')).toEqual([]);
    expect(tcEvidenceList(null)).toEqual([]);
  });
});

describe('动作目录与动作解析', () => {
  const catalog: TcRec = {
    reviewVerdict: 'pending',
    stageActions: { supplement: ['diagnose', 'close_ignore'], queued: [], bad: 'x' },
    actions: [
      { key: 'diagnose', label: '重新诊断' },
      { key: 'close_ignore', label: '' },
    ],
  };

  it('tcStageActions 按阶段取动作，目录缺省或字段非法返回空数组', () => {
    expect(tcStageActions('supplement', catalog)).toEqual(['diagnose', 'close_ignore']);
    expect(tcStageActions('queued', catalog)).toEqual([]);
    expect(tcStageActions('bad', catalog)).toEqual([]);
    expect(tcStageActions('closed', catalog)).toEqual([]);
    expect(tcStageActions('supplement', null)).toEqual([]);
  });

  it('tcActionLabel 目录优先、空标签回落兜底、未知动作返回 key', () => {
    expect(tcActionLabel('diagnose', catalog)).toBe('重新诊断');
    expect(tcActionLabel('close_ignore', catalog)).toBe('直接关闭');
    expect(tcActionLabel('diagnose', null)).toBe('让AI重新诊断');
    expect(tcActionLabel('unknown_act', catalog)).toBe('unknown_act');
  });

  it('tcParseActions 兼容空值、数组、单串与 JSON 数组字符串', () => {
    expect(tcParseActions(null)).toEqual([]);
    expect(tcParseActions(undefined)).toEqual([]);
    expect(tcParseActions('  ')).toEqual([]);
    expect(tcParseActions(['a', '', 1, 'b'])).toEqual(['a', 'b']);
    expect(tcParseActions('diagnose')).toEqual(['diagnose']);
    expect(tcParseActions('["diagnose","close_ignore"]')).toEqual(['diagnose', 'close_ignore']);
  });

  it('tcParseActions 非法 JSON 字符串或非数组 JSON 返回空数组', () => {
    expect(tcParseActions('[broken')).toEqual([]);
    expect(tcParseActions('[1,2]')).toEqual([]);
    expect(tcParseActions('{"a":1}')).toEqual(['{"a":1}']);
  });

  it('tcDescribeActions 空返回横杠，单个给名称，多个带序号箭头串联', () => {
    expect(tcDescribeActions([], catalog)).toBe('-');
    expect(tcDescribeActions(null, catalog)).toBe('-');
    expect(tcDescribeActions('diagnose', catalog)).toBe('重新诊断');
    expect(tcDescribeActions(['diagnose', 'submit_issue'], catalog)).toBe('1) 重新诊断 → 2) submit_issue');
    // 目录命中但 label 为空时旧实现原样返回空串；目录缺失时原样返回 key
    expect(tcDescribeActions('close_ignore', catalog)).toBe('');
    expect(tcDescribeActions('submit_issue', null)).toBe('submit_issue');
  });
});

describe('tcHasDisposition / tcReviewSettled / tcCanCorrect', () => {
  it('tcHasDisposition 仅非空字符串（去空白）为真', () => {
    expect(tcHasDisposition({ disposition: 'product_issue' })).toBe(true);
    expect(tcHasDisposition({ disposition: ' undetermined ' })).toBe(true);
    expect(tcHasDisposition({ disposition: '' })).toBe(false);
    expect(tcHasDisposition({ disposition: '   ' })).toBe(false);
    expect(tcHasDisposition({})).toBe(false);
    expect(tcHasDisposition(null as unknown as TcRec)).toBe(false);
  });

  it('tcReviewSettled 仅已裁决且执行状态完结为真', () => {
    expect(tcReviewSettled({ status: 'approved', processing_state: 'done' })).toBe(true);
    expect(tcReviewSettled({ status: 'rejected', processing_state: 'not_required' })).toBe(true);
    expect(tcReviewSettled({ status: 'approved', processing_state: 'failed' })).toBe(false);
    expect(tcReviewSettled({ status: 'approved', processing_state: 'pending' })).toBe(false);
    expect(tcReviewSettled({ status: 'pending', processing_state: 'done' })).toBe(false);
    expect(tcReviewSettled({ status: 'superseded', processing_state: 'done' })).toBe(false);
    expect(tcReviewSettled(null)).toBe(false);
  });

  it('tcCanCorrect reviewVerdict 无 disposition 时可纠正', () => {
    const item: TcRec = { id: 'a', verdict: 'pending' };
    expect(tcCanCorrect(item, {}, null)).toBe(true);
  });

  it('tcCanCorrect reviewVerdict 有 disposition 但无审核行时可纠正', () => {
    const item: TcRec = { id: 'a', verdict: 'pending', disposition: 'product_issue' };
    expect(tcCanCorrect(item, {}, null)).toBe(true);
  });

  it('tcCanCorrect reviewVerdict 有审核行时仅已完结可纠正', () => {
    const item: TcRec = { id: 'a', verdict: 'pending', disposition: 'product_issue' };
    expect(tcCanCorrect(item, { a: { status: 'pending', processing_state: 'not_required' } }, null)).toBe(false);
    expect(tcCanCorrect(item, { a: { status: 'approved', processing_state: 'processing' } }, null)).toBe(false);
    expect(tcCanCorrect(item, { a: { status: 'approved', processing_state: 'done' } }, null)).toBe(true);
    expect(tcCanCorrect(item, { a: [{ id: 1, status: 'rejected', processing_state: 'done' }] }, null)).toBe(true);
  });

  it('tcCanCorrect 非 reviewVerdict 按 correctableVerdicts 兜底名单放行', () => {
    expect(tcCanCorrect({ verdict: 'suspected_bug' }, {}, null)).toBe(true);
    expect(tcCanCorrect({ verdict: 'known_bug' }, {}, null)).toBe(true);
    expect(tcCanCorrect({ verdict: 'known_non_bug' }, {}, null)).toBe(true);
    expect(tcCanCorrect({ verdict: 'manual_processing' }, {}, null)).toBe(true);
    expect(tcCanCorrect({ verdict: 'unknown' }, {}, null)).toBe(false);
    expect(tcCanCorrect({}, {}, null)).toBe(false);
  });

  it('tcCanCorrect 使用目录的自定义 reviewVerdict 与 correctableVerdicts', () => {
    const catalog: TcRec = { reviewVerdict: 'to_review', correctableVerdicts: ['suspected_bug'] };
    expect(tcCanCorrect({ verdict: 'to_review' }, {}, catalog)).toBe(true);
    expect(tcCanCorrect({ verdict: 'suspected_bug' }, {}, catalog)).toBe(true);
    expect(tcCanCorrect({ verdict: 'known_bug' }, {}, catalog)).toBe(false);
    // correctableVerdicts 非数组时按默认名单兜底
    expect(tcCanCorrect({ verdict: 'known_bug' }, {}, { reviewVerdict: 'pending', correctableVerdicts: 'x' })).toBe(true);
  });

  it('tcCanCorrect 空项返回 false', () => {
    expect(tcCanCorrect(null as unknown as TcRec, {}, null)).toBe(false);
  });
});

describe('tcReviewBuckets 三分类计数', () => {
  const row = (id: string, stage: string, extra: TcRec = {}): TcRec => ({
    id, item: { stage }, ...extra,
  });

  it('closed 优先归 done，即使审核行仍 pending', () => {
    const res = tcReviewBuckets(
      [row('a', 'closed'), row('b', 'closed')],
      { a: { status: 'pending' }, b: [{ status: 'approved', processing_state: 'processing' }] },
    );
    expect(res).toEqual({ pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 2 });
  });

  it('ai_processing 阶段或审核行 processing 归 processing', () => {
    const res = tcReviewBuckets(
      [row('a', 'ai_processing'), row('b', 'supplement')],
      { b: { status: 'approved', processing_state: 'processing' } },
    );
    expect(res.processing).toBe(2);
    expect(res.pending).toBe(0);
  });

  it('no_review 非 manual 归 done，manual 归 pending 并按是否下发拆 untouched/followup', () => {
    const res = tcReviewBuckets(
      [
        row('a', 'no_review', { verdict: 'known_non_bug' }),
        row('b', 'no_review', { verdict: 'manual_processing' }),
        row('c', 'no_review', { verdict: 'manual_processing', dispatched: true }),
      ],
      {},
    );
    expect(res).toEqual({ pending: 2, untouched: 1, followup: 1, queued: 0, processing: 0, done: 1 });
  });

  it('queued 阶段归 pending 且计 queued', () => {
    const res = tcReviewBuckets([row('a', 'queued')], {});
    expect(res).toEqual({ pending: 1, untouched: 0, followup: 0, queued: 1, processing: 0, done: 0 });
  });

  it('review_pending_diagnosed 已裁决未入批归 pending 且计 queued', () => {
    const res = tcReviewBuckets(
      [row('a', 'review_pending_diagnosed'), row('b', 'review_pending_diagnosed')],
      {
        a: { status: 'approved', processing_state: 'done' },
        b: { status: 'rejected', processing_state: 'not_required' },
      },
    );
    expect(res).toEqual({ pending: 2, untouched: 0, followup: 0, queued: 2, processing: 0, done: 0 });
  });

  it('已裁决但挂了批次/仍在待审的条目不算 queued，按是否下发拆 untouched/followup', () => {
    const res = tcReviewBuckets(
      [
        row('a', 'review_pending_diagnosed', { dispatched: true }),
        row('b', 'supplement'),
      ],
      { a: { status: 'approved', batch_id: 9 }, b: { status: 'pending' } },
    );
    expect(res).toEqual({ pending: 2, untouched: 1, followup: 1, queued: 0, processing: 0, done: 0 });
  });

  it('空入参全部为 0', () => {
    expect(tcReviewBuckets([], {})).toEqual({
      pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 0,
    });
  });
});

describe('tcReviewCounts 审核下发计数', () => {
  const row = (id: string, stage: string, extra: TcRec = {}): TcRec => ({
    id, item: { stage }, ...extra,
  });

  it('closed 与 no_review 分别计入 closed/skipped，且不再计入 pending', () => {
    const res = tcReviewCounts(
      [row('a', 'closed'), row('b', 'no_review')],
      { a: { status: 'pending' }, b: [{ status: 'approved', processing_state: 'pending' }] },
      {},
      0,
    );
    expect(res.done).toBe(2);
    expect(res.closed).toBe(1);
    expect(res.skipped).toBe(1);
    expect(res.pending).toBe(0);
    expect(res.dispatchable).toBe(0);
  });

  it('no_review 非 manual 也按 skipped 计 done', () => {
    const res = tcReviewCounts([row('a', 'no_review', { verdict: 'known_bug' })], {}, {}, 0);
    expect(res.done).toBe(1);
    expect(res.skipped).toBe(1);
  });

  it('无审核行按条目阶段计数：ai_processing 处理中、queued 不计、其余待处理', () => {
    const res = tcReviewCounts(
      [row('a', 'ai_processing'), row('b', 'queued'), row('c', 'supplement'), row('d', 'reject_fixing')],
      {},
      {},
      2,
    );
    expect(res.processing).toBe(1);
    expect(res.pending).toBe(2);
    expect(res.dispatchable).toBe(0);
    expect(res.v2).toBe(2);
  });

  it('有审核行按 pending/processing/done 优先级计数', () => {
    const res = tcReviewCounts(
      [row('a', 'supplement'), row('b', 'supplement'), row('c', 'supplement')],
      {
        a: { status: 'pending' },
        b: { status: 'approved', processing_state: 'processing' },
        c: { status: 'approved', processing_state: 'done' },
      },
      {},
      0,
    );
    expect(res).toMatchObject({ pending: 1, processing: 1, done: 1, dispatchable: 0 });
  });

  it('已裁决未挂批次计 dispatchable，投递失败计入 undelivered', () => {
    const res = tcReviewCounts(
      [row('a', 'supplement'), row('b', 'supplement'), row('c', 'supplement')],
      {
        a: { status: 'approved', processing_state: 'pending' },
        b: { status: 'rejected', processing_state: 'pending', delivery_status: 'failed' },
        c: { status: 'approved', processing_state: 'pending', batch_id: 5 },
      },
      {},
      0,
    );
    expect(res.dispatchable).toBe(2);
    expect(res.undelivered).toBe(1);
    expect(res.done).toBe(0);
  });

  it('已下发阶段 ai_processing 的已裁决条目计 processing 不计 dispatchable', () => {
    const res = tcReviewCounts(
      [row('a', 'ai_processing')],
      { a: { status: 'approved', processing_state: 'pending' } },
      {},
      0,
    );
    expect(res.processing).toBe(1);
    expect(res.dispatchable).toBe(0);
  });

  it('dispatchable 与 v2 允许重叠计数', () => {
    const res = tcReviewCounts(
      [row('a', 'supplement')],
      { a: { status: 'approved', processing_state: 'pending' } },
      {},
      3,
    );
    expect(res.dispatchable).toBe(1);
    expect(res.v2).toBe(3);
  });

  it('纠正行 pending 且未挂批次计入 corrections，其它状态不计', () => {
    const res = tcReviewCounts(
      [row('a', 'supplement'), row('b', 'supplement'), row('c', 'supplement'), row('d', 'supplement')],
      {},
      {
        a: { status: 'pending' },
        b: { status: 'pending', batch_id: 2 },
        c: { status: 'resolved' },
        d: { status: 'dispatched' },
      },
      0,
    );
    expect(res.corrections).toBe(1);
  });

  it('空列表时所有计数为 0 且保留 v2', () => {
    expect(tcReviewCounts([], {}, {}, 4)).toEqual({
      pending: 0, dispatchable: 0, processing: 0, done: 0, closed: 0,
      skipped: 0, undelivered: 0, corrections: 0, v2: 4,
    });
  });
});

describe('tcStatusText / tcStageOf / tcFollowupTag / tcVerdictOf', () => {
  const row = (stage: string, extra: TcRec = {}, itemExtra: TcRec = {}): TcRec => ({
    id: 'a', item: { stage, ...itemExtra }, ...extra,
  });

  it('tcStatusText 对执行/终态阶段直接显示阶段中文', () => {
    expect(tcStatusText(row('queued'))).toBe('待下发');
    expect(tcStatusText(row('ai_processing'))).toBe('AI 处理中');
    expect(tcStatusText(row('reject_fixing'))).toBe('需重新指示');
    expect(tcStatusText(row('closed'))).toBe('已闭环');
  });

  it('tcStatusText 对未知覆盖阶段原样返回 stage', () => {
    // 非覆盖、无 item 组合阶段时由两个维度组合兜底
    expect(tcStatusText(row('weird', {}, { process_state: 'pending', diagnose_state: 'none' }))).toBe('待处理 · 未诊断');
  });

  it('tcStatusText 无 stage / 非对象返回空串', () => {
    expect(tcStatusText({ id: 1 })).toBe('');
    expect(tcStatusText({ item: {} })).toBe('');
    expect(tcStatusText(null as unknown as TcRec)).toBe('');
  });

  it('tcStatusText 待人工处理显示专属文案而不是无需处理', () => {
    expect(tcStatusText(row('no_review', { verdict: 'manual_processing' }))).toBe('待人工处理');
  });

  it('tcStatusText 组合两个维度并回退非法取值', () => {
    expect(tcStatusText(row('review_pending_diagnosed', {}, { process_state: 'pending', diagnose_state: 'settled' })))
      .toBe('待处理 · 诊断有结论');
    expect(tcStatusText(row('review_pending_undiagnosed', {}, { process_state: 'none_needed', diagnose_state: 'undetermined' })))
      .toBe('无需处理 · 诊断无结论');
    expect(tcStatusText(row('supplement', {}, { process_state: 'bad', diagnose_state: 'bad' })))
      .toBe('待处理 · 未诊断');
  });

  it('tcStageOf 读取 item.stage，缺失返回空串', () => {
    expect(tcStageOf({ item: { stage: 'queued' } })).toBe('queued');
    expect(tcStageOf({ item: {} })).toBe('');
    expect(tcStageOf({})).toBe('');
    expect(tcStageOf(null as unknown as TcRec)).toBe('');
  });

  it('tcFollowupTag 无 item 返回空串', () => {
    expect(tcFollowupTag({ id: 'a' })).toBe('');
    expect(tcFollowupTag(null as unknown as TcRec)).toBe('');
  });

  it('tcFollowupTag 待人工处理按是否下发拆分未处理/待跟进', () => {
    expect(tcFollowupTag(row('no_review', { verdict: 'manual_processing' }))).toBe('未处理');
    expect(tcFollowupTag(row('no_review', { verdict: 'manual_processing', dispatched: true }))).toBe('待跟进');
  });

  it('tcFollowupTag 已裁决未入批显示待下发', () => {
    const r = row('review_pending_diagnosed', { dispatched: true });
    expect(tcFollowupTag(r, { a: { status: 'approved', processing_state: 'done' } })).toBe('待下发');
    expect(tcFollowupTag(r, { a: { status: 'rejected', processing_state: 'not_required' } })).toBe('待下发');
  });

  it('tcFollowupTag 已裁决已入批或待审时按是否下发拆未处理/待跟进', () => {
    const r = row('review_pending_diagnosed');
    expect(tcFollowupTag(r, { a: { status: 'approved', batch_id: 1 } })).toBe('未处理');
    expect(tcFollowupTag(r, { a: { status: 'pending' } })).toBe('未处理');
    const d = row('review_pending_diagnosed', { dispatched: true });
    expect(tcFollowupTag(d, { a: { status: 'pending' } })).toBe('待跟进');
    expect(tcFollowupTag(d, {})).toBe('待跟进');
  });

  it('tcFollowupTag approve_pending 按是否下发拆未处理/待跟进，其它阶段为空', () => {
    expect(tcFollowupTag(row('approve_pending'))).toBe('未处理');
    expect(tcFollowupTag(row('approve_pending', { dispatched: true }))).toBe('待跟进');
    expect(tcFollowupTag(row('supplement'))).toBe('');
    expect(tcFollowupTag(row('closed'))).toBe('');
  });

  it('tcVerdictOf 优先 item.item.verdict，缺失回退顶层 verdict', () => {
    expect(tcVerdictOf({ item: { verdict: 'suspected_bug' }, verdict: 'known_bug' })).toBe('suspected_bug');
    expect(tcVerdictOf({ verdict: 'known_bug' })).toBe('known_bug');
    expect(tcVerdictOf({ item: { verdict: '' }, verdict: 'pending' })).toBe('pending');
    expect(tcVerdictOf({})).toBe('');
    expect(tcVerdictOf(null as unknown as TcRec)).toBe('');
  });
});

describe('tcPreviewVerdict / tcSpecialCheckMeta / tcProcessTip / tcInFlightState', () => {
  it('tcPreviewVerdict 未裁决与驳回', () => {
    expect(tcPreviewVerdict(null)).toEqual({ text: '未裁决', color: 'var(--t2)' });
    expect(tcPreviewVerdict({ status: 'rejected' })).toEqual({ text: '驳回·重查', color: 'var(--r)' });
  });

  it('tcPreviewVerdict 通过时按动作判定重查/提 issue/沉淀经验', () => {
    expect(tcPreviewVerdict({ status: 'approved' }, [{ action: 'diagnose' }]))
      .toEqual({ text: '通过·重查', color: 'var(--y)' });
    expect(tcPreviewVerdict({ status: 'approved' }, [{ action: 'submit_issue' }]))
      .toEqual({ text: '通过·提 issue', color: 'var(--g)' });
    expect(tcPreviewVerdict({ status: 'approved' }, [{ action: 'submit_exp' }]))
      .toEqual({ text: '通过·沉淀经验', color: 'var(--g)' });
    expect(tcPreviewVerdict({ status: 'approved' }, [{ action: 'submit_issue' }, { action: 'gen_exp_draft' }]))
      .toEqual({ text: '通过·提 issue+经验', color: 'var(--g)' });
  });

  it('tcPreviewVerdict 无动作可看时退回 disposition 与无需处理', () => {
    expect(tcPreviewVerdict({ status: 'approved', disposition: 'non_product_issue' }))
      .toEqual({ text: '通过·沉淀经验', color: 'var(--g)' });
    expect(tcPreviewVerdict({ status: 'approved', disposition: 'product_issue' }))
      .toEqual({ text: '通过·提 issue', color: 'var(--g)' });
    expect(tcPreviewVerdict({ status: 'approved', disposition: 'undetermined' }))
      .toEqual({ text: '通过·无需处理', color: 'var(--t2)' });
  });

  it('tcSpecialCheckMeta 生成 序号+名称 标签并识别可修改', () => {
    const item: TcRec = {
      source: '专项检查',
      raw_data: JSON.stringify({ raw_check: { 序号: 3, 名称: '内核参数检查' } }),
    };
    expect(tcSpecialCheckMeta(item, '专项检查')).toEqual({ label: '#3 内核参数检查', modify: true });
    expect(tcSpecialCheckMeta(item, '其他')).toEqual({ label: '#3 内核参数检查', modify: true });
    expect(tcSpecialCheckMeta({ raw_data: JSON.stringify({ raw_log: { 序号: 5, 名称: '日志' } }) }, '操作日志'))
      .toEqual({ label: '#5 日志', modify: false });
  });

  it('tcSpecialCheckMeta 缺序号/名称时回退 id/name 与默认标签', () => {
    expect(tcSpecialCheckMeta({ raw_data: JSON.stringify({ id: 8, name: '巡检X' }) }, '专项检查'))
      .toEqual({ label: '#8 巡检X', modify: true });
    expect(tcSpecialCheckMeta({ raw_data: '{}' }, '专项检查')).toEqual({ label: '专项检查', modify: true });
    expect(tcSpecialCheckMeta({ source: '前台告警', raw_data: '{}' }, '前台告警'))
      .toEqual({ label: '专项检查', modify: false });
  });

  it('tcProcessTip 按处理状态生成悬停说明', () => {
    expect(tcProcessTip({ processing_state: 'failed', process_error: '超时' })).toBe('处理失败：超时');
    expect(tcProcessTip({ processing_state: 'failed', process_error: '' })).toBe('处理失败：未知原因');
    expect(tcProcessTip({ processing_state: 'done', processed_at: '2026-01-01', result_summary: '已提 issue' }))
      .toBe('已处理完成\n完成时间：2026-01-01\n产出：\n已提 issue');
    expect(tcProcessTip({ processing_state: 'done' })).toBe('已处理完成');
    expect(tcProcessTip({ processing_state: 'processing' })).toBe('执行机正在按处置路径处理，完成后会自动更新');
    expect(tcProcessTip({ processing_state: 'pending' })).toBe('已裁决，等待随批次下发给执行机');
    expect(tcProcessTip({ processing_state: 'not_required' })).toBe('');
    expect(tcProcessTip(null as unknown as TcRec)).toBe('');
  });

  it('tcInFlightState 识别在途动作：queued 可撤销、running 不可，cancelled 被忽略', () => {
    expect(tcInFlightState({ item: {} })).toEqual({ active: false, canUndo: false });
    expect(tcInFlightState({ item: { stage: 'queued', actions: [{ state: 'queued' }] } }))
      .toEqual({ active: true, canUndo: true });
    expect(tcInFlightState({ item: { stage: 'ai_processing', actions: [{ state: 'running' }] } }))
      .toEqual({ active: true, canUndo: false });
    expect(tcInFlightState({ item: { stage: 'ai_processing', actions: [{ state: 'cancelled' }, { state: 'diagnosed' }] } }))
      .toEqual({ active: false, canUndo: false });
    expect(tcInFlightState({ item: { stage: 'ai_processing', actions: [{ state: 'cancelled' }] } }))
      .toEqual({ active: false, canUndo: false });
  });
});
