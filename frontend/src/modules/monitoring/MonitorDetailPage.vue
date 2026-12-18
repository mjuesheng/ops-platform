<!--
  监控详情页：主机与进程监控指标。
  由 LegacyWidgets 的 dfx-monitor-detail-page 挂载；行为口径与旧 Web_UI/pages/monitor-detail.js 一致，
  数据来自 api/monitor.ts 与 api/environments.ts，指标定义/PromQL 复用 monitorModel.ts。
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue';
import { NButton, NEmpty, NSpin, useDialog } from 'naive-ui';
import { fetchEnvList, type EnvRecord } from '../../api/environments';
import {
  getMonitorMetrics,
  getMonitorStatus,
  getMonitorStats,
  queryMonitorMetrics,
  restartMonitor,
  type MonitorNodeInfo,
  type MonitorStatsData,
  type MonitorStatusData,
  type QuerySampleValue,
} from '../../api/monitor';
import {
  DETAIL_METRIC_DEFS,
  METRIC_DEFAULT_UNITS,
  METRIC_INFO,
  formatMonitorDuration,
  metricQueries,
  processCpuExpr,
  shortName,
  type MetricDef,
} from './monitorModel';

interface MetricCardState {
  value: string;
  info: string;
  color: string;
}

interface NodeTab {
  ip: string;
  title: string;
  active: boolean;
  icon: string;
  statusColor: string;
  processStatus: string;
  processColor: string;
  latencyText: string;
  latencyColor: string;
}

interface ProcessTag {
  key: string;
  title: string;
  label: string;
  bg: string;
  border: string;
  color: string;
}

interface ProcessCard {
  key: string;
  name: string;
  cpu: string;
  cpuColor: string;
}

interface EventLine {
  key: string;
  text: string;
}

const dialog = useDialog();

const loading = shallowRef(false);
// null 表示无空态；非 null 用空态展示（空字符串也视为空态）
const emptyMessage = shallowRef<string | null>(null);
const detailEnv = shallowRef<EnvRecord | null>(null);
const monitorStatus = shallowRef<MonitorStatusData | null>(null);
const statsData = shallowRef<MonitorStatsData | null>(null);
const selectedNode = shallowRef<string | null>(null);
const enabledMetrics = shallowRef<string[]>(['cpu', 'mem', 'disk']);
const metricUnits = shallowRef<Record<string, string | undefined>>({});
const metricCards = shallowRef<Record<string, MetricCardState>>({});
// null = 进程网格加载中；[] = 已加载但无数据
const processResults = shallowRef<QuerySampleValue[] | null>(null);
const restarting = shallowRef(false);

