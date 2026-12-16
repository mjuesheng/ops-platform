'use strict';

/**
 * 「技能部署 → 调试模式」面板的展开状态与分支名回填。
 *
 * 背景：整页渲染会重建 DOM，之前展开状态和分支名都没记，刷新后面板
 * 缩回去、分支框也空了，用户得重新勾选框再重打一遍分支。调试本来就是
 * 一串连着做的操作（检查→勾选→拉取→恢复），中途被清掉很打断。
 *
 * settings.js 是传统 script（无 ESM 导出），从源码里取函数在 vm 里跑。
 * 这里不打桩 localStorage，用真的：要测的正是"写完再读回来"。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/settings.js'), 'utf8');

/** 从源码里抠出一个函数（或一段 const 声明 + 若干函数）到 vm 里跑 */
function loadCode(code, extraGlobals = {}) {
    const sandbox = { ...extraGlobals };
    vm.runInNewContext(code, sandbox);
    return sandbox;
}

function fnSource(name) {
    // 先试 `async function x(`，再试 `function x(`。只按后者找会从 `function`
    // 处开始截，把 `async` 前缀丢掉——抽出来的代码就成了顶层 `await`。
    let start = src.indexOf(`async function ${name}(`);
    if (start < 0) start = src.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`未找到 ${name}`);
    let depth = 0, end = src.indexOf('{', start);
    for (let j = end; j < src.length; j++) {
        if (src[j] === '{') depth++;
        else if (src[j] === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    return src.slice(start, end + 1);
}

/** 内存版 localStorage，行为与浏览器一致（只存字符串，缺 key 返回 null） */
function makeStorage(initial = {}) {
    const map = new Map(Object.entries(initial));
    return {
        map,
        getItem: k => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(k, String(v)); },
        removeItem: k => { map.delete(k); },
    };
}

/** 把 WA_DEBUG_UI_KEY 和三个读写函数一起装进沙箱，返回沙箱 */
function loadUiHelpers(storage) {
    const constStart = src.indexOf("const WA_DEBUG_UI_KEY = 'wa_debug_ui'");
    if (constStart < 0) throw new Error('未找到 WA_DEBUG_UI_KEY');
    const constEnd = src.indexOf('\n', constStart);
    const code = [
        src.slice(constStart, constEnd + 1),
        fnSource('waReadDebugUi'),
        fnSource('waWriteDebugUi'),
        fnSource('waEscAttr'),
        ';__r = { waReadDebugUi, waWriteDebugUi, waEscAttr };',
    ].join('\n');
    const sb = loadCode(code, { localStorage: storage });
    return sb.__r;
}

describe('调试面板状态持久化 · waReadDebugUi / waWriteDebugUi', () => {
    test('没存过时默认收起、分支为空', () => {
        const h = loadUiHelpers(makeStorage());
        expect(h.waReadDebugUi()).toEqual({ open: false, branch: '' });
    });

    test('展开状态写进去后能读回来', () => {
        const storage = makeStorage();
        const h = loadUiHelpers(storage);
        h.waWriteDebugUi({ open: true });
        expect(h.waReadDebugUi()).toEqual({ open: true, branch: '' });
        // 真的落到 storage 里了（不是只改了内存对象）
        expect(JSON.parse(storage.getItem('wa_debug_ui'))).toEqual({ open: true, branch: '' });
    });

    test('写分支不会把 open 冲掉，反之亦然（patch 语义）', () => {
        const h = loadUiHelpers(makeStorage());
        h.waWriteDebugUi({ open: true });
        h.waWriteDebugUi({ branch: '79579/scc' });
        expect(h.waReadDebugUi()).toEqual({ open: true, branch: '79579/scc' });

        h.waWriteDebugUi({ open: false });
        // 收起时分支名保留：下次展开还是这个分支，不用重打
        expect(h.waReadDebugUi()).toEqual({ open: false, branch: '79579/scc' });
    });

    test('存储里是坏 JSON 时回到默认值，不抛异常', () => {
        const h = loadUiHelpers(makeStorage({ wa_debug_ui: '{not json' }));
        expect(h.waReadDebugUi()).toEqual({ open: false, branch: '' });
    });

    test('存储里 branch 不是字符串时按空处理（防止回填出 [object Object]）', () => {
        const h = loadUiHelpers(makeStorage({ wa_debug_ui: JSON.stringify({ open: 1, branch: { a: 1 } }) }));
        const ui = h.waReadDebugUi();
        expect(ui.open).toBe(true);
        expect(ui.branch).toBe('');
    });

    test('storage 不可用（隐私模式抛异常）时读写都不炸', () => {
        const broken = {
            getItem: () => { throw new Error('SecurityError'); },
            setItem: () => { throw new Error('QuotaExceededError'); },
        };
        const h = loadUiHelpers(broken);
        expect(h.waReadDebugUi()).toEqual({ open: false, branch: '' });
        expect(() => h.waWriteDebugUi({ open: true })).not.toThrow();
    });
});

