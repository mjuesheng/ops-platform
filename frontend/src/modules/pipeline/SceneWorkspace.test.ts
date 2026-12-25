import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const api = vi.hoisted(() => ({
  getTestScenes: vi.fn(),
  getSceneExecutionStats: vi.fn(),
  getSceneTimedTasksSummary: vi.fn(),
  deleteTestScene: vi.fn(),
  batchEditPipelines: vi.fn(),
  legacyErrorText: vi.fn((body: unknown) => {
    if (body && typeof body === 'object') {
      const rec = body as Record<string, unknown>;
      if (typeof rec.error === 'string' && rec.error) return rec.error;
      if (typeof rec.message === 'string' && rec.message) return rec.message;
      if (typeof rec.msg === 'string' && rec.msg) return rec.msg;
    }
    return '';
  }),
}));

const dialogMock = vi.hoisted(() => ({ warning: vi.fn() }));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  const NButton = defineComponent({
    name: 'NButton',
    props: { disabled: Boolean, loading: Boolean, type: String },
    emits: ['click'],
    setup(props, { slots, emit, attrs }) {
      return () =>
        h(
          'button',
          { ...attrs, disabled: props.disabled || props.loading, onClick: (e: MouseEvent) => emit('click', e) },
          slots.default?.(),
        );
    },
  });
  const NModal = defineComponent({
    name: 'NModal',
    props: { show: Boolean, title: String },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        props.show
          ? h('div', { class: 'scene-test-modal-stub', 'data-title': props.title ?? '' }, [
              slots.default?.(),
              slots.footer?.(),
            ])
          : null;
    },
  });
  return { NButton, NModal, useDialog: () => dialogMock };
});

vi.mock('../../api/pipeline', () => api);

vi.mock('./SceneEditModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'SceneEditModal',
      props: { show: Boolean, scene: { type: Object as () => Record<string, unknown> | null, default: null } },
      emits: ['update:show', 'saved'],
      setup(props, { emit }) {
        return () =>
          h('div', {
            class: 'stub-edit',
            'data-show': String(props.show),
            'data-scene-id': String(props.scene?.id ?? ''),
            onClick: () => emit('saved', { mode: 'create', sceneId: null }),
          });
      },
    }),
  };
});

vi.mock('./SceneManagePipelinesModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'SceneManagePipelinesModal',
      props: { show: Boolean, scene: { type: Object as () => Record<string, unknown> | null, default: null } },
      emits: ['update:show', 'changed'],
      setup(props) {
        return () =>
          h('div', {
            class: 'stub-manage',
            'data-show': String(props.show),
            'data-scene-id': String(props.scene?.id ?? ''),
          });
      },
    }),
  };
});

vi.mock('./SceneTimedTasksModal.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'SceneTimedTasksModal',
      props: { show: Boolean, scene: { type: Object as () => Record<string, unknown> | null, default: null } },
      emits: ['update:show', 'saved'],
      setup(props) {
        return () =>
          h('div', {
            class: 'stub-timed',
            'data-show': String(props.show),
            'data-scene-id': String(props.scene?.id ?? ''),
          });
      },
    }),
  };
});

import SceneWorkspace from './SceneWorkspace.vue';

const sceneOne = {
  id: 1,
  name: '验收测试场景',
  icon: '🧪',
  description: '场景描述',
  pipelines: [
    { pipeline_id: 101, pipeline_info_id: 1001, name: '流水线A', is_active: 1, issue_count: 2 },
    { pipeline_id: 102, pipeline_info_id: 1002, name: '流水线B', is_active: 1, issue_count: 1 },
  ],
};

const sceneTwo = {
  id: 2,
  name: '定时任务场景',
  icon: '🎯',
  description: '',
  pipelines: [],
};

let wrapper: ReturnType<typeof mount> | null = null;
let toastSpy: ReturnType<typeof vi.fn>;

