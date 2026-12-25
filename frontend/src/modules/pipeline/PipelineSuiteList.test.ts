import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount, type DOMWrapper, type VueWrapper } from '@vue/test-utils';
import type { PropType, VNodeChild } from 'vue';
import PipelineSuiteList from './PipelineSuiteList.vue';
import type { SuiteRow } from './pipelineSuiteModel';
import { closePipelineDetailModal, pipelineDetailModal } from './pipelineModals';

enableAutoUnmount(afterEach);

interface SuiteListExpose {
  load: (force?: boolean) => Promise<void>;
  reload: (page?: number, force?: boolean) => Promise<void>;
  applyEnvFilter: (envIp: string) => void;
  exitBatchMode: () => void;
  closeBatchEditModal: () => void;
  isBatchMode: () => boolean;
}

interface ColumnStub {
  type?: string;
  key?: string;
  title?: string;
  width?: number;
  align?: string;
  render?: (row: Record<string, unknown>, index: number) => VNodeChild;
  renderExpand?: (row: Record<string, unknown>, index: number) => VNodeChild;
}

interface SelectOptionStub {
  label: string;
  value: string;
}

const apiMocks = vi.hoisted(() => ({
  getPipelines: vi.fn(),
  getPipelineById: vi.fn(),
  getTestScenes: vi.fn(),
  batchEditPipelines: vi.fn(),
  batchMovePipelines: vi.fn(),
  getCrhProductTree: vi.fn(),
  getCrhPipelineTree: vi.fn(),
  getPipelineExecutors: vi.fn(),
  getPipelineCrhTimedTasks: vi.fn(),
  legacyErrorText: vi.fn((body: unknown) => String(body)),
}));

vi.mock('../../api/pipeline', () => apiMocks);

vi.mock('./SceneTimedTaskCard.vue', () => ({
  default: {
    name: 'SceneTimedTaskCardStub',
    template: '<div class="timed-task-card-stub" />',
  },
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h, inject, provide } = await import('vue');
  const radioGroupKey = 'radio-group-stub';
  return {
    NButton: defineComponent({
      props: ['type', 'disabled', 'loading', 'secondary', 'size', 'quaternary'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              class: 'n-button-stub',
              disabled: Boolean(props.disabled),
              onClick: () => emit('click'),
            },
            slots.default?.(),
          );
      },
    }),
    NAlert: defineComponent({
      props: ['type', 'title'],
      setup(props, { slots }) {
        return () =>
          h('div', { class: 'n-alert-stub' }, [
            h('div', { class: 'n-alert-title' }, props.title ?? ''),
            h('div', { class: 'n-alert-body' }, slots.default?.()),
          ]);
      },
    }),
    NInput: defineComponent({
      props: {
        value: { type: String, default: '' },
        placeholder: { type: String, default: '' },
        type: { type: String, default: 'text' },
        rows: { type: Number, default: undefined },
        clearable: { type: Boolean, default: false },
      },
      emits: ['update:value'],
      setup(props, { emit }) {
        return () => {
          const attrs = {
            class: 'n-input-stub',
            value: props.value,
            placeholder: props.placeholder,
            onInput: (event: Event) =>
              emit('update:value', (event.target as HTMLInputElement).value),
          };
          if (props.type === 'textarea') {
            return h('textarea', attrs);
          }
          return h('input', attrs);
        };
      },
    }),
    NInputNumber: defineComponent({
      props: {
        value: { type: Number, default: null },
      },
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h('input', {
            class: 'n-input-number-stub',
            type: 'number',
            value: props.value ?? '',
            onInput: (event: Event) => {
              const raw = (event.target as HTMLInputElement).value;
              emit('update:value', raw === '' ? null : Number(raw));
            },
          });
      },
    }),
    NSelect: defineComponent({
      props: {
        value: { type: String, default: '' },
        options: {
          type: Array as PropType<SelectOptionStub[]>,
          default: () => [],
        },
      },
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h(
            'select',
            {
              class: 'n-select-stub',
              value: props.value,
              onChange: (event: Event) =>
                emit('update:value', (event.target as HTMLSelectElement).value),
            },
            props.options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
          );
      },
    }),
    NCheckbox: defineComponent({
      props: ['checked'],
      emits: ['update:checked'],
      setup(props, { slots, emit }) {
        return () =>
          h('label', { class: 'n-checkbox-stub' }, [
            h('input', {
              type: 'checkbox',
              checked: Boolean(props.checked),
              onChange: (event: Event) =>
                emit('update:checked', (event.target as HTMLInputElement).checked),
            }),
            slots.default?.(),
          ]);
      },
    }),
    NPopover: defineComponent({
      props: ['trigger', 'placement'],
      setup(_props, { slots }) {
        return () =>
          h('div', { class: 'n-popover-stub' }, [
            h('div', { class: 'n-popover-trigger' }, slots.trigger?.()),
            h('div', { class: 'n-popover-content' }, slots.default?.()),
          ]);
      },
    }),
    NModal: defineComponent({
      props: ['show', 'preset', 'maskClosable'],
      emits: ['update:show'],
      setup(props, { slots }) {
        return () =>
          props.show
            ? h('div', { class: 'n-modal-stub' }, [slots.default?.(), slots.footer?.()])
            : null;
      },
    }),
    NRadioGroup: defineComponent({
      props: { value: { type: String, default: '' } },
      emits: ['update:value'],
      setup(props, { slots, emit }) {
        provide(radioGroupKey, {
          isChecked: (value: string) => props.value === value,
          select: (value: string) => emit('update:value', value),
        });
        return () => h('div', { class: 'n-radio-group-stub' }, slots.default?.());
      },
    }),
    NRadio: defineComponent({
      props: { value: { type: String, default: '' } },
      setup(props, { slots }) {
        const group = inject<{ isChecked: (v: string) => boolean; select: (v: string) => void } | null>(
          radioGroupKey,
          null,
        );
        return () =>
          h('label', { class: 'n-radio-stub' }, [
            h('input', {
              type: 'radio',
              value: props.value,
              checked: group ? group.isChecked(props.value) : false,
              onChange: () => {
                if (group) group.select(props.value);
              },
            }),
            slots.default?.(),
          ]);
      },
    }),
    NDataTable: defineComponent({
      props: {
        columns: { type: Array as PropType<ColumnStub[]>, default: () => [] },
        data: { type: Array as PropType<Array<Record<string, unknown>>>, default: () => [] },
        rowKey: { type: Function as PropType<(row: Record<string, unknown>) => string>, default: undefined },
        pagination: { type: [Boolean, Object], default: undefined },
        size: { type: String, default: 'medium' },
      },
      setup(props) {
        return () => {
          const renderColumns = props.columns.filter((column) => column.type !== 'expand');
          const expandColumn = props.columns.find((column) => column.type === 'expand');
          return h('div', { class: 'n-data-table-stub' }, [
            h(
              'div',
              { class: 'n-data-table-headers' },
              renderColumns.map((column) =>
                h('span', { key: column.key, class: `head-${column.key}` }, column.title ?? ''),
              ),
            ),
            ...props.data.flatMap((row, index) => {
              const key = props.rowKey ? props.rowKey(row) : '';
              const cells = h('div', { class: 'n-data-table-row', key, 'data-row-key': key }, [
                ...renderColumns.map((column) =>
                  h('div', { class: `cell-${column.key}`, key: column.key ?? 'cell' }, [
                    column.render ? column.render(row, index) : String(row[column.key ?? ''] ?? ''),
                  ]),
                ),
              ]);
              if (!expandColumn?.renderExpand) return [cells];
              return [
                cells,
                h('div', { class: 'n-data-table-expand', key: `${key}-expand` }, [
                  expandColumn.renderExpand(row, index),
                ]),
              ];
            }),
          ]);
        };
      },
    }),
  };
});

