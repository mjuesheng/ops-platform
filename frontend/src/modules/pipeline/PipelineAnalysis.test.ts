import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VNodeChild } from 'vue';
import PipelineAnalysis from './PipelineAnalysis.vue';

type AnalysisExpose = {
  loadView: (view?: 'failure' | 'env', force?: boolean) => Promise<void>;
  refresh: () => Promise<void>;
  switchView: (view: 'failure' | 'env') => Promise<void>;
  openClassifyModal: (
    id: string | number,
    failureType?: string,
    processStatus?: string,
    rowData?: unknown,
  ) => Promise<void>;
  closeClassifyModal: () => void;
  openBatchClassifyModal: () => Promise<void>;
  closeBatchClassifyModal: () => void;
};

const apiMocks = vi.hoisted(() => ({
  getFailures: vi.fn(),
  getFailuresOverview: vi.fn(),
  getFailuresGroupedByReason: vi.fn(),
  getFailuresByReasons: vi.fn(),
  getFailureCrhOptions: vi.fn(),
  updateFailure: vi.fn(),
  batchMarkFailures: vi.fn(),
  getCasesEnvironments: vi.fn(),
  getTestScenes: vi.fn(),
  getRecentPipelineBuilds: vi.fn(),
  getAnalysisSuites: vi.fn(),
  getBatchBuildSyncProgress: vi.fn(),
  startBatchBuildSync: vi.fn(),
}));

const issueDraftMocks = vi.hoisted(() => ({
  openIssueModal: vi.fn(),
}));

vi.mock('../issues/issueDraft', () => ({ ...issueDraftMocks }));

const {
  getFailures,
  getFailuresOverview,
  getFailuresGroupedByReason,
  getFailuresByReasons,
  getFailureCrhOptions,
  updateFailure,
  batchMarkFailures,
  getCasesEnvironments,
  getTestScenes,
} = apiMocks;

// 组件会调用这两个接口，mock 必须在（通过 apiMocks 对象挂载），但单测暂不直接断言
void apiMocks.getRecentPipelineBuilds;
void apiMocks.getAnalysisSuites;

