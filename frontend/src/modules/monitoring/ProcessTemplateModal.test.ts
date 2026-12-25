import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import type {
  MonitorProcessItem,
  ProcessTemplateData,
  TemplateMap,
} from '../../api/monitor';

interface ConfirmOptions {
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
  info: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

const api = vi.hoisted(() => ({
  deleteProcessTemplate: vi.fn(),
  getMonitorList: vi.fn(),
  getMonitorProcessesConfig: vi.fn(),
  getMonitorProductTypes: vi.fn(),
  getProcessTemplates: vi.fn(),
  saveProcessTemplate: vi.fn(),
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
              disabled: Boolean(props.disabled),
              onClick: () => emit('click'),
            },
            [slots.icon?.(), slots.default?.()],
          );
      },
    }),
    NInput: defineComponent({
      props: ['value', 'inputProps'],
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h('input', {
            id: (props.inputProps as { id?: string } | undefined)?.id,
            value: props.value == null ? '' : String(props.value),
            onInput: (event: Event) => {
              emit('update:value', (event.target as HTMLInputElement).value);
            },
          });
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
    useDialog: () => dialogMock,
  };
});

vi.mock('../../api/monitor', () => api);

import ProcessTemplateModal from './ProcessTemplateModal.vue';

const TEMPLATE: ProcessTemplateData = {
  description: 'HCI 进程模板',
  essential: ['/sf/bin/sf_a', { name: '/sf/bin/sf_b', note: '核心' }],
  optional: ['/sf/bin/sf_c'],
  updatedAt: '2026-01-02T03:04:05Z',
};

const TEMPLATES: TemplateMap = { hci: { '6.12.0': TEMPLATE } };

const SF_CMDLINE =
  '/sf/bin/sf_a --serve --config /etc/sf/a.conf --extra-flag --more-args --tail';

const PROCESSES: MonitorProcessItem[] = [
  {
    name: 'sf_a',
    shortName: 'sf_a',
    path: '/sf/bin/sf_a',
    group: 'sf',
    nodeCount: 2,
    cmdline: SF_CMDLINE,
    isSystem: false,
  },
  {
    name: 'sys_tool',
    shortName: 'sys_tool',
    path: '/usr/sbin/sys_tool',
    group: 'system',
    nodeCount: 1,
    cmdline: '/usr/sbin/sys_tool',
    isSystem: true,
  },
  {
    name: 'other_b',
    shortName: 'other_b',
    path: '/opt/bin/other_b',
    group: 'other',
    nodeCount: 3,
    cmdline: '/opt/bin/other_b --run',
    isSystem: false,
  },
];

const originalCreateObjectURL = URL.createObjectURL;
const originalRevokeObjectURL = URL.revokeObjectURL;

function mountModal() {
  return mount(ProcessTemplateModal, { props: { show: true } });
}

async function mountWithScan(): Promise<ReturnType<typeof mountModal>> {
  api.getMonitorProcessesConfig.mockResolvedValue({
    code: 0,
    data: { processes: PROCESSES, totalProcesses: 5 },
  });
  const w = mountModal();
  await flushPromises();
  await w.find('#tmpl-env-select').setValue('10.0.0.1');
  const scanButton = w.findAll('button').find((b) => b.text() === '扫描进程');
  expect(scanButton).toBeTruthy();
  await scanButton!.trigger('click');
  await flushPromises();
  return w;
}

beforeEach(() => {
  vi.resetAllMocks();
  api.getMonitorProductTypes.mockResolvedValue({
    code: 0,
    data: [
      { value: 'hci', label: 'HCI' },
      { value: 'scp', label: 'SCP' },
    ],
  });
  api.getProcessTemplates.mockResolvedValue({ code: 0, data: {} });
  api.getMonitorList.mockResolvedValue({
    code: 0,
    data: [{ cluster_ip: '10.0.0.1', product: 'hci' }],
  });
  api.getMonitorProcessesConfig.mockResolvedValue({
    code: 0,
    data: { processes: [], totalProcesses: 0 },
  });
  api.saveProcessTemplate.mockResolvedValue({ code: 0 });
  api.deleteProcessTemplate.mockResolvedValue({ code: 0 });
});

