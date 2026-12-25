<script setup lang="ts">
/**
 * 监控进程配置页（原 Web_UI/pages/monitor-processes.js 的 Vue 迁移）。
 *
 * 行为与原实现保持一致：
 *  - 启用模式容量预检、进程清单不完整/无节点信息错误分支、未找到节点时可重新输入节点信息
 *  - 启用模式主机监控展示项（8 项，未操作时全选，提交时未改动传 null 由后端默认）
 *  - 模板推荐（NSelect 切换、复制模板弹窗、核心/可选进程展示、「使用模板」选择）
 *  - NDataTable 进程列表（选择列、推荐徽标、节点覆盖、路径/命令省略、列设置）
 *  - 启用/保存监控（启用模式先保存主机指标，自定义环境走 custom-env）
 *
 * 生命周期由 nav.js 派发的 monitor-processes-activate / monitor-processes-deactivate 驱动：
 * 页面容器常驻 DOM，进入页面按路由参数重新加载，离开页面中止在途请求并清空状态。
 */
import { computed, h, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import type { DataTableColumns } from 'naive-ui';
import {
  NAlert,
  NButton,
  NCheckbox,
  NDataTable,
  NEmpty,
  NInput,
  NModal,
  NPopover,
  NSelect,
  NSpin,
  useMessage,
} from 'naive-ui';
import { ArrowLeft, RefreshCw, SlidersHorizontal } from 'lucide-vue-next';
import {
  copyProcessTemplate,
  createCustomEnvEnv,
  enableMonitor,
  getMonitorCapacity,
  getMonitorMetrics,
  getMonitorProcessesConfig,
  getMonitorStatus,
  getProcessTemplates,
  saveMonitorMetrics,
  saveMonitorProcessesConfig,
} from '../../api/monitor';
import type {
  ApiQuery,
  MonitorProcessItem,
  ProcessConfigData,
  ProcessTemplateData,
  TemplateMap,
} from '../../api/monitor';
import {
  MP_DEFAULT_MONITOR_PORT,
  MP_HOST_METRICS_ALL,
  PROCESS_COLUMNS,
  PROCESS_COLUMNS_DEFAULT,
  readVisibleColumns,
  shortName,
  templateEntries,
  writeVisibleColumns,
} from './monitorModel';
import type { MonitorColumnDef } from './monitorModel';
import CustomEnvDialog from './CustomEnvDialog.vue';
import { clearPendingSshPassword, takePendingSshPassword } from './customEnvTransfer';

type ViewState = 'loading' | 'empty-ip' | 'no-nodes' | 'incomplete' | 'error' | 'ready';

interface CustomEnvNode {
  nodeIp?: string;
  ssh_user?: string;
  ssh_port?: number;
  ssh_password?: string;
}

interface CustomEnvData {
  cluster_ip?: string;
  product?: string;
  nodes?: CustomEnvNode[];
  monitor_port?: number;
  process_port?: number;
}

interface SelectedTemplate {
  product: string;
  version: string;
}

const PROCESS_COLUMN_KEYS = PROCESS_COLUMNS.map((col) => col.key);
const COLUMNS_STORAGE_KEY = 'mp-process-columns';
const PAGE_SIZE = 50;

const message = useMessage();

// ==================== 页面状态 ====================
const mpClusterIp = ref<string | null>(null);
const mpAllProcesses = shallowRef<MonitorProcessItem[]>([]);
const mpData = shallowRef<ProcessConfigData | null>(null);
const mpSelected = ref<Set<string>>(new Set<string>());
const isEnableMode = ref(false);
const isCustomEnv = ref(false);
const mpCustomNodes = shallowRef<CustomEnvNode[] | null>(null);
const enabledMetrics = ref<string[]>([]);
const templateList = shallowRef<TemplateMap>({});
const selectedTemplate = ref<SelectedTemplate | null>(null);

const viewState = ref<ViewState>('loading');
const errorMessage = ref('');
const saving = ref(false);
const copyModalOpen = ref(false);
const copyTargetName = ref('');
const copySubmitting = ref(false);
const tablePage = ref(1);

// 可见列（localStorage 键保持 mp-process-columns，格式 { visible, known } 由 model 处理）
const visibleColumnKeys = ref<string[]>(
  readVisibleColumns(COLUMNS_STORAGE_KEY, PROCESS_COLUMN_KEYS, PROCESS_COLUMNS_DEFAULT),
);

const customEnvDialog = ref<InstanceType<typeof CustomEnvDialog> | null>(null);

// 请求序号：activate/deactivate 后过期响应不写回状态
let requestSeq = 0;

// ==================== 计算属性 ====================
const subtitle = computed(() => {
  const data = mpData.value;
  if (!data) return '选择要监控的进程';
  return `${(data.product || '').toUpperCase()} · ${data.totalProcesses} 个进程 · ${data.totalNodes} 节点`;
});

const envIpText = computed(() => {
  const value = mpData.value?.clusterIp;
  return value == null ? '' : String(value);
});

const envProductText = computed(() => (mpData.value?.product || '').toString());

const envTotalNodes = computed(() => mpData.value?.totalNodes ?? 0);

const currentTemplate = computed<ProcessTemplateData | null>(() => {
  const value = mpData.value?.template;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as ProcessTemplateData;
  }
  return null;
});

