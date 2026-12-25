import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import type { PropType } from 'vue';
import { setPendingSshPassword, takePendingSshPassword } from './customEnvTransfer';

const messageMocks = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const customEnvOpen = vi.hoisted(() => vi.fn());

const apiMocks = vi.hoisted(() => ({
  getMonitorCapacity: vi.fn(),
  getMonitorProcessesConfig: vi.fn(),
  getMonitorMetrics: vi.fn(),
  getProcessTemplates: vi.fn(),
  getMonitorStatus: vi.fn(),
  saveMonitorMetrics: vi.fn(),
  enableMonitor: vi.fn(),
  saveMonitorProcessesConfig: vi.fn(),
  copyProcessTemplate: vi.fn(),
  createCustomEnvEnv: vi.fn(),
}));

vi.mock('../../api/monitor', () => apiMocks);

vi.mock('./CustomEnvDialog.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      setup(_props, { expose }) {
        expose({ open: customEnvOpen });
        return () => h('div', { class: 'custom-env-dialog-stub' });
      },
    }),
  };
});

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');

  interface StubColumn {
    key?: string;
    title?: string | (() => unknown);
    type?: string;
    render?: (row: Record<string, unknown>) => CellContent;
  }

  type CellContent = ReturnType<typeof h> | string;

  return {
    useMessage: () => messageMocks,
    NButton: defineComponent({
      props: {
        size: { type: String, default: '' },
        type: { type: String, default: '' },
        loading: { type: Boolean, default: false },
        disabled: { type: Boolean, default: false },
        secondary: { type: Boolean, default: false },
        block: { type: Boolean, default: false },
        title: { type: String, default: undefined },
      },
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              class: 'n-button-stub',
              type: 'button',
              disabled: props.disabled || undefined,
              title: props.title,
              onClick: (event: MouseEvent) => {
                if (!props.disabled) emit('click', event);
              },
            },
            [slots.icon?.(), slots.default?.()],
          );
      },
    }),
    NAlert: defineComponent({
      props: {
        type: { type: String, default: 'default' },
        bordered: { type: Boolean, default: true },
        showIcon: { type: Boolean, default: false },
      },
      setup(props, { slots }) {
        return () =>
          h('div', { class: 'n-alert-stub', 'data-type': props.type }, slots.default?.());
      },
    }),
    NCheckbox: defineComponent({
      props: {
        checked: { type: Boolean, default: false },
      },
      emits: ['update:checked'],
      setup(props, { slots, emit }) {
        return () =>
          h('label', { class: 'n-checkbox-stub', 'data-checked': String(props.checked) }, [
            h('input', {
              type: 'checkbox',
              checked: props.checked,
              onChange: (event: Event) => {
                emit('update:checked', (event.target as HTMLInputElement).checked);
              },
            }),
            slots.default?.(),
          ]);
      },
    }),
    NInput: defineComponent({
      props: {
        value: { type: String, default: '' },
        placeholder: { type: String, default: '' },
        disabled: { type: Boolean, default: false },
      },
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h('input', {
            class: 'n-input-stub',
            value: props.value,
            placeholder: props.placeholder,
            disabled: props.disabled,
            onInput: (event: Event) => {
              emit('update:value', (event.target as HTMLInputElement).value);
            },
          });
      },
    }),
    NModal: defineComponent({
      props: {
        show: { type: Boolean, default: false },
        preset: { type: String, default: '' },
        title: { type: String, default: '' },
      },
      emits: ['update:show'],
      setup(props, { slots }) {
        return () =>
          props.show
            ? h('div', { class: 'n-modal-stub', 'data-title': props.title }, slots.default?.())
            : null;
      },
    }),
    NPopover: defineComponent({
      props: {
        trigger: { type: String, default: 'click' },
        placement: { type: String, default: 'bottom' },
      },
      setup(_props, { slots }) {
        return () => h('div', { class: 'n-popover-stub' }, [slots.trigger?.(), slots.default?.()]);
      },
    }),
    NSelect: defineComponent({
      props: {
        value: { type: String as PropType<string | null>, default: null },
        options: {
          type: Array as PropType<Array<{ label: string; value: string }>>,
          default: () => [],
        },
        size: { type: String, default: 'medium' },
      },
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h(
            'select',
            {
              class: 'n-select-stub',
              'data-value': props.value == null ? '' : props.value,
              onChange: (event: Event) => {
                emit('update:value', (event.target as HTMLSelectElement).value);
              },
            },
            props.options.map((option) =>
              h(
                'option',
                { value: option.value, selected: option.value === props.value },
                option.label,
              ),
            ),
          );
      },
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    NEmpty: defineComponent({
      props: {
        description: { type: String, default: '' },
      },
      setup(props) {
        return () => h('div', { class: 'n-empty-stub' }, props.description);
      },
    }),
    NDataTable: defineComponent({
      props: {
        columns: { type: Array as PropType<StubColumn[]>, default: () => [] },
        data: { type: Array as PropType<Record<string, unknown>[]>, default: () => [] },
        rowKey: {
          type: Function as PropType<(row: Record<string, unknown>) => string>,
          default: null,
        },
        checkedRowKeys: {
          type: Array as PropType<Array<string | number>>,
          default: () => [],
        },
        pagination: {
          type: Object as PropType<Record<string, unknown>>,
          default: undefined,
        },
        scrollX: { type: Number, default: 0 },
        size: { type: String, default: 'medium' },
        bordered: { type: Boolean, default: false },
        singleLine: { type: Boolean, default: false },
      },
      emits: ['update:checked-row-keys'],
      setup(props, { emit }) {
        function renderCell(column: StubColumn, row: Record<string, unknown>): CellContent {
          if (column.type === 'selection') {
            const key = props.rowKey ? props.rowKey(row) : String(row.name ?? '');
            const checked = props.checkedRowKeys.includes(key);
            return h('input', {
              type: 'checkbox',
              class: 'mp-row-checkbox',
              checked,
              onChange: (event: Event) => {
                const next = new Set(props.checkedRowKeys.map((item) => String(item)));
                if ((event.target as HTMLInputElement).checked) next.add(String(key));
                else next.delete(String(key));
                emit('update:checked-row-keys', Array.from(next));
              },
            });
          }
          if (typeof column.render === 'function') return column.render(row);
          const value = row[String(column.key ?? '')];
          return value == null ? '' : String(value);
        }

        return () =>
          h('table', { class: 'n-data-table-stub' }, [
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                props.columns.map((column) =>
                  h(
                    'th',
                    { 'data-col': String(column.key ?? column.type ?? '') },
                    typeof column.title === 'function'
                      ? String(column.title())
                      : column.title ?? '',
                  ),
                ),
              ),
            ),
            h(
              'tbody',
              {},
              props.data.map((row, index) =>
                h(
                  'tr',
                  { key: index, 'data-row': String(row.name ?? '') },
                  props.columns.map((column) =>
                    h(
                      'td',
                      { 'data-col': String(column.key ?? column.type ?? '') },
                      renderCell(column, row),
                    ),
                  ),
                ),
              ),
            ),
          ]);
      },
    }),
  };
});

