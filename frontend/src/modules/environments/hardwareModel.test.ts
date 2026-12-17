import { describe, expect, it } from 'vitest';
import {
  buildRackColumns,
  buildServerDetail,
  buildStorageDetail,
  groupHardwareRows,
  hwCpuSummary,
  hwDiskSummary,
  hwHbaSummary,
  hwMatchesFilter,
  hwMemorySummary,
  hwNicSummary,
  hwNodeIp,
  hwNodeStatus,
  normalizeHardwareRows,
  roomMatchesFilter,
  serverDeviceIp,
  serverDotLabel,
  serverHealth,
  storageDeviceIp,
  storageDotLabel,
  storageHealth,
  storageStatusColor,
  type HwRecord,
} from './hardwareModel';
import type { EnvRecord, HardwareSummaryRow } from '../../api/environments';

const ENVS: EnvRecord[] = [
  { cluster_ip: '10.0.0.1', env_name: '环境A', purpose: '稳定性' },
  { cluster_ip: '10.0.0.2', env_name: '环境B', purpose: '性能' },
];

describe('normalizeHardwareRows', () => {
  it('归一化扁平节点行并从 /api/envs 补齐环境名与用途', () => {
    const rows: HardwareSummaryRow[] = [
      {
        cluster_ip: '10.0.0.1',
        manage_ip: '10.0.0.11',
        model: 'M1',
        is_healthy: true,
        nics: [{ model: 'NIC1' }],
        cpus: [{ model: 'CPU1', core_count: 8 }],
        mems: [{ model: 'MEM1' }],
        hbas: [{ model: 'HBA1' }],
        disks: [{ model: 'D1' }],
      },
    ];
    const out = normalizeHardwareRows(rows, ENVS);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      cluster_ip: '10.0.0.1',
      env_name: '环境A',
      env_purpose: '稳定性',
      manage_ip: '10.0.0.11',
      model: 'M1',
      isHealthy: true,
    });
    expect(out[0].nics).toEqual([{ model: 'NIC1' }]);
    expect(out[0].cpus).toEqual([{ model: 'CPU1', core_count: 8 }]);
    expect(out[0].mems).toEqual([{ model: 'MEM1' }]);
    expect(out[0].hbas).toEqual([{ model: 'HBA1' }]);
    expect(out[0].disks).toEqual([{ model: 'D1' }]);
  });

  it('展开 { env..., nodes: [...] } 包装形态并兼容单数/对象字段', () => {
    const rows = [
      {
        cluster_ip: '10.0.0.2',
        env_name: '环境B',
        env_purpose: '性能',
        nodes: [
          {
            ip: '10.0.0.21',
            esn: 'ESN1',
            model: 'M2',
            is_healthy: false,
            nic: { model: 'NIC2' },
            cpu: { model: 'CPU2', core_count: '12' },
            memories: { model: 'MEM2' },
            hba: { model: 'HBA2' },
            disk: { model: 'D2' },
          },
          {
            node_ip: '10.0.0.22',
            is_healthy: true,
            nics: [],
            cpus: [{ model: 'CPU3', core_count: 4 }],
          },
        ],
      },
    ] as unknown as HardwareSummaryRow[];
    const out = normalizeHardwareRows(rows, ENVS);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({
      cluster_ip: '10.0.0.2',
      env_name: '环境B',
      env_purpose: '性能',
      manage_ip: '10.0.0.21',
      esn: 'ESN1',
      model: 'M2',
      isHealthy: false,
    });
    expect(out[0].nics).toEqual([{ model: 'NIC2' }]);
    expect(out[0].cpus).toEqual([{ model: 'CPU2', core_count: '12' }]);
    expect(out[0].mems).toEqual([{ model: 'MEM2' }]);
    expect(out[0].hbas).toEqual([{ model: 'HBA2' }]);
    expect(out[0].disks).toEqual([{ model: 'D2' }]);
    expect(out[1]).toMatchObject({ manage_ip: '10.0.0.22', isHealthy: true, nics: [] });
  });

  it('行内环境信息优先于 /api/envs，缺失环境记录时保持空串，未知健康状态为 null', () => {
    const rows: HardwareSummaryRow[] = [
      { cluster_ip: '10.9.9.9', env_name: '行内环境', env_purpose: '行内用途', manage_ip: '10.9.9.19' },
    ];
    const out = normalizeHardwareRows(rows, ENVS);
    expect(out[0].env_name).toBe('行内环境');
    expect(out[0].env_purpose).toBe('行内用途');
    expect(out[0].isHealthy).toBeNull();

    const out2 = normalizeHardwareRows([{ cluster_ip: '10.9.9.8' }], ENVS);
    expect(out2[0].env_name).toBe('');
    expect(out2[0].env_purpose).toBe('');
    expect(out2[0].nics).toEqual([]);
  });
});

