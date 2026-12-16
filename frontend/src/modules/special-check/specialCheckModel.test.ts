import { describe, expect, it } from 'vitest';
import {
  SC_ALL_KEYS,
  SC_COLUMN_DEFS,
  SC_PAGE_SIZES,
  scAiPrompt,
  scAiSessionUrl,
  scCodeBlocks,
  scDetailMeta,
  scFilterItems,
  scMetaBody,
  scParseVisibleColumns,
  scSelectFilter,
  scSorter,
  scTableScrollX,
  scUniqueOptions,
  type CheckItem,
} from './specialCheckModel';

const ITEMS: CheckItem[] = [
  { id: 'SC-02', name: '检查项 2', description: '另一个描述', envs: ['HCI', 'SCP'], types: ['可靠性'], deps: [], scope: 'all_nodes' },
  { id: 'SC-01', name: '检查项 1', description: '本地测试描述', envs: ['HCI'], types: ['稳定性'], deps: ['git'], scope: '节点' },
  { id: 'SC-10', name: '检查项 10', description: '', envs: [], types: ['稳定性'], deps: ['git'], scope: 'master_ip' },
];

describe('specialCheckModel · 列定义与持久化', () => {
  it('列定义：序号只排序不筛选、名称/描述无筛选、执行范围无排序，环境/测试/依赖/范围为多选筛选、操作列固定右侧', () => {
    expect(SC_ALL_KEYS).toEqual(['id', 'name', 'description', 'envs', 'types', 'deps', 'scope', 'ops']);
    // 排序：仅序号、名称可排序；执行范围不再提供排序
    const sortable = SC_COLUMN_DEFS.filter((c) => c.sortable).map((c) => c.key);
    expect(sortable).toEqual(['id', 'name']);
    expect(SC_COLUMN_DEFS.find((c) => c.key === 'scope')).toMatchObject({ sortable: false });
    // 筛选：仅环境类型/测试类型/工具依赖/执行范围为多选筛选；名称/描述/序号/操作无筛选
    const filterable = SC_COLUMN_DEFS.filter((c) => c.filterKind === 'select').map((c) => c.key);
    expect(filterable).toEqual(['envs', 'types', 'deps', 'scope']);
    for (const key of ['id', 'name', 'description', 'ops'] as const) {
      expect(SC_COLUMN_DEFS.find((c) => c.key === key)?.filterKind, key).toBe('none');
    }
    expect(SC_COLUMN_DEFS.find((c) => c.key === 'ops')).toMatchObject({ fixed: 'right' });
    expect(SC_PAGE_SIZES).toEqual([20, 50, 100, 200]);
  });

  it('列宽与对齐：短值列居中、长文本列左对齐，列宽总和铺满宽屏', () => {
    const byKey = Object.fromEntries(SC_COLUMN_DEFS.map((c) => [c.key, c]));
    // 居中列
    for (const key of ['id', 'envs', 'types', 'deps', 'scope', 'ops'] as const) {
      expect(byKey[key].align, key).toBe('center');
    }
    // 左对齐列
    for (const key of ['name', 'description'] as const) {
      expect(byKey[key].align, key).toBe('left');
    }
    // 宽度分配：序号/操作最窄，描述最宽，名称次之
    expect(byKey.id.width).toBeLessThanOrEqual(80);
    expect(byKey.ops.width).toBeLessThanOrEqual(90);
    expect(byKey.description.width).toBeGreaterThan(byKey.name.width);
    expect(byKey.name.width).toBeGreaterThan(byKey.types.width);
    expect(byKey.id.width + byKey.ops.width).toBeLessThan(byKey.description.width);
    expect(SC_COLUMN_DEFS.every((c) => typeof c.width === 'number' && c.width > 0)).toBe(true);
    // 表格最小宽度 = 可见列宽之和（操作列始终保留）
    const total = SC_COLUMN_DEFS.reduce((n, c) => n + c.width, 0);
    expect(scTableScrollX(SC_ALL_KEYS)).toBe(total);
    expect(scTableScrollX(['name'])).toBe(byKey.ops.width + byKey.name.width);
    expect(scTableScrollX(['name', 'ops'])).toBe(byKey.ops.width + byKey.name.width);
    expect(total).toBeGreaterThanOrEqual(1100);
    expect(total).toBeLessThanOrEqual(1200);
  });

  it('列显隐解析：v2 合法值保留，非法/空数据回退全部列', () => {
    expect(scParseVisibleColumns(null)).toEqual(SC_ALL_KEYS);
    expect(scParseVisibleColumns('not-json')).toEqual(SC_ALL_KEYS);
    expect(scParseVisibleColumns(JSON.stringify({ visible: ['name', 'bogus'] }))).toEqual(['name']);
    expect(scParseVisibleColumns(JSON.stringify({ visible: [] }))).toEqual(SC_ALL_KEYS);
    expect(scParseVisibleColumns(JSON.stringify(['name']))).toEqual(SC_ALL_KEYS);
  });
});

