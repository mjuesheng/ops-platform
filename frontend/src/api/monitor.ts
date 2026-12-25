/**
 * 监控中心（legacy /api/monitor/*、/api/mysql-monitor/*）域 API 层。
 *
 * 数据来源：Service/api_server/modules/monitor.js、Service/dfx_platform/mysql_monitor.js。
 * 口径：与旧 Web_UI/common/api.js 保持 URL、方法、参数名一致；旧接口统一返回
 *       { code, msg, data }（HTTP 200），code===0 为成功（重启/启用/保存配置时 code===2 也算成功）。
 * 页面/组件只调用本文件函数，不直接 fetch。
 */
import { apiJson, fieldText, type ApiBody, type ApiMethod, type ApiQuery, type ApiRequestOptions } from './client';

export interface CodeResult<T = unknown> {
  code?: number;
  msg?: string;
  data?: T;
  [key: string]: unknown;
}

function legacyJson<T>(path: string, options: ApiRequestOptions = {}): Promise<CodeResult<T>> {
  return apiJson<CodeResult<T>>(path, { parse: 'json-safe', ...options });
}

export interface MonitorNodeInfo {
  nodeExporter?: string;
  processExporter?: string;
  error?: string;
  processError?: string;
  latency?: number;
  seriesEstimate?: number;
  [key: string]: unknown;
}

export interface MonitorNodesMap {
  nodes?: Record<string, MonitorNodeInfo>;
  [key: string]: unknown;
}

export interface MonitorEnv {
  cluster_ip?: string;
  collect_ips?: string;
  product?: string;
  version?: string;
  arch?: string;
  nodeCount?: number;
  monitor_nodes?: string | MonitorNodesMap | null;
  monitor_status?: string;
  monitor_status_color?: string;
  monitor_enabled?: number | string | boolean;
  last_metric_time?: string;
  ssh_status?: string;
  leak_count?: number;
  [key: string]: unknown;
}

export interface MonitorCapacity {
  used?: number;
  max?: number;
  remaining?: number;
  percent?: number;
  prometheus_status?: string;
  [key: string]: unknown;
}

export interface MonitorStatusData {
  monitor_enabled?: number | boolean | string;
  monitor_enabled_at?: string;
  monitor_processes?: string;
  monitor_port?: number;
  process_port?: number;
  monitor_nodes?: Record<string, MonitorNodeInfo>;
  [key: string]: unknown;
}

export interface MonitorMetricOption {
  key: string;
  label?: string;
  unit?: string;
  [key: string]: unknown;
}

export interface MonitorMetricsConfig {
  saved?: string[];
  all?: MonitorMetricOption[];
  enabled?: MonitorMetricOption[];
  [key: string]: unknown;
}

export interface MonitorProcessItem {
  name: string;
  shortName?: string;
  group?: string;
  path?: string;
  nodeCount?: number;
  nodePercent?: number;
  cmdline?: string;
  full_cmdline?: string;
  isSystem?: boolean;
  recommended?: boolean;
  selected?: boolean;
  nodes?: string[];
  [key: string]: unknown;
}

export interface ProcessTemplateData {
  description?: string;
  essential?: Array<string | { name?: string; note?: string }>;
  optional?: Array<string | { name?: string; note?: string }>;
  updatedAt?: string;
  error?: string;
  [key: string]: unknown;
}

export type TemplateMap = Record<string, Record<string, ProcessTemplateData>>;

export interface ProcessConfigData extends ProcessTemplateData {
  product?: string;
  totalNodes?: number;
  totalProcesses?: number;
  existingProcesses?: string[];
  processes?: MonitorProcessItem[];
}

export interface QuerySampleValue {
  metric?: Record<string, string>;
  value?: [number, string];
}

export interface QueryData {
  result?: QuerySampleValue[];
  [key: string]: unknown;
}

export interface ProcessStatsItem {
  name: string;
  short: string;
  runningNodes: number;
  totalNodes: number;
}

