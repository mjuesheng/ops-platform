import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import type { Mock } from 'vitest';
import { nextTick } from 'vue';
import UpgradeModal from './UpgradeModal.vue';
import EnvDialog from './EnvDialog.vue';
import {
  fetchDownloadProgress,
  fetchUpgradeAuthInfo,
  fetchUpgradeEnvInfo,
  fetchUpgradePackages,
  fetchUpgradeRecords,
  fetchUpgradeStatus,
  hasGitlabCredential,
  postUpgradeCheckVms,
  respondUpgradeInterrupt,
  startDownloadUpgradePkg,
  startUpgrade,
  uploadUpgradeFile,
} from '../../api/environments';
import type { UpgradePackage, UpgradeRecord } from '../../api/environments';

vi.mock('../../api/environments', () => ({
  fetchDownloadProgress: vi.fn(),
  fetchUpgradeAuthInfo: vi.fn(),
  fetchUpgradeEnvInfo: vi.fn(),
  fetchUpgradePackages: vi.fn(),
  fetchUpgradeRecords: vi.fn(),
  fetchUpgradeStatus: vi.fn(),
  hasGitlabCredential: vi.fn(),
  postUpgradeCheckVms: vi.fn(),
  respondUpgradeInterrupt: vi.fn(),
  startDownloadUpgradePkg: vi.fn(),
  startUpgrade: vi.fn(),
  uploadUpgradeFile: vi.fn(),
}));

const recordsMock = vi.mocked(fetchUpgradeRecords);
const envInfoMock = vi.mocked(fetchUpgradeEnvInfo);
const authInfoMock = vi.mocked(fetchUpgradeAuthInfo);
const packagesMock = vi.mocked(fetchUpgradePackages);
const statusMock = vi.mocked(fetchUpgradeStatus);
const hasGitlabMock = vi.mocked(hasGitlabCredential);
const respondMock = vi.mocked(respondUpgradeInterrupt);
const startDownloadMock = vi.mocked(startDownloadUpgradePkg);
const progressMock = vi.mocked(fetchDownloadProgress);
const startUpgradeMock = vi.mocked(startUpgrade);
const uploadMock = vi.mocked(uploadUpgradeFile);
const postCheckVmsMock = vi.mocked(postUpgradeCheckVms);

const CLUSTER_IP = '192.168.1.100';
const PKG_PATH = '/pkg/hci-8.0.3.pkg';

type UploadHandler = NonNullable<Parameters<typeof uploadUpgradeFile>[1]>;
type UploadResult = Awaited<ReturnType<typeof uploadUpgradeFile>>;

/** 模拟 POST /api/upgrade/check-vms 的 fetch 流响应（SSE 行协议） */
class MockPrecheckStream {
  static instances: MockPrecheckStream[] = [];

  readonly clusterIp: string;
  readonly username: string;
  readonly password: string;
  readonly stream: ReadableStream<Uint8Array>;
  closed = false;
  private controller!: ReadableStreamDefaultController<Uint8Array>;
  private readonly encoder = new TextEncoder();
  private finished = false;

  constructor(clusterIp: string, username: string, password: string, signal?: AbortSignal) {
    this.clusterIp = clusterIp;
    this.username = username;
    this.password = password;
    this.stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        this.controller = controller;
      },
    });
    signal?.addEventListener('abort', () => {
      this.abort();
    });
    MockPrecheckStream.instances.push(this);
  }

  private abort(): void {
    this.closed = true;
    this.finished = true;
    try {
      this.controller.error(new Error('aborted'));
    } catch {
      // 流已关闭
    }
  }

  emit(type: string, data: string): void {
    if (this.finished) return;
    this.controller.enqueue(this.encoder.encode(`event: ${type}\ndata: ${data}\n\n`));
    if (type === 'done') {
      this.closed = true;
      this.finished = true;
      this.controller.close();
    }
  }

  /** 模拟连接中断 */
  fail(): void {
    this.closed = true;
    this.finished = true;
    this.controller.error(new Error('SSE错误'));
  }

  static reset(): void {
    MockPrecheckStream.instances = [];
  }
}

function mountModal(props: { open?: boolean; clusterIp?: string } = {}) {
  return mount(UpgradeModal, {
    props: { open: true, clusterIp: CLUSTER_IP, ...props },
    attachTo: document.body,
    global: { stubs: { teleport: true } },
  });
}
type ModalWrapper = ReturnType<typeof mountModal>;

let showToast: Mock<(message: string, type?: string) => void>;
let goMock: Mock<(page: string, params?: Record<string, string> | null) => void>;

function textOf(wrapper: ModalWrapper, selector: string): string {
  return (wrapper.find(selector).element.textContent ?? '').trim();
}

function buttonText(wrapper: ModalWrapper, selector: string): string {
  return (wrapper.find(selector).element as HTMLButtonElement).textContent?.trim() ?? '';
}

function buttonDisabled(wrapper: ModalWrapper, selector: string): boolean {
  return (wrapper.find(selector).element as HTMLButtonElement).disabled;
}

function findButton(wrapper: ModalWrapper, text: string) {
  return wrapper.findAll('button').find((item) => item.text().includes(text));
}

function buttonByText(wrapper: ModalWrapper, text: string) {
  const found = findButton(wrapper, text);
  if (!found) throw new Error(`未找到按钮: ${text}`);
  return found;
}

function logTexts(wrapper: ModalWrapper): string[] {
  return wrapper
    .findAll('.upgrade-log-text')
    .map((item) => (item.element.textContent ?? '').trim());
}

function isVisible(wrapper: ModalWrapper, selector: string): boolean {
  return (wrapper.find(selector).element as HTMLElement).style.display !== 'none';
}