vi.mock('../../api/pipeline', () => ({ ...apiMocks }));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');

  const NButton = defineComponent({
    name: 'NButton',
    props: {
      type: String,
      size: String,
      secondary: Boolean,
      disabled: Boolean,
      loading: Boolean,
    },
    emits: ['click'],
    setup(props, { slots, emit }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            disabled: props.disabled || props.loading,
            onClick: (event: MouseEvent) => emit('click', event),
          },
          slots.default?.(),
        );
    },
  });

  const NInput = defineComponent({
    name: 'NInput',
    props: {
      value: { type: String, default: '' },
      placeholder: String,
      inputProps: Object,
      size: String,
    },
    emits: ['update:value'],
    setup(props, { emit }) {
      return () => {
        const inputProps = (props.inputProps ?? {}) as Record<string, unknown>;
        return h('input', {
          ...inputProps,
          value: props.value,
          placeholder: props.placeholder,
          onInput: (event: Event) => emit('update:value', (event.target as HTMLInputElement).value),
        });
      };
    },
  });

  const NModal = defineComponent({
    name: 'NModal',
    props: {
      show: Boolean,
      preset: String,
      title: String,
      maskClosable: Boolean,
    },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        props.show
          ? h('div', { class: 'n-modal-stub', role: 'dialog' }, [
              h('div', { class: 'n-modal-title' }, props.title ?? ''),
              slots.default ? slots.default() : null,
              slots.footer ? slots.footer() : null,
            ])
          : null;
    },
  });

  type CellColumn = {
    key?: string;
    type?: string;
    title?: string;
    render?: (row: Record<string, unknown>, index: number) => VNodeChild;
  };

  const NDataTable = defineComponent({
    name: 'NDataTable',
    props: {
      columns: { type: Array, default: () => [] },
      data: { type: Array, default: () => [] },
      rowKey: { type: [Function, String], default: undefined },
      pagination: { type: [Object, Boolean], default: undefined },
      checkedRowKeys: { type: Array, default: () => [] },
    },
    emits: ['update:checked-row-keys', 'update:filters', 'update:sorter'],
    setup(props, { slots, emit }) {
      const keyOf = (row: Record<string, unknown>, index: number): string | number => {
        const rowKey = props.rowKey as ((r: Record<string, unknown>, i: number) => string | number) | string | undefined;
        if (typeof rowKey === 'function') return rowKey(row, index);
        if (typeof rowKey === 'string') return String(row[rowKey] ?? '');
        return index;
      };
      const isChecked = (row: Record<string, unknown>, index: number): boolean => {
        const keys = (props.checkedRowKeys as Array<string | number>).map((key) => String(key));
        return keys.includes(String(keyOf(row, index)));
      };
      const cellsOf = (row: Record<string, unknown>, index: number) =>
        (props.columns as CellColumn[]).map((column) => {
          if (column.type === 'selection') {
            return h('div', { class: 'n-data-table-cell key-selection' }, [
              h('input', {
                type: 'checkbox',
                checked: isChecked(row, index),
                onChange: () => emit('update:checked-row-keys', [keyOf(row, index)]),
              }),
            ]);
          }
          const content = column.render ? column.render(row, index) : String(row[column.key ?? ''] ?? '');
          return h('div', { class: `n-data-table-cell key-${column.key ?? ''}` }, [content]);
        });
      return () => {
        const rows = props.data as Array<Record<string, unknown>>;
        if (rows.length === 0) {
          return h('div', { class: 'n-data-table-stub' }, [
            h('div', { class: 'n-data-table-empty' }, slots.empty ? slots.empty() : '暂无数据'),
          ]);
        }
        return h('div', { class: 'n-data-table-stub' }, [
          h(
            'div',
            { class: 'n-data-table-head' },
            (props.columns as CellColumn[]).map((column) =>
              column.type === 'selection'
                ? h('div', { class: 'n-data-table-th key-selection' })
                : h('div', { class: `n-data-table-th key-${column.key ?? ''}` }, column.title ?? ''),
            ),
          ),
          ...rows.map((row, index) =>
            h('div', { class: 'n-data-table-row', 'data-row-key': String(keyOf(row, index)) }, cellsOf(row, index)),
          ),
        ]);
      };
    },
  });

  const NSelect = defineComponent({
    name: 'NSelect',
    props: {
      value: { type: [String, Number, Array], default: undefined },
      options: { type: Array, default: () => [] },
      multiple: Boolean,
      placeholder: String,
      clearable: Boolean,
      filterable: Boolean,
      disabled: Boolean,
    },
    emits: ['update:value'],
    setup(props, { emit }) {
      return () =>
        h(
          'select',
          {
            class: 'n-select-stub',
            multiple: props.multiple,
            disabled: props.disabled,
            onChange: (event: Event) => {
              const target = event.target as HTMLSelectElement;
              if (props.multiple) {
                const picked = Array.from(target.selectedOptions).map((option) => option.value);
                emit('update:value', picked);
              } else {
                emit('update:value', target.value);
              }
            },
          },
          (props.options as Array<{ label: string; value: string | number }>).map((option) =>
            h('option', { value: String(option.value) }, option.label),
          ),
        );
    },
  });

  const NSpin = defineComponent({
    name: 'NSpin',
    props: { show: Boolean },
    setup(_props, { slots }) {
      return () => h('div', { class: 'n-spin-stub' }, slots.default ? slots.default() : undefined);
    },
  });

  return { NButton, NInput, NModal, NDataTable, NSelect, NSpin };
});

const FAILURE_ROW = {
  id: 31,
  pipeline_id: 'qa-first',
  pipeline_name: '清单流水线 A',
  case_name: '验收失败用例',
  failure_reason: 'QA 连接超时',
  failure_count: 3,
  test_result: 'auto_failed',
  failure_type: '待确认',
};