export interface MonitorStatsData {
  processStats?: {
    running?: string[];
    missing?: string[];
    perProcess?: ProcessStatsItem[];
  };
  nodeLatency?: Record<string, { latency?: number; status?: string }>;
  events?: Array<{ time?: string; node?: string; type?: string; detail?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface LeakProcess {
  process: string;
  type: string;
  r_value: number;
  is_leak?: boolean;
  analysis?: string;
  is_known?: boolean;
  known_reason?: string;
  known_td_id?: string;
  annual_rise?: number;
  daily_rise?: number;
  total_rise?: number;
  [key: string]: unknown;
}

export interface LeakCluster {
  cluster_ip: string;
  run_at?: string;
  run_type?: number;
  days?: number;
  time_range?: string;
  from_ts?: string;
  to_ts?: string;
  product?: string;
  total_process_count?: number;
  leak_count?: number;
  has_leak?: boolean;
  all_nodes?: Record<string, LeakProcess[]>;
  excluded_count?: number;
  known_count?: number;
  _running?: boolean;
  monitor_enabled?: boolean;
  env_exists?: boolean;
  [key: string]: unknown;
}

export interface LeakExcludedItem {
  pattern: string;
  reason?: string;
  excluded_at?: string;
  is_known?: boolean;
  td_id?: string;
  [key: string]: unknown;
}

export interface LeakKnownItem {
  pattern: string;
  reason?: string;
  td_id?: string;
  updated_at?: string;
  [key: string]: unknown;
}

export interface ProductTypeOption {
  value: string;
  label: string;
  ssh_user?: string;
  ssh_port?: number;
  [key: string]: unknown;
}

export interface StorageFilesystem {
  mount?: string;
  usage?: string | number;
  sizeGB?: number | string;
  availGB?: number | string;
  inode?: string | number;
  [key: string]: unknown;
}

export interface StorageNode {
  ip?: string;
  filesystems?: StorageFilesystem[];
  [key: string]: unknown;
}

export type StorageOverview = Record<string, Record<string, { storages?: StorageNode[]; [key: string]: unknown }>>;

export interface NetworkInterface {
  device?: string;
  rx?: string | number;
  tx?: string | number;
  [key: string]: unknown;
}

export interface NetworkNode {
  ip?: string;
  totalRxMBps?: number | string;
  totalTxMBps?: number | string;
  rxErr?: number | string;
  txErr?: number | string;
  tcpConn?: number | string;
  interfaces?: NetworkInterface[];
  [key: string]: unknown;
}

export type NetworkOverview = Record<string, Record<string, { networks?: NetworkNode[]; [key: string]: unknown }>>;

export interface MysqlProcEnv {
  cluster_ip?: string;
  env_name?: string;
  arch?: string;
  status?: string;
  hit_nodes?: string[];
  unknown_nodes?: string[];
  total_nodes?: number;
  sample?: string;
  error_msg?: string;
  [key: string]: unknown;
}

export interface MysqlMonitorOverview {
  run_at?: string;
  envs?: MysqlProcEnv[];
  targets?: unknown[];
  summary?: { total?: number; hit?: number; [key: string]: unknown };
  error?: string;
  [key: string]: unknown;
}

// ===== 监控容量 / 列表 / 启停 =====

/** 监控容量：GET /api/monitor/capacity */
export function getMonitorCapacity(): Promise<CodeResult<MonitorCapacity>> {
  return legacyJson<MonitorCapacity>('/api/monitor/capacity');
}

/** 监控环境列表：GET /api/monitor/list */
export function getMonitorList(): Promise<CodeResult<MonitorEnv[]>> {
  return legacyJson<MonitorEnv[]>('/api/monitor/list');
}

/** 启用监控：POST /api/monitor/enable */
export function enableMonitor(
  clusterIp: string,
  monitorPort: number | undefined,
  monitorProcesses: string,
): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/enable', {
    method: 'POST',
    body: { clusterIp, monitor_port: monitorPort || 9100, monitor_processes: monitorProcesses },
  });
}

/** 停用监控：POST /api/monitor/disable */
export function disableMonitor(clusterIp: string): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/disable', { method: 'POST', body: { clusterIp } });
}

/** 重启 exporter：POST /api/monitor/restart */
export function restartMonitor(clusterIp: string): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/restart', { method: 'POST', body: { clusterIp } });
}

// ===== 监控详情 =====

/** 监控状态：GET /api/monitor/status/:clusterIp */
export function getMonitorStatus(clusterIp: string): Promise<CodeResult<MonitorStatusData>> {
  return legacyJson<MonitorStatusData>(`/api/monitor/status/${encodeURIComponent(clusterIp)}`);
}

/** 监控统计数据：GET /api/monitor/stats/:clusterIp */
export function getMonitorStats(clusterIp: string): Promise<CodeResult<MonitorStatsData>> {
  return legacyJson<MonitorStatsData>(`/api/monitor/stats/${encodeURIComponent(clusterIp)}`);
}

