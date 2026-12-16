/**
 * GroupView 通用多维度分组渲染组件
 *
 * 用法：
 *   const gv = new GroupView({
 *       containerId: 'my-group-container',
 *       data: myDataArray,
 *       dimensions: [
 *           { key: 'product',  label: '产品',  getValue: item => ({ key: item.product, display: item.product }) },
 *           { key: 'version',  label: '版本',  getValue: item => ({ key: item.version, display: item.version }) },
 *       ],
 *       defaultDimensions: ['product', 'version'],
 *       rowRender: (item) => '<div class="dg-row">...</div>',
 *       groupHeaderRender: (groupInfo) => '<span>...</span>',       // 可选
 *       groupStatusRender: (items) => '<span>...</span>',           // 可选
 *       dimensionsChange: (selectedDims) => {},                     // 可选
 *       storageKey: 'my_group_dimensions',                           // 可选
 *   });
 *   gv.render();
 *   gv.setData(newData);
 */

class GroupView {
    constructor(options) {
        this.containerId = options.containerId;
        this._data = options.data || [];
        this.dimensions = options.dimensions || [];
        this.selectedDimensions = options.defaultDimensions
            ? options.defaultDimensions.slice()
            : this.dimensions.map(d => d.key);
        this.rowRender = options.rowRender;
        this.groupHeaderRender = options.groupHeaderRender || null;
        this.groupStatusRender = options.groupStatusRender || null;
        this.dimensionsChange = options.dimensionsChange || null;
        this.storageKey = options.storageKey || null;

        this.dimFilters = {};
        this.dimFilterInstances = {};
        this.groupCollapsed = {};

        this._uid = this.containerId.replace(/[^a-zA-Z0-9]/g, '_');
        window[this._uid] = this;

        // 从 localStorage 恢复维度选择
        if (this.storageKey) {
            try {
                const saved = localStorage.getItem(this.storageKey);
                if (saved) {
                    const parsed = JSON.parse(saved);
                    if (Array.isArray(parsed)) {
                        this.selectedDimensions = parsed.filter(k =>
                            this.dimensions.some(d => d.key === k)
                        );
                    }
                }
            } catch {}
        }
    }