import MonitorProcessesPage from './MonitorProcessesPage.vue';
import { MP_HOST_METRICS_ALL } from './monitorModel';

const CLUSTER_IP = '10.0.0.1';

const CONFIG_DATA = {
  clusterIp: CLUSTER_IP,
  product: 'hci',
  totalNodes: 3,
  totalProcesses: 3,
  existingProcesses: ['/usr/bin/nginx'],
  processes: [
    {
      name: '/usr/bin/nginx',
      shortName: 'nginx',
      group: 'web',
      nodeCount: 3,
      path: '/usr/bin/nginx',
      cmdline: '/usr/bin/nginx -g daemon off;',
      recommended: true,
    },
    {
      name: '/usr/bin/mysql',
      shortName: 'mysql',
      group: 'db',
      nodeCount: 2,
      path: '/usr/bin/mysql',
      cmdline: '/usr/bin/mysqld --defaults-file=/etc/my.cnf',
      recommended: true,
    },
    {
      name: '/usr/bin/redis',
      shortName: 'redis',
      group: 'cache',
      nodeCount: 1,
      path: '/usr/bin/redis-server',
      cmdline: '/usr/bin/redis-server',
      recommended: false,
    },
  ],
  template: {
    description: '默认模板描述',
    essential: ['nginx'],
    optional: ['mysql'],
  },
};

