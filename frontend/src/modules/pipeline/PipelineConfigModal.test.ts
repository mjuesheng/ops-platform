import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { NSelect } from 'naive-ui';
import {
  getCrhProductTree,
  getPipelineSyncConfig,
  getPipelineSyncPathOptions,
  savePipelineSyncConfig,
} from '../../api/pipeline';
import PipelineConfigModal from './PipelineConfigModal.vue';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');

  const NModal = defineComponent({
    name: 'NModal',
    props: {
      show: Boolean,
      preset: String,
      title: String,
      maskClosable: Boolean,
    },
    emits: ['update:show'],
    setup(props, { slots, emit }) {
      return () =>
        props.show
          ? h('div', { class: 'n-modal', role: 'dialog' }, [
              h('div', { class: 'n-modal-header' }, [
                h('span', { class: 'n-modal-title' }, props.title),
                h(
                  'button',
                  { class: 'n-modal-close', type: 'button', onClick: () => emit('update:show', false) },
                  'x',
                ),
              ]),
              slots.default?.(),
              slots.footer ? h('div', { class: 'n-modal-footer' }, slots.footer()) : null,
            ])
          : null;
    },
  });

  const NButton = defineComponent({
    name: 'NButton',
    props: {
      disabled: Boolean,
      loading: Boolean,
      type: String,
      size: String,
    },
    emits: ['click'],
    setup(props, { slots, emit }) {
      return () =>
        h(
          'button',
          {
            type: 'button',
            disabled: props.disabled || props.loading,
            'data-loading': props.loading ? 'true' : undefined,
            onClick: (event: MouseEvent) => emit('click', event),
          },
          slots.default?.(),
        );
    },
  });

  const NInput = defineComponent({
    name: 'NInput',
    inheritAttrs: false,
    props: {
      value: { type: String, default: '' },
      placeholder: { type: String, default: '' },
      inputProps: { type: Object, default: () => ({}) },
    },
    emits: ['update:value'],
    setup(props, { attrs, emit }) {
      return () =>
        h('input', {
          ...attrs,
          id: (props.inputProps as { id?: string }).id,
          value: props.value,
          placeholder: props.placeholder,
          onInput: (event: Event) =>
            emit('update:value', (event.target as HTMLInputElement).value),
        });
    },
  });

  const NCheckbox = defineComponent({
    name: 'NCheckbox',
    inheritAttrs: false,
    props: { checked: Boolean },
    emits: ['update:checked'],
    setup(props, { attrs, slots, emit }) {
      return () =>
        h('label', { ...attrs, class: 'n-checkbox' }, [
          h('input', {
            type: 'checkbox',
            checked: props.checked,
            onChange: (event: Event) =>
              emit('update:checked', (event.target as HTMLInputElement).checked),
          }),
          slots.default?.(),
        ]);
    },
  });

  const NSelect = defineComponent({
    name: 'NSelect',
    props: {
      value: { type: Array, default: () => [] },
      options: { type: Array, default: () => [] },
      placeholder: String,
      multiple: Boolean,
      filterable: Boolean,
    },
    emits: ['update:value'],
    setup(props) {
      return () =>
        h(
          'select',
          { multiple: true, class: 'n-select' },
          (props.options as Array<{ label: string; value: string }>).map((option) =>
            h(
              'option',
              {
                key: option.value,
                value: option.value,
                selected: (props.value as string[]).includes(option.value),
              },
              option.label,
            ),
          ),
        );
    },
  });

  const NSpin = defineComponent({
    name: 'NSpin',
    setup(_, { slots }) {
      return () => h('span', { class: 'n-spin' }, slots.default?.() ?? 'loading');
    },
  });

  return { NButton, NCheckbox, NInput, NModal, NSelect, NSpin };
});

vi.mock('../../api/pipeline', () => ({
  getPipelineSyncConfig: vi.fn(),
  savePipelineSyncConfig: vi.fn(),
  getPipelineSyncPathOptions: vi.fn(),
  getCrhProductTree: vi.fn(),
}));

const mockGetConfig = vi.mocked(getPipelineSyncConfig);
const mockSave = vi.mocked(savePipelineSyncConfig);
const mockGetPathOptions = vi.mocked(getPipelineSyncPathOptions);
const mockGetTree = vi.mocked(getCrhProductTree);

