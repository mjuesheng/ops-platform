'use strict';

/**
 * CSC-Codex 运行时会话左栏：批量操作、父子联动、折叠。
 *
 * 对应的用户反馈：
 *  1. 勾选框平时不显示，点「批量操作」后才出现；
 *  2. 父会话勾选后子会话强制勾选；父会话没勾时子会话才能单独选/取消；
 *  3. 子会话默认收起，收起时也不要写"点击 ▾ 展开"（那个图标会被当成可点的按钮）。
 *
 * 仍按 experience_library_ui.test.js 的办法：vm 抽前端源码片段执行，
 * 用假的 document 接住渲染结果，不依赖浏览器。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC_PATH = path.join(__dirname, '../../Web_UI/pages/ai-chat.js');
const SRC = fs.readFileSync(SRC_PATH, 'utf8');
const APP_HTML = fs.readFileSync(path.join(__dirname, '../../Web_UI/app.html'), 'utf8');

/** 抽取一个具名函数声明（按花括号配平）。 */
function extractFunction(name) {
    let start = SRC.indexOf(`async function ${name}(`);
    if (start < 0) start = SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`函数未找到: ${name}`);
    let i = SRC.indexOf('{', start);
    let depth = 0;
    for (; i < SRC.length; i++) {
        if (SRC[i] === '{') depth++;
        else if (SRC[i] === '}') {
            depth--;
            if (depth === 0) return SRC.slice(start, i + 1);
        }
    }
    throw new Error(`函数未闭合: ${name}`);
}

const FUNCS = [
    'aichatEsc', 'aichatSessionCid', 'aichatSessionTitle', 'aichatSessionActiveAt',
    'aichatSessionMatchesQuery', 'aichatFilterGroups', 'aichatFilteredSessions',
    'aichatOnSessionSearch', 'aichatClearSessionSearch',
    'aichatOrderSessions', 'aichatGroupSessions', 'aichatChildLabel',
    'aichatSessionRowHtml', 'aichatRenderSessions', 'aichatToggleChildren',
    'aichatToggleBatchMode', 'aichatParentIdOf', 'aichatParentSelected', 'aichatChildrenOf',
    'aichatTogglePick', 'aichatToggleSelectAll', 'aichatUpdateBatchCount',
];

function fakeEl(extra = {}) {
    const classes = new Set();
    return {
        classList: {
            toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); },
            contains: c => classes.has(c),
        },
        _classes: classes,
        hidden: false,
        textContent: '',
        ...extra,
    };
}

/** 假 DOM：只实现渲染与计数用到的那几个节点。 */
function makeDom() {
    const list = { innerHTML: '' };
    const count = { textContent: '' };
    const all = { checked: false, indeterminate: false };
    const exec = fakeEl({ disabled: true, textContent: '删除所选' });
    const toggle = fakeEl({ textContent: '批量操作' });
    const bar = fakeEl({ hidden: true });
    const byId = {
        'aichat-session-list': list,
        'aichat-batch-count': count,
        'aichat-batch-all': all,
        'aichat-batch-toggle': toggle,
        'aichat-batch-bar': bar,
    };
    return {
        list, count, all, exec, toggle, bar,
        document: {
            getElementById: id => byId[id] || null,
            querySelector: sel => (sel === '.rt-batch-exec' ? exec : null),
        },
    };
}