describe('hwMatchesFilter / groupHardwareRows', () => {
  const rows = normalizeHardwareRows(
    [
      { cluster_ip: '10.0.0.1', manage_ip: '10.0.0.11', is_healthy: true },
      { cluster_ip: '10.0.0.1', manage_ip: '10.0.0.12', is_healthy: false },
      { cluster_ip: '10.0.0.2', manage_ip: '10.0.0.21', is_healthy: true },
    ],
    ENVS,
  );

  it('按环境名、用途、IP 匹配，空关键字全部通过', () => {
    expect(hwMatchesFilter(rows[0], '')).toBe(true);
    expect(hwMatchesFilter(rows[0], '  ')).toBe(true);
    expect(hwMatchesFilter(rows[0], '环境a')).toBe(true);
    expect(hwMatchesFilter(rows[0], '稳定性')).toBe(true);
    expect(hwMatchesFilter(rows[0], '10.0.0.1')).toBe(true);
    expect(hwMatchesFilter(rows[0], '10.0.0.2')).toBe(false);
    expect(hwMatchesFilter(rows[1], '10.0.0.21')).toBe(false);
  });

  it('按 cluster_ip 分组并保留出现顺序', () => {
    const groups = groupHardwareRows(rows);
    expect(groups.map((group) => group.key)).toEqual(['10.0.0.1', '10.0.0.2']);
    expect(groups[0].env_name).toBe('环境A');
    expect(groups[0].rows).toHaveLength(2);
    expect(groups[1].rows).toHaveLength(1);
  });

  it('cluster_ip 为空的行归入 _ 组', () => {
    const groups = groupHardwareRows(normalizeHardwareRows([{ manage_ip: '1.1.1.1' }], []));
    expect(groups.map((group) => group.key)).toEqual(['_']);
  });
});

describe('hwNodeIp / hwNodeStatus', () => {
  it('节点 IP 与状态文案', () => {
    const [row] = normalizeHardwareRows([{ cluster_ip: '10.0.0.1', esn: 'ESN-9' }], []);
    expect(hwNodeIp(row)).toBe('ESN-9');
    expect(hwNodeIp({ ...row, esn: '', manage_ip: '' })).toBe('-');
    expect(hwNodeStatus({ ...row, isHealthy: false })).toEqual({ label: '异常', className: 'down' });
    expect(hwNodeStatus({ ...row, isHealthy: true })).toEqual({ label: '正常', className: 'up' });
    expect(hwNodeStatus({ ...row, isHealthy: null })).toEqual({ label: '-', className: '' });
  });
});

