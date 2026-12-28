<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import {
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { useConsole } from '../stores/console';
import type { RangePoint } from '../modules/monitoring/types';

echarts.use([
  LineChart,
  GridComponent,
  MarkLineComponent,
  TooltipComponent,
  CanvasRenderer,
]);

const props = withDefaults(
  defineProps<{
    series: RangePoint[];
    unit?: string;
    height?: number;
    threshold?: number;
  }>(),
  { unit: '%', height: 260 },
);

const el = ref<HTMLDivElement>();
const ops = useConsole();
let chart: echarts.ECharts | undefined;
let observer: ResizeObserver | undefined;
let lastSignature = '';

const palette = [
  '#69b6f6',
  '#d69a48',
  '#6fbf73',
  '#c96a6a',
  '#9a8ad6',
  '#4fb3bf',
  '#c98fb3',
  '#8fa86a',
  '#d1765b',
  '#7d8fd1',
];
/** 被点掉的序列下标：图例在 X 轴下方，点击即隐藏/恢复对应线段。 */
const hidden = ref<Set<number>>(new Set());

function seriesName(point: RangePoint, index: number): string {
  return (
    point.labels.name ||
    point.labels.instance ||
    point.labels.cluster ||
    point.labels.job ||
    `序列 ${index + 1}`
  );
}

function signatureOf(): string {
  return props.series.map((point, index) => seriesName(point, index)).join('|');
}

const hasPoints = () => props.series.some((item) => item.points.length > 0);
const legendItems = computed(() =>
  props.series.map((point, index) => ({
    name: seriesName(point, index),
    color: palette[index % palette.length],
  })),
);

function toggle(index: number) {
  const next = new Set(hidden.value);
  if (next.has(index)) next.delete(index);
  else next.add(index);
  hidden.value = next;
  render();
}

function render() {
  if (!el.value) return;
  const css = getComputedStyle(document.documentElement);
  const ink = css.getPropertyValue('--muted').trim();
  const line = css.getPropertyValue('--border').trim();
  const visible = props.series
    .map((point, index) => ({ point, index }))
    .filter(({ index }) => !hidden.value.has(index));
  const maxHeight = Math.max(120, props.height - 48);
  chart?.setOption(
    {
      animation: !matchMedia('(prefers-reduced-motion: reduce)').matches,
      grid: { left: 52, right: 22, top: 14, bottom: 28 },
      tooltip: {
        trigger: 'axis',
        // 多序列时 tooltip 会超出图表高度并盖住相邻面板：限制在图表内并限高滚动
        confine: true,
        enterable: true,
        extraCssText: `box-sizing: border-box; max-height: ${maxHeight}px; overflow-y: auto; overscroll-behavior: contain;`,
        backgroundColor: css.getPropertyValue('--panel').trim(),
        borderColor: line,
        textStyle: { color: css.getPropertyValue('--text').trim() },
        valueFormatter: (value: number) =>
          `${Number(value).toFixed(2)} ${props.unit}`,
      },
      xAxis: {
        type: 'time',
        axisLabel: {
          color: ink,
          fontSize: 11,
          hideOverlap: true,
          formatter: '{HH}:{mm}',
        },
        axisLine: { lineStyle: { color: line } },
        axisTick: { show: false },
        splitNumber: 5,
      },
      yAxis: {
        type: 'value',
        name: props.unit,
        nameTextStyle: { color: ink },
        min: props.unit === '%' ? 0 : undefined,
        max: props.threshold && props.unit === '%' ? 100 : undefined,
        axisLabel: { color: ink, fontSize: 11 },
        splitLine: { lineStyle: { color: line, type: 'dashed' } },
      },
      series: visible.map(({ point, index }) => ({
        name: seriesName(point, index),
        type: 'line',
        showSymbol: false,
        lineStyle: { width: 2, color: palette[index % palette.length] },
        itemStyle: { color: palette[index % palette.length] },
        data: point.points.map(([time, value]) => [time, value]),
        markLine:
          index === visible[0]?.index && props.threshold
            ? {
                silent: true,
                symbol: 'none',
                lineStyle: { color: '#d69a48', type: 'dashed' },
                label: {
                  formatter: `阈值 ${props.threshold}`,
                  position: 'insideEndTop',
                  color: ink,
                },
                data: [{ yAxis: props.threshold }],
              }
            : undefined,
      })),
    },
    true,
  );
}

onMounted(() => {
  if (!el.value) return;
  // 初始化基线，首次刷新（序列名未变）不再误清空用户隐藏的图例选择
  lastSignature = signatureOf();
  chart = echarts.init(el.value);
  observer = new ResizeObserver(() => chart?.resize());
  observer.observe(el.value);
  render();
});

watch(
  () => [props.series, props.unit, props.threshold, ops.theme],
  async () => {
    // 换环境或进程名变化时，旧的隐藏选择不再适用，重置为全部显示
    const signature = signatureOf();
    if (lastSignature !== '' && signature !== lastSignature) {
      lastSignature = signature;
      hidden.value = new Set();
    }
    await nextTick();
    render();
  },
  { deep: true },
);

onBeforeUnmount(() => {
  observer?.disconnect();
  chart?.dispose();
});
</script>

<template>
  <div v-if="!hasPoints()" class="empty" :style="{ height: height + 'px' }">
    当前范围暂无可用采样数据
  </div>
  <div v-show="hasPoints()">
    <div
      ref="el"
      :style="{ height: height + 'px', width: '100%' }"
      role="img"
      :aria-label="`指标趋势，${series.length} 条序列`"
    ></div>
    <!-- 图例限高：超出部分滚动查看，避免卡片被长图例撑高（参考 Grafana） -->
    <ul v-if="series.length > 1" class="chart-legend">
      <li v-for="(item, index) in legendItems" :key="index">
        <button
          type="button"
          :aria-pressed="!hidden.has(index)"
          :class="{ off: hidden.has(index) }"
          @click="toggle(index)"
        >
          <span class="dot" :style="{ background: item.color }"></span
          >{{ item.name }}
        </button>
      </li>
    </ul>
  </div>
</template>

<style scoped>
.chart-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  /* 与图表 grid（left: 52 / right: 22）对齐，图例首项落在 Y 轴右侧、与 X 轴起点齐平 */
  margin: 6px 0 0;
  padding: 0 22px 0 52px;
  list-style: none;
  /* 限高：默认约 4 行，超出滚动，卡片高度不再随图例无限拉长 */
  max-height: 84px;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.chart-legend::-webkit-scrollbar {
  width: 8px;
}
.chart-legend::-webkit-scrollbar-thumb {
  border-radius: 4px;
  background: var(--border);
}
.chart-legend::-webkit-scrollbar-thumb:hover {
  background: var(--muted);
}
.chart-legend::-webkit-scrollbar-track {
  background: transparent;
}
.chart-legend button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--muted);
  font-size: 12px;
  cursor: pointer;
}
.chart-legend button:hover {
  color: var(--text);
}
.chart-legend button.off {
  opacity: 0.45;
  text-decoration: line-through;
}
.dot {
  display: inline-block;
  width: 10px;
  height: 3px;
  border-radius: 2px;
}
</style>