const toastSpy = vi.fn();
const goSpy = vi.fn();
let openSpy: ReturnType<typeof vi.fn>;
let confirmSpy: ReturnType<typeof vi.fn>;
let extraHosts: HTMLElement[] = [];

const rowA: SuiteRow = {
  id: 11,
  pipeline_id: 'qa-first',
  name: '清单流水线 A',
  version: '1.0',
  env_version: '192.0.2.10',
  status: '失败',
  tester: '张三',
};
const rowB: SuiteRow = {
  id: 12,
  pipeline_id: 'qa-second',
  name: '清单流水线 B',
  version: '1.0',
  env_version: '192.0.2.20',
  status: '已完成',
  tester: '李四',
};

function makeRow(overrides: Partial<SuiteRow> = {}): SuiteRow {
  return {
    id: 1,
    pipeline_id: 'p-1',
    name: '流水线 1',
    version: '1.0',
    env_version: '192.0.2.1',
    ...overrides,
  };
}

function suiteVm(wrapper: VueWrapper): SuiteListExpose {
  return wrapper.vm as unknown as SuiteListExpose;
}

function buttonByText(wrapper: { findAll: (selector: string) => DOMWrapper<Element>[] }, text: string) {
  const found = wrapper.findAll('button').find((button) => button.text().trim() === text);
  if (!found) throw new Error(`未找到按钮: ${text}`);
  return found;
}

function modalButton(modal: DOMWrapper<Element>, text: string): DOMWrapper<Element> {
  const found = modal.findAll('button').find((button) => button.text().trim() === text);
  if (!found) throw new Error(`面板中未找到按钮: ${text}`);
  return found;
}

function appendBatchEnvHost(): HTMLElement {
  const host = document.createElement('div');
  host.innerHTML = pipelineDetailModal.bodyHtml;
  document.body.appendChild(host);
  extraHosts.push(host);
  return host;
}

function click(el: Element | null): void {
  if (!el) throw new Error('未找到待点击元素');
  el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
}

async function mountLoaded(rows: SuiteRow[] = [rowA, rowB]): Promise<VueWrapper> {
  apiMocks.getPipelines.mockResolvedValue({ data: rows });
  const wrapper = mount(PipelineSuiteList);
  await flushPromises();
  return wrapper;
}

async function enterBatchAndOpenModal(wrapper: VueWrapper): Promise<DOMWrapper<Element>> {
  await buttonByText(wrapper, '批量编辑').trigger('click');
  await wrapper.findAll('.batch-row-cb')[0].setValue(true);
  await buttonByText(wrapper, '批量操作').trigger('click');
  const modal = wrapper.find('#batch-edit-modal');
  expect(modal.exists()).toBe(true);
  return modal;
}

