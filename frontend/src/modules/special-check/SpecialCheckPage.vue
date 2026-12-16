<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import type { DataTableColumns, DataTableInst } from 'naive-ui';
import {
  NButton,
  NCheckbox,
  NCheckboxGroup,
  NCard,
  NDataTable,
  NDrawer,
  NDrawerContent,
  NFlex,
  NInput,
  NPopover,
} from 'naive-ui';
import { ArrowLeft, Pencil, RefreshCw } from 'lucide-vue-next';
import SpecialCheckDetail from './SpecialCheckDetail.vue';
import {
  SC_API,
  SC_COLUMN_DEFS,
  SC_PAGE_SIZES,
  scAiSessionUrl,
  scFilterItems,
  scLoadVisibleColumns,
  scSaveVisibleColumns,
  scSelectFilter,
  scSorter,
  scUniqueOptions,
  type CheckItem,
  type SpecialCheckMeta,
} from './specialCheckModel';

/**
 * 专项检查（ops-all-check 全量检查第 5 步）展示页。
 *
 * 数据只读：平台从 wiki-ops-special-checks 内容仓库同步 check-items.json 后展示，
 * 修改一律跳 AI 助手，由 ops-special-check-manage 技能提交推送。
 * 布局使用 naive-ui（NCard/NFlex/NDataTable/NDrawer），详情内容拆到 SpecialCheckDetail。
 */

type ColumnKey = (typeof SC_COLUMN_DEFS)[number]['key'];

const items = shallowRef<CheckItem[]>([]);
const meta = shallowRef<SpecialCheckMeta>({});
const loading = ref(false);
const metaText = ref('');
const metaError = ref('');
const tableRef = useTemplateRef<DataTableInst>('scTable');
const searchText = ref('');
const nameFilter = ref('');
const descriptionFilter = ref('');
const filterState = ref<Record<string, unknown>>({});
const visibleColumns = ref<string[]>(scLoadVisibleColumns());
const copiedLabel = ref('');
const columnSettingsOpen = ref(false);
const sortColumn = ref<string | null>(null);
const sortDirection = ref<'asc' | 'desc' | null>(null);
const page = ref(1);
const pageSize = ref(20);

const selectedId = ref<string | null>(null);
const detailOpen = ref(false);
const detailLoading = ref(false);
const detailError = ref('');
const detailItem = shallowRef<CheckItem | null>(null);

let listRequest = 0;
let detailRequest = 0;
let copiedTimer: number | undefined;

watch([searchText, nameFilter, descriptionFilter], () => {
  page.value = 1;
});

const pickerColumns = computed(() => SC_COLUMN_DEFS.filter((c) => c.key !== 'ops'));

const pagination = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  showSizePicker: true,
  pageSizes: SC_PAGE_SIZES.map((value) => ({ label: `${value} 条/页`, value })),
  prefix: (info: { startIndex: number; endIndex: number; itemCount?: number }) => {
    const total = info.itemCount ?? 0;
    if (!total) return '共 0 条';
    return `第 ${info.startIndex + 1}–${info.endIndex + 1} 条，共 ${total} 条`;
  },
  'onUpdate:page': (value: number) => {
    page.value = value;
  },
  'onUpdate:pageSize': (value: number) => {
    pageSize.value = value;
    page.value = 1;
  },
}));

async function scFetch(url: string, opts?: RequestInit) {
  const resp = await fetch(url, { credentials: 'same-origin', ...(opts || {}) });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok || !data.success) {
    throw new Error(data.message || data.error || `HTTP ${resp.status}`);
  }
  return data;
}

const searchedItems = computed(() => scFilterItems(items.value, {
  keyword: searchText.value,
  name: nameFilter.value,
  description: descriptionFilter.value,
}));

/** 是否存在任何筛选/搜索/排序/翻页（旧 SmartTable 只在此时显示“清除筛选”）。 */
const hasActiveFilters = computed(() => (
  !!searchText.value.trim()
  || !!nameFilter.value.trim()
  || !!descriptionFilter.value.trim()
  || Object.entries(filterState.value).some(([key, value]) => (
    key !== 'name' && key !== 'description' && Array.isArray(value) && value.length > 0
  ))
  || !!sortColumn.value
  || page.value > 1
));

function setSortOrder(key: string): 'ascend' | 'descend' | false {
  if (sortColumn.value !== key || !sortDirection.value) return false;
  return sortDirection.value === 'desc' ? 'descend' : 'ascend';
}

/** 与旧 SmartTable 一致：第一次点升序，之后在升序/降序间切换，不进入“取消排序”态。 */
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
  if (sortColumn.value === key) {
    sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc';
  } else {
    sortColumn.value = key;
    sortDirection.value = 'asc';
  }
}

