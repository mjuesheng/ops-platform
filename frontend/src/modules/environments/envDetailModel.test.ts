import { describe, expect, it } from 'vitest';
import type { EnvRecord, HardwareEnvDetail } from '../../api/environments';
import { buildEnvDetailView, buildHardwareGroups, getEnvByIp } from './envDetailModel';

const ENV: EnvRecord = {
  env_key: 'env-1',
  cluster_ip: '10.0.0.1',
  product: 'HCI',
  log_server_ip: '10.0.0.9',
};

describe('envDetailModel', () => {
  it('getEnvByIp 按 cluster_ip 或 env_key 命中', () => {
    expect(getEnvByIp([ENV], '10.0.0.1')?.env_key).toBe('env-1');
    expect(getEnvByIp([ENV], 'env-1')?.cluster_ip).toBe('10.0.0.1');
    expect(getEnvByIp([ENV], '10.0.0.99')).toBeUndefined();
  });

  it('HCI 集群：字段顺序固定、缺失补 -、节点状态映射并保留 ESN 与位置', () => {
    const detail: HardwareEnvDetail = {
      cluster: {
        product: 'HCI',
        node_count: 2,
        solutions: '方案A',
        solutions_version: '8.0',
      },
      nodes: [
        {
          node_id: 1,
          manage_ip: '10.0.0.11',
          esn: 'ESN-A',
          status: 'normal',
          product_version: '8.0',
          location: '机柜A',
        },
        {
          node_id: 2,
          manage_ip: '10.0.0.12',
          esn: '',
          status: 'mystery',
        },
      ],
    };
    const view = buildEnvDetailView(detail, ENV);
    expect(view.isScp).toBe(false);
    expect(view.logServerIp).toBe('10.0.0.9');
    expect(view.clusterFields.map((field) => field.label)).toEqual([
      '集群IP',
      '使用者',
      '分组',
      '节点数量',
      '集群状态',
      '用途',
      '备注',
      '环境类型',
      '组件类型',
      '解决方案',
      '解决方案版本',
      '创建时间',
      '更新时间',
    ]);
    expect(view.clusterFields.find((field) => field.label === '节点数量')?.value).toBe('2');
    expect(view.clusterFields.find((field) => field.label === '集群IP')?.value).toBe('-');
    expect(view.clusterFields.find((field) => field.label === '解决方案')?.value).toBe('方案A');
    expect(view.nodes[0]).toEqual({
      index: 1,
      manageIp: '10.0.0.11',
      esn: 'ESN-A',
      statusText: '正常',
      statusClass: 'success',
      versionText: '8.0',
      locationText: '机柜A',
    });
    expect(view.nodes[1]).toMatchObject({
      index: 2,
      esn: '-',
      statusText: 'mystery',
      statusClass: 'idle',
      versionText: '-',
      locationText: '-',
    });
  });

  it('SCP 集群：isScp 为 true，节点状态保持原始值不加映射样式', () => {
    const detail: HardwareEnvDetail = {
      cluster: { product: 'SCP', node_count: 1 },
      nodes: [{ manage_ip: '10.0.0.21', esn: 'ESN-S', status: 'normal' }],
    };
    const view = buildEnvDetailView(detail, undefined);
    expect(view.isScp).toBe(true);
    expect(view.logServerIp).toBe('');
    expect(view.nodes[0]).toMatchObject({ statusText: 'normal', statusClass: '', esn: 'ESN-S' });
  });

  it('节点缺省或非数组时返回空节点列表', () => {
    expect(buildEnvDetailView({ cluster: { product: 'HCI' } }, undefined).nodes).toEqual([]);
    expect(
      buildEnvDetailView(
        { cluster: { product: 'HCI' }, nodes: undefined as unknown as [] },
        undefined,
      ).nodes,
    ).toEqual([]);
  });

  it('buildHardwareGroups 按固定硬件类型顺序分组、过滤空字段并补网卡型号标签', () => {
    const groups = buildHardwareGroups({
      nic: [{ model: 'X710', vendor: 'Intel', slot: null }, { vendor: 'Intel' }],
      cpu: [{ model: 'Xeon', core_count: 16 }],
      disk: [],
      gpu: [{ model: 'A100' }],
    });
    expect(groups.map((group) => group.type)).toEqual(['cpu', 'nic', 'gpu']);
    expect(groups[0].label).toBe('CPU');
    expect(groups[0].items[0].title).toBe('CPU 1');
    expect(groups[0].items[0].fields).toEqual([
      { label: '型号', value: 'Xeon' },
      { label: '核数', value: '16' },
    ]);
    expect(groups[1].items[0].title).toBe('网卡 1');
    expect(groups[1].items[0].fields).toEqual([
      { label: '型号', value: 'X710' },
      { label: '厂商', value: 'Intel' },
    ]);
    // 未提供的字段直接跳过（与旧弹窗一致，不做空值回退）
    expect(groups[1].items[1].fields).toEqual([{ label: '厂商', value: 'Intel' }]);
    expect(groups[2].items[0].fields).toEqual([{ label: '型号', value: 'A100' }]);
  });
});
