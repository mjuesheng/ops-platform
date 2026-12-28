/**
 * 巡检详情页纯数据模型。
 *
 * 职责：把 `/api/ops/inspections/:id`、`/api/ops/item-types`、`/api/ops/inspections/:id/items`
 * 的原始响应转成页面展示用的视图数据：头部信息、失败原因文案、采集状态、巡检项分组与结果摘要、
 * 操作按钮类型、详情弹窗（core 文件 / 横幅告警 / 脚本输出）以及 Issue 草稿文案。
 * 口径与旧 `Web_UI/pages/inspection-detail.js` 保持一致（日志合并项、流水线巡检、core→服务、banner→平台、其余→系统）。
 */
import type { InspectionConfirmInfo, InspectionItemRow, InspectionItemType } from '../../api/ops';
import type { IssueDraftPayload } from '../issues/issueDraft';

export type Tone = 'ok' | 'fail' | 'warn' | 'info' | 'muted' | 'neutral';

/* ------------------------------ 状态 ------------------------------ */

export interface InspectionStatusView {
  text: string;
  tone: Tone;
}

export function inspectionStatusView(status: string | undefined | null): InspectionStatusView {
  const map: Record<string, InspectionStatusView> = {
    running: { text: '进行中', tone: 'info' },
    completed: { text: '已完成', tone: 'ok' },
    failed: { text: '失败', tone: 'fail' },
  };
  const key = status || 'unknown';
  return map[key] ?? { text: key, tone: 'muted' };
}

export function inspectionItemStatusView(status: string | undefined | null): InspectionStatusView {
  const map: Record<string, InspectionStatusView> = {
    pending: { text: '待执行', tone: 'muted' },
    running: { text: '进行中', tone: 'info' },
    completed: { text: '已完成', tone: 'ok' },
    failed: { text: '失败', tone: 'fail' },
    warning: { text: '警告', tone: 'warn' },
    skipped: { text: '已跳过', tone: 'muted' },
  };
  const key = status || 'pending';
  return map[key] ?? { text: key, tone: 'muted' };
}

/* ------------------------------ 头部信息 ------------------------------ */

export interface InspectionHeaderView {
  id: string;
  envText: string;
  statusText: string;
  statusTone: Tone;
  envType: string;
  timeText: string;
  /** 失败原因，非失败时为空字符串（不显示错误行） */
  failureReason: string;
  /** confirmed === 0 时显示可点击的「✓ 确认巡检」 */
  confirmDisabled: boolean;
  confirmText: string;
  confirmTone: Tone;
}

/** 与旧页面一致：仅 status==='failed' 时解析 report/error_message。 */
export function parseFailureReason(data: Record<string, unknown> | null | undefined): string {
  if (!data || data.status !== 'failed') return '';
  const raw = data.report || data.error_message || '';
  if (!raw) return '巡检失败（具体原因未知）';
  let r: Record<string, unknown>;
  try {
    r = typeof raw === 'string' ? (JSON.parse(raw) as Record<string, unknown>) : (raw as Record<string, unknown>);
  } catch {
    return String(raw);
  }
  if (r.login_failed) {
    let msg = '前台登录失败（用户名或密码错误）';
    if (r.login_user) msg += `\n登录账号：${String(r.login_user)}`;
    if (r.login_password) msg += `\n登录密码：${String(r.login_password)}`;
    return msg;
  }
  if (r.ssh_failed) {
    let msg = 'SSH 连接失败';
    if (r.ssh_user) msg += `\nSSH 账号：${String(r.ssh_user)}`;
    if (r.ssh_password) msg += `\nSSH 密码：${String(r.ssh_password)}`;
    return msg;
  }
  if (r.timeout) return '巡检超时';
  if (r.network_error) return `网络错误：${String(r.network_error)}`;
  if (r.error) return String(r.error);
  if (r.message) return String(r.message);
  if (r.errorMsg) return String(r.errorMsg);
  return String(raw);
}

export function buildInspectionHeaderView(data: InspectionConfirmInfo | null | undefined): InspectionHeaderView {
  const d = (data || {}) as Record<string, unknown>;
  const status = inspectionStatusView(d.status as string | undefined);
  const confirmedDone = d.confirmed !== 0;
  const envIp = d.env_ip ? String(d.env_ip) : '';
  const port = d.port ? String(d.port) : '443';
  return {
    id: d.id !== undefined && d.id !== null ? String(d.id) : '-',
    envText: envIp ? `${envIp}:${port}` : '-',
    statusText: status.text,
    statusTone: status.tone,
    envType: d.env_type ? String(d.env_type) : '-',
    timeText: d.create_time ? new Date(String(d.create_time)).toLocaleString('zh-CN') : '-',
    failureReason: parseFailureReason(d as Record<string, unknown>),
    confirmDisabled: confirmedDone,
    confirmText: confirmedDone ? '✓ 已确认' : '✓ 确认巡检',
    confirmTone: confirmedDone ? 'ok' : 'warn',
  };
}

