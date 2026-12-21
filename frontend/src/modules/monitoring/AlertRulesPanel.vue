<script setup lang="ts">
/**
 * 告警规则配置面板：展示内置规则并支持页面修改开关、阈值、级别与持续时长。
 * 保存后由后端写入本机 Prometheus 规则文件并重载；非管理员只读。
 */
import { computed, h, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  NButton,
  NDataTable,
  NInputNumber,
  NSelect,
  NSpin,
  NSwitch,
  NTag,
} from 'naive-ui';
import type { DataTableColumn } from 'naive-ui';
import { RefreshCw, RotateCcw, Save } from 'lucide-vue-next';
import { getMonitorAlertRules, saveMonitorAlertRules } from '../../api/monitoring';
import type {
  AlertDuration,
  AlertRule,
  AlertRuleUpdate,
  AlertRulesResponse,
  AlertSeverity,
} from './types';

const emit = defineEmits<{
  (e: 'loaded', payload: { enabled: number; total: number }): void;
  (e: 'saved', payload: { enabled: number; total: number }): void;
}>();

const DURATION_OPTIONS: { label: string; value: AlertDuration }[] = [
  { label: '1 分钟', value: '1m' },
  { label: '5 分钟', value: '5m' },
  { label: '10 分钟', value: '10m' },
  { label: '15 分钟', value: '15m' },
  { label: '30 分钟', value: '30m' },
  { label: '1 小时', value: '1h' },
];
const SEVERITY_OPTIONS: { label: string; value: AlertSeverity }[] = [
  { label: '警告', value: 'warning' },
  { label: '严重', value: 'critical' },
];

const rules = ref<AlertRule[]>([]);
const snapshot = ref('');
const canEdit = ref(false);
const loaded = ref(false);
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const saveError = ref('');
const saveNotice = ref('');
const updatedBy = ref('');
const updatedAt = ref<string | null>(null);
let controller: AbortController | undefined;

const enabledCount = computed(() => rules.value.filter((rule) => rule.enabled).length);
const editableState = (list: AlertRule[]) =>
  JSON.stringify(
    list.map((rule) => ({
      key: rule.key,
      enabled: rule.enabled,
      threshold: rule.threshold,
      severity: rule.severity,
      duration: rule.duration,
    })),
  );
const dirty = computed(
  () => loaded.value && editableState(rules.value) !== snapshot.value,
);
const formError = computed(() => {
  for (const rule of rules.value) {
    if (rule.threshold_min === null) continue;
    const max = rule.threshold_max ?? rule.threshold_min;
    if (
      rule.threshold === null ||
      !Number.isFinite(rule.threshold) ||
      rule.threshold < rule.threshold_min ||
      rule.threshold > max
    ) {
      return `${rule.title}的阈值需在 ${rule.threshold_min}~${max} 之间`;
    }
  }
  return '';
});

const formatTime = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString('zh-CN', { hour12: false });
};

function applyView(view: AlertRulesResponse): void {
  rules.value = (view.rules || []).map((rule) => ({ ...rule }));
  snapshot.value = editableState(rules.value);
  canEdit.value = Boolean(view.can_edit);
  updatedBy.value = view.updated_by || '';
  updatedAt.value = view.updated_at || null;
  loaded.value = true;
}

async function load(): Promise<void> {
  controller?.abort();
  const request = (controller = new AbortController());
  loading.value = true;
  error.value = '';
  saveError.value = '';
  try {
    const view = await getMonitorAlertRules(request.signal);
    if (request.signal.aborted) return;
    applyView(view);
    saveNotice.value = '';
    emit('loaded', { enabled: enabledCount.value, total: rules.value.length });
  } catch (err) {
    if (request.signal.aborted) return;
    loaded.value = false;
    error.value = err instanceof Error ? err.message : '读取告警规则失败';
  } finally {
    if (!request.signal.aborted) loading.value = false;
  }
}

async function save(): Promise<void> {
  if (!canEdit.value || saving.value || !dirty.value || formError.value) return;
  saving.value = true;
  saveError.value = '';
  saveNotice.value = '';
  try {
    const payload: AlertRuleUpdate[] = rules.value.map((rule) => ({
      key: rule.key,
      enabled: rule.enabled,
      threshold: rule.threshold,
      severity: rule.severity,
      duration: rule.duration,
    }));
    const view = await saveMonitorAlertRules(payload);
    applyView(view);
    saveNotice.value =
      view.applied === false
        ? `已保存，但 Prometheus 重载失败：${view.apply_error || '请检查服务状态'}`
        : '已保存并生效';
    emit('saved', { enabled: enabledCount.value, total: rules.value.length });
  } catch (err) {
    saveError.value = err instanceof Error ? err.message : '告警规则保存失败';
  } finally {
    saving.value = false;
  }
}

