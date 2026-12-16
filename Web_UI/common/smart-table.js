/**
 * SmartTable 通用表格组件
 * 支持：列头排序（点击排序）、列头筛选（下拉多选）、列可见性配置、分页
 *
 * 用法：
 *   const table = new SmartTable({
 *       containerId: 'my-table-container',
 *       columns: [
 *           { key: 'name', label: '名称', width: '120px', sortable: true, filterable: true },
 *           { key: 'status', label: '状态', width: '80px', sortable: true, filterable: true,
 *             getOptions: (allData) => ['运行中','已停止'],
 *             getValue: (row) => row.status },
 *           { key: 'actions', label: '操作', width: '100px', sortable: false, filterable: false }
 *       ],
 *       data: myDataArray,
 *       pageSize: 50,
 *       renderCell: (row, col, idx) => `<td>${row[col.key] || '-'}</td>`,
 *       onFilterChange: (filteredData) => { /* 可选回调 *\/ }
 *   });
 *   table.render();
 *
 *   // 更新数据后重新渲染
 *   table.setData(newData);
 */

class SmartTable {
    constructor(options) {
        this.containerId = options.containerId;
        this.columns = options.columns || [];
        this._data = options.data || [];
        this._sourceData = options.sourceData || null;  // 选项计算用源数据（外部全量数据，避免 setData 过滤后选项缩减）
        this.pageSizeOptions = options.pageSizeOptions || [20, 50, 100, 200];
        // pageSize 必须是下拉选项之一，否则 <select> 找不到匹配 <option>，会回退显示
        // 第一个选项，出现「下拉 20 条/页、实际按 10 条切片、页脚写 1-10 条」。
        // 配置错的值直接纠正到最近的合法选项，而不是带着不一致跑。
        const requestedPageSize = options.pageSize || 50;
        this.pageSize = this.pageSizeOptions.includes(requestedPageSize)
            ? requestedPageSize
            : this.pageSizeOptions[0];
        this.serverSide = options.serverSide || false;  // 服务端分页模式：true 时翻页/搜索/排序都通过 onPageChange 回调请求后端
        this.onPageChange = options.onPageChange || null;  // 服务端分页回调 (params) => Promise<{data, total}>
        this._loadVersion = 0;
        this._serverTotal = 0;  // 服务端总数
        this.renderCell = options.renderCell || ((row, col) => `<td>${row[col.key] ?? '-'}</td>`);
        this.onFilterChange = options.onFilterChange || null;
        this.showIndex = options.showIndex !== false; // 默认显示序号
        this.searchPlaceholder = options.searchPlaceholder || '搜索列表';
        this.filterBarHtml = options.filterBarHtml || ''; // 额外筛选栏HTML（清除筛选之前）
        // 清除筛选之后的补充 HTML：用它可以只把「快捷筛选」这类按钮放在清除筛选右边，
        // 而不必整块搬到 filterBarHtml 里再自己排顺序（生产同样语义）
        this.filterBarSuffixHtml = options.filterBarSuffixHtml || '';
        // 'none'：不渲染列筛选按钮、已选筛选标签与“清除筛选”，只保留排序与右上角自定义筛选栏
        this.filterMode = options.filterMode === 'none' ? 'none' : 'columns';
        this.defaultVisibleColumns = options.defaultVisibleColumns || null; // 默认展示的列key数组，null则全部展示
        // pinnedColumns：旧的固定列字段，语义「不可隐藏」，渲染时排到末尾（保持旧行为兼容）
        // pinnedLeftColumns：新的头部固定列（始终在最左，不可隐藏、不可拖动）
        // pinnedRightColumns：新的尾部固定列（始终在最右，不可隐藏、不可拖动，如「操作」列）
        // 优先使用 pinnedLeft/Right；如果只设 pinnedColumns，仍按旧行为（pinned 列排到末尾）
        this.pinnedLeftColumns = options.pinnedLeftColumns || [];
        this.pinnedRightColumns = options.pinnedRightColumns || [];
        this.pinnedColumns = options.pinnedColumns || [];
        this._isPinned = (key) => this.pinnedLeftColumns.includes(key) || this.pinnedRightColumns.includes(key) || this.pinnedColumns.includes(key) || (this.columns.find(c => c.key === key)?.pinned === true);
        this.showCheckboxColumn = options.showCheckboxColumn || false; // 预留复选框列（表头+表体第一列）
        this.renderCheckboxCell = options.renderCheckboxCell || null; // 复选框列渲染回调 (row, idx) => '<td>...</td>'
        this.onCheckboxHeaderClick = options.onCheckboxHeaderClick || null; // 表头全选复选框点击回调
        this.storageKey = options.storageKey || null; // localStorage 持久化键名，null 则不持久化
        this.persistState = !!options.persistState; // 是否持久化筛选/排序/分页状态（追加在 storageKey 后缀 _state）
        this.expandableColumn = options.expandableColumn || null; // 展开列key，null 表示不启用展开
        this.expandRowKey = options.expandRowKey || null; // 行唯一键字段（优先于 expandableColumn 取值，用于展开状态查找）
        // 不启用展开时也允许给 <tr> 打唯一键，供外部按 key 定位行（如从下发详情跳到问题行）
        this.rowKey = options.rowKey || null;
        this.onOpenRow = options.onOpenRow || null;
        this.onExpand = options.onExpand || null; // 行展开/收起回调 (rowKey, row, isExpanded)
        this.renderExpanded = options.renderExpanded || null; // 展开行内容渲染回调 (row, col, idx) => html，未提供时回退到 renderCell(row, col, idx, true)
        // 表格最大高度（CSS 值，如 '70vh' '600px'），超过时 body 内部滚动，thead 和分页栏固定
        // 默认 'calc(100vh - 340px)' 约为视口高度减去顶部导航 + 筛选栏 + 分页栏 + 边距，让分页栏始终可见
        this.maxHeight = options.maxHeight !== undefined ? options.maxHeight : 'calc(100vh - 340px)';
        // 填满父容器模式：true 时表格 body 按父容器剩余高度撑开（父容器需为 flex 且高度受限），
        // 不再依赖固定 vh calc。适合"表格上方内容（如表单/筛选栏）高度会动态变化"的场景，
        // 能自动适应内容换行/增减，避免固定 calc 估不准导致外层 page-container 溢出出现第 2 个滚动条。
        // 依赖：父容器需 `display:flex; flex-direction:column`，本组件根节点 `flex:1; min-height:0`。
        this.fillContainer = !!options.fillContainer;
        // fillContainer 默认让滚动区撑满剩余高度；fitContent 改为按内容高度收住，
        // 内容超出时才压缩滚动，避免少数据时表格框下面留一大片空白。
        this.fitContent = !!options.fitContent;

        // 状态
        this.sortColumn = null;
        this.sortDirection = null; // 'asc' | 'desc' | null
        this.columnFilters = {};  // { columnKey: [selectedValues] }
        this.textSearch = '';
        this.currentPage = 1;
        this._searchDebounce = null;
        this._isComposing = false;  // 中文输入法组合输入中标记
        this._textFilterDebounce = {};  // 列文本筛选 debounce timers: { columnKey: timer }
        this._expandedRows = new Set(); // 已展开的行 key

        // 恢复持久化的筛选/排序/分页状态（在 storageKey 基础上加 _state 后缀）
        if (this.persistState && this.storageKey) {
            try {
                const savedState = localStorage.getItem(this.storageKey + '_state');
                if (savedState) {
                    const s = JSON.parse(savedState);
                    if (s && typeof s === 'object') {
                        if (s.columnFilters && typeof s.columnFilters === 'object') this.columnFilters = s.columnFilters;
                        if (typeof s.textSearch === 'string') this.textSearch = s.textSearch;
                        if (typeof s.currentPage === 'number' && s.currentPage > 0) this.currentPage = s.currentPage;
                        // 旧存储里可能留着已不支持的 pageSize（如 10，选项是 20/50/100/200/500）。
                        // 直接丢弃会让「下拉显示的 20」和「实际切片用的 10」不一致，
                        // 所以不支持的旧值一律改成当前默认并立刻写回存储，把脏值修掉。
                        if (typeof s.pageSize === 'number' && this.pageSizeOptions.includes(s.pageSize)) {
                            this.pageSize = s.pageSize;
                        } else if (s.pageSize !== undefined) {
                            s.pageSize = this.pageSize;
                            localStorage.setItem(this.storageKey + '_state', JSON.stringify(s));
                        }
                        if (typeof s.sortColumn === 'string' || s.sortColumn === null) this.sortColumn = s.sortColumn;
                        if (s.sortDirection === 'asc' || s.sortDirection === 'desc' || s.sortDirection === null) this.sortDirection = s.sortDirection;
                    }
                }
            } catch (e) { /* ignore */ }
        }

        // 列可见性
        this._allColumnKeys = this.columns.map(c => c.key);
        if (this.storageKey) {
            try {
                const saved = localStorage.getItem(this.storageKey);
                if (saved) {
                    const parsed = JSON.parse(saved);
                    if (parsed && Array.isArray(parsed.visible)) {
                        // v2：记录"保存时已知的列"，隐藏才能真的记住；
                        // 之后新增的列（没出现在 known 里）默认展示
                        const known = Array.isArray(parsed.known) ? parsed.known : [];
                        this._visibleColumns = parsed.visible.filter(k => this._allColumnKeys.includes(k));
                        this._allColumnKeys.forEach(k => {
                            if (!known.includes(k) && !this._visibleColumns.includes(k)) {
                                this._visibleColumns.push(k);
                            }
                        });
                    } else if (Array.isArray(parsed)) {
                        // 旧格式（纯数组）：保持原行为，默认列始终展示
                        this._visibleColumns = parsed.filter(k => this._allColumnKeys.includes(k));
                        const defaults = this.defaultVisibleColumns || this._allColumnKeys;
                        defaults.forEach(k => {
                            if (this._allColumnKeys.includes(k) && !this._visibleColumns.includes(k))
                                this._visibleColumns.push(k);
                        });
                    } else {
                        throw new Error('bad visible columns payload');
                    }
                } else if (this.defaultVisibleColumns) {
                    this._visibleColumns = this.defaultVisibleColumns.filter(k => this._allColumnKeys.includes(k));
                } else {
                    this._visibleColumns = this._allColumnKeys.slice();
                }
            } catch (e) {
                this._visibleColumns = this.defaultVisibleColumns
                    ? this.defaultVisibleColumns.filter(k => this._allColumnKeys.includes(k))
                    : this._allColumnKeys.slice();
            }
        } else if (this.defaultVisibleColumns) {
            this._visibleColumns = this.defaultVisibleColumns.filter(k => this._allColumnKeys.includes(k));
        } else {
            this._visibleColumns = this._allColumnKeys.slice();
        }
        this.pinnedLeftColumns.forEach(k => {
            if (this._allColumnKeys.includes(k) && !this._visibleColumns.includes(k))
                this._visibleColumns.unshift(k);
        });
        this.pinnedRightColumns.forEach(k => {
            if (this._allColumnKeys.includes(k) && !this._visibleColumns.includes(k))
                this._visibleColumns.push(k);
        });
        // 旧字段 pinnedColumns 兼容：当作尾部固定
        this.pinnedColumns.forEach(k => {
            if (this._allColumnKeys.includes(k) && !this._visibleColumns.includes(k))
                this._visibleColumns.push(k);
        });
        // 本地偏好里存的是历史顺序，旧版本隐藏再显示会把列追加到末尾。
        // 列顺序以 columns 定义为准，这里统一归一一次，把存量脏顺序也修掉。
        this._sortVisibleColumns();

        // 生成分组 key 用的前缀，避免与其他 SmartTable 实例冲突
        this._uid = this.containerId.replace(/[^a-zA-Z0-9]/g, '_');
        // 注册到全局以便 onclick 处理器能找到实例
        window[this._uid] = this;
    }

