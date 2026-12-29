<script setup lang="ts">
import { computed, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { NButton, NCheckbox } from 'naive-ui';
import type { CollectEnvConfigRow, CollectLogRow } from '../../api/ops';
import {
  getAllCollectLogsRaw,
  getCollectEnvConfigRaw,
  getCollectLogsByEnv,
  getOpsPageEnvironments,
  saveCollectEnvConfigs,
  triggerCollect,
} from '../../api/ops';
import {
  buildCollectConfigPayload,
  buildCollectRemarks,
  buildCollectToggleState,
  buildCollectTriggerPayload,
  collectConfigRowKey,
  collectDetailStatusDisplay,
  collectErrorMessage,
  collectProductTypeDisplay,
  collectStatusDisplay,
  COLLECT_CONFIG_PAGE_SIZE,
  COLLECT_LOGS_PAGE_SIZE,
  COPY_MANUAL_MESSAGE,
  COPY_SUCCESS_MESSAGE,
  defaultCollectRange,
  extractCollectEnvIpOptions,
  filterCollectConfigRows,
  findCollectLogRecord,
  formatCollectTime,
  getCollectRemarkColor,
  paginateRows,
  parseDetailCoreFiles,
  sortCollectConfigRows,
  summarizeCollectedCoreFiles,
  summarizeLogCoreFiles,
  validateCollectForm,
} from './opsCollectModel';
import type {
  CollectConfigFilters,
  CollectConfigSortKey,
  CollectConfigSortOrder,
  CollectedCoreFilesSummary,
  CollectStatusDisplay,
  CollectToggleKey,
  CollectToggleState,
  LogCoreFilesSummary,
} from './opsCollectModel';

defineOptions({ name: 'OpsCollectDialogs' });

interface ConfigRowView {
  key: string;
  row: CollectEnvConfigRow;
  product: { text: string; color: string };
  remark: string;
  remarkColor: string;
}

interface CollectedLogRowView {
  key: string;
  row: CollectLogRow;
  core: CollectedCoreFilesSummary;
  status: CollectStatusDisplay;
}

interface LogRowView {
  key: string;
  row: CollectLogRow;
  core: LogCoreFilesSummary;
  status: CollectStatusDisplay;
}

function notify(message: string, type: 'success' | 'error' = 'error'): void {
  window.showToast?.(message, type);
}

let disposed = false;
let configSeq = 0;
let collectedSeq = 0;
let logsListSeq = 0;
let envSeq = 0;

// ---------- 环境配置弹窗 ----------
const collectModalVisible = ref(false);
const configRows = shallowRef<CollectEnvConfigRow[]>([]);
const configLoading = ref(false);
const configError = ref('');
const configToggleState = ref<Record<string, CollectToggleState>>({});
const configFilters = reactive<CollectConfigFilters>({
  env_ip: '',
  product_type: '',
  version: '',
  remarks: '',
});
const configSortKey = ref<CollectConfigSortKey | null>(null);
const configSortOrder = ref<CollectConfigSortOrder>('asc');
const configPage = ref(1);

const sortedConfigRows = computed(() =>
  sortCollectConfigRows(
    filterCollectConfigRows(configRows.value, configFilters),
    configSortKey.value,
    configSortOrder.value,
  ),
);
const configPageResult = computed(() =>
  paginateRows(sortedConfigRows.value, configPage.value, COLLECT_CONFIG_PAGE_SIZE),
);
const configRowsView = computed<ConfigRowView[]>(() =>
  configPageResult.value.rows.map((row, index) => ({
    key: collectConfigRowKey(row) || `config-row-${index}`,
    row,
    product: collectProductTypeDisplay(row.product_type),
    remark: buildCollectRemarks(row),
    remarkColor: getCollectRemarkColor(row),
  })),
);
const configCurrentPage = computed(() => configPageResult.value.page);
const configTotalPages = computed(() => configPageResult.value.totalPages);

watch(configFilters, () => {
  configPage.value = 1;
});

function isConfigChecked(row: CollectEnvConfigRow, field: CollectToggleKey): boolean {
  const state = configToggleState.value[collectConfigRowKey(row)];
  return state ? state[field] : false;
}

function setConfigToggle(row: CollectEnvConfigRow, field: CollectToggleKey, checked: boolean): void {
  const key = collectConfigRowKey(row);
  if (!key) return;
  const current = configToggleState.value[key] ?? {
    collect_enabled: false,
    inspect_enabled: false,
    notify_enabled: false,
  };
  configToggleState.value = {
    ...configToggleState.value,
    [key]: { ...current, [field]: checked },
  };
}

function toggleConfigSort(key: CollectConfigSortKey): void {
  if (configSortKey.value === key) {
    configSortOrder.value = configSortOrder.value === 'asc' ? 'desc' : 'asc';
  } else {
    configSortKey.value = key;
    configSortOrder.value = 'asc';
  }
  configPage.value = 1;
}

function configSortIndicator(key: CollectConfigSortKey): string {
  if (configSortKey.value !== key) return '';
  return configSortOrder.value === 'asc' ? ' ▲' : ' ▼';
}

function changeConfigPage(delta: number): void {
  configPage.value = Math.min(
    Math.max(1, configCurrentPage.value + delta),
    configTotalPages.value,
  );
}

function openConfig(): void {
  collectModalVisible.value = true;
  void loadCollectConfig();
}

function closeConfig(): void {
  collectModalVisible.value = false;
}

async function loadCollectConfig(): Promise<void> {
  const seq = ++configSeq;
  configLoading.value = true;
  configError.value = '';
  try {
    const res = await getCollectEnvConfigRaw();
    if (disposed || seq !== configSeq) return;
    if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
    const rows = Array.isArray(res.data?.data) ? res.data.data : [];
    configRows.value = rows;
    configToggleState.value = buildCollectToggleState(rows);
    configPage.value = 1;
  } catch (error) {
    if (disposed || seq !== configSeq) return;
    configError.value = collectErrorMessage(error);
    configRows.value = [];
    configToggleState.value = {};
  } finally {
    if (!disposed && seq === configSeq) configLoading.value = false;
  }
}

async function saveCollectConfig(): Promise<void> {
  const configs = buildCollectConfigPayload(configRows.value, configToggleState.value);
  try {
    const result = await saveCollectEnvConfigs(configs);
    if (disposed) return;
    if (result.success) {
      notify(`保存成功 - 已更新 ${result.updated || 0} 条配置`, 'success');
      void loadCollectConfig();
    } else {
      notify(`保存失败: ${result.error || result.message || ''}`, 'error');
    }
  } catch (error) {
    if (disposed) return;
    notify(`请求失败: ${collectErrorMessage(error)}`, 'error');
  }
}

// ---------- 已采集日志弹窗 ----------
const collectedLogsVisible = ref(false);
const collectedEnvIp = ref('');
const collectedLogs = shallowRef<CollectLogRow[]>([]);
const collectedLoading = ref(false);
const collectedError = ref('');

const collectedLogsView = computed<CollectedLogRowView[]>(() =>
  collectedLogs.value.map((row, index) => ({
    key: row.id !== undefined && row.id !== null ? `collected-log-${row.id}` : `collected-log-${index}`,
    row,
    core: summarizeCollectedCoreFiles(row),
    status: collectStatusDisplay(row.status),
  })),
);

function openCollectedLogs(envIp: string): void {
  collectModalVisible.value = false;
  collectedLogsVisible.value = true;
  collectedEnvIp.value = envIp;
  void loadCollectedLogs(envIp);
}

function viewCollectedLogs(row: CollectEnvConfigRow): void {
  openCollectedLogs(String(row.env_ip ?? ''));
}

function closeCollectedLogs(): void {
  collectedLogsVisible.value = false;
  collectModalVisible.value = true;
}

async function loadCollectedLogs(envIp: string): Promise<void> {
  const seq = ++collectedSeq;
  collectedLoading.value = true;
  collectedError.value = '';
  try {
    const res = await getCollectLogsByEnv(envIp);
    if (disposed || seq !== collectedSeq) return;
    if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
    collectedLogs.value = Array.isArray(res.data?.data) ? res.data.data : [];
  } catch (error) {
    if (disposed || seq !== collectedSeq) return;
    collectedError.value = collectErrorMessage(error);
    collectedLogs.value = [];
  } finally {
    if (!disposed && seq === collectedSeq) collectedLoading.value = false;
  }
}

// ---------- 复制链接 ----------
function fallbackCopyToClipboard(link: string): void {
  const textarea = document.createElement('textarea');
  textarea.value = link;
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  document.body.appendChild(textarea);
  try {
    textarea.focus();
    textarea.select();
    if (document.execCommand('copy')) {
      notify(COPY_SUCCESS_MESSAGE, 'success');
    } else {
      notify(COPY_MANUAL_MESSAGE, 'error');
    }
  } catch (error) {
    notify(`复制失败: ${collectErrorMessage(error)}`, 'error');
  } finally {
    document.body.removeChild(textarea);
  }
}

async function copyToClipboard(link: string | null | undefined): Promise<void> {
  if (!link) return;
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(link);
      notify(COPY_SUCCESS_MESSAGE, 'success');
    } else {
      fallbackCopyToClipboard(link);
    }
  } catch {
    fallbackCopyToClipboard(link);
  }
}

