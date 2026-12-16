<script setup lang="ts">
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import {
  NButton,
  NDatePicker,
  NEmpty,
  NSelect,
  NSpin,
  NTable,
  NTag,
} from 'naive-ui';
import { ExternalLink, Plus, RefreshCw } from 'lucide-vue-next';
import Panel from '../../components/Panel.vue';
// 静态引入 echarts 图表：懒加载拆出的 chunk 会再执行一次入口模块并二次挂载应用，
// 把当前 legacy 页容器清空；随主包加载可避开该问题。
import RangeChart from '../../components/RangeChart.vue';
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
let controller: AbortController | undefined;
async function get<T>(path: string, signal: AbortSignal): Promise<T> {
  const res = await fetch('/api/platform-monitor' + path, { signal });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || '监控查询失败');
  return body;
}

async function refresh(loadInventory = false) {
  if (!product) return;
  controller?.abort();
  const request = (controller = new AbortController());
  loading.value = true;
  error.value = '';
  try {
    if (props.mode === 'alerts') {
      const result = await get<MonitorAlert[]>('/alerts', request.signal);
      if (!request.signal.aborted) alerts.value = result;
      return;
    }
    if (loadInventory || !inventory.value) {
      const result = await get<Overview>('', request.signal);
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
    const query = new URLSearchParams({ start, end });
    const result = await get<HostDashboard>(
      '/host-dashboard/' + selected.value + '?' + query,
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
    <div v-else-if="alerts" class="monitor-alert-table">
      <NTable v-if="visibleAlerts.length" size="small">
        <thead>
          <tr>
            <th>告警</th>
            <th>范围</th>
            <th>等级</th>
            <th>状态</th>
            <th>触发时间</th>
            <th>说明</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(item, index) in visibleAlerts" :key="index">
            <td>{{ item.name }}</td>
            <td>{{ item.target }}</td>
            <td>{{ item.severity || '—' }}</td>
            <td>
              <NTag
                size="small"
                :type="item.state === 'firing' ? 'error' : 'warning'"
                >{{
                  item.state === 'firing'
                    ? '告警中'
                    : item.state === 'pending'
                      ? '待触发'
                      : item.state
                }}</NTag
              >
            </td>
            <td>{{ item.active_at ? time(item.active_at) : '—' }}</td>
            <td>{{ item.summary }}</td>
          </tr>
        </tbody>
      </NTable>
      <NEmpty v-else description="当前筛选下没有告警" />
    </div>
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
  color: var(--danger, #d9534f);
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
.monitor-alert-table {
  overflow-x: auto;
}
.monitor-alert-table table {
  min-width: 560px;
}
</style>
