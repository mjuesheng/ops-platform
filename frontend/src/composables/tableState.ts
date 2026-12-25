/**
 * SmartTable 状态层（纯 Vue 路线）
 *
 * 从 `Web_UI/common/smart-table.js` 里把**纯状态逻辑**搬出来：
 * 筛选、排序、分页、持久化。不碰 DOM，因此可单测。
 *
 * 为什么要搬：渲染层已经进了 Vue（SmartTableView.vue），但状态还锁在
 * 那个 1102 行的 class 里。不搬出来的话，纯 Vue 组件没法独立工作。
 *
 * 行为必须与旧实现**逐条一致** —— `src/common/dataLayer.test.ts` 的 28 条
 * 断言就是金标准，本文件的测试照抄同一批用例，两边必须同时绿。
 */

export interface TableColumn {
    key: string;
    label: string;
    width?: string;
    sortable?: boolean;
    filterable?: boolean;
    filterType?: 'select' | 'text' | 'daterange';
    pinned?: boolean;
    getValue?: (row: Row) => unknown;
    searchValue?: (row: Row) => unknown;
    getOptions?: () => string[];
    filterLabels?: Record<string, string>;
    [k: string]: unknown;
}

export type Row = Record<string, unknown>;
export type ColumnFilters = Record<string, unknown>;
export type SortDirection = 'asc' | 'desc' | null;

export interface TableStateInit {
    columns: TableColumn[];
    pageSize?: number;
    pageSizeOptions?: number[];
    serverSide?: boolean;
    storageKey?: string | null;
    persistState?: boolean;
}

/** 与旧实现一致的默认值 */
export const DEFAULT_PAGE_SIZE_OPTIONS = [20, 50, 100, 200];

/**
 * 创建表格状态。
 * 返回的对象是**普通可变对象**（不是 ref）：组件里用 reactive() 包一层即可，
 * 这样状态层本身不依赖 Vue，测试不需要挂载组件。
 */
export function createTableState(init: TableStateInit) {
    const pageSizeOptions = init.pageSizeOptions?.length
        ? init.pageSizeOptions
        : DEFAULT_PAGE_SIZE_OPTIONS;

    // pageSize 必须是选项之一，否则下拉框找不到匹配项会显示错乱
    const requested = init.pageSize ?? 50;
    const pageSize = pageSizeOptions.includes(requested) ? requested : pageSizeOptions[0];

    const state = {
        columns: init.columns,
        pageSizeOptions,
        pageSize,
        serverSide: !!init.serverSide,
        storageKey: init.storageKey || null,
        persistState: !!init.persistState,

        data: [] as Row[],
        sourceData: null as Row[] | null,
        serverTotal: 0,

        sortColumn: null as string | null,
        sortDirection: null as SortDirection,
        columnFilters: {} as ColumnFilters,
        textSearch: '',
        currentPage: 1,
        visibleColumns: init.columns.map((c) => c.key),
        expandedRows: new Set<string>(),
    };

    restoreState(state);
    return state;
}

export type TableState = ReturnType<typeof createTableState>;

// ==================== 持久化 ====================

/** 从 localStorage 恢复筛选/排序/页码/列可见性 */
function restoreState(s: TableState): void {
    if (typeof localStorage === 'undefined') return;
    if (s.persistState && s.storageKey) {
        try {
            const raw = localStorage.getItem(s.storageKey + '_state');
            if (raw) {
                const saved = JSON.parse(raw);
                if (saved && typeof saved === 'object') {
                    if (saved.columnFilters && typeof saved.columnFilters === 'object') {
                        s.columnFilters = saved.columnFilters;
                    }
                    if (typeof saved.textSearch === 'string') s.textSearch = saved.textSearch;
                    if (typeof saved.currentPage === 'number' && saved.currentPage > 0) {
                        s.currentPage = saved.currentPage;
                    }
                    // 旧存储里可能留着已不支持的 pageSize，一律改回当前默认并写回，
                    // 避免「下拉显示 20、实际按 10 切片」
                    if (typeof saved.pageSize === 'number' && s.pageSizeOptions.includes(saved.pageSize)) {
                        s.pageSize = saved.pageSize;
                    }
                    if (typeof saved.sortColumn === 'string' || saved.sortColumn === null) {
                        s.sortColumn = saved.sortColumn;
                    }
                    if (saved.sortDirection === 'asc' || saved.sortDirection === 'desc' || saved.sortDirection === null) {
                        s.sortDirection = saved.sortDirection;
                    }
                }
            }
        } catch { /* 存储坏了就当没存过 */ }
    }

    // 列可见性单独一个 key（不带 _state 后缀）
    if (s.storageKey) {
        try {
            const raw = localStorage.getItem(s.storageKey);
            if (raw) {
                const parsed = JSON.parse(raw);
                if (parsed && Array.isArray(parsed.visible)) {
                    const allKeys = s.columns.map((c) => c.key);
                    const known = Array.isArray(parsed.known) ? parsed.known : [];
                    s.visibleColumns = parsed.visible.filter((k: string) => allKeys.includes(k));
                    // 之后新增的列（没出现在 known 里）默认展示
                    for (const k of allKeys) {
                        if (!known.includes(k) && !s.visibleColumns.includes(k)) {
                            s.visibleColumns.push(k);
                        }
                    }
                }
            }
        } catch { /* 同上 */ }
    }
}