describe('勾选框回调 · waToggleDebug', () => {
    /**
     * 装上 waToggleDebug。它的职责有两半：改 display、把状态写进 storage。
     * 只测读写函数本身漏掉了"回调里到底有没有调写"——漏写的话刷新照样缩回去。
     */
    function loadToggle(storage, { refreshSpy } = {}) {
        const constStart = src.indexOf("const WA_DEBUG_UI_KEY = 'wa_debug_ui'");
        const constEnd = src.indexOf('\n', constStart);
        const code = [
            src.slice(constStart, constEnd + 1),
            fnSource('waReadDebugUi'),
            fnSource('waWriteDebugUi'),
            fnSource('waToggleDebug'),
            ';__r = waToggleDebug;',
        ].join('\n');
        return loadCode(code, { localStorage: storage, waRefreshDebug: refreshSpy || (() => {}) }).__r;
    }

    /** 造一个最小 DOM：调用方只用到 closest / querySelector */
    function makeCheckbox(open) {
        const body = { style: {} };
        const box = { querySelector: sel => (sel === '.wa-debug-body' ? body : null) };
        const cb = { checked: open, closest: () => box };
        return { cb, body };
    }

    test('勾上：面板展开，且 open 状态落到 storage', () => {
        const storage = makeStorage();
        const toggle = loadToggle(storage);
        const { cb, body } = makeCheckbox(true);
        toggle(cb);
        expect(body.style.display).toBe('block');
        expect(JSON.parse(storage.getItem('wa_debug_ui')).open).toBe(true);
    });

    test('取消勾选：面板收起，open 状态也落库（否则刷新又弹开）', () => {
        const storage = makeStorage({ wa_debug_ui: JSON.stringify({ open: true, branch: 'a/b' }) });
        const toggle = loadToggle(storage);
        const { cb, body } = makeCheckbox(false);
        toggle(cb);
        expect(body.style.display).toBe('none');
        const saved = JSON.parse(storage.getItem('wa_debug_ui'));
        expect(saved.open).toBe(false);
        // 分支名不能被顺手清掉
        expect(saved.branch).toBe('a/b');
    });

    test('展开时才去查一次调试状态（收起不用查）', () => {
        let calls = 0;
        const toggle = loadToggle(makeStorage(), { refreshSpy: () => { calls += 1; } });

        toggle(makeCheckbox(true).cb);
        expect(calls).toBe(1);

        toggle(makeCheckbox(false).cb);
        expect(calls).toBe(1);
    });
});

describe('分支名回填到 HTML · waEscAttr', () => {
    test('正常分支名原样输出', () => {
        const h = loadUiHelpers(makeStorage());
        expect(h.waEscAttr('79579/scc')).toBe('79579/scc');
    });

    test('引号和尖括号被转义，不会切断 value="" 属性', () => {
        const h = loadUiHelpers(makeStorage());
        // 未转义的话 value="" 会被提前闭合，后面的 onmouseover= 就成了可执行属性
        expect(h.waEscAttr('a" onmouseover="alert(1)'))
            .toBe('a&quot; onmouseover=&quot;alert(1)');
        expect(h.waEscAttr('<script>')).toBe('&lt;script&gt;');
        expect(h.waEscAttr('a&b')).toBe('a&amp;b');
    });

    test('null / undefined 输出空串（避免 value="undefined"）', () => {
        const h = loadUiHelpers(makeStorage());
        expect(h.waEscAttr(null)).toBe('');
        expect(h.waEscAttr(undefined)).toBe('');
    });
});

describe('面板 HTML 渲染 · waDebugPanelHtml', () => {
    /** 装上 waDebugPanelHtml 依赖的全部 helper */
    function loadPanel(storage) {
        const constStart = src.indexOf("const WA_DEBUG_UI_KEY = 'wa_debug_ui'");
        const constEnd = src.indexOf('\n', constStart);
        const code = [
            src.slice(constStart, constEnd + 1),
            fnSource('waReadDebugUi'),
            fnSource('waWriteDebugUi'),
            fnSource('waEscAttr'),
            fnSource('waDebugPanelHtml'),
            ';__r = waDebugPanelHtml;',
        ].join('\n');
        const sb = loadCode(code, { localStorage: storage });
        return sb.__r;
    }

    test('首次渲染：未勾选、面板 display:none', () => {
        const html = loadPanel(makeStorage())({ id: 7 });
        expect(html).toContain('class="wa-debug-toggle"');
        // 没有 checked 属性 → 浏览器渲染成未勾选
        expect(html).not.toMatch(/wa-debug-toggle[^>]*checked/);
        expect(html).toContain('display:none');
        expect(html).toContain('value=""');
    });

    test('展开过：渲染时就是展开 + 勾选 + 分支名回填', () => {
        const html = loadPanel(makeStorage({
            wa_debug_ui: JSON.stringify({ open: true, branch: '79579/scc' }),
        }))({ id: 7 });
        expect(html).toMatch(/wa-debug-toggle[^>]*checked/);
        expect(html).toContain('display:block');
        expect(html).toContain('value="79579/scc"');
    });

    test('data-id 带上工作区 id（回调靠它定位执行机）', () => {
        const html = loadPanel(makeStorage())({ id: 42 });
        expect(html).toContain('data-id="42"');
    });

    test('存进去的危险分支名渲染出来是转义过的', () => {
        const html = loadPanel(makeStorage({
            wa_debug_ui: JSON.stringify({ open: true, branch: 'a" onfocus="x' }),
        }))({ id: 7 });
        expect(html).toContain('value="a&quot; onfocus=&quot;x"');
        expect(html).not.toContain('onfocus="x"');
    });
});

