<script setup lang="ts">
/**
 * 场景自定义定时任务卡片（迁移自旧 renderTimedTaskCard 中的单条/合并卡片）。
 * 仅负责本卡片字段编辑、合并态时间点增删；复制/删除由父级处理数组。
 * 旧实现通过全局 batchTimedTasks 与 DOM 同步，这里直接修改父级传入的响应式任务对象。
 */
import { computed, ref } from 'vue';
import { NButton, NCheckbox, NInput } from 'naive-ui';
import { WEEKDAY_LABELS, isValidHhmmss, type TimedTaskEntry, type TimedTaskVariable } from './sceneWorkspaceModel';

const props = defineProps<{ task: TimedTaskEntry; index: number }>();
const emit = defineEmits<{ copy: []; remove: [] }>();

const showAddTime = ref(false);
const newTime = ref('');

const task = computed(() => props.task);
const merged = computed(
  () => Boolean(task.value._group_id && task.value._trigger_times && task.value._trigger_times.length > 1),
);

const title = computed(() => {
  if (merged.value) {
    const members = task.value._original_members || [];
    return `定时任务 ${members.map((m) => `#${m._original_index ?? 0}`).join(' ')}`;
  }
  return `定时任务 #${task.value._original_index ?? props.index + 1}`;
});

function notify(message: string, type: 'error' | 'warn' | 'success' | 'info' = 'info'): void {
  window.showToast?.(message, type);
}

function setTriggerTimes(times: string[]): void {
  task.value._trigger_times = times;
  task.value.trigger_time = times.join(',');
}

function removeTime(timeIndex: number): void {
  const times = [...(task.value._trigger_times || [])];
  times.splice(timeIndex, 1);
  setTriggerTimes(times);
}

function confirmAddTime(): void {
  const t = newTime.value.trim();
  if (!t || !isValidHhmmss(t)) {
    notify('触发时间格式错误，应为 HH:MM:SS', 'error');
    return;
  }
  const times = [...(task.value._trigger_times || [])];
  if (times.includes(t)) {
    notify(`触发时间 ${t} 已存在`, 'warn');
    return;
  }
  times.push(t);
  times.sort();
  setTriggerTimes(times);
  showAddTime.value = false;
  newTime.value = '';
}

