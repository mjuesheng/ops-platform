/**
 * DataView 通用视图切换组件
 * 管理列表（SmartTable）和分组（GroupView）两种视图模式的切换与数据共享
 *
 * 用法：
 *   const dv = new DataView({
 *       containerId: 'my-container',
 *       data: myData,
 *       listView: { columns: [...], renderCell: ..., ... },
 *       groupView: { dimensions: [...], defaultDimensions: [...], rowRender: ..., ... },
 *       defaultMode: 'list',
 *       storageKey: 'my_view_mode',
 *       onSwitch: (mode) => {}
 *   });
 *   dv.render();
 *   dv.switchMode('group');
 *   dv.setData(newData);
 *   dv.setFilteredData(filteredData);
 */

class DataView {
    constructor(options) {
        this.containerId = options.containerId;
        this._data = options.data || [];
        this._filteredData = options.data || [];
        this.mode = options.defaultMode || 'list';
        this.listViewOpts = options.listView || {};
        this.groupViewOpts = options.groupView || {};
        this.onSwitch = options.onSwitch || null;
        this.storageKey = options.storageKey || null;

        // 从 localStorage 恢复模式
        if (this.storageKey) {
            try {
                const saved = localStorage.getItem(this.storageKey);
                if (saved === 'list' || saved === 'group') this.mode = saved;
            } catch {}
        }

        this._listView = null;
        this._groupView = null;
        this._renderContainer();
    }

    _renderContainer() {
        const container = document.getElementById(this.containerId);
        if (!container) {
            console.error(`[DataView] container not found: ${this.containerId}`);
            return;
        }
        container.innerHTML = `
            <div class="data-view-list"></div>
            <div class="data-view-group" style="display:none"></div>
        `;

        const listContainer = container.querySelector('.data-view-list');
        const groupContainer = container.querySelector('.data-view-group');

        // 初始化 SmartTable
        if (Object.keys(this.listViewOpts).length > 0) {
            const listId = `${this.containerId}-list`;
            listContainer.id = listId;

            this._listView = new SmartTable({
                ...this.listViewOpts,
                containerId: listId,
                data: this._filteredData
            });
        }

        // 初始化 GroupView
        if (Object.keys(this.groupViewOpts).length > 0) {
            const groupId = `${this.containerId}-group`;
            groupContainer.id = groupId;

            this._groupView = new GroupView({
                ...this.groupViewOpts,
                containerId: groupId,
                data: this._filteredData
            });
        }

        this._applyMode();
    }

    _applyMode() {
        const container = document.getElementById(this.containerId);
        if (!container) return;

        const listEl = container.querySelector('.data-view-list');
        const groupEl = container.querySelector('.data-view-group');

        if (this.mode === 'list') {
            if (listEl) listEl.style.display = '';
            if (groupEl) groupEl.style.display = 'none';
            if (this._listView) this._listView.render();
        } else {
            if (listEl) listEl.style.display = 'none';
            if (groupEl) groupEl.style.display = '';
            if (this._groupView) this._groupView.render();
        }

        if (this.storageKey) {
            try { localStorage.setItem(this.storageKey, this.mode); } catch {}
        }
        if (this.onSwitch) this.onSwitch(this.mode);
    }

    setData(data) {
        this._data = data;
        this.setFilteredData(data);
    }

    setFilteredData(filtered) {
        this._filteredData = filtered;
        if (this._listView) this._listView.setData(filtered);
        if (this._groupView) this._groupView.setData(filtered);
    }

    switchMode(mode) {
        if (mode !== 'list' && mode !== 'group') return;
        this.mode = mode;
        this._applyMode();
    }

    getMode() { return this.mode; }

    getListView() { return this._listView; }
    getGroupView() { return this._groupView; }

    render() { this._applyMode(); }

    destroy() {
        if (this._listView && this._listView.destroy) this._listView.destroy();
        if (this._groupView && this._groupView.destroy) this._groupView.destroy();
        const container = document.getElementById(this.containerId);
        if (container) container.innerHTML = '';
    }
}
