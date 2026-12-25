/**
 * 监控中心纯逻辑与常量（无 DOM、无请求，便于单测）。
 *
 * 口径与旧 Web_UI/pages/monitor.js、monitor-detail.js、monitor-processes.js 保持一致：
 * 列宽/标题、主机指标项、Prometheus 查询表达式、模板版本候选、状态文案与颜色。
 */
import type {
  MonitorCapacity,
  MonitorEnv,
  MonitorNodeInfo,
  MonitorNodesMap,
} from '../../api/monitor';
import type { Environment } from './types';

export const MONITOR_TABS = ['dashboard', 'alerts', 'access', 'diagnostics'] as const;
export type MonitorTab = (typeof MONITOR_TABS)[number];

export const MONITOR_DIAGNOSTICS = ['leak', 'mysql', 'storage', 'network'] as const;
export type MonitorDiagnostic = (typeof MONITOR_DIAGNOSTICS)[number];

export interface MonitorColumnDef {
  key: string;
  label: string;
  width: number;
}

export const MONITOR_COLUMNS: MonitorColumnDef[] = [
  { key: 'cluster_ip', label: '环境IP', width: 130 },
  { key: 'version', label: '版本', width: 120 },
  { key: 'arch', label: '架构', width: 80 },
  { key: 'nodeCount', label: '节点监控', width: 80 },
  { key: 'monitor_status', label: '监控状态', width: 200 },
  { key: 'ssh_status', label: 'SSH', width: 80 },
  { key: 'leak_count', label: '泄露', width: 80 },
  { key: 'last_metric_time', label: '最后采集', width: 150 },
  { key: 'actions', label: '操作', width: 180 },
];

export const MONITOR_COLUMNS_DEFAULT = MONITOR_COLUMNS.map((col) => col.key);

export const STORAGE_COLUMNS: MonitorColumnDef[] = [
  { key: 'product', label: '产品', width: 70 },
  { key: 'version', label: '版本', width: 80 },
  { key: 'ip', label: '节点 IP', width: 140 },
  { key: 'mount', label: '挂载点', width: 180 },
  { key: 'usage', label: '使用率', width: 90 },
  { key: 'sizeGB', label: '大小', width: 90 },
  { key: 'availGB', label: '可用空间', width: 100 },
  { key: 'inode', label: 'inode使用', width: 100 },
];

export const STORAGE_COLUMNS_DEFAULT = STORAGE_COLUMNS.map((col) => col.key);

export const NETWORK_COLUMNS: MonitorColumnDef[] = [
  { key: 'product', label: '产品', width: 70 },
  { key: 'version', label: '版本', width: 80 },
  { key: 'ip', label: '节点 IP', width: 140 },
  { key: 'totalRxMBps', label: '入流量', width: 100 },
  { key: 'totalTxMBps', label: '出流量', width: 100 },
  { key: 'rxErr', label: '入错误', width: 80 },
  { key: 'txErr', label: '出错误', width: 80 },
  { key: 'tcpConn', label: 'TCP连接', width: 90 },
  { key: 'interfaces', label: '主要接口', width: 250 },
];

export const NETWORK_COLUMNS_DEFAULT = ['product', 'version', 'ip', 'rxErr', 'txErr', 'interfaces'];

export const PROCESS_COLUMNS: MonitorColumnDef[] = [
  { key: 'name', label: '进程名', width: 160 },
  { key: 'shortName', label: '短名称', width: 100 },
  { key: 'group', label: '分组', width: 120 },
  { key: 'nodeCount', label: '节点', width: 80 },
  { key: 'path', label: '路径', width: 200 },
  { key: 'cmdline', label: '命令', width: 200 },
  { key: 'actions', label: '操作', width: 100 },
];

export const PROCESS_COLUMNS_DEFAULT = ['name', 'shortName', 'group', 'nodeCount', 'actions'];

export interface HostMetricDef {
  key: string;
  label: string;
  unit: string;
}