describe('拉取/恢复后清掉已处理技能行的勾选', () => {
    /**
     * 勾选框的含义是"下次点按钮要对它做什么"。切过去/恢复掉的技能如果还勾着，
     * 用户会以为它还在调试（或还会被再处理一次）。这两条用例锁的就是这个。
     *
     * 用最小假 DOM：handler 只用到 closest / querySelector / querySelectorAll。
     * fetch 也打桩，直接给出后端形状的响应。
     */
    function makeDom(slugValues, checkedValues) {
        const rows = slugValues.map(v => ({ value: v, checked: checkedValues.includes(v) }));
        const stepEl = { textContent: '', style: {} };
        const stateEl = { textContent: '', style: {} };
        const branchInput = { value: '79579/scc' };
        const itemEl = { querySelector: () => null };

        const box = {
            dataset: { id: '7' },
            querySelector(sel) {
                if (sel === '.wa-debug-branch') return branchInput;
                if (sel === '.wa-debug-step') return stepEl;
                if (sel === '.wa-debug-state') return stateEl;
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '.wa-debug-pick') return rows;
                if (sel === '.wa-debug-pick:checked') return rows.filter(r => r.checked);
                if (sel === '.wa-debug-body button') return [];
                return [];
            },
            closest: () => itemEl,
        };
        const trigger = { closest: () => box };
        return { box, trigger, rows, stepEl };
    }

    /** 装上 handler 及其依赖，注入假 fetch / confirm / DOM */
    function loadHandler(name, { box, trigger, fetchImpl, removedKey }) {
        const constStart = src.indexOf("const WA_DEBUG_UI_KEY = 'wa_debug_ui'");
        const constEnd = src.indexOf('\n', constStart);
        const code = [
            src.slice(constStart, constEnd + 1),
            fnSource('waReadDebugUi'),
            fnSource('waWriteDebugUi'),
            fnSource('waDebugStep'),
            fnSource('waDebugSetBusy'),
            // 部署范围相关的纯函数：状态/安装/恢复都要按标签收窄
            `const waScopeCache = {};`,
            fnSource('waScopeTags'),
            fnSource('waScopeQuery'),
            fnSource('waRefreshDebug'),
            fnSource(name),
            `;__r = ${name};`,
        ].join('\n');
        const sb = loadCode(code, {
            localStorage: makeStorage(),
            API_BASE: 'http://x',
            fetch: fetchImpl,
            // handler 里直接写的是裸 `confirm(...)`，沙箱里必须提供同名全局，
            // 只给 window.confirm 会 ReferenceError（被 catch 吃掉，表现成"什么都没清"）。
            confirm: () => true,
            refreshWorkspaceSkillStatus: () => {},
            waRenderDebugList: () => {},
            encodeURIComponent,
        });
        return () => sb.__r(trigger);
    }

    function jsonResponse(obj) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(obj) });
    }

    test('恢复成功后：被恢复的技能行取消勾选，未涉及的保持原样', async () => {
        const { box, trigger, rows } = makeDom(
            ['ops-report', 'env-ops', 'ops-other'],
            ['ops-report', 'env-ops', 'ops-other']);

        const run = loadHandler('waRestoreDebug', {
            box, trigger,
            fetchImpl: (url, opts) => {
                if (!opts || opts.method !== 'POST') return jsonResponse({ success: true, state: {}, results: [] });
                return jsonResponse({ success: true, result: { ok: true, removed: ['ops-report'] } });
            },
        });
        await run();

        const byValue = v => rows.find(r => r.value === v);
        expect(byValue('ops-report').checked).toBe(false);
        // env-ops 不在 removed 里：它可能压根没在调试状态，不该被动
        expect(byValue('env-ops').checked).toBe(true);
        expect(byValue('ops-other').checked).toBe(true);
    });

    test('恢复全部（removed 是全部）时每行都清空', async () => {
        const { box, trigger, rows } = makeDom(['a', 'b'], ['a', 'b']);
        const run = loadHandler('waRestoreDebug', {
            box, trigger,
            fetchImpl: (url, opts) => {
                if (!opts || opts.method !== 'POST') return jsonResponse({ success: true, state: {}, results: [] });
                return jsonResponse({ success: true, result: { ok: true, removed: ['a', 'b'] } });
            },
        });
        await run();
        expect(rows.map(r => r.checked)).toEqual([false, false]);
    });

    test('恢复失败时不清勾选——用户还要重试，选择要留着', async () => {
        const { box, trigger, rows } = makeDom(['ops-report'], ['ops-report']);
        const run = loadHandler('waRestoreDebug', {
            box, trigger,
            fetchImpl: (url, opts) => {
                if (!opts || opts.method !== 'POST') return jsonResponse({ success: true, state: {}, results: [] });
                return jsonResponse({ success: false, message: '重装失败', result: { removed: ['ops-report'] } });
            },
        });
        await run();
        expect(rows[0].checked).toBe(true);
    });

    test('拉取成功后：切成功的取消勾选，失败的那行保持勾选好重试', async () => {
        const { box, trigger, rows } = makeDom(['env-ops', 'ops-report'], ['env-ops', 'ops-report']);
        const run = loadHandler('waInstallDebug', {
            box, trigger,
            fetchImpl: (url, opts) => {
                // POST 的 URL 也是 /skills/debug（无 query），必须靠 method 区分，
                // 否则 POST 会被当成刷新请求，installed 永远为空
                if (!opts || opts.method !== 'POST') {
                    return jsonResponse({ success: true, state: {}, results: [] });
                }
                return jsonResponse({
                    success: false, error: 'FETCH_FAILED',
                    result: {
                        ok: false, branch: '79579/scc',
                        installed: [{ slug: 'env-ops', commit: 'abc1234' }],
                        failures: [{ slug: 'ops-report', detail: 'branch not found' }],
                    },
                });
            },
        });
        await run();

        const byValue = v => rows.find(r => r.value === v);
        expect(byValue('env-ops').checked).toBe(false);
        expect(byValue('ops-report').checked).toBe(true);
    });

    test('slug 含引号也不会因拼选择器抛异常', async () => {
        // 用遍历匹配而非 [value="…"]，所以这种值也能安全处理
        const weird = 'a"b';
        const { box, trigger, rows } = makeDom([weird], [weird]);
        const run = loadHandler('waRestoreDebug', {
            box, trigger,
            fetchImpl: (url, opts) => {
                if (!opts || opts.method !== 'POST') return jsonResponse({ success: true, state: {}, results: [] });
                return jsonResponse({ success: true, result: { ok: true, removed: [weird] } });
            },
        });
        await expect(run()).resolves.toBeUndefined();
        expect(rows[0].checked).toBe(false);
    });
});