function resetApi(): void {
  for (const fn of Object.values(api)) fn.mockReset();
  api.legacyErrorText.mockImplementation((body: unknown) => {
    if (body && typeof body === 'object') {
      const rec = body as Record<string, unknown>;
      if (typeof rec.error === 'string' && rec.error) return rec.error;
      if (typeof rec.message === 'string' && rec.message) return rec.message;
      if (typeof rec.msg === 'string' && rec.msg) return rec.msg;
    }
    return '';
  });
  api.getTestScenes.mockResolvedValue({ success: true, data: [sceneOne, sceneTwo] });
  api.getSceneExecutionStats.mockResolvedValue({
    data: [
      {
        scene_id: 1,
        last_execution_time: '2026-12-20 10:00:00',
        stats: { total: 10, pass: 8, fail: 2, running: 0, pending: 0, passRate: 80 },
      },
    ],
  });
  api.getSceneTimedTasksSummary.mockResolvedValue({
    data: [
      {
        scene_id: 1,
        task_count: 2,
        cycle_text: '每 6 小时',
        envs: ['198.51.100.67', '198.51.100.56', '198.51.100.10', '198.51.100.11'],
      },
      { scene_id: 2, task_count: 0, cycle_text: '', envs: [] },
    ],
  });
  api.deleteTestScene.mockResolvedValue({ success: true });
  api.batchEditPipelines.mockResolvedValue({ success: [{ name: '流水线A' }, { name: '流水线B' }], failed: [] });
  dialogMock.warning.mockReset();
}

function mountWorkspace(): ReturnType<typeof mount> {
  wrapper = mount(SceneWorkspace, { attachTo: document.body });
  return wrapper;
}

async function loadWorkspace(): Promise<void> {
  const w = mountWorkspace();
  await (w.vm as unknown as { load: (force?: boolean) => Promise<void> }).load();
  await flushPromises();
  await nextTick();
}

