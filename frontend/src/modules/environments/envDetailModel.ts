/**
 * 环境详情弹窗与节点硬件详情的纯数据口径（原 Web_UI/pages/detail-actions.js）。
 * 字段顺序、SCP 节点表格列、状态文案/样式、硬件类型与字段标签均与旧弹窗保持一致。
 */
import type { EnvRecord, HardwareEnvDetail, HardwareNodeDetail } from '../../api/environments';
import { nicModelLabel } from './environmentsModel';

export interface DetailField {
  label: string;
  value: string;
}

export function getEnvByIp(envs: EnvRecord[], envIp: string): EnvRecord | undefined {
  return envs.find((env) => env.cluster_ip === envIp || env.env_key === envIp);
}

export const CLUSTER_FIELDS: readonly (readonly [string, string])[] = [
  ['cluster_ip', '集群IP'],
  ['user_info', '使用者'],
  ['group_info', '分组'],
  ['node_count', '节点数量'],
  ['cluster_status', '集群状态'],
  ['purpose', '用途'],
  ['remark', '备注'],
  ['env_type', '环境类型'],
  ['component_type', '组件类型'],
  ['solutions', '解决方案'],
  ['solutions_version', '解决方案版本'],
  ['create_time', '创建时间'],
  ['update_time', '更新时间'],
];

const STATUS_MAP: Record<string, { text: string; cls: string }> = {
  online: { text: '在线', cls: 'success' },
  offline: { text: '离线', cls: 'error' },
  idle: { text: '空闲', cls: 'idle' },
  in_use: { text: '使用中', cls: 'success' },
  normal: { text: '正常', cls: 'success' },
  lost: { text: '失联', cls: 'error' },
  abnormal: { text: '异常', cls: 'pending' },
  warning: { text: '告警', cls: 'pending' },
  retired: { text: '退役', cls: 'idle' },
  unknown: { text: '未知', cls: 'idle' },
};

export interface EnvDetailNodeRow {
  index: number;
  manageIp: string;
  esn: string;
  statusText: string;
  statusClass: string;
  versionText: string;
  locationText: string;
}

export interface EnvDetailView {
  isScp: boolean;
  clusterFields: DetailField[];
  logServerIp: string;
  nodes: EnvDetailNodeRow[];
}

function orDash(value: unknown): string {
  return value === undefined || value === null || value === '' ? '-' : String(value);
}

/** 根据 /api/hardware/env 返回与环境缓存构造弹窗视图数据（SCP 节点表 5 列，其余 7 列）。 */
export function buildEnvDetailView(
  detail: HardwareEnvDetail,
  env: EnvRecord | undefined,
): EnvDetailView {
  const cluster = detail.cluster ?? {};
  const nodes = Array.isArray(detail.nodes) ? detail.nodes : [];
  const product = String(cluster.product ?? 'hci').toLowerCase();
  const isScp = product.includes('scp');
  const clusterFields = CLUSTER_FIELDS.map(([key, label]) => {
    const value = cluster[key];
    return { label, value: value === undefined || value === null ? '-' : String(value) };
  });
  const logServerIp = env && env.log_server_ip ? String(env.log_server_ip) : '';
  const rows: EnvDetailNodeRow[] = nodes.map((node, idx) => {
    const rawStatus = node.status ? String(node.status) : '';
    const status = isScp
      ? { text: rawStatus || '-', cls: '' }
      : (rawStatus ? STATUS_MAP[rawStatus] : undefined) ?? { text: rawStatus || '未知', cls: 'idle' };
    return {
      index: idx + 1,
      manageIp: orDash(node.manage_ip),
      esn: orDash(node.esn),
      statusText: status.text,
      statusClass: status.cls,
      versionText: orDash(node.product_version),
      locationText: orDash(node.location),
    };
  });
  return { isScp, clusterFields, logServerIp, nodes: rows };
}

export const HW_TYPES: readonly (readonly [string, string])[] = [
  ['cpu', 'CPU'],
  ['memory', '内存'],
  ['disk', '磁盘'],
  ['nic', '网卡'],
  ['gpu', 'GPU'],
  ['ex_storage', '外接存储'],
  ['hba', 'HBA卡'],
  ['power', '电源'],
  ['raid', 'RAID卡'],
];

export const HW_FIELDS: readonly (readonly [string, string])[] = [
  ['slot', '插槽'],
  ['model', '型号'],
  ['vendor', '厂商'],
  ['core_count', '核数'],
  ['thread_count', '线程数'],
  ['max_speed', '最大频率'],
  ['microcode', '微代码'],
  ['arch', '架构'],
  ['cpu_clock_speed', '时钟频率'],
  ['l2_cache', 'L2缓存'],
  ['comp_status', '状态'],
  ['collected_at', '采集时间'],
  ['size', '大小'],
  ['type', '类型'],
  ['speed', '速度'],
  ['capacity', '容量'],
  ['interface_type', '接口类型'],
  ['part_number', '零件号'],
  ['serial_number', '序列号'],
  ['firmware_version', '固件版本'],
  ['mac_address', 'MAC地址'],
  ['ip_address', 'IP地址'],
  ['port_count', '端口数'],
];

export interface HardwareGroup {
  type: string;
  label: string;
  items: { title: string; fields: DetailField[] }[];
}

/** 把 /api/hardware/node 返回按固定硬件类型顺序分组，仅保留非 null/undefined 字段。 */
export function buildHardwareGroups(detail: HardwareNodeDetail): HardwareGroup[] {
  const groups: HardwareGroup[] = [];
  for (const [hwType, label] of HW_TYPES) {
    const items = detail[hwType];
    if (!Array.isArray(items) || items.length === 0) continue;
    const rows = items.map((item, idx) => {
      const record =
        item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      const fields: DetailField[] = [];
      for (const [field, fieldLabel] of HW_FIELDS) {
        const value = record[field];
        if (value === undefined || value === null) continue;
        const display =
          hwType === 'nic' && field === 'model' ? nicModelLabel(record) : String(value);
        fields.push({ label: fieldLabel, value: display });
      }
      return { title: `${label} ${idx + 1}`, fields };
    });
    groups.push({ type: hwType, label, items: rows });
  }
  return groups;
}