describe('waRefreshDebug · 空闲时是否自动收起', () => {
    /**
     * 恢复完就该回到常态（收起、取消勾选）。但不能无条件收起——用户手动
     * 展开面板想勾技能时，状态为空是正常情况，此时收起就再也打不开了。
     */
    function makeBox() {
        const toggle = { checked: true };
        const body = { style: { display: 'block' } };
        const stateEl = { textContent: '', style: {} };
        const branchInput = { value: '' };
        const box = {
            dataset: { id: '7' },
            querySelector(sel) {
                if (sel === '.wa-debug-toggle') return toggle;
                if (sel === '.wa-debug-body') return body;
                if (sel === '.wa-debug-state') return stateEl;
                if (sel === '.wa-debug-branch') return branchInput;
                return null;
            },
            querySelectorAll: () => [],
        };
        return { box, toggle, body, stateEl, trigger: { closest: () => box } };
    }

    function loadRefresh(env) {
        const constStart = src.indexOf("const WA_DEBUG_UI_KEY = 'wa_debug_ui'");
        const constEnd = src.indexOf('\n', constStart);
        const code = [
            src.slice(constStart, constEnd + 1),
            fnSource('waReadDebugUi'),
            fnSource('waWriteDebugUi'),
            `const waScopeCache = {};`,
            fnSource('waScopeTags'),
            fnSource('waScopeQuery'),
            fnSource('waRefreshDebug'),
            ';__r = waRefreshDebug;',
        ].join('\n');
        const storage = env.storage || makeStorage();
        const sb = loadCode(code, {
            localStorage: storage,
            API_BASE: 'http://x',
            fetch: env.fetchImpl,
            waRenderDebugList: env.renderSpy || (() => {}),
            encodeURIComponent,
        });
        return { run: (opts) => sb.__r(env.trigger, opts), storage };
    }

    const stateResp = (state) => () => Promise.resolve({
        ok: true, json: () => Promise.resolve({ success: true, state, results: [] }),
    });

    test('有技能在调试：不收，面板保持展开', async () => {
        const d = makeBox();
        const { run } = loadRefresh({ ...d, fetchImpl: stateResp({ 'env-ops': { branch: 'a/b', commit: 'abc' } }) });
        await run({ collapseWhenIdle: true });
        expect(d.toggle.checked).toBe(true);
        expect(d.body.style.display).toBe('block');
    });

    test('空闲 + collapseWhenIdle：收起、取消勾选、清掉持久化', async () => {
        const storage = makeStorage({ wa_debug_ui: JSON.stringify({ open: true, branch: 'a/b' }) });
        const d = makeBox();
        const { run } = loadRefresh({ ...d, storage, fetchImpl: stateResp({}) });
        await run({ collapseWhenIdle: true });

        expect(d.toggle.checked).toBe(false);
        expect(d.body.style.display).toBe('none');
        expect(JSON.parse(storage.getItem('wa_debug_ui')).open).toBe(false);
        // 分支名不清：下次展开还是上次那个分支
        expect(JSON.parse(storage.getItem('wa_debug_ui')).branch).toBe('a/b');
    });

    test('空闲但没传 collapseWhenIdle（手动展开/手动刷新）：保持展开', async () => {
        const d = makeBox();
        const { run } = loadRefresh({ ...d, fetchImpl: stateResp({}) });
        await run();
        expect(d.toggle.checked).toBe(true);
        expect(d.body.style.display).toBe('block');
    });

    test('查询失败不动面板（网络抖动不该把用户正在看的面板关掉）', async () => {
        const d = makeBox();
        const { run } = loadRefresh({
            ...d,
            fetchImpl: () => Promise.reject(new Error('network down')),
        });
        await run({ collapseWhenIdle: true });
        expect(d.toggle.checked).toBe(true);
        expect(d.body.style.display).toBe('block');
        expect(d.stateEl.textContent).toContain('失败');
    });
});

