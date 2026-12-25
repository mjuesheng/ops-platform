<template>
  <div class="env-page">
    <header class="header env-header">
      <div>
        <h1>环境管理</h1>
        <p class="sub">更新时间 <span id="env-update-time">{{ lastUpdate }}</span></p>
      </div>
      <div class="env-management-actions">
        <NButton size="small" secondary @click="refreshPage">
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          刷新
        </NButton>
        <NButton
          v-if="!acgProduct"
          id="env-config-btn"
          size="small"
          secondary
          @click="openCollectConfig"
        >
          <template #icon><Settings :size="14" aria-hidden="true" /></template>
          环境配置
        </NButton>
        <NButton
          v-if="!acgProduct"
          id="env-sync-info-btn"
          size="small"
          secondary
          :loading="syncBusy"
          @click="syncInfo"
        >
          <template #icon><RefreshCw :size="14" aria-hidden="true" /></template>
          同步信息
        </NButton>
        <NButton
          v-if="!acgProduct"
          id="env-import-btn"
          size="small"
          type="primary"
          @click="openImport"
        >
          <template #icon><Download :size="14" aria-hidden="true" /></template>
          导入环境
        </NButton>
        <NButton
          v-if="acgProduct"
          id="env-acg-onboard-btn"
          size="small"
          type="primary"
          @click="openAcgCreate"
        >
          <template #icon><Server :size="14" aria-hidden="true" /></template>
          SSH 接入
        </NButton>
      </div>
    </header>

    <NAlert
      v-if="syncText"
      id="env-sync-info-result"
      class="env-sync-result"
      :type="syncAlertType"
      show-icon
      closable
      role="status"
      aria-live="polite"
      :data-state="syncState || undefined"
      @close="dismissSync"
    >{{ syncText }}</NAlert>

    <div id="env-summary" class="summary-row">
      <div
        v-for="item in summaryItems"
        :key="item.key"
        class="summary-item"
        :data-key="item.key"
      >
        <template v-if="item.cap">
          <div class="label" :class="`tone-${item.cap.tone}`">{{ item.label }}</div>
          <div class="env-cap-track">
            <div
              class="env-cap-fill"
              :class="`tone-${item.cap.tone}`"
              :style="{ width: `${item.cap.width}%` }"
            ></div>
          </div>
        </template>
        <template v-else>
          <div class="value" :class="item.tone ? `tone-${item.tone}` : ''">{{ item.value }}</div>
          <div class="label">{{ item.label }}</div>
        </template>
      </div>
    </div>

    <nav class="env-tabs" aria-label="环境管理栏目">
      <button
        v-for="tab in visibleTabs"
        :key="tab.id"
        type="button"
        class="tab-btn env-tab-btn"
        :class="{ active: activeTab === tab.id }"
        :data-env-tab="tab.id"
        :aria-current="activeTab === tab.id ? 'page' : undefined"
        @click="switchTab(tab.id)"
      >{{ tab.label }}</button>
    </nav>

    <div id="env-tab-list" v-show="activeTab === 'list'" class="env-tab-panel">
      <div id="env-ops-bar" class="env-ops-bar" v-show="opsChips.length > 0">
        <span class="env-ops-title">运维动作</span>
        <button
          v-for="chip in opsChips"
          :key="chip.id"
          type="button"
          class="env-ops-chip"
          :class="chip.status"
          :title="chip.title"
          @click="openOpsTask(chip.task)"
        >
          <span class="env-ops-dot"></span>
          <span class="env-ops-label">{{ chip.label }}</span>
          <span class="env-ops-target">{{ chip.target }}</span>
          <span v-if="chip.progress" class="env-ops-progress">{{ chip.progress }}</span>
          <span class="env-ops-state">{{ chip.stateText }}</span>
        </button>
        <button
          v-if="hasFinishedOps"
          type="button"
          class="env-ops-clear"
          @click="clearFinishedOps"
        >清除已完成</button>
      </div>

      <div class="env-toolbar">
        <div class="env-toolbar-left">
          <div v-if="!acgProduct" class="env-segment" role="group" aria-label="数据来源">
            <button
              type="button"
              :aria-pressed="dataSource === 'local'"
              @click="switchDataSource('local')"
            >本地环境</button>
            <button
              type="button"
              :aria-pressed="dataSource === 'pool'"
              @click="switchDataSource('pool')"
            >资源池</button>
          </div>
          <template v-if="dataSource === 'local'">
            <select
              class="env-quick-select"
              data-quick-key="group_info"
              aria-label="按类型筛选"
              :value="envQuick.group_info"
              @change="onEnvQuickChange('group_info', $event)"
            >
              <option value="">全部类型</option>
              <option v-for="opt in groupOptions" :key="opt" :value="opt">{{ opt }}</option>
            </select>
            <select
              class="env-quick-select"
              data-quick-key="arch"
              aria-label="按架构筛选"
              :value="envQuick.arch"
              @change="onEnvQuickChange('arch', $event)"
            >
              <option value="">全部架构</option>
              <option v-for="opt in archOptions" :key="opt" :value="opt">{{ opt }}</option>
            </select>
          </template>
          <template v-else>
            <select
              class="env-quick-select"
              data-quick-key="is_registered"
              aria-label="按注册状态筛选"
              :value="poolQuick.is_registered"
              @change="onPoolQuickChange('is_registered', $event)"
            >
              <option value="">全部注册状态</option>
              <option value="已注册">已注册</option>
              <option value="未注册">未注册</option>
            </select>
            <select
              class="env-quick-select"
              data-quick-key="remote_status"
              aria-label="按资源池状态筛选"
              :value="poolQuick.remote_status"
              @change="onPoolQuickChange('remote_status', $event)"
            >
              <option value="">全部资源池状态</option>
              <option value="idle">空闲</option>
              <option value="using">使用中</option>
              <option value="busy">独占</option>
            </select>
          </template>
        </div>
        <div class="env-toolbar-right">
          <NInput
            v-model:value="searchText"
            class="env-search"
            size="small"
            clearable
            :placeholder="dataSource === 'local' ? '搜索环境名称 / IP' : '搜索集群 IP / 负责人'"
          />
          <NPopover
            v-if="dataSource === 'local'"
            trigger="click"
            placement="bottom-end"
          >
            <template #trigger>
              <NButton size="small" secondary>
                <template #icon><SlidersHorizontal :size="14" aria-hidden="true" /></template>
                列设置
              </NButton>
            </template>
            <div class="env-col-picker">
              <NCheckbox
                v-for="col in pickableColumns"
                :key="col.key"
                :checked="visibleColumnKeys.includes(col.key)"
                @update:checked="(checked: boolean) => toggleColumn(col.key, checked)"
              >{{ col.label }}</NCheckbox>
            </div>
          </NPopover>
        </div>
      </div>

      <div
        id="env-batch-bar"
        class="env-batch-bar"
        role="region"
        aria-label="批量操作"
        v-show="selectedCount > 0 && dataSource === 'local'"
      >
        <div class="env-batch-info">
          <span id="env-batch-count" class="env-batch-count">已选 {{ selectedCount }} 个环境</span>
          <span class="env-batch-hint">仅移除环境记录，历史测试、巡检与升级记录会保留</span>
        </div>
        <div class="env-batch-actions">
          <NButton
            id="env-batch-clear-btn"
            size="small"
            quaternary
            :disabled="batchBusy"
            @click="clearSelection"
          >取消选择</NButton>
          <NButton
            id="env-batch-delete-btn"
            class="env-batch-delete"
            size="small"
            type="error"
            :loading="batchBusy"
            :disabled="batchBusy || selectedCount === 0"
            @click="deleteSelectedEnvironments"
          >
            <template #icon><Trash2 :size="14" aria-hidden="true" /></template>
            批量删除
          </NButton>
        </div>
      </div>

      <div id="env-data-view-container" v-show="dataSource === 'local'">
        <NAlert
          v-if="loadError"
          id="env-load-error"
          class="env-alert"
          type="error"
          show-icon
          title="环境列表加载失败"
        >
          <div class="env-alert-row">
            <span class="env-alert-msg">{{ loadError }}</span>
            <NButton size="tiny" secondary @click="reload">
              <template #icon><RefreshCw :size="12" aria-hidden="true" /></template>
              重试
            </NButton>
          </div>
        </NAlert>
        <NDataTable
          v-else
          class="env-table"
          :columns="envColumns"
          :data="sortedEnvs"
          :row-key="envRowKey"
          :row-props="envRowProps"
          :pagination="envPagination"
          :loading="loading"
          :scroll-x="envTableWidth"
          size="small"
          :bordered="false"
          :single-line="true"
          @update:sorter="onSorterChange"
        />
      </div>

      <div id="env-pool-view-container" v-show="dataSource === 'pool'">
        <NAlert
          v-if="poolError"
          id="env-pool-error"
          class="env-alert"
          type="error"
          show-icon
          title="资源池加载失败"
        >
          <div class="env-alert-row">
            <span class="env-alert-msg">{{ poolError }}</span>
            <NButton size="tiny" secondary @click="loadPoolData">
              <template #icon><RefreshCw :size="12" aria-hidden="true" /></template>
              重试
            </NButton>
          </div>
        </NAlert>
        <NDataTable
          v-else
          class="env-table"
          :columns="poolColumns"
          :data="sortedPool"
          :pagination="poolPagination"
          :loading="poolLoading"
          :scroll-x="poolTableWidth"
          size="small"
          :bordered="false"
          :single-line="true"
        />
      </div>
    </div>

    <div id="env-tab-storage" v-show="activeTab === 'storage'" class="env-tab-panel">
      <StorageTab v-if="activeTab === 'storage'" />
    </div>
    <div id="env-tab-hardware" v-show="activeTab === 'hardware'" class="env-tab-panel">
      <HardwareTab v-if="activeTab === 'hardware'" />
    </div>
    <div id="env-tab-room" v-show="activeTab === 'room'" class="env-tab-panel">
      <RoomTab v-if="activeTab === 'room'" />
    </div>

    <EnvDrawer
      :open="drawerOpen"
      :env="drawerEnv"
      :acg-product="acgProduct"
      @close="closeDrawer"
      @edit="openAcgEdit"
      @probe="probeAcg"
      @upgrade="onDrawerUpgrade"
    />

    <AcgOnboardModal
      :open="acgOpen"
      :mode="acgMode"
      :env="acgEnv"
      @close="acgOpen = false"
      @saved="onAcgSaved"
    />

    <ResourceDetailModal
      :open="detailOpen"
      :resource="detailResource"
      @close="detailOpen = false"
    />
    <UpdateResourcePoolModal
      :open="updateOpen"
      :cluster-ip="updateClusterIp"
      @close="updateOpen = false"
      @updated="onPoolChanged"
    />
    <RegisterResourcePoolModal
      :open="registerOpen"
      :ip="registerIp"
      :product="registerProduct"
      @close="registerOpen = false"
      @registered="onPoolChanged"
    />
    <ResourceRelationsModal
      :open="relationsOpen"
      :resource-id="relationsId"
      @close="relationsOpen = false"
    />
    <UpgradeModal
      ref="upgradeRef"
      :open="upgradeOpen"
      :cluster-ip="upgradeClusterIp"
      @close="upgradeOpen = false"
    />
    <GcModal
      :open="gcOpen"
      :cluster-ip="gcClusterIp"
      :initial-progress="gcProgress"
      @close="gcOpen = false"
    />
    <LogServerModal
      :open="logServerOpen"
      :cluster-ip="logServerClusterIp"
      :log-server-ip="logServerIp"
      @close="logServerOpen = false"
      @saved="onLogServerSaved"
    />
  </div>
