<script setup lang="ts">
/**
 * 人员周提交趋势（问题管理概览的首屏核心内容）。
 *
 * 口径：自然周（周一起），默认最近 1 个月（含本周）；提交量前 8 人各一条折线，
 * 其余合并为「其他 N 人」。图例可点击切换显示；悬停折线区查看每周明细。
 * 数据由父级传入，区间分桶/坐标轴刻度逻辑在 issueModel.ts，便于单测。
 */
import { computed, ref, shallowRef } from 'vue';
import { NCard, NDatePicker, NEmpty } from 'naive-ui';
import type { TeamIssue } from '../../api/issues';
import {
  buildAuthorRangeSeries,
  buildTrendSeries,
  formatDateValue,
  niceTrendAxis,
  startOfDay,
  trendRangeOfMonths,
  trendRangeOfWeeks,
  TREND_TOP_N,
} from './issueModel';

const props = defineProps<{
  issues: TeamIssue[];
}>();

type TrendPreset = { label: string; weeks: number } | { label: string; months: number };
const DEFAULT_PRESET: TrendPreset = { label: '最近 1 个月', months: 1 };
/** 时间范围只有日历一个入口，常用档位作为日历面板内的快捷选项（对齐监控中心）。 */
const TREND_PRESETS: TrendPreset[] = [
  { label: '最近 1 周', weeks: 1 },
  { label: '最近 2 周', weeks: 2 },
  { label: '最近 1 个月', months: 1 },
  { label: '最近 3 个月', months: 3 },
];
const toRangeValue = (preset: TrendPreset): [number, number] => {
  const value = 'months' in preset ? trendRangeOfMonths(preset.months) : trendRangeOfWeeks(preset.weeks);
  return [value.start.getTime(), value.end.getTime()];
};
const shortcuts: Record<string, () => [number, number]> = Object.fromEntries(
  TREND_PRESETS.map((item) => [item.label, () => toRangeValue(item)]),
);

const rangeValue = ref<[number, number] | null>(toRangeValue(DEFAULT_PRESET));
const hiddenKeys = shallowRef(new Set<string>());
const hoverIndex = ref<number | null>(null);

const CHART_WIDTH = 900;
const CHART_HEIGHT = 300;
const PAD = { left: 44, right: 16, top: 12, bottom: 30 };
const INNER_WIDTH = CHART_WIDTH - PAD.left - PAD.right;
const INNER_HEIGHT = CHART_HEIGHT - PAD.top - PAD.bottom;

const range = computed(() => {
  const value = rangeValue.value;
  if (!value) return null;
  const start = startOfDay(new Date(value[0]));
  const end = startOfDay(new Date(value[1]));
  if (end < start) return 'invalid' as const;
  return { start, end };
});

function onRangeChange(value: number | [number, number] | null) {
  hoverIndex.value = null; // 区间变化后旧的周索引失效
  if (Array.isArray(value) && value.length === 2) {
    rangeValue.value = [
      startOfDay(new Date(value[0])).getTime(),
      startOfDay(new Date(value[1])).getTime(),
    ];
  } else {
    rangeValue.value = null;
  }
}

const seriesData = computed(() => {
  const value = range.value;
  if (!value || value === 'invalid') return { starts: [] as Date[], rows: [] };
  return buildAuthorRangeSeries(props.issues, value.start, value.end);
});

const weeks = computed(() => seriesData.value.starts.length);
// 防御：模板/计算属性统一钳制
const safeHoverIndex = computed(() => {
  const idx = hoverIndex.value;
  if (idx == null || !weeks.value) return null;
  return Math.min(weeks.value - 1, Math.max(0, idx));
});
const trendSeries = computed(() => buildTrendSeries(seriesData.value.rows, TREND_TOP_N));
const series = computed(() => trendSeries.value.series);
const visibleSeries = computed(() => series.value.filter((item) => !hiddenKeys.value.has(item.key)));

const axis = computed(() => {
  const peak = Math.max(1, ...series.value.map((item) => Math.max(0, ...item.weeks)));
  return niceTrendAxis(peak);
});

function xOf(index: number): number {
  if (weeks.value <= 1) return PAD.left + INNER_WIDTH / 2;
  return PAD.left + (index / (weeks.value - 1)) * INNER_WIDTH;
}

function yOf(value: number): number {
  return PAD.top + INNER_HEIGHT - (value / axis.value.max) * INNER_HEIGHT;
}

const tickLines = computed(() =>
  axis.value.ticks.map((value) => ({ value, y: yOf(value) })),
);

const labelStep = computed(() => Math.max(1, Math.ceil(weeks.value / 12)));

const xLabels = computed(() =>
  seriesData.value.starts
    .map((start, index) => ({
      key: start.getTime(),
      x: xOf(index),
      text: `${start.getMonth() + 1}/${start.getDate()}`,
    }))
    .filter((_, index) => index % labelStep.value === 0),
);