describe('操作完成后的收起意图', () => {
    test('恢复正式版后的刷新带 collapseWhenIdle，空闲就收起', async () => {
        // 断言"传没传"：把 waRefreshDebug 换成记录器，看 opts
        const stepEl = { textContent: '', style: {} };
        const stateEl = { textContent: '', style: {} };
        const rows = [{ value: 'ops-report', checked: true }];
        const box = {
            dataset: { id: '7' },
            querySelector(sel) {
                if (sel === '.wa-debug-branch') return { value: 'a/b' };
                if (sel === '.wa-debug-step') return stepEl;
                if (sel === '.wa-debug-state') return stateEl;
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '.wa-debug-pick') return rows;
                if (sel === '.wa-debug-pick:checked') return rows.filter(r => r.checked);
                if (sel === '.wa-debug-body button') return [];
                return [];
            },
            closest: () => ({ querySelector: () => null }),
        };
        const calls = [];

        const constStart = src.indexOf("const WA_DEBUG_UI_KEY = 'wa_debug_ui'");
        const constEnd = src.indexOf('\n', constStart);
        const code = [
            src.slice(constStart, constEnd + 1),
            fnSource('waReadDebugUi'),
            fnSource('waWriteDebugUi'),
            fnSource('waDebugStep'),
            fnSource('waDebugSetBusy'),
            'function waRefreshDebug(trigger, opts) { __calls.push(opts || null); }',
            fnSource('waRestoreDebug'),
            ';__r = waRestoreDebug;',
        ].join('\n');
        const sb = loadCode(code, {
            localStorage: makeStorage(),
            API_BASE: 'http://x',
            __calls: calls,
            confirm: () => true,
            fetch: (url, opts) => {
                if (!opts || opts.method !== 'POST') return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, state: {}, results: [] }) });
                return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, result: { ok: true, removed: ['ops-report'] } }) });
            },
            refreshWorkspaceSkillStatus: () => {},
        });
        await sb.__r({ closest: () => box });

        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ collapseWhenIdle: true });
    });

    test('拉取后的刷新不带 collapseWhenIdle（失败时要让用户看到错误）', async () => {
        const stepEl = { textContent: '', style: {} };
        const rows = [{ value: 'env-ops', checked: true }];
        const box = {
            dataset: { id: '7' },
            querySelector(sel) {
                if (sel === '.wa-debug-branch') return { value: 'a/b' };
                if (sel === '.wa-debug-step') return stepEl;
                if (sel === '.wa-debug-state') return { textContent: '', style: {} };
                return null;
            },
            querySelectorAll(sel) {
                if (sel === '.wa-debug-pick') return rows;
                if (sel === '.wa-debug-pick:checked') return rows.filter(r => r.checked);
                if (sel === '.wa-debug-body button') return [];
                return [];
            },
            closest: () => ({ querySelector: () => null }),
        };
        const calls = [];
        const constStart = src.indexOf("const WA_DEBUG_UI_KEY = 'wa_debug_ui'");
        const constEnd = src.indexOf('\n', constStart);
        const code = [
            src.slice(constStart, constEnd + 1),
            fnSource('waReadDebugUi'),
            fnSource('waWriteDebugUi'),
            fnSource('waDebugStep'),
            fnSource('waDebugSetBusy'),
            `const waScopeCache = {};`,
            fnSource('waScopeTags'),
            fnSource('waScopeQuery'),
            'function waRefreshDebug(trigger, opts) { __calls.push(opts || null); }',
            fnSource('waInstallDebug'),
            ';__r = waInstallDebug;',
        ].join('\n');
        const sb = loadCode(code, {
            localStorage: makeStorage(), API_BASE: 'http://x', __calls: calls,
            confirm: () => true,
            fetch: (url, opts) => {
                if (!opts || opts.method !== 'POST') return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, state: {}, results: [] }) });
                return Promise.resolve({ ok: true, json: () => Promise.resolve({ success: true, result: { ok: true, branch: 'a/b', installed: [{ slug: 'env-ops', commit: 'abc' }], failures: [] } }) });
            },
            refreshWorkspaceSkillStatus: () => {},
        });
        await sb.__r({ closest: () => box });

        expect(calls).toHaveLength(1);
        expect(calls[0]).toBeNull();
    });
});

