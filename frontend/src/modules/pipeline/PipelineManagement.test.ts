import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import PipelineManagement from './PipelineManagement.vue';
import {
  closePipelineDetailModal,
  openPipelineDetailModal,
  pipelineDetailModal,
} from './pipelineModals';
import type { EnvPipelineEnvRow, EnvPipelineSummary, EnvPipelineTimeRange } from './pipelineEnvModel';

const mocks = vi.hoisted(() => ({ getEnvPipelines: vi.fn() }));

vi.mock('../../api/pipeline', () => ({ getEnvPipelines: mocks.getEnvPipelines }));

const suiteStub = vi.hoisted(() => ({
  load: vi.fn(() => Promise.resolve()),
  reload: vi.fn(() => Promise.resolve()),
  applyEnvFilter: vi.fn(),
  exitBatchMode: vi.fn(),
  closeBatchEditModal: vi.fn(),
  isBatchMode: vi.fn(() => false),
}));

vi.mock('./PipelineSuiteList.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'PipelineSuiteList',
      setup(_props, { expose }) {
        expose(suiteStub);
        return () => h('div', { id: 'ts-suite-table-container' }, '流水线列表');
      },
    }),
  };
});

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      name: 'NButton',
      props: {
        type: { type: String, default: 'default' },
        secondary: { type: Boolean, default: false },
      },
      emits: ['click'],
      setup(_props, { slots, emit }) {
        return () =>
          h(
            'button',
            { type: 'button', class: 'n-button-stub', onClick: () => emit('click') },
            slots.default?.(),
          );
      },
    }),
    NModal: defineComponent({
      name: 'NModal',
      props: {
        show: { type: Boolean, default: false },
        title: { type: String, default: '' },
        preset: { type: String, default: '' },
      },
      emits: ['update:show'],
      setup(props, { slots }) {
        return () => (props.show ? h('div', { class: 'n-modal-stub' }, slots.default?.()) : null);
      },
    }),
  };
});

interface ManagementExpose {
  loadView(view?: 'suite' | 'env-pipeline-matrix', force?: boolean): Promise<void>;
  refresh(): Promise<void>;
  reloadSuite(page?: number, force?: boolean): Promise<void>;
  reload(page?: number, force?: boolean): Promise<void>;
  jumpToSuiteListByEnv(envIp: string): Promise<void>;
  applyEnvFilter(envIp: string): Promise<void>;
  loadOverview(force?: boolean): Promise<void>;
  openEnvPipeline(): Promise<void>;
  setEnvPipelineTimeRange(range: EnvPipelineTimeRange): void;
  closeDetailModal(): void;
  closeBatchEditModal(): void;
  exitBatchMode(): void;
  isBatchMode(): boolean;
}

function iso(hour = 9, minute = 0): string {
  const date = new Date();
  date.setHours(hour, minute, 0, 0);
  return date.toISOString();
}

function build(name: string, status: string): EnvPipelineSummary {
  return { name, recent_builds: [{ status, last_execution_time: iso(hourFromStatus(status)) }] };
}

function hourFromStatus(status: string): number {
  return status === 'success' ? 10 : 9;
}

function fixtureRows(): EnvPipelineEnvRow[] {
  return [
    {
      env_ip: '192.0.2.10',
      product: 'HCI',
      version: '1.0',
      status: 'idle',
      pipelines: [build('清单流水线 A', 'fail')],
    },
    {
      env_ip: '192.0.2.20',
      product: 'HCI',
      version: '1.0',
      status: 'idle',
      pipelines: [build('清单流水线 B', 'success')],
    },
  ];
}

function response(rows: EnvPipelineEnvRow[]) {
  return { success: true, data: rows };
}

function mountManagement() {
  return mount(PipelineManagement, { attachTo: document.body });
}

function vmOf(wrapper: ReturnType<typeof mountManagement>): ManagementExpose {
  return wrapper.vm as unknown as ManagementExpose;
}

