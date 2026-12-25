<script setup lang="ts">
/**
 * 环境详情右侧抽屉：ACG 环境走本地字段渲染，其余环境并发加载硬件详情、节点与已导入节点。
 * 对应旧 Web_UI/pages/environments.js openEnvDrawer / renderEnvDrawerSummary /
 * renderAcgEnvDrawer / renderEnvDrawerNodes / openEnvDrawerHardware 等。
 */
import { computed, h, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import { NButton, NDataTable } from 'naive-ui';
import { Server, X } from 'lucide-vue-next';
import { fetchEnvironmentNodes, fetchHardwareEnv, fetchImportedNodes } from '../../api/environments';
import type { EnvNodeRecord, EnvRecord, HardwareEnvDetail } from '../../api/environments';
import { isAcgEnv, nodeStatusLabel, normalizeProductName } from './environmentsModel';

const props = defineProps<{
  env: EnvRecord | null;
  open: boolean;
  acgProduct?: boolean;
}>();

const emit = defineEmits<{
  close: [];
  edit: [env: EnvRecord];
  probe: [env: EnvRecord];
  upgrade: [env: EnvRecord];
}>();

const REQUEST_TIMEOUT_MS = 10000;

interface FieldRow {
  label: string;
  value: string;
}

interface NodeRow {
  key: string;
  manageIp: string;
  typeText: string;
  modelText: string;
  statusText: string;
  versionText: string;
  locationText: string;
  esnText: string;
  hardwareEsn: string;
}

interface AcgNodeRow {
  key: string;
  ip: string;
}

const dialogRef = ref<HTMLDialogElement | null>(null);
const hardwarePanelRef = ref<HTMLElement | null>(null);
const hardwareContentRef = ref<HTMLElement | null>(null);

const detail = ref<HardwareEnvDetail>({});
const detailFailed = ref(false);
const nodeLoading = ref(false);
const nodeFailed = ref(false);
const nodeReady = ref(false);
const nodeTotal = ref(0);
const nodeImportedSubset = ref(false);
const displayNodes = ref<EnvNodeRecord[]>([]);
const hardwareNodes = ref<EnvNodeRecord[]>([]);
const hardwareVisible = ref(false);

let controller: AbortController | null = null;
let timeoutTimer: number | undefined;
let requestSeq = 0;

function textOf(value: unknown): string {
  return value === null || value === undefined ? '' : String(value);
}

function cellText(value: unknown): string {
  return value === null || value === undefined ? '—' : String(value);
}

function orValue(first: unknown, second: unknown): unknown {
  return first ? first : second;
}

function recordOf(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

const isAcg = computed(
  () => props.env !== null && (isAcgEnv(props.env) || props.acgProduct === true),
);
const isScp = computed(() => normalizeProductName(props.env?.product) === 'SCP');

const identity = computed<{ title: string; address: string }>(() => {
  const env = props.env;
  if (!env) return { title: '', address: '' };
  if (isAcg.value) {
    const title = textOf(env.display_name) || textOf(env.cluster_ip) || 'ACG 环境';
    const address = textOf(env.cluster_ip);
    return { title, address: address && address !== title ? address : '' };
  }
  const address = textOf(env.cluster_ip) || textOf(env.manage_ip);
  const title =
    textOf(env.env_name) || textOf(env.display_name) || address || '单节点';
  return { title, address: address && address !== title ? address : '' };
});

function toFieldRows(rows: [string, unknown][]): FieldRow[] {
  return rows
    .filter(([, value]) => value !== null && value !== undefined && value !== '' && value !== '-')
    .map(([label, value]) => ({ label, value: String(value) }));
}

const acgFields = computed<FieldRow[]>(() => {
  const env = props.env;
  if (!env || !isAcg.value) return [];
  const probeStatus = env.probe_status;
  const rows: [string, unknown][] = [
    ['环境地址', env.cluster_ip],
    ['产品', 'ACG&SKE'],
    ['状态', env.status],
    ['版本', env.version],
    ['架构', env.arch],
    ['环境类型', env.env_type === 'SINGLE' ? '单节点' : '集群'],
    ['类型', env.category],
    ['节点数量', env.node_count],
    ['使用人', env.user_info],
    ['维护人', env.maintainer],
    ['用途', env.purpose],
    ['日志服务器', env.log_server_ip],
    ['探活结果', probeStatus === 'online' ? '在线' : probeStatus === 'offline' ? '离线' : '未探活'],
    ['探活时间', env.probe_at],
    ['探活错误', env.probe_error],
    ['更新时间', env.update_time],
  ];
  return toFieldRows(rows);
});

const summaryFields = computed<FieldRow[]>(() => {
  const env = props.env;
  if (!env || isAcg.value) return [];
  const detailVal = detail.value ?? {};
  const cluster = recordOf(detailVal.cluster);
  const info = recordOf(detailVal.env);
  const envVersion = env.version;
  const rows: [string, unknown][] = [
    ['环境地址', orValue(env.cluster_ip, env.manage_ip)],
    ['产品', normalizeProductName(orValue(env.product, cluster.product))],
    ['状态', orValue(env.status, cluster.cluster_status)],
    ['版本', orValue(env.version, cluster.solutions_version)],
    ['环境类型', env.env_type === 'SINGLE' ? '单节点' : orValue(cluster.env_type, env.env_type)],
    ['架构', orValue(env.arch, cluster.arch)],
    ['使用人', orValue(env.user_info, cluster.user_info)],
    ['分组', orValue(env.group_info, cluster.group_info)],
    ['位置', orValue(env.location, cluster.location)],
    ['节点数量', cluster.node_count],
    ['节点健康', orValue(env.node_health, detailVal.node_health)],
    [
      '监控采集',
      Number(env.monitor_node_count) > 0
        ? `已采集（${env.monitor_node_count} 个节点）`
        : '未采集',
    ],
    ['日志服务器', orValue(env.log_server_ip, info.log_server_ip)],
    ['用途', orValue(env.purpose, cluster.purpose)],
    ['备注', orValue(env.remark, cluster.remark)],
    ['解决方案', cluster.solutions],
    ['解决方案版本', cluster.solutions_version !== envVersion ? cluster.solutions_version : ''],
    ['组件类型', cluster.component_type],
    ['创建时间', cluster.create_time],
    ['更新时间', cluster.update_time],
  ];
  return toFieldRows(rows);
});

function parseAcgNodeIps(env: EnvRecord | null): string[] {
  try {
    const value = env?.node_ips;
    if (Array.isArray(value)) {
      const list: unknown[] = value;
      return list.filter((item) => Boolean(item)).map((item) => String(item));
    }
    if (typeof value === 'string' && value.trim()) {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed)) {
        const list: unknown[] = parsed;
        return list.filter((item) => Boolean(item)).map((item) => String(item));
      }
    }
  } catch {
    return [];
  }
  return [];
}