describe('硬件聚合', () => {
  it('hwNicSummary 按 25g/10g/1g/other 分组并统计型号', () => {
    const nics: HwRecord[] = [
      { model: 'X710', max_speed: '25000' },
      { model: 'X710', max_speed: '25000' },
      { model: 'X520', max_speed: '10000' },
      { model: 'I350', max_speed: '1000' },
      { vendor: 'Broadcom', max_speed: '500' },
    ];
    const groups = hwNicSummary(nics);
    expect(groups.map((group) => group.key)).toEqual(['25g', '10g', '1g', 'other']);
    expect(groups[0]).toMatchObject({ label: '25G', className: 'speed-25g', count: 2 });
    expect(groups[0].models).toEqual([{ model: 'X710', count: 2 }]);
    expect(groups[1].models).toEqual([{ model: 'X520', count: 1 }]);
    expect(groups[2].models).toEqual([{ model: 'I350', count: 1 }]);
    expect(groups[3].models).toEqual([{ model: 'Broadcom（型号未识别）', count: 1 }]);
    expect(hwNicSummary([])).toEqual([]);
  });

  it('hwCpuSummary 汇总型号、颗数与核数', () => {
    const summary = hwCpuSummary([
      { model: 'Xeon Gold', core_count: 16 },
      { model: 'Xeon Gold', core_count: '8' },
      { model: 'Xeon Silver' },
    ]);
    expect(summary.totalCpus).toBe(3);
    expect(summary.totalCores).toBe(24);
    expect(summary.lines).toEqual([
      { model: 'Xeon Gold', count: 2, cores: 24 },
      { model: 'Xeon Silver', count: 1, cores: 0 },
    ]);
    expect(hwCpuSummary([])).toEqual({ lines: [], totalCpus: 0, totalCores: 0 });
  });

  it('hwMemorySummary 解析 GB/TB/MB 并汇总容量', () => {
    const summary = hwMemorySummary([
      { model: 'DDR4', capacity: '32GB' },
      { model: 'DDR4', capacity: '32GB' },
      { model: 'DDR5', capacity: '1TB' },
      { model: 'DDR3', capacity: '512MB' },
    ]);
    expect(summary.lines).toEqual([
      { model: 'DDR4', count: 2 },
      { model: 'DDR5', count: 1 },
      { model: 'DDR3', count: 1 },
    ]);
    expect(summary.totalGb).toBe(32 + 32 + 1024 + 0.5);
    expect(hwMemorySummary([])).toEqual({ lines: [], totalGb: 0 });
  });

  it('hwHbaSummary 统计型号与总数', () => {
    const summary = hwHbaSummary([{ model: 'HBA-1' }, { model: 'HBA-1' }, {}]);
    expect(summary.total).toBe(3);
    expect(summary.lines).toEqual([
      { model: 'HBA-1', count: 2 },
      { model: '-', count: 1 },
    ]);
  });

  it('hwDiskSummary 按类型+型号聚合容量并生成紧凑容量文案', () => {
    const summary = hwDiskSummary([
      { type: 'SSD', model: 'D1', capacity: '480GB' },
      { type: 'SSD', model: 'D1', capacity: '480GB' },
      { type: 'NVMe', model: 'N1', capacity: '1TB' },
      { model: 'X', capacity: '100GB' },
    ]);
    expect(summary).toEqual([
      { type: 'SSD', model: 'D1', count: 2, capacityGb: 960, capDisplay: '960GB' },
      { type: 'NVMe', model: 'N1', count: 1, capacityGb: 1024, capDisplay: '1TB' },
      { type: 'OTHER', model: 'X', count: 1, capacityGb: 100, capDisplay: '100GB' },
    ]);
    expect(hwDiskSummary([])).toEqual([]);
  });
});

