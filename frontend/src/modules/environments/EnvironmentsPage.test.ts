import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { defineComponent } from 'vue';
import EnvironmentsPage from './EnvironmentsPage.vue';
import { NDataTable } from 'naive-ui';

const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const dialogMocks = vi.hoisted(() => ({
  warning: vi.fn(),
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock('naive-ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('naive-ui')>();
  return {
    ...actual,
    useMessage: () => messageMocks,
    useDialog: () => dialogMocks,
  };
});

vi.mock('../../api/environments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/environments')>();
  return {
    ...actual,
    fetchEnvList: vi.fn(),
    fetchMonitorCapacity: vi.fn(),
    fetchRunningUpgradeRecords: vi.fn(),
    fetchLocalMatched: vi.fn(),
    fetchGcStatus: vi.fn(),
    syncEnvironmentInfo: vi.fn(),
    batchRemoveEnvironments: vi.fn(),
    deleteEnvironment: vi.fn(),
    disableMonitoring: vi.fn(),
    probeAcgEnvironment: vi.fn(),
    unlockResourcePool: vi.fn(),
    deleteResourcePool: vi.fn(),
  };
});

vi.mock('./StorageTab.vue', () => ({
  default: defineComponent({ name: 'StorageTabStub', template: '<div class="stub-storage" />' }),
}));
vi.mock('./HardwareTab.vue', () => ({
  default: defineComponent({ name: 'HardwareTabStub', template: '<div class="stub-hardware" />' }),
}));
vi.mock('./RoomTab.vue', () => ({
  default: defineComponent({ name: 'RoomTabStub', template: '<div class="stub-room" />' }),
}));
vi.mock('./EnvDrawer.vue', () => ({
  default: defineComponent({
    name: 'EnvDrawerStub',
    props: ['open', 'env', 'acgProduct'],
    emits: ['close', 'edit', 'probe', 'upgrade'],
    template: '<div class="stub-drawer" :data-open="String(open)" />',
  }),
}));
vi.mock('./AcgOnboardModal.vue', () => ({
  default: defineComponent({
    name: 'AcgOnboardModalStub',
    props: ['open', 'mode', 'env'],
    emits: ['close', 'saved'],
    template: '<div class="stub-acg" :data-open="String(open)" />',
  }),
}));
vi.mock('./ResourceDetailModal.vue', () => ({
  default: defineComponent({ name: 'DetailStub', props: ['open', 'resource'], template: '<div />' }),
}));
vi.mock('./UpdateResourcePoolModal.vue', () => ({
  default: defineComponent({ name: 'UpdateStub', props: ['open', 'clusterIp'], emits: ['close', 'updated'], template: '<div />' }),
}));
vi.mock('./RegisterResourcePoolModal.vue', () => ({
  default: defineComponent({ name: 'RegisterStub', props: ['open', 'ip', 'product'], emits: ['close', 'registered'], template: '<div />' }),
}));
vi.mock('./ResourceRelationsModal.vue', () => ({
  default: defineComponent({ name: 'RelationsStub', props: ['open', 'resourceId'], template: '<div />' }),
}));
vi.mock('./UpgradeModal.vue', () => ({
  default: defineComponent({
    name: 'UpgradeModalStub',
    props: ['open', 'clusterIp'],
    emits: ['close'],
    setup(_props, { expose }) {
      expose({ restore: vi.fn() });
      return {};
    },
    template: '<div class="stub-upgrade" :data-open="String(open)" :data-ip="clusterIp" />',
  }),
}));
vi.mock('./GcModal.vue', () => ({
  default: defineComponent({
    name: 'GcModalStub',
    props: ['open', 'clusterIp', 'initialProgress'],
    emits: ['close'],
    template: '<div class="stub-gc" :data-open="String(open)" :data-ip="clusterIp" />',
  }),
}));
vi.mock('./LogServerModal.vue', () => ({
  default: defineComponent({
    name: 'LogServerModalStub',
    props: ['open', 'clusterIp', 'logServerIp'],
    emits: ['close', 'saved'],
    template: '<div class="stub-log" :data-open="String(open)" />',
  }),
}));

import {
  batchRemoveEnvironments,
  deleteEnvironment,
  deleteResourcePool,
  disableMonitoring,
  fetchEnvList,
  fetchLocalMatched,
  fetchMonitorCapacity,
  fetchRunningUpgradeRecords,
  fetchGcStatus,
  probeAcgEnvironment,
  syncEnvironmentInfo,
  unlockResourcePool,
} from '../../api/environments';
import { envOpsStart, envOpsTasks } from './envOps';
import { stopAllGcPolling } from './gcTasks';
import type { EnvRecord, ResourcePoolRecord } from '../../api/environments';

const fetchEnvListMock = vi.mocked(fetchEnvList);
const fetchCapacityMock = vi.mocked(fetchMonitorCapacity);
const fetchRunningMock = vi.mocked(fetchRunningUpgradeRecords);
const fetchLocalMatchedMock = vi.mocked(fetchLocalMatched);
const fetchGcStatusMock = vi.mocked(fetchGcStatus);
const syncInfoMock = vi.mocked(syncEnvironmentInfo);
const batchRemoveMock = vi.mocked(batchRemoveEnvironments);
const deleteEnvMock = vi.mocked(deleteEnvironment);
const probeAcgMock = vi.mocked(probeAcgEnvironment);

function makeEnv(overrides: Partial<EnvRecord> = {}): EnvRecord {
  return {
    cluster_ip: '192.0.2.31',
    env_key: 'cluster-192.0.2.31',
    env_type: 'CLUSTER',
    env_name: '环境甲',
    product: 'hci',
    version: '7.0.1',
    arch: 'x86_64',
    status: '空闲',
    group_info: '稳定性',
    user_info: '测试人甲',
    purpose: '回归测试',
    monitor_enabled: 0,
    monitor_node_count: 0,
    ...overrides,
  };
}

const ENVS: EnvRecord[] = [
  makeEnv(),
  makeEnv({
    cluster_ip: '192.0.2.32',
    env_key: 'cluster-192.0.2.32',
    env_name: '环境乙',
    version: '7.0.2',
    arch: 'arm64',
    status: '使用中',
    user_info: '测试人乙',
    group_info: '性能',
    monitor_node_count: 2,
  }),
];

