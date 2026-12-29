import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { PropType, VNodeChild } from 'vue';

enableAutoUnmount(afterEach);

interface DialogWarningOptions {
  content?: string;
  positiveText?: string;
  negativeText?: string;
  onPositiveClick?: () => void;
}

interface ColumnStub {
  type?: string;
  key?: string;
  width?: number;
  minWidth?: number;
  render?: (row: Record<string, unknown>, index: number) => VNodeChild;
  renderExpand?: (row: Record<string, unknown>, index: number) => VNodeChild;
}

const apiMocks = vi.hoisted(() => ({
  getPipelineById: vi.fn(),
  getPipelineTpPlans: vi.fn(),
  getPipelineEnvStats: vi.fn(),
  getPipelineCasesAggregated: vi.fn(),
  getPipelineLatestBuild: vi.fn(),
  getPipelineSpecResults: vi.fn(),
  syncPipelineBuildsById: vi.fn(),
  createFailureRecord: vi.fn(),
  getGitlabConfig: vi.fn(),
  getPipelineFailureIssueTemplate: vi.fn(),
  dialogWarning: vi.fn(),
}));

const issueDraftMocks = vi.hoisted(() => ({
  openIssueDraft: vi.fn(),
}));

vi.mock('../issues/issueDraft', () => ({ ...issueDraftMocks }));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['type', 'disabled', 'loading'],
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
    NInput: defineComponent({
      props: {
        value: { type: String, default: '' },
        placeholder: { type: String, default: '' },
        inputProps: { type: Object as PropType<Record<string, string>>, default: undefined },
      },
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h('input', {
            id: props.inputProps?.id,
            class: 'n-input-stub',
            value: props.value,
            placeholder: props.placeholder,
            onInput: (event: Event) =>
              emit('update:value', (event.target as HTMLInputElement).value),
          });
      },
    }),
    NSelect: defineComponent({
      props: {
        value: { type: String, default: '' },
        options: {
          type: Array as PropType<Array<{ label: string; value: string }>>,
          default: () => [],
        },
        id: { type: String, default: undefined },
      },
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h(
            'select',
            {
              id: props.id,
              class: 'n-select-stub',
              value: props.value,
              onChange: (event: Event) =>
                emit('update:value', (event.target as HTMLSelectElement).value),
            },
            props.options.map((option) =>
              h('option', { key: option.value, value: option.value }, option.label),
            ),
          );
      },
    }),
    NDataTable: defineComponent({
      props: {
        columns: {
          type: Array as PropType<ColumnStub[]>,
          default: () => [],
        },
        data: {
          type: Array as PropType<Array<Record<string, unknown>>>,
          default: () => [],
        },
        rowKey: {
          type: Function as PropType<(row: Record<string, unknown>) => string>,
          default: undefined,
        },
        expandedRowKeys: {
          type: Array as PropType<string[]>,
          default: () => [],
        },
        rowProps: {
          type: Function as PropType<
            (row: Record<string, unknown>, index: number) => Record<string, unknown>
          >,
          default: undefined,
        },
      },
      emits: ['update:expanded-row-keys'],
      setup(props) {
        return () => {
          const columns = props.columns;
          const renderColumns = columns.filter((column) => column.type !== 'expand');
          const expandColumn = columns.find((column) => column.type === 'expand');
          return h(
            'div',
            { class: 'n-data-table-stub' },
            props.data.map((row, index) => {
              const key = props.rowKey ? props.rowKey(row) : '';
              const extra = props.rowProps ? props.rowProps(row, index) : {};
              const expanded = props.expandedRowKeys.includes(key);
              return h(
                'div',
                { ...extra, key, 'data-row-key': key },
                [
                  h(
                    'div',
                    { class: 'row-cells' },
                    renderColumns.map((column) =>
                      h('div', { class: `cell-${column.key ?? ''}` }, [
                        column.render ? column.render(row, index) : String(row[column.key ?? '']),
                      ]),
                    ),
                  ),
                  expanded && expandColumn?.renderExpand
                    ? h(
                        'div',
                        {
                          class: 'expand-cell',
                          onClick: (event: Event) => event.stopPropagation(),
                        },
                        [expandColumn.renderExpand(row, index)],
                      )
                    : null,
                ],
              );
            }),
          );
        };
      },
    }),
    NModal: defineComponent({
      props: {
        show: { type: Boolean, default: false },
        title: { type: String, default: '' },
      },
      emits: ['update:show'],
      setup(props, { slots }) {
        return () =>
          props.show
            ? h('div', { class: 'n-modal-stub' }, [
                h('div', { class: 'n-modal-title' }, props.title),
                slots.default?.(),
              ])
            : null;
      },
    }),
    useDialog: () => ({ warning: apiMocks.dialogWarning }),
  };
});

vi.mock('../../api/pipeline', () => ({
  getPipelineById: apiMocks.getPipelineById,
  getPipelineTpPlans: apiMocks.getPipelineTpPlans,
  getPipelineEnvStats: apiMocks.getPipelineEnvStats,
  getPipelineCasesAggregated: apiMocks.getPipelineCasesAggregated,
  getPipelineLatestBuild: apiMocks.getPipelineLatestBuild,
  getPipelineSpecResults: apiMocks.getPipelineSpecResults,
  syncPipelineBuildsById: apiMocks.syncPipelineBuildsById,
  createFailureRecord: apiMocks.createFailureRecord,
  getGitlabConfig: apiMocks.getGitlabConfig,
  getPipelineFailureIssueTemplate: apiMocks.getPipelineFailureIssueTemplate,
  legacyErrorText: (body: unknown) => {
    if (!body || typeof body !== 'object') return '';
    const record = body as Record<string, unknown>;
    for (const key of ['error', 'message', 'msg']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) return value;
    }
    return '';
  },
}));

import PipelineDetailPage from './PipelineDetailPage.vue';

const PIPELINE = {
  id: 900,
  pipeline_id: 12345,
  name: '每日回归',
  version: 'v2.1',
  suite_type: '功能',
  tester: '张三',
  env_version: 'v1.0.0',
  feature: '回归特性',
};

