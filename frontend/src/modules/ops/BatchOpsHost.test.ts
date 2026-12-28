import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import BatchOpsHost from './BatchOpsHost.vue';

const modalMocks = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }));

vi.mock('./BatchOpsModal.vue', () => ({
  default: defineComponent({
    name: 'BatchOpsModal',
    props: { show: { type: Boolean, default: false } },
    emits: ['update:show'],
    setup(_props, { expose }) {
      expose({ open: modalMocks.open, close: modalMocks.close });
      return () => null;
    },
  }),
}));

const win = window as unknown as Record<string, unknown>;

describe('BatchOpsHost 全局桥接', () => {
  afterEach(() => {
    delete win.openBatchOpsModal;
    delete win.closeBatchOpsModal;
  });

  it('挂载时暴露窗口函数并委托弹窗，卸载时清理', () => {
    const wrapper = mount(BatchOpsHost);
    expect(typeof win.openBatchOpsModal).toBe('function');
    expect(typeof win.closeBatchOpsModal).toBe('function');
    (win.openBatchOpsModal as () => void)();
    expect(modalMocks.open).toHaveBeenCalledTimes(1);
    (win.closeBatchOpsModal as () => void)();
    expect(modalMocks.close).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    expect(win.openBatchOpsModal).toBeUndefined();
    expect(win.closeBatchOpsModal).toBeUndefined();
  });

  it('外部覆盖桥接后卸载不误删', () => {
    const wrapper = mount(BatchOpsHost);
    const custom = vi.fn();
    win.openBatchOpsModal = custom;
    wrapper.unmount();
    expect(win.openBatchOpsModal).toBe(custom);
  });
});
