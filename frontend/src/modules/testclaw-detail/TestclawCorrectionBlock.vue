<!--
  异常详情弹窗左侧：人工纠正历史区块。
  迁移自旧页 `tcRenderCorrectionBlock(item)`：显示纠正状态、原判定、理由、要求动作、
  回执/失败原因和可执行按钮（重投 / 拉回待下发后重发 / 撤回）。
  没有纠正记录时整块不渲染；按钮只 emit `correction-action`，不直接请求接口。
-->
<script setup lang="ts">
import { computed } from 'vue';
import type { CSSProperties } from 'vue';
import {
  TC_CORRECTION_STATUS_COLORS,
  TC_CORRECTION_STATUS_LABELS,
  tcDescribeActions,
} from './testclawDetailModel';
import type { TcCorrectionAction } from './testclawArgumentModel';
import { asStr } from './tcTypes';
import type { TcRec } from './tcTypes';

const props = defineProps<{
  item: TcRec;
  correction: TcRec | null;
  catalog: TcRec | null;
}>();

const emit = defineEmits<{
  (e: 'correction-action', action: TcCorrectionAction, correction: TcRec): void;
}>();

const c = computed<TcRec | null>(() => props.correction);
const status = computed<string>(() => asStr(c.value?.status));
const color = computed<string>(() => TC_CORRECTION_STATUS_COLORS[status.value] || 'var(--t2)');
const statusLabel = computed<string>(
  () => TC_CORRECTION_STATUS_LABELS[status.value] || status.value,
);
const verdictSnapshot = computed<string>(() => asStr(c.value?.verdict_snapshot) || '-');
const reason = computed<string>(() => {
  const rawReason = c.value?.reason;
  return rawReason ? String(rawReason) : '（未填）';
});
const actLabel = computed<string>(() =>
  c.value ? tcDescribeActions(c.value.next_action, props.catalog) : '-',
);
const nextNote = computed<string>(() => asStr(c.value?.next_action_note));
const pending = computed<boolean>(() => status.value === 'pending');
const legacyNoBatch = computed<boolean>(
  () => status.value === 'dispatched' && !c.value?.batch_id,
);
const isResolved = computed<boolean>(() => status.value === 'resolved');
const resultSummary = computed<string>(
  () => asStr(c.value?.result_summary) || '（无回执正文）',
);
const processFailed = computed<boolean>(
  () => !isResolved.value && asStr(c.value?.processing_state) === 'failed',
);
const processError = computed<string>(() => asStr(c.value?.process_error) || '未知原因');

interface CorrectionActionView {
  action: TcCorrectionAction;
  label: string;
}

const actions = computed<CorrectionActionView[]>(() => {
  const list: CorrectionActionView[] = [];
  const cc = c.value;
  if (!cc) return list;
  if (cc.delivery_status === 'failed' && status.value === 'pending') {
    list.push({ action: 'redeliver', label: '重投' });
  }
  if (legacyNoBatch.value) {
    list.push({ action: 'requeue', label: '拉回待下发后重发' });
  }
  if (status.value === 'pending' || status.value === 'dispatched') {
    list.push({ action: 'dismiss', label: '撤回' });
  }
  return list;
});

function tintStyle(mix: number): CSSProperties {
  const scopedColor = color.value;
  return { color: scopedColor, background: `color-mix(in srgb, ${scopedColor} ${mix}%, transparent)` };
}

function onClick(action: TcCorrectionAction): void {
  if (props.correction) emit('correction-action', action, props.correction);
}
</script>

<template>
  <div v-if="c" class="tc-corr-block">
    <div class="tc-corr-head">
      <b class="tc-corr-title">✋ 人工纠正</b>
      <span class="tc-corr-pill" :style="tintStyle(13)">{{ statusLabel }}</span>
      <span class="tc-corr-snapshot">原判定：{{ verdictSnapshot }}</span>
    </div>
    <div v-if="pending" class="tc-corr-note">
      尚未下发：点页面上方「🚀 下发整批处理」时，会跟审核条目一起送进执行机
    </div>
    <div v-if="legacyNoBatch" class="tc-corr-warn">
      这条是单条下发的（没有批次号），执行机回执时找不到归属、会自己猜地址而失败。点「拉回待下发后重发」，让它随下一批带上正确的回执地址。
    </div>
    <div class="tc-corr-line">
      理由：<span class="tc-corr-val">{{ reason }}</span>
    </div>
    <div class="tc-corr-line">
      要求动作：<span class="tc-corr-val">{{ actLabel }}</span><template v-if="nextNote">（{{ nextNote }}）</template>
    </div>
    <div v-if="isResolved" class="tc-corr-result">{{ resultSummary }}</div>
    <div v-else-if="processFailed" class="tc-corr-error">处理失败：{{ processError }}</div>
    <div v-if="actions.length" class="tc-corr-actions">
      <button
        v-for="a in actions"
        :key="a.action"
        type="button"
        class="tc-corr-btn"
        @click="onClick(a.action)"
      >{{ a.label }}</button>
    </div>
  </div>
</template>

<style scoped>
.tc-corr-block {
  margin-top: 12px;
  border-top: 1px dashed var(--bd);
  padding-top: 10px;
}

.tc-corr-head {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 6px;
}

.tc-corr-title {
  font-size: var(--fs-13, 13px);
  color: var(--t);
}

.tc-corr-pill {
  padding: 2px 8px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
}

.tc-corr-snapshot {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
}

.tc-corr-note {
  font-size: var(--fs-12, 12px);
  color: var(--c);
  margin-bottom: 4px;
}

.tc-corr-warn {
  font-size: var(--fs-12, 12px);
  color: var(--y);
  margin-bottom: 4px;
}

.tc-corr-line {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
}

.tc-corr-val {
  color: var(--t);
}

.tc-corr-result {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 200px;
  overflow: auto;
  background: var(--surface-3);
  border-radius: var(--tc-radius-6, 6px);
  padding: 8px 10px;
  margin-top: 8px;
}

.tc-corr-error {
  font-size: var(--fs-12, 12px);
  color: var(--r);
  margin-top: 8px;
}

.tc-corr-actions {
  display: flex;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
}

.tc-corr-btn {
  font-size: var(--fs-12, 12px);
  padding: 4px 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  color: var(--t);
  cursor: pointer;
}

.tc-corr-btn:hover {
  border-color: var(--c);
  color: var(--c);
}
</style>
