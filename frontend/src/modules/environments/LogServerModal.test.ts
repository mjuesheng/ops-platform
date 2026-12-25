import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import LogServerModal from './LogServerModal.vue';
import { envOpsTasks } from './envOps';
import { executeBatchOps, updateLogServerIp } from '../../api/environments';
import type { BatchOpResponse } from '../../api/environments';

vi.mock('../../api/environments', () => ({
  executeBatchOps: vi.fn(),
  updateLogServerIp: vi.fn(),
}));

const executeBatchOpsMock = vi.mocked(executeBatchOps);
const updateLogServerIpMock = vi.mocked(updateLogServerIp);

const CLUSTER_IP = '10.0.0.1';
const CHECK_CMD = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "ls -l /sf/cfg/vs/vst_log_upload_* 2>/dev/null"'`;
const CLEANUP_CMD = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "rm -f /sf/cfg/vs/vst_log_upload_*"'`;
const VERIFY_CMD = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "service_ctrl list | grep vst_log_upload"'`;

function deployCmd(ip: string): string {
  return `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "touch /sf/cfg/vs/vst_log_upload_${ip};/sf/vs/bin/vst_log_upload.sh install;/sf/vs/bin/service_ctrl enable vst_log_upload;touch /tmp/vs/99_vs_srv_started.flag"'`;
}

function ok(output = ''): BatchOpResponse {
  return { success: true, results: [{ status: 'success', output }] };
}

function probeOutput(...ips: string[]): BatchOpResponse {
  const lines = ips.map(
    (ip) => `-rw-r--r-- 1 root root 0 Jan  1 00:00 /sf/cfg/vs/vst_log_upload_${ip}`,
  );
  return ok(lines.join('\n'));
}

const VERIFY_OUTPUT = 'vst_log_upload.service enabled\nvst_log_upload.service running';

interface ModalProps {
  open: boolean;
  clusterIp: string;
  logServerIp?: string;
}

function mountModal(overrides: Partial<ModalProps> = {}) {
  const props: ModalProps = { open: true, clusterIp: CLUSTER_IP, ...overrides };
  return mount(LogServerModal, { props });
}

function resultText(wrapper: ReturnType<typeof mountModal>): string {
  return (wrapper.find('#log-server-result').element as HTMLElement).textContent || '';
}

function resultVisible(wrapper: ReturnType<typeof mountModal>): boolean {
  return (wrapper.find('#log-server-result').element as HTMLElement).style.display !== 'none';
}

let showToast: ReturnType<typeof vi.fn>;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  showToast = vi.fn();
  (window as unknown as { showToast?: (message: string, type?: string) => void }).showToast =
    showToast;
  executeBatchOpsMock.mockReset();
  updateLogServerIpMock.mockReset();
  updateLogServerIpMock.mockResolvedValue({ success: true });
  envOpsTasks.value = [];
  localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  envOpsTasks.value = [];
  localStorage.clear();
  delete (window as unknown as { showToast?: unknown }).showToast;
});

