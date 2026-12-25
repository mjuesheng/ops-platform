/**
 * 导航与路由组件
 */

// 当前页面
let currentPage = null;

// 来源页面（用于返回），初始为 null 表示首次加载
let previousPage = null;

// 页面参数（用于页面间传递参数）
let pageParams = {};

// 页面模块映射
const pageModules = {
    'dashboard': { init: initDashboard, destroy: destroyDashboard },
    'test-suite': { init: initTestSuite, destroy: destroyTestSuite },
    'personnel': { init: initPersonnel, destroy: destroyPersonnel },
    'environments': { init: initEnvironments, destroy: destroyEnvironments },
    'monitor': { init: initMonitor, destroy: destroyMonitor },
    'monitor-detail': { init: initMonitorDetail, destroy: destroyMonitorDetail },
    'monitor-processes': { init: initMonitorProcesses, destroy: destroyMonitorProcesses },
    'ops': { init: initOps, destroy: destroyOps },
    'log-detail': { init: initLogDetail, destroy: destroyLogDetail },
    'inspection-detail': { init: initInspectionDetail, destroy: destroyInspectionDetail },
    'pipeline-inspection': { init: initPipelineInspection, destroy: destroyPipelineInspection },
    'testclaw-detail': { init: initTestclawDetail, destroy: destroyTestclawDetail },
    // 知识库已迁移为 Vue（<dfx-knowledge-library-page>），这里只派发进入/离开事件
    'experience-library': { init: initExperienceLibrary, destroy: destroyExperienceLibrary },
    'model-library': { init: initModelLibrary },
    'special-check': { init: initSpecialCheck, destroy: destroySpecialCheck },
    'pipeline-detail': { init: initPipelineDetail, destroy: destroyPipelineDetail },
    // DFX计划已迁移为 Vue（<dfx-test-plan-page>），无需 legacy init/destroy；保留页面名供路由使用
    'test-plan': {},
    'ai-assistant': { init: initAIAssistant, destroy: destroyAIAssistant },
    'settings': { init: initSettings, destroy: destroySettings }
};

// 当前登录用户信息
let currentUser = null;

/**
 * 检查登录状态 - 静默模式
 */
async function checkLoginStatus() {
    try {
        const result = await api.getUserInfo();
        if (result.success && result.data) {
            currentUser = result.data;
            window.currentUser = currentUser;  // 暴露给其他页面（如巡检历史默认按维护人筛选自己）
            updateTopUserBar(currentUser);
        } else if (result.authRequired) {
            // 未登录时：先渲染页面，800ms 后再重定向到 IDTrust
            updateTopUserBar(null);
            setTimeout(() => triggerLogin(), 800);
        } else {
            updateTopUserBar(null);
        }
    } catch (error) {
        updateTopUserBar(null);
    }
}

/**
 * 更新顶部用户栏
 */
function updateTopUserBar(user) {
    window.dispatchEvent(new CustomEvent('dfx-user', {detail:user?.username || user?.name || '未登录'}));
}

function toggleUserMenu() {
    const popup = document.getElementById('user-popup');
    if (!popup) return;
    if (popup.style.display === 'none' || !popup.style.display) {
        // 显示弹窗，填充用户信息
        popup.style.display = 'block';
        document.getElementById('popup-username').textContent = currentUser?.username || '-';
        document.getElementById('popup-userid').textContent = currentUser?.userid || currentUser?.name || '-';
        document.getElementById('popup-group').textContent = currentUser?.group || '-';
    } else {
        popup.style.display = 'none';
    }
}


function openUserSettings() {
    const popup = document.getElementById('user-popup');
    if (popup) popup.style.display = 'none';
    // TODO: 打开个人设置页面
    console.log('[Auth] 打开个人设置');
}

// 点击其他地方关闭弹窗
document.addEventListener('click', function(e) {
    const popup = document.getElementById('user-popup');
    const userBar = document.getElementById('sidebar-user-bar');
    if (popup && userBar && !popup.contains(e.target) && !userBar.contains(e.target)) {
        popup.style.display = 'none';
    }
});// ── 登录回跳：恢复登录前的页面 ────────────────────────────────
// OAuth 回调成功后固定 redirect('/')，SPA 的 hash 会丢，重新认证后统一落到看板。
// 登录前把当前页存进本标签页的 sessionStorage，回跳后恢复。
function rememberAuthReturnHash() {
    try {
        const h = location.hash || '';
        if (!h || h === '#dashboard' || /auth_error/.test(h)) return;
        sessionStorage.setItem('ops_auth_return_hash', h);
        // 同时记住完整地址：OAuth 回调只跳回 /test/，产品参数 platform_product 会丢，
        // 只恢复 hash 会让 ACG 掉回 HCI&SCP。platform-product.js 在启动时优先恢复整条地址。
        if (!/[?&]auth_error=/.test(location.search)) {
            sessionStorage.setItem('platform-login-return', location.href);
        }
    } catch (e) {
        // sessionStorage 不可用（隐私模式等）时放弃恢复
    }
}

