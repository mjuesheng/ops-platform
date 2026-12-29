import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import { flushPromises, mount } from '@vue/test-utils';
import type { DOMWrapper, VueWrapper } from '@vue/test-utils';
import type { CollectEnvConfigRow, CollectLogRow, OpsEnvRow } from '../../api/ops';
import OpsCollectDialogs from './OpsCollectDialogs.vue';

const opsMocks = vi.hoisted(() => ({
  getCollectEnvConfigRaw: vi.fn(),
  saveCollectEnvConfigs: vi.fn(),
  getCollectLogsByEnv: vi.fn(),
  getAllCollectLogsRaw: vi.fn(),
  triggerCollect: vi.fn(),
  getOpsEnvList: vi.fn(),
}));

vi.mock('../../api/ops', () => ({
  getCollectEnvConfigRaw: opsMocks.getCollectEnvConfigRaw,
  saveCollectEnvConfigs: opsMocks.saveCollectEnvConfigs,
  getCollectLogsByEnv: opsMocks.getCollectLogsByEnv,
  getAllCollectLogsRaw: opsMocks.getAllCollectLogsRaw,
  triggerCollect: opsMocks.triggerCollect,
  getOpsPageEnvironments: opsMocks.getOpsEnvList,
}));

vi.mock('naive-ui', () => ({
  NButton: defineComponent({
    name: 'NButton',
    props: { disabled: Boolean, type: String, size: String },
    emits: ['click'],
    setup(props, { attrs, slots, emit }) {
      return () =>
        h(
          'button',
          {
            ...attrs,
            disabled: props.disabled,
            onClick: () => {
              if (!props.disabled) emit('click');
            },
          },
          slots.default?.(),
        );
    },
  }),
  NCheckbox: defineComponent({
    name: 'NCheckbox',
    inheritAttrs: false,
    props: { checked: Boolean },
    emits: ['update:checked'],
    setup(props, { attrs, emit }) {
      return () =>
        h('label', [
          h('input', {
            ...attrs,
            type: 'checkbox',
            checked: props.checked,
            onChange: (event: Event) => {
              emit('update:checked', (event.target as HTMLInputElement).checked);
            },
          }),
        ]);
    },
  }),
}));

type Exposed = { openConfig: () => void; openLogsList: () => void };

let wrapper: VueWrapper | null = null;
let showToast: ReturnType<typeof vi.fn>;

const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const execCommandDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand');

function restoreOwn(target: object, key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) Object.defineProperty(target, key, descriptor);
  else Reflect.deleteProperty(target, key);
}

function setClipboard(value: unknown): void {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true, writable: true });
}

function setExecCommand(value: unknown): void {
  Object.defineProperty(document, 'execCommand', { value, configurable: true, writable: true });
}

function mountDialogs(): VueWrapper {
  const mounted = mount(OpsCollectDialogs);
  wrapper = mounted;
  return mounted;
}

function exposed(w: VueWrapper): Exposed {
  return w.vm as unknown as Exposed;
}

function isVisible(w: VueWrapper, selector: string): boolean {
  return w.find(selector).classes().includes('on');
}

function findButton(root: VueWrapper | DOMWrapper<Element>, text: string): DOMWrapper<Element> {
  const button = root.findAll('button').find((item) => item.text().trim() === text);
  if (!button) throw new Error(`未找到按钮: ${text}`);
  return button;
}

async function clickButton(root: VueWrapper | DOMWrapper<Element>, text: string): Promise<void> {
  await findButton(root, text).trigger('click');
  await flushPromises();
}

function inputValue(root: VueWrapper | DOMWrapper<Element>, selector: string): string {
  return (root.find(selector).element as HTMLInputElement).value;
}

function configRow(overrides: Partial<CollectEnvConfigRow> = {}): CollectEnvConfigRow {
  return {
    env_key: 'k1',
    env_ip: '10.0.0.1',
    product_type: 'hci',
    version: 'V1',
    ssh_user: 'root',
    ssh_port: 22,
    password: 'secret',
    collect_enabled: 1,
    inspect_enabled: 0,
    notify_enabled: 0,
    ...overrides,
  };
}