beforeEach(() => {
  vi.resetAllMocks();
  apiMocks.legacyErrorText.mockImplementation((body: unknown) => String(body));
  closePipelineDetailModal();
  window.localStorage.clear();
  window.testSuiteSuiteAllData = undefined;
  window.showToast = toastSpy as unknown as typeof window.showToast;
  window.ConsoleRouter = {
    go: goSpy,
    replaceTab: vi.fn(),
  } as unknown as typeof window.ConsoleRouter;
  openSpy = vi.fn(() => null);
  window.open = openSpy as unknown as typeof window.open;
  confirmSpy = vi.fn(() => true);
  window.confirm = confirmSpy as unknown as typeof window.confirm;
  apiMocks.getPipelines.mockResolvedValue({ data: [rowA, rowB] });
  apiMocks.getTestScenes.mockResolvedValue({ data: [] });
  apiMocks.getPipelineById.mockResolvedValue({});
  apiMocks.batchEditPipelines.mockResolvedValue({ success: [{ id: 11 }], failed: [] });
  apiMocks.batchMovePipelines.mockResolvedValue({ success: [{ id: 11 }], failed: [] });
  apiMocks.getCrhProductTree.mockResolvedValue({ code: 0, data: [{ name: 'HCI', versions: ['1.0'] }] });
  apiMocks.getCrhPipelineTree.mockResolvedValue({ data: [] });
  apiMocks.getPipelineExecutors.mockResolvedValue({ success: true, data: [] });
  apiMocks.getPipelineCrhTimedTasks.mockResolvedValue({ data: { timed_tasks: [] } });
});

afterEach(() => {
  for (const host of extraHosts) host.remove();
  extraHosts = [];
});