const TEMPLATES = {
  hci: {
    '6.12.0': {
      description: '新版模板描述',
      essential: ['/usr/bin/nginx'],
      optional: [{ name: 'mysql', note: '推荐' }],
    },
    '6.11.3': {
      description: '旧版模板描述',
      essential: ['mysql'],
      optional: ['redis'],
    },
  },
  scp: {
    '6.11.6': { description: 'SCP 模板', essential: ['scp'], optional: [] },
  },
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const originalGetPageParams = window.getPageParams;
const originalConsoleRouter = window.ConsoleRouter;

let pageParams: Record<string, string> = {};
let consoleGo: ReturnType<typeof vi.fn>;

function resetApiMocks(): void {
  apiMocks.getMonitorCapacity
    .mockReset()
    .mockResolvedValue({ code: 0, data: { used: 0, max: 5, remaining: 5 } });
  apiMocks.getMonitorProcessesConfig
    .mockReset()
    .mockResolvedValue({ code: 0, data: clone(CONFIG_DATA) });
  apiMocks.getMonitorMetrics.mockReset().mockResolvedValue({ code: 404, msg: '未启用' });
  apiMocks.getProcessTemplates
    .mockReset()
    .mockResolvedValue({ code: 0, data: clone(TEMPLATES) });
  apiMocks.getMonitorStatus.mockReset().mockResolvedValue({ code: 0, data: { monitor_port: 9254 } });
  apiMocks.saveMonitorMetrics.mockReset().mockResolvedValue({ code: 0, data: {} });
  apiMocks.enableMonitor
    .mockReset()
    .mockResolvedValue({ code: 0, data: { installed_nodes: 3, total_nodes: 3 } });
  apiMocks.saveMonitorProcessesConfig
    .mockReset()
    .mockResolvedValue({ code: 0, data: { success_count: 3, node_count: 3 } });
  apiMocks.copyProcessTemplate
    .mockReset()
    .mockResolvedValue({ code: 0, data: { description: '复制模板', essential: [], optional: [] } });
  apiMocks.createCustomEnvEnv
    .mockReset()
    .mockResolvedValue({ code: 0, data: { installed_nodes: 1, total_nodes: 1 } });
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  document.body.innerHTML = '';
  messageMocks.success.mockReset();
  messageMocks.error.mockReset();
  messageMocks.warning.mockReset();
  messageMocks.info.mockReset();
  customEnvOpen.mockReset();
  resetApiMocks();

  pageParams = {};
  consoleGo = vi.fn();
  window.getPageParams = vi.fn(() => pageParams) as unknown as Window['getPageParams'];
  window.ConsoleRouter = {
    go: (page: string, params?: Record<string, string> | null) => consoleGo(page, params),
    replaceTab: vi.fn(),
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  window.getPageParams = originalGetPageParams;
  window.ConsoleRouter = originalConsoleRouter;
  sessionStorage.clear();
  localStorage.clear();
  document.body.innerHTML = '';
});

async function activatePage(params: Record<string, string>): Promise<VueWrapper> {
  pageParams = params;
  const wrapper = mount(MonitorProcessesPage);
  window.dispatchEvent(new Event('monitor-processes-activate'));
  await flushPromises();
  await flushPromises();
  return wrapper;
}

function findButton(wrapper: VueWrapper, label: string): DOMWrapper<HTMLButtonElement> {
  const button = wrapper
    .findAll('button')
    .find((item) => item.text().replace(/\s+/g, '').includes(label.replace(/\s+/g, '')));
  expect(button, `应存在按钮「${label}」`).toBeTruthy();
  return button as DOMWrapper<HTMLButtonElement>;
}

describe('MonitorProcessesPage · 加载与状态', () => {
  it('缺少 clusterIp 时显示空态「缺少环境IP参数」且不请求接口', async () => {
    const w = await activatePage({});
    expect(w.find('.n-empty-stub').text()).toContain('缺少环境IP参数');
    expect(apiMocks.getMonitorProcessesConfig).not.toHaveBeenCalled();
    expect(apiMocks.getMonitorCapacity).not.toHaveBeenCalled();
    w.unmount();
  });

  it('启用模式容量已满时显示提示且不请求进程配置', async () => {
    apiMocks.getMonitorCapacity.mockResolvedValueOnce({
      code: 0,
      data: { used: 5, max: 5, remaining: 0 },
    });
    const w = await activatePage({ clusterIp: CLUSTER_IP, isEnable: 'true' });
    expect(w.find('.n-alert-stub').text()).toContain('监控容量已满（5/5套），无法启用新环境');
    expect(apiMocks.getMonitorProcessesConfig).not.toHaveBeenCalled();
    w.unmount();
  });

  it('返回「没有节点信息」时显示空态并可打开重新输入节点信息对话框', async () => {
    apiMocks.getMonitorProcessesConfig.mockResolvedValue({
      code: 1,
      msg: '该环境没有节点信息，请先录入',
    });
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    expect(w.text()).toContain('未找到环境节点信息');
    expect(w.text()).toContain(`环境 ${CLUSTER_IP} 在 hardware_db 中无节点记录`);
    await findButton(w, '重新输入节点信息').trigger('click');
    expect(customEnvOpen).toHaveBeenCalledWith({ clusterIp: CLUSTER_IP, lockClusterIp: true });
    w.unmount();
  });

  it('普通加载失败时显示「加载失败: 原因」', async () => {
    apiMocks.getMonitorProcessesConfig.mockResolvedValue({ code: 1, msg: '数据库连接失败' });
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    expect(w.find('.n-alert-stub').text()).toContain('加载失败: 数据库连接失败');
    w.unmount();
  });

  it('进程清单不完整时提示并可点击重试', async () => {
    apiMocks.getMonitorProcessesConfig
      .mockResolvedValueOnce({ code: 0, data: { product: 'hci', processes: 'bad' } })
      .mockResolvedValue({ code: 0, data: clone(CONFIG_DATA) });
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    expect(w.text()).toContain('环境的进程清单不完整。');
    await findButton(w, '重试').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(apiMocks.getMonitorProcessesConfig).toHaveBeenCalledTimes(2);
    expect(w.find('#mp-subtitle').text()).toBe('HCI · 3 个进程 · 3 节点');
    w.unmount();
  });

  it('请求抛出异常时显示「加载异常: ...」', async () => {
    apiMocks.getMonitorProcessesConfig.mockRejectedValue(new Error('网络中断'));
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    expect(w.find('.n-alert-stub').text()).toContain('加载异常: 网络中断');
    w.unmount();
  });

  it('启用模式容量二次检查不足时提示清理环境', async () => {
    apiMocks.getMonitorCapacity
      .mockResolvedValueOnce({ code: 0, data: { used: 0, max: 5, remaining: 5 } })
      .mockResolvedValueOnce({ code: 0, data: { used: 4, max: 5, remaining: 1 } });
    const w = await activatePage({ clusterIp: CLUSTER_IP, isEnable: '1' });
    expect(w.find('.n-alert-stub').text()).toContain('容量不足（剩余1套，需3套），请先清理环境');
    expect(apiMocks.getMonitorCapacity).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('离开页面后丢弃在途请求结果', async () => {
    let resolveConfig: (value: unknown) => void = () => undefined;
    apiMocks.getMonitorProcessesConfig.mockReturnValue(
      new Promise((resolve) => {
        resolveConfig = resolve;
      }),
    );
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    window.dispatchEvent(new Event('monitor-processes-deactivate'));
    await flushPromises();
    expect(w.text()).toContain('扫描节点进程，请稍候...');
    resolveConfig({ code: 0, data: clone(CONFIG_DATA) });
    await flushPromises();
    await flushPromises();
    expect(w.find('#mp-subtitle').text()).toBe('选择要监控的进程');
    expect(w.text()).not.toContain('默认模板描述');
    w.unmount();
  });
});

describe('MonitorProcessesPage · 正常渲染与选择', () => {
  it('正常加载后显示副标题、环境信息、模板与进程表格', async () => {
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    expect(w.find('#mp-subtitle').text()).toBe('HCI · 3 个进程 · 3 节点');
    expect(w.text()).toContain('默认模板描述');
    expect(w.findAll('.mp-template-ess .mp-tmpl-item').map((item) => item.text())).toEqual(['nginx']);
    expect(w.findAll('.mp-template-opt .mp-tmpl-item').map((item) => item.text())).toEqual(['mysql']);
    expect(w.text()).toContain(`IP: ${CLUSTER_IP}`);
    expect(w.text()).toContain('产品: hci');
    expect(w.text()).toContain('节点: 3 台');

    const headers = w.findAll('#mp-table-container thead th').map((th) => th.text().trim());
    expect(headers).toEqual(expect.arrayContaining(['进程名', '短名称', '分组', '节点', '操作']));
    expect(headers).not.toContain('路径');
    expect(headers).not.toContain('命令');

    const rows = w.findAll('#mp-table-container tbody tr');
    expect(rows).toHaveLength(3);
    expect(rows[0].text()).toContain('/usr/bin/nginx');
    expect(rows[0].text()).toContain('nginx');
    expect(rows[0].text()).toContain('web');
    expect(rows[0].find('.mp-rec-badge').text()).toBe('★ 模板');
    expect(rows[1].find('.mp-rec-badge').exists()).toBe(true);
    expect(rows[2].find('.mp-rec-badge').exists()).toBe(false);
    expect(w.find('.mp-node-ok').text()).toBe('✓ 3/3');
    expect(w.find('.mp-node-partial').text()).toBe('△ 2/3');

    expect(w.find('#mp-template-select').attributes('data-value')).toBe('hci:6.12.0');
    expect(w.find('.mp-save-btn').text().trim()).toBe('保存配置');
    expect(w.find('#mp-metrics-list').exists()).toBe(false);
    expect(w.find('#mp-selected-count').text()).toBe('1');
    expect(w.findAll('.mp-sel-tag')).toHaveLength(1);
    expect(w.find('.mp-sel-tag').text()).toContain('nginx');
    expect(w.find('.mp-sel-tag').attributes('title')).toBe('/usr/bin/nginx');

    await findButton(w, '返回监控列表').trigger('click');
    expect(consoleGo).toHaveBeenCalledWith('monitor', {});
    w.unmount();
  });

  it('勾选与取消勾选进程，计数、标签与操作按钮同步更新', async () => {
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    expect(w.find('#mp-selected-count').text()).toBe('1');

    const mysqlRow = w.findAll('#mp-table-container tbody tr')[1];
    await mysqlRow.find('input.mp-row-checkbox').setValue(true);
    await flushPromises();
    expect(w.find('#mp-selected-count').text()).toBe('2');
    expect(w.findAll('.mp-sel-tag').map((tag) => tag.text())).toContain('mysql ×');

    const mysqlRowAfter = w.findAll('#mp-table-container tbody tr')[1];
    const cancelButton = mysqlRowAfter
      .findAll('button.n-button-stub')
      .find((button) => button.text().trim() === '取消');
    expect(cancelButton).toBeTruthy();
    expect(cancelButton!.attributes('title')).toBe('取消');
    await cancelButton!.trigger('click');
    await flushPromises();
    expect(w.find('#mp-selected-count').text()).toBe('1');
    expect(w.findAll('.mp-sel-tag').map((tag) => tag.text())).not.toContain('mysql ×');

    // 点击标签也可取消选中
    await w.find('.mp-sel-tag').trigger('click');
    await flushPromises();
    expect(w.find('#mp-selected-count').text()).toBe('0');
    expect(w.text()).toContain('未选择进程');
    w.unmount();
  });

  it('全选与取消全选作用于当前进程列表', async () => {
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await findButton(w, '☑ 全选').trigger('click');
    await flushPromises();
    expect(w.find('#mp-selected-count').text()).toBe('3');
    const checkboxes = w.findAll('#mp-table-container tbody tr input.mp-row-checkbox');
    expect(checkboxes.every((box) => (box.element as HTMLInputElement).checked)).toBe(true);
    expect(w.findAll('.mp-sel-tag')).toHaveLength(3);

    await findButton(w, '取消全选').trigger('click');
    await flushPromises();
    expect(w.find('#mp-selected-count').text()).toBe('0');
    expect(w.findAll('.mp-sel-tag')).toHaveLength(0);
    expect(w.text()).toContain('未选择进程');
    w.unmount();
  });

  it('切换模板更新描述与模板项，使用模板仅选择核心进程与推荐可选进程', async () => {
    apiMocks.getMonitorProcessesConfig.mockResolvedValue({
      code: 0,
      data: { ...clone(CONFIG_DATA), existingProcesses: [] as string[] },
    });
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    const select = w.find('#mp-template-select');
    expect(select.attributes('data-value')).toBe('hci:6.12.0');
    await select.setValue('hci:6.11.3');
    await flushPromises();
    expect(w.find('.mp-info-desc').text()).toBe('旧版模板描述');
    expect(w.findAll('.mp-template-ess .mp-tmpl-item').map((item) => item.text())).toEqual(['mysql']);
    expect(w.findAll('.mp-template-opt .mp-tmpl-item').map((item) => item.text())).toEqual(['redis']);

    await findButton(w, '使用模板').trigger('click');
    await flushPromises();
    expect(messageMocks.success).toHaveBeenCalledWith(
      '已按模板选择 1 个核心进程，0 个推荐进程',
    );
    expect(w.find('#mp-selected-count').text()).toBe('1');
    expect(w.findAll('.mp-sel-tag').map((tag) => tag.text())).toEqual(['mysql ×']);
    w.unmount();
  });

  it('使用默认模板选择核心进程与推荐可选进程', async () => {
    apiMocks.getMonitorProcessesConfig.mockResolvedValue({
      code: 0,
      data: { ...clone(CONFIG_DATA), existingProcesses: [] as string[] },
    });
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await findButton(w, '使用模板').trigger('click');
    await flushPromises();
    expect(messageMocks.success).toHaveBeenCalledWith(
      '已按模板选择 1 个核心进程，1 个推荐进程',
    );
    expect(w.find('#mp-selected-count').text()).toBe('2');
    const tags = w.findAll('.mp-sel-tag').map((tag) => tag.text());
    expect(tags).toEqual(expect.arrayContaining(['nginx ×', 'mysql ×']));
    expect(tags).toHaveLength(2);
    w.unmount();
  });

  it('列设置可切换隐藏列并写入 mp-process-columns 存储', async () => {
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    expect(
      w.findAll('#mp-table-container thead th').map((th) => th.text().trim()),
    ).not.toContain('路径');

    const pathCheckbox = w
      .find('.mp-col-picker')
      .findAll('.n-checkbox-stub')
      .find((label) => label.text().includes('路径'));
    expect(pathCheckbox).toBeTruthy();
    await pathCheckbox!.find('input').setValue(true);
    await flushPromises();
    expect(
      w.findAll('#mp-table-container thead th').map((th) => th.text().trim()),
    ).toContain('路径');

    const stored = JSON.parse(localStorage.getItem('mp-process-columns') || '{}') as {
      visible?: string[];
      known?: string[];
    };
    expect(stored.visible).toContain('path');
    expect(stored.known).toEqual(
      expect.arrayContaining(['name', 'shortName', 'group', 'nodeCount', 'path', 'cmdline', 'actions']),
    );

    const pathCheckboxAgain = w
      .find('.mp-col-picker')
      .findAll('.n-checkbox-stub')
      .find((label) => label.text().includes('路径'));
    await pathCheckboxAgain!.find('input').setValue(false);
    await flushPromises();
    expect(
      w.findAll('#mp-table-container thead th').map((th) => th.text().trim()),
    ).not.toContain('路径');
    w.unmount();
  });
});

describe('MonitorProcessesPage · 主机指标与启用', () => {
  it('启用模式显示主机监控展示项，默认全部勾选，保存启用时提交7项指标并跳转环境列表', async () => {
    const w = await activatePage({ clusterIp: CLUSTER_IP, isEnable: 'true' });
    expect(w.find('.mp-enable-banner').text()).toContain('3 个节点');
    expect(w.find('.mp-enable-banner').text()).toContain(
      '平台将自动 SSH 安装 node_exporter + process_exporter',
    );
    const boxes = w.findAll('#mp-metrics-list input[type="checkbox"]');
    expect(boxes).toHaveLength(8);
    expect(boxes.every((box) => (box.element as HTMLInputElement).checked)).toBe(true);
    expect(w.find('.mp-save-btn').text().trim()).toBe('启用监控');

    await boxes[0].setValue(false);
    await flushPromises();
    expect(
      (w.findAll('#mp-metrics-list input[type="checkbox"]')[0].element as HTMLInputElement).checked,
    ).toBe(false);

    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.saveMonitorMetrics).toHaveBeenCalledWith(
      CLUSTER_IP,
      MP_HOST_METRICS_ALL.slice(1).map((metric) => metric.key),
    );
    expect(apiMocks.enableMonitor).toHaveBeenCalledWith(CLUSTER_IP, 9100, '/usr/bin/nginx');
    expect(apiMocks.getMonitorStatus).not.toHaveBeenCalled();
    expect(messageMocks.success).toHaveBeenCalledWith('监控启用成功（3/3节点）');
    expect(consoleGo).toHaveBeenCalledWith('environments', {});
    w.unmount();
  });

  it('主机指标按后端已启用项回显，后端未配置时默认全选且切换先初始化为全部指标', async () => {
    apiMocks.getMonitorMetrics.mockResolvedValue({
      code: 0,
      data: { enabled: [{ key: 'cpu' }, { key: 'mem' }] },
    });
    const w = await activatePage({ clusterIp: CLUSTER_IP, isEnable: 'true' });
    let boxes = w.findAll('#mp-metrics-list input[type="checkbox"]');
    expect((boxes[0].element as HTMLInputElement).checked).toBe(true);
    expect((boxes[1].element as HTMLInputElement).checked).toBe(true);
    expect((boxes[2].element as HTMLInputElement).checked).toBe(false);

    await boxes[2].setValue(true);
    await flushPromises();
    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.saveMonitorMetrics).toHaveBeenCalledWith(CLUSTER_IP, ['cpu', 'mem', 'disk']);
    w.unmount();

    apiMocks.saveMonitorMetrics.mockClear();
    apiMocks.enableMonitor.mockClear();
    messageMocks.success.mockClear();
    apiMocks.getMonitorMetrics.mockResolvedValue({ code: 0, data: { enabled: [] } });
    const w2 = await activatePage({ clusterIp: CLUSTER_IP, isEnable: 'true' });
    boxes = w2.findAll('#mp-metrics-list input[type="checkbox"]');
    expect(boxes.every((box) => (box.element as HTMLInputElement).checked)).toBe(true);
    await boxes[0].setValue(false);
    await flushPromises();
    await w2.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.saveMonitorMetrics).toHaveBeenCalledWith(
      CLUSTER_IP,
      MP_HOST_METRICS_ALL.slice(1).map((metric) => metric.key),
    );
    w2.unmount();
  });

  it('启用模式未选择进程时提示「请至少选择一个进程」且不调用 enableMonitor', async () => {
    apiMocks.getMonitorProcessesConfig.mockResolvedValue({
      code: 0,
      data: { ...clone(CONFIG_DATA), existingProcesses: [] as string[] },
    });
    const w = await activatePage({ clusterIp: CLUSTER_IP, isEnable: 'true' });
    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.saveMonitorMetrics).toHaveBeenCalledWith(CLUSTER_IP, null);
    expect(messageMocks.warning).toHaveBeenCalledWith('请至少选择一个进程');
    expect(apiMocks.enableMonitor).not.toHaveBeenCalled();
    expect(consoleGo).not.toHaveBeenCalled();
    w.unmount();
  });

  it('启用失败时提示后端信息且不跳转', async () => {
    apiMocks.enableMonitor.mockResolvedValue({ code: 1, msg: 'SSH 连接失败' });
    const w = await activatePage({ clusterIp: CLUSTER_IP, isEnable: 'true' });
    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('启用失败: SSH 连接失败');
    expect(consoleGo).not.toHaveBeenCalled();
    w.unmount();
  });

  it('启用请求抛出异常时提示「操作异常」并恢复按钮', async () => {
    apiMocks.enableMonitor.mockRejectedValue(new Error('timeout'));
    const w = await activatePage({ clusterIp: CLUSTER_IP, isEnable: 'true' });
    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('操作异常: timeout');
    expect(w.find('.mp-save-btn').text().trim()).toBe('启用监控');
    expect(w.find('.mp-save-btn').attributes('disabled')).toBeUndefined();
    w.unmount();
  });
});

