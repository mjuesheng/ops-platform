/**
 * 设置页反馈：优先使用 naive-ui 的 message / dialog（跟随暗色主题与主题覆盖），
 * 组件外或未挂 provider 时退回 settingsFeedback 的原生 window 实现。
 */
import { defineComponent, getCurrentInstance, h, ref } from 'vue';
import { NInput, useDialog, useMessage } from 'naive-ui';
import { nativeFeedback } from './settingsFeedback';
import type { SettingsFeedback } from './settingsFeedback';

type MessageApi = ReturnType<typeof useMessage>;
type DialogApi = ReturnType<typeof useDialog>;

const PromptInput = defineComponent({
  name: 'SettingsPromptInput',
  props: {
    initial: { type: String, default: '' },
    placeholder: { type: String, default: undefined },
  },
  emits: {
    submit: (value: string) => typeof value === 'string',
    'update:value': (value: string) => typeof value === 'string',
  },
  setup(props, { emit }) {
    const value = ref(props.initial);
    return () =>
      h(NInput, {
        value: value.value,
        autofocus: true,
        placeholder: props.placeholder ?? undefined,
        'onUpdate:value': (next: string) => {
          value.value = next;
          emit('update:value', next);
        },
        onKeydown: (event: KeyboardEvent) => {
          if (event.key === 'Enter') emit('submit', value.value);
        },
      });
  },
});

function createNaiveFeedback(message: MessageApi, dialog: DialogApi): SettingsFeedback {
  return {
    notify(text, type = 'info') {
      if (type === 'success') message.success(text);
      else if (type === 'error') message.error(text);
      else if (type === 'warning') message.warning(text);
      else message.info(text);
    },
    confirm(text, options = {}) {
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (value: boolean) => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        dialog.warning({
          class: 'settings-dialog',
          title: options.title || '确认操作',
          content: () => h('div', { class: 'settings-confirm-body' }, text),
          positiveText: options.positiveText || '确定',
          negativeText: '取消',
          positiveButtonProps: options.danger ? { type: 'error' } : undefined,
          onPositiveClick: () => finish(true),
          onNegativeClick: () => finish(false),
          onClose: () => finish(false),
          onEsc: () => finish(false),
        });
      });
    },
    alert(text, options = {}) {
      return new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          resolve();
        };
        const kind = options.kind === 'error' ? 'error' : options.kind === 'warning' ? 'warning' : 'info';
        dialog[kind]({
          class: 'settings-dialog',
          title: options.title || (kind === 'error' ? '操作失败' : '提示'),
          content: () => h('div', { class: 'settings-confirm-body' }, text),
          positiveText: options.positiveText || '知道了',
          onPositiveClick: finish,
          onClose: finish,
          onEsc: finish,
        });
      });
    },
    prompt(text, defaultValue = '', options = {}) {
      return new Promise<string | null>((resolve) => {
        let settled = false;
        let current = defaultValue;
        let reactive: { destroy: () => void } | null = null;
        const finish = (value: string | null, close = false) => {
          if (settled) return;
          settled = true;
          resolve(value);
          if (close) reactive?.destroy();
        };
        reactive = dialog.info({
          class: 'settings-dialog',
          title: options.title || '请输入内容',
          content: () =>
            h('div', { class: 'settings-confirm-body' }, [
              h('div', { class: 'settings-confirm-lead' }, text),
              h(PromptInput, {
                initial: defaultValue,
                placeholder: options.placeholder,
                onSubmit: (value: string) => finish(value, true),
                'onUpdate:value': (next: string) => {
                  current = next;
                },
              }),
            ]),
          positiveText: options.positiveText || '确定',
          negativeText: '取消',
          onPositiveClick: () => finish(current),
          onNegativeClick: () => finish(null),
          onClose: () => finish(null),
          onEsc: () => finish(null),
        });
      });
    },
  };
}

/** 组件 setup 内调用：有 naive-ui provider 用 message/dialog，否则原生兜底。 */
export function useSettingsFeedback(): SettingsFeedback {
  if (getCurrentInstance()) {
    try {
      const message = useMessage();
      const dialog = useDialog();
      return createNaiveFeedback(message, dialog);
    } catch {
      // 未挂 message/dialog provider（单测直接挂载组件）时回退原生实现
    }
  }
  return nativeFeedback;
}