describe('PipelineSuiteList 列表与筛选', () => {
  it('首次加载拉取全部流水线并渲染名称、版本与环境', async () => {
    const wrapper = await mountLoaded();
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(1);
    expect(apiMocks.getPipelines).toHaveBeenCalledWith({ page: 1, limit: 200 });
    const text = wrapper.find('#ts-suite-table-container').text();
    expect(text).toContain('清单流水线 A');
    expect(text).toContain('清单流水线 B');
    expect(text).toContain('1.0');
    expect(text).toContain('192.0.2.10');
    expect(Array.isArray(window.testSuiteSuiteAllData)).toBe(true);
    expect(window.testSuiteSuiteAllData).toHaveLength(2);
    expect(wrapper.findAll('.n-data-table-row')).toHaveLength(2);
  });

  it('展开行按基本信息和运行配置分组展示明细', async () => {
    const wrapper = await mountLoaded();
    const expand = wrapper.find('.n-data-table-expand');
    const groups = expand.findAll('.suite-expand-group');
    expect(groups.map((group) => group.find('.suite-expand-group-title').text())).toEqual([
      '基本信息',
      '仓库与分支',
      '运行配置',
    ]);
    const basic = groups[0];
    expect(basic.text()).toContain('流水线ID');
    expect(basic.text()).toContain('qa-first');
    expect(basic.find('.suite-expand-item--full').text()).toContain('描述');
    const config = groups[2];
    expect(config.text()).toContain('环境');
    expect(config.text()).toContain('192.0.2.10');
    expect(expand.findAll('.suite-expand-grid')).toHaveLength(3);
  });

  it('再次调用 load 不会重复请求，force 时重新拉取并更新全局数据', async () => {
    const wrapper = await mountLoaded();
    const vm = suiteVm(wrapper);
    await vm.load();
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(1);
    apiMocks.getPipelines.mockResolvedValue({ data: [rowB] });
    await vm.load(true);
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
    expect(window.testSuiteSuiteAllData).toHaveLength(1);
    expect(wrapper.find('#ts-suite-table-container').text()).not.toContain('清单流水线 A');
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 B');
  });

  it('第一页满 200 条时继续翻页拉全量', async () => {
    const firstPage = Array.from({ length: 200 }, (_, index) =>
      makeRow({ id: index + 1, pipeline_id: `p-${index + 1}`, name: `流水线 ${index + 1}` }),
    );
    apiMocks.getPipelines
      .mockResolvedValueOnce({ data: firstPage })
      .mockResolvedValueOnce({ data: [makeRow({ id: 201, pipeline_id: 'p-201', name: '最后一页流水线' })] });
    const wrapper = mount(PipelineSuiteList);
    await flushPromises();
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
    expect(apiMocks.getPipelines).toHaveBeenNthCalledWith(1, { page: 1, limit: 200 });
    expect(apiMocks.getPipelines).toHaveBeenNthCalledWith(2, { page: 2, limit: 200 });
    expect(window.testSuiteSuiteAllData).toHaveLength(201);
    expect(wrapper.find('.suite-page-info').text()).toBe('第 1 / 11 页 · 共 201 条');
  });

  it('没有数据时显示空态', async () => {
    const wrapper = await mountLoaded([]);
    expect(wrapper.find('.suite-empty').text()).toBe('暂无流水线数据');
    expect(wrapper.findAll('.n-data-table-row')).toHaveLength(0);
  });

  it('加载失败显示错误信息，点击重试后恢复列表', async () => {
    apiMocks.getPipelines.mockRejectedValueOnce(new Error('网络错误'));
    const wrapper = mount(PipelineSuiteList);
    await flushPromises();
    expect(wrapper.find('.n-alert-stub').text()).toContain('加载失败: 网络错误');
    expect(wrapper.find('.suite-empty').text()).toBe('加载失败，请重试');
    await buttonByText(wrapper, '重试').trigger('click');
    await flushPromises();
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
    expect(wrapper.find('.n-alert-stub').exists()).toBe(false);
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 A');
  });

  it('applyEnvFilter 替换环境筛选并只显示匹配流水线', async () => {
    const wrapper = await mountLoaded();
    const vm = suiteVm(wrapper);
    vm.applyEnvFilter('192.0.2.20');
    await flushPromises();
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 B');
    expect(wrapper.find('#ts-suite-table-container').text()).not.toContain('清单流水线 A');
    expect(wrapper.find('input[aria-label="环境过滤"]').element).toHaveProperty('value', '192.0.2.20');
    vm.applyEnvFilter('192.0.2.10');
    await flushPromises();
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 A');
    expect(wrapper.find('#ts-suite-table-container').text()).not.toContain('清单流水线 B');
  });

  it('数据未加载时 applyEnvFilter 会先加载再应用筛选', async () => {
    apiMocks.getPipelines.mockRejectedValueOnce(new Error('离线'));
    const wrapper = mount(PipelineSuiteList);
    await flushPromises();
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('.suite-empty').text()).toBe('加载失败，请重试');
    apiMocks.getPipelines.mockResolvedValue({ data: [rowA, rowB] });
    suiteVm(wrapper).applyEnvFilter('192.0.2.20');
    await flushPromises();
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 B');
    expect(wrapper.find('#ts-suite-table-container').text()).not.toContain('清单流水线 A');
  });

  it('环境输入框、状态与关键词筛选生效，重置后恢复全部', async () => {
    const wrapper = await mountLoaded();
    await wrapper.find('input[aria-label="环境过滤"]').setValue('192.0.2.20');
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 B');
    expect(wrapper.find('#ts-suite-table-container').text()).not.toContain('清单流水线 A');
    await buttonByText(wrapper, '重置筛选').trigger('click');
    expect(wrapper.findAll('.n-data-table-row')).toHaveLength(2);

    await wrapper.find('select[aria-label="状态筛选"]').setValue('失败');
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 A');
    expect(wrapper.find('#ts-suite-table-container').text()).not.toContain('清单流水线 B');
    await buttonByText(wrapper, '重置筛选').trigger('click');

    await wrapper.find('input[aria-label="关键词搜索"]').setValue('B');
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 B');
    expect(wrapper.find('#ts-suite-table-container').text()).not.toContain('清单流水线 A');
  });

  it('场景筛选按场景内 pipeline_id 过滤', async () => {
    apiMocks.getTestScenes.mockResolvedValue({
      data: [{ id: 1, name: '验收测试场景', pipelines: [{ pipeline_id: 'qa-first' }] }],
    });
    const wrapper = await mountLoaded();
    const select = wrapper.find('select[aria-label="场景筛选"]');
    expect(select.text()).toContain('全部场景');
    expect(select.text()).toContain('验收测试场景');
    await select.setValue('1');
    expect(wrapper.find('#ts-suite-table-container').text()).toContain('清单流水线 A');
    expect(wrapper.find('#ts-suite-table-container').text()).not.toContain('清单流水线 B');
    expect(wrapper.find('.n-data-table-row').exists()).toBe(true);
    await select.setValue('');
    expect(wrapper.findAll('.n-data-table-row')).toHaveLength(2);
  });

  it('分页按钮切换页码并显示页码信息', async () => {
    const rows = Array.from({ length: 25 }, (_, index) =>
      makeRow({
        id: index + 1,
        pipeline_id: `p-${index + 1}`,
        name: `流水线 ${index + 1}`,
        env_version: `192.0.2.${index + 1}`,
      }),
    );
    const wrapper = await mountLoaded(rows);
    expect(wrapper.find('.suite-page-info').text()).toBe('第 1 / 2 页 · 共 25 条');
    expect(wrapper.findAll('.n-data-table-row')).toHaveLength(20);
    expect(wrapper.find('[data-row-key="1"]').exists()).toBe(true);
    expect(wrapper.find('[data-row-key="21"]').exists()).toBe(false);
    await buttonByText(wrapper, '下一页').trigger('click');
    expect(wrapper.find('.suite-page-info').text()).toBe('第 2 / 2 页 · 共 25 条');
    expect(wrapper.find('[data-row-key="21"]').exists()).toBe(true);
    expect(wrapper.find('[data-row-key="1"]').exists()).toBe(false);
    expect(wrapper.findAll('.n-data-table-row')).toHaveLength(5);
    await buttonByText(wrapper, '上一页').trigger('click');
    expect(wrapper.find('.suite-page-info').text()).toBe('第 1 / 2 页 · 共 25 条');
  });

  it('从 localStorage 的 test-suite-columns 恢复可见列', async () => {
    window.localStorage.setItem('test-suite-columns', JSON.stringify(['name', 'version', 'actions']));
    const wrapper = await mountLoaded();
    const headers = wrapper.find('.n-data-table-headers').text();
    expect(headers).toContain('测试套名称');
    expect(headers).toContain('版本');
    expect(headers).toContain('操作');
    expect(headers).not.toContain('定时任务');
    expect(headers).not.toContain('环境');
  });

  it('卸载时若全局数组仍指向自己的数据则清空', async () => {
    const wrapper = await mountLoaded();
    expect(window.testSuiteSuiteAllData).toHaveLength(2);
    wrapper.unmount();
    expect(window.testSuiteSuiteAllData).toEqual([]);
  });
});

