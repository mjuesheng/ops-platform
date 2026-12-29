<!--
  异常详情弹窗左侧：定性趋向与诊断区块（只读展示）。
  迁移自旧页 `tcRenderDispositionBlock(item)` 的展示部分：
  - 无趋向（待确认 / 经验匹配结论）时的说明与人工纠正入口
  - 有趋向时：定性标签、处置路径、审核状态、送达状态（重投按钮）、
    结构化论证（TestclawArgumentBlock）或旧版诊断摘要+证据链、上次要求的动作、
    人工纠正区块（TestclawCorrectionBlock）
  - 旧页嵌在其中的「待审核操作面板/处理进度/待审记录生成中」属于右侧操作区，
    由弹窗壳负责，本组件不渲染。
  组件只 emit `correction-action` / `redeliver`，不直接请求接口。
-->
<script setup lang="ts">
import { computed } from 'vue';
import type { CSSProperties } from 'vue';
import {
  TC_CONFIDENCE_LABELS,
  TC_DISPOSITION_COLORS,
  TC_DISPOSITION_LABELS,
  TC_DISPOSITION_PATH,
  TC_REVIEW_STATUS_COLORS,
  TC_REVIEW_STATUS_LABELS,
  tcDescribeActions,
  tcEvidenceList,
} from './testclawDetailModel';
import { buildArgumentView } from './testclawArgumentModel';
import type { TcCorrectionAction } from './testclawArgumentModel';
import TestclawArgumentBlock from './TestclawArgumentBlock.vue';
import TestclawCorrectionBlock from './TestclawCorrectionBlock.vue';
import { asStr } from './tcTypes';
import type { TcRec } from './tcTypes';

const props = defineProps<{
  item: TcRec;
  review: TcRec | null;
  correction: TcRec | null;
  catalog: TcRec | null;
}>();

const emit = defineEmits<{
  (e: 'correction-action', action: TcCorrectionAction, correction: TcRec): void;
  (e: 'redeliver', reviewId: string | number): void;
}>();

const dispositionRaw = computed<unknown>(() => props.item.disposition);
const hasDisposition = computed<boolean>(() => !!dispositionRaw.value);
const isPendingVerdict = computed<boolean>(
  () => !hasDisposition.value && asStr(props.item.verdict) === 'pending',
);

const dispositionKey = computed<string>(() => asStr(dispositionRaw.value));
const dispositionColor = computed<string>(
  () => TC_DISPOSITION_COLORS[dispositionKey.value] || 'var(--t2)',
);
const dispositionLabel = computed<string>(() => {
  const base = TC_DISPOSITION_LABELS[dispositionKey.value] || dispositionKey.value;
  const confidenceRaw = props.item.disposition_confidence;
  if (!confidenceRaw) return base;
  const confidenceKey = asStr(confidenceRaw);
  return `${base} · ${TC_CONFIDENCE_LABELS[confidenceKey] || confidenceKey}`;
});
const dispositionPath = computed<string>(
  () => TC_DISPOSITION_PATH[dispositionKey.value] || '-',
);

const reviewStatus = computed<string>(() => asStr(props.review?.status));
const reviewLabel = computed<string>(
  () => TC_REVIEW_STATUS_LABELS[reviewStatus.value] || reviewStatus.value,
);
const reviewColor = computed<string>(
  () => TC_REVIEW_STATUS_COLORS[reviewStatus.value] || 'var(--t2)',
);
const reviewPending = computed<boolean>(
  () => !!props.review && reviewStatus.value === 'pending',
);

const deliveryStatus = computed<string>(() => asStr(props.review?.delivery_status));
const deliveryError = computed<string>(
  () => asStr(props.review?.delivery_error) || '未知原因',
);
const deliveredTitle = computed<string>(() => {
  const at = asStr(props.review?.delivered_at);
  return `结论已投递到执行机会话${at ? `\n送达时间：${at}` : ''}`;
});

const argView = computed(() => buildArgumentView(props.item));
const diagnosisText = computed<string>(
  () => asStr(props.item.diagnosis_note) || '（未给出）',
);
const evidenceTexts = computed<string[]>(() =>
  tcEvidenceList(props.item.disposition_evidence).map((e) =>
    typeof e === 'string' ? e : JSON.stringify(e),
  ),
);
const requestedAction = computed<string>(() => {
  const raw = props.item.review_next_action;
  if (!raw) return '';
  return tcDescribeActions(raw, props.catalog);
});

function pillStyle(color: string): CSSProperties {
  return { background: `color-mix(in srgb, ${color} 13%, transparent)`, color };
}

function onCorrectionAction(action: TcCorrectionAction, correction: TcRec): void {
  emit('correction-action', action, correction);
}

function onRedeliver(): void {
  const id = props.review?.id;
  if (typeof id === 'string' || typeof id === 'number') emit('redeliver', id);
}
</script>

