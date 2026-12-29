import { flushPromises, mount, type VueWrapper } from '@vue/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h } from 'vue';
import type { PropType, VNode, VNodeChild } from 'vue';
import type { ImportClusterRow, ImportNodeRow } from '../../api/ops';
import OpsImportDialogs from './OpsImportDialogs.vue';

/**
 * 导入环境双弹窗单测：打开加载与筛选提示、行选/全选/清理、节点默认勾选与保存 []/子集、
 * 导入与移除的成功/失败/busy/刷新/竞态/关闭与卸载中止。
 * naive-ui 组件以轻量 stub 代替，接口、window.confirm 与 window.loadEnvData 整体 mock。
 */

const apiMocks = vi.hoisted(() => ({
  searchImportClustersRaw: vi.fn(),
  fetchImportNodesByEnvIdRaw: vi.fn(),
  fetchImportedNodesRaw: vi.fn(),
  importEnvironmentsRaw: vi.fn(),
  batchRemoveEnvironmentsRaw: vi.fn(),
  removeEnvironmentByKeyRaw: vi.fn(),
}));

vi.mock('../../api/ops', () => ({
  searchImportClustersRaw: apiMocks.searchImportClustersRaw,
  fetchImportNodesByEnvIdRaw: apiMocks.fetchImportNodesByEnvIdRaw,
  fetchImportedNodesRaw: apiMocks.fetchImportedNodesRaw,
  importEnvironmentsRaw: apiMocks.importEnvironmentsRaw,
  batchRemoveEnvironmentsRaw: apiMocks.batchRemoveEnvironmentsRaw,
  removeEnvironmentByKeyRaw: apiMocks.removeEnvironmentByKeyRaw,
}));

vi.mock('naive-ui', () => ({
  NButton: defineComponent({
    name: 'NButton',
    inheritAttrs: false,
    props: {
      disabled: { type: Boolean, default: false },
      type: { type: String, default: 'default' },
      size: { type: String, default: 'medium' },
      attrType: { type: String, default: 'button' },
    },
    emits: ['click'],
    setup(props, { slots, emit, attrs }) {
      return () =>
        h(
          'button',
          {
            ...attrs,
            type: props.attrType,
            disabled: props.disabled,
            onClick: (event: MouseEvent) => {
              if (!props.disabled) emit('click', event);
            },
          },
          slots.default?.(),
        );
    },
  }),
  NInput: defineComponent({
    name: 'NInput',
    inheritAttrs: false,
    props: {
      value: { type: String, default: '' },
      type: { type: String, default: 'text' },
      placeholder: { type: String, default: '' },
      inputProps: {
        type: Object as () => Record<string, unknown>,
        default: () => ({}),
      },
    },
    emits: ['update:value'],
    setup(props, { attrs, emit }) {
      return () =>
        h('input', {
          ...attrs,
          type: props.type,
          ...props.inputProps,
          placeholder: props.placeholder,
          value: props.value,
          onInput: (event: Event) =>
            emit('update:value', (event.target as HTMLInputElement).value),
        });
    },
  }),
  NSelect: defineComponent({
    name: 'NSelect',
    props: {
      value: { type: String, default: '' },
      options: {
        type: Array as () => { label: string; value: string }[],
        default: () => [],
      },
    },
    emits: ['update:value'],
    setup(props, { emit, attrs }) {
      return () =>
        h(
          'select',
          {
            ...attrs,
            value: props.value,
            onChange: (event: Event) =>
              emit('update:value', (event.target as HTMLSelectElement).value),
          },
          props.options.map((option) =>
            h('option', { key: option.value, value: option.value }, option.label),
          ),
        );
    },
  }),
  NDataTable: defineComponent({
    name: 'NDataTable',
    props: {
      columns: {
        type: Array as PropType<
          {
            key?: string;
            title?: string | (() => VNodeChild);
            render?: (row: Record<string, unknown>) => VNodeChild;
          }[]
        >,
        default: () => [],
      },
      data: {
        type: Array as PropType<Record<string, unknown>[]>,
        default: () => [],
      },
      rowKey: {
        type: [String, Function] as PropType<
          string | ((row: Record<string, unknown>) => string | number)
        >,
        default: '',
      },
      loading: { type: Boolean, default: false },
      pagination: {
        type: [Boolean, Object] as PropType<boolean | Record<string, unknown>>,
        default: false,
      },
    },
    setup(props, { slots }) {
      return () => {
        const rows = props.data || [];
        const columns = props.columns || [];
        const children: VNode[] = [];
        if (props.loading) children.push(h('div', { class: 'data-table-loading' }, '加载中…'));
        if (rows.length) {
          children.push(
            h(
              'div',
              { class: 'data-table-head' },
              columns.map((col) =>
                h(
                  'div',
                  { key: col.key ?? '', class: 'data-table-th' },
                  (typeof col.title === 'function' ? col.title() : col.title ?? '') ?? '',
                ),
              ),
            ),
          );
          rows.forEach((row, index) => {
            const key =
              typeof props.rowKey === 'function'
                ? props.rowKey(row)
                : String(row[String(props.rowKey || '')] ?? index);
            children.push(
              h(
                'div',
                { key, class: 'data-table-row' },
                columns.map((col) =>
                  h(
                    'div',
                    { key: col.key ?? '', class: 'data-table-td' },
                    (col.render ? col.render(row) : String(row[col.key ?? ''] ?? '—')) ?? '',
                  ),
                ),
              ),
            );
          });
        } else if (!props.loading) {
          children.push(
            h('div', { class: 'data-table-empty' }, slots.empty ? slots.empty() : '暂无数据'),
          );
        }
        return h('div', { class: 'data-table-stub' }, children);
      };
    },
  }),
}));