describe('buildServerDetail', () => {
  const detail: HwRecord = {
    server: {
      manage_ip: '10.0.0.17',
      brand: 'Dell',
      model: 'R740',
      floor: 3,
      rack_column: 'A',
      rack_number: 1,
    },
    node: { env_name: '稳定环境', cluster_ip: '10.0.0.1', env_purpose: '稳定性测试' },
    nics: [
      { dev_name: 'eth0', model: 'X710', vendor: 'Intel', max_speed: '25000', link_status: 'yes' },
      { dev_name: 'eth1', model: 'X520', vendor: 'Intel', max_speed: '10000', link_status: 'no' },
      { model: 'I350', max_speed: '1000', link_status: 'up' },
      { vendor: 'Broadcom', max_speed: '100' },
    ],
    hbas: [{ model: 'HBA-1', vendor: 'QLogic', controller_chip_model: 'C1', link_status: 'no' }],
    cpus: [
      { model: 'Xeon Gold', core_count: 16 },
      { model: 'Xeon Gold', core_count: 16 },
    ],
    mems: [
      { model: 'DDR4', capacity: '32GB' },
      { model: 'DDR4', capacity: '32GB' },
    ],
    disks: [{ model: 'D1', capacity: '480GB' }],
  };

  it('还原头部、位置、环境标签、汇总与网卡/HBA 分组', () => {
    const view = buildServerDetail(detail);
    expect(view.ip).toBe('10.0.0.17');
    expect(view.model).toBe('Dell R740');
    expect(view.location).toBe('3F-A01');
    expect(view.envName).toBe('稳定环境');
    expect(view.envClusterIp).toBe('10.0.0.1');
    expect(view.envPurpose).toBe('稳定性测试');
    expect(view.cpuSummary).toBe('2× Xeon Gold · 32 核');
    expect(view.memSummary).toBe('64 GB · 2 条');
    expect(view.diskSummary).toBe('480 GB · 1 块');
    expect(view.nicTotal).toBe(4);
    expect(view.hbaTotal).toBe(1);
    expect(view.nicGroups.map((group) => group.label)).toEqual(['25G 网卡', '10G 网卡', '千兆网卡', '其他网卡']);
    expect(view.nicGroups[0].items).toEqual([
      { name: 'X710', nameTitle: 'eth0', meta: '25Gb/s · Intel · 已链接' },
    ]);
    expect(view.nicGroups[1].items[0].meta).toBe('10Gb/s · Intel · 未链接');
    expect(view.nicGroups[2].items[0].name).toBe('I350');
    expect(view.nicGroups[3].items[0].name).toBe('Broadcom（型号未识别）');
    expect(view.nicGroups[3].items[0].meta).toBe('100Mb/s · Broadcom · 未链接');
    expect(view.hbaItems).toEqual([
      { name: 'HBA-1', nameTitle: '', meta: 'QLogic · C1 · 未链接' },
    ]);
  });

  it('品牌为空时型号文本就是 model 本身', () => {
    const view = buildServerDetail({ server: { model: 'Fixture Server' } });
    expect(view.model).toBe('Fixture Server');
    expect(view.ip).toBe('-');
    expect(view.location).toBe('-F--00');
    expect(view.cpuSummary).toBe('—');
    expect(view.memSummary).toBe('—');
    expect(view.diskSummary).toBe('—');
    expect(view.nicGroups).toEqual([]);
    expect(view.hbaItems).toEqual([]);
    expect(buildServerDetail({}).model).toBe('');
  });
});

describe('buildStorageDetail / storageStatusColor', () => {
  it('状态颜色令牌映射', () => {
    expect(storageStatusColor('ONLINE')).toBe('var(--g)');
    expect(storageStatusColor('OFFLINE')).toBe('var(--t2)');
    expect(storageStatusColor('MAINTENANCE')).toBe('var(--y)');
    expect(storageStatusColor('')).toBe('var(--y)');
  });

  it('还原存储字段与位置', () => {
    const view = buildStorageDetail({
      asset_code: 'ST-17',
      status: 'ONLINE',
      storage_type: 'EDS',
      manage_ip: '10.0.0.171',
      floor: 3,
      rack_column: 'A',
      rack_number: 1,
      asset_owner: '张三',
      resource_group: '资源组A',
      remark: '备注X',
    });
    expect(view).toEqual({
      assetCode: 'ST-17',
      status: 'ONLINE',
      statusColor: 'var(--g)',
      storageType: 'EDS',
      manageIp: '10.0.0.171',
      location: '3F-A列-1',
      assetOwner: '张三',
      resourceGroup: '资源组A',
      remark: '备注X',
    });
  });

  it('缺省字段', () => {
    const view = buildStorageDetail({});
    expect(view).toEqual({
      assetCode: '',
      status: '-',
      statusColor: 'var(--y)',
      storageType: '-',
      manageIp: '-',
      location: '-F--列--',
      assetOwner: '',
      resourceGroup: '',
      remark: '',
    });
  });
});