describe('MonitorProcessesPage · 编辑模式保存', () => {
  it('编辑模式读取监控状态端口并调用 saveMonitorProcessesConfig，成功后提示', async () => {
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    expect(w.find('.mp-save-btn').text().trim()).toBe('保存配置');
    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.getMonitorStatus).toHaveBeenCalledWith(CLUSTER_IP);
    expect(apiMocks.saveMonitorProcessesConfig).toHaveBeenCalledWith(
      CLUSTER_IP,
      '/usr/bin/nginx',
      9254,
    );
    expect(apiMocks.enableMonitor).not.toHaveBeenCalled();
    expect(apiMocks.saveMonitorMetrics).not.toHaveBeenCalled();
    expect(messageMocks.success).toHaveBeenCalledWith('配置保存成功（3/3 节点已更新）');
    expect(consoleGo).not.toHaveBeenCalled();
    w.unmount();
  });

  it('编辑模式查询监控状态失败时回退产品默认端口', async () => {
    apiMocks.getMonitorStatus.mockResolvedValue({ code: 1, msg: '不存在' });
    apiMocks.getMonitorProcessesConfig.mockResolvedValue({
      code: 0,
      data: { ...clone(CONFIG_DATA), product: 'hci_sec' },
    });
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.saveMonitorProcessesConfig).toHaveBeenCalledWith(
      CLUSTER_IP,
      '/usr/bin/nginx',
      9100,
    );
    w.unmount();
  });

  it('保存失败时提示后端信息', async () => {
    apiMocks.saveMonitorProcessesConfig.mockResolvedValue({ code: 1, msg: '写入失败' });
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('保存失败: 写入失败');
    w.unmount();
  });

  it('离开页面后丢弃在途保存响应，不提示也不写入配置', async () => {
    let resolveStatus: (value: unknown) => void = () => undefined;
    apiMocks.getMonitorStatus.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    );
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await w.find('.mp-save-btn').trigger('click');
    window.dispatchEvent(new Event('monitor-processes-deactivate'));
    await flushPromises();
    resolveStatus({ code: 0, data: { monitor_port: 9254 } });
    await flushPromises();
    expect(apiMocks.saveMonitorProcessesConfig).not.toHaveBeenCalled();
    expect(messageMocks.success).not.toHaveBeenCalled();
    expect(messageMocks.error).not.toHaveBeenCalled();
    w.unmount();
  });

  it('离开页面后在途保存查询异常不提示操作异常', async () => {
    let rejectStatus: (reason: Error) => void = () => undefined;
    apiMocks.getMonitorStatus.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectStatus = reject;
        }),
    );
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await w.find('.mp-save-btn').trigger('click');
    window.dispatchEvent(new Event('monitor-processes-deactivate'));
    await flushPromises();
    rejectStatus(new Error('timeout'));
    await flushPromises();
    expect(apiMocks.saveMonitorProcessesConfig).not.toHaveBeenCalled();
    expect(messageMocks.error).not.toHaveBeenCalled();
    w.unmount();
  });
});

