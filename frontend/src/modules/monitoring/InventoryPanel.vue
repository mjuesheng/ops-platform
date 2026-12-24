/**
 * 监控平台接入清单面板：读取 /api/platform-monitor，展示每个环境的采集/绑定状态；
 * 每次刷新清单后端按 Prometheus up 检查采集健康状态（health/health_detail），
 * 异常环境提供「重新接入」（onboard）与「清除」（unlink，移除本平台采集目标）；
 * 由 LegacyWidgets 的 dfx-monitor-inventory 挂载，接口见 api/monitoring.ts。
 */
<script setup lang="ts">
import { computed, h, onMounted, onBeforeUnmount, ref } from 'vue';
import {
  NAlert,
  NButton,
  NDataTable,
  NEmpty,
  NFlex,
  NInput,
  NSelect,
  NSpin,
  NTag,
  useDialog,
  useMessage,
  type DataTableColumns,
} from 'naive-ui';
import { getMonitorInventory, submitMonitorOnboarding } from '../../api/monitoring';
import {
  filterInventoryEnvs,
  type InventoryHealthFilter,
  type InventoryMonitoredFilter,
} from './monitorModel';
import type { Environment, MonitorHealth, Overview } from './types';

const message = useMessage();
const dialog = useDialog();
const HEALTH_META: Record<MonitorHealth, { label: string; type: 'success' | 'error' | 'warning' | 'default' }> = {
  ok: { label: '正常', type: 'success' },
  abnormal: { label: '异常', type: 'error' },
  unknown: { label: '无法检查', type: 'warning' },
  unmonitored: { label: '未接入', type: 'default' },
};
const data = ref<Overview>();
const error = ref('');
const loading = ref(false);
const busy = ref<{ id: number; action: 'onboard' | 'unlink' } | null>(null);
const product = window.PlatformProduct.current();
let timer: number | undefined;
let request: AbortController | undefined;

function healthMeta(health?: MonitorHealth) {
  return (health && HEALTH_META[health]) || { label: '—', type: 'default' as const };
}

