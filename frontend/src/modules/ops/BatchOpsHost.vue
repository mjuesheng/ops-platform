/**
 * 批量操作弹窗宿主：AppShell 常驻挂载，向 legacy 页面暴露
 * window.openBatchOpsModal / window.closeBatchOpsModal（卸载时清理）。
 */
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import BatchOpsModal from './BatchOpsModal.vue';

const modalRef = ref<InstanceType<typeof BatchOpsModal> | null>(null);
const show = ref(false);

function openBatchOps(): void {
  modalRef.value?.open();
}

function closeBatchOps(): void {
  modalRef.value?.close();
}

onMounted(() => {
  window.openBatchOpsModal = openBatchOps;
  window.closeBatchOpsModal = closeBatchOps;
});

onBeforeUnmount(() => {
  if (window.openBatchOpsModal === openBatchOps) delete window.openBatchOpsModal;
  if (window.closeBatchOpsModal === closeBatchOps) delete window.closeBatchOpsModal;
});
</script>

<template>
  <BatchOpsModal ref="modalRef" v-model:show="show" />
</template>
