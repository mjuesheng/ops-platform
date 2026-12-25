<script setup lang="ts">
/**
 * 环境流水线矩阵（迁移自旧 Web_UI/pages/test-suite.js 的 renderEnvPipelineMatrixEnvView /
 * setEnvPipelineTimeRange / loadPipelineEnvironmentViews 的矩阵部分）。
 *
 * 行为：按环境卡片展示关联流水线在所选时段（今天/昨天/最近7天）的最新状态与统计；
 * 数据来自 GET /api/env-pipelines；保留 #env-pipeline-matrix-container、#env-matrix-btn-* 等 DOM 锚点。
 */
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { getEnvPipelines } from '../../api/pipeline';
import {
  ENV_MATRIX_RANGE_LABELS,
  ENV_PIPELINE_RANGES,
  buildEnvMatrixModel,
  envPipelinesErrorText,
  extractEnvPipelineRows,
} from './pipelineEnvModel';
import type { EnvPipelineEnvRow, EnvPipelineTimeRange } from './pipelineEnvModel';

const emit = defineEmits<{ 'time-range': [range: EnvPipelineTimeRange] }>();

const rangeOptions: Array<{ key: EnvPipelineTimeRange; label: string }> = [
  { key: 'today', label: ENV_MATRIX_RANGE_LABELS.today },
  { key: 'yesterday', label: ENV_MATRIX_RANGE_LABELS.yesterday },
  { key: '7days', label: ENV_MATRIX_RANGE_LABELS['7days'] },
];

const matrixRows = shallowRef<EnvPipelineEnvRow[]>([]);
const timeRange = ref<EnvPipelineTimeRange>('today');
const loading = ref(false);
const error = ref('');
const loaded = ref(false);
const now = ref(new Date());

let pending: Promise<void> | null = null;
let requestSeq = 0;
let disposed = false;
let midnightTimer: ReturnType<typeof setTimeout> | null = null;

const model = computed(() => buildEnvMatrixModel(matrixRows.value, timeRange.value, now.value));

function scheduleMidnightRefresh(): void {
  const current = new Date();
  const nextMidnight = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1, 0, 0, 0, 0);
  midnightTimer = setTimeout(() => {
    if (disposed) return;
    now.value = new Date();
    scheduleMidnightRefresh();
  }, Math.max(1000, nextMidnight.getTime() - current.getTime()));
}

