import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getTestScene: vi.fn(),
  getPipelines: vi.fn(),
  addScenePipelines: vi.fn(),
  removeScenePipeline: vi.fn(),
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

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  const NButton = defineComponent({
    name: 'NButton',
    props: { disabled: Boolean, loading: Boolean, type: String, quaternary: Boolean, size: String },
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
    props: { show: Boolean },
    emits: ['update:show'],
    setup(props, { slots }) {
      return () =>
        props.show
          ? h('div', { class: 'scene-test-modal-stub' }, [
              slots.header?.(),
              slots.default?.(),
              slots.footer?.(),
            ])
          : null;
    },
  });
  const NCheckbox = defineComponent({
    name: 'NCheckbox',
    props: { checked: Boolean, indeterminate: Boolean, disabled: Boolean, label: String },
    emits: ['update:checked'],
    setup(props, { emit, attrs }) {
      return () =>
        h('label', { ...attrs }, [
          h('input', {
            type: 'checkbox',
            checked: props.checked,
            disabled: props.disabled,
            onChange: (e: Event) => emit('update:checked', (e.target as HTMLInputElement).checked),
          }),
          h('span', props.label ?? ''),
        ]);
    },
  });
  const NInput = defineComponent({
    name: 'NInput',
    props: { value: { type: [String, Number], default: '' }, inputProps: Object, placeholder: String, size: String },
    emits: ['update:value', 'keyup'],
    setup(props, { emit, attrs }) {
      return () =>
        h('input', {
          ...(props.inputProps || {}),
          ...attrs,
          value: String(props.value ?? ''),
          onInput: (e: Event) => emit('update:value', (e.target as HTMLInputElement).value),
          onKeyup: (e: KeyboardEvent) => emit('keyup', e),
        });
    },
  });
  return { NButton, NModal, NCheckbox, NInput };
});

vi.mock('../../api/pipeline', () => api);

import SceneManagePipelinesModal from './SceneManagePipelinesModal.vue';

const scene = {
  id: 1,
  name: '验收测试场景',
  pipelines: [
    { pipeline_id: 101, pipeline_info_id: 1001, name: '流水线A', issue_count: 2 },
    { pipeline_id: 102, pipeline_info_id: 1002, name: '流水线B' },
  ],
};

const allPipelines = [
  { pipeline_id: 101, name: '流水线A', version: 'v1', suite_type: 'stability' },
  { pipeline_id: 103, name: '流水线C', version: 'v1', suite_type: 'stability' },
  { pipeline_id: 104, name: '流水线D', version: 'v2', suite_type: 'performance' },
];

let wrapper: ReturnType<typeof mount> | null = null;
let toastSpy: ReturnType<typeof vi.fn>;

function mountModal() {
  wrapper = mount(SceneManagePipelinesModal, { props: { show: true, scene: JSON.parse(JSON.stringify(scene)) } });
  return wrapper;
}

beforeEach(() => {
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
  api.getTestScene.mockResolvedValue({
    success: true,
    data: { id: 1, name: '验收测试场景', pipelines: JSON.parse(JSON.stringify(scene.pipelines)) },
  });
  api.getPipelines.mockResolvedValue({ success: true, data: allPipelines });
  toastSpy = vi.fn();
  window.showToast = toastSpy as unknown as typeof window.showToast;
  window.open = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  wrapper?.unmount();
  wrapper = null;
});

