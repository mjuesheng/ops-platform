import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getPipelineCrhTimedTasks: vi.fn(),
  updateTestSceneEnvIps: vi.fn(),
  pipelinePost: vi.fn(),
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
    props: { disabled: Boolean, loading: Boolean, type: String, size: String },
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
  const NInput = defineComponent({
    name: 'NInput',
    props: { value: { type: [String, Number], default: '' }, inputProps: Object, type: String, placeholder: String, size: String },
    emits: ['update:value'],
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
  const NSelect = defineComponent({
    name: 'NSelect',
    props: { value: { type: [Number, String], default: '' }, options: { type: Array, default: () => [] }, size: String },
    emits: ['update:value'],
    setup(props, { emit, attrs }) {
      return () =>
        h(
          'select',
          {
            ...attrs,
            value: String(props.value),
            onChange: (e: Event) => emit('update:value', Number((e.target as HTMLSelectElement).value)),
          },
          (props.options as Array<{ label: string; value: number }>).map((o) =>
            h('option', { value: String(o.value) }, o.label),
          ),
        );
    },
  });
  return { NButton, NModal, NInput, NCheckbox, NSelect };
});

vi.mock('../../api/pipeline', () => api);

vi.mock('./SceneTimedTaskCard.vue', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    default: defineComponent({
      name: 'SceneTimedTaskCard',
      props: {
        task: { type: Object as () => Record<string, unknown>, required: true },
        index: { type: Number, default: 0 },
      },
      emits: ['copy', 'remove'],
      setup(props, { emit }) {
        return () =>
          h('div', { class: 'scene-tt-card-stub', 'data-index': String(props.index) }, [
            h('span', { class: 'scene-tt-card-time' }, String(props.task.trigger_time ?? '')),
            h('button', { class: 'scene-tt-card-copy', onClick: () => emit('copy') }, '复制'),
            h('button', { class: 'scene-tt-card-remove', onClick: () => emit('remove') }, '删除'),
          ]);
      },
    }),
  };
});

import SceneTimedTasksModal from './SceneTimedTasksModal.vue';
import type { SceneRow } from './sceneWorkspaceModel';

const scenePipelines = [
  { pipeline_id: 11, pipeline_info_id: 101, name: 'A' },
  { pipeline_id: 12, pipeline_info_id: 102, name: 'B' },
];

const scene: SceneRow = {
  id: 1,
  name: '验收测试场景',
  env_ips: ['e1', 'e2'],
  pipelines: scenePipelines,
};

let wrapper: ReturnType<typeof mount> | null = null;
let toastSpy: ReturnType<typeof vi.fn>;

function setCrhCookies(token: string, auth: string): void {
  document.cookie = `crh_token=${token}; path=/`;
  document.cookie = `crh_authorization=${auth}; path=/`;
}

function clearCrhCookies(): void {
  document.cookie = 'crh_token=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
  document.cookie = 'crh_authorization=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/';
}

function mountModal(sceneOverride: SceneRow = scene) {
  wrapper = mount(SceneTimedTasksModal, { props: { show: true, scene: sceneOverride } });
  return wrapper;
}

function submitButton(w: ReturnType<typeof mount>) {
  return w.findAll('button').find((b) => b.text() === '提交')!;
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
  api.getPipelineCrhTimedTasks.mockResolvedValue({ timed_tasks: [] });
  api.updateTestSceneEnvIps.mockResolvedValue({ success: true });
  api.pipelinePost.mockResolvedValue({ results: { success: [{ name: 'A' }], failed: [] } });
  toastSpy = vi.fn();
  window.showToast = toastSpy as unknown as typeof window.showToast;
  clearCrhCookies();
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  clearCrhCookies();
});

