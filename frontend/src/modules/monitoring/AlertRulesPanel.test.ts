import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'loading', 'disabled', 'secondary', 'primary'],
      emits: ['click'],
      setup(props, { slots, emit }) {
        return () =>
          h(
            'button',
            {
              class: 'n-button-stub',
              disabled: Boolean(props.disabled),
              onClick: () => {
                if (!props.disabled) emit('click');
              },
            },
            [slots.icon?.(), slots.default?.()],
          );
      },
    }),
    NDataTable: defineComponent({
      props: ['columns', 'data', 'rowProps', 'bordered', 'singleLine', 'size'],
      setup(props) {
        return () =>
          h('table', { class: 'n-data-table-stub' }, [
            h(
              'thead',
              {},
              (props.columns || []).map((column: { title?: string }) =>
                h('th', {}, column.title),
              ),
            ),
            h(
              'tbody',
              {},
              (props.data || []).map((row: Record<string, unknown>) => {
                const extra =
                  typeof props.rowProps === 'function'
                    ? props.rowProps(row)
                    : {};
                return h(
                  'tr',
                  { class: (extra as { class?: string })?.class || '' },
                  (props.columns || []).map(
                    (column: {
                      key?: string;
                      render?: (row: Record<string, unknown>) => string | ReturnType<typeof h> | undefined;
                    }) =>
                      h(
                        'td',
                        {},
                        typeof column.render === 'function'
                          ? column.render(row)
                          : String(row[column.key || ''] ?? ''),
                      ),
                  ),
                );
              }),
            ),
          ]);
      },
    }),
    NInputNumber: defineComponent({
      props: ['value', 'min', 'max', 'step', 'size', 'showButton', 'disabled'],
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h('input', {
            class: 'n-input-number-stub',
            type: 'number',
            value: props.value ?? '',
            disabled: Boolean(props.disabled),
            onInput: (event: Event) => {
              const raw = (event.target as HTMLInputElement).value;
              emit('update:value', raw === '' ? null : Number(raw));
            },
          });
      },
    }),
    NSelect: defineComponent({
      props: ['value', 'options', 'size', 'disabled'],
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h(
            'select',
            {
              class: 'n-select-stub',
              value: props.value,
              disabled: Boolean(props.disabled),
              onChange: (event: Event) => {
                emit('update:value', (event.target as HTMLSelectElement).value);
              },
            },
            (props.options || []).map((option: { label: string; value: string }) =>
              h('option', { value: option.value }, option.label),
            ),
          );
      },
    }),
    NSwitch: defineComponent({
      props: ['value', 'size', 'disabled'],
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h('button', {
            class: 'n-switch-stub',
            'data-value': String(Boolean(props.value)),
            disabled: Boolean(props.disabled),
            onClick: () => {
              if (!props.disabled) emit('update:value', !props.value);
            },
          });
      },
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
    NTag: defineComponent({
      props: ['type', 'size', 'bordered'],
      setup(props, { slots }) {
        return () =>
          h('span', { class: 'n-tag-stub', 'data-type': props.type }, slots.default?.());
      },
    }),
    NAlert: defineComponent({
      props: ['type', 'showIcon', 'title', 'bordered', 'closable'],
      setup(props, { slots }) {
        return () =>
          h(
            'div',
            {
              class: 'n-alert-stub',
              'data-type': props.type,
              role: 'alert',
            },
            [props.title, slots.default?.()],
          );
      },
    }),
    useMessage: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }),
  };
});

import AlertRulesPanel from './AlertRulesPanel.vue';
import type { AlertRuleUpdate, AlertRulesResponse } from './types';

const VIEW: AlertRulesResponse = {
  rules: [
    {
      key: 'node_down',
      title: '主机采集不可达',
      category: '主机',
      description: '节点主机采集器（9100/9254 端口）连续 1 分钟不可达',
      enabled: true,
      threshold: null,
      threshold_min: null,
      threshold_max: null,
      threshold_unit: '',
      severity: 'critical',
      duration: '1m',
      default_threshold: null,
      default_severity: 'critical',
      default_duration: '1m',
    },
    {
      key: 'node_cpu_high',
      title: '主机 CPU 使用率过高',
      category: '主机',
      description: '主机 CPU 使用率持续超过阈值',
      enabled: true,
      threshold: 85,
      threshold_min: 1,
      threshold_max: 100,
      threshold_unit: '%',
      severity: 'warning',
      duration: '5m',
      default_threshold: 85,
      default_severity: 'warning',
      default_duration: '5m',
    },
  ],
  updated_by: 'admin',
  updated_at: '2026-01-01T00:00:00Z',
  rules_file: '/usr/local/prometheus/rules/ops-platform.yml',
  can_edit: true,
  applied: true,
  apply_error: '',
};

