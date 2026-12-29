/**
 * OpsConfigTab 组件测试：加载/错误/竞态、列表与分组渲染、视图与筛选分页、
 * 开关保存、定时/提示词弹窗、AI 浮层两步交互、active/refresh 与卸载清理。
 */
import { flushPromises, mount } from '@vue/test-utils';
import type { DOMWrapper, VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import type { VNode } from 'vue';
import type { OpsEnvRow, TestclawEnvCrondsResponse, TestclawEnvStatRow } from '../../api/ops';

interface StubColumn {
  key?: string;
  title?: string;
  width?: number;
  fixed?: string;
  render?: (row: Record<string, unknown>) => unknown;
}

const modalMocks = vi.hoisted(() => ({
  cronOpen: vi.fn(),
  cronClose: vi.fn(),
  promptOpen: vi.fn(),
  promptClose: vi.fn(),
}));

const api = vi.hoisted(() => ({
  getOpsEnvList: vi.fn(),
  getTestclawEnvCrons: vi.fn(),
  getTestclawEnvStats: vi.fn(),
  saveCollectEnvConfigs: vi.fn(),
}));

vi.mock('../../api/ops', () => api);

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      name: 'NButton',
      props: ['size', 'disabled'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () => h(
          'button',
          {
            class: 'n-button-stub',
            type: 'button',
            disabled: Boolean(props.disabled),
            onClick: (event: MouseEvent) => emit('click', event),
          },
          slots.default?.(),
        );
      },
    }),
    NDataTable: defineComponent({
      name: 'NDataTable',
      props: ['columns', 'data', 'rowKey', 'bordered', 'size', 'pagination', 'scrollX'],
      setup(props) {
        return () => {
          const columns = (props.columns ?? []) as StubColumn[];
          const rows = (props.data ?? []) as Array<Record<string, unknown>>;
          return h('table', { class: 'n-data-table-stub' }, [
            h(
              'thead',
              {},
              columns.map((column) => h('th', { key: column.key ?? column.title ?? '' }, column.title ?? '')),
            ),
            h(
              'tbody',
              {},
              rows.map((row, rowIndex) => h(
                'tr',
                { key: rowIndex },
                columns.map((column) => {
                  const cell = typeof column.render === 'function'
                    ? column.render(row)
                    : String(row[column.key ?? ''] ?? '-');
                  const content = typeof cell === 'string' || typeof cell === 'number'
                    ? String(cell)
                    : (cell as VNode);
                  return h(
                    'td',
                    { key: `${rowIndex}-${column.key ?? ''}`, class: column.key ?? '' },
                    [content],
                  );
                }),
              )),
            ),
          ]);
        };
      },
    }),
  };
});

vi.mock('./OpsCronModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'OpsCronModal',
      emits: ['saved'],
      setup(_props, { expose }) {
        expose({ open: modalMocks.cronOpen, close: modalMocks.cronClose });
        return () => h('div', { class: 'ops-cron-modal-stub' });
      },
    }),
  };
});

vi.mock('./OpsPromptModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'OpsPromptModal',
      emits: ['saved'],
      setup(_props, { expose }) {
        expose({ open: modalMocks.promptOpen, close: modalMocks.promptClose });
        return () => h('div', { class: 'ops-prompt-modal-stub' });
      },
    }),
  };
});

import OpsConfigTab from './OpsConfigTab.vue';
import { CRON_NOT_STARTED_TOAST, GROUP_DIMS_STORAGE_KEY, LEGACY_AI_HINT } from './opsConfigModel';

const BASE_ENV_A: OpsEnvRow = {
  env_key: 'cluster-192.0.2.41',
  env_ip: '192.0.2.41',
  cluster_ip: '192.0.2.41',
  env_type: 'CLUSTER',
  product: 'HCI',
  version: '8.0.0',
  arch: 'x86_64',
  group_info: '稳定性',
  user_info: '使用人甲',
  collect_enabled: 1,
  inspect_enabled: 1,
  notify_enabled: 0,
};

const BASE_ENV_B: OpsEnvRow = {
  env_key: 'cluster-192.0.2.42',
  env_ip: '192.0.2.42',
  cluster_ip: '192.0.2.42',
  env_type: 'CLUSTER',
  product: 'scp',
  version: '9.1.0',
  arch: 'aarch64',
  group_info: '可靠性',
  user_info: '使用人乙',
  collect_enabled: 0,
  inspect_enabled: 0,
  notify_enabled: 0,
};

