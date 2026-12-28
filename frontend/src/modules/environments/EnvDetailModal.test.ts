import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { NDataTable } from 'naive-ui';
import EnvDetailModal from './EnvDetailModal.vue';
import { fetchHardwareEnv, fetchHardwareNode } from '../../api/environments';
import type { EnvRecord, HardwareEnvDetail } from '../../api/environments';

vi.mock('../../api/environments', () => ({
  fetchHardwareEnv: vi.fn(),
  fetchHardwareNode: vi.fn(),
}));

const fetchHardwareEnvMock = vi.mocked(fetchHardwareEnv);
const fetchHardwareNodeMock = vi.mocked(fetchHardwareNode);

const ENV: EnvRecord = {
  env_key: 'env-1',
  cluster_ip: '10.0.0.1',
  product: 'HCI',
  log_server_ip: '10.0.0.9',
};

function detailOf(product: string): HardwareEnvDetail {
  return {
    env: { cluster_ip: '10.0.0.1', log_server_ip: '10.0.0.99' },
    cluster: {
      cluster_ip: '10.0.0.1',
      user_info: '张三',
      node_count: 2,
      product,
      solutions: '方案A',
      solutions_version: '8.0',
    },
    nodes: [
      {
        node_id: 1,
        manage_ip: '10.0.0.11',
        esn: 'ESN-A',
        status: 'normal',
        product_version: '8.0',
        location: '机柜A',
      },
      {
        node_id: 2,
        manage_ip: '10.0.0.12',
        esn: '',
        status: 'mystery',
      },
    ],
  };
}

function mountModal(options: { show?: boolean; envIp?: string; envs?: EnvRecord[] } = {}) {
  return mount(EnvDetailModal, {
    props: {
      show: options.show ?? true,
      envIp: options.envIp ?? '10.0.0.1',
      envs: options.envs ?? [],
    },
    attachTo: document.body,
  });
}

function columnTitles(wrapper: ReturnType<typeof mountModal>): string[] {
  const table = wrapper.findComponent(NDataTable);
  const columns = table.props('columns') as { title?: string }[];
  return columns.map((column) => String(column.title ?? ''));
}

function buttonsByText(wrapper: ReturnType<typeof mountModal>, text: string) {
  return wrapper.findAll('button').filter((button) => button.text().trim() === text);
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
  fetchHardwareEnvMock.mockReset();
  fetchHardwareNodeMock.mockReset();
  fetchHardwareEnvMock.mockResolvedValue(detailOf('HCI'));
  fetchHardwareNodeMock.mockResolvedValue({ esn: 'ESN-A', cpu: [{ model: 'Xeon' }] });
  window.showToast = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  delete (window as unknown as { showToast?: unknown }).showToast;
});

describe('EnvDetailModal', () => {
  it('打开后按环境 IP 加载并展示集群信息、环境缓存日志服务器与 HCI 节点表', async () => {
    const wrapper = mountModal({ envs: [ENV] });
    await flushPromises();
    await flushPromises();

    const dialog = wrapper.find('#env-detail-modal');
    expect(dialog.exists()).toBe(true);
    expect(dialog.attributes('open')).toBeDefined();
    expect(fetchHardwareEnvMock).toHaveBeenCalledTimes(1);
    expect(fetchHardwareEnvMock).toHaveBeenCalledWith('10.0.0.1', expect.any(AbortSignal));

    expect(wrapper.find('.env-detail-title').text()).toBe('环境详情');
    const text = wrapper.text();
    expect(text).toContain('张三');
    expect(text).toContain('解决方案');
    expect(text).toContain('方案A');
    expect(text).toContain('日志服务器');
    expect(text).toContain('10.0.0.9');
    expect(text).not.toContain('10.0.0.99');
    expect(text).toContain('节点列表 (2个)');
    expect(text).toContain('ESN-A');
    expect(text).toContain('正常');
    expect(text).toContain('mystery');

    expect(columnTitles(wrapper)).toEqual([
      '序号',
      '管理IP',
      'ESN',
      '状态',
      '产品版本',
      '位置',
      '操作',
    ]);
  });

  it('未传环境缓存时回退使用接口返回 env 中的日志服务器 IP', async () => {
    const wrapper = mountModal();
    await flushPromises();
    expect(wrapper.text()).toContain('日志服务器');
    expect(wrapper.text()).toContain('10.0.0.99');
  });

  it('HCI 行点击「详情」切换到节点硬件详情并加载硬件', async () => {
    const wrapper = mountModal();
    await flushPromises();
    const detailButtons = buttonsByText(wrapper, '详情');
    expect(detailButtons).toHaveLength(2);

    await detailButtons[0].trigger('click');
    await flushPromises();

    expect(wrapper.find('.env-detail-title').text()).toBe('节点硬件详情 - ESN: ESN-A');
    expect(fetchHardwareNodeMock).toHaveBeenCalledWith('ESN-A', expect.any(AbortSignal));
    expect(wrapper.text()).toContain('CPU (1)');
    expect(wrapper.text()).toContain('Xeon');
  });

  it('无 ESN 的节点点击「详情」只提示错误，不切换视图', async () => {
    const wrapper = mountModal();
    await flushPromises();
    const detailButtons = buttonsByText(wrapper, '详情');

    await detailButtons[1].trigger('click');
    await flushPromises();

    expect(window.showToast).toHaveBeenCalledWith('该节点无ESN信息', 'error');
    expect(fetchHardwareNodeMock).not.toHaveBeenCalled();
    expect(wrapper.find('.env-detail-title').text()).toBe('环境详情');
  });

  it('SCP 集群只展示 5 列且节点状态保持原值', async () => {
    fetchHardwareEnvMock.mockResolvedValue(detailOf('SCP'));
    const wrapper = mountModal();
    await flushPromises();

    expect(columnTitles(wrapper)).toEqual(['序号', '管理IP', '状态', '产品版本', '位置']);
    expect(buttonsByText(wrapper, '详情')).toHaveLength(0);
    expect(wrapper.text()).toContain('mystery');
  });

  it('接口失败时展示加载失败错误', async () => {
    fetchHardwareEnvMock.mockRejectedValueOnce(new Error('env 500'));
    const wrapper = mountModal();
    await flushPromises();
    expect(wrapper.text()).toContain('加载失败: env 500');
  });

  it('show 为 false 时不加载，打开加载一次，切换 envIp 重新加载', async () => {
    const wrapper = mountModal({ show: false });
    await flushPromises();
    expect(fetchHardwareEnvMock).not.toHaveBeenCalled();
    expect(wrapper.find('#env-detail-modal').attributes('open')).toBeUndefined();

    await wrapper.setProps({ show: true });
    await flushPromises();
    expect(fetchHardwareEnvMock).toHaveBeenCalledTimes(1);
    expect(fetchHardwareEnvMock).toHaveBeenLastCalledWith('10.0.0.1', expect.any(AbortSignal));

    await wrapper.setProps({ envIp: '10.0.0.2' });
    await flushPromises();
    expect(fetchHardwareEnvMock).toHaveBeenCalledTimes(2);
    expect(fetchHardwareEnvMock).toHaveBeenLastCalledWith('10.0.0.2', expect.any(AbortSignal));
  });

  it('关闭按钮与取消事件均发出 update:show=false', async () => {
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('.env-detail-close').trigger('click');
    expect(wrapper.emitted('update:show')).toEqual([[false]]);

    await wrapper.find('#env-detail-modal').trigger('cancel');
    expect(wrapper.emitted('update:show')).toEqual([[false], [false]]);
  });
});
