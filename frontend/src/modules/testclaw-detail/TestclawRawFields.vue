<!--
  异常详情弹窗左侧：原始字段 / 经验信息 / 测试日志摘录。
  迁移自旧页 `renderRawDataFields(item, raw)`（含 `getRawFields`）：
  - 经验信息区（描述/结论/依据，带复制按钮）
  - 原始字段逐行展示；专项检查来源的字段区默认折叠在 `.tc-raw-fold` 内
  - 测试日志来源额外展示日志开头/结尾/错误上下文
  数据提取在 `testclawArgumentModel.ts`；复制逻辑沿用旧页 textarea + execCommand，
  纯展示组件，不直接请求接口。
-->
<script setup lang="ts">
import { computed } from 'vue';
import {
  buildExperienceInfo,
  buildLogExcerpts,
  getRawFields,
  rawFieldValueText,
  rawJsonCopyText,
} from './testclawArgumentModel';
import { asStr } from './tcTypes';
import type { TcRec } from './tcTypes';

const props = defineProps<{
  item: TcRec;
  raw: TcRec;
  review?: TcRec | null;
  reviews?: Record<string, TcRec>;
}>();

defineEmits<{
  (e: 'redeliver', reviewId: string | number): void;
}>();

const src = computed<string>(() => asStr(props.item.source));
const isCheck = computed<boolean>(() => src.value === '专项检查');
const fields = computed(() => getRawFields(src.value, props.raw, props.item));
const fieldViews = computed(() =>
  fields.value.map((f, i) => {
    const text = rawFieldValueText(f.value);
    return { key: `${f.label}#${i}`, label: f.label, text, multiline: text.includes('\n') };
  }),
);
const exp = computed(() => buildExperienceInfo(props.item, props.raw));

interface LogBlock {
  key: string;
  title: string;
  text: string;
  error?: boolean;
}

const logBlocks = computed<LogBlock[]>(() => {
  if (src.value !== '测试日志') return [];
  const ex = buildLogExcerpts(props.raw);
  const blocks: LogBlock[] = [];
  if (ex.head) blocks.push({ key: 'head', title: '📝 日志开头', text: ex.head });
  if (ex.tail) blocks.push({ key: 'tail', title: '📝 日志结尾', text: ex.tail });
  if (ex.errorLines) {
    blocks.push({ key: 'error', title: '⚠️ 错误上下文（前10条）', text: ex.errorLines, error: true });
  }
  return blocks;
});

function showToast(message: string, type: 'success' | 'error'): void {
  window.showToast?.(message, type);
}