/** 跑一段前端源码，暴露需要断言的函数和内部状态。 */
function harness(sessions = []) {
    const dom = makeDom();
    const body = `
        const aichatBatchSelected = new Set();
        const aichatExpandedParents = new Set();
        const aichatLiveStates = new Map();
        let aichatBatchMode = false;
        let aichatCurrentCid = null;
        let aichatSessions = ${JSON.stringify(sessions)};
        let aichatSessionQuery = '';
        let aichatSessionsDirectory = '';
        let aichatPinnedCid = null;
        ${FUNCS.map(extractFunction).join('\n')}
        ({
            row: aichatSessionRowHtml,
            render: aichatRenderSessions,
            toggleChildren: aichatToggleChildren,
            toggleMode: aichatToggleBatchMode,
            togglePick: aichatTogglePick,
            selectAll: aichatToggleSelectAll,
            updateCount: aichatUpdateBatchCount,
            get selected() { return aichatBatchSelected; },
            get expanded() { return aichatExpandedParents; },
            isBatchMode() { return aichatBatchMode; },
            setSessions(list) { aichatSessions = list; },
            setCurrent(cid) { aichatCurrentCid = cid; },
            search(q) { aichatOnSessionSearch(q); },
            clear() { aichatClearSessionSearch(); },
            filtered() { return aichatFilteredSessions(); },
            get query() { return aichatSessionQuery; },
        })
    `;
    const sandbox = { console, document: dom.document };
    vm.createContext(sandbox);
    const api = vm.runInContext(body, sandbox);
    return { ...api, dom };
}

const PARENT = { id: 'p1', title: '198.51.100.12 巡检', state: 'stopped' };
const CHILD = {
    id: 'c1', parentID: 'p1',
    title: '【子 Session 1】请分析稳定性问题，输出报告',
    state: 'stopped',
};
const CHILD2 = { id: 'c2', parentID: 'p1', title: '【子 Session 2】复核', state: 'stopped' };
const LONE = { id: 'p2', title: '另一个主会话', state: 'stopped' };

/** 模拟点一次勾选框：el.checked 是用户操作后的新值。 */
function clickPick(h, cid, checked) {
    const el = { checked, dataset: { cid } };
    h.togglePick(el);
    return el;
}

describe('折叠按钮与子会话缩进（aichatSessionRowHtml）', () => {
    test('主会话收起时：折叠按钮带 is-collapsed，并提示子会话条数', () => {
        const h = harness();
        const html = h.row({ id: 'p1', title: '父会话' }, 0, 2, false);
        expect(html).toContain('class="rt-session-fold is-collapsed"');
        expect(html).toContain('2 个子会话');
        expect(html).toContain('title="展开子会话"');
    });

    test('收起提示不再写"点击 ▾ 展开"（图标会被误当成按钮）', () => {
        const h = harness();
        const html = h.row({ id: 'p1', title: '父会话' }, 0, 1, false);
        expect(html).not.toContain('点击');
        expect(html).toContain('1 个子会话');
    });

    test('主会话展开时：按钮不带 is-collapsed，也不再显示子会话条数', () => {
        const h = harness();
        const html = h.row({ id: 'p1', title: '父会话' }, 0, 2, true);
        expect(html).toContain('class="rt-session-fold"');
        expect(html).not.toContain('rt-session-fold is-collapsed');
        expect(html).not.toContain('个子会话');
        expect(html).toContain('title="收起子会话"');
    });

    test('没有子会话的主会话：不留折叠按钮，也不占位', () => {
        const h = harness();
        const html = h.row({ id: 'p9', title: '单独会话' }, 0, 0, false);
        expect(html).not.toContain('rt-session-fold');
        expect(html).not.toContain('rt-session-spacer');
    });

    test('子会话：标记 is-child + 同宽占位，不再有折叠按钮', () => {
        const h = harness();
        const html = h.row(CHILD, 1);
        expect(html).toContain('rt-session-item is-child');
        expect(html).toContain('rt-session-spacer');
        expect(html).not.toContain('rt-session-fold');
        expect(html).toContain('rt-session-tag');
    });
});

