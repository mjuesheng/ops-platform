import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import type { ProductTypeOption } from '../../api/monitor';

interface CustomEnvDialogVm {
  open: (options?: { clusterIp?: string; lockClusterIp?: boolean }) => Promise<void>;
}

interface ButtonStubProps {
  size?: string;
  type?: string;
  loading?: boolean;
  disabled?: boolean;
  secondary?: boolean;
  ghost?: boolean;
  block?: boolean;
  attrType?: string;
}

const messageMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const api = vi.hoisted(() => ({
  createCustomEnvEnv: vi.fn(),
  getMonitorProductTypes: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'loading', 'disabled', 'secondary', 'ghost', 'block', 'attrType'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              type: 'button',
              disabled: Boolean((props as ButtonStubProps).disabled),
              onClick: () => emit('click'),
            },
            [slots.icon?.(), slots.default?.()],
          );
      },
    }),
    NModal: defineComponent({
      props: ['show', 'preset', 'title'],
      emits: ['update:show'],
      setup(props, { slots }) {
        return () =>
          h(
            'div',
            {
              class: 'n-modal-stub',
              'data-show': String(Boolean(props.show)),
              'data-title': String(props.title ?? ''),
            },
            [slots.default?.()],
          );
      },
    }),
    useMessage: () => messageMock,
  };
});

vi.mock('../../api/monitor', () => api);

import CustomEnvDialog from './CustomEnvDialog.vue';
import {
  clearPendingSshPassword,
  setPendingSshPassword,
  takePendingSshPassword,
} from './customEnvTransfer';

const PRODUCT_TYPES: ProductTypeOption[] = [
  { value: 'hci', label: 'HCI', ssh_user: 'root', ssh_port: 22 },
  { value: 'scp', label: 'SCP', ssh_user: 'sysadm', ssh_port: 22345 },
];

const routerGo = vi.fn();
const originalConsoleRouter = (window as unknown as { ConsoleRouter?: unknown }).ConsoleRouter;

async function openDialog(wrapper: VueWrapper): Promise<void> {
  await (wrapper.vm as unknown as CustomEnvDialogVm).open();
  await flushPromises();
}

function inputValue(wrapper: VueWrapper, selector: string): string {
  return (wrapper.find(selector).element as HTMLInputElement).value;
}

async function fillRequired(wrapper: VueWrapper): Promise<void> {
  await wrapper.find('#custom-env-cluster-ip').setValue('10.0.0.9');
  await wrapper.find('#custom-env-node-ips').setValue('10.0.0.9, 10.0.0.10');
  await wrapper.find('#custom-env-ssh-password').setValue('secret');
}

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  clearPendingSshPassword();
  window.ConsoleRouter = { go: routerGo, replaceTab: vi.fn() };
  api.getMonitorProductTypes.mockResolvedValue({ code: 0, data: PRODUCT_TYPES });
  api.createCustomEnvEnv.mockResolvedValue({ code: 0, msg: '自定义环境添加成功' });
});

afterEach(() => {
  sessionStorage.clear();
  clearPendingSshPassword();
  const target = window as unknown as Record<string, unknown>;
  if (originalConsoleRouter === undefined) delete target.ConsoleRouter;
  else target.ConsoleRouter = originalConsoleRouter;
});

