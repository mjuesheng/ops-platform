/**
 * 监控中心看板与告警：按产品读取监控概览、主机看板与告警列表；
 * 由 LegacyWidgets 的 dfx-monitor-center 挂载，接口见 api/monitoring.ts。
 */
<script setup lang="ts">
import {
  computed,
  h,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import {
  NButton,
  NDataTable,
  NDatePicker,
  NEmpty,
  NSelect,
  NSpin,
  NTag,
} from 'naive-ui';
import type { DataTableColumn } from 'naive-ui';
import { ExternalLink, Plus, RefreshCw } from 'lucide-vue-next';
import Panel from '../../components/Panel.vue';
// 静态引入 echarts 图表：懒加载拆出的 chunk 会再执行一次入口模块并二次挂载应用，
// 把当前 legacy 页容器清空；随主包加载可避开该问题。
import RangeChart from '../../components/RangeChart.vue';
import AlertRulesPanel from './AlertRulesPanel.vue';
import {
  getMonitorAlerts,
  getMonitorHostDashboard,
  getMonitorOverview,
} from '../../api/monitoring';
import type { HostDashboard, MonitorAlert, Overview } from './types';

const props = defineProps<{ mode: 'dashboard' | 'alerts' }>();
const product = window.PlatformProduct.current();
const inventory = ref<Overview>();
const selected = ref<number | null>(null);
const board = ref<HostDashboard>();
const alerts = ref<MonitorAlert[]>();
const alertState = ref('');
const loading = ref(false);
const error = ref('');
const options = computed(() =>
  (inventory.value?.items || []).map((env) => ({
    label:
      env.env_key === env.cluster_ip
        ? env.cluster_ip
        : env.env_key + ' · ' + env.cluster_ip,
    value: env.id,
  })),
);
const environments = computed(() => inventory.value?.items || []);
const environment = computed(() =>
  environments.value.find((env) => env.id === selected.value),
);
const consoleUrl = computed(() => inventory.value?.console_url || '');
const openUrl = computed(() => board.value?.jump_url || consoleUrl.value);
const consoleDown = computed(
  () =>
    Boolean(inventory.value && !inventory.value.upstream_available),
);
const visibleAlerts = computed(
  () =>
    alerts.value?.filter(
      (item) => !alertState.value || item.state === alertState.value,
    ) || [],
);
const firingCount = computed(
  () => (alerts.value || []).filter((item) => item.state === 'firing').length,
);
const pendingCount = computed(
  () => (alerts.value || []).filter((item) => item.state === 'pending').length,
);
const ruleStats = ref({ enabled: 0, total: 0 });
function onRulesLoaded(payload: { enabled: number; total: number }): void {
  ruleStats.value = payload;
}
function onRulesSaved(payload: { enabled: number; total: number }): void {
  ruleStats.value = payload;
  void refresh();
}
/** 时间范围只有日历一个入口，常用档位作为日历面板内的快捷选项。 */
const PRESETS = [
  { label: '15 分钟', minutes: 15 },
  { label: '1 小时', minutes: 60 },
  { label: '6 小时', minutes: 360 },
  { label: '24 小时', minutes: 1440 },
  { label: '7 天', minutes: 10080 },
  { label: '15 天', minutes: 21600 },
];
const rangeOf = (minutes: number): [number, number] => {
  const end = Date.now();
  return [end - minutes * 60_000, end];
};
const shortcuts = Object.fromEntries(
  PRESETS.map((item) => [item.label, () => rangeOf(item.minutes)]),
);
const range = ref<[number, number]>(rangeOf(60));
const time = (date: string | number) =>
  new Date(date).toLocaleString('zh-CN', { hour12: false });
function alertStateText(state: string): string {
  if (state === 'firing') return '告警中';
  if (state === 'pending') return '待触发';
  return state;
}
function alertSeverityText(severity: string): string {
  if (severity === 'critical') return '严重';
  if (severity === 'warning') return '警告';
  if (severity === 'info') return '提示';
  return severity;
}
function alertSeverityType(severity: string): 'error' | 'warning' | 'info' {
  if (severity === 'critical') return 'error';
  if (severity === 'warning') return 'warning';
  return 'info';
}
const alertColumns: DataTableColumn<MonitorAlert>[] = [
  { title: '告警', key: 'name', width: 200, ellipsis: { tooltip: true } },
  { title: '范围', key: 'target', width: 180, ellipsis: { tooltip: true } },
  {
    title: '等级',
    key: 'severity',
    width: 96,
    align: 'center',
    render: (row) =>
      row.severity
        ? h(
            NTag,
            {
              size: 'small',
              class: 'alert-severity-tag',
              type: alertSeverityType(row.severity),
            },
            { default: () => alertSeverityText(row.severity) },
          )
        : '—',
  },
  {
    title: '状态',
    key: 'state',
    width: 100,
    align: 'center',
    render: (row) =>
      h(
        NTag,
        {
          size: 'small',
          class: 'alert-state-tag',
          type: row.state === 'firing' ? 'error' : 'warning',
        },
        { default: () => alertStateText(row.state) },
      ),
  },
  {
    title: '触发时间',
    key: 'active_at',
    width: 180,
    render: (row) => (row.active_at ? time(row.active_at) : '—'),
  },
  { title: '说明', key: 'summary', ellipsis: { tooltip: true } },
];
let controller: AbortController | undefined;

async function refresh(loadInventory = false) {
  if (!product) return;
  controller?.abort();
  const request = (controller = new AbortController());
  loading.value = true;
  error.value = '';
  try {
    if (props.mode === 'alerts') {
      const result = await getMonitorAlerts(request.signal);
      if (!request.signal.aborted) alerts.value = result;
      return;
    }
    if (loadInventory || !inventory.value) {
      const result = await getMonitorOverview(request.signal);
      if (request.signal.aborted) return;
      inventory.value = result;
      if (
        selected.value === null ||
        !options.value.some((item) => item.value === selected.value)
      ) {
        const first =
          result.items.find((item) => item.monitored || item.bound) ||
          result.items[0];
        selected.value = first?.id ?? null;
      }
    }
    const env = environment.value;
    if (!env || !(env.monitored || env.bound) || !range.value) {
      board.value = undefined;
      return;
    }
    const [start, end] = range.value.map((value) =>
      String(Math.floor(value / 1000)),
    );
    const result = await getMonitorHostDashboard(
      selected.value,
      start,
      end,
      request.signal,
    );
    if (!request.signal.aborted) board.value = result;
  } catch (err) {
    if (!request.signal.aborted)
      error.value = err instanceof Error ? err.message : '监控查询失败';
  } finally {
    if (!request.signal.aborted) loading.value = false;
  }
}
function selectEnvironment(id: number | null) {
  selected.value = id;
  board.value = undefined;
  void refresh();
}
function refreshFromInventory() {
  if (props.mode === 'dashboard') void refresh(true);
}
function openOnboarding() {
  window.dispatchEvent(
    new CustomEvent('dfx-monitor-open', {
      detail: { clusterIp: environment.value?.cluster_ip },
    }),
  );
}
watch(range, () => {
  board.value = undefined;
  void refresh();
});
watch(
  () => props.mode,
  () => {
    error.value = '';
    board.value = undefined;
    alerts.value = undefined;
    void refresh(true);
  },
);
onMounted(() => {
  void refresh(true);
  window.addEventListener(
    'dfx-monitor-inventory-changed',
    refreshFromInventory,
  );
});
onBeforeUnmount(() => {
  controller?.abort();
  window.removeEventListener(
    'dfx-monitor-inventory-changed',
    refreshFromInventory,
  );
});
</script>

<template>
  <section
    class="monitor-center"
    :aria-label="mode === 'dashboard' ? '监控看板' : '告警中心'"
  >
    <div v-if="product" class="monitor-center-toolbar">
      <div class="monitor-center-filters">
        <NSelect
          v-if="mode === 'dashboard'"
          :value="selected"
          :options="options"
          filterable
          clearable
          aria-label="环境"
          placeholder="按名称或 IP 搜索环境"
          @update:value="selectEnvironment"
        />
        <NDatePicker
          v-if="mode === 'dashboard'"
          v-model:value="range"
          type="datetimerange"
          size="small"
          :shortcuts="shortcuts"
          :clearable="false"
          :actions="['confirm']"
        />
        <NSelect
          v-else
          v-model:value="alertState"
          :options="[
            { label: '全部告警状态', value: '' },
            { label: '告警中', value: 'firing' },
            { label: '待触发', value: 'pending' },
          ]"
          aria-label="告警状态"
        />
      </div>
      <div class="monitor-center-actions">
        <NButton size="small" :loading="loading" @click="refresh(true)">
          <template #icon><RefreshCw :size="14" /></template>刷新
        </NButton>
        <a
          v-if="mode === 'dashboard' && openUrl"
          class="monitor-jump-link"
          :href="openUrl"
          target="_blank"
          rel="noopener noreferrer"
          >在监控平台打开<ExternalLink :size="13" /></a
        >
      </div>
    </div>
    <NEmpty v-if="!product" description="请先在顶部「产品库」选择产品。" />
    <!-- 只有拿到清单才判「没有环境」；读取失败要报错，不能被空态掩盖 -->
    <div
      v-else-if="mode === 'dashboard' && !inventory && error"
      class="monitor-error"
      role="alert"
    >
      {{ error }}
      <span class="monitor-error-actions">
        <NButton size="small" @click="refresh(true)">重试</NButton>
      </span>
    </div>
    <NSpin
      v-else-if="mode === 'dashboard' && !inventory"
      size="small"
      class="monitor-center-loading"
    />
    <NEmpty
      v-else-if="mode === 'dashboard' && !environments.length"
      description="当前产品还没有环境，请先添加环境。"
    />
    <NEmpty
      v-else-if="mode === 'dashboard' && !selected"
      description="请在上方选择一个环境。"
    />
    <template v-else-if="mode === 'dashboard'">
      <div
        v-if="consoleDown"
        class="monitor-notice"
      >
        监控平台暂不可用（{{
          inventory?.connection_error || '连接失败'
        }}），面板数据仍从数据源直查，不受影响。
      </div>
      <NEmpty
        v-if="environment && !(environment.monitored || environment.bound)"
        :description="`${environment.env_key} 还没有接入监控采集，暂无可显示的面板数据。`"
      >
        <template #extra>
          <div class="monitor-center-actions">
            <NButton
              v-if="inventory?.can_write"
              type="primary"
              size="small"
              @click="openOnboarding"
            >
              <template #icon><Plus :size="14" /></template>接入监控
            </NButton>
            <a
              v-if="consoleUrl"
              :href="consoleUrl"
              target="_blank"
              rel="noopener noreferrer"
              >前往监控平台</a
            >
          </div>
        </template>
      </NEmpty>
      <template v-else>
        <div v-if="error" class="monitor-error" role="alert">
          {{ error }}
          <span class="monitor-error-actions">
            <NButton size="small" @click="refresh()">重试</NButton>
            <span class="monitor-muted"
              >数据源地址可在「系统设置 → 服务与凭据」里调整。</span
            >
          </span>
        </div>
        <NSpin
          v-else-if="loading && !board"
          size="small"
          class="monitor-center-loading"
        />
        <template v-else-if="board">
          <div v-if="!board.data_available" class="monitor-notice">
            该环境在所选时间范围内没有任何主机指标，请确认采集器在采，或换一个时间范围。
          </div>
          <div class="monitor-chart-grid">
            <Panel v-for="panel in board.panels" :key="panel.key" :title="panel.title">
              <template #action
                ><span class="monitor-muted">{{
                  panel.unit || '无量纲'
                }}</span></template
              >
              <RangeChart
                :series="panel.series"
                :unit="panel.unit"
                :threshold="panel.threshold"
                :height="240"
              />
            </Panel>
          </div>
        </template>
        <NEmpty v-else-if="!loading" description="选择一个环境后加载主机监控面板。" />
      </template>
    </template>
    <template v-else>
      <div class="monitor-alert-stats">
        <div class="monitor-stat-card monitor-stat-card--danger">
          <span class="monitor-stat-label">告警中</span>
          <span class="monitor-stat-value">{{ firingCount }}</span>
        </div>
        <div class="monitor-stat-card monitor-stat-card--warn">
          <span class="monitor-stat-label">待触发</span>
          <span class="monitor-stat-value">{{ pendingCount }}</span>
        </div>
        <div class="monitor-stat-card">
          <span class="monitor-stat-label">已启用告警规则</span>
          <span class="monitor-stat-value">
            {{ ruleStats.enabled
            }}<span class="monitor-stat-total"> / {{ ruleStats.total }}</span>
          </span>
        </div>
      </div>
      <div v-if="error" class="monitor-error" role="alert">
        {{ error }}
        <span class="monitor-error-actions">
          <NButton size="small" @click="refresh(true)">重试</NButton>
        </span>
      </div>
      <NSpin
        v-else-if="!alerts"
        size="small"
        class="monitor-center-loading"
      />
      <div v-if="alerts" class="monitor-alert-card">
        <div class="monitor-card-head">
          <h2>当前告警</h2>
          <span class="monitor-muted">共 {{ visibleAlerts.length }} 条</span>
        </div>
        <NDataTable
          v-if="visibleAlerts.length"
          size="small"
          :bordered="false"
          :single-line="false"
          :columns="alertColumns"
          :data="visibleAlerts"
        />
        <NEmpty v-else description="当前筛选下没有告警" />
      </div>
      <AlertRulesPanel @loaded="onRulesLoaded" @saved="onRulesSaved" />
    </template>
  </section>
