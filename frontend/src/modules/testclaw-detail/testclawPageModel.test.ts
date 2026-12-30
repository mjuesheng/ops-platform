/**
 * AI 运维详情页页面模型测试。
 * 覆盖旧静态/接口测试中页面侧口径：
 * - testclaw_bulk_close（勾选范围与 closeMany 放行条件一致）
 * - testclaw_detail_status3（与后端 computeStageCounts 同口径的状态分桶）
 * - testclaw_detail_cluster_ip（页头/环境字段集群 IP 优先取记录）
 * - testclaw_rerun / testclaw_rerun_refresh_timer（前端载荷/校验/延迟刷新守卫）
 * - testclaw_detail_regressions（详情响应解析/渲染分支/空态容错）
 */
import { describe, expect, it } from 'vitest';
import { TC_DETAIL_PAGE_SIZE, getAnomalyType } from './testclawDetailModel';
import {
  TC_RERUN_REFRESH_DELAY,
  tcBarStats,
  tcBatchHistoryVm,
  tcBatchIdFromParams,
  tcBatchProgressVm,
  tcBatchSettled,
  tcBulkCloseConfirmText,
  tcBulkCloseIds,
  tcBulkCloseOutcome,
  tcBulkClosePayload,
  tcColumnFilterLabels,
  tcColumnFilterOptions,
  tcConfirmNext,
  tcConfirmParse,
  tcCorrectionBadge,
  tcCscRawVm,
  tcDefaultTableState,
  tcDetailQuery,
  tcDetailQueryString,
  tcDispatchPreviewItems,
  tcDispatchTotal,
  tcEnvFields,
  tcEnvToggleText,
  tcErrorMsgVm,
  tcFailedV2Batch,
  tcFindBatch,
  tcGetRowValue,
  tcHeaderCheckboxState,
  tcHeaderInfo,
  tcHeaderStatus,
  tcHighlightHtml,
  tcHasClosableRows,
  tcObjectText,
  tcPageClosableRows,
  tcParseActionCatalog,
  tcParseBatches,
  tcParseCorrections,
  tcParseDetailResponse,
  tcParseRawReport,
  tcParseReviews,
  tcPendingCorrections,
  tcPendingLists,
  tcPickLastBatch,
  tcPickSessionThreadId,
  tcQueuedV2Actions,
  tcQueuedV2Count,
  tcRenderCellHtml,
  tcRenderCheckboxCellHtml,
  tcRenderDispositionCell,
  tcRenderOpsCellHtml,
  tcRenderStatusCell,
  tcResetSmartTableHost,
  tcRerunLabels,
  tcRerunMissingIdText,
  tcRerunMode,
  tcRerunParse,
  tcRerunPayload,
  tcRerunSuccessToast,
  tcReviewBarVm,
  tcRowAction,
  tcShouldRunRerunRefresh,
  tcShouldScheduleRerunRefresh,
  tcSummaryBarSegments,
  tcSummaryVm,
  tcTableColumns,
  tcTogglePageSelection,
  tcEnhanceRows,
  tcNormalizeTableState,
  tcPruneSelectionIds,
} from './testclawPageModel';
import type { TcRec } from './tcTypes';

function row(over: TcRec = {}): TcRec {
  return { id: 1, ...over };
}

function ctxDetail(ctx: TcRec, extra: TcRec = {}): TcRec {
  return { id: 10, raw_report: { env_context: ctx }, ...extra };
}

