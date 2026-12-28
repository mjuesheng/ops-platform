<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { Component } from 'vue';
import { RouterLink, useRouter } from 'vue-router';
import { NButton, NSpin } from 'naive-ui';
import {
  Activity,
  ClipboardCheck,
  Gauge,
  ListChecks,
  Orbit,
  Pause,
  Play,
  RefreshCw,
  Server,
  TriangleAlert,
} from 'lucide-vue-next';
import {
  DASHBOARD_SOURCES as SOURCES,
  DASHBOARD_TIMEOUT_MS,
  getDashboardSource,
} from '../../api/dashboard';
import { getMonitorAlerts } from '../../api/monitoring';
import type { MonitorAlert } from '../monitoring/types';

/**
 * 运维看板（原 Web_UI/pages/dashboard.js 的 Vue 迁移）。
 *
 * 行为与原实现一致：
 *  - 8 个统计接口并发加载（7 个原有统计 + 监控中心告警；含超时 10s / 切换页面 abort / 过期请求丢弃）
 *  - 4 个指标卡、全景观测与 4 个面板的数字全部取自真实接口，不写示例值
 *  - 状态条、更新时间、告警与异常合并列表、环境详情链接
 *  - 刷新按钮、查看告警跳转（告警中心）
 *
 * 全景观测左侧集群节点只展示当前产品（window.PlatformProduct.current()），
 * 产品切换会整页刷新，因此在 setup 时读取一次即可。
 *
 * 生命周期通过 nav.js 派发的 dashboard-activate / dashboard-deactivate 事件驱动：
 * 页面容器常驻 DOM（#page-dashboard），进入看板刷新、离开看板取消请求。
 */

interface MonitorSummary {
  total?: number;
  monitored?: number;
  collectErrors?: string[];
}

interface HealthSummary {
  total?: number;
  offlineAlerts?: number;
  storageAlerts?: number;
}

interface OpsSummary {
  total?: number;
  inspectEnabled?: number;
  collectEnabled?: number;
  anyEnabled?: number;
  issueCount?: number;
}

interface PipelineSuiteStats {
  total?: number;
  completed?: number;
  failed?: number;
  running?: number;
  pending?: number;
  interrupted?: number;
}

interface TestclawTypeStats {
  total?: number;
  completed?: number;
  unconfirmed?: number;
}

interface TestclawStats {
  stability?: TestclawTypeStats;
  reliability?: TestclawTypeStats;
}

interface DashboardAnomaly {
  time?: string | number | null;
  env_ip?: string | null;
  level?: string | null;
  message?: string | null;
}

interface EnvStatItem {
  suspected_bug?: number | string | null;
  pending?: number | string | null;
}

interface DashboardData {
  monitor?: MonitorSummary;
  health?: HealthSummary;
  ops?: OpsSummary;
  pipelineStats?: PipelineSuiteStats;
  testclaw?: TestclawStats;
  anomalies?: DashboardAnomaly[];
  envStats?: EnvStatItem[];
  alerts?: MonitorAlert[];
}

interface AlertItem {
  key: string;
  severity: 'critical' | 'warning';
  state: 'firing' | 'pending';
  stateLabel: string;
  name: string;
  summary: string;
  target: string;
  ip: string | null;
  timeInfo: { iso: string; label: string } | null;
}

type DashboardRouteName = 'test-suite' | 'ops' | 'environments' | 'monitor';
type ProductCode = 'hci' | 'hosted_cloud' | 'acg' | 'ske';

interface Metric {
  title: string;
  value: string | number;
  unit: string;
  tag: string;
  tone: string;
  dot: 'ok' | 'warn' | 'danger';
  footLeft: string;
  footRight: string;
  icon: Component;
  spark: string;
  click: DashboardRouteName;
}

interface StatItem {
  label: string;
  count: string | number;
  tone: string;
}

interface RingSegment {
  label: string;
  count: number;
  percent: number;
  dash: string;
  offset: string;
  tone: string;
}

interface PanoramaRightNode {
  key: string;
  tone: 'amber' | 'danger';
  icon: 'pulse' | 'logs' | 'flask' | 'alert';
  name: string;
  sub: string;
  num: string | number;
}

interface PanoramaRow {
  label: string;
  value: string | number;
  danger: boolean;
}

interface PanoramaTimelineStep {
  index: string;
  title: string;
  detail: string;
  state: 'done' | 'current' | 'todo';
}

interface CometEdge {
  id: string;
  dur: string;
  resDur: string;
}

const PRODUCT_LABELS: Record<ProductCode, string> = { hci: 'HCI&SCP', hosted_cloud: '托管云', acg: 'ACG', ske: 'SKE' };
const ALERT_SOURCE_LABEL = '监控告警';
const SPARK_PATH = 'M1 20 L12 17 L22 18 L33 11 L44 13 L55 7 L66 9 L83 3';
const COMET_EDGES: CometEdge[] = [
  { id: 'ds-in1', dur: '3.2s', resDur: '4.00s' },
  { id: 'ds-out0', dur: '2.8s', resDur: '3.50s' },
  { id: 'ds-out1', dur: '3.1s', resDur: '3.88s' },
  { id: 'ds-out2', dur: '3.3s', resDur: '4.13s' },
  { id: 'ds-out3', dur: '3.6s', resDur: '4.50s' },
];

const router = useRouter();
const data = shallowRef<DashboardData>({});
const loaded = ref(false);
const loading = ref(false);
const statusText = ref('正在加载数据…');
const statusType = ref<'default' | 'warning' | 'success'>('default');
const updatedIso = ref('');
const updatedText = ref('—');
const anomaliesFresh = ref(false);
const alertsFresh = ref(false);
const product = ref<ProductCode>(readProductCode());

let controller: AbortController | undefined;
let requestSeq = 0;

// 全景观测动态效果（SMIL 粒子 + CSS 连线/呼吸/柱条动画）的暂停开关
const panoramaPaused = ref(false);
const panoSvg = ref<SVGSVGElement | null>(null);

function togglePanoramaMotion() {
  panoramaPaused.value = !panoramaPaused.value;
}

watch(panoramaPaused, (paused) => {
  const svg = panoSvg.value;
  // jsdom / 旧浏览器可能没有 pauseAnimations，此时仅暂停 CSS 动画
  if (!svg || typeof svg.pauseAnimations !== 'function') return;
  if (paused) svg.pauseAnimations();
  else svg.unpauseAnimations();
});