// ---------- 采集记录列表弹窗 ----------
const collectLogsListVisible = ref(false);
const collectLogsList = shallowRef<CollectLogRow[]>([]);
const logsListLoading = ref(false);
const logsListError = ref('');
const logsFilterIp = ref('');
const logsListPage = ref(1);
const collectEnvOptions = shallowRef<string[]>([]);
let environmentsLoaded = false;
const initialRange = defaultCollectRange();
const collectEnvIp = ref('');
const collectStart = ref(initialRange.start);
const collectEnd = ref(initialRange.end);
const collectSubmitting = ref(false);

const logsPageResult = computed(() =>
  paginateRows(collectLogsList.value, logsListPage.value, COLLECT_LOGS_PAGE_SIZE),
);
const logRowsView = computed<LogRowView[]>(() =>
  logsPageResult.value.rows.map((row, index) => ({
    key: row.id !== undefined && row.id !== null ? `collect-log-${row.id}` : `collect-log-${index}`,
    row,
    core: summarizeLogCoreFiles(row),
    status: collectStatusDisplay(row.status),
  })),
);
const logsCurrentPage = computed(() => logsPageResult.value.page);

function openLogsList(): void {
  collectLogsListVisible.value = true;
  logsFilterIp.value = '';
  logsListPage.value = 1;
  if (!collectEnvIp.value && collectEnvOptions.value.length > 0) {
    collectEnvIp.value = collectEnvOptions.value[0] ?? '';
  }
  void loadCollectLogsList();
  if (!environmentsLoaded) void loadCollectEnvironments();
}

