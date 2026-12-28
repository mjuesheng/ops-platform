/**
 * 环境管理页接口层。
 *
 * 对应旧 Web_UI/pages/environments.js 中的所有网络调用；迁移后页面只通过本模块访问接口。
 * 各函数的错误文案、业务校验顺序与旧实现保持一致（避免 e2e/用户提示回归）。
 */
import { ApiError, apiFetch, apiJson, fieldText } from './client';

export interface MonitorCapacity {
  used: number;
  max: number;
  remaining: number;
  percent: number;
}

export interface MonitorCapacityResponse {
  code?: number;
  data?: MonitorCapacity;
  msg?: string;
}

export interface EnvRecord {
  [key: string]: unknown;
  env_key?: string;
  env_id?: number;
  env_type?: string;
  cluster_ip?: string;
  manage_ip?: string;
  env_name?: string;
  display_name?: string;
  product?: string;
  version?: string;
  arch?: string;
  status?: string;
  node_health?: string;
  group_info?: string;
  category?: string;
  user_info?: string;
  purpose?: string;
  monitor_node_count?: number | string;
  monitor_enabled?: number;
  location?: string;
  remark?: string;
  alerts?: {
    offlineNodes?: string[];
    storageAlerts?: string[];
  };
  log_server_ip?: string;
  profile_version?: string;
  solutions_version?: string;
}

export interface ResourcePoolRecord {
  [key: string]: unknown;
  cluster_ip?: string;
  local_status?: string;
  local_version?: string;
  local_user?: string;
  is_registered?: boolean | number;
  local_product?: string;
  remote_product?: string;
  remote_version?: string;
  remote_status?: string;
  remote_id?: string;
  remote_descriptor?: Record<string, unknown>;
  remote_users?: unknown[];
  remote_update_time?: string;
  descriptor?: Record<string, unknown>;
  category?: string;
  host?: string;
  id?: string;
}

export interface ResourceListResponse {
  success?: boolean;
  data?: ResourcePoolRecord[];
  error?: string;
  msg?: string;
}

export interface StorageRow {
  [key: string]: unknown;
  asset_code?: string;
  storage_type?: string;
  manage_ip?: string;
  asset_owner?: string;
  resource_group?: string;
  location?: string;
  status?: string;
  remark?: string;
}

export interface HardwareSummaryRow {
  [key: string]: unknown;
  cluster_ip?: string;
  env_name?: string;
  env_purpose?: string;
  nodes?: HardwareNodeRow[];
}

export interface HardwareNodeRow {
  [key: string]: unknown;
  node_id?: number | string;
  ip?: string;
  manage_ip?: string;
  node_ip?: string;
  model?: string;
  brand?: string;
  status?: string;
  is_virtual?: boolean | number;
  node_type?: string;
  esn?: string;
  product_version?: string;
  location?: string;
  nics?: HardwareNicRow[];
  cpus?: HardwareCpuRow[];
  memories?: HardwareMemoryRow[];
  hbas?: HardwareHbaRow[];
  disks?: HardwareDiskRow[];
  cpu?: HardwareCpuRow[];
  memory?: HardwareMemoryRow[];
  hba?: HardwareHbaRow[];
  disk?: HardwareDiskRow[];
  nic?: HardwareNicRow[];
}

export interface HardwareNicRow {
  [key: string]: unknown;
  dev_name?: string;
  model?: string;
  vendor?: string;
  max_speed?: string | number;
  speed?: string | number;
  link_status?: string;
  status?: string;
}

export interface HardwareCpuRow {
  [key: string]: unknown;
  model?: string;
  core_count?: number | string;
  cores?: number | string;
  socket?: string;
}

export interface HardwareMemoryRow {
  [key: string]: unknown;
  model?: string;
  capacity?: string | number;
  size?: string | number;
  capacity_gb?: number | string;
}

export interface HardwareHbaRow {
  [key: string]: unknown;
  model?: string;
  vendor?: string;
  controller_chip_model?: string;
  link_status?: string;
  status?: string;
}

export interface HardwareDiskRow {
  [key: string]: unknown;
  model?: string;
  type?: string;
  disk_type?: string;
  capacity?: string | number;
  capacity_gb?: number | string;
  size?: string | number;
}

