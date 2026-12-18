<script setup lang="ts">
/**
 * 进程实例弹窗（迁移自 Web_UI/pages/monitor.js 的 openLeakInstancesModal 表格渲染）。
 * 行数据与实例信息由 LeakPanel 传入；点击「编辑标注/标注为已知」与 Issue 通过事件回调处理。
 */
import { NButton, NModal } from 'naive-ui';
import type { LeakIssuePayload, LeakProcess } from '../../api/monitor';

const show = defineModel<boolean>('show', { default: false });
const props = withDefaults(
  defineProps<{
    title?: string;
    rows?: LeakProcess[];
    clusterIp?: string;
    nodeIp?: string;
    days?: number;
    fromTs?: string;
    toTs?: string;
    product?: string;
  }>(),
  {
    title: '',
    rows: () => [],
    clusterIp: '',
    nodeIp: '',
    days: 7,
    fromTs: '',
    toTs: '',
    product: 'hci',
  },
);
const emit = defineEmits<{
  annotate: [process: string, reason: string, tdId: string];
  issue: [payload: LeakIssuePayload];
}>();

function typeLabel(type: string): string {
  return type === 'memory' ? '内存' : '句柄';
}

function riskClass(rValue: number): string {
  if (rValue >= 0.9) return 'lk-r-red';
  if (rValue >= 0.85) return 'lk-r-yellow';
  if (rValue >= 0.8) return 'lk-r-orange';
  return 'lk-r-dim';
}

function grafanaUrl(row: LeakProcess): string {
  const viewPanel = `panel-${row.type === 'memory' ? 21 : 23}`;
  const hasSpecificWindow = props.fromTs && props.toTs;
  const timeRange = hasSpecificWindow
    ? `${props.fromTs}&to=${props.toTs}`
    : `now-${props.days}d&to=now`;
  return (
    `${window.location.protocol}//${window.location.hostname}:3000/d/monitor-node-process/` +
    `e4b8bb-e69cba-e4b88e-e8bf9b-e7a88b-e79b91-e68ea7?var-job=${encodeURIComponent(props.nodeIp)}` +
    `&var-process=${encodeURIComponent(row.process)}&panelId=21&orgId=1&from=${timeRange}` +
    `&timezone=browser&refresh=30s&viewPanel=${viewPanel}`
  );
}

function knownTooltip(row: LeakProcess): string {
  const reason = row.known_reason || '(未填写)';
  const td = row.known_td_id || '(未填写)';
  return `已知泄露\n原因: ${reason}\nTD: ${td}`;
}

function onIssue(row: LeakProcess): void {
  emit('issue', {
    clusterIp: props.clusterIp,
    nodeIp: props.nodeIp,
    days: props.days,
    process: row.process,
    type: row.type,
    rValue: row.r_value,
    analysis: row.analysis || '',
    grafanaUrl: grafanaUrl(row),
    product: props.product,
    fromTs: props.fromTs,
    toTs: props.toTs,
  });
}

function onAnnotate(row: LeakProcess): void {
  emit('annotate', row.process, row.known_reason || '', row.known_td_id || '');
}
</script>

<template>
  <NModal
    v-model:show="show"
    preset="card"
    :title="title"
    style="width: 1080px"
    :mask-closable="true"
  >
    <div id="leak-instances-modal" class="lk-inst-body">
      <div v-if="rows.length === 0" class="lk-inst-empty">暂无实例数据</div>
      <div v-else class="lk-inst-scroll">
        <div class="lk-inst-head">
          <span class="lk-col-type">类型</span>
          <span class="lk-col-process">进程实例</span>
          <span class="lk-col-state">状态</span>
          <span class="lk-col-r">r值</span>
          <span class="lk-col-analysis">分析</span>
          <span class="lk-col-chart">趋势图</span>
          <span class="lk-col-annotate">标注</span>
          <span class="lk-col-issue">Issue</span>
        </div>
        <div
          v-for="row in rows"
          :key="`${row.type}::${row.process}`"
          class="lk-inst-row"
          :class="{ 'lk-inst-row-leak': row.is_leak }"
        >
          <span class="lk-col-type lk-mono">{{ typeLabel(row.type) }}</span>
          <span class="lk-col-process">
            <span class="lk-process-name" :title="row.process">{{ row.process }}</span>
            <span
              v-if="row.is_known"
              class="lk-known-badge"
              :title="knownTooltip(row)"
            >已知</span>
          </span>
          <span class="lk-col-state">
            <span v-if="row.is_leak" class="lk-state-leak">泄露</span>
            <span v-else class="lk-state-normal">正常</span>
          </span>
          <span class="lk-col-r lk-mono" :class="riskClass(row.r_value)">r={{ row.r_value }}</span>
          <span class="lk-col-analysis" :title="row.analysis || '-'">{{ row.analysis || '-' }}</span>
          <span class="lk-col-chart">
            <a
              v-if="row.is_leak"
              class="lk-grafana-link"
              :href="grafanaUrl(row)"
              target="_blank"
              rel="noopener noreferrer"
            >{{ row.type === 'memory' ? '查看内存' : '查看句柄' }}</a>
            <span v-else class="lk-dim">-</span>
          </span>
          <span class="lk-col-annotate">
            <NButton
              v-if="row.is_known"
              class="lk-annotate-btn"
              size="tiny"
              @click="onAnnotate(row)"
            >编辑标注</NButton>
            <NButton
              v-else
              class="lk-annotate-btn lk-annotate-new"
              size="tiny"
              @click="onAnnotate(row)"
            >标注为已知</NButton>
          </span>
          <span class="lk-col-issue">
            <NButton
              v-if="row.is_leak"
              class="lk-issue-btn"
              size="tiny"
              @click="onIssue(row)"
            >Issue</NButton>
            <span v-else class="lk-dim">-</span>
          </span>
        </div>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.lk-inst-body {
  --lk-radius-4: 4px;
  --lk-fs-11: 11px;
  --lk-fs-12: 12px;
  --lk-fs-13: 13px;
  --lk-fw-500: 500;
  --lk-fw-600: 600;
}

