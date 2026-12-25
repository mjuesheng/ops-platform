import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { nextTick } from 'vue';
import { NInputNumber, NSelect } from 'naive-ui';
import AcgOnboardModal from './AcgOnboardModal.vue';
import { createAcgEnvironment, updateAcgEnvironment } from '../../api/environments';
import type { EnvRecord } from '../../api/environments';

vi.mock('../../api/environments', () => ({
  createAcgEnvironment: vi.fn(),
  updateAcgEnvironment: vi.fn(),
}));

const createAcgEnvironmentMock = vi.mocked(createAcgEnvironment);
const updateAcgEnvironmentMock = vi.mocked(updateAcgEnvironment);

const showToast = vi.fn();

function mountModal(open: boolean, mode: 'create' | 'edit', env: EnvRecord | null = null) {
  return mount(AcgOnboardModal, {
    props: { open, mode, env },
    attachTo: document.body,
  });
}

async function fillInput(wrapper: VueWrapper, id: string, value: string) {
  await wrapper.find(`#${id}`).setValue(value);
}

async function setSelect(wrapper: VueWrapper, index: number, value: string) {
  wrapper.findAllComponents(NSelect)[index]?.vm.$emit('update:value', value);
  await nextTick();
}

async function fillCreateRequired(wrapper: VueWrapper) {
  await fillInput(wrapper, 'acg-cluster-ip', '10.84.48.100');
  await fillInput(wrapper, 'acg-collect-password', 'ssh-secret');
  await fillInput(wrapper, 'acg-password', 'acg-secret');
}

function resultEl(wrapper: VueWrapper) {
  return wrapper.find('#acg-onboard-result');
}

function submitButton(wrapper: VueWrapper) {
  return wrapper.find('#acg-onboard-submit');
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
  await nextTick();
  await Promise.resolve();
  await Promise.resolve();
}

const editEnv: EnvRecord = {
  env_key: 'acg-edit',
  cluster_ip: '10.84.48.200',
  env_type: 'SINGLE',
  ssh_port: 2222,
  ssh_user: 'ops',
  collect_password: 'oldssh',
  acg_username: 'opsadmin',
  acg_password: 'oldacg',
  front_password: 'Front@1',
  version: '5.6.7',
  category: '可靠性',
  purpose: '回归',
  user_info: '张三',
  maintainer: '李四',
  log_server_ip: '10.0.0.5',
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
  showToast.mockReset();
  (window as unknown as { showToast?: (message: string, type?: string) => void }).showToast =
    showToast;

  createAcgEnvironmentMock.mockReset();
  updateAcgEnvironmentMock.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  delete (window as unknown as { showToast?: unknown }).showToast;
});