export interface EnvNodeRecord {
  [key: string]: unknown;
  node_id?: number | string;
  manage_ip?: string;
  is_virtual?: boolean | number;
  node_type?: string;
  brand?: string;
  model?: string;
  status?: string;
  product_version?: string;
  location?: string;
  esn?: string;
}

export interface HardwareEnvDetail {
  [key: string]: unknown;
  env?: EnvRecord;
  cluster?: Record<string, unknown>;
  nodes?: EnvNodeRecord[];
  node_health?: string;
  product?: string;
  alerts?: EnvRecord['alerts'];
}

export interface HardwareNodeDetail {
  [key: string]: unknown;
  esn?: string;
  error?: string;
}

export interface RunningUpgradeRecord {
  id: string | number;
  cluster_ip: string;
  status: string;
  start_time?: string;
  [key: string]: unknown;
}

export interface UpgradeRecord {
  id: string | number;
  status: string;
  start_time?: string;
  log_content?: string;
  interrupt_step?: string | number;
  interrupt_reason?: string;
  interrupt_options?: string | string[];
  [key: string]: unknown;
}

export interface UpgradePackage {
  filename: string;
  path: string;
  sizeGB?: number;
  mtime?: string | number;
  [key: string]: unknown;
}

export interface AcgOnboardPayload {
  cluster_ip: string;
  env_type?: string;
  ssh_port?: number;
  ssh_user?: string;
  collect_password?: string;
  acg_username?: string;
  acg_password?: string;
  front_password?: string;
  product_version?: string;
  env_category?: string;
  env_usage?: string;
  env_user?: string;
  maintainer?: string;
  log_server_ip?: string;
  env_key?: string;
  probe?: boolean;
}

export interface AcgProbeResult {
  online?: boolean | number;
  arch?: string;
  node_count?: number;
  probe_error?: string;
  [key: string]: unknown;
}

export interface AcgProbeItem extends AcgProbeResult {
  env_key?: string;
  [key: string]: unknown;
}

export interface GcStorageItem {
  id?: string | number;
  storage_id?: string | number;
  name?: string;
  storage_type?: string;
  type?: string;
  capacity_gb?: number;
  capacity?: number;
  used_percent?: number;
  usage?: number;
  garbage_count?: number;
  garbage_size_mb?: number;
  [key: string]: unknown;
}

export interface GcResultItem {
  id?: string | number;
  name?: string;
  storage_id?: string | number;
  cleaned?: number;
  freedMB?: number;
  freed_mb?: number;
  error?: string;
  status?: string;
  [key: string]: unknown;
}

export interface BatchOpResult {
  status?: string;
  output?: string;
  error?: string;
  [key: string]: unknown;
}

export interface BatchOpResponse {
  success?: boolean;
  results?: BatchOpResult[];
  error?: string;
  msg?: string;
  [key: string]: unknown;
}

export interface ResourcePoolSearchResponse {
  success?: boolean;
  data?: Record<string, unknown>;
  error?: string;
}

export interface SyncEnvironmentsResult {
  success?: boolean;
  total?: number;
  synced?: number;
  updated?: number;
  reclassified?: number;
  historyUpdated?: number;
  missing?: string[] | number;
  failed?: number | string[];
  error?: string;
  message?: string;
}

export interface EnvListResult {
  [key: string]: unknown;
  data?: EnvRecord[];
  error?: string;
  msg?: string;
  success?: boolean;
}

export const DEFAULT_MONITOR_CAPACITY: MonitorCapacity = {
  used: 0,
  max: 100,
  remaining: 100,
  percent: 0,
};

function bodyErrorMessage(body: unknown): string | null {
  return fieldText(body, ['error', 'message', 'msg']);
}

/** 环境列表：GET /api/envs */
export async function fetchEnvList(signal?: AbortSignal): Promise<EnvRecord[]> {
  const body = await apiJson<EnvListResult>('/api/envs', {
    signal,
    parse: 'json-safe',
    validate: (parsed, ok, status) => {
      if (!ok) return `环境列表接口失败 (HTTP ${status})`;
      const record = (parsed ?? {}) as EnvListResult;
      if (record.error) return record.error;
      if (record.success === false) return record.msg || '环境列表接口返回失败';
      return null;
    },
  });
  return Array.isArray(body?.data) ? body.data : [];
}

