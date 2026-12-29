<!--
  已选动作撤回条（旧 tcRenderRescindBar 2456–2481 行）。
  职责：running 时提示已下发等回执不可改；queued 时提示已锁定并给「撤回，重新选」。
  数据来源：props.info（testclawReviewModel.tcRescindInfo 结果）。
  口径：只 emit undo，请求与 confirm 由上层负责。
-->
<script setup lang="ts">
import type { TcRescindInfo } from './testclawReviewModel';

defineProps<{
  info: TcRescindInfo;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  (e: 'undo'): void;
}>();
</script>

<template>
  <div v-if="info.kind === 'running'" class="tc-na-rescind ro">
    <div><b>{{ info.runningLabels.join('、') }}</b> 已下发给执行机，等回执；此时不能再改。</div>
    <div class="tc-na-rescind-note">若需中止，请联系执行机侧停掉，或等它回执后按新结论重新处理。</div>
  </div>
  <div v-else-if="info.kind === 'queued'" class="tc-na-rescind">
    <div><b>{{ info.queuedLabels.join('、') }}</b> 已选好、还没下发。</div>
    <div class="tc-na-rescind-note">这一步已经锁定，不能再改；要换做法就撤回。</div>
    <button type="button" class="tc-rescind-btn" :disabled="disabled" @click="emit('undo')">撤回，重新选</button>
  </div>
</template>

<style scoped>
.tc-na-rescind {
  margin-bottom: 10px;
  padding: 8px 10px;
  border: 1px solid var(--y);
  border-radius: var(--tc-radius-8, 8px);
  background: color-mix(in srgb, var(--y) 8%, transparent);
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.6;
}

.tc-na-rescind.ro {
  border-color: var(--bd);
  background: var(--surface-2);
}

.tc-na-rescind-note {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  margin-top: 2px;
}

.tc-rescind-btn {
  margin-top: 6px;
  padding: 4px 10px;
  font-size: var(--fs-12, 12px);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-2);
  color: var(--t);
  cursor: pointer;
}

.tc-rescind-btn:hover {
  border-color: var(--c);
  color: var(--c);
}

.tc-rescind-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
</style>
