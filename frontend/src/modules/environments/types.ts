/**
 * 环境管理模块共享类型。
 * 字段取自后端接口（env_info / 硬件库 / 资源池），全部可选，渲染时按缺省值兜底。
 */

export interface MonitorCapacity {
  used?: number;
  max?: number;
  remaining?: number;
  percent?: number;
}

export interface MonitorCapacityResponse {
  code?: number;
  data?: MonitorCapacity;
  [key: string]: unknown;
}

export interface EnvAlerts {
  offlineNodes?: unknown[];
  storageAlerts?: unknown[];
  [key: string]: unknown;
}

export interface EnvRecord {
  env_key?: string;
  env_id?: number;
  cluster_ip?: string;
  manage_ip?: string;
  env_type?: string;
  env_name?: string;
  display_name?: string;
  product?: string;
  version?: string;
  arch?: string;
  status?: string;
  node_health?: string;
  group_info?: string;
  user_info?: string;
  purpose?: string;
  location?: string;
  remark?: string;
  category?: string;
  maintainer?: string;
  log_server_ip?: string | null;
  monitor_node_count?: number | string;
  monitor_enabled?: number | string;
  monitor_processes?: string | string[];
  node_ips?: string[] | string;
  alerts?: EnvAlerts;
  online?: boolean;
  probe_time?: string;
  probe_error?: string;
  [key: string]: unknown;
}

export interface EnvNode {
  node_id?: number | string;
  manage_ip?: string;
  node_type?: string;
  is_virtual?: boolean | number;
  brand?: string;
  model?: string;
  status?: string;
  product_version?: string;
  location?: string;
  esn?: string;
  [key: string]: unknown;
}

export interface EnvDrawerDetail {
  cluster?: Record<string, unknown>;
  env?: Record<string, unknown>;
  nodes?: EnvNode[];
  node_health?: string;
  alerts?: EnvAlerts;
  [key: string]: unknown;
}

export interface AcgProbeResult {
  arch?: string;
  node_count?: number;
  online?: boolean;
  probe_error?: string;
  [key: string]: unknown;
}

export interface AcgSubmitResponse {
  success?: boolean;
  env_key?: string;
  error?: string;
  probe?: AcgProbeResult;
  [key: string]: unknown;
}

export interface ResourcePoolRecord {
  cluster_ip?: string;
  host?: string;
  local_status?: string;
  local_version?: string;
  local_user?: string;
  local_product?: string;
  is_registered?: boolean;
  remote_id?: string;
  remote_product?: string;
  remote_version?: string;
  remote_status?: string;
  remote_descriptor?: {
    cluster_ip?: string;
    ip?: string;
    nodes?: unknown[];
    [key: string]: unknown;
  };
  remote_users?: unknown[];
  remote_update_time?: string;
  category?: string;
  descriptor?: {
    cluster_ip?: string;
    ip?: string;
    nodes?: unknown[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface StorageRecord {
  asset_code?: string;
  storage_type?: string;
  manage_ip?: string;
  asset_owner?: string;
  resource_group?: string;
  location?: string;
  status?: string;
  remark?: string;
  [key: string]: unknown;
}

export interface RoomServer {
  server_id?: number | string;
  manage_ip?: string;
  esn?: string;
  env_name?: string;
  env_purpose?: string;
  rack_column?: string;
  rack_number?: number | string;
  node_id?: number | string | null;
  is_healthy?: boolean;
  model?: string;
  [key: string]: unknown;
}

export interface RoomStorage {
  id?: number | string;
  asset_code?: string;
  manage_ip?: string;
  storage_type?: string;
  status?: string;
  rack_column?: string;
  rack_number?: number | string;
  [key: string]: unknown;
}

export interface ApiEnvelope<T = unknown> {
  success?: boolean;
  code?: number;
  error?: string;
  message?: string;
  msg?: string;
  data?: T;
  [key: string]: unknown;
}

export interface UpgradeStartPayload {
  clusterIp: string;
  upgrade_file: string;
  timeout_minutes: number;
  username: string;
  password: string;
  platform_url: string;
}

export interface UpgradeUploadResponse {
  code?: number;
  path?: string;
  sizeMB?: number;
  msg?: string;
  [key: string]: unknown;
}
