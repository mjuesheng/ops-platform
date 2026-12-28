/**
 * 通用 Issue 弹窗宿主：AppShell 常驻挂载，绑定 issueDraft 命令式状态，
 * 并向 legacy 页面暴露 window.openIssueDraft / window.openIssueModal 桥接（卸载时清理）。
 */
<script setup lang="ts">
import { onBeforeUnmount, onMounted } from 'vue';
import IssueDraftModal from './IssueDraftModal.vue';
import { issueDraftState, openIssueDraft, openIssueModal } from './issueDraft';

onMounted(() => {
  window.openIssueDraft = openIssueDraft;
  window.openIssueModal = openIssueModal;
});

onBeforeUnmount(() => {
  if (window.openIssueDraft === openIssueDraft) delete window.openIssueDraft;
  if (window.openIssueModal === openIssueModal) delete window.openIssueModal;
});
</script>

<template>
  <IssueDraftModal v-model:show="issueDraftState.show" :draft="issueDraftState.payload" />
</template>
