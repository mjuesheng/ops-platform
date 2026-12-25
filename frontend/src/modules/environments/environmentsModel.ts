/**
 * 环境管理页纯函数工具（与 Vue 无关，便于单测）。
 * 规则与旧 Web_UI/pages/environments.js 保持一致。
 */

/** 产品名称归一化：空值默认 HCI；包含 scp/ske/hci 时归一；其余大写。 */
export function normalizeProductName(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : raw === null || raw === undefined ? '' : String(raw).trim();
  if (!text) return 'HCI';
  const lower = text.toLowerCase();
  if (lower.includes('scp')) return 'SCP';
  if (lower.includes('ske')) return 'SKE';
  if (lower.includes('hci')) return 'HCI';
  return text.toUpperCase();
}

/** 环境选择唯一键：env_key > cluster_ip > manage_ip。 */
export function envSelectionKey(env: Record<string, unknown> | null | undefined): string {
  return String(env?.env_key || env?.cluster_ip || env?.manage_ip || '');
}

/** 是否 ACG 环境。 */
export function isAcgEnv(env: Record<string, unknown> | null | undefined): boolean {
  return normalizeProductName(env?.product) === 'ACG';
}

/** 当前平台产品是否为 ACG（window.PlatformProduct.current 为空时默认 HCI）。 */
export function isAcgProduct(): boolean {
  return String(window.PlatformProduct?.current() || 'hci').toLowerCase() === 'acg';
}

/** 当前平台产品（小写），默认 hci。 */
export function currentProduct(): string {
  return String(window.PlatformProduct?.current() || 'hci').toLowerCase();
}

/** 提取短版本号（x.y.z）；无匹配返回空串。 */
export function extractShortVersion(version: unknown): string {
  if (!version) return '';
  const match = String(version).match(/(\d+\.\d+\.\d+)/);
  return match ? match[1] : '';
}

/** 环境版本展示值。 */
export function versionDisplay(env: Record<string, unknown>): string {
  const short = extractShortVersion(env.version);
  return short || (env.version ? String(env.version) : '未知版本');
}

/** 环境地址列的主标题与副标题。 */
export function envIdentity(env: Record<string, unknown>): { title: string; address: string } {
  const address = String(env.cluster_ip || env.manage_ip || '');
  const title = String(env.env_name || env.display_name || address || '单节点');
  return { title, address };
}

/** 环境行的版本排序键（纯数字降序用）。 */
export function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split('.').map((part) => Number(part) || 0);
  const pb = b.split('.').map((part) => Number(part) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** 环境状态徽标样式类。 */
export function envStatusClass(status: string): 'running' | 'idle' | 'error' {
  if (status === '使用中') return 'running';
  if (status === '空闲') return 'idle';
  return 'error';
}

/** 资源池状态展示（旧 resourcePoolStatusDisplay）。 */
export function resourcePoolStatusDisplay(status: string): { cls: 'idle' | 'running' | 'error'; label: string } {
  const key = String(status || '').toLowerCase();
  if (key === 'using') return { cls: 'running', label: '使用中' };
  if (key === 'busy') return { cls: 'error', label: '独占' };
  return { cls: 'idle', label: '空闲' };
}

/** 资源池记录的状态 key（未注册为空串）。 */
export function resourcePoolStatusKey(record: Record<string, unknown>): string {
  if (!record.is_registered) return '';
  return String(record.remote_status || 'idle').toLowerCase();
}

/** 资源池产品类型展示值。 */
export function resourcePoolProduct(record: Record<string, unknown>): string {
  const raw = String(record.local_product || record.remote_product || '').toUpperCase();
  if (raw.startsWith('HCI')) return 'HCI';
  if (raw.startsWith('SCP')) return 'SCP';
  return raw || '-';
}

/** 节点健康展示颜色：全健康绿、部分异常橙、全异常红。 */
export function nodeHealthTone(nodeHealth: string | undefined): 'ok' | 'warn' | 'bad' | 'none' {
  if (!nodeHealth || nodeHealth === '-') return 'none';
  const [normal, total] = nodeHealth.split('/').map(Number);
  if (Number.isFinite(normal) && Number.isFinite(total) && total > 0) {
    if (normal === total) return 'ok';
    return normal > 0 ? 'warn' : 'bad';
  }
  return 'none';
}

/** 存储使用率展示：返回百分比文本与色调。 */
export function storageUsageTone(storageAlerts: string[] | undefined): { text: string; tone: 'ok' | 'warn' | 'bad' | 'none' } {
  const first = Array.isArray(storageAlerts) && storageAlerts.length ? storageAlerts[0] : '';
  if (!first) return { text: '✅', tone: 'none' };
  const match = first.match(/(\d+)%/);
  if (!match) return { text: first, tone: 'none' };
  const pct = Number(match[1]);
  if (pct >= 95) return { text: match[0], tone: 'bad' };
  if (pct >= 85) return { text: match[0], tone: 'warn' };
  return { text: match[0], tone: 'ok' };
}

/** 硬件节点状态文案。 */
export function nodeStatusLabel(status: string): string {
  const map: Record<string, string> = {
    online: '在线',
    offline: '离线',
    idle: '空闲',
    in_use: '使用中',
    normal: '正常',
    lost: '失联',
    abnormal: '异常',
    warning: '告警',
    retired: '退役',
    unknown: '未知',
  };
  return map[status] || status || '-';
}

/** 拓扑设备 IP 展示。 */
export function deviceIp(device: Record<string, unknown>): string {
  return String(device.manage_ip || device.esn || device.asset_code || '-');
}

/** 网卡名称清理（旧 cleanNicText）。 */
export function cleanNicText(raw: unknown): string {
  const text = String(raw ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\ufffd]/g, '')
    .trim();
  if (!text || /^(?:[-—]+|n\/?a|unknown|null)$/i.test(text)) return '';
  return text;
}