describe('PipelineSuiteList 批量模式', () => {
  it('进入批量模式显示原生复选框与已选数量，退出后清空', async () => {
    const wrapper = await mountLoaded();
    expect(wrapper.findAll('.batch-row-cb')).toHaveLength(0);
    await buttonByText(wrapper, '批量编辑').trigger('click');
    const checkboxes = wrapper.findAll('.batch-row-cb');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].attributes('type')).toBe('checkbox');
    expect(wrapper.find('#batch-selected-count').text()).toBe('已选 0 条');
    await checkboxes[0].setValue(true);
    expect(wrapper.find('#batch-selected-count').text()).toBe('已选 1 条');
    await wrapper.findAll('.batch-row-cb')[1].setValue(true);
    expect(wrapper.find('#batch-selected-count').text()).toBe('已选 2 条');
    await wrapper.findAll('.batch-row-cb')[0].setValue(false);
    expect(wrapper.find('#batch-selected-count').text()).toBe('已选 1 条');
    const envButtons = wrapper.findAll('button').filter((button) => button.text().trim() === '批量改环境');
    expect(envButtons).toHaveLength(1);
    expect(wrapper.findAll('button').some((button) => button.text().trim() === '批量操作')).toBe(true);
    await buttonByText(wrapper, '退出批量').trigger('click');
    expect(wrapper.findAll('.batch-row-cb')).toHaveLength(0);
    expect(wrapper.findAll('button').some((button) => button.text().trim() === '批量操作')).toBe(false);
    expect(suiteVm(wrapper).isBatchMode()).toBe(false);
  });

  it('未勾选点击批量操作提示错误，勾选后打开分组面板并可关闭', async () => {
    const wrapper = await mountLoaded();
    await buttonByText(wrapper, '批量编辑').trigger('click');
    await buttonByText(wrapper, '批量操作').trigger('click');
    expect(toastSpy).toHaveBeenCalledWith('请先选择至少一条流水线', 'error');
    expect(wrapper.find('#batch-edit-modal').exists()).toBe(false);

    await wrapper.findAll('.batch-row-cb')[0].setValue(true);
    await buttonByText(wrapper, '批量操作').trigger('click');
    const modal = wrapper.find('#batch-edit-modal');
    expect(modal.exists()).toBe(true);
    expect(wrapper.find('#batch-edit-modal-title').text()).toBe('批量编辑');
    const modalText = modal.text();
    expect(modalText).toContain('基础信息');
    expect(modalText).toContain('执行与调度');
    expect(modalText).toContain('环境与路径');
    for (const label of [
      '修改测试人员',
      '修改ecloud分支',
      '修改epoch分支',
      '修改用例目录',
      '批量启用/禁用',
      '批量修改并发数',
      '超时自动禁用',
      '修改执行机标签',
      '修改定时任务',
      '批量改环境',
      '删除环境定时任务',
      '移动流水线路径',
    ]) {
      expect(modalText).toContain(label);
    }

    suiteVm(wrapper).closeBatchEditModal();
    await flushPromises();
    expect(wrapper.find('#batch-edit-modal').exists()).toBe(false);
    expect(suiteVm(wrapper).isBatchMode()).toBe(true);
  });

  it('批量改环境打开 #detail-modal 内容并提交 add_env', async () => {
    const wrapper = await mountLoaded();
    await buttonByText(wrapper, '批量编辑').trigger('click');
    await wrapper.findAll('.batch-row-cb')[0].setValue(true);
    await buttonByText(wrapper, '批量改环境').trigger('click');
    expect(pipelineDetailModal.show).toBe(true);
    expect(pipelineDetailModal.title).toBe('批量改环境');
    expect(pipelineDetailModal.bodyHtml).toContain('id="batch-env-action"');
    expect(pipelineDetailModal.bodyHtml).toContain('id="batch-env-ips"');
    expect(pipelineDetailModal.bodyHtml).toContain('已勾选的流水线（1 条）');

    const host = appendBatchEnvHost();
    const selectedRadio = host.querySelector('input[name="batch-env-scope"][value="selected"]') as HTMLInputElement;
    expect(selectedRadio.checked).toBe(true);
    expect(selectedRadio.disabled).toBe(false);
    (host.querySelector('#batch-env-action') as HTMLSelectElement).value = 'add';
    (host.querySelector('#batch-env-ips') as HTMLTextAreaElement).value = '192.0.2.30';
    click(host.querySelector('[data-batch-env-submit]'));
    await flushPromises();
    expect(apiMocks.batchEditPipelines).toHaveBeenCalledWith({
      pipeline_ids: [11],
      action: 'add_env',
      values: ['192.0.2.30'],
    });
    expect(toastSpy).toHaveBeenCalledWith('添加环境: 成功 1 条，失败 0 条', 'success');
    expect(pipelineDetailModal.show).toBe(false);
    expect(wrapper.findAll('.batch-row-cb')).toHaveLength(0);
    expect(suiteVm(wrapper).isBatchMode()).toBe(false);
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
    expect(apiMocks.getPipelines).toHaveBeenLastCalledWith({ page: 1, limit: 200 });

    await buttonByText(wrapper, '批量改环境').trigger('click');
    expect(pipelineDetailModal.show).toBe(true);
    host.innerHTML = pipelineDetailModal.bodyHtml;
    click(host.querySelector('[data-batch-env-cancel]'));
    expect(pipelineDetailModal.show).toBe(false);
  });

  it('批量改环境校验空 IP 与无可操作流水线', async () => {
    const wrapper = await mountLoaded();
    await buttonByText(wrapper, '批量编辑').trigger('click');
    await wrapper.findAll('.batch-row-cb')[0].setValue(true);
    await buttonByText(wrapper, '批量改环境').trigger('click');
    const host = appendBatchEnvHost();
    click(host.querySelector('[data-batch-env-submit]'));
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('请输入有效的环境 IP', 'error');
    expect(apiMocks.batchEditPipelines).not.toHaveBeenCalled();

    toastSpy.mockClear();
    wrapper.unmount();
    for (const node of extraHosts) node.remove();
    extraHosts = [];
    const emptyWrapper = await mountLoaded([]);
    await buttonByText(emptyWrapper, '批量改环境').trigger('click');
    expect(pipelineDetailModal.bodyHtml).toContain('先点「批量编辑」勾选流水线');
    expect(pipelineDetailModal.bodyHtml).toContain('name="batch-env-scope" value="all" checked');
    expect(pipelineDetailModal.bodyHtml).toContain('disabled');
    host.innerHTML = pipelineDetailModal.bodyHtml;
    const emptyHost = appendBatchEnvHost();
    (emptyHost.querySelector('#batch-env-ips') as HTMLTextAreaElement).value = '192.0.2.30';
    click(emptyHost.querySelector('[data-batch-env-submit]'));
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('没有可操作的流水线', 'error');
    expect(apiMocks.batchEditPipelines).not.toHaveBeenCalled();
  });
});

