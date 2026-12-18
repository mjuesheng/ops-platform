<script setup lang="ts">
/**
 * MySQL 进程诊断面板：迁移自旧 Web_UI/pages/monitor.js 的 renderMysqlProcTab。
 * 自包含组件，挂载即加载 overview；「立即检查」触发逐节点探针日志检查。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { NButton, NDataTable, useMessage } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { checkMysqlMonitor, getMysqlMonitorOverview } from '../../api/monitor';
import type { MysqlMonitorOverview, MysqlProcEnv } from '../../api/monitor';
import { MYSQL_PROC_STATUS_META } from './monitorModel';

interface MysqlRow extends MysqlProcEnv {
  rowKey: string;
}

interface StatusMeta {
  label: string;
  color: string;
}

const FALLBACK_STATUS: StatusMeta = { label: '未就绪', color: 'var(--y)' };

const message = useMessage();

const loading = ref(true);
const checking = ref(false);
const errorText = ref('');
const runAt = ref('');
const envs = shallowRef<MysqlProcEnv[]>([]);
const targets = shallowRef<unknown[]>([]);

let alive = true;
let loadSeq = 0;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const rows = computed<MysqlRow[]>(() =>
  envs.value.map((env) => ({
    ...env,
    rowKey: `${env.cluster_ip ?? ''}|${env.env_name ?? ''}`,
  })),
);

const counts = computed(() => {
  let ok = 0;
  let absent = 0;
  let unknown = 0;
  for (const env of envs.value) {
    if (env.status === 'ok') ok += 1;
    else if (env.status === 'absent') absent += 1;
    else if (env.status === 'unknown') unknown += 1;
  }
  return { ok, absent, unknown };
});

const runAtText = computed(() => (runAt.value ? `最近检查：${runAt.value}` : '尚未执行过检查'));

function formatText(value: string | undefined): string {
  return value || '-';
}

function nodeInfoText(row: MysqlProcEnv): string {
  const hitNodes = Array.isArray(row.hit_nodes) ? row.hit_nodes : [];
  const unknownNodes = Array.isArray(row.unknown_nodes) ? row.unknown_nodes : [];
  if (row.status === 'ok') return hitNodes.join('、');
  if (unknownNodes.length > 0) return `未就绪：${unknownNodes.join('、')}`;
  return `${row.total_nodes} 个节点`;
}

function statusMeta(status: string | undefined): StatusMeta {
  if (status) {
    const meta = MYSQL_PROC_STATUS_META[status];
    if (meta) return meta;
  }
  return FALLBACK_STATUS;
}

const columns = computed<DataTableColumns<MysqlRow>>(() => [
  {
    key: 'cluster_ip',
    title: '环境IP',
    width: 150,
    render: (row) => h('span', { class: 'mp-cell-mono' }, formatText(row.cluster_ip)),
  },
  {
    key: 'env_name',
    title: '环境名称',
    width: 180,
    render: (row) => h('span', { class: 'mp-cell-text' }, formatText(row.env_name)),
  },
  {
    key: 'arch',
    title: '架构',
    width: 90,
    render: (row) => h('span', { class: 'mp-cell-text' }, formatText(row.arch)),
  },
  {
    key: 'status',
    title: 'mysql 进程',
    width: 140,
    render: (row) => {
      const meta = statusMeta(row.status);
      return h('span', { class: 'mp-cell-status', style: { color: meta.color } }, meta.label);
    },
  },
  {
    key: 'hit_nodes',
    title: '命中节点',
    width: 200,
    render: (row) => h('span', { class: 'mp-cell-text' }, nodeInfoText(row)),
  },
  {
    key: 'sample',
    title: '命中样本 / 原因',
    width: 420,
    render: (row) => h('span', { class: 'mp-cell-sample' }, row.sample || row.error_msg || '-'),
  },
]);

function rowKeyOf(row: MysqlRow): string {
  return row.rowKey;
}

function applyOverview(data: MysqlMonitorOverview): void {
  runAt.value = data.run_at ?? '';
  envs.value = Array.isArray(data.envs) ? data.envs : [];
  targets.value = Array.isArray(data.targets) ? data.targets : [];
}

async function loadOverview(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  errorText.value = '';
  try {
    const data = await getMysqlMonitorOverview();
    if (!alive || seq !== loadSeq) return;
    applyOverview(data);
  } catch (err) {
    if (!alive || seq !== loadSeq) return;
    errorText.value = `加载失败: ${errorMessage(err)}`;
  } finally {
    if (alive && seq === loadSeq) loading.value = false;
  }
}

async function runCheck(): Promise<void> {
  if (checking.value) return;
  checking.value = true;
  errorText.value = '';
  loadSeq += 1;
  loading.value = false;
  try {
    const data = await checkMysqlMonitor();
    if (!alive) return;
    const summary = data.summary ?? {};
    const total = summary.total ?? 0;
    const hit = summary.hit ?? 0;
    const text = `检查完成：${total} 个环境，有 mysql ${hit} 个`;
    if (hit > 0) message.warning(text);
    else message.success(text);
    await loadOverview();
  } catch (err) {
    if (!alive) return;
    errorText.value = `检查失败: ${errorMessage(err)}`;
    message.error(errorText.value);
  } finally {
    if (alive) checking.value = false;
  }
}

onMounted(() => {
  void loadOverview();
});

onBeforeUnmount(() => {
  alive = false;
  loadSeq += 1;
});
</script>

<template>
  <div class="mysql-proc-panel">
    <div class="mp-toolbar">
      <NButton id="mp-check-btn" type="primary" :disabled="checking" @click="runCheck">
        立即检查
      </NButton>
      <span id="mp-run-at" class="mp-run-at">{{ runAtText }}</span>
      <span class="mp-hint">
        每天 05:00 自动检查；只检查已在「批量操作 → mysql 进程监控」中部署过的环境
      </span>
    </div>
    <div id="mp-content" class="mp-content">
      <div v-if="loading" class="mp-state">加载中...</div>
      <div v-else-if="checking" class="mp-state">正在逐节点读取探针日志...</div>
      <div v-else-if="errorText" class="mp-state mp-error">{{ errorText }}</div>
      <div v-else-if="envs.length === 0" class="mp-empty">
        <div class="mp-empty-icon">🐬</div>
        <div class="mp-empty-title">暂无 mysql 进程监控数据</div>
        <div class="mp-empty-sub">
          先到「批量操作 → 🐬 mysql 进程监控」勾选环境并发起部署，探针跑起来后这里才会有数据
        </div>
        <div v-if="targets.length > 0" class="mp-empty-targets">
          已部署 {{ targets.length }} 个环境，尚无检查结果
        </div>
      </div>
      <template v-else>
        <div class="mp-summary">
          <span>环境 <b class="mp-count-total">{{ envs.length }}</b></span>
          <span class="mp-count-red">有 mysql 进程 <b>{{ counts.ok }}</b></span>
          <span class="mp-count-green">无 <b>{{ counts.absent }}</b></span>
          <span class="mp-count-yellow">未就绪 <b>{{ counts.unknown }}</b></span>
          <span class="mp-sep">|</span>
          <span>已部署目标 <b class="mp-count-total">{{ targets.length }}</b></span>
        </div>
        <NDataTable
          class="mp-table"
          :columns="columns"
          :data="rows"
          :row-key="rowKeyOf"
          :pagination="false"
          :bordered="false"
          :single-line="false"
          :scroll-x="1200"
          size="small"
        />
      </template>
    </div>
  </div>
</template>

<style scoped>
.mysql-proc-panel {
  --mp-fs-11: 11px;
  --mp-fs-12: 12px;
  --mp-fs-13: 13px;
  --mp-fs-15: 15px;
  --mp-fs-40: 40px;
  --mp-fw-600: 600;
  --mp-radius-10: 10px;
}

.mp-toolbar {
  display: flex;
  gap: 8px;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.mp-run-at {
  color: var(--t2);
  font-size: var(--mp-fs-12);
}

.mp-hint {
  margin-left: auto;
  color: var(--t2);
  font-size: var(--mp-fs-11);
}

.mp-state {
  padding: 40px;
  text-align: center;
  color: var(--t2);
}

.mp-error {
  color: var(--r);
}

.mp-empty {
  padding: 48px 0;
  text-align: center;
}

.mp-empty-icon {
  font-size: var(--mp-fs-40);
  margin-bottom: 12px;
}

.mp-empty-title {
  color: var(--t);
  font-size: var(--mp-fs-15);
  margin-bottom: 8px;
}

.mp-empty-sub {
  color: var(--t2);
  font-size: var(--mp-fs-13);
}

.mp-empty-targets {
  color: var(--t2);
  font-size: var(--mp-fs-12);
  margin-top: 12px;
}

.mp-summary {
  display: flex;
  gap: 18px;
  flex-wrap: wrap;
  padding: 8px 14px;
  margin-bottom: 10px;
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--mp-radius-10);
  font-size: var(--mp-fs-12);
  color: var(--t2);
}

.mp-summary b {
  font-weight: var(--mp-fw-600);
}

.mp-count-total {
  color: var(--t);
}

.mp-count-red {
  color: var(--r);
}

.mp-count-green {
  color: var(--g);
}

.mp-count-yellow {
  color: var(--y);
}

.mp-sep {
  color: var(--t2);
}

.mysql-proc-panel :deep(.n-data-table-th) {
  font-size: var(--mp-fs-12);
  font-weight: var(--mp-fw-600);
}

.mysql-proc-panel :deep(.n-data-table-td) {
  font-size: var(--mp-fs-12);
}

.mysql-proc-panel :deep(.mp-cell-mono) {
  font-family: monospace;
  font-size: var(--mp-fs-12);
}

.mysql-proc-panel :deep(.mp-cell-text) {
  font-size: var(--mp-fs-12);
}

.mysql-proc-panel :deep(.mp-cell-status) {
  font-size: var(--mp-fs-12);
  font-weight: var(--mp-fw-600);
}

.mysql-proc-panel :deep(.mp-cell-sample) {
  display: inline-block;
  max-width: 420px;
  font-family: monospace;
  font-size: var(--mp-fs-11);
  color: var(--t2);
  word-break: break-all;
}
</style>
