import { afterEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import EnvDialog from './EnvDialog.vue';

function mountDialog(props: Record<string, unknown> = {}) {
  return mount(EnvDialog, {
    props: { open: true, title: '设置', ...props },
    slots: { default: '<p>内容</p><button class="slotted-btn" type="button">内部按钮</button>' },
    attachTo: document.body,
  });
}

function pressEscape() {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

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

  it('点击关闭按钮、Escape 与点击遮罩均触发 close，点击面板内部不关闭', async () => {
    const wrapper = mountDialog();
    await nextTick();
    await wrapper.find('button.env-dialog-close').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);
    pressEscape();
    expect(wrapper.emitted('close')).toHaveLength(2);
    await wrapper.find('.env-dialog-panel').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(2);
    await wrapper.find('dialog.env-dialog').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(3);
    wrapper.unmount();
  });

  it('非模态运行：不使用 showModal（避免进入 top-layer 遮挡 naive-ui 浮层）', async () => {
    const showModal = vi.fn();
    const original = HTMLDialogElement.prototype.showModal;
    HTMLDialogElement.prototype.showModal = showModal;
    try {
      const wrapper = mountDialog();
      await nextTick();
      const dialog = wrapper.find('dialog.env-dialog');
      expect(dialog.exists()).toBe(true);
      expect(dialog.attributes('open')).toBeDefined();
      expect(dialog.attributes('role')).toBe('dialog');
      expect(dialog.attributes('aria-modal')).toBe('true');
      expect(showModal).not.toHaveBeenCalled();
      wrapper.unmount();
    } finally {
      HTMLDialogElement.prototype.showModal = original;
    }
  });

  it('closable=false 时不渲染关闭按钮，Escape 与遮罩点击也不触发 close', async () => {
    const wrapper = mountDialog({ closable: false });
    await nextTick();
    expect(wrapper.find('button.env-dialog-close').exists()).toBe(false);
    pressEscape();
    await wrapper.find('dialog.env-dialog').trigger('click');
    expect(wrapper.emitted('close')).toBeUndefined();
    wrapper.unmount();
  });

  it('打开时聚焦弹窗并圈定 Tab 焦点，关闭后归还焦点', async () => {
    const trigger = document.createElement('button');
    trigger.textContent = '打开';
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    const wrapper = mountDialog({ title: '焦点测试' });
    await nextTick();
    const panel = wrapper.find('.env-dialog-panel').element as HTMLElement;
    expect(document.activeElement).toBe(panel);

    // Tab 在最后一个可聚焦元素时回到第一个
    const closeBtn = wrapper.find('button.env-dialog-close').element as HTMLElement;
    const slottedBtn = wrapper.find('.slotted-btn').element as HTMLElement;
    slottedBtn.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(closeBtn);

    // Shift+Tab 在第一个可聚焦元素时回到最后一个
    closeBtn.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(slottedBtn);

    await wrapper.setProps({ open: false });
    await nextTick();
    expect(document.activeElement).toBe(trigger);
    wrapper.unmount();
  });
});
