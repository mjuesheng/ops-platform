/**
 * MultiSelectFilter 通用多选下拉筛选组件
 * 支持：按钮点击弹出多选列表、全选/反选、选中数量提示、点击外部关闭
 *
 * 用法：
 *   const filter = new MultiSelectFilter({
 *       placeholder: '产品',
 *       options: ['HCI', 'SCP', 'SKE'],
 *       selected: ['HCI'],
 *       onChange: (selected) => { console.log(selected); }
 *   });
 *   // 渲染到指定位置
 *   filter.renderTo(document.getElementById('my-container'));
 *   // 或获取 HTML 字符串
 *   const html = filter.toHtml();
 *
 *   // 更新可选项
 *   filter.updateOptions(['HCI', 'SCP', 'SKE', 'CRH']);
 *
 *   // 获取当前选中值
 *   filter.getSelected();
 */

let _msfCounter = 0;

class MultiSelectFilter {
    constructor(options) {
        this._uid = `msf-${++_msfCounter}`;
        this.placeholder = options.placeholder || '筛选';
        this.options = options.options || [];
        this.selected = options.selected ? [...options.selected] : [];
        this.onChange = options.onChange || (() => {});
        this._popupOpen = false;
        this._lastAnchor = null; // 上次打开弹窗的锚定元素
    }

    /** 渲染到指定 DOM 元素 */
    renderTo(container) {
        if (typeof container === 'string') {
            container = document.getElementById(container);
        }
        if (container) {
            container.innerHTML = this.toHtml();
        }
    }

    /** 获取组件 HTML 字符串 */
    toHtml() {
        const count = this.selected.length;
        const total = this.options.length;
        const allSelected = total > 0 && count === total;
        const label = count > 0 && !allSelected ? `${this.placeholder} (${count})` : this.placeholder;
        const activeStyle = count > 0 && !allSelected ? 'border-color:var(--c);color:var(--c)' : '';

        return `<button id="${this._uid}-btn" onclick="window['${this._uid}'].togglePopup(event)"
            style="padding:5px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px;cursor:pointer;${activeStyle}">
            ${label} <span style="font-size:10px;opacity:0.6">&#9662;</span>
        </button>`;
    }

    /** 切换弹窗显示 */
    togglePopup(event) {
        if (this._popupOpen) {
            this._closePopup();
        } else {
            this._openPopup(event);
        }
    }

    /** 打开弹窗 */
    _openPopup(event) {
        this._closePopup();

        const ev = event || window.event;
        // 优先从 target 向上查找定位元素（button 或 span），兜底用 clientX/Y
        const anchor = ev.target.closest ? ev.target.closest('button, span[id]') : null;
        const rect = anchor ? anchor.getBoundingClientRect() : { bottom: ev.clientY + 10, left: ev.clientX };

        const filterVal = this.selected;
        const allChecked = this.options.length > 0 && this.options.every(v => filterVal.indexOf(String(v)) !== -1);

        let popupContent = '';
        if (this.options.length > 0) {
            popupContent = `<div style="max-height:240px;overflow-y:auto">
                <label style="display:flex;align-items:center;gap:8px;padding:5px 0;cursor:pointer;font-size:13px;color:var(--c);border-bottom:1px solid var(--bd);font-weight:600">
                    <input type="checkbox" ${allChecked ? 'checked' : ''}
                        onchange="window['${this._uid}'].toggleSelectAll(this.checked)"
                        style="cursor:pointer;width:14px;height:14px">
                    <span>全部</span>
                </label>
                ${this.options.map(v => {
                    const checked = filterVal.indexOf(String(v)) !== -1 ? 'checked' : '';
                    return `<label style="display:flex;align-items:center;gap:8px;padding:5px 0;cursor:pointer;font-size:13px;color:var(--t);border-bottom:1px solid var(--bd)">
                        <input type="checkbox" ${checked}
                            onchange="window['${this._uid}'].toggleCheck('${String(v).replace(/'/g, "\\'")}',this.checked)"
                            style="cursor:pointer;width:14px;height:14px">
                        <span>${v}</span>
                    </label>`;
                }).join('')}
            </div>`;
        } else {
            popupContent = '<div style="padding:12px;color:var(--t2);font-size:12px">无筛选选项</div>';
        }

