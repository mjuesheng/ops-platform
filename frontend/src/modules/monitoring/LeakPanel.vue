<script setup lang="ts">
/**
 * 泄露检测诊断面板（迁移自 Web_UI/pages/monitor.js 泄露检测部分）。
 * 负责：集群列表/详情、筛选与统计、手动检测、排除进程/已知标注/实例弹窗的打开与刷新联动。
 * 数据来自 frontend/src/api/monitor.ts 的泄露相关接口。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { NButton, NCheckbox, useMessage } from 'naive-ui';
import { getLeakList, getMonitorList, getNodeProcessCount, getResourceLeakCheck } from '../../api/monitor';
import type { LeakCluster, LeakIssuePayload, LeakProcess, MonitorNodesMap } from '../../api/monitor';
import LeakExcludeModal from './LeakExcludeModal.vue';
import LeakKnownModal from './LeakKnownModal.vue';
import LeakKnownEditModal from './LeakKnownEditModal.vue';
import LeakInstancesModal from './LeakInstancesModal.vue';

type LeakType = 'all' | 'memory' | 'handle';

interface LeakFilter {
  type: LeakType;
  threshold: number;
  onlyLeak: boolean;
  minAnnualRise: number;
  minTotalRise: number;
}

interface ClusterOption {
  label: string;
  value: number | string;
  disabled?: boolean;
}

interface KnownEditState {
  process: string;
  reason: string;
  tdId: string;
}

interface InstanceParts {
  clusterIp: string;
  nodeIp: string;
  mode: string;
  days: number;
  fromTs: string;
  toTs: string;
  product: string;
}

interface NodeView {
  ip: string;
  key: string;
  leakProcs: LeakProcess[];
  totalCount: string;
}

const message = useMessage();

const listData = shallowRef<LeakCluster[]>([]);
const listLoading = ref(true);
const listError = ref('');
const filter = reactive<LeakFilter>({
  type: 'all',
  threshold: 0.9,
  onlyLeak: true,
  minAnnualRise: 50,
  minTotalRise: 5,
});
const thresholdRaw = ref('0.9');
const minAnnualRaw = ref('50');
const minTotalRaw = ref('5');
const searchRaw = ref('');
const appliedSearch = ref('');
const selectedClusterIp = ref<string | null>(null);

const runningIps = reactive(new Set<string>());
let listRequest = 0;
const instanceCache = new Map<string, LeakProcess[]>();
const nodeProcessCount = reactive(new Map<string, number>());
const countRequested = new Set<string>();
let countRequestSeq = 0;
let countNodeKey = '';

const checkCluster = ref('');
const checkClusterOptions = shallowRef<ClusterOption[]>([{ label: '加载中...', value: '', disabled: true }]);
const checkDays = ref(7);
const checkDaysOptions: ClusterOption[] = [
  { label: '1天', value: 1 },
  { label: '3天', value: 3 },
  { label: '7天', value: 7 },
];
const runStatus = ref('');
const runStatusState = ref<'' | 'ok' | 'error'>('');

const confirmMessage = ref('');

const excludeShow = ref(false);
const knownShow = ref(false);

const knownEditShow = ref(false);
const knownEdit = reactive<KnownEditState>({ process: '', reason: '', tdId: '' });

const instancesShow = ref(false);
const instancesKey = ref('');
const instancesTitle = ref('');
const instancesRows = shallowRef<LeakProcess[]>([]);
const instancesInfo = reactive<InstanceParts>({
  clusterIp: '',
  nodeIp: '',
  mode: 'leak',
  days: 7,
  fromTs: '',
  toTs: '',
  product: 'hci',
});

let searchTimer: number | null = null;
let disposed = false;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function parseClamp(raw: string, fallback: number, min: number, max: number): number {
  const n = parseFloat(raw);
  if (Number.isNaN(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function nodeCount(c: LeakCluster): number {
  const allNodes = c.all_nodes || {};
  return Object.keys(allNodes).filter((k) => k.includes('.')).length;
}

function isClusterRunning(c: LeakCluster): boolean {
  return Boolean(c._running || c.running) || runningIps.has(c.cluster_ip);
}

function instanceKey(c: LeakCluster, nodeIp: string): string {
  return `${c.cluster_ip}::${nodeIp}::leak::${c.days || 7}::${c.from_ts || ''}::${c.to_ts || ''}::${c.product || 'hci'}`;
}

const filteredClusters = computed<LeakCluster[]>(() => {
  const q = appliedSearch.value.trim().toLowerCase();
  const filtered = listData.value.filter((c) => {
    if (filter.onlyLeak && !c.has_leak) return false;
    if (q) {
      const hay = `${c.cluster_ip} ${String(c.product || '')} ${String(c.version || '')}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  filtered.sort((a, b) => {
    if (!!a.has_leak !== !!b.has_leak) return a.has_leak ? -1 : 1;
    const diff = (b.leak_count || 0) - (a.leak_count || 0);
    if (diff !== 0) return diff;
    const aEnabled = a.monitor_enabled !== false ? 0 : 1;
    const bEnabled = b.monitor_enabled !== false ? 0 : 1;
    if (aEnabled !== bEnabled) return aEnabled - bEnabled;
    return String(a.cluster_ip).localeCompare(String(b.cluster_ip));
  });
  return filtered;
});

const stats = computed(() => {
  const data = listData.value;
  const totalClusters = data.length;
  const totalLeaks = data.filter((c) => c.has_leak).length;
  const totalLeakProcesses = data.reduce((sum, c) => sum + (c.leak_count || 0), 0);
  const totalProcesses = data.reduce((sum, c) => sum + (c.total_process_count || 0), 0);
  const enabledCount = data.filter((c) => c.monitor_enabled === true).length;
  const removedCount = data.filter((c) => c.env_exists === false).length;
  const disabledCount = data.filter((c) => c.env_exists !== false && c.monitor_enabled === false).length;
  const showEnvStatusHint = disabledCount > 0 || removedCount > 0;
  return {
    totalClusters,
    totalLeaks,
    totalLeakProcesses,
    totalProcesses,
    totalNormal: totalClusters - totalLeaks,
    enabledCount,
    removedCount,
    disabledCount,
    showEnvStatusHint,
  };
});

const showFilterHint = computed(() => Boolean(appliedSearch.value.trim()) || filter.onlyLeak);

const selectedCluster = computed<LeakCluster | null>(() => {
  if (!selectedClusterIp.value) return null;
  return listData.value.find((c) => c.cluster_ip === selectedClusterIp.value) || null;
});

const detailNodes = computed<NodeView[]>(() => {
  const c = selectedCluster.value;
  if (!c) return [];
  const allNodes = c.all_nodes || {};
  const nodes: NodeView[] = [];
  for (const nodeIp of Object.keys(allNodes)) {
    if (!nodeIp.includes('.')) continue;
    const procs = Array.isArray(allNodes[nodeIp]) ? allNodes[nodeIp] : [];
    const leakProcs = procs.filter((p) => p.is_leak);
    const count = nodeProcessCount.get(nodeIp);
    nodes.push({
      ip: nodeIp,
      key: instanceKey(c, nodeIp),
      leakProcs,
      totalCount: count === undefined ? '—' : String(count),
    });
  }
  return nodes;
});

const runAtText = computed(() => {
  const c = selectedCluster.value;
  if (!c || !c.run_at) return '—';
  const date = new Date(String(c.run_at).replace(' ', 'T'));
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('zh-CN', { hour12: false });
});

const emptyReason = computed(() => {
  if (filter.onlyLeak) return '当前过滤条件下无有泄露集群，可取消「仅看有泄露」查看全部';
  if (appliedSearch.value.trim()) return '无匹配集群';
  return '暂无数据';
});

watch(filteredClusters, (filtered) => {
  if (!filtered.some((c) => c.cluster_ip === selectedClusterIp.value)) {
    selectedClusterIp.value = filtered.length > 0 ? filtered[0].cluster_ip : null;
  }
});

watch(
  detailNodes,
  (nodes) => {
    const nodeKey = nodes.map((n) => n.ip).join(',');
    if (nodeKey !== countNodeKey) {
      countNodeKey = nodeKey;
      countRequestSeq += 1;
    }
    const seq = countRequestSeq;
    for (const node of nodes) {
      instanceCache.set(node.key, node.leakProcs);
    }
    const missing = nodes.map((n) => n.ip).filter((ip) => !countRequested.has(ip) && !nodeProcessCount.has(ip));
    if (missing.length === 0) return;
    for (const ip of missing) countRequested.add(ip);
    void Promise.allSettled(
      missing.map((ip) =>
        getNodeProcessCount(ip)
          .then((r) => {
            if (disposed || seq !== countRequestSeq) return;
            nodeProcessCount.set(ip, r.data?.process_count ?? 0);
          })
          .catch(() => {
            if (disposed || seq !== countRequestSeq) return;
            countRequested.delete(ip);
          }),
      ),
    );
  },
  { immediate: true },
);

function riskBarClass(c: LeakCluster, i: number): string {
  const n = Math.min(4, Math.max(0, c.leak_count || 0));
  const classes = ['', 'h1', 'h2', 'h3', 'h4'];
  return i <= n ? classes[n] ?? '' : 'dim';
}

function clusterClasses(c: LeakCluster): Record<string, boolean> {
  return {
    selected: selectedClusterIp.value === c.cluster_ip,
    'has-leak': !!c.has_leak,
    normal: !c.has_leak,
    running: isClusterRunning(c),
  };
}

function showLeakConfirm(msg: string): void {
  confirmMessage.value = msg;
}

function hideLeakConfirm(): void {
  confirmMessage.value = '';
}

function onLeakSearchInput(event: Event): void {
  searchRaw.value = (event.target as HTMLInputElement).value;
  if (searchTimer !== null) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    appliedSearch.value = searchRaw.value.trim();
    searchTimer = null;
  }, 150);
}

function onThresholdInput(): void {
  if (parseFloat(thresholdRaw.value) > 1) {
    thresholdRaw.value = '1';
  }
}

function onFilterNumberEnter(): void {
  void loadLeakList();
}

function selectLeakCluster(ip: string): void {
  selectedClusterIp.value = ip;
}

function applyFilterAndReload(): void {
  filter.threshold = parseClamp(thresholdRaw.value, 0.9, 0, 1);
  countRequestSeq += 1;
  nodeProcessCount.clear();
  countRequested.clear();
  void loadLeakList();
}

function setLeakType(type: LeakType): void {
  filter.type = type;
  applyFilterAndReload();
}

function showAllLeakClusters(): void {
  filter.threshold = parseClamp(thresholdRaw.value, 0.9, 0, 1);
  filter.onlyLeak = true;
  filter.type = 'all';
  countRequestSeq += 1;
  nodeProcessCount.clear();
  countRequested.clear();
  void loadLeakList();
}

async function fillLeakSelectFromMonitorList(request?: number): Promise<void> {
  try {
    const res = await getMonitorList();
    if (disposed || (request !== undefined && request !== listRequest)) return;
    const list = res.code === 0 ? res.data || [] : [];
    const ips: string[] = [];
    for (const env of list) {
      let nodes: Record<string, unknown> | undefined;
      if (typeof env.monitor_nodes === 'string') {
        try {
          const parsed: unknown = JSON.parse(env.monitor_nodes);
          if (parsed && typeof parsed === 'object') {
            nodes = (parsed as MonitorNodesMap).nodes as Record<string, unknown> | undefined;
          }
        } catch {
          nodes = undefined;
        }
      } else if (env.monitor_nodes && typeof env.monitor_nodes === 'object') {
        nodes = env.monitor_nodes.nodes as Record<string, unknown> | undefined;
      }
      if (nodes && Object.keys(nodes).length > 0 && env.cluster_ip && !ips.includes(env.cluster_ip)) {
        ips.push(env.cluster_ip);
      }
    }
    if (ips.length > 0) {
      checkClusterOptions.value = ips.map((ip) => ({ label: ip, value: ip }));
      checkCluster.value = ips[0] ?? '';
    } else {
      checkClusterOptions.value = [{ label: '暂无可检测环境', value: '', disabled: true }];
      checkCluster.value = '';
    }
  } catch (err) {
    if (disposed || (request !== undefined && request !== listRequest)) return;
    checkClusterOptions.value = [{ label: '暂无可检测环境', value: '', disabled: true }];
    checkCluster.value = '';
    message.warning(`获取可检测集群失败: ${errorMessage(err)}`);
  }
}

async function updateClusterSelect(data: LeakCluster[], request?: number): Promise<void> {
  if (data.length > 0) {
    const ips = data.map((c) => c.cluster_ip).filter(Boolean);
    const current = checkCluster.value;
    checkClusterOptions.value = ips.map((ip) => ({ label: ip, value: ip }));
    if (current && ips.includes(current)) {
      checkCluster.value = current;
    } else if (!current) {
      checkCluster.value = ips[0] ?? '';
    } else {
      checkCluster.value = '';
    }
    return;
  }
  await fillLeakSelectFromMonitorList(request);
}

async function loadLeakList(): Promise<void> {
  const request = ++listRequest;
  filter.threshold = parseClamp(thresholdRaw.value, 0.9, 0, 1);
  filter.minAnnualRise = parseClamp(minAnnualRaw.value, 50, 0, 1000);
  filter.minTotalRise = parseClamp(minTotalRaw.value, 5, 0, 100);
  listLoading.value = true;
  listError.value = '';
  try {
    const res = await getLeakList({
      clusterIp: '',
      type: filter.type,
      threshold: filter.threshold,
      annualRise: filter.minAnnualRise / 100,
      totalRise: filter.minTotalRise / 100,
    });
    if (disposed || request !== listRequest) return;
    if (res.code !== 0) {
      listError.value = `加载失败: ${res.msg || '接口暂不可用'}`;
      return;
    }
    const data: LeakCluster[] = Array.isArray(res.data) ? res.data : [];
    listData.value = data;
    await updateClusterSelect(data, request);
    if (disposed || request !== listRequest) return;
  } catch (err) {
    if (disposed || request !== listRequest) return;
    listError.value = `加载失败: ${errorMessage(err)}`;
  } finally {
    if (!disposed && request === listRequest) listLoading.value = false;
  }
}

function removePlaceholder(clusterIp: string): void {
  const phIdx = listData.value.findIndex((c) => c.cluster_ip === clusterIp && c._placeholder);
  if (phIdx >= 0) {
    listData.value = listData.value.filter((_, idx) => idx !== phIdx);
  }
}

function setClusterRunning(clusterIp: string, running: boolean): void {
  const found = listData.value.some((c) => c.cluster_ip === clusterIp);
  if (!found) return;
  listData.value = listData.value.map((c) => (c.cluster_ip === clusterIp ? { ...c, _running: running } : c));
}

async function runLeakCheck(): Promise<void> {
  const clusterIp = checkCluster.value;
  const days = checkDays.value;
  if (!clusterIp) {
    showLeakConfirm('请先选择一个集群');
    return;
  }
  const localRunning = runningIps.has(clusterIp);
  const backendRunning = listData.value.some((c) => c.cluster_ip === clusterIp && (c._running || c.running));
  if (localRunning || backendRunning) {
    showLeakConfirm(`${clusterIp} 正在检测中，请稍候（可检测其他集群）`);
    return;
  }
  runningIps.add(clusterIp);
  runStatus.value = '';
  runStatusState.value = '';

  const entry = listData.value.find((c) => c.cluster_ip === clusterIp);
  if (entry) {
    setClusterRunning(clusterIp, true);
  } else {
    listData.value = [
      { cluster_ip: clusterIp, days, _running: true, _placeholder: true, all_nodes: {}, nodes: [] },
      ...listData.value,
    ];
  }

  let completed = false;
  try {
    const res = await getResourceLeakCheck(clusterIp, days);
    if (res.code === 1 && (res.msg || '').includes('正在检测')) {
      showLeakConfirm(`${clusterIp} 正在检测中，请稍候（可检测其他集群）`);
      runningIps.delete(clusterIp);
      setClusterRunning(clusterIp, false);
      runStatus.value = '';
      return;
    }
    if (res.code !== 0) {
      runStatusState.value = 'error';
      runStatus.value = `⚠ ${clusterIp} 失败: ${res.msg ?? ''}`;
      return;
    }
    completed = true;
    runStatusState.value = 'ok';
    runStatus.value = `✓ ${clusterIp} 检测完成`;
    await loadLeakList();
  } catch (err) {
    runStatusState.value = 'error';
    runStatus.value = `⚠ ${clusterIp} 失败: ${errorMessage(err)}`;
  } finally {
    runningIps.delete(clusterIp);
    removePlaceholder(clusterIp);
    setClusterRunning(clusterIp, false);
    if (completed) {
      runStatus.value = '';
      runStatusState.value = '';
    }
  }
}

function openLeakInstancesModal(key: string): void {
  const list = instanceCache.get(key);
  if (!list) return;
  const parts = key.split('::');
  instancesKey.value = key;
  instancesRows.value = list;
  instancesInfo.clusterIp = parts[0] ?? '';
  instancesInfo.nodeIp = parts[1] ?? '';
  instancesInfo.mode = parts[2] || 'leak';
  instancesInfo.days = parseInt(parts[3] ?? '', 10) || 7;
  instancesInfo.fromTs = parts[4] ?? '';
  instancesInfo.toTs = parts[5] ?? '';
  instancesInfo.product = parts[6] || 'hci';
  instancesTitle.value = `${instancesInfo.nodeIp} · ${instancesInfo.mode === 'leak' ? '泄露实例' : '全部实例'} (${list.length})`;
  instancesShow.value = true;
}

function onInstanceIssue(payload: LeakIssuePayload): void {
  if (typeof window._openLeakIssueModal === 'function') {
    window._openLeakIssueModal(payload);
    return;
  }
  message.error('Issue 模块未加载');
}

function openKnownEditFromInstance(process: string, reason: string, tdId: string): void {
  knownEdit.process = process;
  knownEdit.reason = reason;
  knownEdit.tdId = tdId;
  knownEditShow.value = true;
}

async function onKnownSaved(saved: KnownEditState): Promise<void> {
  knownEditShow.value = false;
  await loadLeakList();
  for (const [key, list] of instanceCache.entries()) {
    instanceCache.set(
      key,
      list.map((p) =>
        p.process === saved.process
          ? { ...p, is_known: true, known_reason: saved.reason, known_td_id: saved.tdId }
          : p,
      ),
    );
  }
  if (instancesShow.value && instancesKey.value) {
    const updated = instanceCache.get(instancesKey.value);
    if (updated) instancesRows.value = updated;
  }
}

function onToolUpdated(): void {
  if (!disposed) void loadLeakList();
}

onMounted(() => {
  void loadLeakList();
});

onBeforeUnmount(() => {
  disposed = true;
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
    searchTimer = null;
  }
});
</script>

<template>
  <div class="leak-panel">
    <div
      v-show="confirmMessage"
      id="leak-confirm-overlay"
      class="leak-confirm-mask"
      role="dialog"
      aria-modal="true"
      aria-label="提示"
    >
      <div class="leak-confirm-box">
        <div class="leak-confirm-icon">⚠️</div>
        <div id="leak-confirm-msg" class="leak-confirm-msg">{{ confirmMessage }}</div>
        <NButton class="leak-confirm-btn" @click="hideLeakConfirm">确定</NButton>
      </div>
    </div>

    <div v-show="listData.length > 0" id="leak-stat-strip" class="leak-stat-strip">
      <span class="g">启用监控 <b>{{ stats.enabledCount }}</b></span>
      <template v-if="stats.enabledCount < stats.totalClusters">
        <span title="当前未启用监控的环境（含已停用 / 已删除）">历史 <b>{{ stats.totalClusters - stats.enabledCount }}</b></span>
        <span v-if="stats.showEnvStatusHint" class="filter-hint">
          （停用 {{ stats.disabledCount }} / 删除 {{ stats.removedCount }}）
        </span>
      </template>
      <span class="sep">|</span>
      <span>已检测 <b>{{ stats.totalClusters }}</b></span>
      <span class="r">有泄露 <b>{{ stats.totalLeaks }}</b></span>
      <span class="y">泄露进程 <b>{{ stats.totalLeakProcesses }}</b></span>
      <span class="b">检测进程 <b>{{ stats.totalProcesses }}</b></span>
      <span class="g">正常 <b>{{ stats.totalNormal }}</b></span>
      <span v-if="showFilterHint" class="filter-hint">筛选 {{ filteredClusters.length }}/{{ stats.totalClusters }}</span>
    </div>

    <div class="control-panel leak-control">
      <div class="leak-filter-row">
        <input
          id="leak-search"
          v-model="searchRaw"
          class="leak-search-inp"
          type="text"
          placeholder="🔍 搜索 IP / 产品 / 版本"
          @input="onLeakSearchInput"
        />
        <span class="leak-filter-label">类型:</span>
        <NButton
          id="leak-type-all"
          class="leak-type-btn"
          :class="{ active: filter.type === 'all' }"
          size="small"
          @click="setLeakType('all')"
        >全部</NButton>
        <NButton
          id="leak-type-memory"
          class="leak-type-btn"
          :class="{ active: filter.type === 'memory' }"
          size="small"
          @click="setLeakType('memory')"
        >内存</NButton>
        <NButton
          id="leak-type-handle"
          class="leak-type-btn"
          :class="{ active: filter.type === 'handle' }"
          size="small"
          @click="setLeakType('handle')"
        >句柄</NButton>
        <span class="leak-filter-label">相关系数 ≥</span>
        <input
          id="leak-threshold"
          v-model="thresholdRaw"
          class="leak-threshold-inp"
          type="number"
          min="0"
          max="1"
          step="0.01"
          @input="onThresholdInput"
          @keydown.enter="onFilterNumberEnter"
        />
        <span class="leak-filter-label">年涨幅 ≥</span>
        <input
          id="leak-min-annual"
          v-model="minAnnualRaw"
          class="leak-threshold-inp"
          type="number"
          min="0"
          max="1000"
          step="10"
          @keydown.enter="onFilterNumberEnter"
        />
        <span class="leak-unit">%</span>
        <span class="leak-filter-label">全程涨幅 ≥</span>
        <input
          id="leak-min-total"
          v-model="minTotalRaw"
          class="leak-threshold-inp"
          type="number"
          min="0"
          max="100"
          step="1"
          @keydown.enter="onFilterNumberEnter"
        />
        <span class="leak-unit">%</span>
        <NButton class="leak-filter-btn" size="small" @click="loadLeakList">筛选</NButton>
        <NCheckbox id="leak-only-toggle" v-model:checked="filter.onlyLeak" class="leak-toggle" :class="{ on: filter.onlyLeak }">仅看有泄露</NCheckbox>
        <NButton class="leak-all-btn" size="small" @click="showAllLeakClusters">一键列出所有泄露</NButton>
        <NButton id="leak-exclude-btn" class="leak-exclude-btn" size="small" @click="excludeShow = true">排除进程</NButton>
        <NButton id="leak-known-btn" class="leak-known-btn" size="small" @click="knownShow = true">已知标注</NButton>
      </div>
      <div class="leak-run-row">
        <span class="leak-filter-label">手动检测:</span>
        <select id="leak-cluster-select" v-model="checkCluster" class="leak-select leak-cluster-select">
          <option
            v-for="opt in checkClusterOptions"
            :key="String(opt.value)"
            :value="opt.value"
            :disabled="opt.disabled"
          >{{ opt.label }}</option>
        </select>
        <select id="leak-days-select" v-model="checkDays" class="leak-select leak-days-select">
          <option v-for="opt in checkDaysOptions" :key="String(opt.value)" :value="opt.value">{{ opt.label }}</option>
        </select>
        <NButton id="leak-run-btn" class="leak-run-btn" type="primary" size="small" @click="runLeakCheck">检测</NButton>
        <span id="leak-status" class="leak-status" :class="runStatusState">{{ runStatus }}</span>
      </div>
    </div>

    <div class="leak-layout">
      <div id="leak-list-section" class="leak-list-panel">
        <div v-if="listLoading" class="leak-loading">加载中...</div>
        <div v-else-if="listError" class="leak-list-error">{{ listError }}</div>
        <template v-else-if="listData.length === 0">
          <div class="leak-empty">
            <div class="leak-empty-icon">📊</div>
            <div>暂无检测记录</div>
            <div class="leak-empty-sub">点击「检测」发起资源泄露分析</div>
          </div>
        </template>
        <template v-else>
          <div v-if="filteredClusters.length > 0" class="leak-grid">
            <div
              v-for="c in filteredClusters"
              :key="c.cluster_ip"
              class="leak-item"
              :class="clusterClasses(c)"
              :data-ip="c.cluster_ip"
              @click="selectLeakCluster(c.cluster_ip)"
            >
              <div class="leak-item-row1">
                <span class="leak-risk-bars">
                  <span v-for="i in 4" :key="i" class="bar" :class="riskBarClass(c, i)"></span>
                </span>
                <span class="leak-item-ip">{{ c.cluster_ip }}</span>
                <span v-if="isClusterRunning(c)" class="leak-running-icon" title="正在检测">⟳</span>
                <span v-if="c.run_type === 1" class="leak-run-type" title="手动检测">M</span>
              </div>
              <div class="leak-item-row2">
                <span class="leak-item-meta">
                  <template v-if="c.has_leak">
                    <span class="num-leak">⚠ {{ c.leak_count || 0 }} 泄露</span>
                    <span class="num-nodes">· {{ nodeCount(c) }} 节点</span>
                  </template>
                  <template v-else>
                    <span class="num-ok">✓ 正常</span>
                    <span class="num-nodes">· {{ nodeCount(c) }} 节点</span>
                  </template>
                </span>
                <span
                  v-if="c.env_exists === false"
                  class="leak-env-tag removed"
                  title="该环境已从环境列表中移除"
                >删</span>
                <span
                  v-else-if="c.monitor_enabled === false"
                  class="leak-env-tag disabled"
                  title="该环境当前未启用监控"
                >停</span>
              </div>
            </div>
          </div>
          <div v-else class="leak-empty-reason">{{ emptyReason }}</div>
        </template>
      </div>

      <div id="leak-detail-section" class="leak-detail-panel">
        <div v-if="listData.length === 0" class="leak-detail-empty">点击左侧集群查看详情</div>
        <div v-else-if="!selectedClusterIp" class="leak-detail-empty">
          当前无有泄露集群<br />
          <span class="leak-detail-empty-sub">取消「仅看有泄露」可查看全部</span>
        </div>
        <div v-else-if="!selectedCluster" class="leak-detail-empty">未找到集群数据</div>
        <template v-else>
          <div class="leak-detail-head">
            <div class="leak-detail-ip">{{ selectedCluster.cluster_ip }}</div>
            <div class="leak-detail-tags">
              <span class="leak-detail-tag" :class="selectedCluster.has_leak ? 'r' : 'g'">
                {{ selectedCluster.has_leak ? `⚠ ${selectedCluster.leak_count || 0} 个泄露进程` : '✓ 无泄露' }}
              </span>
              <span class="leak-detail-tag b">{{ selectedCluster.run_type === 1 ? '手动' : '自动' }}</span>
              <span class="leak-detail-tag">{{ selectedCluster.days || 7 }}天</span>
              <span v-if="selectedCluster.time_range" class="leak-detail-tag">{{ selectedCluster.time_range }}</span>
              <span class="leak-detail-tag leak-detail-time">{{ runAtText }}</span>
            </div>
          </div>
          <div class="leak-detail-nodes-title">节点 ({{ detailNodes.length }})</div>
          <div v-if="detailNodes.length === 0" class="leak-detail-empty-inline">无节点数据</div>
          <div v-else class="leak-nodes">
            <div
              v-for="node in detailNodes"
              :key="node.ip"
              class="leak-node-card"
              :class="{ 'has-leak': node.leakProcs.length > 0 }"
              :data-leak-node="node.ip"
            >
              <div class="leak-node-head">
                <span class="leak-node-ip">{{ node.ip }}</span>
                <span class="leak-node-counts">
                  全部 <span class="leak-total-count" :data-total-count="node.totalCount">{{ node.totalCount }}</span>
                  <template v-if="node.leakProcs.length > 0">
                    · <span class="leak-num">泄露 {{ node.leakProcs.length }}</span>
                  </template>
                  <template v-else>
                    · <span class="leak-node-ok">无泄露</span>
                  </template>
                </span>
                <NButton
                  v-if="node.leakProcs.length > 0"
                  class="leak-leak-btn"
                  size="tiny"
                  @click="openLeakInstancesModal(node.key)"
                >查看泄露进程 ({{ node.leakProcs.length }})</NButton>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>

    <LeakExcludeModal v-model:show="excludeShow" @updated="onToolUpdated" />
    <LeakKnownModal v-model:show="knownShow" @updated="onToolUpdated" />
    <LeakKnownEditModal
      v-model:show="knownEditShow"
      :process="knownEdit.process"
      :reason="knownEdit.reason"
      :td-id="knownEdit.tdId"
      @saved="onKnownSaved"
    />
    <LeakInstancesModal
      v-model:show="instancesShow"
      :title="instancesTitle"
      :rows="instancesRows"
      :cluster-ip="instancesInfo.clusterIp"
      :node-ip="instancesInfo.nodeIp"
      :days="instancesInfo.days"
      :from-ts="instancesInfo.fromTs"
      :to-ts="instancesInfo.toTs"
      :product="instancesInfo.product"
      @annotate="openKnownEditFromInstance"
      @issue="onInstanceIssue"
    />
  </div>
</template>

<style scoped>
.leak-panel {
  --lk-radius-3: 3px;
  --lk-radius-4: 4px;
  --lk-radius-6: 6px;
  --lk-radius-7: 7px;
  --lk-radius-8: 8px;
  --lk-radius-10: 10px;
  --lk-radius-12: 12px;
  --lk-fs-10: 10px;
  --lk-fs-11: 11px;
  --lk-fs-12: 12px;
  --lk-fs-12-5: 12.5px;
  --lk-fs-13: 13px;
  --lk-fs-14: 14px;
  --lk-fs-16: 16px;
  --lk-fs-36: 36px;
  --lk-fw-400: 400;
  --lk-fw-500: 500;
  --lk-fw-600: 600;
  --lk-fw-700: 700;
}

.leak-confirm-mask {
  position: fixed;
  inset: 0;
  z-index: 9998;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--shadow);
}

.leak-confirm-box {
  max-width: 380px;
  width: 90%;
  padding: 28px 36px;
  text-align: center;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-12);
  box-shadow: 0 8px 32px var(--overlay);
}

.leak-confirm-icon {
  font-size: var(--lk-fs-36);
  margin-bottom: 14px;
}

.leak-confirm-msg {
  color: var(--t);
  font-size: var(--lk-fs-14);
  line-height: 1.7;
  margin-bottom: 24px;
}

.leak-stat-strip {
  display: flex;
  gap: 18px;
  align-items: center;
  flex-wrap: wrap;
  padding: 8px 14px;
  margin-bottom: 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-10);
  font-size: var(--lk-fs-12);
  color: var(--t2);
}

.leak-stat-strip b {
  color: var(--t);
  font-weight: var(--lk-fw-600);
  font-family: monospace;
  font-size: var(--lk-fs-13);
}

.leak-stat-strip .r b {
  color: var(--r);
}

.leak-stat-strip .g b {
  color: var(--g);
}

.leak-stat-strip .y b {
  color: var(--y);
}

.leak-stat-strip .b b {
  color: var(--b);
}

.leak-stat-strip .sep {
  color: var(--bd);
}

.leak-stat-strip .filter-hint {
  margin-left: auto;
  color: var(--t2);
  font-size: var(--lk-fs-11);
}

.leak-control {
  padding: 10px 16px;
  margin-bottom: 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-10);
}

.leak-filter-row {
  display: flex;
  gap: 10px;
  align-items: center;
  flex-wrap: wrap;
}

.leak-run-row {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--bd);
}

.leak-filter-label {
  font-size: var(--lk-fs-12);
  color: var(--t2);
  margin-left: 6px;
  margin-right: 4px;
}

.leak-unit {
  font-size: var(--lk-fs-11);
  color: var(--t2);
}

.leak-search-inp {
  background: var(--bg2);
  color: var(--t);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-6);
  padding: 6px 12px;
  font-size: var(--lk-fs-13);
  width: 200px;
}

.leak-threshold-inp {
  background: var(--bg2);
  color: var(--t);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-6);
  padding: 5px 10px;
  font-size: var(--lk-fs-13);
  width: 70px;
}

.leak-search-inp:focus,
.leak-threshold-inp:focus,
.leak-select:focus {
  outline: none;
  border-color: var(--c);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--c) 15%, transparent);
}

.leak-select {
  background: var(--surface-2);
  color: var(--t);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-6);
  padding: 5px 10px;
  font-size: var(--lk-fs-12);
}

.leak-cluster-select {
  min-width: 200px;
}

.leak-type-btn {
  --n-color: var(--bg2);
  --n-color-hover: var(--hover-bg);
  --n-color-pressed: var(--hover-bg);
  --n-border: 1px solid var(--bd);
  --n-border-hover: 1px solid var(--c);
  --n-border-pressed: 1px solid var(--c);
  --n-text-color: var(--t2);
  --n-text-color-hover: var(--t);
  --n-text-color-pressed: var(--t);
  --n-border-radius: var(--lk-radius-6);
  --n-font-size: var(--lk-fs-12);
  padding: 5px 14px;
}

.leak-type-btn.active {
  --n-color: color-mix(in srgb, var(--c) 15%, transparent);
  --n-border: 1px solid var(--c);
  --n-text-color: var(--c);
}

.leak-toggle {
  font-size: var(--lk-fs-12);
  color: var(--t2);
}

.leak-toggle.on {
  color: var(--r);
}

.leak-run-btn {
  font-size: var(--lk-fs-12);
  padding: 5px 14px;
}

.leak-status {
  color: var(--y);
  font-size: var(--lk-fs-12);
}

.leak-status.error {
  color: var(--r);
}

.leak-status.ok {
  color: var(--g);
}

.leak-layout {
  display: grid;
  grid-template-columns: minmax(0, 42fr) minmax(0, 58fr);
  gap: 12px;
  align-items: flex-start;
}

.leak-list-panel,
.leak-detail-panel {
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-10);
  padding: 10px;
  min-height: 480px;
}

.leak-detail-panel {
  position: sticky;
  top: 8px;
}

.leak-loading {
  padding: 40px;
  text-align: center;
  color: var(--t2);
  font-size: var(--lk-fs-13);
}

.leak-list-error {
  padding: 40px;
  text-align: center;
  color: var(--r);
  font-size: var(--lk-fs-13);
}

.leak-empty {
  padding: 60px 20px;
  text-align: center;
  color: var(--t2);
  font-size: var(--lk-fs-13);
}

.leak-empty-icon {
  font-size: var(--lk-fs-32);
  margin-bottom: 8px;
}

.leak-empty-sub {
  margin-top: 4px;
  font-size: var(--lk-fs-11);
  opacity: 0.7;
}

.leak-empty-reason {
  padding: 40px 16px;
  text-align: center;
  color: var(--t2);
  font-size: var(--lk-fs-12);
}

.leak-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
  gap: 6px;
}

.leak-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px;
  cursor: pointer;
  border-radius: var(--lk-radius-7);
  border: 1px solid var(--bd);
  background: var(--bg);
  transition: background 0.12s, border-color 0.12s, transform 0.08s;
  position: relative;
  min-height: 56px;
}

.leak-item:hover {
  background: var(--bg2);
  border-color: var(--c);
}

.leak-item.selected {
  background: color-mix(in srgb, var(--b) 10%, transparent);
  border-color: color-mix(in srgb, var(--b) 55%, transparent);
}

.leak-item.running {
  border-left: 3px solid var(--y);
  padding-left: 8px;
}

.leak-item.has-leak {
  border-color: color-mix(in srgb, var(--r) 40%, transparent);
  background: color-mix(in srgb, var(--r) 4%, transparent);
}

.leak-item.has-leak.selected {
  background: color-mix(in srgb, var(--r) 8%, transparent);
  border-color: var(--r);
}

.leak-item-row1 {
  display: flex;
  align-items: center;
  gap: 6px;
}

.leak-item-ip {
  font-family: monospace;
  font-size: var(--lk-fs-12-5);
  color: var(--t);
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--lk-fw-500);
}

.leak-item.normal .leak-item-ip {
  color: var(--t2);
  font-weight: var(--lk-fw-400);
}

.leak-item-row2 {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--lk-fs-11);
  color: var(--t2);
}

.leak-item-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.leak-item-meta .num-leak {
  color: var(--r);
  font-weight: var(--lk-fw-600);
}

.leak-item-meta .num-ok {
  color: var(--g);
}

.leak-item-meta .num-nodes {
  color: var(--t2);
}

.leak-env-tag {
  padding: 1px 6px;
  border-radius: var(--lk-radius-4);
  font-size: var(--lk-fs-10);
  font-weight: var(--lk-fw-500);
  line-height: 1.4;
  border: 1px solid;
}

.leak-env-tag.disabled {
  background: color-mix(in srgb, var(--y) 10%, transparent);
  color: var(--y);
  border-color: color-mix(in srgb, var(--y) 30%, transparent);
}

.leak-env-tag.removed {
  background: color-mix(in srgb, var(--t3, var(--t2)) 10%, transparent);
  color: var(--t2);
  border-color: color-mix(in srgb, var(--t3, var(--t2)) 30%, transparent);
}

.leak-risk-bars {
  display: inline-flex;
  gap: 2px;
  align-items: flex-end;
  height: 14px;
}

.leak-risk-bars .bar {
  width: 3px;
  background: var(--bd);
  border-radius: var(--lk-radius-3);
}

.leak-risk-bars .bar.h1 {
  height: 4px;
  background: var(--y);
}

.leak-risk-bars .bar.h2 {
  height: 7px;
  background: color-mix(in srgb, var(--o) 80%, var(--y));
}

.leak-risk-bars .bar.h3 {
  height: 10px;
  background: var(--r);
}

.leak-risk-bars .bar.h4 {
  height: 13px;
  background: var(--r);
  animation: leakPulse 1.2s ease-in-out infinite;
}

.leak-risk-bars .bar.dim {
  opacity: 0.25;
  background: var(--bd);
}

.leak-item.normal .leak-risk-bars .bar {
  background: var(--g);
  opacity: 0.35;
  height: 4px;
}

@keyframes leakPulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.45;
  }
}

.leak-running-icon {
  display: inline-block;
  color: var(--y);
  font-size: var(--lk-fs-11);
  animation: leakSpin 0.8s linear infinite;
}

@keyframes leakSpin {
  to {
    transform: rotate(360deg);
  }
}

.leak-run-type {
  color: var(--y);
  font-size: var(--lk-fs-10);
}

.leak-detail-empty {
  padding: 60px 20px;
  text-align: center;
  color: var(--t2);
  font-size: var(--lk-fs-13);
}

.leak-detail-empty-sub {
  font-size: var(--lk-fs-11);
  opacity: 0.7;
}

.leak-detail-empty-inline {
  padding: 20px;
  text-align: center;
  color: var(--t2);
  font-size: var(--lk-fs-12);
}

.leak-detail-head {
  padding: 4px 4px 12px;
  border-bottom: 1px solid var(--bd);
  margin-bottom: 12px;
}

.leak-detail-ip {
  font-family: monospace;
  font-size: var(--lk-fs-16);
  font-weight: var(--lk-fw-700);
  color: var(--t);
}

.leak-detail-tags {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  margin-top: 6px;
}

.leak-detail-tag {
  padding: 2px 8px;
  border-radius: var(--lk-radius-6);
  font-size: var(--lk-fs-11);
  background: var(--bg2);
  color: var(--t2);
}

.leak-detail-tag.r {
  background: color-mix(in srgb, var(--r) 12%, transparent);
  color: var(--r);
}

.leak-detail-tag.g {
  background: color-mix(in srgb, var(--g) 10%, transparent);
  color: var(--g);
}

.leak-detail-tag.b {
  background: color-mix(in srgb, var(--b) 12%, transparent);
  color: var(--b);
}

.leak-detail-tag.y {
  background: color-mix(in srgb, var(--y) 15%, transparent);
  color: var(--y);
}

.leak-detail-time {
  background: transparent;
  color: var(--t2);
  border: 1px dashed var(--bd);
}

.leak-detail-nodes-title {
  font-size: var(--lk-fs-11);
  color: var(--t2);
  margin-bottom: 6px;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.leak-nodes {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.leak-node-card {
  border: 1px solid var(--bd);
  border-radius: var(--lk-radius-8);
  padding: 10px 12px;
  background: var(--bg);
}

.leak-node-card.has-leak {
  border-color: color-mix(in srgb, var(--r) 35%, transparent);
  background: color-mix(in srgb, var(--r) 4%, transparent);
}

.leak-node-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.leak-node-ip {
  font-family: monospace;
  font-size: var(--lk-fs-12-5);
  color: var(--c);
}

.leak-node-counts {
  font-size: var(--lk-fs-11);
  color: var(--t2);
}

.leak-node-counts .leak-num {
  color: var(--r);
  font-weight: var(--lk-fw-600);
}

.leak-node-counts .leak-node-ok {
  color: var(--g);
}

.leak-leak-btn {
  --n-color: color-mix(in srgb, var(--r) 10%, transparent);
  --n-color-hover: color-mix(in srgb, var(--r) 18%, transparent);
  --n-color-pressed: color-mix(in srgb, var(--r) 22%, transparent);
  --n-border: 1px solid color-mix(in srgb, var(--r) 30%, transparent);
  --n-border-hover: 1px solid color-mix(in srgb, var(--r) 50%, transparent);
  --n-text-color: var(--r);
  --n-text-color-hover: var(--r);
  --n-text-color-pressed: var(--r);
  --n-font-size: var(--lk-fs-11);
  margin-left: auto;
}

@media (max-width: 900px) {
  .leak-layout {
    grid-template-columns: minmax(0, 1fr);
  }

  .leak-detail-panel {
    position: static;
  }
}
</style>