const CONFIG: Record<string, unknown> = {
  enabled: true,
  cron: '0 5 * * *',
  rules: [
    { product: 'HCI', version: '7.0.0', paths: ['/sf/a'] },
    { product: 'ACG', version: '5.0.0', paths: ['/acg/x'] },
  ],
  versions_by_product: { HCI: ['7.0.0'] },
  products: [
    { code: 'hci', name: 'HCI' },
    { code: 'scp', name: 'SCP' },
    { code: 'acg', name: 'ACG' },
  ],
};

const PRODUCT_TREE: Record<string, unknown> = {
  data: [{ name: 'HCI', versions: ['7.0.0', '7.1.0'] }],
};

const toastMock = vi.fn();

interface TestGlobals {
  PlatformProduct?: { current?: () => string | null };
  showToast?: (message: string, type?: string) => void;
}

const globalWindow = window as unknown as TestGlobals;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function button(wrapper: VueWrapper, text: string) {
  const found = wrapper.findAll('button').find((item) => item.text() === text);
  expect(found, `按钮「${text}」应存在`).toBeTruthy();
  return found!;
}

function optionLabels(wrapper: VueWrapper, index: number): string[] {
  const selects = wrapper.findAllComponents(NSelect);
  const options = selects[index].props('options') as Array<{ label: string; value: string }>;
  return options.map((option) => option.label);
}

async function mountOpenModal(): Promise<VueWrapper> {
  const wrapper = mount(PipelineConfigModal, { props: { show: false } });
  await wrapper.setProps({ show: true });
  await flushPromises();
  return wrapper;
}

beforeEach(() => {
  vi.resetAllMocks();
  mockGetConfig.mockResolvedValue(CONFIG);
  mockGetTree.mockResolvedValue(PRODUCT_TREE);
  mockGetPathOptions.mockResolvedValue({ paths: ['/sf/稳定'], tree_paths: ['/sf/目录'] });
  mockSave.mockResolvedValue({ success: true });
  globalWindow.PlatformProduct = { current: () => 'hci' };
  globalWindow.showToast = toastMock;
});

afterEach(() => {
  delete globalWindow.PlatformProduct;
  delete globalWindow.showToast;
});