function readProductCode(): ProductCode {
  const raw = String(window.PlatformProduct?.current?.() ?? '').toLowerCase();
  return raw === 'hosted_cloud' || raw === 'acg' || raw === 'ske' ? raw : 'hci';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function count(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

function formatPercent(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return `${rounded}%`;
}

function aiTotal(key: keyof TestclawTypeStats): number {
  const inspections = data.value.testclaw;
  return count(inspections?.stability?.[key]) + count(inspections?.reliability?.[key]);
}

const productLabel = computed(() => PRODUCT_LABELS[product.value]);

const metrics = computed<Metric[]>(() => {
  const suite = data.value.pipelineStats;
  const health = data.value.health;
  const ops = data.value.ops;
  const monitor = data.value.monitor;
  const total = count(suite?.total);
  const finished = count(suite?.completed);
  const failed = count(suite?.failed);
  const environments = count(health?.total);
  const offline = Math.min(environments, count(health?.offlineAlerts));
  const storage = count(health?.storageAlerts);
  const errors = Array.isArray(monitor?.collectErrors) ? monitor.collectErrors.length : 0;
  const monitored = count(monitor?.monitored);
  const monitorTotal = count(monitor?.total);
  const alertsReady = alertsAvailable.value;
  const alertFiring = alertCounts.value.firing;
  return [
    {
      title: '测试套',
      value: total ? `${Math.round((finished / total) * 100)}%` : '—',
      unit: '完成率',
      tag: '全部',
      tone: 'var(--c)',
      dot: suite ? (failed > 0 ? 'danger' : 'ok') : 'warn',
      footLeft: suite ? `已完成 ${finished} · 失败 ${failed}` : '数据暂不可用',
      footRight: suite ? `共 ${total} 套` : '',
      icon: ListChecks,
      spark: SPARK_PATH,
      click: 'test-suite',
    },
    {
      title: '运维巡检',
      value: ops ? count(ops.issueCount) : '—',
      unit: '关联问题',
      tag: '全部',
      tone: 'var(--y)',
      dot: ops ? (count(ops.issueCount) > 0 ? 'warn' : 'ok') : 'warn',
      footLeft: ops ? `运维覆盖 ${count(ops.anyEnabled)}/${count(ops.total)}` : '数据暂不可用',
      footRight: ops ? `巡检启用 ${count(ops.inspectEnabled)}` : '',
      icon: ClipboardCheck,
      spark: SPARK_PATH,
      click: 'ops',
    },
    {
      title: '环境管理',
      value: health ? `${environments - offline}/${environments}` : '—',
      unit: '无离线告警',
      tag: '全部',
      tone: 'var(--g)',
      dot: health ? (offline > 0 || storage > 0 ? 'danger' : 'ok') : 'warn',
      footLeft: health ? `离线告警 ${offline} · 存储告警 ${storage}` : '数据暂不可用',
      footRight: health ? `共 ${environments} 台` : '',
      icon: Server,
      spark: SPARK_PATH,
      click: 'environments',
    },
    {
      title: '监控中心',
      value: monitor ? monitored : '—',
      unit: '已启用',
      tag: '全部',
      tone: 'var(--pl)',
      dot: monitor ? (errors > 0 || alertFiring > 0 ? 'danger' : 'ok') : 'warn',
      footLeft: monitor
        ? `采集失败 ${errors}${alertsReady ? ` · 告警中 ${alertFiring}` : ''}`
        : '数据暂不可用',
      footRight: monitor && monitorTotal ? `覆盖 ${Math.round((monitored / monitorTotal) * 100)}%` : '',
      icon: Gauge,
      spark: SPARK_PATH,
      click: 'monitor',
    },
  ];
});

const opsAvailable = computed(() => Boolean(data.value.ops || data.value.testclaw || data.value.envStats));
const opsStats = computed<StatItem[]>(() => {
  const inspections = data.value.testclaw;
  const envStats = data.value.envStats;
  const suspected = Array.isArray(envStats)
    ? envStats.filter((env) => Number(env?.suspected_bug) > 0).length
    : '—';
  return [
    { label: '巡检记录', count: inspections ? aiTotal('total') : '—', tone: 'var(--t1)' },
    { label: '已完成', count: inspections ? aiTotal('completed') : '—', tone: 'var(--g)' },
    { label: '待确认', count: inspections ? aiTotal('unconfirmed') : '—', tone: 'var(--y)' },
    { label: '疑似缺陷环境', count: suspected, tone: 'var(--r)' },
  ];
});
const pendingCount = computed<number | null>(() => {
  const envStats = data.value.envStats;
  if (!Array.isArray(envStats)) return null;
  return envStats.filter((env) => Number(env?.pending) > 0).length;
});

const runnerStats = computed<StatItem[]>(() => {
  const suite = data.value.pipelineStats;
  return [
    { label: '已完成', count: count(suite?.completed), tone: 'var(--g)' },
    { label: '失败', count: count(suite?.failed), tone: 'var(--r)' },
    { label: '执行中', count: count(suite?.running), tone: 'var(--y)' },
    { label: '待执行', count: count(suite?.pending), tone: 'var(--t3)' },
    { label: '中断', count: count(suite?.interrupted), tone: 'var(--r)' },
  ];
});
const runnerTotal = computed(() =>
  runnerStats.value.reduce((total, item) => total + Number(item.count), 0),
);

const suiteRing = computed<RingSegment[]>(() => {
  const stats = runnerStats.value;
  const total = stats.reduce((sum, item) => sum + Number(item.count), 0);
  let cumulative = 0;
  return stats.map((item) => {
    const value = Number(item.count);
    const percent = total ? (value / total) * 100 : 0;
    const offset = -cumulative;
    cumulative += percent;
    return {
      label: item.label,
      count: value,
      percent,
      dash: `${percent} ${100 - percent}`,
      offset: String(offset),
      tone: item.tone,
    };
  });
});

const healthStats = computed<StatItem[]>(() => {
  const health = data.value.health;
  const total = count(health?.total);
  const offline = Math.min(total, count(health?.offlineAlerts));
  return [
    { label: '无离线告警', count: total - offline, tone: 'var(--g)' },
    { label: '离线告警', count: offline, tone: 'var(--r)' },
    { label: '存储告警', count: count(health?.storageAlerts), tone: 'var(--y)' },
  ];
});

const healthRing = computed(() => {
  const health = data.value.health;
  const total = count(health?.total);
  const offline = Math.min(total, count(health?.offlineAlerts));
  const rate = total ? ((total - offline) / total) * 100 : 0;
  return {
    total,
    offline,
    rate,
    rateText: total ? formatPercent(rate) : '—',
    dash: `${rate} ${100 - rate}`,
  };
});

const monitorErrors = computed<string[]>(() => data.value.monitor?.collectErrors ?? []);
const monitorRing = computed(() => {
  const monitor = data.value.monitor;
  const total = count(monitor?.total);
  const monitored = count(monitor?.monitored);
  const rate = total ? (monitored / total) * 100 : 0;
  const errors = monitorErrors.value.length;
  return {
    total,
    monitored,
    errors,
    disabled: Math.max(0, total - monitored),
    rate,
    rateText: total ? `${Math.round(rate)}%` : '—',
    dash: `${rate} ${100 - rate}`,
  };
});

const anomalyItems = computed(() =>
  (Array.isArray(data.value.anomalies) ? data.value.anomalies : []).map((anomaly) => ({
    ...anomaly,
    timeInfo: timeInfo(anomaly.time),
  })),
);

const alertsAvailable = computed(() => data.value.alerts !== undefined);

const alertCounts = computed(() => {
  const alerts = Array.isArray(data.value.alerts) ? data.value.alerts : [];
  const firing = alerts.filter((alert) => alert.state === 'firing').length;
  return { total: alerts.length, firing, pending: alerts.length - firing };
});

const alertItems = computed<AlertItem[]>(() => {
  const alerts = Array.isArray(data.value.alerts) ? data.value.alerts : [];
  return alerts
    .map((alert, index) => {
      const severity: AlertItem['severity'] = alert.severity === 'critical' ? 'critical' : 'warning';
      const state: AlertItem['state'] = alert.state === 'firing' ? 'firing' : 'pending';
      return {
        key: `${alert.name || 'alert'}-${alert.target || index}-${index}`,
        severity,
        state,
        stateLabel: state === 'firing' ? '告警中' : '待触发',
        name: String(alert.name || '').trim() || '监控告警',
        summary: String(alert.summary || '').trim(),
        target: String(alert.target || '').trim(),
        ip: alertIp(alert.target),
        timeInfo: timeInfo(alert.active_at),
      };
    })
    .sort(
      (a, b) =>
        Number(a.severity !== 'critical') - Number(b.severity !== 'critical') ||
        Number(a.state !== 'firing') - Number(b.state !== 'firing'),
    );
});

// 告警与异常列表最多展示 20 条；面板固定约 5 行高度，其余通过列表内下滑查看
const ATTENTION_MAX_ROWS = 20;
const visibleAnomalyItems = computed(() => anomalyItems.value.slice(0, ATTENTION_MAX_ROWS));
const visibleAlertItems = computed<AlertItem[]>(() =>
  alertItems.value.slice(0, Math.max(0, ATTENTION_MAX_ROWS - visibleAnomalyItems.value.length)),
);

// 告警与异常合并展示：有任意数据即列表，两者都成功返回且为空才算空态
const attentionMode = computed<'empty' | 'list' | 'unavailable'>(() => {
  if (alertItems.value.length || anomalyItems.value.length) return 'list';
  if (alertsFresh.value && anomaliesFresh.value) return 'empty';
  return 'unavailable';
});

const attentionMeta = computed(() => {
  const parts: string[] = [];
  if (alertsAvailable.value) {
    parts.push(`告警中 ${alertCounts.value.firing} · 待触发 ${alertCounts.value.pending}`);
  }
  parts.push('近 24 小时异常');
  return parts.join(' · ');
});

function alertIp(target: unknown): string | null {
  const host = String(target ?? '').trim().replace(/:\d+$/, '');
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) ? host : null;
}

function timeInfo(value: unknown): { iso: string; label: string } | null {
  if (!value) return null;
  const date = new Date(String(value));
  if (Number.isNaN(date.getTime())) return null;
  return {
    iso: date.toISOString(),
    label: date.toLocaleString('zh-CN', { hour12: false }),
  };
}

const panorama = computed(() => {
  const health = data.value.health;
  const monitor = data.value.monitor;
  const ops = data.value.ops;
  const suite = data.value.pipelineStats;
  const anomalies = data.value.anomalies;
  const inspections = data.value.testclaw;

  const envTotal = health ? count(health.total) : null;
  const envOffline = health ? Math.min(envTotal ?? 0, count(health.offlineAlerts)) : null;
  const envStorage = health ? count(health.storageAlerts) : null;
  const envOnline = envTotal !== null && envOffline !== null ? envTotal - envOffline : null;

  const suiteStats = {
    total: suite ? count(suite.total) : null,
    completed: suite ? count(suite.completed) : null,
    failed: suite ? count(suite.failed) : null,
    running: suite ? count(suite.running) : null,
    pending: suite ? count(suite.pending) : null,
    interrupted: suite ? count(suite.interrupted) : null,
  };
  const monitorTotal = monitor ? count(monitor.total) : null;
  const monitored = monitor ? count(monitor.monitored) : null;
  const collectErrors = monitor ? count(monitor.collectErrors?.length) : null;
  const opsTotal = ops ? count(ops.total) : null;
  const inspectEnabled = ops ? count(ops.inspectEnabled) : null;
  const collectEnabled = ops ? count(ops.collectEnabled) : null;
  const issueCount = ops ? count(ops.issueCount) : null;
  const anomaliesCount = anomalies ? anomalies.length : null;
  const alertsReady = alertsAvailable.value;
  const alertTotal = alertCounts.value.total;
  const alertFiring = alertCounts.value.firing;
  const alertPending = alertCounts.value.pending;
  const inspectTotal = inspections ? aiTotal('total') : null;
  const inspectDone = inspections ? aiTotal('completed') : null;
  const inspectUnconfirmed = inspections ? aiTotal('unconfirmed') : null;

  const clusterParts: string[] = [];
  if (envTotal !== null) clusterParts.push(`${envTotal} 台`);
  if (envOffline) clusterParts.push(`${envOffline} 台离线`);
  if (!clusterParts.length) clusterParts.push('数据暂不可用');
  else if (!envOffline && !envStorage) clusterParts.push('全部在线');
  const clusterSub = clusterParts.join(' · ');
  const alertCount = (envOffline ?? 0) + (envStorage ?? 0);

  const hubTotal = envTotal ?? opsTotal;
  const hubSub =
    hubTotal !== null || issueCount !== null
      ? `纳管 ${hubTotal ?? '—'} 台 · 问题 ${issueCount ?? '—'}`
      : '数据暂不可用';

  const rightNodes: PanoramaRightNode[] = [
    {
      key: 'monitor',
      tone: 'amber',
      icon: 'pulse',
      name: '监控采集',
      sub: monitor
        ? collectErrors
          ? `采集失败 ${collectErrors} 次`
          : `共 ${monitorTotal} 台环境`
        : '数据暂不可用',
      num: monitored ?? '—',
    },
    {
      key: 'collect',
      tone: 'amber',
      icon: 'logs',
      name: '日志采集',
      sub: ops ? `共 ${opsTotal} 台环境` : '数据暂不可用',
      num: collectEnabled ?? '—',
    },
    {
      key: 'suite',
      tone: 'amber',
      icon: 'flask',
      name: '测试套',
      sub: suite ? `完成 ${suiteStats.completed} · 失败 ${suiteStats.failed}` : '数据暂不可用',
      num: suiteStats.total ?? '—',
    },
    {
      key: 'anomalies',
      tone: alertFiring > 0 ? 'danger' : 'amber',
      icon: 'alert',
      name: '异常告警',
      sub: alertsReady
        ? alertTotal
          ? `告警中 ${alertFiring} · 待触发 ${alertPending}`
          : '暂无监控告警'
        : '数据暂不可用',
      num: alertsReady ? alertTotal : '—',
    },
  ];

  const barValues = [
    monitored ?? 0,
    monitorTotal !== null && monitored !== null ? Math.max(0, monitorTotal - monitored) : 0,
    inspectEnabled ?? 0,
    opsTotal !== null && inspectEnabled !== null ? Math.max(0, opsTotal - inspectEnabled) : 0,
    collectEnabled ?? 0,
    opsTotal !== null && collectEnabled !== null ? Math.max(0, opsTotal - collectEnabled) : 0,
    suiteStats.completed ?? 0,
    suiteStats.failed ?? 0,
    suiteStats.running ?? 0,
    suiteStats.pending ?? 0,
    suiteStats.interrupted ?? 0,
    anomaliesCount ?? 0,
  ];
  const barMax = Math.max(1, ...barValues);
  const bars = barValues.map((value) =>
    value <= 0 ? 4 : Math.min(100, Math.max(8, Math.round((value / barMax) * 100))),
  );

  const rows: PanoramaRow[] = [
    {
      label: '节点在线',
      value: envOnline !== null && envTotal !== null ? `${envOnline} / ${envTotal}` : '—',
      danger: Boolean(envOffline),
    },
    {
      label: '失败测试套',
      value: suiteStats.failed ?? '—',
      danger: Number(suiteStats.failed) > 0,
    },
    {
      label: '采集失败',
      value: collectErrors ?? '—',
      danger: Number(collectErrors) > 0,
    },
  ];

  const timeline: PanoramaTimelineStep[] = [
    {
      index: '01',
      title: '统一纳管',
      detail: hubTotal !== null ? `${hubTotal} 台环境 · ${productLabel.value}` : '数据暂不可用',
      state: hubTotal !== null && hubTotal > 0 ? 'done' : 'todo',
    },
    {
      index: '02',
      title: '自动巡检',
      detail: inspectTotal !== null ? `${inspectTotal} 条记录 · ${inspectDone} 已完成` : '数据暂不可用',
      state:
        inspectTotal !== null && inspectTotal > 0
          ? inspectDone !== null && inspectDone >= inspectTotal
            ? 'done'
            : 'current'
          : 'todo',
    },
    {
      index: '03',
      title: '智能归因',
      detail:
        anomaliesCount !== null
          ? `${anomaliesCount} 条异常 · ${inspectUnconfirmed ?? '—'} 待确认`
          : '数据暂不可用',
      state:
        Number(inspectUnconfirmed) > 0 || Number(anomaliesCount) > 0 ? 'current' : 'todo',
    },
    {
      index: '04',
      title: '监控采集',
      detail: monitor ? `已启用 ${monitored}/${monitorTotal} · 失败 ${collectErrors}` : '数据暂不可用',
      state: monitor ? (monitored === monitorTotal ? 'done' : 'current') : 'todo',
    },
    {
      index: '05',
      title: '全量回归',
      detail:
        suiteStats.total !== null
          ? `${suiteStats.total} 套测试 · 完成 ${suiteStats.completed}`
          : '数据暂不可用',
      state:
        suiteStats.total !== null && suiteStats.total > 0
          ? suiteStats.completed === suiteStats.total
            ? 'done'
            : 'current'
          : 'todo',
    },
  ];

  return {
    productLabel: productLabel.value,
    total: envTotal,
    offline: envOffline,
    storage: envStorage,
    envOnline,
    opsTotal,
    alertCount,
    clusterSub,
    clusterWarn: alertCount > 0,
    hubSub,
    monitored,
    monitorTotal,
    collectErrors,
    collectEnabled,
    inspectEnabled,
    suiteStats,
    anomaliesCount,
    alertTotal,
    alertFiring,
    alertPending,
    alertsReady,
    inspectUnconfirmed,
    rightNodes,
    bars,
    rows,
    timeline,
  };
});

function setStatus(text: string, tone: 'default' | 'warning' | 'success' = 'default') {
  statusText.value = text;
  statusType.value = tone;
}

async function refresh() {
  controller?.abort();
  const current = new AbortController();
  controller = current;
  const seq = ++requestSeq;
  loading.value = true;
  setStatus('正在刷新数据…');

  const results = await Promise.allSettled([
    ...SOURCES.map(async ([key, , path]) => {
      const json = await getDashboardSource<Record<string, unknown>>(path, current.signal);
      if (key === 'pipelineStats') return isRecord(json.suite) ? json.suite : {};
      if (key === 'anomalies') {
        if (!Array.isArray(json.data)) throw new Error('Invalid anomaly data');
        return json.data;
      }
      if (key === 'envStats') return Array.isArray(json.data) ? json.data : [];
      return json;
    }),
    (async () => {
      const alerts = await getMonitorAlerts(current.signal, DASHBOARD_TIMEOUT_MS);
      if (!Array.isArray(alerts)) throw new Error('Invalid alert data');
      return alerts;
    })(),
  ]);
  if (seq !== requestSeq) return;

  controller = undefined;
  loading.value = false;
  loaded.value = true;

  const failed: string[] = [];
  const next: DashboardData = { ...data.value };
  results.forEach((result, index) => {
    if (index >= SOURCES.length) return;
    const [key, label] = SOURCES[index];
    if (key === 'anomalies') anomaliesFresh.value = result.status === 'fulfilled';
    if (result.status !== 'fulfilled') {
      failed.push(label);
      return;
    }
    switch (key) {
      case 'monitor':
        next.monitor = result.value as MonitorSummary;
        break;
      case 'health':
        next.health = result.value as HealthSummary;
        break;
      case 'ops':
        next.ops = result.value as OpsSummary;
        break;
      case 'pipelineStats':
        next.pipelineStats = result.value as PipelineSuiteStats;
        break;
      case 'testclaw':
        next.testclaw = result.value as TestclawStats;
        break;
      case 'anomalies':
        next.anomalies = result.value as DashboardAnomaly[];
        break;
      case 'envStats':
        next.envStats = result.value as EnvStatItem[];
        break;
    }
  });
  const alertResult = results[SOURCES.length];
  alertsFresh.value = alertResult?.status === 'fulfilled';
  if (alertResult?.status === 'fulfilled') {
    next.alerts = alertResult.value as MonitorAlert[];
  } else {
    failed.push(ALERT_SOURCE_LABEL);
  }
  data.value = next;

  if (failed.length < SOURCES.length + 1) {
    const now = new Date();
    updatedIso.value = now.toISOString();
    updatedText.value = now.toLocaleString('zh-CN', { hour12: false });
  }
  if (failed.length) {
    setStatus('刷新失败：' + failed.join('、'), 'warning');
  } else {
    const alerts = Array.isArray(data.value.alerts) ? data.value.alerts : [];
    const firing = alerts.filter((alert) => alert.state === 'firing').length;
    const anomalies = data.value.anomalies || [];
    const alertText = alerts.length
      ? `监控告警 ${alerts.length} 条（告警中 ${firing}）`
      : '暂无监控告警';
    const anomalyText = anomalies.length
      ? `已列出近 24 小时最近 ${anomalies.length} 条异常`
      : '近 24 小时暂无异常记录';
    setStatus(
      `${alertText} · ${anomalyText}`,
      alerts.length || anomalies.length ? 'warning' : 'success',
    );
  }
}

function goAlerts() {
  void router.push({ name: 'monitor', query: { tab: 'alerts' } });
}

function onActivate() {
  void refresh();
}

function onDeactivate() {
  controller?.abort();
  controller = undefined;
  requestSeq++;
  loading.value = false;
}

onMounted(() => {
  window.addEventListener('dashboard-activate', onActivate);
  window.addEventListener('dashboard-deactivate', onDeactivate);
  const page = document.getElementById('page-dashboard');
  if (!page || !page.closest('#page-cache')) void refresh();
});

onBeforeUnmount(() => {
  window.removeEventListener('dashboard-activate', onActivate);
  window.removeEventListener('dashboard-deactivate', onDeactivate);
  controller?.abort();
  requestSeq++;
});
</script>

<template>
  <article id="dashboard-root" class="dashboard-page">
    <div class="header">
      <div>
        <h1>运维看板</h1>
        <p class="sub">
          更新时间 <time id="dashboard-update-time" :datetime="updatedIso || undefined">{{ updatedText }}</time>
        </p>
      </div>
      <div class="dashboard-actions">
        <NButton size="small" :loading="loading" @click="refresh">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
        <NButton size="small" @click="goAlerts">
          <template #icon><Activity :size="14" aria-hidden="true" /></template>
          查看告警
          <span
            v-if="panorama.alertTotal"
            class="alert-badge"
            aria-hidden="true"
          >{{ panorama.alertTotal }}</span>
        </NButton>
      </div>
    </div>

    <div class="dashboard-status-row">
      <p id="dashboard-status" role="status" :data-status="statusType">{{ statusText }}</p>
    </div>

    <!-- 全景观测：当前产品集群 → 运维编排 → 数据与基线链路 -->
    <section
      id="dashboard-panorama"
      class="panel pano"
      :class="{ 'is-pano-paused': panoramaPaused }"
      aria-labelledby="dashboard-panorama-title"
    >
      <header class="sec-head" :style="{ '--tone': 'var(--c)' }">
        <span class="sec-ico"><Orbit :size="14" :stroke-width="1.8" aria-hidden="true" /></span>
        <h2 id="dashboard-panorama-title" class="sec-title">全景观测</h2>
        <span class="sec-meta">统一纳管 → 智能编排 → 双向回流 · 实时流转</span>
        <NButton
          class="pano-motion-toggle"
          size="small"
          :aria-label="panoramaPaused ? '继续全景观测动态效果' : '暂停全景观测动态效果'"
          :title="panoramaPaused ? '继续全景观测动态效果' : '暂停全景观测动态效果'"
          @click="togglePanoramaMotion"
        >
          <template #icon>
            <Play v-if="panoramaPaused" :size="14" aria-hidden="true" />
            <Pause v-else :size="14" aria-hidden="true" />
          </template>
          {{ panoramaPaused ? '继续' : '暂停' }}
        </NButton>
      </header>
      <div class="pano-body">
        <div class="pano-stage">
          <svg
            ref="panoSvg"
            class="pano-svg"
            viewBox="0 0 880 252"
            role="img"
            :aria-label="`环境集群（${productLabel}）经调度中心分发至监控采集、日志采集、测试套与异常告警的双向链路`"
          >
            <defs>
              <radialGradient id="ds-hub-glow" cx="50%" cy="50%" r="50%">
                <stop offset="0" class="st-teal" stop-opacity=".16" />
                <stop offset="1" class="st-teal" stop-opacity="0" />
              </radialGradient>
              <radialGradient id="ds-pano-vignette" cx="50%" cy="40%" r="65%">
                <stop offset="0" class="st-teal" stop-opacity=".06" />
                <stop offset="100%" class="st-teal" stop-opacity="0" />
              </radialGradient>
              <radialGradient id="ds-dots-fade" cx="50%" cy="46%" r="64%">
                <stop offset="0" class="st-mask" stop-opacity=".9" />
                <stop offset="62%" class="st-mask" stop-opacity=".35" />
                <stop offset="100%" class="st-mask" stop-opacity="0" />
              </radialGradient>
              <mask id="ds-dots-mask" style="mask-type: alpha">
                <rect width="880" height="252" fill="url(#ds-dots-fade)" />
              </mask>
              <pattern id="ds-pano-dots" width="22" height="22" patternUnits="userSpaceOnUse">
                <circle cx="1.5" cy="1.5" r="1" class="bg-dot" />
              </pattern>
            </defs>
            <rect class="bg-vignette" width="880" height="252" fill="url(#ds-pano-vignette)" />
            <g class="bg-grid" aria-hidden="true">
              <line x1="0" y1="22" x2="880" y2="22" />
              <line x1="0" y1="86" x2="880" y2="86" />
              <line x1="0" y1="150" x2="880" y2="150" />
              <line x1="0" y1="214" x2="880" y2="214" />
              <line x1="210" y1="22" x2="210" y2="238" />
              <line x1="374" y1="94" x2="374" y2="160" />
              <line x1="506" y1="94" x2="506" y2="160" />
              <line x1="670" y1="22" x2="670" y2="238" />
            </g>
            <rect
              class="bg-dots"
              width="880"
              height="252"
              fill="url(#ds-pano-dots)"
              mask="url(#ds-dots-mask)"
            />
            <g class="conns" aria-hidden="true">
              <path id="ds-in1" class="conn" d="M210 130 C285 130, 315 128, 374 128" />
              <path id="ds-out0" class="conn" d="M506 114 C580 114, 610 47, 670 47" />
              <path id="ds-out1" class="conn" d="M506 124 C585 124, 615 103, 670 103" />
              <path id="ds-out2" class="conn" d="M506 132 C585 132, 615 159, 670 159" />
              <path id="ds-out3" class="conn" d="M506 142 C580 142, 610 215, 670 215" />
            </g>
            <g class="arrows" aria-hidden="true">
              <path class="arrow" transform="translate(277 129.4) rotate(-1.0)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow" transform="translate(572.3 94.2) rotate(-30.7)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow" transform="translate(575.7 117.8) rotate(-10.3)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow" transform="translate(575.7 140) rotate(13.1)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow" transform="translate(572.3 163.6) rotate(32.9)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow arrow-rev" transform="translate(318.1 128.6) rotate(178.9)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow arrow-rev" transform="translate(613.4 66.8) rotate(147.2)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow arrow-rev" transform="translate(616.9 109.2) rotate(168.3)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow arrow-rev" transform="translate(616.9 151) rotate(195)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
              <path class="arrow arrow-rev" transform="translate(613.4 193.4) rotate(215)" d="M-4 -2.3 L1.8 0 L-4 2.3" />
            </g>
            <g class="comet-layer" aria-hidden="true">
              <g v-for="edge in COMET_EDGES" :key="edge.id">
                <circle class="pk pk-req pk-t3" r="1.6">
                  <animateMotion :dur="edge.dur" begin="-0.55s" repeatCount="indefinite">
                    <mpath :href="'#' + edge.id" />
                  </animateMotion>
                </circle>
                <circle class="pk pk-req pk-t2" r="2.2">
                  <animateMotion :dur="edge.dur" begin="-0.35s" repeatCount="indefinite">
                    <mpath :href="'#' + edge.id" />
                  </animateMotion>
                </circle>
                <circle class="pk pk-req pk-t1" r="3">
                  <animateMotion :dur="edge.dur" begin="-0.16s" repeatCount="indefinite">
                    <mpath :href="'#' + edge.id" />
                  </animateMotion>
                </circle>
                <circle class="pk pk-req pk-t0" r="3.6">
                  <animateMotion :dur="edge.dur" begin="0s" repeatCount="indefinite">
                    <mpath :href="'#' + edge.id" />
                  </animateMotion>
                </circle>
                <circle class="pk pk-res pk-t3" r="1.4">
                  <animateMotion
                    :dur="edge.resDur"
                    begin="-1.30s"
                    repeatCount="indefinite"
                    keyPoints="1;0"
                    keyTimes="0;1"
                    calcMode="linear"
                  >
                    <mpath :href="'#' + edge.id" />
                  </animateMotion>
                </circle>
                <circle class="pk pk-res pk-t1" r="2">
                  <animateMotion
                    :dur="edge.resDur"
                    begin="-1.06s"
                    repeatCount="indefinite"
                    keyPoints="1;0"
                    keyTimes="0;1"
                    calcMode="linear"
                  >
                    <mpath :href="'#' + edge.id" />
                  </animateMotion>
                </circle>
                <circle class="pk pk-res pk-t0" r="2.6">
                  <animateMotion
                    :dur="edge.resDur"
                    begin="-0.80s"
                    repeatCount="indefinite"
                    keyPoints="1;0"
                    keyTimes="0;1"
                    calcMode="linear"
                  >
                    <mpath :href="'#' + edge.id" />
                  </animateMotion>
                </circle>
              </g>
            </g>
            <g class="region-title">
              <text class="nl-name" text-anchor="middle" x="110" y="16">环境集群</text>
            </g>
            <g class="region-title">
              <text class="nl-name" text-anchor="middle" x="440" y="16">调度中心</text>
            </g>
            <g class="region-title">
              <text class="nl-name" text-anchor="middle" x="770" y="16">数据与基线</text>
            </g>
            <g class="phub tone-teal">
              <ellipse class="phub-halo" cx="440" cy="126" rx="86" ry="50" fill="url(#ds-hub-glow)" />
              <circle class="phub-ring" cx="440" cy="126" r="62" />
              <circle class="phub-ring inner" cx="440" cy="126" r="52" />
              <rect class="phub-card" x="374" y="98" width="132" height="56" rx="12" />
              <g class="phub-ico" transform="translate(440 112) scale(.5)">
                <circle class="hub-ico-core" r="4" />
                <circle cx="-18" cy="-11" r="2.6" />
                <circle cx="18" cy="-11" r="2.6" />
                <circle cx="-18" cy="11" r="2.6" />
                <circle cx="18" cy="11" r="2.6" />
                <path d="M-4 -2 L-16 -9.5" />
                <path d="M4 -2 L16 -9.5" />
                <path d="M-4 2 L-16 9.5" />
                <path d="M4 2 L16 9.5" />
              </g>
              <text class="phub-title" text-anchor="middle" x="440" y="134">运维编排</text>
              <text class="phub-sub" text-anchor="middle" x="440" y="147">{{ panorama.hubSub }}</text>
            </g>
            <g class="pnode tone-ice">
              <rect class="pnode-card" x="10" y="104" width="200" height="52" rx="10" />
              <rect class="pnode-badge" x="20" y="116" width="28" height="28" rx="8" />
              <g class="pnode-ico" transform="translate(24 120) scale(.8)">
                <template v-if="product === 'hci'">
                  <rect x="4" y="4" width="16" height="6" rx="1.5" />
                  <rect x="4" y="14" width="16" height="6" rx="1.5" />
                  <path d="M8 7h.01M8 17h.01" />
                </template>
                <template v-else-if="product === 'hosted_cloud'">
                  <ellipse cx="12" cy="6" rx="7" ry="3" />
                  <path d="M5 6v6c0 1.66 3.13 3 7 3s7-1.34 7-3V6" />
                  <path d="M5 12v6c0 1.66 3.13 3 7 3s7-1.34 7-3V6" />
                </template>
                <template v-else-if="product === 'acg'">
                  <path d="M12 3l7 3v5c0 4.5-3 7.6-7 9-4-1.4-7-4.5-7-9V6l7-3z" />
                  <path d="M9 12l2 2 4-4" />
                </template>
                <template v-else>
                  <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />
                  <path d="M4 7.5l8 4.5 8-4.5M12 12v9" />
                </template>
              </g>
              <text class="pnode-name" x="58" y="127">{{ productLabel }} 集群</text>
              <text class="pnode-sub" x="58" y="143">{{ panorama.clusterSub }}</text>
              <circle class="pnode-dot" :class="{ warn: panorama.clusterWarn }" cx="194" cy="130" r="2.6" />
            </g>
            <g
              v-for="(node, index) in panorama.rightNodes"
              :key="node.key"
              class="pnode"
              :class="'tone-' + node.tone"
              :transform="`translate(0 ${24 + index * 56})`"
            >
              <rect class="pnode-card" x="670" y="0" width="200" height="46" rx="10" />
              <rect class="pnode-badge" x="680" y="9" width="28" height="28" rx="8" />
              <g class="pnode-ico" transform="translate(684 13) scale(.8)">
                <template v-if="node.icon === 'pulse'">
                  <path d="M3 12h4l3-8 4 16 3-8h4" />
                </template>
                <template v-else-if="node.icon === 'logs'">
                  <path d="M4 6h16" />
                  <path d="M4 12h10" />
                  <path d="M4 18h13" />
                </template>
                <template v-else-if="node.icon === 'flask'">
                  <path d="M9 3h6" />
                  <path d="M10 3v6l-5 9a2 2 0 001.8 3h10.4A2 2 0 0019 18l-5-9V3" />
                  <path d="M8 15h8" />
                </template>
                <template v-else>
                  <path d="M12 4l9 16H3l9-16z" />
                  <path d="M12 10v4" />
                  <path d="M12 17h.01" />
                </template>
              </g>
              <text class="pnode-name" x="718" y="20">{{ node.name }}</text>
              <text class="pnode-sub" x="718" y="35">{{ node.sub }}</text>
              <text class="pnode-num" x="858" y="29" text-anchor="end">{{ node.num }}</text>
            </g>
          </svg>
          <div class="pano-legend" aria-label="图例">
            <span><i></i>正向流转</span>
            <span><i class="ice"></i>回流反馈</span>
            <span><i class="warn"></i>异常告警</span>
            <em>悬停节点可高亮</em>
          </div>
        </div>
        <aside class="pano-stats" aria-label="流转统计">
          <div class="ps-head">
            <span class="ps-label">纳管环境</span>
            <span class="ps-big">{{ panorama.total ?? panorama.opsTotal ?? '—' }}<span>台</span></span>
          </div>
          <div class="ps-bars" aria-hidden="true">
            <i v-for="(height, index) in panorama.bars" :key="index" :style="{ '--h': height + '%' }"></i>
          </div>
          <dl class="ps-rows">
            <div v-for="row in panorama.rows" :key="row.label">
              <dt>{{ row.label }}</dt>
              <dd :class="{ 'is-danger': row.danger }">{{ row.value }}</dd>
            </div>
          </dl>
        </aside>
      </div>
      <div class="pano-compact" role="group" aria-label="全景观测链路摘要">
        <div class="pc-row" data-tone="ice">
          <span class="pc-k">环境集群</span>
          <span class="pc-v">
            {{ panorama.productLabel }} <b>{{ panorama.total ?? '—' }}</b> 台<span
              v-if="panorama.alertCount"
              class="pc-warn"
            >（{{ panorama.alertCount }} 条告警）</span>
          </span>
        </div>
        <div class="pc-row" data-tone="teal">
          <span class="pc-k">调度中心</span>
          <span class="pc-v">{{ panorama.hubSub }}</span>
        </div>
        <div class="pc-row" data-tone="amber">
          <span class="pc-k">数据与基线</span>
          <span class="pc-v">
            监控采集 <b>{{ panorama.monitored ?? '—' }}</b> · 日志采集 <b>{{ panorama.collectEnabled ?? '—' }}</b>
            · 测试套 <b>{{ panorama.suiteStats.total ?? '—' }}</b> · 监控告警
            <b>{{ panorama.alertsReady ? panorama.alertTotal : '—' }}</b>
            <template v-if="panorama.alertsReady && panorama.alertFiring">（告警中 {{ panorama.alertFiring }}）</template>
          </span>
        </div>
        <div class="pc-foot">
          <span>节点在线<b>{{ panorama.envOnline !== null && panorama.total !== null ? `${panorama.envOnline} / ${panorama.total}` : '—' }}</b></span>
          <span>失败测试套<b>{{ panorama.suiteStats.failed ?? '—' }}</b></span>
          <span>采集失败<b>{{ panorama.collectErrors ?? '—' }}</b></span>
        </div>
      </div>
      <div class="pano-timeline" aria-label="编排链路">
        <ol>
          <li
            v-for="step in panorama.timeline"
            :key="step.index"
            :class="{ done: step.state === 'done', current: step.state === 'current' }"
          >
            <span class="tl-dot" aria-hidden="true"></span>
            <span class="tl-index">{{ step.index }}</span>
            <strong>{{ step.title }}</strong>
            <em>{{ step.detail }}</em>
          </li>
        </ol>
      </div>
    </section>

    <!-- 核心指标 -->
    <section id="dashboard-kpi-grid" class="kpi-grid" aria-label="核心指标" :aria-busy="loading ? 'true' : undefined">
      <RouterLink
        v-for="metric in metrics"
        :key="metric.title"
        class="metric-link kpi-card"
        :to="{ name: metric.click }"
        :style="{ '--tone': metric.tone }"
      >
        <div class="kpi-head">
          <span class="kpi-ico">
            <component :is="metric.icon" :size="15" :stroke-width="1.8" aria-hidden="true" />
          </span>
          <span>{{ metric.title }}</span>
          <span class="kpi-tag">{{ metric.tag }}</span>
        </div>
        <div class="kpi-value"><b>{{ metric.value }}</b><span>{{ metric.unit }}</span></div>
        <div class="kpi-foot">
          <span><i class="dot" :class="metric.dot" aria-hidden="true"></i>{{ metric.footLeft }}</span>
          <span>{{ metric.footRight }}</span>
        </div>
        <svg class="kpi-spark" viewBox="0 0 84 26" fill="none" aria-hidden="true">
          <path :d="metric.spark" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" />
          <path :d="metric.spark + ' L83 26 L1 26 Z'" fill="currentColor" opacity=".09" />
        </svg>
      </RouterLink>
    </section>

    <!-- 运维任务 + 近期异常 -->
    <div class="row-anoms">
      <section class="panel" aria-labelledby="dashboard-ops-title">
        <header class="sec-head" :style="{ '--tone': 'var(--y)' }">
          <span class="sec-ico"><ClipboardCheck :size="14" :stroke-width="1.8" aria-hidden="true" /></span>
          <h2 id="dashboard-ops-title" class="sec-title">运维任务</h2>
          <RouterLink class="sec-link" :to="{ name: 'ops' }">查看环境运维</RouterLink>
        </header>
        <div id="dashboard-ops-summary">
          <div class="count-grid">
            <NSpin v-if="!loaded" size="small" />
            <template v-else-if="opsAvailable">
              <div
                v-for="item in opsStats"
                :key="item.label"
                class="count-tile"
                :style="{ '--tone': item.tone }"
              >
                <span>{{ item.label }}</span><b>{{ item.count }}</b>
              </div>
            </template>
            <div v-else class="ds-empty">数据暂不可用</div>
          </div>
          <ul v-if="loaded && opsAvailable" class="facts">
            <li v-if="data.ops">
              启用巡检 <b>{{ count(data.ops?.inspectEnabled) }}/{{ count(data.ops?.total) }}</b>
            </li>
            <li v-if="data.ops">
              日志采集 <b>{{ count(data.ops?.collectEnabled) }}/{{ count(data.ops?.total) }}</b>
            </li>
            <li v-if="pendingCount !== null">
              有待确认结果 <b>{{ pendingCount }}</b> 个环境
            </li>
          </ul>
        </div>
      </section>

      <section class="panel" aria-labelledby="dashboard-anomalies-title">
        <header class="sec-head" :style="{ '--tone': 'var(--r)' }">
          <span class="sec-ico"><TriangleAlert :size="14" :stroke-width="1.8" aria-hidden="true" /></span>
          <h2 id="dashboard-anomalies-title" class="sec-title">近期告警与异常</h2>
          <span class="sec-meta">{{ attentionMeta }}</span>
        </header>
        <div id="dashboard-activity-list">
          <NSpin v-if="!loaded" size="small" />
          <div v-else-if="attentionMode === 'empty'" class="ds-empty">暂无近期告警与异常</div>
          <ul v-else-if="attentionMode === 'list'" class="anom-list dashboard-attention-list">
            <li
              v-for="alert in visibleAlertItems"
              :key="alert.key"
              class="anom-item"
              :data-level="alert.severity"
              data-kind="alert"
              :title="alert.summary || alert.name"
            >
              <span class="anom-tag">{{ alert.severity === 'critical' ? '严重' : '警告' }}</span>
              <div class="anom-main">
                <strong>{{ alert.name }}</strong>
                <div class="anom-meta">
                  <span class="anom-state" :data-state="alert.state">{{ alert.stateLabel }}</span>
                  <RouterLink
                    v-if="alert.ip"
                    class="dashboard-env-link"
                    :to="{ name: 'environments', query: { envIp: alert.ip } }"
                  >{{ alert.ip }}</RouterLink>
                  <span v-else-if="alert.target">{{ alert.target }}</span>
                  <span v-if="alert.timeInfo">{{ alert.timeInfo.label }}</span>
                </div>
              </div>
              <RouterLink
                class="anom-go"
                :to="{ name: 'monitor', query: { tab: 'alerts' } }"
                :aria-label="`在告警中心查看 ${alert.name}`"
              >查看</RouterLink>
            </li>
            <li
              v-for="(anomaly, index) in visibleAnomalyItems"
              :key="`anomaly-${index}`"
              class="anom-item"
              data-kind="anomaly"
              :data-level="anomaly.level === 'critical' ? 'critical' : 'warning'"
            >
              <span class="anom-tag">{{ anomaly.level === 'critical' ? '严重' : '警告' }}</span>
              <div class="anom-main">
                <strong>{{ anomaly.message || '异常记录' }}</strong>
                <div class="anom-meta">
                  <RouterLink
                    v-if="anomaly.env_ip"
                    class="dashboard-env-link"
                    :to="{ name: 'environments', query: { envIp: String(anomaly.env_ip) } }"
                  >{{ anomaly.env_ip }}</RouterLink>
                  <span v-if="anomaly.timeInfo">{{ anomaly.timeInfo.label }}</span>
                </div>
              </div>
              <span class="anom-time">{{ anomaly.timeInfo?.label || '' }}</span>
            </li>
          </ul>
          <div v-else class="ds-empty">数据暂不可用</div>
        </div>
      </section>
    </div>

    <!-- 测试套执行 / 环境状态 / 监控覆盖 -->
    <div class="row-3">
      <section class="panel" aria-labelledby="dashboard-suite-title">
        <header class="sec-head" :style="{ '--tone': 'var(--c)' }">
          <span class="sec-ico"><ListChecks :size="14" :stroke-width="1.8" aria-hidden="true" /></span>
          <h2 id="dashboard-suite-title" class="sec-title">测试套执行</h2>
          <RouterLink class="sec-link" :to="{ name: 'test-suite' }">查看流水线</RouterLink>
        </header>
        <div id="dashboard-testclaw-summary" class="ring-wrap">
          <NSpin v-if="!loaded" size="small" />
          <template v-else-if="data.pipelineStats">
            <div class="ring" aria-label="测试套执行分布">
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle cx="60" cy="60" r="48" class="track" />
                <template v-for="segment in suiteRing" :key="segment.label">
                  <circle
                    v-if="segment.count > 0"
                    cx="60"
                    cy="60"
                    r="48"
                    class="val"
                    pathLength="100"
                    :stroke-dasharray="segment.dash"
                    :stroke-dashoffset="segment.offset"
                    :style="{ '--tone': segment.tone }"
                  />
                </template>
              </svg>
              <div class="donut-center"><div><b>{{ runnerTotal }}</b><span>总数</span></div></div>
            </div>
            <ul class="legend">
              <li v-for="segment in suiteRing" :key="segment.label" :style="{ '--tone': segment.tone }">
                <i></i>{{ segment.label }} <b>{{ segment.count }}</b><small>{{ formatPercent(segment.percent) }}</small>
              </li>
            </ul>
          </template>
          <div v-else class="ds-empty">数据暂不可用</div>
        </div>
      </section>

      <section class="panel" aria-labelledby="dashboard-environment-title">
        <header class="sec-head" :style="{ '--tone': 'var(--g)' }">
          <span class="sec-ico"><Server :size="14" :stroke-width="1.8" aria-hidden="true" /></span>
          <h2 id="dashboard-environment-title" class="sec-title">环境状态</h2>
          <RouterLink class="sec-link" :to="{ name: 'environments' }">查看环境</RouterLink>
        </header>
        <div id="dashboard-monitor-summary" class="ring-wrap">
          <NSpin v-if="!loaded" size="small" />
          <template v-else-if="data.health">
            <div class="ring" aria-label="环境在线率">
              <svg viewBox="0 0 120 120" aria-hidden="true">
                <circle cx="60" cy="60" r="48" class="track" />
                <circle
                  cx="60"
                  cy="60"
                  r="48"
                  class="val"
                  pathLength="100"
                  :stroke-dasharray="healthRing.dash"
                  stroke-dashoffset="0"
                  :style="{ '--tone': 'var(--g)' }"
                />
              </svg>
              <div class="ring-center"><div><b>{{ healthRing.rateText }}</b><span>在线率</span></div></div>
            </div>
            <ul class="legend">
              <li v-for="item in healthStats" :key="item.label" :style="{ '--tone': item.tone }">
                <i></i>{{ item.label }} <b>{{ item.count }}</b><small>{{ formatPercent(healthRing.total ? (Number(item.count) / healthRing.total) * 100 : 0) }}</small>
              </li>
            </ul>
          </template>
          <div v-else class="ds-empty">数据暂不可用</div>
        </div>
      </section>

      <section class="panel" aria-labelledby="dashboard-monitor-title">
        <header class="sec-head" :style="{ '--tone': 'var(--pl)' }">
          <span class="sec-ico"><Gauge :size="14" :stroke-width="1.8" aria-hidden="true" /></span>
          <h2 id="dashboard-monitor-title" class="sec-title">监控覆盖</h2>
          <RouterLink class="sec-link" :to="{ name: 'monitor' }">查看监控</RouterLink>
        </header>
        <div id="dashboard-issue-summary">
          <NSpin v-if="!loaded" size="small" />
          <template v-else-if="data.monitor">
            <div class="ring-wrap">
              <div class="ring" aria-label="监控启用率">
                <svg viewBox="0 0 120 120" aria-hidden="true">
                  <circle cx="60" cy="60" r="48" class="track" />
                  <circle
                    cx="60"
                    cy="60"
                    r="48"
                    class="val"
                    pathLength="100"
                    :stroke-dasharray="monitorRing.dash"
                    stroke-dashoffset="0"
                    :style="{ '--tone': 'var(--pl)' }"
                  />
                </svg>
                <div class="ring-center"><div><b>{{ monitorRing.rateText }}</b><span>已启用</span></div></div>
              </div>
              <ul class="legend">
                <li :style="{ '--tone': 'var(--pl)' }">
                  <i></i>已启用 <b>{{ monitorRing.monitored }}/{{ monitorRing.total }}</b><small>{{ monitorRing.rateText }}</small>
                </li>
                <li :style="{ '--tone': 'var(--r)' }">
                  <i></i>近 24 小时采集失败 <b>{{ monitorErrors.length }}</b><small>{{ formatPercent(monitorRing.total ? (monitorErrors.length / monitorRing.total) * 100 : 0) }}</small>
                </li>
                <li :style="{ '--tone': 'var(--t3)' }">
                  <i></i>未启用 <b>{{ monitorRing.disabled }}</b><small>{{ formatPercent(monitorRing.total ? (monitorRing.disabled / monitorRing.total) * 100 : 0) }}</small>
                </li>
              </ul>
            </div>
            <ul v-if="monitorErrors.length" class="collect-ips">
              <li v-for="ip in monitorErrors.slice(0, 10)" :key="ip">
                采集失败
                <RouterLink class="dashboard-env-link" :to="{ name: 'environments', query: { envIp: ip } }">{{ ip }}</RouterLink>
              </li>
            </ul>
          </template>
          <div v-else class="ds-empty">数据暂不可用</div>
        </div>
      </section>
    </div>
  </article>
</template>

<style scoped>
.dashboard-page {
  --ds-radius: 10px;
  --ds-radius-sm: 9px;
  --ds-radius-xs: 8px;
  --ds-radius-pill: 999px;
  --ds-radius-round: 50%;
  --ds-radius-2: 2px;
  --ds-shadow: 0 12px 30px color-mix(in srgb, var(--bg) 38%, transparent);
  --ds-shadow-hover: 0 16px 36px color-mix(in srgb, var(--bg) 48%, transparent);
  --ds-fs-10: 10px;
  --ds-fs-105: 10.5px;
  --ds-fs-11: 11px;
  --ds-fs-115: 11.5px;
  --ds-fs-12: 12px;
  --ds-fs-125: 12.5px;
  --ds-fs-14: 14px;
  --ds-fs-16: 16px;
  --ds-fs-20: 20px;
  --ds-fs-21: 21px;
  --ds-fs-22: 22px;
  --ds-fs-28: 28px;
  --ds-fs-30: 30px;
  --ds-fw-400: 400;
  --ds-fw-500: 500;
  --ds-fw-600: 600;
  --ds-fw-650: 650;
}
:global(html[data-theme="light"]) .dashboard-page {
  --ds-shadow: 0 12px 26px color-mix(in srgb, var(--t1) 10%, transparent);
  --ds-shadow-hover: 0 16px 30px color-mix(in srgb, var(--t1) 16%, transparent);
}

/* 页头操作按钮组（替代旧 .btn-group 类名，避免 ui-kit 手绘控件规则） */
.dashboard-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}
.dashboard-actions .alert-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  margin-left: 4px;
  padding: 0 5px;
  border-radius: var(--ds-radius-pill);
  background: color-mix(in srgb, var(--r) 16%, transparent);
  color: var(--r);
  font-family: var(--mono);
  font-size: var(--ds-fs-10);
  line-height: 1;
}