describe('勾选框只在批量操作时出现', () => {
    test('默认不在批量态：行里没有勾选框，操作栏隐藏', () => {
        const h = harness([PARENT]);
        h.render();
        expect(h.isBatchMode()).toBe(false);
        expect(h.row(PARENT, 0, 0, false)).not.toContain('rt-session-pick');
        expect(h.dom.bar.hidden).toBe(true);
        expect(h.dom.toggle.textContent).toBe('批量操作');
    });

    test('点「批量操作」：勾选框出现、操作栏展开、按钮变成「退出批量」', () => {
        const h = harness([PARENT]);
        h.toggleMode();
        expect(h.isBatchMode()).toBe(true);
        expect(h.dom.bar.hidden).toBe(false);
        expect(h.dom.toggle.textContent).toBe('退出批量');
        expect(h.dom.toggle._classes.has('is-on')).toBe(true);
        expect(h.dom.list.innerHTML).toContain('rt-session-pick');
        // 选择态下不显示单条删除，避免两个删除入口点错
        expect(h.dom.list.innerHTML).not.toContain('rt-session-del');
    });

    test('退出批量：勾选框消失、选中清空、操作栏收起', () => {
        const h = harness([PARENT]);
        h.toggleMode();
        clickPick(h, 'p1', true);
        h.toggleMode(false);
        expect(h.isBatchMode()).toBe(false);
        expect(h.selected.size).toBe(0);
        expect(h.dom.bar.hidden).toBe(true);
        expect(h.dom.toggle.textContent).toBe('批量操作');
    });

    test('非批量态下渲染出来的行没有勾选框，但单条删除按钮在', () => {
        const h = harness([PARENT]);
        h.render();
        expect(h.dom.list.innerHTML).toContain('rt-session-del');
        expect(h.dom.list.innerHTML).not.toContain('rt-session-pick');
    });
});

describe('父会话与子会话联动', () => {
    test('勾父会话 → 子会话全部勾上并锁定', () => {
        const h = harness([PARENT, CHILD, CHILD2, LONE]);
        h.toggleMode();
        clickPick(h, 'p1', true);
        expect([...h.selected].sort()).toEqual(['c1', 'c2', 'p1']);
        expect(h.dom.count.textContent).toBe('已选 3 项');
        // 子行默认收起，展开后才有 DOM 可以查
        h.toggleChildren('p1');
        const html = h.dom.list.innerHTML;
        // 子行的勾选框同时带 checked 和 disabled
        const childPicks = html.match(/<input type="checkbox" class="rt-session-pick" checked disabled/g) || [];
        expect(childPicks).toHaveLength(2);
        expect(html).toContain('已随父会话选中');
    });

    test('父已勾选时，子会话不能单独取消', () => {
        const h = harness([PARENT, CHILD]);
        h.toggleMode();
        clickPick(h, 'p1', true);
        const el = clickPick(h, 'c1', false);
        // 被拦下：勾选态保持，集合里还在
        expect(el.checked).toBe(true);
        expect(h.selected.has('c1')).toBe(true);
        expect(h.selected.has('p1')).toBe(true);
    });

    test('取消父会话 → 子会话一起放开', () => {
        const h = harness([PARENT, CHILD, CHILD2]);
        h.toggleMode();
        clickPick(h, 'p1', true);
        clickPick(h, 'p1', false);
        expect(h.selected.size).toBe(0);
        expect(h.dom.count.textContent).toBe('已选 0 项');
        expect(h.dom.exec.disabled).toBe(true);
    });

    test('父会话没勾时，子会话可以单独勾选/取消', () => {
        const h = harness([PARENT, CHILD]);
        h.toggleMode();
        clickPick(h, 'c1', true);
        expect([...h.selected]).toEqual(['c1']);
        expect(h.selected.has('p1')).toBe(false);
        // 子会话单独勾选不反过来带动父会话
        expect(h.dom.count.textContent).toBe('已选 1 项');
        clickPick(h, 'c1', false);
        expect(h.selected.size).toBe(0);
    });

    test('列表刷新后新出现的子会话自动跟父会话一起选中', () => {
        const h = harness([PARENT, CHILD]);
        h.toggleMode();
        clickPick(h, 'p1', true);
        h.setSessions([PARENT, CHILD, { ...CHILD2 }]);
        h.render();
        expect([...h.selected].sort()).toEqual(['c1', 'c2', 'p1']);
        expect(h.dom.count.textContent).toBe('已选 3 项');
    });

    test('全选按数据选，收起的子会话也算进去', () => {
        const h = harness([PARENT, CHILD, CHILD2, LONE]);
        h.toggleMode();
        h.selectAll(true);
        expect([...h.selected].sort()).toEqual(['c1', 'c2', 'p1', 'p2']);
        expect(h.dom.count.textContent).toBe('已选 4 项');
        expect(h.dom.exec.disabled).toBe(false);
        expect(h.dom.all.checked).toBe(true);
    });

    test('取消全选 → 计数归零、删除按钮回到禁用', () => {
        const h = harness([PARENT, CHILD, LONE]);
        h.toggleMode();
        h.selectAll(true);
        h.selectAll(false);
        expect(h.selected.size).toBe(0);
        expect(h.dom.count.textContent).toBe('已选 0 项');
        expect(h.dom.exec.disabled).toBe(true);
        expect(h.dom.all.checked).toBe(false);
    });

    test('只勾部分时全选框为半选', () => {
        const h = harness([PARENT, LONE]);
        h.toggleMode();
        clickPick(h, 'p1', true);
        expect(h.dom.all.checked).toBe(false);
        expect(h.dom.all.indeterminate).toBe(true);
        expect(h.dom.exec.disabled).toBe(false);
    });

    test('列表清空后计数归零，不留"已选 N 项"的假象', () => {
        const h = harness([]);
        h.toggleMode();
        h.selected.add('ghost');
        h.render();
        expect(h.selected.size).toBe(0);
        expect(h.dom.count.textContent).toBe('已选 0 项');
        expect(h.dom.exec.disabled).toBe(true);
    });
});

