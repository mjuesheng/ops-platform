import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { NCheckbox } from 'naive-ui';
import UpdateResourcePoolModal from './UpdateResourcePoolModal.vue';
import {
  ApiError,
  fetchResourcePoolList,
  updateResourcePool,
} from '../../api/environments';
import type { ResourcePoolRecord } from '../../api/environments';

vi.mock('../../api/environments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/environments')>();
  return { ...actual, fetchResourcePoolList: vi.fn(), updateResourcePool: vi.fn() };
});

const fetchListMock = vi.mocked(fetchResourcePoolList);
const updateMock = vi.mocked(updateResourcePool);
const CLUSTER_IP = '10.0.0.1';
let showToast: ReturnType<typeof vi.fn>;

function mountModal(open = true, clusterIp = CLUSTER_IP) {
  return mount(UpdateResourcePoolModal, {
    props: { open, clusterIp },
    attachTo: document.body,
  });
}

function scalarInputs(wrapper: VueWrapper) {
  return wrapper.findAll('.rp-grid .rp-field input');
}

function inputValues(wrapper: VueWrapper): string[] {
  return scalarInputs(wrapper).map((input) => (input.element as HTMLInputElement).value);
}

function checkboxByText(wrapper: VueWrapper, text: string) {
  return wrapper.findAllComponents(NCheckbox).find((c) => c.text().includes(text));
}

function updateButton(wrapper: VueWrapper) {
  return wrapper.findAll('button').find((b) => b.text().trim() === '更新');
}

function recordOf(descriptor: Record<string, unknown>): ResourcePoolRecord {
  return { _id: 'rp-id-1', category: 'CLUSTER', descriptor };
}

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement): void {
    this.setAttribute('open', '');
  });
  HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement): void {
    this.removeAttribute('open');
  });
  showToast = vi.fn();
  (window as unknown as { showToast?: (message: string, type?: string) => void }).showToast =
    showToast;
  fetchListMock.mockReset();
  updateMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
  delete (window as unknown as { showToast?: unknown }).showToast;
});