function cloneEnv(overrides: Partial<OpsEnvRow> = {}, base: OpsEnvRow = BASE_ENV_A): OpsEnvRow {
  return { ...base, ...overrides };
}

const BASE_CRONS: TestclawEnvCrondsResponse = {
  success: true,
  defaultCron: '0 4 * * *',
  data: [
    {
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      stability_cron: null,
      reliability_cron: null,
      csc_stability_cron: null,
      csc_reliability_cron: null,
      csc_codex_stability_cron: '0 2 * * *',
      csc_codex_reliability_cron: null,
    },
  ],
};

const BASE_STATS: TestclawEnvStatRow[] = [
  { cluster_ip: '192.0.2.41', status: 'completed', suspected_bug: 2, bug: 1, pending: 0 },
  { cluster_ip: '192.0.2.42', status: 'failed', suspected_bug: 0, bug: 0, pending: 1 },
];

const toast = vi.fn();

interface Unmountable {
  unmount: () => void;
}

const mountedWrappers: Unmountable[] = [];

function track<T extends Unmountable>(wrapper: T): T {
  mountedWrappers.push(wrapper);
  return wrapper;
}

function release(wrapper: Unmountable): void {
  const index = mountedWrappers.indexOf(wrapper);
  if (index >= 0) mountedWrappers.splice(index, 1);
  wrapper.unmount();
}

async function mountTab(options: { active?: boolean } = {}): Promise<VueWrapper> {
  const wrapper = track(mount(OpsConfigTab, {
    props: { active: options.active ?? true },
    attachTo: document.body,
  }));
  await flushPromises();
  return wrapper;
}

function rowActions(wrapper: VueWrapper, ip: string): DOMWrapper<Element>[] {
  const tableRow = wrapper.findAll('tbody tr').find((row) => row.text().includes(ip));
  if (!tableRow) throw new Error(`未找到环境行: ${ip}`);
  return tableRow.findAll('button.action-btn');
}

function actionByText(wrapper: VueWrapper, ip: string, label: string): DOMWrapper<Element> {
  const button = rowActions(wrapper, ip).find((item) => item.text().includes(label));
  if (!button) throw new Error(`未找到操作按钮: ${label}`);
  return button;
}

function dataTableProps(wrapper: VueWrapper): {
  columns: StubColumn[];
} {
  const table = wrapper.findComponent({ name: 'NDataTable' });
  return {
    columns: table.props('columns') as unknown as StubColumn[],
  };
}

beforeEach(() => {
  window.localStorage.clear();
  window.showToast = toast;
  vi.clearAllMocks();
  toast.mockReset();
  api.getOpsEnvList.mockReset();
  api.getTestclawEnvCrons.mockReset();
  api.getTestclawEnvStats.mockReset();
  api.saveCollectEnvConfigs.mockReset();
  modalMocks.cronOpen.mockReset();
  modalMocks.cronClose.mockReset();
  modalMocks.promptOpen.mockReset();
  modalMocks.promptClose.mockReset();
  api.getOpsEnvList.mockResolvedValue([cloneEnv(), cloneEnv({}, BASE_ENV_B)]);
  api.getTestclawEnvCrons.mockResolvedValue({ ...BASE_CRONS, data: BASE_CRONS.data?.map((row) => ({ ...row })) });
  api.getTestclawEnvStats.mockResolvedValue({ success: true, data: BASE_STATS.map((row) => ({ ...row })) });
  api.saveCollectEnvConfigs.mockResolvedValue({ success: true, updated: 1 });
});

afterEach(() => {
  for (const wrapper of mountedWrappers.splice(0)) wrapper.unmount();
  window.showToast = undefined;
  vi.restoreAllMocks();
});

function selectRows(wrapper: VueWrapper): DOMWrapper<Element>[] {
  return wrapper.findAll('tbody tr');
}

