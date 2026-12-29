import { beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import { defineComponent, h, nextTick } from 'vue';
import type { OpsEnvRow, TestclawResultRow } from '../../api/ops';
import { HW_WARN_INTERVAL_MS, buildOpsAiPromptTemplate, thSessionUrl, todayStr } from './opsAiModel';

interface StubColumn {
  key?: string;
  title?: string;
  align?: string;
  sortOrder?: string | false;
  render?: (row: TestclawResultRow) => unknown;
}

interface StubSelectOption {
  label: string;
  value: string;
}

const api = vi.hoisted(() => ({
  getOpsPageEnvironments: vi.fn(),
  getOpsCurrentUser: vi.fn(),
  getTestclawFilterOptions: vi.fn(),
  getTestclawResults: vi.fn(),
  createTestclawTaskRaw: vi.fn(),
  updateTestclawTaskStatusRaw: vi.fn(),
  createOpsAiSessionRaw: vi.fn(),
  postOpsAiSessionPromptRaw: vi.fn(),
}));

vi.mock('naive-ui', async () => {
  const vue = await import('vue');
  const { defineComponent, h: hh } = vue;
  const NButton = defineComponent({
    name: 'NButton',
    props: ['type', 'size', 'secondary', 'loading'],
    emits: ['click'],
    setup(_props, { slots, emit, attrs }) {
      return () => hh(
        'button',
        {
          type: 'button',
          ...attrs,
          class: 'n-button-stub',
          onClick: (event: MouseEvent) => emit('click', event),
        },
        slots.default?.(),
      );
    },
  });
  const NInput = defineComponent({
    name: 'NInput',
    props: ['id', 'value', 'placeholder', 'size', 'clearable'],
    emits: ['update:value'],
    setup(props, { emit }) {
      return () => hh('input', {
        id: props.id,
        class: 'n-input-stub',
        value: props.value ?? '',
        placeholder: props.placeholder,
        onInput: (event: Event) => {
          const target = event.target as HTMLInputElement;
          emit('update:value', target.value);
        },
      });
    },
  });
  const NSelect = defineComponent({
    name: 'NSelect',
    props: ['id', 'size', 'clearable', 'filterable', 'placeholder', 'options', 'value', 'multiple', 'maxTagCount'],
    emits: ['update:value'],
    setup(props, { emit }) {
      return () => {
        const options = (props.options ?? []) as StubSelectOption[];
        const multiple = Boolean(props.multiple);
        const current: string[] = Array.isArray(props.value)
          ? props.value.map(String)
          : props.value == null || props.value === ''
            ? []
            : [String(props.value)];
        return hh(
          'select',
          {
            id: props.id,
            class: multiple ? 'n-select-stub n-select-multi' : 'n-select-stub',
            multiple,
            'data-placeholder': props.placeholder ?? '',
            value: multiple ? current : (current[0] ?? ''),
            onChange: (event: Event) => {
              const target = event.target as HTMLSelectElement;
              if (multiple) {
                const values = Array.from(target.selectedOptions).map((o) => o.value);
                emit('update:value', values);
              } else {
                emit('update:value', target.value || null);
              }
            },
          },
          [
            multiple ? null : hh('option', { value: '' }, props.placeholder ?? ''),
            ...options.map((opt) => hh('option', { key: opt.value, value: opt.value }, opt.label)),
          ],
        );
      };
    },
  });
  const NDataTable = defineComponent({
    name: 'NDataTable',
    props: ['columns', 'data', 'loading', 'remote', 'rowKey', 'pagination', 'scrollX', 'bordered', 'singleLine', 'size'],
    emits: ['update:page', 'update:page-size', 'update:sorter'],
    setup(props, { slots }) {
      return () => {
        const columns = (props.columns ?? []) as StubColumn[];
        const rows = (props.data ?? []) as TestclawResultRow[];
        const body = rows.length
          ? hh(
            'tbody',
            {},
            rows.map((row) => hh(
              'tr',
              { key: String(row.id), class: 'n-data-table-row' },
              columns.map((column) => {
                const cell = typeof column.render === 'function'
                  ? column.render(row)
                  : String(row[(column.key ?? '') as keyof TestclawResultRow] ?? '-');
                return hh(
                  'td',
                  { key: column.key ?? '', class: `cell-${column.key ?? ''}`, style: { textAlign: column.align ?? 'left' } },
                  typeof cell === 'string' ? cell : (cell as ReturnType<typeof hh>),
                );
              }),
            )),
          )
          : hh('tbody', {}, [hh('tr', {}, [hh('td', { class: 'n-data-table-empty' }, slots.empty?.())])]);
        return hh('table', { class: 'n-data-table-stub' }, [
          hh(
            'thead',
            {},
            [hh('tr', {}, columns.map((column) => hh('th', { key: column.key ?? '' }, column.title ?? '')))],
          ),
          body,
        ]);
      };
    },
  });
  return { NButton, NInput, NSelect, NDataTable };
});

vi.mock('./OpsTimeRange.vue', () => {
  const StubRange = defineComponent({
    name: 'OpsTimeRange',
    props: ['start', 'end', 'preset'],
    emits: ['change'],
    setup(_props, { attrs }) {
      return () => h('div', { ...attrs, class: 'ops-time-range-stub' });
    },
  });
  return { default: StubRange };
});

vi.mock('../../api/client', () => ({ apiBase: () => '' }));
vi.mock('../../api/ops', () => api);

import OpsAiTab from './OpsAiTab.vue';

const HCI_ENV: OpsEnvRow = {
  env_id: 1,
  env_key: '10.0.0.1',
  cluster_ip: '10.0.0.1',
  env_name: 'hci-env',
  product: 'hci',
  version: '8.0.0',
  status: 'running',
  node_password: 'secret',
};

const SCP_ENV: OpsEnvRow = {
  env_id: 2,
  env_key: '10.0.0.2',
  cluster_ip: '10.0.0.2',
  env_name: 'scp-env',
  product: 'scp',
  version: '6.0.0',
  status: 'running',
};

const ROW_A: TestclawResultRow = {
  id: 11,
  cluster_ip: '10.0.0.1',
  test_status: 'completed',
  confirm_status: 'confirmed',
  product_version: '8.0.0',
  maintainer: 'alice',
  test_type: 'stability',
  report_time: '2026-01-02T03:04:05Z',
  total: 9,
  suspected_bug: 1,
  pending: 2,
  manual_processing: 0,
  review_pending: 1,
  review_untouched: 2,
  review_closed: 1,
};

const ROW_B: TestclawResultRow = {
  id: 12,
  cluster_ip: '10.0.0.2',
  test_status: 'failed',
  product_version: '',
  maintainer: '',
  test_type: 'reliability',
  report_time: '',
  total: 0,
  codex_thread_id: 'thread-abc',
  review_pending: null,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function defaultMocks(): void {
  api.getOpsPageEnvironments.mockResolvedValue({ data: [HCI_ENV, SCP_ENV] });
  api.getOpsCurrentUser.mockResolvedValue({ success: true, data: { userid: 'u1', username: 'alice', name: 'Alice' } });
  api.getTestclawFilterOptions.mockResolvedValue({
    test_status: ['completed', 'failed'],
    test_type: ['stability', 'reliability'],
    cluster_ip: ['10.0.0.1', '10.0.0.2'],
    maintainer: ['alice'],
  });
  api.getTestclawResults.mockResolvedValue({ data: [ROW_A, ROW_B], total: 25, warnings: [] });
  api.createTestclawTaskRaw.mockResolvedValue({ ok: true, status: 200, data: { task_id: 'task-1' } });
  api.updateTestclawTaskStatusRaw.mockResolvedValue({ ok: true, status: 200, data: {} });
  api.createOpsAiSessionRaw.mockResolvedValue({ ok: true, status: 200, data: { id: 88 } });
  api.postOpsAiSessionPromptRaw.mockResolvedValue({ ok: true, status: 200, data: {} });
}

function mountTab(active = true): VueWrapper {
  return mount(OpsAiTab, { props: { active } });
}

function findButton(wrapper: VueWrapper, text: string) {
  const btn = wrapper.findAll('button').find((b) => b.text().includes(text));
  if (!btn) throw new Error(`button not found: ${text}`);
  return btn;
}

function lastQuery(): Record<string, unknown> {
  const call = api.getTestclawResults.mock.calls.at(-1);
  if (!call) throw new Error('getTestclawResults not called');
  return call[0] as Record<string, unknown>;
}

async function selectEnv(wrapper: VueWrapper, ip: string): Promise<void> {
  const input = wrapper.find('#ops-ai-env-select');
  await input.setValue(ip);
  await input.trigger('change');
  await flushPromises();
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  defaultMocks();
  window.showToast = vi.fn();
  window.currentUser = undefined;
  delete window._thHwWarnedAt;
  delete window._thProductMap;
});

describe('OpsAiTab 巡检表单', () => {
  it('默认值与旧表单一致，高级选项初始隐藏并可展开', async () => {
    const wrapper = mountTab();
    await flushPromises();
    expect(wrapper.find('#ops-aicheck-form-panel').exists()).toBe(true);
    expect((wrapper.find('#ops-ai-port-input').element as HTMLInputElement).value).toBe('22');
    expect((wrapper.find('#ops-ai-ssh-user-input').element as HTMLInputElement).value).toBe('root');
    expect((wrapper.find('#ops-ai-user-input').element as HTMLInputElement).value).toBe('admin');
    expect((wrapper.find('#ops-ai-prompt-input').element as HTMLTextAreaElement).value).toBe(
      buildOpsAiPromptTemplate('stability'),
    );
    const channel = wrapper.find('#ops-inspect-channel-select').element as HTMLSelectElement;
    expect(channel.disabled).toBe(true);
    expect(channel.value).toBe('csc_codex');
    expect(wrapper.find('#ops-inspect-type-select').exists()).toBe(true);
    const advanced = wrapper.find('#ops-ai-advanced-options');
    expect((advanced.element as HTMLElement).style.display).toBe('none');
    await findButton(wrapper, '高级选项').trigger('click');
    expect((advanced.element as HTMLElement).style.display).not.toBe('none');
    const options = wrapper.findAll('#ops-ai-env-list option');
    expect(options).toHaveLength(2);
    expect(options[0].attributes('value')).toBe('10.0.0.1');
    expect(options[0].attributes('label')).toBe('10.0.0.1 (HCI | 8.0.0 | running)');
    const hiddenStart = (wrapper.find('#ops-ai-start-date').element as HTMLInputElement).value;
    expect(hiddenStart).not.toBe('');
  });

  it('选择环境自动填值，SCP 禁用可靠性并回落，dirty 密码不被覆盖', async () => {
    const wrapper = mountTab();
    await flushPromises();
    await selectEnv(wrapper, '10.0.0.1');
    expect((wrapper.find('#ops-ai-password-input').element as HTMLInputElement).value).toBe('secret');
    const typeSelect = wrapper.find('#ops-inspect-type-select');
    await typeSelect.setValue('reliability');
    expect((typeSelect.element as HTMLSelectElement).value).toBe('reliability');
    const reliabilityOpt = wrapper.find('#ops-inspect-type-select option[value="reliability"]');
    expect((reliabilityOpt.element as HTMLOptionElement).disabled).toBe(false);

    await selectEnv(wrapper, '10.0.0.2');
    const after = wrapper.find('#ops-inspect-type-select').element as HTMLSelectElement;
    expect(after.value).toBe('stability');
    expect((reliabilityOpt.element as HTMLOptionElement).disabled).toBe(true);
    expect((wrapper.find('#ops-ai-port-input').element as HTMLInputElement).value).toBe('22345');
    expect((wrapper.find('#ops-ai-ssh-user-input').element as HTMLInputElement).value).toBe('sysadm');

    const pwd = wrapper.find('#ops-ai-password-input');
    await pwd.setValue('my-manual-pw');
    await pwd.trigger('input');
    await selectEnv(wrapper, '10.0.0.1');
    expect((pwd.element as HTMLInputElement).value).toBe('my-manual-pw');
  });

  it('提交成功：建任务 → 建会话 → 下发提示词 → 成功 toast', async () => {
    const wrapper = mountTab();
    await flushPromises();
    await selectEnv(wrapper, '10.0.0.1');
    await wrapper.find('#ops-testclaw-btn').trigger('click');
    await flushPromises();

    expect(api.createTestclawTaskRaw).toHaveBeenCalledTimes(1);
    expect(api.createTestclawTaskRaw.mock.calls[0][0]).toMatchObject({
      cluster_ip: '10.0.0.1',
      env_name: '10.0.0.1 (HCI | 8.0.0 | running)',
      test_type: 'CSC-Codex稳定性巡检',
      trigger_type: 'manual',
    });
    expect(api.createOpsAiSessionRaw).toHaveBeenCalledWith({
      task_id: 'task-1',
      title: expect.stringContaining('10.0.0.1'),
    });
    expect(api.postOpsAiSessionPromptRaw).toHaveBeenCalledTimes(1);
    const [cid, body] = api.postOpsAiSessionPromptRaw.mock.calls[0] as [string, Record<string, unknown>];
    expect(cid).toBe('88');
    expect(body.agent).toBe('Default');
    const parts = body.parts as Array<{ type: string; text: string }>;
    expect(parts[0].type).toBe('text');
    expect(parts[0].text).toContain('task_id: task-1');
    expect(parts[0].text).toContain(`${location.origin}/api/reports/json`);
    expect(window.showToast).toHaveBeenCalledWith('CSC-Codex 巡检已下发 - 10.0.0.1 (HCI | 8.0.0 | running)', 'success');
    expect(api.updateTestclawTaskStatusRaw).not.toHaveBeenCalled();
  });

  it('校验失败只弹 toast 且不发请求；补密码后可提交', async () => {
    api.getOpsPageEnvironments.mockResolvedValue({ data: [] });
    const wrapper = mountTab();
    await flushPromises();
    await wrapper.find('#ops-testclaw-btn').trigger('click');
    await flushPromises();
    expect(window.showToast).toHaveBeenCalledWith('请输入或选择环境IP', 'error');
    expect(api.createTestclawTaskRaw).not.toHaveBeenCalled();

    await wrapper.find('#ops-ai-env-select').setValue('10.9.9.9');
    await wrapper.find('#ops-ai-env-select').trigger('change');
    await wrapper.find('#ops-testclaw-btn').trigger('click');
    await flushPromises();
    expect(window.showToast).toHaveBeenLastCalledWith(
      '请输入前台密码（在 AI 巡检表单的"高级选项"里填写）',
      'error',
    );
    expect(api.createTestclawTaskRaw).not.toHaveBeenCalled();

    const pwd = wrapper.find('#ops-ai-password-input');
    await pwd.setValue('pw-1');
    await pwd.trigger('input');
    await wrapper.find('#ops-testclaw-btn').trigger('click');
    await flushPromises();
    expect(api.createTestclawTaskRaw).toHaveBeenCalledTimes(1);
    expect(window.showToast).toHaveBeenLastCalledWith('CSC-Codex 巡检已下发 - 10.9.9.9', 'success');
  });

  it('建会话失败：toast 并回写任务失败状态', async () => {
    api.createOpsAiSessionRaw.mockResolvedValue({ ok: false, status: 500, data: { error: 'boom' } });
    const wrapper = mountTab();
    await flushPromises();
    await selectEnv(wrapper, '10.0.0.1');
    await wrapper.find('#ops-testclaw-btn').trigger('click');
    await flushPromises();
    expect(window.showToast).toHaveBeenCalledWith('CSC-Codex 建会话失败: boom', 'error');
    expect(api.updateTestclawTaskStatusRaw).toHaveBeenCalledWith('task-1', {
      status: 'failed',
      error_msg: 'CSC-Codex 建会话失败: boom',
    });
    expect(api.postOpsAiSessionPromptRaw).not.toHaveBeenCalled();
  });

  it('下发提示词失败：提取设备错误文案并回写失败状态', async () => {
    api.postOpsAiSessionPromptRaw.mockResolvedValue({
      ok: false,
      status: 502,
      data: { detail: { error: { message: 'device dead' } } },
    });
    const wrapper = mountTab();
    await flushPromises();
    await selectEnv(wrapper, '10.0.0.1');
    await wrapper.find('#ops-testclaw-btn').trigger('click');
    await flushPromises();
    expect(window.showToast).toHaveBeenCalledWith('CSC-Codex 下发失败: device dead', 'error');
    expect(api.updateTestclawTaskStatusRaw).toHaveBeenCalledWith('task-1', {
      status: 'failed',
      error_msg: 'CSC-Codex 下发失败: device dead',
    });
  });

  it('建任务记录失败仍继续下发，且不传 task_id；回写异常被忽略', async () => {
    api.createTestclawTaskRaw.mockRejectedValue(new Error('net down'));
    api.createOpsAiSessionRaw.mockResolvedValue({ ok: false, status: 400, data: { error: 'bad' } });
    api.updateTestclawTaskStatusRaw.mockRejectedValue(new Error('ignore me'));
    const wrapper = mountTab();
    await flushPromises();
    await selectEnv(wrapper, '10.0.0.1');
    await wrapper.find('#ops-testclaw-btn').trigger('click');
    await flushPromises();
    expect(window.showToast).toHaveBeenCalledWith('创建巡检任务记录失败: net down', 'error');
    const sessionArg = api.createOpsAiSessionRaw.mock.calls[0][0] as Record<string, unknown>;
    expect(sessionArg.task_id).toBeUndefined();
    expect(typeof sessionArg.title).toBe('string');
    expect(window.showToast).toHaveBeenCalledWith('CSC-Codex 建会话失败: bad', 'error');
    expect(api.updateTestclawTaskStatusRaw).not.toHaveBeenCalled();
  });
});

describe('OpsAiTab 记录表', () => {
  it('加载筛选选项与当前用户，服务端查询带默认快捷筛选，记录与全局映射正确渲染', async () => {
    const wrapper = mountTab();
    await flushPromises();
    expect(api.getTestclawFilterOptions).toHaveBeenCalledTimes(1);
    expect(api.getOpsCurrentUser).toHaveBeenCalledTimes(1);
    expect(window._thProductMap).toEqual({});
    const query = lastQuery();
    expect(query.page).toBe(1);
    expect(query.limit).toBe(20);
    const filters = JSON.parse(String(query.filters)) as Record<string, unknown>;
    expect(filters.operator).toEqual(['u1']);
    expect(filters.report_time).toEqual({ from: todayStr(), to: todayStr() });

    const headers = wrapper.findAll('th').map((th) => th.text());
    expect(headers).toEqual(['状态', '集群IP', '版本', '测试类型', '经验判定', '审核状态', '巡检时间', '维护人', '操作']);
    const rows = wrapper.findAll('.n-data-table-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].find('.aic-status').text()).toBe('已审核');
    expect(rows[0].find('.aic-status').attributes('style')).toContain('var(--g)');
    expect(rows[0].find('td.cell-version').text()).toBe('8.0.0');
    expect(rows[0].find('td.cell-test_type').text()).toBe('稳定性');
    expect(rows[0].find('td.cell-verdict_counts').text()).toContain('疑似BUG');
    expect(rows[0].find('td.cell-verdict_counts').text()).toContain('待确认');
    expect(rows[0].find('td.cell-review_status').text()).toContain('未处理');
    expect(rows[0].find('td.cell-review_status').text()).toContain('已闭环');
    expect(rows[0].find('td.cell-report_time').text()).not.toBe('');
    expect(rows[1].find('.aic-status').text()).toBe('失败');
    expect(rows[1].find('.aic-status').attributes('style')).toContain('var(--r)');
    expect(rows[1].find('td.cell-maintainer').text()).toBe('-');
    expect(rows[1].find('td.cell-review_status').text()).toBe('—');
    expect(rows[1].find('.aic-actions-cell a.aic-session-link').attributes('href')).toBe(thSessionUrl('thread-abc'));
    expect(rows[1].find('.aic-actions-cell a.aic-session-link').attributes('target')).toBe('_blank');
    expect(rows[0].find('a.aic-session-link').exists()).toBe(false);

    const mineBtn = wrapper.find('#th-quick-mine');
    const todayBtn = wrapper.find('#th-quick-today');
    expect(mineBtn.text()).toContain('✓ 只看我的');
    expect(todayBtn.text()).toContain('✓ 只看今天');
    expect(mineBtn.attributes('aria-pressed')).toBe('true');
  });

  it('点击查看触发 view-detail 事件', async () => {
    const wrapper = mountTab();
    await flushPromises();
    const rows = wrapper.findAll('.n-data-table-row');
    const viewBtn = rows[0].findAll('button').find((b) => b.text().includes('查看'));
    expect(viewBtn).toBeTruthy();
    await viewBtn!.trigger('click');
    expect(wrapper.emitted('view-detail')).toEqual([[11]]);
  });

  it('分页、页大小、排序、搜索、下拉筛选、时间筛选都走服务端请求', async () => {
    const wrapper = mountTab();
    await flushPromises();
    const table = wrapper.findComponent({ name: 'NDataTable' });

    table.vm.$emit('update:page', 2);
    await flushPromises();
    expect(lastQuery().page).toBe(2);

    table.vm.$emit('update:page-size', 50);
    await flushPromises();
    expect(lastQuery().page).toBe(1);
    expect(lastQuery().limit).toBe(50);

    table.vm.$emit('update:sorter', { columnKey: 'cluster_ip', order: 'ascend' });
    await flushPromises();
    expect(lastQuery().sortColumn).toBe('cluster_ip');
    expect(lastQuery().sortDirection).toBe('asc');
    table.vm.$emit('update:sorter', null);
    await flushPromises();
    expect(lastQuery().sortColumn).toBeUndefined();

    const search = wrapper.find('#th-search-input');
    await search.setValue('10.0');
    await flushPromises();
    expect(lastQuery().search).toBe('10.0');
    expect(lastQuery().page).toBe(1);

    const statusSelect = wrapper.find('#th-filter-test_status');
    await statusSelect.setValue('completed');
    await flushPromises();
    const filtersWithStatus = JSON.parse(String(lastQuery().filters)) as Record<string, unknown>;
    expect(filtersWithStatus.test_status).toEqual(['completed']);
    expect(api.getTestclawResults.mock.calls.at(-1)![1]).toBeInstanceOf(AbortSignal);

    const fromInput = wrapper.find('#th-filter-report_time-from');
    await fromInput.setValue('2026-01-01');
    await flushPromises();
    const filtersWithFrom = JSON.parse(String(lastQuery().filters)) as Record<string, unknown>;
    expect(filtersWithFrom.report_time).toEqual({ from: '2026-01-01', to: todayStr() });
  });

  it('快捷筛选与筛选条件双向同步，无用户时点击我的给提示', async () => {
    const wrapper = mountTab();
    await flushPromises();
    await wrapper.find('#th-quick-today').trigger('click');
    await flushPromises();
    const noToday = JSON.parse(String(lastQuery().filters)) as Record<string, unknown>;
    expect(noToday.report_time).toBeUndefined();
    expect(noToday.operator).toEqual(['u1']);
    expect(wrapper.find('#th-quick-today').text()).not.toContain('✓');
    await wrapper.find('#th-quick-today').trigger('click');
    await flushPromises();
    const withToday = JSON.parse(String(lastQuery().filters)) as Record<string, unknown>;
    expect(withToday.report_time).toEqual({ from: todayStr(), to: todayStr() });

    await wrapper.find('#th-filter-report_time-from').setValue('2026-01-01');
    await flushPromises();
    expect(wrapper.find('#th-quick-today').text()).not.toContain('✓');
    wrapper.unmount();

    api.getOpsCurrentUser.mockResolvedValue({ success: true, data: {} });
    localStorage.clear();
    const noUser = mountTab();
    await flushPromises();
    expect(noUser.find('#th-quick-mine').text()).not.toContain('✓');
    await noUser.find('#th-quick-mine').trigger('click');
    expect(window.showToast).toHaveBeenLastCalledWith('未获取到当前用户，无法按维护人筛选', 'error');
    expect(noUser.find('#th-quick-mine').text()).not.toContain('✓');
  });

  it('HARDWARE_DB_UNAVAILABLE 告警 5 分钟节流', async () => {
    api.getTestclawResults.mockResolvedValue({
      data: [ROW_A],
      total: 1,
      warnings: [{ code: 'HARDWARE_DB_UNAVAILABLE', message: '硬件库暂不可用' }],
    });
    const wrapper = mountTab();
    await flushPromises();
    expect(window.showToast).toHaveBeenCalledWith('硬件库暂不可用', 'warning');
    expect(typeof window._thHwWarnedAt).toBe('number');
    (wrapper.vm as unknown as { refresh: () => void }).refresh();
    await flushPromises();
    expect(api.getTestclawResults).toHaveBeenCalledTimes(2);
    const warningCalls = vi.mocked(window.showToast!).mock.calls.filter((c) => c[1] === 'warning');
    expect(warningCalls).toHaveLength(1);
    window._thHwWarnedAt = Date.now() - HW_WARN_INTERVAL_MS - 1;
    (wrapper.vm as unknown as { refresh: () => void }).refresh();
    await flushPromises();
    const warningCallsAfter = vi.mocked(window.showToast!).mock.calls.filter((c) => c[1] === 'warning');
    expect(warningCallsAfter).toHaveLength(2);
  });

  it('加载失败展示错误文案并 toast', async () => {
    api.getTestclawResults.mockRejectedValue(new Error('HTTP 500'));
    const wrapper = mountTab();
    await flushPromises();
    expect(window.showToast).toHaveBeenCalledWith('加载运维历史失败：HTTP 500', 'error');
    expect(wrapper.find('.aic-state').text()).toBe('加载运维历史失败：HTTP 500');
  });

  it('当前用户接口失败时回落到 window.currentUser，保留旧产品映射', async () => {
    api.getOpsCurrentUser.mockRejectedValue(new Error('401'));
    window.currentUser = { userid: 'win-u', username: 'bob', name: 'Bob' };
    api.getTestclawFilterOptions.mockResolvedValue({
      test_status: ['completed'],
      product_by_ip: { '10.0.0.1': 'ACG' },
    });
    const wrapper = mountTab();
    await flushPromises();
    expect(wrapper.find('#ops-aicheck-form-panel').exists()).toBe(true);
    expect(window._thProductMap).toEqual({ '10.0.0.1': 'ACG' });
    const filters = JSON.parse(String(lastQuery().filters)) as Record<string, unknown>;
    expect(filters.operator).toEqual(['win-u']);
  });
});

describe('OpsAiTab 生命周期与竞态', () => {
  it('active 为 false 不加载，切换 true 加载并保留表单状态，切回 false 中止请求', async () => {
    const pending = deferred<{ data: TestclawResultRow[]; total: number; warnings: string[] }>();
    api.getTestclawResults.mockReturnValue(pending.promise);
    const wrapper = mountTab(false);
    await flushPromises();
    expect(api.getTestclawResults).not.toHaveBeenCalled();
    expect(api.getOpsPageEnvironments).not.toHaveBeenCalled();
    await wrapper.find('#ops-ai-env-select').setValue('10.0.0.1');
    expect((wrapper.find('#ops-ai-env-select').element as HTMLInputElement).value).toBe('10.0.0.1');

    await wrapper.setProps({ active: true });
    await flushPromises();
    expect(api.getTestclawResults).toHaveBeenCalledTimes(1);
    expect(api.getOpsPageEnvironments).toHaveBeenCalledTimes(1);
    expect((wrapper.find('#ops-ai-env-select').element as HTMLInputElement).value).toBe('10.0.0.1');
    await wrapper.find('#ops-ai-env-select').trigger('change');
    await flushPromises();
    expect((wrapper.find('#ops-ai-password-input').element as HTMLInputElement).value).toBe('secret');
    const signal = api.getTestclawResults.mock.calls[0][1] as AbortSignal;
    expect(signal.aborted).toBe(false);
    pending.resolve({ data: [ROW_A], total: 1, warnings: [] });
    await flushPromises();
    expect(wrapper.findAll('.n-data-table-row')).toHaveLength(1);

    const pending2 = deferred<{ data: TestclawResultRow[]; total: number; warnings: string[] }>();
    api.getTestclawResults.mockReturnValue(pending2.promise);
    (wrapper.vm as unknown as { refresh: () => void }).refresh();
    await flushPromises();
    const signal2 = api.getTestclawResults.mock.calls[1][1] as AbortSignal;
    await wrapper.setProps({ active: false });
    expect(signal2.aborted).toBe(true);
    expect((wrapper.find('#ops-ai-env-select').element as HTMLInputElement).value).toBe('10.0.0.1');
    expect((wrapper.find('#ops-ai-password-input').element as HTMLInputElement).value).toBe('secret');
  });

  it('refresh 触发重新加载，过期响应不覆盖新响应，卸载后中止并忽略响应', async () => {
    const first = deferred<{ data: TestclawResultRow[]; total: number; warnings: string[] }>();
    const second = deferred<{ data: TestclawResultRow[]; total: number; warnings: string[] }>();
    api.getTestclawResults.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const wrapper = mountTab(true);
    await flushPromises();
    const signal1 = api.getTestclawResults.mock.calls[0][1] as AbortSignal;
    (wrapper.vm as unknown as { refresh: () => void }).refresh();
    await flushPromises();
    expect(api.getTestclawResults).toHaveBeenCalledTimes(2);
    const signal2 = api.getTestclawResults.mock.calls[1][1] as AbortSignal;
    expect(signal1.aborted).toBe(true);
    expect(signal2.aborted).toBe(false);

    second.resolve({ data: [ROW_B], total: 1, warnings: [] });
    await flushPromises();
    await nextTick();
    expect(wrapper.findAll('.n-data-table-row')).toHaveLength(1);
    expect(wrapper.find('td.cell-cluster_ip').text()).toBe('10.0.0.2');

    first.resolve({ data: [ROW_A], total: 1, warnings: [] });
    await flushPromises();
    await nextTick();
    expect(wrapper.find('td.cell-cluster_ip').text()).toBe('10.0.0.2');

    const third = deferred<{ data: TestclawResultRow[]; total: number; warnings: string[] }>();
    api.getTestclawResults.mockReturnValue(third.promise);
    (wrapper.vm as unknown as { refresh: () => void }).refresh();
    await flushPromises();
    const signal3 = api.getTestclawResults.mock.calls[2][1] as AbortSignal;
    wrapper.unmount();
    expect(signal3.aborted).toBe(true);
    third.resolve({ data: [ROW_A], total: 1, warnings: [] });
    await flushPromises();
    expect(window.showToast).not.toHaveBeenCalledWith(expect.stringContaining('失败'), 'error');
  });
});
