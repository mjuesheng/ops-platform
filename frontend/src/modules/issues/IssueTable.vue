<script setup lang="ts">
/**
 * 问题列表表格（团队视图与仓库视图共用）。
 *
 * 数据：IssueRow（团队 issue / 仓库 issue 由 issueModel 归一）。
 * 交互：状态、标签、关键词筛选（表格内），分页用 naive-ui 客户端分页；
 * 标题/作者列省略号悬浮显示全文；展开行查看描述；操作列外链 GitLab / 同步到其它仓库。
 */
import { computed, h, onBeforeUnmount, ref, shallowRef, watch, type VNode } from 'vue';
import {
  NButton,
  NDataTable,
  NEmpty,
  NFlex,
  NInput,
  NSelect,
  NTag,
  type DataTableColumns,
  type DataTableRowKey,
} from 'naive-ui';
import { collectLabels, filterIssueRows, formatDateTimeText, type IssueRow } from './issueModel';
import { renderIssueMarkdown } from './issueMarkdown';

const props = withDefaults(
  defineProps<{
    rows: IssueRow[];
    loading?: boolean;
    emptyText?: string;
    showRepo?: boolean;
    initialState?: 'all' | 'opened' | 'closed';
    /** 行内没有 description 时展开行按需加载（团队列表 lean 模式） */
    loadDescription?: (row: IssueRow) => Promise<string>;
  }>(),
  {
    loading: false,
    emptyText: '暂无 Issue',
    showRepo: true,
    initialState: 'all',
  },
);

const emit = defineEmits<{
  view: [row: IssueRow];
  sync: [row: IssueRow];
}>();

const stateFilter = ref<'all' | 'opened' | 'closed'>(props.initialState);
const labelFilter = ref('all');
const keyword = ref('');
const page = ref(1);
const pageSize = ref(10);

// 展开行描述缓存（按 row.key）：列表接口不返回 description 时展开后按需拉取
const expandedKeys = shallowRef<DataTableRowKey[]>([]);
const detailMap = shallowRef<Record<string, string>>({});
const detailLoading = shallowRef<Record<string, boolean>>({});
let alive = true;

function detailState(row: IssueRow): { text: string; loading: boolean } {
  if (row.description) return { text: row.description, loading: false };
  const key = row.key;
  if (detailLoading.value[key]) return { text: '', loading: true };
  const cached = detailMap.value[key];
  if (cached !== undefined) return { text: cached, loading: false };
  return { text: '', loading: false };
}

async function ensureDetail(key: string) {
  if (detailMap.value[key] !== undefined || detailLoading.value[key]) return;
  const row = props.rows.find((item) => item.key === key);
  if (!row || row.description || !props.loadDescription) return;
  detailLoading.value = { ...detailLoading.value, [key]: true };
  try {
    const text = await props.loadDescription(row);
    if (!alive) return;
    detailMap.value = { ...detailMap.value, [key]: text || '' };
  } catch {
    if (!alive) return;
    detailMap.value = { ...detailMap.value, [key]: '' };
  } finally {
    if (alive) {
      const next = { ...detailLoading.value };
      delete next[key];
      detailLoading.value = next;
    }
  }
}

watch(
  expandedKeys,
  (keys) => {
    for (const key of keys) void ensureDetail(String(key));
  },
  { flush: 'post' },
);

onBeforeUnmount(() => {
  alive = false;
});

watch(
  () => props.initialState,
  (value) => {
    stateFilter.value = value;
    page.value = 1;
  },
);
watch(
  () => props.rows,
  () => {
    page.value = 1;
  },
);

const labels = computed(() => collectLabels(props.rows));

const stateOptions = [
  { label: '全部状态', value: 'all' },
  { label: '开启', value: 'opened' },
  { label: '关闭', value: 'closed' },
];

const labelOptions = computed(() => [
  { label: '全部标签', value: 'all' },
  ...labels.value.map((label) => ({ label, value: label })),
]);

const filteredRows = computed(() =>
  filterIssueRows(props.rows, {
    state: stateFilter.value === 'all' ? '' : stateFilter.value,
    label: labelFilter.value === 'all' ? '' : labelFilter.value,
    keyword: keyword.value,
  }),
);

const hasActiveFilters = computed(
  () => stateFilter.value !== 'all' || labelFilter.value !== 'all' || !!keyword.value.trim(),
);

function clearFilters() {
  stateFilter.value = 'all';
  labelFilter.value = 'all';
  keyword.value = '';
  page.value = 1;
}

const pagination = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  showSizePicker: true,
  pageSizes: [10, 20, 50].map((value) => ({ label: `${value} 条/页`, value })),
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