const acgNodeRows = computed<AcgNodeRow[]>(() =>
  parseAcgNodeIps(props.env).map((ip, index) => ({ key: `${index}-${ip}`, ip })),
);

const acgRowKey = (row: AcgNodeRow) => row.key;

const acgNodeColumns: DataTableColumns<AcgNodeRow> = [
  { title: '节点 IP', key: 'ip', className: 'env-node-ip', minWidth: 160 },
];

const nodeRows = computed<NodeRow[]>(() => {
  const env = props.env;
  if (!env || isAcg.value) return [];
  const hardwareByIp = new Map<string, EnvNodeRecord>();
  for (const hardware of hardwareNodes.value) {
    const ip = textOf(hardware.manage_ip);
    if (ip) hardwareByIp.set(ip, hardware);
  }
  const rows: NodeRow[] = [];
  for (const node of displayNodes.value) {
    const ip = textOf(node.manage_ip);
    const hardware: EnvNodeRecord = hardwareByIp.get(ip) ?? {};
    const joinedName = [node.brand, node.model].filter(Boolean).join(' ');
    const modelName: unknown = joinedName || hardware.model;
    const rawStatus = hardware.status || node.status;
    const statusText = rawStatus ? nodeStatusLabel(String(rawStatus)) : rawStatus;
    const rawEsn = node.esn || hardware.esn;
    const hardwareEsn = rawEsn !== null && rawEsn !== undefined && rawEsn !== '-' && rawEsn !== ''
      ? String(rawEsn)
      : '';
    rows.push({
      key: `${textOf(node.node_id)}-${ip}-${rows.length}`,
      manageIp: cellText(node.manage_ip),
      typeText: cellText(node.is_virtual ? '虚拟节点' : node.node_type),
      modelText: cellText(modelName),
      statusText: cellText(statusText),
      versionText: cellText(hardware.product_version || node.product_version),
      locationText: cellText(hardware.location || node.location),
      esnText: cellText(rawEsn),
      hardwareEsn,
    });
  }
  return rows;
});