function logRow(overrides: Partial<CollectLogRow> = {}): CollectLogRow {
  return {
    id: 1,
    env_ip: '10.0.0.1',
    collect_log_date_range: '2026-12-27',
    create_time: '2026-12-28T02:00:00Z',
    special_collect_ids: 'S1',
    process: 100,
    status: 'success',
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function openConfig(w: VueWrapper): Promise<void> {
  exposed(w).openConfig();
  await flushPromises();
}

async function openLogsList(w: VueWrapper): Promise<void> {
  exposed(w).openLogsList();
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  showToast = vi.fn();
  window.showToast = showToast;
  opsMocks.getCollectEnvConfigRaw.mockResolvedValue({ ok: true, status: 200, data: { data: [] } });
  opsMocks.saveCollectEnvConfigs.mockResolvedValue({ success: true, updated: 0 });
  opsMocks.getCollectLogsByEnv.mockResolvedValue({ ok: true, status: 200, data: { data: [] } });
  opsMocks.getAllCollectLogsRaw.mockResolvedValue({ ok: true, status: 200, data: { data: [] } });
  opsMocks.triggerCollect.mockResolvedValue({ success: true });
  opsMocks.getOpsEnvList.mockResolvedValue({ data: [] });
});

afterEach(() => {
  if (wrapper) {
    wrapper.unmount();
    wrapper = null;
  }
  restoreOwn(navigator, 'clipboard', clipboardDescriptor);
  restoreOwn(document, 'execCommand', execCommandDescriptor);
  delete window.showToast;
});

describe('OpsCollectDialogs 初始状态', () => {
  it('四个弹窗默认隐藏且不发起配置请求', () => {
    const w = mountDialogs();
    expect(isVisible(w, '#collect-modal')).toBe(false);
    expect(isVisible(w, '#collected-logs-modal')).toBe(false);
    expect(isVisible(w, '#collect-logs-list-modal')).toBe(false);
    expect(isVisible(w, '#collect-log-detail-modal')).toBe(false);
    expect(opsMocks.getCollectEnvConfigRaw).not.toHaveBeenCalled();
  });
});

describe('OpsCollectDialogs 环境配置弹窗', () => {
  it('openConfig 打开弹窗并加载配置行、备注与勾选状态', async () => {
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        data: [
          configRow({
            env_key: 'k1',
            env_ip: '10.0.0.1',
            product_type: 'scp',
            version: 'V6',
            ssh_port: 22345,
            password: null,
            collect_enabled: 1,
            inspect_enabled: 0,
            notify_enabled: 1,
          }),
          configRow({
            env_key: 'k2',
            env_ip: '10.0.0.2',
            product_type: '',
            version: '',
            ssh_user: '',
            ssh_port: undefined,
            password: 'ok',
            collect_enabled: 0,
            inspect_enabled: 1,
            notify_enabled: 0,
          }),
        ],
      },
    });
    const w = mountDialogs();
    await openConfig(w);
    expect(isVisible(w, '#collect-modal')).toBe(true);
    expect(opsMocks.getCollectEnvConfigRaw).toHaveBeenCalledTimes(1);
    const modal = w.find('#collect-modal');
    expect(modal.text()).toContain('环境IP');
    expect(modal.text()).toContain('产品类型');
    expect(modal.text()).toContain('SSH用户');
    expect(modal.text()).toContain('SSH端口');
    expect(modal.text()).toContain('备注');
    expect(modal.text()).toContain('启用采集');
    expect(modal.text()).toContain('自动巡检');
    expect(modal.text()).toContain('自动通知');
    expect(modal.text()).toContain('操作');
    expect(modal.text()).toContain(
      '说明: 启用日志采集后，系统将在每天凌晨2点自动采集前一天日志。启用自动巡检后，系统将自动巡检该环境前一天的执行情况。密码从hardware_db自动获取。',
    );
    expect(modal.text()).toContain('密码自动从hardware_db获取，无需手动配置');
    expect(findButton(modal, '取消')).toBeTruthy();
    expect(findButton(modal, '保存配置')).toBeTruthy();
    const rows = w.findAll('#collect-modal .collect-row-data');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain('10.0.0.1');
    expect(rows[0]!.text()).toContain('SCP');
    expect(rows[0]!.text()).toContain('V6');
    expect(rows[0]!.text()).toContain('root');
    expect(rows[0]!.text()).toContain('22345');
    expect(rows[0]!.text()).toContain('密码获取失败');
    expect(rows[1]!.text()).toContain('10.0.0.2');
    expect(rows[1]!.text()).toContain('HCI');
    expect(rows[1]!.text()).toContain('-');
    expect(rows[1]!.text()).toContain('22');
    const enable1 = rows[0]!.find('.collect-enable-checkbox');
    expect(enable1.attributes('data-env-key')).toBe('k1');
    expect((enable1.element as HTMLInputElement).checked).toBe(true);
    const inspect1 = rows[0]!.find('.inspect-enable-checkbox');
    expect((inspect1.element as HTMLInputElement).checked).toBe(false);
    const notify1 = rows[0]!.find('.notify-enable-checkbox');
    expect((notify1.element as HTMLInputElement).checked).toBe(true);
    expect(rows[1]!.find('.collect-enable-checkbox').attributes('data-env-key')).toBe('k2');
  });

  it('加载失败与请求异常均展示红色错误文案', async () => {
    opsMocks.getCollectEnvConfigRaw.mockResolvedValueOnce({
      ok: false,
      status: 500,
      data: { error: '数据库不可用' },
    });
    const w = mountDialogs();
    await openConfig(w);
    expect(w.find('#collect-config-container').text()).toContain('加载失败: 数据库不可用');
    expect(w.find('#collect-config-container .collect-state-error').exists()).toBe(true);
    opsMocks.getCollectEnvConfigRaw.mockRejectedValueOnce(new Error('网络中断'));
    await openConfig(w);
    expect(w.find('#collect-config-container').text()).toContain('加载失败: 网络中断');
  });

  it('保存成功后提示、提交完整开关 payload 并重新加载配置', async () => {
    const rows = [
      configRow({ env_key: 'k1', env_ip: '10.0.0.1', collect_enabled: 1, inspect_enabled: 0, notify_enabled: 0 }),
      configRow({ env_key: 'k2', env_ip: '10.0.0.2', collect_enabled: 1, inspect_enabled: 1, notify_enabled: 0 }),
    ];
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({ ok: true, status: 200, data: { data: rows } });
    opsMocks.saveCollectEnvConfigs.mockResolvedValue({ success: true, updated: 2 });
    const w = mountDialogs();
    await openConfig(w);
    const inspectBoxes = w.findAll('#collect-modal .inspect-enable-checkbox');
    await inspectBoxes[0]!.setValue(true);
    await clickButton(w.find('#collect-modal'), '保存配置');
    expect(opsMocks.saveCollectEnvConfigs).toHaveBeenCalledWith([
      { env_ip: '10.0.0.1', collect_enabled: 1, inspect_enabled: 1, notify_enabled: 0 },
      { env_ip: '10.0.0.2', collect_enabled: 1, inspect_enabled: 1, notify_enabled: 0 },
    ]);
    expect(showToast).toHaveBeenCalledWith('保存成功 - 已更新 2 条配置', 'success');
    expect(opsMocks.getCollectEnvConfigRaw).toHaveBeenCalledTimes(2);
  });

  it('保存失败与保存异常分别提示 error 且不重新加载', async () => {
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [configRow()] },
    });
    opsMocks.saveCollectEnvConfigs.mockResolvedValueOnce({ success: false, error: '无权限' });
    const w = mountDialogs();
    await openConfig(w);
    await clickButton(w.find('#collect-modal'), '保存配置');
    expect(showToast).toHaveBeenLastCalledWith('保存失败: 无权限', 'error');
    expect(opsMocks.getCollectEnvConfigRaw).toHaveBeenCalledTimes(1);
    opsMocks.saveCollectEnvConfigs.mockResolvedValueOnce({ success: false, message: '冲突' });
    await clickButton(w.find('#collect-modal'), '保存配置');
    expect(showToast).toHaveBeenLastCalledWith('保存失败: 冲突', 'error');
    opsMocks.saveCollectEnvConfigs.mockRejectedValueOnce(new Error('网络错误'));
    await clickButton(w.find('#collect-modal'), '保存配置');
    expect(showToast).toHaveBeenLastCalledWith('请求失败: 网络错误', 'error');
    expect(opsMocks.getCollectEnvConfigRaw).toHaveBeenCalledTimes(1);
  });

  it('配置表格支持按 50 分页、筛选与排序', async () => {
    const rows: CollectEnvConfigRow[] = [
      configRow({ env_key: 'k1', env_ip: '10.0.0.3', version: 'V3', ssh_port: 22 }),
      configRow({ env_key: 'k2', env_ip: '10.0.0.1', version: 'V1', ssh_port: 22345 }),
      configRow({ env_key: 'k3', env_ip: '10.0.0.2', version: 'V2', ssh_port: 33 }),
    ];
    for (let index = 0; index < 48; index += 1) {
      rows.push(
        configRow({
          env_key: `extra-${index}`,
          env_ip: `10.0.1.${index + 1}`,
          version: 'V9',
        }),
      );
    }
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({ ok: true, status: 200, data: { data: rows } });
    const w = mountDialogs();
    await openConfig(w);
    expect(w.findAll('#collect-modal .collect-row-data')).toHaveLength(50);
    expect(w.find('#collect-modal').text()).toContain('第 1 / 2 页');
    await clickButton(w.find('#collect-modal'), '下一页');
    expect(w.findAll('#collect-modal .collect-row-data')).toHaveLength(1);
    expect(w.find('#collect-modal').text()).toContain('第 2 / 2 页');
    const versionFilter = w.find('#collect-modal input[aria-label="筛选版本"]');
    await versionFilter.setValue('V1');
    await flushPromises();
    expect(w.findAll('#collect-modal .collect-row-data')).toHaveLength(1);
    expect(w.findAll('#collect-modal .collect-row-data')[0]!.text()).toContain('10.0.0.1');
    await versionFilter.setValue('');
    await flushPromises();
    const envIpSortButton = w.find('#collect-modal .collect-sort-btn');
    await envIpSortButton.trigger('click');
    expect(w.findAll('#collect-modal .collect-row-data')[0]!.text()).toContain('10.0.0.1');
    expect(envIpSortButton.text()).toContain('▲');
    await envIpSortButton.trigger('click');
    expect(w.findAll('#collect-modal .collect-row-data')[0]!.text()).toContain('10.0.1.48');
    expect(envIpSortButton.text()).toContain('▼');
  });

  it('查看按钮打开已采集日志并隐藏配置弹窗，关闭后返回配置弹窗', async () => {
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [configRow({ env_key: 'k1', env_ip: '10.0.0.55' })] },
    });
    opsMocks.getCollectLogsByEnv.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        data: [
          logRow({
            id: 1,
            collect_log_date_range: '2026-12-27 ~ 2026-12-27',
            create_time: '2026-12-28T02:00:00Z',
            special_collect_ids: '专项A',
            core_files: JSON.stringify(['a.core', 'b.core', 'c.core', 'd.core']),
            process: 100,
            status: 'success',
            download_link: 'http://example/dl/1',
          }),
          logRow({
            id: 2,
            collect_log_date_range: '',
            collect_date: '2026-12-26',
            special_collect_ids: '',
            core_files: '',
            collect_core: true,
            collect_kernel_core: true,
            process: undefined,
            status: 'failed',
            download_link: null,
          }),
        ],
      },
    });
    const w = mountDialogs();
    await openConfig(w);
    await w.find('#collect-modal .collect-view-btn').trigger('click');
    await flushPromises();
    expect(isVisible(w, '#collect-modal')).toBe(false);
    expect(isVisible(w, '#collected-logs-modal')).toBe(true);
    expect(opsMocks.getCollectLogsByEnv).toHaveBeenCalledWith('10.0.0.55');
    expect(w.find('#collected-logs-env-ip').text()).toBe('10.0.0.55');
    expect(w.find('#collected-logs-header').text()).toContain('环境IP: ');
    expect(w.find('#collected-logs-count').text()).toBe('共 2 条记录');
    const rows = w.findAll('#collected-logs-modal .collect-row-data');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain('2026-12-27 ~ 2026-12-27');
    expect(rows[0]!.find('.collect-time').text()).toBe(
      new Date('2026-12-28T02:00:00Z').toLocaleString('zh-CN'),
    );
    expect(rows[0]!.text()).toContain('专项A');
    expect(rows[0]!.text()).toContain('a.core, b.core, c.core...(+1)');
    expect(rows[0]!.find('[title]').attributes('title')).toBe('a.core\nb.core\nc.core\nd.core');
    expect(rows[0]!.text()).toContain('100%');
    expect(rows[0]!.text()).toContain('✓ 成功');
    expect(rows[0]!.find('.collect-copy-btn').exists()).toBe(true);
    expect(rows[1]!.text()).toContain('2026-12-26');
    expect(rows[1]!.text()).toContain('应用,内核core');
    expect(rows[1]!.text()).toContain('0%');
    expect(rows[1]!.text()).toContain('✗ 失败');
    expect(rows[1]!.find('.collect-copy-btn').exists()).toBe(false);
    await clickButton(w.find('#collected-logs-modal'), '关闭');
    expect(isVisible(w, '#collected-logs-modal')).toBe(false);
    expect(isVisible(w, '#collect-modal')).toBe(true);
  });

  it('已采集日志加载失败与空态展示对应文案', async () => {
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [configRow({ env_ip: '10.0.0.55' })] },
    });
    opsMocks.getCollectLogsByEnv.mockResolvedValueOnce({
      ok: false,
      status: 500,
      data: { error: '日志服务异常' },
    });
    const w = mountDialogs();
    await openConfig(w);
    await w.find('#collect-modal .collect-view-btn').trigger('click');
    await flushPromises();
    expect(w.find('#collected-logs-container').text()).toContain('加载失败: 日志服务异常');
    expect(w.find('#collected-logs-container .collect-state-error').exists()).toBe(true);
    expect(w.find('#collected-logs-count').text()).toBe('共 0 条记录');
    opsMocks.getCollectLogsByEnv.mockResolvedValueOnce({ ok: true, status: 200, data: { data: [] } });
    await w.find('#collect-modal .collect-view-btn').trigger('click');
    await flushPromises();
    expect(w.find('#collected-logs-container').text()).toContain('暂无数据');
    expect(w.find('#collected-logs-count').text()).toBe('共 0 条记录');
  });
});