describe('默认收起（aichatRenderSessions）', () => {
    test('有子会话时默认不渲染子行，只留条数提示', () => {
        const h = harness([PARENT, CHILD]);
        h.render();
        const html = h.dom.list.innerHTML;
        expect(html).toContain('rt-session-children is-collapsed');
        expect(html).toContain('198.51.100.12 巡检');
        expect(html).toContain('1 个子会话');
        expect(html).not.toContain('请分析稳定性问题');
    });

    test('展开后子行出现', () => {
        const h = harness([PARENT, CHILD]);
        h.toggleChildren('p1');
        const html = h.dom.list.innerHTML;
        expect(h.expanded.has('p1')).toBe(true);
        expect(html).not.toContain('rt-session-children is-collapsed');
        expect(html).toContain('请分析稳定性问题');
        expect(html).toContain('rt-session-item is-child');
    });

    test('再点一次收起', () => {
        const h = harness([PARENT, CHILD]);
        h.toggleChildren('p1');
        h.toggleChildren('p1');
        expect(h.expanded.has('p1')).toBe(false);
        expect(h.dom.list.innerHTML).toContain('rt-session-children is-collapsed');
    });

    test('正在看的子会话所在组强制展开，否则选中的那条会看不见', () => {
        const h = harness([PARENT, CHILD]);
        h.setCurrent('c1');
        h.render();
        const html = h.dom.list.innerHTML;
        expect(html).not.toContain('rt-session-children is-collapsed');
        expect(html).toContain('请分析稳定性问题');
        expect(html).toContain('rt-session-item is-active');
    });
});

describe('左栏结构（app.html）', () => {
    test('有「批量操作」开关，操作栏初始隐藏', () => {
        const toggle = APP_HTML.match(/<button[^>]*id="aichat-batch-toggle"[^>]*>([^<]*)</);
        expect(toggle).not.toBeNull();
        expect(toggle[1].trim()).toBe('批量操作');
        const bar = APP_HTML.match(/<div id="aichat-batch-bar"[^>]*>/);
        expect(bar).not.toBeNull();
        expect(bar[0]).toContain('hidden');
    });

    test('删除按钮初始禁用，措辞是"删除所选"', () => {
        expect(APP_HTML).toContain('id="aichat-batch-count"');
        expect(APP_HTML).toContain('id="aichat-batch-all"');
        const exec = APP_HTML.match(/<button[^>]*class="btn btn-danger rt-batch-exec"[^>]*>([^<]*)</);
        expect(exec).not.toBeNull();
        expect(exec[0]).toContain('disabled');
        expect(exec[1].trim()).toBe('删除所选');
    });
});

