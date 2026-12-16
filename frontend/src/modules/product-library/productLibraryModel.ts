export interface ProductLibraryFilterOption {
  value: string;
  count?: number;
  label?: string;
  level?: number;
  total_count?: number;
}

export interface ProductLibraryMeta {
  revision?: string;
  built_at?: string;
  card_count?: number;
  excluded_card_count?: number;
  products?: ProductLibraryFilterOption[];
  modules?: ProductLibraryFilterOption[];
  kinds?: ProductLibraryFilterOption[];
  head?: string;
  branch?: string;
  stale?: boolean;
  sync_warning?: string;
  sync_error?: string;
  [key: string]: unknown;
}

export interface ModulePathPart {
  id?: string;
  name?: string;
  name_cn?: string;
}

export interface ProductLibraryCard {
  knowledge_id?: string;
  product_id?: string;
  module_id?: string;
  module_title?: string;
  module_path?: ModulePathPart[];
  module_label?: string;
  parent_module_id?: string | null;
  level?: number;
  card_role?: string;
  content_status?: string;
  legacy_module_id?: string | null;
  kind?: string;
  title?: string;
  status?: string;
  source_role?: string;
  normative_basis?: boolean;
  approved_at?: string | null;
  approved_by?: string;
  review_due_at?: string | null;
  source_id?: string;
  source_count?: number;
  statement_count?: number;
  summary?: string;
  scope?: {
    version_selector?: { versions?: unknown[]; mode?: string };
    editions?: unknown[];
    builds?: unknown[];
    deployment_modes?: unknown[];
    [key: string]: unknown;
  };
  source_statements?: unknown[];
  source_refs?: Array<{ locator?: string; source_id?: string; document_version?: string }>;
  derived_claims?: unknown[];
  knowledge_gaps?: unknown[];
  [key: string]: unknown;
}

export const PL_API = '/api/testclaw/product-library';
export const PL_PAGE_SIZES = [20, 50, 100, 200];
export const PL_DEFAULT_PAGE_SIZE = 50;
export const PL_VISIBLE_STORAGE_KEY = 'product_library_columns';
export const PL_STATE_STORAGE_KEY = 'product_library_columns_state';

export const PL_KIND_LABEL: Record<string, string> = {
  behavior: '行为/机制',
  architecture: '架构',
  configuration: '配置',
  log_semantics: '日志语义',
  diagnostic_method: '诊断方法',
};

export const PL_KIND_SHORT: Record<string, string> = {
  behavior: '行为',
  architecture: '架构',
  configuration: '配置',
  log_semantics: '日志',
  diagnostic_method: '诊断',
};

export const PL_COLUMNS = ['product', 'module', 'title', 'kind', 'source', 'approved_at'] as const;
export type PlColumnKey = (typeof PL_COLUMNS)[number];
export const PL_COLUMN_LABELS: Record<PlColumnKey, string> = {
  product: '产品',
  module: '模块',
  title: '标题',
  kind: '种类',
  source: '来源',
  approved_at: '批准时间',
};

export function plKindLabel(kind?: string | null): string {
  return PL_KIND_LABEL[kind || ''] || kind || '—';
}

export function plKindShort(kind?: string | null): string {
  return PL_KIND_SHORT[kind || ''] || kind || '—';
}

export function plFmtDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString('zh-CN');
}

export function plFmtDateTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('zh-CN', { hour12: false });
}

export function plOptionValues(list?: ProductLibraryFilterOption[] | null): string[] {
  return (list || []).map((x) => x.value);
}

export function plFilterLabels(list?: ProductLibraryFilterOption[] | null): Record<string, string> {
  const labels: Record<string, string> = {};
  (list || []).forEach((x) => {
    labels[x.value] = `${x.value.toUpperCase()}（${x.count ?? 0}）`;
  });
  return labels;
}

/** 模块筛选标签：按层级缩进，显示含子节点总数。 */
export function plModuleFilterLabels(list?: ProductLibraryFilterOption[] | null): Record<string, string> {
  const labels: Record<string, string> = {};
  (list || []).forEach((x) => {
    const indent = '　'.repeat(Math.max(Number(x.level || 1) - 1, 0));
    const count = x.total_count != null ? x.total_count : x.count;
    labels[x.value] = `${indent}${x.label || x.value}（${count ?? 0}）`;
  });
  return labels;
}

/** 模块展示信息：v2 用 module_path，v1 回退到 module_id。 */
export function plModuleInfo(card: Pick<ProductLibraryCard, 'module_title' | 'module_path' | 'module_id' | 'level'>): {
  title: string;
  label: string;
  level: number;
} {
  const path = Array.isArray(card.module_path) ? card.module_path : [];
  const labels = path.map((p) => (p && (p.name_cn || p.name || p.id)) || '').filter(Boolean);
  const title = card.module_title || labels[labels.length - 1] || card.module_id || '';
  return {
    title,
    label: labels.length ? labels.join(' / ') : title,
    level: Number(card.level) || path.length || 1,
  };
}

/** 详情里的「适用范围」文案。 */
export function plScopeText(card: Pick<ProductLibraryCard, 'scope'>): string {
  const scope = card.scope || {};
  const selector = scope.version_selector || {};
  const versions = Array.isArray(selector.versions) ? selector.versions : [];
  const editions = Array.isArray(scope.editions) ? scope.editions : [];
  const builds = Array.isArray(scope.builds) ? scope.builds : [];
  const modes = Array.isArray(scope.deployment_modes) ? scope.deployment_modes : [];
  const text = [
    versions.length ? '版本 ' + versions.join('、') : '',
    editions.length ? '版本形态 ' + editions.join('、') : '',
    builds.length ? '构建 ' + builds.join('、') : '',
    modes.length ? '部署模式 ' + modes.join('、') : '',
  ].filter(Boolean).join('；');
  return text || `未限定（version_selector.mode=${selector.mode || 'unknown'}）`;
}