type Exposed = { open: () => void };

interface OkResponse<T> {
  ok: boolean;
  status: number;
  data: T;
}

function ok<T>(data: T): OkResponse<T> {
  return { ok: true, status: 200, data };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const clusterA: ImportClusterRow = {
  env_key: 'cluster-10.0.0.1',
  id: 5,
  cluster_ip: '10.0.0.1',
  product: 'hci',
  exists: true,
};

const clusterB: ImportClusterRow = {
  env_key: 'cluster-10.0.0.2',
  id: 6,
  cluster_ip: '10.0.0.2',
  product: 'acg',
  exists: false,
};

const nodeRows: ImportNodeRow[] = [
  { node_id: 1, manage_ip: '10.0.0.11', node_type: 'KVM', brand: 'H3C', model: 'UIS', esn: 'ESN-1' },
  { node_id: 2, manage_ip: '10.0.0.12', node_type: 'VM', is_virtual: true, esn: 'ESN-2' },
];

let wrapper: VueWrapper | null = null;
let confirmMock: ReturnType<typeof vi.fn>;
let loadEnvDataMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [] }));
  confirmMock = vi.fn(() => true);
  vi.spyOn(window, 'confirm').mockImplementation(confirmMock as unknown as (message?: string) => boolean);
  loadEnvDataMock = vi.fn(async () => undefined);
  window.loadEnvData = loadEnvDataMock;
  window.showToast = vi.fn();
  window.PlatformProduct = { current: () => 'acg' } as unknown as Window['PlatformProduct'];
});

afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'loadEnvData');
  Reflect.deleteProperty(window, 'showToast');
  Reflect.deleteProperty(window, 'PlatformProduct');
});

function mountDialog(): VueWrapper {
  wrapper = mount(OpsImportDialogs, { attachTo: document.body });
  return wrapper;
}

async function openDialog(target: VueWrapper): Promise<void> {
  (target.vm as unknown as Exposed).open();
  await flushPromises();
}

async function submitSearch(target: VueWrapper): Promise<void> {
  await target.find('form.env-import-filters').trigger('submit');
  await flushPromises();
}

function findAction(target: VueWrapper, key: string, text: string) {
  const button = target
    .findAll('.import-action-btn')
    .find((item) => item.attributes('data-import-key') === key && item.text() === text);
  if (!button) throw new Error(`未找到操作按钮：${text} (${key})`);
  return button;
}

async function setClusterChecked(target: VueWrapper, key: string, checked: boolean): Promise<void> {
  const box = target.find(`.cluster-checkbox[data-import-key="${key}"]`);
  (box.element as HTMLInputElement).checked = checked;
  await box.trigger('change');
  await flushPromises();
}

async function setHeaderChecked(target: VueWrapper, checked: boolean): Promise<void> {
  const box = target.find('.st-checkbox-header');
  (box.element as HTMLInputElement).checked = checked;
  await box.trigger('change');
  await flushPromises();
}

