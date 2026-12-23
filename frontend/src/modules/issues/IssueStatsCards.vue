<script setup lang="ts">
/**
 * 问题概览指标卡（问题管理 · 概览）。
 *
 * 数据口径统一走 issueModel.buildOverviewStats（周一为一周起点），
 * 最近同步来自 GET /api/issues/sync-config。
 */
import { computed } from 'vue';
import { NCard, NFlex, NTag } from 'naive-ui';
import { buildOverviewStats, formatDateTimeText, weekOverWeek } from './issueModel';
import type { TeamIssue } from '../../api/issues';

const props = withDefaults(
  defineProps<{
    issues: TeamIssue[];
    memberCount?: number;
    repoCount?: number;
    lastSyncAt?: string | null;
    lastSyncStatus?: string | null;
  }>(),
  {
    memberCount: 0,
    repoCount: 0,
    lastSyncAt: null,
    lastSyncStatus: null,
  },
);

const stats = computed(() => buildOverviewStats(props.issues));

const wow = computed(() => weekOverWeek(stats.value.thisWeek, stats.value.lastWeek));

const activeAuthors = computed(
  () => stats.value.authorCounts.filter((item) => item.thisWeek > 0).length,
);

const syncText = computed(() => {
  if (props.lastSyncAt) return formatDateTimeText(props.lastSyncAt) || props.lastSyncAt;
  return '尚未同步';
});

const syncStatusTag = computed<{ text: string; type: 'success' | 'error' | 'default' }>(() => {
  const status = (props.lastSyncStatus || '').toLowerCase();
  if (status === 'success') return { text: '成功', type: 'success' };
  if (status === 'failed') return { text: '失败', type: 'error' };
  return { text: '未知', type: 'default' };
});
</script>

<template>
  <div class="issues-stats">
    <NCard class="issues-stat-card" size="small" :content-style="{ padding: '12px 14px' }">
      <div class="issues-stat-label">团队提交总数</div>
      <div class="issues-stat-value">{{ stats.total }}</div>
      <div class="issues-stat-sub">
        <NTag size="small" :bordered="false" type="success">开启 {{ stats.open }}</NTag>
        <NTag size="small" :bordered="false" type="error">关闭 {{ stats.closed }}</NTag>
      </div>
    </NCard>

    <NCard class="issues-stat-card issues-stat-card--accent" size="small" :content-style="{ padding: '12px 14px' }">
      <div class="issues-stat-label">本周提交</div>
      <div class="issues-stat-value">{{ stats.thisWeek }}</div>
      <div class="issues-stat-sub">
        <NTag
          size="small"
          :bordered="false"
          :type="wow.trend === 'up' ? 'info' : wow.trend === 'down' ? 'warning' : 'default'"
        >
          {{ wow.text }}
        </NTag>
        <span class="issues-stat-note">上周 {{ stats.lastWeek }} 条</span>
      </div>
    </NCard>

    <NCard class="issues-stat-card" size="small" :content-style="{ padding: '12px 14px' }">
      <div class="issues-stat-label">本周活跃人员</div>
      <div class="issues-stat-value">{{ activeAuthors }}</div>
      <div class="issues-stat-sub">
        <span class="issues-stat-note">团队成员 {{ memberCount }} 人</span>
      </div>
    </NCard>

    <NCard class="issues-stat-card" size="small" :content-style="{ padding: '12px 14px' }">
      <div class="issues-stat-label">涉及仓库</div>
      <div class="issues-stat-value">{{ stats.repoCounts.length }}</div>
      <div class="issues-stat-sub">
        <span class="issues-stat-note">已配置 {{ repoCount }} 个仓库</span>
      </div>
    </NCard>

    <NCard class="issues-stat-card" size="small" :content-style="{ padding: '12px 14px' }">
      <div class="issues-stat-label">最近同步</div>
      <div class="issues-stat-value issues-stat-value--small">{{ syncText }}</div>
      <div class="issues-stat-sub">
        <NFlex align="center" :size="6" wrap>
          <NTag size="small" :bordered="false" :type="syncStatusTag.type">{{ syncStatusTag.text }}</NTag>
          <span class="issues-stat-note">自动定时同步</span>
        </NFlex>
      </div>
    </NCard>
  </div>
</template>

<style scoped>
.issues-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
  gap: 12px;
}
.issues-stat-card {
  border: 1px solid var(--border);
  border-left: 3px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
}
.issues-stat-card--accent {
  border-left-color: var(--accent);
}
.issues-stat-label {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
  margin-bottom: 6px;
}
.issues-stat-value {
  color: var(--text);
  font-size: var(--console-dialog-title-size, 18px);
  font-weight: var(--fw-semibold, 600);
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
}
.issues-stat-value--small {
  font-size: var(--fs-14, 14px);
  font-weight: var(--fw-medium, 500);
}
.issues-stat-sub {
  margin-top: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-height: 22px;
}
.issues-stat-note {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
}
</style>