function resetDefaults(): void {
  if (!canEdit.value || saving.value) return;
  rules.value = rules.value.map((rule) => ({
    ...rule,
    enabled: true,
    threshold: rule.default_threshold,
    severity: rule.default_severity,
    duration: rule.default_duration,
  }));
  saveError.value = '';
  saveNotice.value = '';
}

function findRule(key: string): AlertRule | undefined {
  return rules.value.find((rule) => rule.key === key);
}

function toggle(key: string, value: boolean): void {
  const rule = findRule(key);
  if (rule) rule.enabled = value;
  saveNotice.value = '';
}

function setThreshold(key: string, value: number | null): void {
  const rule = findRule(key);
  if (rule) rule.threshold = value;
  saveNotice.value = '';
}

function setDuration(key: string, value: AlertDuration): void {
  const rule = findRule(key);
  if (rule) rule.duration = value;
  saveNotice.value = '';
}

function setSeverity(key: string, value: AlertSeverity): void {
  const rule = findRule(key);
  if (rule) rule.severity = value;
  saveNotice.value = '';
}

const columns = computed<DataTableColumn<AlertRule>[]>(() => [
  {
    title: '启用',
    key: 'enabled',
    width: 64,
    align: 'center',
    render: (row) =>
      h(NSwitch, {
        value: row.enabled,
        size: 'small',
        disabled: !canEdit.value || loading.value || saving.value,
        'aria-label': `${row.title}启用状态`,
        'onUpdate:value': (value: boolean) => toggle(row.key, value),
      }),
  },
  {
    title: '告警项',
    key: 'title',
    render: (row) =>
      h('div', { class: 'alert-rule-item' }, [
        h('div', { class: 'alert-rule-title' }, [
          h('span', { class: 'alert-rule-name' }, row.title),
          h(
            NTag,
            {
              size: 'tiny',
              bordered: false,
              type: row.category === '主机' ? 'info' : 'success',
            },
            { default: () => row.category },
          ),
        ]),
        h('div', { class: 'alert-rule-desc' }, row.description),
      ]),
  },
  {
    title: '触发阈值',
    key: 'threshold',
    width: 150,
    render: (row) => {
      if (row.threshold_min === null) {
        return h('span', { class: 'alert-rule-fixed' }, '固定条件');
      }
      const disabled = !canEdit.value || loading.value || saving.value || !row.enabled;
      return h('div', { class: 'alert-rule-threshold' }, [
        h(NInputNumber, {
          value: row.threshold,
          min: row.threshold_min,
          max: row.threshold_max ?? row.threshold_min,
          step: 1,
          size: 'small',
          showButton: false,
          disabled,
          'aria-label': `${row.title}阈值（${row.threshold_unit}）`,
          'onUpdate:value': (value: number | null) => setThreshold(row.key, value),
        }),
        h('span', { class: 'alert-rule-unit' }, row.threshold_unit),
      ]);
    },
  },
  {
    title: '持续时长',
    key: 'duration',
    width: 110,
    render: (row) =>
      h(NSelect, {
        value: row.duration,
        size: 'small',
        options: DURATION_OPTIONS,
        disabled: !canEdit.value || loading.value || saving.value || !row.enabled,
        'aria-label': `${row.title}持续时长`,
        'onUpdate:value': (value: AlertDuration) => setDuration(row.key, value),
      }),
  },
  {
    title: '级别',
    key: 'severity',
    width: 96,
    render: (row) =>
      h(NSelect, {
        value: row.severity,
        size: 'small',
        options: SEVERITY_OPTIONS,
        disabled: !canEdit.value || loading.value || saving.value || !row.enabled,
        'aria-label': `${row.title}级别`,
        'onUpdate:value': (value: AlertSeverity) => setSeverity(row.key, value),
      }),
  },
]);

function rowProps(row: AlertRule) {
  return { class: row.enabled ? '' : 'alert-rule-row--off' };
}

onMounted(() => {
  void load();
});

onBeforeUnmount(() => {
  controller?.abort();
});
</script>