/* 状态提示：紧凑 pill（覆盖旧 #dashboard-status 样式） */
#dashboard-root .dashboard-status-row {
  margin: 0 0 14px;
}
#dashboard-root #dashboard-status {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 4px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--ds-radius-pill);
  background: color-mix(in srgb, var(--surface-solid) 75%, transparent);
  color: var(--t2);
  font-size: var(--ds-fs-12);
}
#dashboard-root #dashboard-status::before {
  content: "";
  flex: 0 0 6px;
  width: 6px;
  height: 6px;
  border-radius: var(--ds-radius-round);
  background: var(--g);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--g) 22%, transparent);
}
#dashboard-root #dashboard-status[data-status="warning"]::before {
  background: var(--y);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--y) 22%, transparent);
}
#dashboard-root #dashboard-status[data-status="success"]::before {
  background: var(--g);
}

/* 核心指标 */
#dashboard-root #dashboard-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 14px;
  margin: 0 0 14px;
  border: 0;
  border-radius: 0;
  background: transparent;
  overflow: visible;
}
#dashboard-root #dashboard-kpi-grid .metric-link.kpi-card {
  position: relative;
  overflow: hidden;
  display: block;
  padding: 16px 18px 14px;
  border: 1px solid var(--bd);
  border-radius: var(--ds-radius);
  box-shadow: var(--ds-shadow);
  color: inherit;
  text-decoration: none;
  text-align: left;
  background: linear-gradient(160deg, color-mix(in srgb, var(--tone) 9%, var(--surface-2)), var(--surface-solid) 46%, var(--surface-solid));
  transition: transform .25s ease, border-color .25s ease, box-shadow .25s ease;
}
#dashboard-root #dashboard-kpi-grid .metric-link.kpi-card::after {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: linear-gradient(120deg, transparent 30%, color-mix(in srgb, var(--tone) 16%, transparent) 50%, transparent 70%);
  transform: translateX(-120%);
  transition: transform .8s ease;
}
#dashboard-root #dashboard-kpi-grid .metric-link.kpi-card:hover {
  transform: translateY(-3px);
  border-color: color-mix(in srgb, var(--tone) 55%, var(--bd));
  box-shadow: var(--ds-shadow-hover);
  background: linear-gradient(160deg, color-mix(in srgb, var(--tone) 9%, var(--surface-2)), var(--surface-solid) 46%, var(--surface-solid));
}
#dashboard-root #dashboard-kpi-grid .metric-link.kpi-card:hover::after {
  transform: translateX(120%);
}
#dashboard-root #dashboard-kpi-grid .metric-link.kpi-card:focus-visible {
  outline-offset: -2px;
}
.kpi-head {
  display: flex;
  align-items: center;
  gap: 9px;
  font-size: var(--ds-fs-12);
  color: var(--t2);
}
.kpi-ico {
  width: 28px;
  height: 28px;
  border-radius: var(--ds-radius-sm);
  display: grid;
  place-items: center;
  flex: none;
  color: var(--tone);
  background: color-mix(in srgb, var(--tone) 14%, transparent);
  border: 1px solid color-mix(in srgb, var(--tone) 26%, transparent);
}
.kpi-ico svg {
  width: 15px;
  height: 15px;
}
.kpi-tag {
  margin-left: auto;
  font-size: var(--ds-fs-10);
  color: var(--t3);
  border: 1px solid var(--bd);
  border-radius: var(--ds-radius-pill);
  padding: 2px 8px;
}
.kpi-value {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin: 14px 0 8px;
  font-size: var(--ds-fs-14);
  font-weight: var(--ds-fw-400);
}
.kpi-value b {
  font-family: var(--mono);
  font-size: var(--ds-fs-30);
  font-weight: var(--ds-fw-600);
  letter-spacing: -.02em;
  line-height: 1;
  color: var(--t1);
}
.kpi-value span {
  font-size: var(--ds-fs-11);
  color: var(--t3);
}
.kpi-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--ds-fs-11);
  color: var(--t2);
}
.kpi-foot .dot {
  display: inline-block;
  width: 5px;
  height: 5px;
  border-radius: var(--ds-radius-round);
  margin-right: 5px;
  vertical-align: 1px;
  background: var(--g);
}
.kpi-foot .dot.danger {
  background: var(--r);
}
.kpi-foot .dot.warn {
  background: var(--y);
}
.kpi-spark {
  position: absolute;
  right: 14px;
  bottom: 34px;
  width: 84px;
  height: 26px;
  color: var(--tone);
  opacity: .7;
}