describe('PipelineManagement 流水线管理编排', () => {
  beforeEach(() => {
    mocks.getEnvPipelines.mockReset();
    mocks.getEnvPipelines.mockResolvedValue(response(fixtureRows()));
    suiteStub.load.mockClear();
    suiteStub.reload.mockClear();
    suiteStub.applyEnvFilter.mockClear();
    suiteStub.exitBatchMode.mockClear();
    suiteStub.closeBatchEditModal.mockClear();
    suiteStub.isBatchMode.mockClear();
    suiteStub.isBatchMode.mockReturnValue(false);
    closePipelineDetailModal();
  });

  it('默认按流水线视图：tab 状态、按钮语义与总览折叠且不请求接口', () => {
    const wrapper = mountManagement();

    expect(wrapper.find('#test-suite-tab-suite').classes()).toContain('active');
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix').classes()).not.toContain('active');
    expect(wrapper.find('#test-suite-tab-suite #ts-suite-table-container').text()).toBe('流水线列表');
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix #env-pipeline-matrix-container').exists()).toBe(true);

    const group = wrapper.find('.pipeline-view-switch');
    expect(group.attributes('role')).toBe('group');
    expect(group.attributes('aria-label')).toBe('流水线视角');
    const suiteBtn = wrapper.find('[data-pipeline-view="suite"]');
    const envBtn = wrapper.find('[data-pipeline-view="env-pipeline-matrix"]');
    expect(suiteBtn.text()).toBe('按流水线');
    expect(envBtn.text()).toBe('按环境');
    expect(suiteBtn.attributes('aria-pressed')).toBe('true');
    expect(envBtn.attributes('aria-pressed')).toBe('false');
    expect(suiteBtn.attributes('aria-controls')).toBe('test-suite-tab-suite');
    expect(envBtn.attributes('aria-controls')).toBe('test-suite-tab-env-pipeline-matrix');
    expect(suiteBtn.classes()).toContain('tab-btn');
    expect(envBtn.classes()).toContain('tab-btn');

    const details = wrapper.find('#pipeline-overview-details');
    expect((details.element as HTMLDetailsElement).open).toBe(false);
    expect(details.find('#env-pipeline-overview').exists()).toBe(true);
    expect(wrapper.find('#env-pipeline-count').text()).toBe('');

    expect(suiteStub.load).not.toHaveBeenCalled();
    expect(mocks.getEnvPipelines).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('loadView 切换子视图并转发加载参数', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    await vm.loadView();
    expect(suiteStub.load).toHaveBeenCalledTimes(1);
    expect(suiteStub.load).toHaveBeenLastCalledWith(false);
    expect(mocks.getEnvPipelines).not.toHaveBeenCalled();

    await vm.loadView('suite', true);
    expect(suiteStub.load).toHaveBeenLastCalledWith(true);

    await vm.loadView('env-pipeline-matrix');
    await flushPromises();
    await nextTick();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix').classes()).toContain('active');
    expect(wrapper.find('#test-suite-tab-suite').classes()).not.toContain('active');
    expect(wrapper.find('#env-pipeline-matrix-container').text()).toContain('192.0.2.10');
    expect(wrapper.find('#env-pipeline-matrix-container').text()).toContain('清单流水线 A');
    expect(suiteStub.load).toHaveBeenCalledTimes(2);

    // 缺省参数保持当前视图（矩阵），不清空也不回到 suite
    await vm.loadView();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix').classes()).toContain('active');
    expect(suiteStub.load).toHaveBeenCalledTimes(2);

    await vm.loadView('suite');
    expect(wrapper.find('#test-suite-tab-suite').classes()).toContain('active');
    expect(suiteStub.load).toHaveBeenLastCalledWith(false);
    wrapper.unmount();
  });

  it('点击「按环境」「按流水线」按钮切换视图并更新 aria-pressed', async () => {
    const wrapper = mountManagement();

    await wrapper.find('[data-pipeline-view="suite"]').trigger('click');
    await flushPromises();
    expect(suiteStub.load).toHaveBeenCalledTimes(1);
    expect(suiteStub.load).toHaveBeenLastCalledWith(false);
    expect(wrapper.find('[data-pipeline-view="suite"]').attributes('aria-pressed')).toBe('true');

    await wrapper.find('[data-pipeline-view="env-pipeline-matrix"]').trigger('click');
    await flushPromises();
    await nextTick();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('[data-pipeline-view="env-pipeline-matrix"]').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('[data-pipeline-view="suite"]').attributes('aria-pressed')).toBe('false');
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix').classes()).toContain('active');
    expect(wrapper.find('#test-suite-tab-suite').classes()).not.toContain('active');
    expect(wrapper.find('#env-pipeline-matrix-container').text()).toContain('清单流水线 A');

    await wrapper.find('[data-pipeline-view="suite"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('#test-suite-tab-suite').classes()).toContain('active');
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix').classes()).not.toContain('active');
    wrapper.unmount();
  });

  it('refresh 刷新当前子视图且总览折叠时不请求总览接口', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    await vm.refresh();
    expect(suiteStub.load).toHaveBeenCalledTimes(1);
    expect(suiteStub.load).toHaveBeenLastCalledWith(true);
    expect(mocks.getEnvPipelines).not.toHaveBeenCalled();

    suiteStub.load.mockClear();
    await vm.loadView('env-pipeline-matrix');
    await flushPromises();
    expect(suiteStub.load).not.toHaveBeenCalled();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);

    await vm.refresh();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(2);
    expect(suiteStub.load).not.toHaveBeenCalled();
    expect(wrapper.find('#env-pipeline-matrix-container').text()).toContain('清单流水线 A');
    wrapper.unmount();
  });

  it('总览已展开时 refresh 同时刷新总览与当前子视图', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    await vm.openEnvPipeline();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect((wrapper.find('#pipeline-overview-details').element as HTMLDetailsElement).open).toBe(true);

    await vm.refresh();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(2);
    expect(suiteStub.load).toHaveBeenCalledTimes(1);
    expect(suiteStub.load).toHaveBeenLastCalledWith(true);
    expect(wrapper.find('#env-pipeline-count').text()).toBe('2 个环境');
    wrapper.unmount();
  });

  it('reloadSuite 与 reload 转发到子组件 reload', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    await vm.reloadSuite(2, true);
    expect(suiteStub.reload).toHaveBeenCalledTimes(1);
    expect(suiteStub.reload).toHaveBeenLastCalledWith(2, true);

    await vm.reload();
    expect(suiteStub.reload).toHaveBeenLastCalledWith(1, false);

    await vm.reload(3, true);
    expect(suiteStub.reload).toHaveBeenLastCalledWith(3, true);
    expect(suiteStub.load).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('jumpToSuiteListByEnv 从矩阵切回流水线视图并在首次加载后应用环境过滤', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    await vm.loadView('env-pipeline-matrix');
    await flushPromises();
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix').classes()).toContain('active');

    await vm.jumpToSuiteListByEnv('192.0.2.20');
    await flushPromises();
    await nextTick();
    expect(wrapper.find('#test-suite-tab-suite').classes()).toContain('active');
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix').classes()).not.toContain('active');
    expect(wrapper.find('[data-pipeline-view="suite"]').attributes('aria-pressed')).toBe('true');
    expect(suiteStub.load).toHaveBeenCalledTimes(1);
    expect(suiteStub.applyEnvFilter).toHaveBeenCalledTimes(1);
    expect(suiteStub.applyEnvFilter).toHaveBeenLastCalledWith('192.0.2.20');

    // 已加载后再次跳转不再重复加载，只应用过滤
    suiteStub.load.mockClear();
    suiteStub.applyEnvFilter.mockClear();
    await vm.jumpToSuiteListByEnv('192.0.2.10');
    expect(suiteStub.load).not.toHaveBeenCalled();
    expect(suiteStub.applyEnvFilter).toHaveBeenCalledWith('192.0.2.10');
    wrapper.unmount();
  });

  it('点击总览概览卡中的环境 IP 文本会切换流水线视图、加载列表并应用环境过滤', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    await vm.openEnvPipeline();
    await flushPromises();
    await nextTick();

    const overview = wrapper.find('#env-pipeline-overview');
    expect(overview.text()).toContain('通过率');
    const timeline = wrapper.find('#env-pipeline-timeline');
    expect(timeline.text()).toContain('流水线触发时间轴');
    expect(wrapper.find('#env-pipeline-count').text()).toBe('2 个环境');

    const firstIp = wrapper.find('#env-pipeline-summary .summary-ip');
    expect(firstIp.text()).toBe('192.0.2.10');
    await firstIp.trigger('click');
    await flushPromises();
    await nextTick();

    expect(suiteStub.load).toHaveBeenCalledTimes(1);
    expect(suiteStub.applyEnvFilter).toHaveBeenCalledWith('192.0.2.10');
    expect(wrapper.find('#test-suite-tab-suite').classes()).toContain('active');
    expect(wrapper.find('#test-suite-tab-env-pipeline-matrix').classes()).not.toContain('active');
    wrapper.unmount();
  });

  it('openEnvPipeline 展开总览并加载，loadOverview 按 force 转发', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    await vm.openEnvPipeline();
    await flushPromises();
    expect((wrapper.find('#pipeline-overview-details').element as HTMLDetailsElement).open).toBe(true);
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(wrapper.find('#env-pipeline-overview').text()).toContain('通过率');

    await vm.loadOverview();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);

    await vm.loadOverview(true);
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(2);

    // 重复打开已加载的总览不重复请求
    await vm.openEnvPipeline();
    await flushPromises();
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('setEnvPipelineTimeRange 转发矩阵范围切换', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    await vm.loadView('env-pipeline-matrix');
    await flushPromises();
    await nextTick();
    const container = wrapper.find('#env-pipeline-matrix-container');
    expect(container.text()).toContain('今天');
    expect(wrapper.find('#env-matrix-btn-today').attributes('aria-pressed')).toBe('true');

    vm.setEnvPipelineTimeRange('yesterday');
    await nextTick();
    expect(container.text()).toContain('昨天');
    expect(wrapper.find('#env-matrix-btn-yesterday').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('#env-matrix-btn-today').attributes('aria-pressed')).toBe('false');
    expect(mocks.getEnvPipelines).toHaveBeenCalledTimes(1);
    expect(suiteStub.load).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('共享详情弹窗打开后渲染标题与 HTML 内容，点击关闭调用关闭接口', async () => {
    const wrapper = mountManagement();
    expect(wrapper.find('#detail-modal').exists()).toBe(false);

    openPipelineDetailModal('批量改环境', '<div class="batch-edit-body">批量改环境内容</div>');
    await nextTick();

    expect(wrapper.find('.n-modal-stub').exists()).toBe(true);
    expect(wrapper.find('.n-modal-stub').attributes('style')).toContain('width: 920px');
    expect(wrapper.find('.n-modal-stub').attributes('style')).toContain('max-width: calc(100vw - 48px)');
    expect(wrapper.find('#detail-modal').exists()).toBe(true);
    expect(wrapper.find('#detail-modal-title').text()).toBe('批量改环境');
    const body = wrapper.find('#detail-modal-body');
    expect(body.html()).toContain('批量改环境内容');
    expect(body.find('.batch-edit-body').text()).toBe('批量改环境内容');

    await wrapper.find('.n-button-stub').trigger('click');
    await nextTick();
    expect(wrapper.find('#detail-modal').exists()).toBe(false);
    expect(pipelineDetailModal.show).toBe(false);
    wrapper.unmount();
  });

  it('NModal 的 update:show(false) 与 closeDetailModal 都会关闭弹窗', async () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    openPipelineDetailModal('环境详情: 192.0.2.10', '<p>详情内容</p>');
    await nextTick();
    expect(wrapper.find('#detail-modal-title').text()).toBe('环境详情: 192.0.2.10');

    const modal = wrapper.findComponent({ name: 'NModal' });
    expect(modal.exists()).toBe(true);
    modal.vm.$emit('update:show', false);
    await nextTick();
    expect(pipelineDetailModal.show).toBe(false);
    expect(wrapper.find('#detail-modal').exists()).toBe(false);

    openPipelineDetailModal('再次打开', '<p>内容</p>');
    await nextTick();
    expect(pipelineDetailModal.show).toBe(true);
    expect(pipelineDetailModal.title).toBe('再次打开');
    vm.closeDetailModal();
    await nextTick();
    expect(pipelineDetailModal.show).toBe(false);
    expect(wrapper.find('#detail-modal').exists()).toBe(false);

    // update:show(true) 不会错误关闭已打开的弹窗
    openPipelineDetailModal('保持打开', '<p>内容</p>');
    await nextTick();
    modal.vm.$emit('update:show', true);
    await nextTick();
    expect(pipelineDetailModal.show).toBe(true);
    expect(wrapper.find('#detail-modal').exists()).toBe(true);
    wrapper.unmount();
  });

  it('closeBatchEditModal、exitBatchMode、isBatchMode 转发到子组件', () => {
    const wrapper = mountManagement();
    const vm = vmOf(wrapper);

    expect(vm.isBatchMode()).toBe(false);
    suiteStub.isBatchMode.mockReturnValue(true);
    expect(vm.isBatchMode()).toBe(true);

    vm.closeBatchEditModal();
    expect(suiteStub.closeBatchEditModal).toHaveBeenCalledTimes(1);
    vm.exitBatchMode();
    expect(suiteStub.exitBatchMode).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});