function closeLogsList(): void {
  collectLogsListVisible.value = false;
}

async function loadCollectEnvironments(): Promise<void> {
  const seq = ++envSeq;
  try {
    const res = await getOpsPageEnvironments();
    if (disposed || seq !== envSeq) return;
    const rows = Array.isArray(res?.data) ? res.data : [];
    const options = extractCollectEnvIpOptions(Array.isArray(rows) ? rows : []);
    collectEnvOptions.value = options;
    environmentsLoaded = true;
    if (!collectEnvIp.value && options.length > 0) collectEnvIp.value = options[0] ?? '';
  } catch {
    // 环境列表仅用于下拉联想，加载失败兜底为空，不阻塞采集表单
    if (disposed || seq !== envSeq) return;
    collectEnvOptions.value = [];
  }
}

async function loadCollectLogsList(): Promise<void> {
  const seq = ++logsListSeq;
  logsListLoading.value = true;
  logsListError.value = '';
  try {
    const envIp = logsFilterIp.value.trim();
    const res = await getAllCollectLogsRaw(envIp || undefined);
    if (disposed || seq !== logsListSeq) return;
    if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
    collectLogsList.value = Array.isArray(res.data?.data) ? res.data.data : [];
    logsListPage.value = 1;
  } catch (error) {
    if (disposed || seq !== logsListSeq) return;
    logsListError.value = collectErrorMessage(error);
    collectLogsList.value = [];
  } finally {
    if (!disposed && seq === logsListSeq) logsListLoading.value = false;
  }
}

function searchLogsList(): void {
  void loadCollectLogsList();
}

function resetLogsListFilter(): void {
  logsFilterIp.value = '';
  void loadCollectLogsList();
}

function changeLogsPage(delta: number): void {
  logsListPage.value = Math.min(
    Math.max(1, logsCurrentPage.value + delta),
    logsPageResult.value.totalPages,
  );
}

async function submitCollect(): Promise<void> {
  const envIp = collectEnvIp.value.trim();
  const validationError = validateCollectForm(envIp, collectStart.value, collectEnd.value);
  if (validationError) {
    notify(validationError, 'error');
    return;
  }
  collectSubmitting.value = true;
  try {
    const payload = buildCollectTriggerPayload(envIp, collectStart.value, collectEnd.value);
    const result = await triggerCollect(payload);
    if (disposed) return;
    if (result.success) {
      notify(`采集任务已启动 - ${payload.env_ip}`, 'success');
    } else {
      notify(`采集启动失败: ${result.error || result.message || ''}`, 'error');
    }
  } catch (error) {
    if (disposed) return;
    notify(`请求失败: ${collectErrorMessage(error)}`, 'error');
  } finally {
    if (!disposed) collectSubmitting.value = false;
  }
}

// ---------- 采集记录详情弹窗 ----------
const collectLogDetailVisible = ref(false);
const detailLog = shallowRef<CollectLogRow | null>(null);
const detailCoreFiles = computed(() => parseDetailCoreFiles(detailLog.value?.core_files));
const detailStatus = computed(() => collectDetailStatusDisplay(detailLog.value?.status));

function showCollectLogDetail(id: number | string | undefined): void {
  const log = findCollectLogRecord(collectLogsList.value, collectedLogs.value, id);
  if (!log) {
    notify('未找到采集记录', 'error');
    return;
  }
  detailLog.value = log;
  collectLogDetailVisible.value = true;
}

function closeLogDetail(): void {
  collectLogDetailVisible.value = false;
}

onBeforeUnmount(() => {
  disposed = true;
  configSeq++;
  collectedSeq++;
  logsListSeq++;
  envSeq++;
});

defineExpose({ openConfig, openLogsList });
</script>

