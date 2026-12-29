<!--
  异常详情弹窗左侧：结构化论证区块。
  迁移自旧页 `tcRenderArgumentBlock(item)` / `tcToggleArgDetails(btn)`：
  默认只显示「结论一句话 + 推导简述 + 边界摘要」，详细推导折叠在
  `#tc-arg-details-<id>` 内，点按钮展开/收起（组件内部状态，不持久化）。
  数据提取见 `testclawArgumentModel.ts` 的 `buildArgumentView`。
-->
<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { CSSProperties } from 'vue';
import { buildArgumentView } from './testclawArgumentModel';
import type { TcArgChip, TcArgumentView } from './testclawArgumentModel';
import type { TcRec } from './tcTypes';

const props = defineProps<{
  item: TcRec;
}>();

const view = computed<TcArgumentView | null>(() => buildArgumentView(props.item));
const detailsOpen = ref(false);

watch(
  () => view.value?.boxId,
  () => {
    detailsOpen.value = false;
  },
);

function tintStyle(color: string, mix: number): CSSProperties {
  return { color, background: `color-mix(in srgb, ${color} ${mix}%, transparent)` };
}

function chipStyle(chip: TcArgChip): CSSProperties {
  return tintStyle(chip.color, chip.mix);
}

function cardStyle(color: string): CSSProperties {
  return {
    borderLeft: `3px solid ${color}`,
    background: `color-mix(in srgb, ${color} 9%, transparent)`,
  };
}
</script>

<template>
  <div v-if="view" class="tc-argument">
    <div class="tc-arg-claim">
      <template v-if="view.hasClaim">{{ view.claim }}</template>
      <span v-else class="tc-arg-claim-empty">（未给出一句话结论）</span>
    </div>
    <div v-if="view.mode" class="tc-arg-mode">{{ view.mode }}</div>
    <template v-if="view.steps.length">
      <div class="tc-arg-steps-title">推导简述</div>
      <div>
        <div v-for="step in view.steps" :key="step.no" class="tc-arg-step">
          <span class="tc-arg-step-no">{{ step.no }}</span>
          <span class="tc-arg-step-text">{{ step.text }}</span>
        </div>
      </div>
    </template>
    <div class="tc-arg-chips">
      <span
        v-for="chip in view.chips"
        :key="chip.text"
        class="tc-arg-chip"
        :style="chipStyle(chip)"
      >{{ chip.text }}</span>
      <button
        v-if="view.hasDetails"
        type="button"
        class="tc-arg-toggle"
        :aria-expanded="detailsOpen ? 'true' : 'false'"
        :data-target="view.boxId"
        @click="detailsOpen = !detailsOpen"
      >{{ detailsOpen ? '收起详细推导' : '展开详细推导' }}</button>
    </div>
    <div v-if="view.hasDetails" v-show="detailsOpen" :id="view.boxId" class="tc-arg-details">
      <div v-if="view.warrants.length" class="tc-arg-section">
        <div class="tc-arg-section-title">理论依据（结论依赖的规则 / 理论）</div>
        <div v-for="w in view.warrants" :key="w.key" class="tc-arg-warrant">
          <div class="tc-arg-item-head">
            <span class="tc-arg-id-warrant">{{ w.id }}</span>
            <span v-if="w.strength" class="tc-arg-meta-inline">强度：{{ w.strength }}</span>
            <span v-if="w.refs.length" class="tc-arg-meta-inline">引用：{{ w.refs.join(' / ') }}</span>
          </div>
          <div class="tc-arg-text">{{ w.text }}</div>
          <div v-if="w.basis" class="tc-arg-sub">依据：{{ w.basis }}</div>
          <div v-if="w.scope" class="tc-arg-sub tc-arg-sub-tight">适用范围：{{ w.scope }}</div>
        </div>
      </div>
      <div v-if="view.evidence.length" class="tc-arg-section">
        <div class="tc-arg-section-title">事实依据</div>
        <div v-for="e in view.evidence" :key="e.key" class="tc-arg-evidence-row">
          <span class="tc-arg-id-evidence">{{ e.id }}</span>
          <div class="tc-arg-evidence-body">
            <div class="tc-arg-evidence-fact">{{ e.fact }}</div>
            <div v-if="e.tags.length" class="tc-arg-tags">
              <span
                v-for="(t, ti) in e.tags"
                :key="`${t.text}#${ti}`"
                class="tc-arg-tag"
                :style="tintStyle(t.color, t.mix)"
              >{{ t.text }}</span>
            </div>
            <details v-if="e.raw" class="tc-arg-raw">
              <summary>原始输出</summary>
              <pre>{{ e.raw }}</pre>
            </details>
          </div>
        </div>
      </div>
      <div v-if="view.hypotheses.length" class="tc-arg-section">
        <div class="tc-arg-section-title">假设与排除</div>
        <div
          v-for="h in view.hypotheses"
          :key="h.key"
          class="tc-arg-hypothesis"
          :style="cardStyle(h.statusColor)"
        >
          <div class="tc-arg-item-head tc-arg-item-head-tight">
            <span class="tc-arg-id-hypo" :style="tintStyle(h.statusColor, 16)">{{ h.id }}</span>
            <span class="tc-arg-hypo-status" :style="{ color: h.statusColor }">{{ h.statusLabel }}</span>
            <span class="tc-arg-hypo-text">{{ h.text }}</span>
          </div>
          <div v-if="h.meta" class="tc-arg-hypo-meta">{{ h.meta }}</div>
          <div v-if="h.rejectReason" class="tc-arg-hypo-meta tc-arg-hypo-extra">
            排除理由：{{ h.rejectReason }}
          </div>
          <div v-if="h.falsifyCondition" class="tc-arg-hypo-meta tc-arg-hypo-extra">
            证伪条件：{{ h.falsifyCondition }}
          </div>
        </div>
      </div>
      <div v-if="view.boundaryBlocks.length" class="tc-arg-section">
        <div class="tc-arg-section-title">结论成立的边界</div>
        <div
          v-for="b in view.boundaryBlocks"
          :key="b.key"
          class="tc-arg-boundary"
          :style="cardStyle(b.color)"
        >
          <div class="tc-arg-boundary-title" :style="{ color: b.color }">
            {{ b.title }}（{{ b.rows.length }} 条）
          </div>
          <div class="tc-arg-boundary-body">
            <div v-for="(r, ri) in b.rows" :key="`${b.key}#${ri}`">· {{ r }}</div>
          </div>
        </div>
        <div v-if="view.boundaryQualifier" class="tc-arg-qualifier">{{ view.boundaryQualifier }}</div>
      </div>
      <div v-if="view.diagnosisNote" class="tc-arg-section">
        <div class="tc-arg-section-title">诊断摘要（原文）</div>
        <div class="tc-arg-summary-text">{{ view.diagnosisNote }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tc-argument {
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-8, 8px);
  background: var(--surface-2);
  padding: 10px 12px;
  margin-bottom: 10px;
}

