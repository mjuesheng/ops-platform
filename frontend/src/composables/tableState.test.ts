import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAllFilters,
  createTableState,
  filterCount,
  getColumnOptions,
  getFilteredData,
  goPage,
  hasPersistedState,
  pageRows,
  persistState,
  removeFilter,
  setData,
  setDataServerRows,
  setPageSize,
  setSourceData,
  toggleSort,
  totalPages,
  applyTextFilter,
  applyDateRangeFilter,
} from './tableState';

/**
 * 状态层（纯 Vue 路线）的金标准测试。
 *
 * 关键要求：本文件的用例与 `src/common/dataLayer.test.ts` **同源同值** ——
 * 那 28 条测的是旧 class 的真实实现，这里测的是新 TS 实现。
 * 两边必须同时绿，才能证明"搬家没改行为"。
 */

const COLS = [
  { key: 'ip', label: 'IP' },
  { key: 'status', label: '状态', filterable: true, filterType: 'select' as const },
];

const ROWS = [
  { ip: '10.0.0.3', status: 'running' },
  { ip: '10.0.0.1', status: 'stopped' },
  { ip: '10.0.0.2', status: 'running' },
];

function mk(over: Record<string, unknown> = {}) {
  return createTableState({ columns: COLS, ...over });
}

beforeEach(() => {
  localStorage.clear();
});

describe('状态层 · 初始化', () => {
  it('pageSize 不在选项里时回落到第一个选项（避免下拉显示错乱）', () => {
    const s = mk({ pageSize: 33, pageSizeOptions: [20, 50] });
    expect(s.pageSize).toBe(20);
  });

  it('pageSize 合法时保留', () => {
    const s = mk({ pageSize: 100, pageSizeOptions: [20, 50, 100] });
    expect(s.pageSize).toBe(100);
  });

  it('默认全部列可见', () => {
    expect(mk().visibleColumns).toEqual(['ip', 'status']);
  });
});

describe('状态层 · 关键词搜索', () => {
  it('跨所有列拼接后匹配', () => {
    const s = mk();
    setData(s, ROWS);
    s.textSearch = 'stopped';
    expect(getFilteredData(s).map((x) => x.ip)).toEqual(['10.0.0.1']);
  });

  it('大小写不敏感', () => {
    const s = mk();
    setData(s, ROWS);
    s.textSearch = 'RUNNING';
    expect(getFilteredData(s).length).toBe(2);
  });

  it('首尾空格不影响', () => {
    const s = mk();
    setData(s, ROWS);
    s.textSearch = '  running  ';
    expect(getFilteredData(s).length).toBe(2);
  });

  it('空关键词返回全部', () => {
    const s = mk();
    setData(s, ROWS);
    expect(getFilteredData(s).length).toBe(3);
  });

  it('searchValue 优先于原始字段', () => {
    const s = createTableState({
      columns: [{ key: 'ip', label: 'IP', searchValue: (r) => `${r.ip} 别名` }],
    });
    setData(s, ROWS);
    s.textSearch = '别名';
    expect(getFilteredData(s).length).toBe(3);
  });
});

describe('状态层 · select 筛选', () => {
  it('命中任一选中值即可', () => {
    const s = mk();
    setData(s, ROWS);
    s.columnFilters = { status: ['running'] };
    expect(getFilteredData(s).length).toBe(2);
  });

  it('多选取并集', () => {
    const s = mk();
    setData(s, ROWS);
    s.columnFilters = { status: ['running', 'stopped'] };
    expect(getFilteredData(s).length).toBe(3);
  });

  it('空数组视为不筛选', () => {
    const s = mk();
    setData(s, ROWS);
    s.columnFilters = { status: [] };
    expect(getFilteredData(s).length).toBe(3);
  });

  it('单元格是数组时按元素比对', () => {
    const s = createTableState({
      columns: [{ key: 'tags', label: '标签', filterable: true, filterType: 'select' }],
    });
    setData(s, [{ tags: ['hci', 'acg'] }, { tags: ['scp'] }]);
    s.columnFilters = { tags: ['acg'] };
    const r = getFilteredData(s);
    expect(r.length).toBe(1);
    expect(r[0].tags).toEqual(['hci', 'acg']);
  });

  it('getValue 优先于原始字段', () => {
    const s = createTableState({
      columns: [{
        key: 'status', label: '状态', filterable: true, filterType: 'select',
        getValue: (r) => (r.status === 'running' ? 'ok' : 'bad'),
      }],
    });
    setData(s, ROWS);
    s.columnFilters = { status: ['ok'] };
    expect(getFilteredData(s).length).toBe(2);
  });

  it('未标 filterable 的列不参与筛选', () => {
    const s = createTableState({ columns: [{ key: 'status', label: '状态' }] });
    setData(s, ROWS);
    s.columnFilters = { status: ['running'] };
    expect(getFilteredData(s).length).toBe(3);
  });
});