function onFiltersChange(filters: unknown) {
  filterState.value = filters && typeof filters === 'object' && !Array.isArray(filters)
    ? filters as Record<string, unknown>
    : {};
  page.value = 1;
}

function onVisibleColumnsChange(keys: Array<string | number>) {
  const picked = keys.map(String);
  const next = picked.filter((key) => key !== 'ops' && SC_COLUMN_DEFS.some((c) => c.key === key));
  if (!next.length) {
    const showToast = (window as unknown as { showToast?: (m: string, t?: string) => void }).showToast;
    if (typeof showToast === 'function') showToast('至少保留一列', 'info');
    // 重新赋值触发 NCheckboxGroup 按受控值回显（最后一项保持勾选）
    visibleColumns.value = [...visibleColumns.value];
    return;
  }
  visibleColumns.value = next;
  scSaveVisibleColumns(next);
}

/** 名称/描述列沿用旧版文本筛选（子串匹配），菜单用 naive-ui NInput。 */
function renderTextFilter(key: 'name' | 'description', label: string) {
  const value = key === 'name' ? nameFilter.value : descriptionFilter.value;
  return h('div', { class: 'sc-text-filter' }, [
    h(NInput, {
      value,
      size: 'small',
      placeholder: `筛选 ${label}…`,
      clearable: true,
      inputProps: { 'aria-label': `筛选${label}` },
      'onUpdate:value': (next: string) => {
        if (key === 'name') nameFilter.value = next;
        else descriptionFilter.value = next;
      },
    }),
  ]);
}

function cellTags(values: string[] | undefined, cls: string, max = 3) {
  const list = (values || []).filter(Boolean);
  if (!list.length) return h('span', { class: 'sc-cell-muted' }, '—');
  const shown = list.slice(0, max);
  const more = list.length - shown.length;
  return h('span', { class: 'sc-tags', title: list.join('、') }, [
    ...shown.map((v) => h('span', { class: ['sc-tag', cls] }, v)),
    ...(more > 0 ? [h('span', { class: 'sc-tag sc-tag-more' }, `+${more}`)] : []),
  ]);
}

function renderCell(row: CheckItem, key: ColumnKey) {
  switch (key) {
    case 'id':
      return `#${row.id}`;
    case 'name':
      return row.name || '(未命名检查项)';
    case 'description':
      return row.description
        ? h('div', { class: 'sc-clamp', title: row.description }, row.description)
        : h('span', { class: 'sc-cell-muted' }, '—');
    case 'envs':
      return cellTags(row.envs, 'sc-tag-env');
    case 'types':
      return cellTags(row.types, 'sc-tag-type');
    case 'deps':
      return cellTags(row.deps, 'sc-tag-dep', 2);
    case 'scope':
      return h('span', { class: 'sc-cell-scope' }, row.scope || '—');
    case 'ops':
      return h(
        NButton,
        { size: 'small', onClick: () => { void openItem(row.id); } },
        { default: () => '详情' },
      );
  }
}

const tableColumns = computed<DataTableColumns<CheckItem>>(() => {
  const visible = new Set([...visibleColumns.value, 'ops']);
  return SC_COLUMN_DEFS.filter((def) => visible.has(def.key)).map((def) => {
    const column: DataTableColumns<CheckItem>[number] = {
      key: def.key,
      title: def.label,
      width: 'width' in def ? def.width : undefined,
      className:
        def.key === 'id' ? 'sc-cell-id'
          : def.key === 'name' ? 'sc-cell-name'
            : def.key === 'description' ? 'sc-cell-desc'
              : def.key === 'ops' ? 'sc-col-ops'
                : undefined,
      sorter: def.sortable ? scSorter(def.key) : undefined,
      sortOrder: def.sortable ? setSortOrder(def.key) : undefined,
      fixed: 'fixed' in def ? def.fixed : undefined,
      render: (row: CheckItem) => renderCell(row, def.key),
    };
    if (def.filterKind === 'select') {
      column.filter = scSelectFilter(def.key);
      column.filterOptions = scUniqueOptions(items.value, def.key);
      column.filterMultiple = true;
    } else if (def.filterKind === 'text') {
      const text = def.key === 'name' ? nameFilter.value : descriptionFilter.value;
      column.filter = () => true;
      column.filterOptionValues = text ? [text] : [];
      column.renderFilterMenu = () => renderTextFilter(def.key as 'name' | 'description', def.label);
    }
    return column;
  });
});

function rowProps(row: CheckItem) {
  return { class: row.id === selectedId.value ? 'sc-row-active' : '' };
}