const templateDescription = computed(() => currentTemplate.value?.description || '');

const essentialItems = computed(() => templateEntries(currentTemplate.value?.essential));

const optionalItems = computed(() => templateEntries(currentTemplate.value?.optional));

const templateOptions = computed(() => {
  const options: Array<{ label: string; value: string }> = [];
  for (const [product, versions] of Object.entries(templateList.value)) {
    for (const version of Object.keys(versions || {}).sort().reverse()) {
      options.push({ label: `${product.toUpperCase()} ${version}`, value: `${product}:${version}` });
    }
  }
  return options;
});

const selectedTemplateValue = computed<string | null>(() =>
  selectedTemplate.value
    ? `${selectedTemplate.value.product}:${selectedTemplate.value.version}`
    : null,
);

const pickableColumns = computed<MonitorColumnDef[]>(() => PROCESS_COLUMNS);

// 当前过滤后的数据（本页不做列过滤，保留为后续筛选与全选/取消全选的统一入口）
const filteredProcesses = computed<MonitorProcessItem[]>(() => mpAllProcesses.value);

const selectedTags = computed(() => {
  const processes = mpData.value?.processes || [];
  return Array.from(mpSelected.value).map((name) => {
    const found = processes.find((item) => item.name === name);
    const label = found?.shortName || shortName(name) || name;
    return { name, label };
  });
});

const processRowKey = (row: MonitorProcessItem): string => row.name;

const checkedRowKeys = computed<string[]>(() => {
  const selected = mpSelected.value;
  return mpAllProcesses.value
    .filter((row) => selected.has(row.name))
    .map((row) => row.name);
});

const tableScrollX = computed(() => {
  let width = 44;
  for (const col of PROCESS_COLUMNS) {
    if (visibleColumnKeys.value.includes(col.key)) width += col.width;
  }
  return width;
});

const tablePagination = computed(() => ({
  page: tablePage.value,
  pageSize: PAGE_SIZE,
  itemCount: filteredProcesses.value.length,
  'onUpdate:page': (page: number) => {
    tablePage.value = page;
  },
}));

const saveButtonText = computed(() => {
  if (saving.value) return '处理中...';
  return isEnableMode.value ? '启用监控' : '保存配置';
});

