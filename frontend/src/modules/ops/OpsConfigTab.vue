<script setup lang="ts">
/**
 * 环境运维页「运维配置」标签（旧 Web_UI/pages/ops.js 运维总览迁移）。
 *
 * 数据来源：并行加载 getOpsEnvList / getTestclawEnvCrons / getTestclawEnvStats，合并 env-stats 后渲染。
 * 生命周期：挂载（active 为真）、active 变真与 refresh() 时加载；请求序号防竞态，卸载后响应不写回。
 * 视图：列表（NDataTable，列顺序/宽度/颜色照旧，快捷筛选 + 每页 20 条分页）与分组（DataView 旧 DOM 结构）。
 * 操作：三开关与 AI 巡检两级浮层 → saveCollectEnvConfigs；定时配置 → OpsCronModal；提示词 → OpsPromptModal。
 */
import { computed, defineComponent, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { PropType, VNode } from 'vue';
import { NButton, NDataTable } from 'naive-ui';
import type { DataTableColumns } from 'naive-ui';
import {
  getOpsEnvList,
  getTestclawEnvCrons,
  getTestclawEnvStats,
  saveCollectEnvConfigs,
} from '../../api/ops';
import OpsCronModal from './OpsCronModal.vue';
import OpsPromptModal from './OpsPromptModal.vue';
import {
  aiButtonStyle,
  aiChannelField,
  aiChannelSuffix,
  aiChannelTitle,
  aiTypeOptions,
  applyCronSaved,
  applyToggleToRows,
  buildCronOpenPayload,
  buildGroups,
  buildTogglePayload,
  clearCronCache,
  CRON_NOT_STARTED_TOAST,
  cronButtonStyle,
  DEFAULT_CRON,
  describeAiButton,
  describeAiChannel,
  emptyQuickFilters,
  envDisplayIp,
  envIdOf,
  filterRows,
  findRowByEnvId,
  groupHeaderParts,
  groupInfoColor,
  groupInfoText,
  isAiTypeEnabled,
  isScpRow,
  knownBugColor,
  lastResultColorOf,
  lastResultOf,
  loadGroupDimensions,
  mergeEnvStats,
  nextViewMode,
  normalizeCronBundle,
  OPS_CONFIG_GROUP_DIMS,
  pageCount,
  paginateRows,
  pendingColor,
  productColor,
  productText,
  promptButtonStyle,
  QUICK_FILTER_ALL_LABELS,
  QUICK_FILTER_ARIA_LABELS,
  quickFilterOptions,
  resolveCronInfo,
  rowKeyOf,
  saveGroupDimensions,
  summarizeRows,
  suspectedBugColor,
  switchButtonStyle,
  TOGGLE_FAILED_PREFIX,
  toggleErrorMessage,
  toggleFailureMessage,
  toggleGroupDimension,
  viewToggleLabel,
} from './opsConfigModel';
import type {
  AiChannelKey,
  AiChannelSummary,
  AiTypeOption,
  AiTypeKey,
  ConfigViewMode,
  CronSavedPayload,
  EnvCronMap,
  GroupDimKey,
  GroupHeaderPart,
  OpsConfigGroup,
  OpsConfigRow,
  QuickFilterKey,
  QuickFilters,
  ToggleField,
} from './opsConfigModel';

defineOptions({ name: 'OpsConfigTab' });

const props = defineProps<{ active: boolean }>();

const rows = shallowRef<OpsConfigRow[]>([]);
const tcEnvCronMap = shallowRef<EnvCronMap>({});
const tcDefaultCron = ref(DEFAULT_CRON);
const loading = ref(false);
const errorText = ref('');
const loaded = ref(false);
const viewMode = ref<ConfigViewMode>('list');
const quickFilters = ref<QuickFilters>(emptyQuickFilters());
const currentPage = ref(1);
const collapsedGroups = ref<Record<string, boolean>>({});

function storageOrNull(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

const selectedDims = ref<GroupDimKey[]>(loadGroupDimensions(storageOrNull()));

const cronRef = ref<InstanceType<typeof OpsCronModal> | null>(null);
const promptRef = ref<InstanceType<typeof OpsPromptModal> | null>(null);

let alive = true;
let loadSeq = 0;

// ==================== 加载 ====================

async function loadData(): Promise<void> {
  const seq = ++loadSeq;
  loading.value = true;
  errorText.value = '';
  try {
    const [envs, crons, stats] = await Promise.all([
      getOpsEnvList(),
      getTestclawEnvCrons(),
      getTestclawEnvStats(),
    ]);
    if (!alive || seq !== loadSeq) return;
    const bundle = normalizeCronBundle(crons);
    tcDefaultCron.value = bundle.defaultCron;
    tcEnvCronMap.value = bundle.map;
    rows.value = mergeEnvStats(Array.isArray(envs) ? envs : [], Array.isArray(stats.data) ? stats.data : []);
    loaded.value = true;
    currentPage.value = 1;
  } catch (error: unknown) {
    if (!alive || seq !== loadSeq) return;
    errorText.value = error instanceof Error ? error.message : String(error);
    loaded.value = false;
  } finally {
    if (alive && seq === loadSeq) loading.value = false;
  }
}

function refresh(): Promise<void> {
  return loadData();
}

watch(
  () => props.active,
  (active) => {
    if (active) void loadData();
  },
);

onMounted(() => {
  if (props.active) void loadData();
});

onBeforeUnmount(() => {
  alive = false;
  loadSeq += 1;
  closeAiMenu();
});

defineExpose({ refresh });

// ==================== 派生视图数据 ====================

const viewToggleText = computed(() => viewToggleLabel(viewMode.value));
const productOptions = computed(() => quickFilterOptions(rows.value, 'product'));
const groupInfoOptions = computed(() => quickFilterOptions(rows.value, 'group_info'));
const lastResultOptions = computed(() => quickFilterOptions(rows.value, 'last_result'));
const filteredRows = computed(() => filterRows(rows.value, quickFilters.value));
const summary = computed(() => summarizeRows(filteredRows.value));
const totalPages = computed(() => pageCount(filteredRows.value.length));
const safePage = computed(() => Math.min(currentPage.value, totalPages.value));
const pagedRows = computed(() => paginateRows(filteredRows.value, safePage.value));

interface GroupView {
  group: OpsConfigGroup;
  headerParts: GroupHeaderPart[];
  collapseKey: string;
}

const groupViews = computed<GroupView[]>(() => {
  const dimsKey = selectedDims.value.join(',');
  return buildGroups(rows.value, selectedDims.value).map((group) => ({
    group,
    headerParts: groupHeaderParts(group),
    collapseKey: `${dimsKey}::${group.key}`,
  }));
});

// ==================== 视图切换 / 筛选 / 分页 ====================

function toggleViewMode(): void {
  viewMode.value = nextViewMode(viewMode.value);
}

function onQuickFilterChange(key: QuickFilterKey, value: string): void {
  quickFilters.value = { ...quickFilters.value, [key]: value };
  currentPage.value = 1;
}

function onQuickFilterEvent(key: QuickFilterKey, event: Event): void {
  const target = event.target;
  if (target instanceof HTMLSelectElement) onQuickFilterChange(key, target.value);
}

function goPage(page: number): void {
  currentPage.value = Math.min(Math.max(1, page), totalPages.value);
}

function onToggleDim(key: GroupDimKey): void {
  const next = toggleGroupDimension(selectedDims.value, key);
  selectedDims.value = next;
  saveGroupDimensions(storageOrNull(), next);
}

function toggleGroup(collapseKey: string): void {
  collapsedGroups.value = {
    ...collapsedGroups.value,
    [collapseKey]: !collapsedGroups.value[collapseKey],
  };
}

function pillStyle(part: GroupHeaderPart): Record<string, string> {
  return {
    color: part.color,
    background: `color-mix(in srgb, ${part.color} 15%, transparent)`,
  };
}

/** 旧页面 viewEnvDetail 为空函数，保留 no-op 点击行为。 */
function viewEnvDetail(): void {
  // 暂未实现环境详情弹窗
}

// ==================== 定时 / 提示词 / 开关 ====================

function openCron(row: OpsConfigRow): void {
  const payload = buildCronOpenPayload(row, tcEnvCronMap.value, tcDefaultCron.value);
  if (!payload) {
    window.showToast?.(CRON_NOT_STARTED_TOAST, 'info');
    return;
  }
  cronRef.value?.open(payload);
}

function onCronSaved(payload: CronSavedPayload): void {
  tcEnvCronMap.value = applyCronSaved(tcEnvCronMap.value, payload);
}

function openPrompt(row: OpsConfigRow): void {
  promptRef.value?.open(row.cluster_ip || row.env_key || '');
}

async function toggleEnvSetting(envId: string, field: ToggleField, value: number): Promise<void> {
  const env = findRowByEnvId(rows.value, envId);
  const payload = buildTogglePayload(envId, field, value, env);
  try {
    const response = await saveCollectEnvConfigs([payload]);
    if (!response.success) {
      window.showToast?.(`${TOGGLE_FAILED_PREFIX}${toggleFailureMessage(response)}`, 'error');
      return;
    }
    rows.value = applyToggleToRows(rows.value, envId, field, value);
    if (value === 0) {
      const rawId = envId;
      const envKey = env?.env_key || (rawId.startsWith('cluster-') ? rawId : '');
      const clusterIp = env?.cluster_ip || (rawId.startsWith('cluster-') ? rawId.slice('cluster-'.length) : rawId);
      tcEnvCronMap.value = clearCronCache(tcEnvCronMap.value, envKey || clusterIp, field);
    }
  } catch (error: unknown) {
    window.showToast?.(`${TOGGLE_FAILED_PREFIX}${toggleErrorMessage(error)}`, 'error');
  }
}

// ==================== AI 巡检浮层 ====================

interface AiMenuState {
  envId: string;
  isScp: boolean;
  channel: AiChannelKey;
  step: 'channel' | 'type';
  left: number;
  top: number;
  anchorEl: HTMLElement | null;
}

const AI_MENU_CHANNELS: ReadonlyArray<{ key: AiChannelKey; icon: string; label: string }> = [
  { key: 'csc_codex', icon: '☁️', label: 'CSC-Codex' },
];

const aiMenu = shallowRef<AiMenuState | null>(null);
const aiMenuEl = ref<HTMLElement | null>(null);
let outsideTimer: ReturnType<typeof setTimeout> | null = null;
let outsideListening = false;

const aiMenuPositionStyle = computed<Record<string, string>>((): Record<string, string> => {
  const menu = aiMenu.value;
  if (!menu) return {};
  return { left: `${menu.left}px`, top: `${menu.top}px` };
});

const aiChannelState = computed<AiChannelSummary>(() => {
  const menu = aiMenu.value;
  if (!menu) return { count: 0, labels: [] };
  return describeAiChannel(findRowByEnvId(rows.value, menu.envId), menu.channel, menu.isScp);
});

const aiChannelSuffixText = computed(() => aiChannelSuffix(aiChannelState.value));

const aiTypeItems = computed<Array<AiTypeOption & { enabled: boolean }>>(() => {
  const menu = aiMenu.value;
  if (!menu) return [];
  const row = findRowByEnvId(rows.value, menu.envId);
  return aiTypeOptions(menu.isScp).map((option) => ({
    ...option,
    enabled: row ? isAiTypeEnabled(row, menu.channel, option.key) : false,
  }));
});

function unbindOutsideClose(): void {
  if (outsideTimer !== null) {
    clearTimeout(outsideTimer);
    outsideTimer = null;
  }
  if (outsideListening) {
    document.removeEventListener('click', handleDocumentClick);
    outsideListening = false;
  }
}

function closeAiMenu(): void {
  unbindOutsideClose();
  aiMenu.value = null;
}

function handleDocumentClick(event: MouseEvent): void {
  const menu = aiMenu.value;
  if (!menu) return;
  const target = event.target;
  if (target instanceof Node) {
    if (aiMenuEl.value && aiMenuEl.value.contains(target)) return;
    if (menu.anchorEl && menu.anchorEl.contains(target)) return;
  }
  closeAiMenu();
}

function bindOutsideClose(): void {
  unbindOutsideClose();
  outsideTimer = setTimeout(() => {
    outsideTimer = null;
    if (!aiMenu.value) return;
    document.addEventListener('click', handleDocumentClick);
    outsideListening = true;
  }, 0);
}

function openAiMenu(row: OpsConfigRow, event: MouseEvent): void {
  const target = event.currentTarget;
  const anchorEl = target instanceof HTMLElement ? target : null;
  const rect = anchorEl ? anchorEl.getBoundingClientRect() : { left: 0, bottom: 0 };
  aiMenu.value = {
    envId: envIdOf(row),
    isScp: isScpRow(row),
    channel: 'csc_codex',
    step: 'channel',
    left: rect.left,
    top: rect.bottom + 4,
    anchorEl,
  };
  bindOutsideClose();
}

function goAiTypeStep(channel: AiChannelKey): void {
  const menu = aiMenu.value;
  if (!menu) return;
  aiMenu.value = { ...menu, channel, step: 'type' };
}

function backAiChannelStep(): void {
  const menu = aiMenu.value;
  if (!menu) return;
  aiMenu.value = { ...menu, step: 'channel' };
}

function selectAiType(type: AiTypeKey): void {
  const menu = aiMenu.value;
  if (!menu) return;
  const row = findRowByEnvId(rows.value, menu.envId);
  const field = aiChannelField(menu.channel, type);
  const enabled = row ? isAiTypeEnabled(row, menu.channel, type) : false;
  closeAiMenu();
  void toggleEnvSetting(menu.envId, field, enabled ? 0 : 1);
}

// ==================== 行内 6 按钮（列表 / 分组共用） ====================

function renderActionButton(
  label: string,
  style: Record<string, string>,
  onClick: (event: MouseEvent) => void,
  title?: string,
): VNode {
  return h('button', {
    type: 'button',
    class: 'action-btn',
    style,
    title: title || undefined,
    onClick,
  }, label);
}

const OpsConfigActions = defineComponent({
  name: 'OpsConfigActions',
  props: {
    env: { type: Object as PropType<OpsConfigRow>, required: true },
  },
  setup(actionProps) {
    return () => {
      const env = actionProps.env;
      const envId = envIdOf(env);
      const aiState = describeAiButton(env);
      const cronInfo = resolveCronInfo(env, tcEnvCronMap.value, tcDefaultCron.value);
      const buttons: VNode[] = [
        renderActionButton(
          '自动采集',
          switchButtonStyle(Boolean(env.collect_enabled)),
          () => { void toggleEnvSetting(envId, 'collect_enabled', env.collect_enabled ? 0 : 1); },
        ),
        renderActionButton(
          '自动巡检',
          switchButtonStyle(Boolean(env.inspect_enabled)),
          () => { void toggleEnvSetting(envId, 'inspect_enabled', env.inspect_enabled ? 0 : 1); },
        ),
        renderActionButton(
          '巡检通知',
          switchButtonStyle(Boolean(env.notify_enabled)),
          () => { void toggleEnvSetting(envId, 'notify_enabled', env.notify_enabled ? 0 : 1); },
        ),
        renderActionButton(
          aiState.text,
          aiButtonStyle(aiState),
          (event) => { openAiMenu(env, event); },
          aiState.title,
        ),
        renderActionButton(
          `⏰ ${cronInfo.display}`,
          cronButtonStyle(cronInfo.display),
          () => { openCron(env); },
        ),
        renderActionButton(
          '📝提示词',
          promptButtonStyle(),
          () => { openPrompt(env); },
          '配置 AI 巡检提示词',
        ),
      ];
      return h('div', { class: 'ops-config-actions' }, buttons);
    };
  },
});

// ==================== 列表列 ====================

const columns: DataTableColumns<OpsConfigRow> = [
  {
    title: '环境IP',
    key: 'cluster_ip',
    width: 130,
    fixed: 'left',
    render: (row) => h('span', {
      class: 'ops-config-ip',
      style: { color: 'var(--c)', cursor: 'pointer' },
      onClick: () => viewEnvDetail(),
    }, envDisplayIp(row)),
  },
  {
    title: '使用者',
    key: 'user_info',
    width: 100,
    render: (row) => h('span', {}, row.user_info || '-'),
  },
  {
    title: '产品',
    key: 'product',
    width: 70,
    render: (row) => h('span', { style: { color: productColor(row) } }, productText(row)),
  },
  {
    title: '版本',
    key: 'version',
    width: 110,
    render: (row) => h('span', { class: 'ops-config-version' }, row.version || '-'),
  },
  {
    title: '架构',
    key: 'arch',
    width: 70,
    render: (row) => h('span', {}, row.arch || '-'),
  },
  {
    title: '巡检类型',
    key: 'group_info',
    width: 90,
    render: (row) => h('span', { style: { color: groupInfoColor(row) } }, groupInfoText(row)),
  },
  {
    title: '最近执行',
    key: 'last_result',
    width: 60,
    render: (row) => h('span', {
      style: { color: lastResultColorOf(lastResultOf(row)) },
    }, lastResultOf(row)),
  },
  {
    title: '疑似Bug',
    key: 'suspected_bug',
    width: 60,
    render: (row) => h('span', {
      style: { color: suspectedBugColor(row.suspected_bug) },
    }, String(row.suspected_bug ?? 0)),
  },
  {
    title: '已知Bug',
    key: 'known_bug',
    width: 60,
    render: (row) => h('span', {
      style: { color: knownBugColor(row.known_bug) },
    }, String(row.known_bug ?? 0)),
  },
  {
    title: '待确认',
    key: 'pending',
    width: 60,
    render: (row) => h('span', {
      style: { color: pendingColor(row.pending) },
    }, String(row.pending ?? 0)),
  },
  {
    title: '操作',
    key: 'actions',
    width: 72,
    fixed: 'right',
    render: (row) => h(OpsConfigActions, { env: row }),
  },
];
</script>

<template>
  <div id="ops-config-root" class="ops-config-tab">
    <div v-if="loading" class="loading ops-config-state">加载中...</div>
    <div v-else-if="errorText" class="empty ops-config-state ops-config-state--error">加载失败: {{ errorText }}</div>
    <template v-else-if="loaded">
      <div id="ops-overview-toolbar" class="ops-config-toolbar">
        <div class="summary-item">
          <div class="value">{{ summary.total }}</div>
          <div class="label">环境总数</div>
        </div>
        <div class="summary-item">
          <div class="value" style="color: var(--g)">{{ summary.success }}</div>
          <div class="label">成功</div>
        </div>
        <div class="summary-item">
          <div class="value" style="color: var(--r)">{{ summary.abnormal }}</div>
          <div class="label">异常</div>
        </div>
        <div class="summary-item">
          <div class="value" style="color: var(--t2)">{{ summary.pending }}</div>
          <div class="label">未进行</div>
        </div>
        <div class="ops-config-view-switch">
          <span class="ops-view-label">视图：</span>
          <NButton size="small" @click="toggleViewMode">{{ viewToggleText }}</NButton>
        </div>
      </div>

      <div id="ops-overview-data-view-container" class="table-container">
        <div v-show="viewMode === 'list'" class="data-view-list">
          <div class="ops-config-list-head">
            <div class="env-quick-filters">
              <select
                class="env-quick-select"
                data-ops-quick-key="product"
                :aria-label="QUICK_FILTER_ARIA_LABELS.product"
                :value="quickFilters.product"
                @change="onQuickFilterEvent('product', $event)"
              >
                <option value="">{{ QUICK_FILTER_ALL_LABELS.product }}</option>
                <option v-for="option in productOptions" :key="option" :value="option">{{ option }}</option>
              </select>
              <select
                class="env-quick-select"
                data-ops-quick-key="group_info"
                :aria-label="QUICK_FILTER_ARIA_LABELS.group_info"
                :value="quickFilters.group_info"
                @change="onQuickFilterEvent('group_info', $event)"
              >
                <option value="">{{ QUICK_FILTER_ALL_LABELS.group_info }}</option>
                <option v-for="option in groupInfoOptions" :key="option" :value="option">{{ option }}</option>
              </select>
              <select
                class="env-quick-select"
                data-ops-quick-key="last_result"
                :aria-label="QUICK_FILTER_ARIA_LABELS.last_result"
                :value="quickFilters.last_result"
                @change="onQuickFilterEvent('last_result', $event)"
              >
                <option value="">{{ QUICK_FILTER_ALL_LABELS.last_result }}</option>
                <option v-for="option in lastResultOptions" :key="option" :value="option">{{ option }}</option>
              </select>
            </div>
          </div>

          <div v-if="rows.length === 0" class="empty ops-config-empty">暂无环境数据</div>
          <template v-else>
            <div class="st-table ops-config-table-wrap">
              <NDataTable
                :columns="columns"
                :data="pagedRows"
                :row-key="rowKeyOf"
                :bordered="false"
                :pagination="false"
                :scroll-x="900"
                size="small"
              />
            </div>
            <div class="ops-pagination">
              <span class="ops-pagination-info">共 {{ filteredRows.length }} 条 · 每页 20 条</span>
              <div class="ops-pagination-buttons">
                <NButton size="tiny" :disabled="safePage <= 1" @click="goPage(safePage - 1)">上一页</NButton>
                <span class="ops-pagination-current">{{ safePage }} / {{ totalPages }}</span>
                <NButton size="tiny" :disabled="safePage >= totalPages" @click="goPage(safePage + 1)">下一页</NButton>
              </div>
            </div>
          </template>
        </div>

        <div v-show="viewMode === 'group'" class="data-view-group">
          <div class="dg-dim-bar">
            <span class="dg-dim-label">分组依据：</span>
            <button
              v-for="dim in OPS_CONFIG_GROUP_DIMS"
              :key="dim.key"
              type="button"
              class="dg-dim-btn"
              :class="{ active: selectedDims.includes(dim.key) }"
              @click="onToggleDim(dim.key)"
            >
              {{ dim.label }}<span v-if="selectedDims.includes(dim.key)" class="dg-dim-arrow"> ▾</span>
            </button>
          </div>

          <div v-if="selectedDims.length === 0" class="empty ops-config-empty">请至少选择一个分组依据</div>
          <div v-else-if="rows.length === 0" class="empty ops-config-empty">暂无环境数据</div>
          <template v-else>
            <div
              v-for="(view, index) in groupViews"
              :key="view.collapseKey"
              class="dg-group"
              :class="{ first: index === 0 }"
            >
              <div
                class="dg-header"
                role="button"
                tabindex="0"
                :aria-expanded="!collapsedGroups[view.collapseKey]"
                @click="toggleGroup(view.collapseKey)"
                @keydown.enter.prevent="toggleGroup(view.collapseKey)"
                @keydown.space.prevent="toggleGroup(view.collapseKey)"
              >
                <span class="dg-toggle" :class="{ collapsed: collapsedGroups[view.collapseKey] }">▾</span>
                <span class="dg-header-parts">
                  <template v-for="(part, index) in view.headerParts" :key="part.key">
                    <span v-if="index > 0" class="dg-sep">·</span>
                    <span class="dg-pill" :style="pillStyle(part)">{{ part.label }}: {{ part.value }}</span>
                  </template>
                </span>
                <span class="dg-status">
                  <span v-if="view.group.successCount > 0" class="dg-status-success">{{ view.group.successCount }}成功</span>
                  <span v-if="view.group.abnormalCount > 0" class="dg-status-abnormal">{{ view.group.abnormalCount }}异常</span>
                  <span v-if="view.group.pendingCount > 0" class="dg-status-pending">{{ view.group.pendingCount }}未进行</span>
                  <span class="dg-count">{{ view.group.items.length }}项</span>
                </span>
              </div>
              <div class="dg-body" :class="{ collapsed: collapsedGroups[view.collapseKey] }">
                <div v-for="row in view.group.items" :key="rowKeyOf(row)" class="env-group-row">
                  <span class="env-group-ip" @click="viewEnvDetail()">{{ envDisplayIp(row) }}</span>
                  <span class="env-group-user">{{ row.user_info || '-' }}</span>
                  <span class="env-group-arch">{{ productText(row) }}</span>
                  <span class="env-group-arch">{{ row.version || '-' }}</span>
                  <span class="env-group-arch">{{ row.arch || '-' }}</span>
                  <span :style="{ color: groupInfoColor(row) }">{{ groupInfoText(row) }}</span>
                  <span :style="{ color: lastResultColorOf(lastResultOf(row)) }">{{ lastResultOf(row) }}</span>
                  <span :style="{ color: suspectedBugColor(row.suspected_bug) }" title="疑似BUG：AI 标记为疑似问题的数量">疑似 {{ row.suspected_bug ?? 0 }}</span>
                  <span :style="{ color: knownBugColor(row.known_bug) }" title="已知BUG：已确认是真实BUG的数量">已知 {{ row.known_bug ?? 0 }}</span>
                  <span :style="{ color: pendingColor(row.pending) }" title="待确认：AI 还未给出结论的数量">待确认 {{ row.pending ?? 0 }}</span>
                  <span class="env-group-actions">
                    <OpsConfigActions :env="row" />
                  </span>
                </div>
              </div>
            </div>
          </template>
        </div>
      </div>
    </template>

    <OpsCronModal ref="cronRef" @saved="onCronSaved" />
    <OpsPromptModal ref="promptRef" />

    <div
      v-if="aiMenu"
      ref="aiMenuEl"
      class="ai-config-menu"
      role="menu"
      aria-label="AI 巡检配置"
      :style="aiMenuPositionStyle"
      @click.stop
    >
      <template v-if="aiMenu.step === 'channel'">
        <div
          v-for="channel in AI_MENU_CHANNELS"
          :key="channel.key"
          class="ai-menu-item"
          :class="{ 'ai-menu-item--active': aiChannelState.count > 0 }"
          role="menuitem"
          @click="goAiTypeStep(channel.key)"
        >
          <span class="ai-menu-icon">{{ channel.icon }}</span>
          <span>{{ channel.label }}{{ aiChannelSuffixText }}</span>
          <span class="ai-menu-arrow">▸</span>
        </div>
      </template>
      <template v-else>
        <div class="ai-menu-head">
          <span
            class="ai-menu-back"
            role="button"
            tabindex="0"
            @click="backAiChannelStep"
            @keydown.enter.prevent="backAiChannelStep"
          >‹ 返回</span>
          <span>{{ aiChannelTitle(aiMenu.channel) }}</span>
        </div>
        <div
          v-for="item in aiTypeItems"
          :key="item.key"
          class="ai-menu-item"
          :class="{ 'ai-menu-item--active': item.enabled }"
          role="menuitem"
          @click="selectAiType(item.key)"
        >
          {{ item.label }}{{ item.enabled ? ' ✅' : '' }}
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ops-config-tab {
  --cfg-fs-10: 10px;
  --cfg-fs-11: 11px;
  --cfg-fs-12: 12px;
  --cfg-fs-13: 13px;
  --cfg-fs-14: 14px;
  --cfg-radius-8: 8px;
  display: block;
}

.ops-config-state {
  text-align: center;
  padding: 40px;
  color: var(--t2);
}

.ops-config-state--error {
  color: var(--r);
}

.ops-config-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  margin-bottom: 12px;
}

.ops-config-view-switch {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
}

.ops-view-label {
  font-size: var(--cfg-fs-12);
  color: var(--t2);
}

.ops-config-list-head {
  display: flex;
  align-items: center;
  margin-bottom: 12px;
}

.ops-config-empty {
  padding: 40px;
  color: var(--t2);
}

.ops-config-table-wrap {
  overflow-x: auto;
}

.ops-config-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  font-size: var(--cfg-fs-11);
}

