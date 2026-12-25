import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { NCheckbox, NSelect } from 'naive-ui';
import RegisterResourcePoolModal from './RegisterResourcePoolModal.vue';
import { envOpsTasks } from './envOps';
import type { EnvOpsTask } from './envOps';
import {
  collectResourcePool,
  registerResourcePool,
  searchHciForScp,
} from '../../api/environments';

vi.mock('../../api/environments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/environments')>();
  return {
    ...actual,
    collectResourcePool: vi.fn(),
    registerResourcePool: vi.fn(),
    searchHciForScp: vi.fn(),
  };
});

const collectMock = vi.mocked(collectResourcePool);
const registerMock = vi.mocked(registerResourcePool);
const searchMock = vi.mocked(searchHciForScp);
let showToast: ReturnType<typeof vi.fn>;

interface ModalProps {
  open: boolean;
  ip: string;
  product: string;
}

function mountModal(overrides: Partial<ModalProps> = {}) {
  const props: ModalProps = { open: true, ip: '10.0.0.1', product: 'HCI', ...overrides };
  return mount(RegisterResourcePoolModal, { props, attachTo: document.body });
}

function storedTasks(): EnvOpsTask[] {
  return JSON.parse(localStorage.getItem('env_ops_tasks_v1') || '[]') as EnvOpsTask[];
}

function buttonByText(wrapper: VueWrapper, text: string) {
  return wrapper.findAll('button').find((b) => b.text().trim() === text);
}

function inputByPlaceholder(wrapper: VueWrapper, placeholder: string) {
  const input = wrapper.find(`input[placeholder="${placeholder}"]`);
  expect(input.exists()).toBe(true);
  return input;
}

function inputByValue(wrapper: VueWrapper, value: string) {
  return wrapper.findAll('input').find((i) => (i.element as HTMLInputElement).value === value);
}

function checkboxByText(wrapper: VueWrapper, text: string) {
  return wrapper.findAllComponents(NCheckbox).find((c) => c.text().includes(text));
}

const HCI_COLLECT: Record<string, unknown> = {
  editable_fields: {
    cluster_ip: '10.0.0.1',
    version: 'V1.0',
    arch: 'x86_64',
    gateway: '10.0.0.254',
    netmask: '255.255.255.0',
    manage_interface: 'eth0',
    vs_interface: 'eth1',
    vxlan_interface: 'eth2',
    serial_number: 'SN-1',
    master_node: 'node-1',
    user_name: 'admin',
    password: 'pwd',
    ssh_password: 'ssh-pwd',
    language: 'zh',
    is_virtual: true,
    vs: false,
  },
  cluster_info: { node_count: 3, vs_count: 2, raw_version: 'V1.0-raw' },
};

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
  collectMock.mockReset();
  registerMock.mockReset();
  searchMock.mockReset();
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