// ==================== 工具函数 ====================
function readCustomEnvData(): CustomEnvData | null {
  try {
    const raw = sessionStorage.getItem('customEnvData');
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return parsed as CustomEnvData;
  } catch {
    /* customEnvData 损坏时按无数据处理 */
    return null;
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function compareText(a: string | undefined | null, b: string | undefined | null): number {
  return String(a || '').localeCompare(String(b || ''));
}

function isMetricChecked(key: string): boolean {
  return enabledMetrics.value.length === 0 || enabledMetrics.value.includes(key);
}

// ==================== 生命周期与激活 ====================
function resetMpState(): void {
  mpAllProcesses.value = [];
  mpData.value = null;
  mpSelected.value = new Set<string>();
  enabledMetrics.value = [];
  templateList.value = {};
  selectedTemplate.value = null;
  tablePage.value = 1;
  errorMessage.value = '';
  copyModalOpen.value = false;
  copySubmitting.value = false;
  saving.value = false;
}

function activate(): void {
  const params = window.getPageParams?.('monitor-processes') ?? {};
  let clusterIp: string | null =
    typeof params.clusterIp === 'string' && params.clusterIp ? params.clusterIp : null;
  const rawEnable: unknown = params.isEnable;
  let enable = rawEnable === 'true' || rawEnable === '1' || rawEnable === true;
  const rawCustom: unknown = params.isCustomEnv;
  const custom = rawCustom === 'true' || rawCustom === '1';

  let customNodes: CustomEnvNode[] | null = null;
  if (custom) {
    const storedData = readCustomEnvData();
    if (storedData) {
      const nodes = Array.isArray(storedData.nodes) ? storedData.nodes : null;
      if (nodes) {
        const pendingPassword = takePendingSshPassword();
        customNodes = nodes.map((node) => ({
          ...node,
          ssh_password: node.ssh_password ?? pendingPassword,
        }));
      }
      // 页面参数与存储不一致时以存储的集群 IP 为准（与旧逻辑一致）
      if (clusterIp !== storedData.cluster_ip) {
        clusterIp = typeof storedData.cluster_ip === 'string' ? storedData.cluster_ip : null;
      }
    }
    // 自定义环境默认是启用模式（用于首次配置进程）
    enable = true;
  }

  requestSeq++;
  mpClusterIp.value = clusterIp;
  isEnableMode.value = enable;
  isCustomEnv.value = custom;
  mpCustomNodes.value = customNodes;
  resetMpState();

  if (!clusterIp) {
    viewState.value = 'empty-ip';
    return;
  }
  void loadMpData();
}

function deactivate(): void {
  requestSeq++;
  resetMpState();
  mpClusterIp.value = null;
  mpCustomNodes.value = null;
  isEnableMode.value = false;
  isCustomEnv.value = false;
  viewState.value = 'loading';
  clearPendingSshPassword();
}

// ==================== 数据加载 ====================
async function loadMpData(): Promise<void> {
  if (mpAllProcesses.value.length === 0) {
    const seq = ++requestSeq;
    const clusterIp = mpClusterIp.value;
    if (!clusterIp) {
      viewState.value = 'empty-ip';
      return;
    }

    if (isEnableMode.value) {
      // 启用模式：先检查容量
      try {
        const capRes = await getMonitorCapacity();
        if (seq !== requestSeq) return;
        const cap = capRes.data;
        if (capRes.code === 0 && cap && cap.remaining != null && Number(cap.remaining) <= 0) {
          errorMessage.value = `监控容量已满（${cap.used ?? 0}/${cap.max ?? 0}套），无法启用新环境`;
          viewState.value = 'error';
          return;
        }
      } catch {
        /* 容量预检失败不阻塞后续加载 */
      }
      if (seq !== requestSeq) return;
    }

    viewState.value = 'loading';
    try {
      // 构建 API 参数
      const apiParams: Record<string, string | number | boolean | null | undefined> = {
        page: 1,
        pageSize: 2000,
        search: '',
        groupBy: 'all',
      };
      // 自定义环境：传递节点信息给后端
      if (isCustomEnv.value && mpCustomNodes.value) {
        apiParams.custom_nodes = JSON.stringify(mpCustomNodes.value);
        apiParams.product = readCustomEnvData()?.product || 'hci';
      }
      const res = await getMonitorProcessesConfig(clusterIp, apiParams as ApiQuery);
      if (seq !== requestSeq) return;
      if (res.code !== 0 || !res.data) {
        // 未找到节点信息且非自定义模式：提示用户重新输入节点凭据（复用自定义环境流程）
        if (!isCustomEnv.value && res.msg && res.msg.indexOf('没有节点信息') >= 0) {
          viewState.value = 'no-nodes';
          return;
        }
        errorMessage.value = `加载失败: ${res.msg || '无数据'}`;
        viewState.value = 'error';
        return;
      }
      const data = res.data;
      if (
        typeof data.product !== 'string' ||
        (data.processes != null && !Array.isArray(data.processes))
      ) {
        viewState.value = 'incomplete';
        return;
      }
      mpData.value = data;
      mpAllProcesses.value = data.processes || [];

      // 启用模式：从 API 获取节点数做容量二次检查
      if (isEnableMode.value) {
        const nodeCount = data.totalNodes || 1;
        const capRes = await getMonitorCapacity().catch(() => null);
        if (seq !== requestSeq) return;
        if (
          capRes?.code === 0 &&
          capRes.data &&
          capRes.data.remaining != null &&
          Number(capRes.data.remaining) < nodeCount
        ) {
          errorMessage.value = `容量不足（剩余${capRes.data.remaining}套，需${nodeCount}套），请先清理环境`;
          viewState.value = 'error';
          return;
        }
        // 加载主机监控展示项配置（启用模式调用时环境尚未启用，后端返回 404，取默认值）
        try {
          const metricsRes = await getMonitorMetrics(clusterIp);
          if (seq !== requestSeq) return;
          if (metricsRes.code === 0 && metricsRes.data) {
            enabledMetrics.value = (metricsRes.data.enabled ?? []).map((m) => m.key);
          } else {
            enabledMetrics.value = MP_HOST_METRICS_ALL.map((m) => m.key);
          }
        } catch {
          if (seq !== requestSeq) return;
          enabledMetrics.value = MP_HOST_METRICS_ALL.map((m) => m.key);
        }
      }

      // 已启用编辑模式：预填已选进程
      mpSelected.value = new Set<string>(res.data.existingProcesses || []);

      // 加载模板列表
      try {
        const tmplRes = await getProcessTemplates();
        if (seq !== requestSeq) return;
        if (tmplRes.code === 0) {
          const templates = tmplRes.data || {};
          templateList.value = templates;
          // 默认选中当前产品的第一个模板
          const product = data.product;
          const productTemplates = templates[product] || {};
          const versions = Object.keys(productTemplates).sort().reverse();
          if (versions.length > 0) {
            selectedTemplate.value = { product, version: versions[0] };
          }
        }
      } catch {
        /* 模板列表加载失败不影响进程选择 */
      }
      if (seq !== requestSeq) return;
      viewState.value = 'ready';
    } catch (err) {
      if (seq !== requestSeq) return;
      errorMessage.value = `加载异常: ${errorText(err)}`;
      viewState.value = 'error';
      return;
    }
    return;
  }

  // 缓存已有，直接重新渲染
  viewState.value = 'ready';
}

// ==================== 表格列 ====================
function buildColumns(): DataTableColumns<MonitorProcessItem> {
  const totalNodes = mpData.value?.totalNodes;
  const selected = mpSelected.value;
  const columns: DataTableColumns<MonitorProcessItem> = [
    { type: 'selection', width: 44 },
  ];
  for (const col of PROCESS_COLUMNS) {
    if (!visibleColumnKeys.value.includes(col.key)) continue;
    const base = { key: col.key, title: col.label, width: col.width };
    if (col.key === 'name') {
      columns.push({
        ...base,
        sorter: (a, b) => compareText(a.name, b.name),
        render: (row) =>
          h('div', { class: 'mp-name-cell' }, [
            h('div', { class: 'mp-process-name' }, row.name),
            row.recommended ? h('span', { class: 'mp-rec-badge' }, '★ 模板') : null,
          ]),
      });
      continue;
    }
    if (col.key === 'shortName') {
      columns.push({
        ...base,
        sorter: (a, b) => compareText(a.shortName, b.shortName),
        render: (row) => h('span', { class: 'mp-short-name' }, row.shortName || '-'),
      });
      continue;
    }
    if (col.key === 'group') {
      columns.push({
        ...base,
        sorter: (a, b) => compareText(a.group, b.group),
        render: (row) => h('span', { class: 'mp-grp-name' }, row.group || '-'),
      });
      continue;
    }
    if (col.key === 'nodeCount') {
      columns.push({
        ...base,
        sorter: (a, b) => (a.nodeCount ?? 0) - (b.nodeCount ?? 0),
        render: (row) => {
          const ok = row.nodeCount === totalNodes;
          return h(
            'span',
            { class: ok ? 'mp-node-ok' : 'mp-node-partial' },
            `${ok ? '✓' : '△'} ${row.nodeCount ?? 0}/${totalNodes ?? '?'}`,
          );
        },
      });
      continue;
    }
    if (col.key === 'path') {
      columns.push({
        ...base,
        sorter: (a, b) => compareText(a.path, b.path),
        render: (row) =>
          h('span', { class: 'mp-path', title: row.path || '-' }, row.path || '-'),
      });
      continue;
    }
    if (col.key === 'cmdline') {
      columns.push({
        ...base,
        render: (row) => {
          const text = row.cmdline || '';
          const display = `${text.substring(0, 80)}${text.length > 80 ? '...' : ''}`;
          return h('span', { class: 'mp-cmdline', title: text }, display);
        },
      });
      continue;
    }
    if (col.key === 'actions') {
      columns.push({
        ...base,
        render: (row) => {
          const checked = selected.has(row.name);
          return h(
            NButton,
            {
              size: 'tiny',
              title: checked ? '取消' : '选中',
              onClick: (event: MouseEvent) => {
                event.stopPropagation();
                mpToggleProcess(row.name);
              },
            },
            { default: () => (checked ? '取消' : '选中') },
          );
        },
      });
    }
  }
  return columns;
}

const tableColumns = computed<DataTableColumns<MonitorProcessItem>>(() => buildColumns());

function toggleColumn(key: string, checked: boolean): void {
  const next = checked
    ? [...visibleColumnKeys.value, key]
    : visibleColumnKeys.value.filter((item) => item !== key);
  const ordered = PROCESS_COLUMN_KEYS.filter((item) => next.includes(item));
  visibleColumnKeys.value = ordered;
  writeVisibleColumns(COLUMNS_STORAGE_KEY, ordered, PROCESS_COLUMN_KEYS);
}

function onCheckedRowKeysChange(keys: Array<string | number>): void {
  mpSelected.value = new Set<string>(keys.map((key) => String(key)));
}

// ==================== 操作 ====================
function mpToggleProcess(name: string): void {
  const next = new Set(mpSelected.value);
  if (next.has(name)) next.delete(name);
  else next.add(name);
  mpSelected.value = next;
}

function mpSelectAll(): void {
  const next = new Set(mpSelected.value);
  filteredProcesses.value.forEach((row) => next.add(row.name));
  mpSelected.value = next;
}

function mpDeselectAll(): void {
  const next = new Set(mpSelected.value);
  filteredProcesses.value.forEach((row) => next.delete(row.name));
  mpSelected.value = next;
}

function mpSelectTemplateByName(value: string | null): void {
  if (!value) return;
  // value 格式: "product:name"
  const [product, name] = value.split(':');
  if (!product || !name) return;
  const template = templateList.value[product]?.[name];
  if (!template) return;
  selectedTemplate.value = { product, version: name };
  if (mpData.value) mpData.value = { ...mpData.value, template };
}

function mpCopyTemplate(): void {
  if (!selectedTemplate.value) {
    message.warning('请先选择一个模板');
    return;
  }
  copyTargetName.value = `${selectedTemplate.value.version}-copy`;
  copyModalOpen.value = true;
}

async function confirmCopyTemplate(): Promise<void> {
  if (copySubmitting.value) return;
  const current = selectedTemplate.value;
  if (!current) {
    copyModalOpen.value = false;
    return;
  }
  const targetName = copyTargetName.value;
  if (!targetName) return;
  if (!/^[a-zA-Z0-9._-]+$/.test(targetName)) {
    message.error('名称只允许字母、数字、点、减号、下划线');
    return;
  }
  const seq = requestSeq;
  copySubmitting.value = true;
  try {
    const res = await copyProcessTemplate(current.product, current.version, targetName);
    if (seq !== requestSeq) return;
    if (res.code === 0) {
      const productTemplates = templateList.value[current.product] || {};
      templateList.value = {
        ...templateList.value,
        [current.product]: { ...productTemplates, [targetName]: res.data || {} },
      };
      message.success(`模板复制成功：${targetName}`);
      copyModalOpen.value = false;
    } else {
      message.error(`复制失败: ${res.msg}`);
    }
  } catch (err) {
    if (seq === requestSeq) message.error(`复制异常: ${errorText(err)}`);
  } finally {
    if (seq === requestSeq) copySubmitting.value = false;
  }
}

function mpSelectTemplate(): void {
  const essential = essentialItems.value.map((item) => item.name);
  const optional = optionalItems.value.map((item) => item.name);
  const next = new Set(mpSelected.value);
  let essentialSelected = 0;
  let optionalSelected = 0;

  // 模板名称可能是短名称或完整路径，需要兼容两种格式
  function findAndSelect(name: string): boolean {
    const s = name.toLowerCase();
    const found = mpAllProcesses.value.find(
      (row) =>
        row.name.toLowerCase() === s ||
        (row.shortName && row.shortName.toLowerCase() === s) ||
        (row.path && row.path.toLowerCase() === s),
    );
    if (found) {
      next.add(found.name);
      return true;
    }
    return false;
  }

  // 只选中 essential，不选 optional
  essential.forEach((name) => {
    if (findAndSelect(name)) essentialSelected++;
  });

  // optional：只选 recommended
  optional.forEach((name) => {
    const s = name.toLowerCase();
    const found = mpAllProcesses.value.find(
      (row) =>
        row.recommended &&
        (row.name.toLowerCase() === s ||
          (row.shortName && row.shortName.toLowerCase() === s) ||
          (row.path && row.path.toLowerCase() === s)),
    );
    if (found) {
      next.add(found.name);
      optionalSelected++;
    }
  });

  mpSelected.value = next;
  message.success(`已按模板选择 ${essentialSelected} 个核心进程，${optionalSelected} 个推荐进程`);
}

// ==================== 主机监控展示项 ====================
function mpToggleMetric(key: string): void {
  let next = enabledMetrics.value;
  if (next.length === 0) {
    next = MP_HOST_METRICS_ALL.map((item) => item.key);
  }
  const idx = next.indexOf(key);
  if (idx >= 0) {
    next = next.filter((_, index) => index !== idx);
  } else {
    next = [...next, key];
  }
  enabledMetrics.value = next;
}

function mpGetEnabledMetrics(): string[] | null {
  // 没操作过（长度为 0）或全选（等于默认 8 项）都返回 null，由后端用默认
  if (enabledMetrics.value.length === 0 || enabledMetrics.value.length === MP_HOST_METRICS_ALL.length) {
    return null;
  }
  return [...enabledMetrics.value];
}

// ==================== 保存 ====================
// 各产品 node_exporter 默认端口（MP_DEFAULT_MONITOR_PORT 与后端 exporter_ports 一致）
async function mpResolveMonitorPort(seq: number): Promise<number | null> {
  const clusterIp = mpClusterIp.value;
  if (!clusterIp) return MP_DEFAULT_MONITOR_PORT.hci;
  if (!isEnableMode.value) {
    try {
      const statusRes = await getMonitorStatus(clusterIp);
      if (seq !== requestSeq) return null;
      if (statusRes.code === 0 && statusRes.data?.monitor_port) return statusRes.data.monitor_port;
    } catch {
      if (seq !== requestSeq) return null;
      /* 查询监控状态失败时回退产品默认端口 */
    }
  }
  if (isCustomEnv.value) {
    const port = readCustomEnvData()?.monitor_port;
    if (port) return port;
  }
  const product = (mpData.value?.product || '').toLowerCase();
  return MP_DEFAULT_MONITOR_PORT[product] || MP_DEFAULT_MONITOR_PORT.hci;
}

async function mpSave(): Promise<void> {
  if (saving.value) return;
  const clusterIp = mpClusterIp.value;
  if (!clusterIp) return;
  const processes = Array.from(mpSelected.value).join(',');
  const seq = requestSeq;
  saving.value = true;
  try {
    const monitorPort = await mpResolveMonitorPort(seq);
    if (seq !== requestSeq || monitorPort === null) return;
    if (isEnableMode.value) {
      // 启用模式：先保存主机监控展示项，再启用监控
      const metrics = mpGetEnabledMetrics();
      await saveMonitorMetrics(clusterIp, metrics);
      if (seq !== requestSeq) return;

      if (mpSelected.value.size === 0) {
        message.warning('请至少选择一个进程');
        return;
      }

      let res;
      if (isCustomEnv.value && mpCustomNodes.value) {
        const customEnvData = readCustomEnvData() || {};
        res = await createCustomEnvEnv({
          cluster_ip: clusterIp,
          product: customEnvData.product || 'hci',
          nodes: mpCustomNodes.value,
          monitor_port: monitorPort,
          monitor_processes: processes,
        });
      } else {
        res = await enableMonitor(clusterIp, monitorPort, processes);
      }
      if (seq !== requestSeq) return;

      if (res.code === 0 || res.code === 2) {
        const data = res.data ?? {};
        const installed = data.installed_nodes || 0;
        const total = data.total_nodes || mpData.value?.totalNodes;
        message.success(`监控启用成功（${String(installed)}/${String(total)}节点）`);
        // 自定义环境：返回到监控总览页
        if (isCustomEnv.value) {
          sessionStorage.removeItem('customEnvData');
          clearPendingSshPassword();
          mpCustomNodes.value = null;
          window.ConsoleRouter?.go('monitor', {});
        } else {
          window.ConsoleRouter?.go('environments', {});
        }
      } else {
        message.error(`启用失败: ${res.msg}`);
      }
    } else {
      // 编辑模式：只更新进程配置
      const res = await saveMonitorProcessesConfig(clusterIp, processes, monitorPort);
      if (seq !== requestSeq) return;
      if (res.code === 0 || res.code === 2) {
        const data = res.data ?? {};
        const successCount = data.success_count || 0;
        const nodeCount = data.node_count || 0;
        message.success(`配置保存成功（${String(successCount)}/${String(nodeCount)} 节点已更新）`);
      } else {
        message.error(`保存失败: ${res.msg}`);
      }
    }
  } catch (err) {
    if (seq !== requestSeq) return;
    message.error(`操作异常: ${errorText(err)}`);
  } finally {
    if (seq === requestSeq) saving.value = false;
  }
}

// 取消自定义环境配置，返回到监控列表
function mpCancelCustomEnv(): void {
  sessionStorage.removeItem('customEnvData');
  clearPendingSshPassword();
  mpCustomNodes.value = null;
  window.ConsoleRouter?.go('monitor', {});
}

function goBack(): void {
  window.ConsoleRouter?.go('monitor', {});
}

// ==================== 自定义环境对话框 ====================
// 等价旧 promptReEnterNodes(clusterIp)：打开对话框并锁定集群 IP
function promptReEnterNodes(): void {
  const clusterIp = mpClusterIp.value;
  if (!clusterIp) return;
  void customEnvDialog.value?.open({ clusterIp, lockClusterIp: true });
}

// 自定义环境添加成功：重新加载当前环境的进程清单
function onCustomEnvSaved(): void {
  resetMpState();
  if (!mpClusterIp.value) {
    viewState.value = 'empty-ip';
    return;
  }
  void loadMpData();
}

onMounted(() => {
  window.addEventListener('monitor-processes-activate', activate);
  window.addEventListener('monitor-processes-deactivate', deactivate);
  const pageEl = document.getElementById('page-monitor-processes');
  if (pageEl && !pageEl.closest('#page-cache')) activate();
});

onBeforeUnmount(() => {
  window.removeEventListener('monitor-processes-activate', activate);
  window.removeEventListener('monitor-processes-deactivate', deactivate);
  requestSeq++;
});
</script>

<template>
  <article class="monitor-processes-page">
    <div class="header">
      <div>
        <h1>配置监控进程</h1>
        <p id="mp-subtitle" class="sub">{{ subtitle }}</p>
      </div>
      <div class="mp-header-actions">
        <NButton size="small" @click="goBack">
          <template #icon><ArrowLeft :size="14" aria-hidden="true" /></template>
          返回监控列表
        </NButton>
      </div>
    </div>

    <div id="mp-body">
      <div v-if="viewState === 'empty-ip'" class="mp-empty">
        <NEmpty description="缺少环境IP参数" />
      </div>

      <div v-else-if="viewState === 'loading'" class="mp-loading" role="status">
        <NSpin size="small" />
        <span>扫描节点进程，请稍候...</span>
      </div>

      <div v-else-if="viewState === 'no-nodes'" class="mp-empty mp-no-nodes">
        <div class="mp-no-nodes-icon">⚠️</div>
        <div class="mp-no-nodes-title">未找到环境节点信息</div>
        <div class="mp-no-nodes-desc">
          环境 {{ mpClusterIp }} 在 hardware_db 中无节点记录，请重新输入节点 IP 和 SSH 凭据以扫描进程
        </div>
        <NButton type="primary" @click="promptReEnterNodes">重新输入节点信息</NButton>
      </div>

      <div v-else-if="viewState === 'incomplete'" class="mp-incomplete-row" role="status">
        <span class="mp-incomplete-text">环境的进程清单不完整。</span>
        <NButton size="small" @click="loadMpData">
          <template #icon><RefreshCw :size="12" aria-hidden="true" /></template>
          重试
        </NButton>
      </div>

      <NAlert
        v-else-if="viewState === 'error'"
        class="mp-error-alert"
        type="error"
        :bordered="false"
        :show-icon="true"
      >
        {{ errorMessage }}
      </NAlert>

      <div v-else class="mp-layout">
        <div v-if="isEnableMode" class="mp-enable-banner">
          <span class="mp-enable-icon">📦</span>
          <div>
            <div class="mp-enable-title">{{ envTotalNodes }} 个节点</div>
            <div class="mp-enable-desc">平台将自动 SSH 安装 node_exporter + process_exporter</div>
          </div>
        </div>

        <div class="mp-body-row">
          <div class="mp-toolbar">
            <div v-if="isEnableMode" class="mp-metrics-box">
              <div class="mp-info-title">主机监控展示项</div>
              <div class="mp-metrics-desc">选择在监控详情页展示哪些主机指标</div>
              <div id="mp-metrics-list" class="mp-metrics-list">
                <NCheckbox
                  v-for="metric in MP_HOST_METRICS_ALL"
                  :key="metric.key"
                  :checked="isMetricChecked(metric.key)"
                  @update:checked="() => mpToggleMetric(metric.key)"
                >
                  <span class="mp-metric-label">{{ metric.label }}</span>
                  <span v-if="metric.unit" class="mp-metric-unit"> ({{ metric.unit }})</span>
                </NCheckbox>
              </div>
            </div>

            <div class="mp-info-box">
              <div class="mp-info-title">环境信息</div>
              <div class="mp-info-row">IP: <strong>{{ envIpText }}</strong></div>
              <div class="mp-info-row">产品: <strong>{{ envProductText }}</strong></div>
              <div class="mp-info-row">节点: <strong>{{ envTotalNodes }} 台</strong></div>
            </div>

            <div class="mp-template-box">
              <div class="mp-info-title mp-template-title">
                <span>模板推荐</span>
                <div class="mp-template-controls">
                  <NSelect
                    id="mp-template-select"
                    size="small"
                    :value="selectedTemplateValue"
                    :options="templateOptions"
                    @update:value="(value: string | null) => mpSelectTemplateByName(value)"
                  />
                  <NButton size="tiny" @click="mpCopyTemplate">复制</NButton>
                </div>
              </div>
              <div class="mp-info-desc">{{ templateDescription }}</div>
              <div class="mp-template-ess">
                <div class="mp-tmpl-label">核心进程（建议全选）</div>
                <div class="mp-tmpl-list">
                  <span
                    v-for="item in essentialItems"
                    :key="item.name"
                    class="mp-tmpl-item"
                    :title="item.note || item.name"
                  >{{ item.name }}</span>
                </div>
              </div>
              <div class="mp-template-opt">
                <div class="mp-tmpl-label">可选进程</div>
                <div class="mp-tmpl-list">
                  <span
                    v-for="item in optionalItems"
                    :key="item.name"
                    class="mp-tmpl-item opt"
                    :title="item.note || item.name"
                  >{{ item.name }}</span>
                  <span v-if="optionalItems.length === 0" class="mp-tmpl-item">-</span>
                </div>
              </div>
            </div>

            <div class="mp-actions">
              <NButton size="small" @click="mpSelectAll">☑ 全选</NButton>
              <NButton size="small" @click="mpDeselectAll">☐ 取消全选</NButton>
              <NButton size="small" @click="mpSelectTemplate">★ 使用模板</NButton>
            </div>

            <div class="mp-current-box">
              <div class="mp-info-title">
                已选进程 <span id="mp-selected-count" class="mp-selected-count">{{ mpSelected.size }}</span>
              </div>
              <div id="mp-selected-list" class="mp-selected-list">
                <span v-if="selectedTags.length === 0" class="mp-selected-empty">未选择进程</span>
                <button
                  v-for="tag in selectedTags"
                  :key="tag.name"
                  type="button"
                  class="mp-sel-tag"
                  :title="tag.name"
                  @click="mpToggleProcess(tag.name)"
                >{{ tag.label }} ×</button>
              </div>
            </div>

            <NButton
              type="primary"
              block
              class="mp-save-btn"
              :loading="saving"
              :disabled="saving"
              @click="mpSave"
            >{{ saveButtonText }}</NButton>
            <NButton v-if="isCustomEnv" block @click="mpCancelCustomEnv">取消</NButton>
          </div>

          <div class="mp-content">
            <div class="mp-table-toolbar">
              <NPopover trigger="click" placement="bottom-end">
                <template #trigger>
                  <NButton size="small" secondary>
                    <template #icon><SlidersHorizontal :size="14" aria-hidden="true" /></template>
                    列设置
                  </NButton>
                </template>
                <div class="mp-col-picker">
                  <NCheckbox
                    v-for="col in pickableColumns"
                    :key="col.key"
                    :checked="visibleColumnKeys.includes(col.key)"
                    @update:checked="(checked: boolean) => toggleColumn(col.key, checked)"
                  >{{ col.label }}</NCheckbox>
                </div>
              </NPopover>
            </div>
            <div id="mp-table-container" class="mp-table-container">
              <NDataTable
                :columns="tableColumns"
                :data="filteredProcesses"
                :row-key="processRowKey"
                :checked-row-keys="checkedRowKeys"
                :pagination="tablePagination"
                :scroll-x="tableScrollX"
                size="small"
                :bordered="false"
                :single-line="false"
                @update:checked-row-keys="onCheckedRowKeysChange"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <CustomEnvDialog ref="customEnvDialog" @saved="onCustomEnvSaved" />

    <NModal v-model:show="copyModalOpen" preset="card" title="复制模板" style="width: 420px; max-width: 90vw">
      <div class="mp-copy-modal">
        <div class="mp-copy-label">请输入新模板名称（如 HCI6.11.3）：</div>
        <NInput
          v-model:value="copyTargetName"
          placeholder="请输入新模板名称"
          :disabled="copySubmitting"
          @keyup.enter="confirmCopyTemplate"
        />
        <div class="mp-copy-actions">
          <NButton size="small" :disabled="copySubmitting" @click="copyModalOpen = false">取消</NButton>
          <NButton size="small" type="primary" :loading="copySubmitting" @click="confirmCopyTemplate">确定</NButton>
        </div>
      </div>
    </NModal>
  </article>
</template>

<style scoped>
.monitor-processes-page {
  --mp-fs-10: 10px;
  --mp-fs-11: 11px;
  --mp-fs-12: 12px;
  --mp-fs-13: 13px;
  --mp-fs-18: 18px;
  --mp-fs-32: 32px;
  --mp-fw-600: 600;
  --mp-radius-8: 8px;
  --mp-radius-10: 10px;
  --mp-radius-20: 20px;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.monitor-processes-page > .header {
  flex: none;
  align-items: center;
  gap: 10px 18px;
  margin: 0 0 24px;
  padding: 0;
  border-bottom: 0;
}

.mp-header-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
  align-items: center;
}

.monitor-processes-page #mp-body {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.mp-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 40px 20px;
  text-align: center;
}

.mp-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px 20px;
  color: var(--t2);
}

