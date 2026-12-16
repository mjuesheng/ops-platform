import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import SmartTableView from './SmartTableView.vue';
import { legacyRenderCell } from './legacyRenderCell';

/**
 * 渲染层测试。
 *
 * 关键：这些断言对照的是原 `smart-table.js` render() 的真实行为
 * （见 Web_UI/common/smart-table.js L625-896），不是凭空设计的。
 */

const COLS = [
  { key: 'name', label: '名称', sortable: true, width: '120px' },
  { key: 'status', label: '状态', width: '80px' },
  { key: 'actions', label: '操作', pinned: true },
];

const ROWS = [
  { name: 'b', status: 'running' },
  { name: 'a', status: 'stopped' },
];

const plainCell = (row: Record<string, unknown>, col: { key: string }) => String(row[col.key] ?? '-');

describe('渲染层 · 表头', () => {
  it('按列定义顺序渲染表头', () => {
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows: ROWS, renderCell: plainCell },
    });
    const ths = w.findAll('th').map((t) => t.text());
    // showIndex 默认 true，所以第一个是序号
    expect(ths[0]).toBe('序号');
    expect(ths.slice(1).map((t) => t.replace(/\s/g, ''))).toEqual(['名称', '状态', '操作']);
  });

  it('showIndex=false 时不渲染序号列', () => {
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows: ROWS, renderCell: plainCell, showIndex: false },
    });
    expect(w.findAll('th')[0].text()).toBe('名称');
  });

  it('可排序列渲染成按钮，不可排序列是纯文本', () => {
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows: ROWS, renderCell: plainCell, showIndex: false },
    });
    expect(w.findAll('th')[0].find('button.st-sort').exists()).toBe(true);
    expect(w.findAll('th')[1].find('button.st-sort').exists()).toBe(false);
  });

  it('aria-sort 反映当前排序方向', () => {
    const w = mount(SmartTableView, {
      props: {
        columns: COLS, rows: ROWS, renderCell: plainCell, showIndex: false,
        sortColumn: 'name', sortDirection: 'desc',
      },
    });
    expect(w.findAll('th')[0].attributes('aria-sort')).toBe('descending');
    // 按 WAI-ARIA：不可排序列不该带 aria-sort（原 _buildTh 也是这么做的）
    expect(w.findAll('th')[1].attributes('aria-sort')).toBeUndefined();
  });

  it('可排序但未选中的列 aria-sort 是 none', () => {
    const cols = [
      { key: 'a', label: 'A', sortable: true },
      { key: 'b', label: 'B', sortable: true },
    ];
    const w = mount(SmartTableView, {
      props: {
        columns: cols, rows: [], renderCell: plainCell, showIndex: false,
        sortColumn: 'a', sortDirection: 'asc',
      },
    });
    expect(w.findAll('th')[0].attributes('aria-sort')).toBe('ascending');
    expect(w.findAll('th')[1].attributes('aria-sort')).toBe('none');
  });

  it('点排序按钮回调列 key，不走 window 全局', async () => {
    const onToggleSort = vi.fn();
    const w = mount(SmartTableView, {
      props: {
        columns: COLS, rows: ROWS, renderCell: plainCell, showIndex: false, onToggleSort,
      },
    });
    await w.findAll('th')[0].find('button.st-sort').trigger('click');
    expect(onToggleSort).toHaveBeenCalledWith('name');
  });

  it('列宽写到 style 上', () => {
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows: ROWS, renderCell: plainCell, showIndex: false },
    });
    expect(w.findAll('th')[0].attributes('style')).toContain('width: 120px');
  });
});

describe('渲染层 · 列顺序与固定列', () => {
  it('pinnedRight 列排到最后', () => {
    const cols = [
      { key: 'a', label: 'A' },
      { key: 'actions', label: '操作', pinned: true },
      { key: 'b', label: 'B' },
    ];
    const w = mount(SmartTableView, {
      props: {
        columns: cols, rows: [], renderCell: plainCell, showIndex: false,
        pinnedRightColumns: ['actions'],
      },
    });
    const keys = w.findAll('th').map((t) => t.attributes('data-col'));
    expect(keys).toEqual(['a', 'b', 'actions']);
  });

  it('pinnedLeft 列排到最前', () => {
    const cols = [
      { key: 'a', label: 'A' },
      { key: 'ip', label: 'IP', pinned: true },
    ];
    const w = mount(SmartTableView, {
      props: {
        columns: cols, rows: [], renderCell: plainCell, showIndex: false,
        pinnedLeftColumns: ['ip'],
      },
    });
    expect(w.findAll('th').map((t) => t.attributes('data-col'))).toEqual(['ip', 'a']);
  });

  it('visibleColumns 指定的列才渲染，且按其顺序', () => {
    const w = mount(SmartTableView, {
      props: {
        columns: COLS, rows: [], renderCell: plainCell, showIndex: false,
        visibleColumns: ['status', 'name'],
      },
    });
    expect(w.findAll('th').map((t) => t.attributes('data-col'))).toEqual(['status', 'name']);
  });

  it('visibleColumns 里有 columns 中不存在的 key 时跳过，不渲染幽灵列', () => {
    const w = mount(SmartTableView, {
      props: {
        columns: COLS, rows: [], renderCell: plainCell, showIndex: false,
        visibleColumns: ['name', 'ghost', 'status'],
      },
    });
    expect(w.findAll('th').map((t) => t.attributes('data-col'))).toEqual(['name', 'status']);
  });
});

