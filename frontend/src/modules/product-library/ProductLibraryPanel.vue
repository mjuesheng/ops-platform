<script setup lang="ts">
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  NButton,
  NCheckbox,
  NCheckboxGroup,
  NDataTable,
  NInput,
  NPopover,
  NSpin,
  NTag,
} from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import {
  PL_API,
  PL_COLUMNS,
  PL_COLUMN_LABELS,
  PL_DEFAULT_PAGE_SIZE,
  PL_PAGE_SIZES,
  PL_STATE_STORAGE_KEY,
  PL_VISIBLE_STORAGE_KEY,
  plBuildCardsQuery,
  plDetailMeta,
  plFmtDate,
  plFmtDateTime,
  plFilterLabels,
  plKindLabel,
  plKindShort,
  plModuleFilterLabels,
  plModuleInfo,
  plParseTableState,
  plScopeText,
  plStmtText,
  plVisibleColumnsFromStorage,
  type ProductLibraryCard,
  type ProductLibraryMeta,
} from './productLibraryModel';

/**
 * 产品知识库（只读，原 Web_UI/pages/product-library.js 的 Vue 迁移）。
 *
 * 挂在知识库页的「产品知识库」标签下；标签切换/页头刷新仍由全局
 * switchKbTab / kbRefresh 驱动（这里注册同名 window 函数，保持现有调用点不变）。
 *
 * 旧行为对齐：
 *  - GET overview → 头信息/同步失败提示 → 服务端分页列表 cards（搜索/筛选/排序/分页都在后端）
 *  - 旧的 SmartTable 状态持久化键：product_library_columns / product_library_columns_state
 *  - 点击标题或行打开右侧抽屉，Esc/遮罩/关闭按钮关闭并归还焦点
 */

interface ProductLibraryResponse extends ProductLibraryMeta {
  success?: boolean;
  data?: ProductLibraryCard[];
  total?: number;
  card?: ProductLibraryCard;
  error?: string;
  detail?: string;
  message?: string;
}

interface UnifiedTableState {
  columnFilters: Record<string, string[]>;
  textSearch: string;
  currentPage: number;
  pageSize: number;
  sortColumn: string | null;
  sortDirection: 'asc' | 'desc' | null;
}

type WindowBridge = {
  switchKbTab?: (name: string) => void;
  kbRefresh?: () => unknown;
  destroyProductLibraryPage?: () => void;
  plCloseDetail?: () => void;
  showToast?: (message: string, type?: string) => void;
  loadElFileTree?: () => unknown;
};

const win = window as unknown as WindowBridge;

const meta = ref<ProductLibraryMeta | null>(null);
const rows = ref<ProductLibraryCard[]>([]);
const total = ref(0);
const loading = ref(false);
const pageError = ref('');
const syncWarning = ref('');

const searchInput = ref('');
const search = ref('');
const filters = ref<Record<string, string[]>>({});
const sortColumn = ref<string | null>(null);
const sortDirection = ref<'asc' | 'desc' | null>(null);
const page = ref(1);
const pageSize = ref(PL_DEFAULT_PAGE_SIZE);
const visibleColumns = ref<string[]>([...PL_COLUMNS]);

const initialized = ref(false);
let metaRequest = 0;
let listVersion = 0;
let detailKey: string | null = null;
let detailTrigger: HTMLElement | null = null;
let searchTimer: number | undefined;
let searchComposing = false;

const detailOpen = ref(false);
const detailLoading = ref(false);
const detailError = ref('');
const detailTitle = ref('');
const detailKid = ref('');
const detailCard = ref<ProductLibraryCard | null>(null);

function restoreState() {
  let saved: UnifiedTableState;
  try {
    saved = plParseTableState(localStorage.getItem(PL_STATE_STORAGE_KEY), PL_PAGE_SIZES, PL_DEFAULT_PAGE_SIZE);
  } catch {
    saved = {
      columnFilters: {}, textSearch: '', currentPage: 1,
      pageSize: PL_DEFAULT_PAGE_SIZE, sortColumn: null, sortDirection: null,
    };
  }
  filters.value = { ...saved.columnFilters };
  search.value = saved.textSearch;
  searchInput.value = saved.textSearch;
  page.value = saved.currentPage;
  pageSize.value = saved.pageSize;
  sortColumn.value = saved.sortColumn;
  sortDirection.value = saved.sortDirection;
  try {
    visibleColumns.value = plVisibleColumnsFromStorage(
      localStorage.getItem(PL_VISIBLE_STORAGE_KEY),
      PL_COLUMNS,
    );
  } catch {
    visibleColumns.value = [...PL_COLUMNS];
  }
}

