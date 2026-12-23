<script setup lang="ts">
/**
 * 团队问题列表视图（问题管理 · 团队列表）。
 *
 * 数据：团队 issue 已由 IssuePage 归一为 IssueRow（含成员提交过滤后的结果）。
 * 分组：按创建人 / 按仓库 / 不分组；每组展示数量与开闭状态，组内表格支持筛选与分页。
 * 交互：查看跳转 GitLab、同步到其它仓库（向上抛出事件）。
 */
import { computed, ref } from 'vue';
import { NButton, NCard, NEmpty, NFlex, NSelect, NTag } from 'naive-ui';
import IssueTable from './IssueTable.vue';
import { groupIssueRows, type IssueGroup, type IssueRow, type TeamGroupBy } from './issueModel';

const props = withDefaults(
  defineProps<{
    rows: IssueRow[];
    loading?: boolean;
    source?: string;
    warning?: string;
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

const groupOptions = [
  { label: '按创建人分组', value: 'author' },
  { label: '按仓库分组', value: 'repo' },
  { label: '不分组', value: 'none' },
];

const groups = computed<IssueGroup[]>(() => groupIssueRows(props.rows, groupBy.value));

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
        <NTag v-if="sourceLabel(source)" size="small" :bordered="false" type="info">
          {{ sourceLabel(source) }}
        </NTag>
        <NTag v-if="warning" size="small" :bordered="false" type="warning">{{ warning }}</NTag>
      </NFlex>
      <NFlex align="center" :size="8">
        <span class="issues-team-count">共 {{ rows.length }} 条 · {{ groups.length }} 个分组</span>
        <NButton size="small" @click="emit('refresh')">刷新</NButton>
      </NFlex>
    </NFlex>

    <NEmpty v-if="!rows.length" description="暂无团队 Issue，可点击「同步 GitLab」拉取数据" class="issues-team-empty">
      <template #extra>
        <NButton size="small" type="primary" @click="emit('open-settings')">先配置团队人员</NButton>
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
          <NFlex align="center" :size="8" wrap>
            <span class="issues-group-name">{{ group.name }}</span>
            <NTag size="small" :bordered="false">{{ group.total }} 条</NTag>
            <NTag v-if="group.open" size="small" :bordered="false" type="success">开启 {{ group.open }}</NTag>
            <NTag v-if="group.closed" size="small" :bordered="false" type="error">关闭 {{ group.closed }}</NTag>
          </NFlex>
        </template>
        <div class="issues-group-body">
          <IssueTable
            :rows="group.rows"
            :loading="loading"
            :empty-text="'该分组暂无 Issue'"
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
.issues-team-count {
  font-size: var(--fs-12, 12px);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.issues-group-card {
  margin-bottom: 12px;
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