describe('buildRackColumns', () => {
  it('按列名升序、机架号数值升序、设备按 manage_ip 排序', () => {
    const columns = buildRackColumns(
      [
        { server_id: 2, manage_ip: '10.0.0.20', rack_column: 'A', rack_number: 10 },
        { server_id: 1, manage_ip: '10.0.0.10', rack_column: 'A', rack_number: 2 },
        { id: 5, manage_ip: '10.0.0.5', rack_number: 3 },
        { server_id: 3, manage_ip: '10.0.0.30', rack_column: 'A', rack_number: 10 },
      ],
      [{ id: 171, manage_ip: '10.0.0.1', asset_code: 'ST-17', rack_column: 'A', rack_number: 10 }],
    );
    expect(columns.map((col) => col.col)).toEqual(['?', 'A']);
    const colA = columns[1];
    expect(colA.units.map((unit) => unit.rack)).toEqual([2, 10]);
    expect(colA.units[1].devices.map((device) => device.key)).toEqual([
      'storage:171',
      'server:2',
      'server:3',
    ]);
    expect(colA.units[1].devices[0].type).toBe('storage');
    const colQ = columns[0];
    expect(colQ.units[0].rack).toBe(3);
    expect(colQ.units[0].devices[0]).toMatchObject({ type: 'server', id: 5, key: 'server:5' });
    expect(buildRackColumns([], [])).toEqual([]);
  });
});

describe('roomMatchesFilter 与健康判定', () => {
  it('按 env_name / env_purpose 不区分大小写匹配，空关键字为 false', () => {
    const raw: HwRecord = { env_name: 'Stable-Env', env_purpose: '稳定性测试' };
    expect(roomMatchesFilter(raw, '')).toBe(false);
    expect(roomMatchesFilter(raw, '  ')).toBe(false);
    expect(roomMatchesFilter(raw, 'stable')).toBe(true);
    expect(roomMatchesFilter(raw, '稳定性')).toBe(true);
    expect(roomMatchesFilter(raw, '性能')).toBe(false);
    expect(roomMatchesFilter({}, '稳定性')).toBe(false);
  });

  it('服务器健康：无 node_id 为 no-node，is_healthy false 为 down，其余 up', () => {
    expect(serverHealth({ node_id: 1, is_healthy: true })).toBe('up');
    expect(serverHealth({ node_id: 1, is_healthy: false })).toBe('down');
    expect(serverHealth({ node_id: 1 })).toBe('up');
    expect(serverHealth({ is_healthy: false })).toBe('no-node');
    expect(serverHealth({})).toBe('no-node');
    expect(serverDotLabel({ node_id: 1, is_healthy: true })).toBe('正常');
    expect(serverDotLabel({ node_id: 1, is_healthy: false })).toBe('异常');
    expect(serverDotLabel({})).toBe('未关联节点');
  });

  it('存储健康：仅 OFFLINE / RETIRED 为 down', () => {
    expect(storageHealth({ status: 'ONLINE' })).toBe('up');
    expect(storageHealth({ status: 'MAINTENANCE' })).toBe('up');
    expect(storageHealth({ status: 'OFFLINE' })).toBe('down');
    expect(storageHealth({ status: 'RETIRED' })).toBe('down');
    expect(storageHealth({})).toBe('up');
    expect(storageDotLabel({ status: 'OFFLINE' })).toBe('异常');
    expect(storageDotLabel({ status: 'ONLINE' })).toBe('正常');
  });

  it('设备可访问名称：manage_ip || esn || asset_code', () => {
    expect(serverDeviceIp({ manage_ip: '1.1.1.1', esn: 'E' })).toBe('1.1.1.1');
    expect(serverDeviceIp({ esn: 'E' })).toBe('E');
    expect(serverDeviceIp({})).toBe('-');
    expect(storageDeviceIp({ manage_ip: '1.1.1.2', asset_code: 'A' })).toBe('1.1.1.2');
    expect(storageDeviceIp({ asset_code: 'A' })).toBe('A');
    expect(storageDeviceIp({})).toBe('-');
  });
});