let active = false;
let refreshTimer: number | undefined;
let envController: AbortController | undefined;
let detailSeq = 0;
let metricsSeq = 0;
let processSeq = 0;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function numericField(record: Record<string, unknown> | undefined, key: string): number {
  const value = record?.[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

const nodesData = computed<Record<string, MonitorNodeInfo>>(
  () => monitorStatus.value?.monitor_nodes ?? {},
);

const nodeList = computed<string[]>(() => Object.keys(nodesData.value).sort());

const monitorNodePort = computed<number>(() => monitorStatus.value?.monitor_port || 9100);

const monitorProcessPort = computed<number>(() => monitorStatus.value?.process_port || 9256);

const selectedNodeData = computed<MonitorNodeInfo>(() => {
  const ip = selectedNode.value;
  return (ip ? nodesData.value[ip] : undefined) ?? {};
});

const currentNodeStatus = computed<string>(() => {
  const value = selectedNodeData.value.nodeExporter;
  return value === 'ok' ? '正常' : value === 'failed' ? '失败' : '未知';
});

const nodeStatusColor = computed<string>(() => {
  const value = selectedNodeData.value.nodeExporter;
  return value === 'ok' ? 'var(--g)' : value === 'failed' ? 'var(--r)' : 'var(--y)';
});

const processExporterColor = computed<string>(() => {
  const value = selectedNodeData.value.processExporter;
  return value === 'ok' ? 'var(--g)' : value === 'failed' ? 'var(--r)' : 'var(--y)';
});

const processExporterText = computed<string>(() => {
  const value = selectedNodeData.value.processExporter;
  return value === 'ok'
    ? '进程 exporter: 正常'
    : value === 'failed'
      ? '进程 exporter: 失败'
      : '进程 exporter: 跳过';
});

const seriesEstimate = computed<number>(() => {
  const raw = monitorStatus.value?.series_estimate;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === 'string' && raw !== '') {
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
});

const seriesEstimateText = computed<string>(() => seriesEstimate.value.toLocaleString());

const monitorDuration = computed<string>(() =>
  formatMonitorDuration(monitorStatus.value?.monitor_enabled_at),
);

const envMetaText = computed<string>(() => {
  const currentEnv = detailEnv.value;
  return `版本: ${currentEnv?.version || '-'} | 架构: ${currentEnv?.arch || '-'} | 节点: ${
    nodeList.value.length || '-'
  } | 监控时长: ${monitorDuration.value} |`;
});

const events = computed<NonNullable<MonitorStatsData['events']>>(
  () => statsData.value?.events ?? [],
);

const hasEvents = computed<boolean>(() => events.value.length > 0);

const dataStatusText = computed<string>(() => (hasEvents.value ? '异常' : '正常'));

const dataStatusColor = computed<string>(() => (hasEvents.value ? 'var(--y)' : 'var(--g)'));

const eventLines = computed<EventLine[]>(() =>
  events.value.slice(0, 5).map((event) => ({
    key: `${event.time ?? ''}|${event.node ?? ''}|${event.type ?? ''}|${event.detail ?? ''}`,
    text: `${event.time ?? ''} - ${event.node ?? ''} ${
      event.type === 'restart' ? '进程重启' : '网络中断'
    } ${event.detail ? `(${event.detail})` : ''}`,
  })),
);

const selectedProcesses = computed<string[]>(() => {
  const raw = monitorStatus.value?.monitor_processes;
  return raw
    ? raw
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
});

const perProcess = computed(() => statsData.value?.processStats?.perProcess ?? []);

const missingProcesses = computed<string[]>(
  () => statsData.value?.processStats?.missing ?? [],
);

const processSummary = computed(() => {
  const list = perProcess.value;
  const processes = selectedProcesses.value;
  const running = statsData.value?.processStats?.running;
  const configuredCount = list.length > 0 ? list.length : processes.length;
  const totalNodes = list.length > 0 ? list[0]?.totalNodes || nodeList.value.length : nodeList.value.length;
  const runningInstances =
    list.length > 0
      ? list.reduce((sum, item) => sum + (item.runningNodes || 0), 0)
      : running
        ? running.length
        : configuredCount;
  return { configuredCount, totalNodes, runningInstances };
});

const processSummaryText = computed<string>(
  () =>
    `监控进程: ${processSummary.value.configuredCount} 个配置, 集群 ${processSummary.value.totalNodes} 个节点共 ${processSummary.value.runningInstances} 个进程运行中`,
);

const nodeTabs = computed<NodeTab[]>(() => {
  const latencyMap = statsData.value?.nodeLatency ?? {};
  return nodeList.value.map((ip) => {
    const info = nodesData.value[ip] ?? {};
    const rawStatus = typeof info.status === 'string' ? info.status : '';
    const exporterStatus = info.nodeExporter || '';
    const nodeStatus =
      exporterStatus === 'ok' || rawStatus === 'installed' || rawStatus === 'success'
        ? 'ok'
        : rawStatus === 'failed' || /^failed/.test(exporterStatus) || exporterStatus === 'error'
          ? 'fail'
          : 'pend';
    const statusColor =
      nodeStatus === 'ok' ? 'var(--g)' : nodeStatus === 'fail' ? 'var(--r)' : 'var(--y)';
    const processExporter = info.processExporter || '';
    const processStatus =
      processExporter === 'ok'
        ? 'P:✓'
        : processExporter === 'failed'
          ? 'P:✗'
          : processExporter === 'skipped'
            ? 'P:-'
            : '';
    const processColor =
      processExporter === 'ok'
        ? 'var(--g)'
        : processExporter === 'failed'
          ? 'var(--r)'
          : processExporter === 'skipped'
            ? 'var(--y)'
            : 'var(--t2)';
    const processError = info.processError || info.error || '';
    const latency = latencyMap[ip] ?? {};
    const latencyValue = latency.latency;
    const latencyText = latencyValue != null && latencyValue >= 0 ? `${latencyValue}s` : '-';
    const latencyColor =
      latency.status === 'ok'
        ? 'var(--g)'
        : latency.status === 'warn'
          ? 'var(--y)'
          : 'var(--r)';
    return {
      ip,
      title: processError ? `进程错误: ${processError}` : ip,
      active: ip === selectedNode.value,
      icon: nodeStatus === 'ok' ? ' ✓' : nodeStatus === 'fail' ? ' ✗' : ' ...',
      statusColor,
      processStatus,
      processColor,
      latencyText,
      latencyColor,
    };
  });
});

const visibleMetricDefs = computed<MetricDef[]>(() =>
  enabledMetrics.value
    .map((key) => DETAIL_METRIC_DEFS.find((def) => def.key === key))
    .filter((def): def is MetricDef => Boolean(def)),
);

const metricColumns = computed<number>(() => Math.min(enabledMetrics.value.length, 4));

const processTags = computed<ProcessTag[]>(() => {
  const list = perProcess.value;
  if (list.length > 0) {
    return list.map((item) => {
      const label = item.short || shortName(item.name);
      const running = item.runningNodes || 0;
      const total = item.totalNodes || 1;
      const tone =
        running === 0
          ? { bg: 'var(--md-color-danger-soft)', border: 'var(--r)', color: 'var(--r)' }
          : running < total
            ? { bg: 'var(--md-color-warn-soft-2)', border: 'var(--y)', color: 'var(--y)' }
            : { bg: 'var(--hover-bg-2)', border: 'var(--bd)', color: 'var(--t)' };
      return {
        key: item.name,
        title: item.name,
        label: `${label}(${running}/${total})`,
        ...tone,
      };
    });
  }
  const missing = missingProcesses.value;
  return selectedProcesses.value.map((processName) => {
    const short = shortName(processName);
    const isMissing = missing.some(
      (entry) =>
        entry === processName || shortName(entry).toLowerCase() === short.toLowerCase(),
    );
    const tone = isMissing
      ? { bg: 'var(--md-color-danger-soft)', border: 'var(--r)', color: 'var(--r)' }
      : { bg: 'var(--hover-bg-2)', border: 'var(--bd)', color: 'var(--t)' };
    return {
      key: processName,
      title: processName,
      label: short,
      ...tone,
    };
  });
});

const showProcessGrid = computed<boolean>(() =>
  Boolean(detailEnv.value && monitorStatus.value?.monitor_processes),
);

const processCards = computed<ProcessCard[]>(() => {
  const results = processResults.value;
  if (!results) return [];
  const chosen = selectedProcesses.value;
  const filtered =
    chosen.length > 0
      ? results.filter((item) => {
          const name = item.metric?.groupname || item.metric?.group || '';
          const nameShort = shortName(name).toLowerCase();
          return chosen.some((choice) => {
            const choiceShort = shortName(choice).toLowerCase();
            return (
              name.toLowerCase() === choice.toLowerCase() || nameShort === choiceShort
            );
          });
        })
      : results;
  return filtered.map((item) => {
    const name = item.metric?.groupname || item.metric?.group || 'unknown';
    const cpu = parseFloat(String(item.value?.[1] || 0));
    const cpuColor = cpu > 1 ? 'var(--y)' : 'var(--g)';
    return {
      key: `${name}|${item.metric?.instance ?? ''}`,
      name,
      cpu: cpu.toFixed(3),
      cpuColor,
    };
  });
});

function metricCardState(key: string): MetricCardState {
  return metricCards.value[key] ?? { value: '--', info: '加载中...', color: '' };
}

function initMetricCards(): void {
  const cards: Record<string, MetricCardState> = {};
  for (const def of visibleMetricDefs.value) {
    cards[def.key] = { value: '--', info: '加载中...', color: def.color };
  }
  metricCards.value = cards;
}

function metricUnit(key: string): string {
  const configured = metricUnits.value[key];
  if (configured !== undefined && configured !== null) return configured;
  return METRIC_DEFAULT_UNITS[key] || '';
}

function updateMetricCard(key: string, rawValue: unknown, infoText: string, unit: string): void {
  const next: MetricCardState = { ...metricCardState(key) };
  if (rawValue && rawValue !== 'NaN') {
    const value = parseFloat(String(rawValue));
    if (!Number.isNaN(value)) {
      const resolvedUnit = unit || '';
      const isPercent = resolvedUnit === '%';
      next.value = isPercent
        ? `${value.toFixed(1)}%`
        : resolvedUnit
          ? `${value.toFixed(1)} ${resolvedUnit}`
          : value.toFixed(1);
      if (isPercent) {
        next.color = value > 90 ? 'var(--r)' : value > 70 ? 'var(--y)' : 'var(--g)';
      }
      next.info = infoText;
      metricCards.value = { ...metricCards.value, [key]: next };
      return;
    }
  }
  next.value = '--';
  next.info = '暂无数据';
  metricCards.value = { ...metricCards.value, [key]: next };
}

function renderProcessGrid(procResults: QuerySampleValue[]): void {
  if (!showProcessGrid.value) return;
  processResults.value = procResults;
}

async function loadProcessMetrics(nodeIp: string | null): Promise<void> {
  const currentEnv = detailEnv.value;
  if (!nodeIp || !currentEnv?.cluster_ip) return;
  const seq = ++processSeq;
  const clusterIp = currentEnv.cluster_ip;
  try {
    const result = await queryMonitorMetrics(
      clusterIp,
      processCpuExpr(nodeIp, monitorProcessPort.value),
    );
    if (seq !== processSeq) return;
    renderProcessGrid(result.data?.result ?? []);
  } catch {
    if (seq !== processSeq) return;
    renderProcessGrid([]);
  }
}

async function loadMonitorMetrics(silent = false): Promise<void> {
  const ip = selectedNode.value;
  const currentEnv = detailEnv.value;
  if (!ip || !currentEnv?.cluster_ip) return;
  const seq = ++metricsSeq;
  const clusterIp = currentEnv.cluster_ip;
  const queries = metricQueries(ip, monitorNodePort.value);
  const keys = enabledMetrics.value;
  try {
    const metricPromises = keys.map((key) =>
      queryMonitorMetrics(clusterIp, queries[key] ?? queries.cpu ?? '').catch(() => null),
    );
    const processPromise = queryMonitorMetrics(
      clusterIp,
      processCpuExpr(ip, monitorProcessPort.value),
    ).catch(() => null);
    const results = await Promise.all([...metricPromises, processPromise]);
    if (seq !== metricsSeq) return;
    keys.forEach((key, index) => {
      const result = results[index];
      const rawValue = result?.data?.result?.[0]?.value?.[1] || null;
      updateMetricCard(key, rawValue, METRIC_INFO[key] ?? key, metricUnit(key));
    });
    const processData = results[keys.length];
    renderProcessGrid(processData?.data?.result ?? []);
  } catch (err) {
    if (seq !== metricsSeq) return;
    if (!silent) console.error('[monitor] 加载指标失败:', errorMessage(err));
    renderProcessGrid([]);
  }
}

function switchMonitorNode(ip: string): void {
  selectedNode.value = ip;
  const clusterIp = detailEnv.value?.cluster_ip;
  if (clusterIp) void loadMonitorDetail(clusterIp);
}

async function loadMonitorDetail(clusterIp: string): Promise<void> {
  const seq = ++detailSeq;
  metricsSeq++;
  processSeq++;
  loading.value = true;
  emptyMessage.value = null;
  detailEnv.value = null;
  monitorStatus.value = null;
  statsData.value = null;
  try {
    const [statusRes, statsRes] = await Promise.all([
      getMonitorStatus(clusterIp),
      getMonitorStats(clusterIp).catch(() => null),
    ]);
    if (seq !== detailSeq) return;
    if (statusRes.code !== 0) {
      loading.value = false;
      emptyMessage.value = statusRes.msg ?? '';
      return;
    }
    envController?.abort();
    const controller = new AbortController();
    envController = controller;
    const [envList, metricsRes] = await Promise.all([
      fetchEnvList(controller.signal),
      getMonitorMetrics(clusterIp).catch(() => null),
    ]);
    if (envController === controller) envController = undefined;
    if (seq !== detailSeq) return;
    const env = envList.find((item) => item.cluster_ip === clusterIp) ?? null;
    const enabledList = metricsRes?.code === 0 ? metricsRes.data?.enabled : undefined;
    enabledMetrics.value =
      enabledList && enabledList.length > 0
        ? enabledList.map((metric) => metric.key)
        : ['cpu', 'mem', 'disk'];
    const units: Record<string, string | undefined> = {};
    for (const metric of metricsRes?.data?.all ?? []) {
      if (metric && metric.key) units[metric.key] = metric.unit;
    }
    metricUnits.value = units;
    if (!env) {
      loading.value = false;
      emptyMessage.value = '环境不存在';
      return;
    }
    const status = statusRes.data ?? {};
    detailEnv.value = env;
    monitorStatus.value = status;
    statsData.value = statsRes?.data ?? {};
    if (nodeList.value.length > 0 && !selectedNode.value) {
      selectedNode.value = nodeList.value[0] ?? null;
    }
    initMetricCards();
    processResults.value = null;
    loading.value = false;
    if (selectedNode.value) void loadMonitorMetrics();
    if (status.monitor_processes) void loadProcessMetrics(selectedNode.value);
  } catch (err) {
    if (seq !== detailSeq) return;
    envController?.abort();
    envController = undefined;
    loading.value = false;
    emptyMessage.value = `加载失败: ${errorMessage(err)}`;
  }
}

function stopRefreshTimer(): void {
  if (refreshTimer !== undefined) {
    window.clearInterval(refreshTimer);
    refreshTimer = undefined;
  }
}

function resetState(): void {
  stopRefreshTimer();
  envController?.abort();
  envController = undefined;
  detailSeq++;
  metricsSeq++;
  processSeq++;
  loading.value = false;
  emptyMessage.value = null;
  detailEnv.value = null;
  monitorStatus.value = null;
  statsData.value = null;
  selectedNode.value = null;
  enabledMetrics.value = ['cpu', 'mem', 'disk'];
  metricUnits.value = {};
  metricCards.value = {};
  processResults.value = null;
  restarting.value = false;
}

function activate(): void {
  if (active) return;
  active = true;
  resetState();
  const params = window.getPageParams?.('monitor-detail') ?? {};
  const clusterIp = typeof params.clusterIp === 'string' ? params.clusterIp : '';
  if (!clusterIp) {
    emptyMessage.value = '缺少环境IP';
    return;
  }
  void loadMonitorDetail(clusterIp);
  refreshTimer = window.setInterval(() => {
    if (detailEnv.value) void loadMonitorMetrics(true);
  }, 30000);
}

function deactivate(): void {
  active = false;
  resetState();
}

function goBack(): void {
  window.ConsoleRouter?.go('monitor', {});
}

function openGrafana(): void {
  const base = window.location.origin.replace(/:\d+$/, '');
  const jobParams = nodeList.value.map((ip) => `var-job=${ip}`).join('&');
  const processParams = selectedProcesses.value
    .map((name) => `var-process=${encodeURIComponent(name)}`)
    .join('&');
  let url = `${base}:3000/d/monitor-node-process?${jobParams}&refresh=30s`;
  if (processParams) url += `&${processParams}`;
  window.open(url, '_blank');
}

async function runRestart(clusterIp: string): Promise<void> {
  restarting.value = true;
  try {
    const res = await restartMonitor(clusterIp);
    if (res.code === 0 || res.code === 2) {
      window.showToast?.(
        `重启完成：${numericField(res.data, 'successCount')} 成功，${numericField(res.data, 'failCount')} 失败`,
        res.code === 2 ? 'warn' : 'success',
      );
      if (active) await loadMonitorDetail(clusterIp);
    } else {
      window.showToast?.(`重启失败: ${res.msg}`, 'error');
    }
  } catch (err) {
    window.showToast?.(`重启异常: ${errorMessage(err)}`, 'error');
  } finally {
    restarting.value = false;
  }
}

function restartMonitorAgents(): void {
  const clusterIp = detailEnv.value?.cluster_ip;
  if (!clusterIp) return;
  dialog.warning({
    content: '将重启所有节点的 exporter 进程，继续？',
    positiveText: '确定',
    negativeText: '取消',
    onPositiveClick: () => {
      void runRestart(clusterIp);
    },
  });
}

onMounted(() => {
  window.addEventListener('monitor-detail-activate', activate);
  window.addEventListener('monitor-detail-deactivate', deactivate);
  const pageEl = document.getElementById('page-monitor-detail');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('monitor-detail-activate', activate);
  window.removeEventListener('monitor-detail-deactivate', deactivate);
  deactivate();
});
</script>

<template>
  <article class="monitor-detail-page">
    <div class="header">
      <div>
        <h1>监控详情</h1>
        <p class="sub">主机与进程监控指标</p>
      </div>
      <div class="monitor-detail-actions">
        <NButton size="small" @click="goBack">返回监控列表</NButton>
      </div>
    </div>

    <div id="monitor-detail-body">
      <div v-if="loading" class="loading-state">
        <NSpin size="small" />
        <span>加载中...</span>
      </div>

      <NEmpty
        v-else-if="emptyMessage !== null"
        :description="emptyMessage"
        class="empty-state"
      />

      <template v-else-if="detailEnv && monitorStatus">
        <div class="detail-wrap">
          <div class="detail-head">
            <div>
              <h3 class="detail-ip">{{ detailEnv.cluster_ip }}</h3>
              <div class="detail-meta">
                {{ envMetaText }}
                <span :style="{ color: dataStatusColor }">数据状态: {{ dataStatusText }}</span>
              </div>
            </div>
            <div class="detail-actions">
              <NButton v-if="selectedNode" type="primary" size="small" @click="openGrafana">在 Grafana 中查看详细图表</NButton>
              <NButton size="small" :disabled="restarting" @click="restartMonitorAgents">{{ restarting ? '重启中...' : '重启监控' }}</NButton>
            </div>
          </div>

          <div v-if="hasEvents" class="events">
            <div class="events-title">⚠ 近期异常</div>
            <div v-for="line in eventLines" :key="line.key" class="event-line">
              {{ line.text }}
            </div>
          </div>

          <div class="exporter-grid">
            <div class="exporter-card">
              <div class="card-label">当前节点 exporter</div>
              <div class="exporter-node">
                {{ selectedNode || '-' }}:{{ monitorNodePort }}
              </div>
              <div class="exporter-status" :style="{ color: nodeStatusColor }">
                {{ currentNodeStatus }}
              </div>
              <div
                v-if="selectedNodeData.processExporter"
                class="process-exporter"
                :style="{ color: processExporterColor }"
              >
                {{ processExporterText }}
                <span
                  v-if="selectedNodeData.processError"
                  class="process-exporter-error"
                >
                  {{ selectedNodeData.processError }}
                </span>
              </div>
              <div v-if="seriesEstimate > 0" class="series-estimate">
                预估 series: {{ seriesEstimateText }}
              </div>
            </div>
          </div>

          <div v-if="nodeTabs.length > 0" class="node-tabs">
            <button
              v-for="tab in nodeTabs"
              :key="tab.ip"
              type="button"
              class="node-tab"
              :class="{ active: tab.active }"
              :title="tab.title"
              :style="{ color: tab.active ? 'var(--c)' : tab.statusColor }"
              @click="switchMonitorNode(tab.ip)"
            >
              {{ tab.ip }}{{ tab.icon }}<span class="node-process" :style="{ color: tab.processColor }">{{ tab.processStatus }}</span><span class="node-latency" :style="{ color: tab.latencyColor }">{{ tab.latencyText }}</span>
            </button>
          </div>

          <div
            v-if="enabledMetrics.length > 0"
            id="monitor-metrics-cards"
            class="metrics-grid"
            :style="{ gridTemplateColumns: `repeat(${metricColumns}, 1fr)` }"
          >
            <div v-for="def in visibleMetricDefs" :key="def.key" class="metric-card">
              <div class="metric-label">{{ def.label }}</div>
              <div
                :id="`mc-${def.key}-value`"
                class="metric-value"
                :style="{ color: metricCardState(def.key).color }"
              >
                {{ metricCardState(def.key).value }}
              </div>
              <div :id="`mc-${def.key}-info`" class="metric-info">
                {{ metricCardState(def.key).info }}
              </div>
            </div>
          </div>

          <div class="processes-block">
            <h4 class="section-title">{{ processSummaryText }}</h4>
            <div v-if="processTags.length > 0" class="process-tags">
              <span
                v-for="tag in processTags"
                :key="tag.key"
                class="process-tag"
                :title="tag.title"
                :style="{ background: tag.bg, borderColor: tag.border, color: tag.color }"
              >
                {{ tag.label }}
              </span>
            </div>
            <div v-else class="muted-line">未配置监控进程</div>
          </div>

          <div v-if="showProcessGrid" class="processes-block">
            <h4 class="section-title">进程运行状态</h4>
            <div id="monitor-processes-grid" class="processes-grid">
              <div v-if="processResults === null" class="process-grid-loading">
                <NSpin size="small" />
                <span>加载中...</span>
              </div>
              <div v-else-if="processCards.length === 0" class="process-grid-empty">
                暂无进程监控数据（可能进程未运行或未选择进程）
              </div>
              <template v-else>
                <div v-for="card in processCards" :key="card.key" class="process-card">
                  <div>
                    <div class="process-name">{{ card.name }}</div>
                    <div class="process-caption">进程 CPU 速率</div>
                  </div>
                  <div class="process-metric">
                    <div class="process-cpu" :style="{ color: card.cpuColor }">
                      {{ card.cpu }}
                    </div>
                    <div class="process-caption">cores/s</div>
                  </div>
                </div>
              </template>
            </div>
          </div>
        </div>
      </template>
    </div>
  </article>
</template>

<style scoped>
.monitor-detail-page {
  --md-fs-10: 10px;
  --md-fs-11: 11px;
  --md-fs-12: 12px;
  --md-fs-13: 13px;
  --md-fs-18: 18px;
  --md-fs-28: 28px;
  --md-fw-500: 500;
  --md-fw-600: 600;
  --md-fw-700: 700;
  --md-radius-4: 4px;
  --md-radius-6: 6px;
  --md-radius-8: 8px;
  --md-radius-12: 12px;
  --md-ff-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --md-color-accent-soft: color-mix(in srgb, var(--c) 15%, transparent);
  --md-color-warn-soft: color-mix(in srgb, var(--y) 12%, transparent);
  --md-color-warn-soft-2: color-mix(in srgb, var(--y) 10%, transparent);
  --md-color-danger-soft: color-mix(in srgb, var(--r) 10%, transparent);
}

.monitor-detail-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.loading-state {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px;
  color: var(--t2);
}

.empty-state {
  padding: 24px 0;
}

.detail-wrap {
  margin-bottom: 24px;
}

.detail-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  margin-bottom: 16px;
}

.detail-ip {
  color: var(--c);
  margin: 0;
}

.detail-meta {
  color: var(--t2);
  font-size: var(--md-fs-13);
  margin-top: 4px;
}

.detail-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.events {
  margin-bottom: 16px;
  padding: 12px;
  background: var(--md-color-warn-soft);
  border-radius: var(--md-radius-8);
  border: 1px solid var(--y);
}

.events-title {
  color: var(--y);
  font-weight: var(--md-fw-600);
  margin-bottom: 8px;
}

.event-line {
  color: var(--t2);
  font-size: var(--md-fs-12);
  margin-bottom: 4px;
}

.exporter-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
  margin-bottom: 16px;
}