describe('会话标题悬停看全称', () => {
    test('主会话与子会话的标题都带 title 属性', () => {
        const h = harness();
        const parent = h.row({ id: 'p1', title: '198.51.100.12 2026-11-10 14:00 综合巡检' }, 0, 1, false);
        expect(parent).toContain('class="rt-session-title" title="198.51.100.12 2026-11-10 14:00 综合巡检"');
        // 悬停提示用原始标题（含【子 Session N】前缀），行内文字才去掉前缀
        const child = h.row({ id: 'c1', parentID: 'p1', title: '【子 Session 1】请分析稳定性问题并输出报告' }, 1);
        expect(child).toContain('title="【子 Session 1】请分析稳定性问题并输出报告"');
    });

    test('显示文本可以截断，但 title 必须是完整标题', () => {
        const h = harness();
        const long = '【子 Session 1】请分析本次巡检中稳定性相关的异常项，并输出可执行的处理建议，'
            + '同时说明每一项的优先级和影响范围，最后给出一份可以直接照着做的操作清单。';
        const html = h.row({ id: 'c1', parentID: 'p1', title: long }, 1);
        // title 属性里是原始全文，行内才截断
        expect(html).toContain(`title="${long}"`);
        // 行内文字仍是截断版（40 字 + 省略号）
        expect(html).toContain('…');
    });

    test('标题里的引号被转义，不会把属性截断', () => {
        const h = harness();
        const html = h.row({ id: 'p1', title: '他说"重启一下"' }, 0, 0, false);
        expect(html).toContain('title="他说&quot;重启一下&quot;"');
        expect(html).not.toContain('title="他说"重启一下""');
    });
});

