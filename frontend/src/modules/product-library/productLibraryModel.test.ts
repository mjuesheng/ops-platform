import { describe, expect, it } from 'vitest';
import {
  PL_COLUMNS,
  PL_PAGE_SIZES,
  plBuildCardsQuery,
  plDetailMeta,
  plFilterLabels,
  plFmtDate,
  plFmtDateTime,
  plKindLabel,
  plKindShort,
  plModuleFilterLabels,
  plModuleInfo,
  plOptionValues,
  plParseTableState,
  plScopeText,
  plStmtText,
  plVisibleColumnsFromStorage,
} from './productLibraryModel';

describe('productLibraryModel · 基础格式化', () => {
  it('种类标签与短名', () => {
    expect(plKindLabel('behavior')).toBe('行为/机制');
    expect(plKindLabel('diagnostic_method')).toBe('诊断方法');
    expect(plKindLabel('')).toBe('—');
    expect(plKindLabel()).toBe('—');
    expect(plKindShort('behavior')).toBe('行为');
    expect(plKindShort('log_semantics')).toBe('日志');
    expect(plKindShort('weird')).toBe('weird');
  });

  it('日期/时间格式化', () => {
    expect(plFmtDate('')).toBe('—');
    expect(plFmtDate(null)).toBe('—');
    expect(plFmtDate('not-a-date')).toBe('not-a-date');
    expect(plFmtDate('2026-11-24T08:00:00Z')).toBe(new Date('2026-11-24T08:00:00Z').toLocaleDateString('zh-CN'));
    expect(plFmtDateTime('')).toBe('—');
    expect(plFmtDateTime('bad')).toBe('bad');
    expect(plFmtDateTime('2026-11-24T08:00:00Z')).toBe(
      new Date('2026-11-24T08:00:00Z').toLocaleString('zh-CN', { hour12: false }),
    );
  });

  it('筛选项取值与标签', () => {
    const list = [{ value: 'hci', count: 3 }, { value: 'scp', count: 1 }];
    expect(plOptionValues(list)).toEqual(['hci', 'scp']);
    expect(plFilterLabels(list)).toEqual({ hci: 'HCI（3）', scp: 'SCP（1）' });
    expect(plModuleFilterLabels([
      { value: 'm1', label: '根', level: 1, count: 1, total_count: 4 },
      { value: 'm2', label: '子', level: 2, count: 1 },
    ])).toEqual({ m1: '根（4）', m2: '　子（1）' });
  });

  it('模块信息兼容 v2 module_path 与 v1 module_id', () => {
    expect(plModuleInfo({
      module_title: '存储',
      module_id: 'storage',
      module_path: [
        { id: 'a', name_cn: '一级' },
        { id: 'b', name: '二级' },
      ],
      level: 2,
    })).toEqual({ title: '存储', label: '一级 / 二级', level: 2 });
    expect(plModuleInfo({ module_id: 'storage' })).toEqual({ title: 'storage', label: 'storage', level: 1 });
    expect(plModuleInfo({})).toEqual({ title: '', label: '', level: 1 });
  });
});