describe('页头状态与环境上下文', () => {
  it('ai_processing 状态优先，不被执行时间推导覆盖', () => {
    const st = tcHeaderStatus({
      env_status: 'ai_processing',
      raw_report: { env_context: { test_execution_time: { execution_end: '2026-01-01 10:00:00' } } },
    });
    expect(st.text).toBe('AI 处理中');
    expect(st.color).toBe('var(--c)');
  });

  it('执行结束时间推成已完成，开始时间推成进行中', () => {
    expect(tcHeaderStatus(ctxDetail({
      test_execution_time: { execution_end: '2026-01-01 10:00:00' },
    })).text).toBe('已完成');
    expect(tcHeaderStatus(ctxDetail({
      test_execution_time: { execution_start: '2026-01-01 10:00:00' },
    })).text).toBe('进行中');
  });

  it('有报告时间或总数为正时兜底为已完成，未知状态原样显示', () => {
    expect(tcHeaderStatus({ env_status: 'queued', report_time: '2026-01-01 10:00:00' }).text).toBe('已完成');
    expect(tcHeaderStatus({ env_status: 'weird' }).text).toBe('weird');
    expect(tcHeaderStatus({ env_status: 'weird' }).color).toBe('var(--t2)');
  });

  it('raw_report 为非法 JSON 时容错返回空对象', () => {
    expect(tcParseRawReport({ raw_report: '{bad' })).toEqual({});
    expect(tcParseRawReport({ raw_report: null })).toEqual({});
  });

  it('页头信息：环境名优先 env_context.env_name，群集 IP 优先记录字段', () => {
    const info = tcHeaderInfo(ctxDetail({ env_name: 'ctx 环境', cluster_ip: '10.0.0.9' }, {
      id: 42,
      env_name: '记录环境',
      cluster_ip: '10.0.0.1',
      confirm_status: 'confirmed',
    }));
    expect(info.idText).toBe('ID: 42');
    expect(info.envName).toBe('ctx 环境');
    expect(info.confirmed).toBe(true);
    expect(tcHeaderInfo({ id: 1, env_name: '记录环境' }).envName).toBe('记录环境');
    expect(tcHeaderInfo({ id: 1 }).envName).toBe('-');
  });

  it('环境详情白名单：不透传明文凭据字段', () => {
    const fields = tcEnvFields(ctxDetail({
      env_type: 'HCI',
      cluster_ip: '10.0.0.1',
      ssh_password: 'secret',
      frontend_password: 'pwd',
      sftp_config: { password: 'x' },
      nodes: ['1.1.1.1', '2.2.2.2'],
    }, { cluster_ip: '10.0.0.9' }));
    expect(fields.map(f => f.label)).toEqual(['环境类型', '集群IP', '节点', '测试套']);
    expect(fields[1].value).toBe('10.0.0.9');
    expect(fields[2].value).toBe('1.1.1.1、2.2.2.2');
    expect(fields[3].value).toBe('未运行');
    expect(JSON.stringify(fields)).not.toContain('secret');
  });

  it('环境详情超过 60 字或含换行独占一行', () => {
    const fields = tcEnvFields(ctxDetail({ init_ip: '10.0.0.1', master_ip: 'line1\nline2' }));
    expect(fields.find(f => f.label === '初始IP')?.wide).toBe(false);
    expect(fields.find(f => f.label === '主节点IP')?.wide).toBe(true);
  });

  it('环境详情为空时返回空数组', () => {
    expect(tcEnvFields({})).toEqual([]);
    expect(tcEnvFields({ raw_report: { env_context: {} } })).toEqual([]);
  });

  it('环境详情缺少测试套运行字段时仍显示未运行（对齐旧实现）', () => {
    const fields = tcEnvFields(ctxDetail({ env_type: 'HCI' }));
    expect(fields.find(f => f.label === '测试套')?.value).toBe('未运行');
    const explicit = tcEnvFields(ctxDetail({ test_suite_running: {} }));
    expect(explicit.find(f => f.label === '测试套')?.value).toBe('未运行');
  });

  it('环境详情 raw_report.env_context 为 JSON 字符串时解析', () => {
    const fields = tcEnvFields({
      id: 1,
      raw_report: { env_context: '{"env_type":"HCI","init_ip":"10.0.0.2"}' },
    });
    expect(fields.find(f => f.label === '环境类型')?.value).toBe('HCI');
    expect(fields.find(f => f.label === '初始IP')?.value).toBe('10.0.0.2');
    expect(fields.find(f => f.label === '测试套')?.value).toBe('未运行');
  });

  it('测试套运行状态与版本字段兜底', () => {
    const fields = tcEnvFields(ctxDetail({
      test_suite_type: '稳定性',
      test_suite_running: { details: ' 耗时 10m ', vstone_running: true },
      product_version: '3.0.0',
    }));
    expect(fields.find(f => f.label === '测试套')?.value).toBe('运行中（耗时 10m）');
    expect(fields.find(f => f.label === '版本')?.value).toBe('3.0.0');
  });

  it('环境详情展开按钮文案随状态切换', () => {
    expect(tcEnvToggleText(false)).toBe('环境详情 ⌄');
    expect(tcEnvToggleText(true)).toBe('环境详情 ⌃');
  });

  it('CSC 原始输出仅在失败/异常状态展示，成功与进行中隐藏', () => {
    expect(tcCscRawVm({ env_status: 'completed', csc_raw_content: 'x' }).visible).toBe(false);
    expect(tcCscRawVm({ env_status: 'running', csc_raw_content: 'x' }).visible).toBe(false);
    expect(tcCscRawVm({ env_status: 'failed', csc_raw_content: 'x' })).toMatchObject({
      visible: true, charCount: 1, isLong: false, preview: 'x',
    });
    expect(tcCscRawVm({ env_status: 'failed', csc_raw_content: '' }).visible).toBe(false);
  });

  it('CSC 原始输出超 600 字符折叠预览', () => {
    const long = 'a'.repeat(601);
    const vm = tcCscRawVm({ env_status: 'timeout', csc_raw_content: long });
    expect(vm.isLong).toBe(true);
    expect(vm.preview.endsWith('...')).toBe(true);
    expect(vm.preview.length).toBe(603);
  });

  it('失败原因仅 failed 状态且非空时展示', () => {
    expect(tcErrorMsgVm({ env_status: 'failed', error_msg: '超时' })).toEqual({ visible: true, msg: '超时' });
    expect(tcErrorMsgVm({ env_status: 'completed', error_msg: '超时' }).visible).toBe(false);
    expect(tcErrorMsgVm({ env_status: 'failed', error_msg: '' }).visible).toBe(false);
    expect(tcErrorMsgVm({ env_status: 'timeout', error_msg: 'x' }).visible).toBe(false);
  });

  it('关键词高亮：先转义再插 mark，特殊字符正则安全', () => {
    const html = tcHighlightHtml('<b>Err</b> err', 'err');
    expect(html).toContain('&lt;b&gt;');
    expect(html).toContain('<mark');
    expect(tcHighlightHtml('a.b', '.')).toBe('a<mark style="background:rgba(234,179,8,0.3);color:var(--y);border-radius:2px;padding:0 1px">.</mark>b');
    expect(tcHighlightHtml('x', '')).toBe('x');
    expect(tcHighlightHtml(null, 'a')).toBe('');
  });
});

describe('总览信息卡', () => {
  const stats = {
    total: 5,
    by_verdict: {
      suspected_bug: 1, pending: 1, manual_processing: 1, known_bug: 1, known_non_bug: 1,
    },
  };

  it('按经验判定五桶互斥、和等于总数', () => {
    const vm = tcSummaryVm({ report_time: '2026-01-01 10:00:00' }, stats);
    expect(vm.total).toBe(5);
    expect(vm.buckets.map(b => b.n)).toEqual([1, 1, 1, 1, 1]);
    expect(vm.buckets.map(b => b.label)).toEqual(['疑似BUG', '待确认', '待人工处理', '已知BUG', '已知非BUG']);
    expect(vm.buckets.reduce((s, b) => s + b.n, 0)).toBe(5);
  });

  it('分布条只画非零段', () => {
    const vm = tcSummaryVm({}, stats);
    expect(tcSummaryBarSegments(vm.buckets.map(b => ({ ...b, n: b.key === 'pending' ? 2 : 0 }))).map(b => b.key))
      .toEqual(['pending']);
  });

  it('环境行：缺项不渲染，节点超 3 个只报总数，构建号带 title', () => {
    const vm = tcSummaryVm(ctxDetail({
      env_type: 'HCI',
      cluster_ip: '10.0.0.1',
      nodes: ['1', '2', '3', '4'],
      build: '2026-01-02 03:04:05',
      version: '2.0',
      test_suite_type: '可靠性',
      test_suite_running: { vstone_runc_running: true },
    }), stats);
    const kv = Object.fromEntries(vm.kv.map(f => [f.label, f]));
    expect(kv['节点'].value).toBe('1、2、3 等 4 个');
    expect(kv['节点'].title).toBe('1、2、3、4');
    expect(kv['构建'].value).toBe('01-02 03:04:05');
    expect(kv['构建'].title).toBe('2026-01-02 03:04:05');
    expect(kv['测试套'].value).toBe('可靠性 · 运行中');
    expect(kv['环境类型'].label).toBe('环境类型');
    expect(kv['集群'].value).toBe('10.0.0.1');
    expect(kv['版本'].value).toBe('2.0');
  });

  it('检查时段首尾都有用波浪号，只有一个就用一个', () => {
    const both = tcSummaryVm(ctxDetail({
      check_time_start: '2026-01-02 03:04:05', check_time_end: '2026-01-02 04:05:06',
    }), stats);
    expect(both.kv.find(f => f.label === '检查')?.value).toBe('01-02 03:04 ~ 01-02 04:05');
    const one = tcSummaryVm(ctxDetail({ check_time_start: '2026-01-02 03:04:05' }), stats);
    expect(one.kv.find(f => f.label === '检查')?.value).toBe('01-02 03:04');
    const none = tcSummaryVm(ctxDetail({}), stats);
    expect(none.kv.some(f => f.label === '检查')).toBe(false);
  });

  it('确认状态文案与颜色随 confirm_status 切换', () => {
    const pending = tcSummaryVm({ confirm_status: '' }, stats);
    expect(pending.confirmText).toBe('○ 待确认');
    expect(pending.confirmColor).toBe('var(--y)');
    const done = tcSummaryVm({ confirm_status: 'confirmed' }, stats);
    expect(done.confirmText).toBe('✓ 已确认');
    expect(done.confirmColor).toBe('var(--g)');
  });
});