/* 面板 */
.panel {
  position: relative;
  overflow: hidden;
  border-radius: var(--ds-radius);
  border: 1px solid var(--bd);
  box-shadow: var(--ds-shadow);
  background: linear-gradient(160deg, color-mix(in srgb, var(--surface-2) 92%, transparent), var(--surface-solid) 42%, var(--surface-solid));
}
.panel::before {
  content: "";
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--c) 45%, transparent), transparent);
  pointer-events: none;
}
.sec-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 15px 18px 0;
}
.sec-ico {
  width: 26px;
  height: 26px;
  border-radius: var(--ds-radius-xs);
  display: grid;
  place-items: center;
  color: var(--tone, var(--c));
  background: color-mix(in srgb, var(--tone, var(--c)) 13%, transparent);
  border: 1px solid color-mix(in srgb, var(--tone, var(--c)) 24%, transparent);
}
.sec-ico svg {
  width: 14px;
  height: 14px;
}
.sec-title {
  margin: 0;
  font-size: var(--ds-fs-14);
  font-weight: var(--ds-fw-600);
  letter-spacing: .01em;
  color: var(--t1);
}
.sec-meta {
  margin-left: auto;
  font-size: var(--ds-fs-11);
  color: var(--t3);
  white-space: nowrap;
}
.sec-link {
  margin-left: auto;
  font-size: var(--ds-fs-115);
  color: var(--c);
  text-decoration: none;
  border-bottom: 1px solid transparent;
  transition: border-color .2s, color .2s;
}
.sec-link:hover {
  border-color: currentColor;
}
.sec-link:focus-visible {
  outline: 2px solid var(--c);
  outline-offset: 3px;
  border-radius: var(--ds-radius-2);
}