/** 落盘：筛选/排序/页码 */
export function persistState(s: TableState): void {
    if (!s.persistState || !s.storageKey) return;
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(s.storageKey + '_state', JSON.stringify({
            columnFilters: s.columnFilters,
            textSearch: s.textSearch,
            currentPage: s.currentPage,
            pageSize: s.pageSize,
            sortColumn: s.sortColumn,
            sortDirection: s.sortDirection,
        }));
    } catch { /* 配额满等情况忽略 */ }
}

/** 落盘：列可见性（记录 known 才能正确记住"隐藏"） */
export function persistVisibleColumns(s: TableState): void {
    if (!s.storageKey) return;
    if (typeof localStorage === 'undefined') return;
    try {
        localStorage.setItem(s.storageKey, JSON.stringify({
            visible: s.visibleColumns,
            known: s.columns.map((c) => c.key),
        }));
    } catch { /* 忽略 */ }
}

export function hasPersistedState(s: TableState): boolean {
    if (!s.persistState || !s.storageKey || typeof localStorage === 'undefined') return false;
    try {
        return !!localStorage.getItem(s.storageKey + '_state');
    } catch {
        return false;
    }
}

// ==================== 筛选与排序 ====================

/**
 * 按当前筛选/搜索/排序算出结果集。
 * 与旧实现的 getFilteredData 逐分支对齐（dataLayer.test.ts 是金标准）。
 */
export function getFilteredData(s: TableState): Row[] {
    const kw = s.textSearch.toLowerCase().trim();
    const filtered = s.data.filter((row) => {
        if (kw) {
            const raw = s.columns
                .map((c) => String((c.searchValue ? c.searchValue(row) : row[c.key]) ?? ''))
                .join(' ')
                .toLowerCase();
            if (raw.indexOf(kw) === -1) return false;
        }
        for (const col of s.columns) {
            if (!col.filterable) continue;
            const fv = s.columnFilters[col.key];
            if (!fv) continue;
            const val = col.getValue ? col.getValue(row) : row[col.key] ?? '';
            const type = col.filterType || 'select';
            if (type === 'daterange') {
                if (typeof fv !== 'object' || Array.isArray(fv)) continue;
                const range = fv as { from?: string; to?: string };
                const day = String(val).slice(0, 10);
                if (range.from && day < range.from) return false;
                if (range.to && day > range.to) return false;
            } else if (type === 'text') {
                if (String(val).toLowerCase().indexOf(String(fv).toLowerCase()) === -1) return false;
            } else {
                if (!Array.isArray(fv) || fv.length === 0) continue;
                // 单元格是多值时命中任一即可，不能把数组拼成 "a,b" 比对
                const own = Array.isArray(val) ? val.map(String) : [String(val)];
                if (!own.some((v) => fv.indexOf(v) !== -1)) return false;
            }
        }
        return true;
    });

    if (s.sortColumn && s.sortDirection) {
        const col = s.columns.find((c) => c.key === s.sortColumn);
        const dir = s.sortDirection;
        filtered.sort((a, b) => {
            const aVal = col && col.getValue ? col.getValue(a) : a[s.sortColumn as string] ?? '';
            const bVal = col && col.getValue ? col.getValue(b) : b[s.sortColumn as string] ?? '';
            if (typeof aVal === 'number' && typeof bVal === 'number') {
                return dir === 'asc' ? aVal - bVal : bVal - aVal;
            }
            const cmp = String(aVal).localeCompare(String(bVal), 'zh-CN', { numeric: true });
            return dir === 'asc' ? cmp : -cmp;
        });
    }
    return filtered;
}

