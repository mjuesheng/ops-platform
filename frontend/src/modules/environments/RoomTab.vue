<script setup lang="ts">
/**
 * 环境管理 · 机房位置 tab：楼层切换、机架分布、设备详情弹窗。
 * 行为对齐旧 renderEnvRoomTab：请求序号防竞态、服务端详情缓存、防抖过滤高亮。
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { X } from 'lucide-vue-next';
import { fetchFloorTopology, fetchFloors, fetchHardwareServer, fetchStorageTopology } from '../../api/environments';
import type { EnvRecord } from '../../api/environments';
import {
  buildRackColumns,
  buildServerDetail,
  buildStorageDetail,
  hwText,
  roomMatchesFilter,
  serverDetailCache,
  serverDeviceIp,
  serverDotLabel,
  serverHealth,
  storageDeviceIp,
  storageDotLabel,
  storageHealth,
  type HwRecord,
  type RackDevice,
  type ServerDetailView,
  type StorageDetailView,
} from './hardwareModel';
import EnvDetailModal from './EnvDetailModal.vue';

type DetailKind = 'idle' | 'loading' | 'server' | 'storage' | 'error';

const props = defineProps<{
  envs?: EnvRecord[];
}>();

const floorList = ref<number[]>([]);
const currentFloor = ref<number | null>(null);
const floorsLoading = ref(true);
const floorsError = ref('');

const servers = shallowRef<HwRecord[]>([]);
const storages = shallowRef<HwRecord[]>([]);
const topologyLoading = ref(false);
const topologyError = ref('');

const filterInput = ref('稳定性');
const filter = ref('稳定性');

const selection = ref('');
const dialogRef = useTemplateRef<HTMLDialogElement>('dialogRef');
const detailKind = ref<DetailKind>('idle');
const serverDetail = shallowRef<ServerDetailView | null>(null);
const storageDetail = ref<StorageDetailView | null>(null);
const detailError = ref('');
const envDetailOpen = ref(false);
const envDetailIp = ref('');

let alive = true;
let topologyRequest = 0;
let detailRequest = 0;
let filterTimer: number | undefined;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const rackColumns = computed(() => buildRackColumns(servers.value, storages.value));

const rackMessage = computed(() => {
  if (floorsLoading.value) return '加载中...';
  if (topologyLoading.value) return '加载拓扑...';
  return '';
});

function padRack(rack: number): string {
  return String(rack).padStart(2, '0');
}

function deviceTitle(device: RackDevice): string {
  const ip = device.type === 'server' ? serverDeviceIp(device.raw) : storageDeviceIp(device.raw);
  if (device.type === 'server') {
    return `${ip} · ${hwText(device.raw.model) || '-'}`;
  }
  const assetCode = hwText(device.raw.asset_code);
  return `${ip} · ${hwText(device.raw.storage_type) || '-'}${assetCode ? ` · ${assetCode}` : ''}`;
}

function openDialog() {
  const dialog = dialogRef.value;
  if (dialog && !dialog.open) dialog.showModal();
}

function closeDialog() {
  const dialog = dialogRef.value;
  if (dialog && dialog.open) dialog.close();
}

function onDialogCancel(event: Event) {
  event.preventDefault();
  closeDialog();
}

function selectServer(id: number, key: string) {
  detailRequest++;
  const request = detailRequest;
  const cacheKey = String(id);
  const cached = serverDetailCache.get(cacheKey);
  detailError.value = '';
  storageDetail.value = null;
  if (cached) {
    serverDetail.value = buildServerDetail(cached);
    detailKind.value = 'server';
    return;
  }
  serverDetail.value = null;
  detailKind.value = 'loading';
  void fetchHardwareServer(id)
    .then((data) => {
      if (!alive || request !== detailRequest || selection.value !== key) return;
      serverDetailCache.set(cacheKey, data);
      serverDetail.value = buildServerDetail(data);
      detailKind.value = 'server';
    })
    .catch((error: unknown) => {
      if (!alive || request !== detailRequest || selection.value !== key) return;
      detailError.value = `加载失败: ${errorMessage(error)}`;
      detailKind.value = 'error';
    });
}

function selectStorage(raw: HwRecord) {
  detailRequest++;
  detailError.value = '';
  serverDetail.value = null;
  storageDetail.value = buildStorageDetail(raw);
  detailKind.value = 'storage';
}

function onDeviceClick(device: RackDevice) {
  selection.value = device.key;
  openDialog();
  if (device.type === 'storage') {
    selectStorage(device.raw);
  } else {
    selectServer(device.id, device.key);
  }
}

function openEnvDetailFromDialog() {
  const ip = serverDetail.value ? serverDetail.value.envClusterIp : '';
  if (!ip) return;
  closeDialog();
  envDetailIp.value = ip;
  envDetailOpen.value = true;
}

async function loadTopology(floor: number) {
  const request = ++topologyRequest;
  topologyLoading.value = true;
  topologyError.value = '';
  servers.value = [];
  storages.value = [];
  try {
    const [serverList, storageList] = await Promise.all([
      fetchFloorTopology(floor),
      fetchStorageTopology(floor),
    ]);
    if (!alive || request !== topologyRequest) return;
    servers.value = serverList;
    storages.value = storageList;
    topologyLoading.value = false;
  } catch (error) {
    if (!alive || request !== topologyRequest) return;
    topologyLoading.value = false;
    topologyError.value = `加载失败: ${errorMessage(error)}`;
  }
}

async function loadFloors() {
  floorsLoading.value = true;
  floorsError.value = '';
  try {
    const floors = await fetchFloors();
    if (!alive) return;
    floorList.value = floors;
    if (floors.length === 0) {
      floorsLoading.value = false;
      return;
    }
    let floor = currentFloor.value;
    if (floor === null || !floors.includes(floor)) {
      floor = floors[0];
      currentFloor.value = floor;
    }
    floorsLoading.value = false;
    void loadTopology(floor);
  } catch (error) {
    if (!alive) return;
    floorsLoading.value = false;
    floorsError.value = `加载楼层失败: ${errorMessage(error)}`;
  }
}

function switchFloor(floor: number) {
  if (floor === currentFloor.value) return;
  currentFloor.value = floor;
  selection.value = '';
  closeDialog();
  void loadTopology(floor);
}

function onFilterInput(event: Event) {
  const target = event.target as HTMLInputElement | null;
  filterInput.value = target ? target.value : '';
}

function clearFilter() {
  if (filterTimer !== undefined) {
    window.clearTimeout(filterTimer);
    filterTimer = undefined;
  }
  filterInput.value = '';
  filter.value = '';
}

watch(filterInput, (value) => {
  if (filterTimer !== undefined) window.clearTimeout(filterTimer);
  filterTimer = window.setTimeout(() => {
    filterTimer = undefined;
    filter.value = value.trim();
  }, 300);
});

onMounted(() => {
  void loadFloors();
});

onBeforeUnmount(() => {
  alive = false;
  topologyRequest++;
  detailRequest++;
  if (filterTimer !== undefined) {
    window.clearTimeout(filterTimer);
    filterTimer = undefined;
  }
});
</script>

<template>
  <div class="env-tab-panel env-room-tab">
    <div class="hardware-tab-wrap">
      <div class="hardware-floor-switcher">
        <span class="floor-label">楼层</span>
        <div id="room-floor-tabs" class="floor-tabs">
          <template v-if="floorList.length > 0">
            <button
              v-for="floor in floorList"
              :key="floor"
              type="button"
              class="floor-tab-btn"
              :class="{ active: floor === currentFloor }"
              :aria-pressed="floor === currentFloor"
              @click="switchFloor(floor)"
            >
              {{ floor }}F
            </button>
          </template>
          <span v-else-if="!floorsLoading && !floorsError" class="floor-empty">无楼层信息</span>
        </div>
        <div class="hardware-filter">
          <input
            id="room-filter-input"
            type="text"
            placeholder="按用途/环境名键入关键字，匹配的机架高亮"
            aria-label="按用途或环境名过滤机架"
            :value="filterInput"
            @input="onFilterInput"
          />
          <button
            v-if="filterInput"
            id="room-filter-clear"
            type="button"
            class="filter-clear"
            title="清空"
            aria-label="清空"
            @click="clearFilter"
          >
            ×
          </button>
        </div>
        <div class="hardware-legend" aria-label="图例">
          <span class="legend-item"><span class="legend-dot up"></span>节点正常</span>
          <span class="legend-item"><span class="legend-dot down"></span>节点异常</span>
          <span class="legend-item"><span class="legend-dot storage"></span>存储设备</span>
          <span class="legend-item"><span class="legend-dot"></span>未关联节点</span>
        </div>
      </div>

      <div id="room-rack-area" class="rack-area" aria-label="机架分布" aria-live="polite">
        <div v-if="rackMessage" class="hardware-loading">{{ rackMessage }}</div>
        <div v-else-if="floorsError" class="hardware-empty">{{ floorsError }}</div>
        <div v-else-if="floorList.length === 0" class="hardware-empty">硬件库中无楼层位置数据</div>
        <div v-else-if="topologyError" class="hardware-empty">{{ topologyError }}</div>
        <div v-else-if="rackColumns.length === 0" class="hardware-empty">{{ currentFloor }}F 暂无主机或存储设备</div>
        <div v-else class="rack-grid">
          <div v-for="column in rackColumns" :key="column.col" class="rack-column" :data-col="column.col">
            <h3 class="rack-column-header">{{ column.col }} 列</h3>
            <div class="rack-column-body">
              <div v-for="unit in column.units" :key="unit.rack" class="rack-unit" :data-rack="unit.rack">
                <div class="rack-unit-label">
                  <strong>机架 {{ padRack(unit.rack) }}</strong>
                  <span>{{ unit.devices.length }} 台设备</span>
                </div>
                <div class="rack-unit-servers">
                  <template v-for="device in unit.devices" :key="device.key">
                    <button
                      v-if="device.type === 'server'"
                      type="button"
                      class="server-cell"
                      :class="[serverHealth(device.raw), { filtered: roomMatchesFilter(device.raw, filter), selected: selection === device.key }]"
                      data-device-type="server"
                      :data-device-id="device.id"
                      :aria-pressed="selection === device.key"
                      :aria-label="serverDeviceIp(device.raw)"
                      :title="deviceTitle(device)"
                      @click="onDeviceClick(device)"
                    >
                      <span class="server-cell-ip">{{ serverDeviceIp(device.raw) }}</span>
                      <span v-if="hwText(device.raw.env_name)" class="server-env" :title="hwText(device.raw.env_name)">{{ hwText(device.raw.env_name) }}</span>
                      <span v-if="hwText(device.raw.env_purpose)" class="server-purpose" :title="hwText(device.raw.env_purpose)">{{ hwText(device.raw.env_purpose) }}</span>
                      <span class="server-cell-dot" :aria-label="serverDotLabel(device.raw)"></span>
                    </button>
                    <button
                      v-else
                      type="button"
                      class="server-cell storage"
                      :class="[storageHealth(device.raw), { selected: selection === device.key }]"
                      data-device-type="storage"
                      :data-device-id="device.id"
                      :aria-pressed="selection === device.key"
                      :aria-label="storageDeviceIp(device.raw)"
                      :title="deviceTitle(device)"
                      @click="onDeviceClick(device)"
                    >
                      <span class="server-cell-ip">{{ storageDeviceIp(device.raw) }}</span>
                      <span class="server-env">存储 {{ hwText(device.raw.asset_code) }}</span>
                      <span class="server-purpose" :title="hwText(device.raw.storage_type)">{{ hwText(device.raw.storage_type) }}</span>
                      <span class="server-cell-dot" :aria-label="storageDotLabel(device.raw)"></span>
                    </button>
                  </template>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <dialog
      id="room-device-detail"
      ref="dialogRef"
      class="room-dialog env-device-dialog"
      aria-label="设备详情"
      @cancel="onDialogCancel"
    >
      <header class="room-dialog-head">
        <h2>设备详情</h2>
        <button
          type="button"
          class="room-dialog-close"
          aria-label="关闭"
          @click="closeDialog"
        >
          <X :size="16" aria-hidden="true" />
        </button>
      </header>
      <div id="room-detail-panel" class="room-detail-panel">
        <div v-if="detailKind === 'loading'" class="hardware-loading">加载硬件详情...</div>
        <div v-else-if="detailKind === 'error'" class="hardware-empty">{{ detailError }}</div>
        <div v-else-if="detailKind === 'storage' && storageDetail" class="hardware-detail-panel">
          <div class="hd-head">
            <div class="hd-head-title">存储设备 {{ storageDetail.assetCode }}</div>
            <div class="hd-head-tags">
              <span class="hd-tag" :style="{ color: storageDetail.statusColor }">{{ storageDetail.status }}</span>
              <span class="hd-tag">{{ storageDetail.storageType }}</span>
              <span class="hd-tag">{{ storageDetail.manageIp }}</span>
              <span class="hd-tag">位置 {{ storageDetail.location }}</span>
              <span v-if="storageDetail.assetOwner" class="hd-tag">所有者 {{ storageDetail.assetOwner }}</span>
              <span v-if="storageDetail.resourceGroup" class="hd-tag">资源组 {{ storageDetail.resourceGroup }}</span>
            </div>
          </div>
          <div v-if="storageDetail.remark" class="hd-section">
            <div class="hd-section-title">备注</div>
            <div>{{ storageDetail.remark }}</div>
          </div>
        </div>
        <div v-else-if="detailKind === 'server' && serverDetail" class="hardware-detail-panel">
          <div class="hd-head">
            <div class="hd-head-main">
              <div class="hd-ip">{{ serverDetail.ip }}</div>
              <div class="hd-model">{{ serverDetail.model || '-' }}</div>
            </div>
            <div class="hd-head-tags">
              <span class="hd-tag">位置 {{ serverDetail.location }}</span>
              <span v-if="serverDetail.envName" class="hd-tag accent">
                环境
                <a
                  v-if="serverDetail.envClusterIp"
                  class="env-link"
                  href="#"
                  @click.prevent="openEnvDetailFromDialog"
                >{{ serverDetail.envName }}</a>
                <template v-else>{{ serverDetail.envName }}</template>
              </span>
              <span v-if="serverDetail.envPurpose" class="hd-tag">用途 {{ serverDetail.envPurpose }}</span>
            </div>
          </div>
          <div class="hd-section">
            <div class="hd-section-title">CPU</div>
            <div class="hd-section-value">{{ serverDetail.cpuSummary }}</div>
          </div>
          <div class="hd-section">
            <div class="hd-section-title">内存</div>
            <div class="hd-section-value">{{ serverDetail.memSummary }}</div>
          </div>
          <div class="hd-section">
            <div class="hd-section-title">磁盘</div>
            <div class="hd-section-value">{{ serverDetail.diskSummary }}</div>
          </div>
          <div class="hd-section">
            <div class="hd-section-title">
              网卡/HBA
              <span class="hd-section-sub">共 {{ serverDetail.nicTotal }} 网卡 + {{ serverDetail.hbaTotal }} HBA</span>
            </div>
            <div class="hd-nic-list">
              <div
                v-for="group in serverDetail.nicGroups"
                :key="group.key"
                class="nic-group"
                :class="group.className"
              >
                <div class="nic-group-label">
                  <span class="nic-dot"></span>
                  {{ group.label }}
                  <b>{{ group.items.length }}</b>
                </div>
                <div v-for="(item, index) in group.items" :key="index" class="nic-item">
                  <span class="nic-name" :title="item.nameTitle">{{ item.name }}</span>
                  <span class="nic-meta">{{ item.meta }}</span>
                </div>
              </div>
              <div v-if="serverDetail.hbaItems.length > 0" class="nic-group hba-group">
                <div class="nic-group-label">
                  <span class="nic-dot hba"></span>
                  HBA 卡
                  <b>{{ serverDetail.hbaItems.length }}</b>
                </div>
                <div v-for="(item, index) in serverDetail.hbaItems" :key="index" class="nic-item">
                  <span class="nic-name">{{ item.name }}</span>
                  <span class="nic-meta">{{ item.meta }}</span>
                </div>
              </div>
              <div
                v-if="serverDetail.nicGroups.length === 0 && serverDetail.hbaItems.length === 0"
                class="hd-section-value"
              >—</div>
            </div>
          </div>
        </div>
      </div>
    </dialog>

    <EnvDetailModal
      v-model:show="envDetailOpen"
      :env-ip="envDetailIp"
      :envs="props.envs ?? []"
    />
  </div>
</template>

<style scoped>
.room-detail-panel {
  display: flex;
  flex-direction: column;
  gap: var(--room-panel-gap, 12px);
}
.room-dialog-close {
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
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.1s ease;
}
.room-dialog-close:hover {
  background: var(--hover-bg);
  color: var(--t1);
}
.room-dialog-close:active {
  background: var(--env-press-bg);
  color: var(--t1);
  transform: translateY(1px);
}
.room-dialog-close:focus-visible {
  outline: 2px solid var(--c);
  outline-offset: 1px;
}
.hardware-detail-panel[hidden] {
  display: none;
}
.server-cell {
  cursor: pointer;
}
.server-cell .server-cell-dot {
  border-radius: var(--room-dot-radius, 50%);
}
.rack-grid {
  gap: var(--room-grid-gap, 12px);
}
</style>