describe('OpsConfigTab 加载与列表', () => {
  it('并行加载三个接口并按 env-stats 合并渲染工具栏、列与列表行', async () => {
    const wrapper = await mountTab();
    expect(api.getOpsEnvList).toHaveBeenCalledTimes(1);
    expect(api.getTestclawEnvCrons).toHaveBeenCalledTimes(1);
    expect(api.getTestclawEnvStats).toHaveBeenCalledTimes(1);
    expect(wrapper.text()).not.toContain('加载中');

    const items = wrapper.findAll('.summary-item');
    expect(items).toHaveLength(4);
    expect(items[0].find('.value').text()).toBe('2');
    expect(items[0].find('.label').text()).toBe('环境总数');
    expect(items[1].find('.value').text()).toBe('1');
    expect(items[1].find('.label').text()).toBe('成功');
    expect(items[2].find('.value').text()).toBe('1');
    expect(items[2].find('.label').text()).toBe('异常');
    expect(items[3].find('.value').text()).toBe('0');
    expect(items[3].find('.label').text()).toBe('未进行');
    expect(wrapper.find('#ops-overview-toolbar').text()).toContain('视图：');

    const container = wrapper.find('#ops-overview-data-view-container');
    expect(container.exists()).toBe(true);
    expect(wrapper.find('.data-view-list').isVisible()).toBe(true);
    expect(wrapper.find('.data-view-group').isVisible()).toBe(false);

    const { columns } = dataTableProps(wrapper);
    expect(columns.map((column) => column.key)).toEqual([
      'cluster_ip', 'user_info', 'product', 'version', 'arch', 'group_info',
      'last_result', 'suspected_bug', 'known_bug', 'pending', 'actions',
    ]);
    expect(columns.map((column) => column.title)).toEqual([
      '环境IP', '使用者', '产品', '版本', '架构', '巡检类型',
      '最近执行', '疑似Bug', '已知Bug', '待确认', '操作',
    ]);
    expect(columns.map((column) => column.width)).toEqual([130, 100, 70, 110, 70, 90, 60, 60, 60, 60, 72]);
    expect(columns[0].fixed).toBe('left');
    expect(columns[10].fixed).toBe('right');

    const rows = selectRows(wrapper);
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('192.0.2.41');
    expect(rows[0].text()).toContain('使用人甲');
    expect(rows[0].text()).toContain('HCI');
    expect(rows[0].text()).toContain('8.0.0');
    expect(rows[0].text()).toContain('稳定性');
    expect(rows[0].text()).toContain('成功');
    expect(rows[0].text()).toContain('2');
    expect(rows[1].text()).toContain('192.0.2.42');
    expect(rows[1].text()).toContain('SCP');
    expect(rows[1].text()).toContain('异常');

    const selects = wrapper.findAll('.env-quick-select');
    expect(selects).toHaveLength(3);
    expect(selects.map((item) => item.attributes('data-ops-quick-key'))).toEqual(['product', 'group_info', 'last_result']);
    const productOptions = selects[0].findAll('option').map((option) => option.text());
    expect(productOptions).toHaveLength(3);
    expect(productOptions).toEqual(expect.arrayContaining(['全部产品', 'HCI', 'scp']));
    expect(selects[1].attributes('aria-label')).toBe('按巡检类型筛选');

    const buttons = rowActions(wrapper, '192.0.2.41');
    expect(buttons).toHaveLength(6);
    expect(buttons.map((button) => button.text())).toEqual([
      '自动采集', '自动巡检', '巡检通知', 'AI巡检', '⏰ 未启动', '📝提示词',
    ]);
    expect(buttons[5].attributes('title')).toBe('配置 AI 巡检提示词');
  });

  it('加载失败显示错误文案，工具栏不渲染', async () => {
    api.getOpsEnvList.mockRejectedValue(new Error('网络错误'));
    const wrapper = await mountTab();
    expect(wrapper.text()).toContain('加载失败: 网络错误');
    expect(wrapper.find('#ops-overview-toolbar').exists()).toBe(false);
    expect(wrapper.find('#ops-overview-data-view-container').exists()).toBe(false);
  });

  it('active=false 不加载；active 变 true 与 refresh() 触发加载', async () => {
    const wrapper = await mountTab({ active: false });
    expect(api.getOpsEnvList).not.toHaveBeenCalled();
    expect(wrapper.find('#ops-overview-toolbar').exists()).toBe(false);

    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(api.getOpsEnvList).toHaveBeenCalledTimes(1);
    expect(api.getTestclawEnvCrons).toHaveBeenCalledTimes(1);
    expect(api.getTestclawEnvStats).toHaveBeenCalledTimes(1);
    expect(wrapper.find('#ops-overview-toolbar').exists()).toBe(true);

    const vm = wrapper.vm as unknown as { refresh: () => Promise<void> };
    await vm.refresh();
    await flushPromises();
    expect(api.getOpsEnvList).toHaveBeenCalledTimes(2);
    expect(api.getTestclawEnvCrons).toHaveBeenCalledTimes(2);
    expect(api.getTestclawEnvStats).toHaveBeenCalledTimes(2);
  });

  it('快捷筛选按最近执行过滤并重置分页，汇总随筛选结果变化', async () => {
    const wrapper = await mountTab();
    const resultSelect = wrapper.find('select[data-ops-quick-key="last_result"]');
    await resultSelect.setValue('成功');
    expect(selectRows(wrapper)).toHaveLength(1);
    expect(wrapper.find('tbody').text()).toContain('192.0.2.41');
    expect(wrapper.find('tbody').text()).not.toContain('192.0.2.42');
    expect(wrapper.findAll('.summary-item .value')[0].text()).toBe('1');
    expect(wrapper.findAll('.summary-item .value')[1].text()).toBe('1');

    await resultSelect.setValue('');
    expect(selectRows(wrapper)).toHaveLength(2);
  });

  it('超过每页 20 条时分页可用', async () => {
    const many = Array.from({ length: 23 }, (_, index) => cloneEnv({
      env_key: `cluster-192.0.2.${index + 10}`,
      env_ip: `192.0.2.${index + 10}`,
      cluster_ip: `192.0.2.${index + 10}`,
    }));
    api.getOpsEnvList.mockResolvedValue(many);
    const wrapper = await mountTab();
    expect(selectRows(wrapper)).toHaveLength(20);
    expect(wrapper.text()).toContain('共 23 条');
    expect(wrapper.text()).toContain('1 / 2');

    const nextButton = wrapper.findAll('button').find((button) => button.text() === '下一页');
    expect(nextButton).toBeDefined();
    await nextButton!.trigger('click');
    expect(selectRows(wrapper)).toHaveLength(3);
    expect(wrapper.text()).toContain('2 / 2');
    expect(wrapper.find('tbody').text()).toContain('192.0.2.32');
  });
});