/* 两栏 / 三栏 */
.row-anoms {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  gap: 14px;
  margin: 0 0 14px;
}
.row-3 {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  margin: 0 0 14px;
}

/* 近期异常（保留 dashboard-attention-list 锚点并覆盖旧样式） */
#dashboard-root .anom-list.dashboard-attention-list {
  list-style: none;
  margin: 0;
  padding: 4px 8px 8px;
  display: block;
  flex-direction: row;
  flex-wrap: wrap;
  gap: 0;
  /* 固定约 5 行高度，最多 20 条的其余内容在列表内下滑查看 */
  max-height: 300px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
#dashboard-root .anom-list.dashboard-attention-list > li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 11px;
  padding: 9px 10px;
  border-top: 0;
  border-radius: var(--ds-radius-sm);
  border-left: 2px solid transparent;
  background: transparent;
  --tone: var(--t2);
  transition: background .2s, border-color .2s;
}
#dashboard-root .anom-list.dashboard-attention-list > li:first-child {
  padding-top: 9px;
}
#dashboard-root .anom-list.dashboard-attention-list > li + li {
  border-top: 0;
  margin-top: 2px;
}
#dashboard-root .anom-list.dashboard-attention-list > li[data-level="critical"] {
  --tone: var(--r);
}
#dashboard-root .anom-list.dashboard-attention-list > li[data-level="warning"] {
  --tone: var(--y);
}
#dashboard-root .anom-list.dashboard-attention-list > li:hover {
  background: var(--row-border);
  border-left-color: var(--tone);
}
#dashboard-root .anom-list.dashboard-attention-list .anom-main strong {
  display: block;
  font-size: var(--ds-fs-125);
  font-weight: var(--ds-fw-500);
  color: var(--t1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.anom-tag {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: var(--ds-fs-10);
  padding: 3px 8px;
  border-radius: var(--ds-radius-pill);
  color: var(--tone);
  background: color-mix(in srgb, var(--tone) 13%, transparent);
  border: 1px solid color-mix(in srgb, var(--tone) 28%, transparent);
  white-space: nowrap;
}
.anom-tag::before {
  content: "";
  width: 5px;
  height: 5px;
  border-radius: var(--ds-radius-round);
  background: currentColor;
  box-shadow: 0 0 7px var(--tone, var(--y));
}
.anom-main {
  min-width: 0;
}
.anom-meta {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-top: 3px;
  font-size: var(--ds-fs-105);
  color: var(--t3);
}
.anom-meta a {
  color: var(--c);
  text-decoration: none;
}
.anom-meta a:hover {
  text-decoration: underline;
}
.anom-time {
  font-family: var(--mono);
  font-size: var(--ds-fs-105);
  color: var(--t3);
  white-space: nowrap;
}
.anom-state {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: var(--ds-radius-pill);
  font-size: var(--ds-fs-10);
  color: var(--tone);
  background: color-mix(in srgb, var(--tone) 12%, transparent);
  white-space: nowrap;
}
.anom-state[data-state="firing"] {
  --tone: var(--r);
}
.anom-state[data-state="pending"] {
  --tone: var(--y);
}
.anom-go {
  font-size: var(--ds-fs-105);
  color: var(--c);
  text-decoration: none;
  white-space: nowrap;
  border-bottom: 1px solid transparent;
  transition: border-color .2s;
}
.anom-go:hover {
  border-color: currentColor;
}
.anom-go:focus-visible {
  outline: 2px solid var(--c);
  outline-offset: 2px;
  border-radius: var(--ds-radius-2);
}

/* 运维任务 */
.count-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
  padding: 12px 18px 0;
}
.count-tile {
  padding: 10px 12px;
  border: 1px solid var(--row-border);
  border-radius: var(--ds-radius);
  background: color-mix(in srgb, var(--surface-2) 55%, transparent);
}
.count-tile span {
  display: block;
  font-size: var(--ds-fs-105);
  color: var(--t3);
}
.count-tile b {
  display: block;
  margin-top: 4px;
  font-family: var(--mono);
  font-size: var(--ds-fs-21);
  font-weight: var(--ds-fw-600);
  color: var(--tone, var(--t1));
}
.facts {
  list-style: none;
  margin: 12px 0 0;
  padding: 10px 18px 14px;
  border-top: 1px solid var(--row-border);
  display: grid;
  gap: 6px;
  font-size: var(--ds-fs-11);
  color: var(--t2);
}
.facts li {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.facts b {
  font-family: var(--mono);
  color: var(--t1);
  font-weight: var(--ds-fw-600);
}

/* 环形图 & 图例 */
.ring-wrap {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 12px 18px 14px;
}
.ring {
  position: relative;
  width: 112px;
  height: 112px;
  flex: none;
}
.ring svg {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}
.ring .track {
  fill: none;
  stroke: var(--row-border);
  stroke-width: 9;
}
.ring .val {
  fill: none;
  stroke: var(--tone, var(--c));
  stroke-width: 9;
  stroke-linecap: round;
  filter: drop-shadow(0 0 6px color-mix(in srgb, var(--tone, var(--c)) 45%, transparent));
  transition: stroke-dasharray .8s ease;
}
.ring-center,
.donut-center {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  text-align: center;
}
.ring-center b {
  font-family: var(--mono);
  font-size: var(--ds-fs-20);
  font-weight: var(--ds-fw-600);
  letter-spacing: -.02em;
  line-height: 1;
  color: var(--t1);
}
.donut-center b {
  font-family: var(--mono);
  font-size: var(--ds-fs-22);
  font-weight: var(--ds-fw-600);
  line-height: 1;
  color: var(--t1);
}
.ring-center span,
.donut-center span {
  display: block;
  margin-top: 3px;
  font-size: var(--ds-fs-10);
  color: var(--t3);
}
.legend {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 7px;
  flex: 1;
  min-width: 0;
}
.legend li {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: var(--ds-fs-11);
  color: var(--t2);
}
.legend i {
  width: 7px;
  height: 7px;
  border-radius: var(--ds-radius-2);
  background: var(--tone, var(--c));
  flex: none;
}
.legend b {
  margin-left: auto;
  font-family: var(--mono);
  font-weight: var(--ds-fw-600);
  color: var(--t1);
  font-size: var(--ds-fs-115);
}
.legend small {
  width: 36px;
  text-align: right;
  font-family: var(--mono);
  font-size: var(--ds-fs-10);
  color: var(--t3);
}
.collect-ips {
  list-style: none;
  margin: 0;
  padding: 0 18px 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  font-size: var(--ds-fs-11);
  color: var(--t3);
}
.collect-ips a {
  color: var(--c);
  text-decoration: none;
}
.collect-ips a:hover {
  text-decoration: underline;
}
.ds-empty {
  padding: 14px 18px;
  color: var(--t2);
  font-size: var(--ds-fs-12);
}

/* 全景观测 */
#dashboard-panorama {
  margin: 0 0 14px;
  container-type: inline-size;
}
.pano-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 236px;
  column-gap: 18px;
  padding: 2px 18px 0;
  align-items: start;
}
.pano-stage {
  min-width: 0;
}
.pano-stage svg.pano-svg {
  display: block;
  width: 100%;
  height: auto;
  max-width: 920px;
  margin: 2px auto 0;
}
.pano-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 15px;
  padding: 8px 2px 12px;
  font-size: var(--ds-fs-11);
  color: var(--t2);
}
.pano-legend span {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.pano-legend i {
  width: 6px;
  height: 6px;
  border-radius: var(--ds-radius-round);
  background: var(--g);
  flex: none;
}
.pano-legend i.ice {
  background: var(--c);
}
.pano-legend i.warn {
  background: var(--r);
}
.pano-legend em {
  color: var(--t3);
  font-style: normal;
}
/* 全景观测动态效果：暂停后冻结 CSS 动画（SMIL 粒子由 svg.pauseAnimations 冻结） */
.pano-motion-toggle {
  flex: none;
}
#dashboard-panorama.is-pano-paused .pano-svg .conn,
#dashboard-panorama.is-pano-paused .pano-svg .phub-ring,
#dashboard-panorama.is-pano-paused .pano-svg .phub-halo,
#dashboard-panorama.is-pano-paused .ps-bars i,
#dashboard-panorama.is-pano-paused .pano-timeline li.current .tl-dot {
  animation-play-state: paused;
}

