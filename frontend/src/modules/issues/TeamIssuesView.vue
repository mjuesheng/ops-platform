<script setup lang="ts">
/**
 * 团队问题列表视图（问题管理 · 团队列表）。
 *
 * 数据：团队 issue 已由 IssuePage 归一为 IssueRow（含成员提交过滤后的结果）。
 * 分组：按创建人 / 按仓库 / 不分组；每组展示数量与开闭状态，组内表格支持筛选与分页。
 * 过滤：按创建人分组时支持人员过滤，按仓库分组时支持仓库过滤（不分组时不显示）。
 * 交互：查看跳转 GitLab、同步到其它仓库（向上抛出事件）。
 */
import { computed, ref, watch } from 'vue';
import { NButton, NCard, NEmpty, NFlex, NSelect, NTag } from 'naive-ui';
import { ChevronDown, ChevronRight } from 'lucide-vue-next';
import IssueTable from './IssueTable.vue';
import {
  collectGroupOptions,
  filterRowsByGroup,
  groupIssueRows,
  type IssueGroup,
  type IssueRow,
  type TeamGroupBy,
} from './issueModel';

const props = withDefaults(
  defineProps<{
    rows: IssueRow[];
    loading?: boolean;
    source?: string;
    warning?: string;
    /** 行内没有 description 时按需加载（展开行用） */
    loadDescription?: (row: IssueRow) => Promise<string>;
  }>(),
  {
    loading: false,
    source: '',
    warning: '',
  },
);

const emit = defineEmits<{
  view: [row: IssueRow];
  sync: [row: IssueRow];
  refresh: [];
  'open-settings': [];
}>();

const groupBy = ref<TeamGroupBy>('author');
const groupFilter = ref('all');

// 分组默认折叠：只挂载已展开分组的表格，避免一次渲染全部人员/仓库分组的表格
const expandedGroups = ref<Record<string, boolean>>({});

function isExpanded(name: string): boolean {
  return !!expandedGroups.value[name];
}

function toggleGroup(name: string) {
  expandedGroups.value = { ...expandedGroups.value, [name]: !expandedGroups.value[name] };
}

const groupOptions = [
  { label: '按创建人分组', value: 'author' },
  { label: '按仓库分组', value: 'repo' },
  { label: '不分组', value: 'none' },
];

const filterField = computed<'author' | 'repo' | null>(() => {
  if (groupBy.value === 'author') return 'author';
  if (groupBy.value === 'repo') return 'repo';
  return null;
});

const filterPlaceholder = computed(() => (groupBy.value === 'author' ? '全部人员' : '全部仓库'));

const filterOptions = computed(() => {
  if (!filterField.value) return [];
  return [
    { label: filterPlaceholder.value, value: 'all' },
    ...collectGroupOptions(props.rows, groupBy.value).map((name) => ({ label: name, value: name })),
  ];
});

const filterActive = computed(() => filterField.value !== null && groupFilter.value !== 'all');

const filteredRows = computed(() =>
  filterRowsByGroup(props.rows, groupBy.value, filterActive.value ? groupFilter.value : ''),
);

const groups = computed<IssueGroup[]>(() => groupIssueRows(filteredRows.value, groupBy.value));

watch(
  groups,
  (list) => {
    if (list.some((group) => expandedGroups.value[group.name])) return;
    const first = list[0]?.name;
    if (first) expandedGroups.value = { ...expandedGroups.value, [first]: true };
  },
  { immediate: true },
);

watch(groupBy, () => {
  groupFilter.value = 'all';
});

watch(filterOptions, (options) => {
  if (groupFilter.value === 'all') return;
  if (!options.some((option) => option.value === groupFilter.value)) groupFilter.value = 'all';
});

function sourceLabel(source: string): string {
  const map: Record<string, string> = {
    db: '来自本地数据库',
    'db-empty': '数据库暂无数据',
    'memory-cache': '来自内存缓存',
    'gitlab-fresh': '刚从 GitLab 同步',
  };
  return map[source] || '';
}
</script>

