import { describe, expect, it } from 'vitest';
import type { ImportClusterRow, ImportNodeRow } from '../../api/ops';
import {
  batchRemoveSuccessMessage,
  buildImportClusterPayload,
  buildImportSearchQuery,
  canRemoveSelectedImport,
  countSelectedNodes,
  createImportFilters,
  errorMessageOf,
  filterImportClusters,
  formatNodeBrandModel,
  formatNodeType,
  headerSelectionState,
  importCellText,
  importClusterStatusLabel,
  importCountText,
  importEnvironmentKey,
  importEnvironmentLabel,
  importFailureMessage,
  importFilteredMessage,
  importSuccessMessage,
  importSuccessState,
  nodesSavingValue,
  pruneImportSelection,
  removeSuccessState,
  resolveImportNodeSelection,
  selectedImportRows,
  setImportSelectionRow,
  toggleImportSelectionAll,
} from './opsImportModel';
import type { ImportSelectionMap } from './opsImportModel';

describe('opsImportModel 环境键与文案', () => {
  it('环境键优先 env_key，其次 cluster-ip / single-id', () => {
    expect(importEnvironmentKey({ env_key: 'env-1', cluster_ip: '10.0.0.1', id: 9 })).toBe('env-1');
    expect(importEnvironmentKey({ cluster_ip: '10.0.0.1', id: 9 })).toBe('cluster-10.0.0.1');
    expect(importEnvironmentKey({ id: 9 })).toBe('single-9');
    expect(importEnvironmentKey({})).toBe('');
  });

  it('环境显示名按 cluster_ip > manage_ip > env_name > 键 > — 回退', () => {
    expect(importEnvironmentLabel({ cluster_ip: '10.0.0.1', manage_ip: '10.0.0.2', env_name: 'n' })).toBe(
      '10.0.0.1',
    );
    expect(importEnvironmentLabel({ manage_ip: '10.0.0.2', env_name: 'n' })).toBe('10.0.0.2');
    expect(importEnvironmentLabel({ env_name: 'n' })).toBe('n');
    expect(importEnvironmentLabel({ id: 3 })).toBe('single-3');
    expect(importEnvironmentLabel({})).toBe('—');
  });

  it('状态与普通列映射：idle/busy/error/warning 中文，缺省 —', () => {
    expect(importClusterStatusLabel('idle')).toBe('空闲');
    expect(importClusterStatusLabel('busy')).toBe('使用中');
    expect(importClusterStatusLabel('error')).toBe('异常');
    expect(importClusterStatusLabel('warning')).toBe('异常');
    expect(importClusterStatusLabel('')).toBe('—');
    expect(importClusterStatusLabel('other')).toBe('other');
    expect(importCellText({ product: 'acg', node_count: 0 }, 'product')).toBe('acg');
    expect(importCellText({ product: 'acg', node_count: 0 }, 'node_count')).toBe('0');
    expect(importCellText({}, 'version')).toBe('—');
  });
});

describe('opsImportModel 筛选与计数', () => {
  it('搜索参数：keyword 小写 trim，其它字段非空才传入', () => {
    expect(
      buildImportSearchQuery({
        keyword: '  10.0.0.1 Cluster  ',
        userInfo: ' alice ',
        imported: 'no',
        group: ' 稳定性 ',
        purpose: ' test ',
        status: 'idle',
      }),
    ).toEqual({
      keyword: '10.0.0.1 cluster',
      user_info: 'alice',
      group_info: '稳定性',
      purpose: 'test',
      cluster_status: 'idle',
      imported: 'no',
    });
    expect(buildImportSearchQuery(createImportFilters())).toEqual({});
  });

  it('本地再过滤：keyword 匹配 cluster_ip/manage_ip/env_name，imported 匹配 exists', () => {
    const rows: ImportClusterRow[] = [
      { env_key: 'a', cluster_ip: '10.0.0.1', exists: true },
      { env_key: 'b', manage_ip: '10.0.0.2', exists: false },
      { env_key: 'c', env_name: 'Cluster-One', exists: false },
    ];
    expect(filterImportClusters(rows, { ...createImportFilters(), keyword: '10.0.0.2' })).toEqual([
      rows[1],
    ]);
    expect(filterImportClusters(rows, { ...createImportFilters(), keyword: 'cluster-one' })).toEqual([
      rows[2],
    ]);
    expect(filterImportClusters(rows, { ...createImportFilters(), imported: 'yes' })).toEqual([
      rows[0],
    ]);
    expect(filterImportClusters(rows, { ...createImportFilters(), imported: 'no' })).toEqual([
      rows[1],
      rows[2],
    ]);
    expect(
      filterImportClusters(rows, { ...createImportFilters(), keyword: '10.0.0', imported: 'yes' }),
    ).toEqual([rows[0]]);
  });

  it('计数文案含产品前缀、未导入数与已过滤提示', () => {
    const rows: ImportClusterRow[] = [{ exists: true }, { exists: false }, {}];
    expect(importCountText({ scope: 'acg', rows, filteredProductCount: 0 })).toBe(
      'ACG · 3 个环境 · 未导入 2',
    );
    expect(importCountText({ scope: 'acg', rows, filteredProductCount: 4 })).toBe(
      'ACG · 3 个环境 · 未导入 2 · 已过滤 4 个非当前产品',
    );
    expect(importCountText({ scope: null, rows: [], filteredProductCount: 0 })).toBe(
      '0 个环境 · 未导入 0',
    );
  });

  it('自动过滤提示：mix 与当前产品详情，无过滤返回空', () => {
    expect(importFilteredMessage(0, undefined, 'acg')).toEqual({ message: '', state: '' });
    expect(importFilteredMessage(2, { hci: 2 }, 'acg')).toEqual({
      message: '已自动过滤 2 个非当前产品环境（HCI 2；当前产品 ACG）',
      state: 'warning',
    });
    expect(importFilteredMessage(1, { unknown: 1 }, null)).toEqual({
      message: '已自动过滤 1 个非当前产品环境（未知 1）',
      state: 'warning',
    });
  });
});