describe('OpsCollectDialogs 复制链接', () => {
  it('navigator.clipboard 可用时直接写入并提示成功', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [configRow({ env_ip: '10.0.0.55' })] },
    });
    opsMocks.getCollectLogsByEnv.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [logRow({ download_link: 'http://example/dl/1' })] },
    });
    const w = mountDialogs();
    await openConfig(w);
    await w.find('#collect-modal .collect-view-btn').trigger('click');
    await flushPromises();
    await w.find('#collected-logs-modal .collect-copy-btn').trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith('http://example/dl/1');
    expect(showToast).toHaveBeenCalledWith('链接已复制到剪贴板', 'success');
  });

  it('clipboard 写入失败时走 fallback 复制并清理临时元素', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    setClipboard({ writeText });
    const execCommand = vi.fn(() => true);
    setExecCommand(execCommand);
    opsMocks.getAllCollectLogsRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [logRow({ download_link: 'http://example/dl/2' })] },
    });
    const w = mountDialogs();
    await openLogsList(w);
    await w.find('#collect-logs-list-modal .collect-copy-btn').trigger('click');
    await flushPromises();
    expect(writeText).toHaveBeenCalledWith('http://example/dl/2');
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(showToast).toHaveBeenCalledWith('链接已复制到剪贴板', 'success');
    expect(document.body.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('fallback 失败提示手动复制，fallback 异常提示异常文案', async () => {
    setClipboard(undefined);
    const execCommand = vi.fn(() => false);
    setExecCommand(execCommand);
    opsMocks.getAllCollectLogsRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [logRow({ download_link: 'http://example/dl/3' })] },
    });
    const w = mountDialogs();
    await openLogsList(w);
    const copyBtn = w.find('#collect-logs-list-modal .collect-copy-btn');
    await copyBtn.trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenLastCalledWith('复制失败，请手动复制', 'error');
    execCommand.mockImplementation(() => {
      throw new Error('copy failed');
    });
    await copyBtn.trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenLastCalledWith('复制失败: copy failed', 'error');
    expect(document.body.querySelectorAll('textarea')).toHaveLength(0);
  });
});