function persistState() {
  try {
    localStorage.setItem(PL_STATE_STORAGE_KEY, JSON.stringify({
      columnFilters: filters.value,
      textSearch: search.value,
      currentPage: page.value,
      pageSize: pageSize.value,
      sortColumn: sortColumn.value,
      sortDirection: sortDirection.value,
    }));
  } catch {
    /* ignore storage errors */
  }
}

function persistVisibleColumns() {
  try {
    localStorage.setItem(PL_VISIBLE_STORAGE_KEY, JSON.stringify({
      visible: visibleColumns.value,
      known: [...PL_COLUMNS],
    }));
  } catch {
    /* ignore storage errors */
  }
}

function toast(message: string) {
  if (typeof win.showToast === 'function') win.showToast(message, 'error');
}

async function fetchJson(url: string): Promise<ProductLibraryResponse> {
  const resp = await fetch(url, { credentials: 'same-origin' });
  const body = (await resp.json().catch(() => ({}))) as ProductLibraryResponse;
  if (!resp.ok || body.success === false) {
    throw new Error(body.detail || body.error || ('HTTP ' + resp.status));
  }
  return body;
}

function setSyncWarning(resp: { stale?: boolean; sync_warning?: string } | null | undefined) {
  syncWarning.value = resp && resp.stale ? (resp.sync_warning || '内容可能不是最新') : '';
}

const headText = computed(() => {
  const data = meta.value;
  if (!data) return '';
  return `${data.revision} · ${data.card_count} 张卡`
    + (data.built_at ? ' · 构建于 ' + plFmtDateTime(data.built_at) : '');
});

function setSortOrder(key: string): 'ascend' | 'descend' | false {
  if (sortColumn.value !== key || !sortDirection.value) return false;
  return sortDirection.value === 'desc' ? 'descend' : 'ascend';
}

function filterOptions(key: 'product' | 'module' | 'kind') {
  return optionLabels(key);
}

/** 各列筛选项标签：产品（大写+数量）/ 种类（中文名+数量）/ 模块（层级缩进+含子节点数）。 */
function optionLabels(key: 'product' | 'module' | 'kind'): Array<{ label: string; value: string }> {
  const list = key === 'product' ? meta.value?.products
    : key === 'module' ? meta.value?.modules
      : meta.value?.kinds;
  const options = list || [];
  if (key === 'product') {
    const labels = plFilterLabels(options);
    return options.map((item) => ({ label: labels[item.value], value: item.value }));
  }
  if (key === 'kind') {
    return options.map((item) => ({ label: `${plKindLabel(item.value)}（${item.count ?? 0}）`, value: item.value }));
  }
  const labels = plModuleFilterLabels(options);
  return options.map((item) => ({ label: labels[item.value], value: item.value }));
}

function renderTitle(row: ProductLibraryCard) {
  return h('button', {
    class: 'kb-card-title kb-text-action',
    type: 'button',
    'data-knowledge-id': row.knowledge_id || '',
    'aria-controls': 'pl-drawer',
    onClick: (ev: MouseEvent) => {
      ev.stopPropagation();
      void openDetail(row.knowledge_id || '', ev.currentTarget as HTMLElement);
    },
  }, row.title || '—');
}

function renderModule(row: ProductLibraryCard) {
  const mi = plModuleInfo(row);
  return h('div', {}, [
    h('div', { class: 'pl-mod-title' }, [
      mi.title || '—',
      row.content_status === 'empty'
        ? h('span', { class: 'pl-pending' }, '待补充')
        : null,
    ]),
    mi.label && mi.label !== mi.title
      ? h('div', { class: 'pl-mod-path' }, mi.label)
      : null,
  ]);
}