    get data() { return this._data; }

    setData(data) {
        this._data = data;
        this.currentPage = 1;
        this._expandedRows.clear();
        this.render();
    }

    /**
     * 设置选项计算用源数据（外部全量数据，避免 setData(filtered) 后选项缩减）
     */
    setSourceData(data) {
        this._sourceData = data || [];
    }

    /**
     * 服务端分页模式：设置当前页数据 + 总数
     * @param {Array} data 当前页数据
     * @param {number} total 服务端总数
     */
    setDataServer(data, total) {
        this._data = data || [];
        this._serverTotal = total || 0;
        this._expandedRows.clear();
        this.render();
    }

    /**
     * 触发服务端加载（翻页/搜索/排序/筛选变化时调用）
     */
    async _triggerServerLoad() {
        if (!this.serverSide || !this.onPageChange) return;
        const version = ++this._loadVersion;
        const params = {
            page: this.currentPage,
            limit: this.pageSize,
            search: this.textSearch || '',
            sortColumn: this.sortColumn || '',
            sortDirection: this.sortDirection || '',
            filters: { ...this.columnFilters }
        };
        try {
            const result = await this.onPageChange(params);
            if (result && version === this._loadVersion) {
                this._data = result.data || [];
                this._serverTotal = result.total || 0;
                this._expandedRows.clear();
                this.render();
            }
        } catch (e) {
            console.error('[SmartTable] 服务端加载失败:', e);
        }
    }

    // ==================== 筛选+排序 ====================