.exporter-card {
  background: var(--surface);
  padding: 16px;
  border-radius: var(--md-radius-12);
  border: 1px solid var(--bd);
}

.card-label {
  color: var(--t2);
  font-size: var(--md-fs-12);
}

.exporter-node {
  color: var(--c);
  font-size: var(--md-fs-18);
  font-weight: var(--md-fw-600);
  margin-top: 4px;
}

.exporter-status {
  font-size: var(--md-fs-12);
  margin-top: 4px;
}

.process-exporter {
  font-size: var(--md-fs-12);
  margin-top: 2px;
}

.process-exporter-error {
  color: var(--r);
  font-size: var(--md-fs-10);
}

.series-estimate {
  color: var(--t2);
  font-size: var(--md-fs-11);
  margin-top: 8px;
}

.node-tabs {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}

.node-tab {
  padding: 4px 12px;
  border-radius: var(--md-radius-6);
  border: 1px solid var(--input-border);
  background: var(--surface-3);
  cursor: pointer;
  font-size: var(--md-fs-12);
  font-weight: var(--md-fw-500);
}

.node-tab.active {
  border-color: var(--c);
  background: var(--md-color-accent-soft);
}

.node-process {
  font-size: var(--md-fs-11);
}

.node-latency {
  font-size: var(--md-fs-10);
  margin-left: 2px;
}