scheduleMidnightRefresh();

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function fetchRows(force: boolean): Promise<void> {
  if (!force && loaded.value) return;
  if (pending) return pending;
  const seq = ++requestSeq;
  loading.value = true;
  error.value = '';
  const task = (async () => {
    try {
      const res = await getEnvPipelines();
      if (disposed || seq !== requestSeq) return;
      const failure = envPipelinesErrorText(res);
      if (failure) {
        error.value = `加载失败：${failure}`;
        matrixRows.value = [];
        loaded.value = false;
        return;
      }
      matrixRows.value = extractEnvPipelineRows(res);
      loaded.value = true;
    } catch (err) {
      if (disposed || seq !== requestSeq) return;
      error.value = `加载失败：${errorText(err)}`;
      matrixRows.value = [];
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

function setTimeRange(next: EnvPipelineTimeRange): void {
  if (!ENV_PIPELINE_RANGES.includes(next) || next === timeRange.value) return;
  timeRange.value = next;
}

function selectRange(next: EnvPipelineTimeRange): void {
  if (next === timeRange.value) return;
  timeRange.value = next;
  emit('time-range', next);
}

onBeforeUnmount(() => {
  disposed = true;
  requestSeq += 1;
  pending = null;
  if (midnightTimer !== null) clearTimeout(midnightTimer);
  midnightTimer = null;
});

defineExpose({ load, setTimeRange });
</script>

<template>
  <div class="env-pipeline-matrix">
    <div class="matrix-header">
      <span class="pipeline-view-label">环境流水线矩阵</span>
      <div class="matrix-range" role="group" aria-label="时间范围">
        <button
          v-for="option in rangeOptions"
          :id="`env-matrix-btn-${option.key}`"
          :key="option.key"
          type="button"
          class="tab-btn matrix-range-btn"
          :class="{ active: timeRange === option.key }"
          :aria-pressed="timeRange === option.key ? 'true' : 'false'"
          @click="selectRange(option.key)"
        >
          {{ option.label }}
        </button>
      </div>
    </div>

    <div id="env-pipeline-matrix-container" class="matrix-container">
      <div v-if="loading && matrixRows.length === 0" class="matrix-state">加载中...</div>
      <div v-else-if="error" class="matrix-state matrix-state-error">{{ error }}</div>
      <div v-else-if="matrixRows.length === 0" class="matrix-state">暂无数据</div>
      <template v-else>
        <div class="matrix-overview">
          <span class="matrix-overview-item">
            <span class="matrix-overview-num matrix-overview-env">{{ model.totalEnvs }}</span>
            <span class="matrix-overview-label">个环境</span>
          </span>
          <span class="matrix-overview-sep">|</span>
          <span class="matrix-overview-item">
            <span class="matrix-overview-num">{{ model.totalPipelines }}</span>
            <span class="matrix-overview-label">条流水线</span>
          </span>
          <span class="matrix-overview-sep">|</span>
          <span class="matrix-overview-item">
            <span class="matrix-overview-num matrix-overview-fail">{{ model.totalFailed }}</span>
            <span class="matrix-overview-label">个失败</span>
          </span>
          <span class="matrix-overview-sep">|</span>
          <span class="matrix-overview-note">
            {{ model.rangeLabel }} · 流水线徽章颜色对应状态（绿=通过 红=失败 蓝=执行中 橙=待执行 灰=未触发）
          </span>
        </div>

        <div class="matrix-grid">
          <div
            v-for="row in model.rows"
            :key="row.envIp"
            class="matrix-card"
            :class="{ 'matrix-card-fail': row.stats.fail > 0 }"
          >
            <div class="matrix-card-head">
              <span class="matrix-env-ip" :title="row.envIp">{{ row.envIp }}</span>
              <span class="matrix-card-meta">
                <span class="matrix-status" :class="`pm-tone-${row.statusTone}`">
                  ● {{ row.statusLabel }}
                </span>
                <span v-if="row.product !== '-'">{{ row.product }}</span>
                <span v-if="row.version !== '-'">v{{ row.version }}</span>
              </span>
            </div>
            <div
              class="matrix-card-stats"
              :title="`${model.rangeLabel} 已触发 ${row.runPipelines}/${row.totalPipelines} 条流水线`"
            >
              <span>触发 {{ row.runPipelines }}/{{ row.totalPipelines }}</span>
              <span class="matrix-card-sep">|</span>
              <span class="pm-tone-pass">✓ {{ row.stats.pass }}</span>
              <span class="pm-tone-fail">✕ {{ row.stats.fail }}</span>
              <span class="pm-tone-run">⏵ {{ row.stats.run }}</span>
            </div>
            <div v-if="row.purpose !== '-'" class="matrix-purpose" :title="row.purpose">
              使用人: {{ row.purpose }}
            </div>
            <div class="matrix-badges">
              <span
                v-for="badge in row.badges"
                :key="badge.key"
                class="matrix-badge"
                :class="[`pm-tone-${badge.tone}`, { 'matrix-badge-muted': !badge.inRange }]"
                :title="badge.title"
              >
                <span class="matrix-badge-dot"></span>
                <span class="matrix-badge-name">{{ badge.name }}</span>
                <span class="matrix-badge-label">{{ badge.label }}</span>
                <span v-if="badge.inRange && badge.timeLabel" class="matrix-badge-time">{{ badge.timeLabel }}</span>
              </span>
              <span v-if="row.badges.length === 0" class="matrix-no-pipeline">无关联流水线</span>
            </div>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.env-pipeline-matrix {
  --pm-fs-10: 10px;
  --pm-fs-11: 11px;
  --pm-fs-12: 12px;
  --pm-fs-13: 13px;
  --pm-fs-16: 16px;
  --pm-radius-3: 6px;
  --pm-radius-4: 10px;
  --pm-radius-pill: 50%;
  --pm-fw-500: 500;
  --pm-fw-600: 600;
}

.matrix-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}

.matrix-range {
  display: flex;
  align-items: center;
  gap: 6px;
}

.matrix-range-btn {
  padding: 6px 12px;
  font-size: var(--pm-fs-12);
  border-radius: var(--pm-radius-3);
}

.matrix-range-btn[aria-pressed='true'] {
  border-color: var(--c);
  color: var(--c);
}

.matrix-container {
  min-width: 0;
}

.matrix-state {
  padding: 40px 16px;
  text-align: center;
  color: var(--t2);
  font-size: var(--pm-fs-12);
  border: 1px solid var(--bd);
  border-radius: var(--pm-radius-4);
  background: var(--surface);
}

.matrix-state-error {
  color: var(--r);
}

.matrix-overview {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 10px 16px;
  margin-bottom: 14px;
  border: 1px solid var(--bd);
  border-radius: var(--pm-radius-4);
  background: var(--surface);
  font-size: var(--pm-fs-12);
  color: var(--t2);
}

.matrix-overview-item {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.matrix-overview-num {
  font-size: var(--pm-fs-16);
  font-weight: var(--pm-fw-600);
  color: var(--t2);
}

.matrix-overview-env {
  color: var(--c);
}

.matrix-overview-fail {
  color: var(--r);
}

.matrix-overview-sep {
  color: var(--bd);
}

.matrix-overview-note {
  color: var(--t2);
}

.matrix-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(420px, 1fr));
  gap: 8px;
}

.matrix-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--pm-radius-4);
  background: var(--surface);
  min-width: 0;
}