/** 监控容量：GET /api/monitor/capacity（失败走默认值，与旧实现一致） */
export async function fetchMonitorCapacity(): Promise<MonitorCapacityResponse> {
  try {
    return await apiJson<MonitorCapacityResponse>('/api/monitor/capacity', {
      parse: 'json-safe',
      validate: () => null,
    });
  } catch {
    return { code: 0, data: { ...DEFAULT_MONITOR_CAPACITY } };
  }
}

/** 正在升级的环境：GET /api/upgrade/records?status=running */
export async function fetchRunningUpgradeRecords(): Promise<RunningUpgradeRecord[]> {
  const body = await apiJson<{ records?: RunningUpgradeRecord[] }>(
    '/api/upgrade/records',
    { query: { status: 'running' }, parse: 'json-safe', validate: () => null },
  );
  return Array.isArray(body?.records) ? body.records : [];
}

/** 本地环境与资源池匹配：GET /api/resource-pool/local-matched?product= */
export async function fetchLocalMatched(product: string): Promise<ResourcePoolRecord[]> {
  const upper = product.toUpperCase();
  const body = await apiJson<ResourceListResponse>('/api/resource-pool/local-matched', {
    query: { product },
    parse: 'json-safe',
    validate: (parsed, ok, status) => {
      if (!ok) return `${upper} 资源池查询失败 (HTTP ${status})`;
      const record = (parsed ?? {}) as ResourceListResponse;
      if (!record.success) return record.error || '资源池查询失败';
      return null;
    },
  });
  return Array.isArray(body?.data) ? body.data : [];
}

/** 资源池列表查询：GET /api/resource-pool/list?filter= */
export async function fetchResourcePoolList(
  filter: Record<string, unknown>,
): Promise<ResourceListResponse> {
  return apiJson<ResourceListResponse>('/api/resource-pool/list', {
    // filter 只做 JSON 序列化：query 值由 client.ts 的 URLSearchParams 统一编码一次，
    // 再手工 encodeURIComponent 会被二次编码成 %257B…，后端 JSON.parse 必然 400。
    query: { filter: JSON.stringify(filter) },
    parse: 'json-safe',
  });
}

/** 更新资源池资源：PUT /api/resource-pool/update */
export async function updateResourcePool(
  id: string,
  descriptor: Record<string, unknown>,
  force: boolean,
): Promise<void> {
  await apiJson<Record<string, unknown>>('/api/resource-pool/update', {
    method: 'PUT',
    body: { id, descriptor, force },
    parse: 'json-safe',
    validate: (parsed, ok, status) => {
      const record = (parsed ?? {}) as Record<string, unknown>;
      if (ok && !record.error) return null;
      if (record.error_code === 'RESOURCE_IN_USE' && record.details) {
        return typeof record.error === 'string' ? record.error : '资源正被占用，无法修改';
      }
      return bodyErrorMessage(parsed) || `更新失败 (HTTP ${status})`;
    },
  });
}

/** 查找 HCI（SCP 注册流程）：POST /api/resource-pool/search-hci */
export async function searchHciForScp(clusterIp: string): Promise<ResourcePoolSearchResponse> {
  return apiJson<ResourcePoolSearchResponse>('/api/resource-pool/search-hci', {
    method: 'POST',
    body: { cluster_ip: clusterIp },
    parse: 'json-safe',
    validate: (parsed) => {
      const record = (parsed ?? {}) as ResourcePoolSearchResponse;
      if (!record.success) return record.error || '查找失败';
      return null;
    },
  });
}

/** 收集 HCI 资源字段：POST /api/resource-pool/collect */
export async function collectResourcePool(
  clusterIp: string,
  password: string,
): Promise<Record<string, unknown>> {
  const body = await apiJson<{ data?: Record<string, unknown> }>('/api/resource-pool/collect', {
    method: 'POST',
    body: { cluster_ip: clusterIp, password },
    parse: 'json-safe',
    validate: (parsed) => {
      const record = (parsed ?? {}) as { success?: boolean; error?: string };
      if (!record.success) return record.error || '收集失败';
      return null;
    },
  });
  return body?.data ?? {};
}

/** 注册资源池资源：POST /api/resource-pool/register */
export async function registerResourcePool(
  category: 'CLUSTER' | 'SCP',
  descriptor: Record<string, unknown>,
): Promise<string> {
  const body = await apiJson<{ message?: string }>('/api/resource-pool/register', {
    method: 'POST',
    body: { category, descriptor },
    parse: 'json-safe',
    validate: (parsed) => {
      const record = (parsed ?? {}) as { success?: boolean; error?: string };
      if (!record.success) return record.error || '注册失败';
      return null;
    },
  });
  return body?.message || '注册成功';
}