describe('MonitorProcessesPage · 启用模式离开页面', () => {
  it('离开页面后丢弃在途启用响应，不提示也不跳转', async () => {
    let resolveEnable: (value: unknown) => void = () => undefined;
    apiMocks.enableMonitor.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveEnable = resolve;
        }),
    );
    const w = await activatePage({ clusterIp: CLUSTER_IP, isEnable: 'true' });
    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.saveMonitorMetrics).toHaveBeenCalled();
    expect(apiMocks.enableMonitor).toHaveBeenCalled();
    window.dispatchEvent(new Event('monitor-processes-deactivate'));
    await flushPromises();
    resolveEnable({ code: 0, data: { installed_nodes: 3, total_nodes: 3 } });
    await flushPromises();
    expect(messageMocks.success).not.toHaveBeenCalled();
    expect(consoleGo).not.toHaveBeenCalled();
    w.unmount();
  });
});

describe('MonitorProcessesPage · 自定义环境', () => {
  const customData = {
    cluster_ip: '10.0.0.8',
    product: 'scp',
    nodes: [{ nodeIp: '10.0.0.10', ssh_user: 'root', ssh_port: 22 }],
    monitor_port: 9254,
    process_port: 9256,
  };
  const mergedNodes = [{ ...customData.nodes[0], ssh_password: 'pwd' }];

  it('自定义环境使用存储的集群 IP 与节点，保存走 custom-env 并清理会话数据', async () => {
    setPendingSshPassword('pwd');
    sessionStorage.setItem('customEnvData', JSON.stringify(customData));
    const w = await activatePage({ clusterIp: '10.0.0.9', isCustomEnv: 'true' });
    expect(takePendingSshPassword()).toBe('');
    expect(apiMocks.getMonitorProcessesConfig).toHaveBeenCalledWith(
      '10.0.0.8',
      expect.objectContaining({
        page: 1,
        pageSize: 2000,
        search: '',
        groupBy: 'all',
        custom_nodes: JSON.stringify(mergedNodes),
        product: 'scp',
      }),
    );
    expect(w.find('.mp-enable-banner').exists()).toBe(true);
    expect(w.find('#mp-metrics-list').exists()).toBe(true);
    expect(w.findAll('.mp-toolbar > button').map((button) => button.text().trim())).toContain(
      '取消',
    );

    await w.find('.mp-save-btn').trigger('click');
    await flushPromises();
    expect(apiMocks.getMonitorMetrics).toHaveBeenCalledWith('10.0.0.8');
    expect(apiMocks.saveMonitorMetrics).toHaveBeenCalledWith('10.0.0.8', null);
    expect(apiMocks.enableMonitor).not.toHaveBeenCalled();
    expect(apiMocks.createCustomEnvEnv).toHaveBeenCalledWith({
      cluster_ip: '10.0.0.8',
      product: 'scp',
      nodes: mergedNodes,
      monitor_port: 9254,
      monitor_processes: '/usr/bin/nginx',
    });
    expect(messageMocks.success).toHaveBeenCalledWith('监控启用成功（1/1节点）');
    expect(sessionStorage.getItem('customEnvData')).toBeNull();
    expect(consoleGo).toHaveBeenCalledWith('monitor', {});
    w.unmount();
  });

  it('自定义环境点击「取消」清理会话数据并返回监控列表', async () => {
    setPendingSshPassword('pwd');
    sessionStorage.setItem('customEnvData', JSON.stringify(customData));
    const w = await activatePage({ clusterIp: '10.0.0.8', isCustomEnv: 'true' });
    const cancelButton = w
      .findAll('.mp-toolbar > button')
      .find((button) => button.text().trim() === '取消');
    expect(cancelButton).toBeTruthy();
    await cancelButton!.trigger('click');
    expect(sessionStorage.getItem('customEnvData')).toBeNull();
    expect(consoleGo).toHaveBeenCalledWith('monitor', {});
    w.unmount();
  });
});

