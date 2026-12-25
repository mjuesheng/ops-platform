import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import HardwareTab from './HardwareTab.vue';
import { fetchEnvList, fetchHardwareSummary } from '../../api/environments';
import type { EnvRecord, HardwareSummaryRow } from '../../api/environments';

vi.mock('../../api/environments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/environments')>();
  return { ...actual, fetchEnvList: vi.fn(), fetchHardwareSummary: vi.fn() };
});

const fetchEnvMock = vi.mocked(fetchEnvList);
const fetchSummaryMock = vi.mocked(fetchHardwareSummary);

const ENVS: EnvRecord[] = [
  { cluster_ip: '10.0.0.1', env_name: '环境A', purpose: '稳定性' },
  { cluster_ip: '10.0.0.2', env_name: '环境B', purpose: '性能' },
];

const SUMMARY: HardwareSummaryRow[] = [
  {
    cluster_ip: '10.0.0.1',
    env_name: '环境A',
    env_purpose: '稳定性',
    manage_ip: '10.0.0.11',
    esn: 'ESN-1',
    model: 'M1',
    is_healthy: true,
    nics: [{ model: 'X710', max_speed: '10000', vendor: 'Intel', link_status: 'yes' }],
    cpus: [{ model: 'Xeon Gold', core_count: 16 }],
    mems: [{ model: 'DDR4-32', capacity: '32GB' }],
    hbas: [{ model: 'HBA-1' }],
    disks: [{ type: 'SSD', model: 'D1', capacity: '480GB' }],
  },
  {
    cluster_ip: '10.0.0.1',
    env_name: '环境A',
    env_purpose: '稳定性',
    manage_ip: '10.0.0.12',
    esn: 'ESN-2',
    model: 'M2',
    is_healthy: false,
    nics: [
      { model: 'X710', max_speed: '25000', vendor: 'Intel', link_status: 'yes' },
      { model: 'X520', max_speed: '10000' },
      { model: 'X520', max_speed: '10000' },
    ],
    cpus: [
      { model: 'Xeon Gold', core_count: 16 },
      { model: 'Xeon Gold', core_count: 8 },
    ],
    mems: [
      { model: 'DDR4-32', capacity: '32GB' },
      { model: 'DDR4-32', capacity: '32GB' },
    ],
    hbas: [],
    disks: [{ type: 'NVMe', model: 'N1', capacity: '1TB' }],
  },
  {
    cluster_ip: '10.0.0.2',
    manage_ip: '10.0.0.21',
    model: 'M3',
    is_healthy: true,
  },
];

function bodyText(): string {
  return document.body.textContent || '';
}

function tableRows(): HTMLTableRowElement[] {
  return [...document.querySelectorAll('.hw-compare-table tbody tr')] as HTMLTableRowElement[];
}

function clickSubTab(label: string) {
  const button = [...document.querySelectorAll('.hw-sub-tab-btn')]
    .find((btn) => (btn.textContent || '').trim() === label) as HTMLElement | undefined;
  if (!button) throw new Error(`sub tab not found: ${label}`);
  button.click();
}