describe('状态层 · text 筛选', () => {
  const cols = [{ key: 'ip', label: 'IP', filterable: true, filterType: 'text' as const }];

  it('大小写不敏感子串匹配', () => {
    const s = createTableState({ columns: cols });
    setData(s, ROWS);
    s.columnFilters = { ip: '10.0.0.' };
    expect(getFilteredData(s).length).toBe(3);
  });

  it('不匹配的排除', () => {
    const s = createTableState({ columns: cols });
    setData(s, ROWS);
    s.columnFilters = { ip: '999' };
    expect(getFilteredData(s).length).toBe(0);
  });
});

describe('状态层 · daterange 筛选', () => {
  const cols = [{ key: 'at', label: '时间', filterable: true, filterType: 'daterange' as const }];
  const data = [
    { at: '2026-12-01 10:00:00' },
    { at: '2026-12-05 10:00:00' },
    { at: '2026-12-10 10:00:00' },
  ];

  it('按日比分（只看 YYYY-MM-DD）', () => {
    const s = createTableState({ columns: cols });
    setData(s, data);
    s.columnFilters = { at: { from: '2026-12-05', to: '2026-12-05' } };
    expect(getFilteredData(s).length).toBe(1);
  });

  it('区间含两端', () => {
    const s = createTableState({ columns: cols });
    setData(s, data);
    s.columnFilters = { at: { from: '2026-12-01', to: '2026-12-10' } };
    expect(getFilteredData(s).length).toBe(3);
  });

  it('只给 from 是下界', () => {
    const s = createTableState({ columns: cols });
    setData(s, data);
    s.columnFilters = { at: { from: '2026-12-05' } };
    expect(getFilteredData(s).length).toBe(2);
  });

  it('只给 to 是上界', () => {
    const s = createTableState({ columns: cols });
    setData(s, data);
    s.columnFilters = { at: { to: '2026-12-05' } };
    expect(getFilteredData(s).length).toBe(2);
  });

  it('筛选值不是对象时跳过，不误杀', () => {
    const s = createTableState({ columns: cols });
    setData(s, data);
    s.columnFilters = { at: ['2026-12-05'] };
    expect(getFilteredData(s).length).toBe(3);
  });
});

describe('状态层 · 排序', () => {
  it('数字按数值大小', () => {
    const s = createTableState({ columns: [{ key: 'n', label: 'N', sortable: true }] });
    setData(s, [{ n: 2 }, { n: 10 }, { n: 1 }]);
    s.sortColumn = 'n';
    s.sortDirection = 'asc';
    expect(getFilteredData(s).map((x) => x.n)).toEqual([1, 2, 10]);
  });

  it('desc 反向', () => {
    const s = createTableState({ columns: [{ key: 'n', label: 'N', sortable: true }] });
    setData(s, [{ n: 2 }, { n: 10 }, { n: 1 }]);
    s.sortColumn = 'n';
    s.sortDirection = 'desc';
    expect(getFilteredData(s).map((x) => x.n)).toEqual([10, 2, 1]);
  });

  it('字符串按 zh-CN 拼音序', () => {
    const s = createTableState({ columns: [{ key: 's', label: 'S', sortable: true }] });
    setData(s, [{ s: '丙' }, { s: '甲' }, { s: '乙' }]);
    s.sortColumn = 's';
    s.sortDirection = 'asc';
    expect(getFilteredData(s).map((x) => x.s)).toEqual(['丙', '甲', '乙']);
  });

  it('数字字符串按数值意义排', () => {
    const s = createTableState({ columns: [{ key: 'v', label: 'V', sortable: true }] });
    setData(s, [{ v: 'v2' }, { v: 'v10' }, { v: 'v1' }]);
    s.sortColumn = 'v';
    s.sortDirection = 'asc';
    expect(getFilteredData(s).map((x) => x.v)).toEqual(['v1', 'v2', 'v10']);
  });

  it('排序叠加筛选', () => {
    const s = mk();
    setData(s, ROWS);
    s.columnFilters = { status: ['running'] };
    s.sortColumn = 'ip';
    s.sortDirection = 'asc';
    const r = getFilteredData(s);
    expect(r.length).toBe(2);
    expect(r.map((x) => x.ip)).toEqual(['10.0.0.2', '10.0.0.3']);
  });
});