describe('specialCheckModel · 搜索与筛选', () => {
  it('顶部搜索按序号/名称/描述/范围/标签匹配（不区分大小写）', () => {
    expect(scFilterItems(ITEMS, 'sc-01').map((i) => i.id)).toEqual(['SC-01']);
    expect(scFilterItems(ITEMS, '检查项 2').map((i) => i.id)).toEqual(['SC-02']);
    expect(scFilterItems(ITEMS, '另一个描述').map((i) => i.id)).toEqual(['SC-02']);
    expect(scFilterItems(ITEMS, 'master_ip').map((i) => i.id)).toEqual(['SC-10']);
    expect(scFilterItems(ITEMS, 'scp').map((i) => i.id)).toEqual(['SC-02']);
    expect(scFilterItems(ITEMS, '   ')).toHaveLength(3);
    expect(scFilterItems(ITEMS)).toHaveLength(3);
    expect(scFilterItems(ITEMS, 'no-such-keyword')).toEqual([]);
  });

  it('多选筛选选项去重并按中文数字规则排序', () => {
    expect(scUniqueOptions(ITEMS, 'envs').map((o) => o.value)).toEqual(['HCI', 'SCP']);
    expect(scUniqueOptions(ITEMS, 'deps').map((o) => o.value)).toEqual(['git']);
    expect(scUniqueOptions(ITEMS, 'scope').map((o) => o.value)).toEqual(['节点', 'all_nodes', 'master_ip']);
    expect(scUniqueOptions([], 'envs')).toEqual([]);
  });

  it('多选筛选谓词：数组命中任一值，字符串精确匹配', () => {
    const envFilter = scSelectFilter('envs');
    expect(ITEMS.filter((row) => envFilter('SCP', row)).map((i) => i.id)).toEqual(['SC-02']);
    expect(ITEMS.filter((row) => envFilter('HCI', row)).map((i) => i.id)).toEqual(['SC-02', 'SC-01']);
    const scopeFilter = scSelectFilter('scope');
    expect(ITEMS.filter((row) => scopeFilter('master_ip', row)).map((i) => i.id)).toEqual(['SC-10']);
  });

  it('排序：序号按数值顺序，其它列按中文排序', () => {
    const byId = [...ITEMS].sort(scSorter('id'));
    expect(byId.map((i) => i.id)).toEqual(['SC-01', 'SC-02', 'SC-10']);
    const byName = [...ITEMS].sort(scSorter('name'));
    expect(byName.map((i) => i.id)).toEqual(['SC-01', 'SC-02', 'SC-10']);
  });
});

describe('specialCheckModel · 详情数据', () => {
  it('属性值：数组用顿号连接，空值显示破折号', () => {
    expect(scMetaBody(['HCI', 'SCP'])).toBe('HCI、SCP');
    expect(scMetaBody('master_ip')).toBe('master_ip');
    expect(scMetaBody(0)).toBe('0');
    expect(scMetaBody(null)).toBe('—');
    expect(scMetaBody('')).toBe('—');
  });

  it('详情 9 项属性顺序与值', () => {
    const rows = scDetailMeta({
      id: 'SC-01', envs: ['HCI'], types: ['稳定性'], deps: ['git'], scope: '节点',
      versions: ['V1', 'V2'], timeout: 30, precheck: true, skipReliability: false, longRun: false,
    });
    expect(rows).toEqual([
      { label: '环境类型', value: 'HCI' },
      { label: '测试类型', value: '稳定性' },
      { label: '工具依赖', value: 'git' },
      { label: '执行范围', value: '节点' },
      { label: '适用版本', value: 'V1、V2' },
      { label: '超时', value: '30 秒' },
      { label: '前置检测', value: '是' },
      { label: '可靠性测试期间', value: '不跳过' },
      { label: '长时运行', value: '否' },
    ]);
    const empty = scDetailMeta({ id: 'SC-02' });
    expect(empty.map((r) => r.label)).toEqual([
      '环境类型', '测试类型', '工具依赖', '执行范围', '适用版本', '超时', '前置检测', '可靠性测试期间', '长时运行',
    ]);
    expect(empty[5]).toEqual({ label: '超时', value: '—' });
    expect(empty[6]).toEqual({ label: '前置检测', value: '否' });
    expect(empty[7]).toEqual({ label: '可靠性测试期间', value: '不跳过' });
    expect(empty[8]).toEqual({ label: '长时运行', value: '否' });
  });

  it('代码块只保留非空字段，顺序固定', () => {
    expect(scCodeBlocks({
      id: 'SC-01', commands: 'cmd', expect: 'ok', fetch: '', download: 'EOF', timeout: 30,
    })).toEqual([
      { title: '检查命令', value: 'cmd' },
      { title: '通过条件', value: 'ok' },
      { title: '输出文件下载定界符', value: 'EOF' },
    ]);
    expect(scCodeBlocks({ id: 'SC-02' })).toEqual([]);
  });
});

describe('specialCheckModel · AI 会话', () => {
  it('带检查项时目标为“第 n 项「名称」”', () => {
    const prompt = scAiPrompt('12', '磁盘健康');
    expect(prompt).toContain('ops-special-check-manage');
    expect(prompt).toContain('目标：第 12 项「磁盘健康」');
    expect(prompt).toContain('references/check-items.json');
    expect(prompt).toContain('API_VERSION');
  });

  it('不传 id 时提示先说明要修改哪一项', () => {
    const prompt = scAiPrompt();
    expect(prompt).toContain('请先说明要修改哪一项');
    expect(prompt).not.toContain('目标：第');
  });

  it('会话 URL 带 tab=runtime、src=sc 与完整 prompt', () => {
    const url = scAiSessionUrl('7', '名称');
    expect(url.startsWith('#ai-assistant?')).toBe(true);
    const query = new URLSearchParams(url.split('?')[1]);
    expect(query.get('tab')).toBe('runtime');
    expect(query.get('src')).toBe('sc');
    expect(query.get('prompt')).toBe(scAiPrompt('7', '名称'));
  });
});