describe('OpsConfigTab 视图切换与分组', () => {
  it('列表/分组切换保留两种容器，分组头显示维度与计数，维度多选切换', async () => {
    const wrapper = await mountTab();
    const switchButton = wrapper.findAll('button').find((button) => button.text().includes('分组'));
    expect(switchButton).toBeDefined();
    await switchButton!.trigger('click');

    expect(wrapper.find('.data-view-list').isVisible()).toBe(false);
    expect(wrapper.find('.data-view-group').isVisible()).toBe(true);
    expect(wrapper.find('.dg-dim-bar').text()).toContain('分组依据：');
    expect(wrapper.find('.dg-dim-btn.active').text()).toContain('使用人');

    const groups = wrapper.findAll('.dg-group');
    expect(groups.length).toBeGreaterThanOrEqual(2);
    expect(groups[0].isVisible()).toBe(true);
    expect(groups[0].text()).toContain('使用人甲');
    expect(groups[0].text()).toContain('1成功');
    expect(groups[0].text()).toContain('1项');
    expect(groups[0].findAll('.env-group-row')).toHaveLength(1);
    expect(groups[0].find('.env-group-ip').text()).toBe('192.0.2.41');
    expect(groups[0].find('.env-group-user').text()).toBe('使用人甲');
    expect(groups[0].findAll('button.action-btn')).toHaveLength(6);
    expect(groups[0].text()).toContain('AI巡检');
    expect(groups[0].text()).toContain('📝提示词');
    expect(groups[1].text()).toContain('1异常');
    expect(groups[1].text()).toContain('使用人乙');

    const versionDimButton = wrapper.findAll('.dg-dim-btn').find((button) => button.text().includes('版本'));
    expect(versionDimButton).toBeDefined();
    await versionDimButton!.trigger('click');
    const activeTexts = wrapper.findAll('.dg-dim-btn.active').map((button) => button.text());
    expect(activeTexts.some((text) => text.includes('版本'))).toBe(true);
    expect(activeTexts.some((text) => text.includes('使用人'))).toBe(true);
    expect(wrapper.find('.dg-group').text()).toContain('版本');
    expect(wrapper.find('.dg-group').text()).toContain('8.0.0');
    expect(JSON.parse(window.localStorage.getItem(GROUP_DIMS_STORAGE_KEY) ?? '[]')).toEqual(['user_info', 'version']);

    await versionDimButton!.trigger('click');
    const userDimButton = wrapper.findAll('.dg-dim-btn').find((button) => button.text().includes('使用人'));
    expect(userDimButton).toBeDefined();
    await userDimButton!.trigger('click');
    expect(wrapper.text()).toContain('请至少选择一个分组依据');
    expect(wrapper.findAll('.dg-group')).toHaveLength(0);

    await userDimButton!.trigger('click');
    expect(wrapper.findAll('.dg-group').length).toBeGreaterThan(0);
    const listButton = wrapper.findAll('button').find((button) => button.text().includes('列表'));
    expect(listButton).toBeDefined();
    await listButton!.trigger('click');
    expect(wrapper.find('.data-view-list').isVisible()).toBe(true);
    expect(wrapper.find('.data-view-group').isVisible()).toBe(false);
  });
});

