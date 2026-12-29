<!--
  异常详情弹窗左侧只读展示容器。
  由弹窗壳（tc-review）持有，按契约接收 item/raw/split/correction/review/catalog/reviews。
  迁移自旧页 `openAnomalyDetailModal` 左侧结构（顶部上下文条由弹窗壳负责，不在此处）：
  进行中动作提示 → 专项检查摘要卡或异常标题 → 原始字段/经验信息/日志摘录 →
  split 为 false 时展示定性趋向与人工纠正区块。
  只向下转发 `redeliver` / `correction-action` 事件，不直接请求接口。
-->
<script setup lang="ts">
import { computed } from 'vue';
import { tcAnomalyBrief } from './testclawDetailModel';
import type { TcCorrectionAction } from './testclawArgumentModel';
import TestclawInFlightPanel from './TestclawInFlightPanel.vue';
import TestclawCheckSummary from './TestclawCheckSummary.vue';
import TestclawRawFields from './TestclawRawFields.vue';
import TestclawDispositionBlock from './TestclawDispositionBlock.vue';
import { asStr } from './tcTypes';
import type { TcRec } from './tcTypes';

const props = defineProps<{
  item: TcRec;
  raw: TcRec;
  split: boolean;
  correction: TcRec | null;
  review: TcRec | null;
  catalog: TcRec | null;
  reviews?: Record<string, TcRec>;
}>();

const emit = defineEmits<{
  (e: 'redeliver', reviewId: string | number): void;
  (e: 'correction-action', action: TcCorrectionAction, correction: TcRec): void;
}>();

const isCheck = computed<boolean>(() => asStr(props.item.source) === '专项检查');

const title = computed<string>(() => {
  const brief = tcAnomalyBrief(props.item, 200);
  if (brief) return brief;
  const id = props.item.id;
  if (id !== undefined && id !== null && id !== '') return `#${String(id)}`;
  return '详情';
});

function onRedeliver(reviewId: string | number): void {
  emit('redeliver', reviewId);
}

function onCorrectionAction(action: TcCorrectionAction, correction: TcRec): void {
  emit('correction-action', action, correction);
}
</script>

<template>
  <div class="tc-anomaly-left">
    <TestclawInFlightPanel :item="item" />
    <TestclawCheckSummary v-if="isCheck" :item="item" :raw="raw" />
    <div
      v-else
      class="tc-anomaly-title"
      style="font-size: 14px; font-weight: 600; color: var(--t); margin-bottom: 12px; line-height: 1.5; word-break: break-word"
    >{{ title }}</div>
    <TestclawRawFields
      :item="item"
      :raw="raw"
      :review="review"
      :reviews="reviews ?? {}"
      @redeliver="onRedeliver"
    />
    <TestclawDispositionBlock
      v-if="!split"
      :item="item"
      :review="review"
      :correction="correction"
      :catalog="catalog"
      @correction-action="onCorrectionAction"
      @redeliver="onRedeliver"
    />
  </div>
</template>
