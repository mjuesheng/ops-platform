/**
 * 批量操作执行/上传结果列表：勾选行、全选/取消/选失败，把去重后的 env_ip 应用到目标环境。
 * 行渲染与状态色口径沿用旧 batch-ops.js（boRenderExecuteResult / boRenderUploadResult）。
 */
<script setup lang="ts">
import { computed } from 'vue';
import { NButton, NCheckbox } from 'naive-ui';
import type { BatchResultRow } from './batchOpsModel';
import { isFailedResult, selectedEnvIps } from './batchOpsModel';

const props = defineProps<{
  summary: string;
  rows: BatchResultRow[];
  applyLabel: string;
  selectedKeys: string[];
}>();
const emit = defineEmits<{
  'update:selectedKeys': [value: string[]];
  apply: [envIps: string[]];
}>();

const selectedSet = computed(() => new Set(props.selectedKeys));

function setKeys(next: string[]): void {
  emit('update:selectedKeys', next);
}

function toggle(key: string, checked: boolean): void {
  const next = new Set(props.selectedKeys);
  if (checked) next.add(key);
  else next.delete(key);
  setKeys([...next]);
}

function selectAll(): void {
  setKeys(props.rows.map((row) => row.key));
}

function deselectAll(): void {
  setKeys([]);
}

function selectFailed(): void {
  setKeys(props.rows.filter(isFailedResult).map((row) => row.key));
}

function applySelection(): void {
  const ips = selectedEnvIps(props.rows, props.selectedKeys);
  if (ips.length === 0) return;
  emit('apply', ips);
}
</script>

<template>
  <div id="bo-results" class="bo-results">
    <div class="bo-results-head">
      <strong class="bo-results-title">执行结果</strong>
      <span id="bo-results-summary" class="bo-results-summary">{{ summary }}</span>
      <NButton size="tiny" @click="selectAll">全选</NButton>
      <NButton size="tiny" @click="deselectAll">取消</NButton>
      <NButton size="tiny" @click="selectFailed">选失败</NButton>
      <NButton
        v-if="applyLabel"
        id="bo-apply-results-btn"
        class="bo-apply-btn"
        size="tiny"
        type="primary"
        @click="applySelection"
      >
        {{ applyLabel }}
      </NButton>
    </div>
    <div id="bo-results-list" class="bo-results-list">
      <div v-for="row in rows" :id="`bo-item-${row.key}`" :key="row.key" class="bo-result-row">
        <NCheckbox
          :checked="selectedSet.has(row.key)"
          @update:checked="(checked: boolean) => toggle(row.key, checked)"
        />
        <div class="bo-result-content">
          <div class="bo-result-head">
            <span class="bo-result-ip">{{ row.displayIp }}</span>
            <span
              :id="`bo-status-${row.key}`"
              class="bo-result-status"
              :style="{ color: row.statusColor }"
            >{{ row.statusText }}</span>
            <span :id="`bo-duration-${row.key}`" class="bo-result-duration">{{ row.durationText }}</span>
          </div>
          <pre
            v-show="row.outputText"
            :id="`bo-output-${row.key}`"
            class="bo-result-output"
            :style="{ color: row.outputColor }"
          >{{ row.outputText }}</pre>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bo-results {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.bo-results-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-13, 13px);
}
.bo-results-title {
  color: var(--t);
}
.bo-results-summary {
  color: var(--t2);
  margin-right: auto;
}
.bo-apply-btn {
  margin-left: auto;
}
.bo-results-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 300px;
  overflow-y: auto;
}
.bo-result-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
}
.bo-result-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bo-result-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--fs-13, 13px);
}
.bo-result-ip {
  font-family: monospace;
  color: var(--t);
}
.bo-result-status {
  font-size: var(--fs-12, 12px);
}
.bo-result-duration {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}
.bo-result-output {
  margin: 0;
  max-height: 140px;
  overflow: auto;
  white-space: pre-wrap;
  font-family: monospace;
  font-size: var(--fs-12, 12px);
}
</style>