describe('waSyncDebugPanel · 渲染后按真实状态纠正面板', () => {
    /**
     * 渲染时按 localStorage 的 open 画成展开，但那个值不反映"现在还有没有
     * 技能在调试"。恢复后刷新页面就会出现"开着勾着、其实没在调试"的假象。
     * 所以渲染完要以执行机上的标记为准纠正一次。
     */
    function makeBox() {
        const toggle = { checked: true };
        const body = { style: { display: 'block' } };
        const stateEl = { textContent: '', style: {} };
        const branchInput = { value: '79579/scc' };
        const box = {
            dataset: { id: '6' },
            querySelector(sel) {
                if (sel === '.wa-debug-toggle') return toggle;
                if (sel === '.wa-debug-body') return body;
                if (sel === '.wa-debug-state') return stateEl;
                if (sel === '.wa-debug-branch') return branchInput;
                return null;
            },
            querySelectorAll: () => [],
        };
        const cb = { checked: true, closest: () => box };
        return { box, cb, toggle, body, stateEl };
    }

    function loadSync(env) {
        const constStart = src.indexOf("const WA_DEBUG_UI_KEY = 'wa_debug_ui'");
        const constEnd = src.indexOf('\n', constStart);
        const code = [
            src.slice(constStart, constEnd + 1),
            fnSource('waReadDebugUi'),
            fnSource('waWriteDebugUi'),
            `const waScopeCache = {};`,
            fnSource('waScopeTags'),
            fnSource('waScopeQuery'),
            fnSource('waSyncDebugPanel'),
            fnSource('waCheckDebugBranchQuietly'),
            ';__r = { waSyncDebugPanel };',
        ].join('\n');
        const storage = env.storage || makeStorage();
        const sb = loadCode(code, {
            localStorage: storage,
            API_BASE: 'http://x',
            fetch: env.fetchImpl,
            waRenderDebugList: env.renderSpy || (() => {}),
            encodeURIComponent,
        });
        return { run: (id, cb) => sb.__r.waSyncDebugPanel(id, cb), storage };
    }

    const resp = (state) => () => Promise.resolve({
        ok: true, json: () => Promise.resolve({ success: true, state, results: [], candidates: [] }),
    });

    test('执行机上没有调试中的技能 → 收起、取消勾选、清掉记住的 open', async () => {
        const storage = makeStorage({ wa_debug_ui: JSON.stringify({ open: true, branch: '79579/scc' }) });
        const d = makeBox();
        const { run } = loadSync({ ...d, storage, fetchImpl: resp({}) });
        await run(6, d.cb);

        expect(d.cb.checked).toBe(false);
        expect(d.body.style.display).toBe('none');
        const saved = JSON.parse(storage.getItem('wa_debug_ui'));
        expect(saved.open).toBe(false);
        // 分支名保留
        expect(saved.branch).toBe('79579/scc');
    });

    test('有技能在调试 → 保持/改回展开，并显示调试中列表', async () => {
        const d = makeBox();
        d.cb.checked = false;   // 即使渲染时是收起的，事实有调试也要展开
        const { run } = loadSync({
            ...d,
            fetchImpl: resp({ 'env-ops': { branch: '79579/scc', commit: 'abc1234' } }),
        });
        await run(6, d.cb);

        expect(d.cb.checked).toBe(true);
        expect(d.body.style.display).toBe('block');
        expect(d.stateEl.textContent).toContain('env-ops');
        expect(d.stateEl.textContent).toContain('abc1234');
    });

    test('查询失败不动面板（不能因网络抖动把正在调试的面板收起）', async () => {
        const d = makeBox();
        const { run } = loadSync({ ...d, fetchImpl: () => Promise.reject(new Error('down')) });
        await run(6, d.cb);
        expect(d.cb.checked).toBe(true);
        expect(d.body.style.display).toBe('block');
    });
});