function validateSingleTime(value: string): void {
  const times = String(value || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  for (const time of times) {
    if (!isValidHhmmss(time)) {
      notify(`触发时间 "${time}" 格式错误，应为 HH:MM:SS`, 'error');
      return;
    }
  }
}

function isDayChecked(day: number): boolean {
  return (task.value.trigger_date || []).includes(day);
}

function toggleDate(day: number, checked: boolean): void {
  const set = new Set(task.value.trigger_date || []);
  if (checked) set.add(day);
  else set.delete(day);
  task.value.trigger_date = [...set].sort((a, b) => a - b);
}

function variables(): TimedTaskVariable[] {
  return task.value.variables || [];
}

function addVariable(): void {
  task.value.variables = [...variables(), { name: '', value: '' }];
}

function removeVariable(varIndex: number): void {
  const next = [...variables()];
  next.splice(varIndex, 1);
  task.value.variables = next;
}
</script>

<template>
  <div class="tt-card" :class="{ 'tt-card-merged': merged }">
    <div class="tt-head">
      <div class="tt-title">{{ title }}</div>
      <div class="tt-actions">
        <NButton quaternary size="tiny" title="复制" @click="emit('copy')">复制</NButton>
        <NButton quaternary size="tiny" type="error" title="删除" @click="emit('remove')">删除</NButton>
      </div>
    </div>

    <div class="tt-field">
      <div class="tt-label">触发时间</div>
      <div v-if="merged" class="tt-time-chips">
        <span v-for="(tm, ti) in task._trigger_times" :key="`${tm}-${ti}`" class="tt-time-chip">
          <span class="tt-time-chip-text">{{ tm }}</span>
          <button
            type="button"
            class="tt-time-chip-close"
            aria-label="关闭"
            title="移除该时间"
            @click="removeTime(ti)"
          >
            ×
          </button>
        </span>
        <NButton v-if="!showAddTime" size="tiny" @click="showAddTime = true">+ 添加</NButton>
        <span v-else class="tt-add-time">
          <NInput
            v-model:value="newTime"
            size="small"
            placeholder="HH:MM:SS"
            class="tt-new-time-input"
            @keyup.enter="confirmAddTime"
          />
          <NButton size="tiny" type="primary" @click="confirmAddTime">添加</NButton>
          <NButton size="tiny" @click="showAddTime = false; newTime = ''">取消</NButton>
        </span>
      </div>
      <NInput
        v-else
        :value="task.trigger_time"
        size="small"
        placeholder="HH:MM:SS"
        class="tt-time"
        @update:value="(v: string) => (task.trigger_time = v)"
        @blur="validateSingleTime(task.trigger_time || '')"
      />
    </div>

    <div class="tt-grid3">
      <div class="tt-field">
        <div class="tt-label">代码仓库</div>
        <NInput
          :value="task.repo_url"
          size="small"
          class="tt-repo"
          @update:value="(v: string) => (task.repo_url = v)"
        />
      </div>
      <div class="tt-field">
        <div class="tt-label">触发分支</div>
        <NInput
          :value="task.branch"
          size="small"
          class="tt-branch"
          @update:value="(v: string) => (task.branch = v)"
        />
      </div>
      <div class="tt-field">
        <div class="tt-label">标签值</div>
        <NInput
          :value="task.tag"
          size="small"
          placeholder="可选"
          class="tt-tag"
          @update:value="(v: string) => (task.tag = v)"
        />
      </div>
    </div>

    <div class="tt-field">
      <div class="tt-label">触发日期</div>
      <div class="tt-date-cb">
        <NCheckbox
          v-for="(label, day) in WEEKDAY_LABELS"
          :key="day"
          :checked="isDayChecked(day)"
          :label="`周${label}`"
          @update:checked="(checked: boolean) => toggleDate(day, checked)"
        />
      </div>
    </div>

    <div class="tt-field">
      <div class="tt-label">参数变量</div>
      <div v-if="variables().length === 0" class="tt-var-empty">无变量</div>
      <div v-for="(v, vi) in variables()" :key="vi" class="tt-var-row">
        <NInput v-model:value="v.name" size="small" placeholder="变量名" class="tt-var-name" />
        <NInput v-model:value="v.value" size="small" placeholder="变量值" class="tt-var-value" />
        <NButton
          quaternary
          size="tiny"
          type="error"
          aria-label="删除变量"
          title="删除变量"
          @click="removeVariable(vi)"
        >
          ×
        </NButton>
      </div>
      <NButton size="tiny" class="tt-add-var-btn" @click="addVariable">+ 添加变量</NButton>
    </div>
  </div>
</template>

<style scoped>
.tt-card {
  --sctt-fw-600: 600;
  border: 1px solid var(--bd);
  border-radius: var(--sctt-radius-8, 8px);
  background: var(--bg2);
  padding: var(--sctt-pad-12, 12px);
  display: flex;
  flex-direction: column;
  gap: var(--sctt-gap-10, 10px);
}
.tt-card-merged {
  border-color: var(--c);
  background: color-mix(in srgb, var(--c) 4%, var(--bg2));
}
.tt-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--sctt-gap-8, 8px);
}
.tt-title {
  font-size: var(--sctt-fs-13, 13px);
  font-weight: var(--sctt-fw-600);
  color: var(--t);
}
.tt-actions {
  display: flex;
  gap: var(--sctt-gap-4, 4px);
}
.tt-field {
  display: flex;
  flex-direction: column;
  gap: var(--sctt-gap-4, 4px);
  min-width: 0;
}
.tt-label {
  font-size: var(--sctt-fs-12, 12px);
  color: var(--t2);
}
.tt-grid3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: var(--sctt-gap-8, 8px);
}
.tt-time-chips {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--sctt-gap-6, 6px);
}
.tt-time-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--sctt-gap-4, 4px);
  padding: 2px 4px 2px 8px;
  border: 1px solid var(--bd);
  border-radius: var(--sctt-radius-12, 12px);
  background: var(--surface);
  font-size: var(--sctt-fs-12, 12px);
  color: var(--t);
}
.tt-time-chip-text {
  font-family: Consolas, Menlo, monospace;
}
.tt-time-chip-close {
  border: none;
  background: transparent;
  color: var(--t2);
  font-size: var(--sctt-fs-14, 14px);
  line-height: 1;
  padding: 0 2px;
  cursor: pointer;
}
.tt-time-chip-close:hover {
  color: var(--r);
}
.tt-add-time {
  display: inline-flex;
  align-items: center;
  gap: var(--sctt-gap-4, 4px);
  flex: 1;
  min-width: 200px;
}
.tt-date-cb {
  display: flex;
  flex-wrap: wrap;
  gap: var(--sctt-gap-10, 10px);
}
.tt-var-row {
  display: flex;
  align-items: center;
  gap: var(--sctt-gap-6, 6px);
}
.tt-var-name {
  width: 120px;
  flex: none;
}
.tt-var-value {
  flex: 1;
  min-width: 0;
}
.tt-var-empty {
  font-size: var(--sctt-fs-12, 12px);
  color: var(--t2);
}
.tt-add-var-btn {
  align-self: flex-start;
}
</style>
