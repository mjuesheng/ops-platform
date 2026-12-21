import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, enableAutoUnmount } from '@vue/test-utils';
import InventoryPanel from './InventoryPanel.vue';
import type { Environment, Overview } from './types';

enableAutoUnmount(afterEach);

interface ConfirmOptions {
  title?: string;
  content?: string;
  positiveText?: string;
  negativeText?: string;
  onPositiveClick?: () => void | Promise<void>;
}

const messageMock = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

const dialogMock = vi.hoisted(() => ({
  warning: vi.fn<(options: ConfirmOptions) => void>(),
}));

const api = vi.hoisted(() => ({
  getMonitorInventory: vi.fn(),
  submitMonitorOnboarding: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NAlert: defineComponent({
      props: ['type'],
      setup: (_props, { slots }) => () => h('div', { class: 'n-alert-stub' }, slots.default?.()),
    }),
    NButton: defineComponent({
      props: ['size', 'type', 'loading', 'disabled'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              type: 'button',
              class: 'n-button-stub',
              'data-loading': String(Boolean(props.loading)),
              'data-type': props.type ?? '',
              disabled: Boolean(props.disabled),
              onClick: () => emit('click'),
            },
            slots.default?.(),
          );
      },
    }),
    NEmpty: defineComponent({
      props: ['description'],
      setup: (props) => () => h('div', { class: 'n-empty-stub' }, props.description),
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    NDataTable: defineComponent({
      inheritAttrs: false,
      props: ['columns', 'data', 'rowKey', 'striped', 'size'],
      setup(props, { attrs }) {
        return () => {
          const columns = (props.columns ?? []) as Array<{
            key?: string;
            title?: string;
            render?: (row: Environment) => unknown;
          }>;
          const rows = (props.data ?? []) as Environment[];
          return h('table', { class: ['n-data-table-stub', attrs.class] }, [
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                columns.map((column) => h('th', { key: column.key ?? '' }, column.title ?? '')),
              ),
            ),
            h(
              'tbody',
              {},
              rows.map((row) =>
                h(
                  'tr',
                  { key: row.id },
                  columns.map((column) => {
                    const cell =
                      typeof column.render === 'function' ? column.render(row) : row[column.key as keyof Environment];
                    return h(
                      'td',
                      { key: `${row.id}-${column.key ?? ''}` },
                      typeof cell === 'string' || typeof cell === 'number' ? String(cell) : (cell as never),
                    );
                  }),
                ),
              ),
            ),
          ]);
        };
      },
    }),
    NTag: defineComponent({
      inheritAttrs: false,
      props: ['size', 'type'],
      setup: (props, { slots, attrs }) => () =>
        h(
          'span',
          { class: ['n-tag-stub', `tag-${props.type ?? 'default'}`, attrs.class], 'data-health': attrs['data-health'] },
          slots.default?.(),
        ),
    }),
    useMessage: () => messageMock,
    useDialog: () => dialogMock,
  };
});

vi.mock('../../api/monitoring', () => api);

function makeEnv(overrides: Partial<Environment> = {}): Environment {
  return {
    id: 1,
    env_key: 'env-1',
    cluster_ip: '192.0.2.1',
    configured: true,
    bound: true,
    monitored: true,
    nodes: ['192.0.2.1'],
    remote_status: 'node 1/1 · process 1/1',
    collectors: ['node', 'process'],
    components: ['node', 'process'],
    health: 'ok',
    health_detail: '',
    candidates: [],
    ...overrides,
  };
}

function makeOverview(items: Environment[], overrides: Partial<Overview> = {}): Overview {
  return {
    items,
    attempts: [],
    can_write: true,
    upstream_available: true,
    connection_error: '',
    console_url: '',
    ...overrides,
  };
}