/* 右侧流转统计 */
.pano-stats {
  border-left: 1px solid var(--row-border);
  padding: 8px 2px 10px 16px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.ps-head {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.ps-label {
  font-size: var(--ds-fs-11);
  color: var(--t3);
}
.ps-big {
  font-family: var(--mono);
  font-size: var(--ds-fs-28);
  font-weight: var(--ds-fw-600);
  letter-spacing: -.02em;
  line-height: 1.1;
  color: var(--t1);
}
.ps-big span {
  margin-left: 6px;
  font-family: var(--console-font);
  font-size: var(--ds-fs-11);
  font-weight: var(--ds-fw-400);
  color: var(--t3);
}
.ps-bars {
  display: flex;
  align-items: flex-end;
  gap: 4px;
  height: 36px;
}
.ps-bars i {
  flex: 1 1 0;
  height: var(--h, 50%);
  border-radius: var(--ds-radius-2) var(--ds-radius-2) 0 0;
  background: linear-gradient(180deg, color-mix(in srgb, var(--c) 70%, transparent), color-mix(in srgb, var(--c) 20%, transparent));
  animation: pano-bar 2.4s ease-in-out infinite alternate;
}
.ps-bars i:nth-child(even) {
  animation-delay: .9s;
}
.ps-rows {
  margin: 2px 0 0;
  display: grid;
  gap: 5px;
  font-size: var(--ds-fs-11);
}
.ps-rows div {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.ps-rows dt {
  color: var(--t3);
}
.ps-rows dd {
  margin: 0;
  font-family: var(--mono);
  font-weight: var(--ds-fw-600);
  color: var(--t1);
  font-variant-numeric: tabular-nums;
}
.ps-rows dd.is-danger {
  color: var(--r);
}

/* 编排链路 */
.pano-timeline {
  margin: 0 18px;
  padding: 10px 0 14px;
  border-top: 1px solid var(--row-border);
}
.pano-timeline ol {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  position: relative;
}
.pano-timeline ol::before {
  content: "";
  position: absolute;
  left: 7px;
  right: 12px;
  top: 6px;
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--row-border) 6%, var(--row-border) 94%, transparent);
}
.pano-timeline li {
  position: relative;
  padding: 21px 12px 0 0;
  min-width: 0;
}
.pano-timeline .tl-dot {
  position: absolute;
  left: 0;
  top: 0;
  width: 13px;
  height: 13px;
  border-radius: var(--ds-radius-round);
  border: 2px solid var(--t3);
  background: var(--surface-solid);
}
.pano-timeline li.done .tl-dot {
  border-color: var(--g);
  background: var(--g);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--g) 16%, transparent);
}
.pano-timeline li.current .tl-dot {
  border-color: var(--y);
  background: var(--y);
  box-shadow: 0 0 0 4px color-mix(in srgb, var(--y) 20%, transparent);
  animation: beat 1.6s ease-in-out infinite;
}
.pano-timeline .tl-index {
  display: block;
  font-family: var(--mono);
  font-size: var(--ds-fs-10);
  color: var(--t3);
}
.pano-timeline strong {
  display: block;
  margin-top: 2px;
  font-size: var(--ds-fs-12);
  font-weight: var(--ds-fw-600);
  color: var(--t1);
}
.pano-timeline li.current strong {
  color: var(--y);
}
.pano-timeline em {
  display: block;
  margin-top: 2px;
  font-style: normal;
  font-size: var(--ds-fs-105);
  line-height: 1.45;
  color: var(--t3);
  overflow-wrap: anywhere;
}