async function setNodeChecked(target: VueWrapper, id: number, checked: boolean): Promise<void> {
  const box = target.find(`.node-checkbox[data-node-id="${id}"]`);
  (box.element as HTMLInputElement).checked = checked;
  await box.trigger('change');
  await flushPromises();
}

async function setAllNodesChecked(target: VueWrapper, checked: boolean): Promise<void> {
  const box = target.find('#import-node-all');
  (box.element as HTMLInputElement).checked = checked;
  await box.trigger('change');
  await flushPromises();
}

describe('OpsImportDialogs 打开加载与筛选', () => {
  it('打开保留旧 DOM 锚点并加载列表、清空结果与选择', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterA, clusterB] }));
    const dialog = mountDialog();
    await openDialog(dialog);

    expect(dialog.find('#import-modal').attributes('open')).toBeDefined();
    expect(dialog.find('#env-import-title').text()).toBe('从环境管理平台导入');
    expect(dialog.find('#import-modal').text()).toContain(
      '选择环境，或为集群指定要导入的节点。',
    );
    expect(apiMocks.searchImportClustersRaw).toHaveBeenCalledTimes(1);
    expect(apiMocks.searchImportClustersRaw.mock.calls[0][0]).toEqual({});
    expect(apiMocks.searchImportClustersRaw.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
    expect(dialog.find('#import-count').text()).toBe('ACG · 2 个环境 · 未导入 1');
    expect(dialog.find('#import-result').text()).toBe('');
    expect(dialog.find('#import-selected-count').text()).toBe('已选 0 个环境');
    expect(dialog.find('#import-submit-selected').attributes('disabled')).toBeDefined();
    expect(dialog.find('#import-remove-selected').attributes('disabled')).toBeDefined();
    expect(dialog.findAll('.cluster-checkbox')).toHaveLength(2);
    expect(dialog.find('.data-table-empty').exists()).toBe(false);
    expect(dialog.find('#import-filter-ip').attributes('placeholder')).toBe('搜索 IP 或名称');
    expect(dialog.find('#import-filter-ip').attributes('type')).toBe('search');
  });

  it('查询构造参数，本地再过滤并展示自动过滤提示', async () => {
    const dialog = mountDialog();
    await openDialog(dialog);
    apiMocks.searchImportClustersRaw.mockClear();
    apiMocks.searchImportClustersRaw.mockResolvedValue(
      ok({
        data: [
          { env_key: 'match-ip', cluster_ip: '10.0.0.9', exists: true },
          { env_key: 'match-name', env_name: 'Cluster-10.0.0', exists: true },
          { env_key: 'not-imported', cluster_ip: '10.0.0.8', exists: false },
        ],
        filtered_product_count: 3,
        filtered_products: { hci: 2, unknown: 1 },
      }),
    );
    await dialog.find('#import-filter-ip').setValue(' 10.0.0 ');
    await dialog.find('#import-filter-user').setValue(' alice ');
    await dialog.find('#import-filter-imported').setValue('yes');
    await submitSearch(dialog);

    expect(apiMocks.searchImportClustersRaw).toHaveBeenCalledTimes(1);
    expect(apiMocks.searchImportClustersRaw.mock.calls[0][0]).toEqual({
      keyword: '10.0.0',
      user_info: 'alice',
      imported: 'yes',
    });
    const checkboxes = dialog.findAll('.cluster-checkbox');
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0].attributes('data-import-key')).toBe('match-ip');
    expect(checkboxes[1].attributes('data-import-key')).toBe('match-name');
    expect(checkboxes[0].attributes('aria-label')).toBe('选择 10.0.0.9');
    expect(dialog.find('#import-result').text()).toBe(
      '已自动过滤 3 个非当前产品环境（HCI 2、未知 1；当前产品 ACG）',
    );
    expect(dialog.find('#import-result').attributes('data-state')).toBe('warning');
    expect(dialog.find('#import-count').text()).toBe(
      'ACG · 2 个环境 · 未导入 0 · 已过滤 3 个非当前产品',
    );
  });

  it('更多筛选与空结果/加载态', async () => {
    const pending = deferred<OkResponse<{ data: ImportClusterRow[] }>>();
    apiMocks.searchImportClustersRaw.mockReturnValueOnce(pending.promise);
    const dialog = mountDialog();
    (dialog.vm as unknown as Exposed).open();
    await flushPromises();
    expect(dialog.find('#import-table-container').attributes('aria-busy')).toBe('true');
    expect(dialog.find('.data-table-loading').exists()).toBe(true);
    pending.resolve(ok({ data: [] }));
    await flushPromises();
    expect(dialog.find('.data-table-empty').text()).toBe('暂无数据');
    expect(dialog.find('#import-table-container').attributes('aria-busy')).toBeUndefined();
    expect(dialog.find('details.env-import-advanced summary').text()).toBe('更多筛选');
    expect(dialog.findAll('#import-filter-group option')).toHaveLength(8);
    expect(dialog.findAll('#import-filter-status option')).toHaveLength(4);
    expect(dialog.findAll('#import-filter-imported option')).toHaveLength(3);
  });
});