.mp-no-nodes-icon {
  color: var(--y);
  font-size: var(--mp-fs-32);
  margin-bottom: 12px;
}

.mp-no-nodes-title {
  color: var(--c);
  font-weight: var(--mp-fw-600);
  margin-bottom: 8px;
}

.mp-no-nodes-desc {
  color: var(--t2);
  font-size: var(--mp-fs-13);
  margin-bottom: 20px;
}

.mp-incomplete-row {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px 20px;
  color: var(--t2);
}

.mp-error-alert {
  margin: 0;
}

.mp-layout {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.mp-enable-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px;
  background: var(--surface-2);
  border: 1px solid var(--input-border);
  border-radius: var(--mp-radius-8);
}

.mp-enable-icon {
  color: var(--y);
  font-size: var(--mp-fs-18);
}

.mp-enable-title {
  color: var(--c);
  font-weight: var(--mp-fw-600);
}

.mp-enable-desc {
  color: var(--t2);
  font-size: var(--mp-fs-12);
}

.mp-body-row {
  display: flex;
  gap: 16px;
  align-items: flex-start;
  min-width: 0;
}

.mp-toolbar {
  width: 300px;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.mp-info-box,
.mp-template-box,
.mp-current-box,
.mp-metrics-box {
  background: var(--surface-solid);
  border: 1px solid var(--bd);
  border-radius: var(--mp-radius-10);
  padding: 12px;
}

.mp-info-title {
  font-size: var(--mp-fs-11);
  color: var(--t2);
  text-transform: uppercase;
  margin-bottom: 8px;
  font-weight: var(--mp-fw-600);
}

.mp-info-row {
  font-size: var(--mp-fs-12);
  color: var(--t2);
  margin-bottom: 4px;
}

.mp-info-row strong {
  color: var(--t);
}

.mp-info-desc {
  font-size: var(--mp-fs-11);
  color: var(--t2);
  margin-bottom: 10px;
  line-height: 1.5;
}

.mp-metrics-desc {
  font-size: var(--mp-fs-11);
  color: var(--t2);
  margin-bottom: 10px;
}

.mp-metrics-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.mp-metric-label {
  color: var(--t);
  font-size: var(--mp-fs-12);
}

.mp-metric-unit {
  color: var(--t2);
  font-size: var(--mp-fs-11);
}

.mp-template-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}