describe('SceneTimedTasksModal 场景定时任务弹窗', () => {
  it('场景无环境时显示警告、隐藏表单并禁用提交', async () => {
    const w = mountModal({ ...scene, env_ips: [] });
    await flushPromises();
    expect(w.find('.scene-test-modal-stub').attributes('data-title')).toBe('⏰ 验收测试场景 · 定时任务');
    expect(w.find('.scene-tt-warn').text()).toBe('⚠ 请先在上面填写至少一个环境 IP，定时任务才能知道在哪里跑');
    expect(w.find('#scene-tt-form').exists()).toBe(false);
    expect(submitButton(w).attributes('disabled')).toBeDefined();
    expect(w.find('#scene-tt-env-count').text()).toBe('0');
  });

  it('打开时预填环境、展开环境行显示周期预览，并回填已有 CRH 周期', async () => {
    api.getPipelineCrhTimedTasks.mockResolvedValue({
      timed_tasks: [
        { trigger_datetime: { trigger_time: '00:00:00' } },
        { trigger_datetime: { trigger_time: '02:00:00' } },
        { trigger_datetime: { trigger_time: '04:00:00' } },
      ],
    });
    const w = mountModal();
    await flushPromises();
    expect((w.find('#scene-tt-env-input').element as HTMLTextAreaElement).value).toBe('e1\ne2');
    expect(w.find('#scene-tt-env-count').text()).toBe('2');
    expect(w.find('.scene-tt-summary').text()).toContain('每周期触发点 4 = 2 流水线 × 2 环境');
    expect(w.find('#scene-tt-form').exists()).toBe(true);
    expect(submitButton(w).attributes('disabled')).toBeUndefined();
    expect(api.getPipelineCrhTimedTasks).toHaveBeenCalledWith(101, {
      'x-crh-token': '',
      'x-crh-auth': '',
    });

    const rows = w.findAll('.scene-tt-env-head-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('e1');
    await rows[0].trigger('click');
    expect(w.find('#cycle-preview').text()).toContain('本环境触发点');
    expect(w.findAll('.scene-tt-rail-dot')).toHaveLength(24);
    expect(w.find('#cycle-hours-hint').text()).toBe('已检测到配置：每 2 小时触发');
  });

  it('回填周期请求失败时输出告警日志', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    api.getPipelineCrhTimedTasks.mockRejectedValueOnce(new Error('网络断开'));
    try {
      mountModal();
      await flushPromises();
      expect(warnSpy).toHaveBeenCalledWith(
        '[SceneTimedTasksModal] 回填周期失败',
        101,
        expect.any(Error),
      );
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('用户已手动修改周期后，异步回填不再覆盖', async () => {
    let resolveTasks!: (value: unknown) => void;
    api.getPipelineCrhTimedTasks.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveTasks = resolve;
      }),
    );
    const w = mountModal();
    await flushPromises();
    await w.findAll('.scene-tt-env-head-row')[0].trigger('click');
    await w.find('#cycle-hours').setValue('12');
    await flushPromises();

    resolveTasks({
      timed_tasks: [
        { trigger_datetime: { trigger_time: '00:00:00' } },
        { trigger_datetime: { trigger_time: '02:00:00' } },
        { trigger_datetime: { trigger_time: '04:00:00' } },
      ],
    });
    await flushPromises();

    expect((w.find('#cycle-hours').element as HTMLSelectElement).value).toBe('12');
    expect(w.find('#cycle-hours-hint').text()).toBe('');
  });

  it('修改环境输入实时更新计数与摘要，清空后再次隐藏表单', async () => {
    const w = mountModal();
    await flushPromises();
    await w.find('#scene-tt-env-input').setValue('10.0.0.1\n10.0.0.2\n10.0.0.3');
    await flushPromises();
    expect(w.find('#scene-tt-env-count').text()).toBe('3');
    expect(w.find('.scene-tt-summary').text()).toContain('每周期触发点 6 = 2 流水线 × 3 环境');
    expect(w.findAll('.scene-tt-env-head-row')).toHaveLength(3);
    await w.find('#scene-tt-env-input').setValue('   ');
    await flushPromises();
    expect(w.find('#scene-tt-form').exists()).toBe(false);
    expect(w.find('.scene-tt-warn').exists()).toBe(true);
  });

  it('自定义模式快速生成校验并追加任务到当前环境', async () => {
    const w = mountModal({ ...scene, env_ips: ['e1'] });
    await flushPromises();
    await w.findAll('.scene-tt-env-head-row')[0].trigger('click');
    const customBtn = w.findAll('.scene-tt-mode-btn').find((b) => b.text().includes('自定义'))!;
    await customBtn.trigger('click');
    expect(w.find('#quick-generate-area').exists()).toBe(true);
    expect(w.find('#qg-btn').attributes('disabled')).toBeDefined();
    expect(w.find('#batch-tt-list').findAll('.scene-tt-card-stub')).toHaveLength(1);

    await w.find('#qg-times').setValue('18:00');
    await w.find('.scene-tt-quick-days label[data-day="1"] input').setValue(true);
    const qgBtn = w.find('#qg-btn');
    expect(qgBtn.attributes('disabled')).toBeUndefined();
    // 默认任务已占用 18:00:00，再次生成 18:00 会被全部跳过
    await qgBtn.trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('所有 1 条均与现有 trigger_time 冲突，已全部跳过：18:00:00', 'error');
    expect(w.find('#batch-tt-list').findAll('.scene-tt-card-stub')).toHaveLength(1);

    await w.find('#qg-times').setValue('10:00');
    await qgBtn.trigger('click');
    await flushPromises();
    expect(w.find('#qg-count-hint').text()).toBe('已追加 1 条，共 2 条（环境 e1）');
    expect(toastSpy).toHaveBeenCalledWith('已为环境 e1 追加 1 条定时任务（共 2）', 'success');
    expect(w.find('#batch-tt-list').text()).toContain('10:00:00');
  });

  it('自定义模式新增/复制/删除任务卡片', async () => {
    const w = mountModal({ ...scene, env_ips: ['e1'] });
    await flushPromises();
    await w.findAll('.scene-tt-env-head-row')[0].trigger('click');
    await w.findAll('.scene-tt-mode-btn').find((b) => b.text().includes('自定义'))!.trigger('click');
    const cards = () => w.findAll('.scene-tt-card-stub');
    expect(cards()).toHaveLength(1);
    await w.findAll('button').find((b) => b.text() === '+ 添加定时任务')!.trigger('click');
    expect(cards()).toHaveLength(2);
    await cards()[1].find('.scene-tt-card-copy').trigger('click');
    expect(cards()).toHaveLength(3);
    await cards()[0].find('.scene-tt-card-remove').trigger('click');
    expect(cards()).toHaveLength(2);
  });

  it('缺少 CRH 令牌时提交给出提示且不保存环境', async () => {
    const w = mountModal({ ...scene, env_ips: ['e1'] });
    await flushPromises();
    await submitButton(w).trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('修改定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置', 'error');
    expect(api.updateTestSceneEnvIps).not.toHaveBeenCalled();
    expect(api.pipelinePost).not.toHaveBeenCalled();
  });

  it('提交成功先保存环境再批量同步 CRH 并通知 saved', async () => {
    setCrhCookies('tok', 'auth');
    const w = mountModal();
    await flushPromises();
    await submitButton(w).trigger('click');
    await flushPromises();
    expect(api.updateTestSceneEnvIps).toHaveBeenCalledWith(1, 'e1,e2');
    expect(api.pipelinePost).toHaveBeenCalledTimes(1);
    const [path, body, headers] = api.pipelinePost.mock.calls[0] as [string, Record<string, unknown>, Record<string, string>];
    expect(api.pipelinePost.mock.calls[0][4]).toBe(120000);
    expect(path).toBe('/api/test-scenes/timed-tasks/batch');
    expect(headers).toEqual({ 'x-crh-token': 'tok', 'x-crh-auth': 'auth' });
    expect(body.repo_url).toBe('https://git.sangfor.com/vtt/ftd/testclaw-hci.git');
    expect(body.repo_branch).toBe('master');
    const items = body.items as Array<{ pipeline_info_id: number; name: string; timed_tasks: unknown[] }>;
    expect(items).toHaveLength(2);
    expect(items[0].pipeline_info_id).toBe(101);
    expect(items[0].name).toBe('A');
    expect(items[0].timed_tasks).toHaveLength(8);
    expect(toastSpy).toHaveBeenCalledWith(
      expect.stringContaining('场景定时任务配置完成：成功 1 条流水线'),
      'success',
    );
    expect(w.emitted('saved')).toBeTruthy();
    expect(w.emitted('update:show')?.[0]).toEqual([false]);
  });

  it('保存环境失败时提示错误且不调用批量同步', async () => {
    setCrhCookies('tok', 'auth');
    api.updateTestSceneEnvIps.mockResolvedValue({ error: '环境不存在' });
    const w = mountModal({ ...scene, env_ips: ['e1'] });
    await flushPromises();
    await submitButton(w).trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('环境保存失败: 环境不存在', 'error');
    expect(api.pipelinePost).not.toHaveBeenCalled();
    expect(w.emitted('saved')).toBeUndefined();
  });

  it('批量同步返回失败时提示失败汇总并通知 saved 同步已保存的环境', async () => {
    setCrhCookies('tok', 'auth');
    api.pipelinePost.mockResolvedValue({
      results: { success: [], failed: [{ name: 'A', error: 'CRH 校验失败' }] },
    });
    const w = mountModal({ ...scene, env_ips: ['e1'], pipelines: [scenePipelines[0]] });
    await flushPromises();
    await submitButton(w).trigger('click');
    await flushPromises();
    expect(api.updateTestSceneEnvIps).toHaveBeenCalledWith(1, 'e1');
    expect(toastSpy).toHaveBeenCalledWith(
      expect.stringContaining('• A: CRH 校验失败'),
      'error',
    );
    expect(w.emitted('saved')).toBeTruthy();
    expect(w.emitted('update:show')).toBeUndefined();
  });

  it('批量同步抛异常时提示场景定时任务配置失败并通知 saved 且提交状态复位', async () => {
    setCrhCookies('tok', 'auth');
    api.pipelinePost.mockRejectedValue(new Error('请求超时，请稍后重试'));
    const w = mountModal({ ...scene, env_ips: ['e1'], pipelines: [scenePipelines[0]] });
    await flushPromises();
    await submitButton(w).trigger('click');
    await flushPromises();
    expect(toastSpy).toHaveBeenCalledWith('场景定时任务配置失败: 请求超时，请稍后重试', 'error');
    expect(w.emitted('saved')).toBeTruthy();
    expect(submitButton(w).attributes('disabled')).toBeUndefined();
  });

  it('环境输入重复 IP 时去重，仅渲染唯一环境并保存去重后的环境列表', async () => {
    setCrhCookies('tok', 'auth');
    const w = mountModal({ ...scene, env_ips: ['e1', 'e1', 'e2'] });
    await flushPromises();
    expect(w.find('#scene-tt-env-count').text()).toBe('2');
    expect(w.findAll('.scene-tt-env-head-row')).toHaveLength(2);
    await w.find('#scene-tt-env-input').setValue('e1\ne1\ne2');
    await flushPromises();
    expect(w.find('#scene-tt-env-count').text()).toBe('2');
    expect(w.findAll('.scene-tt-env-head-row')).toHaveLength(2);
    await submitButton(w).trigger('click');
    await flushPromises();
    expect(api.updateTestSceneEnvIps).toHaveBeenCalledWith(1, 'e1,e2');
  });
});