function renderSource(row: ProductLibraryCard) {
  const n = Number(row.source_count) || 0;
  const text = row.source_id || '—';
  return [
    text,
    n > 1 ? ' ' : '',
    n > 1 ? h('span', { class: 'pl-more' }, `+${n - 1}`) : null,
  ];
}

function renderKind(row: ProductLibraryCard) {
  return h('span', { class: ['pl-kind', `pl-kind-${row.kind || ''}`] }, [
    h('i'),
    plKindShort(row.kind),
  ]);
}

const columns = computed<DataTableColumns<ProductLibraryCard>>(() => {
  const visible = new Set(visibleColumns.value);
  const list: DataTableColumns<ProductLibraryCard> = [];
  if (visible.has('product')) {
    list.push({
      key: 'product', title: '产品', width: '9%', sorter: true, sortOrder: setSortOrder('product'),
      filter: true, filterMultiple: true, filterOptions: filterOptions('product'),
      filterOptionValues: filters.value.product || [],
      render: (row) => h('span', { class: ['pl-pill', `pl-pill-${row.product_id || ''}`] }, (row.product_id || '').toUpperCase()),
    });
  }
  if (visible.has('module')) {
    list.push({
      key: 'module', title: '模块', width: '23%', sorter: true, sortOrder: setSortOrder('module'),
      className: 'pl-mod',
      filter: true, filterMultiple: true, filterOptions: filterOptions('module'),
      filterOptionValues: filters.value.module || [],
      render: (row) => renderModule(row),
      cellProps: (row) => ({ title: plModuleInfo(row).label }),
    });
  }
  if (visible.has('title')) {
    list.push({
      key: 'title', title: '标题', width: '26%', sorter: true, sortOrder: setSortOrder('title'),
      className: 'pl-title',
      render: (row) => renderTitle(row),
      cellProps: (row) => ({ title: row.title || '' }),
    });
  }
  if (visible.has('kind')) {
    list.push({
      key: 'kind', title: '种类', width: '11%', sorter: true, sortOrder: setSortOrder('kind'),
      filter: true, filterMultiple: true, filterOptions: filterOptions('kind'),
      filterOptionValues: filters.value.kind || [],
      render: (row) => renderKind(row),
    });
  }
  if (visible.has('source')) {
    list.push({
      key: 'source', title: '来源', width: '20%',
      className: 'pl-src',
      render: (row) => renderSource(row),
      cellProps: (row) => {
        const n = Number(row.source_count) || 0;
        const text = row.source_id || '—';
        return { title: text + (n > 1 ? ` 等 ${n} 处` : '') };
      },
    });
  }
  if (visible.has('approved_at')) {
    list.push({
      key: 'approved_at', title: '批准时间', width: '11%', sorter: true, sortOrder: setSortOrder('approved_at'),
      className: 'pl-date',
      render: (row) => plFmtDate(row.approved_at),
    });
  }
  return list;
});

const pagination = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  itemCount: total.value,
  showSizePicker: true,
  pageSizes: PL_PAGE_SIZES.map((value) => ({ label: `${value} 条/页`, value })),
  pageSlot: 5,
  prefix: () => paginationPrefix(),
  'onUpdate:page': (value: number) => onPageChange(value),
  'onUpdate:pageSize': (value: number) => onPageSizeChange(value),
}));

function paginationPrefix(): string {
  const count = total.value;
  if (!count) return '共 0 条';
  const size = pageSize.value;
  const current = page.value;
  return `第 ${(current - 1) * size + 1}–${Math.min(current * size, count)} 条，共 ${count} 条`;
}

const filterCount = computed(() => {
  const cols = Object.values(filters.value).filter((values) =>
    Array.isArray(values) && values.length > 0).length;
  return cols + (search.value ? 1 : 0);
});

const showClearFilters = computed(() => filterCount.value > 0 || !!sortColumn.value || page.value > 1);

const filterChips = computed(() => {
  const chips: Array<{ key: 'product' | 'module' | 'kind'; label: string }> = [];
  for (const key of ['product', 'module', 'kind'] as const) {
    const values = filters.value[key] || [];
    if (!values.length) continue;
    const labels: Record<string, string> = {};
    for (const item of optionLabels(key)) labels[item.value] = item.label;
    const summary = values.map((v) => labels[v] || v).join('、');
    chips.push({ key, label: `${PL_COLUMN_LABELS[key]}：${summary}` });
  }
  return chips;
});