    _persistState() {
        if (!this.persistState || !this.storageKey) return;
        try {
            const s = {
                columnFilters: this.columnFilters,
                textSearch: this.textSearch,
                currentPage: this.currentPage,
                pageSize: this.pageSize,
                sortColumn: this.sortColumn,
                sortDirection: this.sortDirection
            };
            localStorage.setItem(this.storageKey + '_state', JSON.stringify(s));
        } catch (e) { /* ignore */ }
    }

    hasPersistedState() {
        if (!this.persistState || !this.storageKey) return false;
        try { return !!localStorage.getItem(this.storageKey + '_state'); } catch (e) { return false; }
    }

    getFilteredData() {
        const kw = this.textSearch.toLowerCase().trim();
        let filtered = this._data.filter(row => {
            if (kw) {
                const raw = this.columns.map(c => String((c.searchValue ? c.searchValue(row) : row[c.key]) ?? '')).join(' ').toLowerCase();
                if (raw.indexOf(kw) === -1) return false;
            }
            for (const col of this.columns) {
                if (!col.filterable) continue;
                const fv = this.columnFilters[col.key];
                if (!fv) continue;
                const val = col.getValue ? col.getValue(row) : (row[col.key] ?? '');
                if ((col.filterType || 'select') === 'daterange') {
                    if (typeof fv !== 'object' || Array.isArray(fv)) continue;
                    const day = String(val).slice(0, 10);
                    if (fv.from && day < fv.from) return false;
                    if (fv.to && day > fv.to) return false;
                } else if ((col.filterType || 'select') === 'text') {
                    if (String(val).toLowerCase().indexOf(String(fv).toLowerCase()) === -1) return false;
                } else {
                    if (!Array.isArray(fv) || fv.length === 0) continue;
                    // 单元格是多值（如环境类型/工具依赖的标签数组）时，命中任一选中值即可，
                    // 不能把数组整体转成 "a,b" 去比对
                    const own = Array.isArray(val) ? val.map(String) : [String(val)];
                    if (!own.some(v => fv.indexOf(v) !== -1)) return false;
                }
            }
            return true;
        });

        if (this.sortColumn && this.sortDirection) {
            const col = this.columns.find(c => c.key === this.sortColumn);
            filtered.sort((a, b) => {
                let aVal = col && col.getValue ? col.getValue(a) : (a[this.sortColumn] ?? '');
                let bVal = col && col.getValue ? col.getValue(b) : (b[this.sortColumn] ?? '');
                if (typeof aVal === 'number' && typeof bVal === 'number') {
                    return this.sortDirection === 'asc' ? aVal - bVal : bVal - aVal;
                }
                const cmp = String(aVal).localeCompare(String(bVal), 'zh-CN', { numeric: true });
                return this.sortDirection === 'asc' ? cmp : -cmp;
            });
        }
        return filtered;
    }

    // ==================== 列选项 ====================

    getColumnOptions(key) {
        const col = this.columns.find(c => c.key === key);
        if (col && col.getOptions) return col.getOptions(this._sourceData || this._data);
        // 优先用 _sourceData（外部全量数据，避免 setData(filtered) 后选项缩减）
        const source = this._sourceData && this._sourceData.length > 0 ? this._sourceData : this._data;
        // 单元格值是数组时把每个元素都作为候选（去重、去空）
        const flat = [];
        source.forEach(r => {
            const v = col && col.getValue ? col.getValue(r) : (r[key] ?? '');
            (Array.isArray(v) ? v : [v]).forEach(x => flat.push(x));
        });
        return [...new Set(flat.filter(v => v !== '' && v !== '-' && v != null))].sort((a, b) =>
            String(a).localeCompare(String(b), 'zh-CN', { numeric: true })
        );
    }

    // ==================== 排序 ====================

    toggleSort(key) {
        const col = this.columns.find(c => c.key === key);
        if (!col || !col.sortable) return;
        // 两态循环：未排→asc→desc→asc...
        // 同列再点切换方向；不同列从 asc 开始
        if (this.sortColumn === key) {
            this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
        } else {
            this.sortColumn = key;
            this.sortDirection = 'asc';
        }
        this.currentPage = 1;
        if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
    }

    // ==================== 顶部搜索框（兼容中文输入法） ====================

    onTextSearchCompositionStart() { this._isComposing = true; }
    onTextSearchCompositionEnd() {
        this._isComposing = false;
        // 组合输入结束（用户选词上屏）后立即提交，避免上屏后还要再等 debounce
        this.onTextSearchInput(true);
    }
    onTextSearchInput(force = false) {
        // 组合输入中（拼音没上屏）不触发过滤
        if (this._isComposing && !force) return;
        clearTimeout(this._searchDebounce);
        this._searchDebounce = setTimeout(() => {
            const el = document.getElementById(`${this._uid}-text-search`);
            if (!el) return;
            this.textSearch = el.value;
            this.currentPage = 1;
            if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
            this._persistState();
        }, 800);
    }
    onTextSearchCommit() {
        // 回车立即提交，跳过 debounce
        clearTimeout(this._searchDebounce);
        const el = document.getElementById(`${this._uid}-text-search`);
        if (!el) return;
        this.textSearch = el.value;
        this.currentPage = 1;
        if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
    }

    // ==================== 列文本筛选（兼容中文输入法） ====================

    onColumnTextCompositionStart() { this._isColComposing = true; }
    onColumnTextCompositionEnd(key, inputEl) {
        this._isColComposing = false;
        // 组合输入上屏后立即触发，避免再等 debounce
        this.onColumnTextInput(key, inputEl, true);
    }
    onColumnTextInput(key, inputEl, force = false) {
        if (this._isColComposing && !force) return;
        clearTimeout(this._textFilterDebounce[key]);
        this._textFilterDebounce[key] = setTimeout(() => {
            this.applyTextFilter(key, inputEl.value);
        }, 800);
    }

    // ==================== 列筛选 ====================

    toggleColumnSelectAll(key, checked) {
        const options = this.getColumnOptions(key);
        this.columnFilters[key] = checked ? options.map(String) : [];
        this.currentPage = 1;
        if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
        this._updateFilterPopupHighlight(key);
    }

    toggleColumnCheck(key, value, checked) {
        if (!this.columnFilters[key]) this.columnFilters[key] = [];
        if (checked) {
            if (this.columnFilters[key].indexOf(value) === -1) this.columnFilters[key].push(value);
        } else {
            this.columnFilters[key] = this.columnFilters[key].filter(v => v !== value);
        }
        this.currentPage = 1;
        if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
        // 就地更新弹窗中的 label 高亮样式（不重建弹窗）
        this._updateFilterPopupHighlight(key);
    }