describe('PipelineSuiteList 行操作', () => {
  it('详情按钮拉取流水线详情并以接口数据合并展示', async () => {
    const wrapper = await mountLoaded();
    apiMocks.getPipelineById.mockResolvedValue({ id: 11, tester: '接口责任人', name: '' });
    const row = wrapper.find('[data-row-key="11"]');
    const detailButton = row.findAll('button').find((button) => button.text().trim() === '详情');
    await detailButton?.trigger('click');
    await flushPromises();
    expect(apiMocks.getPipelineById).toHaveBeenCalledWith(11);
    expect(pipelineDetailModal.show).toBe(true);
    expect(pipelineDetailModal.title).toBe('清单流水线 A');
    expect(pipelineDetailModal.bodyHtml).toContain('<label>流水线ID</label><span>qa-first</span>');
    expect(pipelineDetailModal.bodyHtml).toContain('<label>责任人</label><span>接口责任人</span>');
  });

  it('详情接口失败时使用缓存行兜底', async () => {
    const wrapper = await mountLoaded();
    apiMocks.getPipelineById.mockRejectedValue(new Error('接口失败'));
    const row = wrapper.find('[data-row-key="12"]');
    await row.findAll('button').find((button) => button.text().trim() === '详情')?.trigger('click');
    await flushPromises();
    expect(pipelineDetailModal.show).toBe(true);
    expect(pipelineDetailModal.title).toBe('清单流水线 B');
    expect(pipelineDetailModal.bodyHtml).toContain('192.0.2.20');
  });

  it('失败分析跳转 pipeline-detail，缺失流水线ID时提示错误', async () => {
    const wrapper = await mountLoaded();
    const row = wrapper.find('[data-row-key="11"]');
    await row.findAll('button').find((button) => button.text().trim() === '失败分析')?.trigger('click');
    expect(goSpy).toHaveBeenCalledWith('pipeline-detail', { pipeline_id: 'qa-first' });

    goSpy.mockClear();
    const noIdRow = makeRow({ id: 21, pipeline_id: '', name: '无ID流水线' });
    const wrapper2 = await mountLoaded([noIdRow]);
    const row2 = wrapper2.find('[data-row-key="21"]');
    await row2.findAll('button').find((button) => button.text().trim() === '失败分析')?.trigger('click');
    expect(toastSpy).toHaveBeenCalledWith('缺少流水线ID', 'error');
    expect(goSpy).not.toHaveBeenCalled();
  });

  it('查看按钮在新窗口打开 CRH 外链', async () => {
    const wrapper = await mountLoaded();
    const row = wrapper.find('[data-row-key="11"]');
    const viewButton = row.findAll('button').find((button) => button.text().trim() === '查看');
    expect(viewButton).toBeTruthy();
    await viewButton?.trigger('click');
    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining('id=qa-first'),
      '_blank',
      'noopener,noreferrer',
    );
    expect(String(openSpy.mock.calls[0]?.[0])).toContain('crh.sangfor.com');
  });

  it('reload 传入页码并强制重新加载', async () => {
    const wrapper = await mountLoaded();
    await suiteVm(wrapper).reload(2, true);
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
    expect(apiMocks.getPipelines).toHaveBeenLastCalledWith({ page: 1, limit: 200 });
  });
});