describe('AcgOnboardModal create 模式', () => {
  it('渲染默认表单、标题与提示文案', async () => {
    const wrapper = mountModal(true, 'create');
    await nextTick();

    expect(wrapper.find('.env-dialog-title').text()).toBe('SSH 接入 ACG 环境');
    expect(wrapper.find('.acg-subtitle').text()).toBe('通过 SSH 采集环境信息，接入后自动探活。');
    const sections = wrapper.findAll('.acg-section');
    expect(sections.map((item) => item.find('.acg-section-title').text())).toEqual([
      '连接信息',
      'XASSOS 平台',
      '环境信息',
    ]);
    for (const section of sections) expect(section.find('.acg-grid').exists()).toBe(true);
    expect(wrapper.find('#acg-onboard-hint').text()).toBe(
      '接入后将校验 SSH 凭据并采集架构、版本与节点信息。',
    );
    expect(submitButton(wrapper).text().trim()).toBe('接入并探活');

    expect((wrapper.find('#acg-cluster-ip').element as HTMLInputElement).value).toBe('');
    expect((wrapper.find('#acg-env-key').element as HTMLInputElement).value).toBe('');
    expect((wrapper.find('#acg-ssh-user').element as HTMLInputElement).value).toBe('root');
    expect((wrapper.find('#acg-username').element as HTMLInputElement).value).toBe('admin');
    expect((wrapper.find('#acg-collect-password').element as HTMLInputElement).value).toBe('');
    expect((wrapper.find('#acg-password').element as HTMLInputElement).value).toBe('');
    expect((wrapper.find('#acg-front-password').element as HTMLInputElement).value).toBe('');
    expect(wrapper.find('#acg-front-password').attributes('placeholder')).toBe('请输入前端密码');
    for (const id of ['#acg-collect-password', '#acg-password', '#acg-front-password']) {
      const input = wrapper.find(id);
      expect(input.attributes('type')).toBe('password');
      expect(input.attributes('autocomplete')).toBe('new-password');
    }
    expect((wrapper.find('#acg-product-version').element as HTMLInputElement).value).toBe('');
    expect(wrapper.findComponent(NInputNumber).props('value')).toBe(22);
    const selects = wrapper.findAllComponents(NSelect);
    expect(selects[0]?.props('value')).toBe('CLUSTER');
    expect(selects[0]?.props('disabled')).toBe(false);
    expect(selects[1]?.props('value')).toBe('');
    expect(wrapper.find('#acg-cluster-ip').attributes('readonly')).toBeUndefined();
    expect(wrapper.find('#acg-env-key').attributes('readonly')).toBeUndefined();
    expect(resultEl(wrapper).text()).toBe('');
    expect(resultEl(wrapper).attributes('role')).toBe('status');
    expect(resultEl(wrapper).attributes('data-state')).toBeUndefined();
    expect(createAcgEnvironmentMock).not.toHaveBeenCalled();
  });

  it('提交前按顺序校验必填项', async () => {
    const wrapper = mountModal(true, 'create');
    await nextTick();

    await submitButton(wrapper).trigger('click');
    expect(resultEl(wrapper).text()).toBe('请填写集群 IP');
    expect(resultEl(wrapper).attributes('data-state')).toBe('error');
    expect(createAcgEnvironmentMock).not.toHaveBeenCalled();

    await fillInput(wrapper, 'acg-cluster-ip', '10.84.48.100');
    await submitButton(wrapper).trigger('click');
    expect(resultEl(wrapper).text()).toBe('请填写 SSH 密码');
    expect(createAcgEnvironmentMock).not.toHaveBeenCalled();

    await fillInput(wrapper, 'acg-collect-password', 'ssh-secret');
    await submitButton(wrapper).trigger('click');
    expect(resultEl(wrapper).text()).toBe('请填写 XASSOS 密码');
    expect(createAcgEnvironmentMock).not.toHaveBeenCalled();

    await fillInput(wrapper, 'acg-password', 'acg-secret');
    createAcgEnvironmentMock.mockResolvedValue({
      success: true,
      env_key: 'acg-auto',
      probe: { online: true, arch: 'x86_64', node_count: 3 },
    });
    await submitButton(wrapper).trigger('click');
    await flushMicrotasks();

    expect(createAcgEnvironmentMock).toHaveBeenCalledTimes(1);
    expect(resultEl(wrapper).text()).toBe('探活成功：x86_64 · 3 个节点');
    expect(resultEl(wrapper).attributes('data-state')).toBe('success');
    wrapper.unmount();
  });

  it('提交完整 payload、探活成功文案、toast、saved 与 600ms 后关闭', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    createAcgEnvironmentMock.mockResolvedValue({
      success: true,
      env_key: 'acg-created',
      probe: { online: true, arch: 'x86_64', node_count: 3 },
    });
    const wrapper = mountModal(true, 'create');
    await nextTick();

    await fillCreateRequired(wrapper);
    await fillInput(wrapper, 'acg-cluster-ip', ' 10.84.48.100 ');
    await fillInput(wrapper, 'acg-env-key', ' custom-key ');
    await fillInput(wrapper, 'acg-ssh-user', 'ops');
    await fillInput(wrapper, 'acg-username', 'opsadmin');
    await fillInput(wrapper, 'acg-front-password', 'Front@1');
    await fillInput(wrapper, 'acg-product-version', '5.6.7');
    await fillInput(wrapper, 'acg-env-usage', ' 回归 ');
    await fillInput(wrapper, 'acg-env-user', '张三');
    await fillInput(wrapper, 'acg-maintainer', '李四');
    await fillInput(wrapper, 'acg-log-server-ip', '10.0.0.5');
    await setSelect(wrapper, 0, 'SINGLE');
    await setSelect(wrapper, 1, '稳定性');
    wrapper.findComponent(NInputNumber).vm.$emit('update:value', 2222);
    await nextTick();

    await submitButton(wrapper).trigger('click');
    await flushMicrotasks();

    expect(createAcgEnvironmentMock).toHaveBeenCalledTimes(1);
    const payload = createAcgEnvironmentMock.mock.calls[0]?.[0];
    expect(payload).toEqual({
      cluster_ip: '10.84.48.100',
      env_key: 'custom-key',
      env_type: 'SINGLE',
      ssh_port: 2222,
      ssh_user: 'ops',
      collect_password: 'ssh-secret',
      acg_username: 'opsadmin',
      acg_password: 'acg-secret',
      front_password: 'Front@1',
      product_version: '5.6.7',
      env_category: '稳定性',
      env_usage: '回归',
      env_user: '张三',
      maintainer: '李四',
      log_server_ip: '10.0.0.5',
    });
    expect(payload && 'probe' in payload).toBe(false);
    expect(resultEl(wrapper).text()).toBe('探活成功：x86_64 · 3 个节点');
    expect(resultEl(wrapper).attributes('data-state')).toBe('success');
    expect(showToast).toHaveBeenCalledWith('ACG 环境 acg-created 已接入', 'success');
    expect(wrapper.emitted('saved')).toHaveLength(1);
    expect(wrapper.emitted('close')).toBeUndefined();

    vi.advanceTimersByTime(599);
    expect(wrapper.emitted('close')).toBeUndefined();
    vi.advanceTimersByTime(1);
    expect(wrapper.emitted('close')).toHaveLength(1);
    wrapper.unmount();
  });

  it('探活离线时展示 warning 文案与 toast', async () => {
    createAcgEnvironmentMock.mockResolvedValue({
      success: true,
      probe: { online: false, probe_error: 'SSH 认证失败' },
    });
    const wrapper = mountModal(true, 'create');
    await nextTick();
    await fillCreateRequired(wrapper);
    await fillInput(wrapper, 'acg-env-key', 'my-key');

    await submitButton(wrapper).trigger('click');
    await flushPromises();

    expect(resultEl(wrapper).text()).toBe('已接入但探活失败：SSH 认证失败');
    expect(resultEl(wrapper).attributes('data-state')).toBe('warning');
    expect(showToast).toHaveBeenCalledWith('ACG 环境 my-key 已接入', 'warning');
    expect(wrapper.emitted('saved')).toHaveLength(1);
    wrapper.unmount();
  });

  it('无 probe 时展示已保存', async () => {
    createAcgEnvironmentMock.mockResolvedValue({ success: true, env_key: 'acg-k' });
    const wrapper = mountModal(true, 'create');
    await nextTick();
    await fillCreateRequired(wrapper);

    await submitButton(wrapper).trigger('click');
    await flushPromises();

    expect(resultEl(wrapper).text()).toBe('已保存');
    expect(resultEl(wrapper).attributes('data-state')).toBe('success');
    expect(showToast).toHaveBeenCalledWith('ACG 环境 acg-k 已接入', 'success');
    wrapper.unmount();
  });

  it('接口失败时展示错误文案与 data-state=error 并 toast', async () => {
    createAcgEnvironmentMock.mockRejectedValue(new Error('boom'));
    const wrapper = mountModal(true, 'create');
    await nextTick();
    await fillCreateRequired(wrapper);

    await submitButton(wrapper).trigger('click');
    await flushPromises();

    expect(resultEl(wrapper).text()).toBe('操作失败：boom');
    expect(resultEl(wrapper).attributes('data-state')).toBe('error');
    expect(showToast).toHaveBeenCalledWith('操作失败：boom', 'error');
    expect(wrapper.emitted('saved')).toBeUndefined();
    expect(submitButton(wrapper).attributes('disabled')).toBeUndefined();
  });

  it('保存成功后卸载组件会清理关闭定时器', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    createAcgEnvironmentMock.mockResolvedValue({
      success: true,
      env_key: 'acg-auto',
      probe: { online: true, arch: 'x86_64', node_count: 1 },
    });
    const wrapper = mountModal(true, 'create');
    await nextTick();
    await fillCreateRequired(wrapper);

    await submitButton(wrapper).trigger('click');
    await flushMicrotasks();
    expect(wrapper.emitted('saved')).toHaveLength(1);

    wrapper.unmount();
    vi.advanceTimersByTime(1000);
    expect(wrapper.emitted('close')).toBeUndefined();
  });
});