/* SVG 链路图 */
.pano-svg {
  --hx-ice: var(--c);
  --hx-teal: var(--g);
  --hx-amber: var(--y);
  --hx-danger: var(--r);
  font-family: var(--console-font);
}
.pano-svg .st-ice {
  stop-color: var(--hx-ice);
}
.pano-svg .st-teal {
  stop-color: var(--hx-teal);
}
.pano-svg .st-mask {
  stop-color: var(--t1);
}
.pano-svg .bg-grid line {
  stroke: color-mix(in srgb, var(--c) 8%, transparent);
  stroke-width: 1;
}
.pano-svg .bg-dot {
  fill: color-mix(in srgb, var(--c) 28%, transparent);
}
.pano-svg .bg-vignette {
  opacity: .9;
}
.pano-svg .tone-ice {
  --tone: var(--hx-ice);
}
.pano-svg .tone-teal {
  --tone: var(--hx-teal);
}
.pano-svg .tone-amber {
  --tone: var(--hx-amber);
}
.pano-svg .tone-danger {
  --tone: var(--hx-danger);
}
.pano-svg .conn {
  fill: none;
  stroke: var(--hx-teal);
  stroke-opacity: .34;
  stroke-width: 1.3;
  stroke-linecap: round;
  stroke-dasharray: 4 6;
  animation: pano-dash 1.5s linear infinite;
}
.pano-svg .arrow {
  fill: none;
  stroke: var(--hx-teal);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: .78;
}
.pano-svg .arrow-rev {
  stroke: var(--hx-ice);
  opacity: .62;
}
.pano-svg .pk {
  fill: var(--pk);
}
.pano-svg .pk-req {
  --pk: var(--hx-teal);
}
.pano-svg .pk-res {
  --pk: var(--hx-ice);
}
.pano-svg .pk-t3 {
  opacity: .5;
}
.pano-svg .pk-t2 {
  opacity: .68;
}
.pano-svg .pk-t1 {
  opacity: .85;
}
.pano-svg .pk-t0 {
  opacity: 1;
  filter: drop-shadow(0 0 4px var(--pk));
}
.pano-svg .pnode-card {
  fill: color-mix(in srgb, var(--tone) 7%, var(--surface-solid));
  stroke: color-mix(in srgb, var(--tone) 30%, transparent);
  stroke-width: 1;
  transition: stroke .2s ease, filter .2s ease;
}
.pano-svg .pnode:hover .pnode-card {
  stroke: var(--tone);
  filter: drop-shadow(0 0 8px color-mix(in srgb, var(--tone) 28%, transparent));
}
.pano-svg .pnode-badge {
  fill: color-mix(in srgb, var(--tone) 13%, transparent);
  stroke: color-mix(in srgb, var(--tone) 26%, transparent);
  stroke-width: 1;
}
.pano-svg .pnode-ico {
  fill: none;
  stroke: var(--tone);
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pano-svg .pnode-name {
  fill: var(--t1);
  font-size: var(--ds-fs-125);
  font-weight: var(--ds-fw-600);
}
.pano-svg .pnode-sub {
  fill: var(--t2);
  font-size: var(--ds-fs-105);
}
.pano-svg .pnode-num {
  fill: var(--tone);
  font-family: var(--mono);
  font-size: var(--ds-fs-16);
  font-weight: var(--ds-fw-600);
}
.pano-svg .pnode-dot {
  fill: var(--hx-teal);
  filter: drop-shadow(0 0 3px var(--hx-teal));
}
.pano-svg .pnode-dot.warn {
  fill: var(--hx-amber);
  filter: drop-shadow(0 0 3px var(--hx-amber));
}
.pano-svg .phub-halo {
  opacity: .9;
  animation: hx-breathe 4.5s ease-in-out infinite;
  transform-box: fill-box;
  transform-origin: center;
}
.pano-svg .phub-ring {
  fill: none;
  stroke: var(--hx-teal);
  stroke-opacity: .32;
  stroke-width: 1.1;
  stroke-dasharray: 3 6;
  animation: hx-ring 10s linear infinite;
}
.pano-svg .phub-ring.inner {
  stroke: var(--hx-ice);
  stroke-opacity: .28;
  animation: hx-ring 7s linear infinite reverse;
}
.pano-svg .phub-card {
  fill: color-mix(in srgb, var(--hx-teal) 10%, var(--surface-solid));
  stroke: color-mix(in srgb, var(--hx-teal) 48%, transparent);
  stroke-width: 1.2;
}
.pano-svg .phub-title {
  fill: var(--t1);
  font-size: var(--ds-fs-125);
  font-weight: var(--ds-fw-650);
  letter-spacing: .04em;
}
.pano-svg .phub-sub {
  fill: var(--t2);
  font-size: var(--ds-fs-10);
}
.pano-svg .phub-ico {
  fill: none;
  stroke: var(--hx-teal);
  stroke-width: 3.2;
  stroke-linecap: round;
  stroke-linejoin: round;
}
.pano-svg .phub-ico circle {
  fill: none;
  stroke: var(--hx-teal);
}
.pano-svg .phub-ico .hub-ico-core {
  fill: var(--hx-teal);
  stroke: none;
  filter: drop-shadow(0 0 4px var(--hx-teal));
}
.pano-svg .nl-name {
  fill: var(--t1);
  font-size: var(--ds-fs-125);
  font-weight: var(--ds-fw-600);
  letter-spacing: .03em;
}

/* 窄容器回退：文字摘要 */
#dashboard-panorama .pano-compact {
  display: none;
  padding: 8px 18px 12px;
  gap: 6px;
}
#dashboard-panorama .pano-compact .pc-row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  padding: 9px 12px;
  border: 1px solid var(--row-border);
  border-radius: var(--ds-radius-xs);
  background: color-mix(in srgb, var(--surface-2) 55%, transparent);
  --tone: var(--c);
}
#dashboard-panorama .pc-row[data-tone="teal"] {
  --tone: var(--g);
}
#dashboard-panorama .pc-row[data-tone="amber"] {
  --tone: var(--y);
}
#dashboard-panorama .pc-k {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--ds-fs-11);
  color: var(--t3);
}
#dashboard-panorama .pc-k::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: var(--ds-radius-round);
  background: var(--tone);
  box-shadow: 0 0 6px var(--tone);
}
#dashboard-panorama .pc-v {
  font-size: var(--ds-fs-12);
  color: var(--t1);
}
#dashboard-panorama .pc-v b {
  font-family: var(--mono);
  font-weight: var(--ds-fw-600);
}
#dashboard-panorama .pc-warn {
  color: var(--y);
}
#dashboard-panorama .pc-foot {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 16px;
  padding: 10px 12px 0;
  margin-top: 2px;
  border-top: 1px solid var(--row-border);
  font-size: var(--ds-fs-11);
  color: var(--t2);
}
#dashboard-panorama .pc-foot b {
  font-family: var(--mono);
  font-weight: var(--ds-fw-600);
  color: var(--t1);
  margin-left: 4px;
}