describe('左栏宽度拖拽（aichatInitSidebarResize）', () => {
    const RESIZE_FUNCS = [
        'aichatSetSidebarWidth', 'aichatSavedSidebarWidth',
        'aichatRememberSidebarWidth', 'aichatInitSidebarResize',
    ];
    // 模块级常量：函数体里用到，vm 里必须一并声明
    const RESIZE_CONSTS = SRC.split('\n')
        .filter(l => l.startsWith('const RT_SIDEBAR_'))
        .join('\n');
    const RESIZE_SRC = RESIZE_CONSTS + '\n' + RESIZE_FUNCS.map(extractFunction).join('\n');

    /** 带样式表和监听器记录的假元素 */
    function fakeNode(rects = {}) {
        const listeners = {};
        const vars = {};
        return {
            listeners, vars,
            _rect: { left: 0, width: 0, ...rects },
            getBoundingClientRect() { return this._rect; },
            style: {
                setProperty: (k, v) => { vars[k] = v; },
                removeProperty: k => { delete vars[k]; },
                getPropertyValue: k => vars[k] || '',
            },
            addEventListener(t, fn) { (listeners[t] = listeners[t] || []).push(fn); },
            fire(t, ev = {}) { (listeners[t] || []).forEach(fn => fn(ev)); },
            classList: { add() {}, remove() {} },
            _rtBound: false,
        };
    }

    function setup(saved) {
        const layout = fakeNode({ width: 1000 });
        const sidebar = fakeNode({ width: 240 });
        layout.querySelector = sel => (sel === '.rt-sidebar' ? sidebar : null);
        const handle = fakeNode();
        const docListeners = {};
        const store = {};
        if (saved != null) store['rt.sidebarWidth'] = String(saved);
        const document = {
            body: { classList: { add() {}, remove() {} } },
            querySelector: sel => (sel === '.rt-layout' ? layout : null),
            getElementById: id => (id === 'rt-resizer' ? handle : null),
            addEventListener(t, fn) { (docListeners[t] = docListeners[t] || []).push(fn); },
            removeEventListener(t, fn) {
                docListeners[t] = (docListeners[t] || []).filter(f => f !== fn);
            },
        };
        const localStorage = {
            getItem: k => (k in store ? store[k] : null),
            setItem: (k, v) => { store[k] = String(v); },
            removeItem: k => { delete store[k]; },
        };
        const sandbox = { document, localStorage, console };
        vm.createContext(sandbox);
        const init = vm.runInContext(`${RESIZE_SRC}; aichatInitSidebarResize`, sandbox);
        init();
        return {
            layout, sidebar, handle, docListeners, store, init,
            move(x) { for (const fn of docListeners.pointermove || []) fn({ clientX: x }); },
            up() { for (const fn of docListeners.pointerup || []) fn({}); },
            width() { return layout.vars['--rt-sidebar-w']; },
        };
    }

    test('初始化时套用上次保存的宽度', () => {
        const s = setup(320);
        expect(s.width()).toBe('320px');
    });

    test('没存过就用默认（不写变量，交给 CSS 的 240px）', () => {
        const s = setup(null);
        expect(s.width()).toBeUndefined();
    });

    test('拖动按位移计算，松手后存下来', () => {
        const s = setup(null);
        s.handle.fire('pointerdown', { button: 0, clientX: 500, preventDefault() {} });
        s.move(600);
        expect(s.width()).toBe('340px');
        s.up();
        expect(s.store['rt.sidebarWidth']).toBe('340');
        // 松手后移除 document 上的监听，不再吃全局鼠标事件
        expect((s.docListeners.pointermove || []).length).toBe(0);
        expect((s.docListeners.pointerup || []).length).toBe(0);
    });

    test('上限是布局宽度的 60%', () => {
        const s = setup(null);
        s.handle.fire('pointerdown', { button: 0, clientX: 500, preventDefault() {} });
        s.move(5000);
        expect(s.width()).toBe('600px');
    });

    test('下限 200px', () => {
        const s = setup(null);
        s.handle.fire('pointerdown', { button: 0, clientX: 500, preventDefault() {} });
        s.move(-2000);
        expect(s.width()).toBe('200px');
    });

    test('双击恢复默认并清掉存储', () => {
        const s = setup(360);
        s.handle.fire('dblclick', {});
        expect(s.width()).toBeUndefined();
        expect(s.store['rt.sidebarWidth']).toBeUndefined();
    });

    test('方向键微调 ±16px 并保存', () => {
        const s = setup(240);
        s.handle.fire('keydown', { key: 'ArrowRight', preventDefault() {} });
        expect(s.width()).toBe('256px');
        expect(s.store['rt.sidebarWidth']).toBe('256');
        s.handle.fire('keydown', { key: 'ArrowLeft', preventDefault() {} });
        expect(s.width()).toBe('240px');
    });

    test('非左键不触发拖拽', () => {
        const s = setup(null);
        s.handle.fire('pointerdown', { button: 2, clientX: 500, preventDefault() {} });
        s.move(700);
        expect(s.width()).toBeUndefined();
    });

    test('重复初始化不会重复绑定', () => {
        const s = setup(null);
        const before = s.handle.listeners.pointerdown.length;
        s.init();
        expect(s.handle.listeners.pointerdown.length).toBe(before);
    });
});

describe('布局结构（app.html）', () => {
    test('两栏之间有拖拽手柄，且有可访问性标注', () => {
        const resizer = APP_HTML.match(/<div id="rt-resizer"[^>]*>/);
        expect(resizer).not.toBeNull();
        expect(resizer[0]).toContain('role="separator"');
        expect(resizer[0]).toContain('tabindex="0"');
        expect(resizer[0]).toContain('title="拖动调整左栏宽度');
    });
});