describe('UpdateResourcePoolModal', () => {
  it('打开时按集群 IP 查询 CLUSTER 记录并预填标量/布尔/结构化字段', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [
        recordOf({
          cluster_ip: '10.0.0.1',
          version: '1.0.0',
          arch: 'x86_64',
          gateway: '10.0.0.254',
          netmask: '255.255.255.0',
          manage_interface: 'eth0',
          user_name: 'admin',
          language: 'zh',
          is_virtual: false,
          vs: true,
          nodes: ['node-1', 'node-2'],
          vlans: [{ id: 1 }],
        }),
      ],
    });
    const wrapper = mountModal();
    await flushPromises();

    expect(fetchListMock).toHaveBeenCalledTimes(1);
    expect(fetchListMock).toHaveBeenCalledWith({
      category: 'CLUSTER',
      'descriptor.cluster_ip': CLUSTER_IP,
    });
    expect(wrapper.find('.env-dialog-title').text()).toBe('更新资源池信息');
    expect(wrapper.find('.rp-note').text()).toBe(
      '只修改填了值的字段，留空字段不更新。结构化字段（nodes/vlans）不支持通过本表单修改。',
    );

    expect(scalarInputs(wrapper)).toHaveLength(14);
    const values = inputValues(wrapper);
    expect(values[0]).toBe('10.0.0.1');
    expect(values[1]).toBe('1.0.0');
    expect(values[2]).toBe('x86_64');
    expect(values[3]).toBe('10.0.0.254');
    expect(values[4]).toBe('255.255.255.0');
    expect(values[5]).toBe('eth0');
    expect(values[6]).toBe('');
    expect(values[10]).toBe('admin');
    expect(values[12]).toBe('zh');

    expect(checkboxByText(wrapper, '是否虚拟化')?.props('checked')).toBe(false);
    expect(checkboxByText(wrapper, '启用 VS')?.props('checked')).toBe(true);
    expect(checkboxByText(wrapper, '强制更新')?.props('checked')).toBe(false);

    const structs = wrapper.findAll('.rp-struct-value');
    expect(structs).toHaveLength(2);
    expect(structs[0].text()).toContain('"node-1"');
    expect(structs[0].text()).toContain('"node-2"');
    expect(structs[1].text()).toContain('{"id":1}');
    expect(updateButton(wrapper)?.attributes('disabled')).toBeUndefined();

    wrapper.unmount();
  });

  it('未查到记录时显示 加载失败: 未找到该集群的资源池记录 并禁用更新', async () => {
    fetchListMock.mockResolvedValue({ success: true, data: [] });
    const wrapper = mountModal();
    await flushPromises();

    expect(wrapper.find('.rp-state-error').text()).toBe('加载失败: 未找到该集群的资源池记录');
    expect(updateButton(wrapper)?.attributes('disabled')).toBeDefined();
    expect(scalarInputs(wrapper)).toHaveLength(0);

    wrapper.unmount();
  });

  it('加载请求失败时显示 加载失败: 错误信息 并禁用更新', async () => {
    fetchListMock.mockRejectedValue(new Error('网络错误'));
    const wrapper = mountModal();
    await flushPromises();

    expect(wrapper.find('.rp-state-error').text()).toBe('加载失败: 网络错误');
    expect(updateButton(wrapper)?.attributes('disabled')).toBeDefined();

    wrapper.unmount();
  });

  it('提交只携带填了值的字段与勾选的强制更新，成功后 toast 并 emit updated/close', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [recordOf({ cluster_ip: '10.0.0.1', version: '1.0.0', is_virtual: false, vs: false })],
    });
    updateMock.mockResolvedValue(undefined);
    const wrapper = mountModal();
    await flushPromises();

    await scalarInputs(wrapper)[1].setValue('2.0.0');
    checkboxByText(wrapper, '强制更新')?.vm.$emit('update:checked', true);
    await updateButton(wrapper)!.trigger('click');
    await flushPromises();

    expect(updateMock).toHaveBeenCalledTimes(1);
    expect(updateMock).toHaveBeenCalledWith(
      'rp-id-1',
      { cluster_ip: '10.0.0.1', version: '2.0.0' },
      true,
    );
    expect(showToast).toHaveBeenCalledWith('资源池信息已更新', 'success');
    expect(wrapper.emitted('updated')).toHaveLength(1);
    expect(wrapper.emitted('close')).toHaveLength(1);

    wrapper.unmount();
  });

  it('提交途中关闭并重开弹窗后，旧成功响应不关闭新弹窗也不触发刷新', async () => {
    let resolveUpdate: () => void = () => undefined;
    fetchListMock
      .mockResolvedValueOnce({
        success: true,
        data: [recordOf({ cluster_ip: '10.0.0.1', version: '1.0.0' })],
      })
      .mockResolvedValueOnce({
        success: true,
        data: [recordOf({ cluster_ip: '10.0.0.2', version: '3.0.0' })],
      });
    updateMock.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          resolveUpdate = () => resolve();
        }),
    );
    const wrapper = mountModal(true, '10.0.0.1');
    await flushPromises();

    await scalarInputs(wrapper)[1].setValue('2.0.0');
    await updateButton(wrapper)!.trigger('click');
    await flushPromises();
    expect(updateMock).toHaveBeenCalledTimes(1);

    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true, clusterIp: '10.0.0.2' });
    await flushPromises();
    expect(fetchListMock).toHaveBeenCalledTimes(2);

    resolveUpdate();
    await flushPromises();
    expect(showToast).not.toHaveBeenCalledWith('资源池信息已更新', 'success');
    expect(wrapper.emitted('updated')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(inputValues(wrapper)[1]).toBe('3.0.0');
    expect(updateButton(wrapper)?.attributes('disabled')).toBeUndefined();

    wrapper.unmount();
  });

  it('布尔字段被修改后按新值提交（含原为 true 被取消、原为 false 被勾选）', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [recordOf({ version: '1.0.0', is_virtual: true, vs: false })],
    });
    updateMock.mockResolvedValue(undefined);
    const wrapper = mountModal();
    await flushPromises();

    checkboxByText(wrapper, '是否虚拟化')?.vm.$emit('update:checked', false);
    checkboxByText(wrapper, '启用 VS')?.vm.$emit('update:checked', true);
    await updateButton(wrapper)!.trigger('click');
    await flushPromises();

    expect(updateMock).toHaveBeenCalledWith(
      'rp-id-1',
      { version: '1.0.0', is_virtual: false, vs: true },
      false,
    );

    wrapper.unmount();
  });

  it('未填任何字段时 toast 未填写任何更新字段 且不调用接口', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [recordOf({ cluster_ip: '10.0.0.1' })],
    });
    updateMock.mockResolvedValue(undefined);
    const wrapper = mountModal();
    await flushPromises();

    await scalarInputs(wrapper)[0].setValue('   ');
    await updateButton(wrapper)!.trigger('click');
    await flushPromises();

    expect(updateMock).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('未填写任何更新字段', 'error');
    expect(wrapper.emitted('updated')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();

    wrapper.unmount();
  });

  it('RESOURCE_IN_USE 冲突时在弹窗内展示状态/占用者/hint，不 toast 且恢复按钮', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [recordOf({ cluster_ip: '10.0.0.1', version: '1.0.0' })],
    });
    updateMock.mockRejectedValue(
      new ApiError('资源正在使用中，无法修改', 409, {
        error: '资源正在使用中，无法修改',
        error_code: 'RESOURCE_IN_USE',
        details: {
          status: 'using',
          occupied_by: 'tester',
          hint: '请先释放资源或等待占用者完成测试后再更新',
        },
      }),
    );
    const wrapper = mountModal();
    await flushPromises();

    await scalarInputs(wrapper)[1].setValue('2.0.0');
    await updateButton(wrapper)!.trigger('click');
    await flushPromises();

    const conflict = wrapper.find('.rp-conflict');
    expect(conflict.exists()).toBe(true);
    expect(conflict.text()).toContain('资源正被占用，无法修改');
    expect(conflict.text()).toContain('状态: using');
    expect(conflict.text()).toContain('占用者: tester');
    expect(conflict.find('.rp-conflict-hint').text()).toBe(
      '请先释放资源或等待占用者完成测试后再更新',
    );
    expect(showToast).not.toHaveBeenCalled();
    expect(wrapper.emitted('updated')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(wrapper.find('.rp-state-error').exists()).toBe(false);
    expect(updateButton(wrapper)?.attributes('disabled')).toBeUndefined();

    wrapper.unmount();
  });

  it('占用冲突 details 只有 user 字段时展示 user 且不渲染 hint', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [recordOf({ cluster_ip: '10.0.0.1' })],
    });
    updateMock.mockRejectedValue(
      new ApiError('资源正在使用中，无法修改', 409, {
        error_code: 'RESOURCE_IN_USE',
        details: { status: 'using', user: 'alice' },
      }),
    );
    const wrapper = mountModal();
    await flushPromises();

    await scalarInputs(wrapper)[0].setValue('10.0.0.2');
    await updateButton(wrapper)!.trigger('click');
    await flushPromises();

    const conflict = wrapper.find('.rp-conflict');
    expect(conflict.text()).toContain('状态: using');
    expect(conflict.text()).toContain('占用者: alice');
    expect(conflict.find('.rp-conflict-hint').exists()).toBe(false);

    wrapper.unmount();
  });

  it('普通失败时 toast 更新失败: 消息 并恢复按钮', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [recordOf({ cluster_ip: '10.0.0.1' })],
    });
    updateMock.mockRejectedValue(new Error('后台错误'));
    const wrapper = mountModal();
    await flushPromises();

    await scalarInputs(wrapper)[0].setValue('10.0.0.2');
    await updateButton(wrapper)!.trigger('click');
    await flushPromises();

    expect(showToast).toHaveBeenCalledWith('更新失败: 后台错误', 'error');
    expect(wrapper.find('.rp-conflict').exists()).toBe(false);
    expect(wrapper.emitted('updated')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(updateButton(wrapper)?.attributes('disabled')).toBeUndefined();

    wrapper.unmount();
  });

  it('关闭按钮与取消按钮 emit close，open=false 时不加载', async () => {
    fetchListMock.mockResolvedValue({ success: true, data: [recordOf({})] });
    const wrapper = mountModal();
    await flushPromises();

    await wrapper.find('.env-dialog-close').trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(1);

    const cancel = wrapper.findAll('button').find((b) => b.text().trim() === '取消');
    await cancel!.trigger('click');
    expect(wrapper.emitted('close')).toHaveLength(2);

    wrapper.unmount();

    fetchListMock.mockReset();
    const closed = mountModal(false);
    await flushPromises();
    expect(fetchListMock).not.toHaveBeenCalled();
    closed.unmount();
  });

  it('密码字段使用密码输入框，其余标量字段保持文本', async () => {
    fetchListMock.mockResolvedValue({
      success: true,
      data: [recordOf({ cluster_ip: '10.0.0.1', password: 'secret-pwd', ssh_password: 'secret-ssh' })],
    });
    const wrapper = mountModal();
    await flushPromises();
    const inputs = scalarInputs(wrapper);
    expect((inputs[11].element as HTMLInputElement).type).toBe('password');
    expect((inputs[13].element as HTMLInputElement).type).toBe('password');
    expect((inputs[0].element as HTMLInputElement).type).toBe('text');
    expect((inputs[10].element as HTMLInputElement).type).toBe('text');
    wrapper.unmount();
  });
});