</template>

<script setup lang="ts">
import {
  computed,
  h,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  useTemplateRef,
  watch,
} from 'vue';
import type { HTMLAttributes } from 'vue';
import {
  NAlert,
  NButton,
  NCheckbox,
  NDataTable,
  NInput,
  NPopover,
  useDialog,
  useMessage,
} from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import {
  AlertTriangle,
  Download,
  LoaderCircle,
  RefreshCw,
  Server,
  Settings,
  SlidersHorizontal,
  Trash2,
} from 'lucide-vue-next';
import {
  DEFAULT_MONITOR_CAPACITY,
  batchRemoveEnvironments,
  deleteEnvironment,
  deleteResourcePool,
  disableMonitoring,
  fetchEnvList,
  fetchLocalMatched,
  fetchMonitorCapacity,
  fetchRunningUpgradeRecords,
  probeAcgEnvironment,
  syncEnvironmentInfo,
  unlockResourcePool,
} from '../../api/environments';
import type {
  EnvRecord,
  MonitorCapacity,
  ResourcePoolRecord,
} from '../../api/environments';
import AcgOnboardModal from './AcgOnboardModal.vue';
import EnvDrawer from './EnvDrawer.vue';
import GcModal from './GcModal.vue';
import HardwareTab from './HardwareTab.vue';
import LogServerModal from './LogServerModal.vue';
import RegisterResourcePoolModal from './RegisterResourcePoolModal.vue';
import ResourceDetailModal from './ResourceDetailModal.vue';
import ResourceRelationsModal from './ResourceRelationsModal.vue';
import RoomTab from './RoomTab.vue';
import StorageTab from './StorageTab.vue';
import UpdateResourcePoolModal from './UpdateResourcePoolModal.vue';
import UpgradeModal from './UpgradeModal.vue';
import {
  batchRemoveConfirmText,
  buildSyncMessage,
  capacityTone,
  compareVersionsDesc,
  currentProduct,
  envGroupText,
  envIdentity,
  envSelectionKey,
  envStatusClass,
  isAcgEnv,
  isAcgProduct,
  monitorCollectedText,
  nicModelLabel,
  nodeHealthTone,
  normalizeProductName,
  resourcePoolProduct,
  resourcePoolStatusDisplay,
  resourcePoolStatusKey,
  summarizeAcgEnvs,
  summarizeLocalEnvs,
  summarizePool,
  versionDisplay,
} from './environmentsModel';
import {
  currentProductTasks,
  envOpsClearFinished,
  envOpsElapsed,
  envOpsLoad,
} from './envOps';
import type { EnvOpsTask } from './envOps';
import { resumeGcPollingForCurrentProduct, stopAllGcPolling } from './gcTasks';

type TabId = 'list' | 'storage' | 'hardware' | 'room';
type DataSource = 'local' | 'pool';
type Tone = 'ok' | 'warn' | 'bad' | 'accent' | 'muted';

interface TabDef {
  id: TabId;
  label: string;
}

interface SummaryItem {
  key: string;
  label: string;
  value: string;
  tone?: Tone;
  cap?: { width: number; tone: 'ok' | 'warn' | 'bad' };
}

interface MenuEntry {
  key: string;
  label: string;
  danger?: boolean;
  onClick: () => void;
}

interface OpsChip {
  id: string;
  task: EnvOpsTask;
  label: string;
  target: string;
  progress: string;
  status: string;
  stateText: string;
  title: string;
}

const TABS: TabDef[] = [
  { id: 'list', label: '环境列表' },
  { id: 'storage', label: '存储' },
  { id: 'hardware', label: '硬件配件' },
  { id: 'room', label: '机房位置' },
];
const VISIBLE_COLUMNS_KEY = 'env_list_visible_columns_v2';
const PICKABLE_COLUMNS: { key: string; label: string }[] = [
  { key: 'cluster_ip', label: '环境' },
  { key: 'product', label: '产品' },
  { key: 'version', label: '版本' },
  { key: 'arch', label: '架构' },
  { key: 'node_health', label: '节点状态' },
  { key: 'status', label: '状态' },
  { key: 'group_info', label: '类型' },
  { key: 'user_info', label: '使用人' },
  { key: 'purpose', label: '用途' },
  { key: 'monitor', label: '监控采集' },
];
const pickableColumns = PICKABLE_COLUMNS;
const COLUMN_WIDTHS: Record<string, number> = {
  selection: 44,
  cluster_ip: 260,
  product: 90,
  version: 110,
  arch: 80,
  node_health: 100,
  status: 100,
  group_info: 100,
  user_info: 120,
  purpose: 190,
  monitor: 130,
  actions: 130,
};
// ACG 列表列宽收紧：列宽合计约 1002px，1280 宽视口（内容区约 1004px）下全部列完整展示、
// 不出现横向滚动条，固定右侧的操作列不再覆盖监控采集列；环境列适当加宽到 220px，
// 名称/地址左右各留 38px 图标位后仍有约 128px 文字空间，避免 IP / 名称过早省略。
const ACG_COLUMN_WIDTHS: Record<string, number> = {
  selection: 40,
  cluster_ip: 220,
  product: 64,
  version: 76,
  arch: 58,
  node_health: 66,
  status: 88,
  group_info: 60,
  user_info: 98,
  purpose: 60,
  monitor: 112,
  actions: 60,
};

function envColumnWidths(): Record<string, number> {
  return acgProduct.value ? ACG_COLUMN_WIDTHS : COLUMN_WIDTHS;
}
const POOL_COLUMN_WIDTHS: Record<string, number> = {
  cluster_ip: 150,
  local_status: 110,
  local_version: 130,
  local_user: 120,
  is_registered: 100,
  product: 100,
  remote_version: 130,
  remote_status: 110,
  actions: 190,
};
const OPS_TICK_MS = 1000;
const UPGRADE_POLL_MS = 10000;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readDataSource(): DataSource {
  try {
    return localStorage.getItem('env_data_source') === 'pool' ? 'pool' : 'local';
  } catch {
    return 'local';
  }
}

function loadVisibleColumns(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(VISIBLE_COLUMNS_KEY) || 'null') as unknown;
    if (Array.isArray(raw)) {
      const keys = raw.filter((item): item is string => typeof item === 'string');
      if (keys.length) return keys;
    }
  } catch {
    /* 忽略损坏的本地存储 */
  }
  return PICKABLE_COLUMNS.map((col) => col.key);
}

function pagePrefix(info: { startIndex: number; endIndex: number; itemCount?: number }): string {
  const total = info.itemCount ?? 0;
  if (!total) return '共 0 条';
  return `第 ${info.startIndex + 1}–${info.endIndex + 1} 条，共 ${total} 条`;
}

const dialog = useDialog();
const message = useMessage();

const active = ref(false);
const acgProduct = ref(isAcgProduct());
const activeTab = ref<TabId>('list');
const dataSource = ref<DataSource>(readDataSource());
const lastUpdate = ref('-');

const envs = shallowRef<EnvRecord[]>([]);
const loading = ref(false);
const loadError = ref('');
const capacity = ref<MonitorCapacity>({ ...DEFAULT_MONITOR_CAPACITY });
const upgrading = shallowRef<Record<string, { recordId: string | number; status: string }>>({});
const registeredIps = shallowRef<Set<string>>(new Set());

const searchText = ref('');
const envQuick = ref<{ group_info: string; arch: string }>({ group_info: '', arch: '' });
const poolQuick = ref<{ is_registered: string; remote_status: string }>({
  is_registered: '',
  remote_status: '',
});
const visibleColumnKeys = ref<string[]>(loadVisibleColumns());
const sortState = ref<{ columnKey: string; order: 'ascend' | 'descend' } | null>(null);
const envPage = ref(1);
const envPageSize = ref(50);
const selectedKeys = shallowRef<Set<string>>(new Set());
const batchBusy = ref(false);

const poolRecords = shallowRef<ResourcePoolRecord[]>([]);
const poolLoading = ref(false);
const poolError = ref('');
const poolPage = ref(1);
const poolPageSize = ref(50);

const menuKey = ref<string | null>(null);
const syncBusy = ref(false);
const syncText = ref('');
const syncState = ref<'success' | 'warning' | 'error' | ''>('');
const syncAlertType = computed<'info' | 'success' | 'warning' | 'error'>(() => {
  if (syncState.value === 'success') return 'success';
  if (syncState.value === 'warning') return 'warning';
  if (syncState.value === 'error') return 'error';
  return 'info';
});