    render() {
        const container = document.getElementById(this.containerId);
        if (!container) return;

        // 清理旧的 MultiSelectFilter 实例
        this._destroyFilterInstances();

        const dimBarHtml = this._renderDimBar();

        if (this.selectedDimensions.length === 0) {
            container.innerHTML = `${dimBarHtml}<div class="empty" style="padding:40px;text-align:center;color:var(--t2)">请至少选择一个分组依据</div>`;
            return;
        }

        if (this._data.length === 0) {
            container.innerHTML = `${dimBarHtml}<div class="empty" style="padding:40px;text-align:center;color:var(--t2)">暂无数据</div>`;
            return;
        }

        // 多维度分组聚合
        const groupMap = new Map();
        this._data.forEach(item => {
            const parts = this.selectedDimensions.map(dimKey => {
                const dim = this.dimensions.find(d => d.key === dimKey);
                return dim ? dim.getValue(item) : { key: '-', display: '-' };
            });
            const key = parts.map(p => p.key).join('||');
            const displayParts = parts.map(p => p.display);
            if (!groupMap.has(key)) {
                groupMap.set(key, { key, displayParts, dimensions: this.selectedDimensions.slice(), items: [] });
            }
            groupMap.get(key).items.push(item);
        });

        // 排序
        const groups = Array.from(groupMap.values()).sort((a, b) => {
            for (let i = 0; i < this.selectedDimensions.length; i++) {
                const dimKey = this.selectedDimensions[i];
                const va = a.displayParts[i];
                const vb = b.displayParts[i];
                let cmp = 0;
                if (dimKey === 'version') {
                    const vva = va === '未知版本' ? '' : va;
                    const vvb = vb === '未知版本' ? '' : vb;
                    cmp = vvb.localeCompare(vva, undefined, { numeric: true });
                } else if (dimKey === 'status') {
                    const order = { '使用中': 0, '升级中': 1, '空闲': 2, '异常': 3, '离线': 4, '未知': 5 };
                    cmp = (order[va] ?? 9) - (order[vb] ?? 9);
                } else {
                    cmp = va.localeCompare(vb, undefined, { numeric: true });
                }
                if (cmp !== 0) return cmp;
            }
            return 0;
        });

        // 应用维度筛选
        const filteredGroups = groups.filter(g => {
            for (let i = 0; i < this.selectedDimensions.length; i++) {
                const dimKey = this.selectedDimensions[i];
                const dimFilter = this.dimFilters[dimKey];
                if (dimFilter && dimFilter.length > 0) {
                    const val = g.displayParts[i];
                    if (!dimFilter.includes(val)) return false;
                }
            }
            return true;
        });

        if (filteredGroups.length === 0) {
            container.innerHTML = `${dimBarHtml}<div class="empty" style="padding:40px;text-align:center;color:var(--t2)">无匹配分组（尝试调整筛选条件）</div>`;
            this._initDimFilters();
            return;
        }

        const groupsHtml = filteredGroups.map((g, idx) => {
            const groupId = `${this._uid}-group-${idx}`;
            const collapsed = this.groupCollapsed[groupId] || false;

            // 分组头部
            let headerContent;
            if (this.groupHeaderRender) {
                headerContent = this.groupHeaderRender({
                    displayParts: g.displayParts,
                    dimensions: g.dimensions,
                    items: g.items
                });
            } else {
                headerContent = g.dimensions.map((dimKey, di) => {
                    const dim = this.dimensions.find(d => d.key === dimKey);
                    const label = dim ? dim.label : dimKey;
                    const val = g.displayParts[di];
                    return `<span>${label}: ${val}</span>`;
                }).join('<span style="color:var(--t3);margin:0 2px">·</span>');
            }

            // 分组状态统计
            let statusHtml = '';
            if (this.groupStatusRender) {
                statusHtml = this.groupStatusRender(g.items);
            } else {
                statusHtml = `<span class="dg-count">${g.items.length}项</span>`;
            }

            return `<div class="dg-group">
                <div class="dg-header" role="button" tabindex="0" aria-controls="${groupId}" aria-expanded="${!collapsed}"
                     onkeydown="if(event.target===this && (event.key==='Enter'||event.key===' ')){event.preventDefault();this.click()}" onclick="${this._uid}.toggleGroup('${groupId}')">
                    <span class="dg-toggle ${collapsed ? 'collapsed' : ''}">&#9660;</span>
                    ${headerContent}
                    ${statusHtml}
                </div>
                <div class="dg-body ${collapsed ? 'collapsed' : ''}" id="${groupId}">
                    ${g.items.map(item => this.rowRender(item)).join('')}
                </div>
            </div>`;
        }).join('');

        container.innerHTML = dimBarHtml + groupsHtml;

        // 渲染后初始化 MultiSelectFilter
        this._initDimFilters();
    }

    _renderDimBar() {
        return `<div class="dg-dim-bar">
            <span style="color:var(--t2);font-size:12px">分组依据：</span>
            ${this.dimensions.map(d => {
                const active = this.selectedDimensions.includes(d.key);
                const cls = active ? 'dg-dim-btn active' : 'dg-dim-btn';
                const arrow = active ? ' <span class="dg-dim-arrow" onclick="event.stopPropagation();' + this._uid + '._toggleDimFilter(\'' + d.key + '\', event)">&#9662;</span>' : '';
                return `<span id="${this._uid}-dim-btn-${d.key}" style="display:inline-block;position:relative">
                    <button class="${cls}" onclick="${this._uid}.toggleDimension('${d.key}',${!active})">${d.label}${arrow}</button>
                </span>`;
            }).join(' ')}
        </div>`;
    }

