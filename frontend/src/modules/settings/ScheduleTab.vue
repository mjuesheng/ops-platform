<script setup lang="ts">
/**
 * 系统设置 · 定时任务标签（原 settings.js 的 renderScheduleConfigUI 与流水线同步范围）。
 * 保留 #<task>-enabled / #<task>-time / #resource_leak-days 等既有锚点（e2e 依赖）。
 */
import { computed } from 'vue';
import { NButton } from 'naive-ui';
import { Trash2 } from 'lucide-vue-next';
import {
  TASK_NAME_MAP,
  WEEK_DAY_NAMES,
  type ScheduleMode,
  type ScheduleTaskForm,
} from './settingsModel';
import {
  normalizeIntervalValue,
  normalizeLeakDays,
  useScheduleSettings,
  type SyncRuleRow,
} from './useScheduleSettings';

const {
  forms,
  rules,
  loading,
  loadError,
  saving,
  addingRule,
  productTree,
  cronOf,
  descOf,
  setWeekDay,
  load,
  save,
  addRule,
  removeRule,
  setRuleProduct,
  versionsOf,
} = useScheduleSettings();

const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const productTreeNames = computed(() => (productTree.value || []).map((item) => item.name));

function onWeekDayChange(form: ScheduleTaskForm, day: number, event: Event): void {
  setWeekDay(form, day, (event.target as HTMLInputElement).checked);
}

function onProductChange(row: SyncRuleRow, event: Event): void {
  setRuleProduct(row, (event.target as HTMLSelectElement).value);
}

function onPathsInput(row: SyncRuleRow, event: Event): void {
  row.pathsText = (event.target as HTMLInputElement).value;
}

function onTypeChange(form: ScheduleTaskForm, event: Event): void {
  form.type = (event.target as HTMLSelectElement).value as ScheduleMode;
}

function onIntervalChange(form: ScheduleTaskForm): void {
  form.intervalValue = normalizeIntervalValue(form.intervalUnit, form.intervalValue);
}

function onIntervalUnitChange(form: ScheduleTaskForm, event: Event): void {
  form.intervalUnit = (event.target as HTMLSelectElement).value as ScheduleTaskForm['intervalUnit'];
  form.intervalValue = normalizeIntervalValue(form.intervalUnit, form.intervalValue);
}

function onDaysChange(form: ScheduleTaskForm): void {
  form.days = normalizeLeakDays(form.days);
}

defineExpose({ reload: load });
</script>

