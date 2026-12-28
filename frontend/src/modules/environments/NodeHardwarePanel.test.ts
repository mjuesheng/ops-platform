import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import NodeHardwarePanel from './NodeHardwarePanel.vue';
import { fetchHardwareNode } from '../../api/environments';
import type { HardwareNodeDetail } from '../../api/environments';

vi.mock('../../api/environments', () => ({
  fetchHardwareNode: vi.fn(),
}));

const fetchHardwareNodeMock = vi.mocked(fetchHardwareNode);

const DETAIL: HardwareNodeDetail = {
  esn: 'ESN-1',
  cpu: [{ model: 'Xeon', core_count: 16 }],
  memory: [{ capacity: '32GB' }],
  nic: [{ model: 'X710', vendor: 'Intel' }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

beforeEach(() => {
  fetchHardwareNodeMock.mockReset();
  fetchHardwareNodeMock.mockResolvedValue(DETAIL);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('NodeHardwarePanel', () => {
  it('按 ESN 加载并分组渲染硬件字段', async () => {
    const wrapper = mount(NodeHardwarePanel, { props: { esn: 'ESN-1' } });
    await flushPromises();

    expect(fetchHardwareNodeMock).toHaveBeenCalledWith('ESN-1', expect.any(AbortSignal));
    const text = wrapper.text();
    expect(text).toContain('CPU (1)');
    expect(text).toContain('CPU 1');
    expect(text).toContain('型号:');
    expect(text).toContain('Xeon');
    expect(text).toContain('核数:');
    expect(text).toContain('内存 (1)');
    expect(text).toContain('网卡 (1)');
    expect(wrapper.classes()).toContain('node-hardware-scroll');
  });

  it('embedded 时不加高度限制类，仍渲染硬件内容', async () => {
    const wrapper = mount(NodeHardwarePanel, { props: { esn: 'ESN-1', embedded: true } });
    await flushPromises();
    expect(wrapper.classes()).not.toContain('node-hardware-scroll');
    expect(wrapper.text()).toContain('Xeon');
  });

  it('空 ESN 或 - 不发起请求，也不渲染错误或分组', async () => {
    const wrapper = mount(NodeHardwarePanel, { props: { esn: '' } });
    await flushPromises();
    expect(fetchHardwareNodeMock).not.toHaveBeenCalled();

    await wrapper.setProps({ esn: '-' });
    await flushPromises();
    expect(fetchHardwareNodeMock).not.toHaveBeenCalled();
    expect(wrapper.text()).toBe('');
  });

  it('接口返回 error 字段时内联展示错误且不渲染分组', async () => {
    fetchHardwareNodeMock.mockResolvedValueOnce({ error: '节点不存在' });
    const wrapper = mount(NodeHardwarePanel, { props: { esn: 'ESN-X' } });
    await flushPromises();
    expect(wrapper.text()).toBe('节点不存在');
    expect(wrapper.find('.nhw-group').exists()).toBe(false);
  });

  it('接口抛错时展示加载失败', async () => {
    fetchHardwareNodeMock.mockRejectedValueOnce(new Error('网络异常'));
    const wrapper = mount(NodeHardwarePanel, { props: { esn: 'ESN-X' } });
    await flushPromises();
    expect(wrapper.text()).toContain('加载失败: 网络异常');
  });

  it('切换 ESN 时 abort 上一次请求并忽略过期响应', async () => {
    const first = deferred<HardwareNodeDetail>();
    const second = deferred<HardwareNodeDetail>();
    fetchHardwareNodeMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const wrapper = mount(NodeHardwarePanel, { props: { esn: 'A' } });
    const firstSignal = fetchHardwareNodeMock.mock.calls[0]?.[1];
    expect(firstSignal).toBeInstanceOf(AbortSignal);

    await wrapper.setProps({ esn: 'B' });
    expect(firstSignal?.aborted).toBe(true);

    first.resolve({ cpu: [{ model: 'OLD' }] });
    await flushPromises();
    expect(wrapper.text()).not.toContain('OLD');

    second.resolve({ cpu: [{ model: 'NEW' }] });
    await flushPromises();
    expect(wrapper.text()).toContain('NEW');
  });

  it('卸载时 abort 进行中的请求', async () => {
    fetchHardwareNodeMock.mockReturnValue(new Promise(() => {}));
    const wrapper = mount(NodeHardwarePanel, { props: { esn: 'ESN-1' } });
    const signal = fetchHardwareNodeMock.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);
    wrapper.unmount();
    expect(signal?.aborted).toBe(true);
  });
});