describe('OpsImportDialogs 选择与清理', () => {
  it('全选只作用于当前筛选结果，行选更新计数与表头状态，重新加载清理失效选择', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterA, clusterB] }));
    const dialog = mountDialog();
    await openDialog(dialog);

    await setHeaderChecked(dialog, true);
    expect(dialog.find('#import-selected-count').text()).toBe('已选 2 个环境');
    expect(dialog.find('#import-submit-selected').attributes('disabled')).toBeUndefined();
    expect(dialog.find('#import-remove-selected').attributes('disabled')).toBeUndefined();
    expect((dialog.find('.st-checkbox-header').element as HTMLInputElement).indeterminate).toBe(
      false,
    );

    await setClusterChecked(dialog, clusterA.env_key ?? '', false);
    expect(dialog.find('#import-selected-count').text()).toBe('已选 1 个环境');
    expect((dialog.find('.st-checkbox-header').element as HTMLInputElement).indeterminate).toBe(
      true,
    );
    expect(
      (dialog.find(`.cluster-checkbox[data-import-key="${clusterB.env_key}"]`).element as HTMLInputElement)
        .checked,
    ).toBe(true);

    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterA] }));
    await submitSearch(dialog);
    expect(dialog.find('#import-selected-count').text()).toBe('已选 0 个环境');
    expect(dialog.find('#import-submit-selected').attributes('disabled')).toBeDefined();
  });
});