describe('OpsConfigTab 开关保存', () => {
  it('三个开关按当前值取反、传 payload 并在成功后更新本地行', async () => {
    const wrapper = await mountTab();

    await actionByText(wrapper, '192.0.2.41', '自动采集').trigger('click');
    await flushPromises();
    expect(api.saveCollectEnvConfigs).toHaveBeenCalledTimes(1);
    expect(api.saveCollectEnvConfigs).toHaveBeenCalledWith([{
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      collect_enabled: 0,
    }]);

    await actionByText(wrapper, '192.0.2.41', '自动采集').trigger('click');
    await flushPromises();
    expect(api.saveCollectEnvConfigs).toHaveBeenLastCalledWith([{
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      collect_enabled: 1,
    }]);

    await actionByText(wrapper, '192.0.2.41', '自动巡检').trigger('click');
    await flushPromises();
    expect(api.saveCollectEnvConfigs).toHaveBeenLastCalledWith([{
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      inspect_enabled: 0,
    }]);

    await actionByText(wrapper, '192.0.2.41', '巡检通知').trigger('click');
    await flushPromises();
    expect(api.saveCollectEnvConfigs).toHaveBeenLastCalledWith([{
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      notify_enabled: 1,
    }]);
    expect(toast).not.toHaveBeenCalled();
  });

  it('保存失败与请求异常 toast 提示且不更新本地行', async () => {
    api.saveCollectEnvConfigs.mockResolvedValueOnce({ success: false, error: '字段错误' });
    const wrapper = await mountTab();

    await actionByText(wrapper, '192.0.2.41', '自动采集').trigger('click');
    await flushPromises();
    expect(toast).toHaveBeenCalledWith('切换配置失败：字段错误', 'error');

    await actionByText(wrapper, '192.0.2.41', '自动采集').trigger('click');
    await flushPromises();
    expect(api.saveCollectEnvConfigs).toHaveBeenLastCalledWith([{
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      collect_enabled: 0,
    }]);

    api.saveCollectEnvConfigs.mockResolvedValueOnce({ success: false, message: '后端忙' });
    await actionByText(wrapper, '192.0.2.41', '自动采集').trigger('click');
    await flushPromises();
    expect(toast).toHaveBeenLastCalledWith('切换配置失败：后端忙', 'error');

    api.saveCollectEnvConfigs.mockRejectedValueOnce(new Error('网络断开'));
    await actionByText(wrapper, '192.0.2.41', '自动采集').trigger('click');
    await flushPromises();
    expect(toast).toHaveBeenLastCalledWith('切换配置失败：网络断开', 'error');
  });
});