/** 网卡型号标签（旧 nicModelLabel，被 detail-actions.js 复用）。 */
export function nicModelLabel(nic: Record<string, unknown> | null | undefined): string {
  if (!nic) return '型号未识别';
  const model = cleanNicText(nic.model ?? nic.device_model ?? nic.product_name);
  if (model) return model;
  const vendor = cleanNicText(nic.vendor ?? nic.manufacturer);
  if (vendor) return `${vendor}（型号未识别）`;
  return '型号未识别';
}

/** 网卡速率文案（旧 formatNicSpeed）。 */
export function formatNicSpeed(value: unknown): string {
  const text = String(value ?? '').trim();
  if (!text) return '-';
  const num = Number(text);
  if (!Number.isFinite(num)) return text;
  if (num >= 1000) {
    const g = num / 1000;
    return `${Number.isInteger(g) ? g : g.toFixed(1)}Gb/s`;
  }
  return `${num}Mb/s`;
}

export type NicSpeedGroup = '25g' | '10g' | '1g' | 'other';

/** 网卡速率分组（旧 nicSpeed）。 */
export function nicSpeedGroup(nic: Record<string, unknown>): NicSpeedGroup {
  const raw = String(nic.max_speed ?? nic.speed ?? '').trim().toLowerCase();
  if (!raw) return 'other';
  if (/^25g|25000/.test(raw)) return '25g';
  if (/^10g|10000/.test(raw)) return '10g';
  if (/^1g|1000/.test(raw)) return '1g';
  const num = Number(raw);
  if (Number.isFinite(num)) {
    if (num >= 25000) return '25g';
    if (num >= 10000) return '10g';
    if (num >= 1000) return '1g';
  }
  return 'other';
}

/** 网卡速率分组展示次序与文案。 */
export const NIC_SPEED_GROUPS: { key: NicSpeedGroup; label: string }[] = [
  { key: '25g', label: '25Gb/s' },
  { key: '10g', label: '10Gb/s' },
  { key: '1g', label: '1Gb/s' },
  { key: 'other', label: '其他速率' },
];

/** 容量解析为 GB（旧 parseCapacityGb）：支持 GB/MB/TB 字符串与数字。 */
export function parseCapacityGb(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const text = String(value ?? '').trim();
  if (!text) return 0;
  const match = text.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)?/i);
  if (!match) return 0;
  const num = Number(match[1]);
  const unit = (match[2] || 'GB').toUpperCase();
  if (unit === 'TB') return num * 1024;
  if (unit === 'MB') return num / 1024;
  return num;
}

/** 容量展示：≥1024 GB 时显示 TB。 */
export function formatCapacityGb(gb: number): string {
  if (!Number.isFinite(gb) || gb <= 0) return '0 GB';
  if (gb >= 1024) {
    const tb = gb / 1024;
    return `${Number.isInteger(tb) ? tb : tb.toFixed(1)} TB`;
  }
  return `${Math.round(gb)} GB`;
}

/** 磁盘容量紧凑展示（无空格）：≥1024 GB 时显示 TB。 */
export function formatDiskCapacityCompact(gb: number): string {
  if (!Number.isFinite(gb) || gb <= 0) return '0GB';
  if (gb >= 1024) {
    const tb = gb / 1024;
    return `${Number.isInteger(tb) ? tb : tb.toFixed(1)}TB`;
  }
  return `${Math.round(gb)}GB`;
}

/** 链路状态展示：已链接/未链接。 */
export function linkStatusLabel(status: unknown): string {
  const key = String(status ?? '').trim().toLowerCase();
  if (!key) return '未链接';
  if (['yes', 'up', 'linked', 'connected', 'true', '1'].includes(key)) return '已链接';
  return '未链接';
}

/** 监控采集状态展示。 */
export function monitorCollectedText(env: Record<string, unknown>): string {
  return Number(env.monitor_node_count) > 0 ? '已采集' : '未采集';
}