describe('表格查询与列配置', () => {
  it('默认状态按每页 20 条', () => {
    expect(tcDefaultTableState()).toEqual({
      page: 1, limit: TC_DETAIL_PAGE_SIZE, search: '', sortColumn: '', sortDirection: '', filters: {},
    });
    expect(TC_DETAIL_PAGE_SIZE).toBe(20);
  });

  it('查询参数只在有值时带 search/sort/filters', () => {
    expect(tcDetailQuery({})).toEqual({ page: '1', limit: '20' });
    expect(tcDetailQuery({ page: 2, search: 'abc', sortColumn: 'risk_level', sortDirection: 'desc', filters: { status: ['queued'] } }))
      .toEqual({
        page: '2', limit: '20', search: 'abc', sortColumn: 'risk_level', sortDirection: 'desc',
        filters: JSON.stringify({ status: ['queued'] }),
      });
  });

  it('查询串附加时间戳 t 防缓存', () => {
    const qs = tcDetailQueryString({ page: 3 }, 123456);
    expect(qs).toContain('page=3');
    expect(qs).toContain('t=123456');
    expect(tcDetailQueryString({ page: 1 })).not.toMatch(/(^|&)t=/);
  });

  it('非法状态回退默认值', () => {
    const junk: unknown = { page: 'x', limit: 0, filters: { status: 'queued' } };
    expect(tcNormalizeTableState(junk as Parameters<typeof tcNormalizeTableState>[0])).toMatchObject({
      page: 1, limit: 20, filters: { status: ['queued'] },
    });
    expect(tcNormalizeTableState(null).page).toBe(1);
  });

  it('列配置只给后端可排序列排序箭头', () => {
    const cols = tcTableColumns();
    expect(cols.every(c => typeof c.key === 'string' && typeof c.label === 'string')).toBe(true);
    const verdict = cols.find(c => c.key === 'verdict');
    expect(verdict).toBeTruthy();
    expect(verdict?.sortable).toBe(true);
    expect(cols.find(c => c.key === 'object')?.sortable).toBe(false);
  });

  it('筛选标签与选项从 detail.filter_options 取', () => {
    expect(tcColumnFilterLabels('verdict')).toBeDefined();
    expect(tcColumnFilterLabels('status')).toBeDefined();
    expect(tcColumnFilterLabels('unknown')).toBeUndefined();
    expect(tcColumnFilterLabels('risk_level')?.['3']).toBe('高');
    expect(tcColumnFilterOptions('status', { status: ['queued', 'closed'] })).toEqual(['queued', 'closed']);
    expect(tcColumnFilterOptions('status', {})).toEqual([]);
  });

  it('行值展开嵌套 raw_data 字段', () => {
    const r = row({
      id: 7,
      source: '前台告警',
      raw_data: {
        uuid: 'abcdef1234567',
        affected_targets: ['vm1', 'vm2'],
        occurrence_count: 3,
        risk_level: 2,
        raw_alert: { host: 'node-1', target: 'disk', risk_level: 4 },
        match_result: { match_percent: 88 },
      },
      verdict: 'suspected_bug',
      disposition: 'product_issue',
      item: { stage: 'queued' },
      description: '磁盘告警',
      match_result: { match_percent: 90 },
    });
    expect(tcGetRowValue(r, 'pid')).toBe('7');
    expect(tcGetRowValue(r, 'object')).toBe('disk');
    expect(tcGetRowValue(r, 'occurrence_count')).toBe(3);
    expect(tcGetRowValue(r, 'affected_targets')).toBe('vm1, vm2');
    expect(tcGetRowValue(r, 'match_percent')).toBe(90);
    expect(tcGetRowValue(r, 'host')).toBe('node-1');
    expect(tcGetRowValue(r, 'risk_level')).toBe(4);
    expect(tcGetRowValue(r, 'uuid')).toBe('abcdef1234567');
    expect(tcGetRowValue(r, 'source')).toBe('前台告警');
    expect(tcGetRowValue(r, 'verdict')).toBe('suspected_bug');
    expect(tcGetRowValue(r, 'disposition')).toBe('product_issue');
    expect(tcGetRowValue(r, 'status')).toBeTruthy();
    expect(tcGetRowValue(r, 'description')).toBe('磁盘告警');
    expect(tcGetRowValue({ id: 1, raw_data: 'not-json' }, 'uuid')).toBe('');
    expect(tcGetRowValue(null, 'pid')).toBe('');
  });

  it('增强行把嵌套字段摊平以便文本搜索', () => {
    const [enhanced] = tcEnhanceRows([{
      id: 1,
      raw_data: { risk_level: 3, raw_check: { host: 'h1' } },
    }]);
    expect(enhanced.risk_level).toBe(3);
    expect(enhanced.host).toBe('h1');
    expect(enhanced.id).toBe(1);
  });
});