describe('OpsConfigTab 定时与提示词弹窗', () => {
  it('codex 未启用点击定时按钮 toast info 且不打开弹窗', async () => {
    const wrapper = await mountTab();
    const cronButton = rowActions(wrapper, '192.0.2.41').find((button) => button.text().includes('⏰'));
    expect(cronButton).toBeDefined();
    expect(cronButton!.text()).toBe('⏰ 未启动');
    await cronButton!.trigger('click');
    expect(toast).toHaveBeenCalledWith(CRON_NOT_STARTED_TOAST, 'info');
    expect(modalMocks.cronOpen).not.toHaveBeenCalled();
  });

  it('codex 启用打开定时弹窗传 CronOpenPayload，saved 回写 cron 后按钮刷新', async () => {
    api.getOpsEnvList.mockResolvedValue([cloneEnv({ csc_codex_stability_enabled: 1 })]);
    const wrapper = await mountTab();
    const cronButton = rowActions(wrapper, '192.0.2.41').find((button) => button.text().includes('⏰'));
    expect(cronButton).toBeDefined();
    expect(cronButton!.text()).toBe('⏰ 每天 02:00 执行');

    await cronButton!.trigger('click');
    expect(modalMocks.cronOpen).toHaveBeenCalledWith({
      envId: 'cluster-192.0.2.41',
      displayIp: '192.0.2.41',
      testType: 'csc-codex-stab',
      cronKey: 'csc_codex_stability_cron',
      defaultCron: '0 4 * * *',
      cronExpr: '0 2 * * *',
    });

    const cronModal = wrapper.findComponent({ name: 'OpsCronModal' });
    expect(cronModal.exists()).toBe(true);
    cronModal.vm.$emit('saved', {
      envId: 'cluster-192.0.2.41',
      cronKey: 'csc_codex_stability_cron',
      cron: '0 6 * * *',
    });
    await flushPromises();
    const updatedCron = rowActions(wrapper, '192.0.2.41').find((button) => button.text().includes('⏰'));
    expect(updatedCron!.text()).toBe('⏰ 每天 06:00 执行');
  });

  it('SCP 环境按稳定性开/关判定定时弹窗', async () => {
    api.getOpsEnvList.mockResolvedValue([
      cloneEnv({ csc_codex_stability_enabled: 1 }, BASE_ENV_B),
    ]);
    const wrapper = await mountTab();
    const cronButton = rowActions(wrapper, '192.0.2.42').find((button) => button.text().includes('⏰'));
    expect(cronButton).toBeDefined();
    expect(cronButton!.text()).toBe('⏰ 每天 04:00 执行');
    await cronButton!.trigger('click');
    expect(modalMocks.cronOpen).toHaveBeenCalledWith({
      envId: 'cluster-192.0.2.42',
      displayIp: '192.0.2.42',
      testType: 'csc-codex-stab',
      cronKey: 'csc_codex_stability_cron',
      defaultCron: '0 4 * * *',
      cronExpr: null,
    });
  });

  it('提示词按钮打开 OpsPromptModal 并传入环境 IP', async () => {
    const wrapper = await mountTab();
    const promptButton = actionByText(wrapper, '192.0.2.41', '📝提示词');
    expect(promptButton.attributes('title')).toBe('配置 AI 巡检提示词');
    await promptButton.trigger('click');
    expect(modalMocks.promptOpen).toHaveBeenCalledWith('192.0.2.41');
  });
});