.mp-template-controls {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1;
  min-width: 0;
  justify-content: flex-end;
}

.mp-template-controls :deep(.n-base-selection) {
  min-width: 120px;
}

.mp-template-ess {
  margin-bottom: 8px;
}

.mp-tmpl-label {
  font-size: var(--mp-fs-10);
  color: var(--c);
  margin-bottom: 6px;
}

.mp-tmpl-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.mp-tmpl-item {
  font-size: var(--mp-fs-11);
  padding: 2px 8px;
  border-radius: var(--mp-radius-20);
  background: color-mix(in srgb, var(--c) 10%, transparent);
  color: var(--c);
}

.mp-tmpl-item.opt {
  background: color-mix(in srgb, var(--p) 10%, transparent);
  color: var(--p);
}

.mp-actions {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.mp-selected-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 120px;
  overflow-y: auto;
}

.mp-selected-empty {
  color: var(--t2);
  font-size: var(--mp-fs-12);
}

.mp-selected-count {
  color: var(--c);
}

.mp-sel-tag {
  font-family: inherit;
  font-size: var(--mp-fs-11);
  padding: 2px 8px;
  border-radius: var(--mp-radius-20);
  border: 0;
  background: color-mix(in srgb, var(--g) 15%, transparent);
  color: var(--g);
  cursor: pointer;
}