describe('表格单元格渲染', () => {
  it('对象列按来源取不同字段，找不到给 -', () => {
    expect(tcObjectText({ source: '前台告警', raw_data: { affected_targets: ['t1'] } })).toBe('t1');
    expect(tcObjectText({ source: '专项检查', raw_data: { raw_check: { 名称: '检查项A' } } })).toBe('检查项A');
    expect(tcObjectText({ source: '测试日志', raw_data: { raw_log: { log_path: '/a/b/run_case.log' } } })).toBe('run_case');
    expect(tcObjectText({ source: '其他', raw_data: {} })).toBe('-');
  });

  it('判定列高亮标签与颜色', () => {
    const html = tcRenderCellHtml(row({ verdict: 'known_non_bug' }), 'verdict');
    expect(html).toContain('✅ 已知非BUG');
    expect(html).toContain('var(--g)');
  });

  it('定性趋向列展示标签与置信度、tooltip 含处置路径', () => {
    const html = tcRenderDispositionCell({
      disposition: 'product_issue', disposition_confidence: 'high',
      disposition_evidence: ['证据一'],
      diagnosis_note: '摘要',
    });
    expect(html).toContain('产品问题');
    expect(html).toContain('高');
    expect(html).toContain('处置路径');
    expect(html).toContain('证据一');
    expect(tcRenderDispositionCell({})).toContain('-');
  });

  it('状态列阶段色 + 人为处理覆盖展示「待人工处理」', () => {
    const stageHtml = tcRenderStatusCell(row({ item: { stage: 'ai_processing' } }));
    expect(stageHtml).toContain('AI 处理中');
    const manual = tcRenderStatusCell(row({ verdict: 'manual_processing', item: { stage: 'no_review' }, dispatched: true }), {});
    expect(manual).toContain('待人工处理');
    expect(manual).toContain('待跟进');
    const normal = tcRenderStatusCell(row({
      verdict: 'known_non_bug',
      item: { stage: 'no_review', process_state: 'none_needed', diagnose_state: 'settled' },
    }));
    expect(normal).toContain('无需处理 · 诊断有结论');
    expect(normal).toContain('#5b8def');
    expect(tcRenderStatusCell({})).toContain('-');
  });

  it('状态单元格待下发标签来自已裁决未挂批审核行', () => {
    const html = tcRenderStatusCell(
      row({ id: 5, item: { stage: 'review_pending_diagnosed' }, dispatched: true }),
      { 5: [{ id: 1, status: 'approved', batch_id: null }] },
    );
    expect(html).toContain('待下发');
  });

  it('其余列按旧分支渲染且转义 HTML', () => {
    expect(tcRenderCellHtml(row({ source: '<x>' }), 'source')).toContain('&lt;x&gt;');
    expect(tcRenderCellHtml(row({ item: { stage: 'queued' }, raw_data: { occurrence_count: 6 } }), 'occurrence_count'))
      .toContain('var(--y)');
    expect(tcRenderCellHtml(row({ raw_data: { risk_level: 3 } }), 'risk_level')).toContain('高');
    expect(tcRenderCellHtml(row({ raw_data: { uuid: '123456789012345' } }), 'uuid')).toContain('123456789012...');
    expect(tcRenderCellHtml(row({ raw_data: { affected_targets: ['a', 'b', 'c'] } }), 'affected_targets'))
      .toContain('a, b...');
    expect(tcRenderCellHtml(row({ raw_data: { raw_log: { host: 'h' } } }), 'host')).toContain('h');
    const desc = tcRenderCellHtml(row({ description: 'x'.repeat(70), raw_data: {} }), 'description');
    expect(desc).toContain('x'.repeat(60));
    expect(desc).toContain('...');
    const match = tcRenderCellHtml(row({ match_result: { match_percent: 92 } }), 'match_percent');
    expect(match).toContain('92%');
    expect(tcRenderCellHtml(row({ description: '' }), 'description')).toContain('-');
  });
});

