<script setup lang="ts">
/**
 * 环境详情弹窗：按环境 IP 加载 /api/hardware/env 并展示集群信息与节点列表（SCP 5 列，其余 7 列），
 * 节点「详情」在当前弹窗内切换到节点硬件详情。替代旧 detail-actions.js 的 showDetailEnvDetail。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import { NButton, NDataTable } from 'naive-ui';
import { X } from 'lucide-vue-next';
import type { EnvRecord } from '../../api/environments';
import { fetchHardwareEnv } from '../../api/environments';
import { buildEnvDetailView, getEnvByIp, type EnvDetailNodeRow } from './envDetailModel';
import NodeHardwarePanel from './NodeHardwarePanel.vue';

const props = defineProps<{
  show: boolean;
  envIp: string;
  envs?: EnvRecord[];
}>();

const emit = defineEmits<{
  'update:show': [value: boolean];
}>();

const dialogRef = useTemplateRef<HTMLDialogElement>('dialogRef');
const loading = ref(false);
const error = ref('');
const detailView = shallowRef<ReturnType<typeof buildEnvDetailView> | null>(null);
const view = ref<'env' | 'hardware'>('env');
const hardwareEsn = ref('');

let requestSeq = 0;
let controller: AbortController | null = null;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function openDialog(): void {
  const dialog = dialogRef.value;
  if (dialog && !dialog.open) dialog.showModal();
}

function closeDialog(): void {
  const dialog = dialogRef.value;
  if (dialog && dialog.open) dialog.close();
}

function close(): void {
  emit('update:show', false);
}

async function loadEnv(): Promise<void> {
  const seq = ++requestSeq;
  controller?.abort();
  loading.value = true;
  error.value = '';
  detailView.value = null;
  view.value = 'env';
  hardwareEsn.value = '';
  controller = new AbortController();
  try {
    const detail = await fetchHardwareEnv(props.envIp, controller.signal);
    if (seq !== requestSeq) return;
    const env =
      getEnvByIp(props.envs ?? [], props.envIp) ?? detail.env;
    detailView.value = buildEnvDetailView(detail, env);
  } catch (err) {
    if (seq !== requestSeq) return;
    error.value = `加载失败: ${errorMessage(err)}`;
  } finally {
    if (seq === requestSeq) loading.value = false;
  }
}

function openHardware(esn: string): void {
  if (!esn || esn === '-') {
    window.showToast?.('该节点无ESN信息', 'error');
    return;
  }
  hardwareEsn.value = esn;
  view.value = 'hardware';
}

const title = computed(() =>
  view.value === 'hardware' ? `节点硬件详情 - ESN: ${hardwareEsn.value}` : '环境详情',
);

const nodeColumns = computed<DataTableColumns<EnvDetailNodeRow>>(() => {
  const columns: DataTableColumns<EnvDetailNodeRow> = [
    { title: '序号', key: 'index', minWidth: 56, align: 'center' },
    { title: '管理IP', key: 'manageIp', minWidth: 110 },
  ];
  if (!detailView.value?.isScp) {
    columns.push({ title: 'ESN', key: 'esn', minWidth: 140 });
  }
  columns.push(
    {
      title: '状态',
      key: 'statusText',
      minWidth: 70,
      render: (row) => {
        if (!row.statusClass) return row.statusText;
        return h('span', { class: ['st', row.statusClass] }, row.statusText);
      },
    },
    { title: '产品版本', key: 'versionText', minWidth: 96 },
    { title: '位置', key: 'locationText', minWidth: 100 },
  );
  if (!detailView.value?.isScp) {
    columns.push({
      title: '操作',
      key: 'actions',
      minWidth: 76,
      render: (row) =>
        h(
          NButton,
          { size: 'small', onClick: () => openHardware(row.esn) },
          { default: () => '详情' },
        ),
    });
  }
  return columns;
});

const nodeRowKey = (row: EnvDetailNodeRow) => row.index;

watch(
  () => props.show,
  (visible) => {
    if (visible) {
      openDialog();
      void loadEnv();
    } else {
      closeDialog();
    }
  },
);

onMounted(() => {
  if (props.show) {
    openDialog();
    void loadEnv();
  }
});

onBeforeUnmount(() => {
  requestSeq++;
  controller?.abort();
  controller = null;
});

watch(
  () => props.envIp,
  (ip) => {
    if (props.show && ip) void loadEnv();
  },
);
</script>

<template>
  <dialog
    id="env-detail-modal"
    ref="dialogRef"
    class="env-detail-dialog"
    aria-label="环境详情"
    @cancel.prevent="close"
  >
    <header class="env-detail-head">
      <h2 class="env-detail-title">{{ title }}</h2>
      <button type="button" class="env-detail-close" aria-label="关闭" @click="close">
        <X :size="16" aria-hidden="true" />
      </button>
    </header>

    <div class="env-detail-body">
      <p v-if="loading" class="env-detail-loading" role="status">加载中...</p>
      <p v-else-if="error" class="env-detail-error">{{ error }}</p>
      <NodeHardwarePanel v-else-if="view === 'hardware'" :esn="hardwareEsn" />
      <template v-else-if="detailView">
        <h4 class="env-detail-heading">集群信息</h4>
        <dl class="env-detail-grid">
          <div v-for="row in detailView.clusterFields" :key="row.label" class="env-detail-item">
            <dt>{{ row.label }}</dt>
            <dd>{{ row.value }}</dd>
          </div>
          <div v-if="detailView.logServerIp" class="env-detail-item">
            <dt>日志服务器</dt>
            <dd>{{ detailView.logServerIp }}</dd>
          </div>
        </dl>

        <p v-if="detailView.nodes.length === 0" class="env-detail-empty">暂无节点信息</p>
        <section v-else class="env-detail-nodes">
          <h4 class="env-detail-heading">节点列表 ({{ detailView.nodes.length }}个)</h4>
          <div class="env-detail-node-scroll">
            <NDataTable
              size="small"
              :bordered="false"
              :columns="nodeColumns"
              :data="detailView.nodes"
              :row-key="nodeRowKey"
              :pagination="false"
            />
          </div>
        </section>
      </template>
    </div>
  </dialog>
</template>

<style scoped>
.env-detail-dialog {
  box-sizing: border-box;
  width: min(800px, 95vw);
  max-width: min(800px, 95vw);
  max-height: 85vh;
  padding: 24px;
  border: 1px solid var(--bd);
  border-radius: var(--platform-radius, 6px);
  background: var(--surface-solid);
  color: var(--t1);
  overflow: auto;
}
.env-detail-dialog::backdrop {
  background: var(--overlay);
}
.env-detail-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 20px;
}
.env-detail-title {
  margin: 0;
  font-size: var(--env-heading-font, 16px);
  font-weight: var(--fw-semibold, 600);
}
.env-detail-close {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--radius, 6px);
  background: transparent;
  color: var(--t2);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease;
}
.env-detail-close:hover {
  background: var(--hover-bg);
  color: var(--t1);
}
.env-detail-close:focus-visible {
  outline: 2px solid var(--c);
  outline-offset: 1px;
}
.env-detail-body {
  min-width: 0;
}
.env-detail-loading,
.env-detail-error,
.env-detail-empty {
  margin: 0;
  font-size: var(--env-caption-font, 12px);
}
.env-detail-error {
  color: var(--r);
}
.env-detail-heading {
  margin: 0 0 12px;
  color: var(--c);
  font-size: var(--env-section-font, 13px);
  font-weight: var(--fw-semibold, 600);
}
.env-detail-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 16px;
  margin: 0 0 24px;
}
.env-detail-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  margin: 0;
}
.env-detail-item dt {
  color: var(--t2);
  font-size: var(--env-caption-font, 11px);
  text-transform: uppercase;
}
.env-detail-item dd {
  margin: 0;
  padding: 8px 12px;
  border-radius: var(--platform-radius, 6px);
  background: var(--surface-2);
  font-size: var(--env-list-font, 13px);
  overflow-wrap: anywhere;
}
.env-detail-nodes {
  margin-top: 24px;
}
.env-detail-node-scroll {
  max-height: 300px;
  overflow-y: auto;
}
</style>
