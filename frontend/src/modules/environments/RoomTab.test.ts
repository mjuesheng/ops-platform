import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import RoomTab from './RoomTab.vue';
import {
  fetchFloorTopology,
  fetchFloors,
  fetchHardwareEnv,
  fetchHardwareServer,
  fetchStorageTopology,
} from '../../api/environments';
import { serverDetailCache } from './hardwareModel';
import type { HwRecord } from './hardwareModel';

vi.mock('../../api/environments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/environments')>();
  return {
    ...actual,
    fetchFloors: vi.fn(),
    fetchFloorTopology: vi.fn(),
    fetchStorageTopology: vi.fn(),
    fetchHardwareServer: vi.fn(),
    fetchHardwareEnv: vi.fn(),
  };
});

const fetchFloorsMock = vi.mocked(fetchFloors);
const fetchFloorTopologyMock = vi.mocked(fetchFloorTopology);
const fetchStorageTopologyMock = vi.mocked(fetchStorageTopology);
const fetchHardwareServerMock = vi.mocked(fetchHardwareServer);
const fetchHardwareEnvMock = vi.mocked(fetchHardwareEnv);

const SERVER_17: HwRecord = {
  server_id: 17,
  manage_ip: '10.0.0.17',
  model: 'R740',
  node_id: 1,
  is_healthy: true,
  env_name: '稳定环境',
  env_purpose: '稳定性测试',
  rack_column: 'A',
  rack_number: 1,
  floor: 3,
};

const SERVER_18: HwRecord = {
  server_id: 18,
  manage_ip: '10.0.0.18',
  model: 'R750',
  node_id: 2,
  is_healthy: false,
  env_name: '其他环境',
  env_purpose: '性能',
  rack_column: 'B',
  rack_number: 2,
  floor: 3,
};

const STORAGE_171: HwRecord = {
  id: 171,
  asset_code: 'ST-17',
  storage_type: 'EDS',
  manage_ip: '10.0.0.171',
  status: 'ONLINE',
  asset_owner: '张三',
  resource_group: '资源组A',
  remark: '备注X',
  rack_column: 'A',
  rack_number: 1,
  floor: 3,
};

const SERVER_DETAIL: HwRecord = {
  server: {
    manage_ip: '10.0.0.17',
    brand: '',
    model: 'Fixture Server',
    floor: 3,
    rack_column: 'A',
    rack_number: 1,
  },
  node: {
    env_name: '稳定环境',
    cluster_ip: '10.0.0.1',
    env_purpose: '稳定性测试',
  },
  nics: [{ dev_name: 'eth0', model: 'X710', vendor: 'Intel', max_speed: '10000', link_status: 'yes' }],
  hbas: [{ model: 'HBA-1', vendor: 'QLogic', controller_chip_model: 'C1', link_status: 'no' }],
  cpus: [{ model: 'Xeon', core_count: 16 }],
  mems: [{ model: 'DDR4', capacity: '32GB' }],
  disks: [{ model: 'D1', capacity: '480GB' }],
};

function mockDialog(): void {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
  Object.defineProperty(HTMLDialogElement.prototype, 'open', {
    configurable: true,
    get(this: HTMLDialogElement) {
      return this.hasAttribute('open');
    },
    set(this: HTMLDialogElement, value: boolean) {
      if (value) this.setAttribute('open', '');
      else this.removeAttribute('open');
    },
  });
}

function bodyText(): string {
  return document.body.textContent || '';
}

function dialogEl(): HTMLDialogElement {
  const dialog = document.querySelector('#room-device-detail');
  if (!dialog) throw new Error('dialog not found');
  return dialog as HTMLDialogElement;
}

function serverCell(ip: string): HTMLButtonElement {
  const cell = document.querySelector(`.server-cell[data-device-type="server"][aria-label="${ip}"]`);
  if (!cell) throw new Error(`server cell not found: ${ip}`);
  return cell as HTMLButtonElement;
}

function storageCell(): HTMLButtonElement {
  const cell = document.querySelector('.server-cell[data-device-type="storage"]');
  if (!cell) throw new Error('storage cell not found');
  return cell as HTMLButtonElement;
}