const POOL_ROWS: ResourcePoolRecord[] = [
  {
    cluster_ip: '192.0.2.50',
    is_registered: true,
    remote_id: 'rp-1234567890',
    local_version: '7.0.1',
    local_user: '张三',
    product: 'hci',
    remote_version: '7.0.1',
    remote_status: 'using',
  },
];

const DEFAULT_PAGE_PARAMS = {};

let wrappers: VueWrapper[] = [];
let consoleRouterGo: ReturnType<typeof vi.fn>;
let platformMonitorOpen: ReturnType<typeof vi.fn>;
let platformUpgradeOpen: ReturnType<typeof vi.fn>;

interface DialogContentOptions {
  title?: string;
  content?: unknown;
  positiveText?: string;
  positiveButtonProps?: { type?: string };
  onPositiveClick?: () => void;
}

function textOf(node: unknown): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && 'children' in (node as Record<string, unknown>)) {
    return textOf((node as { children?: unknown }).children);
  }
  return '';
}

function dialogContentText(options: DialogContentOptions): string {
  return typeof options.content === 'function'
    ? textOf((options.content as () => unknown)())
    : textOf(options.content);
}

function lastDialogOptions(): DialogContentOptions {
  const calls = dialogMocks.warning.mock.calls;
  const call = calls[calls.length - 1];
  return (call ? call[0] : {}) as DialogContentOptions;
}

function clearWindowKey(key: string): void {
  delete (window as unknown as Record<string, unknown>)[key];
}

function mountPage(position: 'body' | 'cache' = 'body'): VueWrapper {
  document.body.innerHTML =
    position === 'cache'
      ? '<div id="page-cache"><div id="page-environments" class="page-container"></div></div><div id="mount-root"></div>'
      : '<div id="page-environments" class="page-container"></div><div id="mount-root"></div>';
  const wrapper = mount(EnvironmentsPage, {
    attachTo: document.getElementById('mount-root') as HTMLElement,
  });
  wrappers.push(wrapper);
  return wrapper;
}

function drawer(wrapper: VueWrapper) {
  return wrapper.findComponent({ name: 'EnvDrawerStub' });
}

function upgradeModal(wrapper: VueWrapper) {
  return wrapper.findComponent({ name: 'UpgradeModalStub' });
}

function rowTexts(wrapper: VueWrapper): string[] {
  return wrapper.findAll('#env-data-view-container tbody tr.env-row').map((row) => row.text());
}

async function selectRowCheckbox(wrapper: VueWrapper, index: number): Promise<void> {
  const boxes = wrapper.findAll('#env-data-view-container tbody .n-checkbox');
  const box = boxes[index];
  if (!box) throw new Error(`checkbox ${index} not found`);
  await box.trigger('click');
}

async function openMoreMenu(wrapper: VueWrapper, rowIndex = 0): Promise<void> {
  const buttons = wrapper.findAll('#env-data-view-container .env-more-button');
  const button = buttons[rowIndex];
  if (!button) throw new Error(`more button ${rowIndex} not found`);
  await button.trigger('click');
  await flushPromises();
}

async function clickMenuEntry(label: string): Promise<void> {
  const items = [...document.querySelectorAll<HTMLElement>('.env-action-item')];
  const item = items.find((el) => (el.textContent || '').trim() === label);
  if (!item) throw new Error(`menu entry not found: ${label} (${items.map((el) => el.textContent).join('|')})`);
  item.click();
  await flushPromises();
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify({ success: true, data: [] })))));
  fetchEnvListMock.mockReset().mockResolvedValue(ENVS);
  fetchCapacityMock.mockReset().mockResolvedValue({ code: 0, data: { used: 3, max: 10, remaining: 7, percent: 30 } });
  fetchRunningMock.mockReset().mockResolvedValue([]);
  fetchGcStatusMock.mockReset().mockResolvedValue({ code: 0, data: { done: false, items: [] } });
  fetchLocalMatchedMock.mockReset().mockImplementation((product) =>
    Promise.resolve(product === 'hci' ? POOL_ROWS : []),
  );
  syncInfoMock.mockReset().mockResolvedValue({
    success: true,
    total: 2,
    synced: 1,
    updated: 0,
    missing: ['single-11'],
    failed: 0,
  });
  batchRemoveMock.mockReset().mockResolvedValue({ removed: 2, failed: 0 });
  deleteEnvMock.mockReset().mockResolvedValue({ success: true });
  probeAcgMock.mockReset().mockResolvedValue({ online: true, arch: 'x86_64', node_count: 3 });
  for (const fn of Object.values(messageMocks)) fn.mockReset();
  for (const fn of Object.values(dialogMocks)) fn.mockReset();
  dialogMocks.warning.mockImplementation((options: DialogContentOptions) => {
    options.onPositiveClick?.();
  });
  consoleRouterGo = vi.fn();
  platformMonitorOpen = vi.fn();
  platformUpgradeOpen = vi.fn();
  window.ConsoleRouter = { go: consoleRouterGo, replaceTab: vi.fn() } as unknown as Window['ConsoleRouter'];
  window.PlatformProduct = {
    current: () => 'hci',
    select: vi.fn(),
    catalog: vi.fn(),
    authenticate: vi.fn(),
  } as unknown as Window['PlatformProduct'];
  window.PlatformMonitor = { open: platformMonitorOpen } as unknown as Window['PlatformMonitor'];
  window.PlatformUpgrade = { open: platformUpgradeOpen } as unknown as Window['PlatformUpgrade'];
  window.getPageParams = vi.fn(() => DEFAULT_PAGE_PARAMS) as unknown as Window['getPageParams'];
  window.openImportModal = vi.fn();
  window.openCollectModal = vi.fn();
  window.detailAllData = {};
  try {
    localStorage.clear();
  } catch {
    /* jsdom 存储可能不可用 */
  }
});

afterEach(() => {
  stopAllGcPolling(true);
  for (const wrapper of wrappers) wrapper.unmount();
  wrappers = [];
  envOpsTasks.value = [];
  document.body.innerHTML = '';
  vi.restoreAllMocks();
  vi.useRealTimers();
  for (const key of [
    'ConsoleRouter',
    'PlatformProduct',
    'PlatformMonitor',
    'PlatformUpgrade',
    'getPageParams',
    'openImportModal',
    'openCollectModal',
    'loadEnvData',
    'initEnvironmentsPage',
    'destroyEnvironmentsPage',
    'refreshEnvironmentsPage',
    'goMonitorProcesses',
    'nicModelLabel',
    'showUpgradeModal',
    'detailAllData',
  ]) {
    clearWindowKey(key);
  }
});