.tc-arg-claim {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.65;
}

.tc-arg-claim-empty {
  color: var(--t2);
}

.tc-arg-mode {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  margin-top: 3px;
}

.tc-arg-steps-title {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  margin: 9px 0 4px;
}

.tc-arg-step {
  display: flex;
  gap: 7px;
  align-items: flex-start;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.6;
  margin-bottom: 3px;
}

.tc-arg-step-no {
  flex: none;
  width: 17px;
  height: 17px;
  border-radius: var(--tc-radius-half, 50%);
  font-size: var(--fs-10, 10px);
  line-height: 17px;
  text-align: center;
  background: color-mix(in srgb, var(--c) 16%, transparent);
  color: var(--c);
}

.tc-arg-step-text {
  min-width: 0;
  word-break: break-all;
}

.tc-arg-chips {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
  margin-top: 8px;
}

.tc-arg-chip {
  padding: 1px 7px;
  border-radius: var(--tc-radius-10, 10px);
  font-size: var(--fs-10, 10px);
}

.tc-arg-toggle {
  margin-left: auto;
  padding: 2px 9px;
  font-size: var(--fs-11, 11px);
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  color: var(--t);
  cursor: pointer;
}

.tc-arg-toggle:hover {
  border-color: var(--c);
  color: var(--c);
}

.tc-arg-details {
  border-top: 1px dashed var(--bd);
  margin-top: 9px;
  padding-top: 11px;
}

.tc-arg-section {
  margin-bottom: 14px;
}

.tc-arg-section-title {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  font-weight: var(--tc-fw-600, 600);
  margin-bottom: 6px;
}

.tc-arg-warrant {
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  padding: 8px 10px;
  margin-bottom: 6px;
  background: var(--surface-2);
}

.tc-arg-item-head {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 4px;
}

.tc-arg-item-head-tight {
  margin-bottom: 3px;
}

.tc-arg-id-warrant {
  padding: 1px 7px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
  background: color-mix(in srgb, var(--p) 18%, transparent);
  color: var(--pl);
}

.tc-arg-meta-inline {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
}

.tc-arg-text {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.65;
}

.tc-arg-sub {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  margin-top: 3px;
  line-height: 1.6;
}

.tc-arg-sub-tight {
  margin-top: 2px;
}

.tc-arg-evidence-row {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 6px 0;
  border-bottom: 1px dashed var(--bd);
}

.tc-arg-id-evidence {
  flex: none;
  padding: 1px 7px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
  background: color-mix(in srgb, var(--c) 14%, transparent);
  color: var(--c);
}

.tc-arg-evidence-body {
  flex: 1;
  min-width: 0;
}

.tc-arg-evidence-fact {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.65;
  word-break: break-all;
}

.tc-arg-tags {
  display: flex;
  gap: 5px;
  flex-wrap: wrap;
  margin-top: 3px;
}

.tc-arg-tag {
  padding: 1px 6px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-10, 10px);
}

.tc-arg-raw {
  margin-top: 3px;
}

.tc-arg-raw summary {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  cursor: pointer;
}

.tc-arg-raw pre {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--surface-2);
  border-radius: var(--tc-radius-4, 4px);
  padding: 6px;
  margin: 4px 0 0;
}

.tc-arg-hypothesis {
  border-radius: var(--tc-radius-6, 6px);
  padding: 7px 10px;
  margin-bottom: 6px;
}

.tc-arg-id-hypo {
  padding: 1px 7px;
  border-radius: var(--tc-radius-4, 4px);
  font-size: var(--fs-11, 11px);
}

.tc-arg-hypo-status {
  font-size: var(--fs-11, 11px);
  font-weight: var(--tc-fw-600, 600);
}

.tc-arg-hypo-text {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.6;
}

.tc-arg-hypo-meta {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  line-height: 1.6;
}

.tc-arg-hypo-extra {
  margin-top: 2px;
}

.tc-arg-boundary {
  border-radius: var(--tc-radius-6, 6px);
  padding: 7px 10px;
  margin-bottom: 6px;
}

.tc-arg-boundary-title {
  font-size: var(--fs-11, 11px);
  font-weight: var(--tc-fw-600, 600);
  margin-bottom: 3px;
}

.tc-arg-boundary-body {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.65;
}

.tc-arg-qualifier {
  font-size: var(--fs-11, 11px);
  color: var(--t2);
  line-height: 1.6;
  margin-top: 2px;
}

.tc-arg-summary-text {
  font-size: var(--fs-12, 12px);
  color: var(--t);
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-all;
}
</style>