function clearFilters() {
  searchText.value = '';
  nameFilter.value = '';
  descriptionFilter.value = '';
  sortColumn.value = null;
  sortDirection.value = null;
  // naive-ui 的 clearFilters() 不触发 update:filters，这里同步清掉筛选状态，
  // 否则多选筛选被清除后“清除筛选”按钮会一直残留。
  filterState.value = {};
  tableRef.value?.clearFilters();
  tableRef.value?.clearSorter();
  page.value = 1;
}

const metaTotal = computed(() => (meta.value.total != null ? meta.value.total : items.value.length));
const metaRevision = computed(() => String(meta.value.revision || '').slice(0, 7));
const metaSynced = computed(() =>
  meta.value.syncedAt
    ? new Date(meta.value.syncedAt).toLocaleString('zh-CN', { hour12: false })
    : '',
);

async function load(force = false) {
  const request = ++listRequest;
  metaError.value = '';
  metaText.value = force ? '正在同步配置…' : '正在加载检查项…';
  loading.value = true;
  try {
    const sync = force ? await scFetch(`${SC_API}/sync`, { method: 'POST' }) : null;
    if (request !== listRequest) return;
    const data = await scFetch(SC_API);
    if (request !== listRequest) return;
    items.value = data.items || [];
    meta.value = sync?.stale ? { ...data, stale: true, message: sync.message } : data;
    metaText.value = '';
    if (selectedId.value && items.value.some((it) => it.id === selectedId.value)) {
      void openItem(selectedId.value);
    } else {
      closeDetail();
    }
  } catch (e) {
    if (request !== listRequest) return;
    metaText.value = '';
    metaError.value = `${force ? '同步' : '加载'}失败：${e instanceof Error ? e.message : String(e)}`;
  } finally {
    if (request === listRequest) loading.value = false;
  }
}

function closeDetail() {
  detailRequest++;
  selectedId.value = null;
  detailItem.value = null;
  detailError.value = '';
  detailLoading.value = false;
  detailOpen.value = false;
}

async function openItem(id: string) {
  if (!id) return;
  const request = ++detailRequest;
  selectedId.value = id;
  detailItem.value = null;
  detailError.value = '';
  detailLoading.value = true;
  detailOpen.value = true;
  try {
    const data = await scFetch(`${SC_API}/${encodeURIComponent(id)}`);
    if (request === detailRequest) detailItem.value = data.item;
  } catch (e) {
    if (request === detailRequest) detailError.value = e instanceof Error ? e.message : String(e);
  } finally {
    if (request === detailRequest) detailLoading.value = false;
  }
}

function onDrawerShow(value: boolean) {
  if (!value) closeDetail();
  else detailOpen.value = true;
}

async function copyBlock(title: string, text: string) {
  const done = () => {
    copiedLabel.value = title;
    if (copiedTimer) window.clearTimeout(copiedTimer);
    copiedTimer = window.setTimeout(() => {
      if (copiedLabel.value === title) copiedLabel.value = '';
    }, 1200);
  };
  const fallback = () => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      done();
    } catch {
      /* ignore */
    }
    ta.remove();
  };
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(done).catch(fallback);
    return;
  }
  fallback();
}

function openAiSession(id?: string, name?: string) {
  window.open(scAiSessionUrl(id, name), '_blank');
}

function openAiSessionForSelected() {
  if (!detailItem.value) return;
  openAiSession(detailItem.value.id, detailItem.value.name);
}

function goBack() {
  const fn = (window as unknown as { goBackToPreviousPage?: () => void }).goBackToPreviousPage;
  if (typeof fn === 'function') fn();
  else history.back();
}

function onColumnSettingsShow(value: boolean) {
  columnSettingsOpen.value = value;
}

function activate() {
  items.value = [];
  selectedId.value = null;
  columnSettingsOpen.value = false;
  closeDetail();
  void load(false);
}

function deactivate() {
  items.value = [];
  listRequest++;
  columnSettingsOpen.value = false;
  closeDetail();
  loading.value = false;
}