function pointsOf(item: { weeks: number[] }): string {
  return item.weeks.map((value, index) => `${xOf(index)},${yOf(value)}`).join(' ');
}

const topSeriesArea = computed(() => {
  const first = visibleSeries.value[0];
  if (!first || weeks.value === 0) return '';
  const top = first.weeks.map((value, index) => `${xOf(index)},${yOf(value)}`).join(' ');
  const baseline = yOf(0);
  const lastX = xOf(weeks.value - 1);
  const firstX = xOf(0);
  return `${firstX},${baseline} ${top} ${lastX},${baseline}`;
});

const visibleCountText = computed(() => {
  const total = seriesData.value.rows.length;
  const rest = trendSeries.value.restCount;
  if (!total) return '';
  return `展示提交量前 ${Math.min(TREND_TOP_N, total)} 人${rest ? `，其余 ${rest} 人合并为「其他」` : ''}`;
});

const rangeText = computed(() => {
  const value = range.value;
  if (!value || value === 'invalid') return '';
  return `${formatDateValue(value.start)} ~ ${formatDateValue(value.end)}`;
});

function toggleSeries(key: string) {
  const next = new Set(hiddenKeys.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  hiddenKeys.value = next;
}

function onChartMove(event: MouseEvent) {
  if (!weeks.value) return;
  const target = event.currentTarget as SVGSVGElement | null;
  if (!target) return;
  const rect = target.getBoundingClientRect();
  if (!rect.width) return;
  const logicalX = ((event.clientX - rect.left) / rect.width) * CHART_WIDTH;
  let index = 0;
  if (weeks.value > 1) {
    index = Math.round(((logicalX - PAD.left) / INNER_WIDTH) * (weeks.value - 1));
  }
  hoverIndex.value = Math.min(weeks.value - 1, Math.max(0, index));
}

const hoverRows = computed(() => {
  const index = safeHoverIndex.value;
  if (index == null) return [];
  return visibleSeries.value
    .map((item) => ({ key: item.key, name: item.name, color: item.color, count: item.weeks[index] || 0 }))
    .filter((row) => row.count > 0)
    .sort((a, b) => b.count - a.count);
});

const hoverStartText = computed(() => {
  const index = safeHoverIndex.value;
  if (index == null) return '';
  const start = seriesData.value.starts[index];
  return start ? `${start.getMonth() + 1}/${start.getDate()} 当周` : '';
});

const hoverLeft = computed(() => {
  const index = safeHoverIndex.value;
  if (index == null) return '0%';
  return `${(xOf(index) / CHART_WIDTH) * 100}%`;
});
</script>

<template>
  <NCard size="small" class="issues-trend-card" :bordered="true">
    <template #header>
      <div class="issues-trend-title">
        <span class="issues-trend-title-main">人员周提交趋势</span>
        <span v-if="rangeText" class="issues-trend-title-sub">
          {{ rangeText }}（{{ weeks }} 个自然周）· 自然周（周一起）· {{ visibleCountText }}
        </span>
      </div>
    </template>
    <template #header-extra>
      <NDatePicker
        :value="rangeValue"
        type="daterange"
        size="small"
        :shortcuts="shortcuts"
        :clearable="false"
        :actions="['confirm']"
        aria-label="趋势时间范围"
        class="issues-trend-date"
        @update:value="onRangeChange"
      />
    </template>

    <NEmpty
      v-if="!seriesData.rows.length"
      :description="range ? '所选区间内没有提交记录' : '请选择时间范围'"
      class="issues-trend-empty"
    />

    <template v-else>
      <div class="issues-trend-plot" @mouseleave="hoverIndex = null">
        <svg
          class="issues-trend-svg"
          :viewBox="`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`"
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label="人员周提交趋势折线图"
          @mousemove="onChartMove"
        >
          <g class="issues-trend-grid">
            <line
              v-for="tick in tickLines"
              :key="tick.value"
              :x1="PAD.left"
              :x2="CHART_WIDTH - PAD.right"
              :y1="tick.y"
              :y2="tick.y"
            />
          </g>
          <g class="issues-trend-axis">
            <text
              v-for="tick in tickLines"
              :key="`t-${tick.value}`"
              :x="PAD.left - 8"
              :y="tick.y + 4"
              text-anchor="end"
            >{{ tick.value }}</text>
            <text
              v-for="label in xLabels"
              :key="`x-${label.key}`"
              :x="label.x"
              :y="CHART_HEIGHT - 8"
              text-anchor="middle"
            >{{ label.text }}</text>
          </g>
          <line
            v-if="safeHoverIndex != null"
            class="issues-trend-hover-line"
            :x1="xOf(safeHoverIndex)"
            :x2="xOf(safeHoverIndex)"
            :y1="PAD.top"
            :y2="PAD.top + INNER_HEIGHT"
          />
          <polygon
            v-if="topSeriesArea"
            class="issues-trend-area"
            :points="topSeriesArea"
            :fill="visibleSeries[0]?.color"
          />
          <g v-for="item in visibleSeries" :key="item.key" class="issues-trend-series">
            <polyline
              class="issues-trend-line"
              :points="pointsOf(item)"
              :stroke="item.color"
              fill="none"
            />
            <g v-if="weeks <= 4 || visibleSeries.length <= 4">
              <circle
                v-for="(value, index) in item.weeks"
                :key="`${item.key}-${index}-${value}`"
                class="issues-trend-point"
                :cx="xOf(index)"
                :cy="yOf(value)"
                r="3"
                :fill="item.color"
              />
            </g>
          </g>
        </svg>
        <div
          v-if="safeHoverIndex != null && hoverRows.length"
          class="issues-trend-tooltip"
          :style="{ left: hoverLeft }"
        >
          <div class="issues-trend-tooltip-title">{{ hoverStartText }}</div>
          <div v-for="row in hoverRows" :key="row.key" class="issues-trend-tooltip-row">
            <span class="issues-trend-swatch" :style="{ background: row.color }"></span>
            <span class="issues-trend-tooltip-name">{{ row.name }}</span>
            <span class="issues-trend-tooltip-count">{{ row.count }}</span>
          </div>
        </div>
      </div>

      <div class="issues-trend-legend" role="group" aria-label="趋势图例（点击切换显示）">
        <button
          v-for="item in series"
          :key="item.key"
          type="button"
          class="issues-trend-legend-item"
          :class="{ 'is-hidden': hiddenKeys.has(item.key) }"
          :title="`${item.name} 共 ${item.total} 条（点击切换显示）`"
          :aria-pressed="!hiddenKeys.has(item.key)"
          @click="toggleSeries(item.key)"
        >
          <span class="issues-trend-swatch" :style="{ background: item.color }"></span>
          <span class="issues-trend-legend-name">{{ item.name }}</span>
          <span class="issues-trend-legend-total">{{ item.total }}</span>
        </button>
      </div>
    </template>
  </NCard>
</template>

<style scoped>
.issues-trend-card {
  min-width: 0;
}
.issues-trend-title {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.issues-trend-title-main {
  font-size: var(--fs-15, 15px);
  font-weight: var(--fw-semibold, 600);
  color: var(--text);
  line-height: 1.3;
}
.issues-trend-title-sub {
  font-size: var(--fs-12, 12px);
  color: var(--muted);
  line-height: 1.4;
}
.issues-trend-date {
  width: 300px;
}
.issues-trend-empty {
  padding: 24px 0;
}
.issues-trend-plot {
  position: relative;
  width: 100%;
}
.issues-trend-svg {
  display: block;
  width: 100%;
  height: auto;
  max-height: 320px;
}
.issues-trend-grid line {
  stroke: var(--border);
  stroke-width: 1;
  stroke-dasharray: 3 4;
}
.issues-trend-axis text {
  fill: var(--muted);
  font-size: var(--fs-11, 11px);
}
.issues-trend-line {
  stroke-width: 2.4;
  stroke-linejoin: round;
  stroke-linecap: round;
}
.issues-trend-point {
  stroke: var(--panel);
  stroke-width: 1.5;
}
.issues-trend-area {
  opacity: 0.12;
}
.issues-trend-hover-line {
  stroke: var(--muted);
  stroke-width: 1;
  stroke-dasharray: 4 4;
}
.issues-trend-tooltip {
  position: absolute;
  top: 6px;
  transform: translateX(-50%);
  min-width: 120px;
  max-width: 220px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--platform-radius, 6px);
  background: var(--panel);
  box-shadow: 0 8px 24px var(--shadow-color, rgba(0, 0, 0, 0.24));
  pointer-events: none;
  z-index: 2;
}
.issues-trend-tooltip-title {
  margin-bottom: 4px;
  font-size: var(--fs-12, 12px);
  color: var(--muted);
}
.issues-trend-tooltip-row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: var(--fs-12, 12px);
  line-height: 1.7;
}
.issues-trend-tooltip-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}
.issues-trend-tooltip-count {
  color: var(--text);
  font-variant-numeric: tabular-nums;
}
.issues-trend-swatch {
  display: inline-block;
  width: 8px;
  height: 8px;
  flex: none;
  border-radius: var(--ds-radius-round, 50%);
}
.issues-trend-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  margin-top: 10px;
}
.issues-trend-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 6px;
  border: 1px solid transparent;
  border-radius: var(--platform-radius, 6px);
  background: transparent;
  color: var(--text);
  font-size: var(--fs-12, 12px);
  cursor: pointer;
}
.issues-trend-legend-item:hover {
  background: var(--hover);
}
.issues-trend-legend-item.is-hidden {
  opacity: 0.45;
}
.issues-trend-legend-item.is-hidden .issues-trend-legend-name {
  text-decoration: line-through;
}
.issues-trend-legend-total {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}
</style>
