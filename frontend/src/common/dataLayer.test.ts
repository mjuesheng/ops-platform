import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error legacy CommonJS 模块，无类型声明
import { SmartTable } from '../../../Web_UI/common/smart-table.js';

/**
 * SmartTable 数据层的金标准测试。
 *
 * 为什么重要：A1 要把 473 行渲染逻辑搬进 Vue，数据层的 300 行保留。
 * 搬家前后这些断言必须一条不动地通过 —— 否则就是行为变了。
 *
 * 直接 import 真实实现（smart-table.js 末尾有 module.exports，就是为
 * Node 测试留的口子），不是复制一份逻辑来测副本。
 *
 * 这类测试跑在 jsdom 下（构造函数会写 window[uid]，纯 Node 跑不了）。
 * 需要 render 的地方一律打桩，避免碰 DOM。
 */

interface Column {
  key: string;
  label: string;
  filterable?: boolean;
  filterType?: string;
  sortable?: boolean;
  getValue?: (row: Record<string, unknown>) => unknown;
  searchValue?: (row: Record<string, unknown>) => unknown;
}

type AnyTable = Record<string, unknown> & {
  getFilteredData(): Record<string, unknown>[];
  toggleSort(key: string): void;
  render(): void;
};

function makeTable(opts: Record<string, unknown> = {}): AnyTable {
  const t = new SmartTable({ containerId: 'test-host', columns: [], data: [], ...opts }) as AnyTable;
  // 数据层测试不碰 DOM
  t.render = vi.fn() as unknown as () => void;
  return t;
}

const ROWS = [
  { ip: '10.0.0.3', status: 'running' },
  { ip: '10.0.0.1', status: 'stopped' },
  { ip: '10.0.0.2', status: 'running' },
];

const COLS: Column[] = [
  { key: 'ip', label: 'IP' },
  { key: 'status', label: '状态', filterable: true, filterType: 'select' },
];

function filtered(opts: Record<string, unknown>, mutate?: (t: AnyTable) => void) {
  const t = makeTable(opts);
  if (mutate) mutate(t);
  return t.getFilteredData();
}

describe('数据层 · 关键词搜索', () => {
  it('跨所有列拼接后匹配', () => {
    const r = filtered({ columns: COLS, data: ROWS }, (t) => { t.textSearch = 'stopped'; });
    expect(r.map((x) => x.ip)).toEqual(['10.0.0.1']);
  });

  it('大小写不敏感', () => {
    expect(filtered({ columns: COLS, data: ROWS }, (t) => { t.textSearch = 'RUNNING'; }).length).toBe(2);
  });

  it('首尾空格不影响', () => {
    expect(filtered({ columns: COLS, data: ROWS }, (t) => { t.textSearch = '  running  '; }).length).toBe(2);
  });

  it('空关键词返回全部', () => {
    expect(filtered({ columns: COLS, data: ROWS }, (t) => { t.textSearch = ''; }).length).toBe(3);
  });

  it('searchValue 优先于原始字段', () => {
    const cols: Column[] = [{ key: 'ip', label: 'IP', searchValue: (row) => `${row.ip} 别名` }];
    expect(filtered({ columns: cols, data: ROWS }, (t) => { t.textSearch = '别名'; }).length).toBe(3);
  });
});

describe('数据层 · select 筛选', () => {
  it('命中任一选中值即可', () => {
    const r = filtered({ columns: COLS, data: ROWS }, (t) => {
      t.columnFilters = { status: ['running'] };
    });
    expect(r.length).toBe(2);
  });

  it('多选时取并集', () => {
    const r = filtered({ columns: COLS, data: ROWS }, (t) => {
      t.columnFilters = { status: ['running', 'stopped'] };
    });
    expect(r.length).toBe(3);
  });

  it('空数组视为不筛选', () => {
    const r = filtered({ columns: COLS, data: ROWS }, (t) => {
      t.columnFilters = { status: [] };
    });
    expect(r.length).toBe(3);
  });

  it('单元格是数组时按元素比对，不拼成 "a,b"', () => {
    const cols: Column[] = [{ key: 'tags', label: '标签', filterable: true, filterType: 'select' }];
    const data = [{ tags: ['hci', 'acg'] }, { tags: ['scp'] }];
    const r = filtered({ columns: cols, data }, (t) => { t.columnFilters = { tags: ['acg'] }; });
    expect(r.length).toBe(1);
    expect(r[0].tags).toEqual(['hci', 'acg']);
  });

  it('getValue 优先于原始字段', () => {
    const cols: Column[] = [{
      key: 'status', label: '状态', filterable: true, filterType: 'select',
      getValue: (row) => (row.status === 'running' ? 'ok' : 'bad'),
    }];
    const r = filtered({ columns: cols, data: ROWS }, (t) => {
      t.columnFilters = { status: ['ok'] };
    });
    expect(r.length).toBe(2);
  });

  it('未标 filterable 的列不参与筛选', () => {
    const cols: Column[] = [{ key: 'status', label: '状态' }];
    const r = filtered({ columns: cols, data: ROWS }, (t) => {
      t.columnFilters = { status: ['running'] };
    });
    expect(r.length).toBe(3);
  });
});

describe('数据层 · text 筛选', () => {
  const cols: Column[] = [{ key: 'ip', label: 'IP', filterable: true, filterType: 'text' }];

  it('大小写不敏感子串匹配', () => {
    expect(filtered({ columns: cols, data: ROWS }, (t) => {
      t.columnFilters = { ip: '10.0.0.' };
    }).length).toBe(3);
  });

  it('不匹配的排除', () => {
    expect(filtered({ columns: cols, data: ROWS }, (t) => {
      t.columnFilters = { ip: '999' };
    }).length).toBe(0);
  });
});