/** 两态循环：未排→asc→desc→asc…；换列从 asc 开始。排序后回第 1 页 */
export function toggleSort(s: TableState, key: string): boolean {
    const col = s.columns.find((c) => c.key === key);
    if (!col || !col.sortable) return false;
    if (s.sortColumn === key) {
        s.sortDirection = s.sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
        s.sortColumn = key;
        s.sortDirection = 'asc';
    }
    s.currentPage = 1;
    persistState(s);
    return true;
}

// ==================== 分页 ====================

export function totalPages(s: TableState): number {
    const total = s.serverSide ? s.serverTotal : getFilteredData(s).length;
    return Math.max(1, Math.ceil(total / s.pageSize));
}

/** 当前页的行；服务端模式下 data 本身就是当前页 */
export function pageRows(s: TableState): Row[] {
    if (s.serverSide) return s.data;
    const filtered = getFilteredData(s);
    // 对齐旧 SmartTable render：越界页码就地归位并落盘，避免状态与展示不一致
    const max = Math.max(1, Math.ceil(filtered.length / s.pageSize));
    if (s.currentPage > max) {
        s.currentPage = 1;
        persistState(s);
    }
    const start = (s.currentPage - 1) * s.pageSize;
    return filtered.slice(start, start + s.pageSize);
}

/**
 * 翻页。越界直接拒绝（返回 false），与旧实现一致。
 * 返回 ture 表示状态变了、调用方需要重新取数或重绘。
 */
export function goPage(s: TableState, page: number): boolean {
    const max = totalPages(s);
    if (page < 1 || page > max) return false;
    s.currentPage = page;
    persistState(s);
    return true;
}

/** 改每页条数并回第 1 页；非法值忽略 */
export function setPageSize(s: TableState, size: number): boolean {
    if (!size || size <= 0) return false;
    s.pageSize = size;
    s.currentPage = 1;
    persistState(s);
    return true;
}

// ==================== 数据装载 ====================

export function setData(s: TableState, rows: Row[]): void {
    s.data = rows;
    s.currentPage = 1;
    s.expandedRows.clear();
}

export function setDataServerRows(s: TableState, rows: Row[], total: number): void {
    s.data = rows || [];
    s.serverTotal = total || 0;
    s.expandedRows.clear();
}

export function setSourceData(s: TableState, rows: Row[] | null): void {
    s.sourceData = rows || [];
}

/** 某列的筛选项：优先 getOptions，否则从源数据里取去重值 */
export function getColumnOptions(s: TableState, key: string): string[] {
    const col = s.columns.find((c) => c.key === key);
    if (!col) return [];
    if (typeof col.getOptions === 'function') {
        try {
            return (col.getOptions() || []).map(String);
        } catch { return []; }
    }
    // 用源数据（外部全量）算选项，避免 setData(过滤后) 让选项越筛越少
    const pool = s.sourceData && s.sourceData.length ? s.sourceData : s.data;
    const seen = new Set<string>();
    for (const row of pool) {
        const v = col.getValue ? col.getValue(row) : row[key];
        if (Array.isArray(v)) v.forEach((x) => seen.add(String(x)));
        else if (v != null && v !== '') seen.add(String(v));
    }
    return [...seen];
}

// ==================== 筛选操作 ====================

export function applyTextFilter(s: TableState, key: string, value: string): void {
    const v = String(value ?? '').trim();
    if (!v) delete s.columnFilters[key];
    else s.columnFilters[key] = v;
    s.currentPage = 1;
    persistState(s);
}

export function applyDateRangeFilter(s: TableState, key: string, from: string, to: string): void {
    if (!from && !to) delete s.columnFilters[key];
    else s.columnFilters[key] = { from: from || undefined, to: to || undefined };
    s.currentPage = 1;
    persistState(s);
}

export function clearDateRangeFilter(s: TableState, key: string): void {
    delete s.columnFilters[key];
    s.currentPage = 1;
    persistState(s);
}

export function removeFilter(s: TableState, key: string): void {
    delete s.columnFilters[key];
    s.currentPage = 1;
    persistState(s);
}

export function clearAllFilters(s: TableState): void {
    s.columnFilters = {};
    s.textSearch = '';
    s.currentPage = 1;
    s.sortColumn = null;
    s.sortDirection = null;
    persistState(s);
}

/** 已应用筛选的列数（"清除筛选 (N)" 用） */
export function filterCount(s: TableState): number {
    return Object.keys(s.columnFilters).filter((k) => {
        const v = s.columnFilters[k];
        if (v == null) return false;
        if (Array.isArray(v)) return v.length > 0;
        if (typeof v === 'object') {
            const r = v as { from?: string; to?: string };
            return !!(r.from || r.to);
        }
        return String(v).length > 0;
    }).length;
}