/** 采集日志状态行。 */
export interface CollectLogView {
  key: string;
  dateRange: string;
  statusText: string;
  tone: Tone;
  /** 成功且带下载链接 */
  downloadLink: string;
  /** 失败时错误信息（完整文本放 title，列表截 30 字） */
  errorTitle: string;
  errorText: string;
}

export function buildCollectLogViews(logs: unknown): CollectLogView[] {
  if (!Array.isArray(logs)) return [];
  return logs.map((raw, index) => {
    const log = (raw || {}) as Record<string, unknown>;
    const status = log.status ? String(log.status) : 'unknown';
    let statusText = status;
    let tone: Tone = 'muted';
    let downloadLink = '';
    let errorTitle = '';
    let errorText = '';
    if (status === 'success') {
      statusText = '✓ 已采集';
      tone = 'ok';
      if (log.download_link) downloadLink = String(log.download_link);
    } else if (status === 'running') {
      statusText = `⏳ 采集中 ${log.process !== undefined && log.process !== null ? String(log.process) : '0'}%`;
      tone = 'info';
    } else if (status === 'failed') {
      statusText = '✗ 采集失败';
      tone = 'fail';
      if (log.error_msg) {
        errorTitle = String(log.error_msg);
        errorText = `${errorTitle.substring(0, 30)}...`;
      }
    } else if (status === 'not_collected') {
      statusText = '○ 未采集';
      tone = 'muted';
    }
    return {
      key: `collect-${index}`,
      dateRange: String(log.collect_log_date_range || log.collect_date || '-'),
      statusText,
      tone,
      downloadLink,
      errorTitle,
      errorText,
    };
  });
}

/* ------------------------------ 巡检项分组 ------------------------------ */

export interface InspectionItemEntry {
  code: string;
  name: string;
  icon: string;
  description: string;
  status: string;
  executed: boolean;
  resultCount: number | null;
  resultSummary: string;
  errorMsg: string;
  startTime: string;
  isLogCombined: boolean;
  isPipelineCheck: boolean;
  itemType?: InspectionItemType;
}

export type CategoryKey = 'platform' | 'service' | 'system';

export interface InspectionCategory {
  key: CategoryKey;
  name: string;
  icon: string;
  items: InspectionItemEntry[];
}

function toEntry(type: InspectionItemType, row: InspectionItemRow | undefined): InspectionItemEntry {
  const merged: Record<string, unknown> = { ...(type as unknown as Record<string, unknown>), ...(row as unknown as Record<string, unknown>) };
  return {
    code: String(merged.code ?? type.code ?? ''),
    name: String(merged.name ?? ''),
    icon: String(merged.icon ?? ''),
    description: String(merged.description ?? ''),
    status: String(merged.status ?? 'pending'),
    executed: true,
    resultCount:
      merged.result_count !== undefined && merged.result_count !== null ? Number(merged.result_count) : null,
    resultSummary: merged.result_summary !== undefined && merged.result_summary !== null ? String(merged.result_summary) : '',
    errorMsg: merged.error_msg !== undefined && merged.error_msg !== null ? String(merged.error_msg) : '',
    startTime: merged.start_time !== undefined && merged.start_time !== null ? String(merged.start_time) : '',
    isLogCombined: false,
    isPipelineCheck: false,
    itemType: type,
  };
}

/**
 * 巡检项分组：仅展示执行过的类型；operation_log / alert_log 合并为「日志巡检」；
 * pipeline_check 单独成项；core_file→服务检查；banner_alert→平台检查；其余→系统检查。
 */