/** 释放资源池资源：POST /api/resource-pool/unlock */
export async function unlockResourcePool(rIds: string): Promise<{ total?: number }> {
  const body = await apiJson<{ data?: { total?: number } }>('/api/resource-pool/unlock', {
    method: 'POST',
    body: { r_ids: rIds },
    parse: 'json-safe',
    validate: (parsed) => {
      const record = (parsed ?? {}) as { success?: boolean; error?: string };
      if (!record.success) return record.error || '释放失败';
      return null;
    },
  });
  return body?.data ?? {};
}

export interface ResourceDeleteDryRun {
  cluster?: Record<string, unknown>;
  nodes?: Record<string, unknown>[];
  storages?: Record<string, unknown>[];
  [key: string]: unknown;
}

/** 删除资源池资源：DELETE /api/resource-pool/delete（dryRun 时仅查询关联资源） */
export async function deleteResourcePool(
  id: string,
  dryRun: boolean,
): Promise<ResourceDeleteDryRun> {
  const body = await apiJson<{ data?: ResourceDeleteDryRun }>('/api/resource-pool/delete', {
    method: 'DELETE',
    query: dryRun ? { id, dry_run: 1 } : { id },
    parse: 'json-safe',
    validate: (parsed) => {
      const record = (parsed ?? {}) as { success?: boolean; error?: string };
      if (!record.success) return record.error || (dryRun ? '查询关联资源失败' : '删除失败');
      return null;
    },
  });
  return body?.data ?? {};
}

/** 把资源池集群导入本地环境列表：POST /api/environments/import */
export async function importClusterFromResourcePool(clusterIp: string): Promise<void> {
  await apiJson<Record<string, unknown>>('/api/environments/import', {
    method: 'POST',
    body: { clusters: [{ cluster_ip: clusterIp }] },
    parse: 'json-safe',
    validate: (parsed) => {
      const record = (parsed ?? {}) as { success?: boolean; code?: number; error?: string };
      if (record.success || record.code === 0) return null;
      return record.error || '导入失败';
    },
  });
}

/** 批量删除环境：POST /api/environments/batch-remove */
export async function batchRemoveEnvironments(
  envKeys: string[],
): Promise<{ removed: number; failed: number }> {
  const body = await apiJson<{ success?: boolean; removed?: number; failed?: number }>(
    '/api/environments/batch-remove',
    {
      method: 'POST',
      body: { env_keys: envKeys },
      parse: 'json-safe',
      validate: (parsed, ok, status) => {
        const record = (parsed ?? {}) as {
          success?: boolean;
          error?: string;
          message?: string;
        };
        if (!ok || !record.success) return record.error || record.message || `HTTP ${status}`;
        return null;
      },
    },
  );
  return { removed: Number(body?.removed) || 0, failed: Number(body?.failed) || 0 };
}

/** 删除单个环境：DELETE /api/environments/:envKey */
export async function deleteEnvironment(envKey: string): Promise<{ success?: boolean; error?: string }> {
  return apiJson<{ success?: boolean; error?: string }>(
    `/api/environments/${encodeURIComponent(envKey)}`,
    { method: 'DELETE', parse: 'json-safe', validate: () => null },
  );
}

/** 存储列表：GET /api/ops/storage */
export async function fetchStorageList(): Promise<StorageRow[]> {
  const body = await apiJson<{ data?: StorageRow[] }>('/api/ops/storage', {
    parse: 'json-safe',
    validate: (parsed, ok, status) => (ok ? null : bodyErrorMessage(parsed) || `HTTP ${status}`),
  });
  return Array.isArray(body?.data) ? body.data : [];
}

/** 机房楼层：GET /api/hardware/floors */
export async function fetchFloors(): Promise<number[]> {
  const body = await apiJson<{ data?: unknown[] }>('/api/hardware/floors', {
    parse: 'json-safe',
    validate: (parsed, ok) => (ok ? null : bodyErrorMessage(parsed) || '楼层数据不可用'),
  });
  const floors = Array.isArray(body?.data) ? body.data : [];
  return floors.map((f) => Number(f)).filter((f) => Number.isSafeInteger(f));
}

