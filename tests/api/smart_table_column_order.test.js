'use strict';

const { SmartTable } = require('../../Web_UI/common/smart-table');

const COLUMNS = [
    { key: 'a', label: 'A' },
    { key: 'b', label: 'B' },
    { key: 'c', label: 'C' },
    { key: 'd', label: 'D' },
];

function makeTable(extra) {
    return new SmartTable(Object.assign({
        containerId: 'st-test',
        columns: COLUMNS.map(c => Object.assign({}, c)),
    }, extra));
}

beforeEach(() => {
    // smart-table 依赖浏览器全局；render 找不到容器会直接返回，不影响列计算
    global.window = global;
    global.document = { getElementById: () => null, addEventListener: () => {} };
    const store = new Map();
    global.localStorage = {
        getItem: k => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, v),
    };
});

test('隐藏再显示，列回到原位置而不是末尾', () => {
    const t = makeTable();
    expect(t._visibleColumns).toEqual(['a', 'b', 'c', 'd']);

    t.toggleColumnVisibility('b', false);
    expect(t._visibleColumns).toEqual(['a', 'c', 'd']);

    t.toggleColumnVisibility('b', true);
    expect(t._visibleColumns).toEqual(['a', 'b', 'c', 'd']);
});

test('恢复本地偏好时按 columns 定义顺序归一', () => {
    global.localStorage.setItem('col-order', JSON.stringify({
        visible: ['d', 'b', 'a', 'c'],
        known: ['a', 'b', 'c', 'd'],
    }));
    const t = makeTable({ containerId: 'st-test-2', storageKey: 'col-order' });
    expect(t._visibleColumns).toEqual(['a', 'b', 'c', 'd']);
});