export function buildInspectionCategories(
  types: InspectionItemType[] | null | undefined,
  items: InspectionItemRow[] | null | undefined,
  info?: InspectionConfirmInfo | null | undefined,
): InspectionCategory[] {
  const categories: Record<CategoryKey, InspectionCategory> = {
    platform: { key: 'platform', name: '平台检查', icon: '🖥️', items: [] },
    service: { key: 'service', name: '服务检查', icon: '⚙️', items: [] },
    system: { key: 'system', name: '系统检查', icon: '🔧', items: [] },
  };
  const rawItems = Array.isArray(items) ? items : [];
  const rawTypes = Array.isArray(types) ? types : [];
  const inspectionCompleted = info?.status === 'completed' && !info?.login_failed;
  let logCombinedAdded = false;

  for (const type of rawTypes) {
    const executedItem = rawItems.find((item) => item.item_code === type.code);
    const logFallback =
      inspectionCompleted && (type.code === 'operation_log' || type.code === 'alert_log');
    const isExecuted = !!executedItem || logFallback;
    if (!isExecuted) continue;

    const entry = toEntry(type, executedItem);
    if (type.code === 'operation_log' || type.code === 'alert_log') {
      if (logCombinedAdded) continue;
      logCombinedAdded = true;
      categories.platform.items.push({
        ...entry,
        code: 'log_inspection',
        name: '日志巡检',
        icon: '📊',
        description: '操作日志和告警日志分析',
        status: executedItem?.status ? String(executedItem.status) : 'completed',
        isLogCombined: true,
      });
    } else if (type.code === 'pipeline_check') {
      categories.platform.items.push({
        ...entry,
        code: 'pipeline_check',
        name: '流水线巡检',
        icon: '🔧',
        description: '本环境在巡检时间范围内流水线失败用例分析',
        status: executedItem?.status ? String(executedItem.status) : 'completed',
        isPipelineCheck: true,
      });
    } else if (type.code === 'core_file') {
      categories.service.items.push(entry);
    } else if (type.code === 'banner_alert') {
      categories.platform.items.push(entry);
    } else {
      categories.system.items.push(entry);
    }
  }
  return (['platform', 'service', 'system'] as CategoryKey[]).map((key) => categories[key]).filter((c) => c.items.length > 0);
}

export function inspectionProgress(items: InspectionItemRow[] | null | undefined): {
  completed: number;
  total: number;
  text: string;
} {
  const rows = Array.isArray(items) ? items : [];
  const completed = rows.filter((item) => item.status === 'completed').length;
  const total = rows.length;
  return { completed, total, text: `${completed}/${total}` };
}

/** 把流水线失败用例数注入 pipeline_check 项（返回新数组，不改原对象）。 */
export function patchPipelineFailureCount(categories: InspectionCategory[], count: number): InspectionCategory[] {
  return categories.map((category) => ({
    ...category,
    items: category.items.map((item) => (item.isPipelineCheck ? { ...item, resultCount: count } : item)),
  }));
}

/* ------------------------------ 卡片结果与操作 ------------------------------ */

export interface ItemResultPart {
  label: string;
  value: string;
  tone: Tone;
}

export interface ItemResultView {
  kind: 'parts' | 'text' | 'none';
  parts: ItemResultPart[];
  text: string;
}

function parseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object') return raw as Record<string, unknown>;
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function buildItemResultView(
  entry: InspectionItemEntry,
  info: InspectionConfirmInfo | null | undefined,
): ItemResultView {
  const status = entry.status || 'pending';
  const d = (info || {}) as Record<string, unknown>;
  if (entry.isPipelineCheck) {
    if (status === 'completed' || status === 'warning') {
      const failCount = entry.resultCount || 0;
      return {
        kind: 'parts',
        parts: [{ label: '失败用例:', value: String(failCount), tone: failCount > 0 ? 'fail' : 'ok' }],
        text: '',
      };
    }
    if (status === 'pending') return { kind: 'text', parts: [], text: '未执行' };
  }
  if (entry.isLogCombined) {
    const failUlog = Number(d.fail_ulog) || 0;
    const timeoutUlog = Number(d.timeout_ulog) || 0;
    const totalAlert = Number(d.total_alert) || 0;
    const issueCount = Number(d.issue_count) || 0;
    return {
      kind: 'parts',
      parts: [
        { label: '失败:', value: String(failUlog), tone: failUlog > 0 ? 'fail' : 'ok' },
        { label: '超时:', value: String(timeoutUlog), tone: timeoutUlog > 0 ? 'warn' : 'neutral' },
        { label: '告警:', value: String(totalAlert), tone: totalAlert > 0 ? 'warn' : 'neutral' },
        { label: '提单:', value: String(issueCount), tone: issueCount > 0 ? 'info' : 'neutral' },
      ],
      text: '',
    };
  }
  if (entry.code === 'banner_alert' && entry.resultSummary) {
    const bannerData = parseJsonObject(entry.resultSummary);
    if (bannerData) {
      const totalBanners = entry.resultCount || 0;
      const ignoredCount = Number(bannerData.ignored_count) || 0;
      return {
        kind: 'parts',
        parts: [
          { label: '总数:', value: String(totalBanners), tone: totalBanners > 0 ? 'warn' : 'ok' },
          { label: '忽略:', value: String(ignoredCount), tone: 'neutral' },
        ],
        text: '',
      };
    }
    return { kind: 'parts', parts: [{ label: '', value: `${entry.resultCount || 0} 条`, tone: 'warn' }], text: '' };
  }
  if (entry.code === 'core_file') {
    const totalCount = entry.resultCount || 0;
    let ignoredCount = 0;
    const m = entry.resultSummary.match(/已忽略[:\s]*(\d+)\s*个/);
    if (m) ignoredCount = parseInt(m[1], 10) || 0;
    const newCount = Math.max(0, totalCount - ignoredCount);
    return {
      kind: 'parts',
      parts: [
        { label: '新 core:', value: String(newCount), tone: newCount > 0 ? 'fail' : 'ok' },
        { label: '已忽略:', value: String(ignoredCount), tone: 'neutral' },
      ],
      text: '',
    };
  }
  if (entry.resultCount !== null) {
    const count = entry.resultCount;
    return { kind: 'parts', parts: [{ label: '', value: `${count} 条`, tone: count > 0 ? 'warn' : 'ok' }], text: '' };
  }
  if (entry.resultSummary) return { kind: 'text', parts: [], text: entry.resultSummary };
  return { kind: 'text', parts: [], text: '-' };
}