let fetchMock: ReturnType<typeof vi.fn>;

function response(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: async () => body });
}

function setupFetch(options: { view?: AlertRulesResponse; failGet?: boolean; failPut?: boolean; applied?: boolean } = {}) {
  const requests: { url: string; method: string; body?: unknown }[] = [];
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const method = init?.method || 'GET';
    const body =
      typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    requests.push({ url, method, body });
    if (method === 'PUT') {
      if (options.failPut) return response({ error: '保存告警规则失败' }, false, 500);
      const rules = ((body as { rules: AlertRuleUpdate[] }).rules).map((item) => {
        const base = (options.view || VIEW).rules.find((rule) => rule.key === item.key)!;
        return { ...base, ...item };
      });
      return response({
        ...(options.view || VIEW),
        rules,
        applied: options.applied !== false,
        apply_error: options.applied === false ? 'invalid rule file' : '',
      });
    }
    if (options.failGet) return response({ error: '读取告警规则失败' }, false, 500);
    return response(options.view || VIEW);
  });
  vi.stubGlobal('fetch', fetchMock);
  return requests;
}

beforeEach(() => {
  setupFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AlertRulesPanel · 告警规则配置', () => {
  it('加载规则并渲染开关、阈值、时长与级别，发出 loaded 统计', async () => {
    const w = mount(AlertRulesPanel);
    await flushPromises();

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/platform-monitor/alert-rules',
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(w.text()).toContain('告警规则配置');
    expect(w.text()).toContain('已启用 2 / 共 2 条');
    expect(w.text()).toContain('主机采集不可达');
    expect(w.text()).toContain('固定条件');
    expect(w.text()).toContain('主机 CPU 使用率过高');
    expect(w.emitted('loaded')?.[0]).toEqual([{ enabled: 2, total: 2 }]);
    expect(w.findAll('.n-switch-stub')).toHaveLength(2);
    expect(w.find('.n-input-number-stub').exists()).toBe(true);
    expect(w.find('.alert-rule-row--off').exists()).toBe(false);
    w.unmount();
  });

  it('非管理员只读：控件禁用并显示只读提示', async () => {
    setupFetch({ view: { ...VIEW, can_edit: false } });
    const w = mount(AlertRulesPanel);
    await flushPromises();

    expect(w.text()).toContain('仅平台管理员可修改告警规则，当前为只读视图。');
    expect(w.find('.alert-rules-readonly').attributes('data-type')).toBe('warning');
    expect(
      w.findAll('.n-switch-stub').every((node) => node.attributes('disabled') !== undefined),
    ).toBe(true);
    expect(w.find('.n-input-number-stub').attributes('disabled')).toBeDefined();
    const saveButton = w.findAll('button').find((b) => b.text().includes('保存配置'));
    expect(saveButton?.attributes('disabled')).toBeDefined();
    w.unmount();
  });

  it('修改阈值与开关后保存，提交完整规则并显示生效提示', async () => {
    const requests = setupFetch();
    const w = mount(AlertRulesPanel);
    await flushPromises();

    const input = w.find('.n-input-number-stub');
    await input.setValue('90');
    const switches = w.findAll('.n-switch-stub');
    await switches[1].trigger('click');
    expect(w.find('.alert-rule-row--off').exists()).toBe(true);

    const saveButton = w.findAll('button').find((b) => b.text().includes('保存配置'));
    expect(saveButton?.attributes('disabled')).toBeUndefined();
    await saveButton!.trigger('click');
    await flushPromises();

    const put = requests.find((request) => request.method === 'PUT');
    expect(put?.url).toBe('/api/platform-monitor/alert-rules');
    expect(put?.body).toEqual({
      rules: [
        { key: 'node_down', enabled: true, threshold: null, severity: 'critical', duration: '1m' },
        { key: 'node_cpu_high', enabled: false, threshold: 90, severity: 'warning', duration: '5m' },
      ],
    });
    expect(w.text()).toContain('已保存并生效');
    expect(w.find('.alert-rules-feedback').attributes('data-type')).toBe('success');
    expect(w.emitted('saved')?.[0]).toEqual([{ enabled: 1, total: 2 }]);
    expect(w.findAll('button').find((b) => b.text().includes('保存配置'))?.attributes('disabled')).toBeDefined();
    w.unmount();
  });

  it('阈值超出范围时显示错误并禁用保存', async () => {
    setupFetch();
    const w = mount(AlertRulesPanel);
    await flushPromises();

    await w.find('.n-input-number-stub').setValue('120');
    expect(w.text()).toContain('主机 CPU 使用率过高');
    expect(w.text()).toContain('阈值需在 1~100 之间');
    const saveButton = w.findAll('button').find((b) => b.text().includes('保存配置'));
    expect(saveButton?.attributes('disabled')).toBeDefined();
    w.unmount();
  });

  it('恢复默认后阈值与开关回到默认值，保存默认配置', async () => {
    const view: AlertRulesResponse = {
      ...VIEW,
      rules: VIEW.rules.map((rule) =>
        rule.key === 'node_cpu_high'
          ? { ...rule, enabled: false, threshold: 95, severity: 'critical', duration: '15m' }
          : rule,
      ),
    };
    const requests = setupFetch({ view });
    const w = mount(AlertRulesPanel);
    await flushPromises();

    await w.findAll('button').find((b) => b.text().includes('恢复默认'))!.trigger('click');
    expect(w.find('.alert-rule-row--off').exists()).toBe(false);
    const saveButton = w.findAll('button').find((b) => b.text().includes('保存配置'));
    expect(saveButton?.attributes('disabled')).toBeUndefined();
    await saveButton!.trigger('click');
    await flushPromises();
    const put = requests.find((request) => request.method === 'PUT');
    expect(put?.body).toEqual({
      rules: [
        { key: 'node_down', enabled: true, threshold: null, severity: 'critical', duration: '1m' },
        { key: 'node_cpu_high', enabled: true, threshold: 85, severity: 'warning', duration: '5m' },
      ],
    });
    w.unmount();
  });

  it('保存失败时显示错误并保留修改状态', async () => {
    setupFetch({ failPut: true });
    const w = mount(AlertRulesPanel);
    await flushPromises();

    await w.find('.n-input-number-stub').setValue('90');
    await w.findAll('button').find((b) => b.text().includes('保存配置'))!.trigger('click');
    await flushPromises();

    expect(w.text()).toContain('保存告警规则失败');
    expect(w.find('.alert-rules-feedback').attributes('data-type')).toBe('error');
    expect(w.findAll('button').find((b) => b.text().includes('保存配置'))?.attributes('disabled')).toBeUndefined();
    w.unmount();
  });

  it('保存成功但 Prometheus 重载失败时提示已保存未生效', async () => {
    setupFetch({ applied: false });
    const w = mount(AlertRulesPanel);
    await flushPromises();

    await w.find('.n-input-number-stub').setValue('90');
    await w.findAll('button').find((b) => b.text().includes('保存配置'))!.trigger('click');
    await flushPromises();

    expect(w.text()).toContain('已保存，但 Prometheus 重载失败：invalid rule file');
    expect(w.find('.alert-rules-feedback').attributes('data-type')).toBe('warning');
    w.unmount();
  });

  it('加载失败时显示错误并可重试', async () => {
    let first = true;
    fetchMock = vi.fn((url: string) => {
      if (first) {
        first = false;
        return response({ error: '读取告警规则失败' }, false, 500);
      }
      if (url === '/api/platform-monitor/alert-rules') return response(VIEW);
      return response({ error: 'not found' }, false, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount(AlertRulesPanel);
    await flushPromises();

    expect(w.text()).toContain('读取告警规则失败');
    expect(w.find('.alert-rules-error').attributes('data-type')).toBe('error');
    await w.findAll('button').find((b) => b.text().includes('重试'))!.trigger('click');
    await flushPromises();
    expect(w.text()).toContain('主机采集不可达');
    w.unmount();
  });

  it('刷新按钮重新拉取规则', async () => {
    const w = mount(AlertRulesPanel);
    await flushPromises();

    await w.findAll('button').find((b) => b.text().includes('刷新'))!.trigger('click');
    await flushPromises();
    expect(fetchMock.mock.calls.filter((call) => call[0] === '/api/platform-monitor/alert-rules').length).toBe(2);
    w.unmount();
  });

  it('保存请求在途时卸载，不写回状态且不触发 saved', async () => {
    let resolvePut: (() => void) | undefined;
    fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return new Promise<unknown>((resolve) => {
          resolvePut = () =>
            resolve({ ok: true, json: async () => ({ ...VIEW, applied: true }) });
        });
      }
      if (url === '/api/platform-monitor/alert-rules') return response(VIEW);
      return response({ error: 'not found' }, false, 404);
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount(AlertRulesPanel);
    await flushPromises();
    await w.find('.n-input-number-stub').setValue('90');
    const saveButton = w.findAll('button').find((b) => b.text().includes('保存配置'));
    expect(saveButton).toBeTruthy();
    await saveButton!.trigger('click');
    w.unmount();
    resolvePut?.();
    await flushPromises();
    expect(w.emitted('saved')).toBeUndefined();
  });
});