/** 楼层主机拓扑：GET /api/hardware/topology/:floor */
export async function fetchFloorTopology(floor: number): Promise<Record<string, unknown>[]> {
  const body = await apiJson<{ data?: Record<string, unknown>[] }>(
    `/api/hardware/topology/${encodeURIComponent(String(floor))}`,
    {
      parse: 'json-safe',
      validate: (parsed, ok) => (ok ? null : bodyErrorMessage(parsed) || '主机数据不可用'),
    },
  );
  return Array.isArray(body?.data) ? body.data : [];
}

/** 楼层存储拓扑：GET /api/hardware/storage-topology/:floor */
export async function fetchStorageTopology(floor: number): Promise<Record<string, unknown>[]> {
  const body = await apiJson<{ data?: Record<string, unknown>[] }>(
    `/api/hardware/storage-topology/${encodeURIComponent(String(floor))}`,
    {
      parse: 'json-safe',
      validate: (parsed, ok) => (ok ? null : bodyErrorMessage(parsed) || '存储数据不可用'),
    },
  );
  return Array.isArray(body?.data) ? body.data : [];
}

/** 硬件服务器详情：GET /api/hardware/server/:serverId */
export async function fetchHardwareServer(serverId: number | string): Promise<Record<string, unknown>> {
  const body = await apiJson<{ data?: Record<string, unknown> }>(
    `/api/hardware/server/${encodeURIComponent(String(serverId))}`,
    {
      parse: 'json-safe',
      validate: (parsed, ok) => (ok ? null : bodyErrorMessage(parsed) || '硬件详情不可用'),
    },
  );
  return body?.data ?? {};
}

/** 环境硬件详情：GET /api/hardware/env/:address */
export async function fetchHardwareEnv(
  address: string,
  signal?: AbortSignal,
): Promise<HardwareEnvDetail> {
  const body = await apiJson<HardwareEnvDetail>(
    `/api/hardware/env/${encodeURIComponent(address)}`,
    {
      signal,
      parse: 'json-safe',
      validate: (parsed, ok, status) => {
        const record = (parsed ?? {}) as { success?: boolean; error?: string };
        if (!ok || record.success === false || record.error) {
          return record.error || `请求失败（HTTP ${status}）`;
        }
        return null;
      },
    },
  );
  return body ?? {};
}

/** 节点硬件详情：GET /api/hardware/node/:esn（失败响应里的 error 由调用方内联展示） */
export async function fetchHardwareNode(
  esn: string,
  signal?: AbortSignal,
): Promise<HardwareNodeDetail> {
  const body = await apiJson<HardwareNodeDetail>(
    `/api/hardware/node/${encodeURIComponent(esn)}`,
    {
      signal,
      parse: 'json-safe',
      validate: (parsed, ok, status) => {
        const record = (parsed ?? {}) as { error?: string };
        if (!ok && !record.error) return `请求失败（HTTP ${status}）`;
        return null;
      },
    },
  );
  return body ?? {};
}

/** 环境节点列表：POST /api/environments/nodes */
export async function fetchEnvironmentNodes(
  envKey: string,
  signal?: AbortSignal,
): Promise<{ nodes?: EnvNodeRecord[] }> {
  return apiJson<{ nodes?: EnvNodeRecord[] }>('/api/environments/nodes', {
    method: 'POST',
    body: { env_key: envKey },
    signal,
    parse: 'json-safe',
    validate: (parsed, ok, status) => {
      const record = (parsed ?? {}) as { success?: boolean; error?: string };
      if (!ok || record.success === false || record.error) {
        return record.error || `请求失败（HTTP ${status}）`;
      }
      return null;
    },
  });
}

/** 环境已导入节点：POST /api/environments/imported-nodes */
export async function fetchImportedNodes(
  envKey: string,
  signal?: AbortSignal,
): Promise<{ node_ids?: number[] }> {
  return apiJson<{ node_ids?: number[] }>('/api/environments/imported-nodes', {
    method: 'POST',
    body: { env_key: envKey },
    signal,
    parse: 'json-safe',
    validate: (parsed, ok, status) => {
      const record = (parsed ?? {}) as { success?: boolean; error?: string };
      if (!ok || record.success === false || record.error) {
        return record.error || `请求失败（HTTP ${status}）`;
      }
      return null;
    },
  });
}