describe('操作列与批量勾选', () => {
  it('操作列按阶段判定：给指示/待下发/处理中优先', () => {
    expect(tcRowAction(row({ item: { stage: 'reject_fixing' } }), {}).label).toBe('✍️ 给指示');
    expect(tcRowAction(row({ item: { stage: 'queued' } }), {}).label).toBe('⏳ 待下发');
    expect(tcRowAction(row({ item: { stage: 'ai_processing' } }), {}).label).toBe('🤖 处理中');
  });

  it('操作列无阶段判定时按待审审核行显示审核，否则详情', () => {
    const pending = tcRowAction(row({ id: 2, item: { stage: 'review_pending_diagnosed' } }), {
      2: [{ id: 1, status: 'pending' }],
    });
    expect(pending.label).toBe('🧭 审核');
    expect(pending.primary).toBe(true);
    const closed = tcRowAction(row({ id: 3, item: { stage: 'closed' } }), { 3: [{ id: 1, status: 'pending' }] });
    expect(closed.label).toBe('详情');
    expect(closed.primary).toBe(false);
    expect(tcRowAction(row({ id: 4 }), {}).label).toBe('详情');
  });

  it('操作列 HTML 保留旧 class、onclick 与阻止冒泡', () => {
    const html = tcRenderOpsCellHtml(row({ id: 9, item: { stage: 'queued' } }), {}, {}, null);
    expect(html).toContain('data-ops-col="1"');
    expect(html).toContain('class="btn btn-primary"');
    expect(html).toContain('event.stopPropagation();openAnomalyDetailModal(9)');
    expect(html).toContain('⏳ 待下发');
    const detail = tcRenderOpsCellHtml(row({ id: 10 }), {}, {}, null);
    expect(detail).toContain('class="btn btn-secondary"');
    expect(detail).toContain('openAnomalyDetailModal(10)');
  });

  it('纠正徽章只在可纠正且有纠正记录时显示 ✋', () => {
    const catalog = { correctableVerdicts: ['suspected_bug'] };
    const reviews = {};
    const corrections = { 1: { id: 3, anomaly_id: 1, status: 'pending', reason: '判错了' } };
    const badge = tcCorrectionBadge(row({ id: 1, verdict: 'suspected_bug' }), reviews, corrections, catalog);
    expect(badge).not.toBeNull();
    expect(badge?.text).toContain('✋');
    expect(badge?.title).toContain('判错了');
    expect(tcCorrectionBadge(row({ id: 1, verdict: 'known_bug' }), reviews, corrections, catalog)).toBeNull();
    expect(tcCorrectionBadge(row({ id: 2, verdict: 'suspected_bug' }), reviews, corrections, catalog)).toBeNull();
  });

  it('可批量关闭范围与后端 closeMany 放行条件一致', () => {
    const close = (r: TcRec, reviews: Record<string, TcRec[]> = {}): boolean =>
      tcPageClosableRows([r], reviews).length === 1;
    expect(close({ id: 1, verdict: 'manual_processing', item: { stage: 'no_review' } })).toBe(true);
    expect(close({ id: 2, verdict: 'known_non_bug', item: { stage: 'no_review' } })).toBe(false);
    expect(close({ id: 3, item: { stage: 'review_pending_diagnosed' } })).toBe(true);
    expect(close({ id: 4, item: { stage: 'ai_processing' } })).toBe(false);
    expect(close({ id: 5, item: { stage: 'closed' } })).toBe(false);
    expect(close({ id: 6, verdict: 'manual_processing', item: { stage: 'no_review' } }, {
      6: [{ id: 1, status: 'approved', processing_state: 'processing' }],
    })).toBe(false);
  });

  it('复选框单元格仅可关闭行给勾选框，保留已选状态', () => {
    const closable = tcRenderCheckboxCellHtml(
      row({ id: 7, item: { stage: 'review_pending_diagnosed' } }), {}, new Set(['7']),
    );
    expect(closable).toContain('data-pid="7"');
    expect(closable).toContain('checked');
    const disabled = tcRenderCheckboxCellHtml(row({ id: 8, item: { stage: 'closed' } }), {}, new Set());
    expect(disabled).not.toContain('<input');
  });

  it('表头复选框全选/半选/未选三态', () => {
    const rows = [
      row({ id: 1, item: { stage: 'review_pending_diagnosed' } }),
      row({ id: 2, item: { stage: 'closed' } }),
      row({ id: 3, item: { stage: 'approve_pending' } }),
    ];
    expect(tcHeaderCheckboxState(rows, new Set(['1']))).toEqual({ checked: false, indeterminate: true });
    expect(tcHeaderCheckboxState(rows, new Set(['1', '3']))).toEqual({ checked: true, indeterminate: false });
    expect(tcHeaderCheckboxState(rows, new Set())).toEqual({ checked: false, indeterminate: false });
    expect(tcHeaderCheckboxState([row({ id: 9, item: { stage: 'closed' } })], new Set(['9'])))
      .toEqual({ checked: false, indeterminate: false });
  });

  it('整页勾选/取消只影响当前页可关闭行，跨页已选保留', () => {
    const rows = [
      row({ id: 1, item: { stage: 'review_pending_diagnosed' } }),
      row({ id: 2, item: { stage: 'closed' } }),
      row({ id: 3, item: { stage: 'supplement' } }),
    ];
    const selected = tcTogglePageSelection(new Set(['1', '99']), rows, {}, true);
    expect([...selected].sort()).toEqual(['1', '3', '99']);
    const after = tcTogglePageSelection(selected, rows, {}, false);
    expect([...after]).toEqual(['99']);
  });

  it('清理勾选中本轮已不可关闭的行，仍保留不在本轮数据里的跨页勾选', () => {
    const rows = [
      row({ id: 1, item: { stage: 'closed' } }),
      row({ id: 2, item: { stage: 'supplement' } }),
    ];
    const pruned = tcPruneSelectionIds(new Set(['1', '2', '88']), rows, {});
    expect([...pruned].sort()).toEqual(['2', '88']);
  });

  it('批量关闭按钮显隐依据汇总或当前页可关闭行', () => {
    expect(tcHasClosableRows({ pending: 2 }, [], {})).toBe(true);
    expect(tcHasClosableRows({ pending: 0 }, [row({ item: { stage: 'supplement' } })], {})).toBe(false);
    expect(tcHasClosableRows(null, [row({ item: { stage: 'supplement' } })], {})).toBe(true);
    expect(tcHasClosableRows(null, [row({ item: { stage: 'closed' } })], {})).toBe(false);
  });
});

