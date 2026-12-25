<script setup lang="ts">
/**
 * 排除进程配置弹窗（迁移自 Web_UI/pages/monitor.js 的 openLeakExcludeModal 等逻辑）。
 * 进程名必须从建议下拉选择；原因可选。变更后关闭弹窗通知父组件刷新泄露列表。
 */
import { computed, ref, watch } from 'vue';
import { NButton, NModal, useMessage } from 'naive-ui';
import {
  addLeakExcludedProcess,
  getAllPrometheusProcesses,
  getLeakExcludedProcesses,
  removeLeakExcludedProcess,
} from '../../api/monitor';
import type { LeakExcludedItem } from '../../api/monitor';

const show = defineModel<boolean>('show', { default: false });
const emit = defineEmits<{ updated: [] }>();

const message = useMessage();

const pattern = ref('');
const reason = ref('');
const selectedFromList = ref(false);
const suggestVisible = ref(false);
const matches = ref<string[]>([]);
const highlightIdx = ref(-1);
const processes = ref<string[] | null>(null);
let processesPending: Promise<string[] | null> | null = null;
let inputSeq = 0;

const items = ref<LeakExcludedItem[]>([]);
const listLoading = ref(false);
const listError = ref('');
const patternSet = new Set<string>();
let listSeq = 0;

const suggestWrap = ref<HTMLDivElement | null>(null);

const shownMatches = computed(() => matches.value.slice(0, 50));

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function ensureProcesses(): Promise<void> {
  if (processes.value !== null) return;
  if (!processesPending) {
    processesPending = getAllPrometheusProcesses()
      .then((res) => {
        if (res.code !== 0 || !res.data) {
          message.error(`进程清单加载失败: ${res.msg || '接口返回异常'}`);
          return null;
        }
        processes.value = res.data;
        return res.data;
      })
      .catch((err) => {
        message.error(`进程清单加载失败: ${errorMessage(err)}`);
        return null;
      })
      .finally(() => {
        processesPending = null;
      });
  }
  await processesPending;
}

function hideSuggest(): void {
  suggestVisible.value = false;
  matches.value = [];
  highlightIdx.value = -1;
}

function selectItem(idx: number): void {
  const value = matches.value[idx];
  if (!value) return;
  pattern.value = value;
  selectedFromList.value = true;
  hideSuggest();
}

async function onPatternInput(event: Event): Promise<void> {
  const el = event.target as HTMLInputElement;
  pattern.value = el.value;
  selectedFromList.value = false;
  hideSuggest();
  const seq = ++inputSeq;
  const val = el.value.trim();
  if (!val) {
    matches.value = [];
    return;
  }
  await ensureProcesses();
  if (seq !== inputSeq) return;
  const lower = val.toLowerCase();
  const found = (processes.value || []).filter((p) => p.toLowerCase().includes(lower));
  matches.value = found;
  highlightIdx.value = -1;
  if (found.length === 0) {
    suggestVisible.value = false;
    return;
  }
  suggestVisible.value = true;
}

function onPatternKeydown(event: KeyboardEvent): void {
  const count = shownMatches.value.length;
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    if (count) highlightIdx.value = (highlightIdx.value + 1) % count;
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    if (count) highlightIdx.value = (highlightIdx.value - 1 + count) % count;
  } else if (event.key === 'Enter') {
    if (highlightIdx.value >= 0 && shownMatches.value[highlightIdx.value]) {
      selectItem(highlightIdx.value);
    } else {
      void addExclude();
    }
  } else if (event.key === 'Escape') {
    hideSuggest();
  }
}

function onBodyClick(event: MouseEvent): void {
  const target = event.target as Node | null;
  if (suggestWrap.value && target && suggestWrap.value.contains(target)) return;
  hideSuggest();
}

