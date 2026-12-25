/**
 * 流水线（测试套）详情页纯逻辑模型。
 *
 * 职责：筛选（用例名/失败原因/时间范围）、失败原因归一与归并、日期范围解析、
 * 用例统计与状态判定、失败详情弹窗数据分组、标签映射。
 * 数据来源：api/pipeline.ts（cases/aggregated 返回的 failure_reason_options 与用例列表），
 * 与旧 Web_UI/pages/pipeline-detail.js 的过滤、排序、展示口径保持一致。
 * 约定：本文件不引用组件、不访问 DOM，仅做纯计算与全局 Window 桥接类型声明。
 */

/** 构建明细（来自 case_result，时间与环境信息比 case_failure 更准确） */
export interface PipelineBuildDetail {
  build_url?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  env_info?: string | null;
}

/** case_failure 的一次失败记录 */
export interface PipelineCfTimeItem {
  time?: string | null;
  build_urls?: string[] | null;
  case_id?: string | number | null;
  env_info?: string | null;
  full_case_name?: string | null;
}

export type PipelineCfTimeEntry = string | PipelineCfTimeItem;

/** 单条失败原因聚合明细 */
export interface PipelineFailureDetail {
  failure_id?: string | number | null;
  failure_reason?: string | null;
  count?: number | string | null;
  env_infos?: string | null;
  failure_type?: string | null;
  process_status?: string | null;
  test_result?: string | null;
  handle_result?: string | null;
  result_desc?: string | null;
  test_result_detail?: unknown;
  issue_url?: string | null;
  cf_count?: number | string | null;
  cf_last_time?: string | null;
  cf_time_list?: PipelineCfTimeEntry[] | null;
  build_details?: PipelineBuildDetail[] | null;
}

/** 聚合后的用例行 */
export interface PipelineCase {
  id?: string | number | null;
  case_name?: string | null;
  real_case_name?: string | null;
  fail_count?: number | string | null;
  total_runs?: number | string | null;
  pass_count?: number | string | null;
  last_failure_time?: string | null;
  failure_details?: PipelineFailureDetail[] | null;
  [key: string]: unknown;
}

/** 带稳定 key 的表格行；__index 为过滤后顺序下标，用于保留 `pipeline-case-${idx}` DOM 锚点 */
export interface PipelineCaseRow extends PipelineCase {
  __key: string;
  __index: number;
}

export interface PipelineStats {
  total: number;
  failed: number;
  passed: number;
  issueCount: number;
  createdIssueCount: number;
}

export interface PipelineReasonGroup {
  signature: string;
  representative: string;
  count: number;
}

export interface PipelineFilterState {
  caseFilter: string;
  reasonFilter: string;
  dateRange: string;
}

export interface DateRange {
  start: Date;
  end: Date;
}

export interface FilterHintPart {
  label: string;
  value: string;
}

export interface StatusTagDisplay {
  text: string;
  cls: string;
  success: boolean;
}

export interface TagDisplay {
  text: string;
  cls: string;
}

export interface HighlightPart {
  text: string;
  mark: boolean;
}

export interface DetailPopupFailure {
  cidShort: string;
  envInfo: string;
  time: string;
}

export interface DetailPopupGroup {
  key: string;
  label: string;
  caseName: string;
  envInfo: string;
  timeText: string;
  failCount: number;
  buildLinks: string[];
  failures: DetailPopupFailure[];
}

export interface DetailPopupModel {
  title: string;
  failureReason: string;
  envInfos: string;
  totalText: string;
  emptyText: string;
  groups: DetailPopupGroup[];
}

export interface IssueTemplateData {
  td_template?: unknown;
  pipeline_name?: unknown;
  env_info?: unknown;
  problem_count?: unknown;
  problem_times?: unknown;
  case_name?: unknown;
  failure_reason?: unknown;
  collect_log_links?: unknown;
  [key: string]: unknown;
}

/**
 * 旧全局桥接的局部类型扩展。
 * getPageParams / ConsoleRouter / switchPage / showToast 已在 legacy.d.ts 声明，此处不再重复声明，
 * 避免接口合并时属性类型冲突。
 */
export interface PipelineDetailWindow {
  openClassifyModal?: (
    failureId: string,
    failureType: string,
    processStatus: string,
    rowData?: unknown,
  ) => Promise<void> | void;
  _classifyContext?: {
    pipelineId: string;
    caseName: string;
    failureReason: string;
  };
  urlParams?: Record<string, string>;
}