describe('MonitorProcessesPage · 模板复制', () => {
  it('复制模板弹窗默认名称，校验非法名称并成功复制', async () => {
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await findButton(w, '复制').trigger('click');
    await flushPromises();
    expect(w.find('.n-modal-stub').exists()).toBe(true);
    expect(w.find('.n-modal-stub').attributes('data-title')).toBe('复制模板');
    const input = w.find('.n-modal-stub input');
    expect((input.element as HTMLInputElement).value).toBe('6.12.0-copy');

    await input.setValue('bad name');
    await findButton(w, '确定').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('名称只允许字母、数字、点、减号、下划线');
    expect(apiMocks.copyProcessTemplate).not.toHaveBeenCalled();

    await w.find('.n-modal-stub input').setValue('hci-custom');
    await findButton(w, '确定').trigger('click');
    await flushPromises();
    expect(apiMocks.copyProcessTemplate).toHaveBeenCalledWith('hci', '6.12.0', 'hci-custom');
    expect(messageMocks.success).toHaveBeenCalledWith('模板复制成功：hci-custom');
    expect(w.find('.n-modal-stub').exists()).toBe(false);
    const options = w
      .findAll('#mp-template-select option')
      .map((option) => option.attributes('value'));
    expect(options).toContain('hci:hci-custom');
    w.unmount();
  });

  it('复制模板失败与异常时提示对应信息', async () => {
    apiMocks.copyProcessTemplate
      .mockResolvedValueOnce({ code: 1, msg: '同名模板已存在' })
      .mockRejectedValueOnce(new Error('服务不可用'));
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await findButton(w, '复制').trigger('click');
    await findButton(w, '确定').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('复制失败: 同名模板已存在');
    await findButton(w, '确定').trigger('click');
    await flushPromises();
    expect(messageMocks.error).toHaveBeenCalledWith('复制异常: 服务不可用');
    w.unmount();
  });

  it('没有可用模板时点击复制提示请先选择模板', async () => {
    apiMocks.getProcessTemplates.mockResolvedValue({ code: 0, data: {} });
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await findButton(w, '复制').trigger('click');
    expect(messageMocks.warning).toHaveBeenCalledWith('请先选择一个模板');
    expect(w.find('.n-modal-stub').exists()).toBe(false);
    w.unmount();
  });

  it('复制请求在途时离开页面，返回后不再提示或写回模板列表', async () => {
    let resolveCopy: (() => void) | undefined;
    apiMocks.copyProcessTemplate.mockImplementation(
      () =>
        new Promise<unknown>((resolve) => {
          resolveCopy = () =>
            resolve({ code: 0, data: { description: '复制模板', essential: [], optional: [] } });
        }),
    );
    const w = await activatePage({ clusterIp: CLUSTER_IP });
    await findButton(w, '复制').trigger('click');
    await flushPromises();
    await findButton(w, '确定').trigger('click');
    await flushPromises();
    w.unmount();
    resolveCopy?.();
    await flushPromises();
    expect(messageMocks.success).not.toHaveBeenCalledWith('模板复制成功：6.12.0-copy');
  });
});