    toggleDimension(key, checked) {
        if (checked) {
            if (!this.selectedDimensions.includes(key)) this.selectedDimensions.push(key);
        } else {
            this.selectedDimensions = this.selectedDimensions.filter(k => k !== key);
            delete this.dimFilters[key];
            if (this.dimFilterInstances[key]) {
                delete this.dimFilterInstances[key];
            }
        }
        this._persistDimensions();
        if (this.dimensionsChange) this.dimensionsChange(this.selectedDimensions.slice());
        this.render();
    }

    toggleGroup(groupId) {
        this.groupCollapsed[groupId] = !this.groupCollapsed[groupId];
        const body = document.getElementById(groupId);
        const header = body?.previousElementSibling;
        const toggle = header?.querySelector('.dg-toggle');
        if (body) body.classList.toggle('collapsed', this.groupCollapsed[groupId]);
        header?.setAttribute('aria-expanded', String(!this.groupCollapsed[groupId]));
        if (toggle) toggle.classList.toggle('collapsed', this.groupCollapsed[groupId]);
    }

    _toggleDimFilter(dimKey, event) {
        const instance = this.dimFilterInstances[dimKey];
        if (instance) {
            instance.togglePopup(event);
        }
    }

    _getDimOptions(dimKey) {
        const dim = this.dimensions.find(d => d.key === dimKey);
        if (!dim) return [];
        const values = new Set();
        this._data.forEach(item => {
            const result = dim.getValue(item);
            values.add(result.display);
        });
        return [...values].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }

    _initDimFilters() {
        const activeDims = this.selectedDimensions;

        // 清理不再勾选的维度实例
        for (const key of Object.keys(this.dimFilterInstances)) {
            if (!activeDims.includes(key)) {
                delete this.dimFilterInstances[key];
                delete this.dimFilters[key];
            }
        }

        // 为每个勾选的维度创建/更新实例
        activeDims.forEach(dimKey => {
            const wrapper = document.getElementById(`${this._uid}-dim-btn-${dimKey}`);
            if (!wrapper) return;

            const btn = wrapper.querySelector('button');
            if (!btn) return;

            const arrow = btn.querySelector('.dg-dim-arrow');
            if (arrow) {
                arrow.style.cursor = 'pointer';
                // onclick already set in _renderDimBar
            }

            const options = this._getDimOptions(dimKey);
            const existing = this.dimFilterInstances[dimKey];

            if (existing) {
                existing.updateOptions(options);
                window[existing._uid] = existing;
            } else {
                const dim = this.dimensions.find(d => d.key === dimKey);
                const savedSelected = this.dimFilters[dimKey] || [];
                const instance = new MultiSelectFilter({
                    placeholder: dim ? dim.label : dimKey,
                    options,
                    selected: savedSelected,
                    onChange: (selected) => {
                        this.dimFilters[dimKey] = selected;
                        this.render();
                    }
                });
                this.dimFilterInstances[dimKey] = instance;
                window[instance._uid] = instance;
            }
        });
    }

    _destroyFilterInstances() {
        for (const key of Object.keys(this.dimFilterInstances)) {
            const inst = this.dimFilterInstances[key];
            if (inst && inst.destroy) inst.destroy();
            delete window[inst?._uid];
        }
        this.dimFilterInstances = {};
    }

    _persistDimensions() {
        if (this.storageKey) {
            try {
                localStorage.setItem(this.storageKey, JSON.stringify(this.selectedDimensions));
            } catch {}
        }
    }

    setData(data) {
        this._data = data || [];
        this.render();
    }

    setDimensions(dims) {
        this.selectedDimensions = dims.filter(k => this.dimensions.some(d => d.key === k));
        this._persistDimensions();
        if (this.dimensionsChange) this.dimensionsChange(this.selectedDimensions.slice());
        this.render();
    }

    getDimensions() {
        return this.selectedDimensions.slice();
    }

    destroy() {
        this._destroyFilterInstances();
        delete window[this._uid];
        const container = document.getElementById(this.containerId);
        if (container) container.innerHTML = '';
    }
}
