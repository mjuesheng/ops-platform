/**
 * SmartTable 分页大小状态恢复。
 *
 * 背景：pageSize 随筛选/排序一起持久化在 <storageKey>_state 里。旧版本或其他页面
 * 可能留下不在下拉选项中的值（如 10），恢复后 <select> 找不到匹配 option 会回退
 * 显示第一个选项，导致「下拉写着 20 条/页，实际只渲染 10 条，页脚写显示 1-10 条」。
 */
const { SmartTable } = require('../../Web_UI/common/smart-table');

const KEY = 'th_test_state';
const store = {};

beforeEach(() => {
    Object.keys(store).forEach(k => delete store[k]);
    // 构造函数会把自己挂到 window[uid] 供 onclick 使用；Node 里给个最小桩。
    global.window = global.window || {};
    global.localStorage = {
        getItem: k => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: k => { delete store[k]; },
    };
    // 把状态塞进 localStorage，构造时即被 _restoreState 读取
    global.localStorage.setItem(KEY, JSON.stringify({ pageSize: 10 }));
});

function make() {
    return new SmartTable({
        containerId: 'none',
        columns: [{ key: 'a', label: 'A' }],
        data: [],
        pageSize: 20,
        pageSizeOptions: [20, 50, 100, 200],
        storageKey: 'th_test',
        persistState: true,
    });
}

const saved = () => JSON.parse(global.localStorage.getItem(KEY));

describe('SmartTable 构造参数 pageSize 校验', () => {
    test('pageSize 不在选项里时纠正到第一个选项（不是保留非法值）', () => {
        // 复现运维详情异常表：写死 pageSize=10，未给 pageSizeOptions，
        // 下拉用默认 [20,50,100,200] → 显示 20 却按 10 切片。
        global.localStorage.removeItem(KEY);
        const t = new SmartTable({
            containerId: 'none',
            columns: [{ key: 'a', label: 'A' }],
            data: [],
            pageSize: 10,
            storageKey: 'th_test2',
            persistState: true,
        });
        expect(t.pageSize).toBe(20);
        expect(t.pageSizeOptions).toContain(t.pageSize);
    });

    test('合法 pageSize 原样保留', () => {
        global.localStorage.removeItem(KEY);
        const t = new SmartTable({
            containerId: 'none', columns: [{ key: 'a', label: 'A' }], data: [],
            pageSize: 50, pageSizeOptions: [20, 50, 100, 200, 500],
            storageKey: 'th_test3', persistState: true,
        });
        expect(t.pageSize).toBe(50);
    });
});

describe('SmartTable pageSize 恢复', () => {
    test('持久化里的非法值 10 回落到默认 20，并写回存储把脏值改掉', () => {
        expect(make().pageSize).toBe(20);
        expect(saved().pageSize).toBe(20);   // 存储里不再是 10
    });

    test('写回时不会改动同一份状态里的其他字段', () => {
        global.localStorage.setItem(KEY, JSON.stringify({
            pageSize: 10, currentPage: 3, textSearch: 'abc',
            columnFilters: { status: ['completed'] }, sortColumn: 'bug', sortDirection: 'desc',
        }));
        const t = make();
        expect(t.pageSize).toBe(20);
        const s = saved();
        expect(s.pageSize).toBe(20);
        expect(s.currentPage).toBe(3);
        expect(s.textSearch).toBe('abc');
        expect(s.columnFilters).toEqual({ status: ['completed'] });
        expect(s.sortColumn).toBe('bug');
        expect(s.sortDirection).toBe('desc');
    });

    test('持久化里的合法值会被采纳', () => {
        global.localStorage.setItem(KEY, JSON.stringify({ pageSize: 50 }));
        expect(make().pageSize).toBe(50);
    });

    test('持久化里是字符串或负数时同样修正为默认值', () => {
        global.localStorage.setItem(KEY, JSON.stringify({ pageSize: '20' }));
        expect(make().pageSize).toBe(20);
        expect(saved().pageSize).toBe(20);
        global.localStorage.setItem(KEY, JSON.stringify({ pageSize: -5 }));
        expect(make().pageSize).toBe(20);
        expect(saved().pageSize).toBe(20);
    });

    test('没有持久化状态时用构造默认值', () => {
        global.localStorage.removeItem(KEY);
        expect(make().pageSize).toBe(20);
    });
});

/**
 * 越界页码恢复。
 *
 * 背景：currentPage 也随状态持久化。用户上次在第 5 页，之后数据变少（39 条只剩 2 页），
 * 恢复出来的 currentPage=5 越界。原实现先把页码改回 1，但 start 在改之前就算好了，
 * 于是表体仍是 slice(越界 start) 的空数组——分页写 "1 / 2"、左下角写 "共 39 条"，
 * 表格却是空的（用户反馈的现象）。
 */
describe('SmartTable 越界页码恢复', () => {
    function fakeContainer() {
        return {
            innerHTML: '', style: {}, addEventListener() {},
            querySelector: () => null, querySelectorAll: () => [],
        };
    }

    function tableWith(data, state) {
        store['th_test_state'] = JSON.stringify(state);
        global.document = {
            getElementById: () => fakeContainer(),
            // render 末尾会注册全局 click（关闭列选择器等），兼容处理
            addEventListener() {},
            removeEventListener() {},
            body: { appendChild() {}, removeChild() {} },
            createElement: () => fakeContainer(),
        };
        return new SmartTable({
            containerId: 'th-table-container',
            columns: [{ key: 'id', label: 'ID' }],
            data,
            pageSize: 20,
            pageSizeOptions: [20, 50, 100, 200],
            storageKey: 'th_test',
            persistState: true,
            renderCell: (row) => `<td>${row.id}</td>`,
        });
    }

    test('页码越界时回到第一页并渲染出第一页数据（不是空表）', () => {
        const data = Array.from({ length: 39 }, (_, i) => ({ id: i + 1 }));
        const t = tableWith(data, { currentPage: 5, pageSize: 20 });
        t.render();
        expect(t.currentPage).toBe(1);
        // 关键：表体不能是空数组
        expect(t._currentPageRows.length).toBe(20);
        expect(t._currentPageRows[0].id).toBe(1);
    });

    test('页码恰好在末页时正常渲染该页', () => {
        const data = Array.from({ length: 39 }, (_, i) => ({ id: i + 1 }));
        const t = tableWith(data, { currentPage: 2, pageSize: 20 });
        t.render();
        expect(t.currentPage).toBe(2);
        expect(t._currentPageRows.length).toBe(19);
        expect(t._currentPageRows[0].id).toBe(21);
    });

    test('筛选后数据变少导致页码越界，同样回到第一页且有数据', () => {
        // 上次筛出很多条停在第 3 页，这次筛选只剩 5 条 → 第 3 页越界
        const data = Array.from({ length: 5 }, (_, i) => ({ id: i + 1 }));
        const t = tableWith(data, { currentPage: 3, pageSize: 20 });
        t.render();
        expect(t.currentPage).toBe(1);
        expect(t._currentPageRows.length).toBe(5);
    });
});
