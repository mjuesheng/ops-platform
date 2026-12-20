import { flushPromises, mount } from '@vue/test-utils';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';

const api = vi.hoisted(() => ({
  createTestScene: vi.fn(),
  updateTestScene: vi.fn(),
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
  const NForm = defineComponent({
    name: 'NForm',
    setup(_, { slots }) {
      return () => h('form', slots.default?.());
    },
  });
  const NFormItem = defineComponent({
    name: 'NFormItem',
    props: { label: String },
    setup(props, { slots }) {
      return () => h('div', { class: 'n-form-item-stub' }, [h('span', props.label ?? ''), slots.default?.()]);
    },
  });
  const NInput = defineComponent({
    name: 'NInput',
    props: { value: { type: [String, Number], default: '' }, inputProps: Object, type: String },
    emits: ['update:value', 'keyup'],
    setup(props, { emit, attrs }) {
      return () =>
        h(props.type === 'textarea' ? 'textarea' : 'input', {
          ...(props.inputProps || {}),
          ...attrs,
          value: String(props.value ?? ''),
          onInput: (e: Event) => emit('update:value', (e.target as HTMLInputElement).value),
        });
    },
  });
  return { NButton, NModal, NForm, NFormItem, NInput };
});

vi.mock('../../api/pipeline', () => api);

import SceneEditModal from './SceneEditModal.vue';
import type { SceneRow } from './sceneWorkspaceModel';

let wrapper: ReturnType<typeof mount> | null = null;
let toastSpy: ReturnType<typeof vi.fn>;

function mountModal(scene: SceneRow | null = null) {
  wrapper = mount(SceneEditModal, { props: { show: true, scene } });
  return wrapper;
}

function findInput(w: ReturnType<typeof mount>, id: string) {
  return w.find(`#${id}`);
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
  toastSpy = vi.fn();
  window.showToast = toastSpy as unknown as typeof window.showToast;
});

describe('SceneEditModal 场景创建/编辑弹窗', () => {
  it('创建模式标题与按钮文案正确，未填名称阻止提交并提示', async () => {
    const w = mountModal(null);
    expect(w.find('.scene-test-modal-stub').attributes('data-title')).toBe('创建测试场景');
    const submitBtn = w.findAll('button').find((b) => b.text().includes('创建'));
    expect(submitBtn).toBeTruthy();
    await submitBtn!.trigger('click');
    await flushPromises();
    expect(api.createTestScene).not.toHaveBeenCalled();
    expect(toastSpy).toHaveBeenCalledWith('请输入场景名称', 'error');
    expect(w.find('[role="alert"]').text()).toBe('请输入场景名称');
  });

  it('创建成功提交清洗后的载荷、提示并通知 saved', async () => {
    api.createTestScene.mockResolvedValue({ success: true });
    const w = mountModal(null);
    await findInput(w, 'scene-name').setValue('  TL5稳定性专项  ');
    await findInput(w, 'scene-icon').setValue('  ');
    await findInput(w, 'scene-sort').setValue('7');
    await findInput(w, 'scene-desc').setValue('  场景描述  ');
    const submitBtn = w.findAll('button').find((b) => b.text().includes('创建'))!;
    await submitBtn.trigger('click');
    await flushPromises();
    expect(api.createTestScene).toHaveBeenCalledWith({
      name: 'TL5稳定性专项',
      icon: '🎯',
      description: '场景描述',
      sort: 7,
    });
    expect(toastSpy).toHaveBeenCalledWith('场景创建成功', 'success');
    expect(w.emitted('saved')?.[0]).toEqual([{ mode: 'create', sceneId: null }]);
    expect(w.emitted('update:show')).toBeTruthy();
  });

  it('创建失败展示错误文案且不关闭不 emit', async () => {
    api.createTestScene.mockResolvedValue({ error: '场景名称重复' });
    const w = mountModal(null);
    await findInput(w, 'scene-name').setValue('A');
    await w.findAll('button').find((b) => b.text().includes('创建'))!.trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('创建失败: 场景名称重复', 'error');
    expect(w.find('[role="alert"]').text()).toBe('创建失败: 场景名称重复');
    expect(w.emitted('saved')).toBeUndefined();
  });

  it('创建接口抛异常时提示异常信息', async () => {
    api.createTestScene.mockRejectedValue(new Error('网络中断'));
    const w = mountModal(null);
    await findInput(w, 'scene-name').setValue('A');
    await w.findAll('button').find((b) => b.text().includes('创建'))!.trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('创建失败: 网络中断', 'error');
  });

  it('编辑模式预填字段、标题为编辑并调用 updateTestScene', async () => {
    api.updateTestScene.mockResolvedValue({ success: true });
    const w = mountModal({ id: 9, name: '旧名称', icon: '🧪', sort: 3, description: '旧描述' });
    await nextTick();
    expect(w.find('.scene-test-modal-stub').attributes('data-title')).toBe('编辑测试场景');
    expect((findInput(w, 'scene-name').element as HTMLInputElement).value).toBe('旧名称');
    expect((findInput(w, 'scene-icon').element as HTMLInputElement).value).toBe('🧪');
    expect((findInput(w, 'scene-sort').element as HTMLInputElement).value).toBe('3');
    expect((findInput(w, 'scene-desc').element as HTMLTextAreaElement).value).toBe('旧描述');
    await findInput(w, 'scene-name').setValue('新名称');
    await w.findAll('button').find((b) => b.text().includes('保存'))!.trigger('click');
    await flushPromises();
    expect(api.updateTestScene).toHaveBeenCalledWith(9, {
      name: '新名称',
      icon: '🧪',
      description: '旧描述',
      sort: 3,
    });
    expect(toastSpy).toHaveBeenCalledWith('场景更新成功', 'success');
    expect(w.emitted('saved')?.[0]).toEqual([{ mode: 'edit', sceneId: 9 }]);
  });

  it('编辑失败提示更新失败文案', async () => {
    api.updateTestScene.mockResolvedValue({ message: '无权限' });
    const w = mountModal({ id: 9, name: '旧名称' });
    await nextTick();
    await w.findAll('button').find((b) => b.text().includes('保存'))!.trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('更新失败: 无权限', 'error');
    expect(w.find('[role="alert"]').text()).toBe('更新失败: 无权限');
  });

  it('取消按钮关闭弹窗且不调用接口', async () => {
    const w = mountModal(null);
    await w.findAll('button').find((b) => b.text().includes('取消'))!.trigger('click');
    await flushPromises();
    expect(w.emitted('update:show')?.[0]).toEqual([false]);
    expect(api.createTestScene).not.toHaveBeenCalled();
  });
});