function setFile(wrapper: ModalWrapper, name: string, sizeBytes = 2 * 1024 * 1024): void {
  const input = wrapper.find('#upgrade-file-input').element as HTMLInputElement;
  const file = new File([new Uint8Array(sizeBytes)], name, { type: 'application/octet-stream' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
}

function runningRecord(): UpgradeRecord {
  return {
    id: 'rec-1',
    status: 'running',
    start_time: '2026-12-17 10:00:00',
    log_content: 'line-one',
  };
}

function interruptedRecord(overrides: Partial<UpgradeRecord> = {}): UpgradeRecord {
  return {
    id: 'rec-1',
    status: 'interrupted',
    start_time: '2026-12-17 10:00:00',
    log_content: 'line-one\n[警告] warn-line',
    interrupt_step: 3,
    interrupt_reason: '步骤执行失败',
    interrupt_options: '["retry"]',
    ...overrides,
  };
}

async function setupReadyToUpgrade(): Promise<ModalWrapper> {
  packagesMock.mockResolvedValue([
    { filename: 'hci-8.0.3.pkg', path: PKG_PATH, sizeGB: 12.5, mtime: 0 },
  ]);
  const wrapper = mountModal();
  await flushPromises();
  await wrapper.find('#tab-existing').trigger('click');
  await flushPromises();
  await wrapper.find('.upgrade-pkg-select').trigger('click');
  await flushPromises();
  return wrapper;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await Promise.resolve();
  }
  await nextTick();
  for (let i = 0; i < 10; i += 1) {
    await Promise.resolve();
  }
  await nextTick();
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  showToast = vi.fn();
  window.showToast = showToast;
  goMock = vi.fn();
  window.ConsoleRouter = { go: goMock, replaceTab: vi.fn() };

  MockPrecheckStream.reset();

  recordsMock.mockReset();
  envInfoMock.mockReset();
  authInfoMock.mockReset();
  packagesMock.mockReset();
  statusMock.mockReset();
  hasGitlabMock.mockReset();
  respondMock.mockReset();
  startDownloadMock.mockReset();
  progressMock.mockReset();
  startUpgradeMock.mockReset();
  uploadMock.mockReset();
  postCheckVmsMock.mockReset();
  postCheckVmsMock.mockImplementation((clusterIp, username, password, signal) => {
    const stream = new MockPrecheckStream(clusterIp, username, password, signal);
    return Promise.resolve({
      ok: true,
      status: 200,
      body: stream.stream,
    } as unknown as Response);
  });

  recordsMock.mockResolvedValue([]);
  envInfoMock.mockResolvedValue({
    cluster: { product: 'HCI', product_version: '8.0.3', node_count: 4 },
  });
  authInfoMock.mockResolvedValue({
    code: 0,
    username: 'admin',
    password: 'Hci@123',
    platformUrl: 'https://platform.example.com',
  });
  packagesMock.mockResolvedValue([]);
  statusMock.mockResolvedValue({ code: 0 });
  hasGitlabMock.mockResolvedValue(true);
  respondMock.mockResolvedValue({ code: 0 });
  startDownloadMock.mockResolvedValue({ task_id: 'task-1' });
  progressMock.mockResolvedValue({
    status: 'completed',
    progress: 100,
    downloaded_mb: 10,
    total_mb: 10,
    file_path: PKG_PATH,
  });
  startUpgradeMock.mockResolvedValue({ code: 0, msg: '升级已启动' });
  uploadMock.mockResolvedValue({ code: 0, path: '/pkg/up/hci.pkg', sizeMB: 12.5 });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  delete (window as unknown as { showToast?: unknown }).showToast;
});

describe('UpgradeModal 打开与配置视图', () => {
  it('打开弹窗时加载环境信息、鉴权与最近升级记录', async () => {
    recordsMock.mockResolvedValue([
      { id: 'r3', status: 'completed', start_time: '2026-12-17 09:00:00' },
      { id: 'r2', status: 'failed', start_time: '2026-12-16 20:15:00' },
      { id: 'r1', status: 'paused', start_time: '2026-12-15 08:30:00' },
      { id: 'r0', status: 'completed', start_time: '2026-12-14 07:00:00' },
    ]);
    const wrapper = mountModal();
    await flushPromises();

    expect(wrapper.find('.env-dialog-title').text()).toBe('HCI 升级');
    expect(wrapper.findComponent(EnvDialog).props('open')).toBe(true);
    expect(wrapper.findComponent(EnvDialog).props('teleport')).toBe(true);
    expect(wrapper.find('.upgrade-target-ip').text()).toBe(CLUSTER_IP);

    const envText = textOf(wrapper, '#upgrade-env-info');
    expect(envText).toContain('产品');
    expect(envText).toContain('HCI');
    expect(envText).toContain('版本');
    expect(envText).toContain('8.0.3');
    expect(envText).toContain('节点数');
    expect(envText).toContain('4');
    expect(envInfoMock).toHaveBeenCalledWith(CLUSTER_IP);
    expect(authInfoMock).toHaveBeenCalledWith(CLUSTER_IP);
    expect(recordsMock).toHaveBeenCalledWith(CLUSTER_IP);

    expect((wrapper.find('#upgrade-username').element as HTMLInputElement).value).toBe('admin');
    const pwdInput = wrapper.find('#upgrade-password').element as HTMLInputElement;
    expect(pwdInput.value).toBe('Hci@123');
    expect(pwdInput.type).toBe('password');
    expect(wrapper.find('#auth-warning').exists()).toBe(false);
    await wrapper.find('.upgrade-pwd-toggle').trigger('click');
    expect((wrapper.find('#upgrade-password').element as HTMLInputElement).type).toBe('text');
    await wrapper.find('.upgrade-pwd-toggle').trigger('click');
    expect((wrapper.find('#upgrade-password').element as HTMLInputElement).type).toBe('password');

    expect(wrapper.find('#upgrade-recent').exists()).toBe(true);
    expect(wrapper.find('#upgrade-recent').text()).toContain('最近升级：');
    const recents = wrapper.findAll('.upgrade-recent-item');
    expect(recents).toHaveLength(3);
    expect(recents[0].text()).toBe('2026-12-17 09:00 - completed');
    expect(recents[1].text()).toBe('2026-12-16 20:15 - failed');
    expect(recents[2].text()).toBe('2026-12-15 08:30 - paused');
    expect(recents[0].classes()).toContain('upgrade-recent-item--ok');
    expect(recents[1].classes()).toContain('upgrade-recent-item--error');
    expect(recents[2].classes()).toContain('upgrade-recent-item--warn');
    expect(wrapper.text()).not.toContain('2026-12-14 07:00');

    expect(isVisible(wrapper, '#upgrade-log-section')).toBe(false);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(false);
    expect(buttonText(wrapper, '#btn-cancel-upgrade')).toBe('取消');
    expect(recordsMock.mock.calls.length).toBe(2);

    wrapper.unmount();
  });

  it('环境信息加载中显示 loading，成功后展示', async () => {
    let resolveEnv: ((value: { cluster?: Record<string, unknown> }) => void) | undefined;
    envInfoMock.mockImplementation(
      () =>
        new Promise<{ cluster?: Record<string, unknown> }>((resolve) => {
          resolveEnv = resolve;
        }),
    );
    const wrapper = mountModal();
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-env-info')).toBe('加载环境信息中...');

    resolveEnv?.({ cluster: { product: 'HCI', product_version: '9.1.0', node_count: 5 } });
    await flushPromises();
    const envText = textOf(wrapper, '#upgrade-env-info');
    expect(envText).toContain('HCI');
    expect(envText).toContain('9.1.0');
    expect(envText).toContain('5');
    wrapper.unmount();
  });

  it('环境信息加载失败显示错误信息', async () => {
    envInfoMock.mockRejectedValue(new Error('请求超时'));
    const wrapper = mountModal();
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-env-info')).toBe('加载失败: 请求超时');
    expect(wrapper.find('.upgrade-env-error').exists()).toBe(true);
    wrapper.unmount();
  });

  it('clusterIp 为空时不请求并显示未找到环境信息', async () => {
    const wrapper = mountModal({ clusterIp: '' });
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-env-info')).toBe('未找到环境信息');
    expect(recordsMock).not.toHaveBeenCalled();
    expect(envInfoMock).not.toHaveBeenCalled();
    expect(authInfoMock).not.toHaveBeenCalled();
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    wrapper.unmount();
  });

  it('鉴权信息无密码时显示 auth-warning 且用户名默认 admin', async () => {
    authInfoMock.mockResolvedValue({ code: 0, username: '', password: '', platformUrl: '' });
    const wrapper = mountModal();
    await flushPromises();
    expect((wrapper.find('#upgrade-username').element as HTMLInputElement).value).toBe('admin');
    expect((wrapper.find('#upgrade-password').element as HTMLInputElement).value).toBe('');
    expect(wrapper.find('#auth-warning').exists()).toBe(true);
    expect(wrapper.find('#auth-warning').text()).toBe('请输入密码');
    expect(textOf(wrapper, '#upgrade-recent')).toBe('暂无升级记录');
    wrapper.unmount();
  });

  it('最近记录请求失败时清空显示且不展示空态文案', async () => {
    recordsMock.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('500'));
    const wrapper = mountModal();
    await flushPromises();
    expect(wrapper.find('#upgrade-recent').exists()).toBe(false);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    wrapper.unmount();
  });
});