describe('productLibraryModel · 详情展示', () => {
  it('适用范围拼装与默认值', () => {
    expect(plScopeText({
      scope: {
        version_selector: { versions: ['7.0.3', '8.0.1'] },
        editions: ['标准版'],
        builds: ['build1'],
        deployment_modes: ['单节点'],
      },
    })).toBe('版本 7.0.3、8.0.1；版本形态 标准版；构建 build1；部署模式 单节点');
    expect(plScopeText({ scope: {} })).toBe('未限定（version_selector.mode=unknown）');
    expect(plScopeText({})).toBe('未限定（version_selector.mode=unknown）');
  });

  it('知识陈述文本：字符串原样，对象转 JSON', () => {
    expect(plStmtText('abc')).toBe('abc');
    expect(plStmtText({ a: 1 })).toBe('{"a":1}');
    expect(plStmtText(undefined)).toBe('');
  });

  it('详情元信息字段与空值显示', () => {
    const rows = plDetailMeta({
      product_id: 'hci',
      module_title: '存储',
      module_path: [{ id: 'storage', name_cn: '存储管理' }],
      level: 2,
      content_status: 'empty',
      kind: 'configuration',
      status: 'published',
      normative_basis: true,
      approved_at: '2026-11-24T08:00:00Z',
    });
    expect(rows.map((r) => r.label)).toEqual([
      '产品', '模块', '模块路径', '层级', '内容状态', '卡片角色', '种类',
      '状态', '来源角色', '规范依据', '批准人', '批准时间', '复核到期',
    ]);
    expect(rows[0].value).toBe('HCI');
    expect(rows[1].value).toBe('存储');
    expect(rows[2].value).toBe('存储管理');
    expect(rows[3].value).toBe('2');
    expect(rows[4].value).toBe('待补充');
    expect(rows[5].value).toBe('—');
    expect(rows[6].value).toBe('配置');
    expect(rows[7].value).toBe('published');
    expect(rows[8].value).toBe('—');
    expect(rows[9].value).toBe('是');
    expect(rows[10].value).toBe('—');
    expect(rows[12].value).toBe('—');
  });
});

describe('productLibraryModel · 查询参数与持久化', () => {
  it('plBuildCardsQuery 与旧实现参数一致', () => {
    expect(plBuildCardsQuery({ page: 2, limit: 50 }).toString()).toBe('page=2&limit=50');
    expect(plBuildCardsQuery({
      page: 1, limit: 20, search: '节点', sortColumn: 'title', sortDirection: 'desc',
      filters: { product: ['hci'], module: ['m1'], kind: ['configuration'] },
    }).toString()).toBe(
      'page=1&limit=20&search=%E8%8A%82%E7%82%B9&sort=title&order=desc&filters=' +
      encodeURIComponent(JSON.stringify({ product: ['hci'], module: ['m1'], kind: ['configuration'] })),
    );
    expect(plBuildCardsQuery({ page: 0, limit: 0 }).toString()).toBe('page=1&limit=50');
    expect(plBuildCardsQuery({ page: 1, limit: 50, sortColumn: '', sortDirection: null }).toString()).toBe('page=1&limit=50');
    expect(plBuildCardsQuery({ page: 1, limit: 50, filters: {} }).toString()).toBe('page=1&limit=50');
  });

  it('plParseTableState 读取并校验旧状态格式', () => {
    const saved = plParseTableState(JSON.stringify({
      columnFilters: { product: ['hci'], text: 'x' },
      textSearch: '节点',
      currentPage: 3,
      pageSize: 100,
      sortColumn: 'title',
      sortDirection: 'desc',
    }), PL_PAGE_SIZES, 50);
    expect(saved).toEqual({
      columnFilters: { product: ['hci'], text: ['x'] },
      textSearch: '节点',
      currentPage: 3,
      pageSize: 100,
      sortColumn: 'title',
      sortDirection: 'desc',
    });
    expect(plParseTableState(null).pageSize).toBe(50);
    expect(plParseTableState('{bad').pageSize).toBe(50);
    expect(plParseTableState(JSON.stringify({
      columnFilters: [], textSearch: 1, currentPage: 0, pageSize: 10,
      sortColumn: 5, sortDirection: 'bad',
    }))).toEqual({
      columnFilters: {}, textSearch: '', currentPage: 1, pageSize: 50, sortColumn: null, sortDirection: null,
    });
  });

  it('plVisibleColumnsFromStorage 兼容 v2/v1 与缺省', () => {
    expect(plVisibleColumnsFromStorage(null)).toEqual([...PL_COLUMNS]);
    expect(plVisibleColumnsFromStorage(JSON.stringify({
      visible: ['product', 'title', 'bogus'], known: ['product', 'title'],
    }))).toEqual(['product', 'title', 'module', 'kind', 'source', 'approved_at']);
    expect(plVisibleColumnsFromStorage(JSON.stringify(['product', 'title']))).toEqual(
      ['product', 'title', 'module', 'kind', 'source', 'approved_at'],
    );
    expect(plVisibleColumnsFromStorage('{bad')).toEqual([...PL_COLUMNS]);
  });
});
