import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';

const api = vi.hoisted(() => ({
  getCrhProductTree: vi.fn(),
  getScheduleConfig: vi.fn(),
  saveScheduleConfig: vi.fn(),
}));
vi.mock('../../api/settings', () => api);

const notifyMock = vi.hoisted(() => vi.fn());
vi.mock('./useSettingsFeedback', () => ({
  useSettingsFeedback: () => ({
    notify: notifyMock,
    confirm: vi.fn(async () => true),
    alert: vi.fn(async () => undefined),
    prompt: vi.fn(async () => null),
  }),
}));

import ScheduleTab from './ScheduleTab.vue';

let wrapper: VueWrapper | null = null;

async function mountAndLoad(config: Record<string, unknown>): Promise<VueWrapper> {
  api.getScheduleConfig.mockResolvedValue({ data: config });
  wrapper = mount(ScheduleTab, { attachTo: document.body });
  await flushPromises();
  await (wrapper.vm as unknown as { reload: () => Promise<void> }).reload();
  await flushPromises();
  return wrapper;
}

function inputValue(w: VueWrapper, selector: string): string {
  return (w.get(selector).element as HTMLInputElement).value;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getCrhProductTree.mockResolvedValue({ code: 0, data: [] });
  api.saveScheduleConfig.mockResolvedValue({ success: true });
  document.body.innerHTML = '';
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  document.body.innerHTML = '';
});

describe('ScheduleTab 定时任务配置', () => {
  const baseConfig = {
    inspect: { enabled: true, cron: '*/15 * * * *' },
    collect: { enabled: true, cron: '0 */6 * * *' },
    resource_leak: { enabled: true, cron: '0 0 * * *', days: 7 },
  };

  it('分钟周期越界输入收敛到 2~59 并反映到 cron 与描述', async () => {
    const w = await mountAndLoad(baseConfig);
    const input = w.get('#inspect-interval-value');
    await input.setValue('0');
    await input.trigger('change');
    expect(inputValue(w, '#inspect-interval-value')).toBe('2');
    expect(w.get('#inspect-cron-text').text()).toBe('*/2 * * * *');
    expect(w.get('#inspect-desc-text').text()).toBe('每 2 分钟执行');

    await input.setValue('999');
    await input.trigger('change');
    expect(inputValue(w, '#inspect-interval-value')).toBe('59');
    expect(w.get('#inspect-cron-text').text()).toBe('*/59 * * * *');
    expect(w.get('#inspect-desc-text').text()).toBe('每 59 分钟执行');

    await input.setValue('-3');
    await input.trigger('change');
    expect(inputValue(w, '#inspect-interval-value')).toBe('2');
    expect(w.get('#inspect-cron-text').text()).toBe('*/2 * * * *');
    expect(w.get('#inspect-interval-value').attributes('max')).toBe('59');
  });

  it('小时周期越界输入与单位切换均收敛到 1~23', async () => {
    const w = await mountAndLoad(baseConfig);
    const input = w.get('#collect-interval-value');
    await input.setValue('999');
    await input.trigger('change');
    expect(inputValue(w, '#collect-interval-value')).toBe('23');
    expect(w.get('#collect-cron-text').text()).toBe('0 */23 * * *');
    expect(w.get('#collect-desc-text').text()).toBe('每 23 小时执行');

    await input.setValue('0');
    await input.trigger('change');
    expect(inputValue(w, '#collect-interval-value')).toBe('1');
    expect(w.get('#collect-cron-text').text()).toBe('0 */1 * * *');
    expect(w.get('#collect-interval-value').attributes('max')).toBe('23');

    // 分钟 59 切换到小时后应被压到 23
    await w.get('#inspect-interval-value').setValue('59');
    await w.get('#inspect-interval-value').trigger('change');
    await w.get('#inspect-interval-unit').setValue('hours');
    await flushPromises();
    expect(inputValue(w, '#inspect-interval-value')).toBe('23');
    expect(w.get('#inspect-cron-text').text()).toBe('0 */23 * * *');
    expect(w.get('#inspect-desc-text').text()).toBe('每 23 小时执行');
  });

  it('检测天数越界输入收敛到 1~90，非法输入回退 7', async () => {
    const w = await mountAndLoad(baseConfig);
    const input = w.get('#resource_leak-days');
    await input.setValue('999');
    await input.trigger('change');
    expect(inputValue(w, '#resource_leak-days')).toBe('90');

    await input.setValue('0');
    await input.trigger('change');
    expect(inputValue(w, '#resource_leak-days')).toBe('1');

    await input.setValue('');
    await input.trigger('change');
    expect(inputValue(w, '#resource_leak-days')).toBe('7');
  });

  it('加载已存非法 cron/天数时收敛，保存提交规范化且合法的 payload', async () => {
    const w = await mountAndLoad({
      inspect: { enabled: true, cron: '*/-5 * * * *' },
      collect: { enabled: true, cron: '0 */999 * * *' },
      resource_leak: { enabled: true, cron: '0 0 * * *', days: 999 },
    });
    expect(inputValue(w, '#inspect-interval-value')).toBe('2');
    expect(w.get('#inspect-cron-text').text()).toBe('*/2 * * * *');
    expect(inputValue(w, '#collect-interval-value')).toBe('23');
    expect(w.get('#collect-cron-text').text()).toBe('0 */23 * * *');
    expect(inputValue(w, '#resource_leak-days')).toBe('90');

    // 即使通过 DOM 输入非法值后不触发 change，保存仍应提交规范化结果
    const inspect = w.get('#inspect-interval-value');
    await inspect.setValue('999');
    const days = w.get('#resource_leak-days');
    await days.setValue('0');

    const saveBtn = w.findAll('button').find((b) => b.text().includes('保存配置'));
    expect(saveBtn).toBeTruthy();
    await saveBtn!.trigger('click');
    await flushPromises();
    expect(api.saveScheduleConfig).toHaveBeenCalledTimes(1);
    const payload = api.saveScheduleConfig.mock.calls[0][0] as Record<
      string,
      { cron: string; description: string; days?: number }
    >;
    expect(payload.inspect.cron).toBe('*/59 * * * *');
    expect(payload.inspect.description).toBe('每 59 分钟执行');
    expect(payload.collect.cron).toBe('0 */23 * * *');
    expect(payload.resource_leak.days).toBe(1);
    expect(notifyMock).toHaveBeenCalledWith('定时任务配置已保存', 'success');
  });
});

describe('ScheduleTab 加载错误态', () => {
  it('加载失败展示错误与重试按钮，重试成功后恢复表单', async () => {
    api.getScheduleConfig.mockRejectedValueOnce(new Error('网络错误'));
    wrapper = mount(ScheduleTab, { attachTo: document.body });
    await flushPromises();
    await (wrapper.vm as unknown as { reload: () => Promise<void> }).reload();
    await flushPromises();
    expect(wrapper.find('.settings-load-error').exists()).toBe(true);
    expect(wrapper.get('.settings-load-error').text()).toContain('网络错误');
    expect(wrapper.find('.settings-load-error button').exists()).toBe(true);

    api.getScheduleConfig.mockResolvedValueOnce({
      data: { inspect: { enabled: true, cron: '*/15 * * * *' } },
    });
    await wrapper.get('.settings-load-error button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.settings-load-error').exists()).toBe(false);
    expect(wrapper.find('#inspect-interval-value').exists()).toBe(true);
  });
});