<template>
  <!-- 环境配置弹窗 -->
  <div
    id="collect-modal"
    class="ops-modal"
    :class="{ on: collectModalVisible }"
    role="dialog"
    aria-modal="true"
    aria-label="环境配置"
  >
    <div class="mb">
      <div class="mh">
        <h2>⚙️ 环境配置</h2>
        <NButton size="small" @click="closeConfig">关闭</NButton>
      </div>
      <div class="mb2">
        <div class="collect-info-box">
          <span class="collect-info-text">
            说明: 启用日志采集后，系统将在每天凌晨2点自动采集前一天日志。启用自动巡检后，系统将自动巡检该环境前一天的执行情况。密码从hardware_db自动获取。
          </span>
        </div>
        <div id="collect-config-container">
          <div v-if="configLoading" class="collect-state collect-state-loading">加载中...</div>
          <div v-else-if="configError" class="collect-state collect-state-error">
            加载失败: {{ configError }}
          </div>
          <template v-else>
            <div v-if="configRows.length === 0" class="collect-state collect-state-empty">
              暂无数据
            </div>
            <template v-else>
              <div class="collect-table-wrap">
                <div class="collect-grid collect-grid-config collect-row collect-row-head">
                  <div class="collect-cell collect-head-cell">
                    <button type="button" class="collect-sort-btn" @click="toggleConfigSort('env_ip')">
                      环境IP{{ configSortIndicator('env_ip') }}
                    </button>
                  </div>
                  <div class="collect-cell collect-head-cell">
                    <button
                      type="button"
                      class="collect-sort-btn"
                      @click="toggleConfigSort('product_type')"
                    >
                      产品类型{{ configSortIndicator('product_type') }}
                    </button>
                  </div>
                  <div class="collect-cell collect-head-cell">
                    <button type="button" class="collect-sort-btn" @click="toggleConfigSort('version')">
                      版本{{ configSortIndicator('version') }}
                    </button>
                  </div>
                  <div class="collect-cell collect-head-cell">SSH用户</div>
                  <div class="collect-cell collect-head-cell">
                    <button
                      type="button"
                      class="collect-sort-btn"
                      @click="toggleConfigSort('ssh_port')"
                    >
                      SSH端口{{ configSortIndicator('ssh_port') }}
                    </button>
                  </div>
                  <div class="collect-cell collect-head-cell">备注</div>
                  <div class="collect-cell collect-head-cell collect-cell-center">启用采集</div>
                  <div class="collect-cell collect-head-cell collect-cell-center">自动巡检</div>
                  <div class="collect-cell collect-head-cell collect-cell-center">自动通知</div>
                  <div class="collect-cell collect-head-cell collect-cell-center">操作</div>
                </div>
                <div class="collect-grid collect-grid-config collect-row collect-row-filter">
                  <div class="collect-cell">
                    <input
                      v-model="configFilters.env_ip"
                      class="filter-input collect-col-filter"
                      placeholder="环境IP"
                      aria-label="筛选环境IP"
                    />
                  </div>
                  <div class="collect-cell">
                    <input
                      v-model="configFilters.product_type"
                      class="filter-input collect-col-filter"
                      placeholder="类型"
                      aria-label="筛选产品类型"
                    />
                  </div>
                  <div class="collect-cell">
                    <input
                      v-model="configFilters.version"
                      class="filter-input collect-col-filter"
                      placeholder="版本"
                      aria-label="筛选版本"
                    />
                  </div>
                  <div class="collect-cell"></div>
                  <div class="collect-cell"></div>
                  <div class="collect-cell">
                    <input
                      v-model="configFilters.remarks"
                      class="filter-input collect-col-filter"
                      placeholder="备注"
                      aria-label="筛选备注"
                    />
                  </div>
                  <div class="collect-cell"></div>
                  <div class="collect-cell"></div>
                  <div class="collect-cell"></div>
                  <div class="collect-cell"></div>
                </div>
                <div
                  v-for="item in configRowsView"
                  :key="item.key"
                  class="collect-grid collect-grid-config collect-row collect-row-data"
                >
                  <div class="collect-cell">
                    <span class="collect-ip">{{ item.row.env_ip || '-' }}</span>
                  </div>
                  <div class="collect-cell">
                    <span :style="{ color: item.product.color }">{{ item.product.text }}</span>
                  </div>
                  <div class="collect-cell">{{ item.row.version || '-' }}</div>
                  <div class="collect-cell">{{ item.row.ssh_user || 'root' }}</div>
                  <div class="collect-cell">{{ item.row.ssh_port || 22 }}</div>
                  <div class="collect-cell">
                    <span class="collect-remark" :style="{ color: item.remarkColor }">
                      {{ item.remark }}
                    </span>
                  </div>
                  <div class="collect-cell collect-cell-center">
                    <NCheckbox
                      class="collect-enable-checkbox"
                      :data-env-key="collectConfigRowKey(item.row)"
                      :checked="isConfigChecked(item.row, 'collect_enabled')"
                      @update:checked="setConfigToggle(item.row, 'collect_enabled', $event)"
                    />
                  </div>
                  <div class="collect-cell collect-cell-center">
                    <NCheckbox
                      class="inspect-enable-checkbox"
                      :data-env-key="collectConfigRowKey(item.row)"
                      :checked="isConfigChecked(item.row, 'inspect_enabled')"
                      @update:checked="setConfigToggle(item.row, 'inspect_enabled', $event)"
                    />
                  </div>
                  <div class="collect-cell collect-cell-center">
                    <NCheckbox
                      class="notify-enable-checkbox"
                      :data-env-key="collectConfigRowKey(item.row)"
                      :checked="isConfigChecked(item.row, 'notify_enabled')"
                      @update:checked="setConfigToggle(item.row, 'notify_enabled', $event)"
                    />
                  </div>
                  <div class="collect-cell collect-cell-center">
                    <NButton size="tiny" class="collect-view-btn" @click="viewCollectedLogs(item.row)">
                      查看
                    </NButton>
                  </div>
                </div>
              </div>
              <div
                v-if="configPageResult.totalPages > 1"
                class="collect-pagination collect-config-pagination"
              >
                <NButton size="tiny" :disabled="configCurrentPage <= 1" @click="changeConfigPage(-1)">
                  上一页
                </NButton>
                <span class="collect-page-info">
                  第 {{ configCurrentPage }} / {{ configTotalPages }} 页
                </span>
                <NButton
                  size="tiny"
                  :disabled="configCurrentPage >= configTotalPages"
                  @click="changeConfigPage(1)"
                >
                  下一页
                </NButton>
              </div>
            </template>
          </template>
        </div>
      </div>
      <div class="mf">
        <span class="collect-footer-tip">密码自动从hardware_db获取，无需手动配置</span>
        <div class="collect-footer-actions">
          <NButton @click="closeConfig">取消</NButton>
          <NButton type="primary" @click="saveCollectConfig">保存配置</NButton>
        </div>
      </div>
    </div>
  </div>

  <!-- 已采集日志弹窗 -->
  <div
    id="collected-logs-modal"
    class="ops-modal"
    :class="{ on: collectedLogsVisible }"
    role="dialog"
    aria-modal="true"
    aria-label="已采集日志列表"
  >
    <div class="mb collect-collected-box">
      <div class="mh">
        <h2>已采集日志列表</h2>
        <NButton size="small" @click="closeCollectedLogs">关闭</NButton>
      </div>
      <div class="mb2">
        <div id="collected-logs-header" class="collect-info-box">
          <span class="collect-header-label">环境IP: </span>
          <span id="collected-logs-env-ip" class="collect-ip">{{ collectedEnvIp || '-' }}</span>
        </div>
        <div id="collected-logs-container">
          <div v-if="collectedLoading" class="collect-state collect-state-loading">加载中...</div>
          <div v-else-if="collectedError" class="collect-state collect-state-error">
            加载失败: {{ collectedError }}
          </div>
          <template v-else>
            <div v-if="collectedLogs.length === 0" class="collect-state collect-state-empty">
              暂无数据
            </div>
            <template v-else>
              <div class="collect-table-wrap">
                <div class="collect-grid collect-grid-collected collect-row collect-row-head">
                  <div class="collect-cell collect-head-cell">采集范围</div>
                  <div class="collect-cell collect-head-cell">采集时间</div>
                  <div class="collect-cell collect-head-cell">采集专项</div>
                  <div class="collect-cell collect-head-cell">Core文件</div>
                  <div class="collect-cell collect-head-cell">进度</div>
                  <div class="collect-cell collect-head-cell">状态</div>
                  <div class="collect-cell collect-head-cell collect-cell-center">操作</div>
                </div>
                <div
                  v-for="item in collectedLogsView"
                  :key="item.key"
                  class="collect-grid collect-grid-collected collect-row collect-row-data"
                >
                  <div class="collect-cell">
                    {{ item.row.collect_log_date_range || item.row.collect_date || '-' }}
                  </div>
                  <div class="collect-cell">
                    <span class="collect-time">{{ formatCollectTime(item.row.create_time) }}</span>
                  </div>
                  <div class="collect-cell">{{ item.row.special_collect_ids || '-' }}</div>
                  <div class="collect-cell">
                    <span
                      v-if="item.core.text !== '-'"
                      :title="item.core.title || undefined"
                      :style="{ color: item.core.color }"
                    >
                      {{ item.core.text }}
                    </span>
                    <template v-else>-</template>
                  </div>
                  <div class="collect-cell">{{ item.row.process || 0 }}%</div>
                  <div class="collect-cell">
                    <span :style="{ color: item.status.color }">{{ item.status.text }}</span>
                  </div>
                  <div class="collect-cell collect-cell-center collect-actions-cell">
                    <NButton
                      v-if="item.row.download_link"
                      size="tiny"
                      class="collect-copy-btn"
                      @click="copyToClipboard(item.row.download_link)"
                    >
                      复制
                    </NButton>
                  </div>
                </div>
              </div>
            </template>
          </template>
        </div>
      </div>
      <div class="mf collect-count-footer">
        <span id="collected-logs-count" class="collect-count">共 {{ collectedLogs.length }} 条记录</span>
      </div>
    </div>
  </div>

  <!-- 采集记录列表弹窗 -->
  <div
    id="collect-logs-list-modal"
    class="ops-modal"
    :class="{ on: collectLogsListVisible }"
    role="dialog"
    aria-modal="true"
    aria-label="采集记录列表"
  >
    <div class="mb collect-logs-list-box">
      <div class="mh">
        <h2>采集记录列表</h2>
        <NButton size="small" @click="closeLogsList">关闭</NButton>
      </div>
      <div class="mb2">
        <details class="collect-trigger-details">
          <summary class="collect-trigger-summary">启动日志采集</summary>
          <div class="collect-trigger-form">
            <label class="collect-field">
              <span class="collect-field-label">环境IP</span>
              <input
                id="ops-collect-env-ip"
                v-model="collectEnvIp"
                class="filter-input collect-field-input"
                type="text"
                list="ops-collect-environments"
                placeholder="选择或输入IP"
                autocomplete="off"
              />
            </label>
            <datalist id="ops-collect-environments">
              <option v-for="ip in collectEnvOptions" :key="ip" :value="ip">{{ ip }}</option>
            </datalist>
            <label class="collect-field">
              <span class="collect-field-label">开始时间</span>
              <input
                id="ops-collect-start-date"
                v-model="collectStart"
                class="filter-input collect-field-input"
                type="datetime-local"
              />
            </label>
            <label class="collect-field">
              <span class="collect-field-label">结束时间</span>
              <input
                id="ops-collect-end-date"
                v-model="collectEnd"
                class="filter-input collect-field-input"
                type="datetime-local"
              />
            </label>
            <NButton
              id="ops-collect-btn"
              type="primary"
              :disabled="collectSubmitting"
              @click="submitCollect"
            >
              {{ collectSubmitting ? '⏳ 采集启动中...' : '采集日志' }}
            </NButton>
          </div>
        </details>

        <div class="collect-filter-bar">
          <div class="collect-filter-item">
            <span class="collect-filter-label">环境IP:</span>
            <input
              id="collect-logs-filter-ip"
              v-model="logsFilterIp"
              class="filter-input collect-filter-input"
              placeholder="输入环境IP筛选"
              @keydown.enter="searchLogsList"
            />
          </div>
          <NButton type="primary" @click="searchLogsList">搜索</NButton>
          <NButton @click="resetLogsListFilter">重置</NButton>
          <span id="collect-logs-list-count" class="collect-count collect-count-right">
            共 {{ collectLogsList.length }} 条记录
          </span>
        </div>

        <div id="collect-logs-list-body">
          <div v-if="logsListLoading" class="collect-state collect-state-loading">加载中...</div>
          <div v-else-if="logsListError" class="collect-state collect-state-error">
            加载失败: {{ logsListError }}
          </div>
          <template v-else>
            <div v-if="collectLogsList.length === 0" class="collect-state collect-state-empty">
              暂无数据
            </div>
            <template v-else>
              <div class="collect-table-wrap">
                <div class="collect-grid collect-grid-logs collect-row collect-row-head">
                  <div class="collect-cell collect-head-cell">记录ID</div>
                  <div class="collect-cell collect-head-cell">环境IP</div>
                  <div class="collect-cell collect-head-cell">采集范围</div>
                  <div class="collect-cell collect-head-cell">采集时间</div>
                  <div class="collect-cell collect-head-cell">Core文件</div>
                  <div class="collect-cell collect-head-cell">进度</div>
                  <div class="collect-cell collect-head-cell">状态</div>
                  <div class="collect-cell collect-head-cell collect-cell-center">操作</div>
                </div>
                <div
                  v-for="item in logRowsView"
                  :key="item.key"
                  class="collect-grid collect-grid-logs collect-row collect-row-data"
                >
                  <div class="collect-cell">{{ item.row.id }}</div>
                  <div class="collect-cell">
                    <span class="collect-ip">{{ item.row.env_ip || '-' }}</span>
                  </div>
                  <div class="collect-cell">
                    {{ item.row.collect_log_date_range || item.row.collect_date || '-' }}
                  </div>
                  <div class="collect-cell">
                    <span class="collect-time">{{ formatCollectTime(item.row.create_time) }}</span>
                  </div>
                  <div class="collect-cell">
                    <button
                      v-if="item.core.kind === 'detail'"
                      type="button"
                      class="collect-core-link"
                      @click="showCollectLogDetail(item.row.id)"
                    >
                      {{ item.core.text }}
                    </button>
                    <span v-else-if="item.core.kind === 'has'" :style="{ color: item.core.color }">
                      {{ item.core.text }}
                    </span>
                    <template v-else>-</template>
                  </div>
                  <div class="collect-cell">{{ item.row.process || 0 }}%</div>
                  <div class="collect-cell">
                    <span :style="{ color: item.status.color }">{{ item.status.text }}</span>
                  </div>
                  <div class="collect-cell collect-cell-center collect-actions-cell">
                    <NButton
                      v-if="item.row.download_link"
                      size="tiny"
                      class="collect-copy-btn"
                      @click="copyToClipboard(item.row.download_link)"
                    >
                      复制
                    </NButton>
                    <NButton
                      size="tiny"
                      class="collect-detail-btn"
                      @click="showCollectLogDetail(item.row.id)"
                    >
                      详情
                    </NButton>
                  </div>
                </div>
              </div>
            </template>
          </template>
        </div>
      </div>
      <div class="mf">
        <div id="collect-logs-list-pagination" class="collect-pagination">
          <template v-if="logsPageResult.totalPages > 1">
            <NButton size="tiny" :disabled="logsCurrentPage <= 1" @click="changeLogsPage(-1)">
              上一页
            </NButton>
            <span class="collect-page-info">
              第 {{ logsCurrentPage }} / {{ logsPageResult.totalPages }} 页
            </span>
            <NButton
              size="tiny"
              :disabled="logsCurrentPage >= logsPageResult.totalPages"
              @click="changeLogsPage(1)"
            >
              下一页
            </NButton>
          </template>
        </div>
      </div>
    </div>
  </div>

  <!-- 采集记录详情弹窗 -->
  <div
    id="collect-log-detail-modal"
    class="ops-modal"
    :class="{ on: collectLogDetailVisible }"
    role="dialog"
    aria-modal="true"
    aria-label="采集记录详情"
  >
    <div class="mb collect-detail-box">
      <div class="mh">
        <h2>采集记录详情</h2>
        <NButton size="small" @click="closeLogDetail">关闭</NButton>
      </div>
      <div id="collect-log-detail-content" class="mb2 collect-detail-content">
        <template v-if="detailLog">
          <div class="collect-detail-section">
            <div class="collect-detail-title">基本信息</div>
            <div class="collect-detail-grid">
              <div class="collect-detail-item">
                <span class="collect-detail-label">记录ID: </span>{{ detailLog.id }}
              </div>
              <div class="collect-detail-item">
                <span class="collect-detail-label">环境IP: </span>
                <span class="collect-ip">{{ detailLog.env_ip || '-' }}</span>
              </div>
              <div class="collect-detail-item">
                <span class="collect-detail-label">采集日期: </span>
                {{ detailLog.collect_log_date_range || detailLog.collect_date || '-' }}
              </div>
              <div class="collect-detail-item">
                <span class="collect-detail-label">创建时间: </span>
                {{ formatCollectTime(detailLog.create_time) }}
              </div>
              <div class="collect-detail-item">
                <span class="collect-detail-label">状态: </span>
                <span :style="{ color: detailStatus.color }">{{ detailStatus.text }}</span>
              </div>
              <div class="collect-detail-item">
                <span class="collect-detail-label">进度: </span>{{ detailLog.process || 0 }}%
              </div>
            </div>
          </div>

          <div v-if="detailLog.download_link" class="collect-detail-section">
            <div class="collect-detail-title">下载链接</div>
            <div class="collect-detail-code-block">
              <a
                class="collect-download-link"
                :href="detailLog.download_link"
                target="_blank"
                rel="noopener noreferrer"
              >
                {{ detailLog.download_link }}
              </a>
            </div>
          </div>

          <div v-if="detailLog.error_msg" class="collect-detail-section">
            <div class="collect-detail-title collect-detail-error-title">错误信息</div>
            <div class="collect-error-block">{{ detailLog.error_msg }}</div>
          </div>

          <div v-if="detailCoreFiles.length > 0" class="collect-detail-section">
            <div class="collect-detail-title">Core文件 ({{ detailCoreFiles.length }}个)</div>
            <div class="collect-core-list">
              <div
                v-for="(file, index) in detailCoreFiles"
                :key="file.key"
                class="collect-core-item"
                :class="{ 'collect-core-item-last': index === detailCoreFiles.length - 1 }"
              >
                <div class="collect-core-main">
                  <div class="collect-core-name">{{ file.filename }}</div>
                  <div class="collect-core-meta">
                    <span>节点: {{ file.hostname }}</span>
                    <span>类型: {{ file.typeLabel }}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ops-modal {
  display: none;
  position: fixed;
  inset: 0;
  z-index: 1000;
  align-items: center;
  justify-content: center;
  background: var(--overlay);
}

