export interface Env {
  id: number;
  cluster_ip: string;
}
export interface Pkg {
  id: string;
  filename: string;
  arch?: 'x86' | 'arm' | null;
  version: string;
  size_bytes: number;
  sha256: string;
}
export interface Batch {
  id: string;
  name: string;
  dry_run: boolean;
  created_at: string;
  total: number;
  succeeded: number;
  failed: number;
  active: number;
  cancelled: number;
  attention: number;
}
export interface Job {
  id: string;
  cluster_ip: string;
  status: string;
  message: string;
  legacy_id?: number;
  batch_id: string;
  name: string;
  updated_at: string;
}
export interface Archive {
  id: number;
  cluster_ip: string;
  product_version: string;
  upgrade_file: string;
  status: string;
  start_time: string;
  end_time: string;
}
export interface Download {
  id: string;
  filename: string;
  arch?: 'x86' | 'arm' | null;
  status: string;
  bytes_done: number;
  total_bytes: number;
  message: string;
}
export interface Overview {
  role: string;
  environments: Env[];
  catalog: Pkg[];
  batches: Batch[];
  history: Archive[];
  downloads: Download[];
  download_enabled: boolean;
}
export interface Detail {
  name: string;
  targets: Job[];
}
export const statuses: Record<string, string> = {
  pending: '排队中',
  partial: '部分成功',
  starting: '启动中',
  running: '执行中',
  cancelling: '正在停止',
  succeeded: '已成功',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
  paused: '暂停',
  interrupted: '等待处理',
  awaiting_input: '等待处理',
  uncertain: '待人工核对',
};
export const date = (v: string) => (v ? new Date(v).toLocaleString() : '—');
export const size = (v: number) =>
  v == null ? '—' : (Number(v) / 1048576).toFixed(1) + ' MB';
export function requestId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  const s = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return [
    s.slice(0, 8),
    s.slice(8, 12),
    s.slice(12, 16),
    s.slice(16, 20),
    s.slice(20),
  ].join('-');
}