/** 主机监控展示项（全部可选指标）。 */
export const MP_HOST_METRICS_ALL: HostMetricDef[] = [
  { key: 'cpu', label: 'CPU 使用率', unit: '%' },
  { key: 'mem', label: '内存使用率', unit: '%' },
  { key: 'disk', label: '磁盘使用率', unit: '%' },
  { key: 'net_in', label: '网络入流量', unit: 'MB/s' },
  { key: 'net_out', label: '网络出流量', unit: 'MB/s' },
  { key: 'disk_io', label: '磁盘 IO', unit: '%' },
  { key: 'load', label: '系统负载', unit: '' },
  { key: 'tcp', label: 'TCP 连接数', unit: '' },
];

export const MP_DEFAULT_MONITOR_PORT: Record<string, number> = {
  hci: 9100,
  scp: 9254,
  hci_sec: 9100,
};

export const PROCESS_TEMPLATE_VERSIONS = ['6.12.0', '6.11.6', '6.11.3'];

export const PRODUCT_NAMES: Record<string, string> = { hci: 'HCI', scp: 'SCP' };

export interface MetricDef {
  key: string;
  label: string;
  color: string;
}

export const DETAIL_METRIC_DEFS: MetricDef[] = [
  { key: 'cpu', label: 'CPU 使用率', color: 'var(--c)' },
  { key: 'mem', label: '内存使用率', color: 'var(--p)' },
  { key: 'disk', label: '磁盘使用率', color: 'var(--g)' },
  { key: 'net_in', label: '网络入流量', color: 'var(--y)' },
  { key: 'net_out', label: '网络出流量', color: 'var(--o)' },
  { key: 'disk_io', label: '磁盘 IO', color: '#ec4899' },
  { key: 'load', label: '系统负载', color: '#06b6d4' },
  { key: 'tcp', label: 'TCP 连接数', color: '#8fbde8' },
];

export const METRIC_INFO: Record<string, string> = {
  cpu: '最近 5 分钟平均 CPU',
  mem: '当前内存使用率',
  disk: '所有文件系统最大值',
  net_in: '最近 5 分钟入流量均值',
  net_out: '最近 5 分钟出流量均值',
  disk_io: '磁盘 IO 利用率',
  load: '1 分钟系统负载',
  tcp: '当前 ESTABLISHED 连接数',
};

export const METRIC_DEFAULT_UNITS: Record<string, string> = {
  cpu: '%',
  mem: '%',
  disk: '%',
  net_in: 'MB/s',
  net_out: 'MB/s',
  disk_io: '%',
  load: '',
  tcp: '',
};

/** 按节点 IP + 端口生成 8 项主机指标的 PromQL（口径同旧 monitor-detail.js）。 */
export function metricQueries(ip: string, port: number): Record<string, string> {
  const instance = `${ip}:${port}`;
  return {
    cpu: `100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle",instance="${instance}"}[5m]))) * 100`,
    mem: `(1 - node_memory_MemAvailable_bytes{instance="${instance}"} / node_memory_MemTotal_bytes{instance="${instance}"}) * 100`,
    disk: `(1 - node_filesystem_avail_bytes{instance="${instance}",fstype=~"ext4|xfs"} / node_filesystem_size_bytes{instance="${instance}",fstype=~"ext4|xfs"}) * 100`,
    net_in: `rate(node_network_receive_bytes_total{instance="${instance}",device!="lo"}[5m]) / 1024 / 1024`,
    net_out: `rate(node_network_transmit_bytes_total{instance="${instance}",device!="lo"}[5m]) / 1024 / 1024`,
    disk_io: `rate(node_disk_io_time_seconds_total{instance="${instance}"}[5m]) * 100`,
    load: `node_load1{instance="${instance}"}`,
    tcp: `node_netstat_tcp_CurrentEstablishes{instance="${instance}"}`,
  };
}

export function processCpuExpr(ip: string, processPort: number): string {
  return `sum by (groupname) (rate(namedprocess_namegroup_cpu_seconds_total{instance="${ip}:${processPort}"}[5m]))`;
}

export const MYSQL_PROC_STATUS_META: Record<string, { label: string; color: string }> = {
  ok: { label: '有 mysql 进程', color: 'var(--r)' },
  absent: { label: '无', color: 'var(--g)' },
  unknown: { label: '未就绪', color: 'var(--y)' },
  error: { label: '检查失败', color: 'var(--y)' },
};

export interface EnhancedMonitorEnv extends MonitorEnv {
  display_ip: string;
  monitor_status: string;
  monitor_status_color: string;
}