async function loadExcludeList(): Promise<void> {
  const seq = ++listSeq;
  listLoading.value = true;
  listError.value = '';
  try {
    const res = await getLeakExcludedProcesses();
    if (seq !== listSeq) return;
    if (res.code !== 0 || !res.data) {
      listError.value = `加载失败${res.msg ? ': ' + res.msg : ''}`;
      return;
    }
    patternSet.clear();
    for (const item of res.data) patternSet.add(item.pattern);
    items.value = res.data;
  } catch (err) {
    if (seq !== listSeq) return;
    listError.value = `加载失败: ${errorMessage(err)}`;
  } finally {
    if (seq === listSeq) listLoading.value = false;
  }
}

async function addExclude(): Promise<void> {
  const value = pattern.value.trim();
  if (!value) {
    message.warning('请选择或输入进程名');
    return;
  }
  if (!selectedFromList.value) {
    message.warning('请从下拉列表选择一个进程名，禁止手动输入');
    return;
  }
  if (patternSet.has(value)) {
    message.warning(`进程「${value}」已在排除列表中，无需重复添加`);
    return;
  }
  try {
    const res = await addLeakExcludedProcess(value, reason.value.trim());
    if (res.code === 0) {
      pattern.value = '';
      reason.value = '';
      selectedFromList.value = false;
      hideSuggest();
      await loadExcludeList();
    } else {
      message.error(`添加失败: ${res.msg || '未知错误'}`);
    }
  } catch (err) {
    message.error(`添加失败: ${errorMessage(err)}`);
  }
}

async function removeExclude(value: string): Promise<void> {
  try {
    const res = await removeLeakExcludedProcess(value);
    if (res.code === 0) {
      await loadExcludeList();
    } else {
      message.error(`移除失败: ${res.msg || '未知错误'}`);
    }
  } catch (err) {
    message.error(`移除失败: ${errorMessage(err)}`);
  }
}

function resetState(): void {
  pattern.value = '';
  reason.value = '';
  selectedFromList.value = false;
  hideSuggest();
}

watch(show, (open) => {
  if (open) {
    resetState();
    void loadExcludeList();
    void ensureProcesses();
  } else {
    hideSuggest();
    emit('updated');
  }
});
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    title="排除进程配置"
    style="width: 560px"
    :mask-closable="true"
  >
    <div id="leak-exclude-modal" class="lk-modal-body" @click="onBodyClick">
      <div class="lk-form-row">
        <div ref="suggestWrap" class="lk-suggest-wrap">
          <input
            id="leak-exclude-pattern"
            v-model="pattern"
            class="lk-input lk-pattern-input"
            type="text"
            placeholder="输入进程名或从下拉选择"
            autocomplete="off"
            @input="onPatternInput"
            @keydown="onPatternKeydown"
          />
          <div
            v-show="suggestVisible"
            id="leak-exclude-suggest"
            class="lk-suggest"
            @mousedown.prevent
          >
            <button
              v-for="(item, idx) in shownMatches"
              :key="item"
              type="button"
              class="leak-suggest-item"
              :class="{ 'lk-suggest-active': idx === highlightIdx }"
              :data-idx="idx"
              @click="selectItem(idx)"
            >{{ item }}</button>
          </div>
        </div>
        <input
          id="leak-exclude-reason"
          v-model="reason"
          class="lk-input lk-reason-input"
          type="text"
          placeholder="原因（可选）"
          autocomplete="off"
        />
        <NButton class="lk-add-btn" type="primary" @click="addExclude">添加排除</NButton>
      </div>
      <div id="leak-exclude-list" class="lk-list">
        <div class="lk-list-head">
          <span class="lk-col-pattern">进程名</span>
          <span class="lk-col-reason">原因</span>
          <span class="lk-col-time">添加时间</span>
          <span class="lk-col-op"></span>
        </div>
        <div v-if="listLoading" class="lk-list-state lk-list-loading">加载中...</div>
        <div v-else-if="listError" class="lk-list-state lk-list-error">{{ listError }}</div>
        <div v-else-if="items.length === 0" class="lk-list-state lk-list-empty">暂无排除进程</div>
        <template v-else>
          <div
            v-for="item in items"
            :key="item.pattern"
            class="lk-list-row"
            :data-pattern="item.pattern"
          >
            <span class="lk-col-pattern">{{ item.pattern }}</span>
            <span class="lk-col-reason">{{ item.reason || '-' }}</span>
            <span class="lk-col-time">{{ item.excluded_at ? item.excluded_at.slice(0, 16) : '' }}</span>
            <span class="lk-col-op">
              <NButton class="lk-remove-btn" size="tiny" @click="removeExclude(item.pattern)">移除</NButton>
            </span>
          </div>
        </template>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.lk-modal-body {
  --lk-radius-4: 4px;
  --lk-radius-6: 6px;
  --lk-fs-11: 11px;
  --lk-fs-12: 12px;
  --lk-fs-13: 13px;
  --lk-fw-500: 500;
}