describe('OpsImportDialogs 节点弹窗', () => {
  it('默认勾选已导入节点，全选保存 []，导入 payload 带 selected_node_ids', async () => {
    apiMocks.searchImportClustersRaw
      .mockResolvedValueOnce(ok({ data: [clusterA] }))
      .mockResolvedValue(ok({ data: [clusterA] }));
    apiMocks.fetchImportNodesByEnvIdRaw.mockResolvedValue(
      ok({ success: true, nodes: nodeRows }),
    );
    apiMocks.fetchImportedNodesRaw.mockResolvedValue(ok({ success: true, node_ids: [1] }));
    apiMocks.importEnvironmentsRaw.mockResolvedValue(
      ok({ success: true, imported: 1, updated: 0, failed: 0, filtered: 0 }),
    );
    const dialog = mountDialog();
    await openDialog(dialog);
    await setClusterChecked(dialog, clusterA.env_key ?? '', true);
    await findAction(dialog, clusterA.env_key ?? '', '选择节点').trigger('click');
    await flushPromises();

    expect(dialog.find('#import-nodes-dialog').attributes('open')).toBeDefined();
    expect(dialog.find('#import-nodes-environment').text()).toBe('10.0.0.1');
    expect(apiMocks.fetchImportNodesByEnvIdRaw).toHaveBeenCalledWith(5);
    expect(apiMocks.fetchImportedNodesRaw).toHaveBeenCalledWith(clusterA.env_key);
    expect(dialog.findAll('.node-checkbox')).toHaveLength(2);
    const node1 = dialog.find('.node-checkbox[data-node-id="1"]');
    const node2 = dialog.find('.node-checkbox[data-node-id="2"]');
    expect((node1.element as HTMLInputElement).checked).toBe(true);
    expect((node2.element as HTMLInputElement).checked).toBe(false);
    expect(dialog.find('#import-nodes-selection-count').text()).toBe('已选 1 / 2 个节点');
    expect(dialog.find('#import-nodes-list').text()).toContain('VM（虚拟）');
    expect(dialog.find('#import-nodes-list').text()).toContain('H3C UIS');

    await setAllNodesChecked(dialog, true);
    expect(dialog.find('#import-nodes-selection-count').text()).toBe('已选 2 / 2 个节点');
    await dialog.find('#import-save-nodes').trigger('click');
    await flushPromises();
    expect(dialog.find('#import-nodes-dialog').attributes('open')).toBeUndefined();
    expect(
      (dialog.find(`.cluster-checkbox[data-import-key="${clusterA.env_key}"]`).element as HTMLInputElement)
        .checked,
    ).toBe(true);

    await dialog.find('#import-submit-selected').trigger('click');
    await flushPromises();
    expect(apiMocks.importEnvironmentsRaw).toHaveBeenCalledTimes(1);
    expect(apiMocks.importEnvironmentsRaw.mock.calls[0][0]).toEqual([
      {
        env_key: clusterA.env_key,
        env_id: 5,
        env_type: 'CLUSTER',
        cluster_ip: '10.0.0.1',
        source_product: 'hci',
        selected_node_ids: [],
      },
    ]);
    expect(dialog.find('#import-result').text()).toBe('导入完成 · 新增 1 个 · 更新 0 个 · 失败 0 个');
    expect(dialog.find('#import-result').attributes('data-state')).toBe('success');
    expect(loadEnvDataMock).toHaveBeenCalledTimes(1);
    expect(apiMocks.searchImportClustersRaw).toHaveBeenCalledTimes(2);
    expect(dialog.find('#import-selected-count').text()).toBe('已选 0 个环境');
  });

  it('节点子集保存、缓存复用与 0 选中不保存', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterB] }));
    apiMocks.fetchImportNodesByEnvIdRaw.mockResolvedValue(
      ok({ success: true, nodes: nodeRows }),
    );
    apiMocks.importEnvironmentsRaw.mockResolvedValue(
      ok({ success: true, imported: 1, updated: 0, failed: 0, filtered: 0 }),
    );
    const dialog = mountDialog();
    await openDialog(dialog);
    await setClusterChecked(dialog, clusterB.env_key ?? '', true);
    await findAction(dialog, clusterB.env_key ?? '', '选择节点').trigger('click');
    await flushPromises();

    expect(apiMocks.fetchImportedNodesRaw).not.toHaveBeenCalled();
    expect((dialog.find('.node-checkbox[data-node-id="1"]').element as HTMLInputElement).checked).toBe(
      true,
    );
    expect((dialog.find('.node-checkbox[data-node-id="2"]').element as HTMLInputElement).checked).toBe(
      true,
    );
    expect(dialog.find('#import-nodes-selection-count').text()).toBe('已选 2 / 2 个节点');
    await setNodeChecked(dialog, 2, false);
    expect(dialog.find('#import-nodes-selection-count').text()).toBe('已选 1 / 2 个节点');
    await dialog.find('#import-save-nodes').trigger('click');
    await flushPromises();

    await findAction(dialog, clusterB.env_key ?? '', '选择节点').trigger('click');
    await flushPromises();
    expect(apiMocks.fetchImportNodesByEnvIdRaw).toHaveBeenCalledTimes(1);
    expect((dialog.find('.node-checkbox[data-node-id="1"]').element as HTMLInputElement).checked).toBe(
      true,
    );
    expect((dialog.find('.node-checkbox[data-node-id="2"]').element as HTMLInputElement).checked).toBe(
      false,
    );

    await setNodeChecked(dialog, 1, false);
    expect(dialog.find('#import-nodes-selection-count').text()).toBe('已选 0 / 2 个节点');
    expect(dialog.find('#import-save-nodes').attributes('disabled')).toBeDefined();
    await dialog.find('#import-save-nodes').trigger('click');
    await flushPromises();
    expect(dialog.find('#import-nodes-dialog').attributes('open')).toBeDefined();
    await dialog.findAll('.env-import-nodes-dialog .env-import-header button')[0].trigger('click');
    await flushPromises();
    expect(dialog.find('#import-nodes-dialog').attributes('open')).toBeUndefined();

    await dialog.find('#import-submit-selected').trigger('click');
    await flushPromises();
    expect(apiMocks.importEnvironmentsRaw.mock.calls[0][0]).toMatchObject([
      { env_key: clusterB.env_key, selected_node_ids: [1] },
    ]);
  });

  it('节点加载失败与暂无节点', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterB] }));
    apiMocks.fetchImportNodesByEnvIdRaw.mockResolvedValueOnce(
      ok({ success: false, error: 'boom' }),
    );
    const dialog = mountDialog();
    await openDialog(dialog);
    await setClusterChecked(dialog, clusterB.env_key ?? '', true);
    await findAction(dialog, clusterB.env_key ?? '', '选择节点').trigger('click');
    await flushPromises();
    expect(dialog.find('#import-nodes-list').text()).toContain('节点加载失败：boom');
    expect(dialog.find('#import-save-nodes').attributes('disabled')).toBeDefined();
    expect(dialog.find('#import-nodes-selection-count').text()).toBe('');
    await dialog.findAll('.env-import-nodes-dialog .env-import-header button')[0].trigger('click');
    await flushPromises();

    apiMocks.fetchImportNodesByEnvIdRaw.mockResolvedValueOnce(ok({ success: true, nodes: [] }));
    await findAction(dialog, clusterB.env_key ?? '', '选择节点').trigger('click');
    await flushPromises();
    expect(dialog.find('#import-nodes-list').text()).toContain('暂无节点');
    expect(dialog.find('#import-node-all').exists()).toBe(false);
    expect(dialog.find('#import-save-nodes').attributes('disabled')).toBeDefined();
  });
});