describe('OpsCollectDialogs 采集记录列表弹窗', () => {
  it('openLogsList 加载环境选项与采集记录并渲染各列', async () => {
    const envs: OpsEnvRow[] = [
      { cluster_ip: '10.2.2.1' },
      { manage_ip: '10.2.2.2' },
      { cluster_ip: '10.2.2.1', manage_ip: 'ignored' },
      { cluster_ip: null, manage_ip: '10.2.2.3' },
      { cluster_ip: '', manage_ip: '' },
    ];
    opsMocks.getOpsEnvList.mockResolvedValue({ data: envs });
    opsMocks.getAllCollectLogsRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        data: [
          logRow({
            id: 11,
            env_ip: '10.2.2.1',
            collect_log_date_range: '2026-12-27',
            core_files: JSON.stringify(['a.core', 'b.core']),
            process: 50,
            status: 'running',
            download_link: 'http://example/dl/11',
          }),
          logRow({
            id: 12,
            env_ip: '10.2.2.2',
            collect_log_date_range: '',
            collect_date: '2026-12-26',
            core_files: '{bad',
            collect_kernel_core: true,
            process: 0,
            status: 'timeout',
            download_link: null,
          }),
          logRow({
            id: 13,
            env_ip: '10.2.2.3',
            core_files: undefined,
            process: 100,
            status: 'success',
            download_link: null,
          }),
          logRow({
            id: 14,
            env_ip: '10.2.2.1',
            core_files: JSON.stringify({
              app_core: { n1: ['x.core'] },
              kernel_core: { n2: ['y.core', 'z.core'] },
            }),
            status: 'failed',
            download_link: null,
          }),
        ],
      },
    });
    const w = mountDialogs();
    await openLogsList(w);
    expect(isVisible(w, '#collect-logs-list-modal')).toBe(true);
    expect(opsMocks.getAllCollectLogsRaw).toHaveBeenCalledWith(undefined);
    expect(opsMocks.getOpsEnvList).toHaveBeenCalledTimes(1);
    expect(inputValue(w, '#ops-collect-env-ip')).toBe('10.2.2.1');
    expect(
      w.findAll('#ops-collect-environments option').map((item) => item.attributes('value')),
    ).toEqual(['10.2.2.1', '10.2.2.2', '10.2.2.3']);
    expect(inputValue(w, '#ops-collect-start-date')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(inputValue(w, '#ops-collect-end-date')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(w.find('#collect-logs-list-modal').text()).toContain('启动日志采集');
    expect(findButton(w.find('#collect-logs-list-modal'), '采集日志')).toBeTruthy();
    expect(w.find('#collect-logs-list-count').text().trim()).toBe('共 4 条记录');
    expect(w.find('#collect-logs-list-body').text()).toContain('记录ID');
    expect(w.find('#collect-logs-list-body').text()).toContain('环境IP');
    expect(w.find('#collect-logs-list-body').text()).toContain('采集范围');
    expect(w.find('#collect-logs-list-body').text()).toContain('采集时间');
    expect(w.find('#collect-logs-list-body').text()).toContain('Core文件');
    expect(w.find('#collect-logs-list-body').text()).toContain('进度');
    expect(w.find('#collect-logs-list-body').text()).toContain('状态');
    expect(w.find('#collect-logs-list-body').text()).toContain('操作');
    const rows = w.findAll('#collect-logs-list-body .collect-row-data');
    expect(rows).toHaveLength(4);
    expect(rows[0]!.text()).toContain('11');
    expect(rows[0]!.text()).toContain('10.2.2.1');
    expect(rows[0]!.text()).toContain('2026-12-27');
    expect(rows[0]!.text()).toContain('50%');
    expect(rows[0]!.text()).toContain('⏳ 进行中');
    expect(rows[0]!.find('.collect-core-link').text()).toBe('2个core');
    expect(rows[0]!.find('.collect-copy-btn').exists()).toBe(true);
    expect(rows[0]!.find('.collect-detail-btn').exists()).toBe(true);
    expect(rows[1]!.text()).toContain('2026-12-26');
    expect(rows[1]!.text()).toContain('有core');
    expect(rows[1]!.text()).toContain('⏱ 超时');
    expect(rows[1]!.find('.collect-copy-btn').exists()).toBe(false);
    expect(rows[1]!.find('.collect-detail-btn').exists()).toBe(true);
    expect(rows[2]!.text()).toContain('100%');
    expect(rows[2]!.text()).toContain('✓ 成功');
    expect(rows[2]!.find('.collect-core-link').exists()).toBe(false);
    expect(rows[2]!.text()).not.toContain('个core');
    expect(rows[3]!.find('.collect-core-link').text()).toBe('3个core');
    expect(rows[3]!.text()).toContain('✗ 失败');
  });

  it('环境列表加载失败时兜底为空且不阻塞采集记录加载', async () => {
    opsMocks.getOpsEnvList.mockRejectedValue(new Error('env down'));
    const w = mountDialogs();
    await openLogsList(w);
    expect(isVisible(w, '#collect-logs-list-modal')).toBe(true);
    expect(w.findAll('#ops-collect-environments option')).toHaveLength(0);
    expect(inputValue(w, '#ops-collect-env-ip')).toBe('');
    expect(w.find('#collect-logs-list-body').text()).toContain('暂无数据');
    expect(showToast).not.toHaveBeenCalled();
  });

  it('筛选、提示与重置：Enter 搜索、按钮搜索与清空输入', async () => {
    opsMocks.getAllCollectLogsRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [logRow({ id: 1 })] },
    });
    const w = mountDialogs();
    await openLogsList(w);
    const filter = w.find('#collect-logs-filter-ip');
    expect(filter.attributes('placeholder')).toBe('输入环境IP筛选');
    await filter.setValue('10.2.');
    await clickButton(w.find('#collect-logs-list-modal'), '搜索');
    expect(opsMocks.getAllCollectLogsRaw).toHaveBeenLastCalledWith('10.2.');
    await filter.setValue('10.3.');
    await filter.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(opsMocks.getAllCollectLogsRaw).toHaveBeenLastCalledWith('10.3.');
    await clickButton(w.find('#collect-logs-list-modal'), '重置');
    expect(inputValue(w, '#collect-logs-filter-ip')).toBe('');
    expect(opsMocks.getAllCollectLogsRaw).toHaveBeenLastCalledWith(undefined);
    await filter.setValue('stale');
    await clickButton(w.find('#collect-logs-list-modal'), '关闭');
    await openLogsList(w);
    expect(inputValue(w, '#collect-logs-filter-ip')).toBe('');
    expect(opsMocks.getAllCollectLogsRaw).toHaveBeenLastCalledWith(undefined);
    expect(opsMocks.getOpsEnvList).toHaveBeenCalledTimes(1);
  });

  it('采集记录列表按 20 条分页', async () => {
    const logs = Array.from({ length: 21 }, (_, index) =>
      logRow({ id: index + 1, env_ip: `10.0.0.${index + 1}` }),
    );
    opsMocks.getAllCollectLogsRaw.mockResolvedValue({ ok: true, status: 200, data: { data: logs } });
    const w = mountDialogs();
    await openLogsList(w);
    expect(w.findAll('#collect-logs-list-body .collect-row-data')).toHaveLength(20);
    const pagination = w.find('#collect-logs-list-pagination');
    expect(pagination.text()).toContain('第 1 / 2 页');
    expect(findButton(pagination, '上一页').attributes('disabled')).toBeDefined();
    await clickButton(pagination, '下一页');
    const rows = w.findAll('#collect-logs-list-body .collect-row-data');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text()).toContain('21');
    expect(w.find('#collect-logs-list-pagination').text()).toContain('第 2 / 2 页');
  });

  it('采集表单校验空环境、空时间与开始大于结束', async () => {
    const w = mountDialogs();
    await openLogsList(w);
    await w.find('#ops-collect-btn').trigger('click');
    expect(showToast).toHaveBeenLastCalledWith('请输入或选择环境IP', 'error');
    await w.find('#ops-collect-env-ip').setValue('10.9.9.9');
    await w.find('#ops-collect-start-date').setValue('');
    await w.find('#ops-collect-end-date').setValue('');
    await w.find('#ops-collect-btn').trigger('click');
    expect(showToast).toHaveBeenLastCalledWith('请选择开始时间和结束时间', 'error');
    await w.find('#ops-collect-start-date').setValue('2026-12-28T10:00');
    await w.find('#ops-collect-end-date').setValue('2026-12-27T10:00');
    await w.find('#ops-collect-btn').trigger('click');
    expect(showToast).toHaveBeenLastCalledWith('开始时间不能大于结束时间', 'error');
    expect(opsMocks.triggerCollect).not.toHaveBeenCalled();
  });

  it('采集提交期间禁用按钮并显示启动中，成功后恢复并提示', async () => {
    const pending = deferred<{ success?: boolean; error?: string }>();
    opsMocks.triggerCollect.mockReturnValue(pending.promise);
    const w = mountDialogs();
    await openLogsList(w);
    await w.find('#ops-collect-env-ip').setValue('10.9.9.9');
    await w.find('#ops-collect-start-date').setValue('2026-12-27T00:00');
    await w.find('#ops-collect-end-date').setValue('2026-12-28T00:00');
    await w.find('#ops-collect-btn').trigger('click');
    expect(w.find('#ops-collect-btn').attributes('disabled')).toBeDefined();
    expect(w.find('#ops-collect-btn').text()).toContain('⏳ 采集启动中...');
    expect(opsMocks.triggerCollect).toHaveBeenCalledWith({
      env_ip: '10.9.9.9',
      start_date: '2026-12-27 00:00',
      end_date: '2026-12-28 00:00',
    });
    pending.resolve({ success: true });
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('采集任务已启动 - 10.9.9.9', 'success');
    expect(w.find('#ops-collect-btn').attributes('disabled')).toBeUndefined();
    expect(w.find('#ops-collect-btn').text()).toBe('采集日志');
  });

  it('采集启动失败与请求异常提示对应错误', async () => {
    opsMocks.triggerCollect.mockResolvedValueOnce({ success: false, error: '任务已存在' });
    const w = mountDialogs();
    await openLogsList(w);
    await w.find('#ops-collect-env-ip').setValue('10.9.9.9');
    await w.find('#ops-collect-start-date').setValue('2026-12-27T00:00');
    await w.find('#ops-collect-end-date').setValue('2026-12-28T00:00');
    await w.find('#ops-collect-btn').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenLastCalledWith('采集启动失败: 任务已存在', 'error');
    opsMocks.triggerCollect.mockRejectedValueOnce(new Error('网络异常'));
    await w.find('#ops-collect-btn').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenLastCalledWith('请求失败: 网络异常', 'error');
    expect(w.find('#ops-collect-btn').attributes('disabled')).toBeUndefined();
  });

  it('采集记录详情展示基本信息、下载链接、错误信息与 Core 文件', async () => {
    opsMocks.getAllCollectLogsRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        data: [
          logRow({
            id: 7,
            env_ip: '10.7.7.7',
            collect_log_date_range: '2026-12-27 ~ 2026-12-27',
            process: 50,
            status: 'failed',
            error_msg: '采集进程异常退出',
            download_link: 'http://example/dl/7',
            core_files: JSON.stringify([
              { filename: 'app.core', hostname: 'node-a', type: 'app' },
              { filename: 'kernel.core', type: 'kernel' },
            ]),
          }),
        ],
      },
    });
    const w = mountDialogs();
    await openLogsList(w);
    await w.find('#collect-logs-list-body .collect-detail-btn').trigger('click');
    await flushPromises();
    expect(isVisible(w, '#collect-log-detail-modal')).toBe(true);
    const content = w.find('#collect-log-detail-content');
    expect(content.text()).toContain('记录ID');
    expect(content.text()).toContain('7');
    expect(content.text()).toContain('10.7.7.7');
    expect(content.text()).toContain('2026-12-27 ~ 2026-12-27');
    expect(content.text()).toContain(new Date('2026-12-28T02:00:00Z').toLocaleString('zh-CN'));
    expect(content.text()).toContain('失败');
    expect(content.text()).toContain('50%');
    const link = content.find('a.collect-download-link');
    expect(link.attributes('href')).toBe('http://example/dl/7');
    expect(link.attributes('target')).toBe('_blank');
    expect(link.text()).toBe('http://example/dl/7');
    expect(content.find('.collect-error-block').text()).toBe('采集进程异常退出');
    expect(content.text()).toContain('Core文件 (2个)');
    expect(content.findAll('.collect-core-name').map((item) => item.text())).toEqual([
      'app.core',
      'kernel.core',
    ]);
    const metas = content.findAll('.collect-core-meta');
    expect(metas[0]!.text()).toContain('节点: node-a');
    expect(metas[0]!.text()).toContain('类型: 应用');
    expect(metas[1]!.text()).toContain('节点: -');
    expect(metas[1]!.text()).toContain('类型: 内核');
    await clickButton(w.find('#collect-log-detail-modal'), '关闭');
    expect(isVisible(w, '#collect-log-detail-modal')).toBe(false);
    await w.find('#collect-logs-list-body .collect-core-link').trigger('click');
    expect(isVisible(w, '#collect-log-detail-modal')).toBe(true);
  });

  it('采集记录找不到时提示未找到采集记录且不打开详情', async () => {
    opsMocks.getAllCollectLogsRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [logRow({ id: undefined, env_ip: '10.8.8.8' })] },
    });
    const w = mountDialogs();
    await openLogsList(w);
    await w.find('#collect-logs-list-body .collect-detail-btn').trigger('click');
    expect(showToast).toHaveBeenLastCalledWith('未找到采集记录', 'error');
    expect(isVisible(w, '#collect-log-detail-modal')).toBe(false);
  });
});