function dismissSync(): void {
  syncText.value = '';
  syncState.value = '';
}

const drawerOpen = ref(false);
const drawerEnv = shallowRef<EnvRecord | null>(null);

const acgOpen = ref(false);
const acgMode = ref<'create' | 'edit'>('create');
const acgEnv = shallowRef<EnvRecord | null>(null);

const detailOpen = ref(false);
const detailResource = shallowRef<Record<string, unknown> | null>(null);
const updateOpen = ref(false);
const updateClusterIp = ref('');
const registerOpen = ref(false);
const registerIp = ref('');
const registerProduct = ref('');
const relationsOpen = ref(false);
const relationsId = ref('');
const upgradeOpen = ref(false);
const upgradeClusterIp = ref('');
const upgradeRef = useTemplateRef<{ restore?: () => void }>('upgradeRef');
const gcOpen = ref(false);
const gcClusterIp = ref('');
const gcProgress = ref<{ taskId: string; items?: unknown[] } | null>(null);
const logServerOpen = ref(false);
const logServerClusterIp = ref('');
const logServerIp = ref('');

const opsTick = ref(Date.now());

let pendingEnvIp: string | null = null;
let loadSeq = 0;
let poolSeq = 0;
let upgradingTimer: number | null = null;
let opsTimer: number | null = null;

const visibleTabs = computed<TabDef[]>(() =>
  acgProduct.value ? TABS.filter((tab) => tab.id === 'list') : TABS,
);

const filteredEnvs = computed<EnvRecord[]>(() => {
  let rows = envs.value;
  const keyword = searchText.value.trim().toLowerCase();
  if (keyword) {
    rows = rows.filter((env) =>
      [
        env.cluster_ip,
        env.manage_ip,
        env.env_name,
        env.display_name,
        env.env_key,
        env.user_info,
        env.purpose,
        env.group_info,
        env.category,
      ].some((value) => String(value ?? '').toLowerCase().includes(keyword)),
    );
  }
  const groupFilter = envQuick.value.group_info;
  if (groupFilter) {
    rows = rows.filter(
      (env) => envGroupText(env, acgProduct.value || isAcgEnv(env)) === groupFilter,
    );
  }
  const archFilter = envQuick.value.arch;
  if (archFilter) {
    rows = rows.filter((env) => String(env.arch ?? '') === archFilter);
  }
  return rows;
});

const sortedEnvs = computed<EnvRecord[]>(() => {
  const list = filteredEnvs.value.slice();
  const state = sortState.value;
  if (state && state.columnKey === 'version') {
    list.sort((a, b) => {
      const diff = compareVersionsDesc(versionDisplay(a), versionDisplay(b));
      return state.order === 'ascend' ? -diff : diff;
    });
  }
  return list;
});

const filteredPool = computed<ResourcePoolRecord[]>(() => {
  let rows = poolRecords.value;
  const keyword = searchText.value.trim().toLowerCase();
  if (keyword) {
    rows = rows.filter((record) =>
      [
        record.cluster_ip,
        record.host,
        record.local_user,
        record.local_version,
        record.remote_version,
      ].some((value) => String(value ?? '').toLowerCase().includes(keyword)),
    );
  }
  const regFilter = poolQuick.value.is_registered;
  if (regFilter === '已注册') rows = rows.filter((record) => Boolean(record.is_registered));
  if (regFilter === '未注册') rows = rows.filter((record) => !record.is_registered);
  const statusFilter = poolQuick.value.remote_status;
  if (statusFilter) {
    rows = rows.filter((record) => resourcePoolStatusKey(record) === statusFilter);
  }
  return rows;
});

const sortedPool = computed<ResourcePoolRecord[]>(() => filteredPool.value);

const groupOptions = computed<string[]>(() => {
  const set = new Set<string>();
  for (const env of envs.value) set.add(envGroupText(env, acgProduct.value || isAcgEnv(env)));
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
});

