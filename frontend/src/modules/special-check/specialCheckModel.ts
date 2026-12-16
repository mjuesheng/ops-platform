export const SC_API = '/api/testclaw/special-checks';
export const SC_STORAGE_KEY = 'ops_special_check_columns';

export interface CheckItem {
  id: string;
  name?: string;
  description?: string;
  envs?: string[];
  types?: string[];
  deps?: string[];
  scope?: string;
  raw?: unknown;
  commands?: string;
  expect?: string;
  fetch?: string;
  download?: string;
  timeout?: number;
  precheck?: boolean;
  skipReliability?: boolean;
  longRun?: boolean;
  versions?: string | string[];
  [key: string]: unknown;
}

export interface SpecialCheckMeta {
  revision?: string;
  syncedAt?: string;
  total?: number;
  stale?: boolean;
  message?: string;
  [key: string]: unknown;
}

export type SpecialCheckColumnKey = 'id' | 'name' | 'description' | 'envs' | 'types' | 'deps' | 'scope' | 'ops';
export type SpecialCheckFilterKind = 'none' | 'text' | 'select';

export interface SpecialCheckColumnDef {
  key: SpecialCheckColumnKey;
  label: string;
  width?: number;
  sortable: boolean;
  filterKind: SpecialCheckFilterKind;
  fixed?: 'right';
}

/** 序号列只排序不筛选（用户要求）；名称/描述沿用旧版文本子串筛选；其余为多选筛选。 */
export const SC_COLUMN_DEFS = [
  { key: 'id', label: '序号', width: 84, sortable: true, filterKind: 'none' },
  { key: 'name', label: '名称', sortable: true, filterKind: 'text' },
  { key: 'description', label: '描述', sortable: false, filterKind: 'text' },
  { key: 'envs', label: '环境类型', sortable: false, filterKind: 'select' },
  { key: 'types', label: '测试类型', sortable: false, filterKind: 'select' },
  { key: 'deps', label: '工具依赖', sortable: false, filterKind: 'select' },
  { key: 'scope', label: '执行范围', sortable: true, filterKind: 'select' },
  { key: 'ops', label: '操作', width: 92, sortable: false, filterKind: 'none', fixed: 'right' },
] as const satisfies readonly SpecialCheckColumnDef[];

export const SC_ALL_KEYS: string[] = SC_COLUMN_DEFS.map((c) => c.key);
export const SC_PAGE_SIZES = [20, 50, 100, 200] as const;

/** 列显隐持久化格式（v2：{visible, known}）；非法数据回退为全部列。 */
export function scParseVisibleColumns(raw: string | null): string[] {
  if (!raw) return [...SC_ALL_KEYS];
  try {
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.visible)) {
      const valid = parsed.visible.filter((key: unknown) => SC_ALL_KEYS.includes(String(key)));
      if (valid.length) return valid.map(String);
    }
  } catch {
    /* ignore invalid storage */
  }
  return [...SC_ALL_KEYS];
}

export function scLoadVisibleColumns(): string[] {
  try {
    return scParseVisibleColumns(localStorage.getItem(SC_STORAGE_KEY));
  } catch {
    return [...SC_ALL_KEYS];
  }
}

export function scSaveVisibleColumns(keys: string[]): void {
  try {
    localStorage.setItem(SC_STORAGE_KEY, JSON.stringify({ visible: keys, known: SC_ALL_KEYS }));
  } catch {
    /* ignore storage errors */
  }
}

export function scSearchText(item: CheckItem): string {
  return [
    item.id, item.name, item.description, item.scope,
    ...(item.envs || []), ...(item.types || []), ...(item.deps || []),
  ].filter(Boolean).join(' ').toLowerCase();
}

export interface SpecialCheckFilters {
  keyword?: string;
  name?: string;
  description?: string;
}

/** 顶部搜索 + 名称/描述文本筛选（旧版均为子串匹配）。 */
export function scFilterItems(items: CheckItem[], filters: SpecialCheckFilters): CheckItem[] {
  let list = items;
  const keyword = (filters.keyword || '').trim().toLowerCase();
  if (keyword) list = list.filter((item) => scSearchText(item).includes(keyword));
  const nameKeyword = (filters.name || '').trim().toLowerCase();
  if (nameKeyword) list = list.filter((item) => String(item.name ?? '').toLowerCase().includes(nameKeyword));
  const descKeyword = (filters.description || '').trim().toLowerCase();
  if (descKeyword) list = list.filter((item) => String(item.description ?? '').toLowerCase().includes(descKeyword));
  return list;
}