const keyword = ref('');
const monitoredFilter = ref<InventoryMonitoredFilter>('all');
const healthFilter = ref<InventoryHealthFilter>('all');
const monitoredOptions: { label: string; value: InventoryMonitoredFilter }[] = [
  { label: '全部监控状态', value: 'all' },
  { label: '已监控', value: 'monitored' },
  { label: '未监控', value: 'unmonitored' },
];
const healthOptions: { label: string; value: InventoryHealthFilter }[] = [
  { label: '全部健康状态', value: 'all' },
  { label: '正常', value: 'ok' },
  { label: '不正常', value: 'abnormal' },
];
const filteredItems = computed<Environment[]>(() =>
  filterInventoryEnvs(data.value?.items || [], {
    keyword: keyword.value,
    monitored: monitoredFilter.value,
    health: healthFilter.value,
  }),
);
const hasFilter = computed(
  () =>
    Boolean(keyword.value.trim()) ||
    monitoredFilter.value !== 'all' ||
    healthFilter.value !== 'all',
);
function clearFilters() {
  keyword.value = '';
  monitoredFilter.value = 'all';
  healthFilter.value = 'all';
}
const rowKey = (env: Environment) => env.id;
const columns: DataTableColumns<Environment> = [
  { title: '环境', key: 'env_key' },
  { title: '集群 IP', key: 'cluster_ip' },
  {
    title: '采集状态',
    key: 'monitored',
    // 与监控看板同一判据（monitored = 已登记采集节点），不再只看绑定手续
    render: (env) =>
      h(NTag, { size: 'small', type: env.monitored ? 'success' : 'default' }, () =>
        env.monitored ? '已采集' : '未采集',
      ),
  },
  {
    title: '监控状态',
    key: 'health',
    render: (env) =>
      h('div', { class: 'health-cell' }, [
        h(
          NTag,
          {
            class: 'inventory-health-tag',
            size: 'small',
            type: healthMeta(env.health).type,
            'data-health': env.health || '',
          },
          () => healthMeta(env.health).label,
        ),
        env.health_detail ? h('div', { class: 'health-detail' }, env.health_detail) : null,
      ]),
  },
  { title: '远端状态', key: 'remote_status', render: (env) => env.remote_status || '—' },
  { title: '采集组件', key: 'collectors', render: (env) => env.collectors.join('、') || '—' },
  {
    title: '操作',
    key: 'actions',
    render: (env) => {
      if (env.health === 'abnormal') {
        const disabled = !data.value?.can_write || !!busy.value;
        return h('div', { class: 'inventory-actions' }, [
          h(
            NButton,
            {
              class: 'env-reconnect-btn',
              size: 'small',
              type: 'primary',
              loading: busy.value?.id === env.id && busy.value.action === 'onboard',
              disabled,
              onClick: () => submit(env, 'onboard'),
            },
            () => '重新接入',
          ),
          h(
            NButton,
            {
              class: 'env-clear-btn',
              size: 'small',
              loading: busy.value?.id === env.id && busy.value.action === 'unlink',
              disabled,
              onClick: () => submit(env, 'unlink'),
            },
            () => '清除',
          ),
        ]);
      }
      return h('div', { class: 'inventory-actions' }, [
        h(
          NButton,
          {
            class: 'env-open-btn',
            size: 'small',
            disabled: !!busy.value,
            onClick: () => open(env.cluster_ip),
          },
          () => (env.bound ? '查看接入' : '接入监控'),
        ),
      ]);
    },
  },
];
async function refresh() {
  if (!product) return;
  clearTimeout(timer);
  request?.abort();
  const controller = (request = new AbortController());
  loading.value = true;
  error.value = '';
  try {
    const body = await getMonitorInventory(product, controller.signal);
    if (!controller.signal.aborted) {
      data.value = body;
      if (data.value?.attempts.some((a) => a.state === 'running'))
        timer = window.setTimeout(refresh, 2500);
    }
  } catch (e) {
    if (!controller.signal.aborted) {
      data.value = undefined;
      error.value = e instanceof Error ? e.message : '读取接入清单失败';
    }
  } finally {
    if (!controller.signal.aborted) loading.value = false;
  }
}
function open(clusterIp: string) {
  window.dispatchEvent(
    new CustomEvent('dfx-monitor-open', { detail: { clusterIp } }),
  );
}
function submit(env: Environment, action: 'onboard' | 'unlink') {
  if (!product || busy.value) return;
  const isReconnect = action === 'onboard';
  dialog.warning({
    title: isReconnect ? '重新接入监控' : '清除监控接入',
    content: isReconnect
      ? `确认重新接入 ${env.env_key}（${env.cluster_ip}）的监控采集？将按原采集组件重新登记采集目标。`
      : `确认清除 ${env.env_key}（${env.cluster_ip}）的监控接入？将移除本平台登记的采集目标并清空本地监控状态，设备上的采集器保留。`,
    positiveText: isReconnect ? '重新接入' : '清除',
    negativeText: '取消',
    onPositiveClick: async () => {
      busy.value = { id: env.id, action };
      const label = isReconnect ? '重新接入' : '清除';
      try {
        const body = isReconnect
          ? { env_id: env.id, components: env.components?.length ? env.components : ['node', 'process'] }
          : { env_id: env.id };
        await submitMonitorOnboarding(product, action, body);
        message.success(`已提交${label}：${env.env_key}`);
        window.dispatchEvent(new Event('dfx-monitor-inventory-changed'));
      } catch (e) {
        message.error(`${label}失败：${e instanceof Error ? e.message : '未知错误'}`);
      } finally {
        busy.value = null;
      }
    },
  });
}
onMounted(() => {
  void refresh();
  window.addEventListener('dfx-monitor-inventory-changed', refresh);
});
onBeforeUnmount(() => {
  clearTimeout(timer);
  request?.abort();
  window.removeEventListener('dfx-monitor-inventory-changed', refresh);
});
</script>
<template>
  <section class="monitor-inventory" aria-label="平台接入清单">
    <NEmpty v-if="!product" description="选择具体产品后可查看接入环境" />
    <template v-else>
      <div class="inventory-head">
        <h3>平台接入清单</h3>
        <NButton size="small" :loading="loading" @click="refresh"
          >刷新清单</NButton
        >
      </div>
      <p class="inventory-tip">
        每次刷新清单会检查各已接入环境的监控采集目标，异常环境可重新接入或清除。
      </p>
      <NFlex v-if="data?.items.length" align="center" :size="8" class="inventory-filters">
        <NSelect
          v-model:value="monitoredFilter"
          :options="monitoredOptions"
          size="small"
          class="inventory-filter-select"
          aria-label="按监控状态筛选"
        />
        <NSelect
          v-model:value="healthFilter"
          :options="healthOptions"
          size="small"
          class="inventory-filter-select"
          aria-label="按健康状态筛选"
        />
        <NInput
          v-model:value="keyword"
          size="small"
          clearable
          placeholder="搜索环境名称 / 集群 IP"
          class="inventory-filter-input"
          :input-props="{ 'aria-label': '搜索接入环境' }"
        />
        <NButton v-if="hasFilter" size="small" @click="clearFilters">清除筛选</NButton>
        <span class="inventory-filter-count"
          >筛选后 {{ filteredItems.length }} / {{ data.items.length }} 条</span
        >
      </NFlex>
      <NAlert v-if="error || data?.connection_error" type="warning">{{
        error || data?.connection_error
      }}</NAlert>
      <NSpin v-if="loading && !data" size="small" />
      <NDataTable
        v-else-if="filteredItems.length"
        size="small"
        striped
        :columns="columns"
        :data="filteredItems"
        :row-key="rowKey"
      />
      <NEmpty
        v-else-if="data"
        :description="data.items.length ? '没有符合筛选条件的环境' : '当前产品暂无环境'"
      />
    </template>
  </section>
</template>
<style scoped>
.monitor-inventory {
  overflow-x: auto;
  padding: 14px;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
.inventory-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}
.inventory-tip {
  margin: 0 0 12px;
  color: var(--muted);
}
.inventory-filters {
  margin-bottom: 12px;
}
.inventory-filter-select {
  width: 132px;
}
.inventory-filter-input {
  width: 220px;
}
.inventory-filter-count {
  font-size: var(--fs-12, 12px);
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
.health-detail {
  margin-top: 4px;
  color: var(--muted);
}
.inventory-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.monitor-inventory :deep(th) {
  white-space: nowrap;
}
</style>

<style>
/* naive-ui 暗色主题把输入控件边框设为透明（1px solid #0000），与 --surface-solid 同底色时
   输入框边框不可见；接入管理面板的筛选控件统一恢复可见边框（与设置页、环境页做法一致）。 */
#page-monitor .monitor-inventory :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}

:root:not([data-theme='light']) #page-monitor .monitor-inventory :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}
</style>
