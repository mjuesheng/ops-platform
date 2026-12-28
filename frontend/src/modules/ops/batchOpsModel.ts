/**
 * 批量操作纯逻辑：环境筛选、选中计数、结果行构造、SCP/VM 清理文案。
 * 口径沿用旧 Web_UI/pages/batch-ops.js（筛选、文案、颜色变量与归组规则一致）。
 */
import type { EnvRecord } from '../../api/environments';
import type {
  BatchExecTarget,
  BatchOpEnvResult,
  BatchOpUploadResult,
  VmCleanResponse,
  VmCleanVm,
} from '../../api/batchOps';

export const SCP_BRANCHES: readonly string[] = [
  'm-feature-scp-6121', 'develop', 'release', '6.7.0-develop', 'm-feature-700',
  'm-feature-scp-700', 'm-feature-scp-6111', 'm-feature-scp-6112', 'm-feature-scp-6113',
  'm-feature-scp-6120', 'm-feature-scp-vgpu', 'm-feature-scp-700-930', 'm-feature-scp-700-bak',
  'm-feature-scp-700-msc', 'm-feature-scp-700-srm', 'm-feature-scp-700-1130',
];

export const VM_CLEAN_DEFAULT_NAMES: readonly string[] = [
  'SPDK虚拟机克隆混合特性场景测试-克隆',
  '派生混合特性场景测试_派生',
  '混合冷迁移派生虚拟机_派生',
  'rd_',
  '虚拟机克隆混合特性场景测试-克隆',
  '专项-VM快照',
  'data_erase_test',
];

export const EXEC_TARGET_OPTIONS: readonly { label: string; value: BatchExecTarget }[] = [
  { label: '主控', value: 'controller' },
  { label: '所有节点', value: 'all_nodes' },
  { label: 'mysql-master', value: 'mysql_master' },
];

export const VM_CLEAN_STATUS_LABEL: Readonly<Record<string, string>> = {
  running: '运行中',
  starting: '启动中',
  stoping: '关闭中',
  stopped: '已关闭',
  suspend: '已挂起',
  lost: '已丢失',
  deleting: '删除中',
  deleted: '已删除',
};

/** 旧逻辑中的环境标识：优先 cluster_ip，退回 env_key。 */
export function envIp(env: EnvRecord): string {
  const clusterIp = typeof env.cluster_ip === 'string' ? env.cluster_ip : '';
  const envKey = typeof env.env_key === 'string' ? env.env_key : '';
  return clusterIp || envKey || '';
}

export function envProductLower(env: EnvRecord): string {
  const product = typeof env.product === 'string' ? env.product : '';
  return (product || 'hci').toLowerCase();
}

export function envProductUpper(env: EnvRecord): string {
  const product = typeof env.product === 'string' ? env.product : '';
  return (product || 'HCI').toUpperCase();
}

export function envTotalNodes(env: EnvRecord | undefined): number {
  const nodeCount = env ? env.node_count : 0;
  return Number(nodeCount) || 1;
}

export function envGroup(env: EnvRecord): string {
  const group = typeof env.group_info === 'string' ? env.group_info : '';
  return group || '未分组';
}

/** 从完整版本字符串提取纯数字版本（如 6.7.0_B0701 → 6.7.0）。 */
export function extractVersion(version: unknown): string {
  if (!version) return '';
  const match = String(version).match(/^\d+\.\d+\.\d+/);
  return match ? match[0] : '';
}

export function versionOptions(envs: readonly EnvRecord[]): string[] {
  return [...new Set(envs.map((env) => extractVersion(env.version)).filter(Boolean))].sort();
}

export function typeOptions(envs: readonly EnvRecord[]): string[] {
  return [...new Set(envs.map((env) => envGroup(env)))].sort();
}

export interface EnvFilter {
  product: string;
  version: string;
  type: string;
}

export function filterEnvs(envs: readonly EnvRecord[], filters: EnvFilter): EnvRecord[] {
  const product = filters.product;
  const version = filters.version;
  const type = filters.type;
  return envs.filter((env) => {
    if (product && !envProductLower(env).includes(product)) return false;
    if (version) {
      const envVersion = typeof env.version === 'string' ? env.version : '';
      if (!envVersion.startsWith(version)) return false;
    }
    if (type && envGroup(env) !== type) return false;
    return true;
  });
}

export function selectedCounts(
  selectedIps: readonly string[],
  envs: readonly EnvRecord[],
  execTarget: BatchExecTarget,
): { clusters: number; nodes: number } {
  const selected = new Set(selectedIps);
  let nodes = 0;
  for (const ip of selected) {
    const env = envs.find((item) => envIp(item) === ip);
    const count = envTotalNodes(env);
    nodes += execTarget === 'all_nodes' ? count : 1;
  }
  return { clusters: selected.size, nodes };
}