describe('SceneWorkspace 测试场景工作区', () => {
  beforeEach(() => {
    resetApi();
    toastSpy = vi.fn();
    window.showToast = toastSpy;
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.showToast;
    document.body.innerHTML = '';
  });

  it('未调用 load 前不请求接口，保留工具条与锚点', () => {
    mountWorkspace();
    expect(api.getTestScenes).not.toHaveBeenCalled();
    expect(api.getSceneExecutionStats).not.toHaveBeenCalled();
    expect(api.getSceneTimedTasksSummary).not.toHaveBeenCalled();
    expect(wrapper!.find('#scene-container').exists()).toBe(true);
    expect(wrapper!.find('#scene-count').text()).toBe('共 0 个场景');
    const createBtn = wrapper!.findAll('button').find((b) => b.text().includes('创建场景'));
    expect(createBtn).toBeTruthy();
    expect(wrapper!.findAll('button').some((b) => b.text().includes('刷新'))).toBe(true);
  });

  it('load 首次加载场景、执行统计与定时任务摘要并渲染卡片', async () => {
    await loadWorkspace();
    expect(api.getTestScenes).toHaveBeenCalledTimes(1);
    expect(api.getSceneExecutionStats).toHaveBeenCalledWith(30);
    expect(api.getSceneTimedTasksSummary).toHaveBeenCalledTimes(1);
    expect(wrapper!.find('#scene-count').text()).toBe('共 2 个场景');
    const container = wrapper!.find('#scene-container');
    expect(container.text()).toContain('验收测试场景');
    expect(container.text()).toContain('定时任务场景');
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain('🧪');
    expect(card.text()).toContain('已启用');
    expect(card.text()).toContain('管理流水线（2）');
    expect(card.text()).toContain('⏰ 配置定时任务');
    expect(card.text()).toContain('80%');
    expect(card.text()).toContain('通过 8');
    expect(card.text()).toContain('失败 2');
    expect(card.text()).toContain('问题数');
    expect(card.text()).toContain('每 6 小时');
    expect(card.text()).toContain('4 个环境');
    expect(card.text()).toContain('198.51.100.67 · 198.51.100.56 · 198.51.100.10');
    expect(card.text()).toContain('+1');
    // 无流水线场景：状态为未配置流水线，且不渲染启用/禁用按钮
    const card2 = wrapper!.find('.scene-card[data-scene-id="2"]');
    expect(card2.text()).toContain('未配置流水线');
    expect(card2.text()).toContain('⏰ 未配置定时任务');
    expect(card2.text()).not.toContain('启用场景');
    expect(card2.text()).not.toContain('禁用场景');
  });

  it('load(false) 已加载后不重复请求，refresh 强制刷新', async () => {
    await loadWorkspace();
    await (wrapper!.vm as unknown as { load: (f?: boolean) => Promise<void> }).load();
    await flushPromises();
    expect(api.getTestScenes).toHaveBeenCalledTimes(1);
    await (wrapper!.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await flushPromises();
    expect(api.getTestScenes).toHaveBeenCalledTimes(2);
  });

  it('强制刷新失败后允许后续非强制 load 重新加载', async () => {
    await loadWorkspace();
    api.getTestScenes.mockRejectedValueOnce(new Error('网络异常'));
    await (wrapper!.vm as unknown as { refresh: () => Promise<void> }).refresh();
    await flushPromises();
    expect(wrapper!.text()).toContain('加载失败: 网络异常');
    const before = api.getTestScenes.mock.calls.length;
    await (wrapper!.vm as unknown as { load: (force?: boolean) => Promise<void> }).load();
    await flushPromises();
    await nextTick();
    expect(api.getTestScenes.mock.calls.length).toBe(before + 1);
    expect(wrapper!.find('#scene-count').text()).toBe('共 2 个场景');
  });

  it('多场景并发启用禁用时各自保持加载态并累计结果弹窗', async () => {
    api.getTestScenes.mockResolvedValue({
      success: true,
      data: [
        sceneOne,
        {
          ...sceneTwo,
          pipelines: [{ pipeline_id: 201, pipeline_info_id: 2001, name: '流水线C', is_active: 1 }],
        },
      ],
    });
    await loadWorkspace();
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    api.batchEditPipelines
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve; }));
    const toggleButton = (id: number) => {
      const card = wrapper!.find(`.scene-card[data-scene-id="${id}"]`);
      return card.findAll('button').find((b) => b.text().includes('禁用场景'))!;
    };
    await toggleButton(1).trigger('click');
    await toggleButton(2).trigger('click');
    expect(toggleButton(1).attributes('disabled')).toBeDefined();
    expect(toggleButton(2).attributes('disabled')).toBeDefined();

    resolveFirst({ success: [{ name: '流水线A' }], failed: [{ name: '流水线B', error: '权限不足' }] });
    await flushPromises();
    expect(toggleButton(1).attributes('disabled')).toBeUndefined();
    expect(toggleButton(2).attributes('disabled')).toBeDefined();

    resolveSecond({ success: [{ name: '流水线C' }], failed: [{ name: '流水线D', error: '超时' }] });
    await flushPromises();
    const modal = wrapper!.find('.scene-test-modal-stub');
    expect(modal.exists()).toBe(true);
    expect(modal.attributes('data-title')).toBe('禁用结果：成功 2 / 失败 2');
    expect(modal.text()).toContain('✗ 流水线B: 权限不足');
    expect(modal.text()).toContain('✗ 流水线D: 超时');
  });

  it('刷新按钮触发强制刷新', async () => {
    await loadWorkspace();
    const refreshBtn = wrapper!.findAll('button').find((b) => b.text().includes('刷新'));
    expect(refreshBtn).toBeTruthy();
    await refreshBtn!.trigger('click');
    await flushPromises();
    expect(api.getTestScenes).toHaveBeenCalledTimes(2);
  });

  it('空状态展示暂无测试场景并可直接创建', async () => {
    api.getTestScenes.mockResolvedValue({ success: true, data: [] });
    mountWorkspace();
    await (wrapper!.vm as unknown as { load: () => Promise<void> }).load();
    await flushPromises();
    const empty = wrapper!.find('.scene-empty');
    expect(empty.exists()).toBe(true);
    expect(empty.text()).toContain('暂无测试场景');
    await empty.find('button').trigger('click');
    expect(wrapper!.find('.stub-edit').attributes('data-show')).toBe('true');
  });

  it('加载中显示加载态，加载失败显示可读错误', async () => {
    let rejectLoad: (e: Error) => void = () => undefined;
    api.getTestScenes.mockImplementation(
      () =>
        new Promise((_, reject) => {
          rejectLoad = reject;
        }),
    );
    mountWorkspace();
    const pending = (wrapper!.vm as unknown as { load: () => Promise<void> }).load();
    await nextTick();
    expect(wrapper!.find('.scene-state').text()).toContain('加载中...');
    rejectLoad(new Error('网络异常'));
    await pending;
    await flushPromises();
    const err = wrapper!.find('[role="alert"]');
    expect(err.exists()).toBe(true);
    expect(err.text()).toBe('加载失败: 网络异常');
    expect(wrapper!.find('.scene-card').exists()).toBe(false);
  });

  it('场景接口返回业务错误时显示可读错误而非空状态', async () => {
    api.getTestScenes.mockResolvedValue({ error: '未登录' });
    mountWorkspace();
    await (wrapper!.vm as unknown as { load: (force?: boolean) => Promise<void> }).load();
    await flushPromises();
    await nextTick();
    const err = wrapper!.find('[role="alert"]');
    expect(err.exists()).toBe(true);
    expect(err.text()).toBe('加载失败: 未登录');
    expect(wrapper!.find('.scene-empty').text()).not.toContain('暂无测试场景');
    expect(wrapper!.find('#scene-count').text()).toBe('共 0 个场景');
  });

  it('统计与摘要接口失败不阻断场景列表渲染', async () => {
    api.getSceneExecutionStats.mockRejectedValue(new Error('stats down'));
    api.getSceneTimedTasksSummary.mockRejectedValue(new Error('summary down'));
    await loadWorkspace();
    expect(wrapper!.findAll('.scene-card')).toHaveLength(2);
    expect(wrapper!.find('#scene-count').text()).toBe('共 2 个场景');
  });

  it('创建场景打开创建弹窗，saved 后强制刷新', async () => {
    await loadWorkspace();
    const createBtn = wrapper!.findAll('button').find((b) => b.text().includes('创建场景'));
    await createBtn!.trigger('click');
    const edit = wrapper!.find('.stub-edit');
    expect(edit.attributes('data-show')).toBe('true');
    expect(edit.attributes('data-scene-id')).toBe('');
    await edit.trigger('click');
    await flushPromises();
    expect(api.getTestScenes).toHaveBeenCalledTimes(2);
  });

  it('编辑场景将当前场景传入弹窗', async () => {
    await loadWorkspace();
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    const editBtn = card.find('button[title="编辑"]');
    expect(editBtn.exists()).toBe(true);
    await editBtn.trigger('click');
    const edit = wrapper!.find('.stub-edit');
    expect(edit.attributes('data-show')).toBe('true');
    expect(edit.attributes('data-scene-id')).toBe('1');
  });

  it('删除场景需确认，确认后调用接口、提示并刷新', async () => {
    await loadWorkspace();
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    await card.find('button[title="删除"]').trigger('click');
    await flushPromises();
    expect(dialogMock.warning).toHaveBeenCalledTimes(1);
    const args = dialogMock.warning.mock.calls[0][0] as { content: string; positiveText: string };
    expect(args.content).toContain('确定删除场景 "验收测试场景"？');
    expect(args.content).toContain('该场景下的流水线关联也会被移除。');
    expect(args.positiveText).toBe('删除');
    expect(api.deleteTestScene).toHaveBeenCalledWith(1);
    expect(toastSpy).toHaveBeenCalledWith('场景已删除', 'success');
    expect(api.getTestScenes).toHaveBeenCalledTimes(2);
  });

  it('删除场景失败提示错误且不刷新整体列表', async () => {
    await loadWorkspace();
    api.deleteTestScene.mockResolvedValue({ success: false, error: '场景不存在' });
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    await wrapper!.find('.scene-card[data-scene-id="1"] button[title="删除"]').trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('删除失败: 场景不存在', 'error');
    expect(api.getTestScenes).toHaveBeenCalledTimes(1);
  });

  it('删除场景抛异常时提示异常信息', async () => {
    await loadWorkspace();
    api.deleteTestScene.mockRejectedValue(new Error('网络中断'));
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    await wrapper!.find('.scene-card[data-scene-id="1"] button[title="删除"]').trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('删除失败: 网络中断', 'error');
  });

  it('管理流水线打开管理弹窗并传入场景', async () => {
    await loadWorkspace();
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    const manageBtn = card.findAll('button').find((b) => b.text().includes('管理流水线'));
    expect(manageBtn).toBeTruthy();
    await manageBtn!.trigger('click');
    const manage = wrapper!.find('.stub-manage');
    expect(manage.attributes('data-show')).toBe('true');
    expect(manage.attributes('data-scene-id')).toBe('1');
  });

  it('定时任务弹窗：无流水线提示拒绝打开，有流水线正常打开', async () => {
    await loadWorkspace();
    const card2 = wrapper!.find('.scene-card[data-scene-id="2"]');
    const timedBtn2 = card2.findAll('button').find((b) => b.text().includes('配置定时任务'));
    await timedBtn2!.trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('该场景下没有流水线，请先添加', 'error');
    expect(wrapper!.find('.stub-timed').attributes('data-show')).toBe('false');

    const card1 = wrapper!.find('.scene-card[data-scene-id="1"]');
    const timedBtn1 = card1.findAll('button').find((b) => b.text().includes('配置定时任务'));
    await timedBtn1!.trigger('click');
    const timed = wrapper!.find('.stub-timed');
    expect(timed.attributes('data-show')).toBe('true');
    expect(timed.attributes('data-scene-id')).toBe('1');
  });

  it('禁用场景：确认后调用批量接口并提示成功、刷新', async () => {
    await loadWorkspace();
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    const toggleBtn = card.findAll('button').find((b) => b.text().includes('禁用场景'));
    expect(toggleBtn).toBeTruthy();
    await toggleBtn!.trigger('click');
    await flushPromises();
    const args = dialogMock.warning.mock.calls[0][0] as { content: string; positiveText: string };
    expect(args.content).toContain('确认禁用场景「验收测试场景」下的 2 条流水线？');
    expect(args.content).toContain('禁用后会同步到 CRH，已禁用的流水线保持不变。');
    expect(args.positiveText).toBe('禁用');
    expect(api.batchEditPipelines).toHaveBeenCalledWith({
      pipeline_ids: [1001, 1002],
      action: 'update_active',
      values: 'disable',
    });
    expect(toastSpy).toHaveBeenCalledWith('禁用完成: 成功 2 条流水线已禁用', 'success');
    expect(api.getTestScenes).toHaveBeenCalledTimes(2);
  });

  it('部分流水线操作失败时展示结果弹窗', async () => {
    await loadWorkspace();
    api.batchEditPipelines.mockResolvedValue({
      success: [{ name: '流水线A' }],
      failed: [{ name: '流水线B', error: '权限不足' }],
    });
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    const toggleBtn = card.findAll('button').find((b) => b.text().includes('禁用场景'));
    await toggleBtn!.trigger('click');
    await flushPromises();
    const modal = wrapper!.find('.scene-test-modal-stub');
    expect(modal.exists()).toBe(true);
    expect(modal.attributes('data-title')).toBe('禁用结果：成功 1 / 失败 1');
    expect(modal.text()).toContain('✓ 流水线A');
    expect(modal.text()).toContain('✗ 流水线B: 权限不足');
    expect(api.getTestScenes).toHaveBeenCalledTimes(2);
  });

  it('启用场景时调用 enable 且成功提示对应文案', async () => {
    api.getTestScenes.mockResolvedValue({
      success: true,
      data: [
        {
          id: 3,
          name: '部分启用场景',
          pipelines: [
            { pipeline_id: 201, pipeline_info_id: 2001, name: 'A', is_active: 1 },
            { pipeline_id: 202, pipeline_info_id: 2002, name: 'B', is_active: 0 },
          ],
        },
      ],
    });
    await loadWorkspace();
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    api.batchEditPipelines.mockResolvedValue({ success: [{ name: 'A' }, { name: 'B' }], failed: [] });
    const card = wrapper!.find('.scene-card[data-scene-id="3"]');
    expect(card.text()).toContain('部分启用');
    const toggleBtn = card.findAll('button').find((b) => b.text().includes('启用场景'));
    await toggleBtn!.trigger('click');
    await flushPromises();
    expect(api.batchEditPipelines).toHaveBeenCalledWith({
      pipeline_ids: [2001, 2002],
      action: 'update_active',
      values: 'enable',
    });
    expect(toastSpy).toHaveBeenCalledWith('启用完成: 成功 2 条流水线已启用', 'success');
  });

  it('批次接口返回 error 字段时提示失败且不刷新', async () => {
    await loadWorkspace();
    api.batchEditPipelines.mockResolvedValue({ error: 'CRH 不可用' });
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    await card.findAll('button').find((b) => b.text().includes('禁用场景'))!.trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('禁用失败: CRH 不可用', 'error');
    expect(api.getTestScenes).toHaveBeenCalledTimes(1);
  });

  it('批次接口抛异常时提示失败且不刷新', async () => {
    await loadWorkspace();
    api.batchEditPipelines.mockRejectedValue(new Error('超时'));
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    await card.findAll('button').find((b) => b.text().includes('禁用场景'))!.trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('禁用失败: 超时', 'error');
    expect(api.getTestScenes).toHaveBeenCalledTimes(1);
  });

  it('流水线缺少 pipeline_info_id 时拒绝启用/禁用并提示', async () => {
    api.getTestScenes.mockResolvedValue({
      success: true,
      data: [
        {
          id: 4,
          name: '缺字段场景',
          pipelines: [{ pipeline_id: 301, name: 'A', is_active: 1 }],
        },
      ],
    });
    await loadWorkspace();
    dialogMock.warning.mockImplementation((options: { onPositiveClick?: () => void }) => {
      options.onPositiveClick?.();
    });
    const card = wrapper!.find('.scene-card[data-scene-id="4"]');
    await card.findAll('button').find((b) => b.text().includes('禁用场景'))!.trigger('click');
    await flushPromises();
    expect(api.batchEditPipelines).not.toHaveBeenCalled();
    expect(toastSpy).toHaveBeenCalledWith('场景下流水线缺少 pipeline_info_id，无法操作', 'error');
  });

  it('执行统计与定时摘要按 scene_id 匹配，未匹配场景不显示摘要', async () => {
    api.getSceneTimedTasksSummary.mockResolvedValue({ data: [] });
    api.getSceneExecutionStats.mockResolvedValue({ data: [] });
    await loadWorkspace();
    const card = wrapper!.find('.scene-card[data-scene-id="1"]');
    expect(card.find('.scene-timed').exists()).toBe(false);
    expect(card.text()).toContain('未执行');
    expect(card.text()).toContain('—');
  });

  it('并发 load 共享同一在途请求', async () => {
    let resolveScenes: (v: unknown) => void = () => undefined;
    api.getTestScenes.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveScenes = resolve;
        }),
    );
    mountWorkspace();
    const exposed = wrapper!.vm as unknown as { load: (f?: boolean) => Promise<void>; refresh: () => Promise<void> };
    const p1 = exposed.load();
    const p2 = exposed.refresh();
    await nextTick();
    expect(api.getTestScenes).toHaveBeenCalledTimes(1);
    resolveScenes({ success: true, data: [sceneOne] });
    await Promise.all([p1, p2]);
    await flushPromises();
    expect(wrapper!.findAll('.scene-card')).toHaveLength(1);
  });

  it('卸载后未完成的加载不再写回状态且不报错', async () => {
    let resolveScenes: (v: unknown) => void = () => undefined;
    api.getTestScenes.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveScenes = resolve;
        }),
    );
    mountWorkspace();
    const exposed = wrapper!.vm as unknown as { load: () => Promise<void> };
    const pending = exposed.load();
    await nextTick();
    wrapper!.unmount();
    wrapper = null;
    resolveScenes({ success: true, data: [sceneOne] });
    await pending;
    await flushPromises();
    expect(toastSpy).not.toHaveBeenCalled();
    expect(document.body.textContent || '').not.toContain('验收测试场景');
  });

  it('管理弹窗 changed 事件触发强制刷新', async () => {
    await loadWorkspace();
    const manage = wrapper!.findComponent({ name: 'SceneManagePipelinesModal' });
    await manage.vm.$emit('changed');
    await flushPromises();
    expect(api.getTestScenes).toHaveBeenCalledTimes(2);
  });
});
