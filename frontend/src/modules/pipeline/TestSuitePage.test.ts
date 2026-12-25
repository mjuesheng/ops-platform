import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const api = vi.hoisted(() => ({
  syncPipelines: vi.fn(),
  syncPipelineBuilds: vi.fn(),
}));

const mgmt = vi.hoisted(() => ({
  loadView: vi.fn(),
  reload: vi.fn(),
  loadOverview: vi.fn(),
  openEnvPipeline: vi.fn(),
  exitBatchMode: vi.fn(),
  isBatchMode: vi.fn(),
  closeDetailModal: vi.fn(),
  closeBatchEditModal: vi.fn(),
  jumpToSuiteListByEnv: vi.fn(),
  applyEnvFilter: vi.fn(),
}));

const analysis = vi.hoisted(() => ({
  loadView: vi.fn(),
  refresh: vi.fn(),
  switchView: vi.fn(),
}));

const scene = vi.hoisted(() => ({
  load: vi.fn(),
  refresh: vi.fn(),
  openCreateSceneModal: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  const NButton = defineComponent({
    name: 'NButton',
    props: { disabled: Boolean },
    emits: ['click'],
    setup(props, { slots, emit }) {
      return () =>
        h(
          'button',
          {
            disabled: props.disabled,
            onClick: (event: MouseEvent) => emit('click', event),
          },
          slots.default?.(),
        );
    },
  });
  return { NButton };
});

vi.mock('lucide-vue-next', async () => {
  const { defineComponent, h } = await import('vue');
  const makeIcon = (name: string) =>
    defineComponent({ name, setup: () => () => h('i', { 'aria-hidden': 'true' }) });
  return { RefreshCw: makeIcon('RefreshCw'), Settings: makeIcon('Settings') };
});

vi.mock('../../api/pipeline', () => api);

vi.mock('./PipelineManagement.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'PipelineManagement',
      setup(_, { expose }) {
        expose(mgmt);
        return () => h('div', { class: 'stub-management' });
      },
    }),
  };
});

vi.mock('./PipelineAnalysis.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'PipelineAnalysis',
      setup(_, { expose }) {
        expose(analysis);
        return () => h('div', { class: 'stub-analysis' });
      },
    }),
  };
});

vi.mock('./SceneWorkspace.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'SceneWorkspace',
      setup(_, { expose }) {
        expose(scene);
        return () => h('div', { class: 'stub-scene' });
      },
    }),
  };
});

vi.mock('./PipelineConfigModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'PipelineConfigModal',
      props: { show: Boolean },
      emits: ['update:show'],
      setup(props) {
        return () => h('div', { class: 'stub-config', 'data-show': String(props.show) });
      },
    }),
  };
});

import TestSuitePage from './TestSuitePage.vue';

interface MountOptions {
  params?: Record<string, string>;
  cached?: boolean;
}

let wrapper: ReturnType<typeof mount> | null = null;
let toastSpy: ReturnType<typeof vi.fn>;

function resetMocks(): void {
  for (const group of [mgmt, analysis, scene]) {
    for (const fn of Object.values(group)) fn.mockReset();
  }
  mgmt.loadView.mockResolvedValue(undefined);
  mgmt.reload.mockResolvedValue(undefined);
  mgmt.loadOverview.mockResolvedValue(undefined);
  mgmt.isBatchMode.mockReturnValue(false);
  analysis.loadView.mockResolvedValue(undefined);
  analysis.refresh.mockResolvedValue(undefined);
  scene.load.mockResolvedValue(undefined);
  api.syncPipelines.mockReset();
  api.syncPipelineBuilds.mockReset();
}

function mountPage(options: MountOptions = {}): ReturnType<typeof mount> {
  const params = options.params ?? {};
  window.getPageParams = vi.fn(() => params);
  if (options.cached) {
    document.body.innerHTML = '<div id="page-cache"><div id="page-test-suite"></div></div>';
  } else {
    document.body.innerHTML = '<div id="page-test-suite"></div>';
  }
  wrapper = mount(TestSuitePage, { attachTo: document.body });
  return wrapper;
}