.lk-form-row {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  margin-bottom: 12px;
}

.lk-suggest-wrap {
  position: relative;
  width: 220px;
}

.lk-input {
  background: var(--bg2);
  color: var(--t);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-6);
  padding: 6px 10px;
  font-size: var(--lk-fs-13);
  width: 100%;
  min-width: 0;
}

.lk-input:focus {
  outline: none;
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.lk-suggest-wrap .lk-pattern-input {
  font-family: monospace;
  font-size: var(--lk-fs-12);
}

.lk-reason-input {
  flex: 1;
  min-width: 120px;
}

.lk-suggest {
  display: block;
  position: absolute;
  top: 100%;
  left: 0;
  right: 0;
  z-index: 9600;
  max-height: 240px;
  overflow-y: auto;
  margin-top: 2px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-6);
  box-shadow: var(--shadow);
}

.leak-suggest-item {
  display: block;
  width: 100%;
  text-align: left;
  padding: 7px 12px;
  font-size: var(--lk-fs-12);
  font-family: monospace;
  cursor: pointer;
  border: 0;
  border-bottom: 1px solid var(--bd);
  background: transparent;
  color: var(--t);
  word-break: break-all;
  transition: background 0.1s;
}

.leak-suggest-item:last-child {
  border-bottom: 0;
}

.leak-suggest-item:hover,
.leak-suggest-item.lk-suggest-active {
  background: color-mix(in srgb, var(--c) 15%, transparent);
  color: var(--c);
}

.lk-add-btn {
  flex: none;
}

.lk-list {
  max-height: 50vh;
  overflow-y: auto;
  min-height: 120px;
}

.lk-list-head,
.lk-list-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 160px 120px 50px;
  align-items: center;
  gap: 8px;
}

.lk-list-head {
  font-size: var(--lk-fs-12);
  color: var(--t2);
  font-weight: var(--lk-fw-500);
}

.lk-list-head > span {
  padding: 6px 8px;
  border-bottom: 2px solid var(--bd);
  text-align: left;
}

.lk-list-row > span {
  padding: 6px 8px;
  border-bottom: 1px solid var(--bd);
  font-size: var(--lk-fs-12);
  min-width: 0;
}

.lk-list-row .lk-col-pattern {
  font-family: monospace;
  color: var(--t);
  word-break: break-all;
}

.lk-list-row .lk-col-reason {
  color: var(--t2);
  word-break: break-word;
}

.lk-list-row .lk-col-time {
  color: var(--t2);
  font-size: var(--lk-fs-11);
}

.lk-list-row .lk-col-op {
  text-align: left;
}

.lk-list-head .lk-col-op {
  border-bottom: 2px solid var(--bd);
}

.lk-remove-btn {
  --n-color: transparent;
  --n-color-hover: color-mix(in srgb, var(--r) 10%, transparent);
  --n-color-pressed: color-mix(in srgb, var(--r) 16%, transparent);
  --n-border: 1px solid transparent;
  --n-border-hover: 1px solid color-mix(in srgb, var(--r) 30%, transparent);
  --n-text-color: var(--r);
  --n-text-color-hover: var(--r);
  --n-text-color-pressed: var(--r);
  --n-font-size: var(--lk-fs-11);
  padding: 2px 6px;
}

.lk-list-state {
  padding: 16px;
  text-align: center;
  font-size: var(--lk-fs-13);
}

.lk-list-loading,
.lk-list-empty {
  color: var(--t2);
}

.lk-list-error {
  color: var(--r);
}
</style>