function takeAuthReturnHash() {
    try {
        const saved = sessionStorage.getItem('ops_auth_return_hash');
        if (saved) sessionStorage.removeItem('ops_auth_return_hash');
        return saved || '';
    } catch (e) {
        return '';
    }
}

// 登录回跳后的初始 hash：有明确 hash 就用它；auth_error 时不恢复，
// 避免登录失败后还在原页面和登录页之间反复跳。
function resolveBootHash(rawHash, search, saved) {
    if (rawHash) return rawHash;
    if (!saved || /[?&]auth_error=/.test(search || '')) return '';
    return String(saved).replace(/^#/, '');
}

// 本环境的路由由 Vue 接管（window.ConsoleRouter），这里只负责在启动时把缺省的
// hash 补回去：Vue Router 以 location.hash 为准，补上即落在原页面。
(function restoreAuthReturnPage() {
    try {
        const saved = takeAuthReturnHash();
        const hash = resolveBootHash('', location.search, saved);
        if (!hash) return;
        const target = '#' + String(hash).replace(/^#/, '');
        if (location.hash !== target) window.location.replace(target);
    } catch (e) {
        // 恢复失败不影响进入看板
    }
})();

/**
 * 触发 IDTrust 登录
 */
async function triggerLogin() {
    try {
        const result = await api.triggerLogin();
        if (result.success && result.authorizeUrl) {
            rememberAuthReturnHash();
            window.location.href = result.authorizeUrl;
        }
    } catch (error) {
        // 静默失败
        console.log('[Auth] 触发登录失败（静默）');
    }
}

/**
 * 登出
 */
async function logout() {
    // 关闭弹窗
    const popup = document.getElementById('user-popup');
    if (popup) popup.style.display = 'none';

    // 清除 cookie
    const cookiePath = window.__OPS_BASE__ || '/';
    document.cookie = 'ep_jwt_token=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=' + cookiePath + '; SameSite=Strict';
    document.cookie = 'idtrust_user_test=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=' + cookiePath + '; SameSite=Strict';
    document.cookie = 'idtrust_user_test_sso=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=' + cookiePath + '; SameSite=Strict';

    currentUser = null;
    window.currentUser = null;
    updateTopUserBar(null);

    // 触发重新登录
    await triggerLogin();
}

/**
 * 获取页面参数
 * @param {string} pageName - 页面名，可选，默认当前页面
 */
function getPageParams(pageName) {
    return pageParams[pageName || currentPage] || {};
}

/**
 * 切换页面
 * @param {string} pageName - 页面名
 * @param {Object} params - 可选参数，会更新到 URL hash 中
 */
function switchPage(pageName, params = null) {
    window.ConsoleRouter.go(pageName, params);
}

// Vue Router owns page activation. Keep legacy DOM and its event handlers alive between visits.
window.legacyConsole = {
    names: Object.keys(pageModules),
    checkUser: checkLoginStatus,
    mount(page, params, host) {
        const el = document.getElementById('page-' + page);
        if (!el) throw Error('找不到页面 ' + page);
        if (currentPage !== page) previousPage = currentPage;
        currentPage = page;
        pageParams[page] = params;
        host.appendChild(el);
        const flex = ['ai-assistant','ops','testclaw-detail','experience-library','model-library'];
        el.style.display = flex.includes(page) ? 'flex' : 'block';
        pageModules[page]?.init?.();
    },
    leave(page) {
        pageModules[page]?.destroy?.();
        const el = document.getElementById('page-' + page);
        if (el) {
            el.style.display = 'none';
            document.getElementById('page-cache').appendChild(el);
        }
    }
};

/**
 * 返回上一页面
 */
function goBackToPreviousPage() {
    switchPage(previousPage || 'dashboard', pageParams[previousPage] || null);
}

// ==================== 页面模块占位函数 ====================
// 实际实现在各pages/*.js文件中

function initModelLibrary() {
    // 模型库已迁到 Vue（<dfx-model-library-page>）：进入页面时通知组件加载目录。
    if (document.querySelector('dfx-model-library-page')) {
        window.dispatchEvent(new Event('model-library-activate'));
    }
}
function initExperienceLibrary() {
    // 知识库已迁到 Vue（<dfx-knowledge-library-page>）：进入页面时刷新经验库数据。
    if (document.querySelector('dfx-knowledge-library-page')) {
        window.dispatchEvent(new Event('knowledge-library-activate'));
    }
}
function destroyExperienceLibrary() {
    // 离开知识库时关闭产品知识库抽屉并重置，下次进入重新初始化。
    if (document.querySelector('dfx-knowledge-library-page')) {
        window.dispatchEvent(new Event('knowledge-library-deactivate'));
    }
}
function initSpecialCheck() {
    // 专项检查已迁到 Vue（<dfx-special-check-page>）：进入页面刷新，离开时取消在途请求。
    if (document.querySelector('dfx-special-check-page')) {
        window.dispatchEvent(new Event('special-check-activate'));
    }
}
function destroySpecialCheck() {
    if (document.querySelector('dfx-special-check-page')) {
        window.dispatchEvent(new Event('special-check-deactivate'));
    }
}
function initDashboard() {
    // 运维看板已迁到 Vue（<dfx-dashboard-page>）：进入页面时通知组件刷新。
    if (document.querySelector('dfx-dashboard-page')) {
        window.dispatchEvent(new Event('dashboard-activate'));
    }
}
function destroyDashboard() {
    // 离开看板时通知组件中止在途请求（行为等同旧 destroyDashboardPage）。
    if (document.querySelector('dfx-dashboard-page')) {
        window.dispatchEvent(new Event('dashboard-deactivate'));
    }
}

function initTestSuite() {
    if (typeof initTestSuitePage === 'function') initTestSuitePage();
}
function destroyTestSuite() {
    if (typeof destroyTestSuitePage === 'function') destroyTestSuitePage();
}

function initPersonnel() {
    // 人员页已迁到 Vue（<dfx-personnel-page>）：它自己取数、自己渲染汇总与表格。
}
function destroyPersonnel() {
    // 由 Vue 组件自行销毁。
}

function initEnvironments() {
    if (typeof initEnvironmentsPage === 'function') initEnvironmentsPage();
}
function destroyEnvironments() {
    if (typeof destroyEnvironmentsPage === 'function') destroyEnvironmentsPage();
}

function initMonitor() {
    // 监控中心已迁到 Vue（<dfx-monitor-page>）：进入页面时通知组件初始化。
    if (document.querySelector('dfx-monitor-page')) {
        window.dispatchEvent(new Event('monitor-activate'));
    }
}
function destroyMonitor() {
    if (document.querySelector('dfx-monitor-page')) {
        window.dispatchEvent(new Event('monitor-deactivate'));
    }
}

function initMonitorDetail() {
    if (document.querySelector('dfx-monitor-detail-page')) {
        window.dispatchEvent(new Event('monitor-detail-activate'));
    }
}
function destroyMonitorDetail() {
    if (document.querySelector('dfx-monitor-detail-page')) {
        window.dispatchEvent(new Event('monitor-detail-deactivate'));
    }
}

function initMonitorProcesses() {
    if (document.querySelector('dfx-monitor-processes-page')) {
        window.dispatchEvent(new Event('monitor-processes-activate'));
    }
}
function destroyMonitorProcesses() {
    if (document.querySelector('dfx-monitor-processes-page')) {
        window.dispatchEvent(new Event('monitor-processes-deactivate'));
    }
}

function initOps() {
    if (typeof initOpsPage === 'function') initOpsPage();
    else if (typeof initOps === 'function') initOps();
}
function destroyOps() {
    if (typeof destroyOpsPage === 'function') destroyOpsPage();
    else if (typeof destroyOps === 'function') destroyOps();
}

function initLogDetail() {
    if (typeof initLogDetailPage === 'function') initLogDetailPage();
}
function destroyLogDetail() {
    if (typeof destroyLogDetailPage === 'function') destroyLogDetailPage();
}

function initPipelineDetail() {
    if (document.querySelector('dfx-pipeline-detail-page')) window.dispatchEvent(new Event('pipeline-detail-activate'));
}
function destroyPipelineDetail() {
    if (document.querySelector('dfx-pipeline-detail-page')) window.dispatchEvent(new Event('pipeline-detail-deactivate'));
}

function initSettings() {
    if (document.querySelector('dfx-settings-page')) {
        window.dispatchEvent(new Event('settings-activate'));
    }
}
function destroySettings() {
    if (document.querySelector('dfx-settings-page')) {
        window.dispatchEvent(new Event('settings-deactivate'));
    }
}

function initAIAssistant() {
    if (document.querySelector('dfx-ai-assistant-page')) {
        window.dispatchEvent(new Event('ai-assistant-activate'));
    }
}
function destroyAIAssistant() {
    if (document.querySelector('dfx-ai-assistant-page')) {
        window.dispatchEvent(new Event('ai-assistant-deactivate'));
    }
}


function initInspectionDetail() {
    if (typeof initInspectionDetailPage === 'function') initInspectionDetailPage();
}
function destroyInspectionDetail() {
    if (typeof destroyInspectionDetailPage === 'function') destroyInspectionDetailPage();
}

function initPipelineInspection() {
    if (document.querySelector('dfx-pipeline-inspection-page')) window.dispatchEvent(new Event('pipeline-inspection-activate'));
}
function destroyPipelineInspection() {
    if (document.querySelector('dfx-pipeline-inspection-page')) window.dispatchEvent(new Event('pipeline-inspection-deactivate'));
}

function initTestclawDetail() {
    if (typeof initTestclawDetailPage === 'function') initTestclawDetailPage();
}
function destroyTestclawDetail() {
    if (typeof destroyTestclawDetailPage === 'function') destroyTestclawDetailPage();
}

// ==================== 通用模态框函数 ====================

/**
 * 关闭详情信息模态框（detail-info-modal 在 app.html 中定义，多个页面共享）
 * 注意：弹窗可能用 'show' 或 'on' 类打开，关闭时需同时移除两个类
 */
function closeDetailInfoModal() {
    const modal = document.getElementById('detail-info-modal');
    if (modal) {
        modal.classList.remove('on');
        modal.classList.remove('show');
    }
}

/**
 * 关闭Issue创建模态框（issue-modal 在 app.html 中定义）
 * 注意：弹窗可能用 'show' 或 'on' 类打开，关闭时需同时移除两个类
 * 参见 CSS: .modal.show,.modal.on{display:flex}
 */
function closeIssueModal() {
    const modal = document.getElementById('issue-modal');
    if (modal) {
        modal.classList.remove('on');
        modal.classList.remove('show');
    }
}

/**
 * 关闭Token输入模态框（token-modal 在 app.html 中定义）
 * 注意：弹窗可能用 'show' 或 'on' 类打开，关闭时需同时移除两个类
 */
function closeTokenModal() {
    const modal = document.getElementById('token-modal');
    if (modal) {
        modal.classList.remove('on');
        modal.classList.remove('show');
    }
}

// ==================== 工具函数 ====================

// Cookie 操作工具函数
function setCookie(name, value, days = 365) {
    const expires = new Date(Date.now() + days * 864e5).toUTCString();
    document.cookie = name + '=' + encodeURIComponent(value) + '; expires=' + expires + '; path=' + (window.__OPS_BASE__ || '/') + '; SameSite=Strict';
}

function getCookie(name) {
    const value = document.cookie.split('; ').find(row => row.startsWith(name + '='));
    return value ? decodeURIComponent(value.split('=')[1]) : null;
}

// OpenClaw AI 配置（按域名存储）
const OPENCLAW_COOKIE_KEY = 'openclaw_ai_config';

function getOpenClawConfig() {
    const raw = getCookie(OPENCLAW_COOKIE_KEY);
    return raw ? JSON.parse(raw) : null;
}

function saveOpenClawConfig(baseUrl, hookToken) {
    const config = { baseUrl, hookToken, updatedAt: Date.now() };
    setCookie(OPENCLAW_COOKIE_KEY, JSON.stringify(config));
}

function getOpenClawBaseUrl() {
    return getOpenClawConfig()?.baseUrl || '';
}

function getOpenClawHookToken() {
    return getOpenClawConfig()?.hookToken || '';
}


// CSC AI 配置（云端 VSCode 环境）
const CSC_COOKIE_KEY = 'csc_ai_config';

function getCSCConfig() {
    const raw = getCookie(CSC_COOKIE_KEY);
    return raw ? JSON.parse(raw) : null;
}

function saveCSCConfig(cloudIp, password, pluginPath) {
    const config = { cloudIp, password, pluginPath, updatedAt: Date.now() };
    setCookie(CSC_COOKIE_KEY, JSON.stringify(config));
}


// OpenClaw 本地快捷操作（仅当前用户）
const OPENCLAW_QUICK_ACTIONS_KEY = 'openclaw_quick_actions';

function getOpenClawQuickActions() {
    const raw = getCookie(OPENCLAW_QUICK_ACTIONS_KEY);
    return raw ? JSON.parse(raw) : [];
}

function saveOpenClawQuickActions(actions) {
    if (!actions || actions.length === 0) {
        setCookie(OPENCLAW_QUICK_ACTIONS_KEY, '', -1);
    } else {
        setCookie(OPENCLAW_QUICK_ACTIONS_KEY, JSON.stringify(actions));
    }
}

// GitLab 令牌管理
//
// 凭据的正身在**服务端**（ops_credential，按 provider + 地址 + 工号 + label 存）。
// 下面的 cookie 读写是最老的实现，保留只为不打断还在用它们的页面；
// 新代码一律用 resolveGitLabTokenFromServer（异步、按当前登录人取）。

/**
 * 从服务端取某地址下当前用户可用的凭据明文（个人 > 平台共享）。
 * 取不到返回 null，不抛异常——调用方按"没配置"处理即可。
 * @param {string} baseUrl 如 https://code.sangfor.org 或裸域名
 * @param {object} [opts] { provider='gitlab', label, scope: 'read'|'write' }
 */
async function resolveCredentialFromServer(baseUrl, opts = {}) {
    const host = extractDomain(baseUrl);
    if (!host) return null;
    const params = new URLSearchParams({ host });
    if (opts.provider) params.set('provider', opts.provider);
    if (opts.label) params.set('label', opts.label);
    if (opts.scope) params.set('scope', opts.scope);
    try {
        const resp = await fetch(`/api/credentials/resolve?${params}`);
        if (!resp.ok) return null;
        const result = await resp.json();
        return result && result.secret ? result.secret : null;
    } catch (e) {
        return null;
    }
}

/** 把一条凭据保存到服务端。失败抛异常，调用方负责提示。 */
async function saveCredentialToServer(baseUrl, secret, opts = {}) {
    const host = extractDomain(baseUrl);
    if (!host) throw new Error('无法识别域名');
    const resp = await fetch('/api/credentials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            provider: opts.provider || 'gitlab',
            host, secret,
            label: opts.label || 'default',
            scope: opts.scope || 'read',
            is_default: opts.isDefault !== false,
        }),
    });
    const result = await resp.json().catch(() => ({}));
    if (!resp.ok || !result.success) {
        throw new Error(result.message || result.error || `保存失败（HTTP ${resp.status}）`);
    }
    return result;
}