/** 解析 monitor_nodes（字符串 JSON 或对象）。 */
export function parseMonitorNodes(
  value: MonitorEnv['monitor_nodes'],
): MonitorNodesMap | null {
  try {
    const parsed = typeof value === 'string' ? (JSON.parse(value) as MonitorNodesMap) : value;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function nodeEntries(value: MonitorEnv['monitor_nodes']): MonitorNodeInfo[] {
  const parsed = parseMonitorNodes(value);
  if (!parsed?.nodes) return [];
  return Object.values(parsed.nodes);
}

/** 采集器表格行：展示 IP 与节点/进程 exporter 汇总状态。 */
export function enhanceMonitorData(envs: MonitorEnv[]): EnhancedMonitorEnv[] {
  return envs.map((env) => {
    const ip = env.collect_ips?.split(',')[0]?.trim() || env.cluster_ip || '-';
    let statusText = '-';
    let statusColor = 'var(--t2)';
    const nodes = nodeEntries(env.monitor_nodes);
    if (nodes.length > 0) {
      const total = nodes.length;
      const nodeOk = nodes.filter((n) => n.nodeExporter === 'ok').length;
      const nodeFail = nodes.filter((n) => n.nodeExporter === 'failed').length;
      const procOk = nodes.filter((n) => n.processExporter === 'ok').length;
      const procFail = nodes.filter((n) => n.processExporter === 'failed').length;
      const procSkip = nodes.filter((n) => n.processExporter === 'skipped').length;
      const summary = `node ${nodeOk}/${total} | proc ${procOk}/${total - procSkip}`;
      if (nodeFail > 0 || procFail > 0) {
        statusText = `${summary} 异常`;
        statusColor = 'var(--r)';
      } else if (nodeOk === total && (procOk === total || procSkip === total)) {
        statusText = `${summary} 正常`;
        statusColor = 'var(--g)';
      } else {
        statusText = summary;
        statusColor = 'var(--y)';
      }
    } else if (parseMonitorNodes(env.monitor_nodes)) {
      statusText = '未配置节点';
    }
    return {
      ...env,
      display_ip: ip,
      monitor_status: statusText,
      monitor_status_color: statusColor,
    };
  });
}

/** SSH 列：由 nodeExporter 状态推断（后端无 ssh 字段）。 */
export function sshStatusCell(row: MonitorEnv): { text: string; color: string } {
  const nodes = nodeEntries(row.monitor_nodes);
  if (nodes.length === 0) return { text: '✅', color: 'var(--g)' };
  const isNodeFailed = (n: MonitorNodeInfo): boolean => {
    const s = n.nodeExporter;
    return typeof s === 'string' && (s.startsWith('failed') || s === 'backoff' || s === 'error');
  };
  const failCount = nodes.filter(isNodeFailed).length;
  const okCount = nodes.filter((n) => n.nodeExporter === 'ok').length;
  if (failCount > 0) return { text: `❌ ${failCount}`, color: 'var(--r)' };
  if (okCount === nodes.length) return { text: '✅', color: 'var(--g)' };
  return { text: '⚠️', color: 'var(--o)' };
}

/** 采集器容量概况与异常标签统计。 */
export interface CollectorSummary {
  enabledCount: number;
  nodeExporterFail: number;
  collectTimeout: number;
  notEnabled: number;
}

export function summarizeCollectors(envs: MonitorEnv[], now = Date.now()): CollectorSummary {
  const isEnabled = (e: MonitorEnv): boolean => e.monitor_enabled === 1 || e.monitor_enabled === '1';
  const enabledEnvs = envs.filter(isEnabled);
  const nodeExporterFail = enabledEnvs.filter((e) =>
    nodeEntries(e.monitor_nodes).some((n) => n.nodeExporter === 'failed'),
  ).length;
  const collectTimeout = enabledEnvs.filter((e) => {
    if (!e.last_metric_time) return true;
    return now - new Date(e.last_metric_time).getTime() > 5 * 60 * 1000;
  }).length;
  return {
    enabledCount: enabledEnvs.length,
    nodeExporterFail,
    collectTimeout,
    notEnabled: envs.length - enabledEnvs.length,
  };
}

export type InventoryMonitoredFilter = 'all' | 'monitored' | 'unmonitored';
export type InventoryHealthFilter = 'all' | 'ok' | 'abnormal';

export interface InventoryFilter {
  keyword?: string;
  monitored?: InventoryMonitoredFilter;
  health?: InventoryHealthFilter;
}

/**
 * 接入管理清单过滤（本地过滤，不改后端查询）：
 * - keyword 忽略大小写匹配环境名 / 集群 IP；
 * - monitored=已监控（env.monitored 为 true），unmonitored=未监控；
 * - health=ok 仅保留健康状态正常；abnormal 保留不正常（异常 / 无法检查 / 未接入）。
 */
export function filterInventoryEnvs(envs: Environment[], filter: InventoryFilter): Environment[] {
  const keyword = (filter.keyword || '').trim().toLowerCase();
  const monitored = filter.monitored || 'all';
  const health = filter.health || 'all';
  return envs.filter((env) => {
    if (monitored === 'monitored' && !env.monitored) return false;
    if (monitored === 'unmonitored' && env.monitored) return false;
    if (health === 'ok' && env.health !== 'ok') return false;
    if (health === 'abnormal' && env.health === 'ok') return false;
    if (!keyword) return true;
    return `${env.env_key} ${env.cluster_ip}`.toLowerCase().includes(keyword);
  });
}

export function capacityBar(cap: MonitorCapacity | null): {
  percent: number;
  width: number;
  color: string;
  promStatus: string;
} {
  const percent = cap && (cap.max ?? 0) > 0 ? (cap.percent ?? 0) : 0;
  const remaining = cap?.remaining ?? 0;
  return {
    percent,
    width: Math.min(100, percent),
    color: remaining <= 0 ? 'var(--r)' : percent >= 70 ? 'var(--o)' : 'var(--g)',
    promStatus: cap?.prometheus_status === 'ok' ? '🟢' : cap?.prometheus_status === 'error' ? '🔴' : '🟡',
  };
}

/** 监控时长：天/小时，与旧实现一致。 */
export function formatMonitorDuration(enabledAt: string | undefined | null): string {
  if (!enabledAt) return '-';
  const diff = Date.now() - new Date(enabledAt).getTime();
  if (!Number.isFinite(diff) || diff < 0) return '-';
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}天${hours % 24}小时`;
  if (hours > 0) return `${hours}小时`;
  return '<1小时';
}

export function shortName(path: string | undefined | null): string {
  return String(path || '').split('/').pop() || '';
}

export interface TemplateEntry {
  name: string;
  note: string;
}

export function templateEntries(
  items: Array<string | { name?: string; note?: string }> | undefined,
): TemplateEntry[] {
  return (items || [])
    .map((item) => {
      if (typeof item === 'string') return { name: item, note: '' };
      return { name: String(item?.name ?? ''), note: String(item?.note ?? '') };
    })
    .filter((item) => item.name);
}

export function templateLineText(
  items: Array<string | { name?: string; note?: string }> | undefined,
): string {
  return templateEntries(items)
    .map((item) => item.name)
    .join('\n');
}

export function readVisibleColumns(
  storageKey: string,
  allKeys: string[],
  defaults: string[],
): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) || 'null') as unknown;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const record = raw as { visible?: unknown; known?: unknown };
      const visible = Array.isArray(record.visible)
        ? record.visible.filter((k): k is string => typeof k === 'string' && allKeys.includes(k))
        : [];
      const known = Array.isArray(record.known)
        ? record.known.filter((k): k is string => typeof k === 'string')
        : [];
      for (const key of allKeys) {
        if (!known.includes(key) && !visible.includes(key)) visible.push(key);
      }
      return allKeys.filter((key) => visible.includes(key));
    }
    if (Array.isArray(raw)) {
      const visible = raw.filter((k): k is string => typeof k === 'string' && allKeys.includes(k));
      for (const key of defaults) {
        if (allKeys.includes(key) && !visible.includes(key)) visible.push(key);
      }
      return allKeys.filter((key) => visible.includes(key));
    }
  } catch {
    /* 忽略损坏的本地存储 */
  }
  return defaults.filter((key) => allKeys.includes(key));
}

export function writeVisibleColumns(storageKey: string, visible: string[], allKeys: string[]): void {
  try {
    localStorage.setItem(storageKey, JSON.stringify({ visible, known: allKeys }));
  } catch {
    /* 隐私模式等无 localStorage */
  }
}