/** 查询 Prometheus 指标：GET /api/monitor/query */
export function queryMonitorMetrics(clusterIp: string, expr: string): Promise<CodeResult<QueryData>> {
  return legacyJson<QueryData>('/api/monitor/query', { query: { clusterIp, expr } });
}

/** 主机监控展示项：GET /api/monitor/metrics/:clusterIp */
export function getMonitorMetrics(clusterIp: string): Promise<CodeResult<MonitorMetricsConfig>> {
  return legacyJson<MonitorMetricsConfig>(`/api/monitor/metrics/${encodeURIComponent(clusterIp)}`);
}

/** 保存主机监控展示项：PUT /api/monitor/metrics/:clusterIp */
export function saveMonitorMetrics(
  clusterIp: string,
  metrics: string[] | null,
): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson(`/api/monitor/metrics/${encodeURIComponent(clusterIp)}`, {
    method: 'PUT',
    body: { metrics },
  });
}

// ===== 进程配置 =====

/** 进程配置扫描：POST /api/monitor/processes/config/scan（自定义节点含 SSH 凭据，只走请求体） */
export function getMonitorProcessesConfig(
  clusterIp: string,
  params: ApiQuery = {},
): Promise<CodeResult<ProcessConfigData>> {
  return legacyJson<ProcessConfigData>('/api/monitor/processes/config/scan', {
    method: 'POST',
    body: { clusterIp, ...params } as ApiBody,
  });
}

/** 保存进程配置：POST /api/monitor/processes/config */
export function saveMonitorProcessesConfig(
  clusterIp: string,
  monitorProcesses: string,
  monitorPort: number | undefined,
): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/processes/config', {
    method: 'POST',
    body: { clusterIp, monitor_processes: monitorProcesses, monitor_port: monitorPort },
  });
}

/** 自定义环境：POST /api/monitor/custom-env */
export function createCustomEnvEnv(body: ApiBody): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/custom-env', { method: 'POST', body });
}

// ===== 进程模板 =====

/** 进程模板列表：GET /api/monitor/processes/templates */
export function getProcessTemplates(): Promise<CodeResult<TemplateMap>> {
  return legacyJson<TemplateMap>('/api/monitor/processes/templates');
}

/** 保存进程模板：POST /api/monitor/processes/templates */
export function saveProcessTemplate(
  product: string,
  name: string,
  data: { description?: string; essential?: string[]; optional?: string[] },
): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/processes/templates', {
    method: 'POST',
    body: { product, name, ...data },
  });
}

/** 复制进程模板：POST /api/monitor/processes/templates/copy */
export function copyProcessTemplate(
  product: string,
  sourceName: string,
  targetName: string,
): Promise<CodeResult<ProcessTemplateData>> {
  return legacyJson<ProcessTemplateData>('/api/monitor/processes/templates/copy', {
    method: 'POST',
    body: { product, sourceName, targetName },
  });
}

/** 删除进程模板：DELETE /api/monitor/processes/templates */
export function deleteProcessTemplate(product: string, name: string): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/processes/templates', { method: 'DELETE', query: { product, name } });
}

// ===== 产品类型 =====

/** 监控产品类型：GET /api/monitor/product-types */
export function getMonitorProductTypes(): Promise<CodeResult<ProductTypeOption[]>> {
  return legacyJson<ProductTypeOption[]>('/api/monitor/product-types');
}

// ===== 诊断：存储 / 网络 =====

/** 存储维度总览：GET /api/monitor/storage-overview */
export function getStorageOverview(): Promise<CodeResult<StorageOverview>> {
  return legacyJson<StorageOverview>('/api/monitor/storage-overview');
}

/** 网络维度总览：GET /api/monitor/network-overview */
export function getNetworkOverview(): Promise<CodeResult<NetworkOverview>> {
  return legacyJson<NetworkOverview>('/api/monitor/network-overview');
}

// ===== 诊断：资源泄露检测 =====

export interface LeakListOptions {
  clusterIp?: string;
  type?: string;
  threshold?: number;
  annualRise?: number;
  dailyRise?: number;
  totalRise?: number;
}

/** 泄露列表：GET /api/monitor/leak-list */
export function getLeakList(options: LeakListOptions): Promise<CodeResult<LeakCluster[]>> {
  const query: ApiQuery = { threshold: options.threshold ?? 0.9 };
  if (options.clusterIp) query.clusterIp = options.clusterIp;
  if (options.type && options.type !== 'all') query.type = options.type;
  if (options.annualRise != null) query.minAnnualRise = options.annualRise;
  if (options.dailyRise != null) query.minDailyRise = options.dailyRise;
  if (options.totalRise != null) query.minTotalRise = options.totalRise;
  return legacyJson<LeakCluster[]>('/api/monitor/leak-list', { query });
}

