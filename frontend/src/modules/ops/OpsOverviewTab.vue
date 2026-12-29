<script setup lang="ts">
/**
 * 环境运维页「运维总览」标签。
 *
 * 数据来源：`getOpsOverviewStats(range)`；挂载（active 为真）、active 变真、切换 range 与 refresh() 时重新加载。
 * 防竞态：请求序号 + AbortController，过期响应与卸载后的响应不写回状态；卸载/切走时中止在途请求。
 * 交互：查看全部环境 → emit view-envs(kind)，事件详情 → emit view-detail(id)。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { VNode } from 'vue';
import { NButton, NDataTable } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { getOpsOverviewStats } from '../../api/ops';
import {
  buildCoverageCards,
  coverageRangeLabel,
  coverageRateColor,
  eventDotColor,
  isOverviewRangeKey,
  normalizeOverviewResponse,
  problemRateColor,
  rateColor,
} from './opsOverviewModel';
import type {
  CoverageCardKind,
  CoverageCardView,
  CoverageRowView,
  OpsOverviewRangeKey,
  OpsOverviewView,
} from './opsOverviewModel';

const props = defineProps<{ active: boolean }>();
const emit = defineEmits<{
  (e: 'view-envs', kind: string): void;
  (e: 'view-detail', id: number | string): void;
}>();

const range = ref<OpsOverviewRangeKey>('today');
const overview = shallowRef<OpsOverviewView | null>(null);
const loading = ref(false);
const errorText = ref('');

let alive = true;
let loadSeq = 0;
let controller: AbortController | null = null;

const coverageLabel = computed(() => coverageRangeLabel(range.value));
const currentRangeLabel = computed(
  () => overview.value?.ranges.find((item) => item.key === range.value)?.label ?? '',
);
const coverageCards = computed<CoverageCardView[]>(() => (
  overview.value ? buildCoverageCards(overview.value) : []
));

function renderProgressCell(rate: number, color: string): VNode {
  return h('div', { class: 'coverage-progress' }, [
    h('div', { class: 'coverage-progress-track' }, [
      h('div', {
        class: 'coverage-progress-fill',
        style: { width: `${rate}%`, background: color },
      }),
    ]),
    h('span', { class: 'coverage-progress-value', style: { color } }, `${rate}%`),
  ]);
}

const coverageColumns: DataTableColumns<CoverageRowView> = [
  {
    title: '使用人',
    key: 'maintainer',
    align: 'left',
    render: (row) => h('span', { class: 'coverage-maintainer' }, row.maintainer),
  },
  {
    title: '应巡',
    key: 'expected',
    align: 'right',
    render: (row) => h('span', { class: 'coverage-cell coverage-cell--muted' }, String(row.expected)),
  },
  {
    title: '已巡',
    key: 'inspected',
    align: 'right',
    render: (row) => h('span', { class: 'coverage-cell coverage-cell--inspected' }, String(row.inspected)),
  },
  {
    title: '有问题',
    key: 'problem',
    align: 'right',
    render: (row) => h(
      'span',
      { class: row.problem > 0 ? 'coverage-cell coverage-cell--danger' : 'coverage-cell coverage-cell--muted' },
      String(row.problem),
    ),
  },
  {
    title: '待确认',
    key: 'unconfirmed',
    align: 'right',
    render: (row) => h(
      'span',
      { class: row.unconfirmed > 0 ? 'coverage-cell coverage-cell--warn' : 'coverage-cell coverage-cell--muted' },
      String(row.unconfirmed),
    ),
  },
  {
    title: '完成率',
    key: 'rate',
    align: 'left',
    width: 180,
    render: (row) => renderProgressCell(row.rate, coverageRateColor(row.rate)),
  },
  {
    title: '问题率',
    key: 'problemRate',
    align: 'left',
    width: 180,
    render: (row) => renderProgressCell(row.problemRate, problemRateColor(row.problemRate)),
  },
];

function coverageRowKey(row: CoverageRowView): string {
  return row.maintainer;
}

function abortInFlight(): void {
  if (controller) {
    controller.abort();
    controller = null;
  }
}

function cancelInFlight(): void {
  loadSeq += 1;
  abortInFlight();
  loading.value = false;
}

async function load(nextRange: OpsOverviewRangeKey): Promise<void> {
  const seq = ++loadSeq;
  abortInFlight();
  const currentController = new AbortController();
  controller = currentController;
  loading.value = true;
  errorText.value = '';
  try {
    const response = await getOpsOverviewStats(nextRange, currentController.signal);
    if (!alive || seq !== loadSeq) return;
    overview.value = normalizeOverviewResponse(response);
  } catch (error: unknown) {
    if (!alive || seq !== loadSeq) return;
    if (error instanceof Error && error.name === 'AbortError') return;
    errorText.value = error instanceof Error ? error.message : String(error);
  } finally {
    if (alive && seq === loadSeq) {
      loading.value = false;
      if (controller === currentController) controller = null;
    }
  }
}

function selectRange(next: string): void {
  if (!isOverviewRangeKey(next)) return;
  range.value = next;
  void load(next);
}

function handleViewEnvs(kind: CoverageCardKind): void {
  emit('view-envs', kind);
}

function handleViewDetail(id: number | string): void {
  emit('view-detail', id);
}

function refresh(): Promise<void> {
  return load(range.value);
}

watch(
  () => props.active,
  (active) => {
    if (active) {
      void load(range.value);
    } else {
      cancelInFlight();
    }
  },
);

onMounted(() => {
  if (props.active) void load(range.value);
});

onBeforeUnmount(() => {
  alive = false;
  loadSeq += 1;
  abortInFlight();
});

defineExpose({ refresh });
</script>

<template>
  <div id="ops-overview-root" class="ops-overview-tab">
    <div v-if="loading" class="loading overview-state">加载中...</div>
    <div v-else-if="errorText" class="empty overview-state overview-state--error">加载失败: {{ errorText }}</div>
    <template v-else-if="overview">
      <div class="overview-triplet">
        <button
          v-for="item in overview.ranges"
          :key="item.key"
          type="button"
          class="overview-range-card"
          :class="{ active: item.key === range }"
          @click="selectRange(item.key)"
        >
          <div class="range-card-head">
            <span class="range-card-label">{{ item.label }}</span>
            <span v-if="item.key === range" class="range-card-current">当前视图</span>
          </div>
          <div class="range-card-body">
            <div>
              <div class="range-runs">{{ item.runs }}</div>
              <div class="range-runs-label">巡检次数</div>
            </div>
            <div class="range-metrics">
              <div class="range-metric-line">
                <span class="range-pass">✓ 通过</span>
                <span class="range-pass range-value-strong">{{ item.pass }}</span>
              </div>
              <div class="range-metric-line">
                <span class="range-fail">✕ 失败</span>
                <span class="range-fail range-value-strong">{{ item.fail }}</span>
              </div>
              <div class="range-rate-line">
                <span class="range-rate-label">通过率</span>
                <span class="range-rate-value" :style="{ color: rateColor(item.rate) }">{{ item.rate }}%</span>
              </div>
            </div>
          </div>
        </button>
      </div>

      <div class="overview-summary-bar">
        <span>环境数 <strong class="summary-num--cyan">{{ overview.summary.envCount }}</strong></span>
        <span class="summary-sep">|</span>
        <span>当前时段巡检 <strong class="summary-num--cyan">{{ overview.summary.runs }}</strong> 次</span>
        <span class="summary-sep">|</span>
        <span>通过 <strong class="summary-num--green">{{ overview.summary.pass }}</strong></span>
        <span class="summary-sep">|</span>
        <span>失败 <strong class="summary-num--red">{{ overview.summary.fail }}</strong></span>
        <span class="summary-sep">|</span>
        <span>AI 运维 <strong class="summary-num--cyan">{{ overview.summary.aiRuns }}</strong> 次</span>
      </div>

      <div class="overview-panel overview-coverage-panel">
        <div class="panel-head">
          <div class="panel-title">巡检完成度（按使用人）</div>
          <div class="panel-sub">应巡 {{ overview.summary.expectedEnvs }} · 已巡 {{ overview.summary.inspectedEnvs }} · 有问题 {{ overview.summary.problemCount }} · 待确认 {{ overview.summary.unconfirmedCount }}（{{ coverageLabel }}）</div>
        </div>
        <div v-if="overview.maintainerCoverage.length === 0" class="overview-empty">暂无使用人数据</div>
        <div v-else class="overview-coverage-table">
          <NDataTable
            :columns="coverageColumns"
            :data="overview.maintainerCoverage"
            :row-key="coverageRowKey"
            :bordered="false"
            size="small"
          />
        </div>
      </div>

      <div class="overview-triplet">
        <div
          v-for="card in coverageCards"
          :key="card.kind"
          class="overview-coverage-card"
          :style="{ borderLeftColor: card.color }"
        >
          <div class="coverage-card-head">
            <div class="coverage-card-title">{{ card.title }}</div>
            <div class="coverage-card-count" :style="{ color: card.color }">{{ card.count }}</div>
          </div>
          <div v-if="card.top.length === 0" class="coverage-card-empty">{{ card.emptyText }}</div>
          <template v-else>
            <div class="coverage-card-list">
              <div v-for="env in card.top" :key="env.env_ip" class="coverage-env-row">
                <span class="coverage-env-ip" :title="env.env_ip">{{ env.env_ip }}</span>
                <span class="coverage-env-maintainer">{{ env.maintainer }}</span>
              </div>
            </div>
            <button
              v-if="card.hasMore"
              type="button"
              class="coverage-more"
              @click="handleViewEnvs(card.kind)"
            >
              查看全部 {{ card.total }} 个 →
            </button>
          </template>
        </div>
      </div>

      <div class="overview-panels">
        <div class="overview-panel">
          <div class="panel-head">
            <div class="panel-title">失败操作数 Top 8</div>
            <div class="panel-sub">按当前时段 {{ currentRangeLabel }} 聚合</div>
          </div>
          <div v-if="overview.failTops.length === 0" class="panel-empty">暂无失败数据</div>
          <div v-else>
            <div v-for="top in overview.failTops" :key="top.env_ip" class="fail-top-row">
              <span class="fail-top-ip" :title="top.env_ip">{{ top.env_ip }}</span>
              <div class="fail-top-track">
                <div class="fail-top-fill" :style="{ width: top.widthPct + '%' }"></div>
                <span class="fail-top-runs">{{ top.runs }} 次巡检</span>
              </div>
              <span class="fail-top-count">{{ top.fail_ulog_total }} 失败</span>
              <span class="fail-top-total">/{{ top.total_ulog_total }} 操作</span>
            </div>
          </div>
        </div>

        <div class="overview-panel">
          <div class="panel-head">
            <div class="panel-title">最近巡检事件</div>
          </div>
          <div v-if="overview.recentEvents.length === 0" class="panel-empty">暂无巡检记录</div>
          <div v-else>
            <div v-for="eventItem in overview.recentEvents" :key="eventItem.key" class="recent-event-row">
              <span class="event-dot" :style="{ background: eventDotColor(eventItem.statusTone) }"></span>
              <span class="event-time">{{ eventItem.timeText }}</span>
              <span class="event-ip">{{ eventItem.env_ip }}</span>
              <span class="event-type">{{ eventItem.test_type }}</span>
              <span class="event-status" :class="'event-status--' + eventItem.statusTone">{{ eventItem.statusLabel }}</span>
              <span class="event-summary">{{ eventItem.summaryText }}</span>
              <NButton size="tiny" secondary @click="handleViewDetail(eventItem.id)">详情 →</NButton>
            </div>
          </div>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.ops-overview-tab {
  --ov-fs-10: 10px;
  --ov-fs-11: 11px;
  --ov-fs-12: 12px;
  --ov-fs-13: 13px;
  --ov-fs-14: 14px;
  --ov-fs-24: 24px;
  --ov-fs-28: 28px;
  --ov-fw-500: 500;
  --ov-fw-600: 600;
  --ov-radius-3: 3px;
  --ov-radius-4: 4px;
  --ov-radius-6: 6px;
  --ov-radius-10: 10px;
  --ov-radius-full: 50%;
  --ov-active-bg: color-mix(in srgb, var(--c) 8%, transparent);
  --ov-th-bg: color-mix(in srgb, var(--t1) 3%, transparent);
  --ov-track-bg: color-mix(in srgb, var(--t1) 6%, transparent);
  --ov-fail-track-bg: color-mix(in srgb, var(--r) 6%, transparent);
  --ov-fail-fill: linear-gradient(90deg, color-mix(in srgb, var(--r) 70%, transparent), color-mix(in srgb, var(--r) 45%, transparent));
}

.overview-state {
  text-align: center;
  padding: 60px;
  color: var(--t2);
}

.overview-state--error {
  color: var(--r);
}

.overview-range-card {
  cursor: pointer;
  text-align: left;
  padding: 14px 16px;
  border-radius: var(--ov-radius-10);
  border: 1px solid var(--bd);
  background: var(--surface);
  transition: all .15s;
}

.overview-range-card.active {
  border-color: var(--c);
  background: var(--ov-active-bg);
}

.range-card-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 10px;
}

.range-card-label {
  font-size: var(--ov-fs-13);
  color: var(--t2);
  font-weight: var(--ov-fw-500);
}

.range-card-current {
  font-size: var(--ov-fs-10);
  color: var(--c);
  letter-spacing: .5px;
}

.range-card-body {
  display: flex;
  align-items: baseline;
  gap: 14px;
  font-variant-numeric: tabular-nums;
}

.range-runs {
  font-size: var(--ov-fs-28);
  font-weight: var(--ov-fw-600);
  color: var(--c);
  line-height: 1;
}

.range-runs-label {
  font-size: var(--ov-fs-11);
  color: var(--t2);
  margin-top: 4px;
}

.range-metrics {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.range-metric-line {
  display: flex;
  justify-content: space-between;
  font-size: var(--ov-fs-12);
}

.range-pass {
  color: var(--g);
}

.range-fail {
  color: var(--r);
}

.range-value-strong {
  font-weight: var(--ov-fw-500);
}

.range-rate-line {
  display: flex;
  justify-content: space-between;
  font-size: var(--ov-fs-12);
  padding-top: 4px;
  border-top: 1px solid var(--bd);
}

.range-rate-label {
  color: var(--t2);
}

.range-rate-value {
  font-weight: var(--ov-fw-600);
}

.overview-summary-bar {
  display: flex;
  gap: 16px;
  padding: 12px 16px;
  border: 1px solid var(--bd);
  border-radius: var(--ov-radius-10);
  background: var(--surface);
  font-size: var(--ov-fs-12);
  color: var(--t2);
  margin-bottom: 16px;
  flex-wrap: wrap;
}

.summary-sep {
  color: var(--bd);
}

.summary-num--cyan {
  color: var(--c);
}

.summary-num--green {
  color: var(--g);
}

.summary-num--red {
  color: var(--r);
}

.overview-panel {
  border: 1px solid var(--bd);
  border-radius: var(--ov-radius-10);
  background: var(--surface);
  padding: 14px 16px;
}

.overview-coverage-panel {
  margin-bottom: 16px;
}

.panel-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.panel-title {
  font-size: var(--ov-fs-14);
  font-weight: var(--ov-fw-600);
  color: var(--t1);
}

.panel-sub {
  font-size: var(--ov-fs-11);
  color: var(--t2);
}

.overview-empty {
  text-align: center;
  padding: 30px 0;
  color: var(--t2);
  font-size: var(--ov-fs-12);
}

.panel-empty {
  text-align: center;
  padding: 40px 0;
  color: var(--t2);
  font-size: var(--ov-fs-12);
}

.overview-coverage-table :deep(table) {
  font-size: var(--ov-fs-12);
}

.overview-coverage-table :deep(th) {
  color: var(--t2);
  font-weight: var(--ov-fw-500);
  background: var(--ov-th-bg);
}

.overview-coverage-table :deep(td) {
  padding: 8px 10px;
  border-top: 1px solid var(--bd);
}

.coverage-maintainer {
  color: var(--t1);
  font-weight: var(--ov-fw-500);
}

.coverage-cell {
  font-variant-numeric: tabular-nums;
}

.coverage-cell--muted {
  color: var(--t2);
}

.coverage-cell--inspected {
  color: var(--c);
  font-weight: var(--ov-fw-500);
}

.coverage-cell--danger {
  color: var(--r);
}

.coverage-cell--warn {
  color: var(--y);
}

.coverage-progress {
  display: flex;
  align-items: center;
  gap: 8px;
}

.coverage-progress-track {
  flex: 1;
  height: 6px;
  background: var(--ov-track-bg);
  border-radius: var(--ov-radius-3);
  overflow: hidden;
}

.coverage-progress-fill {
  height: 100%;
  border-radius: var(--ov-radius-3);
  transition: width .3s;
}

.coverage-progress-value {
  min-width: 38px;
  text-align: right;
  font-weight: var(--ov-fw-500);
  font-variant-numeric: tabular-nums;
}

.overview-coverage-card {
  border: 1px solid var(--bd);
  border-left: 3px solid var(--r);
  border-radius: var(--ov-radius-10);
  background: var(--surface);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  min-height: 160px;
}

.coverage-card-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 8px;
}

.coverage-card-title {
  font-size: var(--ov-fs-13);
  color: var(--t2);
  font-weight: var(--ov-fw-500);
}

.coverage-card-count {
  font-size: var(--ov-fs-24);
  font-weight: var(--ov-fw-600);
  font-variant-numeric: tabular-nums;
}

.coverage-card-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--t2);
  font-size: var(--ov-fs-12);
}

.coverage-card-list {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: var(--ov-fs-12);
}

.coverage-env-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
  border-bottom: 1px dashed var(--bd);
}

.coverage-env-ip {
  font-family: monospace;
  color: var(--t1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.coverage-env-maintainer {
  color: var(--t2);
  font-size: var(--ov-fs-11);
  flex-shrink: 0;
}

.coverage-more {
  margin-top: 8px;
  align-self: flex-start;
  background: none;
  border: none;
  color: var(--c);
  font-size: var(--ov-fs-11);
  cursor: pointer;
  padding: 0;
}

.overview-panels {
  display: grid;
  grid-template-columns: 1.4fr 1fr;
  gap: 16px;
  margin-bottom: 16px;
}

.fail-top-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 6px 0;
  font-size: var(--ov-fs-12);
}

.fail-top-ip {
  width: 130px;
  font-family: monospace;
  color: var(--t1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fail-top-track {
  flex: 1;
  height: 18px;
  background: var(--ov-fail-track-bg);
  border-radius: var(--ov-radius-4);
  overflow: hidden;
  position: relative;
}

.fail-top-fill {
  height: 100%;
  background: var(--ov-fail-fill);
  border-radius: var(--ov-radius-4);
  transition: width .3s;
}

.fail-top-runs {
  position: absolute;
  left: 8px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--t2);
  font-size: var(--ov-fs-11);
}

.fail-top-count {
  min-width: 80px;
  text-align: right;
  color: var(--r);
  font-weight: var(--ov-fw-600);
  font-variant-numeric: tabular-nums;
}

.fail-top-total {
  min-width: 80px;
  text-align: right;
  color: var(--t2);
  font-variant-numeric: tabular-nums;
}

.recent-event-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 0;
  font-size: var(--ov-fs-12);
  border-bottom: 1px dashed var(--bd);
}

.event-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--ov-radius-full);
  flex-shrink: 0;
}

.event-time {
  min-width: 140px;
  color: var(--t2);
  font-variant-numeric: tabular-nums;
}

.event-ip {
  min-width: 130px;
  font-family: monospace;
  color: var(--t1);
}

.event-type {
  min-width: 70px;
  color: var(--t2);
}

.event-status {
  min-width: 60px;
  padding: 2px 8px;
  border-radius: var(--ov-radius-6);
  font-size: var(--ov-fs-10);
  text-align: center;
}

.event-status--fail {
  color: var(--r);
  background: color-mix(in srgb, var(--r) 15%, transparent);
}

.event-status--running {
  color: var(--c);
  background: color-mix(in srgb, var(--c) 15%, transparent);
}

.event-status--done {
  color: var(--g);
  background: color-mix(in srgb, var(--g) 15%, transparent);
}

.event-summary {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--t2);
}
</style>