.ops-modal.on {
  display: flex;
}

.ops-modal > .mb {
  color: var(--t);
  background: var(--surface-solid);
  border: 1px solid var(--bd);
  border-radius: var(--platform-radius, var(--radius));
  box-shadow: 0 12px 36px var(--shadow);
}

.collect-info-box {
  padding: 12px;
  background: var(--surface-2);
  border-radius: var(--radius, 8px);
  margin-bottom: 16px;
}

.collect-info-text {
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}

.collect-header-label {
  color: var(--c);
  font-size: var(--fs-13, 13px);
}

.collect-ip {
  color: var(--c);
}

.collect-time,
.collect-remark {
  font-size: var(--fs-12, 12px);
}

.collect-count {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.collect-count-footer {
  justify-content: flex-end;
}

.collect-footer-tip {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.collect-footer-actions {
  display: flex;
  gap: 12px;
}

.collect-table-wrap {
  overflow-x: auto;
}

.collect-grid {
  display: grid;
  align-items: center;
}

.collect-grid-config {
  grid-template-columns:
    minmax(110px, 1.1fr) minmax(80px, 0.8fr) minmax(90px, 0.9fr) minmax(80px, 0.7fr)
    minmax(80px, 0.7fr) minmax(150px, 1.4fr) minmax(76px, 0.7fr) minmax(76px, 0.7fr)
    minmax(76px, 0.7fr) minmax(70px, 0.6fr);
  min-width: 1020px;
}

.collect-grid-collected {
  grid-template-columns:
    minmax(140px, 1.1fr) minmax(160px, 1fr) minmax(120px, 1fr) minmax(180px, 1.6fr)
    minmax(70px, 0.5fr) minmax(100px, 0.7fr) minmax(90px, 0.6fr);
  min-width: 900px;
}

.collect-grid-logs {
  grid-template-columns:
    70px minmax(110px, 0.9fr) minmax(140px, 1.2fr) minmax(160px, 1fr) minmax(110px, 0.9fr)
    70px minmax(100px, 0.8fr) 140px;
  min-width: 960px;
}

.collect-row {
  border-bottom: 1px solid var(--row-border);
}

.collect-row-head {
  background: var(--th-bg);
}

.collect-row-filter {
  border-bottom: 1px solid var(--row-border);
}

.collect-cell {
  padding: 8px 6px;
  min-width: 0;
  font-size: var(--fs-13, 13px);
  color: var(--t);
  overflow-wrap: anywhere;
}

.collect-head-cell {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.collect-cell-center {
  text-align: center;
}

.collect-actions-cell {
  white-space: nowrap;
}

.collect-sort-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.collect-sort-btn:hover {
  color: var(--c);
}

.collect-col-filter {
  width: 100%;
  height: 26px;
  min-width: 0;
  padding: 4px 8px;
  font-size: var(--fs-12, 12px);
}

.collect-trigger-details {
  margin-bottom: 16px;
}

.collect-trigger-summary {
  display: list-item;
  width: fit-content;
  cursor: pointer;
  padding: 6px 12px;
  border: 1px solid var(--bd);
  border-radius: var(--radius, 6px);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--fs-13, 13px);
}

.collect-trigger-summary:hover {
  border-color: var(--input-border-hover);
}

.collect-trigger-form {
  display: flex;
  align-items: end;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 12px;
}

.collect-field {
  display: grid;
  gap: 4px;
}

.collect-field-label {
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}

.collect-field-input {
  min-width: 170px;
}

.collect-filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  padding: 12px;
  background: var(--surface-2);
  border-radius: var(--radius, 8px);
  margin-bottom: 16px;
}

.collect-filter-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.collect-filter-label {
  color: var(--t2);
  font-size: var(--fs-13, 13px);
}

.collect-filter-input {
  width: 160px;
}

.collect-count-right {
  margin-left: auto;
}

.collect-state {
  padding: 40px;
  text-align: center;
  font-size: var(--fs-13, 13px);
}

.collect-state-loading,
.collect-state-empty {
  color: var(--t2);
}

.collect-state-error {
  color: var(--r);
}

.collect-pagination {
  display: flex;
  align-items: center;
  gap: 8px;
}

.collect-config-pagination {
  margin-top: 12px;
}

.collect-page-info {
  color: var(--t2);
  font-size: var(--fs-12, 12px);
}

.collect-copy-btn,
.collect-detail-btn {
  padding: 4px 8px;
  font-size: var(--fs-12, 12px);
}

.collect-detail-btn {
  margin-left: 4px;
}

.collect-core-link {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--c);
  font: inherit;
  cursor: pointer;
}

