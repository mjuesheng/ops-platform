<!--
  参数选择弹窗（旧 tcPickActionParam 3011–3112 行）。
  职责：动作参数/驳回理由/批量修改说明/重新诊断共用同一表单：方向分段、说明输入、
        「提交前再复核」勾选；供 ReviewSide、DraftPane 与弹窗壳调用。
  数据来源：props 传入标题/提示/need/optionalTarget/allowReviewCheckbox；
           emits confirm(TcActionParamResult) 由调用方负责请求接口与 toast。
  口径：web 端文案、校验（无方向框时说明必填）与旧实现一致；
        校验规则复用 testclawReviewModel.tcParamConfirm。
-->
<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import { tcParamShowDisp, tcDispOptions, tcDefaultTargetDisp, tcParamConfirm } from './testclawReviewModel';
import type { TcActionParamResult } from './testclawReviewModel';

const props = withDefaults(defineProps<{
  show: boolean;
  title?: string;
  hint?: string;
  need?: string;
  optionalTarget?: boolean;
  allowReviewCheckbox?: boolean;
}>(), {
  title: '补充信息',
  hint: '',
  need: '',
  optionalTarget: false,
  allowReviewCheckbox: false,
});

const emit = defineEmits<{
  (e: 'cancel'): void;
  (e: 'confirm', result: TcActionParamResult): void;
}>();

const note = ref('');
const targetDisp = ref<string>('');
const reviewBefore = ref(false);
const errorText = ref('');
const noteEl = ref<HTMLTextAreaElement | null>(null);

const showDisp = computed<boolean>(() => tcParamShowDisp({ need: props.need, optionalTarget: props.optionalTarget }));
const dispOptions = computed(() => tcDispOptions(props.optionalTarget));
const needDisp = computed<boolean>(() => props.need === 'disposition');
const noteTitle = computed<string>(
  () => `说明${showDisp.value ? '（选填，AI 会参考）' : '（必填）'}`,
);

watch(
  () => props.show,
  (show) => {
    if (!show) return;
    note.value = '';
    targetDisp.value = tcDefaultTargetDisp(props.need) || '';
    reviewBefore.value = false;
    errorText.value = '';
    void nextTick(() => {
      noteEl.value?.focus();
    });
  },
  { immediate: true },
);

function pickDisp(value: string): void {
  targetDisp.value = value;
}

function onConfirm(): void {
  const r = tcParamConfirm(showDisp.value, note.value, targetDisp.value || null, reviewBefore.value);
  if (!r.ok || !r.result) {
    errorText.value = r.error || '';
    return;
  }
  emit('confirm', r.result);
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="show"
      id="tc-param-modal"
      class="tc-modal-overlay"
      role="dialog"
      aria-modal="true"
      @click.self="emit('cancel')"
    >
      <div class="tc-modal tc-param-modal">
        <div class="tc-modal-header">
          <h2 class="tc-modal-title">✏️ {{ title || '补充信息' }}</h2>
          <button type="button" class="tc-modal-close" aria-label="关闭" @click="emit('cancel')">×</button>
        </div>
        <div class="tc-modal-body">
          <div v-if="hint" class="tc-param-hint">{{ hint }}</div>
          <div v-if="showDisp" class="tc-param-box">
            <div class="tc-param-label">
              <template v-if="needDisp">方向</template>
              <template v-else>方向<span class="tc-param-opt">（选填：不选就自由排查）</span></template>
            </div>
            <div class="tc-seg" role="group" aria-label="方向">
              <button
                v-for="opt in dispOptions"
                :key="opt.value"
                type="button"
                class="tc-seg-btn"
                :class="{ on: targetDisp === opt.value }"
                @click="pickDisp(opt.value)"
              >{{ opt.label }}</button>
            </div>
          </div>
          <div class="tc-note-wrap">
            <div class="tc-param-label">{{ noteTitle }}</div>
            <textarea
              ref="noteEl"
              class="tc-note"
              rows="3"
              placeholder="具体要改哪里"
              :value="note"
              @input="note = ($event.target as HTMLTextAreaElement).value"
            ></textarea>
          </div>
          <label v-if="allowReviewCheckbox" class="tc-param-check" title="勾上：AI 改完先把草稿交回来给你看，你确认后才提交">
            <input v-model="reviewBefore" type="checkbox" />
            <span>提交前再复核</span>
          </label>
          <div v-if="errorText" class="tc-param-error">{{ errorText }}</div>
        </div>
        <div class="tc-modal-footer">
          <button type="button" class="tc-btn-ghost" @click="emit('cancel')">取消</button>
          <button type="button" class="tc-btn-primary" @click="onConfirm">确定</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.tc-modal-overlay {
  position: fixed;
  inset: 0;
  z-index: 2100;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--overlay);
}

.tc-modal {
  display: flex;
  flex-direction: column;
  width: 100%;
  max-height: 88vh;
  overflow: hidden;
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-8, 8px);
  background: var(--surface-solid, var(--surface-2));
  box-shadow: 0 12px 32px var(--shadow);
}

.tc-param-modal {
  max-width: 560px;
}

.tc-modal-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-bottom: 1px solid var(--bd);
}

.tc-modal-title {
  margin: 0;
  font-size: var(--fs-15, 15px);
  font-weight: var(--tc-fw-600, 600);
  color: var(--t);
}

.tc-modal-close {
  border: none;
  background: transparent;
  color: var(--t2);
  font-size: var(--fs-18, 18px);
  line-height: 1;
  cursor: pointer;
}

.tc-modal-close:hover {
  color: var(--t);
}

.tc-modal-body {
  padding: 14px 18px;
  overflow: auto;
}

.tc-param-hint {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  line-height: 1.7;
  margin-bottom: 10px;
  white-space: pre-wrap;
}

.tc-param-box {
  margin-bottom: 12px;
}

.tc-param-label {
  font-size: var(--fs-12, 12px);
  color: var(--t2);
  margin-bottom: 6px;
}

.tc-param-opt {
  color: var(--t2);
  opacity: 0.8;
  font-size: var(--fs-11, 11px);
}

.tc-seg {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tc-seg-btn {
  padding: 4px 10px;
  font-size: var(--fs-12, 12px);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-2);
  color: var(--t2);
  cursor: pointer;
}

.tc-seg-btn.on {
  border-color: var(--c);
  color: var(--c);
  background: color-mix(in srgb, var(--c) 14%, transparent);
}

.tc-note-wrap {
  margin-bottom: 10px;
}

.tc-note {
  width: 100%;
  box-sizing: border-box;
  resize: vertical;
  padding: 8px 10px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  background: var(--surface-2);
  outline: none;
  font-family: inherit;
}

.tc-note:focus {
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.tc-param-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-12, 12px);
  color: var(--t);
  cursor: pointer;
  margin-bottom: 4px;
}

.tc-param-error {
  font-size: var(--fs-12, 12px);
  color: var(--r);
  margin-top: 6px;
}

.tc-modal-footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding: 12px 18px;
  border-top: 1px solid var(--bd);
}

.tc-btn-ghost,
.tc-btn-primary {
  padding: 6px 14px;
  font-size: var(--fs-13, 13px);
  border-radius: var(--tc-radius-6, 6px);
  cursor: pointer;
}

.tc-btn-ghost {
  border: 1px solid var(--bd);
  background: var(--surface-2);
  color: var(--t);
}

.tc-btn-primary {
  border: 1px solid var(--c);
  background: var(--c);
  color: var(--surface-solid, var(--surface-2));
}
</style>