const archOptions = computed<string[]>(() => {
  const set = new Set<string>();
  for (const env of envs.value) {
    const arch = String(env.arch ?? '').trim();
    if (arch) set.add(arch);
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
});

const summaryItems = computed<SummaryItem[]>(() => {
  if (dataSource.value === 'pool') {
    const stats = summarizePool(sortedPool.value.map((row) => row as Record<string, unknown>));
    return [
      { key: 'total', label: '资源总数', value: String(stats.total) },
      { key: 'using', label: '使用中', value: String(stats.using), tone: 'accent' },
      { key: 'idle', label: '空闲', value: String(stats.idle), tone: 'ok' },
      { key: 'busy', label: '独占', value: String(stats.busy), tone: 'bad' },
      { key: 'unregistered', label: '未注册', value: String(stats.unregistered), tone: 'muted' },
    ];
  }
  if (acgProduct.value) {
    const stats = summarizeAcgEnvs(sortedEnvs.value.map((env) => env as Record<string, unknown>));
    return [
      { key: 'total', label: '环境总数', value: String(stats.total) },
      { key: 'online', label: '在线', value: String(stats.online), tone: 'ok' },
      { key: 'offline', label: '离线', value: String(stats.offline), tone: 'bad' },
      { key: 'unprobed', label: '未探活', value: String(stats.unprobed), tone: 'muted' },
    ];
  }
  const cap = capacity.value;
  const stats = summarizeLocalEnvs(
    sortedEnvs.value.map((env) => env as Record<string, unknown>),
    {
      used: cap.used ?? 0,
      max: cap.max ?? 0,
      remaining: cap.remaining ?? 0,
      percent: cap.percent ?? 0,
    },
  );
  const tone = capacityTone({
    remaining: cap.remaining ?? 0,
    max: cap.max ?? 0,
    percent: cap.percent ?? 0,
  });
  return [
    { key: 'total', label: '环境总数', value: String(stats.total) },
    { key: 'running', label: '使用中', value: String(stats.running), tone: 'accent' },
    { key: 'idle', label: '空闲', value: String(stats.idle), tone: 'ok' },
    { key: 'error', label: '异常', value: String(stats.error), tone: 'bad' },
    { key: 'monitored', label: '已采集', value: String(stats.monitored), tone: 'accent' },
    {
      key: 'cap',
      label: `监控容量 ${cap.used ?? '—'}/${cap.max ?? '—'}`,
      value: '',
      tone,
      cap: { width: stats.capWidth, tone },
    },
  ];
});

const selectedCount = computed(() => selectedKeys.value.size);
const allSelected = computed(() => {
  const rows = sortedEnvs.value;
  return rows.length > 0 && rows.every((row) => selectedKeys.value.has(envSelectionKey(row)));
});
const someSelected = computed(() => {
  const rows = sortedEnvs.value;
  const count = rows.filter((row) => selectedKeys.value.has(envSelectionKey(row))).length;
  return count > 0 && count < rows.length;
});

const opsChips = computed<OpsChip[]>(() => {
  const now = opsTick.value;
  return currentProductTasks()
    .slice(0, 6)
    .map((task) => {
      const progress = task.kind === 'gc' && task.total > 0 ? `${task.done}/${task.total}` : '';
      const stateText =
        task.status === 'running'
          ? envOpsElapsed(now - Number(task.startedAt || now))
          : task.status === 'success'
            ? '完成'
            : '失败';
      const timeText = task.finishedAt
        ? new Date(task.finishedAt).toLocaleString('zh-CN', { hour12: false })
        : '';
      return {
        id: task.id,
        task,
        label: task.label,
        target: task.target,
        progress,
        status: task.status,
        stateText,
        title: `${task.label} · ${task.target} · ${task.message}${timeText ? ` · ${timeText}` : ''}`,
      };
    });
});

const hasFinishedOps = computed(() =>
  currentProductTasks().some((task) => task.status !== 'running'),
);

const runningGcByIp = computed(() => {
  const map = new Map<string, EnvOpsTask>();
  for (const task of currentProductTasks()) {
    if (
      task.kind === 'gc' &&
      task.status === 'running' &&
      task.taskId &&
      task.target &&
      task.target !== '-'
    ) {
      map.set(task.target, task);
    }
  }
  return map;
});

const envPagination = computed(() => ({
  page: envPage.value,
  pageSize: envPageSize.value,
  itemCount: sortedEnvs.value.length,
  showSizePicker: true,
  pageSizes: [20, 50, 100, 200],
  prefix: pagePrefix,
  'onUpdate:page': (page: number) => {
    envPage.value = page;
  },
  'onUpdate:pageSize': (size: number) => {
    envPageSize.value = size;
    envPage.value = 1;
  },
}));

const poolPagination = computed(() => ({
  page: poolPage.value,
  pageSize: poolPageSize.value,
  itemCount: sortedPool.value.length,
  showSizePicker: true,
  pageSizes: [20, 50, 100, 200],
  prefix: pagePrefix,
  'onUpdate:page': (page: number) => {
    poolPage.value = page;
  },
  'onUpdate:pageSize': (size: number) => {
    poolPageSize.value = size;
    poolPage.value = 1;
  },
}));

const envTableWidth = computed(() =>
  envColumnKeys().reduce((sum, key) => sum + (envColumnWidths()[key] || 100), 0),
);
const poolTableWidth = computed(() =>
  Object.keys(POOL_COLUMN_WIDTHS).reduce((sum, key) => sum + (POOL_COLUMN_WIDTHS[key] || 100), 0),
);

function envColumnKeys(): string[] {
  const keys: string[] = ['selection'];
  for (const col of PICKABLE_COLUMNS) {
    if (visibleColumnKeys.value.includes(col.key)) keys.push(col.key);
  }
  keys.push('actions');
  return keys;
}

function envRowKey(row: EnvRecord): string {
  return envSelectionKey(row) || 'env-row';
}

function textOrDash(value: unknown): string {
  const text = value === null || value === undefined ? '' : String(value);
  return text || '-';
}

function stopRowOpen(target: HTMLElement | null): boolean {
  if (!target) return false;
  return !!target.closest('button, a, input, select, textarea, .n-checkbox, .n-popover, .n-button');
}

function onEnvRowClick(row: EnvRecord, event: MouseEvent): void {
  const target = event.target as HTMLElement | null;
  if (stopRowOpen(target)) return;
  const rowEl = event.currentTarget as HTMLElement | null;
  rowEl?.focus?.();
  openDrawer(row);
}

function onEnvRowKeydown(row: EnvRecord, event: KeyboardEvent): void {
  if (event.key !== 'Enter') return;
  const target = event.target as HTMLElement | null;
  if (stopRowOpen(target)) return;
  event.preventDefault();
  openDrawer(row);
}

function envRowProps(row: EnvRecord): HTMLAttributes {
  const key = envSelectionKey(row);
  const selected = key ? selectedKeys.value.has(key) : false;
  const attrs: HTMLAttributes = {
    class: selected ? 'env-row env-row-selected' : 'env-row',
    tabindex: 0,
    'aria-haspopup': 'dialog',
    onClick: (event: MouseEvent) => onEnvRowClick(row, event),
    onKeydown: (event: KeyboardEvent) => onEnvRowKeydown(row, event),
  };
  return attrs;
}

function toggleRowSelection(row: EnvRecord, checked: boolean): void {
  const key = envSelectionKey(row);
  if (!key) return;
  const next = new Set(selectedKeys.value);
  if (checked) next.add(key);
  else next.delete(key);
  selectedKeys.value = next;
}

function toggleSelectAll(checked: boolean): void {
  if (batchBusy.value) return;
  const next = new Set(selectedKeys.value);
  for (const row of sortedEnvs.value) {
    const key = envSelectionKey(row);
    if (!key) continue;
    if (checked) next.add(key);
    else next.delete(key);
  }
  selectedKeys.value = next;
}

function clearSelection(): void {
  if (batchBusy.value) return;
  selectedKeys.value = new Set();
}

function buildMenuEntries(env: EnvRecord): MenuEntry[] {
  const ip = String(env.cluster_ip || '');
  const key = envSelectionKey(env);
  if (isAcgEnv(env) || acgProduct.value) {
    return [
      { key: 'edit', label: '编辑环境', onClick: () => openAcgEdit(env) },
      { key: 'probe', label: '探活', onClick: () => void probeAcg(env) },
      { key: 'upgrade', label: '升级', onClick: () => openUpgradePage(ip) },
      { key: 'delete', label: '删除环境', danger: true, onClick: () => void deleteEnv(env) },
    ];
  }
  const product = normalizeProductName(env.product);
  const entries: MenuEntry[] = [
    { key: 'suites', label: '测试套', onClick: () => goTestSuites(ip) },
  ];
  if (ip) {
    const monitorEnabled = Number(env.monitor_enabled) === 1;
    entries.push({
      key: 'monitor',
      label: monitorEnabled ? '配置监控' : '接入监控',
      onClick: () =>
        monitorEnabled ? window.goMonitorProcesses?.(ip, true) : window.PlatformMonitor?.open(ip),
    });
    if (monitorEnabled) {
      entries.push({ key: 'monitor-disable', label: '停用监控', onClick: () => void disableMonitorFor(ip) });
    }
    entries.push({ key: 'upgrade', label: '升级', onClick: () => openUpgradePage(ip) });
    entries.push({ key: 'gc', label: '存储垃圾处理', onClick: () => openGc(env) });
    if (product === 'HCI') {
      entries.push({ key: 'log-server', label: '部署日志服务器', onClick: () => openLogServer(env) });
    }
  }
  if (ip && (product === 'HCI' || product === 'SCP')) {
    if (registeredIps.value.has(ip)) {
      entries.push({ key: 'pool-update', label: '更新资源池', onClick: () => openUpdatePool(ip) });
      entries.push({ key: 'pool-detail', label: '查看资源池详情', onClick: () => void viewPoolDetailByIp(ip, product) });
    } else {
      entries.push({
        key: 'pool-register',
        label: '注册到资源池',
        onClick: () => openRegisterPool(ip, product),
      });
    }
  }
  entries.push({ key: 'delete', label: '删除环境', danger: true, onClick: () => void deleteEnv(env) });
  void key;
  return entries;
}

function nodeHealthCell(env: EnvRecord): ReturnType<typeof h> {
  const text = String(env.node_health || '-');
  const tone = nodeHealthTone(typeof env.node_health === 'string' ? env.node_health : undefined);
  const toneClass = tone === 'ok' ? 'tone-ok' : tone === 'warn' ? 'tone-warn' : tone === 'bad' ? 'tone-bad' : '';
  return h('span', { class: ['env-node-health', toneClass] }, text);
}

function statusCell(env: EnvRecord): ReturnType<typeof h> {
  const ip = String(env.cluster_ip || '');
  if (ip && upgrading.value[ip]) {
    return h(
      'button',
      {
        type: 'button',
        class: 'st pending env-upgrading-btn',
        title: '点击查看升级日志',
        onClick: (event: MouseEvent) => {
          event.stopPropagation();
          openUpgrade(ip);
        },
      },
      '● 升级中',
    );
  }
  const status = String(env.status || '未知');
  return h('span', { class: ['st', envStatusClass(status)] }, status);
}

function monitorCell(env: EnvRecord): ReturnType<typeof h> {
  const count = Number(env.monitor_node_count);
  if (count > 0) {
    return h('span', { class: 'env-monitor' }, [
      h('span', { class: 'st success' }, monitorCollectedText(env)),
      h('span', { class: 'env-monitor-count' }, `(${count}节点)`),
    ]);
  }
  return h('span', { class: ['st', 'idle'] }, monitorCollectedText(env));
}

function productCell(env: EnvRecord): ReturnType<typeof h> {
  const name = normalizeProductName(env.product);
  const label = h('span', { class: 'env-list-product' }, name);
  // 告警槽位绝对定位在产品名称右侧，不参与居中计算（产品名称始终居中于表格列）
  let slot: ReturnType<typeof h> = h('span', {
    class: 'env-list-alert-slot',
    'aria-hidden': 'true',
  });
  const alerts = env.alerts;
  if (name === 'HCI' && alerts) {
    const offline = Array.isArray(alerts.offlineNodes) ? alerts.offlineNodes : [];
    const storage = Array.isArray(alerts.storageAlerts) ? alerts.storageAlerts : [];
    if (offline.length || storage.length) {
      const tipParts: string[] = [];
      if (offline.length) tipParts.push(`【节点离线】${offline.join('、')}`);
      if (storage.length) tipParts.push(`【存储告警】\n${storage.join('\n')}`);
      slot = h(
        'span',
        {
          class: 'env-list-alert',
          title: tipParts.join('\n'),
          'aria-label': tipParts.join('；'),
        },
        [h(AlertTriangle, { size: 14, 'aria-hidden': 'true' })],
      );
    }
  }
  return h('span', { class: 'env-product-cell' }, [label, slot]);
}

function identityCell(env: EnvRecord): ReturnType<typeof h> {
  const { title, address } = envIdentity(env);
  const main: ReturnType<typeof h>[] = [
    h('span', { class: 'env-list-name', title }, title),
  ];
  if (address && address !== title) {
    main.push(h('span', { class: 'env-list-address', title: address }, address));
  }
  return h('div', { class: 'env-list-identity' }, [
    h('span', { class: 'env-list-icon', 'aria-hidden': 'true' }, [h(Server, { size: 16 })]),
    h('span', { class: 'env-list-main' }, main),
  ]);
}

function actionsCell(env: EnvRecord): ReturnType<typeof h> {
  const key = envSelectionKey(env);
  const ip = String(env.cluster_ip || '');
  const gcTask = ip ? runningGcByIp.value.get(ip) : undefined;
  const gcStatus = gcTask
    ? h(
        NButton,
        {
          size: 'tiny',
          secondary: true,
          type: 'info',
          class: 'env-gc-status-btn',
          'aria-label': `存储垃圾处理进行中 ${gcTask.done}/${gcTask.total}`,
          title: '存储垃圾处理进行中，点击查看进度',
          onClick: (event: MouseEvent) => {
            event.stopPropagation();
            openOpsTask(gcTask);
          },
        },
        {
          default: () => [
            h(LoaderCircle, { size: 12, class: 'env-gc-spin', 'aria-hidden': 'true' }),
            `处理中 ${gcTask.done}/${gcTask.total}`,
          ],
        },
      )
    : null;
  const more = h(
    NPopover,
    {
      show: menuKey.value === key,
      trigger: 'click',
      placement: 'bottom-end',
      'onUpdate:show': (show: boolean) => {
        menuKey.value = show ? key : null;
      },
    },
    {
      trigger: () =>
        h(
          NButton,
          {
            size: 'small',
            quaternary: true,
            class: 'env-more-button',
            'aria-label': '更多操作',
          },
          { default: () => '更多' },
        ),
      default: () =>
        h(
          'div',
          { class: 'env-action-menu', role: 'menu' },
          buildMenuEntries(env).map((entry) =>
            h(
              'button',
              {
                key: entry.key,
                type: 'button',
                role: 'menuitem',
                class: ['env-action-item', entry.danger ? 'danger' : ''],
                onClick: (event: MouseEvent) => {
                  event.stopPropagation();
                  menuKey.value = null;
                  entry.onClick();
                },
              },
              entry.label,
            ),
          ),
        ),
    },
  );
  return h('div', { class: 'env-row-actions' }, [gcStatus, more].filter(Boolean));
}

function buildEnvColumns(): DataTableColumns<EnvRecord> {
  void menuKey.value;
  void acgProduct.value;
  void upgrading.value;
  void registeredIps.value;
  void selectedKeys.value;
  void batchBusy.value;
  void runningGcByIp.value;
  const columns: DataTableColumns<EnvRecord> = [];
  for (const key of envColumnKeys()) {
    const width = envColumnWidths()[key] || 100;
    const base = {
      key,
      width,
      align: 'center' as const,
      titleAlign: 'center' as const,
      className: `env-col-${key}`,
    };
    if (key === 'selection') {
      columns.push({
        ...base,
        title: () =>
          h(NCheckbox, {
            checked: allSelected.value,
            indeterminate: someSelected.value,
            disabled: batchBusy.value || sortedEnvs.value.length === 0,
            'aria-label': '选择全部筛选结果',
            'onUpdate:checked': (checked: boolean) => toggleSelectAll(checked),
          }),
        render: (row) => {
          const rowKey = envSelectionKey(row);
          const label = String(
            row.cluster_ip || row.display_name || row.manage_ip || rowKey || '',
          );
          return h(NCheckbox, {
            checked: selectedKeys.value.has(rowKey),
            disabled: batchBusy.value || !rowKey,
            'aria-label': `选择环境 ${label}`,
            'onUpdate:checked': (checked: boolean) => toggleRowSelection(row, checked),
          });
        },
      });
      continue;
    }
    if (key === 'cluster_ip') {
      columns.push({
        ...base,
        align: 'left' as const,
        titleAlign: 'center' as const,
        className: 'env-col-cluster_ip env-col-identity',
        title: '环境',
        render: (row) => identityCell(row),
      });
      continue;
    }
    if (key === 'product') {
      columns.push({ ...base, title: '产品', render: (row) => productCell(row) });
      continue;
    }
    if (key === 'version') {
      columns.push({
        ...base,
        title: '版本',
        sorter: (a, b) => compareVersionsDesc(versionDisplay(a), versionDisplay(b)),
        sortOrder:
          sortState.value?.columnKey === 'version' ? sortState.value.order : undefined,
        render: (row) => textOrDash(versionDisplay(row)),
      });
      continue;
    }
    if (key === 'arch') {
      columns.push({ ...base, title: '架构', render: (row) => textOrDash(row.arch) });
      continue;
    }
    if (key === 'node_health') {
      columns.push({ ...base, title: '节点状态', render: (row) => nodeHealthCell(row) });
      continue;
    }
    if (key === 'status') {
      columns.push({ ...base, title: '状态', render: (row) => statusCell(row) });
      continue;
    }
    if (key === 'group_info') {
      columns.push({
        ...base,
        title: '类型',
        render: (row) => envGroupText(row, acgProduct.value || isAcgEnv(row)),
      });
      continue;
    }
    if (key === 'user_info') {
      columns.push({
        ...base,
        title: '使用人',
        ellipsis: { tooltip: true },
        render: (row) => textOrDash(row.user_info),
      });
      continue;
    }
    if (key === 'purpose') {
      columns.push({
        ...base,
        title: '用途',
        ellipsis: { tooltip: true },
        render: (row) => textOrDash(row.purpose),
      });
      continue;
    }
    if (key === 'monitor') {
      columns.push({ ...base, title: '监控采集', render: (row) => monitorCell(row) });
      continue;
    }
    if (key === 'actions') {
      columns.push({
        ...base,
        title: '操作',
        fixed: 'right',
        render: (row) => actionsCell(row),
      });
    }
  }
  return columns;
}

const envColumns = computed<DataTableColumns<EnvRecord>>(() => buildEnvColumns());

function onSorterChange(sortStateValue: unknown): void {
  const state = Array.isArray(sortStateValue) ? sortStateValue[0] : sortStateValue;
  const key =
    state && typeof state === 'object' && 'columnKey' in state
      ? String((state as { columnKey?: unknown }).columnKey ?? '')
      : '';
  const order =
    state && typeof state === 'object' && 'order' in state
      ? (state as { order?: unknown }).order
      : null;
  if (!key || (order !== 'ascend' && order !== 'descend')) {
    sortState.value = null;
  } else {
    sortState.value = { columnKey: key, order };
  }
  envPage.value = 1;
}

function poolTextCell(
  row: ResourcePoolRecord,
  key: keyof ResourcePoolRecord,
  tooltip?: string,
): ReturnType<typeof h> {
  const value = row[key];
  const text = textOrDash(value);
  return h('span', { class: 'env-pool-text', title: tooltip }, text);
}

function buildPoolColumns(): DataTableColumns<ResourcePoolRecord> {
  const def = (key: string) => ({
    key,
    width: POOL_COLUMN_WIDTHS[key] || 120,
    align: 'center' as const,
    titleAlign: 'center' as const,
    className: `env-col-${key}`,
  });
  return [
    {
      ...def('cluster_ip'),
      title: '集群IP',
      render: (row) => poolTextCell(row, 'cluster_ip'),
    },
    {
      ...def('local_status'),
      title: '本地状态',
      render: (row) =>
        poolTextCell(row, 'local_status', '本地硬件库 cluster_status（busy=本地有人占用，非资源池状态）'),
    },
    {
      ...def('local_version'),
      title: '本地版本',
      render: (row) => poolTextCell(row, 'local_version'),
    },
    {
      ...def('local_user'),
      title: '本地负责人',
      render: (row) => poolTextCell(row, 'local_user'),
    },
    {
      ...def('is_registered'),
      title: '注册状态',
      render: (row) =>
        h('span', { class: ['st', row.is_registered ? 'success' : 'idle'] }, row.is_registered ? '已注册' : '未注册'),
    },
    {
      ...def('product'),
      title: '产品类型',
      render: (row) =>
        h('span', { class: 'env-pool-text', title: '该环境对应的产品类型（来自本地 cluster.product 字段）' },
          textOrDash(resourcePoolProduct(row))),
    },
    {
      ...def('remote_version'),
      title: '资源池版本',
      render: (row) => poolTextCell(row, 'remote_version'),
    },
    {
      ...def('remote_status'),
      title: '资源池状态',
      render: (row) => {
        const key = resourcePoolStatusKey(row);
        if (!key) return h('span', { class: 'env-muted' }, '-');
        const display = resourcePoolStatusDisplay(key);
        return h('span', { class: ['st', display.cls] }, display.label);
      },
    },
    {
      ...def('actions'),
      title: '操作',
      fixed: 'right',
      render: (row) => poolActionsCell(row),
    },
  ];
}

const poolColumns = computed<DataTableColumns<ResourcePoolRecord>>(() => buildPoolColumns());

function poolActionsCell(row: ResourcePoolRecord): ReturnType<typeof h> {
  const buttons: ReturnType<typeof h>[] = [];
  const host = String(row.cluster_ip || row.host || '');
  buttons.push(
    h(
      NButton,
      {
        size: 'tiny',
        quaternary: true,
        onClick: (event: MouseEvent) => {
          event.stopPropagation();
          openResourceDetail(row as unknown as Record<string, unknown>);
        },
      },
      { default: () => '详情' },
    ),
  );
  if (!row.is_registered) {
    buttons.push(
      h(
        NButton,
        {
          size: 'tiny',
          secondary: true,
          onClick: (event: MouseEvent) => {
            event.stopPropagation();
            openRegisterPool(host, resourcePoolProduct(row) || currentProduct().toUpperCase());
          },
        },
        { default: () => '注册到资源池' },
      ),
    );
  } else {
    const id = String(row.remote_id || row.id || '');
    buttons.push(
      h(
        NButton,
        {
          size: 'tiny',
          quaternary: true,
          onClick: (event: MouseEvent) => {
            event.stopPropagation();
            relationsId.value = id;
            relationsOpen.value = true;
          },
        },
        { default: () => '关联' },
      ),
      h(
        NButton,
        {
          size: 'tiny',
          quaternary: true,
          onClick: (event: MouseEvent) => {
            event.stopPropagation();
            openUpdatePool(host);
          },
        },
        { default: () => '更新' },
      ),
      h(
        NButton,
        {
          size: 'tiny',
          quaternary: true,
          onClick: (event: MouseEvent) => {
            event.stopPropagation();
            void unlockPool(id);
          },
        },
        { default: () => '释放' },
      ),
      h(
        NButton,
        {
          size: 'tiny',
          quaternary: true,
          type: 'error',
          onClick: (event: MouseEvent) => {
            event.stopPropagation();
            void deletePool(id);
          },
        },
        { default: () => '删除' },
      ),
    );
  }
  return h('div', { class: 'env-pool-actions' }, buttons);
}

function applySelections(): void {
  const keys = new Set(sortedEnvs.value.map((row) => envSelectionKey(row)));
  const next = new Set<string>();
  for (const key of selectedKeys.value) {
    if (keys.has(key)) next.add(key);
  }
  if (next.size !== selectedKeys.value.size) selectedKeys.value = next;
}

watch(sortedEnvs, () => {
  applySelections();
});

watch(searchText, () => {
  envPage.value = 1;
  poolPage.value = 1;
});

// ---------------------------------------------------------------- 数据加载

async function loadUpgrading(): Promise<void> {
  try {
    const records = await fetchRunningUpgradeRecords();
    const map: Record<string, { recordId: string | number; status: string }> = {};
    for (const record of records) {
      if (!record.cluster_ip) continue;
      map[record.cluster_ip] = { recordId: record.id, status: record.status };
    }
    upgrading.value = map;
  } catch (error) {
    console.warn('[升级] 加载升级状态失败:', error);
  }
}

async function reload(): Promise<void> {
  if (dataSource.value === 'pool') {
    await loadPoolData();
    return;
  }
  const seq = ++loadSeq;
  if (!envs.value.length) loading.value = true;
  loadError.value = '';
  try {
    const listPromise = fetchEnvList();
    const capPromise = fetchMonitorCapacity();
    const upPromise = loadUpgrading();
    const [list, capRes] = await Promise.all([listPromise, capPromise, upPromise]);
    if (seq !== loadSeq) return;
    envs.value = list;
    const capData = capRes && capRes.code === 0 ? capRes.data : null;
    if (capData) {
      capacity.value = {
        used: Number(capData.used) || 0,
        max: Number(capData.max) || 0,
        remaining: Number(capData.remaining) || 0,
        percent: Number(capData.percent) || 0,
      };
    }
    if (window.detailAllData && typeof window.detailAllData === 'object') {
      window.detailAllData.envs = list;
    }
    if (!acgProduct.value) {
      const ips = new Set<string>();
      for (const product of ['hci', 'scp']) {
        try {
          const matched = await fetchLocalMatched(product);
          if (seq !== loadSeq) return; // 已被更新的 reload 取代，丢弃过期响应
          for (const item of matched) {
            if (item.is_registered && item.cluster_ip) ips.add(item.cluster_ip);
          }
        } catch {
          if (seq !== loadSeq) return;
        }
      }
      if (seq !== loadSeq) return;
      registeredIps.value = ips;
    } else {
      registeredIps.value = new Set();
    }
    if (seq !== loadSeq) return;
    lastUpdate.value = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const linked = pendingEnvIp;
    pendingEnvIp = null;
    if (linked) {
      const match = list.find((env) => env.cluster_ip === linked || env.manage_ip === linked);
      if (match) openDrawer(match);
      else message.info('当前产品下找不到该环境');
    }
  } catch (error) {
    if (seq !== loadSeq) return;
    if (!envs.value.length) loadError.value = errorText(error);
    console.error('[环境] 加载失败:', error);
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

async function loadPoolData(): Promise<void> {
  const seq = ++poolSeq;
  if (!poolRecords.value.length) poolLoading.value = true;
  poolError.value = '';
  try {
    const product = window.PlatformProduct?.current();
    // HCI&SCP 合并后资源池仍按硬件产品区分 HCI（CLUSTER）与 SCP 两类目
    const current = String(product || 'hci').toLowerCase();
    const products = current === 'hci' ? ['hci', 'scp'] : [current];
    const results = await Promise.all(
      products.map(async (name, index) => {
        try {
          return await fetchLocalMatched(name);
        } catch (error) {
          if (index === 0) throw error;
          console.warn('[资源池]', error);
          return [] as ResourcePoolRecord[];
        }
      }),
    );
    if (seq !== poolSeq) return;
    poolRecords.value = results.flat();
    lastUpdate.value = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  } catch (error) {
    if (seq !== poolSeq) return;
    if (!poolRecords.value.length) poolError.value = errorText(error);
    console.error('[资源池] 加载失败:', error);
  } finally {
    if (seq === poolSeq) poolLoading.value = false;
  }
}

// ---------------------------------------------------------------- 页头动作

async function refreshPage(): Promise<void> {
  await reload();
}

function openCollectConfig(): void {
  window.openCollectModal?.();
}

function openImport(): void {
  window.openImportModal?.();
}

async function syncInfo(): Promise<void> {
  if (syncBusy.value) return;
  syncBusy.value = true;
  syncState.value = '';
  syncText.value = '正在从环境管理平台同步信息…';
  try {
    const result = await syncEnvironmentInfo();
    const { text, state } = buildSyncMessage(result);
    syncText.value = text;
    syncState.value = state;
    await reload();
  } catch (error) {
    syncState.value = 'error';
    syncText.value = `同步失败：${errorText(error)}`;
  } finally {
    syncBusy.value = false;
  }
}

// ---------------------------------------------------------------- 标签页/数据源

function switchTab(tab: TabId): void {
  if (tab !== 'list') closeDrawer();
  activeTab.value = tab;
}

function switchDataSource(source: DataSource): void {
  if (acgProduct.value) return;
  if (source === dataSource.value) return;
  closeDrawer();
  dataSource.value = source;
  try {
    localStorage.setItem('env_data_source', source);
  } catch {
    /* 忽略存储异常 */
  }
  if (source === 'pool') {
    selectedKeys.value = new Set();
    poolPage.value = 1;
    void loadPoolData();
  } else {
    envPage.value = 1;
    void reload();
  }
}

function onEnvQuickChange(key: 'group_info' | 'arch', event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  envQuick.value = { ...envQuick.value, [key]: value };
  envPage.value = 1;
}

function onPoolQuickChange(key: 'is_registered' | 'remote_status', event: Event): void {
  const value = (event.target as HTMLSelectElement).value;
  poolQuick.value = { ...poolQuick.value, [key]: value };
  poolPage.value = 1;
}

function toggleColumn(key: string, checked: boolean): void {
  const next = new Set(visibleColumnKeys.value);
  if (checked) next.add(key);
  else next.delete(key);
  if (!next.size) return;
  visibleColumnKeys.value = PICKABLE_COLUMNS.map((col) => col.key).filter((colKey) => next.has(colKey));
  try {
    localStorage.setItem(VISIBLE_COLUMNS_KEY, JSON.stringify(visibleColumnKeys.value));
  } catch {
    /* 忽略存储异常 */
  }
}

// ---------------------------------------------------------------- 批量删除/删除

interface ConfirmActionOptions {
  title: string;
  lead: string;
  detail?: string;
  positiveText: string;
  danger?: boolean;
  onConfirm: () => void;
}

function confirmAction(options: ConfirmActionOptions): void {
  dialog.warning({
    title: options.title,
    content: () =>
      h('div', { class: 'env-confirm-body' }, [
        h('p', { class: 'env-confirm-lead' }, options.lead),
        ...(options.detail ? [h('p', { class: 'env-confirm-detail' }, options.detail)] : []),
      ]),
    positiveText: options.positiveText,
    negativeText: '取消',
    positiveButtonProps: options.danger ? { type: 'error' } : undefined,
    onPositiveClick: options.onConfirm,
  });
}

function deleteSelectedEnvironments(): void {
  if (batchBusy.value) return;
  const keys = Array.from(selectedKeys.value);
  if (!keys.length) {
    message.info('请先勾选要删除的环境');
    return;
  }
  const count = keys.length;
  const [lead, detail] = batchRemoveConfirmText(count, currentProduct()).split('\n\n');
  confirmAction({
    title: `批量删除 ${count} 个环境`,
    lead,
    detail,
    positiveText: '删除',
    danger: true,
    onConfirm: () => {
      void runBatchDelete(keys);
    },
  });
}

async function runBatchDelete(keys: string[]): Promise<void> {
  if (batchBusy.value) return;
  batchBusy.value = true;
  try {
    const { removed, failed } = await batchRemoveEnvironments(keys);
    if (removed && !failed) {
      const next = new Set(selectedKeys.value);
      for (const key of keys) next.delete(key);
      selectedKeys.value = next;
    }
    const text = `批量删除完成：已删除 ${removed} 个${failed ? `，失败 ${failed} 个` : ''}`;
    if (failed) message.warning(text);
    else message.success(text);
    await reload();
  } catch (error) {
    message.error(`批量删除失败: ${errorText(error)}`);
  } finally {
    batchBusy.value = false;
  }
}

function deleteEnv(env: EnvRecord): void {
  const key = envSelectionKey(env);
  if (!key) return;
  confirmAction({
    title: '删除环境',
    lead: `确认删除环境 ${key} 吗？`,
    detail: '仅从 env_info 表移除该环境记录，历史测试/巡检/升级记录会保留。',
    positiveText: '删除',
    danger: true,
    onConfirm: () => {
      void runDeleteEnv(key);
    },
  });
}

async function runDeleteEnv(key: string): Promise<void> {
  try {
    const data = await deleteEnvironment(key);
    if (data.success) {
      message.success(`已删除环境 ${key}`);
      await reload();
    } else {
      message.error(`删除失败: ${data.error || '未知错误'}`);
    }
  } catch (error) {
    message.error(`请求失败: ${errorText(error)}`);
  }
}

// ---------------------------------------------------------------- 抽屉/ACG

function openDrawer(env: EnvRecord): void {
  drawerEnv.value = env;
  drawerOpen.value = true;
}

function closeDrawer(): void {
  drawerOpen.value = false;
}

function openAcgCreate(): void {
  acgMode.value = 'create';
  acgEnv.value = null;
  acgOpen.value = true;
}

function openAcgEdit(env: EnvRecord): void {
  acgMode.value = 'edit';
  acgEnv.value = env;
  closeDrawer();
  void nextTick(() => {
    acgOpen.value = true;
  });
}

function onAcgSaved(_envKey?: unknown): void {
  closeDrawer();
  void reload();
}

async function probeAcg(env: EnvRecord): Promise<void> {
  const key = envSelectionKey(env);
  if (!key) return;
  message.info('正在探活…');
  try {
    const item = await probeAcgEnvironment(key);
    if (item.online) {
      message.success(`探活成功：${item.arch || '-'} · ${item.node_count ?? 0} 个节点`);
      await reload();
    } else {
      message.error(`探活失败：${item.probe_error || '未知原因'}`);
    }
  } catch (error) {
    message.error(`探活失败：${errorText(error)}`);
  }
}

// ---------------------------------------------------------------- 升级/GC/日志/监控/测试套/详情

function openUpgrade(ip: string): void {
  if (!ip) return;
  if (upgradeOpen.value && upgradeClusterIp.value === ip) {
    upgradeRef.value?.restore?.();
    return;
  }
  upgradeClusterIp.value = ip;
  upgradeOpen.value = true;
}

function openUpgradePage(ip: string): void {
  if (!ip) return;
  if (window.PlatformUpgrade?.open) {
    window.PlatformUpgrade.open(ip);
    return;
  }
  window.ConsoleRouter?.go('upgrades', { tab: 'create', env: ip });
}

function onDrawerUpgrade(envOrIp: EnvRecord | string): void {
  const ip = typeof envOrIp === 'string' ? envOrIp : String(envOrIp.cluster_ip || '');
  openUpgradePage(ip);
}

function goTestSuites(ip: string): void {
  if (!ip) return;
  window.ConsoleRouter?.go('test-suite', { tab: 'suite', env: ip });
}

function openGc(env: EnvRecord): void {
  const ip = String(env.cluster_ip || '');
  if (!ip) return;
  gcClusterIp.value = ip;
  gcProgress.value = null;
  gcOpen.value = true;
}

function openLogServer(env: EnvRecord): void {
  const ip = String(env.cluster_ip || '');
  if (!ip) return;
  logServerClusterIp.value = ip;
  logServerIp.value = String(env.log_server_ip || '');
  logServerOpen.value = true;
}

function disableMonitorFor(ip: string): void {
  if (!ip) return;
  confirmAction({
    title: '停用监控',
    lead: '确定要停用该环境的监控吗？',
    detail: `目标环境：${ip}`,
    positiveText: '停用',
    onConfirm: () => {
      void runDisableMonitor(ip);
    },
  });
}

async function runDisableMonitor(ip: string): Promise<void> {
  try {
    const res = await disableMonitoring(ip);
    if (res.code === 0) {
      message.success('监控已停用');
      await reload();
    } else {
      message.error(res.msg || '停用失败');
    }
  } catch (error) {
    message.error(`停用失败: ${errorText(error)}`);
  }
}

function onLogServerSaved(ip?: unknown): void {
  if (typeof ip === 'string' && ip) {
    logServerIp.value = ip;
  }
  void reload();
}

// ---------------------------------------------------------------- 资源池

function openResourceDetail(resource: Record<string, unknown>): void {
  detailResource.value = resource;
  detailOpen.value = true;
}

function openUpdatePool(clusterIp: string): void {
  updateClusterIp.value = clusterIp;
  updateOpen.value = true;
}

function openRegisterPool(ip: string, product: string): void {
  registerIp.value = ip;
  registerProduct.value = product;
  registerOpen.value = true;
}

async function onPoolChanged(): Promise<void> {
  if (dataSource.value === 'pool') await loadPoolData();
  else await reload();
}

async function viewPoolDetailByIp(ip: string, product: string): Promise<void> {
  if (!poolRecords.value.length) await loadPoolData();
  const match = poolRecords.value.find((record) => {
    const desc = record.remote_descriptor || record.descriptor || {};
    return (
      record.cluster_ip === ip ||
      String(desc.cluster_ip || '') === ip ||
      String(desc.ip || '') === ip
    );
  });
  if (!match) {
    message.info('资源池视图中未找到该集群（可能未注册或数据未加载完）');
    return;
  }
  const resource: Record<string, unknown> = {
    ...match,
    _id: match.remote_id,
    category: product === 'SCP' ? 'SCP' : 'CLUSTER',
    descriptor: match.remote_descriptor || {},
    status: match.remote_status,
    users: match.remote_users || [],
    update_time: match.remote_update_time,
  };
  openResourceDetail(resource);
}

function unlockPool(id: string): void {
  if (!id) return;
  confirmAction({
    title: '释放资源',
    lead: '确认释放该资源？占用用户将被解除。',
    positiveText: '释放',
    danger: true,
    onConfirm: () => {
      void runUnlockPool(id);
    },
  });
}

async function runUnlockPool(id: string): Promise<void> {
  try {
    const data = await unlockResourcePool(id);
    message.success(`已释放 ${data.total ?? 0} 个资源`);
    await loadPoolData();
  } catch (error) {
    message.error(`释放失败: ${errorText(error)}`);
  }
}

function deletePool(id: string): void {
  if (!id) return;
  const shortId = id.slice(0, 8);
  confirmAction({
    title: '删除资源',
    lead: `确认删除资源 ${shortId}...？`,
    detail: '如果是 HCI 集群，将级联删除关联的 NODE 与 STORAGE。',
    positiveText: '继续',
    danger: true,
    onConfirm: () => {
      void runDeletePoolConfirm(id);
    },
  });
}

async function runDeletePoolConfirm(id: string): Promise<void> {
  try {
    const dry = await deleteResourcePool(id, true);
    const cluster = (dry.cluster || {}) as Record<string, unknown>;
    const nodes = Array.isArray(dry.nodes) ? dry.nodes : [];
    const storages = Array.isArray(dry.storages) ? dry.storages : [];
    const summary: string[] = [];
    if (Object.keys(cluster).length) {
      summary.push(`集群 ${cluster.cluster_ip || cluster.host || id} (版本 ${cluster.version || '-'})`);
    }
    if (nodes.length) summary.push(`关联 NODE: ${nodes.length} 个`);
    if (storages.length) summary.push(`关联 STORAGE: ${storages.length} 个`);
    confirmAction({
      title: '确认永久删除',
      lead: '将永久删除以下资源：',
      detail: `${summary.join('\n')}\n\n此操作不可撤销，确认继续？`,
      positiveText: '永久删除',
      danger: true,
      onConfirm: () => {
        void runDeletePool(id);
      },
    });
  } catch (error) {
    message.error(`删除失败: ${errorText(error)}`);
  }
}

async function runDeletePool(id: string): Promise<void> {
  try {
    await deleteResourcePool(id, false);
    message.success('删除成功');
    await loadPoolData();
  } catch (error) {
    message.error(`删除失败: ${errorText(error)}`);
  }
}

// ---------------------------------------------------------------- 运维动作条

function openOpsTask(task: EnvOpsTask): void {
  if (task.kind === 'gc' && task.taskId) {
    gcClusterIp.value = task.target;
    gcProgress.value = { taskId: task.taskId, items: task.items ?? undefined };
    gcOpen.value = true;
    return;
  }
  const timeText = task.finishedAt
    ? new Date(task.finishedAt).toLocaleString('zh-CN', { hour12: false })
    : '-';
  const statusText =
    task.status === 'running' ? '进行中' : task.status === 'success' ? '已完成' : '失败';
  dialog.info({
    title: task.label,
    content: () =>
      h('div', { class: 'env-confirm-body' }, [
        h('p', { class: 'env-confirm-detail' }, [
          `目标：${task.target}`,
          `状态：${statusText}`,
          `时间：${timeText}`,
        ].join('\n')),
        h('p', { class: 'env-confirm-lead' }, task.message),
      ]),
    positiveText: '知道了',
  });
}

function clearFinishedOps(): void {
  envOpsClearFinished();
}

// ---------------------------------------------------------------- 生命周期

function startTimers(): void {
  if (!upgradingTimer) {
    upgradingTimer = window.setInterval(() => {
      if (active.value && dataSource.value === 'local') void loadUpgrading();
    }, UPGRADE_POLL_MS);
  }
  if (!opsTimer) {
    opsTimer = window.setInterval(() => {
      opsTick.value = Date.now();
    }, OPS_TICK_MS);
  }
}

function stopTimers(): void {
  if (upgradingTimer) {
    window.clearInterval(upgradingTimer);
    upgradingTimer = null;
  }
  if (opsTimer) {
    window.clearInterval(opsTimer);
    opsTimer = null;
  }
}

function activate(): void {
  if (active.value) return;
  active.value = true;
  acgProduct.value = isAcgProduct();
  envOpsLoad();
  resumeGcPollingForCurrentProduct();
  if (acgProduct.value) dataSource.value = 'local';
  const params = window.getPageParams?.('environments');
  const envIp = params?.envIp ? String(params.envIp) : '';
  pendingEnvIp = envIp || null;
  if (pendingEnvIp) dataSource.value = 'local';
  activeTab.value = 'list';
  startTimers();
  if (dataSource.value === 'pool') void loadPoolData();
  else void reload();
}

function deactivate(): void {
  if (!active.value) return;
  active.value = false;
  pendingEnvIp = null;
  stopTimers();
  stopAllGcPolling(true);
  closeDrawer();
  drawerEnv.value = null;
  acgOpen.value = false;
  upgradeOpen.value = false;
  gcOpen.value = false;
  gcProgress.value = null;
  logServerOpen.value = false;
  detailOpen.value = false;
  updateOpen.value = false;
  registerOpen.value = false;
  relationsOpen.value = false;
  menuKey.value = null;
}

// ---------------------------------------------------------------- 全局桥接

function monitorProcesses(clusterIp: string, isEdit = false): void {
  window.ConsoleRouter?.go('monitor-processes', {
    clusterIp,
    isEnable: String(!isEdit),
  });
}

function nicModel(nic: Record<string, unknown> | null | undefined): string {
  return nicModelLabel(nic);
}

function showUpgrade(ip: string): void {
  openUpgrade(ip);
}

function registerGlobals(): void {
  window.initEnvironmentsPage = activate;
  window.destroyEnvironmentsPage = deactivate;
  window.loadEnvData = reload;
  window.refreshEnvironmentsPage = refreshPage;
  window.goMonitorProcesses = monitorProcesses;
  window.nicModelLabel = nicModel;
  window.showUpgradeModal = showUpgrade;
}

function unregisterGlobals(): void {
  if (window.loadEnvData === reload) window.loadEnvData = undefined;
  if (window.initEnvironmentsPage === activate) window.initEnvironmentsPage = undefined;
  if (window.destroyEnvironmentsPage === deactivate) window.destroyEnvironmentsPage = undefined;
  if (window.refreshEnvironmentsPage === refreshPage) window.refreshEnvironmentsPage = undefined;
  if (window.goMonitorProcesses === monitorProcesses) window.goMonitorProcesses = undefined;
  if (window.nicModelLabel === nicModel) window.nicModelLabel = undefined;
  if (window.showUpgradeModal === showUpgrade) {
    window.showUpgradeModal = () => {
      /* 环境页已卸载，暂不支持升级弹窗 */
    };
  }
}

onMounted(() => {
  registerGlobals();
  const pageEl = document.getElementById('page-environments');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  deactivate();
  unregisterGlobals();
});
</script>

<style scoped>
.env-page {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

.env-header {
  margin-bottom: 24px;
}

.env-header .sub {
  margin: 0;
  color: var(--t2);
  font-size: var(--env-caption-font);
}

.env-management-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.env-sync-result,
.env-alert {
  margin-bottom: 12px;
}

.env-alert-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.env-alert-msg {
  word-break: break-word;
}

#env-summary {
  margin-bottom: 0;
}

.tone-ok {
  color: var(--g);
}

.tone-warn {
  color: var(--y);
}

.tone-bad {
  color: var(--r);
}

.tone-accent {
  color: var(--c);
}

.tone-muted {
  color: var(--t2);
}

.env-muted {
  color: var(--t2);
}

.env-cap-track {
  height: 6px;
  margin-top: 6px;
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  overflow: hidden;
  min-width: 120px;
}

.env-cap-fill {
  height: 100%;
  border-radius: inherit;
  background: currentcolor;
  transition: width 0.3s ease;
}

.env-batch-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin-bottom: 10px;
  padding: 6px 10px 6px 12px;
  border: 1px solid var(--bd);
  border-left: 3px solid var(--c);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
}

.env-batch-info {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  min-width: 0;
}

.env-batch-count {
  color: var(--t1);
  font-size: var(--env-list-font);
  font-weight: var(--fw-semibold, 600);
  white-space: nowrap;
}

.env-batch-hint {
  color: var(--t2);
  font-size: var(--env-caption-font);
}

.env-batch-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.env-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.env-toolbar-left,
.env-toolbar-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.env-search {
  width: 220px;
}

.env-quick-select {
  height: 30px;
  padding: 0 8px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--env-list-font);
  transition: border-color 0.15s ease, background-color 0.15s ease, transform 0.1s ease;
}

.env-quick-select:hover {
  border-color: var(--input-border-hover);
}

.env-quick-select:active {
  border-color: var(--c);
  transform: translateY(1px);
}

.env-col-picker {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 140px;
}

.env-table :deep(th) {
  font-size: var(--env-caption-font);
  white-space: nowrap;
}

.env-table :deep(td) {
  font-size: var(--env-list-font);
}

.env-table :deep(.n-data-table-td) {
  padding-top: 6px;
  padding-bottom: 6px;
  vertical-align: middle;
}

.env-table :deep(.env-row) {
  cursor: pointer;
}

.env-table :deep(.env-row:focus-visible) {
  outline: 2px solid var(--c);
  outline-offset: -2px;
}

.env-table :deep(.env-row-selected td) {
  background: var(--hover-bg);
}

.env-page :deep(.env-list-identity) {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  /* 图标固定贴左，名称/地址从固定左起点左对齐（与表头「环境」左侧对齐），行间不随文字长度漂移 */
  padding: 0 0 0 38px;
  overflow: hidden;
  text-align: left;
}

.env-page :deep(.env-list-icon) {
  position: absolute;
  top: 50%;
  left: 0;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  transform: translateY(-50%);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  color: var(--c);
}

.env-page :deep(.env-list-main) {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  align-items: flex-start;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
}

.env-page :deep(.env-list-name) {
  display: block;
  max-width: 100%;
  overflow: hidden;
  color: var(--t);
  font-weight: var(--fw-semibold, 600);
  white-space: nowrap;
  text-overflow: ellipsis;
}

.env-page :deep(.env-list-address) {
  display: block;
  max-width: 100%;
  overflow: hidden;
  color: var(--t2);
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: var(--env-caption-font);
}

.env-page :deep(.env-product-cell) {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.env-page :deep(.env-list-product) {
  color: var(--t);
}

.env-page :deep(.env-list-alert) {
  position: absolute;
  top: 50%;
  left: 100%;
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  margin-inline-start: 0;
  margin-left: 4px;
  transform: translateY(-50%);
  color: var(--o);
}

.env-page :deep(.env-list-alert-slot) {
  position: absolute;
  top: 50%;
  left: 100%;
  display: inline-flex;
  flex: none;
  width: 14px;
  height: 14px;
  margin-left: 4px;
  transform: translateY(-50%);
}

.env-page :deep(.env-location) {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 2px;
}

.env-page :deep(.env-location-ip) {
  color: var(--c);
  font-weight: var(--fw-semibold, 600);
}

.env-page :deep(.env-location-text) {
  color: var(--t);
}

.env-page :deep(.env-location-sep) {
  color: var(--t2);
}

.env-page :deep(.env-node-health) {
  font-weight: var(--fw-semibold, 600);
}

.env-page :deep(.env-upgrading-btn) {
  border: none;
  cursor: pointer;
  transition: background-color 0.15s ease, transform 0.1s ease;
}

.env-page :deep(.env-upgrading-btn:hover) {
  background: color-mix(in srgb, var(--y) 24%, transparent);
}

.env-page :deep(.env-upgrading-btn:active) {
  background: color-mix(in srgb, var(--y) 32%, transparent);
  transform: translateY(1px);
}

.env-page :deep(.env-monitor) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.env-page :deep(.env-monitor-count) {
  color: var(--t2);
  font-size: var(--env-caption-font);
}


.env-page :deep(.env-pool-actions) {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.env-page :deep(.env-row-actions) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
}

.env-page :deep(.env-gc-status-btn) {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.env-page :deep(.env-gc-spin) {
  animation: env-gc-spin 1s linear infinite;
}

@keyframes env-gc-spin {
  to {
    transform: rotate(360deg);
  }
}

.env-page :deep(.env-pool-text) {
  color: var(--t);
}

.env-ops-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}

.env-ops-title {
  color: var(--t2);
  font-size: var(--env-caption-font);
}

.env-ops-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 10px;
  border: 1px solid var(--bd);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--env-caption-font);
  cursor: pointer;
  transition: background-color 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.1s ease;
}

