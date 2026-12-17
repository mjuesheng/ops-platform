<script setup lang="ts">
/**
 * 环境管理 · 存储 tab：展示 /api/ops/storage 返回的存储设备清单。
 * 行为对齐旧 renderEnvStorageTab：关键字搜索、列排序、50 条分页。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { NDataTable, NInput } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { fetchStorageList, type StorageRow } from '../../api/environments';

const PAGE_SIZE = 50;

type StorageColumnKey =
  | 'asset_code'
  | 'storage_type'
  | 'manage_ip'
  | 'asset_owner'
  | 'resource_group'
  | 'location'
  | 'status'
  | 'remark';

interface StorageColumnDef {
  key: StorageColumnKey;
  title: string;
  width: number;
  sortable: boolean;
}

interface StorageTableRow extends StorageRow {
  rowKey: string;
}

const STORAGE_COLUMNS: StorageColumnDef[] = [
  { key: 'asset_code', title: '资产编号', width: 140, sortable: true },
  { key: 'storage_type', title: '类型', width: 130, sortable: true },
  { key: 'manage_ip', title: '管理IP', width: 130, sortable: true },
  { key: 'asset_owner', title: '资产所有者', width: 120, sortable: true },
  { key: 'resource_group', title: '资源组', width: 120, sortable: true },
  { key: 'location', title: '位置', width: 110, sortable: true },
  { key: 'status', title: '状态', width: 100, sortable: true },
  { key: 'remark', title: '备注', width: 200, sortable: false },
];

const rows = shallowRef<StorageRow[]>([]);
const loading = ref(true);
const errorText = ref('');
const keyword = ref('');
const page = ref(1);
const sortColumn = ref<StorageColumnKey | null>(null);
const sortDirection = ref<'asc' | 'desc' | null>(null);

let alive = true;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function cellText(row: StorageRow, key: StorageColumnKey): string {
  const value = row[key];
  return value === null || value === undefined ? '' : String(value);
}

function storageStatusColor(status: string): string {
  switch (status) {
    case 'ONLINE':
      return 'var(--g)';
    case 'OFFLINE':
      return 'var(--t2)';
    case 'MAINTENANCE':
      return 'var(--y)';
    case 'RETIRED':
      return 'var(--r)';
    default:
      return 'var(--t2)';
  }
}

function storageTypeColor(type: string): string {
  if (type === 'EDS') return 'var(--c)';
  if (type === 'HUAWEI_STORAGE') return 'var(--y)';
  return 'var(--t2)';
}

function renderCell(row: StorageTableRow, key: StorageColumnKey) {
  const value = cellText(row, key);
  if (key === 'status') {
    return h('span', { class: 'env-storage-status', style: { color: storageStatusColor(value) } }, value || '-');
  }
  if (key === 'storage_type') {
    return h('span', { class: 'env-storage-type', style: { color: storageTypeColor(value) } }, value || '-');
  }
  return value;
}

function storageSorter(key: StorageColumnKey) {
  return (left: StorageTableRow, right: StorageTableRow) => {
    const a = cellText(left, key);
    const b = cellText(right, key);
    if (a !== '' && b !== '' && !Number.isNaN(Number(a)) && !Number.isNaN(Number(b))) {
      return Number(a) - Number(b);
    }
    return a.localeCompare(b, 'zh-CN', { numeric: true });
  };
}

function sortOrderOf(key: StorageColumnKey): 'ascend' | 'descend' | false {
  if (sortColumn.value !== key || !sortDirection.value) return false;
  return sortDirection.value === 'asc' ? 'ascend' : 'descend';
}

const filteredRows = computed<StorageTableRow[]>(() => {
  const q = keyword.value.trim().toLowerCase();
  const source = q
    ? rows.value.filter((row) => STORAGE_COLUMNS.some((col) => cellText(row, col.key).toLowerCase().includes(q)))
    : rows.value;
  return source.map((row, index) => ({
    ...row,
    rowKey: `${cellText(row, 'asset_code')}:${index}`,
  }));
});

const columns = computed<DataTableColumns<StorageTableRow>>(() => STORAGE_COLUMNS.map((def) => ({
  key: def.key,
  title: def.title,
  width: def.width,
  sorter: def.sortable ? storageSorter(def.key) : undefined,
  sortOrder: def.sortable ? sortOrderOf(def.key) : undefined,
  render: (row: StorageTableRow) => renderCell(row, def.key),
})));

const pagination = computed(() => ({
  page: page.value,
  pageSize: PAGE_SIZE,
  itemCount: filteredRows.value.length,
  showSizePicker: false,
  prefix: (info: { startIndex: number; endIndex: number; itemCount?: number }) => {
    const total = info.itemCount ?? 0;
    if (!total) return '共 0 条';
    return `第 ${info.startIndex + 1}–${info.endIndex + 1} 条，共 ${total} 条`;
  },
  'onUpdate:page': (value: number) => {
    page.value = value;
  },
}));

/** 与旧 SmartTable 一致：第一次点升序，之后在升序/降序间切换。 */
function onSorterChange(sortState: unknown) {
  const state = Array.isArray(sortState) ? sortState[0] : sortState;
  const key = state && typeof state === 'object' && 'columnKey' in state
    ? String((state as { columnKey?: unknown }).columnKey)
    : '';
  if (!key) {
    sortColumn.value = null;
    sortDirection.value = null;
    return;
  }
  const nextKey = STORAGE_COLUMNS.some((col) => col.key === key) ? (key as StorageColumnKey) : null;
  if (!nextKey) return;
  if (sortColumn.value === nextKey) {
    sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc';
  } else {
    sortColumn.value = nextKey;
    sortDirection.value = 'asc';
  }
}

watch(keyword, () => {
  page.value = 1;
});

function rowKey(row: StorageTableRow): string {
  return row.rowKey;
}

async function load() {
  loading.value = true;
  errorText.value = '';
  try {
    const list = await fetchStorageList();
    if (!alive) return;
    rows.value = list;
  } catch (error) {
    if (!alive) return;
    rows.value = [];
    errorText.value = `存储数据加载失败：${errorMessage(error)}`;
  } finally {
    if (alive) loading.value = false;
  }
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  alive = false;
});
</script>

<template>
  <div class="env-tab-panel env-storage-tab">
    <div v-if="loading" class="hardware-loading">加载中...</div>
    <div v-else-if="errorText" class="hardware-empty">{{ errorText }}</div>
    <div v-else-if="rows.length === 0" class="hardware-empty">暂无存储数据</div>
    <template v-else>
      <div class="env-storage-toolbar">
        <NInput
          v-model:value="keyword"
          class="env-storage-search"
          placeholder="搜索存储"
          clearable
          size="small"
        />
      </div>
      <NDataTable
        class="env-storage-table"
        :columns="columns"
        :data="filteredRows"
        :row-key="rowKey"
        :pagination="pagination"
        :bordered="false"
        :single-line="false"
        :scroll-x="1060"
        size="small"
        @update:sorter="onSorterChange"
      />
    </template>
  </div>
</template>

<style scoped>
.env-storage-toolbar {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 8px;
}
.env-storage-search {
  width: var(--env-storage-search-width, 260px);
}
</style>