onMounted(() => {
  window.addEventListener('special-check-activate', activate);
  window.addEventListener('special-check-deactivate', deactivate);
  (window as unknown as { scOpenAiSession?: typeof openAiSession }).scOpenAiSession = openAiSession;
  const pageEl = document.getElementById('page-special-check');
  if (!pageEl || !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('special-check-activate', activate);
  window.removeEventListener('special-check-deactivate', deactivate);
  if (copiedTimer) window.clearTimeout(copiedTimer);
  listRequest++;
  detailRequest++;
  if ((window as unknown as { scOpenAiSession?: typeof openAiSession }).scOpenAiSession === openAiSession) {
    delete (window as unknown as { scOpenAiSession?: unknown }).scOpenAiSession;
  }
});
</script>

<template>
  <article class="special-check-page">
    <header class="header sc-header">
      <h1>专项检查</h1>
      <NFlex class="sc-actions" :size="8" wrap>
        <NButton size="small" @click="goBack">
          <template #icon><ArrowLeft :size="14" aria-hidden="true" /></template>
          返回
        </NButton>
        <NButton size="small" :loading="loading" @click="load(true)">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          同步配置
        </NButton>
        <NButton size="small" type="primary" @click="openAiSession()">
          <template #icon><Pencil :size="14" aria-hidden="true" /></template>
          让 AI 修改专项检查
        </NButton>
      </NFlex>
    </header>

    <NFlex class="sc-overview" align="center" justify="space-between" :size="[8, 12]" wrap>
      <div
        id="sc-meta"
        class="sc-library-meta"
        :class="{ 'sc-meta-error': !!metaError }"
        role="status"
      >
        <template v-if="metaError">{{ metaError }}</template>
        <template v-else-if="metaText">{{ metaText }}</template>
        <template v-else>
          <span class="sc-meta-count"><b>{{ metaTotal }}</b> 项检查</span>
          <span v-if="metaRevision">版本 <code>{{ metaRevision }}</code></span>
          <span v-if="metaSynced">最近同步 {{ metaSynced }}</span>
          <span v-if="meta.stale" class="sc-meta-warn">
            同步失败，正在显示上次同步的配置<template v-if="meta.message">（{{ meta.message }}）</template>
          </span>
        </template>
      </div>
      <NFlex class="sc-toolbar" align="center" :size="8" wrap>
        <NInput
          v-model:value="searchText"
          size="small"
          placeholder="搜索列表"
          clearable
          :input-props="{ 'aria-label': '搜索列表' }"
        />
        <NButton v-if="hasActiveFilters" size="small" @click="clearFilters">清除筛选</NButton>
        <NPopover
          :show="columnSettingsOpen"
          trigger="click"
          placement="bottom-end"
          @update:show="onColumnSettingsShow"
        >
          <template #trigger>
            <NButton size="small">列设置</NButton>
          </template>
          <div class="sc-col-picker">
            <strong>选择显示列</strong>
            <NCheckboxGroup :value="visibleColumns" @update:value="onVisibleColumnsChange">
              <div class="sc-col-picker-list">
                <NCheckbox
                  v-for="col in pickerColumns"
                  :key="col.key"
                  :value="col.key"
                  :label="col.label"
                />
              </div>
            </NCheckboxGroup>
          </div>
        </NPopover>
      </NFlex>
    </NFlex>

    <NCard class="sc-list-card" size="small">
      <div class="sc-table-wrap">
        <NDataTable
          id="sc-table"
          ref="scTable"
          :columns="tableColumns"
          :data="searchedItems"
          :row-key="(row: CheckItem) => row.id"
          :pagination="pagination"
          :row-props="rowProps"
          :loading="loading"
          :bordered="false"
          :single-line="false"
          size="small"
          :scroll-x="1000"
          flex-height
          @update:sorter="onSorterChange"
          @update:filters="onFiltersChange"
        />
      </div>
    </NCard>

    <NDrawer :show="detailOpen" :width="'min(720px, 100vw)'" placement="right" @update:show="onDrawerShow">
      <NDrawerContent title="检查项详情" closable>
        <SpecialCheckDetail
          :item="detailItem"
          :loading="detailLoading"
          :error="detailError"
          :copied-title="copiedLabel"
          @copy="copyBlock"
          @ai="openAiSessionForSelected"
        />
      </NDrawerContent>
    </NDrawer>
  </article>
</template>

<style scoped>
.special-check-page {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
  min-height: 0;
}
.sc-header {
  flex: none;
  align-items: center;
  margin-bottom: 0;
}
.sc-overview {
  flex: none;
}
.sc-overview #sc-meta.sc-library-meta {
  margin-bottom: 0;
}
.sc-list-card {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.sc-list-card :deep(.n-card-content) {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding: 0;
}
.sc-toolbar :deep(.n-input) {
  width: 220px;
  max-width: 100%;
}
.sc-table-wrap {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.sc-table-wrap :deep(.n-data-table) {
  flex: 1;
  min-height: 0;
}
.sc-col-picker {
  min-width: 180px;
}
.sc-col-picker strong {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
}
.sc-col-picker-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sc-text-filter {
  padding: 4px;
}
.sc-text-filter :deep(.n-input) {
  min-width: 180px;
}
/* 当前打开的详情行高亮：naive-ui 单元格自带背景色，需覆盖到 td 才看得见 */
.special-check-page :deep(.n-data-table-tr.sc-row-active > td) {
  background-color: var(--hover-bg-2);
}
</style>