describe('LogServerModal', () => {
  it('探测到已配置 IP（DB 为空）时回写数据库并展示已部署状态', async () => {
    executeBatchOpsMock.mockResolvedValue(probeOutput('10.1.2.3'));
    const wrapper = mountModal();
    await flushPromises();

    expect(executeBatchOpsMock).toHaveBeenCalledWith(CLUSTER_IP, CHECK_CMD);
    expect(updateLogServerIpMock).toHaveBeenCalledWith(CLUSTER_IP, '10.1.2.3');
    expect(wrapper.find('.env-dialog-title').text()).toBe('修改日志服务器');
    expect(wrapper.find('.log-server-warning').exists()).toBe(false);
    const okBox = wrapper.find('.log-server-ok');
    expect(okBox.exists()).toBe(true);
    expect(okBox.text()).toContain('已部署');
    expect(okBox.text()).toContain('当前日志服务器: 10.1.2.3');
    expect((wrapper.find('#log-server-ip').element as HTMLInputElement).value).toBe('10.1.2.3');
    expect(wrapper.find('#log-server-cleanup-btn').exists()).toBe(false);
    expect(wrapper.find('#log-server-deploy-btn').exists()).toBe(true);
    expect(wrapper.emitted('close')).toBeFalsy();

    wrapper.unmount();
  });

  it('探测成功但无配置时展示部署表单', async () => {
    executeBatchOpsMock.mockResolvedValue(ok(''));
    const wrapper = mountModal();
    await flushPromises();

    expect(wrapper.find('.env-dialog-title').text()).toBe('部署日志服务器');
    expect(wrapper.find('.log-server-ok').exists()).toBe(false);
    expect(wrapper.find('.log-server-warning').exists()).toBe(false);
    expect((wrapper.find('#log-server-ip').element as HTMLInputElement).value).toBe('');
    expect(wrapper.find('#log-server-deploy-btn').exists()).toBe(true);
    expect(wrapper.find('#log-server-cleanup-btn').exists()).toBe(false);
    expect(updateLogServerIpMock).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('探测失败且 DB 无 IP 时 toast 并关闭弹窗、隐藏表单', async () => {
    executeBatchOpsMock.mockRejectedValue(new Error('请求超时'));
    const wrapper = mountModal();
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith(
      '日志服务器探测失败，无法判断是否已部署，请稍后重试',
      'error',
    );
    expect(wrapper.emitted('close')).toBeTruthy();
    expect(wrapper.find('#log-server-ip').exists()).toBe(false);
    expect(wrapper.find('#log-server-deploy-btn').exists()).toBe(false);
    expect(wrapper.find('.log-server-probing').exists()).toBe(false);
    expect(updateLogServerIpMock).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('探测失败但 DB 有 IP 时仍展示已配置状态', async () => {
    executeBatchOpsMock.mockRejectedValue(new Error('请求超时'));
    const wrapper = mountModal({ logServerIp: '10.9.9.9' });
    await flushPromises();

    expect(showToast).not.toHaveBeenCalled();
    expect(wrapper.emitted('close')).toBeFalsy();
    expect(wrapper.find('.env-dialog-title').text()).toBe('修改日志服务器');
    expect(wrapper.find('.log-server-ok').text()).toContain('当前日志服务器: 10.9.9.9');
    expect((wrapper.find('#log-server-ip').element as HTMLInputElement).value).toBe('10.9.9.9');
    expect(updateLogServerIpMock).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('多个 IP 残留时展示警告与清理按钮，输入框默认最后一个 IP', async () => {
    executeBatchOpsMock.mockResolvedValue(probeOutput('10.1.1.1', '10.1.1.2'));
    const wrapper = mountModal();
    await flushPromises();

    expect(wrapper.find('.env-dialog-title').text()).toBe('修改日志服务器');
    const warning = wrapper.find('.log-server-warning');
    expect(warning.exists()).toBe(true);
    expect(warning.text()).toContain('存在 2 个日志服务器配置（残留）');
    expect(warning.text()).toContain('当前配置: 10.1.1.1, 10.1.1.2');
    expect(warning.text()).toContain('部署新配置前将自动清理残留文件');
    expect(wrapper.find('.log-server-ok').exists()).toBe(false);
    expect((wrapper.find('#log-server-ip').element as HTMLInputElement).value).toBe('10.1.1.2');
    expect(wrapper.find('#log-server-cleanup-btn').exists()).toBe(true);
    expect(updateLogServerIpMock).toHaveBeenCalledWith(CLUSTER_IP, '10.1.1.2');

    wrapper.unmount();
  });

  it('IP 校验失败时 toast 且不创建任务、不执行部署命令', async () => {
    executeBatchOpsMock.mockResolvedValue(ok(''));
    const wrapper = mountModal();
    await flushPromises();

    const input = wrapper.find('#log-server-ip');
    await input.setValue('not-an-ip');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith('请输入有效的 IP 地址', 'error');
    expect(envOpsTasks.value).toHaveLength(0);
    expect(executeBatchOpsMock).toHaveBeenCalledTimes(1);
    expect(updateLogServerIpMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('saved')).toBeFalsy();

    // 空值同样拒绝
    showToast.mockClear();
    await input.setValue('   ');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();
    expect(showToast).toHaveBeenCalledWith('请输入有效的 IP 地址', 'error');
    expect(envOpsTasks.value).toHaveLength(0);

    wrapper.unmount();
  });

  it('部署成功：执行清理/部署/验证命令序列，展示结果并回写数据库', async () => {
    executeBatchOpsMock
      .mockResolvedValueOnce(ok(''))
      .mockResolvedValueOnce(ok('deploy ok'))
      .mockResolvedValueOnce(ok(VERIFY_OUTPUT));
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#log-server-ip').setValue('10.2.3.4');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();

    expect(executeBatchOpsMock).toHaveBeenCalledTimes(3);
    expect(executeBatchOpsMock.mock.calls[0]).toEqual([CLUSTER_IP, CHECK_CMD]);
    expect(executeBatchOpsMock.mock.calls[1]).toEqual([CLUSTER_IP, deployCmd('10.2.3.4')]);
    expect(executeBatchOpsMock.mock.calls[2]).toEqual([CLUSTER_IP, VERIFY_CMD]);

    expect(resultVisible(wrapper)).toBe(true);
    const text = resultText(wrapper);
    expect(text).toContain('正在部署日志服务器...');
    expect(text).toContain('[1/2] 执行部署命令...');
    expect(text).toContain('部署命令执行成功');
    expect(text).toContain('[2/2] 验证部署结果...');
    expect(text).toContain(`验证成功：2 个节点已启用 vst_log_upload 服务\n\n${VERIFY_OUTPUT}`);
    expect(wrapper.find('#log-server-result').classes()).toContain('log-server-result--ok');

    expect(envOpsTasks.value).toHaveLength(1);
    expect(envOpsTasks.value[0].kind).toBe('log_server');
    expect(envOpsTasks.value[0].status).toBe('success');
    expect(envOpsTasks.value[0].message).toBe('2 个节点已启用 vst_log_upload');
    expect(showToast).toHaveBeenCalledWith(
      '部署日志服务器完成：2 个节点已启用 vst_log_upload',
      'success',
    );
    expect(showToast).toHaveBeenCalledWith('日志服务器部署成功', 'success');
    expect(updateLogServerIpMock).toHaveBeenCalledWith(CLUSTER_IP, '10.2.3.4');
    expect(wrapper.emitted('saved')).toBeTruthy();

    wrapper.unmount();
  });

  it('存在残留时部署先清理残留（1/3 → 2/3 → 3/3）', async () => {
    executeBatchOpsMock
      .mockResolvedValueOnce(probeOutput('10.1.1.1', '10.1.1.2'))
      .mockResolvedValueOnce(ok('cleaned'))
      .mockResolvedValueOnce(ok('deploy ok'))
      .mockResolvedValueOnce(ok(VERIFY_OUTPUT));
    const wrapper = mountModal();
    await flushPromises();
    updateLogServerIpMock.mockClear();

    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();

    expect(executeBatchOpsMock).toHaveBeenCalledTimes(4);
    expect(executeBatchOpsMock.mock.calls[1]).toEqual([CLUSTER_IP, CLEANUP_CMD]);
    expect(executeBatchOpsMock.mock.calls[2]).toEqual([CLUSTER_IP, deployCmd('10.1.1.2')]);
    expect(executeBatchOpsMock.mock.calls[3]).toEqual([CLUSTER_IP, VERIFY_CMD]);

    const text = resultText(wrapper);
    expect(text).toContain('[1/3] 清理残留配置...');
    expect(text).toContain('残留配置已清理 (10.1.1.1, 10.1.1.2)');
    expect(text).toContain('[2/3] 执行部署命令...');
    expect(text).toContain('[3/3] 验证部署结果...');
    expect(text).toContain('验证成功：2 个节点已启用 vst_log_upload 服务');
    expect(envOpsTasks.value[0].status).toBe('success');
    expect(updateLogServerIpMock).toHaveBeenCalledWith(CLUSTER_IP, '10.1.1.2');
    expect(wrapper.emitted('saved')).toBeTruthy();

    wrapper.unmount();
  });

  it('部署步骤失败时展示错误、标记任务失败且不回写数据库', async () => {
    executeBatchOpsMock
      .mockResolvedValueOnce(ok(''))
      .mockResolvedValueOnce({ success: true, results: [{ status: 'failed', error: '脚本不存在' }] });
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#log-server-ip').setValue('10.2.3.4');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();

    expect(executeBatchOpsMock).toHaveBeenCalledTimes(2);
    expect(resultVisible(wrapper)).toBe(true);
    expect(resultText(wrapper)).toContain('部署失败: 脚本不存在\n');
    expect(wrapper.find('#log-server-result').classes()).toContain('log-server-result--error');
    expect(envOpsTasks.value).toHaveLength(1);
    expect(envOpsTasks.value[0].status).toBe('failed');
    expect(envOpsTasks.value[0].message).toBe('部署失败');
    expect(showToast).toHaveBeenCalledWith('部署失败', 'error');
    expect(updateLogServerIpMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('saved')).toBeFalsy();

    wrapper.unmount();
  });

  it('验证步骤失败时给出警告、任务失败，但仍回写数据库且不触发 saved', async () => {
    executeBatchOpsMock
      .mockResolvedValueOnce(ok(''))
      .mockResolvedValueOnce(ok('deploy ok'))
      .mockResolvedValueOnce({ success: true, results: [{ status: 'failed', error: '服务未启动' }] });
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#log-server-ip').setValue('10.2.3.4');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();

    expect(resultVisible(wrapper)).toBe(true);
    const text = resultText(wrapper);
    expect(text).toContain('验证步骤失败: 服务未启动');
    expect(text).toContain('（部署命令可能已成功）');
    expect(wrapper.find('#log-server-result').classes()).toContain('log-server-result--warn');
    expect(envOpsTasks.value[0].status).toBe('failed');
    expect(envOpsTasks.value[0].message).toBe('验证失败：服务未启动');
    expect(showToast).toHaveBeenCalledWith('验证步骤失败', 'warning');
    expect(updateLogServerIpMock).toHaveBeenCalledWith(CLUSTER_IP, '10.2.3.4');
    expect(wrapper.emitted('saved')).toBeFalsy();

    wrapper.unmount();
  });

  it('数据库回写返回 success!==true 时追加警告并 toast warning，但仍触发 saved', async () => {
    executeBatchOpsMock
      .mockResolvedValueOnce(ok(''))
      .mockResolvedValueOnce(ok('deploy ok'))
      .mockResolvedValueOnce(ok('vst_log_upload.service running'));
    updateLogServerIpMock.mockResolvedValue({ success: false, error: '数据库连接失败' });
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#log-server-ip').setValue('10.2.3.4');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();

    const text = resultText(wrapper);
    expect(text).toContain('验证成功：1 个节点已启用 vst_log_upload 服务');
    expect(text).toContain(
      '⚠ 数据库记录未更新: 数据库连接失败（节点已生效，刷新后状态可能回退）',
    );
    expect(wrapper.find('#log-server-result').classes()).toContain('log-server-result--warn');
    expect(showToast).toHaveBeenCalledWith('节点已生效，但数据库记录更新失败', 'warning');
    expect(envOpsTasks.value[0].status).toBe('success');
    expect(wrapper.emitted('saved')).toBeTruthy();

    wrapper.unmount();
  });

  it('数据库回写抛错时追加异常信息并 toast warning', async () => {
    executeBatchOpsMock
      .mockResolvedValueOnce(ok(''))
      .mockResolvedValueOnce(ok('deploy ok'))
      .mockResolvedValueOnce(ok('vst_log_upload.service running'));
    updateLogServerIpMock.mockRejectedValue(new Error('网络超时'));
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#log-server-ip').setValue('10.2.3.4');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();

    expect(resultText(wrapper)).toContain(
      '⚠ 数据库记录未更新: 网络超时（节点已生效，刷新后状态可能回退）',
    );
    expect(showToast).toHaveBeenCalledWith('节点已生效，但数据库记录更新失败', 'warning');
    expect(wrapper.emitted('saved')).toBeTruthy();

    wrapper.unmount();
  });

  it('清理残留：执行 rm、清空数据库记录、重新探测并刷新弹窗状态', async () => {
    executeBatchOpsMock
      .mockResolvedValueOnce(probeOutput('10.1.1.1', '10.1.1.2'))
      .mockResolvedValueOnce(ok('cleaned'))
      .mockResolvedValueOnce(ok(''));
    const wrapper = mountModal();
    await flushPromises();
    expect(wrapper.find('#log-server-cleanup-btn').exists()).toBe(true);
    updateLogServerIpMock.mockClear();

    await wrapper.find('#log-server-cleanup-btn').trigger('click');
    await flushPromises();

    expect(executeBatchOpsMock).toHaveBeenCalledTimes(3);
    expect(executeBatchOpsMock.mock.calls[1]).toEqual([CLUSTER_IP, CLEANUP_CMD]);
    expect(executeBatchOpsMock.mock.calls[2]).toEqual([CLUSTER_IP, CHECK_CMD]);
    expect(updateLogServerIpMock).toHaveBeenCalledTimes(1);
    expect(updateLogServerIpMock).toHaveBeenCalledWith(CLUSTER_IP, null);

    expect(showToast).toHaveBeenCalledWith('残留配置已清理', 'success');
    expect(wrapper.emitted('saved')).toBeTruthy();
    expect(envOpsTasks.value).toHaveLength(0);

    // 重新探测后回到无配置状态
    expect(wrapper.find('.env-dialog-title').text()).toBe('部署日志服务器');
    expect(wrapper.find('.log-server-warning').exists()).toBe(false);
    expect(wrapper.find('.log-server-ok').exists()).toBe(false);
    expect(wrapper.find('#log-server-cleanup-btn').exists()).toBe(false);
    expect((wrapper.find('#log-server-ip').element as HTMLInputElement).value).toBe('');
    expect(resultVisible(wrapper)).toBe(false);

    wrapper.unmount();
  });

  it('清理残留失败时展示错误且不刷新状态', async () => {
    executeBatchOpsMock
      .mockResolvedValueOnce(probeOutput('10.1.1.1', '10.1.1.2'))
      .mockResolvedValueOnce({ success: true, results: [{ status: 'failed', error: '权限不足' }] });
    const wrapper = mountModal();
    await flushPromises();
    updateLogServerIpMock.mockClear();

    await wrapper.find('#log-server-cleanup-btn').trigger('click');
    await flushPromises();

    expect(executeBatchOpsMock).toHaveBeenCalledTimes(2);
    expect(resultVisible(wrapper)).toBe(true);
    expect(resultText(wrapper)).toContain('清理失败: 权限不足');
    expect(wrapper.find('#log-server-result').classes()).toContain('log-server-result--error');
    expect(showToast).toHaveBeenCalledWith('清理失败', 'error');
    expect(updateLogServerIpMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('saved')).toBeFalsy();
    expect(wrapper.find('.log-server-warning').exists()).toBe(true);

    wrapper.unmount();
  });

  it('关闭弹窗并重开期间，旧部署成功响应不写回新会话也不 emit saved', async () => {
    let resolveDeploy: (value: BatchOpResponse) => void = () => {};
    const deployDeferred = new Promise<BatchOpResponse>((resolve) => {
      resolveDeploy = resolve;
    });
    executeBatchOpsMock
      .mockResolvedValueOnce(ok(''))
      .mockImplementationOnce(() => deployDeferred)
      .mockResolvedValue(ok(''));
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#log-server-ip').setValue('10.2.3.4');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();
    expect(resultText(wrapper)).toContain('正在部署日志服务器...');

    await wrapper.find('.env-dialog-close').trigger('click');
    await flushPromises();
    expect(wrapper.emitted('close')).toBeTruthy();
    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true });
    await flushPromises();

    resolveDeploy(ok('deploy ok'));
    await flushPromises();

    expect(envOpsTasks.value).toHaveLength(1);
    expect(envOpsTasks.value[0].status).toBe('failed');
    expect(envOpsTasks.value[0].message).toBe('弹窗已关闭，执行结果未知');
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(String(showToast.mock.calls[0][0])).toContain('弹窗已关闭，执行结果未知');
    expect(showToast).not.toHaveBeenCalledWith('日志服务器部署成功', 'success');
    expect(showToast).not.toHaveBeenCalledWith('部署失败', 'error');
    expect(resultVisible(wrapper)).toBe(false);
    expect(resultText(wrapper)).not.toContain('部署命令执行成功');
    expect(updateLogServerIpMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('saved')).toBeFalsy();

    wrapper.unmount();
  });

  it('关闭弹窗并重开期间，旧部署失败响应不向新会话 toast', async () => {
    let rejectDeploy: (reason?: unknown) => void = () => {};
    const deployDeferred = new Promise<BatchOpResponse>((_, reject) => {
      rejectDeploy = reject;
    });
    executeBatchOpsMock
      .mockResolvedValueOnce(ok(''))
      .mockImplementationOnce(() => deployDeferred)
      .mockResolvedValue(ok(''));
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('#log-server-ip').setValue('10.2.3.4');
    await wrapper.find('#log-server-deploy-btn').trigger('click');
    await flushPromises();

    await wrapper.find('.env-dialog-close').trigger('click');
    await flushPromises();
    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true });
    await flushPromises();

    rejectDeploy(new Error('部署超时'));
    await flushPromises();

    expect(envOpsTasks.value).toHaveLength(1);
    expect(envOpsTasks.value[0].status).toBe('failed');
    expect(envOpsTasks.value[0].message).toBe('部署失败');
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(String(showToast.mock.calls[0][0])).toContain('部署日志服务器失败：部署失败');
    expect(showToast).not.toHaveBeenCalledWith('部署失败', 'error');
    expect(resultVisible(wrapper)).toBe(false);
    expect(resultText(wrapper)).not.toContain('请求异常');
    expect(updateLogServerIpMock).not.toHaveBeenCalled();
    expect(wrapper.emitted('saved')).toBeFalsy();

    wrapper.unmount();
  });

  it('关闭时重置状态，再次打开重新探测；取消按钮 emit close', async () => {
    executeBatchOpsMock.mockResolvedValue(ok(''));
    const wrapper = mountModal();
    await flushPromises();
    expect(executeBatchOpsMock).toHaveBeenCalledTimes(1);

    const cancel = wrapper
      .findAll('.env-dialog-foot button')
      .find((button) => button.text().includes('取消'));
    expect(cancel).toBeTruthy();
    await cancel?.trigger('click');
    expect(wrapper.emitted('close')).toBeTruthy();
    expect((wrapper.find('#log-server-ip').element as HTMLInputElement).value).toBe('');

    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true });
    await flushPromises();
    expect(executeBatchOpsMock).toHaveBeenCalledTimes(2);
    expect(executeBatchOpsMock.mock.calls[1]).toEqual([CLUSTER_IP, CHECK_CMD]);

    wrapper.unmount();
  });
});