const OVERVIEW = {
  total: 3,
  unclassified_count: 1,
  unclassified_pct: 33,
  issue_linked_count: 0,
  top_pipeline: { name: '清单流水线 A', count: 3 },
  top_failure_type: { name: '待确认', count: 1 },
};

const SIMILAR_GROUP = {
  failure_reason: 'QA 连接超时',
  group_signature: 'qa-timeout',
  fail_count: 3,
  pipeline_count: 1,
  unhandled_count: 1,
  pipeline_names: ['清单流水线 A'],
  member_reasons: ['QA 连接超时'],
};

const ENV_ROW = {
  case_name: '验收统计用例',
  pipeline_name: '清单流水线 A',
  env_list: '192.0.2.10, 192.0.2.20',
  total_runs: 9,
  pass_count: 7,
  has_success: 1,
};

const CRH_OPTIONS = {
  test_result_options: [
    { value: 'auto_successed', label: '自动化成功' },
    { value: 'auto_failed', label: '自动化失败' },
    { value: 'unexecuted', label: '未执行' },
    { value: 'running', label: '执行中' },
    { value: 'block', label: '阻塞' },
    { value: 'debug_successed', label: '调试成功' },
  ],
  handle_result_options: [
    { value: 'unhandle', label: '未处理' },
    { value: 'handling', label: '处理中' },
  ],
  fail_reason_options: [
    { value: 'product_bug', label: '产品bug', subType: 'tagInput', subKey: 'product_bug' },
    {
      value: 'lack_env',
      label: '缺少环境',
      subType: 'checkbox',
      subKey: 'lack_env',
      subGroups: [{ label: '存储', options: [{ value: 'FC_storage', label: 'FC存储' }] }],
    },
  ],
  blocked_reason_options: [
    { value: 'product_bug', label: '产品bug', subType: 'tagInput', subKey: 'product_bug' },
    { value: 'other', label: '其他', subType: 'textInput' },
  ],
};

const mounted: VueWrapper[] = [];

function mountAnalysis(): { wrapper: VueWrapper; vm: AnalysisExpose } {
  const wrapper = mount(PipelineAnalysis);
  mounted.push(wrapper);
  return { wrapper, vm: wrapper.vm as unknown as AnalysisExpose };
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  vi.clearAllMocks();
  window.showToast = vi.fn();
  getFailuresOverview.mockResolvedValue(OVERVIEW);
  getFailures.mockResolvedValue({ success: true, data: [FAILURE_ROW], total: 1 });
  getFailuresGroupedByReason.mockResolvedValue({ success: true, data: [SIMILAR_GROUP] });
  getFailuresByReasons.mockResolvedValue({ success: true, data: [FAILURE_ROW] });
  getFailureCrhOptions.mockResolvedValue(CRH_OPTIONS);
  updateFailure.mockResolvedValue({ success: true });
  batchMarkFailures.mockResolvedValue({ success: true, updated: 1 });
  getCasesEnvironments.mockResolvedValue({ success: true, data: [ENV_ROW] });
  getTestScenes.mockResolvedValue({ success: true, data: [{ id: 1, name: '验收测试场景' }] });
});

afterEach(() => {
  while (mounted.length > 0) mounted.pop()?.unmount();
  delete window.showToast;
  delete window.testSuiteSwitchTab;
  delete window.switchPage;
});