describe('详情响应与审核/纠正/目录/批次解析', () => {
  it('详情响应缺 data 视为无数据', () => {
    const empty = tcParseDetailResponse({});
    expect(empty.hasData).toBe(false);
    expect(empty.anomalies).toEqual([]);
    expect(empty.summary).toBeNull();
  });

  it('详情响应无 stats 时按当前行兜底统计', () => {
    const parsed = tcParseDetailResponse({
      data: { id: 1, filter_options: { status: ['a'] } },
      anomalies: [{ id: 1, verdict: 'known_bug' }, { id: 2, verdict: 'suspected_bug' }],
      total: 2,
    });
    expect(parsed.hasData).toBe(true);
    expect(parsed.data.id).toBe(1);
    expect(parsed.total).toBe(2);
    expect(parsed.filterOptions).toEqual({ status: ['a'] });
    expect(parsed.stats.total).toBe(2);
    expect(parsed.stats.by_verdict).toMatchObject({ known_bug: 1, suspected_bug: 1 });
  });

  it('详情响应有 summary/stats 时原样保留', () => {
    const parsed = tcParseDetailResponse({
      data: { stats: { total: 9 }, summary: { untouched: 3 } },
      anomalies: [],
      total: 9,
    });
    expect(parsed.summary).toEqual({ untouched: 3 });
    expect(parsed.stats).toEqual({ total: 9 });
  });

  it('详情响应 summary 为空对象时保留 {} 不归一为 null', () => {
    const parsed = tcParseDetailResponse({
      data: { id: 1, summary: {}, stats: { pending: 3 } },
      anomalies: [{ id: 1, item: { stage: 'supplement' } }],
      total: 1,
    });
    expect(parsed.summary).toEqual({});
    expect(tcHasClosableRows(parsed.summary, parsed.anomalies, {})).toBe(false);
  });

  it('审核记录按 anomaly_id 归组并跳过作废行', () => {
    const map = tcParseReviews({
      reviews: [
        { id: 1, anomaly_id: 5, status: 'approved' },
        { id: 2, anomaly_id: 5, status: 'superseded' },
        { id: 3, anomaly_id: 6, status: 'pending' },
        { id: 4, status: 'pending' },
      ],
    });
    expect(map['5']).toHaveLength(1);
    expect(map['5'][0].id).toBe(1);
    expect(map['6']).toHaveLength(1);
    expect(map['']).toBeUndefined();
  });

  it('纠正记录只留最新一条', () => {
    const map = tcParseCorrections({
      corrections: [
        { id: 9, anomaly_id: 2, status: 'rejected' },
        { id: 8, anomaly_id: 2, status: 'pending' },
        { id: 7, status: 'pending' },
      ],
    });
    expect(map['2'].id).toBe(9);
    expect(map['']).toBeUndefined();
  });

  it('动作目录归一：非数组字段兜底', () => {
    const cat = tcParseActionCatalog({ actions: [{ key: 'diagnose' }], stageActions: { a: ['x'] } });
    expect(cat.actions).toHaveLength(1);
    expect(cat.verdicts).toEqual([]);
    expect(cat.reviewVerdict).toBe('pending');
  });

  it('批次解析与最近批次选择：优先未结束，否则最新一条', () => {
    const batches = tcParseBatches({
      batches: [
        { id: 1, status: 'completed' },
        { id: 2, status: 'processing' },
        { id: 3, status: 'completed' },
      ],
    });
    expect(batches).toHaveLength(3);
    expect(tcPickLastBatch(batches)?.id).toBe(2);
    expect(tcPickLastBatch([{ id: 3, status: 'completed' }])?.id).toBe(3);
    expect(tcPickLastBatch([])).toBeNull();
    expect(tcParseBatches({})).toEqual([]);
  });

  it('批次结束判据与状态配色、进度文案', () => {
    expect(tcBatchSettled(null)).toBe(true);
    expect(tcBatchSettled({ status: 'pending', delivery_status: 'ok' })).toBe(false);
    expect(tcBatchSettled({ status: 'pending', delivery_status: 'failed' })).toBe(false);
    expect(tcBatchSettled({ status: 'processing' })).toBe(false);
    expect(tcBatchSettled({ status: 'completed' })).toBe(true);
    expect(tcBatchSettled({ status: 'partial_failed' })).toBe(true);
    expect(tcBatchSettled({ status: 'cancelled' })).toBe(true);
    const vm = tcBatchProgressVm({ id: 5, batch_no: 2, status: 'pending', delivery_status: 'failed', done_count: 1, total: 4, failed_count: 1 }, 3);
    expect(vm.color).toBe('var(--t2)');
    expect(vm.text).toBe('批次 待下发 1/4 · 1 失败');
    expect(vm.redispatchLabel).toBe('重投（+3 新增）');
    expect(vm.title).toBe('批次 #5（第 2 次下发）');
    expect(tcBatchProgressVm({ id: 5, status: 'completed', done_count: 3, total: 3 }, 0).redispatchLabel).toBe('');
  });

  it('待投失败批次：仅 v2 + pending + delivery failed', () => {
    expect(tcFailedV2Batch([
      { id: 1, model: 'v2', status: 'pending', delivery_status: 'failed' },
    ])?.id).toBe(1);
    expect(tcFailedV2Batch([
      { id: 1, model: 'v1', status: 'pending', delivery_status: 'failed' },
      { id: 2, model: 'v2', status: 'completed', delivery_status: 'failed' },
    ])).toBeNull();
  });

  it('批次历史常驻位只放未结束批次，结束的收进历次下发计数', () => {
    const live = tcBatchHistoryVm([
      { id: 2, status: 'processing', done_count: 0, total: 2 },
      { id: 1, status: 'completed' },
    ], 0);
    expect(live.progress?.id).toBe('2');
    expect(live.linkText).toBe('历次下发（2）');
    expect(live.linkCount).toBe(2);
    const settled = tcBatchHistoryVm([{ id: 1, status: 'completed' }, { id: 2, status: 'cancelled' }], 0);
    expect(settled.progress).toBeNull();
    expect(settled.linkText).toBe('历次下发（2）');
    expect(tcBatchHistoryVm([], 0).linkText).toBe('');
  });
});