/** 硬件汇总：POST /api/hardware/imported-summary */
export async function fetchHardwareSummary(clusterIps: string[]): Promise<HardwareSummaryRow[]> {
  const body = await apiJson<{ data?: HardwareSummaryRow[] }>('/api/hardware/imported-summary', {
    method: 'POST',
    body: { cluster_ips: clusterIps },
    parse: 'json-safe',
    validate: (parsed, ok, status) => {
      const record = (parsed ?? {}) as { error?: string; data?: HardwareSummaryRow[] };
      if (!ok) return record.error || `硬件汇总接口失败 (HTTP ${status})`;
      if (record.error) return record.error;
      return null;
    },
  });
  return Array.isArray(body?.data) ? body.data : [];
}

/** 从环境管理平台同步环境信息：POST /api/hardware/clusters/sync-all */
export async function syncEnvironmentInfo(): Promise<SyncEnvironmentsResult> {
  const body = await apiJson<SyncEnvironmentsResult>('/api/hardware/clusters/sync-all', {
    method: 'POST',
    body: {},
    parse: 'json-safe',
    validate: (parsed, ok) => {
      const record = (parsed ?? {}) as SyncEnvironmentsResult;
      if (!ok || !record.success) {
        return record.error || record.message || '同步失败';
      }
      return null;
    },
  });
  return body;
}

/** ACG 接入：POST /api/environments/acg */
export async function createAcgEnvironment(
  payload: AcgOnboardPayload,
): Promise<{ success?: boolean; error?: string; env_key?: string; probe?: AcgProbeResult }> {
  return apiJson<{ success?: boolean; error?: string; env_key?: string; probe?: AcgProbeResult }>(
    '/api/environments/acg',
    {
      method: 'POST',
      body: payload as unknown as Record<string, unknown>,
      parse: 'json-safe',
      validate: (parsed, ok, status) => {
        const record = (parsed ?? {}) as { success?: boolean; error?: string };
        if (!ok || !record.success) return record.error || `HTTP ${status}`;
        return null;
      },
    },
  );
}

/** ACG 编辑：PATCH /api/environments/acg/:envKey */
export async function updateAcgEnvironment(
  envKey: string,
  payload: AcgOnboardPayload,
): Promise<{ success?: boolean; error?: string; env_key?: string; probe?: AcgProbeResult }> {
  return apiJson<{ success?: boolean; error?: string; env_key?: string; probe?: AcgProbeResult }>(
    `/api/environments/acg/${encodeURIComponent(envKey)}`,
    {
      method: 'PATCH',
      body: payload as unknown as Record<string, unknown>,
      parse: 'json-safe',
      validate: (parsed, ok, status) => {
        const record = (parsed ?? {}) as { success?: boolean; error?: string };
        if (!ok || !record.success) return record.error || `HTTP ${status}`;
        return null;
      },
    },
  );
}

/** ACG 探活：POST /api/environments/acg/probe */
export async function probeAcgEnvironment(envKey: string): Promise<AcgProbeItem> {
  const body = await apiJson<{ success?: boolean; error?: string; data?: AcgProbeItem[] }>(
    '/api/environments/acg/probe',
    {
      method: 'POST',
      body: { env_key: envKey },
      parse: 'json-safe',
      validate: (parsed, ok, status) => {
        const record = (parsed ?? {}) as { success?: boolean; error?: string };
        if (!ok || !record.success) return record.error || `HTTP ${status}`;
        return null;
      },
    },
  );
  const item = Array.isArray(body?.data) ? body.data[0] : undefined;
  if (!item) throw new Error('未返回探活结果');
  return item;
}

/** 停用监控：POST /api/monitor/disable */
export async function disableMonitoring(clusterIp: string): Promise<{ code?: number; msg?: string }> {
  return apiJson<{ code?: number; msg?: string }>('/api/monitor/disable', {
    method: 'POST',
    body: { clusterIp },
    parse: 'json-safe',
    validate: () => null,
  });
}

/** 升级记录（按环境）：GET /api/upgrade/records?clusterIp= */
export async function fetchUpgradeRecords(clusterIp: string): Promise<UpgradeRecord[]> {
  const body = await apiJson<{ records?: UpgradeRecord[] }>('/api/upgrade/records', {
    query: { clusterIp },
    parse: 'json-safe',
    validate: () => null,
  });
  return Array.isArray(body?.records) ? body.records : [];
}

