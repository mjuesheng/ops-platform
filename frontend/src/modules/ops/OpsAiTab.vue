<script setup lang="ts">
/**
 * 环境运维页「AI 运维」标签：旧 Web_UI/pages/ops.js 的 AI 巡检表单 + TestClaw 巡检记录表。
 *
 * 数据来源：getOpsPageEnvironments（表单环境下拉）、getTestclawFilterOptions + getOpsCurrentUser
 * + getTestclawResults（记录表服务端分页）；提交走 createTestclawTaskRaw → createOpsAiSessionRaw
 * → postOpsAiSessionPromptRaw，失败回写任务状态。
 * 约定：保留旧 DOM 锚点（#ops-aicheck-form-panel、#ops-ai-env-select、#th-quick-mine 等）、
 * localStorage 键（TH_VISIBLE_COLUMNS_KEY / TH_QUICK_PREF_KEY）与全部提示文案；
 * 挂载（active 为真）、active 变真、refresh() 时加载，保留表单状态；父组件用 v-show。
 * 防竞态：请求序号 + AbortController，过期响应与卸载后的响应不写回状态。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import type { VNode } from 'vue';
import { NButton, NDataTable, NInput, NSelect } from 'naive-ui';
import type { DataTableBaseColumn, DataTableColumns, SelectOption } from 'naive-ui';
import OpsTimeRange from './OpsTimeRange.vue';
import {
  createOpsAiSessionRaw,
  createTestclawTaskRaw,
  getOpsCurrentUser,
  getOpsPageEnvironments,
  getTestclawFilterOptions,
  getTestclawResults,
  postOpsAiSessionPromptRaw,
  updateTestclawTaskStatusRaw,
} from '../../api/ops';
import type { OpsEnvRow, TestclawFilterOptions, TestclawResultRow } from '../../api/ops';
import { apiBase } from '../../api/client';
import {
  HW_WARN_INTERVAL_MS,
  TESTCLAW_PAGE_SIZE,
  TESTCLAW_PAGE_SIZES,
  TESTCLAW_STATUS_LABELS,
  TH_COLUMNS,
  applyQuickFilters,
  buildInspectionSessionTitle,
  buildOpsAiPromptTemplate,
  buildPromptText,
  buildTaskPayload,
  buildTestclawQuery,
  clusterIpDisplay,
  defaultOpsAiTimeRange,
  extractDeviceError,
  findHwWarning,
  findOpsEnvRecord,
  formatReportTime,
  getInspectionTimeRange,
  isRecord,
  legacyMaintainerNames,
  loadQuickFilterPref,
  loadVisibleColumns,
  normalizeVisibleColumns,
  opsAiEnvLabel,
  opsCurrentProduct,
  opsEnvKey,
  opsEnvProduct,
  quickMineValue,
  renderOpsAiPromptTemplate,
  resolveCurrentUser,
  resolveEnvAutofill,
  resolveSessionId,
  saveQuickFilterPref,
  saveVisibleColumns,
  syncQuickFromFilters,
  thSessionUrl,
  todayStr,
  validateInspectionForm,
  verdictChips,
  type ChipGroup,
  type ChipItem,
  type CurrentUserInfo,
  type InspectType,
  type QuickFilterPref,
  type TestclawFilters,
} from './opsAiModel';
import {
  buildFilterSelectOptions,
  reportTimeValues,
  selectedFilterValue,
  setReportTimeRange,
  setSelectFilter,
  tableColumnWidth,
  tableReviewChips,
  tableScrollWidth,
  tableStatusMeta,
  visibleColumnDefs,
} from './opsAiTabModel';

const props = defineProps<{ active: boolean }>();
const emit = defineEmits<{
  (e: 'view-detail', id: number | string): void;
}>();

const PROMPT_HINT =
  '支持占位符（下发前自动替换）：{{env_ip}} {{product_type}} {{type_label}} {{test_type}} {{user}} {{password}} {{ssh_user}} {{full_password}} {{time_range}} {{test_suite}}';

// ==================== 巡检表单 ====================

const envs = shallowRef<OpsEnvRow[]>([]);
const envIp = ref('');
const defaultRange = defaultOpsAiTimeRange();
const rangeStart = ref(defaultRange.start);
const rangeEnd = ref(defaultRange.end);
const rangePreset = ref('last24h');
const inspectType = ref<InspectType>('stability');
const advancedOpen = ref(false);
const port = ref('22');
const sshUser = ref('root');
const sshPassword = ref('');
const user = ref('admin');
const password = ref('');
const promptText = ref(buildOpsAiPromptTemplate('stability'));
const passwordDirty = ref(false);
const sshPasswordDirty = ref(false);
const promptDirty = ref(false);
const submitting = ref(false);

const reliabilityDisabled = computed(() => {
  const env = findOpsEnvRecord(envIp.value.trim(), envs.value);
  return opsEnvProduct(env, opsCurrentProduct()) === 'scp';
});

function envOptionValue(env: OpsEnvRow): string {
  return opsEnvKey(env) || String(env.manage_ip || env.env_ip || env.env_name || '');
}

function envOptionKey(env: OpsEnvRow): string {
  return `${envOptionValue(env)}|${String(env.env_id ?? env.id ?? env.env_key ?? '')}`;
}

function inputValue(event: Event): string {
  const target = event.target;
  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) {
    return target.value;
  }
  return '';
}

function resetPromptIfClean(): void {
  if (!promptDirty.value) promptText.value = buildOpsAiPromptTemplate(inspectType.value);
}

function onEnvInput(event: Event): void {
  envIp.value = inputValue(event);
}

function onEnvSelect(): void {
  const env = findOpsEnvRecord(envIp.value.trim(), envs.value) ?? null;
  const result = resolveEnvAutofill(
    env,
    {
      inspectType: inspectType.value,
      port: port.value,
      sshUser: sshUser.value,
      user: user.value,
      password: password.value,
      sshPassword: sshPassword.value,
    },
    { password: passwordDirty.value, sshPassword: sshPasswordDirty.value },
    opsCurrentProduct(),
  );
  inspectType.value = result.inspectType;
  port.value = result.port;
  sshUser.value = result.sshUser;
  user.value = result.user;
  password.value = result.password;
  sshPassword.value = result.sshPassword;
  resetPromptIfClean();
}

function onInspectTypeChange(event: Event): void {
  const value = inputValue(event);
  if (value === 'reliability' && !reliabilityDisabled.value) {
    inspectType.value = 'reliability';
  } else {
    inspectType.value = 'stability';
  }
  resetPromptIfClean();
}

function onTimeRangeChange(value: { start: string; end: string; preset: string }): void {
  rangeStart.value = value.start;
  rangeEnd.value = value.end;
  rangePreset.value = value.preset;
}

function toggleAiAdvancedOptions(): void {
  advancedOpen.value = !advancedOpen.value;
  if (advancedOpen.value) resetPromptIfClean();
}

function onPortInput(event: Event): void {
  port.value = inputValue(event);
}

function onSshUserInput(event: Event): void {
  sshUser.value = inputValue(event);
  resetPromptIfClean();
}

function onUserInput(event: Event): void {
  user.value = inputValue(event);
  resetPromptIfClean();
}

function onSshPasswordInput(event: Event): void {
  sshPassword.value = inputValue(event);
  sshPasswordDirty.value = true;
}

function onPasswordInput(event: Event): void {
  password.value = inputValue(event);
  passwordDirty.value = true;
}

function onPromptInput(event: Event): void {
  promptText.value = inputValue(event);
  promptDirty.value = true;
}

function showToast(message: string, type?: string): void {
  window.showToast?.(message, type);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbortError(err: unknown): boolean {
  if (err instanceof Error && err.name === 'AbortError') return true;
  return isRecord(err) && err.name === 'AbortError';
}

async function markTaskFailed(taskId: string | null, message: string): Promise<void> {
  if (!taskId) return;
  try {
    await updateTestclawTaskStatusRaw(taskId, { status: 'failed', error_msg: message });
  } catch {
    // 任务失败状态回写失败忽略，不覆盖主错误提示
  }
}

async function failInspection(taskId: string | null, message: string): Promise<void> {
  showToast(message, 'error');
  await markTaskFailed(taskId, message);
}

async function dispatchInspection(
  prompt: string,
  envIpText: string,
  envName: string,
  taskId: string | null,
): Promise<void> {
  try {
    const sessionBody: Record<string, unknown> = {};
    if (taskId) sessionBody.task_id = taskId;
    sessionBody.title = buildInspectionSessionTitle(envIpText);
    const sessionRes = await createOpsAiSessionRaw(sessionBody);
    if (!sessionRes.ok) {
      const deviceErr = extractDeviceError(sessionRes.data);
      const apiErr = isRecord(sessionRes.data) && sessionRes.data.error ? String(sessionRes.data.error) : '';
      await failInspection(taskId, `CSC-Codex 建会话失败: ${deviceErr || apiErr || sessionRes.status}`);
      return;
    }
    const cid = resolveSessionId(sessionRes.data);
    if (!cid) {
      await failInspection(taskId, 'CSC-Codex 建会话失败: 未返回会话 id');
      return;
    }
    const reportBase = `${location.origin}${apiBase()}`.replace(/\/+$/, '');
    const text = buildPromptText(prompt, taskId, reportBase);
    const promptRes = await postOpsAiSessionPromptRaw(cid, {
      parts: [{ type: 'text', text }],
      agent: 'Default',
    });
    if (!promptRes.ok) {
      const deviceErr = extractDeviceError(promptRes.data);
      const apiErr = isRecord(promptRes.data) && promptRes.data.error ? String(promptRes.data.error) : '';
      await failInspection(taskId, `CSC-Codex 下发失败: ${deviceErr || apiErr || promptRes.status}`);
      return;
    }
    showToast(`CSC-Codex 巡检已下发 - ${envName}`, 'success');
  } catch (err) {
    await failInspection(taskId, `CSC-Codex 下发失败: ${errorMessage(err)}`);
  }
}

async function submitInspection(): Promise<void> {
  if (submitting.value) return;
  const envIpText = envIp.value.trim();
  const envRecord = findOpsEnvRecord(envIpText, envs.value) ?? null;
  const product = opsCurrentProduct();
  const validation = validateInspectionForm(
    {
      envIp: envIpText,
      start: rangeStart.value,
      end: rangeEnd.value,
      password: password.value,
      sshPassword: sshPassword.value,
    },
    envRecord,
    product,
  );
  if (!validation.ok) {
    showToast(validation.message, 'error');
    return;
  }
  const envName = opsAiEnvLabel(envRecord, envIpText);
  const template = promptText.value.trim() || buildOpsAiPromptTemplate(inspectType.value);
  const prompt = renderOpsAiPromptTemplate(template, {
    inspectType: inspectType.value,
    envIp: envIpText,
    envRecord,
    user: user.value,
    sshUser: sshUser.value,
    password: password.value,
    sshPassword: sshPassword.value,
    timeRange: getInspectionTimeRange(rangeStart.value, rangeEnd.value),
    currentProduct: product,
  });

  submitting.value = true;
  try {
    let taskId: string | null = null;
    try {
      const taskRes = await createTestclawTaskRaw(
        buildTaskPayload({ envIp: envIpText, envName, inspectType: inspectType.value, prompt }),
      );
      const taskData: unknown = taskRes.data;
      if (isRecord(taskData) && taskData.task_id) taskId = String(taskData.task_id);
    } catch (err) {
      showToast(`创建巡检任务记录失败: ${errorMessage(err)}`, 'error');
    }
    await dispatchInspection(prompt, envIpText, envName, taskId);
  } finally {
    submitting.value = false;
  }
}

// ==================== 记录表状态 ====================

const rows = shallowRef<TestclawResultRow[]>([]);
const loading = ref(false);
const errorMsg = ref('');
const total = ref(0);
const page = ref(1);
const pageSize = ref(TESTCLAW_PAGE_SIZE);
const search = ref('');
const sortColumn = ref('');
const sortDirection = ref('');
const filters = ref<TestclawFilters>({});
const filterOptions = shallowRef<TestclawFilterOptions | null>(null);
const currentUser = shallowRef<CurrentUserInfo>({});
const quickPref = ref<QuickFilterPref>(loadQuickFilterPref());
const visibleColumns = ref<string[]>(loadVisibleColumns());
let quickInitialized = false;
let alive = true;
let loadSeq = 0;
let controller: AbortController | null = null;

function windowCurrentUser(): CurrentUserInfo | null {
  const u = window.currentUser;
  if (!u) return null;
  return { userid: u.userid, username: u.username, name: u.name };
}

function mineValue(): string {
  return quickMineValue(currentUser.value, windowCurrentUser());
}

function notifyHwWarning(message: string): void {
  if (!window.showToast) return;
  const now = Date.now();
  if (!window._thHwWarnedAt || now - window._thHwWarnedAt > HW_WARN_INTERVAL_MS) {
    window.showToast(message, 'warning');
    window._thHwWarnedAt = now;
  }
}

function applyProductMap(options: TestclawFilterOptions): void {
  const raw = options.product_by_ip;
  const map: Record<string, string> = {};
  if (isRecord(raw)) {
    for (const [key, value] of Object.entries(raw)) map[key] = String(value ?? '');
  }
  window._thProductMap = map;
}

async function loadAll(): Promise<void> {
  const seq = ++loadSeq;
  if (controller) controller.abort();
  controller = new AbortController();
  const signal = controller.signal;
  loading.value = true;
  errorMsg.value = '';

  try {
    const [optionsResult, userResult] = await Promise.allSettled([
      getTestclawFilterOptions(),
      getOpsCurrentUser(),
    ]);
    if (!alive || seq !== loadSeq) return;
    if (optionsResult.status === 'fulfilled' && isRecord(optionsResult.value)) {
      filterOptions.value = optionsResult.value;
      applyProductMap(optionsResult.value);
    } else {
      filterOptions.value = {};
      window._thProductMap = {};
    }
    if (userResult.status === 'fulfilled') {
      currentUser.value = resolveCurrentUser(userResult.value);
    } else {
      currentUser.value = resolveCurrentUser(windowCurrentUser());
    }
    if (!quickInitialized) {
      quickInitialized = true;
      const applied = applyQuickFilters(
        filters.value,
        quickPref.value,
        mineValue(),
        todayStr(),
        legacyMaintainerNames(currentUser.value),
      );
      filters.value = applied.filters;
      quickPref.value = applied.pref;
      saveQuickFilterPref(applied.pref);
    }
    const params = buildTestclawQuerySafe();
    const res = await getTestclawResults(params, signal);
    if (!alive || seq !== loadSeq) return;
    const warning = findHwWarning(res.warnings);
    if (warning) notifyHwWarning(warning);
    rows.value = Array.isArray(res.data) ? res.data : [];
    total.value = Number(res.total ?? rows.value.length) || 0;
  } catch (err) {
    if (!alive || seq !== loadSeq) return;
    if (isAbortError(err)) return;
    const message = errorMessage(err);
    const text = `加载运维历史失败：${message}`;
    errorMsg.value = text;
    showToast(text, 'error');
    rows.value = [];
    total.value = 0;
  } finally {
    if (seq === loadSeq) loading.value = false;
  }
}

function buildTestclawQuerySafe() {
  return buildTestclawQuery({
    page: page.value,
    limit: pageSize.value,
    search: search.value,
    sortColumn: sortColumn.value,
    sortDirection: sortDirection.value,
    filters: filters.value,
  });
}

async function loadEnvs(): Promise<void> {
  try {
    const res = await getOpsPageEnvironments();
    if (!alive) return;
    envs.value = Array.isArray(res.data) ? res.data : [];
  } catch (err) {
    if (!alive) return;
    showToast(`加载环境列表失败：${errorMessage(err)}`, 'error');
  }
}

function activateLoad(): void {
  void loadEnvs();
  void loadAll();
}

function refresh(): void {
  activateLoad();
}

// ==================== 筛选 / 分页 / 列 ====================

function afterFilterChange(): void {
  const nextPref = syncQuickFromFilters(filters.value, quickPref.value, mineValue(), todayStr());
  if (nextPref.mine !== quickPref.value.mine || nextPref.today !== quickPref.value.today) {
    quickPref.value = { mine: nextPref.mine, today: nextPref.today };
    saveQuickFilterPref(quickPref.value);
  }
  page.value = 1;
  void loadAll();
}

function onToggleQuick(kind: 'mine' | 'today'): void {
  const mine = mineValue();
  const nextValue = !quickPref.value[kind];
  if (kind === 'mine' && nextValue && !mine) {
    showToast('未获取到当前用户，无法按维护人筛选', 'error');
    return;
  }
  const nextPref: QuickFilterPref = { ...quickPref.value, [kind]: nextValue };
  const applied = applyQuickFilters(
    filters.value,
    nextPref,
    mine,
    todayStr(),
    legacyMaintainerNames(currentUser.value),
  );
  filters.value = applied.filters;
  quickPref.value = applied.pref;
  saveQuickFilterPref(applied.pref);
  page.value = 1;
  void loadAll();
}

function quickTitle(kind: 'mine' | 'today'): string {
  if (kind === 'mine') {
    return quickPref.value.mine ? '只看我维护的记录（点击取消）' : '当前不限维护人（点击只看我的）';
  }
  return quickPref.value.today ? '只看今天上报的记录（点击取消）' : '当前不限日期（点击只看今天）';
}

function quickLabel(kind: 'mine' | 'today', text: string): string {
  return `${quickPref.value[kind] ? '✓ ' : ''}${text}`;
}

function onSearchInput(value: string): void {
  search.value = value || '';
  page.value = 1;
  void loadAll();
}

function onSelectFilterChange(key: string, value: string | null): void {
  filters.value = setSelectFilter(filters.value, key, value);
  afterFilterChange();
}

function onReportDateInput(which: 'from' | 'to', event: Event): void {
  const current = reportTimeValues(filters.value);
  const value = inputValue(event);
  filters.value = setReportTimeRange(
    filters.value,
    which === 'from' ? value : current.from,
    which === 'to' ? value : current.to,
  );
  afterFilterChange();
}

function onPageChange(next: number): void {
  page.value = next;
  void loadAll();
}

function onPageSizeChange(next: number): void {
  pageSize.value = next;
  page.value = 1;
  void loadAll();
}

function onSorterChange(sorter: unknown): void {
  if (isRecord(sorter) && typeof sorter.columnKey === 'string' && (sorter.order === 'ascend' || sorter.order === 'descend')) {
    sortColumn.value = sorter.columnKey;
    sortDirection.value = sorter.order === 'ascend' ? 'asc' : 'desc';
  } else {
    sortColumn.value = '';
    sortDirection.value = '';
  }
  page.value = 1;
  void loadAll();
}

function onVisibleColumnsChange(value: unknown): void {
  visibleColumns.value = normalizeVisibleColumns(value);
  saveVisibleColumns(visibleColumns.value);
}

const pagination = computed(() => ({
  page: page.value,
  pageSize: pageSize.value,
  itemCount: total.value,
  showSizePicker: true,
  pageSizes: [...TESTCLAW_PAGE_SIZES],
}));

const selectFilterViews = computed<Array<{
  key: string;
  label: string;
  options: SelectOption[];
  value: string | null;
}>>(() =>
  visibleColumnDefs(visibleColumns.value)
    .filter((def) => def.filterType === 'select' || def.filterType === 'searchselect')
    .map((def) => ({
      key: def.key,
      label: def.label,
      options: buildFilterSelectOptions(def.key, filterOptions.value).map((o) => ({ label: o.label, value: o.value })),
      value: selectedFilterValue(filters.value, def.key),
    })),
);

const reportRange = computed(() => reportTimeValues(filters.value));
const reportTimeFilterVisible = computed(() => visibleColumns.value.includes('report_time'));

const columnVisibilityOptions = computed(() =>
  TH_COLUMNS.map((col) => ({ label: col.label, value: col.key })),
);

const scrollX = computed(() => tableScrollWidth(visibleColumns.value));

// ==================== 单元格渲染 ====================

function chipNode(item: ChipItem): VNode {
  const zero = !(Number(item.n) > 0);
  const color = zero ? 'var(--t2)' : item.color;
  // 与旧 thCountChips 一致：仅 #rrggbb 颜色叠加透明度后缀，CSS 变量保持纯色文字
  const hexColor = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(color) ? color : '';
  const style: Record<string, string> = {
    color,
    border: hexColor ? `1px solid ${hexColor}${zero ? '2e' : '3d'}` : 'none',
    background: hexColor ? `${hexColor}${zero ? '0a' : '14'}` : 'transparent',
    cursor: zero ? 'default' : 'help',
  };
  if (zero) style.opacity = '0.55';
  return h('span', { class: 'aic-chip', title: item.tip || item.label, style }, [
    h('span', { class: 'aic-chip-label' }, item.label),
    h('span', { class: 'aic-chip-num' }, String(Number(item.n || 0))),
  ]);
}

function chipGroupNode(group: ChipGroup): VNode {
  const children: VNode[] = [];
  if (group.empty) {
    children.push(h('span', { class: 'aic-muted' }, '—'));
  } else {
    for (const line of group.rows) {
      children.push(h('div', { class: 'aic-chips-row' }, line.map((item) => chipNode(item))));
    }
  }
  if (group.tail) {
    children.push(h('span', { class: 'aic-tail', title: group.tail }, '?'));
  }
  return h('div', { class: 'aic-chips-block' }, children);
}

function renderStatusCell(row: TestclawResultRow): VNode {
  const meta = tableStatusMeta(row);
  const style: Record<string, string> = {
    color: meta.color,
    fontWeight: '600',
    cursor: meta.tip ? 'help' : 'default',
  };
  return h(
    'span',
    { class: 'aic-status', title: meta.tip || undefined, style },
    meta.label,
  );
}

function renderActionsCell(row: TestclawResultRow): VNode {
  const children: VNode[] = [
    h(
      NButton,
      { size: 'small', secondary: true, onClick: () => emit('view-detail', row.id) },
      { default: () => '查看' },
    ),
  ];
  if (row.codex_thread_id) {
    children.push(
      h(
        'a',
        {
          class: 'aic-session-link',
          href: thSessionUrl(String(row.codex_thread_id)),
          target: '_blank',
          rel: 'noopener',
        },
        '会话 ↗',
      ),
    );
  }
  return h('div', { class: 'aic-actions-cell' }, children);
}

function renderCell(key: string, row: TestclawResultRow): VNode | string {
  switch (key) {
    case 'test_status':
      return renderStatusCell(row);
    case 'cluster_ip':
      return h('span', { class: 'aic-cluster-ip', style: { color: 'var(--c)' } }, clusterIpDisplay(row));
    case 'version':
      return row.product_version || '-';
    case 'maintainer':
      return row.maintainer || '-';
    case 'test_type': {
      const type = row.test_type || '';
      return h(
        'span',
        { style: { color: 'var(--t2)' } },
        TESTCLAW_STATUS_LABELS[type] || type || '-',
      );
    }
    case 'report_time':
      return h('span', { style: { fontSize: '12px' } }, formatReportTime(row));
    case 'verdict_counts':
      return chipGroupNode(verdictChips(row));
    case 'review_status': {
      const group = tableReviewChips(row);
      if (!group) return h('span', { class: 'aic-muted' }, '—');
      return chipGroupNode(group);
    }
    case 'total':
      return String(row.total ?? 0);
    case 'actions':
      return renderActionsCell(row);
    default:
      return '-';
  }
}

const columns = computed<DataTableColumns<TestclawResultRow>>(() =>
  visibleColumnDefs(visibleColumns.value).map((def): DataTableBaseColumn<TestclawResultRow> => ({
    key: def.key,
    title: def.label,
    width: tableColumnWidth(def.key, def.width),
    align: 'center',
    fixed: def.pinned ? (def.key === 'actions' ? 'right' : 'left') : undefined,
    sorter: Boolean(def.sortable),
    sortOrder:
      sortColumn.value === def.key ? (sortDirection.value === 'desc' ? 'descend' : 'ascend') : false,
    render: (row: TestclawResultRow) => renderCell(def.key, row),
  })),
);

function rowKey(row: TestclawResultRow): string {
  return String(row.id);
}

// ==================== 生命周期 ====================

watch(
  () => props.active,
  (active) => {
    if (active) activateLoad();
    else if (controller) controller.abort();
  },
);

onMounted(() => {
  if (props.active) activateLoad();
});

onBeforeUnmount(() => {
  alive = false;
  loadSeq += 1;
  if (controller) controller.abort();
});

defineExpose({ refresh });
</script>

<template>
  <div class="aic-root">
    <div id="ops-aicheck-form-panel" class="control-panel">
      <div class="tf-row">
        <div class="tf-group">
          <span class="tf-label">环境</span>
          <input
            id="ops-ai-env-select"
            type="text"
            class="tf-input tf-env"
            list="ops-ai-env-list"
            placeholder="选择或输入IP"
            autocomplete="off"
            :value="envIp"
            @input="onEnvInput"
            @change="onEnvSelect"
          />
          <datalist id="ops-ai-env-list">
            <option
              v-for="env in envs"
              :key="envOptionKey(env)"
              :value="envOptionValue(env)"
              :label="opsAiEnvLabel(env)"
            ></option>
          </datalist>
        </div>
        <div class="tf-group">
          <span class="tf-label">时间</span>
          <OpsTimeRange
            id="ops-ai-time-range"
            :start="rangeStart"
            :end="rangeEnd"
            :preset="rangePreset"
            @change="onTimeRangeChange"
          />
          <input id="ops-ai-start-date" type="hidden" :value="rangeStart" />
          <input id="ops-ai-end-date" type="hidden" :value="rangeEnd" />
        </div>
        <div class="tf-group">
          <span class="tf-label">通道</span>
          <select id="ops-inspect-channel-select" class="tf-input tf-insp-channel" disabled>
            <option value="csc_codex" selected>CSC-Codex</option>
          </select>
        </div>
        <div class="tf-group">
          <span class="tf-label">类型</span>
          <select
            id="ops-inspect-type-select"
            class="tf-input tf-insp-type"
            :value="inspectType"
            @change="onInspectTypeChange"
          >
            <option value="stability">稳定性巡检</option>
            <option value="reliability" :disabled="reliabilityDisabled" :hidden="reliabilityDisabled">
              可靠性巡检
            </option>
          </select>
        </div>
        <div class="tf-actions">
          <NButton
            id="ops-testclaw-btn"
            type="primary"
            size="small"
            :loading="submitting"
            @click="submitInspection"
          >
            AI 巡检
          </NButton>
          <NButton size="small" secondary @click="toggleAiAdvancedOptions">▸ 高级选项</NButton>
        </div>
      </div>
      <div v-show="advancedOpen" id="ops-ai-advanced-options" class="tf-adv">
        <div class="tf-row">
          <div class="tf-group">
            <span class="tf-label">SSH端口</span>
            <input
              id="ops-ai-port-input"
              type="number"
              class="tf-input tf-num"
              :value="port"
              @input="onPortInput"
            />
          </div>
          <div class="tf-group">
            <span class="tf-label">SSH用户</span>
            <input
              id="ops-ai-ssh-user-input"
              type="text"
              class="tf-input tf-user"
              :value="sshUser"
              @input="onSshUserInput"
            />
          </div>
          <div class="tf-group">
            <span class="tf-label">SSH密码</span>
            <input
              id="ops-ai-ssh-password-input"
              type="password"
              class="tf-input tf-pass"
              placeholder="留空则自动补后缀"
              :value="sshPassword"
              @input="onSshPasswordInput"
            />
          </div>
          <div class="tf-group">
            <span class="tf-label">前台用户</span>
            <input
              id="ops-ai-user-input"
              type="text"
              class="tf-input tf-user"
              :value="user"
              @input="onUserInput"
            />
          </div>
          <div class="tf-group">
            <span class="tf-label">前台密码</span>
            <input
              id="ops-ai-password-input"
              type="password"
              class="tf-input tf-pass"
              placeholder="环境未登记密码时必填"
              :value="password"
              @input="onPasswordInput"
            />
          </div>
        </div>
        <div class="tf-group tf-prompt-group">
          <span class="tf-label">自定义提示词</span>
          <div class="tf-prompt-wrap">
            <textarea
              id="ops-ai-prompt-input"
              class="tf-input tf-prompt"
              rows="3"
              placeholder="默认填入内置巡检模板，可直接修改；改动后按框内内容下发"
              :value="promptText"
              @input="onPromptInput"
            ></textarea>
            <div class="tf-prompt-hint">{{ PROMPT_HINT }}</div>
          </div>
        </div>
      </div>
    </div>

    <div class="aic-toolbar">
      <NButton
        id="th-quick-mine"
        size="small"
        :type="quickPref.mine ? 'primary' : 'default'"
        :secondary="!quickPref.mine"
        :aria-pressed="quickPref.mine ? 'true' : 'false'"
        :title="quickTitle('mine')"
        @click="onToggleQuick('mine')"
      >
        {{ quickLabel('mine', '只看我的') }}
      </NButton>
      <NButton
        id="th-quick-today"
        size="small"
        :type="quickPref.today ? 'primary' : 'default'"
        :secondary="!quickPref.today"
        :aria-pressed="quickPref.today ? 'true' : 'false'"
        :title="quickTitle('today')"
        @click="onToggleQuick('today')"
      >
        {{ quickLabel('today', '只看今天') }}
      </NButton>
      <div class="aic-search">
        <NInput
          id="th-search-input"
          size="small"
          clearable
          placeholder="搜索环境IP、维护人、版本..."
          :value="search"
          @update:value="onSearchInput"
        />
      </div>
      <div v-for="item in selectFilterViews" :key="item.key" class="aic-filter">
        <NSelect
          :id="`th-filter-${item.key}`"
          size="small"
          clearable
          filterable
          :placeholder="item.label"
          :options="item.options"
          :value="item.value"
          @update:value="onSelectFilterChange(item.key, $event)"
        />
      </div>
      <div v-if="reportTimeFilterVisible" class="aic-date-range">
        <input
          id="th-filter-report_time-from"
          class="aic-date"
          type="date"
          aria-label="巡检时间起"
          :value="reportRange.from"
          @change="onReportDateInput('from', $event)"
        />
        <span class="aic-date-sep">~</span>
        <input
          id="th-filter-report_time-to"
          class="aic-date"
          type="date"
          aria-label="巡检时间止"
          :value="reportRange.to"
          @change="onReportDateInput('to', $event)"
        />
      </div>
      <div class="aic-col-picker">
        <NSelect
          id="th-visible-columns-select"
          size="small"
          multiple
          :max-tag-count="1"
          placeholder="列显示"
          :options="columnVisibilityOptions"
          :value="visibleColumns"
          @update:value="onVisibleColumnsChange"
        />
      </div>
    </div>

    <div id="th-table-container" class="aic-table-wrap">
      <NDataTable
        :columns="columns"
        :data="rows"
        :loading="loading"
        :remote="true"
        :row-key="rowKey"
        :pagination="pagination"
        :scroll-x="scrollX"
        :bordered="false"
        :single-line="true"
        size="small"
        @update:page="onPageChange"
        @update:page-size="onPageSizeChange"
        @update:sorter="onSorterChange"
      >
        <template #empty>
          <div class="aic-state">{{ errorMsg || '暂无数据' }}</div>
        </template>
      </NDataTable>
    </div>
  </div>
</template>

<style scoped>
.aic-root {
  --oa-fs-11: 11px;
  --oa-fs-12: 12px;
  --oa-fw-600: 600;
  --oa-radius-6: 6px;
  --oa-radius-9: 9px;
  --oa-gap-4: 4px;
  --oa-gap-6: 6px;
  --oa-gap-8: 8px;
  display: flex;
  flex-direction: column;
  min-width: 0;
  width: 100%;
}

.aic-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--oa-gap-8);
  margin-bottom: 10px;
}

.aic-search {
  width: 220px;
}

.aic-filter {
  width: 150px;
}

.aic-col-picker {
  width: 150px;
}

.aic-date-range {
  display: flex;
  align-items: center;
  gap: var(--oa-gap-4);
}

.aic-date {
  height: 32px;
  padding: 0 var(--oa-gap-6);
  border: 1px solid var(--input-border);
  border-radius: var(--oa-radius-6);
  background: var(--surface-2);
  color: var(--t);
  font-size: var(--oa-fs-12);
}

.aic-date-sep {
  color: var(--t2);
  font-size: var(--oa-fs-12);
}

.aic-table-wrap {
  min-width: 0;
}

.aic-state {
  padding: 24px 0;
  text-align: center;
  color: var(--t2);
  font-size: var(--oa-fs-12);
}

:deep(.aic-status) {
  display: inline-block;
  white-space: nowrap;
}

:deep(.aic-muted) {
  color: var(--t2);
}

:deep(.aic-chips-block) {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: var(--oa-fs-11);
  line-height: 1.3;
  white-space: nowrap;
}

:deep(.aic-chips-row) {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--oa-gap-4);
  flex-wrap: nowrap;
  min-height: 19px;
}

:deep(.aic-chip) {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px var(--oa-gap-6);
  border-radius: var(--oa-radius-9);
  white-space: nowrap;
  line-height: 1.4;
}

:deep(.aic-chip-label) {
  opacity: 0.85;
}

:deep(.aic-chip-num) {
  font-size: var(--oa-fs-12);
  font-weight: var(--oa-fw-600);
  font-variant-numeric: tabular-nums;
}

:deep(.aic-tail) {
  margin-left: 2px;
  color: var(--t2);
  cursor: help;
}

:deep(.aic-actions-cell) {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: var(--oa-gap-6);
  white-space: nowrap;
}

:deep(.aic-session-link) {
  color: var(--c);
  font-size: var(--oa-fs-12);
  text-decoration: none;
}

:deep(.aic-session-link:hover) {
  text-decoration: underline;
}
</style>

<style>
/* 暗色主题下 naive-ui 输入控件默认边框透明，按 AGENTS.md §11.1 重置（仅限本页签） */
#page-ops .aic-root :is(.n-input, .n-input-number, .n-base-selection) {
  --n-border: 1px solid var(--input-border) !important;
  --n-border-hover: 1px solid var(--input-border-hover) !important;
  --n-border-focus: 1px solid var(--primary) !important;
  --n-border-active: 1px solid var(--primary) !important;
  --n-border-disabled: 1px solid var(--input-border) !important;
}

:root:not([data-theme='light']) #page-ops .aic-root :is(.n-input, .n-input-number, .n-base-selection) {
  --n-color: var(--surface-2) !important;
  --n-color-hover: var(--surface-2) !important;
  --n-color-focus: var(--surface-2) !important;
}

#page-ops .aic-root .n-input input:focus-visible {
  outline: none !important;
}
</style>
