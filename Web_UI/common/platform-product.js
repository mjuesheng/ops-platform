/* The document URL is the product scope for this tab, including deep links and browser history. */
(function () {
    'use strict';
    const key = 'platform_product';
    let pending;
    try {
        pending = sessionStorage.getItem('platform-login-return');
        sessionStorage.removeItem('platform-login-return');
    } catch (_) { /* Browsers may disable session storage. */ }
    if (pending) {
        const dest = new URL(pending, location.origin);
        // 测试环境挂在子路径（如 /test）下，pathname 不是 / 而是 /test/，必须按 base 归一化后再判断，
        // 否则登录回跳永远不恢复，产品参数一路丢失。
        const bootBase = String(window.__OPS_BASE__ || '').replace(/\/+$/, '');
        const bootPath = bootBase && location.pathname.indexOf(bootBase) === 0
            ? (location.pathname.slice(bootBase.length) || '/')
            : location.pathname;
        if (dest.origin === location.origin && (bootPath === '/' || bootPath === '') && !location.search && !location.hash && dest.href !== location.href) {
            location.replace(dest.href);
            return;
        }
    }
    const selected = new URL(location.href).searchParams.get(key);
    // 只接受产品目录中的编码（与 Service/api_server/modules/product-codes.js 一致）。
    // 历史链接里的 all、拼错的值、其它任意字符串一律回落到默认产品，并把地址栏改正：
    // 否则这个非法值会被塞进 x-platform-product 头，服务端对每条 /api 请求返回 400，
    // 页面表现为"全站接口报错 + 白页"。
    // 注：产品选择器按需求不提供"全部产品"，未指定时默认 HCI&SCP（编码 hci）。
    const KNOWN_PRODUCTS = ['hci', 'hosted_cloud', 'acg', 'ske'];
    const code = selected && KNOWN_PRODUCTS.indexOf(selected) >= 0 ? selected : 'hci';
    if (selected && selected !== code) {
        const fixed = new URL(location.href);
        fixed.searchParams.set(key, code);
        history.replaceState(null, '', fixed.href);
    }
    const nativeFetch = window.fetch.bind(window);
    // The test deployment mounts the app under /test. Requests reaching the fetch
    // wrapper may already carry that prefix (API_BASE === '/test'), so strip it
    // before deciding whether the request is a local business API call.
    const basePath = String(window.__OPS_BASE__ || '').replace(/\/+$/, '');
    function withoutBase(pathname) {
        if (!basePath) return pathname;
        if (pathname === basePath) return '/';
        if (pathname.indexOf(basePath + '/') === 0) return pathname.slice(basePath.length);
        return pathname;
    }
    const withBase = pathname => basePath ? basePath + pathname : pathname;
    const localBusiness = url => url.origin === location.origin && /^\/(api\/|reports\/)/.test(withoutBase(url.pathname));
    function localNavigation(url) {
        if (url.origin !== location.origin) return false;
        const path = withoutBase(url.pathname);
        return ['/', '/app.html', withoutBase(location.pathname)].includes(path);
    }
    async function authenticate() {
        if (['127.0.0.1', 'localhost'].includes(location.hostname)) {
            const testResponse = await nativeFetch(withBase('/api/auth/test-login'), {
                method: 'POST',
                credentials: 'same-origin',
                headers: {'Content-Type': 'application/json'},
                body: '{}'
            });
            if (testResponse.status !== 404) {
                const testData = await testResponse.json();
                if (!testResponse.ok || !testData.success) throw Error(testData.error || '未能建立测试会话');
                location.reload();
                return;
            }
        }

        const response = await nativeFetch(withBase('/api/auth/login?platform_module=1'), {credentials:'same-origin'});
        const data = await response.json();
        if (!response.ok || !data.authorizeUrl) throw Error(data.error || '未能启动认证');
        try { sessionStorage.setItem('platform-login-return', location.href); } catch (_) { /* Optional return link. */ }
        location.assign(data.authorizeUrl);
    }
    function scoped(input) {
        const url = new URL(input, location.href);
        if (code && (localBusiness(url) || localNavigation(url))) url.searchParams.set(key, code);
        return url.href;
    }
    function current() { return code; }
    function select(value) {
        const next = new URL(location.href);
        if (value) next.searchParams.set(key, value);
        else next.searchParams.delete(key);
        // Enter the new product at the same list; detail identities and in-flight edits belong to the previous one.
        const page = next.hash.replace(/^#\/?/,'').split('?')[0];
        const parent = {'inspection-detail':'ops','testclaw-detail':'ops','log-detail':'ops','pipeline-inspection':'ops',
            'pipeline-detail':'test-suite','detail':'test-suite','monitor-detail':'monitor','monitor-processes':'monitor'};
        const environmentHint = page === 'upgrades' && !code && value
            ? new URLSearchParams(next.hash.split('?')[1] || '').get('env') : null;
        next.hash = environmentHint
            ? '/upgrades?' + new URLSearchParams({ tab: 'create', env: environmentHint }).toString()
            : parent[page] || page || 'dashboard';
        location.assign(next.href);
    }
    window.PlatformProduct = {current, select, url:scoped, authenticate, catalog:()=>nativeFetch('/api/platform-products',{credentials:'same-origin'})};
    if (code) {
        // Preserve request bodies, signals, credentials and callers' headers.
        window.fetch = function(input, init) {
            const address = input instanceof Request ? input.url : String(input);
            if (!localBusiness(new URL(address, location.href))) return nativeFetch(input, init);
            const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
            headers.set('x-platform-product', code);
            return nativeFetch(input, {...init, headers});
        };
        const xhrOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function(method,url,...args) {
            return xhrOpen.call(this,method,scoped(url),...args);
        };
        if (window.EventSource) {
            const Source = window.EventSource;
            window.EventSource = class extends Source { constructor(url,opts) { super(scoped(url),opts); } };
        }
        const open = window.open;
        window.open = function(url,...args) {
            if (!url) return open.call(this,url,...args);
            return open.call(this,scoped(url),...args);
        };
        function scopeLink(event) {
            const link = event.target?.closest?.('a[href]');
            if (!link) return;
            const target = new URL(link.href,location.href);
            if (!localBusiness(target) && !localNavigation(target)) return;
            link.href = scoped(link.href);
        }
        for (const event of ['click','auxclick','contextmenu']) document.addEventListener(event,scopeLink,true);
        document.addEventListener('submit', event => {
            const form = event.target;
            if (!form.action || !localBusiness(new URL(form.action,location.href))) return;
            if (form.method.toLowerCase() !== 'get') form.action = scoped(form.action);
            else if (!form.elements.namedItem(key)) {
                const field = document.createElement('input');
                field.type='hidden'; field.name=key; field.value=code; form.append(field);
            }
        },true);
    }
})();
