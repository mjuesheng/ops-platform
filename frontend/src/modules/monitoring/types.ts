export type MonitorHealth = 'ok' | 'abnormal' | 'unknown' | 'unmonitored';
export interface Environment {
  id: number;
  env_key: string;
  cluster_ip: string;
  configured: boolean;
  bound: boolean;
  /** 本平台采集器已登记节点（仪表盘按节点直查数据源）。 */
  monitored: boolean;
  nodes: string[];
  remote_status?: string;
  collectors: string[];
  /** 刷新清单时按 Prometheus up 检查的采集健康状态。 */
  health?: MonitorHealth;
  health_detail?: string;
  /** 原接入时选择的采集组件，用于重新接入沿用同样组件。 */
  components?: string[];
  candidates: { id: string; cluster: string }[];
}
export interface Attempt {
  id: string;
  state: string;
  operation: string;
  actor: string;
  cluster_ip: string;
  updated_at?: string;
  steps: string[];
}
export interface Overview {
  items: Environment[];
  attempts: Attempt[];
  can_write: boolean;
  upstream_available: boolean;
  connection_error?: string;
  /** 监控平台地址，供「前往监控平台 / 在监控平台打开」跳转。 */
  console_url?: string;
}

export interface RangePoint {
  labels: Record<string, string>;
  points: [string, number | null][];
}
export interface HostDashboard {
  start: number;
  end: number;
  step: number;
  data_available?: boolean;
  panels: { key: string; title: string; unit: string; threshold?: number; series: RangePoint[] }[];
  /** 同一看板在监控平台上的地址，环境随变量带过去。 */
  jump_url?: string;
}
export interface MonitorAlert {
  /** 告警身份（后端按标签生成），用于确认。 */
  key?: string;
  name: string;
  target: string;
  severity: string;
  state: string;
  summary: string;
  active_at: string;
  acked?: boolean;
  acked_by?: string;
  acked_at?: string;
}
/** 历史告警：Prometheus 告警记录按一次触发聚合后的条目。 */
export interface AlertHistoryItem {
  key: string;
  name: string;
  target: string;
  severity: string;
  state: string;
  active_at: string;
  resolved_at: string;
  duration_seconds: number;
  acked?: boolean;
  acked_by?: string;
  acked_at?: string;
}
export type AlertSeverity = 'warning' | 'critical';
export type AlertDuration = '1m' | '5m' | '10m' | '15m' | '30m' | '1h';
export interface AlertRule {
  key: string;
  title: string;
  category: string;
  description: string;
  enabled: boolean;
  threshold: number | null;
  threshold_min: number | null;
  threshold_max: number | null;
  threshold_unit: string;
  severity: AlertSeverity;
  duration: AlertDuration;
  default_threshold: number | null;
  default_severity: AlertSeverity;
  default_duration: AlertDuration;
}
export interface AlertRuleUpdate {
  key: string;
  enabled?: boolean;
  threshold?: number | null;
  severity?: AlertSeverity;
  duration?: AlertDuration;
}
export interface AlertRulesResponse {
  rules: AlertRule[];
  updated_by: string;
  updated_at: string | null;
  rules_file: string;
  can_edit?: boolean;
  applied?: boolean;
  apply_error?: string;
}
