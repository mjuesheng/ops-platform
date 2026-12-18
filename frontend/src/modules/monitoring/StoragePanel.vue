<script setup lang="ts">
/**
 * 存储容量诊断面板：迁移自旧 Web_UI/pages/monitor.js 的 renderStorageTab。
 * 自包含组件，挂载即加载存储概览并展平为「产品/版本/节点/挂载点」行。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { NDataTable } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { getStorageOverview } from '../../api/monitor';
import type { StorageOverview } from '../../api/monitor';
import { STORAGE_COLUMNS } from './monitorModel';

type StorageColumnKey =
  | 'product'
  | 'version'
  | 'ip'
  | 'mount'
  | 'usage'
  | 'sizeGB'
  | 'availGB'
  | 'inode';

interface StorageTableRow {
  rowKey: string;
  product: string;
  version: string;
  ip?: string;
  mount?: string;
  usage: string;
  sizeGB: string;
  availGB: string;
  inode: string;
  usage_raw: number;
  inode_raw: number;
}

const STORAGE_KEYS: StorageColumnKey[] = [
  'product',
  'version',
  'ip',
  'mount',
  'usage',
  'sizeGB',
  'availGB',
  'inode',
];

const PAGE_SIZE = 50;

const loading = ref(true);
const errorText = ref('');
const rows = shallowRef<StorageTableRow[]>([]);
const page = ref(1);

let alive = true;
let loadSeq = 0;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function storageKeyOf(key: string): StorageColumnKey {
  return STORAGE_KEYS.find((item) => item === key) ?? 'product';
}

function flattenStorage(overview: StorageOverview): StorageTableRow[] {
  const result: StorageTableRow[] = [];
  for (const product of Object.keys(overview)) {
    const versions = overview[product] || {};
    for (const version of Object.keys(versions)) {
      const storages = versions[version]?.storages || [];
      for (const node of storages) {
        for (const fs of node.filesystems || []) {
          result.push({
            rowKey: `${product}:${version}:${node.ip ?? ''}:${fs.mount ?? ''}`,
            product,
            version,
            ip: node.ip,
            mount: fs.mount,
            usage: `${fs.usage}%`,
            sizeGB: `${fs.sizeGB} GB`,
            availGB: `${fs.availGB} GB`,
            inode: `${fs.inode}%`,
            usage_raw: parseFloat(String(fs.usage)) || 0,
            inode_raw: parseFloat(String(fs.inode)) || 0,
          });
        }
      }
    }
  }
  return result;
}

function parseGb(text: string): number {
  const value = parseFloat(text);
  return Number.isNaN(value) ? 0 : value;
}

function storageSortValue(row: StorageTableRow, key: StorageColumnKey): string | number {
  if (key === 'usage') return row.usage_raw;
  if (key === 'inode') return row.inode_raw;
  if (key === 'sizeGB') return parseGb(row.sizeGB);
  if (key === 'availGB') return parseGb(row.availGB);
  return row[key] ?? '';
}

function compareStorage(a: StorageTableRow, b: StorageTableRow, key: StorageColumnKey): number {
  const left = storageSortValue(a, key);
  const right = storageSortValue(b, key);
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left).localeCompare(String(right), 'zh-CN', { numeric: true });
}

function usageClass(raw: number): string {
  if (raw > 80) return 'storage-val-red';
  if (raw > 60) return 'storage-val-yellow';
  return 'storage-val-green';
}

function inodeClass(raw: number): string {
  if (raw > 80) return 'storage-val-red';
  if (raw > 60) return 'storage-val-yellow';
  return 'storage-val-normal';
}

function renderStorageCell(row: StorageTableRow, key: StorageColumnKey) {
  if (key === 'ip') {
    return h('span', { class: 'storage-cell-ip' }, row.ip ?? '-');
  }
  if (key === 'usage') {
    return h('span', { class: usageClass(row.usage_raw) }, row.usage ?? '-');
  }
  if (key === 'inode') {
    return h('span', { class: inodeClass(row.inode_raw) }, row.inode ?? '-');
  }
  return row[key] ?? '-';
}

const columns = computed<DataTableColumns<StorageTableRow>>(() =>
  STORAGE_COLUMNS.map((def) => {
    const key = storageKeyOf(def.key);
    return {
      key: def.key,
      title: def.label,
      width: def.width,
      sorter: (a: StorageTableRow, b: StorageTableRow) => compareStorage(a, b, key),
      render: (row: StorageTableRow) => renderStorageCell(row, key),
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

function rowKeyOf(row: StorageTableRow): string {
  return row.rowKey;
}

async function load(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  errorText.value = '';
  try {
    const res = await getStorageOverview();
    if (!alive || seq !== loadSeq) return;
    if (res.code !== 0) {
      rows.value = [];
      errorText.value = `加载失败: ${res.msg}`;
      return;
    }
    rows.value = flattenStorage(res.data || {});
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
  <div id="storage-table-container" class="storage-panel">
    <div v-if="loading" class="storage-state">加载存储数据...</div>
    <div v-else-if="errorText" class="storage-state storage-error">{{ errorText }}</div>
    <div v-else-if="rows.length === 0" class="storage-state">暂无存储监控数据</div>
    <NDataTable
      v-else
      class="storage-table"
      :columns="columns"
      :data="rows"
      :row-key="rowKeyOf"
      :pagination="pagination"
      :bordered="false"
      :single-line="false"
      :scroll-x="850"
      size="small"
    />
  </div>
</template>

<style scoped>
.storage-panel {
  --storage-fs-12: 12px;
}

.storage-state {
  padding: 40px;
  text-align: center;
  color: var(--t2);
}

.storage-error {
  color: var(--r);
}

.storage-panel :deep(.storage-cell-ip) {
  font-family: monospace;
  font-size: var(--storage-fs-12);
  color: var(--c);
}

.storage-panel :deep(.storage-val-red) {
  color: var(--r);
}

.storage-panel :deep(.storage-val-yellow) {
  color: var(--y);
}

.storage-panel :deep(.storage-val-green) {
  color: var(--g);
}

.storage-panel :deep(.storage-val-normal) {
  color: var(--t);
}
</style>