describe('PipelineConfigModal · 打开与加载', () => {
  it('打开弹窗并行加载配置与 CRH 目录，渲染锚点、字段与已保存规则', async () => {
    const wrapper = mount(PipelineConfigModal, { props: { show: false } });
    expect(mockGetConfig).not.toHaveBeenCalled();
    expect(mockGetTree).not.toHaveBeenCalled();

    await wrapper.setProps({ show: true });
    await flushPromises();

    expect(mockGetConfig).toHaveBeenCalledTimes(1);
    expect(mockGetTree).toHaveBeenCalledTimes(1);
    const configSignal = mockGetConfig.mock.calls[0][0];
    expect(configSignal).toBeInstanceOf(AbortSignal);
    expect(mockGetTree.mock.calls[0][0]).toBe(configSignal);

    expect(wrapper.find('#config-modal').exists()).toBe(true);
    expect(wrapper.find('#pipeline-sync-config-body').exists()).toBe(true);
    expect(wrapper.find('#pipeline-sync-enabled').exists()).toBe(true);
    const checkbox = wrapper.find('#pipeline-sync-enabled input[type="checkbox"]');
    expect((checkbox.element as HTMLInputElement).checked).toBe(true);
    const cron = wrapper.find('#pipeline-sync-cron');
    expect((cron.element as HTMLInputElement).value).toBe('0 5 * * *');
    expect(wrapper.find('#sync-version-slot').exists()).toBe(true);
    expect(wrapper.find('#sync-version-new').exists()).toBe(true);
    expect(wrapper.find('#sync-rules-slot').exists()).toBe(true);
    expect(wrapper.find('#sync-version-count').text()).toBe('1 个版本');
    expect(wrapper.find('.pc-scope').text()).toBe('HCI');

    expect(mockGetPathOptions).toHaveBeenCalledTimes(1);
    expect(mockGetPathOptions).toHaveBeenCalledWith('HCI', '7.0.0', expect.any(AbortSignal));
    expect(mockGetPathOptions.mock.calls[0][2]).toBeInstanceOf(AbortSignal);

    expect(optionLabels(wrapper, 0)).toEqual(['7.0.0', '7.1.0']);
    expect(optionLabels(wrapper, 1)).toEqual(['/sf/稳定', '/sf/目录', '/sf/a']);
    expect(wrapper.text()).not.toContain('/acg/x');
    expect(wrapper.findAll('.pc-rule')).toHaveLength(1);
    expect(wrapper.find('.pc-rule-version').text()).toBe('7.0.0');
  });

  it('加载中显示 loading 并禁用取消、保存按钮，数据就绪后恢复正常', async () => {
    const cfg = deferred<Record<string, unknown>>();
    const tree = deferred<Record<string, unknown>>();
    mockGetConfig.mockReturnValueOnce(cfg.promise);
    mockGetTree.mockReturnValueOnce(tree.promise);

    const wrapper = mount(PipelineConfigModal, { props: { show: false } });
    await wrapper.setProps({ show: true });
    await flushPromises();

    expect(wrapper.find('#pipeline-sync-config-body').text()).toContain('正在加载同步配置…');
    expect(button(wrapper, '取消').attributes('disabled')).toBeDefined();
    expect(button(wrapper, '保存').attributes('disabled')).toBeDefined();
    expect(wrapper.find('.pc-form').exists()).toBe(false);

    cfg.resolve(CONFIG);
    await flushPromises();
    expect(wrapper.find('#pipeline-sync-config-body').text()).toContain('正在加载同步配置…');

    tree.resolve(PRODUCT_TREE);
    await flushPromises();
    expect(wrapper.find('#pipeline-sync-config-body').text()).not.toContain('正在加载同步配置…');
    expect(wrapper.find('.pc-form').exists()).toBe(true);
    expect(button(wrapper, '取消').attributes('disabled')).toBeUndefined();
    expect(button(wrapper, '保存').attributes('disabled')).toBeUndefined();
  });

  it('配置读取失败显示错误并禁用保存，点击重试后恢复表单与按钮', async () => {
    mockGetConfig.mockRejectedValueOnce(new Error('网络断开'));

    const wrapper = await mountOpenModal();
    expect(wrapper.find('.pc-error-text').text()).toBe('读取同步配置失败：网络断开');
    expect(button(wrapper, '保存').attributes('disabled')).toBeDefined();
    expect(button(wrapper, '取消').attributes('disabled')).toBeUndefined();
    expect(wrapper.find('.pc-form').exists()).toBe(false);

    await button(wrapper, '重试').trigger('click');
    await flushPromises();
    expect(mockGetConfig).toHaveBeenCalledTimes(2);
    expect(mockGetTree).toHaveBeenCalledTimes(2);
    expect(wrapper.find('.pc-error-text').exists()).toBe(false);
    expect(wrapper.find('.pc-form').exists()).toBe(true);
    expect(button(wrapper, '保存').attributes('disabled')).toBeUndefined();
    expect((wrapper.find('#pipeline-sync-cron').element as HTMLInputElement).value).toBe('0 5 * * *');
  });

  it('配置读取失败时同时中止 CRH 目录请求', async () => {
    const tree = deferred<Record<string, unknown>>();
    mockGetConfig.mockRejectedValueOnce(new Error('网络断开'));
    mockGetTree.mockReturnValueOnce(tree.promise);

    const wrapper = await mountOpenModal();

    const treeSignal = mockGetTree.mock.calls[0][0] as AbortSignal;
    expect(treeSignal.aborted).toBe(true);
    expect(wrapper.find('.pc-error-text').text()).toBe('读取同步配置失败：网络断开');
  });

  it('配置响应带 error 字段时显示后端错误文案', async () => {
    mockGetConfig.mockResolvedValueOnce({ error: '暂无权限' });
    const wrapper = await mountOpenModal();
    expect(wrapper.find('.pc-error-text').text()).toBe('读取同步配置失败：暂无权限');
    expect(wrapper.find('.pc-form').exists()).toBe(false);
    expect(button(wrapper, '保存').attributes('disabled')).toBeDefined();
  });

  it('CRH 目录请求失败时显示提示并回落到已同步版本，表单不受影响', async () => {
    mockGetTree.mockRejectedValueOnce(new Error('目录不可用'));
    const wrapper = await mountOpenModal();

    expect(wrapper.find('.pc-warn').text()).toBe(
      '版本候选读取 CRH 官方目录失败（目录不可用），当前只显示已同步过的版本。',
    );
    expect(wrapper.find('.pc-form').exists()).toBe(true);
    expect(optionLabels(wrapper, 0)).toEqual(['7.0.0']);
    expect(wrapper.find('#sync-version-count').text()).toBe('1 个版本');
  });

  it('CRH 目录响应带 error 字段时同样显示提示文案', async () => {
    mockGetTree.mockResolvedValueOnce({ error: '目录无权限' });
    const wrapper = await mountOpenModal();
    expect(wrapper.find('.pc-warn').text()).toContain('目录无权限');
    expect(wrapper.find('.pc-form').exists()).toBe(true);
  });

  it('当前工作区产品为 ACG 时只展示 ACG 规则', async () => {
    globalWindow.PlatformProduct = { current: () => 'acg' };
    const wrapper = await mountOpenModal();

    expect(wrapper.find('.pc-scope').text()).toBe('ACG');
    expect(wrapper.find('#sync-version-count').text()).toBe('1 个版本');
    expect(wrapper.find('.pc-rule-version').text()).toBe('5.0.0');
    expect(mockGetPathOptions).toHaveBeenCalledWith('ACG', '5.0.0', expect.any(AbortSignal));
    expect(optionLabels(wrapper, 0)).toEqual(['5.0.0']);
    expect(optionLabels(wrapper, 1)).toEqual(['/sf/稳定', '/sf/目录', '/acg/x']);
    expect(wrapper.text()).not.toContain('/sf/a');
  });

  it('配置响应结构异常（非 JSON/空对象）时禁用保存并提示格式异常', async () => {
    mockGetConfig.mockResolvedValueOnce({});
    const wrapper = await mountOpenModal();
    expect(wrapper.find('.pc-error-text').text()).toBe('读取同步配置失败：响应格式异常');
    expect(wrapper.find('.pc-form').exists()).toBe(false);
    expect(button(wrapper, '保存').attributes('disabled')).toBeDefined();

    mockGetConfig.mockResolvedValueOnce([] as unknown as Record<string, unknown>);
    await button(wrapper, '重试').trigger('click');
    await flushPromises();
    expect(wrapper.find('.pc-error-text').text()).toBe('读取同步配置失败：响应格式异常');
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('当前产品不在后端支持清单时提示不支持并禁止保存', async () => {
    globalWindow.PlatformProduct = { current: () => 'hosted_cloud' };
    const wrapper = await mountOpenModal();

    expect(wrapper.find('.pc-error-text').text()).toBe(
      '读取同步配置失败：当前产品（hosted_cloud）不支持流水线同步配置',
    );
    expect(wrapper.find('.pc-form').exists()).toBe(false);
    expect(button(wrapper, '保存').attributes('disabled')).toBeDefined();
  });

  it('历史 SCP 规则按别名归入 HCI 规则展示并保存', async () => {
    mockGetConfig.mockResolvedValueOnce({
      ...CONFIG,
      rules: [{ product: 'SCP', version: '5.0.0', paths: ['/scp/x'] }],
      versions_by_product: {},
    });
    const wrapper = await mountOpenModal();

    expect(wrapper.find('.pc-scope').text()).toBe('HCI');
    expect(wrapper.find('#sync-version-count').text()).toBe('1 个版本');
    expect(wrapper.find('.pc-rule-version').text()).toBe('5.0.0');
    expect(wrapper.text()).not.toContain('/acg/x');
    await button(wrapper, '保存').trigger('click');
    await flushPromises();
    expect(mockSave).toHaveBeenCalledWith({
      enabled: true,
      cron: '0 5 * * *',
      rules: [{ product: 'HCI', version: '5.0.0', paths: ['/scp/x'] }],
    });
  });
});

describe('PipelineConfigModal · 版本与路径编辑', () => {
  it('选择版本后新增路径规则并加载对应版本路径候选，取消版本后移除规则', async () => {
    const wrapper = await mountOpenModal();

    wrapper.findAllComponents(NSelect)[0].vm.$emit('update:value', ['7.0.0', '7.1.0']);
    await flushPromises();

    expect(wrapper.find('#sync-version-count').text()).toBe('2 个版本');
    expect(wrapper.findAll('.pc-rule')).toHaveLength(2);
    expect(mockGetPathOptions).toHaveBeenCalledWith('HCI', '7.1.0', expect.any(AbortSignal));
    expect(wrapper.findAll('.pc-rule-version').map((item) => item.text())).toEqual(['7.0.0', '7.1.0']);
    expect(optionLabels(wrapper, 2)).toEqual(['/sf/稳定', '/sf/目录']);

    wrapper.findAllComponents(NSelect)[0].vm.$emit('update:value', ['7.1.0']);
    await flushPromises();

    expect(wrapper.find('#sync-version-count').text()).toBe('1 个版本');
    expect(wrapper.findAll('.pc-rule')).toHaveLength(1);
    expect(wrapper.find('.pc-rule-version').text()).toBe('7.1.0');
    expect(optionLabels(wrapper, 1)).toEqual(['/sf/稳定', '/sf/目录']);
    expect(mockGetPathOptions).toHaveBeenCalledTimes(2);
  });

  it('手输新增版本校验空值、重复，成功后清空输入并加入候选与规则', async () => {
    const wrapper = await mountOpenModal();
    const input = wrapper.find('#sync-version-new');

    await input.setValue('');
    await button(wrapper, '添加版本').trigger('click');
    expect(toastMock).toHaveBeenLastCalledWith('请输入版本号', 'error');

    await input.setValue('   ');
    await button(wrapper, '添加版本').trigger('click');
    expect(toastMock).toHaveBeenLastCalledWith('请输入版本号', 'error');

    await input.setValue('7.0.0');
    await button(wrapper, '添加版本').trigger('click');
    expect(toastMock).toHaveBeenLastCalledWith('版本 7.0.0 已在列表里', 'error');
    expect(wrapper.findAll('.pc-rule')).toHaveLength(1);

    await input.setValue(' 7.2.0 ');
    await button(wrapper, '添加版本').trigger('click');
    await flushPromises();

    expect(toastMock).toHaveBeenCalledTimes(3);
    expect(wrapper.findAll('.pc-rule')).toHaveLength(2);
    expect(wrapper.findAll('.pc-rule-version').map((item) => item.text())).toEqual(['7.0.0', '7.2.0']);
    expect((input.element as HTMLInputElement).value).toBe('');
    expect(mockGetPathOptions).toHaveBeenCalledWith('HCI', '7.2.0', expect.any(AbortSignal));
    expect(optionLabels(wrapper, 0)).toEqual(['7.0.0', '7.1.0', '7.2.0']);

    await input.setValue('7.3.0');
    await input.trigger('keydown', { key: 'Enter' });
    await flushPromises();
    expect(wrapper.findAll('.pc-rule')).toHaveLength(3);
    expect(wrapper.findAll('.pc-rule-version').map((item) => item.text())).toEqual([
      '7.0.0',
      '7.2.0',
      '7.3.0',
    ]);
  });

  it('路径候选请求失败时显示错误与重试按钮，重试成功后恢复候选项', async () => {
    mockGetPathOptions
      .mockRejectedValueOnce(new Error('路径失败'))
      .mockResolvedValueOnce({ paths: ['/sf/a2'], tree_paths: [] });

    const wrapper = await mountOpenModal();
    expect(wrapper.find('.pc-path-error').text()).toContain('路径候选读取失败：路径失败');
    expect(optionLabels(wrapper, 1)).toEqual(['/sf/a']);

    const retry = wrapper
      .findAll('.pc-path-error button')
      .find((item) => item.text() === '重试');
    expect(retry, '路径错误块内应有重试按钮').toBeTruthy();
    await retry!.trigger('click');
    await flushPromises();

    expect(mockGetPathOptions).toHaveBeenCalledTimes(2);
    expect(wrapper.find('.pc-path-error').exists()).toBe(false);
    expect(optionLabels(wrapper, 1)).toEqual(['/sf/a2', '/sf/a']);
  });

  it('路径候选响应带 error 字段时显示对应错误文案', async () => {
    mockGetPathOptions.mockResolvedValueOnce({ error: '产品不存在' });
    const wrapper = await mountOpenModal();
    expect(wrapper.find('.pc-path-error').text()).toContain('路径候选读取失败：产品不存在');
  });
});

describe('PipelineConfigModal · 保存', () => {
  it('修改启用状态、cron 与路径后保存调用接口，成功提示并关闭', async () => {
    const wrapper = await mountOpenModal();

    await wrapper.find('#pipeline-sync-cron').setValue('0 6 * * *');
    await wrapper.find('#pipeline-sync-enabled input[type="checkbox"]').setValue(false);
    wrapper.findAllComponents(NSelect)[1].vm.$emit('update:value', ['/sf/稳定', '/sf/a']);
    await flushPromises();

    await button(wrapper, '保存').trigger('click');
    await flushPromises();

    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave).toHaveBeenCalledWith({
      enabled: false,
      cron: '0 6 * * *',
      rules: [
        { product: 'ACG', version: '5.0.0', paths: ['/acg/x'] },
        { product: 'HCI', version: '7.0.0', paths: ['/sf/稳定', '/sf/a'] },
      ],
    });
    expect(toastMock).toHaveBeenCalledWith('同步配置已保存，下一次定时同步即按新规则执行', 'success');
    expect(wrapper.emitted('update:show')).toEqual([[false]]);
  });

  it('cron 为空或版本没有路径前缀时不调用保存接口并提示校验错误', async () => {
    const wrapper = await mountOpenModal();

    await wrapper.find('#pipeline-sync-cron').setValue('');
    await button(wrapper, '保存').trigger('click');
    await flushPromises();
    expect(toastMock).toHaveBeenLastCalledWith('执行时间（cron）不能为空', 'error');
    expect(mockSave).not.toHaveBeenCalled();

    await wrapper.find('#pipeline-sync-cron').setValue('0 5 * * *');
    wrapper.findAllComponents(NSelect)[1].vm.$emit('update:value', []);
    await flushPromises();
    await button(wrapper, '保存').trigger('click');
    await flushPromises();
    expect(toastMock).toHaveBeenLastCalledWith('7.0.0 至少要选一个路径前缀', 'error');
    expect(mockSave).not.toHaveBeenCalled();
    expect(wrapper.emitted('update:show')).toBeUndefined();
  });

  it('保存响应带 error 或请求异常时提示失败且不关闭弹窗', async () => {
    mockSave.mockResolvedValueOnce({ error: '写配置失败' });
    const wrapper = await mountOpenModal();

    await button(wrapper, '保存').trigger('click');
    await flushPromises();
    expect(toastMock).toHaveBeenLastCalledWith('保存失败：写配置失败', 'error');
    expect(wrapper.emitted('update:show')).toBeUndefined();

    mockSave.mockRejectedValueOnce(new Error('网络断开'));
    await button(wrapper, '保存').trigger('click');
    await flushPromises();
    expect(toastMock).toHaveBeenLastCalledWith('保存失败：网络断开', 'error');
    expect(wrapper.emitted('update:show')).toBeUndefined();
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(wrapper.find('#config-modal').exists()).toBe(true);
  });

  it('保存过程中禁用按钮并防止重复提交，完成后恢复可用', async () => {
    const pending = deferred<{ success: boolean }>();
    mockSave.mockReturnValueOnce(pending.promise);
    const wrapper = await mountOpenModal();

    await button(wrapper, '保存').trigger('click');
    await flushPromises();
    await button(wrapper, '保存').trigger('click');
    await flushPromises();

    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(button(wrapper, '保存').attributes('data-loading')).toBe('true');
    expect(button(wrapper, '保存').attributes('disabled')).toBeDefined();
    expect(button(wrapper, '取消').attributes('disabled')).toBeDefined();

    pending.resolve({ success: true });
    await flushPromises();

    expect(toastMock).toHaveBeenCalledWith('同步配置已保存，下一次定时同步即按新规则执行', 'success');
    expect(wrapper.emitted('update:show')).toEqual([[false]]);
    expect(button(wrapper, '保存').attributes('data-loading')).toBeUndefined();
    expect(button(wrapper, '保存').attributes('disabled')).toBeUndefined();
    expect(button(wrapper, '取消').attributes('disabled')).toBeUndefined();
  });

  it('保存过程中关闭按钮与 expose.close 均被拦截，完成后才关闭', async () => {
    const pending = deferred<{ success: boolean }>();
    mockSave.mockReturnValueOnce(pending.promise);
    const wrapper = await mountOpenModal();

    await button(wrapper, '保存').trigger('click');
    await flushPromises();
    expect(button(wrapper, '保存').attributes('data-loading')).toBe('true');

    await wrapper.find('.n-modal-close').trigger('click');
    const exposed = wrapper.vm as unknown as { close: () => void };
    exposed.close();
    expect(wrapper.emitted('update:show')).toBeUndefined();

    pending.resolve({ success: true });
    await flushPromises();
    expect(wrapper.emitted('update:show')).toEqual([[false]]);
  });
});

describe('PipelineConfigModal · 关闭与清理', () => {
  it('取消、右上角关闭与 expose.close 都 emit 关闭事件且不保存', async () => {
    const wrapper = await mountOpenModal();

    await button(wrapper, '取消').trigger('click');
    expect(wrapper.emitted('update:show')).toEqual([[false]]);

    await wrapper.find('.n-modal-close').trigger('click');
    expect(wrapper.emitted('update:show')).toEqual([[false], [false]]);

    const exposed = wrapper.vm as unknown as { open: () => void; close: () => void };
    exposed.close();
    expect(wrapper.emitted('update:show')).toEqual([[false], [false], [false]]);

    exposed.open();
    expect(wrapper.emitted('update:show')).toEqual([[false], [false], [false], [true]]);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('关闭弹窗时中止在途配置请求并清理状态，重新打开重新加载原始配置', async () => {
    const cfg = deferred<Record<string, unknown>>();
    mockGetConfig.mockReturnValueOnce(cfg.promise);
    const wrapper = mount(PipelineConfigModal, { props: { show: false } });
    await wrapper.setProps({ show: true });
    await flushPromises();

    const signal = mockGetConfig.mock.calls[0][0] as AbortSignal;
    expect(signal.aborted).toBe(false);
    await wrapper.setProps({ show: false });
    await flushPromises();
    expect(signal.aborted).toBe(true);
    expect(wrapper.find('#config-modal').exists()).toBe(false);
    cfg.resolve(CONFIG);

    await wrapper.setProps({ show: true });
    await flushPromises();
    expect(mockGetConfig).toHaveBeenCalledTimes(2);
    expect(wrapper.find('.pc-form').exists()).toBe(true);
    expect(wrapper.find('#sync-version-count').text()).toBe('1 个版本');

    await wrapper.find('#pipeline-sync-cron').setValue('9 9 * * *');
    await flushPromises();
    expect((wrapper.find('#pipeline-sync-cron').element as HTMLInputElement).value).toBe('9 9 * * *');
    await wrapper.setProps({ show: false });
    await flushPromises();
    await wrapper.setProps({ show: true });
    await flushPromises();
    expect(mockGetConfig).toHaveBeenCalledTimes(3);
    expect((wrapper.find('#pipeline-sync-cron').element as HTMLInputElement).value).toBe('0 5 * * *');
    expect(wrapper.find('#config-modal').exists()).toBe(true);
  });

  it('卸载组件时中止在途的配置与路径候选请求', async () => {
    const cfg = deferred<Record<string, unknown>>();
    mockGetConfig.mockReturnValueOnce(cfg.promise);
    const first = mount(PipelineConfigModal, { props: { show: false } });
    await first.setProps({ show: true });
    await flushPromises();
    const configSignal = mockGetConfig.mock.calls[0][0] as AbortSignal;
    first.unmount();
    expect(configSignal.aborted).toBe(true);
    cfg.resolve(CONFIG);

    const pendingPath = deferred<{ paths: string[]; tree_paths: string[] }>();
    mockGetPathOptions.mockReturnValueOnce(pendingPath.promise);
    const second = await mountOpenModal();
    expect(mockGetPathOptions.mock.calls.at(-1)?.[0]).toBe('HCI');
    const pathSignal = mockGetPathOptions.mock.calls.at(-1)?.[2] as AbortSignal;
    expect(pathSignal.aborted).toBe(false);
    second.unmount();
    expect(pathSignal.aborted).toBe(true);
    pendingPath.resolve({ paths: [], tree_paths: [] });
    await flushPromises();
    expect(mockGetPathOptions).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();
  });
});