afterEach(() => {
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ProcessTemplateModal · 进程模板管理弹窗', () => {
  it('打开弹窗时加载产品类型、模板与环境列表并渲染分组与添加区选项', async () => {
    api.getProcessTemplates.mockResolvedValue({ code: 0, data: TEMPLATES });
    const w = mountModal();
    await flushPromises();

    expect(api.getMonitorProductTypes).toHaveBeenCalledTimes(1);
    expect(api.getProcessTemplates).toHaveBeenCalledTimes(1);
    expect(api.getMonitorList).toHaveBeenCalledTimes(1);
    expect(w.find('.n-modal-stub').attributes('data-title')).toBe('进程模板管理');
    expect(w.find('#template-modal-content').exists()).toBe(true);
    expect(w.find('.tmpl-header').text()).toContain('HCI 6.12.0');
    expect(w.find('.tmpl-header').text()).toContain('核心 2');
    expect(w.find('.tmpl-header').text()).toContain('可选 1');
    expect(w.findAll('#tmpl-env-select option').map((o) => o.text())).toEqual([
      '选择已监控的环境（扫描进程）',
      '10.0.0.1 - hci',
    ]);
    expect(w.findAll('#tmpl-new-product option').map((o) => o.text())).toEqual(['HCI', 'SCP']);
    expect(w.findAll('#tmpl-new-version option').map((o) => o.text())).toEqual([
      '选择版本',
      '6.12.0',
      '6.11.6',
      '6.11.3',
    ]);
    expect(w.text()).toContain('暂无模板（下方添加）');
    w.unmount();
  });

  it('加载模板期间显示「加载中...」，加载失败显示「加载失败: …」', async () => {
    let resolveTemplates!: (value: { code: number; data: TemplateMap }) => void;
    api.getProcessTemplates.mockImplementation(
      () =>
        new Promise<{ code: number; data: TemplateMap }>((resolve) => {
          resolveTemplates = resolve;
        }),
    );
    const w = mountModal();
    await nextTick();
    expect(w.find('.tmpl-loading').text()).toBe('加载中...');

    resolveTemplates({ code: 0, data: {} });
    await flushPromises();
    expect(w.find('.tmpl-loading').exists()).toBe(false);
    w.unmount();

    api.getProcessTemplates.mockRejectedValue(new Error('模板服务不可用'));
    const w2 = mountModal();
    await flushPromises();
    expect(w2.find('.tmpl-error').text()).toBe('加载失败: 模板服务不可用');
    w2.unmount();
  });

  it('模板分组头展示版本、note、徽标与时间，点击展开/折叠显示描述与进程标签', async () => {
    api.getProcessTemplates.mockResolvedValue({
      code: 0,
      data: { hci: { '6.12.0': { ...TEMPLATE, note: 'HCI 通用模板' } } },
    });
    const w = mountModal();
    await flushPromises();

    const header = (): ReturnType<typeof w.find> => w.find('.tmpl-header');
    expect(header().find('.tmpl-arrow').text()).toBe('▶');
    expect(header().find('.tmpl-title').text()).toBe('HCI 6.12.0');
    expect(header().find('.tmpl-section-note').text()).toBe('HCI 通用模板');
    expect(header().find('.tmpl-badge.essential').text()).toBe('核心 2');
    expect(header().find('.tmpl-badge.optional').text()).toBe('可选 1');
    expect(header().find('.tmpl-updated').text()).toBe(
      new Date('2026-01-02T03:04:05Z').toLocaleDateString('zh-CN'),
    );
    expect(w.find('.tmpl-body').exists()).toBe(false);

    await header().trigger('click');
    await flushPromises();
    expect(header().find('.tmpl-arrow').text()).toBe('▼');
    expect(w.find('.tmpl-body').exists()).toBe(true);
    expect(w.find('.tmpl-desc').text()).toBe('HCI 进程模板');
    expect(w.findAll('.tmpl-proc').map((p) => p.text())).toEqual([
      'sf_a',
      'sf_b(核心)',
      'sf_c',
    ]);
    expect(w.findAll('.tmpl-actions button').map((b) => b.text())).toEqual([
      '导出 JSON',
      '编辑',
      '删除',
    ]);

    await header().trigger('click');
    await flushPromises();
    expect(w.find('.tmpl-body').exists()).toBe(false);
    expect(api.getMonitorList.mock.calls.length).toBeGreaterThanOrEqual(3);
    w.unmount();
  });

  it('关闭弹窗重置状态，再次打开重新加载模板列表', async () => {
    api.getProcessTemplates.mockResolvedValue({ code: 0, data: TEMPLATES });
    const w = mountModal();
    await flushPromises();
    await w.find('.tmpl-header').trigger('click');
    await flushPromises();
    expect(w.find('.tmpl-body').exists()).toBe(true);

    await w.setProps({ show: false });
    expect(w.find('.tmpl-body').exists()).toBe(false);
    expect(w.text()).not.toContain('HCI 6.12.0');

    await w.setProps({ show: true });
    await flushPromises();
    expect(api.getProcessTemplates).toHaveBeenCalledTimes(2);
    expect(w.find('.tmpl-header').exists()).toBe(true);
    expect(w.find('.tmpl-body').exists()).toBe(false);
    w.unmount();
  });

  it('扫描进程：未选环境提示，扫描中提示，成功后显示统计与进程列表，搜索可过滤', async () => {
    let resolveScan!: (value: { code: number; data: { processes: MonitorProcessItem[]; totalProcesses: number } }) => void;
    api.getMonitorProcessesConfig.mockImplementation(
      () =>
        new Promise<{ code: number; data: { processes: MonitorProcessItem[]; totalProcesses: number } }>(
          (resolve) => {
            resolveScan = resolve;
          },
        ),
    );
    const w = mountModal();
    await flushPromises();

    const scanButton = w.findAll('button').find((b) => b.text() === '扫描进程');
    expect(scanButton).toBeTruthy();
    await scanButton!.trigger('click');
    expect(messageMock.warning).toHaveBeenCalledWith('请先选择环境');
    expect(api.getMonitorProcessesConfig).not.toHaveBeenCalled();

    await w.find('#tmpl-env-select').setValue('10.0.0.1');
    await scanButton!.trigger('click');
    await flushPromises();
    expect(api.getMonitorProcessesConfig).toHaveBeenCalledWith('10.0.0.1', {
      discovery: 1,
      pageSize: 500,
    });
    expect(w.find('#tmpl-scan-results').text()).toContain('扫描中，请稍候...');

    resolveScan({ code: 0, data: { processes: PROCESSES, totalProcesses: 5 } });
    await flushPromises();

    const results = w.find('#tmpl-scan-results');
    expect(results.text()).toContain('✓ 扫描完成');
    expect(results.text()).toContain('共 5 个进程，服务进程 2 个');
    expect(results.text()).toContain('（已过滤 1 个系统进程）');
    let rows = w.findAll('.tmpl-proc-row');
    expect(rows.map((row) => row.find('label').text())).toEqual(['sf_a', 'other_b']);
    expect(rows[0].text()).toContain(`2 节点 · ${SF_CMDLINE.substring(0, 60)}...`);

    await w.find('#tmpl-scan-search').setValue('no-such-proc');
    expect(w.find('#tmpl-scan-list').text()).toContain('无结果');
    expect(w.find('.tmpl-scan-actions').exists()).toBe(false);

    await w.find('#tmpl-scan-search').setValue('other');
    const filterButton = w.findAll('button').find((b) => b.text() === '过滤');
    expect(filterButton).toBeTruthy();
    await filterButton!.trigger('click');
    rows = w.findAll('.tmpl-proc-row');
    expect(rows).toHaveLength(1);
    expect(rows[0].find('label').text()).toBe('other_b');
    expect(w.find('.tmpl-scan-actions').text()).toContain('☑ 全选 (1)');
    expect(w.find('.tmpl-scan-actions').text()).toContain('已选 0 个');
    w.unmount();
  });

  it('扫描返回错误或异常时在扫描结果区显示错误文案', async () => {
    api.getMonitorProcessesConfig.mockResolvedValue({ code: 1, msg: '节点不可达' });
    const w = mountModal();
    await flushPromises();
    await w.find('#tmpl-env-select').setValue('10.0.0.1');

    const scan = async (): Promise<void> => {
      const button = w.findAll('button').find((b) => b.text() === '扫描进程');
      expect(button).toBeTruthy();
      await button!.trigger('click');
      await flushPromises();
    };

    await scan();
    expect(w.find('#tmpl-scan-results').text()).toContain('扫描失败: 节点不可达');

    api.getMonitorProcessesConfig.mockRejectedValue(new Error('超时'));
    await scan();
    expect(w.find('#tmpl-scan-results').text()).toContain('扫描异常: 超时');
    w.unmount();
  });

  it('扫描结果支持全选、单行取消、取消全选、全选 /sf/、跨过滤累积选中与清除结果', async () => {
    const w = await mountWithScan();
    const actionsText = (): string => w.find('.tmpl-scan-actions').text();
    const clickAction = async (prefix: string): Promise<void> => {
      const button = w
        .findAll('.tmpl-scan-actions button')
        .find((b) => b.text().startsWith(prefix));
      expect(button).toBeTruthy();
      await button!.trigger('click');
    };

    expect(actionsText()).toContain('已选 0 个');
    await clickAction('☑ 全选 (');
    expect(actionsText()).toContain('已选 2 个');
    expect(
      w
        .findAll('.tmpl-proc-row input[type="checkbox"]')
        .map((checkbox) => (checkbox.element as HTMLInputElement).checked),
    ).toEqual([true, true]);

    await w.findAll('.tmpl-proc-row input[type="checkbox"]')[0].setValue(false);
    expect(actionsText()).toContain('已选 1 个');

    await clickAction('☐ 取消全选');
    expect(actionsText()).toContain('已选 0 个');

    await clickAction('☑ 全选 /sf/');
    expect(actionsText()).toContain('已选 1 个');
    const sfId = `#scan-${btoa('sf_a').replace(/=/g, '')}`;
    const otherId = `#scan-${btoa('other_b').replace(/=/g, '')}`;
    expect((w.find(sfId).element as HTMLInputElement).checked).toBe(true);
    expect((w.find(otherId).element as HTMLInputElement).checked).toBe(false);

    await w.find('#tmpl-scan-search').setValue('other');
    await clickAction('☑ 全选 (1)');
    expect(actionsText()).toContain('已选 2 个');

    const clearButton = w.findAll('button').find((b) => b.text() === '清除结果');
    expect(clearButton).toBeTruthy();
    await clearButton!.trigger('click');
    expect(w.find('#tmpl-scan-results').text()).toBe('');
    expect(w.find('#tmpl-scan-search').exists()).toBe(false);
    w.unmount();
  });

  it('从扫描结果创建模板：校验版本与选中，成功保存并清空扫描结果，失败提示不清理结果', async () => {
    const w = await mountWithScan();
    const clickCreate = async (): Promise<void> => {
      const button = w.findAll('button').find((b) => b.text() === '从扫描结果创建');
      expect(button).toBeTruthy();
      await button!.trigger('click');
    };

    await clickCreate();
    expect(messageMock.warning).toHaveBeenCalledWith('请选择版本');
    expect(api.saveProcessTemplate).not.toHaveBeenCalled();

    await w.find('#tmpl-new-version').setValue('6.12.0');
    await clickCreate();
    expect(messageMock.warning).toHaveBeenLastCalledWith('请先扫描环境并选择进程');
    expect(api.saveProcessTemplate).not.toHaveBeenCalled();

    const selectAll = w
      .findAll('.tmpl-scan-actions button')
      .find((b) => b.text().startsWith('☑ 全选 ('));
    expect(selectAll).toBeTruthy();
    await selectAll!.trigger('click');

    api.saveProcessTemplate.mockResolvedValue({ code: 1, msg: '保存被拒绝' });
    await clickCreate();
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('创建失败: 保存被拒绝');
    expect(w.find('#tmpl-scan-results').text()).toContain('✓ 扫描完成');

    api.getProcessTemplates.mockResolvedValue({
      code: 0,
      data: {
        hci: {
          '6.12.0': {
            description: '从 10.0.0.1 扫描创建（2 个进程）',
            essential: ['sf_a', 'other_b'],
            optional: [],
          },
        },
      },
    });
    api.saveProcessTemplate.mockResolvedValue({ code: 0 });
    await clickCreate();
    await flushPromises();
    expect(api.saveProcessTemplate).toHaveBeenLastCalledWith('hci', '6.12.0', {
      description: '从 10.0.0.1 扫描创建（2 个进程）',
      essential: ['sf_a', 'other_b'],
      optional: [],
    });
    expect(messageMock.success).toHaveBeenCalledWith('模板创建成功');
    expect(w.find('#tmpl-scan-results').text()).toBe('');
    expect(api.getProcessTemplates).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('切换环境重新扫描后清空上一环境的进程选中，避免误提交旧环境进程', async () => {
    api.getMonitorList.mockResolvedValue({
      code: 0,
      data: [
        { cluster_ip: '10.0.0.1', product: 'hci' },
        { cluster_ip: '10.0.0.2', product: 'hci' },
      ],
    });
    const w = await mountWithScan();
    const selectAll = w
      .findAll('.tmpl-scan-actions button')
      .find((b) => b.text().startsWith('☑ 全选 ('));
    expect(selectAll).toBeTruthy();
    await selectAll!.trigger('click');
    expect(w.find('.tmpl-scan-actions').text()).toContain('已选 2 个');

    api.getMonitorProcessesConfig.mockResolvedValue({
      code: 0,
      data: { processes: [PROCESSES[0]], totalProcesses: 1 },
    });
    await w.find('#tmpl-env-select').setValue('10.0.0.2');
    const scanButton = w.findAll('button').find((b) => b.text() === '扫描进程');
    await scanButton!.trigger('click');
    await flushPromises();
    expect(api.getMonitorProcessesConfig).toHaveBeenLastCalledWith('10.0.0.2', {
      discovery: 1,
      pageSize: 500,
    });
    expect(w.find('.tmpl-scan-actions').text()).toContain('已选 0 个');

    await w.find('#tmpl-new-version').setValue('6.12.0');
    const createButton = w.findAll('button').find((b) => b.text() === '从扫描结果创建');
    await createButton!.trigger('click');
    await flushPromises();
    expect(messageMock.warning).toHaveBeenLastCalledWith('请先扫描环境并选择进程');
    expect(api.saveProcessTemplate).not.toHaveBeenCalled();
    w.unmount();
  });

  it('创建空模板：校验版本，成功保存空描述与空进程列表，失败提示', async () => {
    const w = mountModal();
    await flushPromises();
    const clickEmpty = async (): Promise<void> => {
      const button = w.findAll('button').find((b) => b.text() === '创建空模板');
      expect(button).toBeTruthy();
      await button!.trigger('click');
    };

    await clickEmpty();
    expect(messageMock.warning).toHaveBeenCalledWith('请选择版本');
    expect(api.saveProcessTemplate).not.toHaveBeenCalled();

    await w.find('#tmpl-new-version').setValue('6.12.0');
    api.saveProcessTemplate.mockResolvedValue({ code: 1, msg: '已存在' });
    await clickEmpty();
    await flushPromises();
    expect(api.saveProcessTemplate).toHaveBeenCalledWith('hci', '6.12.0', {
      description: '',
      essential: [],
      optional: [],
    });
    expect(messageMock.error).toHaveBeenCalledWith('创建失败: 已存在');

    api.saveProcessTemplate.mockResolvedValue({ code: 0 });
    await clickEmpty();
    await flushPromises();
    expect(messageMock.success).toHaveBeenCalledWith('模板创建成功');
    expect(api.getProcessTemplates).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('编辑模板：回填描述与进程行，保存成功后 toast 并回到列表', async () => {
    api.getProcessTemplates.mockResolvedValue({ code: 0, data: TEMPLATES });
    const w = mountModal();
    await flushPromises();
    await w.find('.tmpl-header').trigger('click');
    await flushPromises();

    const editButton = w.findAll('.tmpl-actions button').find((b) => b.text() === '编辑');
    expect(editButton).toBeTruthy();
    await editButton!.trigger('click');

    expect(w.find('.tmpl-edit-title').text()).toBe('编辑 HCI 6.12.0');
    expect((w.find('#tmpl-edit-desc').element as HTMLInputElement).value).toBe('HCI 进程模板');
    expect((w.find('#tmpl-edit-essential').element as HTMLTextAreaElement).value).toBe(
      '/sf/bin/sf_a\n/sf/bin/sf_b',
    );
    expect((w.find('#tmpl-edit-optional').element as HTMLTextAreaElement).value).toBe('/sf/bin/sf_c');

    await w.find('#tmpl-edit-desc').setValue('新的描述');
    await w.find('#tmpl-edit-essential').setValue('/sf/bin/sf_x\n\n /sf/bin/sf_y ');
    await w.find('#tmpl-edit-optional').setValue('/sf/bin/sf_z');

    api.getProcessTemplates.mockResolvedValue({ code: 0, data: {} });
    const saveButton = w.findAll('.tmpl-edit-actions button').find((b) => b.text() === '保存');
    expect(saveButton).toBeTruthy();
    await saveButton!.trigger('click');
    await flushPromises();

    expect(api.saveProcessTemplate).toHaveBeenCalledWith('hci', '6.12.0', {
      description: '新的描述',
      essential: ['/sf/bin/sf_x', '/sf/bin/sf_y'],
      optional: ['/sf/bin/sf_z'],
    });
    expect(messageMock.success).toHaveBeenCalledWith('保存成功');
    expect(w.find('.tmpl-edit-title').exists()).toBe(false);
    expect(api.getProcessTemplates).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('取消编辑重新加载列表，保存失败时提示错误并停留在编辑态', async () => {
    api.getProcessTemplates.mockResolvedValue({ code: 0, data: TEMPLATES });
    const w = mountModal();
    await flushPromises();
    await w.find('.tmpl-header').trigger('click');
    await flushPromises();
    const openEdit = async (): Promise<void> => {
      const button = w.findAll('.tmpl-actions button').find((b) => b.text() === '编辑');
      expect(button).toBeTruthy();
      await button!.trigger('click');
    };

    await openEdit();
    expect(w.find('.tmpl-edit-title').exists()).toBe(true);
    const cancelButton = w.findAll('.tmpl-edit-actions button').find((b) => b.text() === '取消');
    expect(cancelButton).toBeTruthy();
    await cancelButton!.trigger('click');
    await flushPromises();
    expect(api.getProcessTemplates).toHaveBeenCalledTimes(2);
    expect(w.find('.tmpl-edit-title').exists()).toBe(false);
    expect(w.text()).toContain('HCI 6.12.0');

    await openEdit();
    api.saveProcessTemplate.mockResolvedValue({ code: 1, msg: '版本冲突' });
    const saveButton = w.findAll('.tmpl-edit-actions button').find((b) => b.text() === '保存');
    expect(saveButton).toBeTruthy();
    await saveButton!.trigger('click');
    await flushPromises();
    expect(messageMock.error).toHaveBeenCalledWith('保存失败: 版本冲突');
    expect(w.find('.tmpl-edit-title').exists()).toBe(true);
    w.unmount();
  });

  it('导出模板为 JSON 文件（Blob 内容、下载文件名与 URL 回收）', async () => {
    api.getProcessTemplates.mockResolvedValue({ code: 0, data: TEMPLATES });
    class BlobStub {
      parts: unknown[];
      constructor(parts: unknown[]) {
        this.parts = parts;
      }
    }
    const createObjectURL = vi.fn((_blob: unknown) => 'blob:mock-url');
    const revokeObjectURL = vi.fn((_url: string) => undefined);
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    vi.stubGlobal('Blob', BlobStub);
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const w = mountModal();
    await flushPromises();
    await w.find('.tmpl-header').trigger('click');
    await flushPromises();
    const exportButton = w.findAll('.tmpl-actions button').find((b) => b.text() === '导出 JSON');
    expect(exportButton).toBeTruthy();
    await exportButton!.trigger('click');

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blobArg = createObjectURL.mock.calls[0]?.[0] as { parts: unknown[] } | undefined;
    expect(blobArg?.parts).toEqual([JSON.stringify(TEMPLATE, null, 2)]);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    const anchor = clickSpy.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(anchor.download).toBe('process_template_hci_6.12.0.json');
    expect(anchor.getAttribute('href')).toBe('blob:mock-url');
    expect(document.body.contains(anchor)).toBe(false);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-url');
    w.unmount();
  });

  it('删除模板：确认文案正确，确认后调用接口，失败/成功分别提示', async () => {
    api.getProcessTemplates.mockResolvedValue({ code: 0, data: TEMPLATES });
    const w = mountModal();
    await flushPromises();
    await w.find('.tmpl-header').trigger('click');
    await flushPromises();
    const clickDelete = async (): Promise<void> => {
      const button = w.findAll('.tmpl-actions button').find((b) => b.text() === '删除');
      expect(button).toBeTruthy();
      await button!.trigger('click');
    };

    await clickDelete();
    expect(dialogMock.warning).toHaveBeenCalledTimes(1);
    const options = dialogMock.warning.mock.calls[0]?.[0];
    expect(options?.content).toBe('确定要删除 HCI 6.12.0 模板吗？');
    expect(options?.positiveText).toBe('确定');
    expect(options?.negativeText).toBe('取消');
    expect(api.deleteProcessTemplate).not.toHaveBeenCalled();

    api.deleteProcessTemplate.mockResolvedValue({ code: 1, msg: '模板不存在' });
    await options?.onPositiveClick?.();
    await flushPromises();
    expect(api.deleteProcessTemplate).toHaveBeenCalledWith('hci', '6.12.0');
    expect(messageMock.error).toHaveBeenCalledWith('删除失败: 模板不存在');

    await clickDelete();
    const secondOptions = dialogMock.warning.mock.calls[1]?.[0];
    api.deleteProcessTemplate.mockResolvedValue({ code: 0 });
    await secondOptions?.onPositiveClick?.();
    await flushPromises();
    expect(messageMock.success).toHaveBeenCalledWith('已删除');
    expect(api.getProcessTemplates).toHaveBeenCalledTimes(2);
    w.unmount();
  });

  it('保存请求在途时禁止重复提交，关闭弹窗后过期响应不再提示', async () => {
    let resolveSave: (() => void) | undefined;
    api.saveProcessTemplate.mockImplementation(
      () =>
        new Promise<unknown>((resolve) => {
          resolveSave = () => resolve({ code: 0 });
        }),
    );
    const w = mountModal();
    await flushPromises();
    await w.find('#tmpl-new-version').setValue('6.12.0');
    const clickEmpty = async (): Promise<void> => {
      const button = w.findAll('button').find((b) => b.text() === '创建空模板');
      expect(button).toBeTruthy();
      await button!.trigger('click');
    };
    await clickEmpty();
    await clickEmpty();
    expect(api.saveProcessTemplate).toHaveBeenCalledTimes(1);
    await w.setProps({ show: false });
    await nextTick();
    resolveSave?.();
    await flushPromises();
    expect(messageMock.success).not.toHaveBeenCalledWith('模板创建成功');
    expect(api.getProcessTemplates).toHaveBeenCalledTimes(1);
    w.unmount();
  });
});