/** 位置列解析：合并的 'IP @ 位置' 或多段 ' | '。 */
export function parseLocation(raw: unknown): { kind: 'empty' | 'plain' | 'ip' | 'multi'; parts: string[] } {
  const value = String(raw ?? '').trim();
  if (!value || value === '-') return { kind: 'empty', parts: [] };
  const match = /^([\d.]+)\s*@\s*(.+)$/.exec(value);
  if (match) return { kind: 'ip', parts: [match[1], match[2]] };
  if (value.includes(' | ')) return { kind: 'multi', parts: value.split(' | ') };
  return { kind: 'plain', parts: [value] };
}

/** 环境分组/类型展示。 */
export function envGroupText(env: Record<string, unknown>, acg: boolean): string {
  if (acg || isAcgEnv(env)) return String(env.category || '未分类');
  return String(env.group_info || '未分组');
}

/** 汇总统计：本地环境。 */
export function summarizeLocalEnvs(envs: Record<string, unknown>[], capacity: {
  used: number;
  max: number;
  remaining: number;
  percent: number;
}): {
  total: number;
  running: number;
  idle: number;
  error: number;
  monitored: number;
  capPercent: number;
  capTone: 'ok' | 'warn' | 'bad';
  capWidth: number;
} {
  let running = 0;
  let idle = 0;
  let error = 0;
  let monitored = 0;
  for (const env of envs) {
    if (env.status === '使用中') running += 1;
    else if (env.status === '空闲') idle += 1;
    else if (env.status === '异常' || env.status === '离线') error += 1;
    if (Number(env.monitor_node_count) > 0) monitored += 1;
  }
  const percent =
    capacity.max > 0
      ? Math.max(0, Math.min(100, Number.isFinite(capacity.percent) ? capacity.percent : 0))
      : 0;
  return {
    total: envs.length,
    running,
    idle,
    error,
    monitored,
    capPercent: percent,
    capTone: capacityTone(capacity),
    capWidth: Math.round(percent),
  };
}

/** 监控容量进度条颜色档位。 */
export function capacityTone(capacity: { remaining: number; max: number; percent: number }): 'ok' | 'warn' | 'bad' {
  const percent = capacity.max > 0 ? capacity.percent : 0;
  if (capacity.remaining <= 0) return 'bad';
  return percent >= 70 ? 'warn' : 'ok';
}

/** 汇总统计：ACG 环境。 */
export function summarizeAcgEnvs(envs: Record<string, unknown>[]): {
  total: number;
  online: number;
  offline: number;
  unprobed: number;
} {
  let online = 0;
  let offline = 0;
  for (const env of envs) {
    if (env.status === '在线') online += 1;
    else if (env.status === '离线') offline += 1;
  }
  return { total: envs.length, online, offline, unprobed: envs.length - online - offline };
}

/** 汇总统计：资源池。 */
export function summarizePool(records: Record<string, unknown>[]): {
  total: number;
  using: number;
  idle: number;
  busy: number;
  unregistered: number;
} {
  let using = 0;
  let idle = 0;
  let busy = 0;
  let unregistered = 0;
  for (const record of records) {
    if (!record.is_registered) {
      unregistered += 1;
      continue;
    }
    const key = resourcePoolStatusKey(record);
    if (key === 'using') using += 1;
    else if (key === 'busy') busy += 1;
    else idle += 1;
  }
  return { total: records.length, using, idle, busy, unregistered };
}

/** 同步信息结果文案（旧 ops.js syncEnvironmentInformation 拼法）。 */
export function buildSyncMessage(result: {
  synced?: number;
  total?: number;
  updated?: number;
  reclassified?: number;
  historyUpdated?: number;
  missing?: string[] | number;
  failed?: number | string[];
}): { text: string; state: 'success' | 'warning' } {
  const missingCount = Array.isArray(result.missing)
    ? result.missing.length
    : Number(result.missing) || 0;
  const failedCount = Array.isArray(result.failed)
    ? result.failed.length
    : Number(result.failed) || 0;
  let text = `已同步 ${result.synced ?? 0} / ${result.total ?? 0} 个环境 · 版本更新 ${result.updated ?? 0} 个`;
  if (Number(result.reclassified) > 0) text += ` · 产品归属校正 ${result.reclassified} 个`;
  if (Number(result.historyUpdated) > 0) text += ` · 运维历史迁移 ${result.historyUpdated} 条`;
  if (missingCount > 0) text += ` · 硬件库无记录 ${missingCount} 个`;
  if (failedCount > 0) text += ` · 失败 ${failedCount} 个`;
  return { text, state: missingCount || failedCount ? 'warning' : 'success' };
}

/** 批量删除确认文案。 */
export function batchRemoveConfirmText(count: number, product: string | null): string {
  const scope = product ? ` ${product.toUpperCase()} ` : '';
  return `确认批量删除选中的 ${count} 个${scope}环境吗？\n\n仅从当前产品的 env_info 表移除环境记录，历史测试/巡检/升级记录会保留。`;
}

/** 环境动作菜单项定义（供 page 渲染菜单）。 */
export interface EnvActionInput {
  env: Record<string, unknown>;
  product: string;
  registeredClusterIps: Set<string>;
}
export interface EnvActionItem {
  key: string;
  label: string;
  danger?: boolean;
  handler: () => void;
}