describe('PipelineSuiteList 批量动作提交', () => {
  it('批量禁用提交 update_active，成功后关闭面板、退出批量并刷新列表', async () => {
    const wrapper = await mountLoaded();
    const modal = await enterBatchAndOpenModal(wrapper);
    await modalButton(modal, '批量启用/禁用').trigger('click');
    await modal.find('input[type="radio"][value="disable"]').setValue(true);
    await modalButton(modal, '提交').trigger('click');
    await flushPromises();
    expect(apiMocks.batchEditPipelines).toHaveBeenCalledWith(
      {
        pipeline_ids: [11],
        action: 'update_active',
        values: 'disable',
      },
      undefined,
    );
    expect(toastSpy).toHaveBeenCalledWith('成功 1 条，失败 0 条', 'success');
    expect(wrapper.find('#batch-edit-modal').exists()).toBe(false);
    expect(wrapper.findAll('.batch-row-cb')).toHaveLength(0);
    expect(suiteVm(wrapper).isBatchMode()).toBe(false);
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
  });

  it('批量添加测试人员提交 add_tester 并按换行拆分姓名', async () => {
    const wrapper = await mountLoaded();
    const modal = await enterBatchAndOpenModal(wrapper);
    await modalButton(modal, '修改测试人员').trigger('click');
    const textarea = modal.find('textarea');
    expect(textarea.exists()).toBe(true);
    await textarea.setValue('张三\n李四');
    await modalButton(modal, '提交').trigger('click');
    await flushPromises();
    expect(apiMocks.batchEditPipelines).toHaveBeenCalledWith(
      {
        pipeline_ids: [11],
        action: 'add_tester',
        values: ['张三', '李四'],
      },
      undefined,
    );
    expect(toastSpy).toHaveBeenCalledWith('成功 1 条，失败 0 条', 'success');
    expect(wrapper.find('#batch-edit-modal').exists()).toBe(false);
  });

  it('测试人员为空时提示且不提交', async () => {
    const wrapper = await mountLoaded();
    const modal = await enterBatchAndOpenModal(wrapper);
    await modalButton(modal, '修改测试人员').trigger('click');
    await modalButton(modal, '提交').trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('请输入至少一个测试人员姓名', 'error');
    expect(apiMocks.batchEditPipelines).not.toHaveBeenCalled();
    expect(wrapper.find('#batch-edit-modal').exists()).toBe(true);
  });

  it('移动流水线路径加载产品与目录树并提交 batchMovePipelines', async () => {
    apiMocks.getCrhPipelineTree.mockResolvedValue({
      data: [{ id: 'n1', name: '目录A', leaf: true, child: [] }],
    });
    const wrapper = await mountLoaded();
    const modal = await enterBatchAndOpenModal(wrapper);
    await modalButton(modal, '移动流水线路径').trigger('click');
    await flushPromises();
    expect(apiMocks.getCrhProductTree).toHaveBeenCalledTimes(1);
    expect(apiMocks.getCrhPipelineTree).toHaveBeenCalledWith('HCI', '1.0', expect.any(AbortSignal));
    const tree = modal.find('.batch-move-tree');
    expect(tree.text()).toContain('目录A');
    expect(tree.text()).toContain('(叶子)');
    await tree.find('.batch-move-node').trigger('click');
    expect(modal.text()).toContain('当前选中: 目录A');
    await modalButton(modal, '提交').trigger('click');
    await flushPromises();
    expect(apiMocks.batchMovePipelines).toHaveBeenCalledWith([11], {
      product: 'HCI',
      version: '1.0',
      path: '目录A',
      node_id: 'n1',
    });
    expect(toastSpy).toHaveBeenCalledWith('成功移动 1 条', 'success');
    expect(wrapper.find('#batch-edit-modal').exists()).toBe(false);
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
  });

  it('移动路径未选择目标时提示且不提交', async () => {
    apiMocks.getCrhPipelineTree.mockResolvedValue({
      data: [{ id: 'n1', name: '目录A', leaf: true, child: [] }],
    });
    const wrapper = await mountLoaded();
    const modal = await enterBatchAndOpenModal(wrapper);
    await modalButton(modal, '移动流水线路径').trigger('click');
    await flushPromises();
    await modalButton(modal, '提交').trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('请先选择目标路径', 'error');
    expect(apiMocks.batchMovePipelines).not.toHaveBeenCalled();
  });

  it('批量修改并发数校验范围并提交 update_concurrency', async () => {
    const wrapper = await mountLoaded();
    const modal = await enterBatchAndOpenModal(wrapper);
    await modalButton(modal, '批量修改并发数').trigger('click');
    await modal.find('input.n-input-number-stub').setValue('51');
    await modalButton(modal, '提交').trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('并发数不能超过 50', 'error');
    expect(apiMocks.batchEditPipelines).not.toHaveBeenCalled();
    await modal.find('input.n-input-number-stub').setValue('5');
    await modalButton(modal, '提交').trigger('click');
    await flushPromises();
    expect(apiMocks.batchEditPipelines).toHaveBeenCalledWith(
      {
        pipeline_ids: [11],
        action: 'update_concurrency',
        values: 5,
      },
      undefined,
    );
  });
});