:deep(.ops-config-version) {
  font-size: var(--cfg-fs-12);
}

.ops-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding-top: 12px;
}

.ops-pagination-info,
.ops-pagination-current {
  font-size: var(--cfg-fs-12);
  color: var(--t2);
}

.ops-pagination-buttons {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dg-dim-label {
  font-size: var(--cfg-fs-12);
  color: var(--t2);
}

.dg-header-parts {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.dg-sep {
  color: var(--t3);
  margin: 0 2px;
}

.dg-pill {
  padding: 2px 8px;
  border-radius: var(--cfg-radius-8);
  font-size: var(--cfg-fs-12);
}

.dg-status {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  font-size: var(--cfg-fs-12);
}

.dg-status-success {
  color: var(--g);
}

.dg-status-abnormal {
  color: var(--r);
}

.dg-status-pending {
  color: var(--t2);
}

.env-group-actions {
  display: inline-flex;
}

.ai-config-menu {
  position: fixed;
  z-index: 9999;
  min-width: 180px;
  padding: 4px 0;
  background: var(--surface-solid);
  border: 1px solid var(--bd);
  border-radius: var(--cfg-radius-8);
  box-shadow: 0 4px 16px var(--overlay);
}

.ai-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  font-size: var(--cfg-fs-12);
  color: var(--t);
  cursor: pointer;
}

.ai-menu-item:hover {
  background: var(--surface-hover);
}

.ai-menu-item--active {
  color: var(--g);
}

.ai-menu-icon {
  font-size: var(--cfg-fs-14);
}

.ai-menu-arrow {
  margin-left: auto;
  color: var(--t2);
}

.ai-menu-head {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 4px;
  padding: 4px 14px 6px;
  border-bottom: 1px solid var(--bd);
  font-size: var(--cfg-fs-11);
  color: var(--t2);
}

.ai-menu-back {
  cursor: pointer;
}
</style>