export type InspectionItemActionKind = 'pipeline' | 'log' | 'detail' | 'execute';

export interface InspectionItemActionView {
  kind: InspectionItemActionKind;
  label: string;
  primary: boolean;
  /** 仅 kind==='log' 有效 */
  logType: string;
}

const LOG_TYPE_MAP: Record<string, string> = {
  log_inspection: '',
  operation_log: 'ulog',
  alert_log: 'alert',
};

export function buildItemActionView(entry: InspectionItemEntry): InspectionItemActionView | null {
  const status = entry.status || 'pending';
  if (entry.isPipelineCheck) {
    if (entry.executed && (status === 'completed' || status === 'running' || status === 'warning')) {
      return { kind: 'pipeline', label: '查看流水线', primary: true, logType: '' };
    }
    if (status === 'failed') return { kind: 'detail', label: '查看错误', primary: false, logType: '' };
    return null;
  }
  if (entry.isLogCombined || entry.code === 'operation_log' || entry.code === 'alert_log') {
    if (entry.executed && (status === 'completed' || status === 'running')) {
      return {
        kind: 'log',
        label: '查看日志',
        primary: true,
        logType: LOG_TYPE_MAP[entry.code] ?? '',
      };
    }
  }
  if (entry.executed && (status === 'completed' || status === 'warning')) {
    return { kind: 'detail', label: '查看详情', primary: false, logType: '' };
  }
  if (entry.executed && status === 'failed') {
    return { kind: 'detail', label: '查看错误', primary: false, logType: '' };
  }
  if (!entry.executed) return { kind: 'execute', label: '执行', primary: false, logType: '' };
  return null;
}

/* ------------------------------ 详情弹窗 ------------------------------ */

export interface StaticItemInfo {
  label: string;
  lines: [string, string];
}

export const STATIC_ITEM_INFO: Record<string, StaticItemInfo> = {
  process_check: {
    label: '后台进程检查',
    lines: ['检查后台关键进程状态。', '检查包括：数据库服务、Web服务、SSH服务等关键进程。'],
  },
  storage_check: {
    label: '存储空间检查',
    lines: ['检查存储空间使用情况。', '检查各分区使用率，阈值可配置。'],
  },
  network_check: {
    label: '网络连通检查',
    lines: ['检查节点网络连通性。', '检查与关键地址的连通性。'],
  },
};

export interface CoreFileView {
  key: string;
  name: string;
  path: string;
  hostname: string;
  timeRaw: string;
  sizeRaw: number;
  timeText: string;
  sizeText: string;
  statusText: string;
  statusTone: Tone;
}