export function plStmtText(value: unknown): string {
  if (typeof value === 'string') return value;
  const json = JSON.stringify(value);
  return json == null ? '' : json;
}

function plMetaDisplay(value: unknown): string {
  if (value == null || value === '') return '—';
  return String(value);
}

export function plDetailMeta(card: ProductLibraryCard): Array<{ label: string; value: string }> {
  const mi = plModuleInfo(card);
  const rows: Array<[string, unknown]> = [
    ['产品', (card.product_id || '').toUpperCase()],
    ['模块', mi.title || '—'],
    ['模块路径', mi.label || '—'],
    ['层级', String(mi.level || 1)],
    ['内容状态', card.content_status === 'empty' ? '待补充' : '已填充'],
    ['卡片角色', card.card_role || '—'],
    ['种类', plKindLabel(card.kind)],
    ['状态', card.status],
    ['来源角色', card.source_role],
    ['规范依据', card.normative_basis ? '是' : '否'],
    ['批准人', card.approved_by],
    ['批准时间', card.approved_at ? plFmtDateTime(card.approved_at) : ''],
    ['复核到期', card.review_due_at ? plFmtDate(card.review_due_at) : ''],
  ];
  return rows.map(([label, value]) => ({ label, value: plMetaDisplay(value) }));
}

export interface CardsQueryParams {
  page?: number;
  limit?: number;
  search?: string;
  sortColumn?: string | null;
  sortDirection?: string | null;
  filters?: Record<string, unknown> | null;
}

/** 与旧 plLoadServerPage 完全一致的查询参数组装。 */
export function plBuildCardsQuery(params: CardsQueryParams): URLSearchParams {
  const qs = new URLSearchParams({
    page: String(params.page || 1),
    limit: String(params.limit || 50),
  });
  if (params.search) qs.set('search', params.search);
  if (params.sortColumn) {
    qs.set('sort', params.sortColumn);
    qs.set('order', params.sortDirection || 'asc');
  }
  if (params.filters && Object.keys(params.filters).length) {
    qs.set('filters', JSON.stringify(params.filters));
  }
  return qs;
}

export interface SavedTableState {
  columnFilters: Record<string, string[]>;
  textSearch: string;
  currentPage: number;
  pageSize: number;
  sortColumn: string | null;
  sortDirection: 'asc' | 'desc' | null;
}

/** 旧 SmartTable 的持久化状态格式（product_library_columns_state）。 */
export function plParseTableState(
  raw: string | null,
  pageSizeOptions: number[] = PL_PAGE_SIZES,
  defaultPageSize = PL_DEFAULT_PAGE_SIZE,
): SavedTableState {
  const state: SavedTableState = {
    columnFilters: {},
    textSearch: '',
    currentPage: 1,
    pageSize: defaultPageSize,
    sortColumn: null,
    sortDirection: null,
  };
  if (!raw) return state;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return state;
    if (parsed.columnFilters && typeof parsed.columnFilters === 'object' && !Array.isArray(parsed.columnFilters)) {
      const normalized: Record<string, string[]> = {};
      for (const [key, value] of Object.entries(parsed.columnFilters)) {
        if (Array.isArray(value)) {
          const list = value.map(String).filter(Boolean);
          if (list.length) normalized[key] = list;
        } else if (typeof value === 'string' && value) {
          normalized[key] = [value];
        }
      }
      state.columnFilters = normalized;
    }
    if (typeof parsed.textSearch === 'string') state.textSearch = parsed.textSearch;
    if (typeof parsed.currentPage === 'number' && parsed.currentPage > 0) state.currentPage = parsed.currentPage;
    if (typeof parsed.pageSize === 'number' && pageSizeOptions.includes(parsed.pageSize)) {
      state.pageSize = parsed.pageSize;
    }
    if (typeof parsed.sortColumn === 'string' || parsed.sortColumn === null) {
      state.sortColumn = parsed.sortColumn;
    }
    if (parsed.sortDirection === 'asc' || parsed.sortDirection === 'desc' || parsed.sortDirection === null) {
      state.sortDirection = parsed.sortDirection;
    }
  } catch {
    return state;
  }
  return state;
}

/** 旧 SmartTable 的列可见性持久化格式（product_library_columns）：v2 {visible, known} 或 v1 数组。 */
export function plVisibleColumnsFromStorage(raw: string | null, allKeys: readonly string[] = PL_COLUMNS): string[] {
  if (!raw) return [...allKeys];
  try {
    const parsed = JSON.parse(raw);
    if (parsed && Array.isArray(parsed.visible)) {
      const known = Array.isArray(parsed.known) ? parsed.known.map(String) : [];
      const visible = parsed.visible.filter((k: unknown): k is string => typeof k === 'string' && allKeys.includes(k));
      allKeys.forEach((k) => {
        if (!known.includes(k) && !visible.includes(k)) visible.push(k);
      });
      return visible;
    }
    if (Array.isArray(parsed)) {
      const visible = parsed.filter((k: unknown): k is string => typeof k === 'string' && allKeys.includes(k));
      allKeys.forEach((k) => {
        if (!visible.includes(k)) visible.push(k);
      });
      return visible;
    }
    throw new Error('bad visible columns payload');
  } catch {
    return [...allKeys];
  }
}