</template>

<style scoped>
.monitor-center-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}
.monitor-center-filters,
.monitor-center-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
}
.monitor-center-filters :deep(.n-select) {
  width: 260px;
}
.monitor-center-filters :deep(.n-date-picker) {
  width: 360px;
  min-width: 0;
}
.monitor-jump-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  transition: color 0.15s ease;
}
.monitor-jump-link:hover {
  color: var(--accent);
}
.monitor-jump-link:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.monitor-chart-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(420px, 1fr));
  gap: 16px;
}
.monitor-chart-grid :deep(.panel) {
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
}
.monitor-chart-grid :deep(.panel-head) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  gap: 8px;
}
.monitor-chart-grid :deep(h2) {
  font-size: 14px;
}
.monitor-notice {
  color: var(--muted);
  font-size: 12px;
  margin-bottom: 10px;
}
.monitor-error {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
  color: var(--red);
}
.monitor-error-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
.monitor-muted {
  color: var(--muted);
  font-size: 12px;
}
.monitor-center-loading {
  margin: 12px 0;
}
.monitor-alert-stats {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}
.monitor-stat-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-left: 3px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
}
.monitor-stat-card--danger {
  border-left-color: var(--red);
}
.monitor-stat-card--warn {
  border-left-color: var(--amber);
}
.monitor-stat-label {
  color: var(--muted);
  font-size: var(--console-action-compact-size);
}
.monitor-stat-value {
  color: var(--text);
  font-size: var(--console-dialog-title-size);
  line-height: 1.2;
}
.monitor-stat-total {
  color: var(--muted);
  font-size: var(--console-action-compact-size);
}
.monitor-alert-card {
  margin-bottom: 14px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--panel);
  overflow-x: auto;
}
.monitor-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.monitor-card-head h2 {
  margin: 0;
  font-size: var(--console-action-size);
}
.monitor-alert-card :deep(table) {
  min-width: 760px;
}
.monitor-center-toolbar :deep(.n-button) {
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}
.monitor-center-toolbar :deep(.n-button:focus-visible) {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (max-width: 820px) {
  .monitor-center-filters :deep(.n-select),
  .monitor-center-filters :deep(.n-date-picker) {
    width: 100%;
  }
}
</style>
