import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';

vi.mock('naive-ui', async () => {
  const { defineComponent, h } = await import('vue');
  return {
    NButton: defineComponent({
      props: ['size', 'type', 'loading'],
      emits: ['click'],
      setup(_props, { slots, emit }) {
        return () =>
          h('button', { class: 'n-button-stub', onClick: () => emit('click') }, [
            slots.icon?.(),
            slots.default?.(),
          ]);
      },
    }),
    NInput: defineComponent({
      props: ['value', 'size', 'placeholder', 'inputProps'],
      emits: ['update:value'],
      setup(props, { emit }) {
        return () =>
          h('input', {
            class: 'n-input-stub',
            value: props.value ?? '',
            placeholder: props.placeholder,
            'aria-label': (props.inputProps as Record<string, string> | undefined)?.['aria-label'],
            onInput: (e: Event) =>
              emit('update:value', (e.target as HTMLInputElement).value),
          });
      },
    }),
    NSpin: defineComponent({
      setup: () => () => h('div', { class: 'n-spin-stub' }),
    }),
  };
});

import ModelLibraryPage from './ModelLibraryPage.vue';

const SAMPLE_SPEC = {
  id: 'fault/sampleDemo', name: 'sampleDemo', group: '示例',
  search_terms: ['sample'], interfaces: [],
};

const CPU_SPEC = {
  id: 'fault/CpuBurn', name: 'CpuBurn', group: 'L1_hardware',
  search_terms: ['CpuBurn', 'stress-ng'], products: ['HCI', 'SCP'],
  capability: '能力: CPU 压测\n影响: 只读\n# TODO: 待审核',
  docstring: 'CPU 文档', script: 'scripts/cpu.py', handler: 'cpu_handler',
  model_title: '故障模型',
  interfaces: [
    {
      name: 'run',
      input: {
        name: 'RunIn',
        fields: [
          { name: 'minutes', type: 'int', required: true, default: 5, description: '时长', unit: '分钟', range: '1-60', example: 10 },
          { name: 'mode', type: 'str', required: false, description: '' },
        ],
      },
      output: { name: 'RunOut', fields: [] },
    },
  ],
};

const DISK_SPEC = {
  id: 'fault/DiskFull', name: 'DiskFull', group: 'L2_kernel',
  search_terms: ['DiskFull', 'disk'], products: ['HCI'],
  model_title: '故障模型', interfaces: [],
};

const PING_SPEC = {
  id: 'net/ping', name: 'Ping', group: '',
  search_terms: ['ping'], products: [],
  model_title: '网络模型', interfaces: [],
};

const MODEL_FAULT = {
  key: 'fault', title: '故障模型', name: 'fault', description: '故障描述', spec_count: 3,
  specs: [SAMPLE_SPEC, CPU_SPEC, DISK_SPEC],
};
const MODEL_NET = {
  key: 'net', title: '网络模型', name: 'net', description: '网络描述', spec_count: 1,
  specs: [PING_SPEC],
};

const CATALOG = {
  summary: { models: 2, specs: 4, interfaces: 2 },
  models: [MODEL_FAULT, MODEL_NET],
  usage_scenarios: { note: '场景说明' },
};

const SPECS: Record<string, unknown> = {
  'fault/CpuBurn': CPU_SPEC,
  'fault/DiskFull': DISK_SPEC,
  'fault/sampleDemo': SAMPLE_SPEC,
  'net/ping': PING_SPEC,
};

let fetchMock: ReturnType<typeof vi.fn>;
let catalogResponse: unknown;
let specMessage: string | null;
let catalogDelay: (() => Promise<void>) | null;
const specDelays: Record<string, () => Promise<void>> = {};

function jsonResponse(body: unknown, ok = true, status = 200) {
  return Promise.resolve({ ok, status, json: async () => body });
}

