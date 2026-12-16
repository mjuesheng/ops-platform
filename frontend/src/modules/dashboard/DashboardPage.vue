<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { NAlert, NButton, NCard, NEmpty, NSpin, NStatistic, NTag } from 'naive-ui';
import { Activity, RefreshCw } from 'lucide-vue-next';

/**
 * 运维看板（原 Web_UI/pages/dashboard.js 的 Vue 迁移）。
 *
 * 行为与原实现一致：
 *  - 7 个统计接口并发加载（含超时 10s / 切换页面 abort / 过期请求丢弃）
 *  - 4 个指标卡的数值与文案、4 个面板的统计口径
 *  - 状态条、更新时间、异常列表、环境详情链接
 *  - 刷新按钮、查看告警跳转
 *
 * 生命周期通过 nav.js 派发的 dashboard-activate / dashboard-deactivate 事件驱动：
 * 页面容器常驻 DOM（#page-dashboard），进入看板刷新、离开看板取消请求。
 */

interface Metric {
  title: string;
  value: string | number;
  subtitle: string;
  click: string;
}

interface StatItem {
  label: string;
  count: string | number;
  tone: string;
}

const SOURCES = [
  ['monitor', '监控覆盖', '/api/dashboard/monitor-summary'],
  ['health', '环境状态', '/api/dashboard/health-summary'],
  ['ops', '运维配置', '/api/dashboard/ops-summary'],
  ['pipelineStats', '测试套', '/api/dashboard/summary'],
  ['testclaw', '巡检记录', '/api/testclaw/stats'],
  ['anomalies', '近期异常', '/api/dashboard/anomalies?limit=6'],
  ['envStats', '巡检结果', '/api/testclaw/env-stats'],
] as const;

const data = reactive<Record<string, any>>({});
const loaded = ref(false);
const loading = ref(false);
const statusText = ref('正在加载数据…');
const statusType = ref<'default' | 'warning' | 'success'>('default');
const updatedIso = ref('');
const updatedText = ref('—');
const anomaliesFresh = ref(false);

let controller: AbortController | undefined;
let requestSeq = 0;

function apiBase(): string {
  return (window as unknown as { API_BASE?: string }).API_BASE ?? '';
}

