/**
 * 设置页反馈桥（useSettingsFeedback.ts）测试：
 * 组件内走 naive-ui 的 message/dialog（跟随主题），组件外或未挂 provider 时回退原生实现。
 * 覆盖通知类型映射、确认/提示/输入的 Promise 口径（确定/取消/关闭/回车提交）与弹窗内容结构。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, type VNode } from 'vue';
import { mount } from '@vue/test-utils';

const naive = vi.hoisted(() => {
  const message = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };
  const dialog = { warning: vi.fn(), error: vi.fn(), info: vi.fn(), success: vi.fn() };
  return { message, dialog, useMessage: vi.fn(() => message), useDialog: vi.fn(() => dialog) };
});

vi.mock('naive-ui', async () => {
  const { defineComponent: dc, h: vh } = await import('vue');
  return {
    NInput: dc({
      name: 'NInput',
      props: { value: { type: String, default: '' } },
      emits: ['update:value'],
      setup(props, { emit, attrs }) {
        return () =>
          vh('input', {
            value: props.value,
            onInput: (event: Event) => {
              emit('update:value', (event.target as HTMLInputElement).value);
            },
            onKeydown: attrs.onKeydown as ((event: KeyboardEvent) => void) | undefined,
          });
      },
    }),
    useMessage: naive.useMessage,
    useDialog: naive.useDialog,
  };
});

import { nativeFeedback } from './settingsFeedback';
import type { SettingsFeedback } from './settingsFeedback';
import { useSettingsFeedback } from './useSettingsFeedback';

interface DialogOptions {
  class?: string;
  title?: string;
  content: () => VNode;
  positiveText?: string;
  negativeText?: string;
  positiveButtonProps?: { type?: string };
  onPositiveClick?: () => void;
  onNegativeClick?: () => void;
  onClose?: () => void;
  onEsc?: () => void;
}

function lastDialogOptions(method: 'warning' | 'error' | 'info' | 'success'): DialogOptions {
  const calls = naive.dialog[method].mock.calls;
  const last = calls[calls.length - 1];
  if (!last) throw new Error('dialog 未被调用');
  return last[0] as DialogOptions;
}

function insideSetup(): { fb: SettingsFeedback; unmount: () => void } {
  let fb: SettingsFeedback | null = null;
  const Host = defineComponent({
    setup() {
      fb = useSettingsFeedback();
      return () => h('div');
    },
  });
  const wrapper = mount(Host);
  return { fb: fb as unknown as SettingsFeedback, unmount: () => wrapper.unmount() };
}

describe('useSettingsFeedback 组件内走 naive-ui', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    naive.dialog.warning.mockImplementation(() => ({ destroy: vi.fn() }));
    naive.dialog.error.mockImplementation(() => ({ destroy: vi.fn() }));
    naive.dialog.info.mockImplementation(() => ({ destroy: vi.fn() }));
    naive.dialog.success.mockImplementation(() => ({ destroy: vi.fn() }));
  });

  it('notify 按类型映射到 message.success/error/warning/info', () => {
    const { fb } = insideSetup();
    fb.notify('保存成功', 'success');
    fb.notify('保存失败', 'error');
    fb.notify('注意', 'warning');
    fb.notify('普通');
    expect(naive.message.success).toHaveBeenCalledWith('保存成功');
    expect(naive.message.error).toHaveBeenCalledWith('保存失败');
    expect(naive.message.warning).toHaveBeenCalledWith('注意');
    expect(naive.message.info).toHaveBeenCalledWith('普通');
  });

  it('confirm 弹出 warning 弹窗：标题/按钮/危险样式，确定与取消分别解析 true/false', async () => {
    const { fb } = insideSetup();
    const confirmed = fb.confirm('确定删除凭据 git?', { title: '删除凭据', positiveText: '删除', danger: true });
    const opts = lastDialogOptions('warning');
    expect(opts.class).toBe('settings-dialog');
    expect(opts.title).toBe('删除凭据');
    expect(opts.positiveText).toBe('删除');
    expect(opts.negativeText).toBe('取消');
    expect(opts.positiveButtonProps).toEqual({ type: 'error' });
    expect(opts.content().props?.class).toBe('settings-confirm-body');
    opts.onPositiveClick?.();
    await expect(confirmed).resolves.toBe(true);

    const cancelled = fb.confirm('继续？');
    const cancelOpts = lastDialogOptions('warning');
    expect(cancelOpts.title).toBe('确认操作');
    expect(cancelOpts.positiveText).toBe('确定');
    expect(cancelOpts.positiveButtonProps).toBeUndefined();
    cancelOpts.onNegativeClick?.();
    await expect(cancelled).resolves.toBe(false);

    const closed = fb.confirm('继续？');
    lastDialogOptions('warning').onClose?.();
    await expect(closed).resolves.toBe(false);

    const escaped = fb.confirm('继续？');
    lastDialogOptions('warning').onEsc?.();
    await expect(escaped).resolves.toBe(false);
  });

  it('alert 按 kind 选 info/warning/error 弹窗，点确定或关闭解析完成', async () => {
    const { fb } = insideSetup();
    const failed = fb.alert('保存失败', { kind: 'error' });
    const errOpts = lastDialogOptions('error');
    expect(errOpts.class).toBe('settings-dialog');
    expect(errOpts.title).toBe('操作失败');
    expect(errOpts.positiveText).toBe('知道了');
    errOpts.onPositiveClick?.();
    await expect(failed).resolves.toBeUndefined();

    const warned = fb.alert('请填写 IP', { kind: 'warning' });
    expect(lastDialogOptions('warning').title).toBe('提示');
    lastDialogOptions('warning').onPositiveClick?.();
    await expect(warned).resolves.toBeUndefined();

    const info = fb.alert('修复完成', { kind: 'info' });
    expect(lastDialogOptions('info').title).toBe('提示');
    lastDialogOptions('info').onClose?.();
    await expect(info).resolves.toBeUndefined();
  });

  it('prompt 点确定返回当前输入值，取消/关闭返回 null', async () => {
    const { fb } = insideSetup();
    const answered = fb.prompt('给 env-ops 设置使用场景', 'hci,scg', { title: '设置使用场景' });
    const opts = lastDialogOptions('info');
    expect(opts.class).toBe('settings-dialog');
    expect(opts.title).toBe('设置使用场景');
    expect(opts.positiveText).toBe('确定');
    expect(opts.negativeText).toBe('取消');
    opts.onPositiveClick?.();
    await expect(answered).resolves.toBe('hci,scg');

    const empty = fb.prompt('问题', '', { title: '设置使用场景' });
    lastDialogOptions('info').onPositiveClick?.();
    await expect(empty).resolves.toBe('');

    const cancelled = fb.prompt('问题', 'hci');
    lastDialogOptions('info').onNegativeClick?.();
    await expect(cancelled).resolves.toBeNull();

    const closed = fb.prompt('问题', 'hci');
    lastDialogOptions('info').onEsc?.();
    await expect(closed).resolves.toBeNull();
  });

  it('prompt 输入新值后点确定返回新值；回车提交并关闭弹窗', async () => {
    const { fb } = insideSetup();
    const pending = fb.prompt('给 env-ops 设置使用场景', 'hci', {
      title: '设置使用场景',
      placeholder: '逗号分隔',
    });
    const opts = lastDialogOptions('info');
    const reactive = naive.dialog.info.mock.results[naive.dialog.info.mock.results.length - 1].value as {
      destroy: ReturnType<typeof vi.fn>;
    };
    const ContentHost = defineComponent({ render: () => opts.content() });
    const content = mount(ContentHost);
    const input = content.find('input');
    expect((input.element as HTMLInputElement).value).toBe('hci');
    await input.setValue('scg,自定义');
    opts.onPositiveClick?.();
    await expect(pending).resolves.toBe('scg,自定义');
    content.unmount();

    const submitted = fb.prompt('给 env-ops 设置使用场景', 'hci', { title: '设置使用场景' });
    const submitOpts = lastDialogOptions('info');
    const submitReactive = naive.dialog.info.mock.results[naive.dialog.info.mock.results.length - 1].value as {
      destroy: ReturnType<typeof vi.fn>;
    };
    const SubmitHost = defineComponent({ render: () => submitOpts.content() });
    const submitContent = mount(SubmitHost);
    const submitInput = submitContent.find('input');
    await submitInput.setValue('新标签');
    await submitInput.trigger('keydown', { key: 'Enter' });
    await expect(submitted).resolves.toBe('新标签');
    expect(submitReactive.destroy).toHaveBeenCalled();
    expect(reactive.destroy).not.toHaveBeenCalled();
    submitContent.unmount();
  });
});

describe('useSettingsFeedback 兜底路径', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete window.showToast;
    window.confirm = vi.fn(() => true);
    window.alert = vi.fn();
    window.prompt = vi.fn(() => '默认');
  });

  it('组件外调用（无 provider）回退原生实现', () => {
    expect(useSettingsFeedback()).toBe(nativeFeedback);
    expect(naive.useMessage).not.toHaveBeenCalled();
  });

  it('组件内但 naive-ui provider 不可用时回退原生实现且不抛错', () => {
    naive.useMessage.mockImplementationOnce(() => {
      throw new Error('No outer n-message-provider founded');
    });
    const { fb } = insideSetup();
    expect(fb).toBe(nativeFeedback);
    const toast = vi.fn();
    window.showToast = toast;
    fb.notify('兜底通知', 'success');
    expect(toast).toHaveBeenCalledWith('兜底通知', 'success');
  });
});