describe('数据层 · daterange 筛选', () => {
  const cols: Column[] = [{ key: 'at', label: '时间', filterable: true, filterType: 'daterange' }];
  const data = [
    { at: '2026-12-01 10:00:00' },
    { at: '2026-12-05 10:00:00' },
    { at: '2026-12-10 10:00:00' },
  ];

  it('按日比分（只看 YYYY-MM-DD）', () => {
    expect(filtered({ columns: cols, data }, (t) => {
      t.columnFilters = { at: { from: '2026-12-05', to: '2026-12-05' } };
    }).length).toBe(1);
  });

  it('区间含两端', () => {
    expect(filtered({ columns: cols, data }, (t) => {
      t.columnFilters = { at: { from: '2026-12-01', to: '2026-12-10' } };
    }).length).toBe(3);
  });

  it('只给 from 时是下界', () => {
    expect(filtered({ columns: cols, data }, (t) => {
      t.columnFilters = { at: { from: '2026-12-05' } };
    }).length).toBe(2);
  });

  it('只给 to 时是上界', () => {
    expect(filtered({ columns: cols, data }, (t) => {
      t.columnFilters = { at: { to: '2026-12-05' } };
    }).length).toBe(2);
  });

  it('筛选值不是对象时跳过，不误杀', () => {
    expect(filtered({ columns: cols, data }, (t) => {
      t.columnFilters = { at: ['2026-12-05'] };
    }).length).toBe(3);
  });
});

describe('数据层 · 排序', () => {
  it('数字按数值大小，不是字符串', () => {
    const cols: Column[] = [{ key: 'n', label: 'N', sortable: true }];
    const r = filtered({ columns: cols, data: [{ n: 2 }, { n: 10 }, { n: 1 }] }, (t) => {
      t.sortColumn = 'n'; t.sortDirection = 'asc';
    });
    expect(r.map((x) => x.n)).toEqual([1, 2, 10]);
  });

  it('desc 反向', () => {
    const cols: Column[] = [{ key: 'n', label: 'N', sortable: true }];
    const r = filtered({ columns: cols, data: [{ n: 2 }, { n: 10 }, { n: 1 }] }, (t) => {
      t.sortColumn = 'n'; t.sortDirection = 'desc';
    });
    expect(r.map((x) => x.n)).toEqual([10, 2, 1]);
  });

  it('字符串按 zh-CN 拼音序', () => {
    const cols: Column[] = [{ key: 's', label: 'S', sortable: true }];
    const r = filtered({ columns: cols, data: [{ s: '丙' }, { s: '甲' }, { s: '乙' }] }, (t) => {
      t.sortColumn = 's'; t.sortDirection = 'asc';
    });
    expect(r.map((x) => x.s)).toEqual(['丙', '甲', '乙']);
  });

  it('数字字符串按数值意义排（numeric: true）', () => {
    const cols: Column[] = [{ key: 'v', label: 'V', sortable: true }];
    const r = filtered({ columns: cols, data: [{ v: 'v2' }, { v: 'v10' }, { v: 'v1' }] }, (t) => {
      t.sortColumn = 'v'; t.sortDirection = 'asc';
    });
    expect(r.map((x) => x.v)).toEqual(['v1', 'v2', 'v10']);
  });

  it('排序叠加筛选：条数按筛选、顺序按排序', () => {
    const r = filtered({ columns: COLS, data: ROWS }, (t) => {
      t.columnFilters = { status: ['running'] };
      t.sortColumn = 'ip'; t.sortDirection = 'asc';
    });
    expect(r.length).toBe(2);
    expect(r.map((x) => x.ip)).toEqual(['10.0.0.2', '10.0.0.3']);
  });
});

describe('数据层 · toggleSort 两态循环', () => {
  it('同列再点切换方向', () => {
    const cols: Column[] = [{ key: 'ip', label: 'IP', sortable: true }];
    const t = makeTable({ columns: cols, data: ROWS });
    t.toggleSort('ip');
    expect(t.sortColumn).toBe('ip');
    expect(t.sortDirection).toBe('asc');
    t.toggleSort('ip');
    expect(t.sortDirection).toBe('desc');
    t.toggleSort('ip');
    expect(t.sortDirection).toBe('asc');
  });

  it('换列从 asc 开始', () => {
    const cols: Column[] = [
      { key: 'ip', label: 'IP', sortable: true },
      { key: 'other', label: 'O', sortable: true },
    ];
    const t = makeTable({ columns: cols, data: ROWS });
    t.toggleSort('ip');
    t.toggleSort('ip');
    expect(t.sortDirection).toBe('desc');
    t.toggleSort('other');
    expect(t.sortColumn).toBe('other');
    expect(t.sortDirection).toBe('asc');
  });

  it('不可排序列点了没反应', () => {
    const t = makeTable({ columns: [{ key: 'ip', label: 'IP' }], data: ROWS });
    t.toggleSort('ip');
    expect(t.sortColumn).toBeNull();
  });

  it('排序后回到第 1 页', () => {
    const t = makeTable({ columns: [{ key: 'ip', label: 'IP', sortable: true }], data: ROWS });
    t.currentPage = 5;
    t.toggleSort('ip');
    expect(t.currentPage).toBe(1);
  });

  it('排序会触发一次重绘', () => {
    const t = makeTable({ columns: [{ key: 'ip', label: 'IP', sortable: true }], data: ROWS });
    t.toggleSort('ip');
    expect(t.render).toHaveBeenCalledTimes(1);
  });
});