<template>
  <div class="issues-team-view">
    <NFlex class="issues-team-toolbar" align="center" justify="space-between" :size="[8, 10]" wrap>
      <NFlex align="center" :size="8" wrap>
        <NSelect
          v-model:value="groupBy"
          :options="groupOptions"
          size="small"
          class="issues-group-select"
          aria-label="团队列表分组方式"
        />
        <NSelect
          v-if="filterField"
          v-model:value="groupFilter"
          :options="filterOptions"
          size="small"
          class="issues-group-filter-select"
          :aria-label="filterField === 'author' ? '按创建人过滤' : '按仓库过滤'"
        />
        <NTag v-if="sourceLabel(source)" size="small" :bordered="false" type="info">
          {{ sourceLabel(source) }}
        </NTag>
        <NTag v-if="warning" size="small" :bordered="false" type="warning">{{ warning }}</NTag>
      </NFlex>
      <NFlex align="center" :size="8">
        <span class="issues-team-count">
          <template v-if="filterActive">筛选后 {{ filteredRows.length }} / {{ rows.length }} 条</template>
          <template v-else>共 {{ filteredRows.length }} 条</template>
          · {{ groups.length }} 个分组
        </span>
        <NButton size="small" @click="emit('refresh')">刷新</NButton>
      </NFlex>
    </NFlex>

    <NEmpty v-if="!rows.length" description="暂无团队 Issue，可点击「同步 GitLab」拉取数据" class="issues-team-empty">
      <template #extra>
        <NButton size="small" type="primary" @click="emit('open-settings')">先配置团队人员</NButton>
      </template>
    </NEmpty>

    <NEmpty
      v-else-if="filterActive && !filteredRows.length"
      description="没有符合筛选条件的分组"
      class="issues-team-empty"
    >
      <template #extra>
        <NButton size="small" @click="groupFilter = 'all'">清除筛选</NButton>
      </template>
    </NEmpty>

    <template v-else>
      <NCard
        v-for="group in groups"
        :key="group.name"
        class="issues-group-card"
        size="small"
        :content-style="{ padding: '0' }"
        :header-style="{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }"
      >
        <template #header>
          <div
            class="issues-group-head"
            role="button"
            tabindex="0"
            :aria-expanded="isExpanded(group.name)"
            :aria-label="`${group.name} 分组，${isExpanded(group.name) ? '收起' : '展开'}`"
            :title="isExpanded(group.name) ? '点击收起分组' : '点击展开分组'"
            @click="toggleGroup(group.name)"
            @keyup.enter="toggleGroup(group.name)"
            @keyup.space.prevent="toggleGroup(group.name)"
          >
            <ChevronDown v-if="isExpanded(group.name)" :size="16" aria-hidden="true" class="issues-group-arrow" />
            <ChevronRight v-else :size="16" aria-hidden="true" class="issues-group-arrow" />
            <NFlex align="center" :size="8" wrap>
              <span class="issues-group-name">{{ group.name }}</span>
              <NTag size="small" :bordered="false">{{ group.total }} 条</NTag>
              <NTag v-if="group.open" size="small" :bordered="false" type="success">开启 {{ group.open }}</NTag>
              <NTag v-if="group.closed" size="small" :bordered="false" type="error">关闭 {{ group.closed }}</NTag>
            </NFlex>
          </div>
        </template>
        <div v-if="isExpanded(group.name)" class="issues-group-body">
          <IssueTable
            :rows="group.rows"
            :loading="loading"
            :empty-text="'该分组暂无 Issue'"
            :load-description="loadDescription"
            @view="(row: IssueRow) => emit('view', row)"
            @sync="(row: IssueRow) => emit('sync', row)"
          />
        </div>
      </NCard>
    </template>
  </div>
</template>

<style scoped>
.issues-team-toolbar {
  margin-bottom: 12px;
}
.issues-group-select {
  width: 148px;
}
.issues-group-filter-select {
  width: 160px;
}
.issues-team-count {
  font-size: var(--fs-12, 12px);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.issues-group-card {
  margin-bottom: 12px;
}
.issues-group-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  cursor: pointer;
}
.issues-group-head:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: var(--radius-sm, 4px);
}
.issues-group-arrow {
  flex: none;
  color: var(--muted);
}
.issues-group-name {
  font-weight: var(--fw-semibold, 600);
  color: var(--text);
}
.issues-group-body {
  padding: 4px 14px 10px;
}
.issues-team-empty {
  padding: 40px 0;
}
</style>
