<script setup lang="ts">
/**
 * 网卡诊断面板：迁移自旧 Web_UI/pages/monitor.js 的 renderNetworkTab。
 * 自包含组件，挂载即加载网络概览并展平为「产品/版本/节点」行；
 * 默认展示 NETWORK_COLUMNS_DEFAULT 中的固定列（旧代码无列设置持久化）。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { NDataTable } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { getNetworkOverview } from '../../api/monitor';
import type { NetworkOverview } from '../../api/monitor';
import { NETWORK_COLUMNS, NETWORK_COLUMNS_DEFAULT } from './monitorModel';

type NetworkColumnKey =
  | 'product'
  | 'version'
  | 'ip'
  | 'totalRxMBps'
  | 'totalTxMBps'
  | 'rxErr'
  | 'txErr'
  | 'tcpConn'
  | 'interfaces';

interface NetworkTableRow {
  rowKey: string;
  product: string;
  version: string;
  ip?: string;
  totalRxMBps: string;
  totalTxMBps: string;
  rxErr?: string | number;
  txErr?: string | number;
  tcpConn?: string | number;
  interfaces: string;
  rxErr_raw: number;
  txErr_raw: number;
}

const NETWORK_KEYS: NetworkColumnKey[] = [
  'product',
  'version',
  'ip',
  'totalRxMBps',
  'totalTxMBps',
  'rxErr',
  'txErr',
  'tcpConn',
  'interfaces',
];

const PAGE_SIZE = 50;

const loading = ref(true);
const errorText = ref('');
const rows = shallowRef<NetworkTableRow[]>([]);
const page = ref(1);

let alive = true;
let loadSeq = 0;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function networkKeyOf(key: string): NetworkColumnKey {
  return NETWORK_KEYS.find((item) => item === key) ?? 'product';
}

function flattenNetwork(overview: NetworkOverview): NetworkTableRow[] {
  const result: NetworkTableRow[] = [];
  for (const product of Object.keys(overview)) {
    const versions = overview[product] || {};
    for (const version of Object.keys(versions)) {
      const networks = versions[version]?.networks || [];
      for (const node of networks) {
        result.push({
          rowKey: `${product}:${version}:${node.ip ?? ''}`,
          product,
          version,
          ip: node.ip,
          totalRxMBps: `${node.totalRxMBps} MB/s`,
          totalTxMBps: `${node.totalTxMBps} MB/s`,
          rxErr: node.rxErr,
          txErr: node.txErr,
          tcpConn: node.tcpConn,
          interfaces: (node.interfaces || [])
            .map((item) => `${item.device ?? ''}: ${item.rx ?? ''}/${item.tx ?? ''}`)
            .join('\n'),
          rxErr_raw: parseFloat(String(node.rxErr)) || 0,
          txErr_raw: parseFloat(String(node.txErr)) || 0,
        });
      }
    }
  }
  return result;
}

function networkSortValue(row: NetworkTableRow, key: NetworkColumnKey): string | number {
  if (key === 'rxErr') return row.rxErr_raw;
  if (key === 'txErr') return row.txErr_raw;
  if (key === 'totalRxMBps' || key === 'totalTxMBps') return parseFloat(row[key]) || 0;
  if (key === 'tcpConn') return parseFloat(String(row.tcpConn)) || 0;
  return row[key] ?? '';
}

function compareNetwork(a: NetworkTableRow, b: NetworkTableRow, key: NetworkColumnKey): number {
  const left = networkSortValue(a, key);
  const right = networkSortValue(b, key);
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left).localeCompare(String(right), 'zh-CN', { numeric: true });
}

function formatCell(value: string | number | undefined): string {
  return value === undefined ? '-' : String(value);
}

function renderNetworkCell(row: NetworkTableRow, key: NetworkColumnKey) {
  switch (key) {
    case 'ip':
      return h('span', { class: 'network-cell-ip' }, row.ip || '-');
    case 'totalRxMBps':
      return h('span', { class: 'network-cell-rx' }, row.totalRxMBps);
    case 'totalTxMBps':
      return h('span', { class: 'network-cell-tx' }, row.totalTxMBps);
    case 'rxErr':
      return h(
        'span',
        { class: row.rxErr_raw > 0 ? 'network-cell-err' : 'network-cell-plain' },
        formatCell(row.rxErr),
      );
    case 'txErr':
      return h(
        'span',
        { class: row.txErr_raw > 0 ? 'network-cell-err' : 'network-cell-plain' },
        formatCell(row.txErr),
      );
    case 'interfaces': {
      const lines = row.interfaces ? row.interfaces.split('\n') : [];
      return h(
        'div',
        { class: 'network-cell-interfaces' },
        lines.map((line) => h('div', { key: line }, line)),
      );
    }
    default:
      return formatCell(row[key]);
  }
}

const columns = computed<DataTableColumns<NetworkTableRow>>(() =>
  NETWORK_COLUMNS.filter((def) => NETWORK_COLUMNS_DEFAULT.includes(def.key)).map((def) => {
    const key = networkKeyOf(def.key);
    const base = {
      key: def.key,
      title: def.label,
      width: def.width,
      render: (row: NetworkTableRow) => renderNetworkCell(row, key),
    };
    if (key === 'interfaces') return base;
    return {
      ...base,
      sorter: (a: NetworkTableRow, b: NetworkTableRow) => compareNetwork(a, b, key),
    };
  }),
);

const pagination = computed(() => ({
  page: page.value,
  pageSize: PAGE_SIZE,
  itemCount: rows.value.length,
  showSizePicker: false,
  'onUpdate:page': (value: number) => {
    page.value = value;
  },
}));

function rowKeyOf(row: NetworkTableRow): string {
  return row.rowKey;
}

async function load(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  errorText.value = '';
  try {
    const res = await getNetworkOverview();
    if (!alive || seq !== loadSeq) return;
    if (res.code !== 0) {
      rows.value = [];
      errorText.value = `加载失败: ${res.msg}`;
      return;
    }
    rows.value = flattenNetwork(res.data || {});
    page.value = 1;
  } catch (err) {
    if (!alive || seq !== loadSeq) return;
    rows.value = [];
    errorText.value = `加载异常: ${errorMessage(err)}`;
  } finally {
    if (alive && seq === loadSeq) loading.value = false;
  }
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  alive = false;
  loadSeq += 1;
});
</script>

<template>
  <div id="network-table-container" class="network-panel">
    <div v-if="loading" class="network-state">加载网络数据...</div>
    <div v-else-if="errorText" class="network-state network-error">{{ errorText }}</div>
    <div v-else-if="rows.length === 0" class="network-state">暂无网络监控数据</div>
    <NDataTable
      v-else
      class="network-table"
      :columns="columns"
      :data="rows"
      :row-key="rowKeyOf"
      :pagination="pagination"
      :bordered="false"
      :single-line="false"
      :scroll-x="700"
      size="small"
    />
  </div>
</template>

<style scoped>
.network-panel {
  --network-fs-11: 11px;
  --network-fs-12: 12px;
}

.network-state {
  padding: 40px;
  text-align: center;
  color: var(--t2);
}

.network-error {
  color: var(--r);
}

.network-panel :deep(.network-cell-ip) {
  font-family: monospace;
  font-size: var(--network-fs-12);
  color: var(--c);
}

.network-panel :deep(.network-cell-rx) {
  color: var(--g);
}

.network-panel :deep(.network-cell-tx) {
  color: var(--c);
}

.network-panel :deep(.network-cell-err) {
  color: var(--r);
}

.network-panel :deep(.network-cell-plain) {
  color: var(--t2);
}

.network-panel :deep(.network-cell-interfaces) {
  font-size: var(--network-fs-11);
  color: var(--t2);
}
</style>
