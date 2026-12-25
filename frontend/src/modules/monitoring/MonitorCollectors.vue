<script setup lang="ts">
/**
 * 监控中心 → 接入管理 → 采集器运维内容。
 * 数据来源：GET /api/monitor/list、GET /api/monitor/capacity 与 GET /api/monitor/leak-list；口径与旧 monitor.js renderMonitorEnvTab 一致。
 */
import { computed, h, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import { NButton, NCheckbox, NDataTable, NEmpty, NPopover, NSpin, useDialog, useMessage } from 'naive-ui';
import { SlidersHorizontal } from 'lucide-vue-next';
import {
  disableMonitor,
  getLeakList,
  getMonitorCapacity,
  getMonitorList,
  restartMonitor,
  type MonitorCapacity,
  type MonitorEnv,
} from '../../api/monitor';
import {
  MONITOR_COLUMNS,
  MONITOR_COLUMNS_DEFAULT,
  capacityBar,
  enhanceMonitorData,
  readVisibleColumns,
  sshStatusCell,
  summarizeCollectors,
  writeVisibleColumns,
  type EnhancedMonitorEnv,
} from './monitorModel';

const props = defineProps<{ reloadToken: number }>();

const message = useMessage();
const dialog = useDialog();

const loading = shallowRef(false);
const error = shallowRef('');
const envs = shallowRef<MonitorEnv[]>([]);
const capacity = shallowRef<MonitorCapacity | null>(null);
const leakTotals = shallowRef<Record<string, number>>({});
const visibleColumns = shallowRef<string[]>(
  readVisibleColumns(
    'monitor_visible_columns',
    MONITOR_COLUMNS.map((col) => col.key),
    MONITOR_COLUMNS_DEFAULT,
  ),
);
const page = shallowRef(1);
const pageSize = shallowRef(20);

let requestSeq = 0;
let disposed = false;

onBeforeUnmount(() => {
  disposed = true;
  requestSeq++;
  loading.value = false;
});

const enhancedEnvs = computed(() => enhanceMonitorData(envs.value));
const summary = computed(() => summarizeCollectors(envs.value));
const bar = computed(() => capacityBar(capacity.value));

const allColumnKeys = MONITOR_COLUMNS.map((col) => col.key);
const tableWidth = computed(() =>
  MONITOR_COLUMNS.filter((col) => visibleColumns.value.includes(col.key)).reduce(
    (sum, col) => sum + col.width,
    0,
  ),
);

const pagination = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  itemCount: enhancedEnvs.value.length,
  prefix: undefined,
  'onUpdate:page': (next: number) => {
    page.value = next;
  },
}));

function leakTotal(row: EnhancedMonitorEnv): number {
  return leakTotals.value[row.cluster_ip || ''] || 0;
}

async function loadLeakTotals(): Promise<void> {
  try {
    const res = await getLeakList({ clusterIp: '', type: 'all' });
    if (disposed || res.code !== 0 || !Array.isArray(res.data)) return;
    const totals: Record<string, number> = {};
    for (const item of res.data) {
      if (item.cluster_ip) totals[item.cluster_ip] = Number(item.leak_count || 0);
    }
    leakTotals.value = totals;
  } catch {
    /* 泄露统计加载失败不影响采集器列表 */
  }
}