.matrix-card-fail {
  border-color: color-mix(in srgb, var(--r) 40%, transparent);
}

.matrix-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.matrix-env-ip {
  font-size: var(--pm-fs-13);
  font-weight: var(--pm-fw-600);
  color: var(--c);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

.matrix-card-meta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.matrix-status {
  font-size: var(--pm-fs-11);
}

.matrix-card-stats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--pm-fs-11);
  color: var(--t2);
}

.matrix-card-sep {
  color: var(--bd);
}

.matrix-purpose {
  font-size: var(--pm-fs-11);
  color: var(--t2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.matrix-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--bd);
}

.matrix-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 3px 8px;
  border: 1px solid color-mix(in srgb, currentColor 35%, transparent);
  border-radius: var(--pm-radius-3);
  font-size: var(--pm-fs-11);
  background: var(--surface-2);
}

.matrix-badge.pm-tone-pass {
  background: color-mix(in srgb, var(--g) 8%, transparent);
}

.matrix-badge.pm-tone-fail {
  background: color-mix(in srgb, var(--r) 8%, transparent);
}

.matrix-badge.pm-tone-run {
  background: color-mix(in srgb, var(--b) 8%, transparent);
}

.matrix-badge.pm-tone-pending {
  background: color-mix(in srgb, var(--o) 8%, transparent);
}

.matrix-badge-muted {
  background: transparent;
  border-color: var(--bd);
}

.matrix-badge-dot {
  width: 6px;
  height: 6px;
  border-radius: var(--pm-radius-pill);
  background: currentColor;
  flex-shrink: 0;
}

.matrix-badge-name {
  color: var(--c);
  font-weight: var(--pm-fw-500);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 200px;
}

.matrix-badge-label {
  font-size: var(--pm-fs-11);
}

.matrix-badge-time {
  font-size: var(--pm-fs-10);
  color: var(--t2);
}

.matrix-no-pipeline {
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

.pm-tone-other {
  color: var(--t2);
}

@media (max-width: 820px) {
  .matrix-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
