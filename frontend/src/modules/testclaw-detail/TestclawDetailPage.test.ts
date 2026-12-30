/**
 * AI 运维详情页挂载时机测试。
 *
 * 覆盖：页面隐藏在 #page-cache 中未激活时不渲染 SmartTable 宿主，
 * 避免隐藏实例 8 秒后报「表格配置未就绪」；收到激活事件后才挂载，停用后移除。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent } from 'vue';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';

vi.mock('naive-ui', () => ({
  NButton: defineComponent({
    name: 'NButton',
    template: '<button type="button"><slot /></button>',
  }),
}));

vi.mock('../../api/testclaw', () => ({
  tcRequest: vi.fn(),
  tcResultPath: (id: string) => `/api/testclaw/results/${id}`,
}));

vi.mock('./TestclawAnomalyModal.vue', async () => {
  const { defineComponent: dc, h } = await import('vue');
  return { default: dc({ name: 'TestclawAnomalyModal', setup: () => () => h('div') }) };
});

vi.mock('./TestclawBatchHistoryModal.vue', async () => {
  const { defineComponent: dc, h } = await import('vue');
  return { default: dc({ name: 'TestclawBatchHistoryModal', setup: () => () => h('div') }) };
});

vi.mock('./TestclawDispatchModal.vue', async () => {
  const { defineComponent: dc, h } = await import('vue');
  return { default: dc({ name: 'TestclawDispatchModal', setup: () => () => h('div') }) };
});

vi.mock('./TestclawPendingModal.vue', async () => {
  const { defineComponent: dc, h } = await import('vue');
  return { default: dc({ name: 'TestclawPendingModal', setup: () => () => h('div') }) };
});

vi.mock('./TestclawRerunModal.vue', async () => {
  const { defineComponent: dc, h } = await import('vue');
  return { default: dc({ name: 'TestclawRerunModal', setup: () => () => h('div') }) };
});

import TestclawDetailPage from './TestclawDetailPage.vue';

let wrapper: VueWrapper | null = null;

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

describe('TestclawDetailPage 挂载时机', () => {
  it('隐藏在页面缓存中时不挂载 SmartTable，激活后才挂载、停用后移除', async () => {
    const cache = document.createElement('div');
    cache.id = 'page-cache';
    const page = document.createElement('div');
    page.id = 'page-testclaw-detail';
    cache.appendChild(page);
    document.body.appendChild(cache);
    wrapper = mount(TestclawDetailPage, { attachTo: page });
    await flushPromises();
    expect(wrapper.find('dfx-smart-table').exists()).toBe(false);
    window.dispatchEvent(new Event('testclaw-detail-activate'));
    await flushPromises();
    expect(wrapper.find('dfx-smart-table').exists()).toBe(true);
    window.dispatchEvent(new Event('testclaw-detail-deactivate'));
    await flushPromises();
    expect(wrapper.find('dfx-smart-table').exists()).toBe(false);
  });
});