export function formatFileSize(bytes: number | string | undefined | null): string {
  const n = Number.parseInt(String(bytes ?? 0), 10) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatLocaleTime(value: unknown): string {
  if (!value) return '-';
  try {
    return new Date(String(value)).toLocaleString('zh-CN');
  } catch {
    return '-';
  }
}

function parseCoreFilesFromSummary(summary: string): unknown[] {
  const m = summary.match(/__CORE_FILES_JSON__:(.+)$/s);
  if (!m) return [];
  try {
    const parsed = JSON.parse(m[1]) as unknown;
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function buildCoreFileViews(resultSummary: string): CoreFileView[] {
  return parseCoreFilesFromSummary(resultSummary).map((raw, idx) => {
    const f = (raw || {}) as Record<string, unknown>;
    const status = String(f.status || '');
    const tone: Tone = status === 'ignored' ? 'muted' : status === 'uncollected' ? 'warn' : 'ok';
    const statusText = status === 'ignored' ? '已忽略' : status === 'uncollected' ? '未采集' : '已采集';
    return {
      key: `core-${idx}`,
      name: String(f.name ?? ''),
      path: String(f.path ?? ''),
      hostname: String(f.hostname ?? ''),
      timeRaw: f.time !== undefined && f.time !== null ? String(f.time) : '',
      sizeRaw: Number(f.size) || 0,
      timeText: formatLocaleTime(f.time),
      sizeText: formatFileSize((f.size as number | string | undefined) || 0),
      statusText,
      statusTone: tone,
    };
  });
}

export interface BannerView {
  key: string;
  headerText: string;
  statusText: string;
  statusTone: Tone;
  isIgnored: boolean;
  title: string;
  content: string;
  name: string;
  category: string;
  canSubmit: boolean;
}

export interface BannerStats {
  total: number;
  ignored: number;
  active: number;
  activeTone: Tone;
}

export interface BannerParseView {
  banners: BannerView[];
  stats: BannerStats | null;
}

export function buildBannerViews(source: string, _ignoredCount?: number): BannerParseView {
  const parsed = parseJsonObject(source);
  const data = parsed || { banners: [], ignored_count: 0 };
  const rawBanners = Array.isArray(data.banners) ? data.banners : [];
  const ignoredCount = Number(data.ignored_count) || 0;
  const banners: BannerView[] = rawBanners.map((raw, idx) => {
    const b = (raw || {}) as Record<string, unknown>;
    const isIgnored = !!b.isIgnored;
    const statusText = isIgnored
      ? `已忽略: ${String(b.ignoreReason || '非bug，未更新规则库')}`
      : '待处理';
    return {
      key: `banner-${idx}`,
      headerText: String(b.title || b.content || '(无标题)'),
      statusText,
      statusTone: isIgnored ? 'muted' : 'warn',
      isIgnored,
      title: b.title ? String(b.title) : '',
      content: b.content ? String(b.content) : '',
      name: b.name ? String(b.name) : '',
      category: b.category ? String(b.category) : '',
      canSubmit: !isIgnored,
    };
  });
  const stats: BannerStats | null = banners.length
    ? (() => {
        const active = banners.length - ignoredCount;
        return {
          total: banners.length,
          ignored: ignoredCount,
          active,
          activeTone: active > 0 ? 'warn' : 'ok',
        };
      })()
    : null;
  return { banners, stats };
}

export type ItemDetailKind =
  | 'script'
  | 'core_file'
  | 'banner_alert'
  | 'process_check'
  | 'storage_check'
  | 'network_check'
  | 'generic';

export interface ItemDetailView {
  kind: ItemDetailKind;
  title: string;
  statusText: string;
  statusTone: Tone;
  countText: string;
  countTone: Tone;
  startTimeText: string;
  summaryText: string;
  errorText: string;
  scriptPath: string;
  scriptParams: string;
  hasScriptOutput: boolean;
  scriptOutput: string;
  coreFiles: CoreFileView[];
  bannerStats: BannerStats | null;
  banners: BannerView[];
  staticInfo: StaticItemInfo | null;
}

function formatScriptOutput(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as unknown;
    return JSON.stringify(parsed, null, 2);
  } catch {
    return raw;
  }
}

export function buildItemDetailView(entry: InspectionItemEntry): ItemDetailView {
  const itemType = entry.itemType;
  const status = inspectionItemStatusView(entry.status || 'unknown');
  const count = entry.resultCount || 0;
  const kind: ItemDetailKind = (() => {
    if (itemType?.type === 'script') return 'script';
    if (entry.code === 'core_file') return 'core_file';
    if (entry.code === 'banner_alert') return 'banner_alert';
    if (entry.code === 'process_check') return 'process_check';
    if (entry.code === 'storage_check') return 'storage_check';
    if (entry.code === 'network_check') return 'network_check';
    return 'generic';
  })();
  const summaryText =
    entry.resultSummary && entry.code !== 'core_file' && !entry.resultSummary.includes('__CORE_FILES_JSON__')
      ? entry.resultSummary
      : '';
  const staticInfo = STATIC_ITEM_INFO[entry.code] ?? null;
  const coreFiles = kind === 'core_file' ? buildCoreFileViews(entry.resultSummary) : [];
  const bannerView = kind === 'banner_alert' ? buildBannerViews(entry.resultSummary) : null;
  return {
    kind,
    title: `${itemType?.icon || '📋'} ${itemType?.name || entry.code}`,
    statusText: status.text,
    statusTone: status.tone,
    countText: String(count),
    countTone: count > 0 ? 'warn' : 'ok',
    startTimeText: formatLocaleTime(entry.startTime),
    summaryText,
    errorText: entry.errorMsg,
    scriptPath: itemType?.script_path || '未配置',
    scriptParams: itemType?.script_params || '无',
    hasScriptOutput: kind === 'script' && !!entry.resultSummary,
    scriptOutput: kind === 'script' && entry.resultSummary ? formatScriptOutput(entry.resultSummary) : '',
    coreFiles,
    bannerStats: bannerView?.stats ?? null,
    banners: bannerView?.banners ?? [],
    staticInfo,
  };
}

/* ------------------------------ Issue 草稿 ------------------------------ */

export interface IssueContext {
  envIp: string;
  envType: string;
}

export function buildCoreIssueTitle(ctx: IssueContext, fileName: string): string {
  return `[Core文件] ${fileName} - ${ctx.envIp}`;
}

export function buildCoreIssueDescription(
  ctx: IssueContext,
  file: { name: string; path: string; hostname: string; timeRaw: string; sizeRaw: number },
): string {
  const timeStr = file.timeRaw ? formatLocaleTime(file.timeRaw) : '-';
  return `**环境信息**
- IP: ${ctx.envIp}
- 类型: ${ctx.envType}
- 节点: ${file.hostname}

**Core文件信息**
- 文件名: ${file.name}
- 路径: ${file.path}
- 大小: ${formatFileSize(file.sizeRaw)}
- 时间: ${timeStr}

**问题描述**
请填写core文件分析结果或问题描述...`;
}

export function buildBannerIssueTitle(ctx: IssueContext, banner: BannerView): string {
  return `[横幅告警] ${banner.headerText} - ${ctx.envIp}`;
}

export function buildBannerIssueDescription(ctx: IssueContext, banner: BannerView): string {
  return `**环境信息**
- IP: ${ctx.envIp}
- 类型: ${ctx.envType}

**横幅告警信息**
- 标题: ${banner.title || '-'}
- 内容: ${banner.content || '-'}
- 名称: ${banner.name || '-'}
- 类型: ${banner.category || '-'}

**问题描述**
请填写横幅告警分析结果或问题描述...`;
}

export interface GitlabConfigLike {
  base_url?: string;
  project?: string;
  assignee?: string;
  labels?: string[];
}

export function buildInspectionIssueDraft(
  sourceType: 'core_file' | 'banner_alert',
  title: string,
  description: string,
  config: GitlabConfigLike | null | undefined,
): Partial<IssueDraftPayload> {
  return {
    sourceType,
    failureId: '',
    title,
    description,
    baseUrl: config?.base_url || 'http://code.sangfor.org',
    project: config?.project || '',
    assignee: config?.assignee || '',
    labels: (config?.labels || []).join(', '),
    loadConfig: false,
  };
}

/* ------------------------------ window 适配 ------------------------------ */

export interface InspectionDetailWindow {
  getPageParams?: (pageName?: string) => Record<string, string> | undefined;
  switchPage?: (page: string, params?: Record<string, string> | null) => void;
  showToast?: (message: string, type?: string) => void;
  openIssueDraft?: (input: Partial<IssueDraftPayload>) => void;
  confirm?: (message?: string) => boolean;
}

export function getInspectionDetailWindow(): InspectionDetailWindow {
  return window as unknown as InspectionDetailWindow;
}

export function showInspectionDetailToast(message: string, type?: string): void {
  const fn = getInspectionDetailWindow().showToast;
  if (typeof fn === 'function') fn(message, type);
}

export function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) {
    const m = (error as { message?: unknown }).message;
    if (typeof m === 'string' && m) return m;
  }
  return String(error);
}