describe('OpsImportDialogs 导入与移除', () => {
  it('导入成功含自动过滤与失败时文案为 warning 且刷新列表保留结果', async () => {
    apiMocks.searchImportClustersRaw
      .mockResolvedValueOnce(ok({ data: [clusterA] }))
      .mockResolvedValue(
        ok({ data: [clusterA], filtered_product_count: 2, filtered_products: { hci: 2 } }),
      );
    apiMocks.importEnvironmentsRaw.mockResolvedValue(
      ok({
        success: true,
        imported: 2,
        updated: 1,
        failed: 1,
        filtered: 5,
        filtered_items: [
          { env_key: 'a' },
          { env_key: 'b' },
          { env_key: 'c' },
          { env_key: 'd' },
        ],
      }),
    );
    const dialog = mountDialog();
    await openDialog(dialog);
    await setClusterChecked(dialog, clusterA.env_key ?? '', true);
    await dialog.find('#import-submit-selected').trigger('click');
    await flushPromises();

    expect(dialog.find('#import-result').text()).toBe(
      '导入完成 · 新增 2 个 · 更新 1 个 · 自动过滤 5 个非当前产品（a、b、c 等） · 失败 1 个',
    );
    expect(dialog.find('#import-result').attributes('data-state')).toBe('warning');
    expect(loadEnvDataMock).toHaveBeenCalledTimes(1);
    expect(apiMocks.searchImportClustersRaw).toHaveBeenCalledTimes(2);
    expect(apiMocks.searchImportClustersRaw.mock.calls[1][0]).toEqual({});
    // 刷新列表保留导入结果，不被过滤提示覆盖；计数仍更新为 filtered
    expect(dialog.find('#import-result').text()).toContain('导入完成');
    expect(dialog.find('#import-count').text()).toBe(
      'ACG · 1 个环境 · 未导入 0 · 已过滤 2 个非当前产品',
    );
  });

  it('导入失败保留选择并显示错误', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterA] }));
    apiMocks.importEnvironmentsRaw.mockResolvedValue(ok({ success: false, error: 'boom' }));
    const dialog = mountDialog();
    await openDialog(dialog);
    await setClusterChecked(dialog, clusterA.env_key ?? '', true);
    await dialog.find('#import-submit-selected').trigger('click');
    await flushPromises();

    expect(dialog.find('#import-result').text()).toBe('导入失败：boom');
    expect(dialog.find('#import-result').attributes('data-state')).toBe('error');
    expect(dialog.find('#import-selected-count').text()).toBe('已选 1 个环境');
    expect(dialog.find('#import-submit-selected').attributes('disabled')).toBeUndefined();
    expect(loadEnvDataMock).not.toHaveBeenCalled();
    expect(apiMocks.searchImportClustersRaw).toHaveBeenCalledTimes(1);
  });

  it('busy 防重复且阻止关闭弹窗', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterA] }));
    const pending = deferred<OkResponse<Record<string, unknown>>>();
    apiMocks.importEnvironmentsRaw.mockReturnValueOnce(pending.promise);
    const dialog = mountDialog();
    await openDialog(dialog);
    await setClusterChecked(dialog, clusterA.env_key ?? '', true);
    await dialog.find('#import-submit-selected').trigger('click');
    await flushPromises();

    expect(dialog.find('#import-result').text()).toBe('正在导入…');
    expect(dialog.find('#import-submit-selected').attributes('disabled')).toBeDefined();
    expect(dialog.find('#import-remove-selected').attributes('disabled')).toBeDefined();
    expect(dialog.find('.st-checkbox-header').attributes('disabled')).toBeDefined();
    await dialog.find('#import-submit-selected').trigger('click');
    await dialog.findAll('.env-import-dialog .env-import-header button')[0].trigger('click');
    await flushPromises();
    expect(apiMocks.importEnvironmentsRaw).toHaveBeenCalledTimes(1);
    expect(dialog.find('#import-modal').attributes('open')).toBeDefined();

    pending.resolve(ok({ success: true, imported: 1, updated: 0, failed: 0, filtered: 0 }));
    await flushPromises();
    expect(dialog.find('#import-result').text()).toBe('导入完成 · 新增 1 个 · 更新 0 个 · 失败 0 个');
    expect(dialog.find('#import-selected-count').text()).toBe('已选 0 个环境');
  });

  it('移除选中仅提交 exists 项，取消确认不调用接口', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterA, clusterB] }));
    apiMocks.batchRemoveEnvironmentsRaw.mockResolvedValue(
      ok({ success: true, removed: 1, failed: 0 }),
    );
    const dialog = mountDialog();
    await openDialog(dialog);
    await setHeaderChecked(dialog, true);
    confirmMock.mockReturnValueOnce(false);
    await dialog.find('#import-remove-selected').trigger('click');
    await flushPromises();
    expect(confirmMock).toHaveBeenCalledWith('确定要移除选中的 1 个环境吗？');
    expect(apiMocks.batchRemoveEnvironmentsRaw).not.toHaveBeenCalled();

    await dialog.find('#import-remove-selected').trigger('click');
    await flushPromises();
    expect(apiMocks.batchRemoveEnvironmentsRaw).toHaveBeenCalledWith([clusterA.env_key]);
    expect(dialog.find('#import-result').text()).toBe('移除完成 · 已移除 1 个 · 失败 0 个');
    expect(dialog.find('#import-result').attributes('data-state')).toBe('success');
    expect(loadEnvDataMock).toHaveBeenCalledTimes(1);
    expect(apiMocks.searchImportClustersRaw).toHaveBeenCalledTimes(2);
    expect(dialog.find('#import-selected-count').text()).toBe('已选 0 个环境');
  });

  it('移除选中失败为 warning 文案', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterA] }));
    apiMocks.batchRemoveEnvironmentsRaw.mockResolvedValue(
      ok({ success: true, removed: 0, failed: 1 }),
    );
    const dialog = mountDialog();
    await openDialog(dialog);
    await setClusterChecked(dialog, clusterA.env_key ?? '', true);
    await dialog.find('#import-remove-selected').trigger('click');
    await flushPromises();
    expect(dialog.find('#import-result').text()).toBe('移除完成 · 已移除 0 个 · 失败 1 个');
    expect(dialog.find('#import-result').attributes('data-state')).toBe('warning');
  });

  it('单个移除：确认取消、成功与失败', async () => {
    apiMocks.searchImportClustersRaw.mockResolvedValue(ok({ data: [clusterA] }));
    apiMocks.removeEnvironmentByKeyRaw.mockResolvedValueOnce(ok({ success: true }));
    const dialog = mountDialog();
    await openDialog(dialog);
    confirmMock.mockReturnValueOnce(false);
    await findAction(dialog, clusterA.env_key ?? '', '移除').trigger('click');
    await flushPromises();
    expect(confirmMock).toHaveBeenCalledWith(`确定要移除环境 ${clusterA.env_key} 吗？`);
    expect(apiMocks.removeEnvironmentByKeyRaw).not.toHaveBeenCalled();

    await findAction(dialog, clusterA.env_key ?? '', '移除').trigger('click');
    await flushPromises();
    expect(apiMocks.removeEnvironmentByKeyRaw).toHaveBeenCalledWith(clusterA.env_key);
    expect(dialog.find('#import-result').text()).toBe('环境已移除');
    expect(dialog.find('#import-result').attributes('data-state')).toBe('success');
    expect(loadEnvDataMock).toHaveBeenCalledTimes(1);

    apiMocks.removeEnvironmentByKeyRaw.mockResolvedValueOnce(
      ok({ success: false, error: 'x' }),
    );
    await findAction(dialog, clusterA.env_key ?? '', '移除').trigger('click');
    await flushPromises();
    expect(dialog.find('#import-result').text()).toBe('移除失败：x');
    expect(dialog.find('#import-result').attributes('data-state')).toBe('error');
    expect(loadEnvDataMock).toHaveBeenCalledTimes(1);
  });
});