/**
 * 使用场景：服务端只存一份（scope_tags_json），页面只缓存本次渲染值。
 * 这里验证缓存层的读写和按工作区隔离，不再涉及 localStorage。
 */
describe('技能部署：使用场景（标签）的页面缓存', () => {
    function loadScopeHelpers() {
        const code = [
            `const waScopeCache = {};`,
            fnSource('waScopeTags'),
            fnSource('waSetScopeTags'),
            fnSource('waAllTags'),
            fnSource('waScopeChips'),
            fnSource('waScopeQuery'),
            ';({ waScopeTags, waSetScopeTags, waAllTags, waScopeChips, waScopeQuery, waScopeCache });',
        ].join('\n');
        return vm.runInNewContext(code, { encodeURIComponent });
    }

    test('waAllTags 按首次出现顺序去重', () => {
        const h = loadScopeHelpers();
        expect(h.waAllTags({
            items: [
                { slug: 'a', tags: ['巡检', '运维'] },
                { slug: 'b', tags: ['运维', '知识库'] },
                { slug: 'c', tags: [] },
            ],
        })).toEqual(['巡检', '运维', '知识库']);
        expect(h.waAllTags({})).toEqual([]);
    });

    test('场景选择按工作区隔离，只保留字符串', () => {
        const h = loadScopeHelpers();
        h.waSetScopeTags(7, ['巡检', '运维']);
        h.waSetScopeTags(8, ['知识库']);
        expect(h.waScopeTags(7)).toEqual(['巡检', '运维']);
        expect(h.waScopeTags(8)).toEqual(['知识库']);
        expect(h.waScopeTags(9)).toEqual([]);
        // 缓存里混进非字符串（例如旧数据）时忽略
        h.waScopeCache[10] = ['巡检', 1, '', null];
        expect(h.waScopeTags(10)).toEqual(['巡检']);
        expect(h.waScopeCache[11]).toBeUndefined();
    });

    test('模板里已删除的旧标签也要画出来，才能取消选择', () => {
        const h = loadScopeHelpers();
        expect(h.waScopeChips({ items: [{ tags: ['巡检'] }, { tags: ['运维'] }] }, ['运维', '旧标签']))
            .toEqual(['巡检', '运维', '旧标签']);
        expect(h.waScopeChips({}, ['旧标签'])).toEqual(['旧标签']);
    });

    test('waScopeQuery：没选返回空串，选了做 URL 编码', () => {
        const h = loadScopeHelpers();
        h.waSetScopeTags(1, []);
        expect(h.waScopeQuery(1)).toBe('');
        h.waSetScopeTags(1, ['巡检', 'a b']);
        expect(h.waScopeQuery(1)).toBe(`tags=${encodeURIComponent('巡检,a b')}`);
    });

    test('部署区把标签称为「能力使用场景」，不再出现「标签范围」', () => {
        expect(src).toContain('class="wa-scope-label">能力使用场景</span>');
        expect(src).not.toContain('>标签范围<');
        // 相关提示同步改口径，避免一半"标签"一半"使用场景"
        expect(src).toContain('未选使用场景 = 全部');
        expect(src).toContain('当前使用场景（${tags.join(\'、\')}）没有条目');
        expect(src).toContain('`使用场景 ${tags.join(\'、\')}`');
        expect(src).toContain('当前使用场景没有可调试的条目');
    });

    test('部署区渲染标签 chip；状态/安装/调试都带 tags 参数', () => {
        expect(src).toContain('class="wa-scope-tags"');
        expect(src).toContain('data-tag="${waEscAttr(t)}"');
        expect(src).toContain("qs.set('tags', scopeTags.join(','))");
        expect(src).toContain('/skill-status${scope ? `?${scope}` : \'\'}');
        expect(src).toContain("body: JSON.stringify({ slugs, branch, tags: waScopeTags(Number(id)) })");
    });
});