    _updateFilterPopupHighlight(key) {
        const popup = document.querySelector(`.${this._uid}-filter-popup`);
        if (!popup) return;
        const rawFilter = this.columnFilters[key];
        if (rawFilter && typeof rawFilter === 'object' && !Array.isArray(rawFilter)) return;
        const filterVal = (rawFilter || []).map(String);
        const options = this.getColumnOptions(key).map(String);
        let selectAllBox = null;
        popup.querySelectorAll('label').forEach(label => {
            const cb = label.querySelector('input[type="checkbox"]');
            if (!cb) return;
            // "全部"框单独处理：要根据子项勾选结果反推状态
            if (cb.getAttribute('onchange')?.includes('toggleColumnSelectAll')) {
                selectAllBox = cb;
                return;
            }
            // 用 onchange 字符串里的 value 判断（input 没设 value 属性，cb.value 是空字符串）
            const onchange = cb.getAttribute('onchange') || '';
            const match = onchange.match(/toggleColumnCheck\('([^']+)','([^']*)'/);
            if (!match) return;
            const v = match[2];
            const isChecked = filterVal.indexOf(String(v)) !== -1;
            // 勾选框本身也要跟着数据走：只更新 label 样式会让子项看起来没勾上
            cb.checked = isChecked;
            label.style.cssText = isChecked
                ? 'display:flex;align-items:center;gap:8px;padding:6px 8px;cursor:pointer;font-size:13px;background:rgba(0,140,255,0.12);color:var(--c);font-weight:600;border-radius:4px;margin:2px 0'
                : 'display:flex;align-items:center;gap:8px;padding:6px 8px;cursor:pointer;font-size:13px;color:var(--t);border-radius:4px;margin:2px 0';
        });
        if (selectAllBox) {
            const selected = options.filter(v => filterVal.indexOf(v) !== -1).length;
            selectAllBox.checked = options.length > 0 && selected === options.length;
            // 部分选中用半选，和运维结果表格的全选行为保持一致
            selectAllBox.indeterminate = selected > 0 && selected < options.length;
        }
    }

    /**
     * 清空筛选/搜索/排序并回到第一页。
     * skipLoad=true 时只改状态和重绘，不发请求——调用方自己会用新页码触发加载
     * （例如「定位」要求先清筛选、再按位置跳到目标页，避免两次请求竞态）。
     */
    removeFilter(index) {
        const key = this.columns[index]?.key;
        if (!key) return;
        clearTimeout(this._textFilterDebounce[key]);
        delete this.columnFilters[key];
        this.currentPage = 1;
        if (this.serverSide) this._triggerServerLoad();
        else this.render();
        this._persistState();
    }

    clearAllFilters(skipLoad = false) {
        clearTimeout(this._searchDebounce);
        Object.values(this._textFilterDebounce).forEach(clearTimeout);
        this.columnFilters = {};
        this.textSearch = '';
        this.sortColumn = null;
        this.sortDirection = null;
        this.currentPage = 1;
        const searchEl = document.getElementById(`${this._uid}-text-search`);
        if (searchEl) searchEl.value = '';
        // 列可见性是长期偏好，清筛选时不重置（只清筛选/搜索/排序/页码）
        if (skipLoad) this.render();
        else if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
    }

    applyTextFilter(key, value) {
        this.columnFilters[key] = value;
        this.currentPage = 1;
        if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
        this._reRenderFilterPopup(key);
    }

    applyDateRangeFilter(key, which, value) {
        const prev = this.columnFilters[key];
        const cur = (prev && typeof prev === 'object' && !Array.isArray(prev)) ? { ...prev } : {};
        cur[which] = String(value || '').trim();
        if (!cur.from && !cur.to) delete this.columnFilters[key];
        else this.columnFilters[key] = cur;
        this.currentPage = 1;
        if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
    }

    clearDateRangeFilter(key) {
        delete this.columnFilters[key];
        const popup = document.querySelector(`.${this._uid}-filter-popup`);
        if (popup) popup.querySelectorAll('input[type="date"]').forEach(el => { el.value = ''; });
        this.currentPage = 1;
        if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
    }

    // ==================== 列可见性 ====================

    /**
     * 按 columns 定义顺序归一 _visibleColumns。
     *
     * 隐藏一列再显示，必须回到它原来的位置；否则列顺序会随勾选历史漂移，
     * 用户只是关掉看一眼再打开，整张表就变了样。
     * 固定列只影响渲染时的位置（render 会单独排），不改变这里的数组语义。
     */
    _sortVisibleColumns() {
        const order = new Map(this._allColumnKeys.map((k, i) => [k, i]));
        this._visibleColumns.sort((a, b) => {
            const ai = order.has(a) ? order.get(a) : Number.MAX_SAFE_INTEGER;
            const bi = order.has(b) ? order.get(b) : Number.MAX_SAFE_INTEGER;
            return ai - bi;
        });
    }

    toggleColumnVisibility(key, visible) {
        if (visible) {
            if (this._visibleColumns.indexOf(key) === -1) {
                this._visibleColumns.push(key);
                this._sortVisibleColumns();
            }
        } else {
            if (this._isPinned(key)) {
                showToast('固定列不可隐藏', 'info');
                return;
            }
            if (this._visibleColumns.length > 1) {
                this._visibleColumns = this._visibleColumns.filter(k => k !== key);
            } else {
                const box = document.getElementById(this._uid + '-col-picker')?.querySelector(`input[value="${CSS.escape(key)}"]`);
                if (box) box.checked = true;
                showToast('至少保留一列', 'info');
                return;
            }
        }
        const pickerId = this._uid + '-col-picker';
        const keepOpen = typeof document !== 'undefined' && document.getElementById(pickerId)?.matches?.(':popover-open');
        this._persistVisibleColumns();
        this.render();
        if (keepOpen) {
            this.toggleColumnPicker();
            document.getElementById(pickerId)?.querySelector(`input[value="${CSS.escape(key)}"]`)?.focus({preventScroll:true});
        }
    }

    /** v2 格式：同时记录保存时已知的列，之后新增列默认展示、隐藏选择不被覆盖 */
    _persistVisibleColumns() {
        if (!this.storageKey) return;
        try {
            localStorage.setItem(this.storageKey, JSON.stringify({
                visible: this._visibleColumns,
                known: this._allColumnKeys,
            }));
        } catch (e) { /* 隐私模式等无 localStorage */ }
    }

    // 列设置只有一种形态：筛选栏里的内嵌弹窗（表格上方）。
    // 表头独立列那种已被调用方废弃，此处不再区分模式。
    toggleColumnPicker() {
        const picker = document.getElementById(`${this._uid}-col-picker`);
        if (!picker) return;
        const trigger = picker.previousElementSibling;
        if (picker.matches(':popover-open')) { picker.hidePopover(); return; }
        picker.showPopover();
        this.positionPopup(picker, trigger.getBoundingClientRect());
    }

    positionPopup(popup, anchor) {
        const box = popup.getBoundingClientRect();
        const left = Math.max(8, Math.min(anchor.left, innerWidth - box.width - 8));
        const top = anchor.bottom + box.height + 8 <= innerHeight ? anchor.bottom + 4 :
            Math.max(8, Math.min(anchor.top - box.height - 4, innerHeight - box.height - 8));
        popup.style.left = left + 'px';
        popup.style.top = top + 'px';
    }

    // ==================== 行展开 ====================

    toggleExpand(key) {
        const isExpanding = !this._expandedRows.has(key);
        if (isExpanding) {
            this._expandedRows.add(key);
        } else {
            this._expandedRows.delete(key);
        }
        this.render();
        if (this.onExpand && typeof this.onExpand === 'function') {
            // 找到 row 对象（优先按 expandRowKey 查；否则按 expandableColumn 字段查）
            const col = this.expandableColumn;
            const row = (this.expandRowKey
                    ? this._data.find(r => String(r[this.expandRowKey] ?? '') === String(key))
                    : this._data.find(r => String(r[col] ?? '') === String(key))
                ) || null;
            try {
                this.onExpand(key, row, isExpanding);
            } catch (e) { console.error('[SmartTable] onExpand error:', e); }
        }
    }

    isExpanded(key) {
        return this._expandedRows.has(key);
    }

    // ==================== 渲染 ====================

    render() {
        const container = document.getElementById(this.containerId);
        if (!container) return;

        let total, pageData, totalPages;
        if (this.serverSide) {
            // 服务端分页：data 就是当前页数据，total 由服务端返回
            total = this._serverTotal || this._data.length;
            totalPages = Math.max(1, Math.ceil(total / this.pageSize));
            if (this.currentPage > totalPages) this.currentPage = 1;
            pageData = this._data;
            this._currentPageRows = pageData;
            if (this.onFilterChange) this.onFilterChange(pageData);
        } else {
            const filtered = this.getFilteredData();
            if (this.onFilterChange) this.onFilterChange(filtered);
            total = filtered.length;
            totalPages = Math.max(1, Math.ceil(total / this.pageSize));
            if (this.currentPage > totalPages) this.currentPage = 1;
            // start 必须在页码纠正之后再算：从 localStorage 恢复的 currentPage 可能越界
            // （例如上次筛出 39 条停在第 5 页，这次数据变少了）。若先按越界页码算 start，
            // 再把 currentPage 改回 1，表体仍是 slice(越界 start) 的空数组——分页显示
            // "1 / 2"、左下角写着"共 39 条"，表格却是空的。
            const start = (this.currentPage - 1) * this.pageSize;
            pageData = filtered.slice(start, start + this.pageSize);
            this._currentPageRows = pageData;
        }
        // 当前页第 1 条在全量数据中的偏移（行号显示用）；服务端分页不切片，恒为 0
        const start = (this.currentPage - 1) * this.pageSize;

        // 渲染时确保 pinnedLeft 列在最前、pinnedRight + 旧 pinnedColumns 列在最后，其他列保持 _visibleColumns 顺序
        const orderedNonPinned = this._visibleColumns.filter(k => !this._isPinned(k));
        const sortedKeys = [
            ...this.pinnedLeftColumns.filter(k => this._visibleColumns.includes(k)),
            ...orderedNonPinned,
            ...this.pinnedRightColumns.filter(k => this._visibleColumns.includes(k)),
            ...this.pinnedColumns.filter(k => this._visibleColumns.includes(k) && !this.pinnedRightColumns.includes(k))
        ];
        const visibleCols = sortedKeys.map(k => this.columns.find(c => c.key === k)).filter(Boolean);

        // 构建筛选栏
        const chips = this.filterMode === 'none' ? [] : this.columns.flatMap((col, index) => {
            const value = this.columnFilters[col.key];
            if (!value) return [];
            // daterange 筛选用 {from,to} 对象，没有 length，必须单独判；
            // 否则「巡检时间」这类范围筛选生效了却不出 chip，也没法清除。
            if (typeof value === 'object' && !Array.isArray(value)) {
                if (!value.from && !value.to) return [];
                const span = [value.from, value.to].filter(Boolean).join(' ~ ');
                const rangeLabel = this._escHtml(col.label + '：' + span);
                return [`<button type="button" class="st-chip" title="${rangeLabel}" aria-label="移除筛选 ${rangeLabel}"
                onclick="window['${this._uid}'].removeFilter(${index})"><span>${rangeLabel}</span><span aria-hidden="true">×</span></button>`];
            }
            if (!value?.length) return [];
            const summary = Array.isArray(value) ? value.map(v => col.filterLabels?.[v] || v).join('、') : value;
            const label = this._escHtml(col.label + '：' + summary);
            return [`<button type="button" class="st-chip" title="${label}" aria-label="移除筛选 ${label}"
                onclick="window['${this._uid}'].removeFilter(${index})"><span>${label}</span><span aria-hidden="true">×</span></button>`];
        });
        const filterCount = chips.length + Number(Boolean(this.textSearch));
        const colPickerItems = this.columns.filter(col => !this._isPinned(col.key)).map(col =>
            `<label style="display:flex;align-items:center;gap:8px;padding:4px 0;cursor:pointer;font-size:13px;color:var(--t)">
                <input type="checkbox" value="${col.key}" ${this._visibleColumns.indexOf(col.key) !== -1 ? 'checked' : ''}
                    onchange="window['${this._uid}'].toggleColumnVisibility('${col.key}',this.checked)"
                    style="cursor:pointer;width:14px;height:14px">
                <span>${col.label}</span>
            </label>`
        ).join('');

        const filterBar = `<div class="st-toolbar">
                ${this.filterBarHtml}
                <input type="text" class="st-search" id="${this._uid}-text-search" placeholder="${this._escHtml(this.searchPlaceholder)}" aria-label="${this._escHtml(this.searchPlaceholder)}"
                    value="${this._escHtml(this.textSearch)}"
                    oninput="window['${this._uid}'].onTextSearchInput()"
                    oncompositionstart="window['${this._uid}'].onTextSearchCompositionStart()"
                    oncompositionend="window['${this._uid}'].onTextSearchCompositionEnd()"
                    onkeydown="if(event.key==='Enter' && !event.isComposing){window['${this._uid}'].onTextSearchCommit();}">
                <div class="st-view-options">
                    <!-- 只用 JS 控制 popover：再挂 popovertarget 会触发原生 toggle，与 toggleColumnPicker 抵消，表现为要点两次 -->
                    <button class="st-column-button" type="button" aria-controls="${this._uid}-col-picker" aria-haspopup="dialog"
                        onclick="event.preventDefault();window['${this._uid}'].toggleColumnPicker()">列设置</button>
                    <div id="${this._uid}-col-picker" popover="auto" class="st-col-picker">
                        <strong>选择显示列</strong>${colPickerItems}
                    </div>
                </div>
                ${this.filterMode !== 'none' && (filterCount || this.sortColumn || this.currentPage > 1) ? `<dfx-button onclick="window['${this._uid}'].clearAllFilters()" data-label="清除筛选${filterCount ? ' (' + filterCount + ')' : ''}"></dfx-button>` : ''}
                ${this.filterBarSuffixHtml || ''}
            </div>${chips.length ? `<div class="st-filter-chips" aria-label="已选筛选条件">${chips.join('')}</div>` : ''}`;

        // 表头
        let theadHtml = '';
        if (this.showCheckboxColumn) {
            theadHtml += '<th class="st-checkbox-th" style="width:0;min-width:0;padding:0;border:none;overflow:hidden"></th>';
        }
        theadHtml += visibleCols.map(col => this._buildTh(col)).join('');

        // 表体
        let tbodyHtml = '';
        const extraColCount = (this.showIndex ? 1 : 0) + (this.showCheckboxColumn ? 1 : 0);
        if (pageData.length === 0) {
            const colSpan = visibleCols.length + extraColCount;
            tbodyHtml = `<tr><td colspan="${colSpan}" class="empty"><dfx-state data-kind="empty" data-label="暂无数据"></dfx-state></td></tr>`;
        } else {
            tbodyHtml = pageData.map((row, idx) => {
                const rowKey = this.expandableColumn
                    ? String((this.expandRowKey && row[this.expandRowKey] != null) ? row[this.expandRowKey] : (row[this.expandableColumn] ?? idx))
                    : (this.rowKey ? String((typeof this.rowKey === 'function' ? this.rowKey(row) : row[this.rowKey]) ?? idx) : null);
                const isExpanded = rowKey && this._expandedRows.has(rowKey);
                const cells = visibleCols.map((col, ci) => {
                    try {
                        // cell 渲染：展开列也按未展开渲染（保持 cell 内容稳定），展开行内容由 renderExpanded 单独处理
                        let cellHtml = this.renderCell(row, col, start + idx, false);
                        // pinned 列注入 sticky 样式（renderCell 返回 <td ...>...</td>）
                        if (col.pinned && cellHtml && cellHtml.startsWith('<td')) {
                            // 固定列只加位置与类名，底色/分隔线/悬停由 CSS 统一控制（见 .st-pinned-col）
                            cellHtml = cellHtml.replace(/^<td([^>]*)>/, (m, attrs) => {
                                const hasClass = /class\s*=\s*"/.test(attrs);
                                const withClass = hasClass
                                    ? attrs.replace(/class\s*=\s*"/, 'class="st-pinned-col ')
                                    : ' class="st-pinned-col"' + attrs;
                                return `<td${withClass} style="position:sticky;right:0">`;
                            });
                        }
                        return cellHtml;
                    }
                    catch (e) { console.error(`[SmartTable] renderCell error, col=${col.key}:`, e); return `<td style="color:var(--r)">ERR</td>`; }
                }).join('');
                const checkboxCell = this.showCheckboxColumn
                    ? (this.renderCheckboxCell ? this.renderCheckboxCell(row, start + idx) : '<td class="st-checkbox-td" style="width:0;padding:0;border:none"></td>')
                    : '';
                const rowAttrs = this.expandableColumn
                    ? ` class="st-expandable" aria-expanded="${Boolean(isExpanded)}"`
                    : this.onOpenRow ? ` class="st-open-row" tabindex="0" aria-haspopup="dialog" data-page-index="${idx}"` : '';
                return `<tr${rowAttrs} data-row-key="${this._escHtml(rowKey)}">${this.showIndex ? `<td style="color:var(--t2)">${start + idx + 1}</td>` : ''}${checkboxCell}${cells}</tr>` +
                    (isExpanded && this.expandableColumn ?
                        `<tr class="st-expanded-row" style="background:var(--th-bg)">
                            <td colspan="${visibleCols.length + extraColCount}" style="padding:0">
                                <div class="st-expanded-content">${this.renderExpanded
                                    ? this.renderExpanded(row, visibleCols.find(c => c.key === this.expandableColumn), start + idx)
                                    : this.renderCell(row, visibleCols.find(c => c.key === this.expandableColumn), start + idx, true)}</div>
                            </td>
                        </tr>` : '');
            }).join('');
        }

        // 分页
        const pageHtml = this._renderPagination(total);

        const searchId = this._uid + '-text-search';
        const previous = document.activeElement;
        const searchFocus = previous?.id === searchId ?
            {value:previous.value, start:previous.selectionStart, end:previous.selectionEnd} : null;
        // fillContainer 默认让滚动区撑满剩余高度；fitContent 改为按内容高度收住，
        // 内容超出时才压缩滚动，避免少数据时表格框下面留一大片空白。
        const scrollFlex = this.fillContainer
            ? (this.fitContent ? 'flex:0 1 auto;min-height:0;' : 'flex:1;min-height:0;')
            : 'max-height:' + this.maxHeight + ';';
        container.innerHTML = `${filterBar}
            <div class="smart-table-scroll" style="${scrollFlex}overflow:auto">
                <table class="data-table console-list">
                    <thead style="position:sticky;top:0;z-index:5;background:var(--th-bg);box-shadow:0 1px 0 var(--bd)"><tr>${this.showIndex ? '<th style="width:50px;cursor:default">序号</th>' : ''}${theadHtml}</tr></thead>
                    <tbody>${tbodyHtml}</tbody>
                </table>
            </div>
            ${pageHtml}`;
        if (searchFocus) {
            const search = document.getElementById(searchId);
            search.value = searchFocus.value;
            search.focus({preventScroll:true});
            search.setSelectionRange(searchFocus.start, searchFocus.end);
        }
        const pager = container.querySelector(':scope > dfx-pagination');
        pager?.addEventListener('dfx-page', event => this.goPage(event.detail));
        pager?.addEventListener('dfx-page-size', event => this.setPageSize(event.detail));
        if (this.fillContainer) {
            container.style.display = 'flex';
            container.style.flexDirection = 'column';
            container.style.minHeight = '0';
        }

        if (this.onOpenRow && this._openRowContainer !== container) {
            this._openRowContainer = container;
            const open = row => {
                const data = this._currentPageRows[Number(row.dataset.pageIndex)];
                if (data) this.onOpenRow(data, row);
            };
            container.addEventListener('click', event => {
                const row = event.target.closest('tr.st-open-row');
                if (!row || event.defaultPrevented ||
                    event.target.closest('a, button, dfx-button, input, label, select, textarea, summary, [onclick], .dropdown-wrap, [data-no-expand]')) return;
                open(row);
            });
            container.addEventListener('keydown', event => {
                if (event.repeat || !event.target.matches('tr.st-open-row') ||
                    !['Enter', ' '].includes(event.key)) return;
                event.preventDefault();
                open(event.target);
            });
        }

        // 行展开点击
        // 只绑一次 listener — listener 内调 toggleExpand 会自动用最新 _data 和 _expandedRows 状态
        // 每次 render 重新绑会累积 listener 导致一次 click 触发多次 toggleExpand，状态翻转偶数次回到原状（看似无法折叠）
        if (this.expandableColumn && !this._expandClickBound) {
            this._expandClickBound = true;
            container.addEventListener('click', (e) => {
                // 点 checkbox / button / a / select / textarea 等有自己交互行为的元素时不触发展开
                // 否则点父行勾选框会同时触发 toggleExpand 和 onchange，看起来"勾选框点了没用，只会展开/收起"
                if (e.target.closest('button, a, input, label, select, textarea, [data-no-expand]')) return;
                const tr = e.target.closest('tr[data-row-key]');
                if (!tr || !tr.dataset.rowKey) return;
                this.toggleExpand(tr.dataset.rowKey);
            });
        }

        // 关闭列设置弹窗的全局点击
        setTimeout(() => {
            const picker = document.getElementById(`${this._uid}-col-picker`);
            if (picker) {
                const closePicker = (e) => {
                    if (!picker.contains(e.target) && !e.target.closest(`[onclick*="toggleColumnPicker"]`)) {
                        picker.style.display = 'none';
                    }
                };
                document.addEventListener('click', closePicker);
            }
        }, 100);

        // 同步复选框列的th宽度与第一个td一致
        if (this.showCheckboxColumn) {
            const table = container.querySelector('table');
            if (table) {
                const th = table.querySelector('.st-checkbox-th');
                const firstTd = table.querySelector('.st-checkbox-td');
                if (th && firstTd) {
                    // 只要当前页有任意一行可勾选就显示全选框。只看第一行会在
                    // "首行不可选、后面的行可选"时把全选框藏掉。
                    const hasContent = table.querySelector('.st-checkbox-td input[type="checkbox"]');
                    if (hasContent) {
                        th.style.width = '28px';
                        th.style.minWidth = '28px';
                        th.style.padding = '4px 0 4px 6px';
                        th.style.border = '1px solid var(--bd)';
                        th.style.borderRight = 'none';
                        th.style.overflow = 'visible';
                        // 动态插入表头全选复选框
                        if (this.onCheckboxHeaderClick && !th.querySelector('.st-checkbox-header')) {
                            const cb = document.createElement('input');
                            cb.type = 'checkbox';
                            cb.className = 'st-checkbox-header';
                            cb.style.cssText = 'cursor:pointer;width:13px;height:13px;vertical-align:middle';
                            cb.addEventListener('click', (e) => this._onCheckboxHeaderClick(e));
                            th.appendChild(cb);
                        }
                        // 每次重绘后按行勾选状态回填表头：表格整块 innerHTML 重建，
                        // 不回填的话点过一次「全选」后新复选框永远是未选，再点还是全选，
                        // 用户没法用表头批量取消。
                        this.syncCheckboxHeaderState();
                    } else {
                        // 无内容时清理
                        th.style.width = '0';
                        th.style.minWidth = '0';
                        th.style.padding = '0';
                        th.style.border = 'none';
                        th.style.overflow = 'hidden';
                        const cb = th.querySelector('.st-checkbox-header');
                        if (cb) cb.remove();
                    }
                }
            }
        }
    }

    /** 表头全选框跟随当前页行勾选状态：全选 / 半选 / 未选 */
    syncCheckboxHeaderState() {
        const container = document.getElementById(this.containerId);
        if (!container) return;
        const cb = container.querySelector('.st-checkbox-header');
        if (!cb) return;
        const boxes = Array.from(container.querySelectorAll('.st-checkbox-td input[type="checkbox"]'));
        const checked = boxes.filter(b => b.checked).length;
        cb.checked = boxes.length > 0 && checked === boxes.length;
        cb.indeterminate = checked > 0 && checked < boxes.length;
    }

    _onCheckboxHeaderClick(event) {
        if (this.onCheckboxHeaderClick) {
            const headerCb = event.target;
            this.onCheckboxHeaderClick(headerCb.checked);
        }
    }

    _buildTh(col) {
        const sorted = this.sortColumn === col.key;
        const direction = sorted ? (this.sortDirection === 'asc' ? 'ascending' : 'descending') : 'none';
        const label = this._escHtml(col.label);
        // 排序标识：两个小三角，未排序时整体淡显，排序后只高亮当前方向
        const sortLabel = col.sortable
            ? `<button type="button" class="st-sort" aria-label="按${label}排序"
                   onclick="window['${this._uid}'].toggleSort('${col.key}')">
                   ${label}<span class="st-sort-ind" aria-hidden="true"><i class="caret-up"></i><i class="caret-down"></i></span></button>`
            : label;
        const colFilterType = col.filterType || 'select';
        const fv = this.columnFilters[col.key];
        const hasFilter = colFilterType === 'text'
            ? (fv && String(fv).length > 0)
            : colFilterType === 'daterange'
                ? !!(fv && typeof fv === 'object' && !Array.isArray(fv) && (fv.from || fv.to))
                : (fv && Array.isArray(fv) && fv.length > 0);
        const filterIcon = this.filterMode !== 'none' && col.filterable
            ? `<button type="button" class="st-filter" aria-label="筛选${label}" aria-pressed="${Boolean(hasFilter)}"
                 title="${hasFilter ? '筛选中' : '筛选'}" onclick="window['${this._uid}'].toggleHeaderFilter(event,'${col.key}')">
                 <svg width="13" height="13" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12L9 9v4l-2-1V9Z"/></svg></button>`
            : '';
        return `<th scope="col" data-col="${col.key}"${col.pinned ? ' class="st-pinned-col"' : ''} ${col.sortable ? `aria-sort="${direction}"` : ''}
            style="width:${col.width || 'auto'};${col.pinned ? 'position:sticky;right:0' : ''}">
            <span class="st-column-label">${sortLabel}${filterIcon}</span></th>`;

    }

    toggleHeaderFilter(event, key) {
        // 移除已有弹窗
        document.querySelectorAll(`.${this._uid}-filter-popup`).forEach(el => el.remove());
        const col = this.columns.find(c => c.key === key);
        if (!col || !col.filterable) return;

        const ev = event || window.event;
        const th = ev.target.closest ? ev.target.closest('th') : null;
        const rect = th ? th.getBoundingClientRect() : { bottom: ev.clientY + 10, left: ev.clientX };

        const options = this.getColumnOptions(key);
        // daterange 等类型的筛选值是对象，只有多选列才是数组
        const filterVal = Array.isArray(this.columnFilters[key]) ? this.columnFilters[key] : [];
        const allChecked = options.length > 0 && Array.isArray(filterVal)
            && options.every(v => filterVal.indexOf(String(v)) !== -1);

        const labels = col.filterLabels || {};

        let popupContent = '';
        const colFilterType = col.filterType || 'select';
        if (colFilterType === 'text') {
            const currentVal = this.columnFilters[key] || '';
            popupContent = `<div style="padding:4px">
                <input type="text" value="${this._escHtml(String(currentVal))}" placeholder="筛选 ${col.label}..."
                    oninput="window['${this._uid}'].onColumnTextInput('${key}',this)"
                    oncompositionstart="window['${this._uid}'].onColumnTextCompositionStart()"
                    oncompositionend="window['${this._uid}'].onColumnTextCompositionEnd('${key}',this)"
                    onkeydown="if(event.key==='Enter'){window['${this._uid}'].applyTextFilter('${key}',this.value);}"
                    style="padding:6px 8px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;width:100%;min-width:160px;box-sizing:border-box">
            </div>`;
        } else if (colFilterType === 'daterange') {
            const cur = (this.columnFilters[key] && typeof this.columnFilters[key] === 'object'
                && !Array.isArray(this.columnFilters[key])) ? this.columnFilters[key] : {};
            const dateInputStyle = 'padding:5px 8px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box;width:100%';
            popupContent = `<div style="display:flex;flex-direction:column;gap:8px;min-width:190px">
                <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--t2)">开始日期
                    <input type="date" value="${this._escHtml(cur.from || '')}"
                        onchange="window['${this._uid}'].applyDateRangeFilter('${key}','from',this.value)"
                        style="${dateInputStyle}">
                </label>
                <label style="display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--t2)">结束日期
                    <input type="date" value="${this._escHtml(cur.to || '')}"
                        onchange="window['${this._uid}'].applyDateRangeFilter('${key}','to',this.value)"
                        style="${dateInputStyle}">
                </label>
                <button onclick="window['${this._uid}'].clearDateRangeFilter('${key}')"
                    style="padding:5px 8px;background:transparent;border:1px solid var(--bd);border-radius:6px;color:var(--t2);font-size:12px;cursor:pointer">清除</button>
            </div>`;
        } else if (options.length > 0) {
            const optionsListHtml = `<div style="max-height:240px;overflow-y:auto">
                <label style="display:flex;align-items:center;gap:8px;padding:5px 0;cursor:pointer;font-size:13px;color:var(--c);border-bottom:1px solid var(--bd);font-weight:600">
                    <input type="checkbox" ${allChecked ? 'checked' : ''}
                        onchange="window['${this._uid}'].toggleColumnSelectAll('${key}',this.checked)"
                        style="cursor:pointer;width:14px;height:14px">
                    <span>全部</span>
                </label>
                ${options.map(v => {
                    const label = labels[v] || v;
                    const checked = filterVal.indexOf(String(v)) !== -1 ? 'checked' : '';
                    const checkedStyle = checked ? 'background:rgba(0,140,255,0.12);color:var(--c);font-weight:600' : 'color:var(--t)';
                    return `<label data-opt-label="${this._escHtml(String(label))}" style="display:flex;align-items:center;gap:8px;padding:6px 8px;cursor:pointer;font-size:13px;${checkedStyle};border-radius:4px;margin:2px 0">
                        <input type="checkbox" ${checked}
                            onchange="window['${this._uid}'].toggleColumnCheck('${key}','${String(v).replace(/'/g, "\\'")}',this.checked)"
                            style="cursor:pointer;width:14px;height:14px">
                        <span>${label}</span>
                    </label>`;
                }).join('')}
            </div>`;
            // 可输入筛选：选项多时用输入框代替一个个翻（生产方式，语义一致）
            popupContent = colFilterType === 'searchselect'
                ? `<input type="text" placeholder="输入关键字筛选 ${this._escHtml(col.label)}..."
                        oninput="window['${this._uid}'].filterSelectOptions(this)"
                        style="padding:6px 8px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;width:100%;box-sizing:border-box">
                    ${optionsListHtml}`
                : optionsListHtml;
        } else {
            popupContent = '<div style="padding:12px;color:var(--t2);font-size:12px">无筛选选项</div>';
        }

        const popup = document.createElement('div');
        popup.className = `st-filter-popover ${this._uid}-filter-popup`;
        popup.setAttribute('popover', 'auto');
        popup.style.cssText = `position:fixed;top:${rect.bottom + 4}px;left:${rect.left}px;
            background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;
            padding:10px;z-index:10000;min-width:150px;
            box-shadow:0 4px 12px var(--overlay);display:flex;flex-direction:column;gap:6px`;
        popup.innerHTML = popupContent;
        (th?.closest('dialog[open]') || document.body).appendChild(popup);

        popup.showPopover();
        this.positionPopup(popup, rect);
        popup.addEventListener('toggle', (e) => { if (e.newState === 'closed') popup.remove(); });
        popup.querySelector('input')?.focus({preventScroll:true});
    }

    /**
     * searchselect 的输入过滤：只显示 label 命中的选项。
     * 选项标签写在 data-opt-label 上，避免把颜色/结构的 innerHTML 拿去匹配。
     */
    filterSelectOptions(input) {
        const popup = input && input.closest(`.${this._uid}-filter-popup`)
            || input && input.closest('.st-filter-popover');
        if (!popup) return;
        const keyword = String(input.value || '').trim().toLowerCase();
        popup.querySelectorAll('[data-opt-label]').forEach(el => {
            const label = String(el.getAttribute('data-opt-label') || '').toLowerCase();
            el.style.display = !keyword || label.indexOf(keyword) !== -1 ? '' : 'none';
        });
    }

    _reRenderFilterPopup(key) {
        // 已通过 _updateFilterPopupHighlight 就地更新样式，无需重建弹窗
    }

    _renderPagination(total) {
        return `<dfx-pagination data-total="${total}" data-page="${this.currentPage}"
            data-size="${this.pageSize}" data-sizes="${this.pageSizeOptions.join(',')}"></dfx-pagination>`;
    }

    setPageSize(size) {
        if (!size || size <= 0) return;
        this.pageSize = size;
        this.currentPage = 1;
        if (this.serverSide) { this._triggerServerLoad(); } else { this.render(); }
        this._persistState();
    }

    goPage(page) {
        let totalPages;
        if (this.serverSide) {
            totalPages = Math.max(1, Math.ceil(this._serverTotal / this.pageSize));
        } else {
            const total = this.getFilteredData().length;
            totalPages = Math.max(1, Math.ceil(total / this.pageSize));
        }
        if (page < 1 || page > totalPages) return;
        this.currentPage = page;
        this._persistState();
        // 返回 Promise：调用方（如「定位」）需要等这一页数据渲染完再高亮
        if (this.serverSide) return this._triggerServerLoad();
        this.render();
    }

    _escHtml(str) {
        if (!str) return '';
        return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }
}

// 注册到全局以便页面使用
if (typeof window !== 'undefined') {
    window.SmartTable = SmartTable;
}
// 供 Node 单元测试导入（浏览器里走上面的 window 全局）
if (typeof module !== 'undefined' && module.exports) {
    module.exports = { SmartTable };
}