describe('UpgradeModal 文件来源', () => {
  it('已有包 tab：加载列表、选中高亮并缓存', async () => {
    const pkgDate = new Date('2026-12-01T00:00:00.000Z').toLocaleDateString('zh-CN');
    const pkgs: UpgradePackage[] = [
      { filename: 'hci-8.0.3.pkg', path: PKG_PATH, sizeGB: 12.5, mtime: '2026-12-01T00:00:00.000Z' },
      { filename: 'legacy.tar', path: '/pkg/legacy.tar', sizeGB: 1, mtime: 1700000000000 },
    ];
    packagesMock.mockResolvedValue(pkgs);
    const wrapper = mountModal();
    await flushPromises();
    expect(packagesMock).not.toHaveBeenCalled();

    await wrapper.find('#tab-existing').trigger('click');
    await flushPromises();
    expect(packagesMock).toHaveBeenCalledTimes(1);
    expect(wrapper.findAll('.upgrade-pkg-item')).toHaveLength(2);
    const items = wrapper.findAll('.upgrade-pkg-item');
    expect(items[0].text()).toContain('hci-8.0.3.pkg');
    expect(items[0].text()).toContain('12.5 GB');
    expect(items[0].text()).toContain(pkgDate);
    expect(items[0].find('.upgrade-pkg-select').text()).toBe('选择');

    await wrapper.findAll('.upgrade-pkg-select')[0].trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.upgrade-pkg-select')[0].text()).toBe('✓ 已选择');
    expect(wrapper.findAll('.upgrade-pkg-item')[0].classes()).toContain('upgrade-pkg-item-selected');
    expect(showToast).toHaveBeenCalledWith('已选择: hci-8.0.3.pkg', 'success');

    // 切走再切回：使用缓存，不重复请求
    await wrapper.find('#tab-file').trigger('click');
    await wrapper.find('#tab-existing').trigger('click');
    await flushPromises();
    expect(packagesMock).toHaveBeenCalledTimes(1);
    expect(wrapper.findAll('.upgrade-pkg-item')).toHaveLength(2);

    // 非 .pkg 包：格式错误提示
    await wrapper.findAll('.upgrade-pkg-select')[1].trigger('click');
    await flushPromises();
    expect(wrapper.find('.upgrade-overlay-title').text()).toBe('格式错误');
    expect(wrapper.find('.upgrade-overlay-message').text()).toBe('只支持 .pkg 格式的升级包');
    expect(wrapper.findAll('.upgrade-pkg-item')[1].classes()).not.toContain(
      'upgrade-pkg-item-selected',
    );
    await wrapper.find('.upgrade-alert-confirm').trigger('click');
    await flushPromises();
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(false);
    wrapper.unmount();
  });

  it('已有包 tab：空列表与加载失败文案', async () => {
    packagesMock.mockResolvedValueOnce([]);
    const wrapper = mountModal();
    await flushPromises();
    await wrapper.find('#tab-existing').trigger('click');
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-existing-list')).toBe('暂无可用的升级包');
    wrapper.unmount();

    packagesMock.mockRejectedValueOnce(new Error('接口 500'));
    const wrapper2 = mountModal();
    await flushPromises();
    await wrapper2.find('#tab-existing').trigger('click');
    await flushPromises();
    expect(textOf(wrapper2, '#upgrade-existing-list')).toBe('加载失败: 接口 500');
    wrapper2.unmount();
  });

  it('本地上传：进度更新到上传成功并启用确认按钮', async () => {
    let progressHandler: UploadHandler | undefined;
    let finishUpload: ((value: UploadResult) => void) | undefined;
    uploadMock.mockImplementation((_file, onProgress) => {
      progressHandler = onProgress;
      return new Promise<UploadResult>((resolve) => {
        finishUpload = resolve;
      });
    });
    const wrapper = mountModal();
    await flushPromises();

    setFile(wrapper, 'hci-8.0.3.pkg');
    await wrapper.find('#upgrade-file-input').trigger('change');
    await flushPromises();

    expect((wrapper.find('#upgrade-file-display').element as HTMLInputElement).value).toBe(
      'hci-8.0.3.pkg',
    );
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('上传中...');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(true);
    expect(textOf(wrapper, '#upgrade-upload-status')).toBe('⏳ 正在上传 0/2 MB');
    expect(wrapper.find('#upgrade-upload-status').classes()).toContain('upgrade-tone--warn');

    progressHandler?.({ loadedMB: 1, totalMB: 2, percent: 50 });
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-upload-status')).toBe('⏳ 正在上传 1/2 MB (50%)');

    finishUpload?.({ code: 0, path: '/pkg/up/hci.pkg', sizeMB: 12.5 });
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-upload-status')).toBe('✅ 已上传 (12.5 MB)');
    expect(wrapper.find('#upgrade-upload-status').classes()).toContain('upgrade-tone--ok');
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(false);

    // 上传成功后的 path 用于启动升级
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    expect(MockPrecheckStream.instances).toHaveLength(1);
    MockPrecheckStream.instances[0].emit(
      'done',
      JSON.stringify({ hasVms: false, fixed: false, vms: [] }),
    );
    await flushPromises();
    expect(startUpgradeMock).toHaveBeenCalledWith({
      clusterIp: CLUSTER_IP,
      upgrade_file: '/pkg/up/hci.pkg',
      timeout_minutes: 180,
      username: 'admin',
      password: 'Hci@123',
      platform_url: 'https://platform.example.com',
    });
    wrapper.unmount();
  });

  it('本地上传：上传失败（异常与业务错误）恢复确认按钮', async () => {
    const wrapper = mountModal();
    await flushPromises();

    uploadMock.mockRejectedValueOnce(new Error('网络错误'));
    setFile(wrapper, 'hci-8.0.3.pkg');
    await wrapper.find('#upgrade-file-input').trigger('change');
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-upload-status')).toBe('❌ 上传失败: 网络错误');
    expect(wrapper.find('#upgrade-upload-status').classes()).toContain('upgrade-tone--error');
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(false);

    uploadMock.mockResolvedValueOnce({ code: 1, msg: '磁盘已满' });
    setFile(wrapper, 'hci-8.0.3.pkg');
    await wrapper.find('#upgrade-file-input').trigger('change');
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-upload-status')).toBe('❌ 上传失败: 磁盘已满');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(false);
    wrapper.unmount();
  });

  it('本地上传：非 .pkg 文件弹格式错误且不上传', async () => {
    const wrapper = mountModal();
    await flushPromises();
    setFile(wrapper, 'hci-8.0.3.zip');
    await wrapper.find('#upgrade-file-input').trigger('change');
    await flushPromises();
    expect(uploadMock).not.toHaveBeenCalled();
    expect(wrapper.find('.upgrade-overlay-title').text()).toBe('格式错误');
    expect(wrapper.find('.upgrade-overlay-message').text()).toBe('只支持 .pkg 格式的升级包');
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(false);
    wrapper.unmount();
  });

  it('链接下载：校验失败（空、协议、扩展名）', async () => {
    const wrapper = mountModal();
    await flushPromises();
    await wrapper.find('#tab-url').trigger('click');

    await wrapper.find('#btn-download-url').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('请输入升级包链接', 'error');

    await wrapper.find('#upgrade-url-input').setValue('ftp://mirror.example.com/hci.pkg');
    await wrapper.find('#btn-download-url').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('链接必须以http://或https://开头', 'error');

    await wrapper.find('#upgrade-url-input').setValue('http://mirror.example.com/hci.tar');
    await wrapper.find('#btn-download-url').trigger('click');
    await flushPromises();
    expect(wrapper.find('.upgrade-overlay-title').text()).toBe('格式错误');
    expect(wrapper.find('.upgrade-overlay-message').text()).toBe('链接必须是 .pkg 格式的升级包');
    expect(startDownloadMock).not.toHaveBeenCalled();
    await wrapper.find('.upgrade-alert-confirm').trigger('click');
    await flushPromises();
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(false);
    wrapper.unmount();
  });

  it('链接下载：下载中进度更新到下载完成', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    progressMock
      .mockResolvedValueOnce({ status: 'downloading', downloaded_mb: 7, progress: 30 })
      .mockResolvedValueOnce({
        status: 'downloading',
        downloaded_mb: 5,
        total_mb: 10,
        progress: 50,
      })
      .mockResolvedValueOnce({
        status: 'completed',
        downloaded_mb: 5,
        total_mb: 10,
        progress: 100,
        file_path: PKG_PATH,
      });
    const wrapper = mountModal();
    await flushPromises();
    await wrapper.find('#tab-url').trigger('click');
    await wrapper
      .find('#upgrade-url-input')
      .setValue('https://mirror.example.com/pkgs/hci-8.0.3.pkg');
    await wrapper.find('#btn-download-url').trigger('click');
    await flushPromises();

    expect(startDownloadMock).toHaveBeenCalledWith(
      'https://mirror.example.com/pkgs/hci-8.0.3.pkg',
    );
    expect(isVisible(wrapper, '#upgrade-progress-bar-container')).toBe(true);
    expect(textOf(wrapper, '#upgrade-progress-label')).toBe('正在下载...');
    expect(buttonText(wrapper, '#btn-download-url')).toBe('下载中...');
    expect(buttonDisabled(wrapper, '#btn-download-url')).toBe(true);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('准备中...');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(true);

    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(progressMock).toHaveBeenCalledWith('task-1');
    expect(textOf(wrapper, '#upgrade-progress-label')).toBe('下载中 7 MB');
    expect(textOf(wrapper, '#upgrade-progress-percent')).toBe('30%');
    expect((wrapper.find('#upgrade-progress-bar').element as HTMLElement).style.width).toBe('30%');

    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-progress-label')).toBe('下载中 5/10 MB');
    expect(textOf(wrapper, '#upgrade-progress-percent')).toBe('50%');

    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-progress-label')).toBe('下载完成');
    expect(textOf(wrapper, '#upgrade-progress-percent')).toBe('100%');
    expect((wrapper.find('#upgrade-progress-bar').element as HTMLElement).style.width).toBe(
      '100%',
    );
    expect(buttonText(wrapper, '#btn-download-url')).toBe('已完成');
    expect(buttonDisabled(wrapper, '#btn-download-url')).toBe(false);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    expect(blockedStartCalls()).toBe(3);
    expect(showToast).toHaveBeenCalledWith('升级包下载完成', 'success');

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(blockedStartCalls()).toBe(3);
    wrapper.unmount();

    function blockedStartCalls(): number {
      return progressMock.mock.calls.length;
    }
  });

  it('链接下载：下载失败提示并停止轮询', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    progressMock
      .mockResolvedValueOnce({
        status: 'downloading',
        downloaded_mb: 3,
        total_mb: 10,
        progress: 20,
      })
      .mockResolvedValueOnce({
        status: 'failed',
        error: '网络中断',
        downloaded_mb: 3,
        total_mb: 10,
        progress: 20,
      });
    const wrapper = mountModal();
    await flushPromises();
    await wrapper.find('#tab-url').trigger('click');
    await wrapper.find('#upgrade-url-input').setValue('http://mirror.example.com/hci.pkg');
    await wrapper.find('#btn-download-url').trigger('click');
    await flushPromises();
    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-progress-label')).toBe('下载中 3/10 MB');

    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-progress-label')).toBe('下载失败: 网络中断');
    expect(showToast).toHaveBeenCalledWith('下载失败: 网络中断', 'error');
    expect(wrapper.find('#upgrade-progress-bar').classes()).toContain('upgrade-progress-bar--error');
    expect(buttonText(wrapper, '#btn-download-url')).toBe('重试');
    expect(buttonDisabled(wrapper, '#btn-download-url')).toBe(false);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(progressMock).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('链接下载：启动失败与查询进度异常', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const wrapper = mountModal();
    await flushPromises();
    await wrapper.find('#tab-url').trigger('click');
    await wrapper.find('#upgrade-url-input').setValue('http://mirror.example.com/hci.pkg');

    startDownloadMock.mockRejectedValueOnce(new Error('任务已满'));
    await wrapper.find('#btn-download-url').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('启动下载失败: 任务已满', 'error');
    expect(buttonText(wrapper, '#btn-download-url')).toBe('下载');
    expect(buttonDisabled(wrapper, '#btn-download-url')).toBe(false);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    expect(isVisible(wrapper, '#upgrade-progress-bar-container')).toBe(false);

    startDownloadMock.mockResolvedValueOnce({ task_id: 'task-2' });
    progressMock.mockRejectedValueOnce(new Error('接口超时'));
    await wrapper.find('#btn-download-url').trigger('click');
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-progress-label')).toBe('正在下载...');
    await vi.advanceTimersByTimeAsync(1000);
    await flushPromises();
    expect(textOf(wrapper, '#upgrade-progress-label')).toBe('查询进度失败: 接口超时');
    expect(buttonText(wrapper, '#btn-download-url')).toBe('重试');
    expect(buttonDisabled(wrapper, '#btn-download-url')).toBe(false);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    expect(progressMock).toHaveBeenCalledWith('task-2');

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(progressMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });
});