describe('状态层 · toggleSort 两态循环', () => {
  it('同列再点切换方向', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP', sortable: true }] });
    expect(toggleSort(s, 'ip')).toBe(true);
    expect(s.sortDirection).toBe('asc');
    toggleSort(s, 'ip');
    expect(s.sortDirection).toBe('desc');
    toggleSort(s, 'ip');
    expect(s.sortDirection).toBe('asc');
  });

  it('换列从 asc 开始', () => {
    const s = createTableState({
      columns: [
        { key: 'a', label: 'A', sortable: true },
        { key: 'b', label: 'B', sortable: true },
      ],
    });
    toggleSort(s, 'a');
    toggleSort(s, 'a');
    expect(s.sortDirection).toBe('desc');
    toggleSort(s, 'b');
    expect(s.sortColumn).toBe('b');
    expect(s.sortDirection).toBe('asc');
  });

  it('不可排序列返回 false 且不改状态', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP' }] });
    expect(toggleSort(s, 'ip')).toBe(false);
    expect(s.sortColumn).toBeNull();
  });

  it('排序后回第 1 页', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP', sortable: true }] });
    s.currentPage = 5;
    toggleSort(s, 'ip');
    expect(s.currentPage).toBe(1);
  });
});

describe('状态层 · 分页', () => {
  const many = Array.from({ length: 120 }, (_, i) => ({ ip: `10.0.0.${i}` }));

  it('总页数按筛选后条数算', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP' }], pageSize: 50 });
    setData(s, many);
    expect(totalPages(s)).toBe(3);
  });

  it('服务端模式按 serverTotal 算', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP' }], pageSize: 50, serverSide: true });
    setDataServerRows(s, [], 120);
    expect(totalPages(s)).toBe(3);
  });

  it('pageRows 切片正确', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP' }], pageSize: 50 });
    setData(s, many);
    goPage(s, 2);
    const rows = pageRows(s);
    expect(rows.length).toBe(50);
    expect(rows[0].ip).toBe('10.0.0.50');
  });

  it('本地页码越界时 pageRows 归位到第 1 页并写回状态与存储', () => {
    const s = createTableState({
      columns: [{ key: 'ip', label: 'IP' }],
      pageSize: 50,
      storageKey: 't-pageRows',
      persistState: true,
    });
    setData(s, many);
    s.currentPage = 5;
    const rows = pageRows(s);
    expect(rows.length).toBe(50);
    expect(rows[0].ip).toBe('10.0.0.0');
    expect(s.currentPage).toBe(1);
    expect(JSON.parse(localStorage.getItem('t-pageRows_state') as string).currentPage).toBe(1);
  });

  it('越界翻页被拒绝', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP' }], pageSize: 50 });
    setData(s, many);
    expect(goPage(s, 99)).toBe(false);
    expect(goPage(s, 0)).toBe(false);
    expect(s.currentPage).toBe(1);
  });

  it('服务端模式 pageRows 直接返回 data', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP' }], serverSide: true });
    setDataServerRows(s, [{ ip: 'x' }], 999);
    expect(pageRows(s)).toEqual([{ ip: 'x' }]);
  });

  it('setPageSize 回第 1 页；非法值忽略', () => {
    const s = createTableState({ columns: [{ key: 'ip', label: 'IP' }] });
    setData(s, many);
    goPage(s, 3);
    expect(setPageSize(s, 100)).toBe(true);
    expect(s.currentPage).toBe(1);
    expect(setPageSize(s, 0)).toBe(false);
    expect(s.pageSize).toBe(100);
  });
});

describe('状态层 · 筛选操作', () => {
  it('applyTextFilter 空值等于清除', () => {
    const s = mk();
    applyTextFilter(s, 'ip', 'abc');
    expect(s.columnFilters.ip).toBe('abc');
    applyTextFilter(s, 'ip', '   ');
    expect(s.columnFilters.ip).toBeUndefined();
  });

  it('applyDateRangeFilter 两个都空等于清除', () => {
    const s = mk();
    applyDateRangeFilter(s, 'at', '2026-12-01', '2026-12-02');
    expect(s.columnFilters.at).toEqual({ from: '2026-12-01', to: '2026-12-02' });
    applyDateRangeFilter(s, 'at', '', '');
    expect(s.columnFilters.at).toBeUndefined();
  });

  it('removeFilter 只删指定列', () => {
    const s = mk();
    s.columnFilters = { a: ['1'], b: ['2'] };
    removeFilter(s, 'a');
    expect(s.columnFilters).toEqual({ b: ['2'] });
  });

  it('clearAllFilters 清空筛选/搜索/排序', () => {
    const s = mk();
    s.columnFilters = { status: ['running'] };
    s.textSearch = 'x';
    s.sortColumn = 'ip';
    s.sortDirection = 'asc';
    clearAllFilters(s);
    expect(s.columnFilters).toEqual({});
    expect(s.textSearch).toBe('');
    expect(s.sortColumn).toBeNull();
    expect(s.sortDirection).toBeNull();
  });

  it('筛选操作都回第 1 页', () => {
    const s = mk();
    setData(s, ROWS);
    goPage(s, 2);
    applyTextFilter(s, 'ip', 'x');
    expect(s.currentPage).toBe(1);
  });

  it('filterCount 只算真正生效的', () => {
    const s = mk();
    s.columnFilters = { a: ['1'], b: [], c: '', d: { from: 'x' }, e: { from: '', to: '' } };
    expect(filterCount(s)).toBe(2); // a 和 d
  });
});

