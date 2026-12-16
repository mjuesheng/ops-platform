<script setup lang="ts">
defineProps<{ state: string }>();
const labels: Record<string, string> = {
  healthy: '健康',
  warning: '警告',
  critical: '严重',
  info: '提示',
  unknown: '未知',
  offline: '离线',
  open: '待处理',
  acknowledged: '已确认',
  resolved: '已解决',
  firing: '触发中',
  pending: '待触发',
  inactive: '正常',
  confirmed: '已匹配',
  unconfirmed: '待确认',
  unmatched: '未匹配',
  queued: '待执行',
  running: '执行中',
  completed: '已完成',
  succeeded: '成功',
  partial: '部分成功',
  scheduled: '待调度',
  skipped: '已跳过',
  cancelled: '已取消',
  failed: '失败',
  timeout: '超时',
};
</script>
<template>
  <span :class="['status', state]"><i></i>{{ labels[state] ?? state }}</span>
</template>
<style scoped>
.status.failed {
  color: var(--red);
}
</style>