describe('技能组布局：条目行对齐、操作收进图标', () => {
    /**
     * 之前每个条目是一个 chip，里面挂「标签」「改为插件」「×」三个文字按钮，
     * 11 个技能在窄容器里排成参差的四行，既看不出类型也扫不到标签。
     * 现在改成一行一条目的网格列表：类型徽标定宽、名字占满、标签最多两个。
     */
    const css = fs.readFileSync(
        path.join(__dirname, '../../Web_UI/css/pages.css'), 'utf8');

    test('条目改成行式列表，不再是散落的 chip', () => {
        expect(src).toContain('class="wa-skill-list"');
        expect(src).toContain('class="wa-skill-row"');
        expect(src).not.toContain('class="wa-skill-chip"');
    });

    test('标题行给出技能/插件数量汇总，没有插件时不写 "0 个插件"', () => {
        expect(src).toContain('class="wa-group-count"');
        expect(src).toContain('${skillCount} 个技能');
        expect(src).toContain('pluginCount ? ` · ${pluginCount} 个插件` : \'\'');
    });

    test('类型切换做成可点的类型徽标，不再单独挂一个文字按钮', () => {
        expect(src).toContain(
            'class="wa-type ${isPlugin ? \'is-plugin\' : \'is-skill\'} is-editable"');
        expect(src).toContain('onclick="toggleWorkspaceItemType(this)"');
        // 旧按钮文案已去掉（现在靠徽标本身切换）
        expect(src).not.toContain('改为插件</button>');
    });

    test('不可维护时类型只读，且不渲染编辑/移除图标', () => {
        // typeEl 三元的只读分支是 <span>，tools 直接为空字符串
        expect(src).toContain(': `<span class="wa-type ${isPlugin ? \'is-plugin\' : \'is-skill\'}"');
        expect(src).toMatch(/const tools = canModify\s*\n\s*\? `<span class="wa-skill-tools">/);
        expect(src).toContain('</span>` : \'\';');
    });

    test('标签最多显示两个，其余折叠成 +N，完整列表放 title', () => {
        expect(src).toContain('const shown = tags.slice(0, 2);');
        expect(src).toContain('class="wa-tag wa-tag-more"');
        expect(src).toContain('title="${waEscAttr(tags.join(\'、\'))}"');
    });

    test('编辑/移除收成图标按钮，不再有文字按钮', () => {
        expect(src).toContain('class="wa-icon-btn"');
        expect(src).toContain('class="wa-icon-btn wa-skill-remove"');
        expect(src).toContain('title="设置使用场景（说明它用在哪里）"');
        expect(src).toContain('title="从能力组移除"');
        expect(src).not.toContain('>编辑标签</button>');
        expect(src).not.toContain('>移除</button>');
    });

    test('动作处理器按行定位，不再依赖 chip 类名', () => {
        for (const name of ['editWorkspaceSkillTags', 'toggleWorkspaceItemType']) {
            expect(fnSource(name)).toContain("closest('.wa-skill-row')");
        }
    });

    test('布局靠多列网格 + 悬停提亮，不靠内联样式硬排', () => {
        // 两列以上：minmax(300px, 1fr) 在 900px 容器里正好两列
        expect(css).toMatch(/\.wa-skill-list\{[\s\S]*?display:grid/);
        expect(css).toMatch(/grid-template-columns:repeat\(auto-fill,minmax\(300px,1fr\)\)/);
        expect(css).toMatch(/\.wa-skill-row\{[\s\S]*?display:flex/);
        // 图标常驻但压暗，行悬停或键盘聚焦才提亮
        expect(css).toMatch(/\.wa-skill-tools\{[\s\S]*?opacity:\.35/);
        expect(css).toContain('.wa-skill-row:hover .wa-skill-tools');
        expect(css).toContain('.wa-skill-row:focus-within .wa-skill-tools');
    });
});

describe('自动更新与调试模式互斥', () => {
    test('自动更新开启时只锁拉取分支，不锁面板本身', () => {
        const fn = fnSource('waDebugPanelHtml');
        expect(fn).toContain('auto_update_enabled');
        expect(fn).not.toContain("autoOn ? 'disabled' : ''");
        expect(fn).toContain('可查看/恢复正式版');
        expect(fn).toContain('waDebugNeedsAutoOff(');
        expect(fn).toContain('关闭后再拉取');
        const blocked = fnSource('waDebugNeedsAutoOff');
        expect(blocked).toContain('showToast');
        expect(blocked).toContain('waOpenAutoUpdateDialog');
    });

    test('自动更新弹窗读配置、写配置都走 /auto-update', () => {
        const open = fnSource('waOpenAutoUpdateDialog');
        expect(open).toContain('/auto-update');
        expect(open).toContain('limits');
        expect(open).toContain('与调试模式互斥');
        expect(open).toContain('全部能力');
        const save = fnSource('waSaveAutoUpdate');
        expect(save).toContain("method: 'PUT'");
        expect(save).toContain('/auto-update');
    });

    test('自动更新/折叠样式存在且复用主题色', () => {
        const css = fs.readFileSync(
            path.join(__dirname, '../../Web_UI/css/pages.css'), 'utf8');
        expect(css).toMatch(/\.wa-auto-btn\.is-on\{/);
        expect(css).toMatch(/\.wa-auto-btn\.is-paused\{/);
        expect(css).toMatch(/\.wa-skill-detail\{/);
        // 明细行不能用 space-between 把能力和版本甩到两端
        expect(css).not.toContain('.wa-skill-detail li{display:flex;justify-content:space-between');
        expect(css).toContain('.wa-skill-detail li{display:flex;align-items:baseline');
        expect(css).toMatch(/details\.wa-fold>summary/);
    });
});