<template>
  <div
    class="tc-disp-block"
    style="margin-top: 16px; border-top: 1px solid var(--bd); padding-top: 12px"
  >
    <template v-if="!hasDisposition">
      <div class="tc-disp-head" :class="{ 'tc-disp-head-spaced': !isPendingVerdict }">
        <b class="tc-disp-title">🧭 定性趋向</b>
        <span class="tc-disp-pill" :style="pillStyle(isPendingVerdict ? 'var(--y)' : 'var(--t2)')">
          {{ isPendingVerdict ? '缺失' : '经验匹配结论' }}
        </span>
        <span v-if="!isPendingVerdict" class="tc-disp-meta">未做现场诊断</span>
      </div>
      <div class="tc-disp-text">
        <template v-if="isPendingVerdict">
          这条判定是「待确认」，但报告里没有带 AI 的定性趋向，进不了审核队列（审核要求有趋向）。它没有做过现场诊断——经验匹配给不出结论就直接落成"待确认"。想拿到趋向，可以要求补查。
        </template>
        <template v-else>
          这条异常没有进过诊断层，判定只依据经验库里的相似案例，没有采集过现场证据。结论可疑时可以要求补查——执行机会实际去采证，而不是复述现有结论。
        </template>
      </div>
      <TestclawCorrectionBlock
        :item="item"
        :correction="correction"
        :catalog="catalog"
        @correction-action="onCorrectionAction"
      />
    </template>

    <template v-else>
      <div class="tc-disp-head">
        <b class="tc-disp-title">🧭 定性趋向</b>
        <span class="tc-disp-pill" :style="pillStyle(dispositionColor)">{{ dispositionLabel }}</span>
        <span class="tc-disp-meta">处置路径：{{ dispositionPath }}</span>
        <template v-if="review">
          <span class="tc-disp-pill" :style="pillStyle(reviewColor)">审核：{{ reviewLabel }}</span>
          <template v-if="!reviewPending">
            <span v-if="deliveryStatus === 'not_required'" class="tc-delivery tc-delivery-muted">
              — 无需下发执行机
            </span>
            <span
              v-else-if="deliveryStatus === 'delivered'"
              class="tc-delivery tc-delivery-ok"
              :title="deliveredTitle"
            >✓ 已送达执行机</span>
            <template v-else-if="deliveryStatus === 'failed'">
              <span class="tc-delivery tc-delivery-warn">⚠ 未送达：{{ deliveryError }}</span>
              <button type="button" class="tc-delivery-btn" @click="onRedeliver">重投</button>
            </template>
            <span v-else class="tc-delivery tc-delivery-muted">投递状态未知</span>
          </template>
        </template>
      </div>

      <TestclawArgumentBlock v-if="argView" :item="item" />
      <template v-else>
        <div class="tc-disp-label">诊断摘要</div>
        <div class="tc-disp-summary">{{ diagnosisText }}</div>
      </template>

      <div v-if="requestedAction" class="tc-req-actions">
        <b class="tc-req-title">上次要求的动作</b>
        <div class="tc-req-desc">{{ requestedAction }}</div>
      </div>

      <template v-if="!argView">
        <div class="tc-disp-label">证据链（{{ evidenceTexts.length }} 条）</div>
        <div class="tc-evidence-list" :class="{ 'tc-evidence-list-pending': reviewPending }">
          <template v-if="evidenceTexts.length">
            <div v-for="(e, i) in evidenceTexts" :key="`${i}-${e}`" class="tc-evidence-line">
              · {{ e }}
            </div>
          </template>
          <span v-else class="tc-evidence-empty">（无证据）</span>
        </div>
      </template>

      <TestclawCorrectionBlock
        v-if="!reviewPending"
        :item="item"
        :correction="correction"
        :catalog="catalog"
        @correction-action="onCorrectionAction"
      />
    </template>
  </div>
</template>

<style scoped>
.tc-disp-head {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
  margin-bottom: 8px;
}

.tc-disp-head-spaced {
  margin-bottom: 10px;
}

.tc-disp-title {
  font-size: var(--fs-13, 13px);
  color: var(--t);
  font-weight: var(--tc-fw-600, 600);
}

.tc-disp-pill {
  padding: 2px 8px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
}

.tc-disp-meta {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
}

.tc-disp-text {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.7;
  margin-bottom: 4px;
}

.tc-disp-label {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  margin-bottom: 2px;
}

.tc-disp-summary {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-all;
  margin-bottom: 8px;
}

.tc-req-actions {
  margin-bottom: 12px;
  padding: 8px 12px;
  border-radius: var(--tc-radius-8, 8px);
  background: var(--surface-2);
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.6;
}

.tc-req-title {
  color: var(--t);
  font-size: var(--fs-12, 12px);
  font-weight: var(--tc-fw-600, 600);
}

.tc-req-desc {
  color: var(--t);
  white-space: pre-wrap;
  margin-top: 4px;
}

.tc-evidence-list {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.7;
  margin-bottom: 0;
}

.tc-evidence-list-pending {
  margin-bottom: 12px;
}

.tc-evidence-empty {
  color: var(--t2);
}

.tc-delivery {
  font-size: var(--fs-11, 11px);
}

.tc-delivery-muted {
  color: var(--t2);
}

.tc-delivery-ok {
  color: var(--g);
  cursor: help;
}

.tc-delivery-warn {
  color: var(--r);
}

.tc-delivery-btn {
  font-size: var(--fs-11, 11px);
  padding: 2px 8px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  color: var(--t);
  cursor: pointer;
}

.tc-delivery-btn:hover {
  border-color: var(--c);
  color: var(--c);
}
</style>
