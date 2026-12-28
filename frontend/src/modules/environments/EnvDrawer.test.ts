import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import EnvDrawer from './EnvDrawer.vue';
import {
  fetchEnvironmentNodes,
  fetchHardwareEnv,
  fetchHardwareNode,
  fetchImportedNodes,
} from '../../api/environments';
import type {
  EnvNodeRecord,
  EnvRecord,
  HardwareEnvDetail,
  HardwareNodeDetail,
} from '../../api/environments';

vi.mock('../../api/environments', () => ({
  fetchHardwareEnv: vi.fn(),
  fetchHardwareNode: vi.fn(),
  fetchEnvironmentNodes: vi.fn(),
  fetchImportedNodes: vi.fn(),
}));

const fetchHardwareEnvMock = vi.mocked(fetchHardwareEnv);
const fetchHardwareNodeMock = vi.mocked(fetchHardwareNode);
const fetchEnvironmentNodesMock = vi.mocked(fetchEnvironmentNodes);
const fetchImportedNodesMock = vi.mocked(fetchImportedNodes);

const closeSpy = vi.fn(function (this: HTMLDialogElement): void {
  this.removeAttribute('open');
});

function mountDrawer(env: EnvRecord | null, open = true) {
  return mount(EnvDrawer, {
    props: { env, open },
    attachTo: document.body,
  });
}

const hciEnv: EnvRecord = {
  env_key: 'hci-env-1',
  env_name: 'Demo HCI',
  cluster_ip: '10.0.0.1',
  env_type: 'CLUSTER',
  product: 'HCI',
  version: '8.0.0',
  status: 'normal',
  node_health: '健康',
  user_info: '张三',
  purpose: '测试',
};

const allNodes: EnvNodeRecord[] = [
  {
    node_id: 1,
    manage_ip: '10.0.0.1',
    node_type: 'NODE',
    brand: 'Brand',
    model: 'ModelX',
    status: 'normal',
    product_version: '8.0.0',
    location: '机柜A',
    esn: 'ESN-已导入',
  },
  {
    node_id: 2,
    manage_ip: '10.0.0.2',
    node_type: 'NODE',
    brand: 'Brand',
    model: 'ModelY',
    status: 'offline',
    product_version: '8.0.0',
    location: '机柜B',
    esn: 'ESN-未导入',
  },
];

const hardwareDetail: HardwareEnvDetail = {
  env: { log_server_ip: '10.0.0.9' },
  cluster: {
    product: 'HCI',
    node_count: 2,
    solutions: '解决方案A',
    solutions_version: '8.0.0',
    create_time: '2026-01-01 10:00:00',
    update_time: '2026-01-02 10:00:00',
  },
  node_health: '健康',
  nodes: allNodes,
};

const nodeHardware: HardwareNodeDetail = {
  esn: 'ESN-已导入',
  cpu: [{ slot: 'CPU1', model: 'Xeon', core_count: 16 }],
  nic: [{ model: 'X710', vendor: 'Intel' }],
};