describe('待办、下发预览与操作栏', () => {
  it('待办列表：阶段 closed/no_review 不进待审队列，但未送达仍记录', () => {
    const rows = [
      row({ id: 1, item: { stage: 'review_pending_diagnosed' } }),
      row({ id: 2, item: { stage: 'closed' } }),
      row({ id: 3, item: { stage: 'no_review' } }),
    ];
    const reviews = {
      1: [{ id: 1, status: 'pending' }],
      2: [{ id: 2, status: 'pending' }],
      3: [{ id: 3, status: 'pending' }],
    };
    const lists = tcPendingLists(rows, reviews);
    expect(lists.pending.map(r => r.id)).toEqual([1]);
    expect(lists.undelivered).toEqual([]);
  });

  it('待办列表：已裁决但投递失败进未送达分组', () => {
    const rows = [row({ id: 1, item: { stage: 'approve_pending' } })];
    const lists = tcPendingLists(rows, { 1: [{ id: 1, status: 'approved', delivery_status: 'failed' }] });
    expect(lists.pending).toEqual([]);
    expect(lists.undelivered.map(r => r.id)).toEqual([1]);
  });

  it('待下发动作：跳过闭环/无需处理/处理中，只取未挂批 queued 动作', () => {
    const rows = [
      row({ id: 1, item: { stage: 'supplement', actions: [{ state: 'queued' }] } }),
      row({ id: 2, item: { stage: 'closed', actions: [{ state: 'queued' }] } }),
      row({ id: 3, item: { stage: 'supplement', actions: [{ state: 'queued', batch_id: 5 }] } }),
      row({ id: 4, item: { stage: 'supplement', actions: [{ state: 'running' }] } }),
    ];
    const queued = tcQueuedV2Actions(rows);
    expect(queued.map(q => q.a.id)).toEqual([1]);
    expect(tcQueuedV2Count(rows)).toBe(1);
  });

  it('待下发纠正：仅 pending 且未挂批', () => {
    const rows = [row({ id: 1 }), row({ id: 2 }), row({ id: 3 })];
    const corrections = {
      1: { id: 1, anomaly_id: 1, status: 'pending' },
      2: { id: 2, anomaly_id: 2, status: 'pending', batch_id: 8 },
      3: { id: 3, anomaly_id: 3, status: 'dispatched' },
    };
    expect(tcPendingCorrections(rows, corrections).map(r => r.id)).toEqual([1]);
  });

  it('下发预览每异常一行：有动作/纠正/已裁决未入批才进列表', () => {
    const rows = [
      row({ id: 1, item: { stage: 'supplement', actions: [{ state: 'queued' }] } }),
      row({ id: 2, item: { stage: 'review_pending_diagnosed' } }),
      row({ id: 3, item: { stage: 'review_pending_diagnosed' } }),
      row({ id: 4, item: { stage: 'ai_processing' } }),
      row({ id: 5, item: { stage: 'review_pending_diagnosed' } }),
    ];
    const reviews = {
      2: [{ id: 1, status: 'approved', batch_id: null, processing_state: null }],
      3: [{ id: 2, status: 'approved', batch_id: 9 }],
      5: [{ id: 3, status: 'approved', batch_id: null, processing_state: 'done' }],
    };
    const corrections = { 4: { id: 1, anomaly_id: 4, status: 'pending' } };
    const items = tcDispatchPreviewItems(rows, reviews, corrections);
    expect(items.map(i => i.a.id)).toEqual([1, 2]);
    expect(items[0].acts).toHaveLength(1);
    expect(items[1].rv?.status).toBe('approved');
    expect(tcDispatchTotal(rows, reviews, corrections)).toBe(2);
  });

  it('操作栏统计：有后端汇总用汇总，旧接口回退本地计数', () => {
    const rows = [
      row({ id: 1, verdict: 'manual_processing', item: { stage: 'no_review' }, dispatched: true }),
      row({ id: 2, verdict: 'known_non_bug', item: { stage: 'no_review' } }),
    ];
    const summary = {
      untouched: 3, followup: 4, dispatchable: 5, processing: 6, done: 7,
      closed: 8, skipped: 9, undelivered: 2,
    };
    const stats = tcBarStats({ summary, rows, reviews: {}, corrections: {} });
    expect(stats.map(s => [s.label, s.n])).toEqual([
      ['未处理', 3], ['待跟进', 4], ['待下发', 5], ['处理中', 6], ['已闭环', 8], ['无需处理', 9], ['未送达', 2],
    ]);
    const fallback = tcBarStats({ summary: null, rows, reviews: {}, corrections: {} });
    expect(fallback.find(s => s.key === 'followup')?.n).toBe(1);
    expect(fallback.find(s => s.key === 'skipped')?.n).toBe(2);
    expect(fallback.find(s => s.key === 'undelivered')).toBeUndefined();
  });

  it('审核操作栏按钮：逐条审核/下发整批/批量关闭/取消', () => {
    const rows = [
      row({ id: 1, item: { stage: 'review_pending_diagnosed' } }),
      row({ id: 2, item: { stage: 'supplement' } }),
    ];
    const reviews = { 1: [{ id: 1, status: 'pending' }] };
    const vm = tcReviewBarVm({
      summary: null, rows, reviews, corrections: {}, batches: [], bulkMode: false, selectedCount: 0,
    });
    expect(vm.buttons.map(b => b.action)).toEqual(['open-pending', 'enter-bulk']);
    expect(vm.buttons[0].label).toBe('逐条审核（1）');
    const bulk = tcReviewBarVm({
      summary: null, rows, reviews, corrections: {}, batches: [], bulkMode: true, selectedCount: 2,
    });
    expect(bulk.buttons.find(b => b.action === 'bulk-close')?.label).toBe('批量关闭（2）');
    expect(bulk.buttons.some(b => b.action === 'enter-bulk')).toBe(false);
    expect(bulk.buttons.some(b => b.action === 'exit-bulk')).toBe(true);
  });

  it('审核操作栏：投递失败优先显示重投并合并新增数，不再显示下发整批', () => {
    const rows = [
      row({ id: 1, item: { stage: 'review_pending_diagnosed' } }),
      row({ id: 2, item: { stage: 'approve_pending' } }),
    ];
    const reviews = {
      1: [{ id: 1, status: 'approved', batch_id: null, processing_state: null }],
      2: [{ id: 2, status: 'rejected', batch_id: 1 }],
    };
    const vm = tcReviewBarVm({
      summary: null, rows, reviews, corrections: {},
      batches: [{ id: 7, model: 'v2', status: 'pending', delivery_status: 'failed' }],
      bulkMode: false, selectedCount: 0,
    });
    const redispatch = vm.buttons.find(b => b.action === 'redispatch');
    expect(redispatch?.label).toBe('🔁 重投（合并新增 1）');
    expect(redispatch?.batchId).toBe(7);
    expect(vm.buttons.some(b => b.action === 'open-dispatch')).toBe(false);
  });

  it('审核操作栏：无待审无下发且无批量关闭时给出空文案', () => {
    const vm = tcReviewBarVm({
      summary: null,
      rows: [row({ id: 1, item: { stage: 'closed' } })],
      reviews: {}, corrections: {}, batches: [], bulkMode: false, selectedCount: 0,
    });
    expect(vm.buttons).toEqual([]);
    expect(vm.emptyText).toBe('没有需要处理的审核');
  });
});

describe('批量关闭', () => {
  it('勾选 id 只保留正整数并去非法值', () => {
    expect(tcBulkCloseIds(new Set(['1', 'abc', '0', '-2', '3.5', '4']))).toEqual([1, 4]);
    expect(tcBulkCloseIds([])).toEqual([]);
  });

  it('确认文案保留旧口径（数量、跳过与反悔说明）', () => {
    const text = tcBulkCloseConfirmText(3);
    expect(text).toContain('确认直接关闭选中的 3 个待处理问题？');
    expect(text).toContain('已处于下发中/执行中的条目会被跳过');
  });

  it('提交载荷带 anomaly_ids 与人工批量关闭备注', () => {
    expect(tcBulkClosePayload([1, 2])).toEqual({ anomaly_ids: [1, 2], note: '人工批量关闭' });
  });

  it('响应处理：成功清已关闭项并报告未关闭详情，失败取 message', () => {
    const ok = tcBulkCloseOutcome(true, 200, {
      success: true,
      closed: [{ anomaly_id: 1 }],
      failed: [{ anomaly_id: 2, message: '处理中不可关闭' }],
    });
    expect(ok.success).toBe(true);
    expect(ok.closedIds).toEqual(['1']);
    expect(ok.message).toBe('已关闭 1 条；未关闭：#2 处理中不可关闭');
    expect(ok.level).toBe('warning');
    const allOk = tcBulkCloseOutcome(true, 200, { success: true, closed: [{ anomaly_id: 1 }] });
    expect(allOk.level).toBe('success');
    const bad = tcBulkCloseOutcome(false, 500, { message: '服务异常' });
    expect(bad).toMatchObject({ success: false, error: '服务异常' });
    expect(tcBulkCloseOutcome(true, 500, {}).error).toBe('HTTP 500');
  });
});

describe('确认记录', () => {
  it('成功响应 ok+success 才算成功', () => {
    expect(tcConfirmParse(true, 200, { success: true })).toEqual({ success: true, error: '' });
    expect(tcConfirmParse(true, 200, { success: false })).toEqual({ success: false, error: '确认失败（200）' });
    expect(tcConfirmParse(false, 500, { error: '网关超时' })).toEqual({ success: false, error: '网关超时' });
    expect(tcConfirmParse(false, 502, {})).toEqual({ success: false, error: '确认失败（502）' });
  });

  it('成功后把详情标记为已确认，不修改原对象；空详情不报错', () => {
    const detail = { id: 1, confirm_status: '' };
    const next = tcConfirmNext(detail);
    expect(next?.confirm_status).toBe('confirmed');
    expect(detail.confirm_status).toBe('');
    expect(tcConfirmNext(null)).toBeNull();
  });
});