const TP_PLANS = {
  code: 0,
  data: [
    { plan_id: 1, plan_name: '主任务' },
    { plan_id: 2, plan_name: '' },
  ],
};

const ENV_STATS = {
  code: 0,
  data: {
    envStats: [
      { env_info: '10.0.0.1', total_failures: 3 },
      { env_info: '10.0.0.2', total_failures: 0 },
    ],
  },
};

const REASON_OPTIONS = [
  { failure_reason: '连接 10.0.0.1 超时', count: 2 },
  { failure_reason: '连接 10.0.0.2 超时', count: 1 },
  { failure_reason: '其他错误', count: 1 },
];

const CASES = [
  {
    id: 101,
    case_name: 'case_a',
    real_case_name: '用例A',
    fail_count: 2,
    total_runs: 5,
    pass_count: 3,
    last_failure_time: '2026-06-15 10:00:00',
    failure_details: [
      {
        failure_id: 501,
        failure_reason: '连接 10.0.0.1 超时',
        count: 2,
        env_infos: '10.0.0.1',
        failure_type: '产品bug',
        process_status: '待确认',
        handle_result: 'unhandle',
        test_result: 'auto_failed',
        result_desc: '描述',
        cf_count: 2,
        cf_last_time: '2026-06-15 10:00:00',
        build_details: [
          {
            build_url: 'https://crh.example/build?id=88',
            start_time: '2026-06-15 10:00:00',
            env_info: '10.0.0.1',
          },
        ],
        cf_time_list: [
          {
            time: '2026-06-15 10:05:00',
            build_urls: ['https://crh.example/build?id=88'],
            case_id: 'abcdef1234567890',
            env_info: '10.0.0.1',
            full_case_name: '用例A',
          },
        ],
      },
    ],
  },
  {
    id: 102,
    case_name: 'case_b',
    real_case_name: '用例B',
    fail_count: 1,
    total_runs: 2,
    pass_count: 1,
    last_failure_time: '2026-06-14 10:00:00',
    failure_details: [
      {
        failure_id: 502,
        failure_reason: '其他错误',
        count: 1,
        env_infos: '10.0.0.2',
        failure_type: '待确认',
        process_status: '处理中',
        handle_result: 'handling',
        issue_url: 'http://issue/502',
        cf_count: 1,
        cf_last_time: '2026-06-14 10:00:00',
        build_details: [],
        cf_time_list: [{ time: '2026-06-14 10:00:00', build_urls: [] }],
      },
    ],
  },
  {
    id: 103,
    case_name: 'case_c',
    real_case_name: '用例C',
    fail_count: 0,
    total_runs: 2,
    pass_count: 2,
    last_failure_time: '2026-06-13 10:00:00',
    failure_details: [],
  },
];

let pageParams: Record<string, string> | undefined;
let dialogOptions: DialogWarningOptions | undefined;
const toastCalls: Array<[string, string | undefined]> = [];
const goCalls: Array<[string, Record<string, string> | undefined]> = [];
const switchPageCalls: Array<[string, Record<string, string> | undefined]> = [];

function setPageParams(params: Record<string, string> | undefined): void {
  pageParams = params;
  window.getPageParams = (pageName?: string) =>
    pageName === 'pipeline-detail' ? pageParams : undefined;
}

async function mountActivated(): Promise<ReturnType<typeof mount>> {
  const w = mount(PipelineDetailPage);
  window.dispatchEvent(new Event('pipeline-detail-activate'));
  await flushPromises();
  await flushPromises();
  await flushPromises();
  return w;
}

function findButton(
  w: ReturnType<typeof mount>,
  text: string,
): ReturnType<ReturnType<typeof mount>['find']> {
  const button = w
    .findAll('button.n-button-stub')
    .find((item) => item.text().trim() === text);
  if (!button) throw new Error(`未找到按钮: ${text}`);
  return button;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 5, 15, 12, 0, 0));
  dialogOptions = undefined;
  toastCalls.length = 0;
  goCalls.length = 0;
  switchPageCalls.length = 0;
  setPageParams({ pipeline_id: '900' });
  window.ConsoleRouter = {
    go: (page, params) => {
      goCalls.push([page, params as Record<string, string> | undefined]);
    },
    replaceTab: () => {},
  };
  window.switchPage = (page, params) => {
    switchPageCalls.push([page, params as Record<string, string> | undefined]);
  };
  window.showToast = (message, type) => {
    toastCalls.push([message, type]);
  };
  window.openClassifyModal = vi.fn();
  Reflect.deleteProperty(window, 'urlParams');

  apiMocks.getPipelineById.mockResolvedValue({ ...PIPELINE });
  apiMocks.getPipelineTpPlans.mockResolvedValue({ ...TP_PLANS });
  apiMocks.getPipelineEnvStats.mockResolvedValue({ ...ENV_STATS });
  apiMocks.getPipelineCasesAggregated.mockResolvedValue({
    code: 0,
    data: CASES,
    failure_reason_options: REASON_OPTIONS,
  });
  apiMocks.getPipelineLatestBuild.mockResolvedValue({ code: 0, data: { has_build: false } });
  apiMocks.getPipelineSpecResults.mockResolvedValue({
    data: { build: null, summary: { total: 0, passed: 0, failed: 0, skipped: 0 }, specs: [] },
  });
  apiMocks.syncPipelineBuildsById.mockResolvedValue({
    success: true,
    builds: 2,
    cases: 5,
    failures: 1,
  });
  apiMocks.createFailureRecord.mockResolvedValue({ success: true, id: 7001 });
  apiMocks.getGitlabConfig.mockResolvedValue({
    base_url: 'http://gitlab.example',
    project: 'proj/name',
    assignee: '李四',
    labels: ['bug', 'auto'],
  });
  apiMocks.getPipelineFailureIssueTemplate.mockResolvedValue({
    td_template: '模板正文',
    pipeline_name: '每日回归',
  });
  apiMocks.dialogWarning.mockImplementation((options: DialogWarningOptions) => {
    dialogOptions = options;
    options.onPositiveClick?.();
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  document
    .querySelectorAll('#page-pipeline-detail, #page-cache')
    .forEach((element) => element.remove());
  Reflect.deleteProperty(window, 'getPageParams');
  Reflect.deleteProperty(window, 'ConsoleRouter');
  Reflect.deleteProperty(window, 'switchPage');
  Reflect.deleteProperty(window, 'showToast');
  Reflect.deleteProperty(window, 'openClassifyModal');
  Reflect.deleteProperty(window, '_classifyContext');
  Reflect.deleteProperty(window, 'urlParams');
});