beforeEach(() => {
  catalogResponse = CATALOG;
  specMessage = null;
  catalogDelay = null;
  for (const k of Object.keys(specDelays)) delete specDelays[k];
  fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url === '/api/testclaw/model-library') {
      if (catalogDelay) await catalogDelay();
      return jsonResponse({ success: true, data: catalogResponse });
    }
    if (url.startsWith('/api/testclaw/model-library/spec?id=')) {
      const id = decodeURIComponent(url.split('id=')[1]);
      if (specDelays[id]) await specDelays[id]();
      if (specMessage) return jsonResponse({ success: false, message: specMessage }, false, 500);
      const spec = SPECS[id];
      if (!spec) return jsonResponse({ success: false, message: `missing ${id}` }, false, 404);
      return jsonResponse({ success: true, data: spec });
    }
    return jsonResponse({ success: false, message: 'unexpected' }, false, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

async function mountPage() {
  const w = mount(ModelLibraryPage);
  await flushPromises();
  await flushPromises();
  return w;
}

function buttonByText(w: VueWrapper, text: string) {
  return w.findAll('button').find((b) => b.text().includes(text))!;
}

describe('ModelLibraryPage · 加载与展示', () => {
  it('加载目录、自动打开首个非 sample/demo 类型并渲染字段表', async () => {
    const w = await mountPage();

    expect(fetchMock.mock.calls[0][0]).toBe('/api/testclaw/model-library');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/testclaw/model-library/spec?id=fault%2FCpuBurn');
    // 页头只保留标题，不再展示「N 个模型 · N 个类型 · N 个接口」汇总
    expect(w.find('#ml-sub').exists()).toBe(false);
    expect(w.find('.header').text()).not.toContain('个模型');
    expect(w.find('.header h1').text()).toBe('模型库');
    expect(w.find('#ml-count').text()).toBe('4 个类型');

    const indexButtons = w.findAll('.ml-index-model');
    expect(indexButtons.map((b) => b.find('.ml-index-title').text())).toEqual([
      '全部模型', '故障模型', '网络模型',
    ]);
    expect(indexButtons.map((b) => b.find('.ml-index-sub').text())).toEqual(['4', '3', '1']);
    expect(indexButtons[0].attributes('aria-pressed')).toBe('true');

    const faultHead = w.find('.ml-model-head[data-ml-key="fault"]');
    expect(faultHead.attributes('aria-expanded')).toBe('true');
    expect(faultHead.text()).toContain('故障模型');
    expect(faultHead.text()).toContain('3');

    expect(w.find('.ml-cat-head[data-ml-key="fault/L1_hardware"]').attributes('aria-expanded')).toBe('true');
    expect(w.findAll('.ml-spec-item').some((b) => b.text() === 'CpuBurn')).toBe(true);

    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');
    const meta = w.findAll('#ml-spec-meta span').map((s) => s.text());
    expect(meta).toEqual(['故障模型', 'L1_hardware', 'HCI、SCP']);
    const view = w.find('#ml-spec-view');
    expect(view.text()).toContain('CPU 文档');
    expect(view.text()).toContain('脚本 scripts/cpu.py；Handler cpu_handler');
    expect(view.findAll('.ml-cap-row').map((r) => `${r.find('.ml-cap-label').text()}=${r.find('.ml-cap-text').text()}`)).toEqual([
      '能力=CPU 压测', '影响=只读', '待办=待审核',
    ]);
    expect(view.findAll('.ml-iface')).toHaveLength(1);
    expect(view.find('.ml-iface-name').text()).toBe('run');
    expect(view.findAll('.ml-iface-count').map((s) => s.text())).toEqual([
      '入参 2 · 出参 0', '2 字段', '0 字段',
    ]);
    const rows = view.findAll('table[aria-label="入参字段"] tbody tr');
    expect(rows).toHaveLength(2);
    expect(rows[0].text()).toContain('minutes');
    expect(rows[0].text()).toContain('int');
    expect(rows[0].find('.ml-field-req').classes()).toContain('yes');
    expect(rows[0].find('.ml-field-req').text()).toBe('必填');
    expect(rows[0].find('.ml-field-default').text()).toBe('5');
    expect(rows[0].find('.ml-field-default').attributes('title')).toBe('5');
    expect(rows[0].find('.ml-field-meta').text()).toBe('单位 分钟；范围 1-60；示例 10');
    expect(rows[1].find('.ml-field-req').classes()).toContain('no');
    expect(rows[1].find('.ml-field-req').text()).toBe('—');
    expect(rows[1].find('.ml-field-desc').text()).toBe('—');
    const outRows = view.find('table[aria-label="出参字段"] tbody tr');
    expect(outRows.text()).toContain('无字段');
    w.unmount();
  });

  it('加载目录失败显示错误文案，刷新可恢复', async () => {
    fetchMock.mockImplementationOnce(() =>
      jsonResponse({ success: false, message: 'boom' }, false, 500),
    );
    const w = mount(ModelLibraryPage);
    await flushPromises();
    expect(w.find('#ml-index .ml-error').text()).toBe('模型库加载失败：boom');
    expect(w.find('#ml-sub').exists()).toBe(false);
    expect(w.find('#ml-count').text()).toBe('');
    expect(w.findAll('.ml-model-head')).toHaveLength(0);

    await buttonByText(w, '刷新').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#ml-count').text()).toBe('4 个类型');
    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');
    w.unmount();
  });

  it('目录数据不完整时给出旧文案', async () => {
    fetchMock.mockImplementationOnce(() => jsonResponse({ success: true, data: {} }));
    const w = mount(ModelLibraryPage);
    await flushPromises();
    expect(w.find('#ml-index .ml-error').text()).toBe('模型库加载失败：服务返回的模型目录不完整，请刷新重试。');
    w.unmount();
  });

  it('类型加载失败时显示类型加载失败文案且保留标题', async () => {
    specMessage = 'spec boom';
    const w = await mountPage();
    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');
    expect(w.find('#ml-spec-view .ml-error').text()).toBe('类型加载失败：spec boom');
    w.unmount();
  });
});

describe('ModelLibraryPage · 搜索与筛选', () => {
  it('搜索按模型/类型/字段词过滤目录与索引', async () => {
    const w = await mountPage();
    const input = w.find('input[aria-label="搜索模型、类型或字段"]');

    await input.setValue('stress-ng');
    expect(w.find('#ml-count').text()).toBe('全库检索 · 1 个类型');
    expect(w.findAll('.ml-index-model').map((b) => b.find('.ml-index-title').text())).toEqual([
      '全部模型', '故障模型',
    ]);
    expect(w.findAll('.ml-spec-item').map((b) => b.text())).toEqual(['CpuBurn']);

    await input.setValue('nope');
    expect(w.find('#ml-count').text()).toBe('全库检索 · 0 个类型');
    expect(w.find('#ml-tree .ml-empty').text()).toBe('没有匹配的类型。');

    await input.setValue('');
    expect(w.find('#ml-count').text()).toBe('4 个类型');
    expect(w.findAll('.ml-spec-item').map((b) => b.text()).sort()).toEqual(['CpuBurn', 'DiskFull', 'Ping', 'sampleDemo']);
    w.unmount();
  });

  it('模型 spec 为空的模型搜索命中时显示“没有匹配的类型”，不渲染空分组头', async () => {
    catalogResponse = {
      summary: { models: 1, specs: 0, interfaces: 0 },
      models: [{ key: 'empty', title: '空模型', name: 'empty', spec_count: 0, specs: [] }],
    };
    const w = await mountPage();
    expect(w.find('#ml-count').text()).toBe('0 个类型');
    expect(w.find('#ml-tree .ml-empty').text()).toBe('没有匹配的类型。');
    expect(w.findAll('.ml-model-head')).toHaveLength(0);
    w.unmount();
  });

  it('模型索引筛选切换、再次点击取消，并自动打开该模型第一个类型', async () => {
    const w = await mountPage();
    const netBtn = w.find('.ml-index-model[data-ml-key="net"]');
    await netBtn.trigger('click');
    await flushPromises();
    await flushPromises();

    expect(netBtn.attributes('aria-pressed')).toBe('true');
    expect(w.findAll('.ml-model-head').map((b) => b.attributes('data-ml-key'))).toEqual(['net']);
    expect(w.find('#ml-spec-title').text()).toBe('Ping');
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/testclaw/model-library/spec?id=net%2Fping')).toBe(true);
    expect(w.find('#ml-spec-view').text()).toContain('该类型没有声明接口。');
    expect(w.findAll('#ml-spec-meta span').map((s) => s.text())).toEqual(['网络模型', '未分类', '未标注产品']);

    await netBtn.trigger('click');
    await flushPromises();
    expect(netBtn.attributes('aria-pressed')).toBe('false');
    expect(w.findAll('.ml-model-head').map((b) => b.attributes('data-ml-key'))).toEqual(['fault', 'net']);
    w.unmount();
  });

  it('模型与分组可折叠展开；点类型切换详情', async () => {
    const w = await mountPage();
    const faultHead = w.find('.ml-model-head[data-ml-key="fault"]');
    await faultHead.trigger('click');
    expect(faultHead.attributes('aria-expanded')).toBe('false');
    await faultHead.trigger('click');
    expect(faultHead.attributes('aria-expanded')).toBe('true');

    const catHead = w.find('.ml-cat-head[data-ml-key="fault/L1_hardware"]');
    await catHead.trigger('click');
    expect(catHead.attributes('aria-expanded')).toBe('false');
    await catHead.trigger('click');
    expect(catHead.attributes('aria-expanded')).toBe('true');

    const diskItem = w.find('.ml-spec-item[data-ml-key="fault/DiskFull"]');
    await diskItem.trigger('click');
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('DiskFull');
    expect(w.find('.ml-spec-item[data-ml-key="fault/DiskFull"]').attributes('aria-current')).toBe('true');
    expect(w.find('#ml-spec-view').text()).toContain('该类型没有声明接口。');
    w.unmount();
  });
});

describe('ModelLibraryPage · 交互与生命周期', () => {
  it('使用场景页签切换并显示占位说明', async () => {
    const w = await mountPage();
    await w.find('#ml-tab-scenes').trigger('click');
    expect(w.find('#ml-panel-specs').attributes('hidden')).toBeDefined();
    expect(w.find('#ml-panel-scenes').attributes('hidden')).toBeUndefined();
    expect(w.find('#ml-scenes').text()).toBe('场景说明');
    expect(w.find('#ml-tab-scenes').classes()).toContain('active');
    await w.find('#ml-tab-specs').trigger('click');
    expect(w.find('#ml-panel-specs').attributes('hidden')).toBeUndefined();
    expect(w.find('#ml-panel-scenes').attributes('hidden')).toBeDefined();
    w.unmount();
  });

  it('刷新按钮重新请求目录并恢复到首个类型；返回按钮走 goBackToPreviousPage', async () => {
    const w = await mountPage();
    catalogResponse = { ...CATALOG, summary: { models: 9, specs: 99, interfaces: 88 } };
    const before = fetchMock.mock.calls.filter((c) => c[0] === '/api/testclaw/model-library').length;
    await buttonByText(w, '刷新').trigger('click');
    await flushPromises();
    await flushPromises();
    // 刷新确实重新请求了目录（返回的数据不带汇总文本，页头不再展示旧汇总）
    expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/testclaw/model-library').length).toBe(before + 1);
    expect(w.find('#ml-sub').exists()).toBe(false);
    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');

    const backSpy = vi.fn();
    (window as unknown as { goBackToPreviousPage?: () => void }).goBackToPreviousPage = backSpy;
    await buttonByText(w, '返回').trigger('click');
    expect(backSpy).toHaveBeenCalledTimes(1);
    delete (window as unknown as { goBackToPreviousPage?: () => void }).goBackToPreviousPage;
    w.unmount();
  });

  it('activate 事件仅在目录为空时加载；deactivate 不清缓存', async () => {
    const w = mount(ModelLibraryPage);
    await flushPromises();
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event('model-library-activate'));
    await flushPromises();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    window.dispatchEvent(new Event('model-library-deactivate'));
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');
    w.unmount();
  });

  it('旧详情请求晚到时不会覆盖当前选中的类型，并取消前一个类型请求', async () => {
    const w = await mountPage();
    let releaseDisk: () => void = () => {};
    specDelays['fault/DiskFull'] = () => new Promise<void>((resolve) => { releaseDisk = resolve; });

    const diskItem = w.find('.ml-spec-item[data-ml-key="fault/DiskFull"]');
    await diskItem.trigger('click');
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('DiskFull');
    expect(w.find('#ml-spec-view .loading')).toBeTruthy();
    const diskCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('fault%2FDiskFull'))!;
    const diskSignal = (diskCall[1] as RequestInit | undefined)?.signal as AbortSignal;
    expect(diskSignal.aborted).toBe(false);

    const pingItem = w.find('.ml-spec-item[data-ml-key="fault/CpuBurn"]');
    await pingItem.trigger('click');
    await flushPromises();
    expect(diskSignal.aborted).toBe(true);
    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');
    expect(w.find('#ml-spec-view').text()).toContain('CPU 文档');

    releaseDisk();
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');
    expect(w.find('#ml-spec-view').text()).toContain('CPU 文档');
    expect(w.find('#ml-spec-view').text()).not.toContain('DiskFull');
    w.unmount();
  });

  it('卸载时取消进行中的目录请求，并移除 activate 监听', async () => {
    let release: () => void = () => {};
    catalogDelay = () => new Promise<void>((resolve) => { release = resolve; });
    const w = mount(ModelLibraryPage);
    await flushPromises();
    const call = fetchMock.mock.calls.find((c) => c[0] === '/api/testclaw/model-library')!;
    const signal = (call[1] as RequestInit | undefined)?.signal as AbortSignal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);

    const callsBeforeUnmount = fetchMock.mock.calls.length;
    w.unmount();
    expect(signal.aborted).toBe(true);
    release();
    await flushPromises();
    expect(fetchMock.mock.calls.length).toBe(callsBeforeUnmount);

    // 卸载后事件监听已移除，不再触发新的目录请求
    window.dispatchEvent(new Event('model-library-activate'));
    await flushPromises();
    expect(fetchMock.mock.calls.length).toBe(callsBeforeUnmount);
  });

  it('卸载时取消进行中的类型请求', async () => {
    const w = await mountPage();
    let releaseDisk: () => void = () => {};
    specDelays['fault/DiskFull'] = () => new Promise<void>((resolve) => { releaseDisk = resolve; });
    await w.find('.ml-spec-item[data-ml-key="fault/DiskFull"]').trigger('click');
    await flushPromises();
    const diskCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('fault%2FDiskFull'))!;
    const diskSignal = (diskCall[1] as RequestInit | undefined)?.signal as AbortSignal;
    expect(diskSignal.aborted).toBe(false);
    w.unmount();
    expect(diskSignal.aborted).toBe(true);
    releaseDisk();
    await flushPromises();
  });

  it('刷新时取消进行中的类型请求，晚到响应不覆盖刷新结果', async () => {
    const w = await mountPage();
    let releaseDisk: () => void = () => {};
    specDelays['fault/DiskFull'] = () => new Promise<void>((resolve) => { releaseDisk = resolve; });

    await w.find('.ml-spec-item[data-ml-key="fault/DiskFull"]').trigger('click');
    await flushPromises();
    const diskCall = fetchMock.mock.calls.find((c) => String(c[0]).includes('fault%2FDiskFull'))!;
    const diskSignal = (diskCall[1] as RequestInit | undefined)?.signal as AbortSignal;
    expect(diskSignal.aborted).toBe(false);

    await buttonByText(w, '刷新').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(diskSignal.aborted).toBe(true);
    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');

    releaseDisk();
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('CpuBurn');
    expect(w.find('#ml-spec-view').text()).toContain('CPU 文档');
    expect(w.find('#ml-spec-view').text()).not.toContain('DiskFull');
    w.unmount();
  });

  it('刷新失败时复位 spec 状态：被中止的请求不再让右侧停在加载态', async () => {
    const w = await mountPage();
    let releaseDisk: () => void = () => {};
    specDelays['fault/DiskFull'] = () => new Promise<void>((resolve) => { releaseDisk = resolve; });

    await w.find('.ml-spec-item[data-ml-key="fault/DiskFull"]').trigger('click');
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('DiskFull');
    expect(w.find('#ml-spec-view .loading')).toBeTruthy();

    fetchMock.mockImplementationOnce(() => jsonResponse({ success: false, message: 'refresh boom' }, false, 500));
    await buttonByText(w, '刷新').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#ml-index .ml-error').text()).toBe('模型库加载失败：refresh boom');
    expect(w.find('#ml-spec-title').text()).toBe('未选择类型');
    expect(w.find('#ml-spec-view .loading').exists()).toBe(false);

    releaseDisk();
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('未选择类型');
    expect(w.find('#ml-spec-view .loading').exists()).toBe(false);
    w.unmount();
  });

  it('刷新后目录没有类型时清掉旧 spec，不残留上一次详情', async () => {
    const w = await mountPage();
    await w.find('.ml-spec-item[data-ml-key="fault/DiskFull"]').trigger('click');
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('DiskFull');

    catalogResponse = {
      summary: { models: 1, specs: 0, interfaces: 0 },
      models: [{ key: 'empty', title: '空模型', name: 'empty', spec_count: 0, specs: [] }],
    };
    await buttonByText(w, '刷新').trigger('click');
    await flushPromises();
    await flushPromises();
    expect(w.find('#ml-spec-title').text()).toBe('未选择类型');
    expect(w.find('#ml-spec-view .loading').exists()).toBe(false);
    expect(w.find('#ml-spec-view').text()).not.toContain('DiskFull');
    expect(w.find('#ml-spec-view').text()).toContain('从类型目录选择一个类型。');
    w.unmount();
  });
});