describe('PipelineAnalysis 失败分析视图', () => {
  it('loadView 加载失败总览、失败列表、场景筛选与批量分类入口', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    expect(getFailuresOverview).toHaveBeenCalledTimes(1);
    expect(getFailures).toHaveBeenCalledWith(
      { page: 1, limit: 10, sort: 'failure_count_desc', group_similar: '1', date_range: 'today' },
      expect.any(AbortSignal),
    );
    expect(getTestScenes).toHaveBeenCalledTimes(1);

    const overview = wrapper.find('#fail-overview-cards').text();
    expect(overview).toContain('失败总次数');
    expect(overview).toContain('已挂 Issue 0 条');
    expect(overview).toContain('待分类');
    expect(overview).toContain('占比 33%');
    expect(overview).toContain('清单流水线 A');

    expect(wrapper.find('#test-suite-count').text()).toBe('共 1 条');
    const container = wrapper.find('#test-suite-table-container');
    expect(container.text()).toContain('验收失败用例');
    expect(container.text()).toContain('QA 连接超时');
    expect(container.findAll('button').filter((button) => button.text() === '批量分类')).toHaveLength(1);

    const sceneSelect = wrapper.find('#fail-scene-filter');
    expect(sceneSelect.text()).toContain('全部场景');
    expect(sceneSelect.text()).toContain('验收测试场景');
    expect(wrapper.find('#test-suite-tab-failure').isVisible()).toBe(true);
    expect(wrapper.find('#test-suite-tab-env').isVisible()).toBe(false);
  });

  it('列表交互：搜索防抖、相似分组、日期与场景筛选都会重新查询', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    const searchInput = wrapper.find('#fail-search-input');
    await searchInput.setValue('连接超时');
    expect(getFailures).toHaveBeenCalledTimes(1);
    await sleep(350);
    await flushPromises();
    expect(getFailures).toHaveBeenCalledTimes(2);
    expect(getFailures).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, failure_reason: '连接超时' }),
      expect.any(AbortSignal),
    );

    const groupCheckbox = wrapper.find('#fail-group-similar');
    await groupCheckbox.setValue(false);
    await flushPromises();
    expect(getFailures).toHaveBeenLastCalledWith(
      expect.objectContaining({ group_similar: '0' }),
      expect.any(AbortSignal),
    );

    await wrapper.find('#fail-date-range').setValue('yesterday');
    await flushPromises();
    expect(getFailures).toHaveBeenLastCalledWith(
      expect.objectContaining({ date_range: 'yesterday' }),
      expect.any(AbortSignal),
    );

    await wrapper.find('#fail-scene-filter').setValue('1');
    await flushPromises();
    expect(getFailures).toHaveBeenLastCalledWith(
      expect.objectContaining({ scene_id: '1', date_range: 'yesterday' }),
      expect.any(AbortSignal),
    );
  });

  it('失败列表接口异常时展示加载失败并清空数据', async () => {
    getFailures.mockResolvedValue({ error: '数据库错误' });
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    expect(wrapper.find('#test-suite-count').text()).toBe('共 0 条');
    expect(wrapper.find('#test-suite-table-container').text()).toContain('加载失败');
    expect(wrapper.find('#test-suite-table-container').text()).not.toContain('验收失败用例');
  });

  it('列表为空时展示暂无数据，总览失败时展示总览加载失败', async () => {
    getFailures.mockResolvedValue({ success: true, data: [], total: 0 });
    getFailuresOverview.mockRejectedValue(new Error('boom'));
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    expect(wrapper.find('#fail-overview-cards').text()).toContain('总览加载失败');
    expect(wrapper.find('#test-suite-count').text()).toBe('共 0 条');
    expect(wrapper.find('#test-suite-table-container').text()).toContain('暂无数据');
  });

  it('refresh 重新拉取总览、失败列表与相似原因', async () => {
    const { vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    await vm.refresh();
    await flushPromises();

    expect(getFailuresOverview).toHaveBeenCalledTimes(2);
    expect(getFailures).toHaveBeenCalledTimes(2);
    expect(getFailuresGroupedByReason).toHaveBeenCalledTimes(1);
  });

  it('行操作：详情跳转、Issue 弹窗与分类弹窗透传旧参数', async () => {
    const switchPage = vi.fn();
    window.switchPage = switchPage;

    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    const actionButtons = wrapper.findAll('#test-suite-table-container .action-btn');
    const detailButton = actionButtons.find((button) => button.text() === '详情');
    const issueButton = actionButtons.find((button) => button.text() === 'Issue');
    expect(detailButton).toBeDefined();
    expect(issueButton).toBeDefined();

    await detailButton?.trigger('click');
    expect(switchPage).toHaveBeenCalledWith('pipeline-detail', {
      pipeline_id: 'qa-first',
      case_filter: '验收失败用例',
      reason_filter: 'QA 连接超时',
      date_range: 'today',
      from_failure: '1',
    });

    await issueButton?.trigger('click');
    expect(issueDraftMocks.openIssueModal).toHaveBeenCalledWith(
      31,
      '验收失败用例',
      'QA 连接超时',
    );

    const issueAgain = wrapper
      .findAll('#test-suite-table-container .action-btn')
      .find((button) => button.text() === 'Issue');
    await issueAgain?.trigger('click');
    expect(issueDraftMocks.openIssueModal).toHaveBeenCalledTimes(2);
  });
});