/** 单个环境条目上显示的 已选节点数/总节点数。 */
export function envNodeSelectedCount(env: EnvRecord, selected: boolean, execTarget: BatchExecTarget): number {
  const total = envTotalNodes(env);
  if (!selected) return 0;
  return execTarget === 'all_nodes' ? total : 1;
}

export function buildEnvTooltip(env: EnvRecord, execTarget: BatchExecTarget): string {
  const clusterIp = envIp(env);
  let tooltip = `主控: ${clusterIp}`;
  if (execTarget === 'mysql_master') {
    tooltip += '\n执行: mysql-master';
  } else if (execTarget === 'all_nodes') {
    const nodes = Array.isArray(env.nodes) ? (env.nodes as { manage_ip?: unknown }[]) : [];
    const otherNodes = nodes
      .map((node) => (typeof node.manage_ip === 'string' ? node.manage_ip : ''))
      .filter((ip) => ip && ip !== clusterIp);
    if (otherNodes.length > 0) tooltip += `\n节点: ${otherNodes.join(', ')}`;
  }
  return tooltip;
}

export function normalizeArch(arch: unknown): 'ARM' | 'C86' | '' {
  const value = String(arch || '').toUpperCase();
  if (value.includes('ARM') || value.includes('AARCH')) return 'ARM';
  if (value.includes('C86') || value.includes('X86') || value.includes('AMD') || value.includes('INTEL')) return 'C86';
  return '';
}

export function mysqlEnvItems(envs: readonly EnvRecord[]): { env: EnvRecord; ip: string; arch: 'ARM' | 'C86' }[] {
  return envs
    .map((env) => ({ env, ip: envIp(env), arch: normalizeArch(env.arch) }))
    .filter((item): item is { env: EnvRecord; ip: string; arch: 'ARM' | 'C86' } => Boolean(item.ip) && Boolean(item.arch));
}

export function scpCommand(branch: string): string {
  return `auto_upgrade.py -auto 1 -branch ${branch} -reboot 1`;
}

export function nonScpIps(envs: readonly EnvRecord[]): string[] {
  return envs.filter((env) => envProductLower(env) !== 'scp').map((env) => envIp(env));
}

export function nonHciScpIps(envs: readonly EnvRecord[]): string[] {
  return envs.filter((env) => !['hci', 'scp'].includes(envProductLower(env))).map((env) => envIp(env));
}

export interface BatchResultRow {
  key: string;
  envIp: string;
  nodeIp: string;
  displayIp: string;
  status: string;
  durationText: string;
  statusText: string;
  statusColor: string;
  outputText: string;
  outputColor: string;
}

/** 结果行 key：与旧 DOM id `bo-item-<key>` 一致（点号换横线）。 */
export function executeRowKey(envIpValue: string, nodeIp?: string): string {
  const raw = nodeIp ? `${envIpValue}-${nodeIp}` : envIpValue;
  return raw.replace(/\./g, '-');
}

export function executeStatusView(status: string): { statusText: string; statusColor: string } {
  if (status === 'success') return { statusText: '✓', statusColor: 'var(--g)' };
  if (status === 'timeout') return { statusText: '⏰超时', statusColor: 'var(--y)' };
  return { statusText: '✗', statusColor: 'var(--r)' };
}

export function buildExecuteResultRow(result: BatchOpEnvResult): BatchResultRow {
  const nodeIp = typeof result.node_ip === 'string' ? result.node_ip : '';
  const envIpValue = typeof result.env_ip === 'string' ? result.env_ip : '';
  const status = typeof result.status === 'string' ? result.status : '';
  const view = executeStatusView(status);
  const success = status === 'success';
  return {
    key: executeRowKey(envIpValue, nodeIp),
    envIp: envIpValue,
    nodeIp,
    displayIp: nodeIp || envIpValue,
    status,
    durationText: result.duration_seconds ? `${result.duration_seconds}秒` : '',
    statusText: view.statusText,
    statusColor: view.statusColor,
    outputText: success ? (result.output || '(无输出)') : (result.error || ''),
    outputColor: success ? 'var(--g)' : 'var(--r)',
  };
}

export function buildPendingUploadRow(envIpValue: string): BatchResultRow {
  return {
    key: envIpValue.replace(/\./g, '-'),
    envIp: envIpValue,
    nodeIp: '',
    displayIp: envIpValue,
    status: 'pending',
    durationText: '',
    statusText: '⏳ 上传',
    statusColor: 'var(--y)',
    outputText: '',
    outputColor: 'var(--t2)',
  };
}