describe('AcgOnboardModal edit 模式', () => {
  it('回填环境字段并锁定集群 IP / 环境标识 / 环境类型', async () => {
    const wrapper = mountModal(true, 'edit', editEnv);
    await nextTick();

    expect(wrapper.find('.env-dialog-title').text()).toBe('编辑 ACG 环境');
    expect(wrapper.find('.acg-subtitle').text()).toBe('acg-edit');
    expect(wrapper.find('#acg-onboard-hint').text()).toBe(
      '密码已填入当前登记值；清空后保存表示不修改，可重新探活。',
    );
    expect(submitButton(wrapper).text().trim()).toBe('保存并探活');

    const clusterInput = wrapper.find('#acg-cluster-ip');
    expect((clusterInput.element as HTMLInputElement).value).toBe('10.84.48.200');
    expect(clusterInput.attributes('readonly')).toBeDefined();
    const keyInput = wrapper.find('#acg-env-key');
    expect((keyInput.element as HTMLInputElement).value).toBe('acg-edit');
    expect(keyInput.attributes('readonly')).toBeDefined();

    const selects = wrapper.findAllComponents(NSelect);
    expect(selects[0]?.props('value')).toBe('SINGLE');
    expect(selects[0]?.props('disabled')).toBe(true);
    expect(selects[1]?.props('value')).toBe('可靠性');

    const port = wrapper.findComponent(NInputNumber);
    expect(port.props('value')).toBe(2222);

    expect((wrapper.find('#acg-ssh-user').element as HTMLInputElement).value).toBe('ops');
    expect((wrapper.find('#acg-username').element as HTMLInputElement).value).toBe('opsadmin');
    expect((wrapper.find('#acg-collect-password').element as HTMLInputElement).value).toBe('oldssh');
    expect((wrapper.find('#acg-password').element as HTMLInputElement).value).toBe('oldacg');
    expect(wrapper.find('#acg-collect-password').attributes('placeholder')).toBe('留空则不修改');
    expect((wrapper.find('#acg-front-password').element as HTMLInputElement).value).toBe('Front@1');
    expect((wrapper.find('#acg-product-version').element as HTMLInputElement).value).toBe('5.6.7');
    expect((wrapper.find('#acg-env-usage').element as HTMLInputElement).value).toBe('回归');
    expect((wrapper.find('#acg-env-user').element as HTMLInputElement).value).toBe('张三');
    expect((wrapper.find('#acg-maintainer').element as HTMLInputElement).value).toBe('李四');
    expect((wrapper.find('#acg-log-server-ip').element as HTMLInputElement).value).toBe('10.0.0.5');
  });

  it('edit 缺少字段时回填默认值与 version 为 - 的情况', async () => {
    const sparseEnv: EnvRecord = {
      env_key: 'acg-sparse',
      cluster_ip: '10.84.48.201',
      version: '-',
    };
    const wrapper = mountModal(true, 'edit', sparseEnv);
    await nextTick();

    expect(wrapper.findComponent(NInputNumber).props('value')).toBe(22);
    expect((wrapper.find('#acg-ssh-user').element as HTMLInputElement).value).toBe('root');
    expect((wrapper.find('#acg-username').element as HTMLInputElement).value).toBe('admin');
    expect((wrapper.find('#acg-front-password').element as HTMLInputElement).value).toBe('');
    expect((wrapper.find('#acg-product-version').element as HTMLInputElement).value).toBe('');
    expect(wrapper.findAllComponents(NSelect)[0]?.props('value')).toBe('CLUSTER');
  });

  it('提交调用 updateAcgEnvironment 并携带 probe: true', async () => {
    updateAcgEnvironmentMock.mockResolvedValue({
      probe: { online: true, arch: 'aarch64', node_count: 1 },
    });
    const wrapper = mountModal(true, 'edit', editEnv);
    await nextTick();

    await submitButton(wrapper).trigger('click');
    await flushPromises();

    expect(updateAcgEnvironmentMock).toHaveBeenCalledTimes(1);
    expect(updateAcgEnvironmentMock.mock.calls[0]?.[0]).toBe('acg-edit');
    const payload = updateAcgEnvironmentMock.mock.calls[0]?.[1];
    expect(payload).toEqual({
      cluster_ip: '10.84.48.200',
      env_type: 'SINGLE',
      ssh_port: 2222,
      ssh_user: 'ops',
      collect_password: 'oldssh',
      acg_username: 'opsadmin',
      acg_password: 'oldacg',
      front_password: 'Front@1',
      product_version: '5.6.7',
      env_category: '可靠性',
      env_usage: '回归',
      env_user: '张三',
      maintainer: '李四',
      log_server_ip: '10.0.0.5',
      probe: true,
    });
    expect(payload && 'env_key' in payload).toBe(false);
    expect(resultEl(wrapper).text()).toBe('探活成功：aarch64 · 1 个节点');
    expect(resultEl(wrapper).attributes('data-state')).toBe('success');
    expect(showToast).toHaveBeenCalledWith('ACG 环境已更新', 'success');
    expect(wrapper.emitted('saved')).toHaveLength(1);
    wrapper.unmount();
  });

  it('edit 清空密码表示不修改，仍原样提交并带 probe', async () => {
    updateAcgEnvironmentMock.mockResolvedValue({ success: true });
    const wrapper = mountModal(true, 'edit', editEnv);
    await nextTick();

    await fillInput(wrapper, 'acg-collect-password', '');
    await fillInput(wrapper, 'acg-password', '');
    await submitButton(wrapper).trigger('click');
    await flushPromises();

    const payload = updateAcgEnvironmentMock.mock.calls[0]?.[1];
    expect(payload?.collect_password).toBe('');
    expect(payload?.acg_password).toBe('');
    expect(payload?.probe).toBe(true);
    expect(payload?.cluster_ip).toBe('10.84.48.200');
    expect(resultEl(wrapper).text()).toBe('已保存');
    expect(resultEl(wrapper).attributes('data-state')).toBe('success');
    wrapper.unmount();
  });

  it('edit 集群 IP 为空时提示必填且不提交', async () => {
    const noIpEnv: EnvRecord = { ...editEnv, cluster_ip: '' };
    const wrapper = mountModal(true, 'edit', noIpEnv);
    await nextTick();

    await submitButton(wrapper).trigger('click');
    expect(resultEl(wrapper).text()).toBe('请填写集群 IP');
    expect(updateAcgEnvironmentMock).not.toHaveBeenCalled();
  });

  it('取消按钮与弹窗关闭按钮 emit close', async () => {
    const wrapper = mountModal(true, 'edit', editEnv);
    await nextTick();

    const cancel = wrapper.findAll('button').find((button) => button.text().trim() === '取消');
    expect(cancel).toBeTruthy();
    await cancel?.trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);

    await wrapper.find('.env-dialog-close').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(2);
  });
});
