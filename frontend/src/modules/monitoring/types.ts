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
  name: string;
  target: string;
  severity: string;
  state: string;
  summary: string;
  active_at: string;
}
