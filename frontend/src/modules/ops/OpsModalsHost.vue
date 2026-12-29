<script setup lang="ts">
/**
 * 运维模块全局弹窗宿主（常驻 AppShell）。
 * 职责：挂载导入/采集/Issue 弹窗，并把旧全局入口桥接到 window：
 *   openImportModal（环境管理「导入环境」）、openCollectModal / openCollectLogsListModal
 *   （环境配置、采集记录）、_openLeakIssueModal（监控泄漏实例建 Issue）。
 * 约定：onMounted 写入桥接，onBeforeUnmount 仅清理仍指向本宿主的引用。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import type { LeakIssuePayload } from '../../api/monitor';
import OpsImportDialogs from './OpsImportDialogs.vue';
import OpsIssueModals from './OpsIssueModals.vue';
import OpsCollectDialogs from './OpsCollectDialogs.vue';
import { thSessionUrl } from './opsAiModel';

const importRef = ref<InstanceType<typeof OpsImportDialogs> | null>(null);
const issueRef = ref<InstanceType<typeof OpsIssueModals> | null>(null);
const collectRef = ref<InstanceType<typeof OpsCollectDialogs> | null>(null);

function openImport(): void {
  importRef.value?.open();
}

function openCollect(): void {
  collectRef.value?.openConfig();
}

function openCollectLogsList(): void {
  collectRef.value?.openLogsList();
}

function openLeakIssue(payload: LeakIssuePayload): void {
  void issueRef.value?.openLeakIssue(payload);
}

onMounted(() => {
  window.openImportModal = openImport;
  window.openCollectModal = openCollect;
  window.openCollectLogsListModal = openCollectLogsList;
  window._openLeakIssueModal = openLeakIssue;
  window.thSessionUrl = thSessionUrl;
});

onBeforeUnmount(() => {
  if (window.openImportModal === openImport) delete window.openImportModal;
  if (window.openCollectModal === openCollect) delete window.openCollectModal;
  if (window.openCollectLogsListModal === openCollectLogsList) {
    delete window.openCollectLogsListModal;
  }
  if (window._openLeakIssueModal === openLeakIssue) delete window._openLeakIssueModal;
  if (window.thSessionUrl === thSessionUrl) delete window.thSessionUrl;
});
</script>

<template>
  <OpsImportDialogs ref="importRef" />
  <OpsIssueModals ref="issueRef" />
  <OpsCollectDialogs ref="collectRef" />
</template>