/** 升级包列表：GET /api/upgrade/packages */
export async function fetchUpgradePackages(): Promise<UpgradePackage[]> {
  const body = await apiJson<{ code?: number; msg?: string; packages?: UpgradePackage[] }>(
    '/api/upgrade/packages',
    { parse: 'json-safe', validate: () => null },
  );
  if (body?.code !== 0) throw new Error(body?.msg || '加载失败');
  return Array.isArray(body.packages) ? body.packages : [];
}

/** 升级环境信息：GET /api/upgrade/env-info?clusterIp= */
export async function fetchUpgradeEnvInfo(
  clusterIp: string,
): Promise<{ cluster?: Record<string, unknown> }> {
  return apiJson<{ cluster?: Record<string, unknown> }>('/api/upgrade/env-info', {
    query: { clusterIp },
    parse: 'json-safe',
    validate: () => null,
  });
}

/** 升级鉴权信息：GET /api/upgrade/auth-info?clusterIp= */
export async function fetchUpgradeAuthInfo(
  clusterIp: string,
): Promise<{ code?: number; platformUrl?: string; username?: string; password?: string; msg?: string }> {
  return apiJson<{
    code?: number;
    platformUrl?: string;
    username?: string;
    password?: string;
    msg?: string;
  }>('/api/upgrade/auth-info', {
    query: { clusterIp },
    parse: 'json-safe',
    validate: () => null,
  });
}

/** 升级状态：GET /api/upgrade/status/:recordId */
export async function fetchUpgradeStatus(
  recordId: string | number,
): Promise<{ code?: number; msg?: string; data?: UpgradeRecord }> {
  return apiJson<{ code?: number; msg?: string; data?: UpgradeRecord }>(
    `/api/upgrade/status/${encodeURIComponent(String(recordId))}`,
    { parse: 'json-safe', validate: () => null },
  );
}

/** 开始升级：POST /api/upgrade/start */
export async function startUpgrade(payload: {
  clusterIp: string;
  upgrade_file: string;
  timeout_minutes: number;
  username: string;
  password: string;
  platform_url: string;
}): Promise<{ code?: number; success?: boolean; msg?: string; data?: Record<string, unknown> }> {
  return apiJson<{ code?: number; success?: boolean; msg?: string; data?: Record<string, unknown> }>(
    '/api/upgrade/start',
    { method: 'POST', body: payload, parse: 'json-safe', validate: () => null },
  );
}

/**
 * 虚拟机预检：POST /api/upgrade/check-vms（SSE 流）
 * 凭据只放请求体，不进 URL；返回原始 Response，由调用方按 SSE 行解析。
 */
export function postUpgradeCheckVms(
  clusterIp: string,
  username: string,
  password: string,
  signal?: AbortSignal,
): Promise<Response> {
  return apiFetch('/api/upgrade/check-vms', {
    method: 'POST',
    body: { clusterIp, username, password },
    signal,
  });
}

/** 通过链接下载升级包：POST /api/upgrade/download */
export async function startDownloadUpgradePkg(url: string): Promise<{ task_id?: string }> {
  const body = await apiJson<{ code?: number; msg?: string; task_id?: string }>(
    '/api/upgrade/download',
    { method: 'POST', body: { url }, parse: 'json-safe', validate: () => null },
  );
  if (body?.code !== 0) throw new Error(body?.msg || '启动下载失败');
  return { task_id: body.task_id };
}

/** 下载进度：GET /api/upgrade/download/progress?task_id= */
export async function fetchDownloadProgress(taskId: string): Promise<{
  status?: string;
  progress?: number;
  downloaded_mb?: number;
  total_mb?: number;
  file_path?: string;
  error?: string;
}> {
  const body = await apiJson<{
    code?: number;
    msg?: string;
    data?: {
      status?: string;
      progress?: number;
      downloaded_mb?: number;
      total_mb?: number;
      file_path?: string;
      error?: string;
    };
  }>('/api/upgrade/download/progress', {
    query: { task_id: taskId },
    parse: 'json-safe',
    validate: () => null,
  });
  if (body?.code !== 0) throw new Error(body?.msg || '查询进度失败');
  return body?.data ?? {};
}