describe('EnvironmentsPage', () => {
  it('位于 #page-cache 时不自动激活，但注册全局桥接；调用 initEnvironmentsPage 后加载数据', async () => {
    mountPage('cache');
    await flushPromises();
    expect(fetchEnvListMock).not.toHaveBeenCalled();
    expect(typeof window.initEnvironmentsPage).toBe('function');
    expect(typeof window.destroyEnvironmentsPage).toBe('function');
    expect(typeof window.loadEnvData).toBe('function');

    window.initEnvironmentsPage?.();
    await flushPromises();
    expect(fetchEnvListMock).toHaveBeenCalledTimes(1);
    expect(fetchCapacityMock).toHaveBeenCalledTimes(1);
  });

  it('直接挂载时加载环境列表并显示汇总、行与列设置', async () => {
    const wrapper = mountPage();
    await flushPromises();

    expect(fetchEnvListMock).toHaveBeenCalledTimes(1);
    const rows = rowTexts(wrapper);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('192.0.2.31');
    expect(rows[0]).toContain('环境甲');
    expect(rows[0]).toContain('空闲');
    expect(rows[1]).toContain('192.0.2.32');
    expect(rows[1]).toContain('使用中');
    const badges = wrapper
      .findAll('#env-data-view-container tbody tr.env-row')
      .map((row) => row.find('.st'));
    expect(badges.map((badge) => badge.text())).toEqual(['空闲', '使用中']);
    expect(badges[0].classes()).toEqual(expect.arrayContaining(['st', 'idle']));
    expect(badges[1].classes()).toEqual(expect.arrayContaining(['st', 'running']));

    const summary = wrapper.findAll('#env-summary .summary-item');
    expect(summary.map((item) => item.text())).toEqual([
      '2环境总数',
      '1使用中',
      '1空闲',
      '0异常',
      '1已采集',
      '监控容量 3/10',
    ]);
    expect(wrapper.find('#env-summary').text()).toContain('监控容量 3/10');

    expect(wrapper.find('#env-update-time').text()).not.toBe('-');
    expect(wrapper.findAll('#env-data-view-container tbody tr.env-row')[0].attributes('aria-haspopup')).toBe('dialog');
    expect(wrapper.findAll('#env-data-view-container tbody tr.env-row')[0].attributes('tabindex')).toBe('0');
    expect(wrapper.find('.env-list-name').classes()).toContain('env-list-name');
    expect(window.detailAllData?.envs).toEqual(ENVS);
  });

  it('环境列主副标题保留完整名称并带悬停 title 提示', async () => {
    const longName = '超长环境名称验证环境列文字截断并显示省略号不覆盖产品列（集群生产华东一区业务二部）';
    fetchEnvListMock.mockReset().mockResolvedValue([makeEnv({ env_name: longName })]);
    const wrapper = mountPage();
    await flushPromises();

    const name = wrapper.find('#env-data-view-container tbody tr.env-row .env-list-name');
    const address = wrapper.find('#env-data-view-container tbody tr.env-row .env-list-address');
    expect(name.exists()).toBe(true);
    expect(name.text()).toBe(longName);
    expect(name.attributes('title')).toBe(longName);
    expect(address.exists()).toBe(true);
    expect(address.text()).toBe('192.0.2.31');
    expect(address.attributes('title')).toBe('192.0.2.31');
    expect(wrapper.find('#env-data-view-container tbody tr.env-row .env-list-identity').exists()).toBe(true);
  });

  it('产品列告警槽位常驻：有/无感叹号的行名称后方占位一致', async () => {
    fetchEnvListMock.mockReset().mockResolvedValue([
      makeEnv({ alerts: { offlineNodes: ['节点一'], storageAlerts: [] } }),
      makeEnv({ cluster_ip: '192.0.2.32', env_key: 'cluster-192.0.2.32' }),
    ]);
    const wrapper = mountPage();
    await flushPromises();
    const rows = wrapper.findAll('#env-data-view-container tbody tr.env-row');
    expect(rows).toHaveLength(2);
    rows.forEach((row) => {
      const cell = row.find('.env-product-cell');
      expect(cell.exists()).toBe(true);
      const children = cell.findAll(':scope > span');
      expect(children).toHaveLength(2);
      expect(children[0].classes()).toContain('env-list-product');
      expect(children[1].classes()).toEqual(
        expect.arrayContaining([
          row === rows[0] ? 'env-list-alert' : 'env-list-alert-slot',
        ]),
      );
    });
    const alert = rows[0].find('.env-list-alert');
    expect(alert.exists()).toBe(true);
    expect(alert.attributes('title')).toContain('【节点离线】节点一');
    expect(alert.find('svg').exists()).toBe(true);
    expect(rows[0].find('.env-list-alert-slot').exists()).toBe(false);
    expect(rows[1].find('.env-list-alert').exists()).toBe(false);
  });

  it('状态列按环境状态渲染对应徽标样式（使用中/空闲/异常）', async () => {
    fetchEnvListMock.mockReset().mockResolvedValue([
      makeEnv(),
      makeEnv({ cluster_ip: '192.0.2.32', env_key: 'cluster-192.0.2.32', status: '使用中' }),
      makeEnv({ cluster_ip: '192.0.2.33', env_key: 'cluster-192.0.2.33', status: '异常' }),
    ]);
    const wrapper = mountPage();
    await flushPromises();

    const badges = wrapper
      .findAll('#env-data-view-container tbody tr.env-row')
      .map((row) => row.find('.st'));
    expect(badges.map((badge) => badge.text())).toEqual(['空闲', '使用中', '异常']);
    expect(badges[0].classes()).toEqual(expect.arrayContaining(['st', 'idle']));
    expect(badges[1].classes()).toEqual(expect.arrayContaining(['st', 'running']));
    expect(badges[2].classes()).toEqual(expect.arrayContaining(['st', 'error']));
  });

  it('搜索与类型/架构筛选过滤列表并同步汇总', async () => {
    const wrapper = mountPage();
    await flushPromises();

    const searchInput = wrapper.find('.env-search input');
    await searchInput.setValue('环境乙');
    await flushPromises();
    let rows = rowTexts(wrapper);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('192.0.2.32');
    expect(wrapper.findAll('#env-summary .summary-item')[0].text()).toBe('1环境总数');

    await searchInput.setValue('');
    await flushPromises();
    const groupSelect = wrapper.find('select[data-quick-key="group_info"]');
    await groupSelect.setValue('性能');
    await flushPromises();
    rows = rowTexts(wrapper);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain('192.0.2.32');

    const archSelect = wrapper.find('select[data-quick-key="arch"]');
    await archSelect.setValue('arm64');
    await flushPromises();
    expect(rowTexts(wrapper)).toHaveLength(1);
    expect(rowTexts(wrapper)[0]).toContain('192.0.2.32');
    await archSelect.setValue('x86_64');
    await flushPromises();
    expect(rowTexts(wrapper)).toHaveLength(0);
    expect(wrapper.find('#env-summary').text()).toContain('0环境总数');
  });

  it('版本列排序切换升/降序', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const headers = wrapper.findAll('#env-data-view-container thead th');
    const versionHeader = headers.find((th) => (th.text() || '').includes('版本'));
    expect(versionHeader).toBeTruthy();
    const sorter = versionHeader!.find('.n-data-table-sorter');
    expect(sorter.exists()).toBe(true);
    await sorter.trigger('click');
    await flushPromises();
    let rows = rowTexts(wrapper);
    expect(rows[0]).toContain('192.0.2.31');
    await sorter.trigger('click');
    await flushPromises();
    rows = rowTexts(wrapper);
    expect(rows[0]).toContain('192.0.2.32');
  });

  it('升级中的环境状态列显示可点击的升级中胶囊并打开升级弹窗', async () => {
    fetchRunningMock.mockResolvedValue([
      { id: 99, cluster_ip: '192.0.2.31', status: 'running' },
    ]);
    const wrapper = mountPage();
    await flushPromises();
    const pending = wrapper.find('.env-upgrading-btn');
    expect(pending.exists()).toBe(true);
    expect(pending.text()).toContain('升级中');
    await pending.trigger('click');
    await flushPromises();
    expect(upgradeModal(wrapper).props('open')).toBe(true);
    expect(upgradeModal(wrapper).props('clusterIp')).toBe('192.0.2.31');
  });

  it('行点击与 Enter 打开环境详情抽屉，失活后关闭', async () => {
    const wrapper = mountPage();
    await flushPromises();
    let drawerCmp = drawer(wrapper);
    expect(drawerCmp.props('open')).toBe(false);

    await wrapper.findAll('#env-data-view-container tbody tr.env-row')[0].trigger('click');
    await flushPromises();
    drawerCmp = drawer(wrapper);
    expect(drawerCmp.props('open')).toBe(true);
    expect((drawerCmp.props('env') as EnvRecord).cluster_ip).toBe('192.0.2.31');

    await drawerCmp.vm.$emit('close');
    await flushPromises();
    expect(drawer(wrapper).props('open')).toBe(false);

    await wrapper.findAll('#env-data-view-container tbody tr.env-row')[1].trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(drawer(wrapper).props('open')).toBe(true);
    expect((drawer(wrapper).props('env') as EnvRecord).cluster_ip).toBe('192.0.2.32');

    window.destroyEnvironmentsPage?.();
    await flushPromises();
    expect(drawer(wrapper).props('open')).toBe(false);
  });

  it('环境详情点击编辑先收起抽屉，再打开编辑弹窗', async () => {
    const wrapper = mountPage();
    await flushPromises();
    await wrapper.findAll('#env-data-view-container tbody tr.env-row')[0].trigger('click');
    await flushPromises();
    expect(drawer(wrapper).props('open')).toBe(true);

    drawer(wrapper).vm.$emit('edit', ENVS[0]);
    await flushPromises();
    expect(drawer(wrapper).props('open')).toBe(false);
    const acgModal = wrapper.findComponent({ name: 'AcgOnboardModalStub' });
    expect(acgModal.props('open')).toBe(true);
    expect(acgModal.props('mode')).toBe('edit');
    expect((acgModal.props('env') as EnvRecord).cluster_ip).toBe('192.0.2.31');
  });

  it('操作列为运行中的存储垃圾处理任务显示状态并可点击查看进度', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const task = envOpsStart('gc', '192.0.2.31', {
      taskId: 't-gc',
      total: 2,
      items: [
        { id: 's1', name: '存储A' },
        { id: 's2', name: '存储B' },
      ],
    });
    task.done = 1;
    envOpsTasks.value = [...envOpsTasks.value];
    await flushPromises();

    const firstRow = wrapper.findAll('#env-data-view-container tbody tr.env-row')[0];
    const secondRow = wrapper.findAll('#env-data-view-container tbody tr.env-row')[1];
    const statusBtn = firstRow.find('.env-gc-status-btn');
    expect(statusBtn.exists()).toBe(true);
    expect(statusBtn.text()).toContain('处理中 1/2');
    expect(statusBtn.attributes('title')).toContain('存储垃圾处理进行中');
    expect(secondRow.find('.env-gc-status-btn').exists()).toBe(false);

    await statusBtn.trigger('click');
    await flushPromises();
    expect(drawer(wrapper).props('open')).toBe(false);
    const gcModal = wrapper.findComponent({ name: 'GcModalStub' });
    expect(gcModal.props('open')).toBe(true);
    expect(gcModal.props('clusterIp')).toBe('192.0.2.31');
    expect(gcModal.props('initialProgress')).toEqual({
      taskId: 't-gc',
      items: task.items ?? undefined,
    });
  });

  it('进入环境管理页恢复运行中 GC 任务后台轮询，失活后停止', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    envOpsStart('gc', '192.0.2.31', {
      taskId: 't-resume',
      total: 1,
      items: [{ id: 's1', name: '存储A' }],
    });
    mountPage('cache');
    await flushPromises();
    expect(fetchGcStatusMock).not.toHaveBeenCalled();

    window.initEnvironmentsPage?.();
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledWith('t-resume');

    window.destroyEnvironmentsPage?.();
    await flushPromises();
    const calls = fetchGcStatusMock.mock.calls.length;
    vi.advanceTimersByTime(6000);
    await flushPromises();
    expect(fetchGcStatusMock).toHaveBeenCalledTimes(calls);
  });

  it('行内更多菜单含升级与升级/删除操作', async () => {
    const wrapper = mountPage();
    await flushPromises();

    await openMoreMenu(wrapper, 0);
    const labels = [...document.querySelectorAll<HTMLElement>('.env-action-item')].map(
      (el) => (el.textContent || '').trim(),
    );
    expect(labels).toContain('升级');
    expect(labels).toContain('存储垃圾处理');
    expect(labels).toContain('部署日志服务器');
    expect(labels).toContain('接入监控');
    expect(labels).not.toContain('停止监控');
    expect(labels).not.toContain('停用监控');
    expect(labels).toContain('删除环境');

    await clickMenuEntry('升级');
    expect(platformUpgradeOpen).toHaveBeenCalledWith('192.0.2.31');
    expect(upgradeModal(wrapper).props('open')).toBe(false);
  });

  it('行内更多菜单中配置监控/接入监控/停用监控按监控状态切换', async () => {
    const monitored = makeEnv({ monitor_enabled: 1, monitor_node_count: 2 });
    fetchEnvListMock.mockResolvedValue([monitored]);
    const wrapper = mountPage();
    await flushPromises();

    await openMoreMenu(wrapper, 0);
    const labels = [...document.querySelectorAll<HTMLElement>('.env-action-item')].map(
      (el) => (el.textContent || '').trim(),
    );
    expect(labels).toContain('配置监控');
    expect(labels).toContain('停用监控');
    expect(labels).not.toContain('接入监控');

    await clickMenuEntry('配置监控');
    expect(consoleRouterGo).toHaveBeenCalledWith('monitor-processes', {
      clusterIp: '192.0.2.31',
      isEnable: 'false',
    });

    await openMoreMenu(wrapper, 0);
    vi.mocked(disableMonitoring).mockResolvedValue({ code: 0 } as never);
    await clickMenuEntry('停用监控');
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    const options = lastDialogOptions();
    expect(options.title).toBe('停用监控');
    expect(options.positiveText).toBe('停用');
    expect(dialogContentText(options)).toContain('确定要停用该环境的监控吗？');
    await flushPromises();
    expect(messageMocks.success).toHaveBeenCalledWith('监控已停用');
  });

  it('删除环境调用接口并刷新列表', async () => {
    const wrapper = mountPage();
    await flushPromises();

    await openMoreMenu(wrapper, 0);
    await clickMenuEntry('删除环境');
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    const options = lastDialogOptions();
    expect(options.title).toBe('删除环境');
    expect(options.positiveText).toBe('删除');
    expect(options.positiveButtonProps).toEqual({ type: 'error' });
    const body = dialogContentText(options);
    expect(body).toContain('确认删除环境 cluster-192.0.2.31 吗？');
    expect(body).toContain('仅从 env_info 表移除该环境记录，历史测试/巡检/升级记录会保留。');
    await flushPromises();
    expect(deleteEnvMock).toHaveBeenCalledWith('cluster-192.0.2.31');
    expect(messageMocks.success).toHaveBeenCalledWith('已删除环境 cluster-192.0.2.31');
    expect(fetchEnvListMock).toHaveBeenCalledTimes(2);
  });

  it('取消删除确认后不调用删除接口', async () => {
    const wrapper = mountPage();
    await flushPromises();
    dialogMocks.warning.mockImplementationOnce(() => undefined);

    await openMoreMenu(wrapper, 0);
    await clickMenuEntry('删除环境');
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    await flushPromises();
    expect(deleteEnvMock).not.toHaveBeenCalled();
    expect(fetchEnvListMock).toHaveBeenCalledTimes(1);
  });

  it('勾选环境后显示批量条并批量删除', async () => {
    const wrapper = mountPage();
    await flushPromises();
    expect(wrapper.find('#env-batch-bar').isVisible()).toBe(false);

    await selectRowCheckbox(wrapper, 0);
    await flushPromises();
    expect(wrapper.find('#env-batch-count').text()).toBe('已选 1 个环境');
    expect(wrapper.find('#env-batch-bar').isVisible()).toBe(true);
    await selectRowCheckbox(wrapper, 1);
    await flushPromises();
    expect(wrapper.find('#env-batch-count').text()).toBe('已选 2 个环境');

    await wrapper.find('#env-batch-delete-btn').trigger('click');
    await flushPromises();
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    const options = lastDialogOptions();
    expect(options.title).toBe('批量删除 2 个环境');
    expect(options.positiveText).toBe('删除');
    expect(options.positiveButtonProps).toEqual({ type: 'error' });
    const body = dialogContentText(options);
    expect(body).toContain('确认批量删除选中的 2 个 HCI 环境吗？');
    expect(body).toContain('仅从当前产品的 env_info 表移除环境记录，历史测试/巡检/升级记录会保留。');
    expect(batchRemoveMock).toHaveBeenCalledWith(['cluster-192.0.2.31', 'cluster-192.0.2.32']);
    expect(messageMocks.success).toHaveBeenCalledWith('批量删除完成：已删除 2 个');
    expect(fetchEnvListMock).toHaveBeenCalledTimes(2);
  });

  it('批量删除部分失败时保留勾选，便于重试失败项', async () => {
    batchRemoveMock.mockResolvedValueOnce({ removed: 1, failed: 1 });
    const wrapper = mountPage();
    await flushPromises();

    await selectRowCheckbox(wrapper, 0);
    await selectRowCheckbox(wrapper, 1);
    await flushPromises();
    expect(wrapper.find('#env-batch-count').text()).toBe('已选 2 个环境');

    await wrapper.find('#env-batch-delete-btn').trigger('click');
    await flushPromises();

    expect(messageMocks.warning).toHaveBeenCalledWith('批量删除完成：已删除 1 个，失败 1 个');
    expect(messageMocks.success).not.toHaveBeenCalled();
    expect(wrapper.find('#env-batch-count').text()).toBe('已选 2 个环境');
    expect(wrapper.find('#env-batch-bar').isVisible()).toBe(true);
  });

  it('取消选择清空勾选并隐藏批量条', async () => {
    const wrapper = mountPage();
    await flushPromises();
    await selectRowCheckbox(wrapper, 0);
    await selectRowCheckbox(wrapper, 1);
    await flushPromises();
    expect(wrapper.find('#env-batch-bar').isVisible()).toBe(true);

    await wrapper.find('#env-batch-clear-btn').trigger('click');
    await flushPromises();
    expect(wrapper.find('#env-batch-bar').isVisible()).toBe(false);
    expect(wrapper.find('#env-batch-count').text()).toBe('已选 0 个环境');
    expect(batchRemoveMock).not.toHaveBeenCalled();
  });

  it('选中的环境行带有高亮类', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const rows = wrapper.findAll('#env-data-view-container tbody tr.env-row');
    expect(rows[0].classes()).not.toContain('env-row-selected');
    await selectRowCheckbox(wrapper, 0);
    await flushPromises();
    expect(wrapper.findAll('#env-data-view-container tbody tr.env-row')[0].classes()).toContain(
      'env-row-selected',
    );
  });

  it('同步信息写入结果区并重新加载', async () => {
    const wrapper = mountPage();
    await flushPromises();
    expect(fetchEnvListMock).toHaveBeenCalledTimes(1);

    await wrapper.find('#env-sync-info-btn').trigger('click');
    await flushPromises();
    expect(syncInfoMock).toHaveBeenCalledTimes(1);
    const result = wrapper.find('#env-sync-info-result');
    expect(result.text()).toBe('已同步 1 / 2 个环境 · 版本更新 0 个 · 硬件库无记录 1 个');
    expect(result.attributes('data-state')).toBe('warning');
    expect(fetchEnvListMock).toHaveBeenCalledTimes(2);
  });

  it('数据源切换到资源池加载本地匹配数据并切换汇总项', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const segmentButtons = wrapper.findAll('.env-segment button');
    expect(segmentButtons.map((b) => b.text())).toEqual(['本地环境', '资源池']);

    await segmentButtons[1].trigger('click');
    await flushPromises();
    expect(localStorage.getItem('env_data_source')).toBe('pool');
    expect(fetchLocalMatchedMock).toHaveBeenCalledWith('hci');
    const poolRows = wrapper.findAll('#env-pool-view-container tbody tr');
    expect(poolRows[0].text()).toContain('192.0.2.50');
    expect(poolRows[0].text()).toContain('使用中');
    expect(wrapper.findAll('#env-summary .summary-item').map((i) => i.text())).toEqual([
      '1资源总数',
      '1使用中',
      '0空闲',
      '0独占',
      '0未注册',
    ]);

    await wrapper.findAll('.env-segment button')[0].trigger('click');
    await flushPromises();
    expect(localStorage.getItem('env_data_source')).toBe('local');
    expect(fetchEnvListMock).toHaveBeenCalledTimes(2);
  });

  it('envIp 查询参数在列表加载后自动打开对应环境抽屉', async () => {
    window.getPageParams = vi.fn(() => ({ envIp: '192.0.2.32' })) as unknown as Window['getPageParams'];
    const wrapper = mountPage();
    await flushPromises();
    expect(drawer(wrapper).props('open')).toBe(true);
    expect((drawer(wrapper).props('env') as EnvRecord).cluster_ip).toBe('192.0.2.32');
  });

  it('envIp 找不到时提示当前产品下找不到该环境', async () => {
    window.getPageParams = vi.fn(() => ({ envIp: '192.0.2.99' })) as unknown as Window['getPageParams'];
    mountPage();
    await flushPromises();
    expect(messageMocks.info).toHaveBeenCalledWith('当前产品下找不到该环境');
  });

  it('外部调用 loadEnvData 与 refreshEnvironmentsPage 触发重新加载', async () => {
    mountPage();
    await flushPromises();
    expect(fetchEnvListMock).toHaveBeenCalledTimes(1);
    await window.loadEnvData?.();
    expect(fetchEnvListMock).toHaveBeenCalledTimes(2);
    window.refreshEnvironmentsPage?.();
    await flushPromises();
    expect(fetchEnvListMock).toHaveBeenCalledTimes(3);
  });

  it('全局桥接 goMonitorProcesses/nicModelLabel/showUpgradeModal 可用', async () => {
    const wrapper = mountPage();
    await flushPromises();
    window.goMonitorProcesses?.('192.0.2.31', true);
    expect(consoleRouterGo).toHaveBeenCalledWith('monitor-processes', {
      clusterIp: '192.0.2.31',
      isEnable: 'false',
    });
    expect(window.nicModelLabel?.({ model: 'X710' })).toBe('X710');
    window.showUpgradeModal?.('192.0.2.60');
    await flushPromises();
    expect(upgradeModal(wrapper).props('open')).toBe(true);
    expect(upgradeModal(wrapper).props('clusterIp')).toBe('192.0.2.60');
  });

  it('加载失败显示错误提示并可重试', async () => {
    fetchEnvListMock.mockRejectedValueOnce(new Error('环境列表接口失败 (HTTP 500)'));
    const wrapper = mountPage();
    await flushPromises();
    const error = wrapper.find('#env-load-error');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('环境列表接口失败 (HTTP 500)');
    await error.find('button').trigger('click');
    await flushPromises();
    expect(fetchEnvListMock).toHaveBeenCalledTimes(2);
    expect(wrapper.find('#env-load-error').exists()).toBe(false);
    expect(rowTexts(wrapper)).toHaveLength(2);
  });

  it('环境列内容左侧对齐（表头居中），其余列居中对齐', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const headers = wrapper.findAll('#env-data-view-container thead th');
    const headerClasses = headers.map((th) => th.classes());
    const envHeaderIndex = headerClasses.findIndex((classes) => classes.includes('env-col-cluster_ip'));
    expect(envHeaderIndex).toBeGreaterThanOrEqual(0);
    expect(headers[envHeaderIndex].attributes('style') || '').toContain('text-align: center');
    const firstRowCells = wrapper.findAll('#env-data-view-container tbody tr.env-row')[0].findAll('td');
    expect(firstRowCells[envHeaderIndex].attributes('style') || '').toContain('text-align: left');
    expect(firstRowCells[envHeaderIndex].find('.env-list-identity').exists()).toBe(true);
    // 环境列结构：图标固定槽位 + 名称/地址左对齐列（名称与地址左侧对齐）
    const envCell = firstRowCells[envHeaderIndex];
    expect(envCell.find('.env-list-identity .env-list-icon').exists()).toBe(true);
    const envMain = envCell.find('.env-list-main');
    expect(envMain.exists()).toBe(true);
    expect(envMain.find('.env-list-name').exists()).toBe(true);
    expect(envMain.find('.env-list-address').exists()).toBe(true);

    // 所有列表头居中；环境列单元格左对齐，其余列单元格居中
    expect(headers.length).toBeGreaterThan(0);
    for (let i = 0; i < headers.length; i += 1) {
      expect(headers[i].attributes('style') || '').toContain('text-align: center');
      const expectedCell = i === envHeaderIndex ? 'text-align: left' : 'text-align: center';
      expect(firstRowCells[i].attributes('style') || '').toContain(expectedCell);
    }
  });

  it('ACG 列表收紧列宽后完整展示全部列，环境列内容左对齐、表头及其余列居中', async () => {
    window.PlatformProduct = {
      current: () => 'acg',
      select: vi.fn(),
      catalog: vi.fn(),
      authenticate: vi.fn(),
    } as unknown as Window['PlatformProduct'];
    const wrapper = mountPage();
    await flushPromises();

    const table = wrapper.findComponent(NDataTable);
    expect(table.exists()).toBe(true);
    const scrollX = Number(table.props('scrollX'));
    // 1280 宽视口内容区约 1004px：列宽合计必须小于该值，避免横向滚动条与操作列遮挡
    expect(scrollX).toBeLessThanOrEqual(1004);

    const tableColumns = table.props('columns') as {
      key?: string; width?: number; align?: string; titleAlign?: string;
    }[];
    const widthByKey = Object.fromEntries(tableColumns.map((col) => [String(col.key), col.width]));
    // 环境列加宽到 220px 完整展示 IP 与部分环境名称；监控采集 112px 可容纳「已采集 (N节点)」
    expect(widthByKey.cluster_ip).toBe(220);
    expect(widthByKey.monitor).toBe(112);
    expect(tableColumns.reduce((sum, col) => sum + Number(col.width || 0), 0)).toBe(scrollX);
    for (const col of tableColumns) {
      if (col.key === 'cluster_ip') {
        expect(col.align).toBe('left');
        expect(col.titleAlign).toBe('center');
      } else {
        expect(col.align).toBe('center');
        expect(col.titleAlign).toBe('center');
      }
    }
  });

  it('HCI 列表仅环境列加宽，其余列宽配置保持不变', async () => {
    const wrapper = mountPage();
    await flushPromises();
    const table = wrapper.findComponent(NDataTable);
    expect(Number(table.props('scrollX'))).toBe(1454);
    const tableColumns = table.props('columns') as { key?: string; width?: number }[];
    const widthByKey = Object.fromEntries(tableColumns.map((col) => [String(col.key), col.width]));
    expect(widthByKey.cluster_ip).toBe(260);
    expect(widthByKey.product).toBe(90);
    expect(widthByKey.node_health).toBe(100);
    expect(widthByKey.group_info).toBe(100);
    expect(widthByKey.user_info).toBe(120);
    expect(widthByKey.purpose).toBe(190);
  });

  it('资源池加载失败显示错误提示并可重试', async () => {
    const wrapper = mountPage();
    await flushPromises();
    fetchLocalMatchedMock.mockRejectedValueOnce(new Error('资源池接口失败'));

    await wrapper.findAll('.env-segment button')[1].trigger('click');
    await flushPromises();
    const error = wrapper.find('#env-pool-error');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('资源池接口失败');
    expect(wrapper.find('#env-pool-error button').exists()).toBe(true);

    fetchLocalMatchedMock.mockResolvedValue(POOL_ROWS);
    await error.find('button').trigger('click');
    await flushPromises();
    expect(wrapper.find('#env-pool-error').exists()).toBe(false);
    const poolRows = wrapper.findAll('#env-pool-view-container tbody tr');
    expect(poolRows[0].text()).toContain('192.0.2.50');
  });

  it('同步信息提示可关闭并清空', async () => {
    const wrapper = mountPage();
    await flushPromises();
    await wrapper.find('#env-sync-info-btn').trigger('click');
    await flushPromises();
    const result = wrapper.find('#env-sync-info-result');
    expect(result.exists()).toBe(true);
    expect(result.classes()).toContain('env-sync-result');
    expect(result.find('.n-alert__close').exists()).toBe(true);
    await result.find('.n-alert__close').trigger('click');
    await flushPromises();
    expect(wrapper.find('#env-sync-info-result').exists()).toBe(false);
  });

  it('ACG 产品下隐藏导入/同步/配置按钮，仅保留环境列表页签', async () => {
    window.PlatformProduct = {
      current: () => 'acg',
      select: vi.fn(),
      catalog: vi.fn(),
      authenticate: vi.fn(),
    } as unknown as Window['PlatformProduct'];
    const wrapper = mountPage();
    await flushPromises();
    expect(wrapper.find('#env-import-btn').exists()).toBe(false);
    expect(wrapper.find('#env-sync-info-btn').exists()).toBe(false);
    expect(wrapper.find('#env-config-btn').exists()).toBe(false);
    expect(wrapper.find('#env-acg-onboard-btn').exists()).toBe(true);
    const tabs = wrapper.findAll('.env-tab-btn');
    expect(tabs.map((t) => t.text())).toEqual(['环境列表']);

    await openMoreMenu(wrapper, 0);
    const labels = [...document.querySelectorAll<HTMLElement>('.env-action-item')].map(
      (el) => (el.textContent || '').trim(),
    );
    expect(labels).toEqual(['编辑环境', '探活', '升级', '删除环境']);

    await clickMenuEntry('探活');
    expect(probeAcgMock).toHaveBeenCalledWith('cluster-192.0.2.31');
    expect(messageMocks.info).toHaveBeenCalledWith('正在探活…');
    await flushPromises();
    expect(messageMocks.success).toHaveBeenCalledWith('探活成功：x86_64 · 3 个节点');
  });

  it('资源池释放资源与删除资源使用确认弹窗（删除为两段式确认）', async () => {
    const unlockMock = vi.mocked(unlockResourcePool);
    const deleteMock = vi.mocked(deleteResourcePool);
    unlockMock.mockReset().mockResolvedValue({ total: 2 });
    deleteMock
      .mockReset()
      .mockResolvedValueOnce({
        cluster: { cluster_ip: '192.0.2.50', version: '7.0.1' },
        nodes: [{ id: 1 }, { id: 2 }],
        storages: [{ id: 1 }, { id: 2 }, { id: 3 }],
      })
      .mockResolvedValueOnce({});

    const wrapper = mountPage();
    await flushPromises();
    await wrapper.findAll('.env-segment button')[1].trigger('click');
    await flushPromises();
    const poolRowText = () => wrapper.find('#env-pool-view-container tbody tr').text();
    const findPoolButton = (label: string) => {
      const row = wrapper.find('#env-pool-view-container tbody tr');
      return row.findAll('button').find((b) => b.text() === label);
    };
    expect(poolRowText()).toContain('192.0.2.50');

    await findPoolButton('释放')?.trigger('click');
    expect(dialogMocks.warning).toHaveBeenCalledTimes(1);
    const releaseOptions = lastDialogOptions();
    expect(releaseOptions.title).toBe('释放资源');
    expect(releaseOptions.positiveText).toBe('释放');
    expect(releaseOptions.positiveButtonProps).toEqual({ type: 'error' });
    expect(dialogContentText(releaseOptions)).toContain('确认释放该资源？占用用户将被解除。');
    await flushPromises();
    expect(unlockMock).toHaveBeenCalledWith('rp-1234567890');
    expect(messageMocks.success).toHaveBeenCalledWith('已释放 2 个资源');

    dialogMocks.warning.mockClear();
    await findPoolButton('删除')?.trigger('click');
    await flushPromises();
    expect(dialogMocks.warning).toHaveBeenCalledTimes(2);
    const firstCall = dialogMocks.warning.mock.calls[0][0] as DialogContentOptions;
    expect(firstCall.title).toBe('删除资源');
    expect(firstCall.positiveText).toBe('继续');
    const firstText = dialogContentText(firstCall);
    expect(firstText).toContain('确认删除资源 rp-12345...？');
    expect(firstText).toContain('如果是 HCI 集群，将级联删除关联的 NODE 与 STORAGE。');
    const secondCall = dialogMocks.warning.mock.calls[1][0] as DialogContentOptions;
    expect(secondCall.title).toBe('确认永久删除');
    expect(secondCall.positiveText).toBe('永久删除');
    expect(secondCall.positiveButtonProps).toEqual({ type: 'error' });
    const confirmText = dialogContentText(secondCall);
    expect(confirmText).toContain('将永久删除以下资源：');
    expect(confirmText).toContain('集群 192.0.2.50 (版本 7.0.1)');
    expect(confirmText).toContain('关联 NODE: 2 个');
    expect(confirmText).toContain('关联 STORAGE: 3 个');
    expect(confirmText).toContain('此操作不可撤销，确认继续？');
    expect(deleteMock.mock.calls).toEqual([
      ['rp-1234567890', true],
      ['rp-1234567890', false],
    ]);
    expect(messageMocks.success).toHaveBeenCalledWith('删除成功');
  });

  it('运维动作条非 gc 任务点击打开 dialog.info 详情', async () => {
    mountPage();
    await flushPromises();
    envOpsStart('log_server', '192.0.2.31');
    await flushPromises();
    const chip = document.querySelector<HTMLElement>('.env-ops-chip');
    expect(chip).toBeTruthy();
    expect(chip?.textContent).toContain('部署日志服务器');
    chip?.click();
    await flushPromises();
    expect(dialogMocks.info).toHaveBeenCalledTimes(1);
    const options = dialogMocks.info.mock.calls[0][0] as DialogContentOptions;
    expect(options.title).toBe('部署日志服务器');
    expect(options.positiveText).toBe('知道了');
    const text = dialogContentText(options);
    expect(text).toContain('目标：192.0.2.31');
    expect(text).toContain('状态：进行中');
    expect(text).toContain('已下发，等待执行');
    envOpsTasks.value = [];
  });

  it('刷新与上一次 reload 竞态时，过期 fetchLocalMatched 响应不会覆盖 registeredIps', async () => {
    const poolEnv = makeEnv({
      cluster_ip: '192.0.2.50',
      env_key: 'cluster-192.0.2.50',
      env_name: '环境池',
    });
    fetchEnvListMock.mockResolvedValue([poolEnv]);
    let resolveStale: (rows: ResourcePoolRecord[]) => void = () => {};
    const stale = new Promise<ResourcePoolRecord[]>((resolve) => {
      resolveStale = resolve;
    });
    fetchLocalMatchedMock
      .mockReset()
      .mockImplementationOnce(() => stale)
      .mockImplementation((product) => Promise.resolve(product === 'hci' ? [] : []));

    const wrapper = mountPage();
    await flushPromises();
    expect(fetchLocalMatchedMock).toHaveBeenCalledTimes(1);

    const refresh = wrapper.findAll('button').find((b) => b.text().includes('刷新'));
    expect(refresh).toBeTruthy();
    await refresh!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(fetchLocalMatchedMock).toHaveBeenCalledTimes(3);

    resolveStale(POOL_ROWS);
    await flushPromises();
    await flushPromises();

    await openMoreMenu(wrapper, 0);
    const labels = [...document.querySelectorAll<HTMLElement>('.env-action-item')].map((el) =>
      (el.textContent || '').trim(),
    );
    expect(labels).toContain('注册到资源池');
    expect(labels).not.toContain('更新资源池');
    expect(labels).not.toContain('查看资源池详情');
  });

  it('页头按钮调用 legacy 弹窗与切换标签页', async () => {
    const wrapper = mountPage();
    await flushPromises();
    await wrapper.find('#env-import-btn').trigger('click');
    expect(window.openImportModal).toHaveBeenCalled();
    await wrapper.find('#env-config-btn').trigger('click');
    expect(window.openCollectModal).toHaveBeenCalled();

    const tabs = wrapper.findAll('.env-tab-btn');
    expect(tabs.map((t) => t.text())).toEqual(['环境列表', '存储', '硬件配件', '机房位置']);
    await tabs[1].trigger('click');
    await flushPromises();
    expect(wrapper.find('.stub-storage').exists()).toBe(true);
    expect(wrapper.find('#env-tab-storage').isVisible()).toBe(true);
    await tabs[3].trigger('click');
    await flushPromises();
    expect(wrapper.find('.stub-room').exists()).toBe(true);
  });
});