export function scUniqueOptions(items: CheckItem[], key: SpecialCheckColumnKey): Array<{ label: string; value: string }> {
  const values = new Set<string>();
  for (const item of items) {
    const raw = item[key];
    if (Array.isArray(raw)) raw.forEach((v) => { if (v != null && v !== '') values.add(String(v)); });
    else if (raw != null && raw !== '') values.add(String(raw));
  }
  return [...values]
    .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }))
    .map((value) => ({ label: value, value }));
}

export function scSelectFilter(key: SpecialCheckColumnKey) {
  return (value: string | number, row: CheckItem) => {
    const raw = row[key];
    if (Array.isArray(raw)) return raw.some((v) => String(v) === String(value));
    return String(raw ?? '') === String(value);
  };
}

export function scSorter(key: SpecialCheckColumnKey) {
  if (key === 'id') {
    return (a: CheckItem, b: CheckItem) =>
      String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
  }
  return (a: CheckItem, b: CheckItem) =>
    String(a[key] ?? '').localeCompare(String(b[key] ?? ''), 'zh-CN', { numeric: true });
}

export function scMetaBody(value: unknown): string {
  const body = Array.isArray(value) ? value.join('、') : value == null ? '' : String(value);
  return body || '—';
}

export function scDetailMeta(item: CheckItem): Array<{ label: string; value: string }> {
  return [
    { label: '环境类型', value: scMetaBody(item.envs) },
    { label: '测试类型', value: scMetaBody(item.types) },
    { label: '工具依赖', value: scMetaBody(item.deps) },
    { label: '执行范围', value: scMetaBody(item.scope) },
    { label: '适用版本', value: scMetaBody(item.versions) },
    { label: '超时', value: item.timeout ? `${item.timeout} 秒` : '—' },
    { label: '前置检测', value: item.precheck ? '是' : '否' },
    { label: '可靠性测试期间', value: item.skipReliability ? '跳过' : '不跳过' },
    { label: '长时运行', value: item.longRun ? '是' : '否' },
  ];
}

export interface SpecialCheckCodeBlock {
  title: string;
  value: string;
}

export function scCodeBlocks(item: CheckItem): SpecialCheckCodeBlock[] {
  const blocks: SpecialCheckCodeBlock[] = [];
  for (const [title, key] of [
    ['检查命令', 'commands'],
    ['通过条件', 'expect'],
    ['获取方式', 'fetch'],
    ['输出文件下载定界符', 'download'],
  ] as const) {
    const value = item[key];
    if (value != null && value !== '') blocks.push({ title, value: String(value) });
  }
  return blocks;
}

/**
 * 跳到 AI 助手让 ops-special-check-manage 改配置。
 * 不传 id 时是“整体修改”，让用户补充要改哪一项。
 */
export function scAiPrompt(id?: string, name?: string): string {
  const target = id
    ? `第 ${id} 项「${name || ''}」`
    : '（请先说明要修改哪一项，例如"第 12 项"或检查项名称）';
  return [
    '请使用 ops-special-check-manage 技能（专项检查管理技能）修改专项检查内容。',
    '仓库：https://git-common-shenma.sangfor.com.cn/t-114c2bf3/wiki-ops-special-checks.git（release）',
    '专项检查配置：references/check-items.json',
    '调用方：ops-all-check 技能（运维全量检查）的专项检查阶段。它把本仓库同步到',
    '执行机快照，通过 ctx.check_items_file 读检查项，并从同一快照的 special_check/',
    '动态加载执行代码；API_VERSION 必须与调用方支持的 (1, 0) 一致。',
    '执行代码也在本仓库：special_check/__init__.py 和 special_check/checker.py。',
    `目标：${target}`,
    '修改要求：（请在这里补充要改的字段和内容）',
    '',
    '约束：',
    '1. 先 list/detail 核对序号和名称，序号可能随他人修改变化，以名称二次确认；',
    '2. 字段名、嵌套结构、类型必须和 special_check/checker.py 的读取逻辑一致，',
    '   禁止自创字段或改成执行侧不认识的格式；改代码时保持导出符号和 API_VERSION 契约，',
    '   破坏性变更必须提升 API_VERSION 并同步升级 ops-all-check；',
    '3. 修改后用技能规定的提交/推送方式落到 release；',
    '4. 遇到冲突按技能规则交给用户确认，禁止 force push；',
    '5. 改完说明改了哪些字段/代码、对执行侧有什么影响，下一轮运维会自动读取仓库最新版本。',
  ].join('\n');
}

export function scAiSessionUrl(id?: string, name?: string): string {
  const params = new URLSearchParams();
  params.set('tab', 'runtime');
  params.set('src', 'sc');
  params.set('prompt', scAiPrompt(id, name));
  return `#ai-assistant?${params.toString()}`;
}