declare global {
  interface Window extends PipelineDetailWindow {}
}

/** 失败原因归一：IP/UUID/时间戳/数字统一替换为占位符，便于归并 */
export function normalizePipelineDetailReason(reason: unknown): string {
  if (!reason) return '';
  let text = String(reason);
  text = text.replace(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '<IP>');
  text = text.replace(/\b[0-9a-f]{32}\b/gi, '<UUID>');
  text = text.replace(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    '<UUID>',
  );
  text = text.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?\b/g, '<TS>');
  text = text.replace(/\b\d{10,13}\b/g, '<TS>');
  text = text.replace(/\b\d+\b/g, '<N>');
  return text;
}

/** 把后端 failure_reason_options 按归一化签名归并，并按次数降序 */
export function groupFailureReasons(rawOptions: unknown): PipelineReasonGroup[] {
  const list = Array.isArray(rawOptions) ? rawOptions : [];
  const map = new Map<string, PipelineReasonGroup>();
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { failure_reason?: unknown; count?: unknown };
    const rawReason = record.failure_reason == null ? '' : String(record.failure_reason);
    const signature = normalizePipelineDetailReason(rawReason);
    const count = Number.parseInt(String(record.count ?? 0), 10) || 0;
    const existing = map.get(signature);
    if (existing) {
      existing.count += count;
    } else {
      map.set(signature, {
        signature,
        representative: rawReason,
        count,
      });
    }
  }
  return Array.from(map.values()).sort((a, b) => b.count - a.count);
}

/** 下拉项文案：超过 60 字符截断并追加次数 */
export function reasonOptionLabel(group: PipelineReasonGroup): string {
  const text =
    group.representative.length > 60
      ? `${group.representative.substring(0, 60)}...`
      : group.representative;
  return `${text} (${group.count}次)`;
}

/**
 * 把参数里的 reason_filter 归一后与下拉签名匹配。
 * 匹配成功返回对应签名与选中项下标；匹配失败返回空过滤与未选中。
 */
export function resolveReasonFilter(
  reasonFilter: string,
  groups: PipelineReasonGroup[],
): { reasonFilter: string; selectedValue: string } {
  if (!reasonFilter) return { reasonFilter: '', selectedValue: '' };
  const signature = normalizePipelineDetailReason(reasonFilter);
  const index = groups.findIndex((group) => group.signature === signature);
  if (index >= 0) {
    return { reasonFilter: signature, selectedValue: String(index) };
  }
  return { reasonFilter: '', selectedValue: '' };
}

/** 时间范围字符串 → 阈值；all/未知值返回 null */
export function buildDateRange(dateRangeKey: string): DateRange | null {
  const key = String(dateRangeKey || 'all').toLowerCase();
  if (key === 'all' || !key) return null;
  const now = new Date();
  const startOfDay = (date: Date): Date =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate());
  let start: Date | undefined;
  let end: Date | undefined;
  if (key === 'today') {
    start = startOfDay(now);
    end = new Date(start.getTime() + 24 * 3600 * 1000);
  } else if (key === 'yesterday') {
    const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
    start = startOfDay(yesterday);
    end = startOfDay(now);
  } else if (key === '7d') {
    start = startOfDay(new Date(now.getTime() - 6 * 24 * 3600 * 1000));
    end = new Date(startOfDay(now).getTime() + 24 * 3600 * 1000);
  }
  return start && end ? { start, end } : null;
}