describe('OpsConfigTab AI 巡检浮层', () => {
  it('两步浮层：通道后缀与已启用标记、返回、点击类型切换并关闭浮层', async () => {
    api.getOpsEnvList.mockResolvedValue([cloneEnv({ csc_codex_stability_enabled: 1 })]);
    const wrapper = await mountTab();

    const aiButton = actionByText(wrapper, '192.0.2.41', 'AI巡检');
    expect(aiButton.text()).toBe('AI巡检(CSC-Codex稳定性)');
    await aiButton.trigger('click');

    const menu = wrapper.find('.ai-config-menu');
    expect(menu.exists()).toBe(true);
    expect(menu.text()).toContain('CSC-Codex');
    expect(menu.text()).toContain('(稳定性)');
    expect(menu.text()).toContain('▸');
    expect(menu.attributes('style')).toContain('left: 0px');
    expect(menu.attributes('style')).toContain('top: 4px');

    await menu.find('.ai-menu-item').trigger('click');
    expect(wrapper.find('.ai-menu-head').text()).toContain('‹ 返回');
    expect(wrapper.find('.ai-menu-head').text()).toContain('☁️ CSC-Codex');
    const typeItems = wrapper.findAll('.ai-menu-item');
    expect(typeItems.map((item) => item.text())).toEqual(['稳定性 ✅', '可靠性']);

    await wrapper.find('.ai-menu-back').trigger('click');
    expect(wrapper.find('.ai-menu-head').exists()).toBe(false);
    expect(wrapper.find('.ai-config-menu').text()).toContain('CSC-Codex');

    await wrapper.find('.ai-menu-item').trigger('click');
    const items = wrapper.findAll('.ai-menu-item');
    await items[0].trigger('click');
    await flushPromises();
    expect(api.saveCollectEnvConfigs).toHaveBeenCalledWith([{
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      csc_codex_stability_enabled: 0,
    }]);
    expect(wrapper.find('.ai-config-menu').exists()).toBe(false);
    expect(actionByText(wrapper, '192.0.2.41', 'AI巡检').text()).toBe('AI巡检');

    await actionByText(wrapper, '192.0.2.41', 'AI巡检').trigger('click');
    await wrapper.findAll('.ai-menu-item')[0].trigger('click');
    const reliabilityItem = wrapper.findAll('.ai-menu-item').find((item) => item.text().includes('可靠性'));
    expect(reliabilityItem).toBeDefined();
    await reliabilityItem!.trigger('click');
    await flushPromises();
    expect(api.saveCollectEnvConfigs).toHaveBeenLastCalledWith([{
      env_key: 'cluster-192.0.2.41',
      env_ip: '192.0.2.41',
      csc_codex_reliability_enabled: 1,
    }]);
    expect(actionByText(wrapper, '192.0.2.41', 'AI巡检').text()).toBe('AI巡检(CSC-Codex可靠性)');
  });

  it('仅 legacy 通道启用时按钮显示旧提示文案与 title', async () => {
    api.getOpsEnvList.mockResolvedValue([
      cloneEnv({ csc_stability_enabled: 1, testclaw_stability_enabled: 0 }),
    ]);
    const wrapper = await mountTab();
    const aiButton = actionByText(wrapper, '192.0.2.41', 'AI巡检');
    expect(aiButton.text()).toBe('AI巡检(旧通道已停用:CSC稳定性)');
    expect(aiButton.attributes('title')).toBe(LEGACY_AI_HINT);
  });

  it('点击外部关闭浮层，卸载时移除 document 监听', async () => {
    const wrapper = await mountTab();
    await actionByText(wrapper, '192.0.2.41', 'AI巡检').trigger('click');
    expect(wrapper.find('.ai-config-menu').exists()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await nextTick();
    expect(wrapper.find('.ai-config-menu').exists()).toBe(false);

    await actionByText(wrapper, '192.0.2.41', 'AI巡检').trigger('click');
    await new Promise((resolve) => setTimeout(resolve, 0));
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    release(wrapper);
    expect(removeSpy).toHaveBeenCalledWith('click', expect.any(Function));
  });
});

describe('OpsConfigTab 竞态与卸载', () => {
  it('刷新期间旧请求后返回不覆盖新数据', async () => {
    let resolveFirst: (envs: OpsEnvRow[]) => void = () => {};
    api.getOpsEnvList.mockImplementationOnce(() => new Promise<OpsEnvRow[]>((resolve) => {
      resolveFirst = resolve;
    }));
    const wrapper = await mountTab();
    expect(wrapper.text()).toContain('加载中');

    const vm = wrapper.vm as unknown as { refresh: () => Promise<void> };
    const refreshPromise = vm.refresh();
    await flushPromises();
    expect(wrapper.text()).not.toContain('加载中');
    expect(wrapper.find('tbody').text()).toContain('192.0.2.42');

    resolveFirst([cloneEnv({ env_key: 'cluster-192.0.2.99', cluster_ip: '192.0.2.99', env_ip: '192.0.2.99' })]);
    await refreshPromise;
    await flushPromises();
    expect(wrapper.text()).not.toContain('192.0.2.99');
    expect(wrapper.find('tbody').text()).toContain('192.0.2.42');
  });

  it('卸载后旧请求返回不再写回状态', async () => {
    let resolvePending: (envs: OpsEnvRow[]) => void = () => {};
    api.getOpsEnvList.mockImplementationOnce(() => new Promise<OpsEnvRow[]>((resolve) => {
      resolvePending = resolve;
    }));
    const wrapper = await mountTab();
    expect(wrapper.text()).toContain('加载中');
    release(wrapper);

    resolvePending([cloneEnv()]);
    await flushPromises();
    expect(wrapper.find('#ops-overview-toolbar').exists()).toBe(false);
    expect(toast).not.toHaveBeenCalled();
  });
});