.env-ops-chip:hover {
  border-color: var(--c);
  background: var(--hover);
}

.env-ops-chip:active {
  border-color: var(--c);
  background: var(--env-press-bg);
  transform: translateY(1px);
}

.env-ops-chip.running {
  color: var(--c);
}

.env-ops-chip.success {
  color: var(--g);
}

.env-ops-chip.failed {
  color: var(--r);
}

.env-ops-dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: var(--platform-radius, 6px);
  background: currentcolor;
}

.env-ops-state {
  color: var(--t2);
}

.env-ops-clear {
  border: none;
  border-radius: var(--radius-xs, 4px);
  background: transparent;
  color: var(--t2);
  font-size: var(--env-caption-font);
  cursor: pointer;
  text-decoration: underline;
  transition: color 0.15s ease, transform 0.1s ease;
}

.env-ops-clear:hover {
  color: var(--t1);
}

.env-ops-clear:active {
  color: var(--c);
  transform: translateY(1px);
}

/* 按钮反馈：过渡、悬停与按下状态（仅环境页作用域，不改公共样式） */
.env-page .env-tabs .env-tab-btn {
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.1s ease;
}

.env-page .env-tabs .env-tab-btn:not(.active):active {
  background: var(--env-press-bg);
  color: var(--text);
}