function copyText(text: string): void {
  if (!text) {
    showToast('无可复制内容', 'error');
    return;
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(ta);
  if (ok) showToast('已复制到剪贴板', 'success');
  else showToast('复制失败，请重试', 'error');
}

function copyExp(): void {
  if (exp.value) copyText(exp.value.copyText);
}

function copyRaw(): void {
  copyText(rawJsonCopyText(props.item, props.raw));
}
</script>

<template>
  <div class="tc-raw-fields">
    <div v-if="exp" class="tc-exp-info">
      <div class="tc-exp-head">
        <span class="tc-exp-title">📖 经验信息</span>
        <button type="button" class="tc-copy-btn" @click="copyExp">复制</button>
      </div>
      <div class="tc-exp-body">
        <div v-if="exp.hasDesc" class="tc-exp-row">
          <span class="tc-exp-label">经验描述:</span> {{ exp.desc }}
        </div>
        <div v-if="exp.hasConclusion" class="tc-exp-row">
          <span class="tc-exp-label">经验结论:</span> {{ exp.conclusion }}
        </div>
        <div v-if="exp.hasBasis" class="tc-exp-row tc-exp-row-basis">
          <span class="tc-exp-label">经验依据:</span> {{ exp.basis }}
        </div>
      </div>
    </div>

    <details v-if="isCheck" class="tc-raw-fold">
      <summary>📋 原始字段（{{ fields.length }} 项）</summary>
      <div class="tc-raw-fold-body">
        <div class="tc-raw-copy-row">
          <button type="button" class="tc-copy-btn" @click="copyRaw">📋 复制</button>
        </div>
        <div class="tc-raw-list">
          <div v-for="f in fieldViews" :key="f.key" class="raw-field">
            <span class="raw-field-label">{{ f.label }}:</span>
            <span
              class="raw-field-val"
              :style="f.multiline ? { whiteSpace: 'pre-wrap' } : undefined"
            >{{ f.text }}</span>
          </div>
        </div>
      </div>
    </details>
    <div v-else class="tc-raw-section">
      <div class="tc-raw-head">
        <span class="tc-raw-title">📋 原始字段（{{ fields.length }} 项）</span>
        <button type="button" class="tc-copy-btn" @click="copyRaw">📋 复制</button>
      </div>
      <div class="tc-raw-list">
        <div v-for="f in fieldViews" :key="f.key" class="raw-field">
          <span class="raw-field-label">{{ f.label }}:</span>
          <span
            class="raw-field-val"
            :style="f.multiline ? { whiteSpace: 'pre-wrap' } : undefined"
          >{{ f.text }}</span>
        </div>
      </div>
    </div>

    <template v-for="(b, bi) in logBlocks" :key="b.key">
      <div :class="bi === 0 ? 'tc-log-block-first' : 'tc-log-block'">
        <div class="tc-log-title">{{ b.title }}</div>
        <pre class="tc-log-pre" :class="{ 'is-error': b.error }">{{ b.text }}</pre>
      </div>
    </template>
  </div>
</template>

<style scoped>
.tc-exp-info {
  background: color-mix(in srgb, var(--c) 5%, transparent);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  padding: 12px;
  margin-bottom: 12px;
}

.tc-exp-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.tc-exp-title {
  font-size: var(--fs-13, 13px);
  color: var(--c);
  font-weight: var(--tc-fw-600, 600);
}

.tc-exp-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.tc-exp-row {
  font-size: var(--fs-13, 13px);
  color: var(--t);
  line-height: 1.5;
}

.tc-exp-row-basis {
  color: var(--t2);
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.6;
}

.tc-exp-label {
  color: var(--t2);
  min-width: 80px;
  display: inline-block;
  font-weight: var(--tc-fw-600, 600);
}

.tc-copy-btn {
  padding: 2px 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-4, 4px);
  color: var(--t2);
  font-size: var(--fs-11, 11px);
  cursor: pointer;
}

.tc-raw-section {
  margin-top: 12px;
}

.tc-raw-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.tc-raw-title {
  font-size: var(--fs-13, 13px);
  color: var(--c);
  font-weight: var(--tc-fw-600, 600);
}

.tc-raw-copy-row {
  display: flex;
  justify-content: flex-end;
  margin-bottom: 6px;
}

.tc-raw-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.raw-field {
  display: flex;
  gap: 8px;
  padding: 5px 0;
  border-bottom: 1px solid var(--hover-bg-2);
}

.raw-field-label {
  color: var(--t2);
  min-width: 90px;
  flex-shrink: 0;
  font-size: var(--fs-13, 13px);
  font-weight: var(--tc-fw-600, 600);
}

.raw-field-val {
  color: var(--t);
  word-break: break-all;
  white-space: normal;
  font-size: var(--fs-13, 13px);
  line-height: 1.4;
}

.tc-log-block-first {
  margin-top: 12px;
}

.tc-log-block {
  margin-top: 8px;
}

.tc-log-title {
  font-size: var(--fs-13, 13px);
  color: var(--c);
  margin-bottom: 6px;
  font-weight: var(--tc-fw-600, 600);
}

.tc-log-pre {
  background: var(--surface-3);
  border: 1px solid var(--bd);
  border-radius: var(--tc-radius-6, 6px);
  padding: 10px;
  font-size: var(--fs-13, 13px);
  color: var(--t2);
  white-space: pre-wrap;
  word-break: break-all;
  max-height: 120px;
  overflow: auto;
  margin: 0;
}

.tc-log-pre.is-error {
  color: var(--r);
  max-height: 200px;
}
</style>