const nodeRowKey = (row: NodeRow) => row.key;

function openHardware(esn: string) {
  void loadHardware(esn);
}

async function loadHardware(esn: string) {
  hardwareVisible.value = true;
  await nextTick();
  const content = hardwareContentRef.value;
  if (!content) return;
  const next = document.createElement('div');
  content.replaceChildren(next);
  const showNodeHardware = (
    window as unknown as {
      showNodeHardware?: (esn: string, view?: { content?: HTMLElement }) => void;
    }
  ).showNodeHardware;
  showNodeHardware?.(esn, { content: next });
  hardwarePanelRef.value?.scrollIntoView?.({ block: 'nearest' });
}

const nodeColumns = computed<DataTableColumns<NodeRow>>(() => {
  const columns: DataTableColumns<NodeRow> = [
    { title: '管理 IP', key: 'manageIp', minWidth: 110 },
    { title: '类型', key: 'typeText', minWidth: 76 },
    { title: '品牌型号', key: 'modelText', minWidth: 120 },
    { title: '状态', key: 'statusText', minWidth: 64 },
    { title: '版本', key: 'versionText', minWidth: 96 },
    { title: '位置', key: 'locationText', minWidth: 100 },
    { title: 'ESN', key: 'esnText', minWidth: 140, className: 'env-node-ip' },
  ];
  if (!isScp.value) {
    columns.push({
      title: '操作',
      key: 'actions',
      minWidth: 88,
      render: (row) =>
        row.hardwareEsn
          ? h(
              NButton,
              { size: 'small', onClick: () => openHardware(row.hardwareEsn) },
              { default: () => '硬件详情' },
            )
          : '—',
    });
  }
  return columns;
});

const nodeScrollX = computed(() => (isScp.value ? 700 : 780));

const nodeCountText = computed(() => {
  if (!props.env || isAcg.value) return '';
  if (!nodeReady.value || nodeLoading.value || nodeFailed.value) return '';
  if (nodeTotal.value === 0) return '';
  return nodeImportedSubset.value
    ? `已导入 ${displayNodes.value.length} / ${nodeTotal.value} 个节点`
    : `共 ${nodeTotal.value} 个`;
});

function resetState() {
  detail.value = {};
  detailFailed.value = false;
  nodeLoading.value = false;
  nodeFailed.value = false;
  nodeReady.value = false;
  nodeTotal.value = 0;
  nodeImportedSubset.value = false;
  displayNodes.value = [];
  hardwareNodes.value = [];
  hardwareVisible.value = false;
  hardwareContentRef.value?.replaceChildren();
}

function cancelLoad() {
  requestSeq += 1;
  controller?.abort();
  controller = null;
  if (timeoutTimer !== undefined) {
    window.clearTimeout(timeoutTimer);
    timeoutTimer = undefined;
  }
}