describe('重跑弹窗', () => {
  it('模式解析：仅显式 overwrite 为覆盖，缺省/非法按 new', () => {
    expect(tcRerunMode('overwrite')).toBe('overwrite');
    expect(tcRerunMode('new')).toBe('new');
    expect(tcRerunMode(undefined)).toBe('new');
    expect(tcRerunMode('OVERWRITE')).toBe('new');
    expect(tcRerunPayload('overwrite')).toEqual({ mode: 'overwrite' });
    expect(tcRerunPayload('')).toEqual({ mode: 'new' });
  });

  it('弹窗展示标签按记录兜底', () => {
    expect(tcRerunLabels({ env_name: 'env1', test_type: '可靠性' })).toEqual({
      envLabel: 'env1', typeLabel: '可靠性',
    });
    expect(tcRerunLabels({ cluster_ip: '10.0.0.1' })).toEqual({ envLabel: '10.0.0.1', typeLabel: '巡检' });
    expect(tcRerunLabels(null)).toEqual({ envLabel: '该环境', typeLabel: '巡检' });
  });

  it('响应解析：非 2xx 或无 success 都按失败并保留 message 缺省文案', () => {
    expect(tcRerunParse(true, { success: true, message: 'ok' })).toEqual({ success: true, error: '', message: 'ok' });
    expect(tcRerunParse(true, { success: false, message: '执行机未就绪' })).toEqual({
      success: false, error: '执行机未就绪', message: '',
    });
    expect(tcRerunParse(true, {})).toEqual({ success: false, error: '重新执行失败', message: '' });
    expect(tcRerunParse(false, { message: 'boom' }).success).toBe(false);
  });

  it('成功 toast：new 与 overwrite 文案保持旧口径', () => {
    expect(tcRerunSuccessToast('overwrite')).toBe('已重新下发，本页即将刷新');
    expect(tcRerunSuccessToast('new')).toBe('已新建巡检记录并下发，可在运维列表查看');
    expect(tcRerunSuccessToast(undefined)).toBe('已新建巡检记录并下发，可在运维列表查看');
  });

  it('仅覆盖模式创建 1.5s 延迟刷新，new 不创建', () => {
    expect(TC_RERUN_REFRESH_DELAY).toBe(1500);
    expect(tcShouldScheduleRerunRefresh('overwrite')).toBe(true);
    expect(tcShouldScheduleRerunRefresh('new')).toBe(false);
  });

  it('延迟刷新回调守卫：离开页面（id 置空）不发请求，避免 /results/null', () => {
    expect(tcShouldRunRerunRefresh(6376)).toBe(true);
    expect(tcShouldRunRerunRefresh('6376')).toBe(true);
    expect(tcShouldRunRerunRefresh(null)).toBe(false);
    expect(tcShouldRunRerunRefresh(undefined)).toBe(false);
    expect(tcShouldRunRerunRefresh('')).toBe(false);
  });

  it('缺少记录 ID 的提示文案保持旧口径', () => {
    expect(tcRerunMissingIdText()).toBe('缺少记录ID');
  });
});

describe('AI 会话与批次 URL', () => {
  it('优先取最近批次会话，缺省退回本次检查会话', () => {
    expect(tcPickSessionThreadId({ thread_id: 't1', codex_thread_id: 't2' }, { threadId: 't3' })).toBe('t1');
    expect(tcPickSessionThreadId({ codex_thread_id: 't2' }, { threadId: 't3' })).toBe('t2');
    expect(tcPickSessionThreadId({}, { threadId: 't3' })).toBe('t3');
    expect(tcPickSessionThreadId(null, null)).toBe('');
    expect(tcPickSessionThreadId({ thread_id: '' }, { threadId: '' })).toBe('');
  });

  it('页面参数里的 batch 只认正整数', () => {
    expect(tcBatchIdFromParams({ batch: '123' })).toBe(123);
    expect(tcBatchIdFromParams({ batch: 0 })).toBe(0);
    expect(tcBatchIdFromParams({ batch: 'abc' })).toBe(0);
    expect(tcBatchIdFromParams({})).toBe(0);
    expect(tcBatchIdFromParams(null)).toBe(0);
  });

  it('按 id 在批次列表定位目标批次', () => {
    const batches = [{ id: 3 }, { id: 4 }];
    expect(tcFindBatch(batches, 4)?.id).toBe(4);
    expect(tcFindBatch(batches, 9)).toBeNull();
    expect(tcFindBatch(batches, 0)).toBeNull();
  });
});

describe('渲染分支整合回归', () => {
  it('未知 verdict 与缺失 source 的单元格仍可渲染且转义', () => {
    const html = tcRenderCellHtml(row({ verdict: 'mystery', source: '' }), 'verdict');
    expect(html).toContain('mystery');
    expect(tcRenderCellHtml(row({ source: '' }), 'source')).toContain('-');
    expect(getAnomalyType(row({ raw_data: { raw_log: { type: 't' }, type: 't' } }))).toBeDefined();
  });

  it('旧操作列 HTML 在纠正徽章存在时一并渲染', () => {
    const html = tcRenderOpsCellHtml(
      row({ id: 3, verdict: 'suspected_bug', item: { stage: 'reject_fixing' } }),
      {},
      { 3: { id: 1, anomaly_id: 3, status: 'pending', reason: 'x' } },
      { correctableVerdicts: ['suspected_bug'] },
    );
    expect(html).toContain('✍️ 给指示');
    expect(html).toContain('✋');
  });
});

describe('详情表格宿主重置', () => {
  it('进入详情页前清空旧 options 并触发重建，避免残留过期报错', () => {
    let called = 0;
    const host = { table: {} as unknown, options: { columns: [{ key: 'x' }] }, dfxRefresh: () => { called += 1; } };
    tcResetSmartTableHost(host);
    expect(host.table).toBeNull();
    expect(host.options).toBeUndefined();
    expect(called).toBe(1);
  });

  it('宿主不存在或无刷新函数时不抛错', () => {
    expect(() => tcResetSmartTableHost(null)).not.toThrow();
    const host: { table?: unknown; options?: Record<string, unknown> } = { table: {} };
    expect(() => tcResetSmartTableHost(host)).not.toThrow();
    expect(host.table).toBeNull();
  });
});