describe('PipelineAnalysis 相似原因视图', () => {
  it('按相似原因加载列表，日期变更请求 yesterday，点击原因加载详情', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    await wrapper.find('#fail-view-similar-btn').trigger('click');
    await flushPromises();

    expect(getFailuresGroupedByReason).toHaveBeenCalledWith(
      { group_similar: '1', min_count: '1', limit: '200', date_range: 'today' },
      expect.any(AbortSignal),
    );
    expect(wrapper.find('#fail-similar-count').text()).toBe('共 1 组相似原因');
    expect(wrapper.find('#fail-similar-list').text()).toContain('QA 连接超时');
    expect(wrapper.find('#fail-similar-detail').text()).toContain('点击左侧原因查看详情');

    await wrapper.find('#fail-date-range').setValue('yesterday');
    await flushPromises();
    expect(getFailuresGroupedByReason).toHaveBeenLastCalledWith(
      { group_similar: '1', min_count: '1', limit: '200', date_range: 'yesterday' },
      expect.any(AbortSignal),
    );

    const reasonItem = wrapper.find('#fail-similar-list .fail-similar-item');
    expect(reasonItem.exists()).toBe(true);
    await reasonItem.trigger('click');
    await flushPromises();

    expect(getFailuresByReasons).toHaveBeenCalledWith(
      'QA 连接超时',
      { limit: '500', date_range: 'yesterday' },
      expect.any(AbortSignal),
    );
    const detail = wrapper.find('#fail-similar-detail').text();
    expect(detail).toContain('验收失败用例');
    expect(detail).toContain('代表原因（qa-timeout...）');
  });

  it('相似原因关键字过滤带 300ms 防抖，不匹配时显示无匹配数据', async () => {
    getFailuresGroupedByReason.mockResolvedValue({
      success: true,
      data: [
        SIMILAR_GROUP,
        {
          failure_reason: '环境版本不匹配',
          group_signature: 'env-mismatch',
          fail_count: 1,
          pipeline_count: 1,
          unhandled_count: 0,
          pipeline_names: ['清单流水线 B'],
          member_reasons: ['环境版本不匹配'],
        },
      ],
    });
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    await wrapper.find('#fail-view-similar-btn').trigger('click');
    await flushPromises();
    expect(wrapper.findAll('#fail-similar-list .fail-similar-item')).toHaveLength(2);

    const keyword = wrapper.find('#fail-similar-keyword');
    expect(keyword.exists()).toBe(true);
    await keyword.setValue('连接');
    expect(wrapper.findAll('#fail-similar-list .fail-similar-item')).toHaveLength(2);
    await sleep(320);
    await flushPromises();
    expect(wrapper.findAll('#fail-similar-list .fail-similar-item')).toHaveLength(1);
    expect(wrapper.find('#fail-similar-list').text()).toContain('QA 连接超时');
    expect(wrapper.find('#fail-similar-list').text()).not.toContain('环境版本不匹配');

    await keyword.setValue('不存在');
    await sleep(320);
    await flushPromises();
    expect(wrapper.find('#fail-similar-list').text()).toContain('无匹配数据');
  });

  it('相似原因明细按主表口径显示处理状态并回退 process_status', async () => {
    getFailuresByReasons.mockResolvedValue({
      success: true,
      data: [
        { ...FAILURE_ROW, id: 101, case_name: '处理中用例', handle_result: 'handling', process_status: '处理中' },
        {
          ...FAILURE_ROW,
          id: 102,
          case_name: '等待修复用例',
          handle_result: 'waiting_bug_to_fixed',
          process_status: '等待bug解决',
        },
        { ...FAILURE_ROW, id: 103, case_name: '回退状态用例', handle_result: '', process_status: '等待资源' },
      ],
    });
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();
    await wrapper.find('#fail-view-similar-btn').trigger('click');
    await flushPromises();
    await wrapper.find('#fail-similar-list .fail-similar-item').trigger('click');
    await flushPromises();

    const items = wrapper.findAll('#fail-similar-detail .fail-detail-item');
    expect(items).toHaveLength(3);
    const byCase = new Map(items.map((item) => [item.find('.fail-detail-case').text(), item]));
    expect(byCase.get('处理中用例')!.text()).toContain('处理中');
    expect(byCase.get('处理中用例')!.find('.tag').classes()).toContain('tag-other');
    expect(byCase.get('等待修复用例')!.text()).toContain('等待bug解决');
    expect(byCase.get('等待修复用例')!.find('.tag').classes()).toContain('tag-bug');
    expect(byCase.get('回退状态用例')!.text()).toContain('等待资源');
    expect(byCase.get('回退状态用例')!.find('.tag').classes()).toContain('tag-env');
  });

  it('时间范围变化刷新相似原因时重置已选详情', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();
    await wrapper.find('#fail-view-similar-btn').trigger('click');
    await flushPromises();
    await wrapper.find('#fail-similar-list .fail-similar-item').trigger('click');
    await flushPromises();
    expect(wrapper.find('#fail-similar-detail').text()).toContain('验收失败用例');

    await wrapper.find('#fail-date-range').setValue('yesterday');
    await flushPromises();

    expect(wrapper.find('#fail-similar-detail').text()).toContain('点击左侧原因查看详情');
    expect(wrapper.find('#fail-similar-list .fail-similar-item.is-selected').exists()).toBe(false);
  });

  it('相似原因接口异常时展示加载失败', async () => {
    getFailuresGroupedByReason.mockResolvedValue({ error: '服务不可用' });
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    await wrapper.find('#fail-view-similar-btn').trigger('click');
    await flushPromises();

    expect(wrapper.find('#fail-similar-list').text()).toContain('加载失败: 服务不可用');
  });
  it('相似原因视图切回失败列表时按当前日期重新加载失败列表', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();
    expect(getFailures).toHaveBeenCalledTimes(1);

    await wrapper.find('#fail-view-similar-btn').trigger('click');
    await flushPromises();
    expect(getFailuresGroupedByReason).toHaveBeenCalledWith(
      { group_similar: '1', min_count: '1', limit: '200', date_range: 'today' },
      expect.any(AbortSignal),
    );
    await wrapper.find('#fail-date-range').setValue('yesterday');
    await flushPromises();
    expect(getFailuresGroupedByReason).toHaveBeenLastCalledWith(
      { group_similar: '1', min_count: '1', limit: '200', date_range: 'yesterday' },
      expect.any(AbortSignal),
    );

    await wrapper.find('#fail-view-list-btn').trigger('click');
    await flushPromises();
    expect(getFailures).toHaveBeenCalledTimes(2);
    expect(getFailures).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, date_range: 'yesterday' }),
      expect.any(AbortSignal),
    );
    expect(wrapper.find('#test-suite-count').text()).toBe('共 1 条');
    expect(wrapper.find('#test-suite-table-container').text()).toContain('验收失败用例');
  });
});