@keyframes beat {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: .45;
  }
}
@keyframes pano-dash {
  to {
    stroke-dashoffset: -24;
  }
}
@keyframes pano-bar {
  from {
    opacity: .5;
  }
  to {
    opacity: .95;
  }
}
@keyframes hx-ring {
  to {
    stroke-dashoffset: -40;
  }
}
@keyframes hx-breathe {
  0%,
  100% {
    opacity: .55;
    transform: scale(.98);
  }
  50% {
    opacity: 1;
    transform: scale(1.03);
  }
}

@container (max-width: 900px) {
  .pano-body {
    grid-template-columns: minmax(0, 1fr);
  }
  .pano-stats {
    border-left: 0;
    border-top: 1px solid var(--row-border);
    padding: 12px 2px 10px;
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr);
    column-gap: 22px;
    row-gap: 6px;
    align-items: center;
  }
  .ps-head {
    grid-column: 1 / -1;
    flex-direction: row;
    align-items: baseline;
    gap: 8px;
  }
  .ps-bars {
    height: 30px;
  }
  .ps-rows {
    margin: 0;
  }
}
@container (max-width: 760px) {
  .pano-timeline ol {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px 0;
  }
  .pano-timeline ol::before {
    display: none;
  }
}
@container (max-width: 620px) {
  .pano-body {
    display: none;
  }
  #dashboard-panorama .pano-compact {
    display: grid;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pano-svg .conn,
  .pano-svg .phub-ring,
  .pano-svg .phub-halo,
  .ps-bars i,
  .pano-timeline li.current .tl-dot,
  .kpi-card::after {
    animation: none !important;
  }
}
@media (max-width: 1120px) {
  .row-3 {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
}
@media (max-width: 900px) {
  #dashboard-root #dashboard-kpi-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .row-anoms {
    grid-template-columns: minmax(0, 1fr);
  }
}
@media (max-width: 640px) {
  #dashboard-root #dashboard-kpi-grid {
    grid-template-columns: minmax(0, 1fr);
  }
  .row-3 {
    grid-template-columns: minmax(0, 1fr);
  }
  .ring-wrap {
    flex-wrap: wrap;
  }
  .sec-head,
  .count-grid,
  .facts,
  .ring-wrap,
  .collect-ips {
    padding-inline: 12px;
  }
}
@media (max-width: 720px) {
  #dashboard-panorama .sec-head {
    flex-wrap: wrap;
    row-gap: 4px;
  }
  #dashboard-panorama .sec-meta {
    white-space: normal;
  }
}
</style>