.env-page .env-tabs .env-tab-btn.active:hover {
  background: color-mix(in srgb, var(--accent) 10%, var(--active));
}

.env-page .env-tabs .env-tab-btn.active:active {
  background: color-mix(in srgb, var(--accent) 20%, var(--active));
}

.env-page .env-tabs .env-tab-btn:active {
  transform: translateY(1px);
}

.env-segment button {
  transition: background-color 0.15s ease, color 0.15s ease, transform 0.1s ease;
}

.env-segment button:not([aria-pressed='true']):active {
  background: var(--env-press-bg);
  color: var(--text);
}

.env-segment button[aria-pressed='true']:hover {
  background: color-mix(in srgb, var(--accent) 10%, var(--active));
}

.env-segment button[aria-pressed='true']:active {
  background: color-mix(in srgb, var(--accent) 20%, var(--active));
}

.env-segment button:active {
  transform: translateY(1px);
}

.env-tab-panel {
  min-height: 0;
}
</style>

<style>
/* 环境页/弹窗/抽屉共用的按下底色：在悬停底色上叠一层文字色，确保暗色、浅色下按下都比悬停明显一档。
   操作菜单会 Teleport 到 body，故定义在 :root 供范围内元素继承。 */
:root {
  --env-press-bg: color-mix(in srgb, var(--t1) 12%, var(--hover));
}

