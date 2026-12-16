/**
 * 公共工具函数
 */

// Toast提示
// 右下角通知(标题+详情, 深色科技风, 符合页面风格)
function tpNotify(title, detail, type = 'error') {
    const toast = document.createElement('div');
    toast.style.cssText = `
        position:fixed;bottom:24px;right:24px;
        background:var(--surface-solid);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px);
        border:1px solid var(--bd, rgba(0,212,255,0.12));border-left:4px solid #ef4444;
        border-radius:10px;padding:14px 18px;max-width:420px;min-width:280px;
        z-index:10001;font-family:var(--console-font, system-ui, sans-serif);
        box-shadow:0 8px 32px var(--overlay);
        animation:slideIn 0.3s ease;color:var(--t);
    `;
    if (type === 'success') toast.style.borderLeftColor = '#10b981';
    else if (type === 'warning') toast.style.borderLeftColor = '#f59e0b';
    else if (type === 'info') toast.style.borderLeftColor = '#00d4ff';
    // 标题
    const t = document.createElement('div');
    t.textContent = title;
    t.style.cssText = 'font-size:13px;font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:8px;';
    const icon = type === 'success' ? '✓' : type === 'warning' ? '⚠' : type === 'info' ? 'ℹ' : '✕';
    t.textContent = icon + ' ' + title;
    if (type === 'error') t.style.color = '#f87171';
    else if (type === 'success') t.style.color = '#34d399';
    else if (type === 'warning') t.style.color = '#fbbf24';
    else t.style.color = '#00d4ff';
    toast.appendChild(t);
    // 详情
    if (detail) {
        const d = document.createElement('div');
        d.textContent = detail;
        d.style.cssText = 'font-size:12px;color:var(--t2);line-height:1.6;white-space:pre-wrap;word-break:break-word;max-height:200px;overflow-y:auto;';
        toast.appendChild(d);
    }
    document.body.appendChild(toast);
    const ms = detail ? 6000 : 3000;
    setTimeout(() => {
        toast.style.animation = 'slideOut 0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, ms);
    // 点击关闭
    toast.style.cursor = 'pointer';
    toast.onclick = () => { toast.remove(); };
}

function showToast(message, type = 'info', options = null) {
    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.style.cssText = `
        position:fixed;top:20px;right:20px;padding:14px 24px;
        border-radius:10px;font-size:14px;z-index:10000;
        animation:slideIn 0.3s ease;max-width:560px;
        font-family:var(--console-font, system-ui, sans-serif);
        display:flex;align-items:flex-start;gap:12px;
    `;
    if (type === 'success' || type === 'warn') {
        toast.style.cssText += 'background:rgba(16,185,129,0.95);color:#fff;border:1px solid #10b981;';
    } else if (type === 'error') {
        toast.style.cssText += 'background:rgba(239,68,68,0.95);color:#fff;border:1px solid #ef4444;';
    } else {
        toast.style.cssText += 'background:rgba(0,212,255,0.95);color:var(--on-primary);border:1px solid #00d4ff;';
    }

    // 文本容器（支持多行 + 换行）
    const text = document.createElement('div');
    text.textContent = message;
    text.style.cssText = 'white-space:pre-wrap;word-break:break-word;line-height:1.5;flex:1;min-width:0;';
    toast.appendChild(text);

    // 关闭按钮（始终显示，允许用户主动关闭）
    const closeBtn = document.createElement('span');
    closeBtn.textContent = '×';
    closeBtn.style.cssText = `
        cursor:pointer;font-size:20px;font-weight:600;line-height:1;
        opacity:0.8;padding:0 4px;flex-shrink:0;
    `;
    closeBtn.onmouseover = () => closeBtn.style.opacity = '1';
    closeBtn.onmouseout = () => closeBtn.style.opacity = '0.8';
    closeBtn.onclick = (e) => {
        e.stopPropagation();
        if (toast._timer) clearTimeout(toast._timer);
        toast.remove();
    };
    toast.appendChild(closeBtn);
    toast.style.cursor = 'pointer';
    toast.onclick = () => {
        if (toast._timer) clearTimeout(toast._timer);
        toast.remove();
    };

    // 操作按钮（撤销等）
    let hasActionBtn = false;
    if (options && options.action && options.action.label) {
        const btn = document.createElement('button');
        btn.textContent = options.action.label;
        btn.style.cssText = `
            background:rgba(255,255,255,0.18);color:#fff;border:1px solid rgba(255,255,255,0.35);
            border-radius:6px;padding:4px 12px;font-size:12px;cursor:pointer;font-weight:600;
            font-family:var(--console-font, system-ui, sans-serif);flex-shrink:0;
        `;
        btn.onclick = (e) => {
            e.stopPropagation();
            try { options.action.callback && options.action.callback(); } catch (err) { /* ignore */ }
            if (toast._timer) clearTimeout(toast._timer);
            toast.remove();
        };
        // 插到关闭按钮前
        toast.insertBefore(btn, closeBtn);
        hasActionBtn = true;
    }

    document.body.appendChild(toast);
    // duration: error/warn 默认 10s 让用户看清失败原因；success/info 默认 3s；可由 options.duration 覆盖
    let ttl = 3000;
    if (type === 'error' || type === 'warn') ttl = 10000;
    if (options && typeof options.duration === 'number') ttl = options.duration;
    toast._timer = setTimeout(() => {
        if (toast.parentNode) {
            toast.style.animation = 'slideOut 0.3s ease';
            setTimeout(() => toast.remove(), 300);
        }
    }, ttl);
}

// Cookie操作
function setCookie(name, value, days = 365) {
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    document.cookie = name + '=' + encodeURIComponent(value) + '; expires=' + expires + '; path=' + (window.__OPS_BASE__ || '/') + '; SameSite=Strict';
}

function getCookie(name) {
    const value = document.cookie.split('; ').find(row => row.startsWith(name + '='));
    return value ? decodeURIComponent(value.split('=')[1]) : null;
}

// 格式化日期
function formatDate(date) {
    if (!date) return '-';
    const d = new Date(date);
    return d.toLocaleDateString('zh-CN') + ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

// 统一时间展示：兼容 UTC ISO 字符串（带 Z）与数据库本地时间字符串
// 直接对 ISO 字符串做 slice/replace 会漏掉时区换算，UTC 值会显示成早 8 小时
function formatDateTime(value, fallback = '-') {
    if (value === null || value === undefined || value === '') return fallback;
    const source = typeof value === 'string' ? value.replace(' ', 'T') : value;
    const d = source instanceof Date ? source : new Date(source);
    if (isNaN(d.getTime())) return String(value);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
        + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}


// 防抖
function debounce(func, wait) {
    let timeout;
    return function executedFunction(...args) {
        const later = () => {
            clearTimeout(timeout);
            func(...args);
        };
        clearTimeout(timeout);
        timeout = setTimeout(later, wait);
    };
}

// 转义HTML（全站唯一实现：文本用 escapeHtml，属性值用 escAttr；覆盖 & < > " ' 五个字符）
function escapeHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// 历史别名：部分页面按 escHtml 调用，统一指向同一实现，避免各页再写弱转义副本
function escHtml(str) {
    return escapeHtml(str);
}

// 截断字符串
function truncate(str, len) {
    if (!str) return '-';
    return str.length > len ? str.substring(0, len) + '...' : str;
}
// 更新旧版凭据显示按钮的图标和可读标签。
function setCredentialVisibilityIcon(button, visible) {
    if (!button) return;
    const icon = button.querySelector('use');
    if (icon) icon.setAttribute('href', 'common/nav-icons.svg#' + (visible ? 'eye-off' : 'eye'));
    button.setAttribute('aria-label', visible ? '隐藏凭据' : '显示凭据');
}