beforeEach(() => {
  resetMocks();
  toastSpy = vi.fn();
  window.showToast = toastSpy;
  document.getElementById('pipeline-overview-details')?.remove();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
  delete window.getPageParams;
  delete window.showToast;
  delete window.testSuiteSuiteAllData;
});

describe('流水线页面根组件', () => {
  it('渲染页头操作、工作区切换与三个工作区面板', async () => {
    const page = mountPage();
    await flushPromises();

    expect(page.find('h1').text()).toBe('流水线');
    expect(page.find('#ts-sync-pipelines-btn').text()).toContain('同步流水线');
    expect(page.find('#ts-sync-builds-btn').text()).toContain('同步构建');
    expect(page.text()).toContain('默认配置');
    expect(page.text()).toContain('刷新');

    const workspaceButtons = page.findAll('[data-pipeline-workspace]');
    expect(workspaceButtons.map((b) => b.text())).toEqual(['流水线管理', '执行分析', '测试场景']);
    expect(workspaceButtons[0].attributes('aria-pressed')).toBe('true');
    expect(workspaceButtons[1].attributes('aria-pressed')).toBe('false');

    expect(page.find('#pipeline-management-workspace').exists()).toBe(true);
    expect(page.find('#pipeline-analysis-workspace').exists()).toBe(true);
    expect(page.find('#test-suite-tab-scene').exists()).toBe(true);
    expect((page.find('#pipeline-management-workspace').element as HTMLElement).style.display).not.toBe('none');
    expect((page.find('#pipeline-analysis-workspace').element as HTMLElement).style.display).toBe('none');
    expect(page.find('.stub-management').exists()).toBe(true);
    expect(page.find('.stub-analysis').exists()).toBe(true);
    expect(page.find('.stub-scene').exists()).toBe(true);
  });

  it('按路由参数 tab=failure 进入执行分析并加载失败视图', async () => {
    mountPage({ params: { tab: 'failure' } });
    await flushPromises();

    expect(analysis.loadView).toHaveBeenCalledWith('failure', false);
    expect(mgmt.loadView).not.toHaveBeenCalled();
    expect(scene.load).not.toHaveBeenCalled();
    const buttons = document.querySelectorAll('[data-pipeline-workspace]');
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect((document.getElementById('pipeline-analysis-workspace') as HTMLElement).style.display).not.toBe('none');
    expect((document.getElementById('pipeline-management-workspace') as HTMLElement).style.display).toBe('none');
  });

  it('按路由参数 tab=env-pipeline-matrix 进入环境矩阵视图', async () => {
    mountPage({ params: { tab: 'env-pipeline-matrix' } });
    await flushPromises();

    expect(mgmt.loadView).toHaveBeenCalledWith('env-pipeline-matrix', false);
    expect(analysis.loadView).not.toHaveBeenCalled();
  });

  it('按路由参数 tab=scene 进入测试场景工作区', async () => {
    mountPage({ params: { tab: 'scene' } });
    await flushPromises();

    expect(scene.load).toHaveBeenCalled();
    expect(mgmt.loadView).not.toHaveBeenCalled();
    expect((document.getElementById('test-suite-tab-scene') as HTMLElement).style.display).not.toBe('none');
  });

  it('tab=env-pipeline 打开环境总览并切换到流水线列表', async () => {
    mountPage({ params: { tab: 'env-pipeline' } });
    await flushPromises();

    expect(mgmt.openEnvPipeline).toHaveBeenCalled();
    expect(mgmt.loadView).toHaveBeenCalledWith('suite', false);
  });

  it('带 env 参数进入时套用环境列筛选', async () => {
    mountPage({ params: { tab: 'failure', env: '10.0.0.8' } });
    await flushPromises();

    expect(analysis.loadView).toHaveBeenCalledWith('failure', false);
    expect(mgmt.applyEnvFilter).toHaveBeenCalledWith('10.0.0.8');
  });

  it('工作区按钮切换时加载对应视图', async () => {
    const page = mountPage();
    await flushPromises();
    expect(mgmt.loadView).toHaveBeenCalledWith('suite', false);

    await page.find('[data-pipeline-workspace="analysis"]').trigger('click');
    await flushPromises();
    expect(analysis.loadView).toHaveBeenCalledWith('failure', false);

    await page.find('[data-pipeline-workspace="scene"]').trigger('click');
    await flushPromises();
    expect(scene.load).toHaveBeenCalled();

    await page.find('[data-pipeline-workspace="management"]').trigger('click');
    await flushPromises();
    const calls = mgmt.loadView.mock.calls;
    expect(calls[calls.length - 1]).toEqual(['suite', false]);
  });

  it('切换已加载的 tab 时在批量模式下退出批量模式', async () => {
    mountPage();
    await flushPromises();
    mgmt.isBatchMode.mockReturnValue(true);

    window.testSuiteSwitchTab?.('failure');
    await flushPromises();

    expect(mgmt.exitBatchMode).toHaveBeenCalled();
    expect(analysis.loadView).toHaveBeenCalledWith('failure', false);
  });

  it('刷新当前视图时先刷新展开的环境总览', async () => {
    mountPage();
    await flushPromises();
    const details = document.createElement('details');
    details.id = 'pipeline-overview-details';
    details.open = true;
    document.body.appendChild(details);

    await window.refreshTestSuite?.();

    expect(mgmt.loadOverview).toHaveBeenCalledWith(true);
    expect(mgmt.loadView).toHaveBeenLastCalledWith('suite', true);
    details.remove();
  });

  it('测试场景工作区刷新时强制重新加载场景数据', async () => {
    mountPage({ params: { tab: 'scene' } });
    await flushPromises();
    expect(scene.load).toHaveBeenLastCalledWith(false);

    await window.refreshTestSuite?.();
    await flushPromises();
    expect(scene.load).toHaveBeenLastCalledWith(true);
  });

  it('全局桥接函数转调子组件与接口，卸载时清理', async () => {
    mountPage();
    await flushPromises();

    expect(window.testSuiteSuiteAllData).toEqual([]);
    window.jumpToSuiteListByEnv?.('10.0.0.2');
    expect(mgmt.jumpToSuiteListByEnv).toHaveBeenCalledWith('10.0.0.2');
    window.filterSuiteByEnv?.('10.0.0.3');
    expect(mgmt.applyEnvFilter).toHaveBeenCalledWith('10.0.0.3');
    window.loadTestSuiteData?.();
    expect(analysis.refresh).toHaveBeenCalled();
    window.loadTestSuiteSuiteData?.();
    expect(mgmt.reload).toHaveBeenCalledWith();
    window.closeDetailModal?.();
    expect(mgmt.closeDetailModal).toHaveBeenCalled();
    window.closeBatchEditModal?.();
    expect(mgmt.closeBatchEditModal).toHaveBeenCalled();
    window.exitBatchMode?.();
    expect(mgmt.exitBatchMode).toHaveBeenCalled();

    wrapper?.unmount();
    wrapper = null;
    expect(window.initTestSuitePage).toBeUndefined();
    expect(window.destroyTestSuitePage).toBeUndefined();
    expect(window.switchPipelineWorkspace).toBeUndefined();
    expect(window.testSuiteSwitchTab).toBeUndefined();
    expect(window.refreshTestSuite).toBeUndefined();
    expect(window.syncPipelines).toBeUndefined();
    expect(window.syncAllBuilds).toBeUndefined();
    expect(window.openConfigModal).toBeUndefined();
    expect(window.closeConfigModal).toBeUndefined();
    expect(window.loadTestSuiteData).toBeUndefined();
    expect(window.loadTestSuiteSuiteData).toBeUndefined();
  });

  it('页面位于 #page-cache 内时不自动激活，初始化函数可手动激活', async () => {
    mountPage({ cached: true });
    await flushPromises();

    expect(mgmt.loadView).not.toHaveBeenCalled();
    expect(typeof window.initTestSuitePage).toBe('function');

    window.initTestSuitePage?.();
    await flushPromises();
    expect(mgmt.loadView).toHaveBeenCalledWith('suite', false);
  });

  it('默认配置弹窗开关与卸载关闭', async () => {
    const page = mountPage();
    await flushPromises();
    const configButton = page.findAll('button').find((b) => b.text().includes('默认配置'));
    expect(configButton).toBeDefined();

    await configButton!.trigger('click');
    expect(page.find('.stub-config').attributes('data-show')).toBe('true');

    window.closeConfigModal?.();
    await nextTick();
    expect(page.find('.stub-config').attributes('data-show')).toBe('false');

    await configButton!.trigger('click');
    expect(page.find('.stub-config').attributes('data-show')).toBe('true');
    page.unmount();
    wrapper = null;
    expect(mgmt.closeDetailModal).toHaveBeenCalled();
    expect(mgmt.closeBatchEditModal).toHaveBeenCalled();
  });

  it('同步流水线成功时汇总提示并刷新列表，失败与异常提示错误', async () => {
    mountPage();
    await flushPromises();
    api.syncPipelines
      .mockResolvedValueOnce({
        success: true,
        summary: { '6.12.0': { fetched: 5, inserted: 2, updated: 1, configsInserted: 3 } },
      })
      .mockResolvedValueOnce({ success: false, errors: [{ error: '接口超时' }] });

    await window.syncPipelines?.();

    const successMsg = String(toastSpy.mock.calls[0]?.[0] ?? '');
    expect(successMsg).toContain('同步完成!');
    expect(successMsg).toContain('6.12.0: 获取5条, 新增2条, 更新1条, 配置新增3条');
    expect(toastSpy.mock.calls[0]?.[1]).toBe('success');
    expect(mgmt.reload).toHaveBeenCalledWith(1, true);

    await window.syncPipelines?.();
    expect(toastSpy).toHaveBeenLastCalledWith('同步失败: 接口超时', 'error');

    api.syncPipelines.mockRejectedValueOnce(new Error('网络中断'));
    await window.syncPipelines?.();
    expect(toastSpy).toHaveBeenLastCalledWith('同步失败: 网络中断', 'error');
  });

  it('同步构建显示计时并刷新列表，成功汇总与失败提示', async () => {
    mountPage();
    await flushPromises();
    api.syncPipelineBuilds.mockResolvedValueOnce({
      success: true,
      pipelines: 5,
      builds: 6,
      cases: 7,
      failures: 8,
    });

    await window.syncAllBuilds?.();

    const msg = String(toastSpy.mock.calls[0]?.[0] ?? '');
    expect(msg).toContain('重拉完成（');
    expect(msg).toContain('流水线5个, 新增构建6条, 用例7条, 失败8条');
    expect(toastSpy.mock.calls[0]?.[1]).toBe('success');
    expect(mgmt.reload).toHaveBeenCalledWith(1, true);

    api.syncPipelineBuilds.mockResolvedValueOnce({ success: false, error: '网关错误' });
    await window.syncAllBuilds?.();
    expect(toastSpy).toHaveBeenLastCalledWith('同步失败: 网关错误', 'error');

    api.syncPipelineBuilds.mockRejectedValueOnce(new Error('连接断开'));
    await window.syncAllBuilds?.();
    expect(toastSpy).toHaveBeenLastCalledWith('同步失败: 连接断开', 'error');
  });

  it('同步流水线进行中按钮禁用并显示同步中文案', async () => {
    const page = mountPage();
    await flushPromises();
    let resolveSync: ((value: { success: boolean }) => void) | undefined;
    api.syncPipelines.mockReturnValue(
      new Promise((resolve) => {
        resolveSync = resolve;
      }),
    );

    const button = page.find('#ts-sync-pipelines-btn');
    await button.trigger('click');
    await nextTick();
    expect(button.text()).toContain('⏳ 同步中...');
    expect(button.attributes('disabled')).toBeDefined();

    resolveSync?.({ success: true });
    await flushPromises();
    expect(button.text()).toContain('同步流水线');
    expect(button.attributes('disabled')).toBeUndefined();
  });
});
