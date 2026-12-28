import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import IssueDraftHost from './IssueDraftHost.vue';

vi.mock('./IssueDraftModal.vue', () => ({
  default: defineComponent({
    name: 'IssueDraftModal',
    props: { show: { type: Boolean, default: false }, draft: { type: Object, default: null } },
    template: '<div />',
  }),
}));

const win = window as unknown as Record<string, unknown>;

describe('IssueDraftHost 全局桥接', () => {
  afterEach(() => {
    delete win.openIssueDraft;
    delete win.openIssueModal;
  });

  it('挂载时暴露 window 桥接，卸载时清理', () => {
    const wrapper = mount(IssueDraftHost);
    expect(typeof win.openIssueDraft).toBe('function');
    expect(typeof win.openIssueModal).toBe('function');
    wrapper.unmount();
    expect(win.openIssueDraft).toBeUndefined();
    expect(win.openIssueModal).toBeUndefined();
  });

  it('外部覆盖桥接后卸载不误删', () => {
    const wrapper = mount(IssueDraftHost);
    const custom = vi.fn();
    win.openIssueDraft = custom;
    wrapper.unmount();
    expect(win.openIssueDraft).toBe(custom);
  });
});
