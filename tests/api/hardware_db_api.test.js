/**
 * hardware_db API 数据源映射测试
 * 校验新硬件信息平台数据结构 → 旧库字段契约（业务层零改动）的关键映射
 */
jest.mock('../../Service/export_service/hardware_api', () => ({
  loadDatasets: jest.fn(),
  fetchServerComponents: jest.fn(),
  fetchExternalStorages: jest.fn(),
  updateEnvironment: jest.fn(),
  resetCache: jest.fn()
}));

jest.mock('../../config', () => ({
  loadProductsConfig: () => ({
    hci: { ssh_user: 'root', ssh_port: 22, password_suffix: 'sangfornetwork' },
    scp: { ssh_user: 'sysadm', ssh_port: 22345, password_suffix: 'sangfornetwork' }
  }),
  loadHardwareApiConfig: () => ({
    base_url: 'http://10.103.93.146:80',
    username: 'admin',
    password: 'Envhelper@2026'
  })
}));

const hardwareApi = require('../../Service/export_service/hardware_api');
const hardwareDb = jest.requireActual('../../Service/export_service/hardware_db');

function makeDatasets() {
  return {
    environments: [
      {
        id: 1, name: 'env-a', cluster_ip: '10.0.0.1', env_scale: 'CLUSTER', env_type: 'HCI',
        node_count: 2, version: '7.0.1', status: 'ACTIVE', purpose: '性能测试', arch: 'X86',
        resource_group: 'DFX_PERFORMANCE', user_id: 10, user_name: '环境甲', pool_id: 1, is_fixed: false
      },
      {
        id: 2, name: 'single-b', cluster_ip: null, env_scale: 'SINGLE', env_type: 'HCI',
        node_count: 1, version: '7.0.2', status: 'RELEASED', purpose: '稳定性', arch: 'ARM',
        resource_group: 'DFX_STABILITY', user_id: 11, user_name: '环境乙', pool_id: 2, is_fixed: true
      },
      {
        id: 3, name: 'scp-c', cluster_ip: '10.0.0.3', env_scale: 'CLUSTER', env_type: 'SCP',
        node_count: 3, version: '5.0', status: 'ERROR', purpose: '自动化', arch: 'C86',
        resource_group: 'AUTOMATION', user_id: 12, user_name: '环境丙', pool_id: 3, is_fixed: false
      }
    ],
    nodes: [
      {
        id: 101, manage_ip: '10.0.0.11', manage_pwd: 'pwd1', os_info: 'Euler', product_version: '7.0.1',
        node_type: 'NODE', arch: 'X86', is_virtual: false, environment_id: 1, server_id: 201,
        user_id: 10, pool_id: 1, is_idle: false, is_healthy: true
      },
      {
        id: 102, manage_ip: '10.0.0.12', manage_pwd: 'pwd2', os_info: 'Euler', product_version: '7.0.1',
        node_type: 'NODE', arch: 'X86', is_virtual: false, environment_id: 1, server_id: 202,
        user_id: 10, pool_id: 1, is_idle: true, is_healthy: true
      },
      {
        id: 103, manage_ip: '10.0.0.31', manage_pwd: 'pwd3', os_info: 'Euler', product_version: '5.0',
        node_type: 'VNODE', arch: 'C86', is_virtual: true, environment_id: 3, server_id: 203,
        user_id: 12, pool_id: 3, is_idle: false, is_healthy: true
      },
      {
        id: 104, manage_ip: '10.0.0.24', manage_pwd: 'pwd4', os_info: 'Euler', product_version: '7.0.1',
        node_type: 'NODE', arch: 'X86', is_virtual: false, environment_id: 1, server_id: 203,
        user_id: 10, pool_id: 1, is_idle: false, is_healthy: true
      },
      {
        id: 105, manage_ip: '10.0.0.21', manage_pwd: 'pwd5', os_info: 'Euler', product_version: '7.0.2',
        node_type: 'NODE', arch: 'ARM', is_virtual: false, environment_id: 2, server_id: 204,
        user_id: 11, pool_id: 2, is_idle: false, is_healthy: true
      }
    ],
    servers: [
      {
        id: 201, esn: 'ESN-201', asset_code: 'AST-1', brand: 'Dell', vendor: 'Dell', model: 'R740',
        manage_ip: '10.0.0.11', arch: 'X86', floor: 3, rack_column: 'A', rack_number: 1,
        status: 'ACTIVE', resource_group: 'DFX_PERFORMANCE', bmc_ip: '10.0.0.101',
        bmc_usr: 'Administrator', bmc_pwd: 'bmcpwd', manage_usr: 'root', manage_pwd: 'serverpwd'
      },
      {
        id: 202, esn: 'ESN-202', asset_code: 'AST-2', brand: 'Dell', vendor: 'Dell', model: 'R740',
        manage_ip: '10.0.0.12', arch: 'X86', floor: 3, rack_column: 'A', rack_number: 2,
        status: 'ACTIVE', resource_group: 'DFX_PERFORMANCE', bmc_ip: '10.0.0.102',
        bmc_usr: 'Administrator', bmc_pwd: 'bmcpwd', manage_usr: 'root', manage_pwd: 'serverpwd'
      },
      {
        id: 203, esn: 'ESN-203', asset_code: 'AST-3', brand: 'H3C', vendor: 'H3C', model: 'R4900',
        manage_ip: '10.0.0.24', arch: 'X86', floor: 3, rack_column: 'B', rack_number: 1,
        status: 'ACTIVE', resource_group: 'DFX_PERFORMANCE', bmc_ip: '10.0.0.103',
        bmc_usr: 'Administrator', bmc_pwd: 'bmcpwd', manage_usr: 'root', manage_pwd: 'serverpwd'
      },
      {
        id: 204, esn: 'ESN-204', asset_code: 'AST-4', brand: 'H3C', vendor: 'H3C', model: 'R4900',
        manage_ip: '10.0.0.21', arch: 'ARM', floor: 3, rack_column: 'C', rack_number: 1,
        status: 'ACTIVE', resource_group: 'DFX_STABILITY', bmc_ip: '10.0.0.104',
        bmc_usr: 'Administrator', bmc_pwd: 'bmcpwd', manage_usr: 'root', manage_pwd: 'serverpwd'
      }
    ],
    users: [
      { id: 10, username: '1001', name: '张三' },
      { id: 11, username: '1002', name: '李四' },
      { id: 12, username: '1003', name: '王五' }
    ]
  };
}