describe('会话搜索', () => {
    test('搜索框接在新建按钮下面，支持 Esc 清空', () => {
        const input = APP_HTML.match(/<input id="aichat-session-search"[^>]*>/);
        expect(input).not.toBeNull();
        expect(input[0]).toContain('oninput="aichatOnSessionSearch(this.value)"');
        expect(input[0]).toContain("event.key==='Escape'");
        expect(input[0]).toContain('aichatClearSessionSearch()');
        expect(input[0]).toContain('搜索会话标题 / ID / 目录');
        // 放大镜图标和右侧清空按钮
        expect(APP_HTML).toContain('class="rt-search-icon"');
        expect(APP_HTML).toContain('class="rt-search-clear"');
    });

    test('搜索框在按钮下方、分组列表上方（分割线以上）', () => {
        const headStart = APP_HTML.indexOf('<div class="rt-sidebar-head">');
        const actionsAt = APP_HTML.indexOf('class="rt-sidebar-actions"');
        const searchAt = APP_HTML.indexOf('<div class="rt-session-search">');
        // search 自身的闭合 div 之后，紧跟的下一个 </div> 就是 head 的闭合
        const searchClose = APP_HTML.indexOf('</div>', searchAt);
        const headClose = APP_HTML.indexOf('</div>', searchClose + '</div>'.length);
        const batchBarAt = APP_HTML.indexOf('id="aichat-batch-bar"');
        expect(headStart).toBeGreaterThan(-1);
        expect(actionsAt).toBeGreaterThan(headStart);
        expect(searchAt).toBeGreaterThan(actionsAt);
        expect(headClose).toBeGreaterThan(searchAt);
        expect(headClose).toBeLessThan(batchBarAt);
    });

    test('清空搜索（Esc / 按钮）恢复全部会话', () => {
        const h = harness([PARENT, CHILD, LONE]);
        h.search('另一个');
        expect(h.filtered().map(s => s.id)).toEqual(['p2']);
        h.clear();
        expect(h.query).toBe('');
        expect(h.filtered().map(s => s.id).sort()).toEqual(['c1', 'p1', 'p2']);
    });

    test('按标题过滤：只留命中的会话', () => {
        const h = harness([PARENT, CHILD, LONE]);
        h.search('另一个');
        expect(h.filtered().map(s => s.id)).toEqual(['p2']);
        expect(h.dom.list.innerHTML).toContain('另一个主会话');
        expect(h.dom.list.innerHTML).not.toContain('198.51.100.12 巡检');
    });

    test('按会话 ID / 目录过滤', () => {
        const h = harness([{ ...PARENT, directory: '/root/ops-a' }, { ...LONE, directory: '/root/ops-b' }]);
        h.search('ops-b');
        expect(h.filtered().map(s => s.id)).toEqual(['p2']);
        h.search('p1');
        expect(h.filtered().map(s => s.id)).toEqual(['p1']);
    });

    test('父会话命中：整组保留，子会话照常显示', () => {
        const h = harness([PARENT, CHILD, LONE]);
        h.search('巡检');
        expect(h.dom.list.innerHTML).toContain('198.51.100.12 巡检');
        expect(h.dom.list.innerHTML).toContain('子 Session 1');
    });

    test('只有子会话命中：父会话保留并强制展开，命中项可见', () => {
        const h = harness([PARENT, CHILD, CHILD2, LONE]);
        h.search('复核');
        expect(h.dom.list.innerHTML).toContain('198.51.100.12 巡检');
        expect(h.dom.list.innerHTML).toContain('子 Session 2');
        expect(h.dom.list.innerHTML).not.toContain('子 Session 1');
        expect(h.dom.list.innerHTML).not.toContain('is-collapsed');
    });

    test('无匹配时给空状态提示', () => {
        const h = harness([PARENT, LONE]);
        h.search('zzz');
        expect(h.dom.list.innerHTML).toContain('没有匹配');
        expect(h.dom.list.innerHTML).toContain('zzz');
    });

    test('全选只选当前搜索命中的会话', () => {
        const h = harness([PARENT, CHILD, LONE]);
        h.search('另一个');
        h.selectAll(true);
        expect([...h.selected].sort()).toEqual(['p2']);
        h.search('');
        h.selectAll(true);
        expect([...h.selected].sort()).toEqual(['c1', 'p1', 'p2']);
    });
});