export function buildUploadResultRow(result: BatchOpUploadResult, runAfter: boolean): BatchResultRow {
  const envIpValue = typeof result.env_ip === 'string' ? result.env_ip : '';
  const status = typeof result.status === 'string' ? result.status : '';
  const success = status === 'success';
  const execResult = result.exec_result ?? null;
  let statusText: string;
  if (success) {
    if (runAfter && execResult) {
      statusText = execResult.status === 'success' ? '✓ 已执行' : '✓ 已上传';
    } else {
      statusText = '✓';
    }
  } else {
    statusText = '✗ 失败';
  }
  let outputText: string;
  let outputColor: string;
  if (success && runAfter && execResult) {
    const execSuccess = execResult.status === 'success';
    outputText = execSuccess ? (execResult.output || '执行成功') : (execResult.error || '执行失败');
    outputColor = execSuccess ? 'var(--g)' : 'var(--y)';
  } else if (success) {
    outputText = '上传成功';
    outputColor = 'var(--g)';
  } else {
    outputText = result.upload_error || '';
    outputColor = 'var(--r)';
  }
  return {
    key: envIpValue.replace(/\./g, '-'),
    envIp: envIpValue,
    nodeIp: '',
    displayIp: envIpValue,
    status,
    durationText: result.duration_seconds ? `${result.duration_seconds}秒` : '',
    statusText,
    statusColor: success ? 'var(--g)' : 'var(--r)',
    outputText,
    outputColor,
  };
}

export function isFailedResult(row: BatchResultRow): boolean {
  return row.status === 'failed' || row.status === 'timeout';
}

/** 结果勾选应用后，按去重 env_ip 得到目标环境列表。 */
export function selectedEnvIps(rows: readonly BatchResultRow[], selectedKeys: readonly string[]): string[] {
  const keys = new Set(selectedKeys);
  const ips = new Set<string>();
  for (const row of rows) {
    if (keys.has(row.key) && row.envIp) ips.add(row.envIp);
  }
  return [...ips];
}

export interface VmKeywordGroup {
  keyword: string;
  total: number;
  states: Record<string, number>;
}

export function groupVmsByKeyword(
  vms: readonly VmCleanVm[],
  keywords: readonly string[],
  exact: boolean,
): VmKeywordGroup[] {
  const groups: VmKeywordGroup[] = keywords.map((keyword) => ({ keyword, total: 0, states: {} }));
  for (const vm of vms) {
    const name = typeof vm.name === 'string' ? vm.name : '';
    for (let i = 0; i < keywords.length; i += 1) {
      const keyword = keywords[i];
      if (exact ? name === keyword : name.includes(keyword)) {
        groups[i].total += 1;
        const status = typeof vm.status === 'string' && vm.status ? vm.status : 'unknown';
        groups[i].states[status] = (groups[i].states[status] || 0) + 1;
      }
    }
  }
  return groups;
}

export function formatVmStates(states: Readonly<Record<string, number>>): string {
  const parts = Object.entries(states).map(([status, count]) => `${VM_CLEAN_STATUS_LABEL[status] || status} ${count} 台`);
  return parts.length ? parts.join('、') : '0 台';
}

export function renderVmCleanResult(data: VmCleanResponse, keywords: readonly string[], exact: boolean): string {
  let text = `模式: ${data.mode === 'execute' ? '执行' : '预览'}　`
    + `环境数: ${data.total}　命中: ${data.matched_count}`
    + (data.mode === 'execute' ? `　已删除: ${data.deleted_count}` : '')
    + (data.failed_count ? `　失败环境: ${data.failed_count}` : '')
    + '\n';
  for (const result of data.results || []) {
    text += `\n【${result.env_ip}】${result.status}　命中 ${result.matched_count ?? 0} 台`;
    if (result.total !== undefined) text += `　（环境共 ${result.total} 台）`;
    if (result.deleted_count) text += `　删除 ${result.deleted_count} 台`;
    if (result.purged_count) text += `　回收站清除 ${result.purged_count} 台`;
    if (result.power_off_skipped) text += `　关机超时跳过删除 ${result.power_off_skipped} 台`;
    if (result.purge_skipped) text += `　未进回收站跳过 ${result.purge_skipped} 台`;
    if (result.error) text += `　错误: ${result.error}`;
    if (result.purge_error) text += `　清除失败: ${result.purge_error}`;
    text += '\n';
    const groups = groupVmsByKeyword(result.vms || [], keywords, exact);
    for (const group of groups) {
      text += `  【${group.keyword}】${group.total} 台`
        + (group.total > 0 ? `　（${formatVmStates(group.states)}）` : '')
        + '\n';
    }
  }
  return text;
}