function makeComponents(serverId) {
  return {
    cpu: [{ id: `${serverId}-cpu`, server_id: serverId, model: 'Xeon', vendor: 'Intel', core_count: String(String(serverId) === '203' ? 16 : 32), thread_count: '64', slot: '1', max_speed: '2.6GHz', arch: 'X86' }],
    memory: [{ id: `${serverId}-mem`, server_id: serverId, model: 'DDR4', vendor: 'Samsung', capacity: String(serverId) === '202' ? '32 GB' : '64 GB', slot: '1', speed: '2666', dev_name: 'DIMM1' }],
    disk: [{ id: `${serverId}-disk`, server_id: serverId, model: 'SSD', vendor: 'Samsung', capacity: '960 GB', type: 'SSD', interface_type: 'SATA', dev_name: 'sda' }],
    nic: [{ id: `${serverId}-nic`, server_id: serverId, dev_name: 'eth0', model: 'CX5', vendor: 'Mellanox', interface_type: '25G', link_status: 'up', max_speed: '25G', optical_module: 'SFP28', mac_address: 'aa:bb:cc:dd:ee:ff' }],
    hba: [{ id: `${serverId}-hba`, server_id: serverId, dev_name: 'hba0', model: 'LPe31000', vendor: 'Emulex', link_status: 'up', controller_chip_model: 'LPe31000', firmware_version: '1.0' }],
    gpu: [], power: [], raid: [], ex_storage: []
  };
}

