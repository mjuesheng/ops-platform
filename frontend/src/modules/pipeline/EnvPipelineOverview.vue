<script setup lang="ts">
/**
 * 流水线运行总览（迁移自旧 Web_UI/pages/test-suite.js 的 renderEnvPipelineOverview /
 * renderEnvPipelineSummary / renderEnvPipelineTimeline 与详情展开逻辑）。
 *
 * 行为：
 *  - `<details id="pipeline-overview-details">` 初始折叠，展开时通过 GET /api/env-pipelines 加载；
 *  - 三段时段统计（今天/昨天/最近7天）带通过率，点击切换当前时段；
 *  - 环境概览卡点击（含环境 IP 文本）向父组件 emit `filter-env`，由父组件联动右侧流水线列表筛选；
 *  - 触发时间轴展示各环境在时段内的构建分布、繁忙度热力条与图例。
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { getEnvPipelines } from '../../api/pipeline';
import {
  ENV_PIPELINE_RANGES,
  ENV_RANGE_LABELS,
  ENV_SUMMARY_PREVIEW,
  buildEnvSummaryRows,
  buildEnvTimeline,
  computeEnvOverviewStats,
  envPassRateLevel,
  envPipelinesErrorText,
  extractEnvPipelineRows,
} from './pipelineEnvModel';
import type { EnvPipelineEnvRow, EnvPipelineTimeRange, EnvSummaryRow } from './pipelineEnvModel';

const emit = defineEmits<{ 'filter-env': [envIp: string] }>();

const detailsRef = ref<HTMLDetailsElement | null>(null);
const detailsOpen = ref(false);

const envRows = shallowRef<EnvPipelineEnvRow[]>([]);
const timeRange = ref<EnvPipelineTimeRange>('today');
const loading = ref(false);
const error = ref('');
const loaded = ref(false);
const summaryExpanded = ref(false);
const nowRef = shallowRef(new Date());

let pending: Promise<void> | null = null;
let requestSeq = 0;
let disposed = false;

const rangeLabel = computed(() => ENV_RANGE_LABELS[timeRange.value]);
const envCountText = computed(() => (loaded.value && !error.value ? `${envRows.value.length} 个环境` : ''));

const overviewStats = computed(() => computeEnvOverviewStats(envRows.value, nowRef.value));
const currentStats = computed(() => {
  return (
    overviewStats.value.find((stat) => stat.key === timeRange.value) ?? {
      key: timeRange.value,
      label: rangeLabel.value,
      runs: 0,
      pass: 0,
      fail: 0,
      rate: 0,
    }
  );
});

const summaryRows = computed(() => buildEnvSummaryRows(envRows.value, timeRange.value, nowRef.value));
const visibleSummary = computed(() =>
  summaryExpanded.value ? summaryRows.value : summaryRows.value.slice(0, ENV_SUMMARY_PREVIEW),
);
const hiddenSummaryCount = computed(() => Math.max(0, summaryRows.value.length - ENV_SUMMARY_PREVIEW));

const timeline = computed(() => buildEnvTimeline(envRows.value, timeRange.value, nowRef.value));

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function fetchRows(force: boolean): Promise<void> {
  if (!force && loaded.value) return;
  if (pending) return pending;
  const seq = ++requestSeq;
  loading.value = true;
  error.value = '';
  nowRef.value = new Date();
  const task = (async () => {
    try {
      const res = await getEnvPipelines();
      if (disposed || seq !== requestSeq) return;
      const failure = envPipelinesErrorText(res);
      if (failure) {
        error.value = `加载失败：${failure}`;
        envRows.value = [];
        loaded.value = false;
        return;
      }
      envRows.value = extractEnvPipelineRows(res);
      loaded.value = true;
    } catch (err) {
      if (disposed || seq !== requestSeq) return;
      error.value = `加载失败：${errorText(err)}`;
      envRows.value = [];
      loaded.value = false;
    } finally {
      if (!disposed && seq === requestSeq) loading.value = false;
    }
  })();
  const tracked = task.finally(() => {
    if (pending === tracked) pending = null;
  });
  pending = tracked;
  return tracked;
}

function load(force = false): Promise<void> {
  return fetchRows(force);
}

function open(): Promise<void> {
  detailsOpen.value = true;
  return load();
}

function isOpen(): boolean {
  return detailsOpen.value;
}

function onToggle(): void {
  if (disposed) return;
  const el = detailsRef.value;
  const nextOpen = el ? el.open : !detailsOpen.value;
  detailsOpen.value = nextOpen;
  if (nextOpen) void load();
}

function setTimeRange(next: EnvPipelineTimeRange): void {
  if (next === timeRange.value || !ENV_PIPELINE_RANGES.includes(next)) return;
  timeRange.value = next;
  summaryExpanded.value = false;
  nowRef.value = new Date();
}

function selectEnv(envIp: string): void {
  if (!envIp || envIp === '-') return;
  emit('filter-env', envIp);
}

function rateClass(rate: number): string {
  const level = envPassRateLevel(rate);
  return level === 'high' ? 'pm-rate-high' : level === 'mid' ? 'pm-rate-mid' : 'pm-rate-low';
}

function segmentPct(count: number, total: number): number {
  if (total <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((count / total) * 100)));
}

function summaryTitle(item: EnvSummaryRow): string {
  const { stats } = item;
  return [
    `${item.envIp} · ${rangeLabel.value}`,
    `关联流水线总数: ${stats.totalAssoc}`,
    `启用流水线: ${stats.total}`,
    `时段内已触发: ${item.totalRun} 次`,
    `✓ 通过: ${stats.pass}  ✕ 失败: ${stats.fail}  ⏵ 执行中: ${stats.run}  待执行: ${stats.pending}  未触发: ${stats.notStart}`,
    `通过率: ${item.totalRun > 0 ? `${item.passRate}%` : '—'}`,
  ].join('\n');
}

defineExpose({ load, open, isOpen });

onBeforeUnmount(() => {
  disposed = true;
  requestSeq += 1;
  pending = null;
});
</script>

<template>
  <details
    id="pipeline-overview-details"
    ref="detailsRef"
    class="pipeline-overview"
    :open="detailsOpen"
    @toggle="onToggle"
  >
    <summary class="pipeline-overview-summary">
      <span>运行总览</span>
      <span id="env-pipeline-count" class="pipeline-overview-count">{{ envCountText }}</span>
    </summary>

    <div id="test-suite-tab-env-pipeline" class="pipeline-overview-body">
      <div id="env-pipeline-overview" class="overview-stats">
        <div v-if="loading && envRows.length === 0" class="overview-state">加载中...</div>
        <div v-else-if="error" class="overview-state overview-state-error">{{ error }}</div>
        <template v-else>
          <div class="overview-triplet">
            <button
              v-for="stat in overviewStats"
              :key="stat.key"
              type="button"
              class="triplet-card"
              :class="{ 'triplet-card-active': timeRange === stat.key }"
              :aria-pressed="timeRange === stat.key ? 'true' : 'false'"
              @click="setTimeRange(stat.key)"
            >
              <div class="triplet-label">
                <span>{{ stat.label }}</span>
                <span v-if="timeRange === stat.key" class="triplet-current">当前视图</span>
              </div>
              <div class="triplet-run">
                <span class="triplet-run-num">{{ stat.runs }}</span>
                <span class="triplet-run-label">执行次数</span>
              </div>
              <div class="triplet-metrics">
                <div class="triplet-metric">
                  <span class="pm-tone-pass">✓ 通过</span>
                  <span>{{ stat.pass }}</span>
                </div>
                <div class="triplet-metric">
                  <span class="pm-tone-fail">✕ 失败</span>
                  <span>{{ stat.fail }}</span>
                </div>
                <div class="triplet-metric triplet-rate">
                  <span>通过率</span>
                  <span :class="rateClass(stat.rate)">{{ stat.rate }}%</span>
                </div>
              </div>
            </button>
          </div>
          <div class="overview-bar">
            <span class="overview-bar-item">
              环境数 <span class="overview-bar-num overview-bar-env">{{ envRows.length }}</span>
            </span>
            <span class="overview-bar-sep">|</span>
            <span class="overview-bar-item">
              当前时段执行 <span class="overview-bar-num">{{ currentStats.runs }}</span> 次
            </span>
            <span class="overview-bar-sep">|</span>
            <span class="overview-bar-item">
              通过 <span class="overview-bar-num pm-tone-pass">{{ currentStats.pass }}</span>
            </span>
            <span class="overview-bar-sep">|</span>
            <span class="overview-bar-item">
              失败 <span class="overview-bar-num pm-tone-fail">{{ currentStats.fail }}</span>
            </span>
            <span class="overview-bar-sep">|</span>
            <span class="overview-bar-item">
              通过率 <span class="overview-bar-num" :class="rateClass(currentStats.rate)">{{ currentStats.rate }}%</span>
            </span>
          </div>
        </template>
      </div>

      <div id="env-pipeline-summary" class="overview-summary">
        <div v-if="error" class="overview-state overview-state-error">{{ error }}</div>
        <div v-else-if="loading && envRows.length === 0" class="overview-state">加载中...</div>
        <div v-else-if="loaded && envRows.length === 0" class="overview-state">暂无环境数据</div>
        <template v-else-if="summaryRows.length > 0">
          <div class="overview-section-title">环境执行概览 · {{ rangeLabel }} · 按失败数排序</div>
          <div class="summary-grid">
            <div
              v-for="item in visibleSummary"
              :key="item.envIp"
              class="summary-card"
              :class="{ 'summary-card-fail': item.stats.fail > 0 }"
              role="button"
              tabindex="0"
              :title="summaryTitle(item)"
              @click="selectEnv(item.envIp)"
              @keydown.enter="selectEnv(item.envIp)"
            >
              <div class="summary-head">
                <span class="summary-ip">{{ item.envIp }}</span>
                <span class="summary-total">
                  <span class="summary-total-num">{{ item.stats.total }}/{{ item.stats.totalAssoc }}</span>
                  <span class="summary-total-label">启用/关联</span>
                </span>
              </div>
              <div class="summary-bar">
                <span
                  class="summary-seg summary-seg-pass"
                  :style="{ width: `${segmentPct(item.stats.pass, item.totalRun)}%` }"
                ></span>
                <span
                  class="summary-seg summary-seg-run"
                  :style="{ width: `${segmentPct(item.stats.run, item.totalRun)}%` }"
                ></span>
                <span
                  class="summary-seg summary-seg-pending"
                  :style="{ width: `${segmentPct(item.stats.pending, item.totalRun)}%` }"
                ></span>
                <span
                  class="summary-seg summary-seg-fail"
                  :style="{ width: `${segmentPct(item.stats.fail, item.totalRun)}%` }"
                ></span>
              </div>
              <div class="summary-foot">
                <span class="summary-foot-left">
                  <span class="summary-run">触发 {{ item.totalRun }}</span>
                  <span class="pm-tone-pass">✓ {{ item.stats.pass }}</span>
                  <span class="pm-tone-fail">✕ {{ item.stats.fail }}</span>
                  <span class="pm-tone-run">⏵ {{ item.stats.run }}</span>
                </span>
                <span class="summary-rate">
                  <span class="summary-rate-label">通过率</span>
                  <span :class="rateClass(item.passRate)">{{ item.totalRun > 0 ? `${item.passRate}%` : '—' }}</span>
                </span>
              </div>
            </div>
          </div>
          <div v-if="summaryRows.length > ENV_SUMMARY_PREVIEW" class="summary-more-row">
            <button type="button" class="summary-more" @click="summaryExpanded = !summaryExpanded">
              {{ summaryExpanded ? '收起 ▴' : `展开剩余 ${hiddenSummaryCount} 个环境 ▾` }}
            </button>
          </div>
        </template>
      </div>

      <div id="env-pipeline-timeline" class="overview-timeline">
        <div v-if="loading && envRows.length === 0" class="overview-state">加载中...</div>
        <div v-else-if="error" class="overview-state overview-state-error">{{ error }}</div>
        <div v-else-if="loaded && envRows.length === 0" class="overview-state">暂无触发记录</div>
        <div v-else-if="timeline.lanes.length > 0" class="timeline-panel">
          <div class="timeline-head">
            <span class="timeline-title">
              流水线触发时间轴 · <span class="timeline-title-range">{{ timeline.rangeLabel }}</span>
            </span>
            <div class="timeline-legend">
              <span class="timeline-legend-item"><span class="legend-dot legend-pass"></span>通过</span>
              <span class="timeline-legend-item"><span class="legend-dot legend-run"></span>执行中</span>
              <span class="timeline-legend-item"><span class="legend-dot legend-pending"></span>待执行</span>
              <span class="timeline-legend-item"><span class="legend-dot legend-fail"></span>失败</span>
              <span class="legend-note">点越大 = 同时刻触发越多（×N 标注）</span>
            </div>
          </div>
          <div class="timeline-scale-row">
            <span class="timeline-col-env">时段繁忙度</span>
            <div class="timeline-heat">
              <span
                v-for="bin in timeline.heatBins"
                :key="bin.index"
                class="timeline-heat-bin"
                :style="{ background: `var(--heat-${bin.level}, var(--bd))` }"
                :title="bin.title"
              ></span>
            </div>
            <span class="timeline-col-stat"></span>
          </div>
          <div class="timeline-heat-legend">
            <span class="timeline-heat-legend-label">少</span>
            <span
              v-for="level in [0, 1, 2, 3, 4]"
              :key="level"
              class="timeline-heat-swatch"
              :style="{ background: `var(--heat-${level}, var(--bd))` }"
            ></span>
            <span class="timeline-heat-legend-label">多</span>
            <span class="timeline-heat-note">对数分档 · 颜色越深表示该时段触发越频繁</span>
          </div>
          <div class="timeline-lanes">
            <div class="timeline-lane timeline-lane-head">
              <span class="timeline-col-env">环境</span>
              <div class="timeline-ruler">
                <span
                  v-for="tick in timeline.ticks"
                  :key="tick.index"
                  class="timeline-tick"
                  :style="{ left: `${tick.leftPct}%` }"
                >{{ tick.label }}</span>
              </div>
              <span class="timeline-col-stat">通过/失败</span>
            </div>
            <div class="timeline-lanes-scroll">
              <div v-for="lane in timeline.lanes" :key="lane.envIp" class="timeline-lane">
                <span
                  class="timeline-lane-ip"
                  :class="{ 'timeline-lane-ip-fail': lane.hasFail }"
                  :title="lane.envIp"
                >{{ lane.envIp }}</span>
                <div class="timeline-track">
                  <span
                    v-for="dot in lane.dots"
                    :key="dot.key"
                    class="timeline-dot"
                    :class="`pm-tone-bg-${dot.tone}`"
                    :style="{ left: `${dot.pct}%`, width: `${dot.size}px`, height: `${dot.size}px` }"
                    :title="dot.title"
                  >
                    <span v-if="dot.count > 1" class="timeline-dot-count">×{{ dot.count }}</span>
                  </span>
                  <span v-if="lane.dots.length === 0" class="timeline-track-empty">无触发</span>
                </div>
                <span class="timeline-lane-stat">
                  <template v-if="lane.totalRun > 0">
                    <span class="pm-tone-pass">{{ lane.stats.pass }}</span>
                    /
                    <span class="pm-tone-fail">{{ lane.stats.fail }}</span>
                  </template>
                  <template v-else>—</template>
                </span>
              </div>
            </div>
          </div>
          <div class="timeline-foot">
            悬停彩色点查看流水线名称、触发时间和状态 · {{ envRows.length }} 个环境 · {{ timeline.heatBinCount }} 个时段
          </div>
        </div>
      </div>
    </div>
  </details>
</template>

<style scoped>
#pipeline-overview-details {
  --pm-fs-10: 10px;
  --pm-fs-11: 11px;
  --pm-fs-12: 12px;
  --pm-fs-13: 13px;
  --pm-fs-14: 14px;
  --pm-fs-18: 18px;
  --pm-fs-28: 28px;
  --pm-radius-3: 6px;
  --pm-radius-4: 8px;
  --pm-radius-6: 12px;
  --pm-radius-1: 2px;
  --pm-radius-2: 3px;
  --pm-radius-pill: 50%;
  --pm-fw-400: 400;
  --pm-fw-500: 500;
  --pm-fw-600: 600;
  --pm-shadow-1: 0 0 0 2px var(--bg);
}

.pipeline-overview-summary {
  display: flex;
  align-items: center;
  gap: 8px;
}

.overview-state {
  padding: 24px 12px;
  text-align: center;
  color: var(--t2);
  font-size: var(--pm-fs-12);
}

.overview-state-error {
  color: var(--r);
}

.overview-triplet {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 12px;
}

.triplet-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--pm-radius-4);
  background: var(--surface-2);
  color: var(--t);
  text-align: left;
  cursor: pointer;
}

.triplet-card-active {
  border-color: var(--c);
  background: color-mix(in srgb, var(--c) 8%, transparent);
}

.triplet-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: var(--pm-fs-13);
  color: var(--t2);
}

.triplet-current {
  font-size: var(--pm-fs-10);
  color: var(--c);
}

.triplet-run {
  display: flex;
  align-items: baseline;
  gap: 6px;
}

.triplet-run-num {
  font-size: var(--pm-fs-28);
  font-weight: var(--pm-fw-600);
  color: var(--c);
  line-height: 1;
}

.triplet-run-label {
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.triplet-metrics {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.triplet-metric {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.triplet-rate {
  padding-top: 3px;
  border-top: 1px solid var(--bd);
}

.overview-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 8px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--pm-radius-4);
  background: var(--surface);
  font-size: var(--pm-fs-12);
  color: var(--t2);
}

.overview-bar-item {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.overview-bar-num {
  font-weight: var(--pm-fw-600);
  color: var(--t);
}

.overview-bar-env {
  color: var(--c);
}

.overview-bar-sep {
  color: var(--bd);
}

.overview-summary {
  margin-top: 12px;
}

.overview-section-title {
  margin-bottom: 8px;
  font-size: var(--pm-fs-12);
  color: var(--t2);
}

.summary-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
  gap: 8px;
}

.summary-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 10px;
  border: 1px solid var(--bd);
  border-radius: var(--pm-radius-4);
  background: var(--surface);
  cursor: pointer;
  min-width: 0;
}

.summary-card-fail {
  border-color: color-mix(in srgb, var(--r) 40%, transparent);
}

.summary-card:hover {
  border-color: var(--c);
}

.summary-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.summary-ip {
  font-size: var(--pm-fs-13);
  font-weight: var(--pm-fw-600);
  color: var(--c);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.summary-total {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  flex-shrink: 0;
}

.summary-total-num {
  font-size: var(--pm-fs-14);
  font-weight: var(--pm-fw-600);
  color: var(--c);
}

.summary-total-label {
  font-size: var(--pm-fs-10);
  color: var(--t2);
}

.summary-bar {
  display: flex;
  width: 100%;
  height: 6px;
  border-radius: var(--pm-radius-3);
  overflow: hidden;
  background: color-mix(in srgb, var(--t2) 18%, transparent);
}

.summary-seg {
  height: 100%;
}

.summary-seg-pass {
  background: var(--g);
}

.summary-seg-run {
  background: var(--b);
}

.summary-seg-pending {
  background: var(--o);
}

.summary-seg-fail {
  background: var(--r);
}

.summary-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.summary-foot-left {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.summary-run {
  color: var(--c);
  font-weight: var(--pm-fw-600);
}

.summary-rate {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.summary-rate-label {
  color: var(--t2);
}

.summary-more-row {
  display: flex;
  justify-content: center;
  margin-top: 8px;
}

.summary-more {
  padding: 5px 14px;
  border: 1px solid var(--bd);
  border-radius: var(--pm-radius-3);
  background: var(--surface-2);
  color: var(--t2);
  font-size: var(--pm-fs-12);
  cursor: pointer;
}

.summary-more:hover {
  border-color: var(--c);
  color: var(--c);
}

.overview-timeline {
  margin-top: 12px;
}

.timeline-panel {
  padding: 14px 16px;
  border: 1px solid var(--bd);
  border-radius: var(--pm-radius-6);
  background: var(--surface);
}

.timeline-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.timeline-title {
  font-size: var(--pm-fs-14);
  font-weight: var(--pm-fw-600);
  color: var(--c);
}

.timeline-title-range {
  font-weight: var(--pm-fw-400);
  color: var(--t2);
}

.timeline-legend {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.timeline-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.legend-dot {
  width: 8px;
  height: 8px;
  border-radius: var(--pm-radius-pill);
  display: inline-block;
}

.legend-pass {
  background: var(--g);
}

.legend-run {
  background: var(--b);
}

.legend-pending {
  background: var(--o);
}

.legend-fail {
  background: var(--r);
}

.legend-note {
  color: var(--t2);
}

.timeline-scale-row {
  display: grid;
  grid-template-columns: 110px minmax(0, 1fr) 56px;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.timeline-heat {
  display: flex;
  gap: 1px;
  height: 16px;
  align-items: stretch;
}

.timeline-heat-bin {
  flex: 1 1 0;
  min-width: 1px;
  border-radius: var(--pm-radius-1);
}

.timeline-heat-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
  margin-bottom: 10px;
  font-size: var(--pm-fs-10);
  color: var(--t2);
}

.timeline-heat-swatch {
  width: 14px;
  height: 10px;
  border-radius: var(--pm-radius-1);
  border: 1px solid var(--bd);
}

.timeline-heat-legend-label {
  padding: 0 2px;
}

.timeline-heat-note {
  margin-left: 8px;
  color: var(--t2);
}

.timeline-lanes {
  min-width: 0;
}

.timeline-lane {
  display: grid;
  grid-template-columns: 110px minmax(0, 1fr) 56px;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  border-bottom: 1px solid var(--bd);
  min-width: 0;
}

.timeline-lane-head {
  color: var(--t2);
  font-size: var(--pm-fs-11);
}

.timeline-col-env {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.timeline-col-stat {
  text-align: right;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.timeline-ruler {
  position: relative;
  height: 18px;
}

.timeline-tick {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  font-size: var(--pm-fs-10);
  color: var(--t2);
  white-space: nowrap;
}

.timeline-lanes-scroll {
  max-height: 520px;
  overflow-y: auto;
}

.timeline-lane-ip {
  font-size: var(--pm-fs-11);
  font-weight: var(--pm-fw-500);
  color: var(--c);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.timeline-lane-ip-fail {
  color: var(--r);
}

.timeline-track {
  position: relative;
  height: 20px;
  border-radius: var(--pm-radius-2);
  background: color-mix(in srgb, var(--t2) 8%, transparent);
}

.timeline-track-empty {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: var(--pm-fs-10);
  color: var(--t2);
}

.timeline-dot {
  position: absolute;
  top: 50%;
  transform: translate(-50%, -50%);
  border-radius: var(--pm-radius-pill);
  box-shadow: var(--pm-shadow-1);
}

.timeline-dot-count {
  position: absolute;
  top: -12px;
  left: 50%;
  transform: translateX(-50%);
  font-size: var(--pm-fs-10);
  color: var(--t2);
  white-space: nowrap;
}

.pm-tone-bg-pass {
  background: var(--g);
}

.pm-tone-bg-fail {
  background: var(--r);
}

.pm-tone-bg-run {
  background: var(--b);
}

.pm-tone-bg-pending {
  background: var(--o);
}

.pm-tone-bg-other {
  background: var(--t2);
}

.timeline-lane-stat {
  text-align: right;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.timeline-foot {
  margin-top: 8px;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.pm-tone-pass {
  color: var(--g);
}

.pm-tone-fail {
  color: var(--r);
}

.pm-tone-run {
  color: var(--b);
}

.pm-tone-pending {
  color: var(--o);
}

.pm-rate-high {
  color: var(--g);
}

.pm-rate-mid {
  color: var(--o);
}

.pm-rate-low {
  color: var(--r);
}

@media (max-width: 820px) {
  .overview-triplet {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