function removeColumnFilter(key: 'product' | 'module' | 'kind') {
  const next = { ...filters.value };
  delete next[key];
  filters.value = next;
  page.value = 1;
  persistState();
  void loadCards();
}

const columnOptions = computed(() =>
  PL_COLUMNS.map((key) => ({ key, label: PL_COLUMN_LABELS[key] })));

function onPageChange(value: number) {
  if (!value || value === page.value) return;
  page.value = value;
  persistState();
  void loadCards();
}

function onPageSizeChange(value: number) {
  if (!value || !PL_PAGE_SIZES.includes(value)) return;
  pageSize.value = value;
  page.value = 1;
  persistState();
  void loadCards();
}

function onSorterChange(sortState: unknown) {
  const state = Array.isArray(sortState) ? sortState[0] : sortState;
  const key = state && typeof state === 'object' && 'columnKey' in state
    ? String((state as { columnKey?: unknown }).columnKey)
    : '';
  if (!key) return;
  if (sortColumn.value === key) {
    sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc';
  } else {
    sortColumn.value = key;
    sortDirection.value = 'asc';
  }
  page.value = 1;
  persistState();
  void loadCards();
}

function onFiltersChange(next: unknown) {
  const result: Record<string, string[]> = {};
  if (next && typeof next === 'object' && !Array.isArray(next)) {
    for (const key of ['product', 'module', 'kind'] as const) {
      const raw = (next as Record<string, unknown>)[key];
      if (Array.isArray(raw)) {
        const values = raw.map(String).filter(Boolean);
        if (values.length) result[key] = values;
      } else if (typeof raw === 'string' && raw) {
        result[key] = [raw];
      }
    }
  }
  filters.value = result;
  page.value = 1;
  persistState();
  void loadCards();
}

function clearAllFilters() {
  if (searchTimer) {
    window.clearTimeout(searchTimer);
    searchTimer = undefined;
  }
  filters.value = {};
  search.value = '';
  searchInput.value = '';
  sortColumn.value = null;
  sortDirection.value = null;
  page.value = 1;
  persistState();
  void loadCards();
}

function scheduleSearch() {
  if (searchTimer) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    searchTimer = undefined;
    applySearch();
  }, 800);
}

function applySearch() {
  search.value = searchInput.value;
  page.value = 1;
  persistState();
  void loadCards();
}

function onSearchInput(value: string) {
  searchInput.value = value;
  if (searchComposing) return;
  scheduleSearch();
}

function onSearchKeydown(ev: KeyboardEvent) {
  if (ev.key !== 'Enter' || ev.isComposing) return;
  if (searchTimer) {
    window.clearTimeout(searchTimer);
    searchTimer = undefined;
  }
  applySearch();
}

function onSearchCompositionStart() {
  searchComposing = true;
}

function onSearchCompositionEnd() {
  searchComposing = false;
  scheduleSearch();
}

function onVisibleColumnsChange(value: Array<string | number>) {
  const picked = value.map(String);
  const next = PL_COLUMNS.filter((key) => picked.includes(key));
  if (!next.length) {
    if (typeof win.showToast === 'function') win.showToast('至少保留一列', 'info');
    return;
  }
  visibleColumns.value = next;
  persistVisibleColumns();
}