describe('PipelineAnalysis 执行统计视图', () => {
  it('切换执行统计后加载环境表格，失败列表隐藏；刷新重新请求环境接口', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    await wrapper.find('[data-pipeline-view="env"]').trigger('click');
    await flushPromises();

    expect(getCasesEnvironments).toHaveBeenCalledWith(10000);
    const stats = wrapper.find('#env-fail-table-container');
    expect(stats.text()).toContain('验收统计用例');
    expect(stats.text()).toContain('清单流水线 A');
    expect(stats.text()).toContain('9');
    expect(stats.text()).toContain('7');
    expect(stats.text()).toContain('✓ 有成功');
    expect(wrapper.find('#test-suite-env-count').text()).toBe('共 1 条');
    expect(wrapper.find('#test-suite-tab-failure').isVisible()).toBe(false);
    expect(wrapper.find('#test-suite-tab-env').isVisible()).toBe(true);

    await vm.refresh();
    await flushPromises();
    expect(getCasesEnvironments).toHaveBeenCalledTimes(2);
  });

  it('工具栏切换视图优先调用父级 testSuiteSwitchTab 桥接', async () => {
    const switchTab = vi.fn().mockResolvedValue(undefined);
    window.testSuiteSwitchTab = switchTab;
    const { wrapper } = mountAnalysis();

    await wrapper.find('[data-pipeline-view="env"]').trigger('click');
    await flushPromises();

    expect(switchTab).toHaveBeenCalledWith('env');
    expect(getCasesEnvironments).not.toHaveBeenCalled();
  });

  it('环境接口异常时展示加载失败', async () => {
    getCasesEnvironments.mockRejectedValue(new Error('网络异常'));
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('env', false);
    await flushPromises();

    expect(wrapper.find('#env-fail-table-container').text()).toContain('加载失败');
    expect(wrapper.find('#test-suite-env-count').text()).toBe('共 0 条');
  });
});