describe('UpgradeModal 确认升级', () => {
  it('未选择升级包时拦截并提示', async () => {
    const wrapper = mountModal();
    await flushPromises();
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    expect(hasGitlabMock).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('请先选择、上传或下载升级包', 'error');
    expect(startUpgradeMock).not.toHaveBeenCalled();
    expect(MockPrecheckStream.instances).toHaveLength(0);
    wrapper.unmount();
  });

  it('未输入密码时提示并聚焦密码框', async () => {
    authInfoMock.mockResolvedValue({ code: 0, username: 'admin', password: '', platformUrl: '' });
    const wrapper = await setupReadyToUpgrade();
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('请输入登录密码', 'warn');
    expect(startUpgradeMock).not.toHaveBeenCalled();
    expect(MockPrecheckStream.instances).toHaveLength(0);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    wrapper.unmount();
  });

  it('无 GitLab Token 时确认后跳转设置，取消后继续升级', async () => {
    const wrapper = await setupReadyToUpgrade();
    hasGitlabMock.mockResolvedValue(false);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(confirmSpy.mock.calls[0][0]).toContain('尚未配置 GitLab Token');
    expect(wrapper.emitted('close')).toHaveLength(1);
    expect(goMock).toHaveBeenCalledWith('settings', { tab: 'gitlab' });
    expect(MockPrecheckStream.instances).toHaveLength(0);
    expect(startUpgradeMock).not.toHaveBeenCalled();

    confirmSpy.mockReturnValue(false);
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(MockPrecheckStream.instances).toHaveLength(1);
    MockPrecheckStream.instances[0].emit(
      'done',
      JSON.stringify({ hasVms: false, fixed: false, vms: [] }),
    );
    await flushPromises();
    expect(startUpgradeMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('确认升级：POST 预检通过后调用 startUpgrade 并轮询日志', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const startedRes = { code: 0, msg: '升级已启动', record_id: 'rec-1' };
    startUpgradeMock.mockResolvedValue(startedRes);
    const wrapper = await setupReadyToUpgrade();

    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();

    expect(MockPrecheckStream.instances).toHaveLength(1);
    expect(MockPrecheckStream.instances[0].clusterIp).toBe(CLUSTER_IP);
    expect(MockPrecheckStream.instances[0].username).toBe('admin');
    expect(MockPrecheckStream.instances[0].password).toBe('Hci@123');
    expect(postCheckVmsMock).toHaveBeenCalledWith(
      CLUSTER_IP,
      'admin',
      'Hci@123',
      expect.any(AbortSignal),
    );
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(true);
    expect(logTexts(wrapper)).toContain('开始升级...');
    expect(logTexts(wrapper)).toContain('预检测虚拟机状态...');

    MockPrecheckStream.instances[0].emit('message', '正在检查虚拟机...');
    await flushPromises();
    expect(logTexts(wrapper)).toContain('正在检查虚拟机...');

    MockPrecheckStream.instances[0].emit(
      'done',
      JSON.stringify({ hasVms: false, fixed: false, vms: [] }),
    );
    await flushPromises();

    expect(MockPrecheckStream.instances[0].closed).toBe(true);
    expect(startUpgradeMock).toHaveBeenCalledWith({
      clusterIp: CLUSTER_IP,
      upgrade_file: PKG_PATH,
      timeout_minutes: 180,
      username: 'admin',
      password: 'Hci@123',
      platform_url: 'https://platform.example.com',
    });
    expect(wrapper.emitted('started')).toHaveLength(1);
    expect(showToast).toHaveBeenCalledWith(
      '升级已启动 (记录ID: rec-1)，可点击最小化隐藏窗口',
      'success',
    );
    expect(logTexts(wrapper)).toContain('升级已启动 (记录ID: rec-1)');
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(true);
    expect(statusMock).not.toHaveBeenCalled();

    statusMock
      .mockResolvedValueOnce({
        code: 0,
        data: {
          id: 'rec-1',
          status: 'running',
          log_content: 'line-one\n[错误] boom',
        },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: {
          id: 'rec-1',
          status: 'completed',
          log_content: 'line-one\n[错误] boom\n升级完成',
        },
      });

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(statusMock).toHaveBeenCalledWith('rec-1');
    expect(statusMock).toHaveBeenCalledTimes(1);
    expect(logTexts(wrapper)).toContain('line-one');
    expect(logTexts(wrapper)).toContain('[错误] boom');
    expect(
      wrapper
        .findAll('.upgrade-log-text')
        .find((item) => item.text().includes('[错误] boom'))
        ?.classes(),
    ).toContain('upgrade-log-text--error');
    expect(textOf(wrapper, '#upgrade-status-indicator')).toBe('● 运行中');
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(statusMock).toHaveBeenCalledTimes(2);
    expect(logTexts(wrapper)).toContain('升级完成');
    expect(logTexts(wrapper)).toContain('升级已完成');
    expect(textOf(wrapper, '#upgrade-status-indicator')).toBe('✓ 完成');
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('已完成');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(true);

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(statusMock).toHaveBeenCalledTimes(2);
    wrapper.unmount();
  });

  it('确认升级：存在未修复挂起虚拟机时阻止启动', async () => {
    const wrapper = await setupReadyToUpgrade();
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    MockPrecheckStream.instances[0].emit(
      'done',
      JSON.stringify({ hasVms: true, fixed: false, vms: [{ name: 'vm-1' }, { name: 'vm-2' }] }),
    );
    await flushPromises();

    expect(startUpgradeMock).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(
      '存在未修复的挂起虚拟机，无法升级: vm-1, vm-2',
      'error',
    );
    expect(logTexts(wrapper)).toContain('存在未修复的挂起虚拟机，无法升级: vm-1, vm-2');
    expect(
      wrapper
        .findAll('.upgrade-log-text')
        .find((item) => item.text().includes('无法升级: vm-1, vm-2'))
        ?.classes(),
    ).toContain('upgrade-log-text--error');
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(false);
    expect(wrapper.emitted('started')).toBeFalsy();
    wrapper.unmount();
  });

  it('确认升级：挂起虚拟机已自动修复时继续升级', async () => {
    const startedRes = { code: 0, msg: '升级已启动', data: { id: 'rec-2' } };
    startUpgradeMock.mockResolvedValue(startedRes);
    const wrapper = await setupReadyToUpgrade();
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    MockPrecheckStream.instances[0].emit(
      'done',
      JSON.stringify({ hasVms: true, fixed: true, vms: [{ name: 'vm-1' }] }),
    );
    await flushPromises();

    expect(startUpgradeMock).toHaveBeenCalledTimes(1);
    expect(logTexts(wrapper)).toContain('挂起VM已自动修复，继续升级...');
    expect(showToast).toHaveBeenCalledWith(
      '升级已启动 (记录ID: rec-2)，可点击最小化隐藏窗口',
      'success',
    );
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(true);
    wrapper.unmount();
  });

  it('确认升级：SSE 连接中断后告警并继续升级', async () => {
    const wrapper = await setupReadyToUpgrade();
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    MockPrecheckStream.instances[0].fail();
    await flushPromises();

    expect(MockPrecheckStream.instances[0].closed).toBe(true);
    expect(logTexts(wrapper)).toContain('预检测连接中断: SSE错误');
    expect(logTexts(wrapper)).toContain('预检测失败: SSE连接失败，继续升级...');
    expect(
      wrapper
        .findAll('.upgrade-log-text')
        .find((item) => item.text().includes('预检测连接中断: SSE错误'))
        ?.classes(),
    ).toContain('upgrade-log-text--error');
    expect(
      wrapper
        .findAll('.upgrade-log-text')
        .find((item) => item.text().includes('预检测失败: SSE连接失败'))
        ?.classes(),
    ).toContain('upgrade-log-text--warn');
    expect(startUpgradeMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it('确认升级：SSE 预检超过 5 分钟超时后继续升级', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const startedRes = { code: 0, msg: '升级已启动', data: { id: 'rec-9' } };
    startUpgradeMock.mockResolvedValue(startedRes);
    statusMock.mockResolvedValue({
      code: 0,
      data: { id: 'rec-9', status: 'running', log_content: '' },
    });
    packagesMock.mockResolvedValue([
      { filename: 'hci-8.0.3.pkg', path: PKG_PATH, sizeGB: 12.5, mtime: 0 },
    ]);
    const wrapper = mountModal();
    await settle();
    await wrapper.find('#tab-existing').trigger('click');
    await settle();
    await wrapper.find('.upgrade-pkg-select').trigger('click');
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await settle();

    expect(MockPrecheckStream.instances).toHaveLength(1);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');
    expect(startUpgradeMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    await settle();

    expect(MockPrecheckStream.instances[0].closed).toBe(true);
    expect(logTexts(wrapper)).toContain('预检测超时（5 分钟），终止 SSE 连接');
    expect(logTexts(wrapper)).toContain('预检测失败: 预检测超时，继续升级...');
    expect(startUpgradeMock).toHaveBeenCalledTimes(1);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(true);
    wrapper.unmount();
  });

  it('卸载时中止预检并清理超时定时器，不再启动升级', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    packagesMock.mockResolvedValue([
      { filename: 'hci-8.0.3.pkg', path: PKG_PATH, sizeGB: 12.5, mtime: 0 },
    ]);
    const wrapper = mountModal();
    await settle();
    await wrapper.find('#tab-existing').trigger('click');
    await settle();
    await wrapper.find('.upgrade-pkg-select').trigger('click');
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await settle();
    expect(MockPrecheckStream.instances).toHaveLength(1);
    wrapper.unmount();
    expect(MockPrecheckStream.instances[0].closed).toBe(true);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1000);
    await settle();
    vi.useRealTimers();
    expect(startUpgradeMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('started')).toBeFalsy();
  });

  it('startUpgrade 返回前卸载：不启动日志轮询也不 emit started', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let resolveStart: (value: { code: number; msg: string; record_id: string }) => void = () => {};
    startUpgradeMock.mockImplementation(
      () => new Promise<{ code: number; msg: string; record_id: string }>((resolve) => { resolveStart = resolve; }),
    );
    const wrapper = await setupReadyToUpgrade();
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    MockPrecheckStream.instances[0].emit(
      'done',
      JSON.stringify({ hasVms: false, fixed: false, vms: [] }),
    );
    await flushPromises();
    expect(startUpgradeMock).toHaveBeenCalledTimes(1);
    wrapper.unmount();
    resolveStart({ code: 0, msg: '升级已启动', record_id: 'rec-late' });
    await flushPromises();
    await vi.advanceTimersByTimeAsync(6000);
    await flushPromises();
    vi.useRealTimers();
    expect(wrapper.emitted('started')).toBeFalsy();
    expect(statusMock).not.toHaveBeenCalled();
  });

  it('确认升级：预检进行中取消关闭后不再发起升级', async () => {
    const wrapper = await setupReadyToUpgrade();
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    expect(MockPrecheckStream.instances).toHaveLength(1);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');

    await wrapper.find('#btn-cancel-upgrade').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('close')).toHaveLength(1);

    MockPrecheckStream.instances[0].emit(
      'done',
      JSON.stringify({ hasVms: false, fixed: false, vms: [] }),
    );
    await flushPromises();

    expect(startUpgradeMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('started')).toBeFalsy();
    expect(showToast).not.toHaveBeenCalledWith(
      '升级已启动 (记录ID: rec-1)，可点击最小化隐藏窗口',
      'success',
    );
    expect(logTexts(wrapper)).not.toContain('升级已启动 (记录ID: rec-1)');
    wrapper.unmount();
  });

  it('确认升级：预检进行中切换环境后旧预检结果不再发起升级', async () => {
    const wrapper = await setupReadyToUpgrade();
    await wrapper.find('#btn-confirm-upgrade').trigger('click');
    await flushPromises();
    expect(MockPrecheckStream.instances).toHaveLength(1);

    await wrapper.setProps({ clusterIp: '192.168.1.200' });
    await flushPromises();
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('确认升级');

    MockPrecheckStream.instances[0].emit(
      'done',
      JSON.stringify({ hasVms: false, fixed: false, vms: [] }),
    );
    await flushPromises();

    expect(startUpgradeMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('started')).toBeFalsy();
    expect(logTexts(wrapper)).not.toContain('开始升级...');
    wrapper.unmount();
  });
});

describe('UpgradeModal 恢复视图、轮询与中断', () => {
  it('打开时发现运行中记录则进入恢复视图并轮询', async () => {
    recordsMock.mockResolvedValue([runningRecord()]);
    statusMock.mockResolvedValue({
      code: 0,
      data: { ...runningRecord(), log_content: 'line-one\nline-two' },
    });
    const wrapper = mountModal();
    await flushPromises();

    expect(isVisible(wrapper, '#upgrade-log-section')).toBe(true);
    expect(logTexts(wrapper)).toEqual(['line-one', 'line-two']);
    expect(textOf(wrapper, '#upgrade-status-indicator')).toBe('● 运行中');
    expect(wrapper.find('#upgrade-status-indicator').classes()).toContain(
      'upgrade-log-status--warn',
    );
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(true);
    expect(wrapper.findComponent(EnvDialog).props('open')).toBe(true);

    // 清空日志按钮
    await buttonByText(wrapper, '清空').trigger('click');
    expect(logTexts(wrapper)).toEqual([]);
    wrapper.unmount();
  });

  it('收到中断记录时弹出中断对话框并支持 retry', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    recordsMock.mockResolvedValue([runningRecord()]);
    statusMock
      .mockResolvedValueOnce({ code: 0, data: runningRecord() })
      .mockResolvedValueOnce({ code: 0, data: interruptedRecord() })
      .mockResolvedValue({
        code: 0,
        data: {
          id: 'rec-1',
          status: 'running',
          log_content: 'line-one\n[警告] warn-line\nretry-line',
        },
      });
    respondMock.mockResolvedValue({ code: 0 });
    const wrapper = mountModal();
    await flushPromises();
    expect(logTexts(wrapper)).toEqual(['line-one']);

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();

    expect(wrapper.find('.upgrade-overlay').exists()).toBe(true);
    expect(wrapper.text()).toContain('升级中断');
    expect(textOf(wrapper, '.upgrade-interrupt-step')).toBe('第 3 步失败');
    expect(textOf(wrapper, '.upgrade-interrupt-reason')).toBe('步骤执行失败');
    expect(findButton(wrapper, '🔄 重试此步骤')).toBeDefined();
    expect(findButton(wrapper, '⏭️ 跳过继续')).toBeDefined();
    expect(findButton(wrapper, '✕ 放弃升级')).toBeDefined();
    expect(textOf(wrapper, '#upgrade-status-indicator')).toBe('⚠ 中断');
    expect(wrapper.find('#upgrade-status-indicator').classes()).toContain(
      'upgrade-log-status--o',
    );
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('继续升级');
    expect(buttonDisabled(wrapper, '#btn-confirm-upgrade')).toBe(false);
    expect(logTexts(wrapper)).toContain('[警告] warn-line');
    expect(
      wrapper
        .findAll('.upgrade-log-text')
        .find((item) => item.text().includes('[警告] warn-line'))
        ?.classes(),
    ).toContain('upgrade-log-text--warn');

    await buttonByText(wrapper, '🔄 重试此步骤').trigger('click');
    await flushPromises();
    expect(respondMock).toHaveBeenCalledWith('rec-1', 'retry');
    expect(showToast).toHaveBeenCalledWith('正在重试...', 'info');
    expect(logTexts(wrapper)).toContain('[用户] 重新执行步骤');
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(false);

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(logTexts(wrapper)).toContain('retry-line');
    expect(textOf(wrapper, '#upgrade-status-indicator')).toBe('● 运行中');
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');
    wrapper.unmount();
  });

  it('中断响应失败时重新显示对话框并可再次选择', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    recordsMock.mockResolvedValue([runningRecord()]);
    statusMock
      .mockResolvedValueOnce({ code: 0, data: runningRecord() })
      .mockResolvedValue({ code: 0, data: interruptedRecord({ interrupt_options: 'not-json' }) });
    respondMock
      .mockRejectedValueOnce(new Error('超时'))
      .mockResolvedValueOnce({ code: 1, msg: '记录不存在' })
      .mockResolvedValueOnce({ code: 0 });
    const wrapper = mountModal();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(true);
    // options 解析失败回退默认 ['retry']，重试按钮存在
    expect(findButton(wrapper, '重试此步骤')).toBeDefined();

    await buttonByText(wrapper, '重试此步骤').trigger('click');
    await flushPromises();
    expect(respondMock).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('中断响应提交失败: 网络错误，请重新选择', 'error');
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(true);
    expect(wrapper.text()).toContain('第 3 步失败');

    await buttonByText(wrapper, '重试此步骤').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('中断响应提交失败: 记录不存在，请重新选择', 'error');
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(true);

    await buttonByText(wrapper, '重试此步骤').trigger('click');
    await flushPromises();
    expect(respondMock).toHaveBeenCalledTimes(3);
    expect(respondMock).toHaveBeenLastCalledWith('rec-1', 'retry');
    expect(showToast).toHaveBeenCalledWith('正在重试...', 'info');
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(false);
    wrapper.unmount();
  });

  it('中断对话框：关闭提示、skip 响应、无 retry 选项时隐藏重试按钮', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    recordsMock.mockResolvedValue([runningRecord()]);
    statusMock
      .mockResolvedValueOnce({ code: 0, data: runningRecord() })
      .mockResolvedValue({ code: 0, data: interruptedRecord({ interrupt_options: ['skip'] }) });
    respondMock.mockResolvedValue({ code: 0 });
    const wrapper = mountModal();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(findButton(wrapper, '重试此步骤')).toBeUndefined();
    expect(findButton(wrapper, '跳过继续')).toBeDefined();

    await wrapper.find('.upgrade-overlay-close').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('请选择一个操作', 'warn');
    expect(respondMock).not.toHaveBeenCalled();
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(true);

    await buttonByText(wrapper, '跳过继续').trigger('click');
    await flushPromises();
    expect(respondMock).toHaveBeenCalledWith('rec-1', 'skip');
    expect(showToast).toHaveBeenCalledWith('正在跳过...', 'info');
    expect(logTexts(wrapper)).toContain('[用户] 跳过当前步骤');
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(false);
    wrapper.unmount();
  });

  it('中断对话框：放弃升级后停止轮询', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    recordsMock.mockResolvedValue([runningRecord()]);
    statusMock
      .mockResolvedValueOnce({ code: 0, data: runningRecord() })
      .mockResolvedValue({ code: 0, data: interruptedRecord({ interrupt_options: ['retry'] }) });
    respondMock.mockResolvedValue({ code: 0 });
    const wrapper = mountModal();
    await flushPromises();
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(true);

    await buttonByText(wrapper, '放弃升级').trigger('click');
    await flushPromises();
    expect(respondMock).toHaveBeenCalledWith('rec-1', 'cancel');
    expect(showToast).toHaveBeenCalledWith('已放弃升级', 'error');
    expect(logTexts(wrapper)).toContain('[用户] 取消升级');
    expect(wrapper.find('.upgrade-overlay').exists()).toBe(false);

    const callsAfterCancel = statusMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(9000);
    await flushPromises();
    expect(statusMock.mock.calls.length).toBe(callsAfterCancel);
    wrapper.unmount();
  });

  it('最小化后轮询继续在后台运行，restore 恢复显示且不重复日志', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    recordsMock.mockResolvedValue([runningRecord()]);
    statusMock.mockResolvedValue({
      code: 0,
      data: { id: 'rec-1', status: 'running', log_content: 'line-one\nline-two' },
    });
    const wrapper = mountModal();
    await flushPromises();

    expect(isVisible(wrapper, '#upgrade-log-section')).toBe(true);
    expect(logTexts(wrapper)).toEqual(['line-one', 'line-two']);
    expect(envInfoMock).toHaveBeenCalledTimes(1);
    expect(statusMock).toHaveBeenCalledTimes(1);

    await buttonByText(wrapper, '最小化').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('窗口已最小化，升级继续在后台运行', 'info');
    expect(wrapper.findComponent(EnvDialog).props('open')).toBe(false);

    // 最小化后轮询继续
    statusMock.mockResolvedValue({
      code: 0,
      data: { id: 'rec-1', status: 'running', log_content: 'line-one\nline-two\nline-three' },
    });
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(statusMock).toHaveBeenCalledTimes(2);
    expect(logTexts(wrapper)).toEqual(['line-one', 'line-two', 'line-three']);

    // restore 恢复显示并重新加载运行状态
    (wrapper.vm as unknown as { restore: () => void }).restore();
    await flushPromises();
    expect(wrapper.findComponent(EnvDialog).props('open')).toBe(true);
    expect(envInfoMock).toHaveBeenCalledTimes(2);
    expect(statusMock).toHaveBeenCalledTimes(3);
    expect(logTexts(wrapper)).toEqual(['line-one', 'line-two', 'line-three']);
    expect(logTexts(wrapper).filter((item) => item === 'line-one')).toHaveLength(1);

    // 恢复后轮询从已有日志位置继续，不重复追加
    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(statusMock).toHaveBeenCalledTimes(4);
    expect(logTexts(wrapper)).toEqual(['line-one', 'line-two', 'line-three']);
    expect(buttonText(wrapper, '#btn-confirm-upgrade')).toBe('升级中');
    wrapper.unmount();
  });

  it('取消按钮只通知关闭不停止轮询，卸载时清理轮询与 SSE', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    recordsMock.mockResolvedValue([runningRecord()]);
    statusMock.mockResolvedValue({
      code: 0,
      data: { id: 'rec-1', status: 'running', log_content: 'line-one' },
    });
    const wrapper = mountModal();
    await flushPromises();
    const before = statusMock.mock.calls.length;
    await wrapper.find('#btn-cancel-upgrade').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('close')).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(3000);
    await flushPromises();
    expect(statusMock.mock.calls.length).toBe(before + 1);

    wrapper.unmount();
    const afterUnmount = statusMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(9000);
    await flushPromises();
    expect(statusMock.mock.calls.length).toBe(afterUnmount);
  });
});