describe('SceneManagePipelinesModal 管理流水线弹窗', () => {
  it('打开时刷新场景详情并渲染已关联流水线、数量徽标与问题数', async () => {
    const w = mountModal();
    await flushPromises();
    expect(api.getTestScene).toHaveBeenCalledWith(1);
    expect(w.find('#manage-pipelines-count-badge').text()).toBe('(2)');
    const names = w.findAll('.scene-pl-name').map((n) => n.text());
    expect(names).toEqual(['流水线A', '流水线B']);
    expect(w.find('.scene-pl-issue-badge').text()).toBe('2 问题');
    expect(w.text()).toContain('已关联流水线（2）');
    const nameBtn = w.findAll('.scene-pl-name')[0];
    expect(nameBtn.attributes('title')).toBe('在新标签页打开详情');
    await nameBtn.trigger('click');
    expect(window.open).toHaveBeenCalledWith(expect.stringContaining('#pipeline-detail?pipeline_id=101'), '_blank');
  });

  it('场景无已关联流水线时显示空态并可切换到添加视图', async () => {
    api.getTestScene.mockResolvedValue({ success: true, data: { id: 1, name: '空场景', pipelines: [] } });
    const w = mount(SceneManagePipelinesModal, { props: { show: true, scene: { id: 1, name: '空场景', pipelines: [] } } });
    await flushPromises();
    expect(w.text()).toContain('该场景还没有关联流水线');
    const addBtn = w.findAll('button').find((b) => b.text().includes('+ 添加流水线'))!;
    await addBtn.trigger('click');
    await flushPromises();
    expect(api.getPipelines).toHaveBeenCalledWith({ page: 1, limit: 1000 });
  });

  it('移除流水线立即隐藏并提示，撤销后不发 DELETE', async () => {
    vi.useFakeTimers();
    const w = mountModal();
    await flushPromises();
    await w.findAll('.scene-pl-remove')[0].trigger('click');
    expect(w.findAll('.scene-pl-name').map((n) => n.text())).toEqual(['流水线B']);
    expect(toastSpy).toHaveBeenCalledWith('已移除 流水线A（3 秒内可撤销）', 'info');
    const undoBtn = w.findAll('button').find((b) => b.text() === '撤销移除')!;
    expect(undoBtn).toBeTruthy();
    await undoBtn.trigger('click');
    expect(w.findAll('.scene-pl-name').map((n) => n.text())).toEqual(['流水线A', '流水线B']);
    expect(toastSpy).toHaveBeenCalledWith('已撤销移除 流水线A', 'success');
    await vi.advanceTimersByTimeAsync(3500);
    await flushPromises();
    expect(api.removeScenePipeline).not.toHaveBeenCalled();
  });

  it('撤销窗口过期后执行删除并通知父级刷新', async () => {
    vi.useFakeTimers();
    api.removeScenePipeline.mockResolvedValue({ success: true });
    const w = mountModal();
    await flushPromises();
    await w.findAll('.scene-pl-remove')[1].trigger('click');
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(api.removeScenePipeline).toHaveBeenCalledWith(1, 102);
    expect(w.emitted('changed')).toBeTruthy();
    expect(w.findAll('button').some((b) => b.text() === '撤销移除')).toBe(false);
  });

  it('删除失败时提示并回滚列表', async () => {
    vi.useFakeTimers();
    api.removeScenePipeline.mockResolvedValue({ error: '删除冲突' });
    const w = mountModal();
    await flushPromises();
    await w.findAll('.scene-pl-remove')[0].trigger('click');
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('移除 流水线A 失败: 删除冲突', 'error');
    expect(w.findAll('.scene-pl-name').map((n) => n.text())).toEqual(['流水线A', '流水线B']);
    expect(w.emitted('changed')).toBeUndefined();
  });

  it('卸载时清理撤销定时器并立即提交待删除项', async () => {
    vi.useFakeTimers();
    api.removeScenePipeline.mockResolvedValue({ success: true });
    const w = mountModal();
    await flushPromises();
    await w.findAll('.scene-pl-remove')[0].trigger('click');
    w.unmount();
    wrapper = null;
    await flushPromises();
    expect(api.removeScenePipeline).toHaveBeenCalledWith(1, 101);
    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();
    expect(api.removeScenePipeline).toHaveBeenCalledTimes(1);
  });

  it('关闭弹窗时立即提交待删除项，不重复发送', async () => {
    vi.useFakeTimers();
    api.removeScenePipeline.mockResolvedValue({ success: true });
    const w = mountModal();
    await flushPromises();
    await w.findAll('.scene-pl-remove')[0].trigger('click');
    await w.setProps({ show: false });
    await flushPromises();
    expect(api.removeScenePipeline).toHaveBeenCalledWith(1, 101);
    await vi.advanceTimersByTimeAsync(5000);
    await flushPromises();
    expect(api.removeScenePipeline).toHaveBeenCalledTimes(1);
  });

  it('获取场景流水线失败或响应异常时显示错误', async () => {
    api.getTestScene.mockResolvedValueOnce({ success: false, error: '场景不存在' });
    const w = mountModal();
    await flushPromises();
    expect(w.find('[role="alert"]').text()).toBe('获取流水线列表失败: 场景不存在');

    api.getTestScene.mockResolvedValueOnce({ success: true, data: { id: 1, name: '坏数据', pipelines: 'x' } });
    await w.setProps({ show: false });
    await w.setProps({ show: true });
    await flushPromises();
    expect(w.find('[role="alert"]').text()).toBe('获取流水线列表失败: 响应格式异常');
  });

  it('添加视图加载流水线树、标记已关联项并支持搜索过滤', async () => {
    const w = mountModal();
    await flushPromises();
    const addBtn = w.findAll('button').filter((b) => b.text() === '+ 添加流水线')[1] ?? w.findAll('button').find((b) => b.text().includes('+ 添加流水线'))!;
    await addBtn.trigger('click');
    await flushPromises();
    expect(w.find('.scene-test-modal-stub').text()).toContain('+ 添加流水线 · 验收测试场景');
    expect(w.find('#pipeline-tree-container').text()).toContain('v1');
    expect(w.find('#pipeline-tree-container').text()).toContain('v2');
    expect(w.findAll('.scene-pl-item-name').map((n) => n.text())).toEqual(['流水线A', '流水线C', '流水线D']);
    expect(w.find('.scene-pl-item.is-existing').text()).toContain('已关联');
    expect(w.find('.scene-pl-item.is-existing input').attributes('disabled')).toBeDefined();
    expect(w.find('#selected-pipeline-count').text()).toBe('0');
    expect(w.find('#add-pipelines-submit-btn').attributes('disabled')).toBeDefined();

    await w.find('#pipeline-search').setValue('流水线D');
    await w.find('#pipeline-search').trigger('keyup', { key: 'Enter' });
    await flushPromises();
    expect(w.findAll('.scene-pl-item-name').map((n) => n.text())).toEqual(['流水线D']);
  });

  it('勾选与全选更新计数并在提交成功后刷新列表', async () => {
    api.addScenePipelines.mockResolvedValue({ success: true });
    const w = mountModal();
    await flushPromises();
    const addBtn = w.findAll('button').filter((b) => b.text() === '+ 添加流水线')[0] ?? w.findAll('button').find((b) => b.text().includes('+ 添加流水线'))!;
    await addBtn.trigger('click');
    await flushPromises();

    const allCheckbox = w.find('#select-all-pipelines input');
    await allCheckbox.setValue(true);
    expect(w.find('#selected-pipeline-count').text()).toBe('2');
    const submitBtn = w.find('#add-pipelines-submit-btn');
    expect(submitBtn.text()).toBe('添加（2）');
    expect(submitBtn.attributes('disabled')).toBeUndefined();

    api.getTestScene.mockResolvedValue({
      success: true,
      data: {
        id: 1,
        name: '验收测试场景',
        pipelines: [
          ...scene.pipelines,
          { pipeline_id: 103, pipeline_info_id: 1003, name: '流水线C' },
          { pipeline_id: 104, pipeline_info_id: 1004, name: '流水线D' },
        ],
      },
    });
    await submitBtn.trigger('click');
    await flushPromises();
    expect(api.addScenePipelines).toHaveBeenCalledWith(1, ['103', '104']);
    expect(toastSpy).toHaveBeenCalledWith('已添加 2 条流水线', 'success');
    expect(w.emitted('changed')).toBeTruthy();
    expect(w.find('#manage-pipelines-count-badge').text()).toBe('(4)');
    expect(w.findAll('.scene-pl-name').map((n) => n.text())).toEqual([
      '流水线A',
      '流水线B',
      '流水线C',
      '流水线D',
    ]);
    expect(w.find('#pipeline-search').exists()).toBe(false);
  });

  it('未勾选时提交提示请先勾选且不调用接口', async () => {
    const w = mountModal();
    await flushPromises();
    const addBtn = w.findAll('button').filter((b) => b.text() === '+ 添加流水线')[0] ?? w.findAll('button').find((b) => b.text().includes('+ 添加流水线'))!;
    await addBtn.trigger('click');
    await flushPromises();
    const submitBtn = w.find('#add-pipelines-submit-btn');
    expect(submitBtn.attributes('disabled')).toBeDefined();
    await submitBtn.trigger('click');
    expect(api.addScenePipelines).not.toHaveBeenCalled();
  });

  it('添加失败提示错误文案并保留当前视图', async () => {
    api.addScenePipelines.mockResolvedValue({ error: '流水线不存在' });
    const w = mountModal();
    await flushPromises();
    const addBtn = w.findAll('button').filter((b) => b.text() === '+ 添加流水线')[0] ?? w.findAll('button').find((b) => b.text().includes('+ 添加流水线'))!;
    await addBtn.trigger('click');
    await flushPromises();
    await w.find('#select-all-pipelines input').setValue(true);
    await w.find('#add-pipelines-submit-btn').trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('添加失败: 流水线不存在', 'error');
    expect(w.find('#pipeline-search').exists()).toBe(true);
  });

  it('加载流水线列表失败显示错误状态', async () => {
    api.getPipelines.mockRejectedValue(new Error('网关不可用'));
    const w = mountModal();
    await flushPromises();
    const addBtn = w.findAll('button').filter((b) => b.text() === '+ 添加流水线')[0] ?? w.findAll('button').find((b) => b.text().includes('+ 添加流水线'))!;
    await addBtn.trigger('click');
    await flushPromises();
    expect(w.find('[role="alert"]').text()).toBe('获取流水线列表失败: 网关不可用');
  });

  it('并发移除时单条回滚不复活另一条已删除的流水线', async () => {
    vi.useFakeTimers();
    api.removeScenePipeline.mockImplementation((_id: number, pipelineId: number) =>
      Promise.resolve(
        pipelineId === 101 ? { error: '删除冲突' } : { success: true },
      ),
    );
    const w = mountModal();
    await flushPromises();
    await w.findAll('.scene-pl-remove')[0].trigger('click');
    await w.findAll('.scene-pl-remove')[0].trigger('click');
    expect(w.findAll('.scene-pl-name')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('移除 流水线A 失败: 删除冲突', 'error');
    expect(w.findAll('.scene-pl-name').map((n) => n.text())).toEqual(['流水线A']);
    expect(w.emitted('changed')).toBeTruthy();
  });

  it('切换场景后忽略先前场景的过期刷新响应', async () => {
    let resolveFirst!: (value: unknown) => void;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    api.getTestScene.mockImplementation((id: number) =>
      id === 1
        ? firstPromise
        : Promise.resolve({
            success: true,
            data: { id: 2, name: '场景2', pipelines: [{ pipeline_id: 201, name: '流水线X' }] },
          }),
    );
    const w = mount(SceneManagePipelinesModal, {
      props: { show: true, scene: JSON.parse(JSON.stringify(scene)) },
    });
    wrapper = w;
    await flushPromises();
    await w.setProps({ show: false });
    await w.setProps({
      show: true,
      scene: { id: 2, name: '场景2', pipelines: [{ pipeline_id: 201, name: '流水线X' }] },
    });
    await flushPromises();
    expect(w.findAll('.scene-pl-name').map((n) => n.text())).toEqual(['流水线X']);

    resolveFirst({
      success: true,
      data: { id: 1, name: '验收测试场景', pipelines: [{ pipeline_id: 101, name: '流水线A' }] },
    });
    await flushPromises();
    expect(w.findAll('.scene-pl-name').map((n) => n.text())).toEqual(['流水线X']);
  });

  it('关闭并重新打开后忽略过期的添加视图加载结果', async () => {
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    const secondPromise = new Promise((resolve) => {
      resolveSecond = resolve;
    });
    api.getPipelines
      .mockImplementationOnce(() => firstPromise)
      .mockImplementationOnce(() => secondPromise);
    const w = mountModal();
    await flushPromises();
    const findAdd = () => w.findAll('button').find((b) => b.text().includes('+ 添加流水线'))!;
    await findAdd().trigger('click');
    await flushPromises();
    await w.setProps({ show: false });
    await w.setProps({ show: true });
    await flushPromises();
    await findAdd().trigger('click');
    await flushPromises();

    resolveSecond({ success: true, data: allPipelines });
    await flushPromises();
    expect(w.find('#pipeline-tree-container').text()).toContain('流水线C');

    resolveFirst({
      success: true,
      data: [{ pipeline_id: 999, name: '旧流水线', version: 'v0', suite_type: 'stability' }],
    });
    await flushPromises();
    expect(w.find('#pipeline-tree-container').text()).not.toContain('旧流水线');
    expect(w.find('#pipeline-tree-container').text()).toContain('流水线C');
  });
});