function rowProps(row: ProductLibraryCard) {
  return {
    onClick: (ev: MouseEvent) => {
      const target = ev.target as HTMLElement;
      const tag = (target.tagName || '').toUpperCase();
      if (['INPUT', 'BUTTON', 'A', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      if (target.closest('.n-popover') || target.closest('.n-data-table-filter') || target.closest('.n-data-table-sorter')) return;
      const tr = target.closest('tr');
      const trigger = tr ? (tr.querySelector('.kb-card-title') as HTMLElement | null) : null;
      void openDetail(row.knowledge_id || '', trigger);
    },
  };
}

async function loadCards() {
  const version = ++listVersion;
  loading.value = true;
  const qs = plBuildCardsQuery({
    page: page.value,
    limit: pageSize.value,
    search: search.value,
    sortColumn: sortColumn.value,
    sortDirection: sortDirection.value,
    filters: filters.value,
  });
  try {
    const body = await fetchJson(`${PL_API}/cards?${qs.toString()}`);
    if (version !== listVersion) return;
    setSyncWarning(body);
    rows.value = Array.isArray(body.data) ? body.data : [];
    total.value = Number(body.total) || 0;
  } catch (e) {
    if (version !== listVersion) return;
    toast('加载产品知识卡失败：' + (e instanceof Error ? e.message : String(e)));
    rows.value = [];
    total.value = 0;
  } finally {
    if (version === listVersion) loading.value = false;
  }
}

async function loadPage() {
  closeDetail();
  pageError.value = '';
  loading.value = true;
  const request = ++metaRequest;
  try {
    const body = await fetchJson(`${PL_API}/overview`);
    if (request !== metaRequest) return;
    meta.value = body as ProductLibraryMeta;
    setSyncWarning(body);
    initialized.value = true;
    await loadCards();
  } catch (e) {
    if (request !== metaRequest) return;
    initialized.value = false;
    loading.value = false;
    pageError.value = e instanceof Error ? e.message : String(e);
  }
}

async function refresh() {
  closeDetail();
  if (!initialized.value) {
    await loadPage();
    return;
  }
  try {
    const body = await fetchJson(`${PL_API}/overview`);
    meta.value = body as ProductLibraryMeta;
    setSyncWarning(body);
    await loadCards();
  } catch (e) {
    toast('刷新产品知识库失败：' + (e instanceof Error ? e.message : String(e)));
  }
}

function initProduct() {
  detailKey = null;
  closeDetail();
  void loadPage();
}

// ---------- 详情抽屉 ----------

async function openDetail(kid: string, trigger: HTMLElement | null) {
  if (!kid) return;
  detailKey = kid;
  detailTrigger = trigger;
  detailTitle.value = '加载中…';
  detailKid.value = kid;
  detailCard.value = null;
  detailError.value = '';
  detailLoading.value = true;
  detailOpen.value = true;
  await nextTick();
  const closeBtn = document.querySelector('#pl-drawer .pl-drawer-head button') as HTMLElement | null;
  closeBtn?.focus();
  try {
    const body = await fetchJson(`${PL_API}/cards/${encodeURIComponent(kid)}`);
    if (detailKey !== kid) return;
    const card = body.card;
    if (!card) throw new Error('响应缺少 card');
    setSyncWarning(body);
    detailCard.value = card;
    detailTitle.value = card.title || '(无标题)';
    detailKid.value = card.knowledge_id || '';
    detailLoading.value = false;
  } catch (e) {
    if (detailKey !== kid) return;
    detailError.value = e instanceof Error ? e.message : String(e);
    detailLoading.value = false;
  }
}

function closeDetail() {
  detailKey = null;
  detailOpen.value = false;
  const trigger = detailTrigger;
  detailTrigger = null;
  if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
}

function onEscape(ev: KeyboardEvent) {
  if (ev.key === 'Escape' && detailKey) closeDetail();
}

const detailMeta = computed(() =>
  detailCard.value ? plDetailMeta(detailCard.value) : []);

const scopeText = computed(() =>
  detailCard.value ? plScopeText(detailCard.value) : '');

const statements = computed(() =>
  Array.isArray(detailCard.value?.source_statements) ? detailCard.value!.source_statements! : []);

const refs = computed(() =>
  Array.isArray(detailCard.value?.source_refs) ? detailCard.value!.source_refs! : []);

const derivedClaims = computed(() =>
  Array.isArray(detailCard.value?.derived_claims) ? detailCard.value!.derived_claims! : []);

const knowledgeGaps = computed(() =>
  Array.isArray(detailCard.value?.knowledge_gaps) ? detailCard.value!.knowledge_gaps! : []);

const rawJson = computed(() =>
  detailCard.value ? JSON.stringify(detailCard.value, null, 2) : '');

// ---------- 与经验库共享的标签/刷新桥 ----------

function switchKbTab(name: string) {
  const exp = document.getElementById('kb-panel-experience');
  const prod = document.getElementById('kb-panel-product');
  if (!exp || !prod) return;
  const isProduct = name === 'product';
  exp.style.display = isProduct ? 'none' : '';
  prod.style.display = isProduct ? '' : 'none';
  const tabExp = document.getElementById('kb-tab-experience');
  const tabProd = document.getElementById('kb-tab-product');
  tabExp?.classList.toggle('active', !isProduct);
  tabProd?.classList.toggle('active', isProduct);
  tabExp?.setAttribute('aria-pressed', String(!isProduct));
  tabProd?.setAttribute('aria-pressed', String(isProduct));
  if (isProduct) {
    if (!initialized.value) initProduct();
    else void refresh();
  } else {
    closeDetail();
  }
}

function kbRefresh() {
  const prod = document.getElementById('kb-panel-product');
  if (prod && prod.style.display !== 'none') return refresh();
  if (typeof win.loadElFileTree === 'function') return win.loadElFileTree();
  return undefined;
}

function destroyProductLibraryPage() {
  closeDetail();
  initialized.value = false;
}

restoreState();

onMounted(() => {
  win.switchKbTab = switchKbTab;
  win.kbRefresh = kbRefresh;
  win.destroyProductLibraryPage = destroyProductLibraryPage;
  win.plCloseDetail = closeDetail;
  document.addEventListener('keydown', onEscape);
});

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onEscape);
  if (searchTimer) window.clearTimeout(searchTimer);
  metaRequest++;
  listVersion++;
  if (win.switchKbTab === switchKbTab) delete win.switchKbTab;
  if (win.kbRefresh === kbRefresh) delete win.kbRefresh;
  if (win.destroyProductLibraryPage === destroyProductLibraryPage) delete win.destroyProductLibraryPage;
  if (win.plCloseDetail === closeDetail) delete win.plCloseDetail;
});
</script>