        const popup = document.createElement('div');
        popup.className = `${this._uid}-popup`;
        popup.style.cssText = `position:fixed;top:${rect.bottom + 4}px;left:${rect.left}px;
            background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;
            padding:10px;z-index:10000;min-width:150px;
            box-shadow:0 4px 12px var(--overlay);display:flex;flex-direction:column;gap:6px`;
        popup.innerHTML = popupContent;
        document.body.appendChild(popup);
        this._popupOpen = true;
        this._lastAnchor = anchor;

        const self = this;
        const closeAnchor = anchor;
        setTimeout(() => {
            document.addEventListener('click', self._closeHandler = function closePopup(e) {
                if (!popup.contains(e.target) && e.target !== closeAnchor && !closeAnchor?.contains(e.target)) {
                    self._closePopup();
                }
            });
        }, 10);
    }

    /** 关闭弹窗 */
    _closePopup() {
        document.querySelectorAll(`.${this._uid}-popup`).forEach(el => el.remove());
        if (this._closeHandler) {
            document.removeEventListener('click', this._closeHandler);
            this._closeHandler = null;
        }
        this._popupOpen = false;
    }

    /** 全选/取消全选 */
    toggleSelectAll(checked) {
        this.selected = checked ? this.options.map(String) : [];
        this._reRenderPopup();
        this.onChange([...this.selected]);
        this._refreshButton();
    }

    /** 切换单个选项 */
    toggleCheck(value, checked) {
        if (checked) {
            if (this.selected.indexOf(String(value)) === -1) this.selected.push(String(value));
        } else {
            this.selected = this.selected.filter(v => v !== String(value));
        }
        this._reRenderPopup();
        this.onChange([...this.selected]);
        this._refreshButton();
    }

    /** 重新渲染弹窗（选中状态变化后） */
    _reRenderPopup() {
        document.querySelectorAll(`.${this._uid}-popup`).forEach(el => el.remove());
        if (this._closeHandler) {
            document.removeEventListener('click', this._closeHandler);
            this._closeHandler = null;
        }
        this._popupOpen = false;
        // 用保存的锚定元素重新打开弹窗
        const anchor = this._lastAnchor || document.getElementById(`${this._uid}-btn`);
        if (anchor) {
            const fakeEvent = { target: anchor };
            this._openPopup(fakeEvent);
        }
    }

    /** 刷新按钮样式 */
    _refreshButton() {
        const btn = document.getElementById(`${this._uid}-btn`);
        if (!btn) return;
        const count = this.selected.length;
        const total = this.options.length;
        const allSelected = total > 0 && count === total;
        const label = count > 0 && !allSelected ? `${this.placeholder} (${count})` : this.placeholder;
        const activeStyle = count > 0 && !allSelected ? 'border-color:var(--c);color:var(--c)' : '';
        btn.style.cssText = `padding:5px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:12px;cursor:pointer;${activeStyle}`;
        btn.innerHTML = `${label} <span style="font-size:10px;opacity:0.6">&#9662;</span>`;
    }

    /** 更新可选项列表（选中值不在新选项中时自动移除） */
    updateOptions(newOptions) {
        this.options = newOptions || [];
        this.selected = this.selected.filter(v => this.options.some(o => String(o) === v));
    }

    /** 获取当前选中值 */
    getSelected() {
        return [...this.selected];
    }

    /** 清空选中值 */
    clear() {
        this.selected = [];
        this._refreshButton();
        if (this._popupOpen) this._reRenderPopup();
    }
}

// 注册到全局以便 onclick 调用
window.MultiSelectFilter = MultiSelectFilter;