/** 触发资源泄露检测：GET /api/monitor/resource-leak-check */
export function getResourceLeakCheck(clusterIp: string, days: number): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/resource-leak-check', { query: { clusterIp, days } });
}

/** 排除进程列表：GET /api/monitor/leak-excluded-processes */
export function getLeakExcludedProcesses(): Promise<CodeResult<LeakExcludedItem[]>> {
  return legacyJson<LeakExcludedItem[]>('/api/monitor/leak-excluded-processes');
}

/** 所有 Prometheus 进程名：GET /api/monitor/processes/all */
export function getAllPrometheusProcesses(): Promise<CodeResult<string[]>> {
  return legacyJson<string[]>('/api/monitor/processes/all');
}

/** 添加排除进程：POST /api/monitor/leak-excluded-processes */
export function addLeakExcludedProcess(
  pattern: string,
  reason: string,
): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/leak-excluded-processes', {
    method: 'POST',
    body: { pattern, reason },
  });
}

/** 移除排除进程：DELETE /api/monitor/leak-excluded-processes */
export function removeLeakExcludedProcess(pattern: string): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/leak-excluded-processes', { method: 'DELETE', query: { pattern } });
}

/** 已知标注列表：GET /api/monitor/leak-known-annotations */
export function getLeakKnownAnnotations(): Promise<CodeResult<LeakKnownItem[]>> {
  return legacyJson<LeakKnownItem[]>('/api/monitor/leak-known-annotations');
}

/** 添加已知标注：POST /api/monitor/leak-known-annotations */
export function addLeakKnownAnnotation(
  pattern: string,
  reason: string,
  tdId: string,
): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/leak-known-annotations', {
    method: 'POST',
    body: { pattern, reason, td_id: tdId },
  });
}

/** 更新已知标注：PUT /api/monitor/leak-known-annotations */
export function updateLeakKnownAnnotation(
  pattern: string,
  reason: string,
  tdId: string,
): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/leak-known-annotations', {
    method: 'PUT',
    body: { pattern, reason, td_id: tdId },
  });
}

/** 移除已知标注：DELETE /api/monitor/leak-known-annotations */
export function removeLeakKnownAnnotation(pattern: string): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/leak-known-annotations', { method: 'DELETE', query: { pattern } });
}

/** 节点进程数：GET /api/monitor/node-process-count */
export function getNodeProcessCount(nodeIp: string): Promise<CodeResult<{ node_ip?: string; process_count?: number }>> {
  return legacyJson<{ node_ip?: string; process_count?: number }>('/api/monitor/node-process-count', {
    query: { nodeIp },
  });
}

export interface LeakIssuePayload {
  clusterIp: string;
  nodeIp: string;
  days: number;
  process: string;
  type: string;
  rValue: number;
  analysis: string;
  grafanaUrl: string;
  product: string;
  fromTs: string;
  toTs: string;
  [key: string]: unknown;
}

/** 提交泄露 Issue：POST /api/monitor/leak-issue */
export function submitLeakIssue(data: LeakIssuePayload): Promise<CodeResult<Record<string, unknown>>> {
  return legacyJson('/api/monitor/leak-issue', { method: 'POST', body: data });
}

// ===== MySQL 进程监控 =====

const mysqlValidate = (body: unknown, ok: boolean, status: number): string | null => {
  if (ok) return null;
  return fieldText(body, ['error', 'message', 'msg']) || `HTTP ${status}`;
};

/** MySQL 进程监控总览：GET /api/mysql-monitor/overview（失败按 HTTP 状态抛错，文案取 error） */
export function getMysqlMonitorOverview(): Promise<MysqlMonitorOverview> {
  return apiJson<MysqlMonitorOverview>('/api/mysql-monitor/overview', {
    parse: 'json-safe',
    validate: mysqlValidate,
  });
}

/** MySQL 进程立即检查：POST /api/mysql-monitor/check（返回含 summary 的原始对象） */
export function checkMysqlMonitor(): Promise<MysqlMonitorOverview> {
  return apiJson<MysqlMonitorOverview>('/api/mysql-monitor/check', {
    method: 'POST',
    body: {},
    parse: 'json-safe',
    validate: mysqlValidate,
  });
}

export type { ApiMethod, ApiQuery };