// 旧名保留为别名，避免散落的调用点一次性全改时漏掉某个页面
const resolveGitLabTokenFromServer = resolveCredentialFromServer;


function extractDomain(url) {
    try {
        const urlObj = new URL(url);
        return urlObj.hostname;
    } catch {
        return url.replace(/^https?:\/\//, '').split('/')[0];
    }
}

// CRH Token 管理
const CRH_TOKEN_COOKIE_KEY = 'crh_token';         // IPD 令牌
const CRH_AUTH_COOKIE_KEY = 'crh_authorization';  // CRH 令牌（Authorization）

function getCrhToken() {
    return getCookie(CRH_TOKEN_COOKIE_KEY) || '';
}

function getCrhAuth() {
    return getCookie(CRH_AUTH_COOKIE_KEY) || '';
}

function saveCrhToken(token) {
    if (token) {
        setCookie(CRH_TOKEN_COOKIE_KEY, token);
    } else {
        clearCrhToken();
    }
}

function saveCrhAuth(auth) {
    if (auth) {
        setCookie(CRH_AUTH_COOKIE_KEY, auth);
    } else {
        clearCrhAuth();
    }
}

function clearCrhToken() {
    setCookie(CRH_TOKEN_COOKIE_KEY, '', -1);
}

function clearCrhAuth() {
    setCookie(CRH_AUTH_COOKIE_KEY, '', -1);
}

// ==================== 主题切换（浅色/深色） ====================
const THEME_KEY = 'ep_theme';

/**
 * 应用主题：设置 data-theme 属性
 * @param {string} theme - 'light' | 'dark'
 */
function applyTheme(theme) {
    const root = document.documentElement;
    if (theme === 'light') {
        root.setAttribute('data-theme', 'light');
    } else {
        root.removeAttribute('data-theme');
    }
}

/**
 * 读取已保存的主题，默认深色
 */
function getSavedTheme() {
    return localStorage.getItem(THEME_KEY) || 'dark';
}

/**
 * 切换主题并持久化
 */
function toggleTheme() {
    const current = getSavedTheme();
    const next = current === 'light' ? 'dark' : 'light';
    applyTheme(next);
    localStorage.setItem(THEME_KEY, next);
}