describe('OpsCollectDialogs 竞态、卸载与空态', () => {
  it('配置加载竞态只保留最后一次响应', async () => {
    const first = deferred<{ ok: boolean; status: number; data: { data: CollectEnvConfigRow[] } }>();
    const second = deferred<{ ok: boolean; status: number; data: { data: CollectEnvConfigRow[] } }>();
    opsMocks.getCollectEnvConfigRaw.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const w = mountDialogs();
    exposed(w).openConfig();
    exposed(w).openConfig();
    second.resolve({
      ok: true,
      status: 200,
      data: { data: [configRow({ env_key: 'b', env_ip: '10.0.0.2' })] },
    });
    await flushPromises();
    first.resolve({
      ok: true,
      status: 200,
      data: { data: [configRow({ env_key: 'a', env_ip: '10.0.0.1' })] },
    });
    await flushPromises();
    const rows = w.findAll('#collect-modal .collect-row-data');
    expect(rows).toHaveLength(1);
    expect(rows[0]!.text()).toContain('10.0.0.2');
    expect(w.find('#collect-config-container').text()).not.toContain('加载中...');
  });

  it('卸载后未完成的配置与采集请求不再写状态或弹提示', async () => {
    const configPending = deferred<{ ok: boolean; status: number; data: { data: CollectEnvConfigRow[] } }>();
    opsMocks.getCollectEnvConfigRaw.mockReturnValueOnce(configPending.promise);
    const w1 = mountDialogs();
    exposed(w1).openConfig();
    w1.unmount();
    wrapper = null;
    configPending.resolve({ ok: true, status: 200, data: { data: [configRow()] } });
    await flushPromises();
    expect(showToast).not.toHaveBeenCalled();

    const triggerPending = deferred<{ success?: boolean; error?: string }>();
    opsMocks.triggerCollect.mockReturnValueOnce(triggerPending.promise);
    const w2 = mountDialogs();
    await openLogsList(w2);
    await w2.find('#ops-collect-env-ip').setValue('10.9.9.9');
    await w2.find('#ops-collect-start-date').setValue('2026-12-27T00:00');
    await w2.find('#ops-collect-end-date').setValue('2026-12-28T00:00');
    await w2.find('#ops-collect-btn').trigger('click');
    w2.unmount();
    wrapper = null;
    triggerPending.resolve({ success: true });
    await flushPromises();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('环境配置、已采集日志与采集记录列表均展示空态', async () => {
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [configRow({ env_ip: '10.0.0.55' })] },
    });
    const w = mountDialogs();
    await openConfig(w);
    expect(w.findAll('#collect-modal .collect-row-data')).toHaveLength(1);
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({ ok: true, status: 200, data: { data: [] } });
    await openConfig(w);
    expect(w.find('#collect-config-container').text()).toContain('暂无数据');
    opsMocks.getCollectEnvConfigRaw.mockResolvedValue({
      ok: true,
      status: 200,
      data: { data: [configRow({ env_ip: '10.0.0.55' })] },
    });
    await openConfig(w);
    await w.find('#collect-modal .collect-view-btn').trigger('click');
    await flushPromises();
    expect(w.find('#collected-logs-container').text()).toContain('暂无数据');
    await clickButton(w.find('#collected-logs-modal'), '关闭');
    await openLogsList(w);
    expect(w.find('#collect-logs-list-body').text()).toContain('暂无数据');
    expect(w.find('#collect-logs-list-count').text().trim()).toBe('共 0 条记录');
  });
});