async function load(env: EnvRecord) {
  cancelLoad();
  const request = ++requestSeq;
  resetState();
  if (isAcg.value) return;

  const address = textOf(env.cluster_ip) || textOf(env.manage_ip);
  const envType = env.env_type;
  const key =
    textOf(env.env_key) ||
    (env.cluster_ip && envType !== 'SINGLE' ? `cluster-${textOf(env.cluster_ip)}` : '');

  nodeLoading.value = true;
  const ctrl = new AbortController();
  controller = ctrl;
  const signal = ctrl.signal;
  const timer = window.setTimeout(() => {
    ctrl.abort();
  }, REQUEST_TIMEOUT_MS);
  timeoutTimer = timer;

  const detailPromise: Promise<HardwareEnvDetail> =
    address && envType !== 'SINGLE'
      ? fetchHardwareEnv(address, signal)
      : Promise.resolve({});
  const nodesPromise: Promise<{ nodes?: EnvNodeRecord[] }> = key
    ? fetchEnvironmentNodes(key, signal)
    : Promise.resolve({});
  const importedPromise: Promise<{ node_ids?: number[] }> = key
    ? fetchImportedNodes(key, signal)
    : Promise.resolve({});

  const [detailResult, nodesResult, importedResult] = await Promise.allSettled([
    detailPromise,
    nodesPromise,
    importedPromise,
  ]);

  if (timeoutTimer === timer) {
    window.clearTimeout(timer);
    timeoutTimer = undefined;
  }
  if (controller === ctrl) controller = null;
  if (request !== requestSeq || !props.open) return;

  const detailValue = detailResult.status === 'fulfilled' ? detailResult.value : undefined;
  detailFailed.value = detailResult.status === 'rejected';
  detail.value = detailValue ?? {};

  const nodesValue = nodesResult.status === 'fulfilled' ? nodesResult.value : undefined;
  const fallback = Array.isArray(detail.value.nodes) ? detail.value.nodes : null;
  const allNodes = Array.isArray(nodesValue?.nodes) ? nodesValue.nodes : fallback;

  nodeLoading.value = false;
  if (!allNodes) {
    nodeFailed.value = true;
    return;
  }

  const importedValue = importedResult.status === 'fulfilled' ? importedResult.value : undefined;
  const importedIds = Array.isArray(importedValue?.node_ids) ? importedValue.node_ids : [];
  const selected = new Set(importedIds.map(Number));
  const imported = selected.size > 0
    ? allNodes.filter((node) => selected.has(Number(node.node_id)))
    : [];
  const nodes = imported.length > 0 ? imported : allNodes;
  nodeTotal.value = allNodes.length;
  nodeImportedSubset.value = imported.length > 0 && imported.length < allNodes.length;
  displayNodes.value = nodes;
  nodeReady.value = true;
}

function retry() {
  if (props.open && props.env) void load(props.env);
}

function requestClose() {
  emit('close');
}

function onBackdropClick(event: MouseEvent) {
  if (event.target === dialogRef.value) requestClose();
}

function emitAction(action: 'edit' | 'probe' | 'upgrade') {
  const env = props.env;
  if (!env) return;
  if (action === 'edit') emit('edit', env);
  else if (action === 'probe') emit('probe', env);
  else emit('upgrade', env);
}

function syncOpen() {
  const el = dialogRef.value;
  if (!el) return;
  if (props.open) {
    if (!el.open) el.showModal();
  } else if (el.open) {
    el.close();
  }
}

onMounted(() => {
  syncOpen();
  if (props.open && props.env) void load(props.env);
});

watch(
  () => [props.open, props.env] as const,
  ([open, env]) => {
    if (!open) {
      cancelLoad();
      syncOpen();
      return;
    }
    syncOpen();
    if (env) void load(env);
    else cancelLoad();
  },
  { flush: 'post' },
);

onBeforeUnmount(() => {
  cancelLoad();
  const el = dialogRef.value;
  if (el?.open) el.close();
});
</script>