/* 操作菜单由 NPopover Teleport 到 body，不在 .env-page 作用域内，需全局样式 */
.env-action-menu {
  display: flex;
  flex-direction: column;
  min-width: 140px;
  padding: 4px;
  gap: 2px;
}

.env-action-item {
  display: block;
  width: 100%;
  padding: 6px 10px;
  border: none;
  border-radius: var(--radius-sm, 6px);
  background: transparent;
  color: var(--t);
  font-size: var(--env-list-font);
  text-align: left;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease, transform 0.1s ease;
}

.env-action-item:hover,
.env-action-item:focus-visible {
  background: var(--hover-bg);
}

.env-action-item:active {
  background: var(--env-press-bg);
  transform: translateY(1px);
}

.env-action-item.danger {
  color: var(--r);
}

/* 确认弹窗由 useDialog 渲染在 body 下，同样需要全局样式 */
.env-confirm-body p {
  margin: 0;
}

.env-confirm-body p + p {
  margin-top: 8px;
}

.env-confirm-lead {
  color: var(--t1);
  font-size: var(--env-list-font, 13px);
  line-height: 1.6;
}

.env-confirm-detail {
  color: var(--t2);
  font-size: var(--env-caption-font, 12px);
  line-height: 1.6;
  white-space: pre-wrap;
}