.mp-sel-tag:hover {
  background: color-mix(in srgb, var(--r) 15%, transparent);
  color: var(--r);
}

.mp-save-btn {
  margin-top: 4px;
}

.mp-content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mp-table-toolbar {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.mp-table-container {
  min-width: 0;
}

.mp-col-picker {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 160px;
}

.mp-name-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.mp-process-name {
  font-family: monospace;
  font-size: var(--mp-fs-12);
  color: var(--t);
}

.mp-rec-badge {
  font-size: var(--mp-fs-10);
  padding: 1px 6px;
  border-radius: var(--mp-radius-8);
  background: color-mix(in srgb, var(--y) 15%, transparent);
  color: var(--y);
  align-self: flex-start;
}

.mp-short-name {
  font-size: var(--mp-fs-11);
  color: var(--t2);
}

.mp-grp-name {
  color: var(--c);
  font-size: var(--mp-fs-11);
  font-family: monospace;
}

.mp-node-ok {
  color: var(--g);
  font-size: var(--mp-fs-11);
}

.mp-node-partial {
  color: var(--y);
  font-size: var(--mp-fs-11);
}

.mp-path {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: monospace;
  font-size: var(--mp-fs-11);
  color: var(--t2);
}

.mp-cmdline {
  display: inline-block;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: monospace;
  font-size: var(--mp-fs-11);
  color: var(--t2);
}

.mp-copy-modal {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.mp-copy-label {
  font-size: var(--mp-fs-12);
  color: var(--t2);
}

.mp-copy-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
