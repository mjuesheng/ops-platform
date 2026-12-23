<script setup lang="ts">
/**
 * 问题同步弹窗：查看最近同步记录并触发一次全量同步。
 *
 * 数据：最近同步来自 GET /api/issues/sync-config（页面加载传入）；
 *       同步执行 POST /api/team/issues/sync，成功后通知页面刷新列表。
 * 定时同步在「设置 → 定时任务 → 问题同步」配置，由调度中心触发。
 */
import { computed, ref } from 'vue';
import { NAlert, NButton, NDescriptions, NDescriptionsItem, NFlex, NModal, NSpin, useMessage } from 'naive-ui';
import {
  syncTeamIssues,
  type IssueSyncConfig,
  type TeamIssuesSyncResult,
} from '../../api/issues';
import { formatDateTimeText, formatSyncTime } from './issueModel';

const show = defineModel<boolean>('show', { default: false });
const props = withDefaults(
  defineProps<{
    syncConfig?: IssueSyncConfig | null;
  }>(),
  { syncConfig: null },
);
const emit = defineEmits<{
  synced: [result: TeamIssuesSyncResult];
}>();

const message = useMessage();
const syncing = ref(false);

const lastSyncText = computed(() => {
  const value = props.syncConfig?.last_sync_at || '';
  return formatSyncTime(value) || '尚未同步';
});

const statusText = computed(() => {
  const status = (props.syncConfig?.last_sync_status || '').toLowerCase();
  if (status === 'success') return '成功';
  if (status === 'failed') return '失败';
  return '—';
});

const lastMsg = computed(() => props.syncConfig?.last_sync_msg || '—');

async function runSync() {
  if (syncing.value) return;
  syncing.value = true;
  try {
    const result = await syncTeamIssues();
    message.success(
      `同步完成：${result.repos} 个仓库，共 ${result.total} 条 issue，团队 ${result.teamCount} 条，入库 ${result.upsertCount} 条`,
    );
    emit('synced', result);
  } catch (err) {
    message.error(err instanceof Error ? err.message : '同步问题失败');
  } finally {
    syncing.value = false;
  }
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    title="同步 GitLab 问题"
    style="width: 560px; max-width: calc(100vw - 32px)"
    :mask-closable="!syncing"
  >
    <div id="issue-sync-modal" class="issues-sync-body">
      <NAlert type="info" :show-icon="true" class="issues-sync-alert">
        同步会拉取「问题管理设置」中所有仓库的 issue 并写入本地库；
        定时同步在「设置 → 定时任务 → 问题同步」中配置（默认每天 05:00）。
      </NAlert>

      <NDescriptions :column="1" size="small" bordered label-placement="left" class="issues-sync-desc">
        <NDescriptionsItem label="最近同步时间">{{ lastSyncText }}</NDescriptionsItem>
        <NDescriptionsItem label="最近同步结果">
          {{ statusText }}
          <span v-if="syncConfig?.last_sync_count != null"> · {{ syncConfig.last_sync_count }} 条</span>
        </NDescriptionsItem>
        <NDescriptionsItem label="最近同步消息">{{ lastMsg }}</NDescriptionsItem>
        <NDescriptionsItem label="最近记录时间">
          {{ formatDateTimeText(syncConfig?.last_sync_at || '') || '—' }}
        </NDescriptionsItem>
      </NDescriptions>

      <NFlex v-if="syncing" align="center" :size="8" class="issues-sync-progress">
        <NSpin size="small" />
        <span class="issues-sync-progress-text">正在同步 GitLab 问题，请稍候…</span>
      </NFlex>

      <NFlex align="center" justify="end" :size="8" class="issues-sync-actions">
        <NButton :disabled="syncing" @click="show = false">关闭</NButton>
        <NButton type="primary" :loading="syncing" @click="runSync">立即同步</NButton>
      </NFlex>
    </div>
  </NModal>
</template>

<style scoped>
.issues-sync-alert {
  margin-bottom: 12px;
}
.issues-sync-desc {
  margin-bottom: 12px;
}
.issues-sync-progress {
  margin: 10px 0;
}
.issues-sync-progress-text {
  color: var(--muted);
  font-size: var(--fs-12, 12px);
}
.issues-sync-actions {
  margin-top: 14px;
}
</style>
