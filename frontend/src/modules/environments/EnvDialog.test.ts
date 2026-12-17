import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import EnvDialog from './EnvDialog.vue';

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(EnvDialog, {
    props: { open: true, title: '设置', ...props },
    slots: { default: '<p>内容</p>' },
    attachTo: document.body,
  });
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('EnvDialog', () => {
  it('关闭按钮为图标按钮且不带 ✕ 文本', async () => {
    const wrapper = mountDialog();
    await nextTick();
    const button = wrapper.find('button.env-dialog-close');
    expect(button.exists()).toBe(true);
    expect(button.attributes('type')).toBe('button');
    expect(button.attributes('aria-label')).toBe('关闭');
    expect(button.find('svg').exists()).toBe(true);
    expect(button.text()).toBe('');
    wrapper.unmount();
  });

  it('点击关闭按钮与 Escape(cancel) 均触发 close', async () => {
    const wrapper = mountDialog();
    await nextTick();
    await wrapper.find('button.env-dialog-close').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    await wrapper.find('dialog').trigger('cancel');
    expect(wrapper.emitted('close')).toHaveLength(2);
    wrapper.unmount();
  });

  it('closable=false 时不渲染关闭按钮', async () => {
    const wrapper = mountDialog({ closable: false });
    await nextTick();
    expect(wrapper.find('button.env-dialog-close').exists()).toBe(false);
    wrapper.unmount();
  });
});
