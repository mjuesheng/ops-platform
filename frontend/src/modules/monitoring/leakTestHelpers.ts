/**
 * 泄露检测组件单测公共 helper：naive-ui stub 与消息桩。
 * 供 Leak*.test.ts 的 vi.mock('naive-ui') 工厂动态引入，避免重复定义桩组件。
 */
import { defineComponent, h } from 'vue';

export interface MessageStub {
  warning: (message: string) => void;
  error: (message: string) => void;
  success: (message: string) => void;
  info: (message: string) => void;
}

export function createNaiveUiMock(message: MessageStub) {
  return {
    NButton: defineComponent({
      name: 'NButton',
      props: ['size', 'type', 'loading'],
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
      inheritAttrs: false,
      props: ['show', 'title', 'preset', 'maskClosable'],
      emits: ['update:show'],
      setup(props, { slots }) {
        return () =>
          props.show
            ? h('div', { class: 'n-modal-stub' }, [
                props.title ? h('div', { class: 'n-modal-title' }, props.title) : null,
                slots.default?.(),
              ])
            : null;
      },
    }),
    NCheckbox: defineComponent({
      name: 'NCheckbox',
      props: ['checked'],
      emits: ['update:checked'],
      setup(props, { slots, emit }) {
        return () =>
          h('label', { class: 'n-checkbox-stub' }, [
            h('input', {
              type: 'checkbox',
              checked: Boolean(props.checked),
              onChange: (event: Event) =>
                emit('update:checked', (event.target as HTMLInputElement).checked),
            }),
            slots.default?.(),
          ]);
      },
    }),
    useMessage: () => message,
  };
}
