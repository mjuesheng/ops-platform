<!--
  异常详情弹窗左侧：进行中/待下发的动作提示面板。
  迁移自旧页 `tcRenderInFlightPanel(item)`；状态判定复用共享模型 `tcInFlightState`，
  纯展示，不直接请求接口。
-->
<script setup lang="ts">
import { computed } from 'vue';
import { tcInFlightState } from './testclawDetailModel';
import type { TcRec } from './tcTypes';

const props = defineProps<{
  item: TcRec;
}>();

const text = computed<string>(() => {
  const st = tcInFlightState(props.item);
  if (!st.active) return '';
  return `这组动作${
    st.canUndo
      ? '已选好、还没下发。等整批下发后才会送到执行机。'
      : '已下发，等执行机回执。'
  }一组没走完之前不能再选新的（两组并行时回执会互相覆盖）。${
    st.canUndo ? '要换做法，在右侧「撤回，重新选」或下发预览里撤回。' : ''
  }`;
});
</script>

<template>
  <div v-if="text" class="tc-action-picker">
    <div class="tc-inflight-text">{{ text }}</div>
  </div>
</template>

<style scoped>
.tc-action-picker {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: var(--tc-radius-8, 8px);
  background: var(--surface-2);
}

.tc-inflight-text {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.7;
}
</style>