/** 上传升级包：XHR POST /api/upgrade/upload（保留进度与旧错误文案） */
export function uploadUpgradeFile(
  file: File,
  onProgress?: (progress: { percent: number; loadedMB: number; totalMB: number }) => void,
): Promise<{ code?: number; path?: string; sizeMB?: number; msg?: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upgrade/upload');
    xhr.upload.onprogress = (event) => {
      if (!onProgress || !event.lengthComputable) return;
      const loadedMB = Number((event.loaded / 1024 / 1024).toFixed(2));
      const totalMB = Number((event.total / 1024 / 1024).toFixed(2));
      onProgress({ percent: Math.round((event.loaded / event.total) * 100), loadedMB, totalMB });
    };
    xhr.onload = () => {
      try {
        resolve(JSON.parse(xhr.responseText) as { code?: number; path?: string; sizeMB?: number; msg?: string });
      } catch {
        reject(new Error('解析响应失败'));
      }
    };
    xhr.onerror = () => reject(new Error('网络错误'));
    const form = new FormData();
    form.append('file', file);
    xhr.send(form);
  });
}

/** 响应升级中断：POST /api/upgrade/interrupt/respond */
export async function respondUpgradeInterrupt(
  recordId: string | number,
  action: string,
): Promise<{ code?: number; msg?: string }> {
  return apiJson<{ code?: number; msg?: string }>('/api/upgrade/interrupt/respond', {
    method: 'POST',
    body: { record_id: recordId, action },
    parse: 'json-safe',
    validate: () => null,
  });
}

/** 是否已配置 GitLab Token：GET /api/credentials?provider=gitlab */
export async function hasGitlabCredential(): Promise<boolean> {
  const body = await apiJson<{ success?: boolean; credentials?: unknown[] }>('/api/credentials', {
    query: { provider: 'gitlab' },
    parse: 'json-safe',
    validate: () => null,
  });
  return !!(body?.success && Array.isArray(body.credentials) && body.credentials.length > 0);
}

/** GC 存储列表：GET /api/gc/list/:clusterIp */
export async function fetchGcList(
  clusterIp: string,
): Promise<{ code?: number; msg?: string; data?: GcStorageItem[] }> {
  return apiJson<{ code?: number; msg?: string; data?: GcStorageItem[] }>(
    `/api/gc/list/${encodeURIComponent(clusterIp)}`,
    { parse: 'json-safe', validate: () => null },
  );
}

/** GC 启动扫描：POST /api/gc/scan */
export async function startGcScan(
  clusterIp: string,
  storageIds: string[],
): Promise<{ code?: number; msg?: string; data?: { taskId?: string } }> {
  return apiJson<{ code?: number; msg?: string; data?: { taskId?: string } }>('/api/gc/scan', {
    method: 'POST',
    body: { clusterIp, storageIds },
    parse: 'json-safe',
    validate: () => null,
  });
}

/** GC 进度：GET /api/gc/status/:taskId */
export async function fetchGcStatus(
  taskId: string,
): Promise<{
  code?: number;
  msg?: string;
  data?: {
    done?: boolean;
    status?: string;
    total?: number;
    items?: GcResultItem[];
    error?: string;
  };
}> {
  return apiJson<{
    code?: number;
    msg?: string;
    data?: {
      done?: boolean;
      status?: string;
      total?: number;
      items?: GcResultItem[];
      error?: string;
    };
  }>(`/api/gc/status/${encodeURIComponent(taskId)}`, { parse: 'json-safe', validate: () => null });
}

/** 批量运维命令：POST /api/batch-ops/execute */
export async function executeBatchOps(
  clusterIp: string,
  command: string,
): Promise<BatchOpResponse> {
  return apiJson<BatchOpResponse>('/api/batch-ops/execute', {
    method: 'POST',
    body: { env_ips: [clusterIp], command, exec_target: 'controller' },
    parse: 'json-safe',
    validate: () => null,
  });
}

/** 更新日志服务器 IP：PUT /api/envs/log-server */
export async function updateLogServerIp(
  clusterIp: string,
  logServerIp: string | null,
): Promise<{ success?: boolean; error?: string }> {
  return apiJson<{ success?: boolean; error?: string }>('/api/envs/log-server', {
    method: 'PUT',
    body: { cluster_ip: clusterIp, log_server_ip: logServerIp },
    parse: 'json-safe',
    validate: () => null,
  });
}

export { ApiError };