describe('RegisterResourcePoolModal', () => {
  it('HCI 第一步展示只读集群 IP 与说明，密码为空时 toast 且不收集', async () => {
    const wrapper = mountModal({ ip: '10.0.0.1', product: 'HCI' });
    await flushPromises();

    expect(wrapper.find('.env-dialog-title').text()).toBe('注册到资源池 - HCI');
    const readonly = wrapper.find('.rp-reg input[readonly]');
    expect((readonly.element as HTMLInputElement).value).toBe('10.0.0.1');
    expect(inputByPlaceholder(wrapper, 'HCI 集群登录密码').attributes('type')).toBe('password');

    const noteLines = wrapper.find('.rp-note').findAll('div').map((d) => d.text());
    expect(noteLines).toEqual([
      '1. 通过 SSH 连接集群自动收集信息（约 30 秒）',
      '2. SSH 收集后会自动查找/创建 NODE 资源（已存在的复用 _id，不存在才创建）',
      '3. 预览所有字段，可修改后提交注册（category=CLUSTER）',
    ]);

    await buttonByText(wrapper, '收集并预览')!.trigger('click');
    await flushPromises();
    expect(collectMock).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith('请输入 SSH 密码', 'error');

    wrapper.unmount();
  });

  it('HCI 收集失败时 toast 错误并停留在第一步', async () => {
    collectMock.mockRejectedValue(new Error('SSH 连接失败'));
    const wrapper = mountModal();
    await flushPromises();

    await inputByPlaceholder(wrapper, 'HCI 集群登录密码').setValue('hci-pass');
    await buttonByText(wrapper, '收集并预览')!.trigger('click');
    await flushPromises();

    expect(collectMock).toHaveBeenCalledWith('10.0.0.1', 'hci-pass');
    expect(showToast).toHaveBeenCalledWith('SSH 连接失败', 'error');
    expect(buttonByText(wrapper, '收集并预览')?.attributes('disabled')).toBeUndefined();
    expect(wrapper.text()).not.toContain('确认注册');
    expect(registerMock).not.toHaveBeenCalled();

    wrapper.unmount();
  });

  it('HCI 收集成功进入预览，修改字段与复选后提交注册并记录 envOps 任务', async () => {
    collectMock.mockResolvedValue(HCI_COLLECT);
    registerMock.mockResolvedValue('CLUSTER 注册完成');
    const wrapper = mountModal({ ip: '10.0.0.1', product: 'HCI' });
    await flushPromises();

    await inputByPlaceholder(wrapper, 'HCI 集群登录密码').setValue('hci-pass');
    await buttonByText(wrapper, '收集并预览')!.trigger('click');
    await flushPromises();

    expect(collectMock).toHaveBeenCalledWith('10.0.0.1', 'hci-pass');
    expect(wrapper.find('.rp-note-ok').text()).toBe(
      '✓ 收集成功：节点 3 个，VS 2 个，原始版本 V1.0-raw。下面字段可修改后提交注册。',
    );
    expect(inputByValue(wrapper, '10.0.0.1')?.exists()).toBe(true);
    expect(inputByValue(wrapper, 'V1.0')?.exists()).toBe(true);
    expect(inputByValue(wrapper, 'pwd')?.attributes('type')).toBe('password');
    expect(inputByValue(wrapper, 'ssh-pwd')?.attributes('type')).toBe('password');
    expect(inputByValue(wrapper, 'V1.0')?.attributes('type')).toBe('text');
    expect(checkboxByText(wrapper, '是否虚拟化')?.props('checked')).toBe(true);
    expect(checkboxByText(wrapper, '启用 VS')?.props('checked')).toBe(false);

    await inputByValue(wrapper, 'V1.0')!.setValue('V2.0');
    checkboxByText(wrapper, '是否虚拟化')?.vm.$emit('update:checked', false);
    checkboxByText(wrapper, '启用 VS')?.vm.$emit('update:checked', true);
    showToast.mockClear();
    await buttonByText(wrapper, '确认注册')!.trigger('click');
    await flushPromises();

    expect(registerMock).toHaveBeenCalledTimes(1);
    expect(registerMock).toHaveBeenCalledWith('CLUSTER', {
      product: 'hci',
      cluster_ip: '10.0.0.1',
      password: 'hci-pass',
      overrides: {
        cluster_ip: '10.0.0.1',
        version: 'V2.0',
        arch: 'x86_64',
        gateway: '10.0.0.254',
        netmask: '255.255.255.0',
        manage_interface: 'eth0',
        vs_interface: 'eth1',
        vxlan_interface: 'eth2',
        serial_number: 'SN-1',
        master_node: 'node-1',
        user_name: 'admin',
        password: 'pwd',
        ssh_password: 'ssh-pwd',
        language: 'zh',
        is_virtual: false,
        vs: true,
      },
    });

    const stored = storedTasks();
    expect(stored).toHaveLength(1);
    expect(stored[0].kind).toBe('rp_register');
    expect(stored[0].target).toBe('10.0.0.1');
    expect(stored[0].status).toBe('success');
    expect(stored[0].message).toBe('CLUSTER 注册完成');
    expect(envOpsTasks.value[0].status).toBe('success');
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('注册资源池完成：CLUSTER 注册完成', 'success');
    expect(wrapper.emitted('registered')).toHaveLength(1);
    expect(wrapper.emitted('close')).toHaveLength(1);

    wrapper.unmount();
  });

  it('HCI 注册失败时记录任务失败、toast 并恢复按钮', async () => {
    collectMock.mockResolvedValue(HCI_COLLECT);
    registerMock.mockRejectedValue(new Error('注册接口错误'));
    const wrapper = mountModal();
    await flushPromises();

    await inputByPlaceholder(wrapper, 'HCI 集群登录密码').setValue('hci-pass');
    await buttonByText(wrapper, '收集并预览')!.trigger('click');
    await flushPromises();
    await buttonByText(wrapper, '确认注册')!.trigger('click');
    await flushPromises();

    expect(registerMock).toHaveBeenCalledTimes(1);
    const stored = storedTasks();
    expect(stored[0].status).toBe('failed');
    expect(stored[0].message).toBe('注册接口错误');
    expect(showToast).toHaveBeenCalledWith('注册资源池失败：注册接口错误', 'error');
    expect(showToast).toHaveBeenCalledWith('注册失败: 注册接口错误', 'error');
    expect(wrapper.emitted('registered')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(buttonByText(wrapper, '确认注册')?.attributes('disabled')).toBeUndefined();

    wrapper.unmount();
  });

  it('SCP 第一步校验必填项，关联 HCI 为可选项', async () => {
    const wrapper = mountModal({ ip: '10.1.1.1', product: 'scp' });
    await flushPromises();

    expect(wrapper.find('.env-dialog-title').text()).toBe('注册到资源池 - SCP');
    expect((wrapper.find('.rp-reg input[readonly]').element as HTMLInputElement).value).toBe(
      '10.1.1.1',
    );
    expect(inputByValue(wrapper, 'admin')?.exists()).toBe(true);
    expect(inputByPlaceholder(wrapper, 'acmp 用户密码').attributes('type')).toBe('password');
    expect(inputByPlaceholder(wrapper, '如 aCMP5.8.5-2018-01-21_02:22:36').exists()).toBe(true);

    const selects = wrapper.findAllComponents(NSelect);
    expect(selects).toHaveLength(2);
    expect(selects[0].props('value')).toBe('zh');
    expect(selects[1].props('value')).toBe('free');

    await buttonByText(wrapper, '预览')!.trigger('click');
    expect(showToast).toHaveBeenCalledWith('请填写必填字段（密码/版本号）', 'error');
    expect(wrapper.text()).toContain('可选：关联纳管的 HCI 集群');

    await inputByPlaceholder(wrapper, 'acmp 用户密码').setValue('acmp-pass');
    await inputByPlaceholder(wrapper, '如 aCMP5.8.5-2018-01-21_02:22:36').setValue('aCMP5.8.5');
    showToast.mockClear();
    await buttonByText(wrapper, '预览')!.trigger('click');
    await flushPromises();

    expect(showToast).not.toHaveBeenCalledWith(
      '请至少关联一个 HCI 集群（输入 HCI IP → 查找 UUID）',
      'error',
    );
    expect(wrapper.find('.rp-note-ok').text()).toContain('预览 SCP 资源字段');
    expect(wrapper.find('.rp-uuid-list').text()).toContain('未关联任何 HCI');

    registerMock.mockResolvedValue('SCP 注册完成');
    await buttonByText(wrapper, '确认注册')!.trigger('click');
    await flushPromises();
    expect(registerMock).toHaveBeenCalledWith(
      'SCP',
      expect.objectContaining({ clusters: [] }),
    );

    wrapper.unmount();
  });

  it('SCP 查找 HCI：空 IP 提示、成功生成 chip 并去重、未找到与失败提示', async () => {
    const wrapper = mountModal({ ip: '10.1.1.1', product: 'SCP' });
    await flushPromises();

    await buttonByText(wrapper, '查找 UUID')!.trigger('click');
    expect(showToast).toHaveBeenCalledWith('请输入 HCI IP', 'error');
    expect(searchMock).not.toHaveBeenCalled();

    searchMock.mockResolvedValue({
      success: true,
      data: { _id: 'abcdef1234567890', version: 'V1', status: 'idle' },
    });
    await inputByPlaceholder(wrapper, '如 198.51.100.49').setValue('10.0.0.49');
    await buttonByText(wrapper, '查找 UUID')!.trigger('click');
    await flushPromises();

    expect(searchMock).toHaveBeenCalledWith('10.0.0.49');
    const result = wrapper.find('.rp-search-result');
    expect(result.text()).toBe('✓ 找到 HCI：abcdef1234567890 版本 V1 状态 idle');
    expect(result.classes()).toContain('rp-tone-ok');
    let chips = wrapper.findAll('.rp-chips .rp-chip');
    expect(chips).toHaveLength(1);
    expect(chips[0].text()).toContain('10.0.0.49 → abcdef12...');

    // 再次查找同一 HCI 不重复添加 chip
    await buttonByText(wrapper, '查找 UUID')!.trigger('click');
    await flushPromises();
    expect(searchMock).toHaveBeenCalledTimes(2);
    chips = wrapper.findAll('.rp-chips .rp-chip');
    expect(chips).toHaveLength(1);

    // 移除 chip
    await wrapper.find('.rp-chips .rp-chip button').trigger('click');
    expect(wrapper.findAll('.rp-chips .rp-chip')).toHaveLength(0);

    // 未找到
    searchMock.mockResolvedValue({ success: true });
    await buttonByText(wrapper, '查找 UUID')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.rp-search-result').text()).toBe('未找到该 HCI 集群，请先在资源池注册 HCI');
    expect(wrapper.find('.rp-search-result').classes()).toContain('rp-tone-error');
    expect(wrapper.findAll('.rp-chips .rp-chip')).toHaveLength(0);

    // 查找失败
    searchMock.mockRejectedValue(new Error('查询超时'));
    await buttonByText(wrapper, '查找 UUID')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.rp-search-result').text()).toBe('查找失败: 查询超时');
    expect(wrapper.find('.rp-search-result').classes()).toContain('rp-tone-error');

    wrapper.unmount();
  });

  it('SCP 搜索 HCI → 预览修改 → 确认注册，提交字段与关联 UUID', async () => {
    searchMock.mockResolvedValue({
      success: true,
      data: { _id: 'abcdef1234567890', version: 'V1', status: 'idle' },
    });
    registerMock.mockResolvedValue('SCP 注册完成');
    const wrapper = mountModal({ ip: '10.1.1.1', product: 'SCP' });
    await flushPromises();

    await inputByPlaceholder(wrapper, 'acmp 用户密码').setValue('acmp-pass');
    await inputByPlaceholder(wrapper, '如 aCMP5.8.5-2018-01-21_02:22:36').setValue('aCMP5.8.5');
    await inputByPlaceholder(wrapper, '如 198.51.100.49').setValue('10.0.0.49');
    await buttonByText(wrapper, '查找 UUID')!.trigger('click');
    await flushPromises();
    expect(wrapper.findAll('.rp-chips .rp-chip')).toHaveLength(1);

    const step1Selects = wrapper.findAllComponents(NSelect);
    step1Selects[0].vm.$emit('update:value', 'en');
    step1Selects[1].vm.$emit('update:value', 'pro');
    await buttonByText(wrapper, '预览')!.trigger('click');
    await flushPromises();

    expect(wrapper.find('.rp-note-ok').text()).toBe(
      '✓ 预览 SCP 资源字段，可修改后提交注册（category=SCP）。关联 HCI UUID 列表只读。',
    );
    expect(inputByValue(wrapper, '10.1.1.1')?.exists()).toBe(true);
    expect(inputByValue(wrapper, 'admin')?.exists()).toBe(true);
    expect(inputByValue(wrapper, 'acmp-pass')?.exists()).toBe(true);
    expect(inputByValue(wrapper, 'acmp-pass')?.attributes('type')).toBe('password');
    expect(inputByValue(wrapper, 'admin')?.attributes('type')).toBe('text');
    expect(inputByValue(wrapper, 'aCMP5.8.5')?.exists()).toBe(true);
    expect(wrapper.findAll('.rp-uuid-item')).toHaveLength(1);
    expect(wrapper.find('.rp-uuid-list').text()).toContain('abcdef1234567890');
    const step2Selects = wrapper.findAllComponents(NSelect);
    expect(step2Selects).toHaveLength(2);
    expect(step2Selects[0].props('value')).toBe('en');
    expect(step2Selects[1].props('value')).toBe('pro');

    await inputByValue(wrapper, 'aCMP5.8.5')!.setValue('aCMP5.8.6');
    showToast.mockClear();
    await buttonByText(wrapper, '确认注册')!.trigger('click');
    await flushPromises();

    expect(registerMock).toHaveBeenCalledTimes(1);
    expect(registerMock).toHaveBeenCalledWith('SCP', {
      ip: '10.1.1.1',
      user_name: 'admin',
      password: 'acmp-pass',
      version: 'aCMP5.8.6',
      language: 'en',
      serial_number: 'pro',
      clusters: ['abcdef1234567890'],
    });

    const stored = storedTasks();
    expect(stored).toHaveLength(1);
    expect(stored[0].kind).toBe('rp_register');
    expect(stored[0].target).toBe('10.1.1.1');
    expect(stored[0].status).toBe('success');
    expect(stored[0].message).toBe('SCP 注册完成');
    expect(showToast).toHaveBeenCalledTimes(1);
    expect(showToast).toHaveBeenCalledWith('注册资源池完成：SCP 注册完成', 'success');
    expect(wrapper.emitted('registered')).toHaveLength(1);
    expect(wrapper.emitted('close')).toHaveLength(1);

    wrapper.unmount();
  });

  it('提交注册途中关闭并重开，旧成功响应只收尾任务、不再 emit registered/close', async () => {
    let resolveRegister: (value: string) => void = () => {};
    const pending = new Promise<string>((resolve) => {
      resolveRegister = resolve;
    });
    collectMock.mockResolvedValue(HCI_COLLECT);
    registerMock.mockImplementation(() => pending);
    const wrapper = mountModal({ ip: '10.0.0.1', product: 'HCI' });
    await flushPromises();

    await inputByPlaceholder(wrapper, 'HCI 集群登录密码').setValue('hci-pass');
    await buttonByText(wrapper, '收集并预览')!.trigger('click');
    await flushPromises();
    await buttonByText(wrapper, '确认注册')!.trigger('click');
    await flushPromises();
    expect(registerMock).toHaveBeenCalledTimes(1);

    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true, ip: '10.0.0.2' });
    await flushPromises();

    resolveRegister('CLUSTER 注册完成');
    await flushPromises();

    const stored = storedTasks();
    expect(stored).toHaveLength(1);
    expect(stored[0].target).toBe('10.0.0.1');
    expect(stored[0].status).toBe('success');
    expect(stored[0].message).toBe('CLUSTER 注册完成');
    expect(wrapper.emitted('registered')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(wrapper.find('.rp-note-ok').exists()).toBe(false);
    expect(buttonByText(wrapper, '收集并预览')).toBeTruthy();
    expect(buttonByText(wrapper, '确认注册')).toBeUndefined();

    wrapper.unmount();
  });

  it('提交注册途中关闭并重开，旧失败响应不再向新会话 toast', async () => {
    let rejectRegister: (reason?: unknown) => void = () => {};
    const pending = new Promise<string>((_, reject) => {
      rejectRegister = reject;
    });
    collectMock.mockResolvedValue(HCI_COLLECT);
    registerMock.mockImplementation(() => pending);
    const wrapper = mountModal({ ip: '10.0.0.1', product: 'HCI' });
    await flushPromises();

    await inputByPlaceholder(wrapper, 'HCI 集群登录密码').setValue('hci-pass');
    await buttonByText(wrapper, '收集并预览')!.trigger('click');
    await flushPromises();
    await buttonByText(wrapper, '确认注册')!.trigger('click');
    await flushPromises();

    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true, ip: '10.0.0.2' });
    await flushPromises();

    rejectRegister(new Error('注册超时'));
    await flushPromises();

    const stored = storedTasks();
    expect(stored).toHaveLength(1);
    expect(stored[0].target).toBe('10.0.0.1');
    expect(stored[0].status).toBe('failed');
    expect(stored[0].message).toBe('注册超时');
    expect(showToast).not.toHaveBeenCalledWith('注册失败: 注册超时', 'error');
    expect(wrapper.emitted('registered')).toBeUndefined();
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(wrapper.find('.rp-note-ok').exists()).toBe(false);
    expect(buttonByText(wrapper, '收集并预览')).toBeTruthy();

    wrapper.unmount();
  });

  it('关闭后再次打开回到第一步并清空已填内容', async () => {
    collectMock.mockResolvedValue(HCI_COLLECT);
    const wrapper = mountModal();
    await flushPromises();

    await inputByPlaceholder(wrapper, 'HCI 集群登录密码').setValue('hci-pass');
    await buttonByText(wrapper, '收集并预览')!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.rp-note-ok').exists()).toBe(true);
    expect(buttonByText(wrapper, '确认注册')).toBeTruthy();

    await wrapper.setProps({ open: false });
    await flushPromises();
    await wrapper.setProps({ open: true });
    await flushPromises();

    expect(wrapper.find('.rp-note-ok').exists()).toBe(false);
    expect(buttonByText(wrapper, '确认注册')).toBeUndefined();
    expect(buttonByText(wrapper, '收集并预览')).toBeTruthy();
    expect(inputByPlaceholder(wrapper, 'HCI 集群登录密码').element as HTMLInputElement).toHaveProperty(
      'value',
      '',
    );
    expect(collectMock).toHaveBeenCalledTimes(1);

    wrapper.unmount();
  });
});