<template>
  <div class="product-library-panel">
    <div class="kb-panel-top kb-product-header">
      <h2>已发布知识卡</h2>
      <span id="pl-head" class="kb-muted">{{ headText }}</span>
    </div>
    <div id="pl-sync-warning">
      <div v-if="syncWarning" class="pl-warn">⚠️ {{ syncWarning }}</div>
    </div>

    <div id="pl-table">
      <div v-if="pageError" class="loading" style="padding:10px;color:var(--r)">
        产品知识库加载失败：{{ pageError }}
      </div>
      <div v-else-if="!meta" class="loading" style="padding:10px">
        <NSpin size="small" />
      </div>
      <template v-else>
        <div class="pl-toolbar">
          <div
            class="pl-search-wrap"
            @keydown="onSearchKeydown"
            @compositionstart="onSearchCompositionStart"
            @compositionend="onSearchCompositionEnd"
          >
            <NInput
              :value="searchInput"
              size="small"
              placeholder="搜索列表"
              :input-props="{ 'aria-label': '搜索列表', autocomplete: 'off' }"
              @update:value="onSearchInput"
            />
          </div>
          <div class="pl-toolbar-actions">
            <NPopover trigger="click" placement="bottom-end">
              <template #trigger>
                <NButton size="small">列设置</NButton>
              </template>
              <div class="pl-col-picker">
                <strong>选择显示列</strong>
                <NCheckboxGroup :value="visibleColumns" @update:value="onVisibleColumnsChange">
                  <div class="pl-col-picker-list">
                    <NCheckbox
                      v-for="col in columnOptions"
                      :key="col.key"
                      :value="col.key"
                      :label="col.label"
                    />
                  </div>
                </NCheckboxGroup>
              </div>
            </NPopover>
            <NButton
              v-if="showClearFilters"
              size="small"
              @click="clearAllFilters"
            >清除筛选{{ filterCount ? ` (${filterCount})` : '' }}</NButton>
          </div>
        </div>
        <div v-if="filterChips.length" class="pl-filter-chips" aria-label="已选筛选条件">
          <NTag
            v-for="chip in filterChips"
            :key="chip.key"
            size="small"
            closable
            :aria-label="`移除筛选 ${chip.label}`"
            :title="chip.label"
            @close="removeColumnFilter(chip.key)"
          >{{ chip.label }}</NTag>
        </div>

        <NDataTable
          class="pl-data-table"
          :columns="columns"
          :data="rows"
          :row-key="(row: ProductLibraryCard) => row.knowledge_id || ''"
          :pagination="pagination"
          :remote="true"
          :loading="loading"
          :row-props="rowProps"
          :bordered="false"
          :single-line="false"
          size="small"
          flex-height
          @update:sorter="onSorterChange"
          @update:filters="onFiltersChange"
        />
      </template>
    </div>

    <Teleport to="body">
      <div
        id="pl-mask"
        class="pl-mask"
        :class="{ show: detailOpen }"
        @click="closeDetail"
      ></div>
      <aside
        id="pl-drawer"
        class="pl-drawer"
        :class="{ show: detailOpen }"
        :aria-hidden="detailOpen ? 'false' : 'true'"
      >
      <div class="pl-drawer-head">
        <div style="min-width:0">
          <h2 id="pl-d-title">{{ detailTitle }}</h2>
          <div id="pl-d-kid" class="pl-kid">{{ detailKid }}</div>
        </div>
        <NButton size="small" @click="closeDetail">关闭</NButton>
      </div>
      <div id="pl-d-body" class="pl-drawer-body">
        <div v-if="detailLoading" class="loading" style="padding:10px">
          <NSpin size="small" />
        </div>
        <div v-else-if="detailError" class="loading" style="padding:10px;color:var(--r)">
          加载失败：{{ detailError }}
        </div>
        <template v-else-if="detailCard">
          <div class="pl-meta-grid">
            <div v-for="item in detailMeta" :key="item.label" class="pl-meta">
              <div class="pl-meta-label">{{ item.label }}</div>
              <div class="pl-meta-value">{{ item.value }}</div>
            </div>
          </div>
          <div class="pl-section">
            <h3>适用范围</h3>
            <div class="pl-muted">{{ scopeText }}</div>
          </div>
          <div class="pl-section">
            <h3>知识陈述 <span class="pl-count">{{ statements.length }} 段 · 白皮书原文</span></h3>
            <template v-if="statements.length">
              <div v-for="(s, idx) in statements" :key="idx" class="pl-stmt">{{ plStmtText(s) }}</div>
            </template>
            <div v-else class="pl-muted">无</div>
          </div>
          <div class="pl-section">
            <h3>来源引用 <span class="pl-count">{{ refs.length }} 处</span></h3>
            <template v-if="refs.length">
              <div v-for="(r, idx) in refs" :key="idx" class="pl-ref">
                <span class="pl-loc">{{ r.locator || '—' }}</span>
                <span class="pl-muted"> · {{ r.source_id || '' }} · 文档版本 {{ r.document_version || '—' }}</span>
              </div>
            </template>
            <div v-else class="pl-muted">无</div>
          </div>
          <div class="pl-section">
            <h3>派生结论</h3>
            <template v-if="derivedClaims.length">
              <div v-for="(s, idx) in derivedClaims" :key="idx" class="pl-stmt">{{ plStmtText(s) }}</div>
            </template>
            <div v-else class="pl-muted">无</div>
          </div>
          <div class="pl-section">
            <h3>知识缺口</h3>
            <template v-if="knowledgeGaps.length">
              <div v-for="(s, idx) in knowledgeGaps" :key="idx" class="pl-stmt">{{ plStmtText(s) }}</div>
            </template>
            <div v-else class="pl-muted">无</div>
          </div>
          <details class="pl-raw">
            <summary>原始卡片 JSON</summary>
            <pre>{{ rawJson }}</pre>
          </details>
        </template>
      </div>
      </aside>
    </Teleport>
  </div>
</template>

<style scoped>
.product-library-panel {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}
#pl-table {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.pl-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
  margin-bottom: 8px;
}
.pl-search-wrap {
  width: 220px;
  max-width: 100%;
}
.pl-toolbar-actions {
  margin-inline-start: auto;
  display: flex;
  align-items: center;
  gap: 8px;
}
.pl-filter-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  flex: none;
  margin-bottom: 10px;
}
.pl-col-picker {
  min-width: 180px;
}
.pl-col-picker strong {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
}
.pl-col-picker-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.pl-data-table {
  flex: 1;
  min-height: 0;
}
</style>