<template>
  <section class="alert-rules" aria-label="告警规则配置">
    <div class="alert-rules-head">
      <div class="alert-rules-heading">
        <h2>告警规则配置</h2>
        <span class="alert-rules-count">
          已启用 {{ enabledCount }} / 共 {{ rules.length }} 条
        </span>
        <span v-if="updatedAt" class="alert-rules-meta">
          最近更新：{{ updatedBy || '—' }} · {{ formatTime(updatedAt) }}
        </span>
      </div>
      <div class="alert-rules-actions">
        <NButton
          size="small"
          secondary
          :loading="loading"
          :disabled="saving"
          @click="load"
        >
          <template #icon><RefreshCw :size="14" /></template>
          刷新
        </NButton>
        <NButton
          size="small"
          secondary
          :disabled="!canEdit || saving || loading || !loaded"
          @click="resetDefaults"
        >
          <template #icon><RotateCcw :size="14" /></template>
          恢复默认
        </NButton>
        <NButton
          size="small"
          type="primary"
          :loading="saving"
          :disabled="!canEdit || loading || !dirty || Boolean(formError)"
          @click="save"
        >
          <template #icon><Save :size="14" /></template>
          保存配置
        </NButton>
      </div>
    </div>
    <p class="alert-rules-tip">
      规则由本平台写入本机 Prometheus 规则文件并重载生效；告警中心按当前产品已接入环境过滤展示。
      <span v-if="loaded && !canEdit" class="alert-rules-readonly">
        仅平台管理员可修改告警规则，当前为只读视图。
      </span>
    </p>
    <div v-if="error" class="alert-rules-error" role="alert">
      {{ error }}
      <NButton size="small" secondary @click="load">重试</NButton>
    </div>
    <div v-else-if="!loaded" class="alert-rules-loading">
      <NSpin size="small" />
      <span>正在加载告警规则…</span>
    </div>
    <template v-else>
      <NDataTable
        class="alert-rules-table"
        size="small"
        :bordered="false"
        :single-line="false"
        :columns="columns"
        :data="rules"
        :row-props="rowProps"
      />
      <div
        v-if="formError || saveError || saveNotice"
        class="alert-rules-feedback"
      >
        <span
          v-if="formError"
          class="alert-rules-feedback-error"
          role="alert"
        >{{ formError }}</span>
        <span
          v-else-if="saveError"
          class="alert-rules-feedback-error"
          role="alert"
        >{{ saveError }}</span>
        <span
          v-else
          class="alert-rules-feedback-ok"
          role="status"
        >{{ saveNotice }}</span>
      </div>
    </template>
  </section>
</template>

<style scoped>
.alert-rules {
  margin-top: 16px;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
}
.alert-rules-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.alert-rules-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
}
.alert-rules-heading h2 {
  margin: 0;
  font-size: var(--console-action-size);
}
.alert-rules-count,
.alert-rules-meta {
  color: var(--muted);
  font-size: var(--console-action-compact-size);
}
.alert-rules-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.alert-rules-tip {
  margin: 0 0 12px;
  color: var(--muted);
  font-size: var(--console-action-compact-size);
  line-height: 1.6;
}
.alert-rules-readonly {
  color: var(--accent);
}
.alert-rules-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  color: var(--red);
  font-size: var(--console-action-compact-size);
}
.alert-rules-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--muted);
  font-size: var(--console-action-compact-size);
}
.alert-rules-table :deep(.alert-rule-item) {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.alert-rules-table :deep(.alert-rule-title) {
  display: flex;
  align-items: center;
  gap: 6px;
}
.alert-rules-table :deep(.alert-rule-desc) {
  color: var(--muted);
  font-size: var(--console-action-compact-size);
  line-height: 1.5;
}
.alert-rules-table :deep(.alert-rule-threshold) {
  display: flex;
  align-items: center;
  gap: 6px;
}
.alert-rules-table :deep(.alert-rule-unit),
.alert-rules-table :deep(.alert-rule-fixed) {
  color: var(--muted);
  font-size: var(--console-action-compact-size);
}
.alert-rules-table :deep(.alert-rule-row--off) {
  opacity: 0.68;
}
.alert-rules-feedback {
  margin-top: 10px;
  font-size: var(--console-action-compact-size);
}
.alert-rules-feedback-error {
  color: var(--red);
}
.alert-rules-feedback-ok {
  color: var(--green);
}
</style>