function wait(ms: number) {
  return new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

async function mountTab() {
  const wrapper = mount(HardwareTab, { attachTo: document.body });
  await flushPromises();
  await flushPromises();
  return wrapper;
}

function stubRouter() {
  const go = vi.fn();
  const original = window.ConsoleRouter;
  window.ConsoleRouter = { go, replaceTab: vi.fn() } as unknown as Window['ConsoleRouter'];
  return {
    go,
    restore: () => {
      window.ConsoleRouter = original;
    },
  };
}

beforeEach(() => {
  fetchEnvMock.mockReset();
  fetchSummaryMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('HardwareTab', () => {
  it('加载中转圈后按环境分组展示，首个节点行带环境名与 IP、用途，后续行留空', async () => {
    let resolveEnvs: (envs: EnvRecord[]) => void = () => undefined;
    fetchEnvMock.mockImplementation(() => new Promise<EnvRecord[]>((resolve) => {
      resolveEnvs = resolve;
    }));
    fetchSummaryMock.mockResolvedValue(SUMMARY);
    const wrapper = mount(HardwareTab, { attachTo: document.body });
    await flushPromises();
    expect(bodyText()).toContain('加载导入环境的硬件配置...');

    resolveEnvs(ENVS);
    await flushPromises();
    await flushPromises();

    expect(fetchSummaryMock).toHaveBeenCalledWith(['10.0.0.1', '10.0.0.2']);
    expect(bodyText()).not.toContain('加载导入环境的硬件配置...');
    expect(document.querySelector('#hw-compare-count')?.textContent || '').toBe('共 2 个环境 / 3 个节点');
    const rows = tableRows();
    expect(rows).toHaveLength(3);
    const headers = [...document.querySelectorAll('.hw-compare-table thead th')]
      .map((th) => (th.textContent || '').trim());
    expect(headers.some((h) => h.startsWith('环境'))).toBe(true);
    expect(headers.some((h) => h.startsWith('节点 IP'))).toBe(true);
    expect(headers.some((h) => h.startsWith('状态'))).toBe(true);
    expect(headers.some((h) => h.includes('网卡配置'))).toBe(true);

    expect(rows[0].textContent).toContain('环境A');
    expect(rows[0].textContent).toContain('10.0.0.1');
    expect(rows[0].textContent).toContain('稳定性');
    expect(rows[0].textContent).toContain('10.0.0.11');
    expect(rows[0].textContent).toContain('M1');
    expect(rows[0].textContent).toContain('正常');
    expect(rows[0].textContent).toContain('X710 ×1');
    expect(rows[0].textContent).toContain('10G');

    const secondCells = rows[1].querySelectorAll('td');
    expect((secondCells[0].textContent || '').trim()).toBe('');
    expect(rows[1].textContent).toContain('10.0.0.12');
    expect(rows[1].textContent).toContain('异常');
    expect(rows[1].textContent).toContain('X710 ×1');
    expect(rows[1].textContent).toContain('X520 ×2');
    expect(rows[1].textContent).toContain('25G');

    expect(rows[2].textContent).toContain('环境B');
    expect(rows[2].textContent).toContain('10.0.0.2');
    expect(rows[2].textContent).toContain('性能');
    expect(rows[2].textContent).toContain('10.0.0.21');
    expect(rows[2].textContent).toContain('M3');
    expect(rows[2].textContent).toContain('正常');
    expect(rows[2].textContent).toContain('-');

    expect([...document.querySelectorAll('.env-link')]).toHaveLength(2);
    wrapper.unmount();
  });

  it('切换子标签展示 CPU / 内存 / HBA / 磁盘 聚合列', async () => {
    fetchEnvMock.mockResolvedValue(ENVS);
    fetchSummaryMock.mockResolvedValue(SUMMARY);
    const wrapper = await mountTab();
    expect(fetchEnvMock).toHaveBeenCalledTimes(1);

    clickSubTab('CPU');
    await flushPromises();
    let headers = [...document.querySelectorAll('.hw-compare-table thead th')]
      .map((th) => (th.textContent || '').trim());
    expect(headers.some((h) => h.startsWith('CPU 型号'))).toBe(true);
    expect(headers.some((h) => h.startsWith('颗数'))).toBe(true);
    expect(headers.some((h) => h.startsWith('核数'))).toBe(true);
    let rows = tableRows();
    expect(rows[0].textContent).toContain('Xeon Gold ×1 (16 核)');
    expect(rows[0].textContent).toContain('16');
    expect(rows[1].textContent).toContain('Xeon Gold ×2 (24 核)');
    expect(rows[2].textContent).toContain('-');
    const cpuCells1 = [...rows[1].querySelectorAll('td')].map((td) => (td.textContent || '').trim());
    expect(cpuCells1).toContain('2');
    expect(cpuCells1).toContain('24');

    clickSubTab('内存');
    await flushPromises();
    headers = [...document.querySelectorAll('.hw-compare-table thead th')].map((th) => (th.textContent || '').trim());
    expect(headers.some((h) => h.startsWith('内存型号'))).toBe(true);
    expect(headers.some((h) => h.startsWith('总容量'))).toBe(true);
    rows = tableRows();
    expect(rows[0].textContent).toContain('DDR4-32 ×1');
    expect(rows[0].textContent).toContain('32 GB');
    expect(rows[1].textContent).toContain('DDR4-32 ×2');
    expect(rows[1].textContent).toContain('64 GB');

    clickSubTab('HBA 卡');
    await flushPromises();
    headers = [...document.querySelectorAll('.hw-compare-table thead th')].map((th) => (th.textContent || '').trim());
    expect(headers.some((h) => h.startsWith('HBA 型号'))).toBe(true);
    expect(headers.some((h) => h.startsWith('总数'))).toBe(true);
    rows = tableRows();
    expect(rows[0].textContent).toContain('HBA-1 ×1');
    expect([...rows[0].querySelectorAll('td')].map((td) => (td.textContent || '').trim())).toContain('1');
    expect([...rows[1].querySelectorAll('td')].map((td) => (td.textContent || '').trim())).toContain('0');

    clickSubTab('磁盘');
    await flushPromises();
    headers = [...document.querySelectorAll('.hw-compare-table thead th')].map((th) => (th.textContent || '').trim());
    expect(headers.some((h) => h.includes('磁盘配置'))).toBe(true);
    rows = tableRows();
    expect(rows[0].textContent).toContain('SSD');
    expect(rows[0].textContent).toContain('D1 ×1');
    expect(rows[0].textContent).toContain('480GB');
    expect(rows[1].textContent).toContain('NVMe');
    expect(rows[1].textContent).toContain('N1 ×1');
    expect(rows[1].textContent).toContain('1TB');
    wrapper.unmount();
  });

  it('过滤输入防抖 300ms，按环境名/用途/IP 过滤并更新统计', async () => {
    fetchEnvMock.mockResolvedValue(ENVS);
    fetchSummaryMock.mockResolvedValue(SUMMARY);
    const wrapper = await mountTab();
    const input = wrapper.find('#hw-compare-filter');
    expect(input.attributes('placeholder')).toBe('按环境名/用途/IP 过滤');

    await input.setValue('环境B');
    await flushPromises();
    expect(document.querySelector('#hw-compare-count')?.textContent || '').toBe('共 2 个环境 / 3 个节点');
    await wait(340);
    await flushPromises();
    expect(document.querySelector('#hw-compare-count')?.textContent || '').toBe('共 1 个环境 / 1 个节点');
    let rows = tableRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('环境B');

    await input.setValue('10.0.0.1');
    await wait(340);
    await flushPromises();
    expect(document.querySelector('#hw-compare-count')?.textContent || '').toBe('共 1 个环境 / 2 个节点');
    rows = tableRows();
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('10.0.0.11');
    expect(rows[1].textContent).toContain('10.0.0.12');

    await input.setValue('no-such-env');
    await wait(340);
    await flushPromises();
    expect(document.querySelector('#hw-compare-count')?.textContent || '').toBe('共 0 个环境 / 0 个节点');
    expect(bodyText()).toContain('无导入环境的硬件配置数据');
    wrapper.unmount();
  });

  it('环境名链接跳转 environments 页并携带 envIp', async () => {
    const router = stubRouter();
    fetchEnvMock.mockResolvedValue(ENVS);
    fetchSummaryMock.mockResolvedValue(SUMMARY);
    const wrapper = await mountTab();

    const link = document.querySelector('.env-link') as HTMLElement;
    link.click();
    await flushPromises();
    expect(router.go).toHaveBeenCalledTimes(1);
    expect(router.go).toHaveBeenCalledWith('environments', { envIp: '10.0.0.1' });

    router.go.mockClear();
    const secondLink = [...document.querySelectorAll('.env-link')][1] as HTMLElement;
    secondLink.click();
    await flushPromises();
    expect(router.go).toHaveBeenCalledWith('environments', { envIp: '10.0.0.2' });
    router.restore();
    wrapper.unmount();
  });

  it('刷新按钮重新拉取环境列表与硬件汇总', async () => {
    fetchEnvMock.mockResolvedValue(ENVS);
    fetchSummaryMock.mockResolvedValue(SUMMARY);
    const wrapper = await mountTab();
    expect(fetchEnvMock).toHaveBeenCalledTimes(1);
    const reload = document.querySelector('.hw-reload-btn') as HTMLButtonElement;
    expect(reload.textContent || '').toContain('刷新');
    reload.click();
    await flushPromises();
    await flushPromises();
    expect(fetchEnvMock).toHaveBeenCalledTimes(2);
    expect(fetchSummaryMock).toHaveBeenCalledTimes(2);
    expect(tableRows()).toHaveLength(3);
    wrapper.unmount();
  });

  it('环境列表接口失败展示错误与重试，重试成功后恢复', async () => {
    fetchEnvMock.mockRejectedValueOnce(new Error('环境列表接口失败 (HTTP 500)'));
    fetchEnvMock.mockResolvedValue(ENVS);
    fetchSummaryMock.mockResolvedValue(SUMMARY);
    const wrapper = await mountTab();

    expect(bodyText()).toContain('加载失败: 环境列表接口失败 (HTTP 500)');
    expect(document.querySelector('.hw-compare-table')).toBeNull();
    expect(document.querySelector('#hw-compare-count')?.textContent || '').toBe('共 0 个环境 / 0 个节点');

    const retry = [...document.querySelectorAll('button')]
      .find((button) => (button.textContent || '').trim() === '重试') as HTMLButtonElement | undefined;
    expect(retry).toBeTruthy();
    retry!.click();
    await flushPromises();
    await flushPromises();
    expect(fetchEnvMock).toHaveBeenCalledTimes(2);
    expect(tableRows()).toHaveLength(3);
    expect(bodyText()).not.toContain('加载失败');
    wrapper.unmount();
  });

  it('硬件汇总接口失败展示错误', async () => {
    fetchEnvMock.mockResolvedValue(ENVS);
    fetchSummaryMock.mockRejectedValue(new Error('硬件汇总接口失败 (HTTP 502)'));
    const wrapper = await mountTab();
    expect(bodyText()).toContain('加载失败: 硬件汇总接口失败 (HTTP 502)');
    wrapper.unmount();
  });

  it('无导入环境时展示空态', async () => {
    fetchEnvMock.mockResolvedValue([]);
    const wrapper = await mountTab();
    expect(fetchSummaryMock).not.toHaveBeenCalled();
    expect(bodyText()).toContain('无导入环境的硬件配置数据');
    expect(document.querySelector('#hw-compare-count')?.textContent || '').toBe('共 0 个环境 / 0 个节点');
    wrapper.unmount();
  });

  it('汇总返回空列表时展示空态', async () => {
    fetchEnvMock.mockResolvedValue(ENVS);
    fetchSummaryMock.mockResolvedValue([]);
    const wrapper = await mountTab();
    expect(bodyText()).toContain('无导入环境的硬件配置数据');
    wrapper.unmount();
  });

  it('子标签按钮为 native button 且不超过一个 active', async () => {
    fetchEnvMock.mockResolvedValue(ENVS);
    fetchSummaryMock.mockResolvedValue(SUMMARY);
    const wrapper = await mountTab();
    const tabs = [...document.querySelectorAll('.hw-sub-tab-btn')];
    expect(tabs.map((tab) => (tab.textContent || '').trim())).toEqual(['网卡', 'CPU', '内存', 'HBA 卡', '磁盘']);
    expect(document.querySelectorAll('.hw-sub-tab-btn.active')).toHaveLength(1);
    expect(tabs[0].classList.contains('active')).toBe(true);
    clickSubTab('磁盘');
    await flushPromises();
    expect(document.querySelectorAll('.hw-sub-tab-btn.active')).toHaveLength(1);
    expect(tabs[4].classList.contains('active')).toBe(true);
    expect(tabs[4].getAttribute('aria-pressed')).toBe('true');
    expect(tabs[0].getAttribute('aria-pressed')).toBe('false');
    wrapper.unmount();
  });
});