/* naive-ui 暗色主题默认把输入控件边框设为透明（1px solid #0000），
   与 --surface-solid 同底色时输入框不可见；环境页与弹窗内统一恢复可见边框。 */
#page-environments :is(.n-input, .n-base-selection),
.env-dialog :is(.n-input, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}

:root:not([data-theme='light']) #page-environments :is(.n-input, .n-base-selection),
:root:not([data-theme='light']) .env-dialog :is(.n-input, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}

/* 按钮反馈：环境页/弹窗/抽屉内 naive-ui 按钮统一过渡与按压反馈 */
#page-environments .n-button,
.env-dialog .n-button,
#env-detail-drawer .n-button {
  transition: color 0.2s ease, background-color 0.2s ease, border-color 0.2s ease, opacity 0.2s ease, transform 0.08s ease;
}

#page-environments .n-button:not(.n-button--disabled):not(.n-button--loading):active,
.env-dialog .n-button:not(.n-button--disabled):not(.n-button--loading):active,
#env-detail-drawer .n-button:not(.n-button--disabled):not(.n-button--loading):active {
  transform: translateY(1px);
}

/* 默认/次要/文字按钮：hover 给底色、按下再深一档，避免默认只有文字变蓝、按压反而变浅 */
:is(#page-environments, .env-dialog, #env-detail-drawer) .n-button.n-button--default-type:not(.n-button--disabled) {
  --n-color-hover: color-mix(in srgb, var(--t1) 14%, transparent) !important;
  --n-color-pressed: color-mix(in srgb, var(--t1) 24%, transparent) !important;
  --n-color-focus: color-mix(in srgb, var(--t1) 14%, transparent) !important;
}
</style>