function deferredPromise<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('PipelineSuiteList 并发与状态保护', () => {
  it('批量改环境提交期间重复点击只发起一次请求', async () => {
    const pending = deferredPromise<{ success: Array<{ id: number }>; failed: never[] }>();
    apiMocks.batchEditPipelines.mockReturnValueOnce(pending.promise);
    const wrapper = await mountLoaded();
    await buttonByText(wrapper, '批量编辑').trigger('click');
    await wrapper.findAll('.batch-row-cb')[0].setValue(true);
    await buttonByText(wrapper, '批量改环境').trigger('click');
    const host = appendBatchEnvHost();
    (host.querySelector('#batch-env-action') as HTMLSelectElement).value = 'add';
    (host.querySelector('#batch-env-ips') as HTMLTextAreaElement).value = '192.0.2.30';
    click(host.querySelector('[data-batch-env-submit]'));
    click(host.querySelector('[data-batch-env-submit]'));
    await flushPromises();
    expect(apiMocks.batchEditPipelines).toHaveBeenCalledTimes(1);
    pending.resolve({ success: [{ id: 11 }], failed: [] });
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledTimes(1);
    expect(toastSpy).toHaveBeenCalledWith('添加环境: 成功 1 条，失败 0 条', 'success');
    expect(pipelineDetailModal.show).toBe(false);
    expect(wrapper.findAll('.batch-row-cb')).toHaveLength(0);
  });

  it('强制刷新在已有加载进行中仍会发起新请求并采用最新数据', async () => {
    const firstLoad = deferredPromise<{ data: SuiteRow[] }>();
    apiMocks.getPipelines.mockReset();
    apiMocks.getPipelines.mockReturnValueOnce(firstLoad.promise);
    apiMocks.getPipelines.mockResolvedValue({ data: [rowB] });
    const wrapper = mount(PipelineSuiteList);
    await flushPromises();
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(1);
    await suiteVm(wrapper).load(true);
    expect(apiMocks.getPipelines).toHaveBeenCalledTimes(2);
    firstLoad.resolve({ data: [rowA] });
    await flushPromises();
    expect(wrapper.text()).toContain('清单流水线 B');
    expect(wrapper.text()).not.toContain('清单流水线 A');
  });

  it('列表重新加载后剔除已不存在的已选流水线', async () => {
    const wrapper = await mountLoaded();
    await buttonByText(wrapper, '批量编辑').trigger('click');
    await wrapper.findAll('.batch-row-cb')[0].setValue(true);
    expect(wrapper.find('#batch-selected-count').text()).toContain('已选 1 条');
    apiMocks.getPipelines.mockResolvedValue({ data: [rowB] });
    await suiteVm(wrapper).reload(1, true);
    await flushPromises();
    expect(wrapper.find('#batch-selected-count').text()).toContain('已选 0 条');
  });

  it('连续打开详情时慢响应不覆盖后选中的详情', async () => {
    const detailA = deferredPromise<unknown>();
    const detailB = deferredPromise<unknown>();
    apiMocks.getPipelineById.mockImplementation((id: number) =>
      id === 11 ? detailA.promise : detailB.promise,
    );
    const wrapper = await mountLoaded();
    const buttonA = wrapper.find('[data-row-key="11"]').findAll('button').find((button) => button.text().trim() === '详情');
    const buttonB = wrapper.find('[data-row-key="12"]').findAll('button').find((button) => button.text().trim() === '详情');
    await buttonA!.trigger('click');
    await buttonB!.trigger('click');
    await flushPromises();
    detailB.resolve({ id: 12, tester: '接口责任人B' });
    await flushPromises();
    expect(pipelineDetailModal.title).toBe('清单流水线 B');
    expect(pipelineDetailModal.bodyHtml).toContain('接口责任人B');
    detailA.resolve({ id: 11, tester: '接口责任人A' });
    await flushPromises();
    expect(pipelineDetailModal.title).toBe('清单流水线 B');
    expect(pipelineDetailModal.bodyHtml).not.toContain('接口责任人A');
  });

  it('详情请求返回前卸载页面不会打开全局弹窗', async () => {
    const pending = deferredPromise<unknown>();
    apiMocks.getPipelineById.mockReturnValue(pending.promise);
    const wrapper = await mountLoaded();
    await wrapper
      .find('[data-row-key="11"]')
      .findAll('button')
      .find((button) => button.text().trim() === '详情')!
      .trigger('click');
    wrapper.unmount();
    pending.resolve({ id: 11, tester: '迟到责任人' });
    await flushPromises();
    expect(pipelineDetailModal.show).toBe(false);
  });
});