function stateTagType(state: string): 'success' | 'error' | 'default' {
  if (state === 'opened') return 'success';
  if (state === 'closed') return 'error';
  return 'default';
}

function stateTagText(state: string): string {
  if (state === 'opened') return '开启';
  if (state === 'closed') return '关闭';
  return state || '未知';
}

function renderDetail(row: IssueRow): VNode {
  const state = detailState(row);
  let body: VNode;
  if (state.loading) {
    body = h('div', { class: 'issues-row-detail-text' }, '正在加载描述…');
  } else {
    const markdownHtml = renderIssueMarkdown(state.text);
    body = markdownHtml
      ? h('div', { class: 'issues-row-detail-text is-md', innerHTML: markdownHtml })
      : h('div', { class: 'issues-row-detail-text' }, state.text || '（无描述）');
  }
  return h('div', { class: 'issues-row-detail' }, [
    body,
    h(
      'div',
      { class: 'issues-row-detail-meta' },
      [
        `仓库：${row.repoName}`,
        row.repoProject ? `项目：${row.repoProject}` : '',
        `创建人：${row.authorName}${row.author && row.author !== row.authorName ? `（${row.author}）` : ''}`,
        `创建时间：${formatDateTimeText(row.createdAt) || '—'}`,
      ]
        .filter(Boolean)
        .join(' · '),
    ),
  ]);
}

const columns = computed<DataTableColumns<IssueRow>>(() => {
  const list: DataTableColumns<IssueRow> = [
    {
      type: 'expand',
      renderExpand: renderDetail,
    },
    {
      title: '#',
      key: 'iid',
      width: 78,
      align: 'center',
      render: (row) => h('span', { class: 'issues-iid' }, `#${row.iid}`),
    },
  ];
  if (props.showRepo) {
    list.push({
      title: '仓库',
      key: 'repoName',
      width: 140,
      ellipsis: { tooltip: true },
      render: (row) => row.repoName || '—',
    });
  }
  list.push({
    title: '标题',
    key: 'title',
    minWidth: 240,
    ellipsis: { tooltip: true },
    render: (row) =>
      h('span', { class: 'issues-title-cell' }, [
        row.team ? h(NTag, { size: 'tiny', bordered: false, type: 'success' }, { default: () => '团队' }) : null,
        h('span', { class: 'issues-title-text' }, row.title || '（无标题）'),
      ]),
  });
  list.push(
    {
      title: '状态',
      key: 'state',
      width: 88,
      align: 'center',
      render: (row) =>
        h(NTag, { size: 'small', bordered: false, type: stateTagType(row.state) }, {
          default: () => stateTagText(row.state),
        }),
    },
    {
      title: '标签',
      key: 'labels',
      width: 200,
      render: (row) => {
        if (!row.labels.length) return h('span', { class: 'issues-cell-muted' }, '—');
        const shown = row.labels.slice(0, 3);
        return h('span', { class: 'issues-tags', title: row.labels.join('、') }, [
          ...shown.map((label) =>
            h(NTag, { size: 'small', bordered: false }, { default: () => label }),
          ),
          row.labels.length > shown.length
            ? h(NTag, { size: 'small', bordered: false, type: 'info' }, {
                default: () => `+${row.labels.length - shown.length}`,
              })
            : null,
        ]);
      },
    },
    {
      title: '创建人',
      key: 'authorName',
      width: 120,
      ellipsis: { tooltip: true },
      render: (row) => row.authorName || '—',
    },
    {
      title: '创建时间',
      key: 'createdAt',
      width: 150,
      render: (row) => formatDateTimeText(row.createdAt) || '—',
    },
    {
      title: '操作',
      key: 'actions',
      width: 124,
      align: 'center',
      render: (row) =>
        h(NFlex, { justify: 'center', size: 4 }, {
          default: () => [
            h(
              NButton,
              {
                size: 'small',
                text: true,
                type: 'primary',
                disabled: !row.webUrl,
                onClick: () => emit('view', row),
              },
              { default: () => '查看' },
            ),
            h(
              NButton,
              {
                size: 'small',
                text: true,
                onClick: () => emit('sync', row),
              },
              { default: () => '同步' },
            ),
          ],
        }),
    },
  );
  return list;
});
</script>