.metrics-grid {
  display: grid;
  gap: 16px;
  margin-bottom: 16px;
}

.metric-card {
  background: var(--surface);
  padding: 16px;
  border-radius: var(--md-radius-12);
  border: 1px solid var(--bd);
}

.metric-label {
  color: var(--t2);
  font-size: var(--md-fs-12);
}

.metric-value {
  font-size: var(--md-fs-28);
  font-weight: var(--md-fw-700);
  margin-top: 8px;
}

.metric-info {
  color: var(--t2);
  font-size: var(--md-fs-11);
  margin-top: 4px;
}

.processes-block {
  margin-bottom: 16px;
}

.section-title {
  color: var(--t);
  margin: 0 0 12px;
}

.process-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.process-tag {
  font-family: var(--md-ff-mono);
  font-size: var(--md-fs-11);
  padding: 4px 10px;
  border-radius: var(--md-radius-4);
  border: 1px solid var(--bd);
  background: var(--hover-bg-2);
  color: var(--t);
}

.muted-line {
  color: var(--t2);
  font-size: var(--md-fs-13);
}

.processes-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 12px;
}

.process-grid-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  color: var(--t2);
}

.process-grid-empty {
  color: var(--t2);
  font-size: var(--md-fs-13);
  padding: 12px;
}

.process-card {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  background: var(--surface);
  padding: 12px 16px;
  border-radius: var(--md-radius-8);
  border: 1px solid var(--bd);
}

.process-name {
  color: var(--t);
  font-weight: var(--md-fw-500);
}

.process-caption {
  color: var(--t2);
  font-size: var(--md-fs-11);
}

.process-metric {
  text-align: right;
}

.process-cpu {
  font-size: var(--md-fs-18);
  font-weight: var(--md-fw-600);
}
</style>