describe('opsImportModel 选择 Map 语义', () => {
  const rows: ImportClusterRow[] = [
    { env_key: 'a', cluster_ip: '10.0.0.1', exists: true },
    { env_key: 'b', cluster_ip: '10.0.0.2', exists: false },
  ];

  it('单行勾选：已存在的节点子集不被覆盖，取消删除', () => {
    const selection: ImportSelectionMap = new Map();
    setImportSelectionRow(selection, 'a', true);
    expect(selection.get('a')).toBeNull();
    selection.set('a', [1, 2]);
    setImportSelectionRow(selection, 'a', true);
    expect(selection.get('a')).toEqual([1, 2]);
    setImportSelectionRow(selection, 'a', false);
    expect(selection.has('a')).toBe(false);
  });

  it('全选只作用于当前筛选结果，并保留已有子集', () => {
    const selection: ImportSelectionMap = new Map([['a', [3]]]);
    toggleImportSelectionAll(selection, rows, true);
    expect(selection.get('a')).toEqual([3]);
    expect(selection.get('b')).toBeNull();
    expect(selection.size).toBe(2);
    toggleImportSelectionAll(selection, [rows[0]], false);
    expect(selection.has('a')).toBe(false);
    expect(selection.has('b')).toBe(true);
  });

  it('清理已不存在 key、表头状态、移除可用性与选中行', () => {
    const selection: ImportSelectionMap = new Map([
      ['a', null],
      ['gone', null],
    ]);
    pruneImportSelection(selection, rows);
    expect(selection.has('gone')).toBe(false);
    expect(selection.has('a')).toBe(true);
    expect(headerSelectionState(rows, selection)).toEqual({ checked: false, indeterminate: true });
    expect(canRemoveSelectedImport(rows, selection)).toBe(true);
    expect(selectedImportRows(rows, selection)).toEqual([rows[0]]);
    const onlyStale: ImportSelectionMap = new Map([['b', null]]);
    expect(canRemoveSelectedImport(rows, onlyStale)).toBe(false);
    toggleImportSelectionAll(selection, rows, true);
    expect(headerSelectionState(rows, selection)).toEqual({ checked: true, indeterminate: false });
    toggleImportSelectionAll(selection, rows, false);
    expect(headerSelectionState(rows, selection)).toEqual({ checked: false, indeterminate: false });
  });
});

describe('opsImportModel 节点选择与展示', () => {
  const nodes: ImportNodeRow[] = [
    { node_id: 1, manage_ip: '10.0.0.11', node_type: 'KVM', brand: 'H3C', model: 'UIS' },
    { node_id: 2, node_type: 'VM', is_virtual: true },
  ];

  it('默认勾选：选择已有子集 > 选择空数组=全选 > 已导入节点 > 全选', () => {
    expect(resolveImportNodeSelection([2], [1], [1, 2])).toEqual([2]);
    expect(resolveImportNodeSelection([], [1], [1, 2])).toEqual([1, 2]);
    expect(resolveImportNodeSelection(null, [1], [1, 2])).toEqual([1]);
    expect(resolveImportNodeSelection(undefined, [], [1, 2])).toEqual([1, 2]);
  });

  it('节点计数与保存值：全选存 []，子集存数组', () => {
    expect(countSelectedNodes(nodes, new Set([1]))).toBe(1);
    expect(countSelectedNodes(nodes, new Set([1, 2, 99]))).toBe(2);
    expect(nodesSavingValue([1, 2], 2)).toEqual([]);
    expect(nodesSavingValue([1], 2)).toEqual([1]);
  });

  it('节点类型与品牌型号文案', () => {
    expect(formatNodeType({ node_type: 'KVM' })).toBe('KVM');
    expect(formatNodeType({ node_type: 'KVM', is_virtual: 1 })).toBe('KVM（虚拟）');
    expect(formatNodeType({})).toBe('—');
    expect(formatNodeBrandModel(nodes[0])).toBe('H3C UIS');
    expect(formatNodeBrandModel({ brand: 'H3C' })).toBe('H3C');
    expect(formatNodeBrandModel({})).toBe('—');
  });
});