describe('InventoryPanel 接入清单', () => {
  beforeEach(() => {
    api.getMonitorInventory.mockReset();
    api.submitMonitorOnboarding.mockReset();
    messageMock.success.mockReset();
    messageMock.error.mockReset();
    dialogMock.warning.mockReset();
    (window as unknown as { PlatformProduct: unknown }).PlatformProduct = {
      current: () => 'hci',
    };
  });

  afterEach(() => {
    delete (window as unknown as { PlatformProduct?: unknown }).PlatformProduct;
  });

  it('刷新清单展示健康状态与异常环境操作，正常环境保留原有入口', async () => {
    api.getMonitorInventory.mockResolvedValue(
      makeOverview([
        makeEnv({ id: 1, env_key: 'env-ok' }),
        makeEnv({
          id: 2,
          env_key: 'env-bad',
          cluster_ip: '192.0.2.2',
          health: 'abnormal',
          health_detail: '采集目标不可达：192.0.2.2:9256',
        }),
        makeEnv({
          id: 3,
          env_key: 'env-unmonitored',
          cluster_ip: '192.0.2.3',
          bound: false,
          monitored: false,
          nodes: [],
          collectors: [],
          health: 'unmonitored',
        }),
      ]),
    );
    const w = mount(InventoryPanel);
    await flushPromises();

    expect(api.getMonitorInventory).toHaveBeenCalledWith('hci', expect.anything());
    const text = w.text();
    expect(text).toContain('每次刷新清单会检查各已接入环境的监控采集目标');
    expect(text).toContain('正常');
    expect(text).toContain('异常');
    expect(text).toContain('采集目标不可达：192.0.2.2:9256');
    expect(text).toContain('未接入');
    const rows = w.findAll('tbody tr');
    expect(rows).toHaveLength(3);
    expect(rows[0].find('.env-open-btn').text()).toBe('查看接入');
    expect(rows[1].findAll('.n-button-stub').map((b) => b.text())).toEqual(['重新接入', '清除']);
    expect(rows[1].find('.inventory-health-tag').attributes('data-health')).toBe('abnormal');
    expect(rows[2].find('.env-open-btn').text()).toBe('接入监控');
  });

  it('异常环境重新接入：确认后提交 onboard 并沿用原采集组件，派发刷新事件', async () => {
    api.getMonitorInventory.mockResolvedValue(
      makeOverview([
        makeEnv({
          id: 2,
          env_key: 'env-bad',
          health: 'abnormal',
          health_detail: '采集目标不可达：192.0.2.1:9100',
          components: ['node'],
        }),
      ]),
    );
    api.submitMonitorOnboarding.mockResolvedValue({ attempt_id: 'a-1' });
    const w = mount(InventoryPanel);
    await flushPromises();

    await w.find('.env-reconnect-btn').trigger('click');
    expect(dialogMock.warning).toHaveBeenCalledTimes(1);
    const options = dialogMock.warning.mock.calls[0][0];
    expect(options.title).toBe('重新接入监控');
    expect(options.content).toContain('确认重新接入 env-bad（192.0.2.1）');
    expect(options.positiveText).toBe('重新接入');

    await options.onPositiveClick?.();
    await flushPromises();
    expect(api.submitMonitorOnboarding).toHaveBeenCalledWith('hci', 'onboard', {
      env_id: 2,
      components: ['node'],
    });
    expect(messageMock.success).toHaveBeenCalledWith('已提交重新接入：env-bad');
    expect(api.getMonitorInventory).toHaveBeenCalledTimes(2);
  });

  it('异常环境清除：确认后提交 unlink，提示采集器保留', async () => {
    api.getMonitorInventory.mockResolvedValue(
      makeOverview([
        makeEnv({ id: 2, env_key: 'env-bad', health: 'abnormal', health_detail: '采集目标不可达：192.0.2.1:9100' }),
      ]),
    );
    api.submitMonitorOnboarding.mockResolvedValue({ attempt_id: 'a-2' });
    const w = mount(InventoryPanel);
    await flushPromises();

    await w.find('.env-clear-btn').trigger('click');
    const options = dialogMock.warning.mock.calls[0][0];
    expect(options.title).toBe('清除监控接入');
    expect(options.content).toContain('设备上的采集器保留');
    await options.onPositiveClick?.();
    await flushPromises();
    expect(api.submitMonitorOnboarding).toHaveBeenCalledWith('hci', 'unlink', { env_id: 2 });
    expect(messageMock.success).toHaveBeenCalledWith('已提交清除：env-bad');
  });

  it('无写权限时重新接入/清除按钮禁用，不触发提交', async () => {
    api.getMonitorInventory.mockResolvedValue(
      makeOverview(
        [makeEnv({ id: 2, env_key: 'env-bad', health: 'abnormal', health_detail: '采集目标不可达：192.0.2.1:9100' })],
        { can_write: false },
      ),
    );
    const w = mount(InventoryPanel);
    await flushPromises();

    const buttons = w.findAll('tbody .n-button-stub');
    expect(buttons.map((b) => b.text())).toEqual(['重新接入', '清除']);
    expect(buttons.every((b) => b.attributes('disabled') !== undefined)).toBe(true);
    await buttons[0].trigger('click');
    expect(dialogMock.warning).not.toHaveBeenCalled();
  });

  it('提交失败提示错误信息', async () => {
    api.getMonitorInventory.mockResolvedValue(
      makeOverview([makeEnv({ id: 2, env_key: 'env-bad', health: 'abnormal', health_detail: '采集目标不可达：192.0.2.1:9100' })]),
    );
    api.submitMonitorOnboarding.mockRejectedValue(new Error('此环境已有接入操作'));
    const w = mount(InventoryPanel);
    await flushPromises();

    await w.find('.env-reconnect-btn').trigger('click');
    await dialogMock.warning.mock.calls[0][0].onPositiveClick?.();
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('重新接入失败：此环境已有接入操作');
  });

  it('未选择产品时提示选择具体产品，不请求清单', async () => {
    (window as unknown as { PlatformProduct: unknown }).PlatformProduct = { current: () => '' };
    const w = mount(InventoryPanel);
    await flushPromises();
    expect(w.text()).toContain('选择具体产品后可查看接入环境');
    expect(api.getMonitorInventory).not.toHaveBeenCalled();
  });
});