/** 解析时间：ISO（带 T）按浏览器解析；MySQL DATETIME 按本地时区手动构造 */
export function parsePipelineDetailTime(value: unknown): Date | null {
  if (!value) return null;
  const text = String(value);
  if (text.includes('T')) {
    const isoDate = new Date(text);
    return Number.isNaN(isoDate.getTime()) ? null : isoDate;
  }
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
  if (match) {
    return new Date(
      Number.parseInt(match[1] ?? '0', 10),
      Number.parseInt(match[2] ?? '1', 10) - 1,
      Number.parseInt(match[3] ?? '1', 10),
      Number.parseInt(match[4] ?? '0', 10),
      Number.parseInt(match[5] ?? '0', 10),
      Number.parseInt(match[6] ?? '0', 10),
    );
  }
  const fallback = new Date(text);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

/** 判断时间是否落在指定日期范围内（all 恒为 false） */
export function isPipelineDetailTimeInRange(time: unknown, dateRangeKey: string): boolean {
  if (!time || !dateRangeKey || dateRangeKey === 'all') return false;
  const range = buildDateRange(dateRangeKey);
  if (!range) return false;
  const parsed = parsePipelineDetailTime(time);
  return Boolean(parsed && parsed >= range.start && parsed < range.end);
}

/** 取失败记录项的时间（字符串项直接视作时间） */
export function cfEntryTime(entry: PipelineCfTimeEntry): string {
  if (typeof entry === 'string') return entry;
  return entry.time || '';
}

/** 用 build_url 索引构建明细（同一 build_url 只保留首条） */
export function buildDetailMap(
  buildDetails: PipelineBuildDetail[] | null | undefined,
): Map<string, PipelineBuildDetail> {
  const map = new Map<string, PipelineBuildDetail>();
  for (const detail of Array.isArray(buildDetails) ? buildDetails : []) {
    if (detail && detail.build_url && !map.has(detail.build_url)) {
      map.set(detail.build_url, detail);
    }
  }
  return map;
}

/** 从 cf 记录（或回退构建起始时间）解析时间字符串 */
function cfTimeText(
  entry: PipelineCfTimeEntry,
  detailMap: Map<string, PipelineBuildDetail>,
): string {
  const entryTime = cfEntryTime(entry);
  if (entryTime) return entryTime;
  if (typeof entry !== 'string' && Array.isArray(entry.build_urls) && entry.build_urls[0]) {
    const detail = detailMap.get(entry.build_urls[0]);
    if (detail?.start_time) return detail.start_time;
  }
  return '';
}

/** 失败原因过滤：只保留同签名原因，并按时间范围过滤构建与失败记录 */
export function filterItemDetails(
  item: PipelineCase,
  reasonSig: string,
  dateRange: DateRange | null,
): PipelineCase {
  const details = (item.failure_details ?? [])
    .map((detail): PipelineFailureDetail | null => {
      if (
        reasonSig &&
        normalizePipelineDetailReason(detail.failure_reason ?? '') !== reasonSig
      ) {
        return null;
      }
      let builds = detail.build_details ?? [];
      if (dateRange) {
        builds = builds.filter((build) => {
          const time = parsePipelineDetailTime(build.start_time);
          return Boolean(time && time >= dateRange.start && time < dateRange.end);
        });
      }
      let cfTimes = detail.cf_time_list ?? [];
      if (dateRange && cfTimes.length > 0) {
        const detailMap = buildDetailMap(builds);
        cfTimes = cfTimes.filter((entry) => {
          const timeText = cfTimeText(entry, detailMap);
          const time = parsePipelineDetailTime(timeText);
          return Boolean(time && time >= dateRange.start && time < dateRange.end);
        });
      }
      if (
        builds.length === 0 &&
        dateRange &&
        cfTimes.length === 0 &&
        (Number(detail.cf_count) || 0) === 0
      ) {
        return null;
      }
      return {
        ...detail,
        build_details: builds,
        cf_time_list: cfTimes,
        cf_count: dateRange ? cfTimes.length || detail.cf_count : detail.cf_count ?? cfTimes.length,
      };
    })
    .filter((detail): detail is PipelineFailureDetail => detail !== null);
  return { ...item, failure_details: details };
}

/**
 * 综合应用筛选条件。
 * 失败分析 tab 跳转（fromFailure）时按失败记录时间判断；
 * 普通浏览按用例级 last_failure_time 判断，与旧页面口径一致。
 */
export function applyPipelineFilters(
  data: PipelineCase[],
  filter: PipelineFilterState,
  fromFailure: boolean,
): PipelineCase[] {
  const keyword = (filter.caseFilter || '').trim().toLowerCase();
  const reasonSig = filter.reasonFilter;
  const dateRange = buildDateRange(filter.dateRange || 'all');

  return data
    .filter((item) => {
      const name = (item.real_case_name || item.case_name || '').toLowerCase();
      if (keyword && !name.includes(keyword)) return false;

      if (reasonSig) {
        const matched = (item.failure_details ?? []).some(
          (detail) =>
            normalizePipelineDetailReason(detail.failure_reason ?? '') === reasonSig,
        );
        if (!matched) return false;
      }

      if (dateRange) {
        if (fromFailure) {
          const hasFailureInRange = (item.failure_details ?? []).some((detail) => {
            const cfTimes = detail.cf_time_list ?? [];
            const detailMap = buildDetailMap(detail.build_details);
            return cfTimes.some((entry) => {
              const time = parsePipelineDetailTime(cfTimeText(entry, detailMap));
              return Boolean(time && time >= dateRange.start && time < dateRange.end);
            });
          });
          if (!hasFailureInRange) return false;
        } else if (item.last_failure_time) {
          const time = parsePipelineDetailTime(item.last_failure_time);
          if (!time || time < dateRange.start || time >= dateRange.end) return false;
        } else {
          return false;
        }
      }
      return true;
    })
    .map((item) => {
      if (!reasonSig && !dateRange) return item;
      return filterItemDetails(item, reasonSig, dateRange);
    });
}

/** 给用例附加稳定唯一 key（优先业务 id，其次用例名，最后下标兜底） */
export function withCaseKeys(cases: PipelineCase[]): PipelineCaseRow[] {
  return cases.map((item, index) => {
    const rawKey = item.id ?? item.case_name ?? item.real_case_name ?? '';
    const key = rawKey === null || rawKey === undefined || rawKey === '' ? '' : String(rawKey);
    return { ...item, __key: key || `__index_${index}`, __index: index };
  });
}

/** 用例级失败次数 */
export function caseFailCount(item: PipelineCase): number {
  return Number.parseInt(String(item.fail_count ?? 0), 10) || 0;
}

/** 通过率（四舍五入整数百分比） */
export function casePassRate(item: PipelineCase): number {
  const totalRuns = Number.parseInt(String(item.total_runs ?? 0), 10) || 0;
  if (totalRuns <= 0) return 0;
  const passed = Number.parseInt(String(item.pass_count ?? 0), 10) || 0;
  return Math.round((passed / totalRuns) * 100);
}

/** 统计时间范围内的失败记录次数（cf_time_list 时间优先，缺失回退 build 起始时间） */
export function countRangeFailures(item: PipelineCase, dateRangeKey: string): number {
  if (!dateRangeKey || dateRangeKey === 'all') return 0;
  let count = 0;
  for (const detail of item.failure_details ?? []) {
    const cfTimes = detail.cf_time_list ?? [];
    if (cfTimes.length === 0) continue;
    const detailMap = buildDetailMap(detail.build_details);
    for (const entry of cfTimes) {
      const time = cfTimeText(entry, detailMap);
      if (isPipelineDetailTimeInRange(time, dateRangeKey)) count += 1;
    }
  }
  return count;
}

/** 用例状态标签：成功 / 失败（含时间范围内失败次数） */
export function caseStatusDisplay(
  item: PipelineCase,
  dateRangeKey: string,
): StatusTagDisplay {
  const failCount = caseFailCount(item);
  const rangeFailures = countRangeFailures(item, dateRangeKey || 'all');
  const success = failCount === 0 && rangeFailures === 0;
  if (success) {
    return { text: '✓ 成功', cls: 'tag tag-auto', success: true };
  }
  if (dateRangeKey !== 'all' && rangeFailures > 0 && rangeFailures !== failCount) {
    return {
      text: `✗ 失败 ${failCount}次（时间范围内 ${rangeFailures}次）`,
      cls: 'tag tag-bug',
      success: false,
    };
  }
  return { text: `✗ 失败 ${failCount}次`, cls: 'tag tag-bug', success: false };
}

/** 用例名称（真实名称优先） */
export function caseDisplayName(item: PipelineCase): string {
  return item.real_case_name || '未知用例';
}

/** 关键字高亮拆分（大小写不敏感，返回需要突出显示的片段） */
export function highlightKeywordParts(text: string, keyword: string): HighlightPart[] {
  const kw = keyword.trim();
  if (!kw) return [{ text, mark: false }];
  const parts: HighlightPart[] = [];
  const lowerText = text.toLowerCase();
  const lowerKw = kw.toLowerCase();
  let cursor = 0;
  while (cursor < text.length) {
    const index = lowerText.indexOf(lowerKw, cursor);
    if (index < 0) {
      parts.push({ text: text.slice(cursor), mark: false });
      break;
    }
    if (index > cursor) parts.push({ text: text.slice(cursor, index), mark: false });
    parts.push({ text: text.slice(index, index + kw.length), mark: true });
    cursor = index + kw.length;
  }
  return parts.length > 0 ? parts : [{ text, mark: false }];
}

/** 日期范围中文文案 */
export function dateRangeText(dateRangeKey: string): string {
  if (dateRangeKey === 'today') return '今天';
  if (dateRangeKey === 'yesterday') return '昨天';
  return '最近7天';
}

/** 顶部过滤提示条片段（按标签+最终文本展示） */
export function buildFilterHintParts(
  filter: PipelineFilterState,
  groups: PipelineReasonGroup[],
): FilterHintPart[] {
  const parts: FilterHintPart[] = [];
  const kw = (filter.caseFilter || '').trim();
  if (kw) parts.push({ label: '用例名', value: kw });
  if (filter.reasonFilter) {
    const matched = groups.find((group) => group.signature === filter.reasonFilter);
    const raw = matched ? matched.representative : filter.reasonFilter;
    const reasonText = raw.length > 40 ? `${raw.substring(0, 40)}...` : raw;
    parts.push({ label: '失败原因', value: reasonText });
  }
  if ((filter.dateRange || 'all') !== 'all') {
    parts.push({
      label: '时间范围',
      value: dateRangeText(filter.dateRange || 'all'),
    });
  }
  return parts;
}

/** 空结果提示的原因列表 */
export function buildEmptyFilterReasons(filter: PipelineFilterState): string[] {
  const reasons: string[] = [];
  const kw = (filter.caseFilter || '').trim();
  if (kw) reasons.push(`用例名「${kw}」`);
  if (filter.reasonFilter) {
    reasons.push(
      `失败原因包含"${filter.reasonFilter.substring(0, 40)}${
        filter.reasonFilter.length > 40 ? '...' : ''
      }"`,
    );
  }
  if ((filter.dateRange || 'all') !== 'all') {
    reasons.push(`时间范围${dateRangeText(filter.dateRange || 'all')}`);
  }
  return reasons;
}

/** 统计卡片数据 */
export function computeCaseStats(data: PipelineCase[]): PipelineStats {
  const total = data.length;
  const failed = data.filter((item) => (Number(item.fail_count) || 0) > 0).length;
  const passed = total - failed;
  let issueCount = 0;
  let createdIssueCount = 0;
  for (const item of data) {
    const details = item.failure_details ?? [];
    issueCount += details.length;
    createdIssueCount += details.filter((detail) => Boolean(detail.issue_url)).length;
  }
  return { total, failed, passed, issueCount, createdIssueCount };
}

/** 问题数卡片文本：有已创建 Issue 时展示「已创建/总数」 */
export function issueStatText(stats: PipelineStats): string {
  return stats.createdIssueCount > 0
    ? `${stats.createdIssueCount}/${stats.issueCount}`
    : String(stats.issueCount);
}

/** 失败类型标签样式 */
export function failureTypeTagClass(type: unknown): string {
  const map: Record<string, string> = {
    待确认: 'tag-pending',
    产品bug: 'tag-bug',
    产品变更: 'tag-bug',
    缺少环境: 'tag-env',
    基础设施: 'tag-env',
    测试设计: 'tag-auto',
    环境故障: 'tag-env',
    自动化问题: 'tag-auto',
  };
  return map[String(type ?? '')] || 'tag-other';
}

/** 失败原因类型文本（缺省「待确认」） */
export function failureTypeText(type: unknown): string {
  return type == null || type === '' ? '待确认' : String(type);
}

const HANDLE_RESULT_TAGS: Record<string, TagDisplay> = {
  handling: { text: '处理中', cls: 'tag-other' },
  waiting_bug_to_fixed: { text: '等待bug解决', cls: 'tag-bug' },
  waiting_resource: { text: '等待资源', cls: 'tag-env' },
  waiting_others_to_fixed: { text: '等待他人解决', cls: 'tag-env' },
  rerun_for_local: { text: '本地重跑中', cls: 'tag-auto' },
  rerun_for_ci: { text: 'CI重跑中', cls: 'tag-auto' },
  unmodified_and_local_rerun_passed: { text: '未修改&本地重跑通过', cls: 'tag-auto' },
  unmodified_and_ci_rerun_passed: { text: '未修改&CI重跑通过', cls: 'tag-auto' },
  modified_and_local_rerun_passed: { text: '修改&本地重跑通过', cls: 'tag-auto' },
  modified_and_ci_rerun_passed: { text: '修改&CI重跑通过', cls: 'tag-auto' },
  manual_passed: { text: '人工执行通过', cls: 'tag-auto' },
  delete_case: { text: '删除用例', cls: 'tag-other' },
  waiting_modify: { text: '等待测试设计修改', cls: 'tag-env' },
  unhandle: { text: '未处理', cls: 'tag-pending' },
};

const PROCESS_STATUS_TAGS: Record<string, string> = {
  待确认: 'tag-pending',
  处理中: 'tag-other',
  等待bug解决: 'tag-bug',
  等待资源: 'tag-env',
  等待他人解决: 'tag-env',
  本地重跑中: 'tag-auto',
  CI重跑中: 'tag-auto',
  '未修改&本地重跑通过': 'tag-auto',
  '未修改&CI重跑通过': 'tag-auto',
  '修改&本地重跑通过': 'tag-auto',
  '修改&CI重跑通过': 'tag-auto',
  人工执行通过: 'tag-auto',
  删除用例: 'tag-other',
};

/**
 * 处理结果标签（与 test-suite.js getHandleResultTag 等价）。
 * unhandle 返回 null，由调用方改为展示 process_status 纯文本（与旧页面一致）。
 */
export function handleResultTag(handleResult: unknown): TagDisplay | null {
  const value = handleResult == null || handleResult === '' ? 'unhandle' : String(handleResult);
  if (value === 'unhandle') return null;
  const mapped = HANDLE_RESULT_TAGS[value];
  if (mapped) return mapped;
  return {
    text: value || '待确认',
    cls: PROCESS_STATUS_TAGS[value] || 'tag-pending',
  };
}

/** 处理状态纯文本（旧 process_status） */
export function processStatusText(processStatus: unknown): string {
  return processStatus == null || processStatus === '' ? '待确认' : String(processStatus);
}

/** 日期时间格式化：YYYY-MM-DD HH:mm:ss（本地时区），空值返回 '-' */
export function formatPipelineDetailDateTime(value: unknown): string {
  if (!value) return '-';
  const date = parsePipelineDetailTime(value);
  if (!date) return '-';
  const pad = (num: number): string => String(num).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** 构造 CRH 流水线构建列表链接（与旧页面一致） */
export function buildCrhUrl(
  pipelineId: unknown,
  name: unknown,
  feature: unknown,
): string {
  if (!pipelineId) return '';
  const base =
    'https://crh.sangfor.com/#/ares/test-manage/assembly-line-manage/components/standardlinetab/detail';
  const featurePart = feature ? `&feature=${encodeURIComponent(String(feature))}` : '';
  return `${base}?id=${encodeURIComponent(String(pipelineId))}&name=${encodeURIComponent(
    String(name || ''),
  )}&tab=LineTable${featurePart}&pageTab=buildProcess`;
}

/** 详情按钮文案：优先构建记录数，其次失败次数 */
export function detailButtonText(detail: PipelineFailureDetail): string {
  const buildDetails = detail.build_details ?? [];
  const cfCount = Number.parseInt(String(detail.cf_count ?? 0), 10) || 0;
  const count = buildDetails.length > 0 ? buildDetails.length : cfCount > 0 ? cfCount : 0;
  return count > 0 ? `详情(${count})` : '详情';
}

/**
 * 失败详情弹窗数据分组（与旧 showPipelineDetailFailureDetail 等价）：
 * 以 cf_time_list 为主按 build_url[0] 分组，build_details 提供更准确的开始时间与环境。
 */
export function buildDetailPopupModel(
  detail: PipelineFailureDetail,
  caseName: string,
): DetailPopupModel {
  const buildDetails = detail.build_details ?? [];
  const cfTimes = detail.cf_time_list ?? [];
  const cfCount = Number.parseInt(String(detail.cf_count ?? 0), 10) || 0;
  const cfLastTime = detail.cf_last_time || null;
  const envInfos = detail.env_infos || '';
  const failureReason = detail.failure_reason || '未知错误';
  const detailMap = buildDetailMap(buildDetails);

  const firstEntry = cfTimes[0];
  const groupCaseName =
    firstEntry && typeof firstEntry !== 'string' && firstEntry.full_case_name
      ? firstEntry.full_case_name
      : caseName;

  interface GroupAccumulator {
    key: string;
    buildUrls: string[];
    envInfo: string;
    time: string;
    startTime: string;
    endTime: string;
    failures: Array<{ caseId: string; envInfo: string; time: string; caseName: string }>;
  }
  const groupMap = new Map<string, GroupAccumulator>();
  let totalFailures = 0;
  for (const entry of cfTimes) {
    const item: PipelineCfTimeItem =
      typeof entry === 'string' ? { time: entry } : entry;
    const buildUrls = Array.isArray(item.build_urls) ? item.build_urls : [];
    const firstUrl = buildUrls[0] || '';
    const key = firstUrl || `__no_url__${item.case_id || ''}`;
    const buildDetail = firstUrl ? detailMap.get(firstUrl) : undefined;
    const realStart = buildDetail?.start_time || '';
    const itemTime = realStart || item.time || '';
    let slot = groupMap.get(key);
    if (!slot) {
      slot = {
        key,
        buildUrls,
        envInfo: item.env_info || '',
        time: itemTime,
        startTime: '',
        endTime: '',
        failures: [],
      };
      groupMap.set(key, slot);
    }
    slot.failures.push({
      caseId: item.case_id == null ? '' : String(item.case_id),
      envInfo: item.env_info || '',
      time: itemTime,
      caseName: item.full_case_name || caseName || '',
    });
    totalFailures += 1;
    const currentTime = slot.time ? parsePipelineDetailTime(slot.time) : null;
    const candidateTime = itemTime ? parsePipelineDetailTime(itemTime) : null;
    if (candidateTime && (!currentTime || candidateTime < currentTime)) {
      slot.time = itemTime;
    }
  }

  for (const slot of groupMap.values()) {
    if (slot.key.startsWith('__no_url__')) continue;
    const buildDetail = detailMap.get(slot.key);
    if (!buildDetail) continue;
    slot.startTime = buildDetail.start_time || '';
    slot.endTime = buildDetail.end_time || '';
    if (!slot.envInfo && buildDetail.env_info) slot.envInfo = buildDetail.env_info;
  }

  const sorted = Array.from(groupMap.values()).sort((a, b) => {
    const timeA = parsePipelineDetailTime(a.startTime || a.time);
    const timeB = parsePipelineDetailTime(b.startTime || b.time);
    return (timeB?.getTime() ?? 0) - (timeA?.getTime() ?? 0);
  });

  const groups: DetailPopupGroup[] = sorted.map((slot, index) => {
    const startText = slot.startTime ? formatPipelineDetailDateTime(slot.startTime) : '';
    const cfTimeTextValue = slot.time ? formatPipelineDetailDateTime(slot.time) : '';
    const buildIdMatch = slot.buildUrls[0]?.match(/[?&]id=([^&]+)/);
    let buildId = '';
    if (buildIdMatch && buildIdMatch[1]) {
      try {
        buildId = decodeURIComponent(buildIdMatch[1]);
      } catch {
        buildId = buildIdMatch[1];
      }
    }
    const label = buildId || slot.envInfo || `#${index + 1}`;
    const caseNameForGroup = slot.failures[0]?.caseName || groupCaseName || '';
    return {
      key: slot.key,
      label,
      caseName: caseNameForGroup,
      envInfo: slot.envInfo,
      timeText: startText
        ? `开始: ${startText}`
        : cfTimeTextValue
          ? `失败时间: ${cfTimeTextValue}`
          : '',
      failCount: slot.failures.length,
      buildLinks: slot.buildUrls,
      failures: slot.failures.map((failure) => ({
        cidShort: failure.caseId
          ? String(failure.caseId).replace(/-/g, '').slice(-8)
          : '',
        envInfo: failure.envInfo,
        time: failure.time ? formatPipelineDetailDateTime(failure.time) : '',
      })),
    };
  });

  const base: DetailPopupModel = {
    title: `${caseName} - 失败详情`,
    failureReason,
    envInfos,
    totalText: '',
    emptyText: '',
    groups,
  };
  if (groups.length === 0 && cfCount === 0) {
    return { ...base, emptyText: '无失败记录' };
  }
  if (groups.length === 0) {
    return { ...base, emptyText: `失败 ${cfCount} 次，但失败记录列表为空。` };
  }
  const totalText = `共 ${groups.length} 个构建记录 / ${totalFailures} 次失败${
    cfLastTime ? `（最近: ${formatPipelineDetailDateTime(cfLastTime)}）` : ''
  }`;
  return { ...base, totalText };
}

/** Issue 模板文本（td_template 为空时按旧 generatePipelineIssueTemplate 口径拼接） */
export function generateIssueTemplate(data: IssueTemplateData): string {
  const failureReason =
    data.failure_reason == null ? '' : String(data.failure_reason);

  let template = `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：
否

## 2、环境信息与日志链接（必填）：
### 2.1、HCI版本信息
SSH获取版本信息

### 2.2、SCP版本信息
不涉及

### 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）
${data.env_info}`;

  if (data.collect_log_links) {
    template += `\n\n**采集日志链接：**\n${data.collect_log_links}`;
  }

  template += `

## 3、问题时间（必填）：
共出现${data.problem_count}次
>>>
${data.problem_times}
>>>

## 4、执行操作和参数（必填）：
### 4.1【给出参数，虚拟机id、名称等创建、编辑参数】
流水线名称：${data.pipeline_name}
失败用例：${data.case_name}

### 4.2 【流水线报错】（复制页面日志的文字） 备注：能贴文字就不要贴图片
\`\`\`
${failureReason}
\`\`\`

## 5、问题现象（必填）：
${data.case_name} 执行失败：${failureReason.substring(0, 200)}${failureReason.length > 200 ? '...' : ''}

## 6、期望现象（必填）：
用例应该执行成功`;

  return template;
}

/** 解析 td_template，空值回退本地模板 */
export function resolveIssueDescription(data: IssueTemplateData): string {
  if (typeof data.td_template === 'string' && data.td_template.trim() !== '') {
    return data.td_template;
  }
  return generateIssueTemplate(data);
}

/** Issue 标题：`{流水线名}失败：{用例名} - {失败原因前50字}` */
export function buildIssueTitle(
  pipelineName: unknown,
  caseName: string,
  failureReason: string,
): string {
  const trimmed =
    failureReason.length > 50 ? `${failureReason.substring(0, 50)}...` : failureReason;
  return `${pipelineName == null ? '' : String(pipelineName)}失败：${caseName} - ${trimmed}`;
}

/** 同步结果提示文案（含错误与提示） */
export function buildSyncSummaryText(result: {
  builds?: unknown;
  cases?: unknown;
  failures?: unknown;
  errors?: unknown;
  error?: unknown;
}): string {
  const errorList = Array.isArray(result.errors) ? result.errors : [];
  const errorText = errorList
    .map((item: unknown) => {
      if (item && typeof item === 'object' && 'error' in item) {
        const err = (item as { error?: unknown }).error;
        return err == null ? '' : String(err);
      }
      return item == null ? '' : String(item);
    })
    .filter(Boolean)
    .join('; ');
  let message = `同步完成！\n构建数: ${Number(result.builds) || 0}\n用例结果: ${
    Number(result.cases) || 0
  }\n失败记录: ${Number(result.failures) || 0}`;
  if (errorText) message += `\n\n错误: ${errorText}`;
  if (result.error) message += `\n\n提示: ${String(result.error)}`;
  return message;
}

/** 分类弹窗行数据（与旧 openPipelineDetailClassifyFromBtn 的 rowData 口径一致） */
export interface ClassifyRowData {
  test_result: string;
  handle_result: string;
  result_desc: string;
  test_result_detail: string;
}

/** 构造分类弹窗行数据 */
export function buildClassifyRowData(detail: PipelineFailureDetail): ClassifyRowData {
  const testResult = detail.test_result || 'auto_failed';
  const handleResult = detail.handle_result || 'unhandle';
  const resultDesc = detail.result_desc || '';
  let testResultDetail = '';
  if (detail.test_result_detail) {
    testResultDetail =
      typeof detail.test_result_detail === 'string'
        ? detail.test_result_detail
        : JSON.stringify(detail.test_result_detail);
  }
  return {
    test_result: testResult,
    handle_result: handleResult,
    result_desc: resultDesc,
    test_result_detail: testResultDetail,
  };
}

/** 解析页面参数中 per-failure 过滤跳转标志（兼容 boolean 与字符串） */
export function isTruthyFlag(value: unknown): boolean {
  return value === true || value === '1' || value === 'true';
}