describe('PipelineDetailPage · 测试套详情', () => {
  it('缺少流水线ID参数时显示空态且不请求接口', async () => {
    setPageParams({});
    const w = mount(PipelineDetailPage);
    window.dispatchEvent(new Event('pipeline-detail-activate'));
    await flushPromises();

      expect(w.find('#pipeline-detail-case-list').text()).toContain('缺少流水线ID参数');
      expect(w.find('#pipeline-detail-latest-build').text()).not.toContain('加载中');
      expect(w.find('#pipeline-detail-tp-plans').text()).not.toContain('加载中');
      expect(w.find('#pipeline-detail-env-grid').text()).not.toContain('加载中');
      expect(apiMocks.getPipelineById).not.toHaveBeenCalled();
    expect(apiMocks.getPipelineTpPlans).not.toHaveBeenCalled();
    expect(apiMocks.getPipelineEnvStats).not.toHaveBeenCalled();
    expect(apiMocks.getPipelineCasesAggregated).not.toHaveBeenCalled();
    w.unmount();
  });

  it('正常加载：渲染标题、信息卡、统计卡、关联任务、环境卡片与用例表格', async () => {
    const w = await mountActivated();

    expect(w.find('h1#pipeline-detail-title').text()).toBe('每日回归 - 失败分析');
    expect(w.find('h1#pipeline-detail-title a').attributes('href')).toContain(
      'id=12345',
    );
    expect(w.find('h1#pipeline-detail-title a').attributes('title')).toBe(
      '点击查看 CRH 构建列表',
    );
    expect(w.find('#pipeline-detail-info-name').text()).toBe('每日回归');
    expect(w.find('#pipeline-detail-info-version').text()).toBe('v2.1');
    expect(w.find('#pipeline-detail-info-type').text()).toBe('功能');
    expect(w.find('#pipeline-detail-info-env').text()).toBe('v1.0.0');
    expect(w.find('#pipeline-detail-info-tester').text()).toBe('张三');

    expect(w.find('#pipeline-detail-stat-total').text()).toBe('3');
    expect(w.find('#pipeline-detail-stat-pending').text()).toBe('2');
    expect(w.find('#pipeline-detail-stat-issues').text()).toBe('1/2');
    expect(w.find('#pipeline-detail-stat-classified').text()).toBe('1');
    expect(w.text()).toContain('用例总数');
    expect(w.text()).toContain('失败用例数');
    expect(w.text()).toContain('问题数');
    expect(w.text()).toContain('成功用例数');

    const chips = w.findAll('.pd-tp-chip');
    expect(chips.map((chip) => chip.text())).toEqual(['主任务', 'Plan #2']);
    const envCards = w.findAll('.pd-env-card');
    expect(envCards).toHaveLength(2);
    expect(envCards[0].text()).toContain('10.0.0.1');
    expect(envCards[0].text()).toContain('失败次数: 3');
    expect(envCards[1].text()).toContain('10.0.0.2');
    expect(envCards[1].text()).toContain('失败次数: 0');

    expect(w.find('#pipeline-detail-case-filter').exists()).toBe(true);
    expect(w.find('#pipeline-detail-reason-filter').exists()).toBe(true);
    expect(w.find('#pipeline-detail-date-range').exists()).toBe(true);
    const reasonOptions = w
      .find('#pipeline-detail-reason-filter')
      .findAll('option')
      .map((option) => option.text());
    expect(reasonOptions[0]).toBe('所有失败原因');
    expect(reasonOptions[1]).toBe('连接 10.0.0.1 超时 (3次)');
    expect(reasonOptions[2]).toBe('其他错误 (1次)');
    const dateOptions = w
      .find('#pipeline-detail-date-range')
      .findAll('option')
      .map((option) => option.text());
    expect(dateOptions).toEqual(['全部时间', '今天', '昨天', '最近7天']);

    const rows = w.findAll('.n-data-table-stub > div');
    expect(rows).toHaveLength(3);
    expect(rows[0].attributes('id')).toBe('pipeline-case-0');
    expect(rows[0].classes()).toContain('pd-row-failed');
    expect(rows[0].text()).toContain('用例A');
    expect(rows[0].text()).toContain('✗ 失败 2次');
    expect(rows[0].text()).toContain('执行5次 | 通过率60%');
    expect(rows[2].classes()).toContain('pd-row-success');
    expect(rows[2].text()).toContain('✓ 成功');
    expect(apiMocks.getPipelineById).toHaveBeenCalledWith('900');
    expect(apiMocks.getPipelineTpPlans).toHaveBeenCalledWith('900');
    w.unmount();
  });

  it('展开失败用例显示失败卡片（标签、按钮与元信息），成功用例显示通过提示', async () => {
    const w = await mountActivated();

    await w.find('#pipeline-case-0').trigger('click');
    expect(w.find('#pipeline-case-0').find('.pd-failure-card').text()).toContain(
      '连接 10.0.0.1 超时',
    );
    const card = w.find('#pipeline-case-0').find('.pd-failure-card');
    expect(card.text()).toContain('该原因失败 2 次');
    expect(card.text()).toContain('环境: 10.0.0.1');
    expect(card.text()).toContain('产品bug');
    expect(card.text()).toContain('待确认');
    expect(card.text()).toContain('最近失败: 2026-06-15 10:00:00');
    const buttons = card.findAll('button').map((button) => button.text());
    expect(buttons).toEqual(['分类', '详情(1)', '提交Issue']);

    await w.find('#pipeline-case-0').trigger('click');
    expect(w.find('#pipeline-case-0').find('.pd-failure-card').exists()).toBe(false);

    await w.find('#pipeline-case-2').trigger('click');
    expect(w.find('#pipeline-case-2').text()).toContain('✓ 所有执行均通过，无失败记录');
    w.unmount();
  });

  it('有 issue_url 的失败记录显示「查看Issue」并在新窗口打开；handling 显示处理中标签', async () => {
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null);
    const w = await mountActivated();

    await w.find('#pipeline-case-1').trigger('click');
    const card = w.find('#pipeline-case-1').find('.pd-failure-card');
    expect(card.text()).toContain('处理中');
    const viewIssueButton = card.findAll('button').find((button) => button.text() === '查看Issue');
    expect(viewIssueButton).toBeTruthy();
      await viewIssueButton!.trigger('click');
      expect(openSpy).toHaveBeenCalledWith('http://issue/502', '_blank', 'noopener,noreferrer');
    w.unmount();
  });

  it('加载关联测试任务失败 / 无关联 / 环境暂无数据 / 列表失败时显示对应状态', async () => {
    apiMocks.getPipelineTpPlans.mockResolvedValue({ code: 0, data: [] });
    apiMocks.getPipelineEnvStats.mockResolvedValue({ code: 0, data: {} });
    const w1 = await mountActivated();
    expect(w1.find('#pipeline-detail-tp-plans').text()).toContain('该流水线尚未关联测试任务');
    expect(w1.find('#pipeline-detail-env-grid').text()).toContain('暂无环境数据');
    await w1.find('#pipeline-detail-tp-plans a').trigger('click');
    expect(goCalls).toContainEqual(['test-cases', {}]);
    w1.unmount();

    apiMocks.getPipelineTpPlans.mockResolvedValue({ code: 1, msg: '任务服务异常' });
    apiMocks.getPipelineEnvStats.mockRejectedValue(new Error('env boom'));
    apiMocks.getPipelineCasesAggregated.mockRejectedValue(new Error('cases boom'));
    const w2 = await mountActivated();
    expect(w2.find('#pipeline-detail-tp-plans').text()).toContain(
      '加载关联测试任务失败: 任务服务异常',
    );
    expect(w2.find('#pipeline-detail-env-grid').text()).toContain('加载失败');
    expect(w2.find('#pipeline-detail-case-list').text()).toContain('加载失败');
    expect(apiMocks.getPipelineCasesAggregated).toHaveBeenCalledTimes(2);
    w2.unmount();
  });

  it('加载中显示占位文案', async () => {
    apiMocks.getPipelineCasesAggregated.mockImplementation(
      () => new Promise(() => undefined),
    );
    apiMocks.getPipelineEnvStats.mockImplementation(() => new Promise(() => undefined));
    apiMocks.getPipelineTpPlans.mockImplementation(() => new Promise(() => undefined));
    apiMocks.getPipelineById.mockImplementation(() => new Promise(() => undefined));
    const w = mount(PipelineDetailPage);
    window.dispatchEvent(new Event('pipeline-detail-activate'));
    await flushPromises();

    expect(w.find('#pipeline-detail-tp-plans').text()).toContain('加载中...');
    expect(w.find('#pipeline-detail-env-grid').text()).toContain('加载中...');
    expect(w.find('#pipeline-detail-case-list').text()).toContain('加载中...');
    expect(w.find('#pipeline-detail-title').text()).toBe('测试套详情');
    expect(w.find('#pipeline-detail-info-name').text()).toBe('加载中...');
    w.unmount();
  });

  it('加载流水线信息失败时提示错误且不请求关联测试任务', async () => {
    apiMocks.getPipelineById.mockRejectedValue(new Error('info boom'));
    const w = await mountActivated();

    expect(toastCalls).toEqual([['加载流水线信息失败: info boom', 'error']]);
    expect(apiMocks.getPipelineTpPlans).not.toHaveBeenCalled();
    expect(w.find('h1#pipeline-detail-title').text()).toBe('测试套详情');
    w.unmount();
  });

  it('流水线信息响应带 error 且无 id 时提示后端错误并结束加载态', async () => {
    apiMocks.getPipelineById.mockResolvedValue({ error: '测试套不存在' });
    const w = await mountActivated();

    expect(toastCalls).toEqual([['加载流水线信息失败: 测试套不存在', 'error']]);
    expect(apiMocks.getPipelineTpPlans).not.toHaveBeenCalled();
    expect(w.find('#pipeline-detail-info-name').text()).toBe('-');
    expect(w.find('h1#pipeline-detail-title').text()).toBe('测试套详情');
    w.unmount();
  });

  it('使用数字主键查询关联测试任务，路由传递 CRH 十六进制 ID', async () => {
    setPageParams({ pipeline_id: '68d4a513f1a2b3c4d5e6f7a8' });
    const w = await mountActivated();

    expect(apiMocks.getPipelineById).toHaveBeenCalledWith('68d4a513f1a2b3c4d5e6f7a8');
    expect(apiMocks.getPipelineTpPlans).toHaveBeenCalledWith('900');
    expect(apiMocks.getPipelineCasesAggregated).toHaveBeenCalledWith(
      '68d4a513f1a2b3c4d5e6f7a8',
      undefined,
    );
    expect(w.findAll('.pd-tp-chip')).toHaveLength(2);
    w.unmount();
  });

  it('用例聚合响应带 error 时显示加载失败而非空态', async () => {
    apiMocks.getPipelineCasesAggregated.mockResolvedValue({ error: '服务异常' });
    const w = await mountActivated();

    expect(w.find('#pipeline-detail-case-list').text()).toContain('加载失败');
    expect(w.find('#pipeline-detail-stat-total').text()).toBe('0');
    w.unmount();
  });

  it('最新一次执行响应带 error 时显示加载失败而非空态', async () => {
    apiMocks.getPipelineLatestBuild.mockResolvedValue({ error: '构建服务异常' });
    const w = await mountActivated();

    expect(w.find('#pipeline-detail-latest-build').text()).toContain('加载最近一次构建失败');
    expect(w.find('#pipeline-detail-latest-build').text()).not.toContain('暂无执行记录');
    w.unmount();
  });

  it('规格执行明细：按通过/失败×模块分组，失败组排在最前并展示失败原因与环境', async () => {
    apiMocks.getPipelineLatestBuild.mockResolvedValue({
      code: 0,
      data: {
        has_build: true,
        build: { build_id: 'B1', status: 'fail', duration: 30 },
        summary: { total: 3, passed: 1, failed: 2, pass_rate: 33.3, failed_case_count: 2 },
        failures: [],
      },
    });
    apiMocks.getPipelineSpecResults.mockResolvedValue({
      data: {
        build: null,
        summary: { total: 3, passed: 2, failed: 1, skipped: 0 },
        specs: [
          { spec_code: '限流规格', spec_name: '限流规格', category: '限流与SLO', result: 'passed', env_info: '', env_count: 0, failure_reason: '', duration: 12, build_url: '' },
          { spec_code: '配额规格', spec_name: '配额规格', category: '配额', result: 'passed', env_info: '10.0.0.1', env_count: 1, failure_reason: '', duration: 8, build_url: '' },
          { spec_code: '访问控制规格', spec_name: '访问控制规格', category: '访问控制与标签', result: 'failed', env_info: '10.0.0.2 / 10.0.0.3', env_count: 2, failure_reason: '网关返回 401', duration: 21, build_url: '' },
        ],
      },
    });
    const w = await mountActivated();

    const groups = w.findAll('.pd-spec-group');
    expect(groups.map((g) => g.find('.pd-spec-group-title').text())).toEqual([
      '失败 · 访问控制与标签',
      '通过 · 限流与SLO',
      '通过 · 配额',
    ]);
    const failedItem = groups[0].find('.pd-spec-item');
    expect(failedItem.classes()).toContain('pd-spec-item-failed');
    expect(failedItem.find('.pd-spec-name').text()).toBe('访问控制规格');
    expect(failedItem.find('.pd-spec-reason').text()).toBe('网关返回 401');
    expect(failedItem.find('.pd-spec-meta').text()).toContain('10.0.0.2 / 10.0.0.3');
    expect(failedItem.find('.pd-spec-meta').text()).toContain('耗时 21s');
    expect(groups[1].find('.pd-spec-group-count').text()).toBe('1');
    const latestText = w.find('#pipeline-detail-latest-build').text();
    expect(latestText).toContain('规格总数');
    expect(latestText).toContain('2');
    expect(latestText).toContain('66.67%');
    expect(latestText).toContain('通过');
    w.unmount();
  });

  it('规格执行明细接口报错时不影响最新一次执行卡片，且不渲染规格分组', async () => {
    apiMocks.getPipelineLatestBuild.mockResolvedValue({
      code: 0,
      data: {
        has_build: true,
        build: { build_id: 'B2', status: 'success', duration: 10 },
        summary: { total: 1, passed: 1, failed: 0, pass_rate: 100, failed_case_count: 0 },
        failures: [],
      },
    });
    apiMocks.getPipelineSpecResults.mockRejectedValue(new Error('spec boom'));
    const w = await mountActivated();

    const card = w.find('#pipeline-detail-latest-build');
    expect(card.text()).not.toContain('加载最近一次构建失败');
    expect(card.text()).toContain('100%');
    expect(w.findAll('.pd-spec-group')).toHaveLength(0);
    expect(card.text()).not.toContain('本次执行无失败用例');
    expect(w.find('.pd-latest-sub').text()).toBe('B2');
    w.unmount();
  });

  it('输入框按用例名过滤（500ms 防抖）并展示过滤提示与清除按钮', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 5, 15, 12, 0, 0));
    try {
      setPageParams({ pipeline_id: '900', case_filter: '用例A', from_failure: '1' });
      const w = mount(PipelineDetailPage);
      window.dispatchEvent(new Event('pipeline-detail-activate'));
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      for (let i = 0; i < 12; i += 1) await Promise.resolve();

      expect(w.find('#pipeline-detail-case-filter').element).toHaveProperty('value', '用例A');
      const rowsBefore = w.findAll('.n-data-table-stub > div');
      expect(rowsBefore).toHaveLength(1);
      expect(rowsBefore[0].text()).toContain('用例A');
      expect(w.find('.pd-case-mark').text()).toBe('用例A');
      expect(w.find('.pd-filter-hint').text()).toContain('用例名「用例A」');
      expect(w.find('.pd-filter-hint').text()).toContain('显示 1 / 3 条');
      expect(w.find('#pipeline-case-0').find('.pd-failure-card').exists()).toBe(true);

      await w.find('#pipeline-detail-case-filter').setValue('用例A');
      await w.find('.pd-filter-clear').trigger('click');
      for (let i = 0; i < 4; i += 1) await Promise.resolve();

      expect(w.findAll('.n-data-table-stub > div')).toHaveLength(3);
      expect(w.find('.pd-filter-hint').exists()).toBe(false);
      expect(w.find('#pipeline-detail-case-filter').element).toHaveProperty('value', '');
      expect(w.find('#pipeline-case-0').find('.pd-failure-card').exists()).toBe(false);

      await w.find('#pipeline-detail-case-filter').setValue('用例B');
      expect(w.findAll('.n-data-table-stub > div')).toHaveLength(3);
      vi.advanceTimersByTime(499);
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
      expect(w.findAll('.n-data-table-stub > div')).toHaveLength(3);
      vi.advanceTimersByTime(1);
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
      const rowsAfter = w.findAll('.n-data-table-stub > div');
      expect(rowsAfter).toHaveLength(1);
      expect(rowsAfter[0].text()).toContain('用例B');
      expect(w.find('.pd-filter-hint').text()).toContain('用例名「用例B」');
      w.unmount();
      vi.advanceTimersByTime(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('IME 组合输入期间不触发过滤，compositionend 后立即应用', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 5, 15, 12, 0, 0));
    try {
      setPageParams({ pipeline_id: '900' });
      const w = mount(PipelineDetailPage);
      window.dispatchEvent(new Event('pipeline-detail-activate'));
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      for (let i = 0; i < 12; i += 1) await Promise.resolve();

      const input = w.find('#pipeline-detail-case-filter');
      await input.trigger('compositionstart');
      await input.setValue('用例B');
      vi.advanceTimersByTime(600);
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
      expect(w.findAll('.n-data-table-stub > div')).toHaveLength(3);

      await input.trigger('compositionend');
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
      const rowsAfter = w.findAll('.n-data-table-stub > div');
      expect(rowsAfter).toHaveLength(1);
      expect(rowsAfter[0].text()).toContain('用例B');
      w.unmount();
      vi.advanceTimersByTime(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('选择失败原因与日期范围会过滤列表，并支持清除', async () => {
    const w = await mountActivated();

    await w.find('#pipeline-detail-reason-filter').setValue('1');
    await flushPromises();
    let rows = w.findAll('.n-data-table-stub > div');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain('用例B');
    expect(w.find('.pd-filter-hint').text()).toContain('失败原因「其他错误」');

    await w.find('#pipeline-detail-date-range').setValue('yesterday');
    await flushPromises();
    rows = w.findAll('.n-data-table-stub > div');
    expect(rows).toHaveLength(1);
    expect(w.find('.pd-filter-hint').text()).toContain('时间范围「昨天」');

    await findButton(w, '清除').trigger('click');
    await flushPromises();
    rows = w.findAll('.n-data-table-stub > div');
    expect(rows).toHaveLength(3);
    expect(w.find('.pd-filter-hint').exists()).toBe(false);
    expect(w.find('#pipeline-detail-date-range').element).toHaveProperty('value', 'all');
    expect(w.find('#pipeline-detail-reason-filter').element).toHaveProperty('value', '');
    w.unmount();
  });

  it('筛选后无匹配用例时展示带条件的中文空态', async () => {
    const w = await mountActivated();

    await w.find('#pipeline-detail-case-filter').setValue('不存在');
    await new Promise((resolve) => setTimeout(resolve, 560));
    await flushPromises();

    const listText = w.find('#pipeline-detail-case-list').text();
    expect(listText).toContain('没有匹配的用例（用例名「不存在」）');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);
    w.unmount();
  });

  it('无失败用例数据时显示「暂无用例记录」空态', async () => {
    apiMocks.getPipelineCasesAggregated.mockResolvedValue({
      code: 0,
      data: [],
      failure_reason_options: [],
    });
    const w = await mountActivated();

    expect(w.find('#pipeline-detail-case-list').text()).toContain('暂无用例记录');
    expect(w.find('.n-data-table-stub').exists()).toBe(false);
    expect(w.find('#pipeline-detail-stat-total').text()).toBe('0');
    w.unmount();
  });

  it('日期筛选（今天）按普通口径过滤用例', async () => {
    const w = await mountActivated();

    await w.find('#pipeline-detail-date-range').setValue('today');
    await flushPromises();
    const rows = w.findAll('.n-data-table-stub > div');
    expect(rows).toHaveLength(1);
    expect(rows[0].text()).toContain('用例A');
    expect(w.find('.pd-filter-hint').text()).toContain('时间范围「今天」');
    w.unmount();
  });

  it('参数 reason_filter 命中时选中对应下拉项，未命中时清空', async () => {
    setPageParams({
      pipeline_id: '900',
      reason_filter: '连接 10.0.0.9 超时',
    });
    const w1 = await mountActivated();
    expect(w1.find('#pipeline-detail-reason-filter').element).toHaveProperty('value', '0');
    expect(w1.findAll('.n-data-table-stub > div')).toHaveLength(1);
    w1.unmount();

    setPageParams({ pipeline_id: '900', reason_filter: '不存在的签名' });
    const w2 = await mountActivated();
    expect(w2.find('#pipeline-detail-reason-filter').element).toHaveProperty('value', '');
    expect(w2.findAll('.n-data-table-stub > div')).toHaveLength(3);
    w2.unmount();
  });

  it('点击「返回测试套」优先走 ConsoleRouter.go，未注入时回退 switchPage', async () => {
    const w = await mountActivated();

    await findButton(w, '返回测试套').trigger('click');
    expect(goCalls).toEqual([['test-suite', {}]]);
    expect(switchPageCalls).toEqual([]);

    Reflect.deleteProperty(window, 'ConsoleRouter');
    await findButton(w, '返回测试套').trigger('click');
    expect(switchPageCalls).toEqual([['test-suite', {}]]);
    w.unmount();
  });

  it('点击「同步构建」经确认后调用同步接口，提示汇总并重新加载环境与用例', async () => {
    const w = await mountActivated();
    apiMocks.getPipelineEnvStats.mockClear();
    apiMocks.getPipelineCasesAggregated.mockClear();

    await findButton(w, '同步构建').trigger('click');
    await flushPromises();
    await flushPromises();

    expect(dialogOptions?.content).toBe('确定要同步该流水线的构建任务和失败用例吗？');
    expect(apiMocks.syncPipelineBuildsById).toHaveBeenCalledWith('900');
    expect(toastCalls).toEqual([['同步完成！\n构建数: 2\n用例结果: 5\n失败记录: 1', 'success']]);
    expect(apiMocks.getPipelineEnvStats).toHaveBeenCalledTimes(1);
    expect(apiMocks.getPipelineCasesAggregated).toHaveBeenCalledTimes(1);
    w.unmount();
  });

  it('同步构建被取消时不调用接口；同步失败提示错误；缺少流水线ID时提示', async () => {
    apiMocks.dialogWarning.mockImplementation((options: DialogWarningOptions) => {
      dialogOptions = options;
    });
    const w = await mountActivated();

    await findButton(w, '同步构建').trigger('click');
    await flushPromises();
    expect(apiMocks.syncPipelineBuildsById).not.toHaveBeenCalled();
    w.unmount();

    apiMocks.dialogWarning.mockImplementation((options: DialogWarningOptions) => {
      dialogOptions = options;
      options.onPositiveClick?.();
    });
    apiMocks.syncPipelineBuildsById.mockRejectedValue(new Error('sync boom'));
    const w2 = await mountActivated();
    await findButton(w2, '同步构建').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(toastCalls).toContainEqual(['同步失败: sync boom', 'error']);
    w2.unmount();

    setPageParams({});
    const w3 = mount(PipelineDetailPage);
    window.dispatchEvent(new Event('pipeline-detail-activate'));
    await flushPromises();
    await findButton(w3, '同步构建').trigger('click');
    expect(toastCalls).toContainEqual(['未找到流水线ID', 'error']);
    w3.unmount();
  });

    it('同步结果中的 errors 与 error 提示会拼接到汇总文案并以错误样式提示', async () => {
    apiMocks.syncPipelineBuildsById.mockResolvedValue({
      success: false,
      builds: 1,
      errors: [{ error: '部分构建失败' }],
      error: '其余保持',
    });
    const w = await mountActivated();

    await findButton(w, '同步构建').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(toastCalls).toEqual([
        [
          '同步完成！\n构建数: 1\n用例结果: 0\n失败记录: 0\n\n错误: 部分构建失败\n\n提示: 其余保持',
          'error',
        ],
    ]);
    w.unmount();
  });

  it('点击「详情」打开失败详情弹窗，展示分组构建与失败记录', async () => {
    const w = await mountActivated();

    await w.find('#pipeline-case-0').trigger('click');
    const detailButton = w
      .find('#pipeline-case-0')
      .findAll('button')
      .find((button) => button.text() === '详情(1)');
    await detailButton!.trigger('click');
    await flushPromises();

    expect(w.find('.n-modal-stub').exists()).toBe(true);
    expect(w.find('.n-modal-title').text()).toBe('用例A - 失败详情');
    const body = w.find('.n-modal-stub').text();
    expect(body).toContain('失败原因:');
    expect(body).toContain('连接 10.0.0.1 超时');
    expect(body).toContain('涉及环境: 10.0.0.1');
    expect(body).toContain('共 1 个构建记录 / 1 次失败');
    expect(body).toContain('查看构建');
    expect(body).toContain('失败 1 次');
    expect(body).toContain('#34567890');
    w.unmount();
  });

  it('点击「分类」调用 openClassifyModal 并写入 _classifyContext', async () => {
    const w = await mountActivated();
    await w.find('#pipeline-case-0').trigger('click');
    const classifyButton = w
      .find('#pipeline-case-0')
      .findAll('button')
      .find((button) => button.text() === '分类');
    await classifyButton!.trigger('click');
    await flushPromises();

    expect(window._classifyContext).toEqual({
      pipelineId: '900',
      caseName: '用例A',
      failureReason: '连接 10.0.0.1 超时',
    });
    expect(window.openClassifyModal).toHaveBeenCalledWith('501', '产品bug', '待确认', {
      test_result: 'auto_failed',
      handle_result: 'unhandle',
      result_desc: '描述',
      test_result_detail: '',
    });
    w.unmount();
  });

  it('分类弹窗不可用或抛错时显示错误提示', async () => {
    Reflect.deleteProperty(window, 'openClassifyModal');
    const w = await mountActivated();
    await w.find('#pipeline-case-0').trigger('click');
    const classifyButton = () =>
      w
        .find('#pipeline-case-0')
        .findAll('button')
        .find((button) => button.text() === '分类');
    await classifyButton()!.trigger('click');
    expect(toastCalls).toContainEqual(['分类弹窗不可用', 'error']);

    window.openClassifyModal = vi.fn().mockRejectedValue(new Error('modal boom'));
    await classifyButton()!.trigger('click');
    await flushPromises();
    expect(toastCalls).toContainEqual(['打开分类弹窗失败: modal boom', 'error']);
    w.unmount();
  });

  it('提交 Issue：已有 failureId 时拉取模板并打开统一 Issue 弹窗', async () => {
    issueDraftMocks.openIssueDraft.mockClear();
    const w = await mountActivated();
    await w.find('#pipeline-case-0').trigger('click');
    const issueButton = w
      .find('#pipeline-case-0')
      .findAll('button')
      .find((button) => button.text() === '提交Issue');
    await issueButton!.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(apiMocks.getGitlabConfig).toHaveBeenCalled();
    expect(apiMocks.createFailureRecord).not.toHaveBeenCalled();
    expect(apiMocks.getPipelineFailureIssueTemplate).toHaveBeenCalledWith('501');
    expect(issueDraftMocks.openIssueDraft).toHaveBeenCalledWith({
      sourceType: 'failure',
      failureId: '501',
      title: '每日回归失败：用例A - 连接 10.0.0.1 超时',
      description: '模板正文',
      baseUrl: 'http://gitlab.example',
      project: 'proj/name',
      assignee: '李四',
      labels: 'bug, auto',
      loadConfig: false,
    });
    w.unmount();
  });

  it('提交 Issue：无 failureId 时先创建失败记录，创建失败提示错误', async () => {
    const noIdCases = CASES.map((item, index) =>
      index === 0
        ? {
            ...item,
            failure_details: item.failure_details.map((detail, detailIndex) =>
              detailIndex === 0 ? { ...detail, failure_id: undefined } : detail,
            ),
          }
        : item,
    );
    apiMocks.getPipelineCasesAggregated.mockResolvedValue({
      code: 0,
      data: noIdCases,
      failure_reason_options: REASON_OPTIONS,
    });
    const w = await mountActivated();
    await w.find('#pipeline-case-0').trigger('click');
    const issueButton = () =>
      w
        .find('#pipeline-case-0')
        .findAll('button')
        .find((button) => button.text() === '提交Issue');

    apiMocks.createFailureRecord.mockResolvedValueOnce({ success: false });
    await issueButton()!.trigger('click');
    await flushPromises();
    expect(toastCalls).toContainEqual(['获取数据失败: 创建失败记录失败', 'error']);

    apiMocks.createFailureRecord.mockResolvedValueOnce({ success: true, id: 888 });
    await issueButton()!.trigger('click');
    await flushPromises();
    await flushPromises();
    expect(apiMocks.createFailureRecord).toHaveBeenLastCalledWith({
      pipeline_id: '900',
      case_name: '用例A',
      real_case_name: '用例A',
      failure_reason: '连接 10.0.0.1 超时',
    });
    expect(apiMocks.getPipelineFailureIssueTemplate).toHaveBeenLastCalledWith('888');
    w.unmount();
  });

  it('提交 Issue 拉取配置失败时提示错误', async () => {
    apiMocks.getGitlabConfig.mockRejectedValue(new Error('gitlab down'));
    const w = await mountActivated();
    await w.find('#pipeline-case-0').trigger('click');
    const issueButton = w
      .find('#pipeline-case-0')
      .findAll('button')
      .find((button) => button.text() === '提交Issue');
    await issueButton!.trigger('click');
    await flushPromises();
    expect(toastCalls).toContainEqual(['获取数据失败: gitlab down', 'error']);
    w.unmount();
  });

  it('deactivate 清空状态与定时器，activate 重新加载并监听参数变化', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    vi.setSystemTime(new Date(2026, 5, 15, 12, 0, 0));
    try {
      const w = mount(PipelineDetailPage);
      window.dispatchEvent(new Event('pipeline-detail-activate'));
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      expect(w.findAll('.n-data-table-stub > div')).toHaveLength(3);

      await w.find('#pipeline-detail-case-filter').setValue('用例A');
      window.dispatchEvent(new Event('pipeline-detail-deactivate'));
      for (let i = 0; i < 4; i += 1) await Promise.resolve();
      expect(w.findAll('.n-data-table-stub > div')).toHaveLength(0);
      expect(w.find('h1#pipeline-detail-title').text()).toBe('测试套详情');
      expect(w.find('#pipeline-detail-info-name').text()).toBe('加载中...');

      setPageParams({ pipeline_id: '900', case_filter: '用例B' });
      apiMocks.getPipelineById.mockClear();
      window.dispatchEvent(new Event('pipeline-detail-activate'));
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      for (let i = 0; i < 12; i += 1) await Promise.resolve();
      expect(apiMocks.getPipelineById).toHaveBeenCalledTimes(1);
      const rows = w.findAll('.n-data-table-stub > div');
      expect(rows).toHaveLength(1);
      expect(rows[0].text()).toContain('用例B');
      w.unmount();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('卸载时移除 window 事件监听', async () => {
    apiMocks.getPipelineById.mockClear();
    apiMocks.getPipelineEnvStats.mockClear();
    apiMocks.getPipelineCasesAggregated.mockClear();
    const w = await mountActivated();
    const calls = apiMocks.getPipelineById.mock.calls.length;

    w.unmount();
    window.dispatchEvent(new Event('pipeline-detail-activate'));
    window.dispatchEvent(new Event('pipeline-detail-deactivate'));
    await flushPromises();
    expect(apiMocks.getPipelineById).toHaveBeenCalledTimes(calls);
  });

  it('宿主 #page-pipeline-detail 存在且不在 #page-cache 内时挂载自动激活', async () => {
    const host = document.createElement('div');
    host.id = 'page-pipeline-detail';
    document.body.appendChild(host);

    const w = mount(PipelineDetailPage);
    await flushPromises();
    await flushPromises();
    await flushPromises();

    expect(apiMocks.getPipelineById).toHaveBeenCalledWith('900');
    expect(w.findAll('.n-data-table-stub > div')).toHaveLength(3);
    w.unmount();
  });

  it('宿主位于 #page-cache 内时挂载不自动激活，收到 activate 事件后才加载', async () => {
    const cache = document.createElement('div');
    cache.id = 'page-cache';
    const host = document.createElement('div');
    host.id = 'page-pipeline-detail';
    cache.appendChild(host);
    document.body.appendChild(cache);

    const w = mount(PipelineDetailPage);
    await flushPromises();
    expect(apiMocks.getPipelineById).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('pipeline-detail-activate'));
    await flushPromises();
    await flushPromises();
    expect(apiMocks.getPipelineById).toHaveBeenCalledWith('900');
    w.unmount();
    cache.remove();
  });

  it('旧请求晚返回时不覆盖新一次激活的数据（请求序号防竞态）', async () => {
    let resolveFirst: ((value: unknown) => void) | undefined;
    apiMocks.getPipelineById
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ ...PIPELINE, name: '第二次流水线', version: 'v9' });

    const w = mount(PipelineDetailPage);
    window.dispatchEvent(new Event('pipeline-detail-activate'));
    await flushPromises();
    window.dispatchEvent(new Event('pipeline-detail-deactivate'));
    window.dispatchEvent(new Event('pipeline-detail-activate'));
    await flushPromises();
    await flushPromises();

    expect(w.find('h1#pipeline-detail-title').text()).toBe('第二次流水线 - 失败分析');
    resolveFirst?.({ ...PIPELINE, name: '过期流水线', version: 'v0' });
    await flushPromises();
    await flushPromises();

    expect(w.find('h1#pipeline-detail-title').text()).toBe('第二次流水线 - 失败分析');
    expect(w.find('#pipeline-detail-info-version').text()).toBe('v9');
    w.unmount();
  });

  it('defineExpose 暴露 activate/deactivate/refresh，refresh 会重新加载数据', async () => {
    const w = mount(PipelineDetailPage);
    const exposed = w.vm as unknown as {
      activate: () => void;
      deactivate: () => void;
      refresh: () => void;
    };
    expect(typeof exposed.activate).toBe('function');
    expect(typeof exposed.deactivate).toBe('function');
    expect(typeof exposed.refresh).toBe('function');

    exposed.activate();
    await flushPromises();
    await flushPromises();
    expect(apiMocks.getPipelineById).toHaveBeenCalledTimes(1);

    exposed.refresh();
    await flushPromises();
    await flushPromises();
    expect(apiMocks.getPipelineById).toHaveBeenCalledTimes(2);
    expect(apiMocks.getPipelineEnvStats).toHaveBeenCalledTimes(2);
    expect(apiMocks.getPipelineCasesAggregated).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('分类保存事件会重新拉取用例列表，非激活状态忽略', async () => {
    const w = await mountActivated();
    expect(apiMocks.getPipelineCasesAggregated).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new CustomEvent('pipeline-classify-saved'));
    await flushPromises();
    expect(apiMocks.getPipelineCasesAggregated).toHaveBeenCalledTimes(2);
    expect(apiMocks.getPipelineById).toHaveBeenCalledTimes(1);

    w.unmount();
    window.dispatchEvent(new CustomEvent('pipeline-classify-saved'));
    await flushPromises();
    expect(apiMocks.getPipelineCasesAggregated).toHaveBeenCalledTimes(2);
  });
});