.lk-inst-empty {
  padding: 24px;
  text-align: center;
  color: var(--t2);
  font-size: var(--lk-fs-13);
}

.lk-inst-scroll {
  overflow-x: auto;
  max-height: 60vh;
  overflow-y: auto;
}

.lk-inst-head,
.lk-inst-row {
  display: grid;
  grid-template-columns: 70px minmax(160px, 1.4fr) 60px 80px minmax(140px, 1.5fr) 90px 110px 80px;
  align-items: center;
  gap: 0;
  min-width: 860px;
}

.lk-inst-head > span {
  padding: 8px;
  border-bottom: 2px solid var(--bd);
  font-size: var(--lk-fs-12);
  font-weight: var(--lk-fw-600);
  color: var(--t2);
  text-align: left;
}

.lk-inst-row > span {
  padding: 8px;
  border-bottom: 1px solid var(--bd);
  font-size: var(--lk-fs-12);
  min-width: 0;
}

.lk-inst-row-leak {
  background: color-mix(in srgb, var(--r) 4%, transparent);
}

.lk-mono {
  font-family: monospace;
  font-size: var(--lk-fs-12);
}

.lk-col-process {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--c);
}

.lk-process-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.lk-known-badge {
  flex: none;
  padding: 2px 6px;
  border-radius: var(--lk-radius-4);
  font-size: var(--lk-fs-11);
  color: var(--c);
  background: color-mix(in srgb, var(--c) 12%, transparent);
}

.lk-state-leak {
  padding: 2px 6px;
  border-radius: var(--lk-radius-4);
  font-size: var(--lk-fs-11);
  color: var(--r);
  background: color-mix(in srgb, var(--r) 12%, transparent);
}

.lk-state-normal {
  color: var(--t2);
  font-size: var(--lk-fs-11);
}

.lk-col-r {
  font-weight: var(--lk-fw-600);
}

.lk-r-red {
  color: var(--r);
}

.lk-r-yellow {
  color: var(--y);
}

.lk-r-orange {
  color: var(--o);
}

.lk-r-dim {
  color: var(--t2);
}

.lk-col-analysis {
  font-size: var(--lk-fs-11);
  color: var(--t2);
  word-break: break-all;
  max-width: 220px;
}

.lk-grafana-link {
  display: inline-block;
  padding: 2px 10px;
  border-radius: var(--lk-radius-4);
  font-size: var(--lk-fs-12);
  text-decoration: none;
  color: var(--c);
  background: color-mix(in srgb, var(--c) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--c) 30%, transparent);
}

.lk-grafana-link:hover {
  background: color-mix(in srgb, var(--c) 18%, transparent);
}

.lk-dim {
  color: var(--t2);
  font-size: var(--lk-fs-11);
}

.lk-annotate-btn,
.lk-issue-btn {
  --n-font-size: var(--lk-fs-11);
  padding: 2px 8px;
}

.lk-annotate-new {
  --n-text-color: var(--c);
  --n-text-color-hover: var(--c);
  --n-text-color-pressed: var(--c);
  --n-border: 1px solid color-mix(in srgb, var(--c) 35%, transparent);
  --n-border-hover: 1px solid color-mix(in srgb, var(--c) 55%, transparent);
  --n-border-pressed: 1px solid color-mix(in srgb, var(--c) 55%, transparent);
  --n-color: color-mix(in srgb, var(--c) 8%, transparent);
  --n-color-hover: color-mix(in srgb, var(--c) 14%, transparent);
  --n-color-pressed: color-mix(in srgb, var(--c) 18%, transparent);
}
</style>