function wait(ms: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function happyMocks() {
  fetchFloorsMock.mockResolvedValue([3, 2]);
  fetchFloorTopologyMock.mockImplementation((floor) => Promise.resolve(floor === 3 ? [SERVER_17, SERVER_18] : []));
  fetchStorageTopologyMock.mockImplementation((floor) => Promise.resolve(floor === 3 ? [STORAGE_171] : []));
  fetchHardwareServerMock.mockResolvedValue(SERVER_DETAIL);
  fetchHardwareEnvMock.mockResolvedValue({
    env: { cluster_ip: '10.0.0.1', log_server_ip: '10.0.0.9' },
    cluster: { product: 'HCI', node_count: 1, solutions: '解决方案A' },
    nodes: [
      {
        node_id: 1,
        manage_ip: '10.0.0.17',
        status: 'normal',
        product_version: '8.0.0',
        location: '机柜A',
        esn: 'ESN-17',
      },
    ],
  });
}

async function mountTab() {
  const wrapper = mount(RoomTab, { attachTo: document.body });
  await flushPromises();
  await flushPromises();
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  fetchFloorsMock.mockReset();
  fetchFloorTopologyMock.mockReset();
  fetchStorageTopologyMock.mockReset();
  fetchHardwareServerMock.mockReset();
  fetchHardwareEnvMock.mockReset();
  serverDetailCache.clear();
  mockDialog();
});