describe('OpsImportDialogs 竞态、关闭与卸载', () => {
  it('重新查询取消旧请求，过期响应不写回状态', async () => {
    const first = deferred<OkResponse<{ data: ImportClusterRow[] }>>();
    const second = deferred<OkResponse<{ data: ImportClusterRow[] }>>();
    apiMocks.searchImportClustersRaw
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const dialog = mountDialog();
    (dialog.vm as unknown as Exposed).open();
    await flushPromises();
    const firstSignal = apiMocks.searchImportClustersRaw.mock.calls[0][1] as AbortSignal;
    expect(firstSignal.aborted).toBe(false);
    await submitSearch(dialog);
    expect(firstSignal.aborted).toBe(true);

    second.resolve(ok({ data: [clusterB] }));
    await flushPromises();
    expect(dialog.findAll('.cluster-checkbox')).toHaveLength(1);
    expect(dialog.find('.cluster-checkbox').attributes('data-import-key')).toBe(clusterB.env_key);

    first.resolve(ok({ data: [clusterA] }));
    await flushPromises();
    expect(dialog.findAll('.cluster-checkbox')).toHaveLength(1);
    expect(dialog.find('.cluster-checkbox').attributes('data-import-key')).toBe(clusterB.env_key);
    expect(dialog.find('#import-count').text()).toBe('ACG · 1 个环境 · 未导入 1');
  });

  it('关闭中止请求并在重新打开时保留筛选、重置选择', async () => {
    const pending = deferred<OkResponse<{ data: ImportClusterRow[] }>>();
    apiMocks.searchImportClustersRaw
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValue(ok({ data: [clusterA] }));
    const dialog = mountDialog();
    (dialog.vm as unknown as Exposed).open();
    await flushPromises();
    const signal = apiMocks.searchImportClustersRaw.mock.calls[0][1] as AbortSignal;
    await dialog.find('#import-filter-ip').setValue('abc');
    await dialog.find('#import-filter-imported').setValue('yes');
    await dialog.findAll('.env-import-footer button')[0].trigger('click');
    await flushPromises();
    expect(signal.aborted).toBe(true);
    expect(dialog.find('#import-modal').attributes('open')).toBeUndefined();

    await openDialog(dialog);
    expect(apiMocks.searchImportClustersRaw.mock.calls[1][0]).toEqual({
      keyword: 'abc',
      imported: 'yes',
    });
    expect((dialog.find('#import-filter-ip').element as HTMLInputElement).value).toBe('abc');
    expect((dialog.find('#import-filter-imported').element as HTMLSelectElement).value).toBe('yes');
    expect(dialog.find('#import-selected-count').text()).toBe('已选 0 个环境');
    expect(dialog.find('#import-modal').attributes('open')).toBeDefined();
  });

  it('卸载中止未完成请求，之后不再写回状态', async () => {
    const pending = deferred<OkResponse<{ data: ImportClusterRow[] }>>();
    apiMocks.searchImportClustersRaw.mockReturnValueOnce(pending.promise);
    const dialog = mountDialog();
    (dialog.vm as unknown as Exposed).open();
    await flushPromises();
    const signal = apiMocks.searchImportClustersRaw.mock.calls[0][1] as AbortSignal;
    dialog.unmount();
    wrapper = null;
    expect(signal.aborted).toBe(true);
    pending.resolve(ok({ data: [clusterA] }));
    await flushPromises();
    expect(document.querySelector('#import-modal')).toBeNull();
  });
});