<template>
  <dialog
    ref="dialogRef"
    id="env-detail-drawer"
    class="env-detail-drawer env-drawer-frame"
    aria-label="环境详情"
    @cancel.prevent="requestClose"
    @click="onBackdropClick"
  >
    <header class="env-drawer-header">
      <div class="env-drawer-identity">
        <span class="env-drawer-icon" aria-hidden="true">
          <Server :size="16" />
        </span>
        <div class="env-drawer-identity-text">
          <h2 id="env-drawer-name">{{ identity.title }}</h2>
          <p id="env-drawer-address">{{ identity.address }}</p>
        </div>
      </div>
      <button
        type="button"
        class="env-drawer-close"
        aria-label="关闭"
        @click="requestClose"
      >
        <X :size="16" aria-hidden="true" />
      </button>
    </header>

    <div class="env-drawer-body">
      <template v-if="isAcg">
        <section class="env-drawer-section">
          <h3>基本信息</h3>
          <dl class="env-drawer-fields">
            <div v-for="row in acgFields" :key="row.label" class="env-drawer-field">
              <dt>{{ row.label }}</dt>
              <dd>{{ row.value }}</dd>
            </div>
          </dl>
        </section>

        <section class="env-drawer-section">
          <div class="env-drawer-section-head">
            <h3>节点清单</h3>
            <span class="env-drawer-node-count">共 {{ acgNodeRows.length }} 个</span>
          </div>
          <div class="env-drawer-nodes">
            <p v-if="acgNodeRows.length === 0" class="env-drawer-empty">
              暂无节点信息，请先探活
            </p>
            <div v-else class="env-drawer-table-scroll">
              <NDataTable
                class="env-drawer-node-table"
                size="small"
                :bordered="false"
                :columns="acgNodeColumns"
                :data="acgNodeRows"
                :row-key="acgRowKey"
                :pagination="false"
              />
            </div>
          </div>
        </section>

        <section class="env-drawer-section">
          <h3>操作</h3>
          <div class="env-drawer-actions">
            <NButton size="small" type="primary" @click="emitAction('edit')">编辑环境</NButton>
            <NButton size="small" @click="emitAction('probe')">探活</NButton>
            <NButton size="small" @click="emitAction('upgrade')">升级</NButton>
          </div>
        </section>
      </template>

      <template v-else-if="props.env">
        <section class="env-drawer-section">
          <h3>基本信息</h3>
          <dl class="env-drawer-fields">
            <div v-for="row in summaryFields" :key="row.label" class="env-drawer-field">
              <dt>{{ row.label }}</dt>
              <dd>{{ row.value }}</dd>
            </div>
          </dl>
          <p v-if="detailFailed" class="env-drawer-note" role="status">
            暂时无法读取补充信息，已显示列表中的数据。
          </p>
        </section>

        <section class="env-drawer-section">
          <div class="env-drawer-section-head">
            <h3>节点清单</h3>
            <span class="env-drawer-node-count">{{ nodeCountText }}</span>
          </div>
          <div class="env-drawer-nodes">
            <p v-if="nodeLoading" class="env-drawer-loading" role="status">加载节点中...</p>
            <template v-else-if="nodeFailed">
              <p class="env-drawer-note" role="status">节点信息暂时无法读取。</p>
              <NButton size="small" @click="retry">重试</NButton>
            </template>
            <p v-else-if="nodeRows.length === 0" class="env-drawer-empty">暂无节点信息</p>
            <div v-else class="env-drawer-table-scroll">
              <NDataTable
                class="env-drawer-node-table"
                size="small"
                :bordered="false"
                :columns="nodeColumns"
                :data="nodeRows"
                :row-key="nodeRowKey"
                :pagination="false"
                :scroll-x="nodeScrollX"
              />
            </div>
          </div>
        </section>

        <section
          v-show="hardwareVisible"
          ref="hardwarePanelRef"
          class="env-drawer-section env-drawer-hardware"
        >
          <h3>节点硬件详情</h3>
          <div ref="hardwareContentRef" class="env-drawer-hardware-content"></div>
        </section>
      </template>
    </div>
  </dialog>
</template>