function count(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

function aiTotal(key: string): number {
  const inspections = data.testclaw;
  return count(inspections?.stability?.[key]) + count(inspections?.reliability?.[key]);
}

const metrics = computed<Metric[]>(() => {
  const suite = data.pipelineStats;
  const health = data.health;
  const ops = data.ops;
  const monitor = data.monitor;
  const total = count(suite?.total);
  const finished = count(suite?.completed);
  const environments = count(health?.total);
  const offline = Math.min(environments, count(health?.offlineAlerts));
  const errors = Array.isArray(monitor?.collectErrors) ? monitor.collectErrors.length : 0;
  return [
    {
      title: '测试套',
      value: total ? `${Math.round((finished / total) * 100)}%` : '—',
      subtitle: suite
        ? `完成率 · 已完成 ${finished} · 失败 ${count(suite.failed)}`
        : '数据暂不可用',
      click: 'test-suite',
    },
    {
      title: '运维巡检',
      value: ops ? count(ops.issueCount) : '—',
      subtitle: ops
        ? `关联问题 · 运维覆盖 ${count(ops.anyEnabled)}/${count(ops.total)}`
        : '数据暂不可用',
      click: 'ops',
    },
    {
      title: '环境管理',
      value: health ? `${environments - offline}/${environments}` : '—',
      subtitle: health ? `无离线告警 · 有告警 ${offline} 个` : '数据暂不可用',
      click: 'environments',
    },
    {
      title: '监控中心',
      value: monitor ? count(monitor.monitored) : '—',
      subtitle: monitor
        ? `已启用 / 共 ${count(monitor.total)} · 采集失败 ${errors}`
        : '数据暂不可用',
      click: 'monitor',
    },
  ];
});

const opsAvailable = computed(() => Boolean(data.ops || data.testclaw || data.envStats));
const opsStats = computed<StatItem[]>(() => {
  const inspections = data.testclaw;
  const envStats = data.envStats;
  const suspected = Array.isArray(envStats)
    ? envStats.filter((env: any) => Number(env?.suspected_bug) > 0).length
    : '—';
  return [
    { label: '巡检记录', count: inspections ? aiTotal('total') : '—', tone: 'neutral' },
    { label: '已完成', count: inspections ? aiTotal('completed') : '—', tone: 'neutral' },
    { label: '待确认', count: inspections ? aiTotal('unconfirmed') : '—', tone: 'warning' },
    { label: '疑似缺陷环境', count: suspected, tone: 'danger' },
  ];
});
const pendingCount = computed<number | null>(() => {
  const envStats = data.envStats;
  if (!Array.isArray(envStats)) return null;
  return envStats.filter((env: any) => Number(env?.pending) > 0).length;
});

const runnerStats = computed<StatItem[]>(() => {
  const suite = data.pipelineStats;
  return [
    { label: '已完成', count: count(suite?.completed), tone: 'success' },
    { label: '失败', count: count(suite?.failed), tone: 'danger' },
    { label: '执行中', count: count(suite?.running), tone: 'live' },
    { label: '待执行', count: count(suite?.pending), tone: 'neutral' },
    { label: '中断', count: count(suite?.interrupted), tone: 'warning' },
  ];
});
const runnerTotal = computed(() =>
  runnerStats.value.reduce((total, item) => total + Number(item.count), 0),
);

const healthStats = computed<StatItem[]>(() => {
  const health = data.health;
  const total = count(health?.total);
  const offline = Math.min(total, count(health?.offlineAlerts));
  return [
    { label: '无离线告警', count: total - offline, tone: 'neutral' },
    { label: '离线告警', count: offline, tone: 'danger' },
    { label: '存储告警', count: count(health?.storageAlerts), tone: 'warning' },
  ];
});

const monitorErrors = computed<string[]>(() =>
  Array.isArray(data.monitor?.collectErrors) ? data.monitor.collectErrors : [],
);
const monitorStats = computed<StatItem[]>(() => {
  const monitor = data.monitor;
  return [
    {
      label: '已启用',
      count: `${count(monitor?.monitored)}/${count(monitor?.total)}`,
      tone: 'neutral',
    },
    { label: '近 24 小时采集失败', count: monitorErrors.value.length, tone: 'danger' },
  ];
});

const anomalyMode = computed<'empty' | 'list' | 'unavailable'>(() => {
  const anomalies = data.anomalies;
  if (anomaliesFresh.value && !anomalies?.length) return 'empty';
  if (anomalies?.length) return 'list';
  return 'unavailable';
});

const anomalyItems = computed(() =>
  (Array.isArray(data.anomalies) ? data.anomalies : []).map((anomaly: any) => ({
    ...anomaly,
    timeInfo: timeInfo(anomaly.time),
  })),
);

function envLink(ip: unknown): string {
  return '#/environments?envIp=' + encodeURIComponent(String(ip));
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
  const timeout = window.setTimeout(() => current.abort(), 10000);

  const results = await Promise.allSettled(
    SOURCES.map(async ([key, , path]) => {
      const response = await fetch(apiBase() + path, { signal: current.signal });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const json = await response.json();
      if (!json || typeof json !== 'object' || json.error || json.success === false) {
        throw new Error('读取统计失败');
      }
      if (key === 'pipelineStats') return json.suite || {};
      if (key === 'anomalies') {
        if (!Array.isArray(json.data)) throw new Error('Invalid anomaly data');
        return json.data;
      }
      if (key === 'envStats') return Array.isArray(json.data) ? json.data : [];
      return json;
    }),
  );
  window.clearTimeout(timeout);
  if (seq !== requestSeq) return;

  controller = undefined;
  loading.value = false;
  loaded.value = true;

  const failed: string[] = [];
  results.forEach((result, index) => {
    const [key, label] = SOURCES[index];
    if (key === 'anomalies') anomaliesFresh.value = result.status === 'fulfilled';
    if (result.status === 'fulfilled') data[key] = result.value;
    else failed.push(label);
  });

  if (failed.length < SOURCES.length) {
    const now = new Date();
    updatedIso.value = now.toISOString();
    updatedText.value = now.toLocaleString('zh-CN', { hour12: false });
  }
  if (failed.length) {
    setStatus('刷新失败：' + failed.join('、'), 'warning');
  } else {
    const anomalies = data.anomalies || [];
    setStatus(
      anomalies.length
        ? `已列出近 24 小时最近 ${anomalies.length} 条异常`
        : '近 24 小时暂无异常记录',
      anomalies.length ? 'warning' : 'success',
    );
  }
}

function goAlerts() {
  const consoleRouter = (window as unknown as { ConsoleRouter?: { go?: (name: string, params?: object) => void } })
    .ConsoleRouter;
  if (consoleRouter?.go) consoleRouter.go('monitor', { tab: 'alerts' });
  else window.location.hash = '#/monitor?tab=alerts';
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
  <article class="dashboard-page">
    <div class="header">
      <div>
        <h1>运维看板</h1>
        <p class="sub">
          更新时间 <time id="dashboard-update-time" :datetime="updatedIso || undefined">{{ updatedText }}</time>
        </p>
      </div>
      <div class="btn-group dashboard-toolbar">
        <NButton size="small" :loading="loading" @click="refresh">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
        <NButton size="small" @click="goAlerts">
          <template #icon><Activity :size="14" aria-hidden="true" /></template>
          查看告警
        </NButton>
      </div>
    </div>

    <div class="dashboard-status-row">
      <NAlert id="dashboard-status" :type="statusType" :show-icon="false" role="status">{{ statusText }}</NAlert>
    </div>

    <section id="dashboard-kpi-grid" aria-label="核心指标" :aria-busy="loading ? 'true' : undefined">
      <a v-for="metric in metrics" :key="metric.title" class="metric-link" :href="'#/' + metric.click">
        <NCard size="small" hoverable>
          <NStatistic :label="metric.title">{{ metric.value }}</NStatistic>
          <div class="metric-note">{{ metric.subtitle }}</div>
        </NCard>
      </a>
    </section>

    <div class="dashboard-overview-row">
      <section class="dashboard-section" aria-labelledby="dashboard-ops-title">
        <header>
          <h2 id="dashboard-ops-title">运维任务</h2>
          <a href="#/ops">查看环境运维</a>
        </header>
        <div id="dashboard-ops-summary" class="dashboard-panel-content">
          <NSpin v-if="!loaded" size="small" />
          <template v-else-if="opsAvailable">
            <dl class="dashboard-counts">
              <div v-for="item in opsStats" :key="item.label">
                <dt>{{ item.label }}</dt>
                <dd :data-tone="item.tone">{{ item.count }}</dd>
              </div>
            </dl>
            <ul class="dashboard-panel-facts">
              <li v-if="data.ops">
                启用巡检 <strong>{{ count(data.ops.inspectEnabled) }}/{{ count(data.ops.total) }}</strong>
              </li>
              <li v-if="data.ops">
                日志采集 <strong>{{ count(data.ops.collectEnabled) }}/{{ count(data.ops.total) }}</strong>
              </li>
              <li v-if="pendingCount !== null">
                有待确认结果 <strong>{{ pendingCount }}</strong> 个环境
              </li>
            </ul>
          </template>
          <NEmpty v-else description="数据暂不可用" />
        </div>
      </section>

      <section class="dashboard-section" aria-labelledby="dashboard-anomalies-title">
        <header>
          <h2 id="dashboard-anomalies-title">近期异常</h2>
          <span class="dashboard-secondary-label">近 24 小时 · 最近 6 条</span>
        </header>
        <div id="dashboard-activity-list" class="dashboard-panel-content">
          <NSpin v-if="!loaded" size="small" />
          <NEmpty v-else-if="anomalyMode === 'empty'" description="暂无近期异常" />
          <ul v-else-if="anomalyMode === 'list'" class="dashboard-attention-list">
            <li v-for="(anomaly, index) in anomalyItems" :key="index">
              <NTag size="small" :type="anomaly.level === 'critical' ? 'error' : 'warning'">
                {{ anomaly.level === 'critical' ? '严重' : '警告' }}
              </NTag>
              <div>
                <strong>{{ anomaly.message || '异常记录' }}</strong>
                <div class="dashboard-attention-meta">
                  <a
                    v-if="anomaly.env_ip"
                    class="dashboard-env-link"
                    :href="envLink(anomaly.env_ip)"
                  >{{ anomaly.env_ip }}</a>
                  <time
                    v-if="anomaly.timeInfo"
                    :datetime="anomaly.timeInfo.iso"
                  >{{ anomaly.timeInfo.label }}</time>
                </div>
              </div>
            </li>
          </ul>
          <NEmpty v-else description="数据暂不可用" />
        </div>
      </section>
    </div>

    <div class="dashboard-detail-row">
      <section class="dashboard-section" aria-labelledby="dashboard-suite-title">
        <header>
          <h2 id="dashboard-suite-title">测试套执行</h2>
          <a href="#/test-suite">查看流水线</a>
        </header>
        <div id="dashboard-testclaw-summary" class="dashboard-panel-content">
          <NSpin v-if="!loaded" size="small" />
          <template v-else-if="data.pipelineStats">
            <div v-if="runnerTotal" class="dashboard-distribution" aria-hidden="true">
              <span
                v-for="item in runnerStats.filter((entry) => Number(entry.count) > 0)"
                :key="item.label"
                :data-tone="item.tone"
                :style="{ flexGrow: item.count }"
              ></span>
            </div>
            <dl class="dashboard-counts">
              <div v-for="item in runnerStats" :key="item.label">
                <dt>{{ item.label }}</dt>
                <dd :data-tone="item.tone">{{ item.count }}</dd>
              </div>
            </dl>
          </template>
          <NEmpty v-else description="数据暂不可用" />
        </div>
      </section>

      <section class="dashboard-section" aria-labelledby="dashboard-environment-title">
        <header>
          <h2 id="dashboard-environment-title">环境状态</h2>
          <a href="#/environments">查看环境</a>
        </header>
        <div id="dashboard-monitor-summary" class="dashboard-panel-content">
          <NSpin v-if="!loaded" size="small" />
          <template v-else-if="data.health">
            <dl class="dashboard-counts">
              <div v-for="item in healthStats" :key="item.label">
                <dt>{{ item.label }}</dt>
                <dd :data-tone="item.tone">{{ item.count }}</dd>
              </div>
            </dl>
          </template>
          <NEmpty v-else description="数据暂不可用" />
        </div>
      </section>

      <section class="dashboard-section" aria-labelledby="dashboard-monitor-title">
        <header>
          <h2 id="dashboard-monitor-title">监控覆盖</h2>
          <a href="#/monitor">查看监控</a>
        </header>
        <div id="dashboard-issue-summary" class="dashboard-panel-content">
          <NSpin v-if="!loaded" size="small" />
          <template v-else-if="data.monitor">
            <dl class="dashboard-counts">
              <div v-for="item in monitorStats" :key="item.label">
                <dt>{{ item.label }}</dt>
                <dd :data-tone="item.tone">{{ item.count }}</dd>
              </div>
            </dl>
            <ul v-if="monitorErrors.length" class="dashboard-collect-list">
              <li v-for="ip in monitorErrors.slice(0, 10)" :key="ip">
                <a class="dashboard-env-link" :href="envLink(ip)">{{ ip }}</a>
              </li>
            </ul>
          </template>
          <NEmpty v-else description="数据暂不可用" />
        </div>
      </section>
    </div>
  </article>
</template>

<style scoped>
/* 仅布局：沿用 #dashboard-kpi-grid 的 4 列（窄屏 2 列）结构，补足迁移后锚点的分隔线 */
.metric-link {
  min-width: 0;
}
.metric-link + .metric-link {
  border-inline-start: 1px solid var(--bd);
}
@media (max-width: 820px) {
  .metric-link:nth-child(odd) {
    border-inline-start: 0;
  }
  .metric-link:nth-child(n + 3) {
    border-top: 1px solid var(--bd);
  }
}
</style>