const acgEnv: EnvRecord = {
  env_key: 'acg-1',
  cluster_ip: '10.84.48.100',
  product: 'ACG',
  status: 'online',
  version: '1.2.0',
  arch: 'x86_64',
  env_type: 'CLUSTER',
  category: '性能',
  node_count: 2,
  user_info: '李四',
  maintainer: '王五',
  purpose: '压测',
  log_server_ip: '10.0.0.9',
  probe_status: 'online',
  probe_at: '2026-01-03 09:00:00',
  probe_error: '',
  update_time: '2026-01-04 09:00:00',
  node_ips: '["10.84.48.101","10.84.48.102"]',
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = closeSpy;
  closeSpy.mockClear();
  Element.prototype.scrollIntoView = vi.fn();

  fetchHardwareEnvMock.mockReset();
  fetchHardwareNodeMock.mockReset();
  fetchEnvironmentNodesMock.mockReset();
  fetchImportedNodesMock.mockReset();
  fetchHardwareEnvMock.mockResolvedValue(hardwareDetail);
  fetchHardwareNodeMock.mockResolvedValue(nodeHardware);
  fetchEnvironmentNodesMock.mockResolvedValue({ nodes: allNodes });
  fetchImportedNodesMock.mockResolvedValue({ node_ids: [1] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

describe('EnvDrawer 非 ACG 环境', () => {
  it('打开后加载基础字段与节点清单，只显示已导入节点', async () => {
    const wrapper = mountDrawer(hciEnv);
    await flushPromises();
    await flushPromises();

    const dialog = wrapper.find('#env-detail-drawer');
    expect(dialog.exists()).toBe(true);
    expect(dialog.attributes('aria-label')).toBe('环境详情');
    expect(dialog.classes()).toEqual(
      expect.arrayContaining(['env-detail-drawer', 'env-drawer-frame']),
    );
    expect(dialog.attributes('open')).toBeDefined();

    expect(fetchHardwareEnvMock).toHaveBeenCalledTimes(1);
    expect(fetchHardwareEnvMock).toHaveBeenCalledWith('10.0.0.1', expect.any(AbortSignal));
    expect(fetchEnvironmentNodesMock).toHaveBeenCalledWith('hci-env-1', expect.any(AbortSignal));
    expect(fetchImportedNodesMock).toHaveBeenCalledWith('hci-env-1', expect.any(AbortSignal));

    expect(wrapper.find('#env-drawer-name').text()).toBe('Demo HCI');
    expect(wrapper.find('#env-drawer-address').text()).toBe('10.0.0.1');

    const fieldsText = wrapper.find('.env-drawer-fields').text();
    expect(fieldsText).toContain('环境地址');
    expect(fieldsText).toContain('10.0.0.1');
    expect(fieldsText).toContain('产品');
    expect(fieldsText).toContain('HCI');
    expect(fieldsText).toContain('节点数量');
    expect(fieldsText).toContain('解决方案A');
    expect(fieldsText).toContain('2026-01-01 10:00:00');

    const headings = wrapper.findAll('h3').map((node) => node.text());
    expect(headings).toContain('基本信息');
    expect(headings).toContain('节点清单');
    expect(headings).toContain('节点硬件详情');

    expect(wrapper.find('.env-drawer-node-count').text()).toBe('已导入 1 / 2 个节点');

    const cells = wrapper.findAll('.n-data-table-td').map((cell) => cell.text());
    expect(cells).toContain('ESN-已导入');
    expect(cells).not.toContain('ESN-未导入');
    expect(wrapper.text()).toContain('ESN-已导入');
    expect(wrapper.text()).not.toContain('ESN-未导入');
    expect(wrapper.text()).not.toContain('├─');
    expect(wrapper.find('.st-expanded-row').exists()).toBe(false);

    const hardwareSection = wrapper.find('.env-drawer-hardware');
    expect(hardwareSection.exists()).toBe(true);
    expect((hardwareSection.element as HTMLElement).style.display).toBe('none');
  });

  it('点击硬件详情后加载该 ESN 的节点硬件并展开下方详情区', async () => {
    const wrapper = mountDrawer(hciEnv);
    await flushPromises();
    await flushPromises();

    const hardwareButton = wrapper.findAll('button').find((button) => button.text().trim() === '硬件详情');
    expect(hardwareButton).toBeTruthy();

    await hardwareButton?.trigger('click');
    await flushPromises();
    await nextTick();

    expect(fetchHardwareNodeMock).toHaveBeenCalledTimes(1);
    expect(fetchHardwareNodeMock).toHaveBeenCalledWith('ESN-已导入', expect.any(AbortSignal));

    const hardwareSection = wrapper.find('.env-drawer-hardware');
    expect((hardwareSection.element as HTMLElement).style.display).not.toBe('none');
    const content = wrapper.find('.env-drawer-hardware-content');
    expect(content.text()).toContain('CPU (1)');
    expect(content.text()).toContain('CPU 1');
    expect(content.text()).toContain('Xeon');
    expect(content.text()).toContain('网卡 (1)');
    expect(content.text()).toContain('X710');
    const heading = wrapper.findAll('h3').find((node) => node.text() === '节点硬件详情');
    expect(heading).toBeTruthy();
    expect((heading?.element as HTMLElement).style.display).not.toBe('none');

    expect(Element.prototype.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
  });

  it('节点硬件接口失败时在详情区显示错误提示', async () => {
    fetchHardwareNodeMock.mockRejectedValueOnce(new Error('节点不存在'));
    const wrapper = mountDrawer(hciEnv);
    await flushPromises();
    await flushPromises();

    const hardwareButton = wrapper.findAll('button').find((button) => button.text().trim() === '硬件详情');
    await hardwareButton?.trigger('click');
    await flushPromises();
    await nextTick();

    const content = wrapper.find('.env-drawer-hardware-content');
    expect(content.text()).toContain('加载失败: 节点不存在');
  });

  it('详情接口失败时显示补充信息提示，并使用节点接口数据', async () => {
    fetchHardwareEnvMock.mockRejectedValue(new Error('detail failed'));
    fetchEnvironmentNodesMock.mockResolvedValue({ nodes: allNodes });
    fetchImportedNodesMock.mockResolvedValue({ node_ids: [] });

    const wrapper = mountDrawer(hciEnv);
    await flushPromises();
    await flushPromises();

    expect(wrapper.text()).toContain('暂时无法读取补充信息，已显示列表中的数据。');
    expect(wrapper.find('.env-drawer-note').exists()).toBe(true);
    expect(wrapper.find('.env-drawer-node-count').text()).toBe('共 2 个');
    expect(wrapper.text()).toContain('ESN-已导入');
    expect(wrapper.text()).toContain('ESN-未导入');
  });

  it('节点接口失败时显示提示并可重试', async () => {
    fetchHardwareEnvMock.mockResolvedValue({ env: {}, cluster: {} });
    fetchEnvironmentNodesMock.mockRejectedValue(new Error('nodes failed'));
    fetchImportedNodesMock.mockResolvedValue({ node_ids: [] });

    const wrapper = mountDrawer(hciEnv);
    await flushPromises();
    await flushPromises();

    expect(wrapper.text()).toContain('节点信息暂时无法读取。');
    const retryButton = wrapper.findAll('button').find((button) => button.text().trim() === '重试');
    expect(retryButton).toBeTruthy();

    fetchEnvironmentNodesMock.mockResolvedValue({ nodes: allNodes });
    await retryButton?.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(fetchEnvironmentNodesMock).toHaveBeenCalledTimes(2);
    expect(wrapper.text()).not.toContain('节点信息暂时无法读取。');
    expect(wrapper.text()).toContain('ESN-已导入');
    expect(wrapper.text()).toContain('ESN-未导入');
    expect(wrapper.find('.env-drawer-node-count').text()).toBe('共 2 个');
  });

  it('SCP 产品不显示操作列与硬件详情按钮', async () => {
    const scpEnv: EnvRecord = {
      ...hciEnv,
      env_key: 'scp-env-1',
      product: 'SCP',
      env_name: 'Demo SCP',
    };
    fetchImportedNodesMock.mockResolvedValue({ node_ids: [] });

    const wrapper = mountDrawer(scpEnv);
    await flushPromises();
    await flushPromises();

    expect(wrapper.find('.env-drawer-node-count').text()).toBe('共 2 个');
    expect(wrapper.text()).toContain('ESN-已导入');
    const hardwareButton = wrapper.findAll('button').find((button) => button.text().trim() === '硬件详情');
    expect(hardwareButton).toBeUndefined();
  });

  it('SINGLE 环境不请求硬件详情，无 env_key 时不请求节点接口', async () => {
    const singleEnv: EnvRecord = {
      env_key: '',
      env_name: 'Single Node',
      cluster_ip: '10.0.0.9',
      env_type: 'SINGLE',
      product: 'HCI',
    };

    const wrapper = mountDrawer(singleEnv);
    await flushPromises();
    await flushPromises();

    expect(fetchHardwareEnvMock).not.toHaveBeenCalled();
    expect(fetchEnvironmentNodesMock).not.toHaveBeenCalled();
    expect(fetchImportedNodesMock).not.toHaveBeenCalled();
    expect(wrapper.text()).toContain('节点信息暂时无法读取。');
  });

  it('SINGLE 环境有 env_key 时只请求节点与导入接口', async () => {
    const singleEnv: EnvRecord = {
      env_key: 'single-key',
      cluster_ip: '10.0.0.9',
      env_type: 'SINGLE',
      product: 'HCI',
    };
    fetchImportedNodesMock.mockResolvedValue({ node_ids: [] });

    const wrapper = mountDrawer(singleEnv);
    await flushPromises();
    await flushPromises();

    expect(fetchHardwareEnvMock).not.toHaveBeenCalled();
    expect(fetchEnvironmentNodesMock).toHaveBeenCalledWith('single-key', expect.any(AbortSignal));
    expect(fetchImportedNodesMock).toHaveBeenCalledWith('single-key', expect.any(AbortSignal));
    expect(wrapper.text()).toContain('ESN-已导入');
  });

  it('请求超过 10 秒会 abort，关闭抽屉时也会 abort', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    fetchHardwareEnvMock.mockReturnValue(new Promise(() => {}));
    fetchEnvironmentNodesMock.mockReturnValue(new Promise(() => {}));
    fetchImportedNodesMock.mockReturnValue(new Promise(() => {}));

    const wrapper = mountDrawer(hciEnv);
    await nextTick();
    const signal = fetchHardwareEnvMock.mock.calls[0]?.[1];
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal?.aborted).toBe(false);

    vi.advanceTimersByTime(10000);
    expect(signal?.aborted).toBe(true);

    const nodesSignal = fetchEnvironmentNodesMock.mock.calls[0]?.[1];
    expect(nodesSignal?.aborted).toBe(true);

    vi.useRealTimers();
    wrapper.unmount();
  });

  it('切换环境后旧请求落地不会清掉新请求的超时定时器', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const deferred = <T,>() => {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((r) => {
        resolve = r;
      });
      return { promise, resolve };
    };
    const oldDetail = deferred<HardwareEnvDetail>();
    const oldNodes = deferred<{ nodes?: EnvNodeRecord[] }>();
    const oldImported = deferred<{ node_ids?: number[] }>();
    fetchHardwareEnvMock.mockReturnValueOnce(oldDetail.promise);
    fetchEnvironmentNodesMock.mockReturnValueOnce(oldNodes.promise);
    fetchImportedNodesMock.mockReturnValueOnce(oldImported.promise);
    fetchHardwareEnvMock.mockReturnValue(new Promise(() => {}));
    fetchEnvironmentNodesMock.mockReturnValue(new Promise(() => {}));
    fetchImportedNodesMock.mockReturnValue(new Promise(() => {}));

    const wrapper = mountDrawer(hciEnv);
    await nextTick();
    const envB: EnvRecord = { ...hciEnv, env_key: 'hci-env-2', cluster_ip: '10.0.0.2' };
    await wrapper.setProps({ env: envB });
    await nextTick();
    const newSignal = fetchHardwareEnvMock.mock.calls[1]?.[1];
    expect(newSignal).toBeInstanceOf(AbortSignal);
    expect(newSignal?.aborted).toBe(false);

    oldDetail.resolve({});
    oldNodes.resolve({ nodes: [] });
    oldImported.resolve({ node_ids: [] });
    await vi.advanceTimersByTimeAsync(0);
    await nextTick();
    expect(newSignal?.aborted).toBe(false);

    vi.advanceTimersByTime(10000);
    expect(newSignal?.aborted).toBe(true);

    vi.useRealTimers();
    wrapper.unmount();
  });

  it('关闭时 abort 进行中的请求并关闭 dialog', async () => {
    fetchHardwareEnvMock.mockReturnValue(new Promise(() => {}));
    fetchEnvironmentNodesMock.mockReturnValue(new Promise(() => {}));
    fetchImportedNodesMock.mockReturnValue(new Promise(() => {}));

    const wrapper = mountDrawer(hciEnv);
    await nextTick();
    const signal = fetchHardwareEnvMock.mock.calls[0]?.[1];
    expect(signal?.aborted).toBe(false);

    await wrapper.setProps({ open: false });
    await flushPromises();

    expect(signal?.aborted).toBe(true);
    expect(wrapper.find('#env-detail-drawer').attributes('open')).toBeUndefined();
    expect(closeSpy).toHaveBeenCalled();
  });
});

describe('EnvDrawer ACG 环境', () => {
  it('渲染 ACG 字段与节点清单，不发起网络请求', async () => {
    const wrapper = mountDrawer(acgEnv);
    await flushPromises();

    expect(fetchHardwareEnvMock).not.toHaveBeenCalled();
    expect(fetchEnvironmentNodesMock).not.toHaveBeenCalled();
    expect(fetchImportedNodesMock).not.toHaveBeenCalled();

    const fieldsText = wrapper.find('.env-drawer-fields').text();
    expect(fieldsText).toContain('环境地址');
    expect(fieldsText).toContain('10.84.48.100');
    expect(fieldsText).toContain('ACG');
    expect(fieldsText).toContain('在线');
    expect(fieldsText).toContain('x86_64');
    expect(fieldsText).toContain('王五');
    expect(fieldsText).toContain('2026-01-03 09:00:00');

    const headings = wrapper.findAll('h3').map((node) => node.text());
    expect(headings).toContain('节点清单');
    expect(headings).not.toContain('节点硬件详情');
    expect(wrapper.find('.env-drawer-hardware').exists()).toBe(false);

    expect(wrapper.find('.env-drawer-node-count').text()).toBe('共 2 个');
    expect(wrapper.text()).toContain('10.84.48.101');
    expect(wrapper.text()).toContain('10.84.48.102');
  });

  it('编号节点为空时显示空态，探活状态映射正确', async () => {
    const emptyAcg: EnvRecord = {
      ...acgEnv,
      node_ips: '',
      probe_status: 'offline',
    };
    const wrapper = mountDrawer(emptyAcg);
    await flushPromises();

    expect(wrapper.find('.env-drawer-node-count').text()).toBe('共 0 个');
    expect(wrapper.text()).toContain('暂无节点信息，请先探活');
    expect(wrapper.text()).toContain('离线');

    await wrapper.setProps({ env: { ...acgEnv, probe_status: '' } });
    await flushPromises();
    expect(wrapper.find('.env-drawer-fields').text()).toContain('未探活');
  });

  it('编辑环境/探活/升级按钮分别 emit 对应事件', async () => {
    const wrapper = mountDrawer(acgEnv);
    await flushPromises();

    const findButton = (label: string) =>
      wrapper.findAll('button').find((button) => button.text().trim() === label);

    await findButton('编辑环境')?.trigger('click');
    await findButton('探活')?.trigger('click');
    await findButton('升级')?.trigger('click');

    expect(wrapper.emitted('edit')).toEqual([[acgEnv]]);
    expect(wrapper.emitted('probe')).toEqual([[acgEnv]]);
    expect(wrapper.emitted('upgrade')).toEqual([[acgEnv]]);
  });

  it('关闭按钮、Escape(cancel) 与遮罩点击均 emit close', async () => {
    const wrapper = mountDrawer(acgEnv);
    await flushPromises();

    const closeBtn = wrapper.find('button.env-drawer-close[aria-label="关闭"]');
    expect(closeBtn.exists()).toBe(true);
    expect(closeBtn.attributes('type')).toBe('button');
    expect(closeBtn.find('svg').exists()).toBe(true);
    await closeBtn.trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);

    await wrapper.find('#env-detail-drawer').trigger('cancel');
    expect(wrapper.emitted('close')).toHaveLength(2);

    await wrapper.find('#env-detail-drawer').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(3);

    await wrapper.find('.env-drawer-body').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(3);
  });

  it('open 为 false 时关闭 dialog 不发起请求', async () => {
    const wrapper = mountDrawer(acgEnv, false);
    await flushPromises();

    expect(wrapper.find('#env-detail-drawer').attributes('open')).toBeUndefined();
    expect(fetchHardwareEnvMock).not.toHaveBeenCalled();

    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(wrapper.find('#env-detail-drawer').attributes('open')).toBeDefined();
  });
});