describe('CustomEnvDialog · 添加自定义环境', () => {
  it('open() 加载产品类型并默认选中第一个产品及对应 SSH 默认值，弹窗显示', async () => {
    const w = mount(CustomEnvDialog);
    expect(w.find('.n-modal-stub').attributes('data-show')).toBe('false');

    await openDialog(w);
    expect(api.getMonitorProductTypes).toHaveBeenCalledTimes(1);
    expect(w.find('.n-modal-stub').attributes('data-show')).toBe('true');
    expect(w.find('.n-modal-stub').attributes('data-title')).toBe('添加自定义环境');
    expect(w.findAll('#custom-env-product-select option').map((o) => o.text())).toEqual(['HCI', 'SCP']);
    expect(inputValue(w, '#custom-env-ssh-user')).toBe('root');
    expect(inputValue(w, '#custom-env-ssh-port')).toBe('22');
    expect(inputValue(w, '#custom-env-monitor-port')).toBe('9100');
    expect(inputValue(w, '#custom-env-process-port')).toBe('9256');
    w.unmount();
  });

  it('open() 传入集群 IP 与锁定时预填并只读，再次打开取消锁定', async () => {
    const w = mount(CustomEnvDialog);
    await (w.vm as unknown as CustomEnvDialogVm).open({ clusterIp: '10.0.0.5', lockClusterIp: true });
    await flushPromises();
    const locked = w.find('#custom-env-cluster-ip').element as HTMLInputElement;
    expect(locked.value).toBe('10.0.0.5');
    expect(locked.readOnly).toBe(true);

    await (w.vm as unknown as CustomEnvDialogVm).open({ clusterIp: '10.0.0.6' });
    await flushPromises();
    const unlocked = w.find('#custom-env-cluster-ip').element as HTMLInputElement;
    expect(unlocked.value).toBe('10.0.0.6');
    expect(unlocked.readOnly).toBe(false);
    w.unmount();
  });

  it('切换产品类型时自动填充对应的 ssh_user 与 ssh_port', async () => {
    const w = mount(CustomEnvDialog);
    await openDialog(w);

    await w.find('#custom-env-product-select').setValue('scp');
    expect(inputValue(w, '#custom-env-ssh-user')).toBe('sysadm');
    expect(inputValue(w, '#custom-env-ssh-port')).toBe('22345');

    await w.find('#custom-env-product-select').setValue('hci');
    expect(inputValue(w, '#custom-env-ssh-user')).toBe('root');
    expect(inputValue(w, '#custom-env-ssh-port')).toBe('22');
    w.unmount();
  });

  it('提交表单校验必填项：缺集群 IP、节点或 SSH 密码时提示且不调用接口', async () => {
    const w = mount(CustomEnvDialog);
    await openDialog(w);

    await w.find('#custom-env-form').trigger('submit');
    expect(messageMock.warning).toHaveBeenCalledWith('请填写完整的自定义环境信息');
    expect(api.createCustomEnvEnv).not.toHaveBeenCalled();

    await w.find('#custom-env-cluster-ip').setValue('10.0.0.1');
    await w.find('#custom-env-node-ips').setValue('10.0.0.1');
    await w.find('#custom-env-form').trigger('submit');
    expect(messageMock.warning).toHaveBeenCalledTimes(2);
    expect(api.createCustomEnvEnv).not.toHaveBeenCalled();
    w.unmount();
  });

  it('配置监控进程：校验集群 IP 与节点列表，写入 sessionStorage 并跳转监控进程页', async () => {
    const w = mount(CustomEnvDialog);
    await openDialog(w);

    const triggerConfig = async (): Promise<void> => {
      const button = w.findAll('button').find((b) => b.text() === '配置监控进程');
      expect(button).toBeTruthy();
      await button!.trigger('click');
    };

    await triggerConfig();
    expect(messageMock.warning).toHaveBeenCalledWith('请先填写集群IP');
    expect(routerGo).not.toHaveBeenCalled();

    await w.find('#custom-env-cluster-ip').setValue('10.0.0.1');
    await triggerConfig();
    expect(messageMock.warning).toHaveBeenCalledWith('请先填写节点IP列表');

    await w.find('#custom-env-node-ips').setValue('10.0.0.1, 10.0.0.2');
    await w.find('#custom-env-ssh-password').setValue('secret');
    await w.find('#custom-env-monitor-port').setValue('9200');
    await w.find('#custom-env-process-port').setValue('9300');
    await triggerConfig();

    expect(JSON.parse(sessionStorage.getItem('customEnvData') ?? 'null')).toEqual({
      cluster_ip: '10.0.0.1',
      product: 'hci',
      nodes: [
        { nodeIp: '10.0.0.1', ssh_user: 'root', ssh_port: 22 },
        { nodeIp: '10.0.0.2', ssh_user: 'root', ssh_port: 22 },
      ],
      monitor_port: 9200,
      process_port: 9300,
    });
    const storedRaw = sessionStorage.getItem('customEnvData') ?? '';
    expect(storedRaw).not.toContain('ssh_password');
    expect(storedRaw).not.toContain('secret');
    expect(takePendingSshPassword()).toBe('secret');
    expect(takePendingSshPassword()).toBe('');
    expect(routerGo).toHaveBeenCalledWith('monitor-processes', {
      clusterIp: '10.0.0.1',
      isCustomEnv: 'true',
    });
    expect(w.find('.n-modal-stub').attributes('data-show')).toBe('false');
    w.unmount();
  });

  it('提交成功：调用 createCustomEnvEnv 参数正确、toast 提示并触发 saved 事件', async () => {
    api.createCustomEnvEnv.mockResolvedValue({ code: 0, msg: '自定义环境已添加' });
    const w = mount(CustomEnvDialog);
    await openDialog(w);
    await fillRequired(w);
    await w.find('#custom-env-monitor-port').setValue('9101');
    await w.find('#custom-env-process-port').setValue('9257');

    await w.find('#custom-env-form').trigger('submit');
    await flushPromises();

    expect(api.createCustomEnvEnv).toHaveBeenCalledWith({
      cluster_ip: '10.0.0.9',
      product: 'hci',
      nodes: [
        { nodeIp: '10.0.0.9', ssh_user: 'root', ssh_port: 22, ssh_password: 'secret' },
        { nodeIp: '10.0.0.10', ssh_user: 'root', ssh_port: 22, ssh_password: 'secret' },
      ],
      monitor_port: 9101,
      monitor_processes: '',
    });
    expect(messageMock.success).toHaveBeenCalledWith('自定义环境已添加');
    expect(w.emitted('saved')).toHaveLength(1);
    expect(w.find('.n-modal-stub').attributes('data-show')).toBe('false');
    w.unmount();
  });

  it('提交失败或异常时 toast 错误、保持打开且不触发 saved', async () => {
    api.createCustomEnvEnv.mockResolvedValue({ code: 1, msg: '环境已存在' });
    const w = mount(CustomEnvDialog);
    await openDialog(w);
    await fillRequired(w);

    await w.find('#custom-env-form').trigger('submit');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('环境已存在');
    expect(w.emitted('saved')).toBeUndefined();
    expect(w.find('.n-modal-stub').attributes('data-show')).toBe('true');

    api.createCustomEnvEnv.mockRejectedValue(new Error('网络错误'));
    await w.find('#custom-env-form').trigger('submit');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('添加失败: 网络错误');
    expect(w.emitted('saved')).toBeUndefined();
    w.unmount();
  });

  it('点击取消关闭弹窗且不触发 saved 事件', async () => {
    const w = mount(CustomEnvDialog);
    await openDialog(w);

    const cancel = w.findAll('button').find((b) => b.text() === '取消');
    expect(cancel).toBeTruthy();
    await cancel!.trigger('click');
    expect(w.find('.n-modal-stub').attributes('data-show')).toBe('false');
    expect(w.emitted('saved')).toBeUndefined();
    expect(api.createCustomEnvEnv).not.toHaveBeenCalled();
    w.unmount();
  });

  it('点击取消清理内存暂存的 SSH 密码', async () => {
    const w = mount(CustomEnvDialog);
    await openDialog(w);
    setPendingSshPassword('secret');
    const cancel = w.findAll('button').find((b) => b.text() === '取消');
    await cancel!.trigger('click');
    expect(takePendingSshPassword()).toBe('');
    w.unmount();
  });
});