.collect-core-link:hover {
  text-decoration: underline;
}

.collect-logs-list-box {
  max-width: 1300px;
}

.collect-detail-box {
  max-width: 700px;
}

.collect-detail-content {
  max-height: 70vh;
  overflow-y: auto;
}

.collect-detail-section {
  margin-bottom: 20px;
}

.collect-detail-title {
  font-size: var(--fs-14, 14px);
  font-weight: var(--fw-semibold, 600);
  color: var(--t);
  margin-bottom: 12px;
}

.collect-detail-error-title {
  color: var(--r);
}

.collect-detail-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  font-size: var(--fs-13, 13px);
  color: var(--t);
}

.collect-detail-label {
  color: var(--t2);
}

.collect-detail-code-block {
  padding: 12px;
  background: var(--surface-2);
  border-radius: var(--radius, 8px);
  font-size: var(--fs-12, 12px);
  word-break: break-all;
}

.collect-download-link {
  color: var(--c);
}

.collect-error-block {
  padding: 12px;
  background: color-mix(in srgb, var(--r) 10%, transparent);
  border-radius: var(--radius, 8px);
  font-size: var(--fs-13, 13px);
  color: var(--r);
}

.collect-core-list {
  background: var(--surface-2);
  border: 1px solid var(--bd);
  border-radius: var(--radius, 8px);
  overflow: hidden;
}

.collect-core-item {
  display: flex;
  align-items: center;
  padding: 10px 12px;
  border-bottom: 1px solid var(--bd);
}

.collect-core-item-last {
  border-bottom: none;
}

.collect-core-main {
  flex: 1;
  min-width: 0;
}

.collect-core-name {
  font-family: monospace;
  font-size: var(--fs-13, 13px);
  color: var(--t);
  overflow-wrap: anywhere;
}

.collect-core-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 4px;
  font-size: var(--fs-11, 11px);
  color: var(--t2);
}
</style>
