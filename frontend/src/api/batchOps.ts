/**
 * 批量操作接口：执行命令、上传脚本、残留虚拟机清理、mysql 进程监控部署。
 * 路径与后端契约保持不变：
 *  - execute / upload 由调用方判 data.success（后端 400 也返回 JSON 体，不能按 HTTP 抛错）；
 *  - vm-clean 以 HTTP ok 为准，失败取 body.error 或状态码；
 *  - mysql deploy 以 HTTP ok 为准，错误文案取 error 或 `HTTP <status>`。
 */
import { apiJson, fieldText } from './client';

export type BatchExecTarget = 'controller' | 'all_nodes' | 'mysql_master';

export type BatchOpsExecuteBody = {
  env_ips: string[];
  command: string;
  exec_target: BatchExecTarget;
};

export type BatchOpsUploadBody = {
  env_ips: string[];
  remote_path: string;
  run_after_upload: boolean;
  file_name: string;
  file_content: string;
};

export interface BatchOpEnvResult {
  env_ip: string;
  node_ip?: string;
  env_type?: string;
  status: string;
  output?: string;
  error?: string;
  duration_seconds?: number;
  [key: string]: unknown;
}

export interface BatchOpUploadResult {
  env_ip: string;
  env_type?: string;
  status: string;
  upload_error?: string;
  exec_result?: { status?: string; output?: string; error?: string } | null;
  duration_seconds?: number;
  [key: string]: unknown;
}

export interface BatchOpsExecuteResponse {
  success?: boolean;
  error?: string;
  total?: number;
  success_count?: number;
  results?: BatchOpEnvResult[];
  [key: string]: unknown;
}

export interface BatchOpsUploadResponse {
  success?: boolean;
  error?: string;
  total?: number;
  success_count?: number;
  results?: BatchOpUploadResult[];
  [key: string]: unknown;
}

export type VmCleanBody = {
  env_ips: string[];
  vm_names: string[];
  exact: boolean;
  group: string;
  power_off: boolean;
  purge: boolean;
  erase: boolean;
  confirm: boolean;
};

export interface VmCleanVm {
  vmid?: string | number;
  name?: string;
  status?: string;
  groupname?: string;
  [key: string]: unknown;
}

export interface VmCleanEnvResult {
  env_ip: string;
  env_type?: string;
  status: string;
  error?: string;
  total?: number;
  matched_count?: number;
  running_count?: number;
  vms?: VmCleanVm[];
  deleted_count?: number;
  purged_count?: number;
  purge_skipped?: number;
  purge_error?: string;
  power_off_skipped?: number;
  power_off?: boolean;
  [key: string]: unknown;
}

export interface VmCleanResponse {
  success?: boolean;
  mode?: string;
  total?: number;
  matched_count?: number;
  deleted_count?: number;
  failed_count?: number;
  results?: VmCleanEnvResult[];
  error?: string;
  [key: string]: unknown;
}

export interface MysqlDeployMeta {
  cluster_ip: string;
  env_key: string | null;
  name: string | null;
  arch: string | null;
}

export type MysqlDeployBody = {
  env_ips: string[];
  env_metas: MysqlDeployMeta[];
};

export interface MysqlDeployNode {
  node_ip?: string;
  status?: string;
  error?: string;
  [key: string]: unknown;
}

export interface MysqlDeployEnvResult {
  env_ip?: string;
  product_type?: string;
  node_count?: number;
  status?: string;
  error?: string;
  nodes?: MysqlDeployNode[];
  [key: string]: unknown;
}

export interface MysqlDeployResponse {
  success?: boolean;
  total?: number;
  success_count?: number;
  remote_dir?: string;
  results?: MysqlDeployEnvResult[];
  [key: string]: unknown;
}

/** 批量执行命令：POST /api/batch-ops/execute */
export function batchOpsExecute(
  body: BatchOpsExecuteBody,
  signal?: AbortSignal,
): Promise<BatchOpsExecuteResponse> {
  return apiJson<BatchOpsExecuteResponse>('/api/batch-ops/execute', {
    method: 'POST',
    body,
    signal,
    parse: 'json-safe',
    validate: () => null,
  });
}

/** 批量上传脚本：POST /api/batch-ops/upload */
export function batchOpsUpload(
  body: BatchOpsUploadBody,
  signal?: AbortSignal,
): Promise<BatchOpsUploadResponse> {
  return apiJson<BatchOpsUploadResponse>('/api/batch-ops/upload', {
    method: 'POST',
    body,
    signal,
    parse: 'json-safe',
    validate: () => null,
  });
}

/** 残留虚拟机清理：POST /api/batch-ops/vm-clean */
export function batchOpsVmClean(body: VmCleanBody): Promise<VmCleanResponse> {
  return apiJson<VmCleanResponse>('/api/batch-ops/vm-clean', {
    method: 'POST',
    body,
    parse: 'json-safe',
    validate: (parsed, ok, status) => (ok ? null : fieldText(parsed, ['error']) || `HTTP ${status}`),
  });
}

/** mysql 进程监控部署：POST /api/mysql-monitor/deploy */
export function mysqlMonitorDeploy(body: MysqlDeployBody): Promise<MysqlDeployResponse> {
  return apiJson<MysqlDeployResponse>('/api/mysql-monitor/deploy', {
    method: 'POST',
    body,
    parse: 'json-safe',
  });
}