<style scoped>
.env-detail-drawer {
  box-sizing: border-box;
  width: min(680px, 100vw);
  max-width: 100vw;
  height: 100%;
  max-height: 100%;
  position: fixed;
  inset: 0 0 0 auto;
  margin: 0;
  padding: 0;
  border: 0;
  border-inline-start: 1px solid var(--bd);
  background: var(--surface-solid);
  color: var(--t1);
  box-shadow: -12px 0 32px var(--shadow);
  overflow: hidden;
}
.env-detail-drawer:not([open]) {
  display: none;
}
.env-detail-drawer::backdrop {
  background: var(--overlay);
}
.env-detail-drawer[open] {
  animation: env-drawer-enter 160ms ease-out;
}
@keyframes env-drawer-enter {
  from {
    transform: translateX(24px);
    opacity: 0;
  }
  to {
    transform: translateX(0);
    opacity: 1;
  }
}
.env-drawer-frame {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.env-drawer-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: var(--console-dialog-section-space, 12px) var(--console-dialog-gutter, 20px);
  border-bottom: 1px solid var(--bd);
  background: var(--surface-2);
}
.env-drawer-identity {
  display: flex;
  align-items: center;
  gap: 11px;
  min-width: 0;
}
.env-drawer-identity-text {
  min-width: 0;
}
.env-drawer-close {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: var(--platform-radius, 6px);
  background: transparent;
  color: var(--t2);
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.1s ease;
}
.env-drawer-close:hover {
  background: var(--hover-bg);
  color: var(--t1);
}
.env-drawer-close:active {
  background: var(--env-press-bg);
  color: var(--t1);
  transform: translateY(1px);
}
.env-drawer-close:focus-visible {
  outline: 2px solid var(--c);
  outline-offset: 1px;
}
.env-drawer-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: var(--platform-radius, 6px);
  background: var(--surface-2);
  color: var(--c);
}
.env-drawer-header h2 {
  margin: 0;
  color: var(--t1);
  font-size: var(--env-heading-font, 16px);
  font-weight: var(--fw-semibold, 600);
  overflow-wrap: anywhere;
}
.env-drawer-header p {
  margin: 2px 0 0;
  overflow-wrap: anywhere;
}
.env-drawer-header p:empty {
  display: none;
}
.env-drawer-header p,
.env-drawer-node-count,
.env-drawer-note,
.env-drawer-loading,
.env-drawer-empty {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
}
.env-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: var(--console-dialog-gutter, 20px);
  overflow: auto;
  overscroll-behavior: contain;
}
.env-drawer-section + .env-drawer-section {
  margin-top: 20px;
  border-top: 1px solid var(--row-border, var(--bd));
  padding-top: 16px;
}
.env-drawer-section h3 {
  margin: 0 0 10px;
  color: var(--t1);
  font-size: var(--env-section-font, 13px);
  font-weight: var(--fw-semibold, 600);
}
.env-drawer-section-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 12px;
}
.env-drawer-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  margin: 0;
  gap: 10px 16px;
}
.env-drawer-fields > div {
  padding: 9px 10px;
  border-radius: var(--platform-radius, 6px);
  background: var(--surface-2);
}
.env-drawer-fields dt {
  margin-bottom: 3px;
  color: var(--t2);
  font-size: var(--env-caption-font, 11px);
}
.env-drawer-fields dd {
  margin: 0;
  color: var(--t1);
  font-size: var(--env-list-font, 12px);
  overflow-wrap: anywhere;
}
.env-drawer-nodes {
  margin-top: 8px;
}
.env-drawer-table-scroll {
  max-width: 100%;
  overflow-x: auto;
}
.env-drawer-node-table {
  width: 100%;
  font-size: var(--env-caption-font, 12px);
}
.env-drawer-note {
  margin: 8px 0 0;
}
.env-drawer-empty,
.env-drawer-loading {
  margin: 8px 0 0;
}
.env-drawer-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.env-drawer-hardware-content {
  margin-top: 8px;
}
:deep(.env-node-ip) {
  font-variant-numeric: tabular-nums;
}
@media (max-width: 480px) {
  .env-drawer-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