describe('PipelineAnalysis 分类弹窗与批量分类', () => {
  it('分类弹窗：回显表单字段，保存调用 updateFailure 并刷新列表', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    await vm.openClassifyModal(31, '产品bug', '待确认', FAILURE_ROW);
    await flushPromises();

    expect(getFailureCrhOptions).toHaveBeenCalledTimes(1);
    const modal = wrapper.find('#classify-modal');
    expect(modal.exists()).toBe(true);
    expect(modal.find('#classify-id').element.getAttribute('value')).toBe('31');
    expect(modal.find('#classify-failed-reason').element.getAttribute('value')).toBe('product_bug');
    expect(modal.find('#classify-handle-result').element.getAttribute('value')).toBe('unhandle');

    await modal.find('#classify-handle-result').setValue('handling');
    const saveButton = modal.findAll('button').find((button) => button.text() === '保存');
    expect(saveButton).toBeDefined();
    await saveButton?.trigger('click');
    await flushPromises();

    expect(updateFailure).toHaveBeenCalledWith('31', {
      failure_type: '产品bug',
      process_status: '处理中',
      test_result: 'auto_failed',
      test_result_detail: {
        failed_reason: 'product_bug',
        failed_reason_detail: {},
        blocked_reason: '',
        blocked_reason_detail: '',
      },
      handle_result: 'handling',
      result_desc: '',
    });
    expect(window.showToast).toHaveBeenCalledWith('分类已更新', 'success');
    expect(wrapper.find('#classify-modal').exists()).toBe(false);
    expect(getFailures).toHaveBeenCalledTimes(2);
  });

  it('分类弹窗：未选择处理结果时提示且不调用保存接口', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    await vm.openClassifyModal(31, '产品bug', '待确认', FAILURE_ROW);
    await flushPromises();

    const modal = wrapper.find('#classify-modal');
    const saveButton = modal.findAll('button').find((button) => button.text() === '保存');
    await saveButton?.trigger('click');
    await flushPromises();

    expect(window.showToast).toHaveBeenCalledWith('请选择处理结果', 'error');
    expect(updateFailure).not.toHaveBeenCalled();
    expect(wrapper.find('#classify-modal').exists()).toBe(true);
  });

  it('批量分类：进入批量模式、勾选行、提交并退出批量模式', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    const batchButton = wrapper
      .find('#test-suite-table-container')
      .findAll('button')
      .find((button) => button.text() === '批量分类');
    expect(batchButton).toBeDefined();
    await batchButton?.trigger('click');
    await flushPromises();

    expect(wrapper.find('#fail-batch-selected-count').text()).toBe('已选 0（0 种失败原因）');

    const tables = wrapper.findAllComponents({ name: 'NDataTable' });
    expect(tables.length).toBe(2);
    tables[0].vm.$emit('update:checked-row-keys', ['31']);
    await flushPromises();
    expect(wrapper.find('#fail-batch-selected-count').text()).toBe('已选 1（1 种失败原因）');

    const openButton = wrapper
      .find('#test-suite-table-container')
      .findAll('button')
      .find((button) => button.text() === '批量分类');
    await openButton?.trigger('click');
    await flushPromises();

    expect(wrapper.find('#batch-classify-modal').exists()).toBe(true);
    expect(wrapper.find('#batch-classify-modal-body').text()).toContain('已勾选 1 条失败用例，对应 1 种不同 failure_reason');

    await wrapper.find('#batch-classify-failed-reason').setValue('lack_env');
    await wrapper.find('#batch-classify-handle-result').setValue('handling');
    const submitButton = wrapper.findAll('button').find((button) => button.text() === '提交');
    expect(submitButton).toBeDefined();
    await submitButton?.trigger('click');
    await flushPromises();

    expect(batchMarkFailures).toHaveBeenCalledWith({
      case_ids: [31],
      test_result: 'auto_failed',
      test_result_detail: {
        failed_reason: 'lack_env',
        failed_reason_detail: {},
        blocked_reason: '',
        blocked_reason_detail: '',
      },
      handle_result: 'handling',
      result_desc: '',
    });
    expect(window.showToast).toHaveBeenCalledWith('批量分类完成，更新 1 条（精确匹配勾选的 1 条）', 'success');
    expect(wrapper.find('#batch-classify-modal').exists()).toBe(false);
    expect(wrapper.find('#fail-batch-selected-count').exists()).toBe(false);
    expect(getFailures).toHaveBeenCalledTimes(2);
  });

  it('批量分类：未勾选行时点击批量分类按钮给出提示', async () => {
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();

    await vm.openBatchClassifyModal();
    await flushPromises();

    expect(window.showToast).toHaveBeenCalledWith('请先勾选要批量分类的失败用例', 'error');
    expect(wrapper.find('#batch-classify-modal').exists()).toBe(false);
  });
});