afterEach(() => {
  serverDetailCache.clear();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('RoomTab', () => {
  it('默认加载第一层，渲染楼层按钮、图例、机架网格与设备按钮', async () => {
    happyMocks();
    const wrapper = await mountTab();

    expect(fetchFloorsMock).toHaveBeenCalledTimes(1);
    expect(fetchFloorTopologyMock).toHaveBeenCalledWith(3);
    expect(fetchStorageTopologyMock).toHaveBeenCalledWith(3);

    const floorButtons = [...document.querySelectorAll('.floor-tab-btn')];
    expect(floorButtons.map((button) => (button.textContent || '').trim())).toEqual(['3F', '2F']);
    expect(floorButtons[0].classList.contains('active')).toBe(true);
    expect(floorButtons[0].getAttribute('aria-pressed')).toBe('true');
    expect(floorButtons[1].classList.contains('active')).toBe(false);
    expect(floorButtons[1].getAttribute('aria-pressed')).toBe('false');

    const legendItems = [...document.querySelectorAll('.hardware-legend .legend-item')];
    expect(legendItems.map((item) => (item.textContent || '').trim())).toEqual([
      '节点正常',
      '节点异常',
      '存储设备',
      '未关联节点',
    ]);

    const columns = [...document.querySelectorAll('.rack-grid .rack-column')];
    expect(columns.map((column) => column.getAttribute('data-col'))).toEqual(['A', 'B']);
    const unitA = columns[0].querySelector('.rack-unit[data-rack="1"]');
    expect(unitA).not.toBeNull();
    expect(unitA?.querySelector('.rack-unit-label')?.textContent || '').toContain('机架 01');
    expect(unitA?.querySelector('.rack-unit-label')?.textContent || '').toContain('2 台设备');
    const unitB = columns[1].querySelector('.rack-unit[data-rack="2"]');
    expect(unitB?.querySelector('.rack-unit-label')?.textContent || '').toContain('机架 02');
    expect(unitB?.querySelector('.rack-unit-label')?.textContent || '').toContain('1 台设备');

    const cell17 = serverCell('10.0.0.17');
    expect(cell17.textContent).toContain('10.0.0.17');
    expect(cell17.textContent).toContain('稳定环境');
    expect(cell17.textContent).toContain('稳定性测试');
    expect(cell17.classList.contains('up')).toBe(true);
    expect(cell17.classList.contains('filtered')).toBe(true);
    expect(cell17.getAttribute('aria-pressed')).toBe('false');

    const cell18 = serverCell('10.0.0.18');
    expect(cell18.textContent).toContain('10.0.0.18');
    expect(cell18.textContent).toContain('其他环境');
    expect(cell18.classList.contains('down')).toBe(true);
    expect(cell18.classList.contains('filtered')).toBe(false);

    const storage = storageCell();
    expect(storage.textContent).toContain('存储 ST-17');
    expect(storage.textContent).toContain('10.0.0.171');
    expect(storage.getAttribute('aria-label')).toBe('10.0.0.171');
    expect(storage.classList.contains('storage')).toBe(true);

    const input = document.querySelector('#room-filter-input') as HTMLInputElement;
    expect(input.placeholder).toBe('按用途/环境名键入关键字，匹配的机架高亮');
    expect(input.value).toBe('稳定性');
    expect(document.querySelector('#room-filter-clear')).not.toBeNull();

    expect(document.querySelector('.hardware-detail-panel')).toBeNull();
    expect(dialogEl().hasAttribute('open')).toBe(false);
    wrapper.unmount();
  });

  it('点击服务器设备打开 dialog 并展示详情，型号文本精确为 Fixture Server', async () => {
    happyMocks();
    const wrapper = await mountTab();

    const cell = serverCell('10.0.0.17');
    cell.click();
    expect(dialogEl().hasAttribute('open')).toBe(true);
    await flushPromises();

    expect(cell.getAttribute('aria-pressed')).toBe('true');
    expect(fetchHardwareServerMock).toHaveBeenCalledTimes(1);
    expect(fetchHardwareServerMock).toHaveBeenCalledWith(17);
    expect(dialogEl().hasAttribute('open')).toBe(true);
    const head = dialogEl().querySelector('.room-dialog-head');
    expect(head?.textContent || '').toContain('设备详情');
    const closeButton = dialogEl().querySelector('.room-dialog-close');
    expect(closeButton?.getAttribute('aria-label')).toBe('关闭');
    expect(closeButton?.querySelector('svg')).not.toBeNull();
    expect((closeButton?.textContent || '').trim()).toBe('');

    const panel = dialogEl().querySelector('.hardware-detail-panel');
    expect(panel).not.toBeNull();
    const model = panel?.querySelector('.hd-model');
    expect(model?.textContent).toBe('Fixture Server');
    expect(panel?.querySelector('.hd-ip')?.textContent).toBe('10.0.0.17');

    const panelText = panel?.textContent || '';
    expect(panelText).toContain('位置 3F-A01');
    expect(panelText).toContain('稳定环境');
    expect(panelText).toContain('用途 稳定性测试');
    expect(panelText).toContain('1× Xeon · 16 核');
    expect(panelText).toContain('32 GB · 1 条');
    expect(panelText).toContain('480 GB · 1 块');
    expect(panelText).toContain('共 1 网卡 + 1 HBA');
    expect(panelText).toContain('10G 网卡');
    expect(panelText).toContain('X710');
    expect(panelText).toContain('10Gb/s · Intel · 已链接');
    expect(panelText).toContain('HBA 卡');
    expect(panelText).toContain('HBA-1');
    expect(panelText).toContain('QLogic · C1 · 未链接');
    expect(panel?.querySelector('.hd-nic-list .nic-group')).not.toBeNull();
    expect(panel?.querySelector('table')).toBeNull();
    wrapper.unmount();
  });

  it('服务器详情环境名链接关闭设备弹窗并打开环境详情弹窗', async () => {
    happyMocks();
    const wrapper = await mountTab();
    const cell = serverCell('10.0.0.17');
    cell.click();
    await flushPromises();

    const link = dialogEl().querySelector('.env-link') as HTMLElement | null;
    expect(link).not.toBeNull();
    link?.click();
    await flushPromises();
    expect(dialogEl().hasAttribute('open')).toBe(false);
    const envModal = document.querySelector('#env-detail-modal') as HTMLDialogElement | null;
    expect(envModal).not.toBeNull();
    expect(envModal?.hasAttribute('open')).toBe(true);
    expect(fetchHardwareEnvMock).toHaveBeenCalledWith('10.0.0.1', expect.any(AbortSignal));
    expect(envModal?.textContent || '').toContain('环境详情');
    expect(envModal?.textContent || '').toContain('解决方案A');
    wrapper.unmount();
  });

  it('关闭按钮关闭 dialog，aria-pressed 选中态保留', async () => {
    happyMocks();
    const wrapper = await mountTab();
    const cell = serverCell('10.0.0.17');
    cell.click();
    await flushPromises();
    expect(dialogEl().hasAttribute('open')).toBe(true);

    const closeButton = dialogEl().querySelector('.room-dialog-close') as HTMLButtonElement;
    expect(closeButton.getAttribute('aria-label')).toBe('关闭');
    expect(closeButton.querySelector('svg')).not.toBeNull();
    closeButton.click();
    await flushPromises();
    expect(dialogEl().hasAttribute('open')).toBe(false);
    expect(cell.getAttribute('aria-pressed')).toBe('true');
    expect(cell.classList.contains('selected')).toBe(true);
    wrapper.unmount();
  });

  it('Escape（dialog cancel 事件）关闭 dialog，选中态保留', async () => {
    happyMocks();
    const wrapper = await mountTab();
    const cell = serverCell('10.0.0.17');
    cell.click();
    await flushPromises();

    const dialog = dialogEl();
    const event = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(event);
    await flushPromises();
    expect(event.defaultPrevented).toBe(true);
    expect(dialog.hasAttribute('open')).toBe(false);
    expect(cell.getAttribute('aria-pressed')).toBe('true');
    wrapper.unmount();
  });

  it('服务器详情使用缓存：再次点击不重复请求接口', async () => {
    happyMocks();
    const wrapper = await mountTab();
    const cell = serverCell('10.0.0.17');
    cell.click();
    await flushPromises();
    expect(fetchHardwareServerMock).toHaveBeenCalledTimes(1);

    dialogEl().querySelector('.room-dialog-close')?.dispatchEvent(new MouseEvent('click'));
    await flushPromises();
    expect(dialogEl().hasAttribute('open')).toBe(false);

    cell.click();
    await flushPromises();
    expect(fetchHardwareServerMock).toHaveBeenCalledTimes(1);
    expect(dialogEl().hasAttribute('open')).toBe(true);
    expect(dialogEl().querySelector('.hd-model')?.textContent).toBe('Fixture Server');
    expect(serverDetailCache.has('17')).toBe(true);
    wrapper.unmount();
  });

  it('点击存储设备展示本地渲染的存储详情，不请求 server 接口', async () => {
    happyMocks();
    const wrapper = await mountTab();
    const cell = storageCell();
    cell.click();
    await flushPromises();

    expect(fetchHardwareServerMock).not.toHaveBeenCalled();
    const dialog = dialogEl();
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.textContent || '').toContain('存储设备 ST-17');
    const panel = dialog.querySelector('.hardware-detail-panel');
    expect(panel).not.toBeNull();
    const text = panel?.textContent || '';
    expect(text).toContain('ONLINE');
    expect(text).toContain('EDS');
    expect(text).toContain('10.0.0.171');
    expect(text).toContain('位置 3F-A列-1');
    expect(text).toContain('所有者 张三');
    expect(text).toContain('资源组 资源组A');
    expect(text).toContain('备注');
    expect(text).toContain('备注X');
    expect((panel?.querySelector('.hd-tag') as HTMLElement | null)?.style.color).toContain('var(--g)');
    expect(cell.getAttribute('aria-pressed')).toBe('true');
    wrapper.unmount();
  });

  it('楼层切换调用拓扑接口并渲染空态', async () => {
    happyMocks();
    const wrapper = await mountTab();
    const cell = serverCell('10.0.0.17');
    cell.click();
    await flushPromises();
    expect(dialogEl().hasAttribute('open')).toBe(true);

    const buttons = [...document.querySelectorAll('.floor-tab-btn')] as HTMLButtonElement[];
    buttons[1].click();
    await flushPromises();
    await flushPromises();

    expect(fetchFloorTopologyMock).toHaveBeenLastCalledWith(2);
    expect(fetchStorageTopologyMock).toHaveBeenLastCalledWith(2);
    expect(buttons[1].classList.contains('active')).toBe(true);
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    expect(buttons[0].classList.contains('active')).toBe(false);
    expect(bodyText()).toContain('2F 暂无主机或存储设备');
    expect(document.querySelectorAll('.rack-grid .rack-column')).toHaveLength(0);
    expect(dialogEl().hasAttribute('open')).toBe(false);
    expect(document.querySelectorAll('.server-cell[aria-pressed="true"]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('过滤输入防抖 300ms 后高亮匹配设备，清空按钮立即取消高亮', async () => {
    happyMocks();
    const wrapper = await mountTab();
    const input = wrapper.find('#room-filter-input');
    const cell17 = serverCell('10.0.0.17');
    const cell18 = serverCell('10.0.0.18');

    await input.setValue('性能');
    await flushPromises();
    expect(cell18.classList.contains('filtered')).toBe(false);
    await wait(340);
    await flushPromises();
    expect(cell17.classList.contains('filtered')).toBe(false);
    expect(cell18.classList.contains('filtered')).toBe(true);

    const clearButton = document.querySelector('#room-filter-clear') as HTMLButtonElement;
    clearButton.click();
    await flushPromises();
    expect((document.querySelector('#room-filter-input') as HTMLInputElement).value).toBe('');
    expect(document.querySelectorAll('.server-cell.filtered')).toHaveLength(0);
    expect(document.querySelector('#room-filter-clear')).toBeNull();
    wrapper.unmount();
  });

  it('楼层接口失败展示「加载楼层失败」文案', async () => {
    fetchFloorsMock.mockRejectedValue(new Error('楼层数据不可用'));
    const wrapper = await mountTab();

    expect(bodyText()).toContain('加载楼层失败: 楼层数据不可用');
    expect(document.querySelector('.floor-tab-btn')).toBeNull();
    expect(document.querySelector('.floor-empty')).toBeNull();
    expect(document.querySelector('.rack-grid')).toBeNull();
    expect(fetchFloorTopologyMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('楼层为空展示「无楼层信息」与「硬件库中无楼层位置数据」', async () => {
    fetchFloorsMock.mockResolvedValue([]);
    const wrapper = await mountTab();

    expect(document.querySelector('.floor-empty')?.textContent || '').toContain('无楼层信息');
    expect(bodyText()).toContain('硬件库中无楼层位置数据');
    expect(fetchFloorTopologyMock).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it('拓扑接口失败展示「加载失败」文案', async () => {
    fetchFloorsMock.mockResolvedValue([3]);
    fetchFloorTopologyMock.mockRejectedValue(new Error('主机数据不可用'));
    fetchStorageTopologyMock.mockResolvedValue([]);
    const wrapper = await mountTab();

    expect(bodyText()).toContain('加载失败: 主机数据不可用');
    expect(document.querySelector('.rack-grid')).toBeNull();
    wrapper.unmount();
  });

  it('服务器详情接口失败在 dialog 内展示错误', async () => {
    happyMocks();
    fetchHardwareServerMock.mockRejectedValue(new Error('硬件详情不可用'));
    const wrapper = await mountTab();
    serverCell('10.0.0.17').click();
    await flushPromises();

    expect(dialogEl().hasAttribute('open')).toBe(true);
    expect(dialogEl().textContent || '').toContain('加载失败: 硬件详情不可用');
    expect(dialogEl().querySelector('.hardware-detail-panel')).toBeNull();
    wrapper.unmount();
  });

  it('请求序号防竞态：慢的旧楼层响应不会覆盖新楼层结果', async () => {
    let resolveServers3: (rows: HwRecord[]) => void = () => undefined;
    let resolveStorages3: (rows: HwRecord[]) => void = () => undefined;
    fetchFloorsMock.mockResolvedValue([3, 2]);
    fetchFloorTopologyMock.mockImplementation((floor) => {
      if (floor === 3) {
        return new Promise<HwRecord[]>((resolve) => {
          resolveServers3 = resolve;
        });
      }
      return Promise.resolve([]);
    });
    fetchStorageTopologyMock.mockImplementation((floor) => {
      if (floor === 3) {
        return new Promise<HwRecord[]>((resolve) => {
          resolveStorages3 = resolve;
        });
      }
      return Promise.resolve([]);
    });
    const wrapper = mount(RoomTab, { attachTo: document.body });
    await flushPromises();
    expect(bodyText()).toContain('加载拓扑...');

    const buttons = [...document.querySelectorAll('.floor-tab-btn')] as HTMLButtonElement[];
    buttons[1].click();
    await flushPromises();
    await flushPromises();
    expect(bodyText()).toContain('2F 暂无主机或存储设备');

    resolveServers3([SERVER_17]);
    resolveStorages3([STORAGE_171]);
    await flushPromises();
    await flushPromises();
    expect(bodyText()).toContain('2F 暂无主机或存储设备');
    expect(document.querySelectorAll('.server-cell')).toHaveLength(0);
    wrapper.unmount();
  });
});