describe('渲染层 · 表体', () => {
  it('渲染所有行', () => {
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows: ROWS, renderCell: plainCell, showIndex: false },
    });
    expect(w.findAll('tbody tr').length).toBe(2);
  });

  it('序号从 1 开始，且受 indexOffset 影响（服务端分页）', () => {
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows: ROWS, renderCell: plainCell, indexOffset: 50 },
    });
    const firstCells = w.findAll('tbody tr').map((tr) => tr.findAll('td')[0].text());
    expect(firstCells).toEqual(['51', '52']);
  });

  it('空数据渲染空状态，colspan 覆盖全部列', () => {
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows: [], renderCell: plainCell, emptyText: '没有数据' },
    });
    const td = w.find('td.empty');
    expect(td.exists()).toBe(true);
    expect(td.text()).toBe('没有数据');
    // showIndex 默认 true → 3 列 + 1 = 4
    expect(td.attributes('colspan')).toBe('4');
  });

  it('rowKey 指定字段时写进 data-row-key', () => {
    const rows = [{ id: 'x1', name: 'n1' }, { id: 'x2', name: 'n2' }];
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows, renderCell: plainCell, showIndex: false, rowKey: 'id' },
    });
    expect(w.findAll('tbody tr').map((tr) => tr.attributes('data-row-key'))).toEqual(['x1', 'x2']);
  });

  it('rowKey 是函数时用函数结果', () => {
    const rows = [{ name: 'n1' }];
    const w = mount(SmartTableView, {
      props: {
        columns: COLS, rows, renderCell: plainCell, showIndex: false,
        rowKey: (r: Record<string, unknown>) => `k-${r.name}`,
      },
    });
    expect(w.find('tbody tr').attributes('data-row-key')).toBe('k-n1');
  });

  it('没有 rowKey 时回落到行下标', () => {
    const w = mount(SmartTableView, {
      props: { columns: COLS, rows: ROWS, renderCell: plainCell, showIndex: false },
    });
    expect(w.findAll('tbody tr').map((tr) => tr.attributes('data-row-key'))).toEqual(['0', '1']);
  });
});

describe('渲染层 · 单元格协议', () => {
  it('renderCell 返回字符串时按文本渲染并转义（防 XSS）', () => {
    const w = mount(SmartTableView, {
      props: {
        columns: [{ key: 'x', label: 'X' }],
        rows: [{ x: '<img src=x onerror=alert(1)>' }],
        renderCell: (row) => String(row.x),
        showIndex: false,
      },
    });
    // 不能出现真的 img 标签
    expect(w.find('td img').exists()).toBe(false);
    expect(w.find('td').text()).toBe('<img src=x onerror=alert(1)>');
  });

  it('renderCell 返回 VNode 时渲染成组件', () => {
    const Badge = defineComponent({
      props: { text: String },
      setup(p) { return () => h('span', { class: 'cell-badge' }, p.text); },
    });
    const w = mount(SmartTableView, {
      props: {
        columns: [{ key: 'x', label: 'X' }],
        rows: [{ x: 'ok' }],
        renderCell: (row) => h(Badge, { text: String(row.x) }),
        showIndex: false,
      },
    });
    expect(w.find('.cell-badge').text()).toBe('ok');
  });

  it('renderCell 抛错时该格显示 ERR，其它格正常', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const w = mount(SmartTableView, {
      props: {
        columns: [{ key: 'bad', label: 'B' }, { key: 'good', label: 'G' }],
        rows: [{ good: 'fine' }],
        renderCell: (_row, col) => {
          if (col.key === 'bad') throw new Error('boom');
          return 'fine';
        },
        showIndex: false,
      },
    });
    const tds = w.findAll('tbody td');
    expect(tds[0].text()).toBe('ERR');
    expect(tds[1].text()).toBe('fine');
    errSpy.mockRestore();
  });

  it('null / undefined 渲染成空，不显示 "null"', () => {
    const w = mount(SmartTableView, {
      props: {
        columns: [{ key: 'x', label: 'X' }],
        rows: [{ x: null }],
        renderCell: () => null,
        showIndex: false,
      },
    });
    expect(w.find('tbody td').text()).toBe('');
  });
});

describe('legacyRenderCell 适配器', () => {
  it('剥掉最外层 <td> 并用 v-html 渲染内部', () => {
    const wrap = legacyRenderCell(() => '<td><strong>粗</strong></td>');
    const w = mount(SmartTableView, {
      props: {
        columns: [{ key: 'x', label: 'X' }],
        rows: [{}],
        renderCell: wrap,
        showIndex: false,
      },
    });
    expect(w.find('tbody td strong').text()).toBe('粗');
  });

  it('带属性的 <td ...> 也能剥掉', () => {
    const wrap = legacyRenderCell(() => '<td class="x" style="color:red">内容</td>');
    const w = mount(SmartTableView, {
      props: {
        columns: [{ key: 'x', label: 'X' }],
        rows: [{}],
        renderCell: wrap,
        showIndex: false,
      },
    });
    expect(w.find('tbody td').text()).toBe('内容');
  });

  it('不带 td 的纯 HTML 原样渲染', () => {
    const wrap = legacyRenderCell(() => '<em>斜</em>');
    const w = mount(SmartTableView, {
      props: {
        columns: [{ key: 'x', label: 'X' }],
        rows: [{}],
        renderCell: wrap,
        showIndex: false,
      },
    });
    expect(w.find('tbody td em').text()).toBe('斜');
  });
});
