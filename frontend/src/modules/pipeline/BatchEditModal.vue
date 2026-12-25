<script setup lang="ts">
/**
 * 批量操作面板（迁移自旧 Web_UI/pages/test-suite.js 的批量编辑弹窗）。
 *
 * 职责：分组动作导航（基础信息 / 执行与调度 / 环境与路径）、各动作表单、
 * 执行机列表/目录树/定时任务的加载与提交。
 * 约定：提交成功后 emit('done')，由父级关闭面板、退出批量模式并刷新列表；
 * 「批量改环境」转交父级以 #detail-modal 展示（emit('batch-env')）；
 * 提示统一走 window.showToast，文案与旧实现保持一致。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { NButton, NInput, NInputNumber, NModal, NRadio, NRadioGroup, NSelect } from 'naive-ui';
import {
  batchEditPipelines,
  batchMovePipelines,
  getCrhPipelineTree,
  getCrhProductTree,
  getPipelineCrhTimedTasks,
  getPipelineExecutors,
} from '../../api/pipeline';
import {
  BATCH_ACTION_GROUPS,
  DEFAULT_EXECUTOR_LABEL,
  DEFAULT_EXECUTOR_LABEL_FILTER,
  asRecord,
  buildBatchTimedTaskPayloads,
  crhTimedTaskToLocal,
  errorMessage,
  parseEditOutcome,
  validateBatchTimedTasks,
  type BatchActionKey,
  type CrhBatchTimedTask,
  type EditOutcome,
  type SuiteRow,
} from './pipelineSuiteModel';
import SceneTimedTaskCard from './SceneTimedTaskCard.vue';
import {
  deepCopyTask,
  defaultTimedTask,
  groupTimedTasks,
  readCrhTokens,
  type TimedTaskEntry,
} from './sceneWorkspaceModel';

const show = defineModel<boolean>('show', { default: false });
const props = defineProps<{
  selectedIds: Array<number | string>;
  rows: SuiteRow[];
}>();
const emit = defineEmits<{
  done: [];
  'batch-env': [];
}>();

interface MoveNode {
  id: string;
  name: string;
  leaf: boolean;
  child: MoveNode[];
}

interface MoveTreeRow {
  id: string;
  name: string;
  path: string;
  depth: number;
  leaf: boolean;
  hasChildren: boolean;
  expanded: boolean;
}

interface SubmitEditOptions {
  action: string;
  values?: unknown;
  timedTasks?: unknown[];
  headers?: Record<string, string>;
  errorText: (error: string) => string;
  catchText: (message: string) => string;
  onSuccess: (outcome: EditOutcome) => void;
}

const ACTION_TITLES: Record<BatchActionKey, string> = {
  tester: '修改测试人员',
  ecloud: '修改ecloud分支',
  epoch: '修改epoch分支',
  catalog: '修改用例目录',
  active: '批量启用/禁用流水线',
  concurrency: '批量修改并发数',
  overtime: '批量修改"超时自动禁用"',
  executor: '修改执行机标签',
  timedTasks: '修改定时任务',
  batchEnv: '批量改环境',
  deleteEnvTimed: '删除环境定时任务',
  move: '移动流水线路径',
};

const currentAction = ref<BatchActionKey | ''>('');
const submitting = ref(false);
const testerMode = ref('add');
const testerText = ref('');
const branchValue = ref('');
const catalogValue = ref('');
const activeValue = ref('enable');
const overtimeValue = ref('enable');
const concurrencyValue = ref<number | null>(1);
const executorFilter = ref(DEFAULT_EXECUTOR_LABEL_FILTER);
const executorOptions = ref<Array<{ label: string; value: string }>>([]);
const executorValue = ref('');
const executorDetail = ref('');
const deleteEnvIp = ref('');
const timedTasks = ref<TimedTaskEntry[]>([]);
const moveProductOptions = ref<Array<{ name: string; versions: string[] }>>([]);
const moveProduct = ref('');
const moveVersion = ref('');
const moveNodes = ref<MoveNode[]>([]);
const moveTreeLoading = ref(false);
const moveTreeError = ref('');
const moveExpanded = ref<Set<string>>(new Set());
const moveSelected = ref<{ id: string; path: string } | null>(null);

let timedTasksSeq = 0;
let moveTreeSeq = 0;
let moveTreeController: AbortController | null = null;
let submitSeq = 0;
let executorSeq = 0;

const selectedCount = computed(() => props.selectedIds.length);
const title = computed(() => (currentAction.value ? ACTION_TITLES[currentAction.value] : '批量编辑'));

const moveProductSelectOptions = computed(() =>
  moveProductOptions.value.map((node) => ({ label: node.name, value: node.name })),
);
const moveVersionSelectOptions = computed(() => {
  const product = moveProductOptions.value.find((node) => node.name === moveProduct.value);
  return (product?.versions ?? []).map((version) => ({ label: version, value: version }));
});
const moveRows = computed(() => flattenMoveTree(moveNodes.value, moveExpanded.value));

function notify(message: string, type: 'error' | 'warn' | 'success' | 'info' = 'info'): void {
  window.showToast?.(message, type);
}

function closeModal(): void {
  show.value = false;
}

function resetForms(): void {
  testerMode.value = 'add';
  testerText.value = '';
  branchValue.value = '';
  catalogValue.value = '';
  activeValue.value = 'enable';
  overtimeValue.value = 'enable';
  concurrencyValue.value = 1;
  executorFilter.value = DEFAULT_EXECUTOR_LABEL_FILTER;
  executorOptions.value = [];
  executorValue.value = '';
  executorDetail.value = '';
  deleteEnvIp.value = '';
  timedTasks.value = [];
  moveProductOptions.value = [];
  moveProduct.value = '';
  moveVersion.value = '';
  moveNodes.value = [];
  moveTreeLoading.value = false;
  moveTreeError.value = '';
  moveExpanded.value = new Set();
  moveSelected.value = null;
}

function openAction(key: BatchActionKey): void {
  if (key === 'batchEnv') {
    emit('batch-env');
    return;
  }
  currentAction.value = key;
  resetForms();
  if (key === 'executor') void loadExecutors();
  else if (key === 'timedTasks') void initTimedTasks();
  else if (key === 'move') void initMove();
}

function backToMenu(): void {
  currentAction.value = '';
}

watch(show, (visible) => {
  if (visible) {
    currentAction.value = '';
    resetForms();
    submitting.value = false;
  } else {
    submitSeq += 1;
    submitting.value = false;
  }
});

async function submitEdit(options: SubmitEditOptions): Promise<void> {
  if (submitting.value) return;
  const seq = ++submitSeq;
  submitting.value = true;
  try {
    const payload: {
      pipeline_ids: Array<number | string>;
      action: string;
      values?: unknown;
      timed_tasks?: unknown[];
    } = { pipeline_ids: [...props.selectedIds], action: options.action };
    if (options.values !== undefined) payload.values = options.values;
    if (options.timedTasks !== undefined) payload.timed_tasks = options.timedTasks;
    const result = await batchEditPipelines(payload, options.headers);
    if (seq !== submitSeq) return;
    if (typeof result.error === 'string' && result.error) {
      notify(options.errorText(result.error), 'error');
      return;
    }
    options.onSuccess(parseEditOutcome(result));
  } catch (error) {
    if (seq !== submitSeq) return;
    notify(options.catchText(errorMessage(error)), 'error');
  } finally {
    if (seq === submitSeq) submitting.value = false;
  }
}

function notifyOutcome(outcome: EditOutcome, failMessage: (firstError: string) => string): void {
  if (outcome.fail > 0) {
    const first = outcome.failed[0]?.error;
    notify(failMessage(typeof first === 'string' && first ? first : '未知错误'), 'warn');
  } else {
    notify(`成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`, 'success');
  }
}

async function submitTester(): Promise<void> {
  if (testerMode.value !== 'add' && testerMode.value !== 'remove') {
    notify('请选择操作类型', 'error');
    return;
  }
  const testers = testerText.value
    .split(/[\n,]+/)
    .map((name) => name.trim())
    .filter((name) => name !== '');
  if (testers.length === 0) {
    notify('请输入至少一个测试人员姓名', 'error');
    return;
  }
  const verb = testerMode.value === 'add' ? '添加' : '删除';
  await submitEdit({
    action: testerMode.value === 'add' ? 'add_tester' : 'remove_tester',
    values: testers,
    errorText: (error) => `批量${verb}测试人员失败: ${error}`,
    catchText: (message) => `批量${verb}测试人员失败: ${message}`,
    onSuccess: (outcome) => {
      notifyOutcome(outcome, () => `成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`);
      emit('done');
    },
  });
}

async function submitBranch(type: 'ecloud' | 'epoch'): Promise<void> {
  const value = branchValue.value.trim();
  if (!value) {
    notify('分支不能为空', 'error');
    return;
  }
  await submitEdit({
    action: type === 'ecloud' ? 'update_ecloud' : 'update_epoch',
    values: value,
    errorText: (error) => `批量修改${type === 'ecloud' ? 'ecloud' : 'epoch'}分支失败: ${error}`,
    catchText: (message) => `批量修改分支失败: ${message}`,
    onSuccess: (outcome) => {
      notify(`成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`, outcome.fail > 0 ? 'warn' : 'success');
      emit('done');
    },
  });
}

async function submitCatalog(): Promise<void> {
  const value = catalogValue.value.trim();
  if (!value) {
    notify('用例目录不能为空', 'error');
    return;
  }
  await submitEdit({
    action: 'update_catalog',
    values: value,
    errorText: (error) => `批量修改用例目录失败: ${error}`,
    catchText: (message) => `批量修改用例目录失败: ${message}`,
    onSuccess: (outcome) => {
      notify(`成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`, outcome.fail > 0 ? 'warn' : 'success');
      emit('done');
    },
  });
}

async function submitActive(): Promise<void> {
  const value = activeValue.value;
  if (value !== 'enable' && value !== 'disable') {
    notify('请选择启用或禁用', 'error');
    return;
  }
  const verb = value === 'enable' ? '启用' : '禁用';
  await submitEdit({
    action: 'update_active',
    values: value,
    errorText: (error) => `批量${verb}失败: ${error}`,
    catchText: (message) => `批量${verb}失败: ${message}`,
    onSuccess: (outcome) => {
      notify(`成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`, outcome.fail > 0 ? 'warn' : 'success');
      if (outcome.succ > 0) emit('done');
    },
  });
}

async function submitConcurrency(): Promise<void> {
  const value = concurrencyValue.value;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    notify('请输入有效的并发数（正整数）', 'error');
    return;
  }
  if (value > 50) {
    notify('并发数不能超过 50', 'error');
    return;
  }
  await submitEdit({
    action: 'update_concurrency',
    values: value,
    errorText: (error) => `批量修改并发数失败: ${error}`,
    catchText: (message) => `批量修改并发数失败: ${message}`,
    onSuccess: (outcome) => {
      notify(`成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`, outcome.fail > 0 ? 'warn' : 'success');
      if (outcome.succ > 0) emit('done');
    },
  });
}

async function submitOvertime(): Promise<void> {
  const value = overtimeValue.value;
  if (value !== 'enable' && value !== 'disable') {
    notify('请选择开启或关闭', 'error');
    return;
  }
  await submitEdit({
    action: 'update_overtime_auto_disable',
    values: value,
    errorText: (error) => `批量修改"超时自动禁用"失败: ${error}`,
    catchText: (message) => `批量修改"超时自动禁用"失败: ${message}`,
    onSuccess: (outcome) => {
      notify(`成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`, outcome.fail > 0 ? 'warn' : 'success');
      if (outcome.succ > 0) emit('done');
    },
  });
}

async function loadExecutors(): Promise<void> {
  const seq = ++executorSeq;
  const label = executorFilter.value.trim();
  executorOptions.value = [];
  executorValue.value = '';
  executorDetail.value = '';
  if (!label) return;
  const { crhToken, crhAuth } = readCrhTokens(document.cookie);
  if (!crhToken || !crhAuth) {
    executorDetail.value = '需要 CRH 令牌：请在设置页面配置 CRH 令牌和 IPD 令牌';
    return;
  }
  try {
    const result = await getPipelineExecutors(label, {
      'x-crh-token': crhToken,
      'x-crh-auth': crhAuth,
    });
    if (seq !== executorSeq) return;
    if (!result.success) {
      executorDetail.value = result.error || '查询失败';
      return;
    }
    const groups = Array.isArray(result.data) ? result.data.map(asRecord) : [];
    if (groups.length === 0) {
      executorDetail.value = `标签 "${label}" 下没有可用执行机`;
      return;
    }
    const options = groups
      .map((group) => {
        const name = String(group.label ?? '');
        const count = Array.isArray(group.node) ? group.node.length : 0;
        return { label: `${name} (${count} 节点)`, value: name };
      })
      .filter((option) => option.value !== '');
    executorOptions.value = options;
    if (options.some((option) => option.value === DEFAULT_EXECUTOR_LABEL)) {
      executorValue.value = DEFAULT_EXECUTOR_LABEL;
    }
    executorDetail.value = `共 ${groups.length} 个执行机标签`;
  } catch (error) {
    if (seq !== executorSeq) return;
    executorDetail.value = errorMessage(error);
  }
}

async function submitExecutor(): Promise<void> {
  const nodeLabel = executorValue.value.trim();
  if (!nodeLabel) {
    notify('请选择目标执行机', 'error');
    return;
  }
  const { crhToken, crhAuth } = readCrhTokens(document.cookie);
  if (!crhToken || !crhAuth) {
    notify('修改执行机标签需要 CRH 令牌和 IPD 令牌，请在设置页面配置', 'error');
    return;
  }
  await submitEdit({
    action: 'update_executor_label',
    values: { node_label: nodeLabel },
    headers: { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth },
    errorText: (error) => `批量修改执行机标签失败: ${error}`,
    catchText: (message) => `批量修改执行机标签失败: ${message}`,
    onSuccess: (outcome) => {
      if (outcome.fail > 0) {
        notifyOutcome(outcome, (firstError) => `成功 ${outcome.succ} 条，失败 ${outcome.fail} 条: ${firstError}`);
      } else {
        notify(`成功 ${outcome.succ} 条流水线`, 'success');
      }
      if (outcome.succ > 0) emit('done');
    },
  });
}

async function submitDeleteEnvTimed(): Promise<void> {
  const envIp = deleteEnvIp.value.trim();
  if (!envIp) {
    notify('请输入要删除的环境 IP', 'error');
    return;
  }
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(envIp)) {
    notify('环境 IP 格式不正确，应为 x.x.x.x', 'error');
    return;
  }
  const { crhToken, crhAuth } = readCrhTokens(document.cookie);
  if (!crhToken || !crhAuth) {
    notify('删除定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置', 'error');
    return;
  }
  if (
    !window.confirm(`确认删除选中 ${selectedCount.value} 条流水线中环境 ${envIp} 对应的定时任务？`)
  ) {
    return;
  }
  await submitEdit({
    action: 'delete_env_timed_tasks',
    values: { env: envIp },
    headers: { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth },
    errorText: (error) => `删除环境定时任务失败: ${error}`,
    catchText: (message) => `删除环境定时任务失败: ${message}`,
    onSuccess: (outcome) => {
      const lines = [`成功 ${outcome.succ} 条，失败 ${outcome.fail} 条`];
      for (const item of outcome.failed) {
        const name = typeof item.name === 'string' && item.name ? item.name : String(item.id ?? '');
        const error = typeof item.error === 'string' && item.error ? item.error : '未知错误';
        lines.push(`• ${name}: ${error}`);
      }
      notify(lines.join('\n'), outcome.fail > 0 ? 'error' : 'success');
      if (outcome.succ > 0) emit('done');
    },
  });
}

function extractCrhTimedTasks(response: Record<string, unknown>): unknown[] {
  const data = asRecord(response.data);
  if (Array.isArray(response.timed_tasks)) return response.timed_tasks;
  if (Array.isArray(data.timed_tasks)) return data.timed_tasks;
  return [];
}

async function initTimedTasks(): Promise<void> {
  const seq = ++timedTasksSeq;
  timedTasks.value = [deepCopyTask(defaultTimedTask())];
  if (props.selectedIds.length !== 1 || !props.rows.length) return;
  const row = props.rows.find(
    (item) => String(item.id ?? item.pipeline_id ?? '') === String(props.selectedIds[0]),
  );
  if (!row) return;
  const cached = Array.isArray(row.timed_tasks) ? row.timed_tasks : [];
  if (cached.length > 0) {
    timedTasks.value = groupTimedTasks(cached.map((task) => crhTimedTaskToLocal(task)));
  }
  const pipelineId = row.pipeline_id ?? row.id;
  const { crhToken, crhAuth } = readCrhTokens(document.cookie);
  if (pipelineId === undefined || pipelineId === '' || !crhToken || !crhAuth) return;
  try {
    const response = await getPipelineCrhTimedTasks(pipelineId, {
      'x-crh-token': crhToken,
      'x-crh-auth': crhAuth,
    });
    if (seq !== timedTasksSeq) return;
    const tasks = extractCrhTimedTasks(asRecord(response));
    if (tasks.length > 0) {
      timedTasks.value = groupTimedTasks(tasks.map((task) => crhTimedTaskToLocal(task)));
    }
  } catch (error) {
    if (seq !== timedTasksSeq) return;
    notify(`定时任务加载失败，当前显示本地缓存/默认任务：${errorMessage(error)}`, 'error');
  }
}

function addTimedTask(): void {
  timedTasks.value = [...timedTasks.value, deepCopyTask(defaultTimedTask())];
}

function copyTimedTask(index: number): void {
  const source = timedTasks.value[index];
  if (!source) return;
  timedTasks.value = [...timedTasks.value, deepCopyTask(source)];
}

function removeTimedTask(index: number): void {
  timedTasks.value = timedTasks.value.filter((_, i) => i !== index);
}

async function submitTimedTasks(): Promise<void> {
  const validation = validateBatchTimedTasks(timedTasks.value);
  if (validation) {
    notify(validation, 'error');
    return;
  }
  const payloads: CrhBatchTimedTask[] = buildBatchTimedTaskPayloads(timedTasks.value);
  const { crhToken, crhAuth } = readCrhTokens(document.cookie);
  if (!crhToken || !crhAuth) {
    notify('修改定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置', 'error');
    return;
  }
  await submitEdit({
    action: 'update_timed_tasks',
    timedTasks: payloads,
    headers: { 'x-crh-token': crhToken, 'x-crh-auth': crhAuth },
    errorText: (error) => `批量修改定时任务失败: ${error}`,
    catchText: (message) => `批量修改定时任务失败: ${message}`,
    onSuccess: (outcome) => {
      const tokenErrors = outcome.failed.filter(
        (item) => typeof item.error === 'string' && /token|令牌/i.test(item.error),
      );
      if (tokenErrors.length > 0) {
        const first = tokenErrors[0].error;
        notify(
          `部分流水线需要 CRH Token（${tokenErrors.length} 条）：${typeof first === 'string' ? first : '未知'}`,
          'warn',
        );
      } else if (outcome.fail > 0) {
        const first = outcome.failed[0]?.error;
        notify(
          `成功 ${outcome.succ} 条，失败 ${outcome.fail} 条: ${typeof first === 'string' && first ? first : '未知'}`,
          'warn',
        );
      } else {
        notify(`成功 ${outcome.succ} 条流水线`, 'success');
      }
      emit('done');
    },
  });
}

function parseMoveNode(value: unknown): MoveNode | null {
  const node = asRecord(value);
  const id = node.id === undefined || node.id === null ? '' : String(node.id);
  const name = typeof node.name === 'string' ? node.name : '';
  if (!id || !name) return null;
  const child = (Array.isArray(node.child) ? node.child : [])
    .map((grandchild) => parseMoveNode(grandchild))
    .filter((item): item is MoveNode => item !== null);
  return { id, name, leaf: node.leaf === true, child };
}

function flattenMoveTree(
  nodes: MoveNode[],
  expanded: Set<string>,
  parentPath = '',
  depth = 0,
  out: MoveTreeRow[] = [],
): MoveTreeRow[] {
  for (const node of nodes) {
    const path = parentPath ? `${parentPath}/${node.name}` : node.name;
    const hasChildren = node.child.length > 0;
    const isExpanded = expanded.has(node.id);
    out.push({ id: node.id, name: node.name, path, depth, leaf: node.leaf, hasChildren, expanded: isExpanded });
    if (hasChildren && isExpanded) flattenMoveTree(node.child, expanded, path, depth + 1, out);
  }
  return out;
}

async function initMove(): Promise<void> {
  moveTreeError.value = '';
  try {
    const result = await getCrhProductTree();
    if (result && result.code === 0 && Array.isArray(result.data)) {
      moveProductOptions.value = result.data
        .map((node) => {
          const record = asRecord(node);
          return {
            name: typeof record.name === 'string' ? record.name : '',
            versions: Array.isArray(record.versions) ? record.versions.map((version) => String(version)) : [],
          };
        })
        .filter((node) => node.name !== '');
    }
  } catch (error) {
    moveTreeError.value = `加载失败: ${errorMessage(error)}`;
  }
  const products = moveProductOptions.value;
  if (products.length === 0) return;
  const preferred = products.find((node) => node.name === 'HCI') ?? products[0];
  moveProduct.value = preferred.name;
  moveVersion.value = preferred.versions[0] ?? '';
  if (moveProduct.value && moveVersion.value) await loadMoveTree();
}

async function onMoveProductChange(value: string | null): Promise<void> {
  const product = value ?? '';
  moveProduct.value = product;
  const option = moveProductOptions.value.find((node) => node.name === product);
  moveVersion.value = option?.versions[0] ?? '';
  moveSelected.value = null;
  moveNodes.value = [];
  moveExpanded.value = new Set();
  if (moveProduct.value && moveVersion.value) await loadMoveTree();
}

async function onMoveVersionChange(value: string | null): Promise<void> {
  moveVersion.value = value ?? '';
  moveSelected.value = null;
  moveNodes.value = [];
  moveExpanded.value = new Set();
  if (moveProduct.value && moveVersion.value) await loadMoveTree();
}

async function loadMoveTree(): Promise<void> {
  const seq = ++moveTreeSeq;
  moveTreeController?.abort();
  const controller = new AbortController();
  moveTreeController = controller;
  moveTreeLoading.value = true;
  moveTreeError.value = '';
  try {
    const result = await getCrhPipelineTree(moveProduct.value, moveVersion.value, controller.signal);
    if (seq !== moveTreeSeq) return;
    if (typeof result.error === 'string' && result.error) {
      moveTreeError.value = `加载失败: ${result.error}`;
      moveNodes.value = [];
      return;
    }
    const raw = Array.isArray(result.data) ? result.data : [];
    moveNodes.value = raw
      .map((node) => parseMoveNode(node))
      .filter((node): node is MoveNode => node !== null);
  } catch (error) {
    if (seq !== moveTreeSeq) return;
    moveTreeError.value = `加载失败: ${errorMessage(error)}`;
    moveNodes.value = [];
  } finally {
    if (seq === moveTreeSeq) moveTreeLoading.value = false;
  }
}

onBeforeUnmount(() => {
  timedTasksSeq += 1;
  moveTreeSeq += 1;
  moveTreeController?.abort();
});

function toggleMoveNode(id: string): void {
  const next = new Set(moveExpanded.value);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  moveExpanded.value = next;
}

function selectMoveNode(row: MoveTreeRow): void {
  moveSelected.value = { id: row.id, path: row.path };
}

async function submitMove(): Promise<void> {
  const selected = moveSelected.value;
  if (!selected) {
    notify('请先选择目标路径', 'error');
    return;
  }
  if (!moveProduct.value || !moveVersion.value) {
    notify('请填写目标产品/版本', 'error');
    return;
  }
  if (submitting.value) return;
  submitting.value = true;
  try {
    const result = await batchMovePipelines([...props.selectedIds], {
      product: moveProduct.value,
      version: moveVersion.value,
      path: selected.path,
      node_id: selected.id,
    });
    if (typeof result.error === 'string' && result.error) {
      notify(`批量移动失败: ${result.error}`, 'error');
      return;
    }
    const record = asRecord(result);
    const succ = Array.isArray(record.success) ? record.success.length : 0;
    const failed = Array.isArray(result.failed) ? result.failed.map(asRecord) : [];
    const fail = failed.length;
    if (fail === 0) {
      notify(`成功移动 ${succ} 条`, 'success');
    } else {
      const detail = failed
        .map(
          (item) =>
            `#${String(item.id ?? '')}: ${typeof item.error === 'string' && item.error ? item.error : '未知错误'}`,
        )
        .join('\n');
      notify(`成功 ${succ} 条，失败 ${fail} 条\n${detail}`, 'error');
    }
    emit('done');
  } catch (error) {
    notify(`批量移动失败: ${errorMessage(error)}`, 'error');
  } finally {
    submitting.value = false;
  }
}

function submitCurrent(): void {
  const action = currentAction.value;
  if (action === 'tester') void submitTester();
  else if (action === 'ecloud' || action === 'epoch') void submitBranch(action);
  else if (action === 'catalog') void submitCatalog();
  else if (action === 'active') void submitActive();
  else if (action === 'concurrency') void submitConcurrency();
  else if (action === 'overtime') void submitOvertime();
  else if (action === 'executor') void submitExecutor();
  else if (action === 'deleteEnvTimed') void submitDeleteEnvTimed();
  else if (action === 'timedTasks') void submitTimedTasks();
  else if (action === 'move') void submitMove();
}
</script>

<template>
  <NModal v-model:show="show" preset="card" :mask-closable="false" class="batch-edit-modal-card">
    <div id="batch-edit-modal" class="batch-edit-modal-panel">
      <div id="batch-edit-modal-title" class="batch-edit-title">{{ title }}</div>
      <div id="batch-edit-modal-body" class="batch-edit-body">
        <div v-if="currentAction === ''" class="batch-edit-menu">
          <div class="batch-edit-summary">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div v-for="group in BATCH_ACTION_GROUPS" :key="group.key" class="batch-edit-group">
            <div class="batch-edit-group-title">{{ group.title }}</div>
            <div class="batch-edit-group-grid">
              <NButton
                v-for="item in group.items"
                :key="item.key"
                class="batch-edit-action"
                secondary
                :title="item.hint || item.label"
                @click="openAction(item.key)"
              >
                {{ item.label }}
              </NButton>
            </div>
          </div>
        </div>

        <div v-else-if="currentAction === 'tester'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-field-label">操作类型</div>
          <NRadioGroup v-model:value="testerMode" class="batch-edit-radio-group">
            <NRadio value="add">添加</NRadio>
            <NRadio value="remove">删除</NRadio>
          </NRadioGroup>
          <div class="batch-edit-field-label">测试人员姓名（每行一个，也可用逗号分隔）</div>
          <NInput v-model:value="testerText" type="textarea" :rows="4" placeholder="例如: 张三" />
        </div>

        <div v-else-if="currentAction === 'ecloud' || currentAction === 'epoch'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-field-label">
            请输入新的{{ currentAction === 'ecloud' ? 'ecloud分支' : 'epoch分支' }}
          </div>
          <NInput
            v-model:value="branchValue"
            :placeholder="currentAction === 'ecloud' ? '例如: develop/6.11.3' : '例如: main'"
          />
        </div>

        <div v-else-if="currentAction === 'catalog'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-field-label">请输入新的用例目录</div>
          <NInput v-model:value="catalogValue" placeholder="例如: e-cloud/am/cases/hci/scenario/..." />
        </div>

        <div v-else-if="currentAction === 'active'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-field-label">启用或禁用所选流水线</div>
          <NRadioGroup v-model:value="activeValue" class="batch-edit-radio-group">
            <NRadio value="enable">启用</NRadio>
            <NRadio value="disable">禁用</NRadio>
          </NRadioGroup>
        </div>

        <div v-else-if="currentAction === 'concurrency'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-field-label">并发数（1~50，默认 1）</div>
          <NInputNumber
            v-model:value="concurrencyValue"
            :min="1"
            :max="50"
            :precision="0"
            placeholder="输入并发数，如 5"
          />
          <div class="batch-edit-note">并发数控制流水线同时执行的用例数量，过大会增加资源压力。</div>
        </div>

        <div v-else-if="currentAction === 'overtime'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-field-label">是否开启「超时自动禁用」</div>
          <NRadioGroup v-model:value="overtimeValue" class="batch-edit-radio-group">
            <NRadio value="enable">开启</NRadio>
            <NRadio value="disable">关闭</NRadio>
          </NRadioGroup>
        </div>

        <div v-else-if="currentAction === 'executor'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-field-label">按标签筛选执行机</div>
          <div class="batch-edit-inline">
            <NInput v-model:value="executorFilter" placeholder="例如: 稳定性" />
            <NButton size="small" @click="loadExecutors">查询</NButton>
          </div>
          <div class="batch-edit-field-label">目标执行机</div>
          <NSelect
            v-model:value="executorValue"
            :options="executorOptions"
            placeholder="请选择执行机标签"
          />
          <div v-if="executorDetail" class="batch-edit-note">{{ executorDetail }}</div>
        </div>

        <div v-else-if="currentAction === 'deleteEnvTimed'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-note">
            按环境 IP 批量删除选中流水线中该环境对应的 CRH 定时任务，其他环境的任务保留。
          </div>
          <div class="batch-edit-field-label">要删除的环境 IP</div>
          <NInput v-model:value="deleteEnvIp" placeholder="例如：198.51.100.99" />
          <div class="batch-edit-note">需在设置页面配置 CRH 令牌和 IPD 令牌。</div>
        </div>

        <div v-else-if="currentAction === 'timedTasks'" class="batch-edit-form">
          <div class="batch-edit-tip">将覆盖选中 <strong>{{ selectedCount }}</strong> 条流水线的所有定时任务</div>
          <div class="batch-edit-timed-list">
            <SceneTimedTaskCard
              v-for="(task, index) in timedTasks"
              :key="task._group_id || `timed-${index}`"
              :task="task"
              :index="index"
              @copy="copyTimedTask(index)"
              @remove="removeTimedTask(index)"
            />
          </div>
          <NButton size="small" @click="addTimedTask">+ 添加定时任务</NButton>
        </div>

        <div v-else-if="currentAction === 'move'" class="batch-edit-form">
          <div class="batch-edit-tip">已选择 <strong>{{ selectedCount }}</strong> 条流水线</div>
          <div class="batch-edit-field-label">目标产品</div>
          <NSelect
            :value="moveProduct"
            :options="moveProductSelectOptions"
            placeholder="选择产品"
            @update:value="onMoveProductChange"
          />
          <div class="batch-edit-field-label">目标版本</div>
          <NSelect
            :value="moveVersion"
            :options="moveVersionSelectOptions"
            placeholder="选择版本"
            @update:value="onMoveVersionChange"
          />
          <div class="batch-edit-field-label">目标路径</div>
          <div class="batch-move-tree">
            <div v-if="moveTreeLoading" class="batch-edit-note">加载中...</div>
            <div v-else-if="moveTreeError" class="batch-move-error">{{ moveTreeError }}</div>
            <div v-else-if="moveRows.length === 0" class="batch-edit-note">该版本下无节点</div>
            <template v-else>
              <div
                v-for="row in moveRows"
                :key="row.id"
                class="batch-move-node"
                :class="{ 'batch-move-node-selected': moveSelected && moveSelected.id === row.id }"
                :style="{ paddingLeft: `${row.depth * 16 + 6}px` }"
                @click="selectMoveNode(row)"
              >
                <button
                  v-if="row.hasChildren"
                  type="button"
                  class="batch-move-toggle"
                  :aria-label="row.expanded ? '折叠' : '展开'"
                  @click.stop="toggleMoveNode(row.id)"
                >
                  {{ row.expanded ? '▼' : '▶' }}
                </button>
                <span v-else class="batch-move-toggle-placeholder">•</span>
                <span class="batch-move-node-name">{{ row.name }}</span>
                <span v-if="row.leaf" class="batch-move-leaf">(叶子)</span>
              </div>
            </template>
          </div>
          <div class="batch-edit-note">当前选中: {{ moveSelected ? moveSelected.path : '未选择' }}</div>
        </div>
      </div>
      <div id="batch-edit-modal-footer" class="batch-edit-footer">
        <template v-if="currentAction === ''">
          <NButton secondary @click="closeModal">关闭</NButton>
        </template>
        <template v-else>
          <NButton secondary @click="backToMenu">返回</NButton>
          <NButton type="primary" :loading="submitting" :disabled="submitting" @click="submitCurrent">
            {{ submitting ? '提交中...' : '提交' }}
          </NButton>
        </template>
      </div>
    </div>
  </NModal>
</template>

<style scoped>
.batch-edit-modal-panel {
  --bem-fs-12: 12px;
  --bem-fs-13: 13px;
  --bem-fs-14: 14px;
  --bem-fw-600: 600;
  --bem-radius-6: 6px;
  --bem-radius-8: 8px;
  --bem-gap-4: 4px;
  --bem-gap-6: 6px;
  --bem-gap-8: 8px;
  --bem-gap-12: 12px;
  display: flex;
  flex-direction: column;
  gap: var(--bem-gap-12);
  min-width: 520px;
  max-width: min(720px, calc(100vw - 32px));
}

.batch-edit-title {
  font-size: var(--bem-fs-14);
  font-weight: var(--bem-fw-600);
  color: var(--t);
}

.batch-edit-body {
  min-width: 0;
  max-height: 520px;
  overflow: auto;
}

.batch-edit-menu {
  display: flex;
  flex-direction: column;
  gap: var(--bem-gap-12);
}

.batch-edit-summary {
  font-size: var(--bem-fs-12);
  color: var(--t2);
}

.batch-edit-group-title {
  margin-bottom: var(--bem-gap-6);
  font-size: var(--bem-fs-12);
  color: var(--t2);
}

.batch-edit-group-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(200px, 1fr));
  gap: var(--bem-gap-8);
}

.batch-edit-action {
  justify-content: flex-start;
}

.batch-edit-form {
  display: flex;
  flex-direction: column;
  gap: var(--bem-gap-8);
}

.batch-edit-tip {
  font-size: var(--bem-fs-12);
  color: var(--t2);
}

.batch-edit-field-label {
  font-size: var(--bem-fs-13);
  color: var(--t2);
}

.batch-edit-note {
  font-size: var(--bem-fs-12);
  line-height: 1.5;
  color: var(--t2);
}

.batch-edit-inline {
  display: flex;
  align-items: center;
  gap: var(--bem-gap-8);
}

.batch-edit-timed-list {
  display: flex;
  flex-direction: column;
  gap: var(--bem-gap-8);
}

.batch-move-tree {
  display: flex;
  flex-direction: column;
  max-height: 300px;
  overflow: auto;
  padding: var(--bem-gap-4);
  border: 1px solid var(--bd);
  border-radius: var(--bem-radius-6);
}

.batch-move-node {
  display: flex;
  align-items: center;
  gap: var(--bem-gap-6);
  padding: 4px 6px;
  border-radius: var(--bem-radius-6);
  font-size: var(--bem-fs-13);
  color: var(--t);
  cursor: pointer;
}

.batch-move-node-selected {
  background: color-mix(in srgb, var(--c) 15%, transparent);
}

.batch-move-toggle {
  padding: 0 2px;
  border: none;
  background: transparent;
  font-size: var(--bem-fs-12);
  color: var(--t2);
  cursor: pointer;
}

.batch-move-toggle-placeholder {
  font-size: var(--bem-fs-12);
  color: var(--t2);
}

.batch-move-node-name {
  color: var(--t);
}

.batch-move-leaf {
  font-size: var(--bem-fs-12);
  color: var(--t2);
}

.batch-move-error {
  padding: var(--bem-gap-8);
  font-size: var(--bem-fs-12);
  color: var(--r);
}

.batch-edit-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--bem-gap-8);
}
</style>
