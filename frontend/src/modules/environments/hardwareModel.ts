/**
 * 硬件配件 tab 与机房位置 tab 共用的纯函数：数据归一化、分组聚合、详情视图。
 * 全部无副作用，便于单测；展示文案与旧 environments.js 保持一致。
 */
import {
  cleanNicText,
  formatDiskCapacityCompact,
  formatNicSpeed,
  linkStatusLabel,
  nicModelLabel,
  nicSpeedGroup,
  parseCapacityGb,
  type NicSpeedGroup,
} from './environmentsModel';
import type { EnvRecord, HardwareSummaryRow } from '../../api/environments';

export type HwRecord = Record<string, unknown>;

function isRecord(value: unknown): value is HwRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 安全转文本并去首尾空白。 */
export function hwText(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/** 安全取对象。 */
export function hwRecord(value: unknown): HwRecord {
  return isRecord(value) ? value : {};
}

/** 兼容数组 / 单对象 / 空值，统一成对象数组。 */
export function hwList(value: unknown): HwRecord[] {
  if (Array.isArray(value)) return value.filter(isRecord);
  if (isRecord(value)) return [value];
  return [];
}

function hwInt(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.trunc(value) : 0;
  const parsed = Number.parseInt(hwText(value), 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

function pickList(row: HwRecord, keys: string[]): HwRecord[] {
  for (const key of keys) {
    const value = row[key];
    if (Array.isArray(value)) {
      const list = value.filter(isRecord);
      if (list.length > 0) return list;
    } else if (isRecord(value)) {
      return [value];
    }
  }
  return [];
}

/* ------------------------------ 硬件汇总表 ------------------------------ */

export interface HardwareRow {
  cluster_ip: string;
  env_name: string;
  env_purpose: string;
  manage_ip: string;
  esn: string;
  model: string;
  isHealthy: boolean | null;
  nics: HwRecord[];
  cpus: HwRecord[];
  mems: HwRecord[];
  hbas: HwRecord[];
  disks: HwRecord[];
}

export interface HardwareEnvGroup {
  key: string;
  cluster_ip: string;
  env_name: string;
  env_purpose: string;
  rows: HardwareRow[];
}

function hwHealthy(value: unknown): boolean | null {
  if (value === true) return true;
  if (value === false) return false;
  return null;
}

function nodeParts(node: HwRecord) {
  return {
    manage_ip: hwText(node.manage_ip) || hwText(node.ip) || hwText(node.node_ip),
    esn: hwText(node.esn),
    model: hwText(node.model),
    nics: pickList(node, ['nics', 'nic']),
    cpus: pickList(node, ['cpus', 'cpu']),
    mems: pickList(node, ['mems', 'memories', 'memory']),
    hbas: pickList(node, ['hbas', 'hba']),
    disks: pickList(node, ['disks', 'disk']),
  };
}

/**
 * 把 imported-summary 的返回行归一化为节点行：
 * - 兼容扁平节点行（旧接口形态）与 { env..., nodes: [...] } 包装形态；
 * - 环境名/用途缺失时用 /api/envs 的环境记录补齐。
 */
export function normalizeHardwareRows(rows: HardwareSummaryRow[], envs: EnvRecord[]): HardwareRow[] {
  const envByIp = new Map<string, EnvRecord>();
  for (const env of envs) {
    const ip = hwText(env.cluster_ip);
    if (ip && !envByIp.has(ip)) envByIp.set(ip, env);
  }
  const out: HardwareRow[] = [];
  for (const row of rows) {
    const clusterIp = hwText(row.cluster_ip);
    const env = envByIp.get(clusterIp);
    const envName = hwText(row.env_name) || hwText(env?.env_name);
    const envPurpose = hwText(row.env_purpose) || hwText(env?.purpose);
    const nodes = Array.isArray(row.nodes) ? row.nodes.filter(isRecord) : [];
    if (nodes.length > 0) {
      for (const node of nodes) {
        const parts = nodeParts(node);
        out.push({
          cluster_ip: hwText(node.cluster_ip) || clusterIp,
          env_name: hwText(node.env_name) || envName,
          env_purpose: hwText(node.env_purpose) || envPurpose,
          ...parts,
          isHealthy: hwHealthy(node.is_healthy ?? row.is_healthy),
        });
      }
      continue;
    }
    const parts = nodeParts(row);
    out.push({
      cluster_ip: clusterIp,
      env_name: envName,
      env_purpose: envPurpose,
      ...parts,
      isHealthy: hwHealthy(row.is_healthy),
    });
  }
  return out;
}

/** 旧 matchesHwFilter：环境名 / 用途 / IP 关键字匹配。 */
export function hwMatchesFilter(row: HardwareRow, filter: string): boolean {
  const kw = filter.trim().toLowerCase();
  if (!kw) return true;
  return [row.env_name, row.env_purpose, row.cluster_ip].some((value) => value.toLowerCase().includes(kw));
}

/** 按 cluster_ip 分组（保留首次出现顺序），组内保留节点行顺序。 */
export function groupHardwareRows(rows: HardwareRow[]): HardwareEnvGroup[] {
  const map = new Map<string, HardwareEnvGroup>();
  for (const row of rows) {
    const key = row.cluster_ip || '_';
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        cluster_ip: row.cluster_ip,
        env_name: row.env_name,
        env_purpose: row.env_purpose,
        rows: [],
      };
      map.set(key, group);
    }
    group.rows.push(row);
  }
  return [...map.values()];
}

export function hwNodeIp(row: HardwareRow): string {
  return row.manage_ip || row.esn || '-';
}

export function hwNodeStatus(row: HardwareRow): { label: string; className: string } {
  if (row.isHealthy === false) return { label: '异常', className: 'down' };
  if (row.isHealthy === true) return { label: '正常', className: 'up' };
  return { label: '-', className: '' };
}

/* ------------------------------ 聚合汇总 ------------------------------ */

export interface HwModelCount {
  model: string;
  count: number;
}

function countModels(
  items: HwRecord[],
  labelOf: (item: HwRecord) => string = (item) => hwText(item.model) || '-',
): HwModelCount[] {
  const map = new Map<string, HwModelCount>();
  for (const item of items) {
    const model = labelOf(item);
    const entry = map.get(model);
    if (entry) entry.count += 1;
    else map.set(model, { model, count: 1 });
  }
  return [...map.values()];
}

export interface HwNicGroupSummary {
  key: NicSpeedGroup;
  label: string;
  className: string;
  count: number;
  models: HwModelCount[];
}

const NIC_GROUP_ORDER: NicSpeedGroup[] = ['25g', '10g', '1g', 'other'];
const NIC_GROUP_DISPLAY: Record<NicSpeedGroup, { label: string; className: string }> = {
  '25g': { label: '25G', className: 'speed-25g' },
  '10g': { label: '10G', className: 'speed-10g' },
  '1g': { label: '1G', className: 'speed-1g' },
  other: { label: '其他', className: 'speed-other' },
};

export function hwNicSummary(nics: HwRecord[]): HwNicGroupSummary[] {
  const buckets: Record<NicSpeedGroup, HwRecord[]> = { '25g': [], '10g': [], '1g': [], other: [] };
  for (const nic of nics) buckets[nicSpeedGroup(nic)].push(nic);
  return NIC_GROUP_ORDER.map((key) => ({
    key,
    label: NIC_GROUP_DISPLAY[key].label,
    className: NIC_GROUP_DISPLAY[key].className,
    count: buckets[key].length,
    models: countModels(buckets[key], (nic) => nicModelLabel(nic)),
  })).filter((group) => group.count > 0);
}

export interface HwCpuLine {
  model: string;
  count: number;
  cores: number;
}

export interface HwCpuSummary {
  lines: HwCpuLine[];
  totalCpus: number;
  totalCores: number;
}

export function hwCpuSummary(cpus: HwRecord[]): HwCpuSummary {
  const map = new Map<string, HwCpuLine>();
  let totalCores = 0;
  for (const cpu of cpus) {
    const model = hwText(cpu.model) || '-';
    const cores = hwInt(cpu.core_count);
    totalCores += cores;
    const entry = map.get(model);
    if (entry) {
      entry.count += 1;
      entry.cores += cores;
    } else {
      map.set(model, { model, count: 1, cores });
    }
  }
  return { lines: [...map.values()], totalCpus: cpus.length, totalCores };
}

export interface HwMemoryLine {
  model: string;
  count: number;
}

export interface HwMemorySummary {
  lines: HwMemoryLine[];
  totalGb: number;
}

export function hwMemorySummary(mems: HwRecord[]): HwMemorySummary {
  const map = new Map<string, HwMemoryLine>();
  let totalGb = 0;
  for (const mem of mems) {
    const model = hwText(mem.model) || '-';
    totalGb += parseCapacityGb(mem.capacity);
    const entry = map.get(model);
    if (entry) entry.count += 1;
    else map.set(model, { model, count: 1 });
  }
  return { lines: [...map.values()], totalGb };
}

export interface HwModelSummary {
  lines: HwModelCount[];
  total: number;
}

export function hwHbaSummary(hbas: HwRecord[]): HwModelSummary {
  return { lines: countModels(hbas), total: hbas.length };
}

export interface HwDiskGroup {
  type: string;
  model: string;
  count: number;
  capacityGb: number;
  capDisplay: string;
}

export function hwDiskSummary(disks: HwRecord[]): HwDiskGroup[] {
  const map = new Map<string, HwDiskGroup>();
  for (const disk of disks) {
    const type = hwText(disk.type) || 'OTHER';
    const model = hwText(disk.model) || '-';
    const key = `${type}|${model}`;
    const capacityGb = parseCapacityGb(disk.capacity);
    const entry = map.get(key);
    if (entry) {
      entry.count += 1;
      entry.capacityGb += capacityGb;
      entry.capDisplay = formatDiskCapacityCompact(entry.capacityGb);
    } else {
      map.set(key, {
        type,
        model,
        count: 1,
        capacityGb,
        capDisplay: formatDiskCapacityCompact(capacityGb),
      });
    }
  }
  return [...map.values()];
}

/* ------------------------------ 服务器详情 ------------------------------ */

export interface ServerDetailNic {
  name: string;
  nameTitle: string;
  meta: string;
}

export interface ServerDetailNicGroup {
  key: string;
  label: string;
  className: string;
  count: number;
  items: ServerDetailNic[];
}

export interface ServerDetailView {
  ip: string;
  model: string;
  location: string;
  envName: string;
  envClusterIp: string;
  envPurpose: string;
  cpuSummary: string;
  memSummary: string;
  diskSummary: string;
  nicTotal: number;
  hbaTotal: number;
  nicGroups: ServerDetailNicGroup[];
  hbaItems: ServerDetailNic[];
}

function buildNicItem(nic: HwRecord): ServerDetailNic {
  return {
    name: nicModelLabel(nic),
    nameTitle: cleanNicText(nic.dev_name),
    meta: `${formatNicSpeed(cleanNicText(String(nic.max_speed ?? '')))} · ${cleanNicText(nic.vendor) || '-'} · ${linkStatusLabel(nic.link_status)}`,
  };
}

/** 旧 renderHardwareDetailPanel：data 结构为 { server, node, nics, hbas, cpus, mems, disks }。 */
export function buildServerDetail(data: HwRecord): ServerDetailView {
  const server = hwRecord(data.server);
  const node = hwRecord(data.node);
  const nics = pickList(data, ['nics', 'nic']);
  const hbas = pickList(data, ['hbas', 'hba']);
  const cpus = pickList(data, ['cpus', 'cpu']);
  const mems = pickList(data, ['mems', 'memories', 'memory']);
  const disks = pickList(data, ['disks', 'disk']);

  const floor = hwText(server.floor) || '-';
  const column = hwText(server.rack_column) || '-';
  const rackNumber = hwText(server.rack_number) || '0';
  const location = `${floor}F-${column}${rackNumber.padStart(2, '0')}`;

  // 品牌为空时型号文本节点就是 model 本身（e2e 断言精确文本）。
  const model = [hwText(server.brand), hwText(server.model)].filter(Boolean).join(' ');

  const cpuCount = cpus.length;
  const cpuCores = cpus.reduce((sum, cpu) => sum + hwInt(cpu.core_count), 0);
  const cpuSummary = cpuCount > 0
    ? `${cpuCount}× ${hwText(cpus[0].model) || 'CPU'} · ${cpuCores} 核`
    : '—';

  const memTotal = mems.reduce((sum, mem) => sum + parseCapacityGb(mem.capacity), 0);
  const memSummary = mems.length > 0 ? `${memTotal.toFixed(0)} GB · ${mems.length} 条` : '—';

  const diskTotal = disks.reduce((sum, disk) => sum + parseCapacityGb(disk.capacity), 0);
  const diskSummary = disks.length > 0 ? `${diskTotal.toFixed(0)} GB · ${disks.length} 块` : '—';

  const nicBySpeed: Record<NicSpeedGroup, HwRecord[]> = { '25g': [], '10g': [], '1g': [], other: [] };
  for (const nic of nics) nicBySpeed[nicSpeedGroup(nic)].push(nic);
  const nicGroups: ServerDetailNicGroup[] = ([
    { key: '25g', label: '25G 网卡', className: 'speed-25g', source: nicBySpeed['25g'] },
    { key: '10g', label: '10G 网卡', className: 'speed-10g', source: nicBySpeed['10g'] },
    { key: '1g', label: '千兆网卡', className: 'speed-1g', source: nicBySpeed['1g'] },
    { key: 'other', label: '其他网卡', className: 'speed-other', source: nicBySpeed.other },
  ]).map((group) => {
    const items = group.source.map(buildNicItem);
    return { key: group.key, label: group.label, className: group.className, count: items.length, items };
  }).filter((group) => group.count > 0);

  const hbaItems: ServerDetailNic[] = hbas.map((hba) => ({
    name: hwText(hba.model) || 'HBA',
    nameTitle: '',
    meta: `${hwText(hba.vendor) || '-'} · ${hwText(hba.controller_chip_model) || '-'} · ${linkStatusLabel(hba.link_status)}`,
  }));

  return {
    ip: hwText(server.manage_ip) || hwText(server.esn) || '-',
    model,
    location,
    envName: hwText(node.env_name),
    envClusterIp: hwText(node.cluster_ip),
    envPurpose: hwText(node.env_purpose),
    cpuSummary,
    memSummary,
    diskSummary,
    nicTotal: nics.length,
    hbaTotal: hbas.length,
    nicGroups,
    hbaItems,
  };
}

/* ------------------------------ 存储详情 ------------------------------ */

export interface StorageDetailView {
  assetCode: string;
  status: string;
  statusColor: string;
  storageType: string;
  manageIp: string;
  location: string;
  assetOwner: string;
  resourceGroup: string;
  remark: string;
}

export function storageStatusColor(status: string): string {
  if (status === 'ONLINE') return 'var(--g)';
  if (status === 'OFFLINE') return 'var(--t2)';
  return 'var(--y)';
}

export function buildStorageDetail(raw: HwRecord): StorageDetailView {
  const status = hwText(raw.status);
  return {
    assetCode: hwText(raw.asset_code),
    status: status || '-',
    statusColor: storageStatusColor(status),
    storageType: hwText(raw.storage_type) || '-',
    manageIp: hwText(raw.manage_ip) || '-',
    location: `${hwText(raw.floor) || '-'}F-${hwText(raw.rack_column) || '-'}列-${hwText(raw.rack_number) || '-'}`,
    assetOwner: hwText(raw.asset_owner),
    resourceGroup: hwText(raw.resource_group),
    remark: hwText(raw.remark),
  };
}

/** 旧 envRoomDetailCache：按 serverId 缓存 /api/hardware/server/:id 的 data，页面生命周期内有效。 */
export const serverDetailCache = new Map<string, HwRecord>();

/* ------------------------------ 机房位置 ------------------------------ */

export interface RackDevice {
  key: string;
  type: 'server' | 'storage';
  id: number;
  raw: HwRecord;
}

export interface RackUnit {
  rack: number;
  devices: RackDevice[];
}

export interface RackColumn {
  col: string;
  units: RackUnit[];
}

function deviceId(raw: HwRecord, keys: string[]): number {
  for (const key of keys) {
    const id = Number(raw[key]);
    if (Number.isFinite(id)) return id;
  }
  return 0;
}

/** 旧 renderRackGrid：按 列 → 机架号 分组，列名升序、机架号数值升序、设备按 manage_ip 排序。 */
export function buildRackColumns(servers: HwRecord[], storages: HwRecord[]): RackColumn[] {
  const colMap = new Map<string, Map<number, RackDevice[]>>();
  const add = (raw: HwRecord, type: RackDevice['type']) => {
    const col = hwText(raw.rack_column) || '?';
    const rack = Number(raw.rack_number) || 0;
    const id = deviceId(raw, type === 'server' ? ['server_id', 'id'] : ['id']);
    const device: RackDevice = { key: `${type}:${id}`, type, id, raw };
    let units = colMap.get(col);
    if (!units) {
      units = new Map<number, RackDevice[]>();
      colMap.set(col, units);
    }
    const devices = units.get(rack);
    if (devices) devices.push(device);
    else units.set(rack, [device]);
  };
  for (const server of servers) add(server, 'server');
  for (const storage of storages) add(storage, 'storage');
  return [...colMap.keys()].sort().map((col) => {
    const units = [...(colMap.get(col) as Map<number, RackDevice[]>).entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([rack, devices]) => ({
        rack,
        devices: [...devices].sort((left, right) => hwText(left.raw.manage_ip).localeCompare(hwText(right.raw.manage_ip))),
      }));
    return { col, units };
  });
}

/** 旧 matchesRoomFilter：env_name / env_purpose 包含关键字。 */
export function roomMatchesFilter(raw: HwRecord, filter: string): boolean {
  const kw = filter.trim().toLowerCase();
  if (!kw) return false;
  return hwText(raw.env_name).toLowerCase().includes(kw)
    || hwText(raw.env_purpose).toLowerCase().includes(kw);
}

export function serverHealth(raw: HwRecord): 'up' | 'down' | 'no-node' {
  if (!raw.node_id) return 'no-node';
  return raw.is_healthy === false ? 'down' : 'up';
}

export function serverDotLabel(raw: HwRecord): string {
  const health = serverHealth(raw);
  if (health === 'up') return '正常';
  if (health === 'down') return '异常';
  return '未关联节点';
}

export function serverDeviceIp(raw: HwRecord): string {
  return hwText(raw.manage_ip) || hwText(raw.esn) || '-';
}

export function storageHealth(raw: HwRecord): 'up' | 'down' {
  return raw.status !== 'OFFLINE' && raw.status !== 'RETIRED' ? 'up' : 'down';
}

export function storageDotLabel(raw: HwRecord): string {
  return storageHealth(raw) === 'up' ? '正常' : '异常';
}

export function storageDeviceIp(raw: HwRecord): string {
  return hwText(raw.manage_ip) || hwText(raw.asset_code) || '-';
}