describe('PipelineAnalysis 生命周期清理', () => {
  it('卸载时中止进行中的请求', async () => {
    let captured: AbortSignal | undefined;
    getFailures.mockImplementation((_query: unknown, signal?: AbortSignal) => {
      captured = signal;
      return new Promise(() => {});
    });
    const { wrapper, vm } = mountAnalysis();
    void vm.loadView('failure', false);
    await flushPromises();

    expect(captured).toBeDefined();
    expect(captured?.aborted).toBe(false);
    wrapper.unmount();
    expect(captured?.aborted).toBe(true);
  });

  it('场景加载失败后再次加载会重试', async () => {
    getTestScenes
      .mockResolvedValueOnce({ error: '场景加载失败' })
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce({ success: true, data: [{ id: 1, name: '重试场景' }] });
    const { wrapper, vm } = mountAnalysis();
    await vm.loadView('failure', false);
    await flushPromises();
    expect(getTestScenes).toHaveBeenCalledTimes(1);

    await vm.loadView('failure', false);
    await flushPromises();
    expect(getTestScenes).toHaveBeenCalledTimes(2);

    await vm.loadView('failure', false);
    await flushPromises();
    expect(getTestScenes).toHaveBeenCalledTimes(3);
    expect(wrapper.find('#fail-scene-filter').text()).toContain('重试场景');
  });

  it('卸载时中止进行中的场景加载请求', async () => {
    let captured: AbortSignal | undefined;
    getTestScenes.mockImplementation((signal?: AbortSignal) => {
      captured = signal;
      return new Promise(() => {});
    });
    const { wrapper, vm } = mountAnalysis();
    void vm.loadView('failure', false);
    await flushPromises();

    expect(captured).toBeDefined();
    expect(captured?.aborted).toBe(false);
    wrapper.unmount();
    expect(captured?.aborted).toBe(true);
  });
});