describe('状态层 · 列选项', () => {
  it('优先用 getOptions', () => {
    const s = createTableState({
      columns: [{ key: 'x', label: 'X', getOptions: () => ['b', 'a'] }],
    });
    expect(getColumnOptions(s, 'x')).toEqual(['b', 'a']);
  });

  it('没有 getOptions 时从源数据取去重值', () => {
    const s = createTableState({ columns: [{ key: 'status', label: '状态' }] });
    setData(s, ROWS);
    expect(getColumnOptions(s, 'status').sort()).toEqual(['running', 'stopped']);
  });

  it('源数据优先于当前数据（选项不因筛选而缩减）', () => {
    const s = createTableState({ columns: [{ key: 'status', label: '状态' }] });
    setData(s, [{ status: 'running' }]);
    setSourceData(s, ROWS);
    expect(getColumnOptions(s, 'status').sort()).toEqual(['running', 'stopped']);
  });

  it('getOptions 抛错时返回空数组，不崩', () => {
    const s = createTableState({
      columns: [{ key: 'x', label: 'X', getOptions: () => { throw new Error('boom'); } }],
    });
    expect(getColumnOptions(s, 'x')).toEqual([]);
  });

  it('数组型单元格展开成多个选项', () => {
    const s = createTableState({ columns: [{ key: 'tags', label: '标签' }] });
    setData(s, [{ tags: ['a', 'b'] }]);
    expect(getColumnOptions(s, 'tags').sort()).toEqual(['a', 'b']);
  });

  it('未知列返回空数组', () => {
    expect(getColumnOptions(mk(), 'nope')).toEqual([]);
  });
});

describe('状态层 · 持久化', () => {
  it('persistState 落盘，createTableState 能恢复', () => {
    const a = createTableState({
      columns: COLS, storageKey: 't1', persistState: true,
    });
    a.columnFilters = { status: ['running'] };
    a.textSearch = 'kw';
    a.sortColumn = 'ip';
    a.sortDirection = 'desc';
    a.currentPage = 3;
    persistState(a);

    const b = createTableState({ columns: COLS, storageKey: 't1', persistState: true });
    expect(b.columnFilters).toEqual({ status: ['running'] });
    expect(b.textSearch).toBe('kw');
    expect(b.sortColumn).toBe('ip');
    expect(b.sortDirection).toBe('desc');
    expect(b.currentPage).toBe(3);
  });

  it('没有 persistState 时不落盘', () => {
    const s = createTableState({ columns: COLS, storageKey: 't2', persistState: false });
    s.textSearch = 'x';
    persistState(s);
    expect(localStorage.getItem('t2_state')).toBeNull();
  });

  it('存储里的非法 pageSize 被丢弃，保留初始化时的合法值', () => {
    // 旧实现行为：pageSize 先按 options 算成合法值（此处 50），
    // 存储里的 10 不在 [20,50] 内，所以不覆盖 —— 最终 50。
    localStorage.setItem('t3_state', JSON.stringify({ pageSize: 10 }));
    const s = createTableState({
      columns: COLS, storageKey: 't3', persistState: true,
      pageSizeOptions: [20, 50],
    });
    expect(s.pageSize).toBe(50);
  });

  it('存储里的合法 pageSize 会被采用', () => {
    localStorage.setItem('t3b_state', JSON.stringify({ pageSize: 20 }));
    const s = createTableState({
      columns: COLS, storageKey: 't3b', persistState: true,
      pageSizeOptions: [20, 50],
    });
    expect(s.pageSize).toBe(20);
  });

  it('损坏的存储内容不抛错', () => {
    localStorage.setItem('t4_state', '{not json');
    expect(() => createTableState({ columns: COLS, storageKey: 't4', persistState: true })).not.toThrow();
  });

  it('hasPersistedState 反映是否存在', () => {
    const s = createTableState({ columns: COLS, storageKey: 't5', persistState: true });
    expect(hasPersistedState(s)).toBe(false);
    persistState(s);
    expect(hasPersistedState(s)).toBe(true);
  });
});