<template>
  <div class="settings-task-list">
    <template v-if="loadError">
      <div class="settings-load-error" role="alert">
        <span>{{ loadError }}</span>
        <n-button size="small" :loading="loading" @click="load">重试</n-button>
      </div>
    </template>
    <template v-else-if="forms.length">
      <div v-for="form in forms" :key="form.name" class="stat-card settings-card">
        <div class="settings-task-heading">
          <h3 class="settings-card-title">{{ TASK_NAME_MAP[form.name] || form.name }}</h3>
          <label class="settings-check">
            <input :id="`${form.name}-enabled`" type="checkbox" v-model="form.enabled">
            <span class="settings-task-enabled">启用</span>
          </label>
        </div>

        <div class="settings-task-fields">
          <div class="settings-field">
            <label :for="`${form.name}-type`">执行方式</label>
            <select
              :id="`${form.name}-type`"
              class="settings-control"
              :value="form.type"
              @change="onTypeChange(form, $event)"
            >
              <option value="daily">每天定时</option>
              <option value="weekly">每周定时</option>
              <option value="interval">周期执行</option>
            </select>
          </div>

          <div v-show="form.type === 'daily'" :id="`${form.name}-daily-config`" class="settings-field">
            <label :for="`${form.name}-time`">执行时间</label>
            <input :id="`${form.name}-time`" v-model="form.time" type="time" class="settings-control">
          </div>

          <div v-show="form.type === 'weekly'" :id="`${form.name}-weekly-config`" class="settings-field settings-weekly">
            <label :for="`${form.name}-weekly-time`">执行时间</label>
            <input :id="`${form.name}-weekly-time`" v-model="form.weeklyTime" type="time" class="settings-control">
            <span :id="`${form.name}-week-label`">执行日期</span>
            <div class="settings-weekdays" role="group" :aria-labelledby="`${form.name}-week-label`">
              <label v-for="day in WEEK_ORDER" :key="day" class="settings-check">
                <input
                  :id="`${form.name}-week-${day}`"
                  type="checkbox"
                  :value="day"
                  :checked="form.weekDays.includes(day)"
                  @change="onWeekDayChange(form, day, $event)"
                >
                {{ WEEK_DAY_NAMES[day] }}
              </label>
            </div>
          </div>

          <div v-show="form.type === 'interval'" :id="`${form.name}-interval-config`" class="settings-field">
            <label :for="`${form.name}-interval-value`">执行周期</label>
            <div class="settings-interval">
              <input
                :id="`${form.name}-interval-value`"
                v-model.number="form.intervalValue"
                type="number"
                min="1"
                :max="form.intervalUnit === 'minutes' ? 59 : 23"
                class="settings-control"
                @change="onIntervalChange(form)"
              >
              <select
                :id="`${form.name}-interval-unit`"
                :value="form.intervalUnit"
                aria-label="周期单位"
                class="settings-control"
                @change="onIntervalUnitChange(form, $event)"
              >
                <option value="minutes">分钟</option>
                <option value="hours">小时</option>
              </select>
            </div>
          </div>
        </div>

        <div class="settings-task-preview">
          <span>Cron:</span>
          <code :id="`${form.name}-cron-text`">{{ cronOf(form) }}</code>
          <span :id="`${form.name}-desc-text`" class="settings-desc-text">{{ descOf(form) }}</span>
        </div>

        <div v-if="form.name === 'resource_leak'" class="settings-task-days">
          <label for="resource_leak-days">检测天数</label>
          <input id="resource_leak-days" v-model.number="form.days" type="number" min="1" max="90" class="settings-control" @change="onDaysChange(form)">
          <span class="settings-task-days-note">天内的内存数据用于趋势分析</span>
        </div>

        <div v-if="form.name === 'pipeline_sync'" class="settings-sync-rules">
          <div class="settings-sync-head">
            <h4 class="settings-sync-title">同步范围</h4>
            <n-button size="small" :loading="addingRule" @click="addRule">➕ 添加规则</n-button>
          </div>
          <p class="settings-sync-intro">配置定时同步时从 CRH 拉取哪些产品和版本的流水线，以及指定目录路径。</p>
          <div id="sync-rules-list" class="settings-sync-list">
            <div v-for="row in rules" :key="row.key" class="sync-rule-item">
              <template v-if="row.readonly">
                <span class="sync-rule-product-text">{{ row.product || 'HCI' }}</span>
                <span class="sync-rule-version-text">{{ row.version || '' }}</span>
                <span class="sync-rule-paths-text" :title="row.pathsText">{{ row.pathsText || '(无目录)' }}</span>
              </template>
              <template v-else>
                <select class="sync-rule-product" :value="row.product" @change="onProductChange(row, $event)">
                  <option v-for="product in (productTreeNames)" :key="product" :value="product">{{ product }}</option>
                </select>
                <select v-model="row.version" class="sync-rule-version">
                  <option value="">选择版本</option>
                  <option v-for="version in versionsOf(row.product)" :key="version" :value="version">{{ version }}</option>
                </select>
                <input
                  class="sync-rule-paths"
                  type="text"
                  placeholder="目录路径 (逗号分隔)"
                  :value="row.pathsText"
                  @input="onPathsInput(row, $event)"
                >
              </template>
              <n-button size="small" class="sync-rule-remove" aria-label="删除" @click="removeRule(row.key)">
                <template #icon><Trash2 :size="14" /></template>
              </n-button>
            </div>
          </div>
        </div>
      </div>

      <div class="settings-schedule-actions">
        <n-button :disabled="loading" @click="load">重置</n-button>
        <n-button type="primary" :loading="saving" @click="save">保存配置</n-button>
      </div>
    </template>
    <p v-else class="settings-loading">加载中…</p>
  </div>
</template>

<style scoped>
.settings-task-enabled {
  color: var(--t2);
}

.settings-desc-text {
  color: var(--t2);
}

.settings-task-days-note {
  font-size: var(--fs-13, 13px);
  color: var(--t2);
}

.settings-sync-rules {
  margin-top: 20px;
  padding: 16px;
  background: var(--surface-2);
  border-radius: var(--console-action-radius, 12px);
}

.settings-sync-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.settings-sync-title {
  margin: 0;
  font-size: var(--fs-14, 14px);
  color: var(--t);
}

.settings-sync-intro {
  margin: 0 0 16px;
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.settings-sync-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.sync-rule-item {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 10px 12px;
  background: var(--surface-3);
  border-radius: var(--console-action-radius, 8px);
  flex-wrap: wrap;
}

.sync-rule-product-text {
  padding: 6px 12px;
  background: var(--surface-2);
  border-radius: var(--console-action-radius, 6px);
  color: var(--c);
  font-size: var(--fs-13, 13px);
  min-width: 60px;
  text-align: center;
}

.sync-rule-version-text {
  padding: 6px 12px;
  background: var(--surface-2);
  border-radius: var(--console-action-radius, 6px);
  color: var(--t);
  font-size: var(--fs-13, 13px);
  min-width: 80px;
  text-align: center;
}

.sync-rule-paths-text {
  padding: 6px 12px;
  background: var(--surface-2);
  border-radius: var(--console-action-radius, 6px);
  color: var(--t2);
  font-size: var(--fs-12, 12px);
  flex: 1;
  min-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sync-rule-product {
  width: 120px;
  padding: 8px 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--console-action-radius, 6px);
  color: var(--t);
  font-size: var(--fs-13, 13px);
}

.sync-rule-version {
  width: 150px;
  padding: 8px 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--console-action-radius, 6px);
  color: var(--t);
  font-size: var(--fs-13, 13px);
}

.sync-rule-paths {
  flex: 1;
  min-width: 200px;
  padding: 8px 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--console-action-radius, 6px);
  color: var(--t);
  font-size: var(--fs-13, 13px);
}

.sync-rule-remove {
  color: var(--r);
}

.settings-schedule-actions {
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  margin-top: 24px;
}

.settings-load-error {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  color: var(--r);
  font-size: var(--fs-13, 13px);
}

.settings-loading {
  margin: 0;
  padding: 24px;
  color: var(--t2);
}
</style>