function restartFromList(row: EnhancedMonitorEnv): void {
  const clusterIp = row.cluster_ip || '';
  if (!clusterIp) return;
  dialog.warning({
    content: '将重启所有节点的 exporter 进程，继续？',
    positiveText: '确定',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        const res = await restartMonitor(clusterIp);
        if (res.code === 0 || res.code === 2) {
          const data = (res.data ?? {}) as { successCount?: number; failCount?: number };
          const text = `重启完成：${data.successCount || 0} 成功，${data.failCount || 0} 失败`;
          if (res.code === 2) message.warning(text);
          else message.success(text);
        } else {
          message.error(`重启失败: ${res.msg || ''}`);
        }
      } catch (err) {
        message.error(`重启异常: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  });
}

function disableFromList(row: EnhancedMonitorEnv): void {
  const clusterIp = row.cluster_ip || '';
  if (!clusterIp) return;
  dialog.warning({
    content: '确定要停用该环境的监控吗？',
    positiveText: '确定',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        const res = await disableMonitor(clusterIp);
        if (res.code === 0) {
          message.success('监控已停用');
          await load();
        } else {
          message.error(res.msg || '停用失败');
        }
      } catch (err) {
        message.error(`停用失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
  });
}

function buildColumns(): DataTableColumns<EnhancedMonitorEnv> {
  const columns: Record<string, DataTableColumns<EnhancedMonitorEnv>[number]> = {
    cluster_ip: {
      title: '环境IP',
      key: 'cluster_ip',
      width: 130,
      sorter: (a, b) => String(a.display_ip || '').localeCompare(String(b.display_ip || '')),
      render: (row) =>
        h('strong', { style: { color: 'var(--c)' } }, row.display_ip || row.cluster_ip || '-'),
    },
    version: {
      title: '版本',
      key: 'version',
      width: 120,
      render: (row) => row.version || '-',
    },
    arch: {
      title: '架构',
      key: 'arch',
      width: 80,
      render: (row) => row.arch || '-',
    },
    nodeCount: {
      title: '节点监控',
      key: 'nodeCount',
      width: 80,
      sorter: (a, b) => Number(a.nodeCount || 0) - Number(b.nodeCount || 0),
      render: (row) => (row.nodeCount ? String(row.nodeCount) : '-'),
    },
    monitor_status: {
      title: '监控状态',
      key: 'monitor_status',
      width: 200,
      render: (row) =>
        h(
          'span',
          { style: { color: row.monitor_status_color || 'var(--t2)', fontSize: '11px' } },
          row.monitor_status || '-',
        ),
    },
    ssh_status: {
      title: 'SSH',
      key: 'ssh_status',
      width: 80,
      render: (row) => {
        const cell = sshStatusCell(row);
        return h('span', { style: { color: cell.color } }, cell.text);
      },
    },
    leak_count: {
      title: '泄露',
      key: 'leak_count',
      width: 80,
      sorter: (a, b) => leakTotal(a) - leakTotal(b),
      render: (row) => {
        const total = leakTotal(row);
        return total > 0
          ? h('span', { style: { color: 'var(--r)' } }, String(total))
          : h('span', { style: { color: 'var(--t2)' } }, '—');
      },
    },
    last_metric_time: {
      title: '最后采集',
      key: 'last_metric_time',
      width: 150,
      sorter: (a, b) => {
        const ta = a.last_metric_time ? new Date(a.last_metric_time).getTime() : 0;
        const tb = b.last_metric_time ? new Date(b.last_metric_time).getTime() : 0;
        return ta - tb;
      },
      render: (row) =>
        row.last_metric_time ? new Date(row.last_metric_time).toLocaleString('zh-CN') : '-',
    },
    actions: {
      title: '操作',
      key: 'actions',
      width: 180,
      render: (row) => {
        if (!row.cluster_ip) return '—';
        return h('div', { class: 'monitor-collector-row-actions', 'data-cluster': row.cluster_ip }, [
          h(
            NButton,
            {
              size: 'tiny',
              secondary: true,
              onClick: () =>
                window.ConsoleRouter?.go('monitor-detail', { clusterIp: row.cluster_ip || '' }),
            },
            { default: () => '采集详情' },
          ),
          h(
            NButton,
            { size: 'tiny', secondary: true, onClick: () => restartFromList(row) },
            { default: () => '重启' },
          ),
          h(
            NButton,
            {
              size: 'tiny',
              secondary: true,
              onClick: () =>
                window.ConsoleRouter?.go('monitor-processes', {
                  clusterIp: row.cluster_ip || '',
                  isEnable: 'false',
                }),
            },
            { default: () => '配置进程' },
          ),
          h(
            NButton,
            { size: 'tiny', type: 'error', secondary: true, onClick: () => disableFromList(row) },
            { default: () => '停用' },
          ),
        ]);
      },
    },
  };
  return visibleColumns.value
    .map((key) => columns[key])
    .filter((col): col is DataTableColumns<EnhancedMonitorEnv>[number] => Boolean(col));
}

const columns = computed<DataTableColumns<EnhancedMonitorEnv>>(() => buildColumns());

function toggleColumn(key: string, checked: boolean): void {
  const next = checked
    ? [...visibleColumns.value, key]
    : visibleColumns.value.filter((item) => item !== key);
  visibleColumns.value = MONITOR_COLUMNS.map((col) => col.key).filter((k) => next.includes(k));
  writeVisibleColumns('monitor_visible_columns', visibleColumns.value, allColumnKeys);
}

async function load(): Promise<void> {
  if (disposed) return;
  const request = ++requestSeq;
  loading.value = true;
  error.value = '';
  try {
    const [list, capRes] = await Promise.all([
      getMonitorList(),
      getMonitorCapacity().catch(() => null),
      loadLeakTotals(),
    ]);
    if (disposed || request !== requestSeq) return;
    if (list.code !== 0) throw new Error(list.msg || '采集状态加载失败');
    envs.value = list.data || [];
    capacity.value = capRes && capRes.code === 0 ? capRes.data ?? null : null;
    page.value = 1;
  } catch (err) {
    if (disposed || request !== requestSeq) return;
    error.value = err instanceof Error ? err.message || '采集状态加载失败' : '采集状态加载失败';
  } finally {
    if (!disposed && request === requestSeq) loading.value = false;
  }
}

onMounted(() => {
  void load();
});

watch(
  () => props.reloadToken,
  () => {
    void load();
  },
);
</script>

<template>
  <div class="monitor-collectors-body">
    <div id="monitor-env-capacity-summary" class="monitor-capacity-summary">
      <div v-if="capacity" class="monitor-collector-status">
        <div class="monitor-cap-line">
          <span class="monitor-cap-label">容量</span>
          <span class="monitor-cap-value" :style="{ color: bar.color }">
            {{ capacity.used || 0 }}/{{ capacity.max || 0 }}
          </span>
          <div class="monitor-cap-track">
            <div
              class="monitor-cap-fill"
              :style="{ width: `${bar.width}%`, background: bar.color }"
            ></div>
          </div>
          <span class="monitor-cap-percent" :style="{ color: bar.color }">{{ bar.percent }}%</span>
        </div>
        <div class="monitor-cap-meta">
          已启用 <strong class="monitor-cap-strong">{{ summary.enabledCount }}</strong> 套
        </div>
        <div class="monitor-cap-meta">{{ bar.promStatus }} Prometheus</div>
      </div>
      <div v-else class="monitor-collector-status">监控容量暂不可用</div>
      <NPopover trigger="click" placement="bottom-end">
        <template #trigger>
          <NButton size="tiny" secondary class="monitor-col-pick-trigger">
            <template #icon><SlidersHorizontal :size="12" aria-hidden="true" /></template>
            列设置
          </NButton>
        </template>
        <div class="monitor-col-picker">
          <NCheckbox
            v-for="col in MONITOR_COLUMNS"
            :key="col.key"
            :checked="visibleColumns.includes(col.key)"
            @update:checked="(checked: boolean) => toggleColumn(col.key, checked)"
          >
            {{ col.label }}
          </NCheckbox>
        </div>
      </NPopover>
    </div>

    <div id="monitor-env-anomaly-tags" class="monitor-anomaly-tags">
      <span v-if="summary.nodeExporterFail > 0" class="monitor-anomaly-tag is-error">
        ⚠️ Node Exporter失败 {{ summary.nodeExporterFail }}
      </span>
      <span v-if="summary.collectTimeout > 0" class="monitor-anomaly-tag is-warn">
        ⏱️ 采集超时 {{ summary.collectTimeout }}
      </span>
      <span v-if="summary.notEnabled > 0" class="monitor-anomaly-tag is-muted">
        ⏸️ 未启用 {{ summary.notEnabled }}
      </span>
    </div>

    <div id="monitor-smart-table-container">
      <div v-if="loading" class="monitor-state">
        <NSpin size="small" />
        <span class="monitor-state-text">加载采集状态…</span>
      </div>
      <div v-else-if="error" class="monitor-state" role="alert">{{ error }}</div>
      <div v-else-if="!enhancedEnvs.length" class="monitor-state">
        <NEmpty description="暂无已启用的采集器" />
      </div>
      <NDataTable
        v-else
        :columns="columns"
        :data="enhancedEnvs"
        :row-key="(row: EnhancedMonitorEnv) => `${row.cluster_ip || row.display_ip || ''}|${row.version || ''}`"
        :pagination="pagination"
        :scroll-x="tableWidth"
        :bordered="false"
        :single-line="true"
        size="small"
      />
    </div>
  </div>
</template>

<style scoped>
.monitor-collectors-body {
  --mcap-fs-12: 12px;
  --mcap-fs-16: 16px;
  --mcap-fw-700: 700;
  --mcap-radius-4: 4px;
  --mcap-radius-6: 6px;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.monitor-capacity-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.monitor-collector-status {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 20px;
  padding: 10px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--mcap-radius-6);
  background: var(--surface-solid);
  color: var(--t2);
  font-size: var(--mcap-fs-12);
}

.monitor-cap-line {
  display: flex;
  align-items: center;
  gap: 8px;
}

.monitor-cap-label,
.monitor-cap-meta {
  font-size: var(--mcap-fs-12);
  color: var(--t2);
}

.monitor-cap-value {
  font-size: var(--mcap-fs-16);
  font-weight: var(--mcap-fw-700);
}

.monitor-cap-track {
  width: 80px;
  height: 6px;
  overflow: hidden;
  border-radius: var(--mcap-radius-4);
  background: var(--surface-2);
}

.monitor-cap-fill {
  height: 100%;
  border-radius: var(--mcap-radius-4);
}

.monitor-cap-percent {
  font-size: var(--mcap-fs-12);
}

.monitor-cap-strong {
  color: var(--c);
}

.monitor-anomaly-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 12px;
}

.monitor-anomaly-tag {
  display: inline-block;
  padding: 3px 10px;
  border-radius: var(--mcap-radius-6);
  font-size: var(--mcap-fs-12);
}

.monitor-anomaly-tag.is-error {
  background: color-mix(in srgb, var(--r) 15%, transparent);
  color: var(--r);
}

.monitor-anomaly-tag.is-warn {
  background: color-mix(in srgb, var(--o) 15%, transparent);
  color: var(--o);
}

.monitor-anomaly-tag.is-muted {
  background: color-mix(in srgb, var(--t2) 15%, transparent);
  color: var(--t2);
}

.monitor-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 24px;
  text-align: center;
  color: var(--t2);
}

.monitor-state-text {
  font-size: var(--mcap-fs-12);
}

.monitor-col-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px;
}
</style>
