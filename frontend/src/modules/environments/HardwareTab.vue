<script setup lang="ts">
/**
 * 环境管理 · 硬件配件 tab：按环境分组展示各节点导入的硬件配置。
 * 行为对齐旧 renderEnvHardwareTab / renderHw*Rows：子标签切换、防抖过滤、刷新。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { VNode } from 'vue';
import { NButton, NDataTable } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import { RefreshCw } from 'lucide-vue-next';
import { fetchEnvList, fetchHardwareSummary } from '../../api/environments';
import {
  groupHardwareRows,
  hwCpuSummary,
  hwDiskSummary,
  hwHbaSummary,
  hwMatchesFilter,
  hwMemorySummary,
  hwNicSummary,
  hwNodeIp,
  hwNodeStatus,
  normalizeHardwareRows,
  type HardwareEnvGroup,
  type HardwareRow,
} from './hardwareModel';
import { formatCapacityGb } from './environmentsModel';

const SUB_TABS = [
  { key: 'nic', label: '网卡' },
  { key: 'cpu', label: 'CPU' },
  { key: 'memory', label: '内存' },
  { key: 'hba', label: 'HBA 卡' },
  { key: 'disk', label: '磁盘' },
] as const;

type HwSubTab = (typeof SUB_TABS)[number]['key'];

interface HardwareTableRow {
  key: string;
  envFirst: boolean;
  envName: string;
  clusterIp: string;
  envPurpose: string;
  node: HardwareRow;
}

const rows = shallowRef<HardwareRow[]>([]);
const loading = ref(true);
const errorText = ref('');
const subTab = ref<HwSubTab>('nic');
const filterInput = ref('');
const filter = ref('');

let alive = true;
let loadRequest = 0;
let filterTimer: number | undefined;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const filteredRows = computed<HardwareRow[]>(() => rows.value.filter((row) => hwMatchesFilter(row, filter.value)));

const groups = computed<HardwareEnvGroup[]>(() => groupHardwareRows(filteredRows.value));

const envCount = computed(() => groups.value.length);
const nodeCount = computed(() => filteredRows.value.length);

const tableRows = computed<HardwareTableRow[]>(() => {
  const out: HardwareTableRow[] = [];
  groups.value.forEach((group, groupIndex) => {
    group.rows.forEach((node, rowIndex) => {
      out.push({
        key: `${groupIndex}:${group.key}:${rowIndex}`,
        envFirst: rowIndex === 0,
        envName: group.env_name,
        clusterIp: group.cluster_ip,
        envPurpose: group.env_purpose,
        node,
      });
    });
  });
  return out;
});

function openEnvDetail(clusterIp: string) {
  const ip = clusterIp.trim();
  if (!ip) return;
  const router = window.ConsoleRouter;
  if (router && typeof router.go === 'function') {
    router.go('env-detail', { clusterIp: encodeURIComponent(ip) });
  }
}

function renderEnvCell(row: HardwareTableRow) {
  if (!row.envFirst) return '';
  const children: VNode[] = [
    h(
      'a',
      {
        class: 'env-link',
        href: '#',
        onClick: (event: MouseEvent) => {
          event.preventDefault();
          openEnvDetail(row.clusterIp);
        },
      },
      row.envName || '-',
    ),
    h('div', { class: 'hw-env-ip' }, ['IP ', h('span', { class: 'mono' }, row.clusterIp || '-')]),
  ];
  if (row.envPurpose) children.push(h('div', { class: 'hw-env-purpose' }, row.envPurpose));
  return h('div', children);
}

function renderNodeCell(row: HardwareTableRow) {
  const children: VNode[] = [h('span', { class: 'hw-node-ip mono' }, hwNodeIp(row.node))];
  if (row.node.model) children.push(h('div', { class: 'hw-node-model' }, row.node.model));
  return h('div', children);
}

function renderStatusCell(row: HardwareTableRow) {
  const status = hwNodeStatus(row.node);
  return h('span', {
    class: status.className ? ['hw-node-status', status.className] : 'hw-node-status',
  }, status.label);
}

function renderNicCell(row: HardwareTableRow) {
  const groupsOfNic = hwNicSummary(row.node.nics);
  if (groupsOfNic.length === 0) return '-';
  return h('div', groupsOfNic.map((group) => h(
    'span',
    { key: group.key, class: ['hw-nic-group', group.className] },
    [
      h('span', { class: 'hw-nic-label' }, group.label),
      h('span', { class: 'hw-nic-count' }, `${group.count} 张`),
      h('span', { class: 'hw-nic-models' }, group.models.map((item) => `${item.model} ×${item.count}`).join('，')),
    ],
  )));
}

function renderCpuModels(row: HardwareTableRow) {
  const summary = hwCpuSummary(row.node.cpus);
  if (summary.lines.length === 0) return '-';
  return h('div', summary.lines.map((line) => h(
    'div',
    { key: line.model },
    `${line.model} ×${line.count} (${line.cores} 核)`,
  )));
}

function renderMemoryModels(row: HardwareTableRow) {
  const summary = hwMemorySummary(row.node.mems);
  if (summary.lines.length === 0) return '-';
  return h('div', summary.lines.map((line) => h('div', { key: line.model }, `${line.model} ×${line.count}`)));
}

function renderHbaModels(row: HardwareTableRow) {
  const summary = hwHbaSummary(row.node.hbas);
  if (summary.lines.length === 0) return '-';
  return h('div', summary.lines.map((line) => h('div', { key: line.model }, `${line.model} ×${line.count}`)));
}

function renderDiskGroups(row: HardwareTableRow) {
  const summary = hwDiskSummary(row.node.disks);
  if (summary.length === 0) return '-';
  return h('div', summary.map((group) => h(
    'div',
    { key: `${group.type}|${group.model}`, class: 'hw-disk-group' },
    [
      h('span', { class: 'hw-disk-type' }, group.type),
      h('span', null, `${group.model} ×${group.count}`),
      h('span', { class: 'hw-disk-cap' }, group.capDisplay),
    ],
  )));
}

function configColumns(current: HwSubTab): DataTableColumns<HardwareTableRow> {
  switch (current) {
    case 'nic':
      return [{
        title: '网卡配置（按速率分组）',
        key: 'hw-nic',
        className: 'hw-nic-cell',
        render: renderNicCell,
      }];
    case 'cpu':
      return [
        { title: 'CPU 型号', key: 'hw-cpu-models', render: renderCpuModels },
        { title: '颗数', key: 'hw-cpu-count', render: (row) => String(hwCpuSummary(row.node.cpus).totalCpus) },
        { title: '核数', key: 'hw-cpu-cores', render: (row) => String(hwCpuSummary(row.node.cpus).totalCores) },
      ];
    case 'memory':
      return [
        { title: '内存型号', key: 'hw-mem-models', render: renderMemoryModels },
        {
          title: '总容量',
          key: 'hw-mem-total',
          render: (row) => formatCapacityGb(hwMemorySummary(row.node.mems).totalGb),
        },
      ];
    case 'hba':
      return [
        { title: 'HBA 型号', key: 'hw-hba-models', render: renderHbaModels },
        { title: '总数', key: 'hw-hba-total', render: (row) => String(hwHbaSummary(row.node.hbas).total) },
      ];
    case 'disk':
      return [{
        title: '磁盘配置（按类型分组）',
        key: 'hw-disk',
        className: 'hw-disk-cell',
        render: renderDiskGroups,
      }];
  }
}

const columns = computed<DataTableColumns<HardwareTableRow>>(() => [
  { title: '环境', key: 'env', className: 'col-env', render: renderEnvCell },
  { title: '节点 IP / 型号', key: 'node', className: 'col-node', render: renderNodeCell },
  { title: '状态', key: 'status', className: 'col-node-status', render: renderStatusCell },
  ...configColumns(subTab.value),
]);

function rowKey(row: HardwareTableRow): string {
  return row.key;
}

function switchSubTab(next: HwSubTab) {
  subTab.value = next;
}

function onFilterInput(event: Event) {
  const target = event.target as HTMLInputElement | null;
  filterInput.value = target ? target.value : '';
}

watch(filterInput, (value) => {
  if (filterTimer !== undefined) window.clearTimeout(filterTimer);
  filterTimer = window.setTimeout(() => {
    filterTimer = undefined;
    filter.value = value.trim();
  }, 300);
});

async function loadData() {
  const request = ++loadRequest;
  loading.value = true;
  errorText.value = '';
  try {
    const envs = await fetchEnvList();
    if (!alive || request !== loadRequest) return;
    const ips = envs
      .map((env) => (env.cluster_ip === null || env.cluster_ip === undefined ? '' : String(env.cluster_ip).trim()))
      .filter(Boolean);
    if (ips.length === 0) {
      rows.value = [];
      return;
    }
    const summary = await fetchHardwareSummary(ips);
    if (!alive || request !== loadRequest) return;
    rows.value = normalizeHardwareRows(summary, envs);
  } catch (error) {
    if (!alive || request !== loadRequest) return;
    rows.value = [];
    errorText.value = `加载失败: ${errorMessage(error)}`;
  } finally {
    if (alive && request === loadRequest) loading.value = false;
  }
}

function reload() {
  void loadData();
}

onMounted(() => {
  void loadData();
});

onBeforeUnmount(() => {
  alive = false;
  loadRequest++;
  if (filterTimer !== undefined) {
    window.clearTimeout(filterTimer);
    filterTimer = undefined;
  }
});
</script>

<template>
  <div class="env-tab-panel env-hardware-tab">
    <div class="hw-compare-wrap">
      <div class="hw-compare-toolbar">
        <div id="hw-sub-tabs" class="hw-sub-tabs">
          <button
            v-for="tab in SUB_TABS"
            :key="tab.key"
            type="button"
            class="hw-sub-tab-btn"
            :class="{ active: subTab === tab.key }"
            :aria-pressed="subTab === tab.key"
            :data-sub="tab.key"
            @click="switchSubTab(tab.key)"
          >
            {{ tab.label }}
          </button>
        </div>
        <input
          id="hw-compare-filter"
          type="text"
          placeholder="按环境名/用途/IP 过滤"
          aria-label="按环境名、用途或 IP 过滤"
          :value="filterInput"
          @input="onFilterInput"
        />
        <span id="hw-compare-count" class="hw-compare-count">共 {{ envCount }} 个环境 / {{ nodeCount }} 个节点</span>
        <button type="button" class="hw-reload-btn" title="重新加载" @click="reload">
          <RefreshCw :size="14" aria-hidden="true" />
          刷新
        </button>
      </div>
      <div id="hw-compare-table-wrap" class="hw-compare-table-wrap">
        <div v-if="loading" class="hardware-loading">加载导入环境的硬件配置...</div>
        <div v-else-if="errorText" class="hardware-empty">
          {{ errorText }}
          <NButton size="small" @click="reload">重试</NButton>
        </div>
        <div v-else-if="tableRows.length === 0" class="hardware-empty">无导入环境的硬件配置数据</div>
        <NDataTable
          v-else
          class="hw-compare-table"
          :columns="columns"
          :data="tableRows"
          :row-key="rowKey"
          :pagination="false"
          :bordered="false"
          :single-line="false"
          :scroll-x="1180"
          size="small"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.hw-compare-toolbar {
  gap: var(--hw-toolbar-gap, 8px);
}
.hw-reload-btn {
  display: inline-flex;
  align-items: center;
  gap: var(--hw-toolbar-gap, 4px);
}
</style>