const STORAGES = [
  { id: 1, asset_code: 'ST-002', storage_type: 'EDS', manage_ip: '10.0.0.51', asset_owner: '张三',
    resource_group: 'DFX_PERFORMANCE', floor: 3, rack_column: 'A', rack_number: 5, status: 'ACTIVE', remark: null, created_at: '2026-01-01', updated_at: '2026-01-02' },
  { id: 2, asset_code: 'ST-001', storage_type: 'HUAWEI_STORAGE', manage_ip: '10.0.0.52', asset_owner: '李四',
    resource_group: 'DFX_STABILITY', floor: 3, rack_column: 'A', rack_number: 3, status: 'ACTIVE', remark: 'ok', created_at: '2026-01-01', updated_at: '2026-01-02' },
  { id: 3, asset_code: 'ST-003', storage_type: 'EDS', manage_ip: '10.0.0.53', asset_owner: '王五',
    resource_group: 'DFX_STABILITY', floor: 3, rack_column: 'B', rack_number: 1, status: 'RETIRED', remark: null, created_at: '2026-01-01', updated_at: '2026-01-02' }
];

describe('hardware_db 新硬件信息平台 API 数据源', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    hardwareApi.loadDatasets.mockResolvedValue(makeDatasets());
    hardwareApi.fetchServerComponents.mockImplementation(async (id) => makeComponents(id));
    hardwareApi.fetchExternalStorages.mockResolvedValue(STORAGES);
    hardwareApi.updateEnvironment.mockResolvedValue({ id: 1 });
  });

  test('getClusterInfo 按 cluster_ip 查询并映射旧字段契约', async () => {
    const info = await hardwareDb.getClusterInfo('10.0.0.1');
    expect(info).toMatchObject({
      id: 1, cluster_ip: '10.0.0.1', name: 'env-a', product: 'hci', env_type: 'HCI',
      user_info: '张三1001', group_info: '性能', node_count: 2, cluster_status: 'busy',
      status: 'ACTIVE', purpose: '性能测试', version: '7.0.1', arch: 'X86', env_scale: 'CLUSTER'
    });
  });

  test('getClusterInfo 支持 SINGLE 环境按 manage_ip 反查', async () => {
    const info = await hardwareDb.getClusterInfo('10.0.0.21');
    expect(info).toMatchObject({
      id: 2, cluster_ip: null, name: 'single-b', product: 'hci',
      cluster_status: 'idle', node_count: 1, arch: 'ARM'
    });
    expect(await hardwareDb.getClusterInfo('10.9.9.9')).toBeNull();
  });

  test('getClusterList 排序/筛选/映射与旧接口一致', async () => {
    const list = await hardwareDb.getClusterList({});
    expect(list.map(r => r.cluster_ip)).toEqual(['10.0.0.1', '10.0.0.3', null]);
    expect(list[0]).toMatchObject({
      cluster_ip: '10.0.0.1', manage_ip: '10.0.0.11', env_name: 'env-a', arch: 'x86_64',
      product: 'hci', sourceProduct: 'hci', user_info: '张三1001', group_info: '性能',
      node_count: 2, cluster_status: 'busy', purpose: '性能测试'
    });
    expect(list[1]).toMatchObject({
      cluster_ip: '10.0.0.3', arch: 'c86', product: 'scp', user_info: '王五1003',
      group_info: '自动化', cluster_status: 'warning'
    });
    expect(list[2]).toMatchObject({ cluster_ip: null, manage_ip: '10.0.0.21', product: 'hci', arch: 'arm', group_info: '稳定性' });

    expect((await hardwareDb.getClusterList({ group_info: '性能' })).map(r => r.cluster_ip)).toEqual(['10.0.0.1']);
    expect((await hardwareDb.getClusterList({ cluster_status: 'idle' })).map(r => r.cluster_ip)).toEqual([null]);
    expect((await hardwareDb.getClusterList({ user_info: '张三' })).map(r => r.cluster_ip)).toEqual(['10.0.0.1']);
    expect((await hardwareDb.getClusterList({ purpose: '自动化' })).map(r => r.cluster_ip)).toEqual(['10.0.0.3']);
    expect((await hardwareDb.getClusterList({ cluster_ip: '10.0.0' })).length).toBe(2);
  });

  test('getNodeInfo / getVnodeInfo 从 server 补全 bmc 与 esn', async () => {
    const nodes = await hardwareDb.getNodeInfo('10.0.0.1');
    expect(nodes.length).toBe(3);
    expect(nodes[0]).toMatchObject({
      id: 101, manage_ip: '10.0.0.11', manage_pwd: 'pwd1', os_info: 'Euler', product_version: '7.0.1',
      node_type: 'node', arch: 'x86_64', is_virtual: 0, environment_id: 1, server_id: 201,
      esn: 'ESN-201', bmc_ip: '10.0.0.101', bmc_usr: 'Administrator', bmc_pwd: 'bmcpwd',
      brand: 'Dell', vendor: 'Dell', model: 'R740', floor: 3, rack_column: 'A', rack_number: 1,
      cluster_ip: '10.0.0.1', env_type: 'HCI', env_version: '7.0.1', product: 'hci',
      bmc_info: '10.0.0.101 Administrator/bmcpwd', location: '3-A-1', status: 'online'
    });
    expect(nodes.find(n => n.id === 102).status).toBe('idle');

    const vnodes = await hardwareDb.getVnodeInfo('10.0.0.3');
    expect(vnodes.length).toBe(1);
    expect(vnodes[0]).toMatchObject({ id: 103, host_ip: '10.0.0.24', node_type: 'vnode', arch: 'c86', product: 'scp' });
    expect(vnodes[0].bmc_ip).toBeUndefined();

    // SINGLE 环境走 manage_ip 回退
    const singleNodes = await hardwareDb.getNodes('hci', '10.0.0.21');
    expect(singleNodes.length).toBe(1);
    expect(singleNodes[0].id).toBe(105);
    const scpNodes = await hardwareDb.getNodes('scp', '10.0.0.3');
    expect(scpNodes.map(n => n.id)).toEqual([103]);
  });

  test('getNodesByEnvId 返回节点 + server 品牌型号', async () => {
    const rows = await hardwareDb.getNodesByEnvId(1);
    expect(rows.length).toBe(3);
    expect(rows[0]).toEqual({
      node_id: 101, manage_ip: '10.0.0.11', node_type: 'node', is_virtual: false,
      brand: 'Dell', vendor: 'Dell', model: 'R740', esn: 'ESN-201'
    });
  });

  test('getBatchEnvInfoByIps 同时命中集群与单节点', async () => {
    const map = await hardwareDb.getBatchEnvInfoByIps(
      ['10.0.0.1', '10.0.0.21', '10.0.0.3'],
      ['maintainer', 'product', 'basicInfo', 'groupInfo', 'arch']
    );
    expect(map.get('10.0.0.1')).toMatchObject({
      maintainer: '张三1001', product: 'hci', groupInfo: '性能', arch: 'x86_64',
      basicInfo: { product: 'hci', node_count: 2 }
    });
    expect(map.get('10.0.0.21')).toMatchObject({
      maintainer: '李四1002', product: 'hci', groupInfo: '稳定性', arch: 'arm',
      basicInfo: { product: 'hci', node_count: 1 }
    });
    expect(map.get('10.0.0.3')).toMatchObject({
      maintainer: '王五1003', product: 'scp', groupInfo: '自动化',
      basicInfo: { product: 'scp', node_count: 3 }
    });
    expect(map.get('10.0.0.3').arch).toBeUndefined();
    expect(await hardwareDb.getBatchEnvInfoByIps([], ['product']).then(m => m.size)).toBe(0);
  });

  test('批量辅助查询（版本/架构/维护人/产品/分组/节点数）', async () => {
    expect(await hardwareDb.getBatchEnvVersion(['10.0.0.1'])).toEqual(new Map([['10.0.0.1', '7.0.1']]));
    expect(await hardwareDb.getBatchClusterBasicInfo(['10.0.0.3'])).toEqual(new Map([['10.0.0.3', { product: 'scp', node_count: 3 }]]));
    expect(await hardwareDb.getBatchClusterArch(['10.0.0.1'])).toEqual(new Map([['10.0.0.1', 'x86_64']]));
    expect(await hardwareDb.getBatchClusterMaintainer(['10.0.0.21'])).toEqual(new Map([['10.0.0.21', '李四1002']]));
    expect(await hardwareDb.getBatchClusterProduct(['10.0.0.3'])).toEqual(new Map([['10.0.0.3', 'scp']]));
    expect(await hardwareDb.getBatchClusterGroupInfo(['10.0.0.3'])).toEqual(new Map([['10.0.0.3', '自动化']]));
    expect(await hardwareDb.getBatchNodeCount(['10.0.0.1', '10.0.0.3', '10.0.0.21'])).toEqual(new Map([
      ['10.0.0.1', { node_count: 3, vnode_count: 0 }],
      ['10.0.0.3', { node_count: 0, vnode_count: 1 }],
      ['10.0.0.21', { node_count: 0, vnode_count: 0 }]
    ]));
    expect(await hardwareDb.getBatchEnvVersionByClusterIp(['10.0.0.1', '10.0.0.3'])).toEqual(new Map([
      ['10.0.0.1', '7.0.1'], ['10.0.0.3', '5.0']
    ]));
    expect(await hardwareDb.getBatchClusterFullInfo(['10.0.0.1'])).toMatchObject(new Map([['10.0.0.1', {
      cluster_ip: '10.0.0.1', cluster_status: 'busy', status: 'ACTIVE', purpose: '性能测试',
      product: 'hci', user_info: '张三1001', group_info: '性能', node_count: 2
    }]]));
    expect(await hardwareDb.getBatchClusterFullInfo([])).toEqual(new Map());
  });

  test('单集群查询（节点IP/密码/认证/架构/版本/产品节点列表）', async () => {
    expect(await hardwareDb.getClusterNodeIps('10.0.0.1')).toBe('10.0.0.11,10.0.0.12,10.0.0.24');
    expect(await hardwareDb.getClusterNodeIps('10.0.0.3')).toBe('10.0.0.31');
    expect(await hardwareDb.getClusterNodeIps('10.0.0.21')).toBe('10.0.0.21');

    expect(await hardwareDb.getNodePassword('10.0.0.1')).toEqual({ ip: '10.0.0.11', password: 'pwd1' });
    expect(await hardwareDb.getVnodePassword('10.0.0.3')).toEqual({ ip: '10.0.0.31', password: 'pwd3' });

    expect(await hardwareDb.getClusterAuthInfo('10.0.0.1')).toMatchObject({ productType: 'hci', ssh_user: 'root', ssh_port: 22, password: 'pwd1', nodeIp: '10.0.0.11' });
    expect(await hardwareDb.getClusterAuthInfo('10.0.0.3')).toMatchObject({ productType: 'scp', ssh_user: 'sysadm', ssh_port: 22345, password: 'pwd3', nodeIp: '10.0.0.31' });

    expect(await hardwareDb.getClusterArch('hci', '10.0.0.1')).toBe('x86_64');
    expect(await hardwareDb.getClusterArch('scp', '10.0.0.3')).toBe('c86');
    expect(await hardwareDb.getClusterArch('hci', '10.0.0.21')).toBe('-');

    expect(await hardwareDb.getNodeProductVersion('10.0.0.1')).toBe('7.0.1');
    expect(await hardwareDb.getClusterProductAndNodeList('10.0.0.1')).toEqual({ product: 'hci', node_list: '10.0.0.11,10.0.0.12,10.0.0.24' });
    expect(await hardwareDb.getClusterProductAndNodeListByManageIp('10.0.0.21')).toEqual({ product: 'hci', node_list: '10.0.0.21' });
    expect((await hardwareDb.getNodesWithArch('10.0.0.1')).map(n => n.id)).toEqual([101, 102, 104]);
  });

  test('硬件组件相关：概览/ESN/导入环境汇总/服务器详情', async () => {
    const overview = await hardwareDb.getClusterHardwareOverview('10.0.0.1');
    expect(overview).toEqual({
      nodeCount: 2, totalCpuCores: 80, totalMemoryGB: 160,
      groupInfo: '性能', purpose: '性能测试', status: 'busy'
    });
    expect(await hardwareDb.getClusterHardwareOverview('10.9.9.9')).toBeNull();

    const byEsn = await hardwareDb.getNodeHardwareByEsn('ESN-201');
    expect(byEsn.cpu.length).toBe(1);
    expect(byEsn.nic[0].dev_name).toBe('eth0');
    expect(byEsn.gpu).toEqual([]);
    const missing = await hardwareDb.getNodeHardwareByEsn('ESN-UNKNOWN');
    expect(missing.nic).toEqual([]);
    expect(missing.cpu).toEqual([]);

    const summary = await hardwareDb.getImportedEnvHardwareSummary(['10.0.0.1']);
    expect(summary.map(r => r.node_id)).toEqual([101, 102, 104]);
    expect(summary[0]).toMatchObject({
      cluster_ip: '10.0.0.1', env_name: 'env-a', env_purpose: '性能测试', env_type: 'HCI',
      node_count: 2, node_type: 'NODE', is_virtual: false, is_healthy: true,
      server_id: 201, manage_ip: '10.0.0.11', esn: 'ESN-201', model: 'R740', arch: 'X86'
    });
    expect(summary[0].nics[0]).toEqual({
      server_id: 201, dev_name: 'eth0', model: 'CX5', vendor: 'Mellanox', interface_type: '25G',
      link_status: 'up', max_speed: '25G', optical_module: 'SFP28'
    });
    expect(summary[0].dict).toBeUndefined();
    expect(await hardwareDb.getImportedEnvHardwareSummary([])).toEqual([]);

    const detail = await hardwareDb.getServerHardwareDetail(201, null);
    expect(detail.server).toMatchObject({ id: 201, esn: 'ESN-201', model: 'R740', floor: 3, rack_column: 'A', rack_number: 1 });
    expect(detail.node).toMatchObject({
      id: 101, node_type: 'NODE', is_virtual: false, is_healthy: true, product_version: '7.0.1',
      arch: 'X86', env_id: 1, cluster_ip: '10.0.0.1', env_name: 'env-a', env_purpose: '性能测试'
    });
    expect(detail.nics[0].id).toBe('201-nic');
    expect(detail.hbas[0].id).toBe('201-hba');
    expect(await hardwareDb.getServerHardwareDetail(999, null)).toBeNull();
    expect(await hardwareDb.getServerHardwareDetail(202, [3])).toBeNull();
  });

  test('机房拓扑与存储查询', async () => {
    const topology = await hardwareDb.getServerTopologyByFloor(3, null);
    expect(topology.length).toBe(4);
    const s203 = topology.find(r => r.server_id === 203);
    expect(s203).toMatchObject({
      esn: 'ESN-203', node_id: 104, env_id: 1, cluster_ip: '10.0.0.1',
      env_name: 'env-a', env_purpose: '性能测试', is_virtual: false
    });
    expect(topology.map(r => r.server_id)).toEqual([201, 202, 203, 204]);
    expect(await hardwareDb.getServerTopologyByFloor(3, [3])).toEqual([expect.objectContaining({
      server_id: 203, node_id: 103, env_id: 3, cluster_ip: '10.0.0.3', env_name: 'scp-c', is_virtual: true
    })]);
    expect((await hardwareDb.getServerTopologyByFloor(3, [1])).map(r => r.server_id)).toEqual([201, 202, 203]);

    expect(await hardwareDb.getFloorList()).toEqual([3]);
    expect(await hardwareDb.getFloorList([1])).toEqual([3]);
    expect(await hardwareDb.getFloorList([999])).toEqual([]);

    const storages = await hardwareDb.getStorageList();
    expect(storages.map(s => s.asset_code)).toEqual(['ST-002', 'ST-003', 'ST-001']);
    expect(storages[1]).toMatchObject({ id: 3, storage_type: 'EDS', location: '3-B-1', status: 'RETIRED' });

    const topoStorage = await hardwareDb.getStorageTopologyByFloor(3);
    expect(topoStorage.map(s => s.asset_code)).toEqual(['ST-001', 'ST-002']);

    const statuses = await hardwareDb.getAllNodesStatus();
    expect(statuses.length).toBe(5);
    expect(statuses.find(r => r.manage_ip === '10.0.0.12')).toMatchObject({ status: 'idle', cluster_ip: '10.0.0.1', is_virtual: 0 });
    expect(statuses.find(r => r.manage_ip === '10.0.0.31')).toMatchObject({ status: 'online', cluster_ip: '10.0.0.3', is_virtual: 1 });
  });

  test('批量位置与 SCP 宿主集群反查', async () => {
    const locations = await hardwareDb.getBatchClusterLocation(['10.0.0.1', '10.0.0.3']);
    expect(locations.get('10.0.0.1')).toBe('3-A-1 | 3-A-2 | 3-B-1');
    expect(locations.has('10.0.0.3')).toBe(false);
    expect((await hardwareDb.getBatchClusterLocation([])).size).toBe(0);

    const host = await hardwareDb.getBatchScpHostClusterIp(['10.0.0.3']);
    expect(host.get('10.0.0.3')).toBe('10.0.0.1');
    expect((await hardwareDb.getBatchScpHostClusterIp([])).size).toBe(0);
  });

  test('适配层辅助接口：环境/节点记录、范围守卫、更新用途', async () => {
    const envRows = await hardwareDb.listEnvRecords();
    expect(envRows.length).toBe(3);
    expect(envRows[0]).toMatchObject({
      id: 1, cluster_ip: '10.0.0.1', env_scale: 'CLUSTER', env_type: 'HCI',
      version: '7.0.1', status: 'ACTIVE', env_name: 'env-a', username: '1001', user_name: '张三',
      manage_ip: '10.0.0.11', resource_group: 'DFX_PERFORMANCE'
    });
    const nodeRows = await hardwareDb.listNodeRecords();
    expect(nodeRows.length).toBe(5);
    expect(await hardwareDb.getSingleNodeManageIp(2)).toBe('10.0.0.21');

    expect(await hardwareDb.isServerInEnvs('ESN-201', [1])).toBe(true);
    expect(await hardwareDb.isServerInEnvs('ESN-201', [3])).toBe(false);
    expect(await hardwareDb.isServerInEnvs('ESN-UNKNOWN', [1])).toBe(false);
    expect(await hardwareDb.isServerInEnvs('', [1])).toBe(false);

    expect(await hardwareDb.updateClusterPurpose('10.0.0.1', '新用途')).toBe(true);
    expect(hardwareApi.updateEnvironment).toHaveBeenCalledWith(1, { purpose: '新用途' });
    expect(await hardwareDb.updateClusterPurpose('10.9.9.9', '新用途')).toBe(false);
  });
});