describe('opsImportModel 导入 payload 与结果提示', () => {
  it('payload：集群/单机环境类型、字段回退与 selected_node_ids 合并', () => {
    const cluster: ImportClusterRow = {
      env_key: 'cluster-10.0.0.1',
      id: 5,
      cluster_ip: '10.0.0.1',
      product: 'hci',
    };
    expect(buildImportClusterPayload(cluster, null)).toEqual({
      env_key: 'cluster-10.0.0.1',
      env_id: 5,
      env_type: 'CLUSTER',
      cluster_ip: '10.0.0.1',
      source_product: 'hci',
    });
    expect(buildImportClusterPayload(cluster, [])).toMatchObject({ selected_node_ids: [] });
    expect(buildImportClusterPayload(cluster, [7, 8])).toMatchObject({ selected_node_ids: [7, 8] });
    expect(
      buildImportClusterPayload(
        { env_key: 'single-2', id: 2, env_type: 'SINGLE', sourceProduct: 'acg', product: 'hci' },
        [1],
      ),
    ).toEqual({
      env_key: 'single-2',
      env_id: 2,
      env_type: 'SINGLE',
      cluster_ip: null,
      source_product: 'acg',
      selected_node_ids: [1],
    });
    expect(
      buildImportClusterPayload({ id: 2, env_scale: 'LARGE', product: 'acg' }, undefined),
    ).toMatchObject({ env_type: 'LARGE', source_product: 'acg' });
    expect(buildImportClusterPayload({ id: 2 }, undefined)).toMatchObject({
      env_type: 'SINGLE',
      source_product: null,
    });
  });

  it('导入成功文案：新增/更新/过滤明细（最多 3 个加 等）/失败', () => {
    expect(importSuccessMessage({ imported: 2, updated: 1, failed: 0, filtered: 0 })).toBe(
      '导入完成 · 新增 2 个 · 更新 1 个 · 失败 0 个',
    );
    expect(
      importSuccessMessage({
        imported: 2,
        updated: 1,
        failed: 0,
        filtered: 5,
        filtered_items: [
          { env_key: 'a' },
          { env_key: 'b' },
          { env_key: 'c' },
          { env_key: 'd' },
        ],
      }),
    ).toBe(
      '导入完成 · 新增 2 个 · 更新 1 个 · 自动过滤 5 个非当前产品（a、b、c 等） · 失败 0 个',
    );
    expect(
      importSuccessMessage({
        imported: 1,
        updated: 0,
        failed: 2,
        filtered: 1,
        filtered_items: [{ env_key: 'a' }],
      }),
    ).toBe('导入完成 · 新增 1 个 · 更新 0 个 · 自动过滤 1 个非当前产品（a） · 失败 2 个');
    expect(importSuccessMessage({})).toBe('导入完成 · 新增 0 个 · 更新 0 个 · 失败 0 个');
  });

  it('结果状态映射：失败或过滤为 warning，否则 success', () => {
    expect(importSuccessState({ failed: 0, filtered: 0 })).toBe('success');
    expect(importSuccessState({ failed: 1 })).toBe('warning');
    expect(importSuccessState({ filtered: 2 })).toBe('warning');
    expect(removeSuccessState({ failed: 0 })).toBe('success');
    expect(removeSuccessState({ failed: 3 })).toBe('warning');
  });

  it('批量移除文案与失败文案', () => {
    expect(batchRemoveSuccessMessage({ removed: 3, failed: 1 })).toBe(
      '移除完成 · 已移除 3 个 · 失败 1 个',
    );
    expect(batchRemoveSuccessMessage({})).toBe('移除完成 · 已移除 0 个 · 失败 0 个');
    expect(importFailureMessage('导入', 'boom')).toBe('导入失败：boom');
    expect(importFailureMessage('移除', '导入失败')).toBe('移除失败：导入失败');
    expect(errorMessageOf(new Error('网络错误'), '环境查询失败')).toBe('网络错误');
    expect(errorMessageOf('raw', '环境查询失败')).toBe('raw');
    expect(errorMessageOf(null, '环境查询失败')).toBe('环境查询失败');
  });
});