<template>
  <div class="issues-table">
    <NFlex class="issues-table-toolbar" align="center" justify="space-between" :size="[8, 10]" wrap>
      <NFlex align="center" :size="8" wrap>
        <NSelect
          v-model:value="stateFilter"
          :options="stateOptions"
          size="small"
          class="issues-filter-select"
          aria-label="按状态筛选"
          @update:value="page = 1"
        />
        <NSelect
          v-model:value="labelFilter"
          :options="labelOptions"
          size="small"
          class="issues-filter-select"
          aria-label="按标签筛选"
          @update:value="page = 1"
        />
        <NInput
          v-model:value="keyword"
          size="small"
          clearable
          placeholder="搜索标题 / 作者"
          class="issues-filter-input"
          :input-props="{ 'aria-label': '搜索 Issue' }"
          @update:value="page = 1"
        />
        <NButton v-if="hasActiveFilters" size="small" @click="clearFilters">清除筛选</NButton>
      </NFlex>
      <span class="issues-table-count">筛选后 {{ filteredRows.length }} / {{ rows.length }} 条</span>
    </NFlex>

    <NDataTable
      v-if="filteredRows.length"
      class="issues-data-table"
      :columns="columns"
      :data="filteredRows"
      :row-key="(row: IssueRow) => row.key"
      v-model:expanded-row-keys="expandedKeys"
      :pagination="pagination"
      :loading="loading"
      :bordered="false"
      :single-line="false"
      size="small"
      :scroll-x="1080"
    />
    <NEmpty v-else :description="rows.length ? '无匹配的 Issue' : emptyText" class="issues-table-empty" />
  </div>
</template>

<style scoped>
.issues-table-toolbar {
  margin-bottom: 10px;
}
.issues-filter-select {
  width: 132px;
}
.issues-filter-input {
  width: 200px;
}
.issues-table-count {
  font-size: var(--fs-12, 12px);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.issues-data-table {
  min-width: 0;
}
.issues-row-detail {
  padding: 4px 2px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.issues-row-detail-text {
  white-space: pre-wrap;
  word-break: break-word;
  line-height: 1.6;
  color: var(--text);
  font-size: var(--fs-13, 13px);
}
.issues-row-detail-text.is-md {
  white-space: normal;
}
.issues-row-detail-text.is-md :deep(p),
.issues-row-detail-text.is-md :deep(ul),
.issues-row-detail-text.is-md :deep(ol),
.issues-row-detail-text.is-md :deep(pre),
.issues-row-detail-text.is-md :deep(blockquote),
.issues-row-detail-text.is-md :deep(table) {
  margin: 0 0 6px;
}
.issues-row-detail-text.is-md :deep(h3),
.issues-row-detail-text.is-md :deep(h4),
.issues-row-detail-text.is-md :deep(h5),
.issues-row-detail-text.is-md :deep(h6) {
  margin: 8px 0 4px;
  font-size: var(--fs-13, 13px);
  font-weight: var(--fw-semibold, 600);
  color: var(--text);
  line-height: 1.4;
}
.issues-row-detail-text.is-md :deep(> :first-child) {
  margin-top: 0;
}
.issues-row-detail-text.is-md :deep(> :last-child) {
  margin-bottom: 0;
}
.issues-row-detail-text.is-md :deep(ul),
.issues-row-detail-text.is-md :deep(ol) {
  padding-left: 20px;
}
.issues-row-detail-text.is-md :deep(a) {
  color: var(--accent);
  text-decoration: underline;
}
.issues-row-detail-text.is-md :deep(code) {
  padding: 1px 4px;
  border-radius: var(--radius-sm, 4px);
  background: var(--hover);
  font-size: var(--fs-12, 12px);
}
.issues-row-detail-text.is-md :deep(pre) {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  overflow-x: auto;
  font-size: var(--fs-12, 12px);
  line-height: 1.5;
  white-space: pre;
}
.issues-row-detail-text.is-md :deep(pre code) {
  padding: 0;
  background: transparent;
}
.issues-row-detail-text.is-md :deep(blockquote) {
  padding: 2px 10px;
  border-left: 3px solid var(--border);
  color: var(--muted);
}
.issues-row-detail-text.is-md :deep(table) {
  border-collapse: collapse;
  font-size: var(--fs-12, 12px);
}
.issues-row-detail-text.is-md :deep(th),
.issues-row-detail-text.is-md :deep(td) {
  padding: 4px 8px;
  border: 1px solid var(--border);
  text-align: left;
}
.issues-row-detail-text.is-md :deep(th) {
  background: var(--hover);
}
.issues-row-detail-text.is-md :deep(hr) {
  margin: 8px 0;
  border: 0;
  border-top: 1px solid var(--border);
}
.issues-row-detail-meta {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
  line-height: 1.6;
}
.issues-iid {
  font-variant-numeric: tabular-nums;
  color: var(--muted);
}
.issues-title-cell {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
}
.issues-title-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.issues-tags {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.issues-cell-muted {
  color: var(--muted);
}
.issues-table-empty {
  padding: 18px 0;
}
</style>
