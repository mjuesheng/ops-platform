'use strict';

/**
 * AI 运维列表「列定义」的回归测试（三件事一起守）。
 *
 * 一、去掉「产品」列
 *    产品已由顶部产品选择器限定，表里不用再重复一列。
 *    隐藏列偏好存在 localStorage，删列时必须升 storageKey（v5），
 *    否则老用户本地存着 product，会出现「勾了但没这列」的错位。
 *
 * 二、固定列
 *    旧 SmartTable 认列对象的 pinned === true；新实现改为 naive-ui NDataTable，
 *    固定列用 fixed: 'left' / 'right'（运维配置表已显式设置）。
 *    TH_COLUMNS 的 pinned 标记仍需保留（数据口径），AI 运维表列映射目前在
 *    OpsAiTab.vue columns computed 中未把 pinned 转为 fixed（仅靠 scroll-x
 *    横向滚动），此处断言模型标记与配置表固定列，并记录该实现差异。
 *
 * 三、表格宽度
 *    旧实现用 table-layout:fixed 按容器分配宽度；新实现按列显式 width +
 *    NDataTable scroll-x 横向滚动，宽度由 tableScrollWidth 按可见列累加。
 *    两列 chip 组按最小宽度加宽（verdict_counts≥236、review_status≥204）。
 *
 * P3 迁移：口径与列定义在 frontend/src/modules/ops/opsAiModel.ts，
 * 适配层在 opsAiTabModel.ts，渲染在 OpsAiTab.vue / OpsConfigTab.vue。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MODULE_DIR = path.join(__dirname, '../../frontend/src/modules/ops');
const AI_SRC = fs.readFileSync(path.join(MODULE_DIR, 'opsAiModel.ts'), 'utf8');
const TAB_MODEL_SRC = fs.readFileSync(path.join(MODULE_DIR, 'opsAiTabModel.ts'), 'utf8');
const TAB_SRC = fs.readFileSync(path.join(MODULE_DIR, 'OpsAiTab.vue'), 'utf8');
const CONFIG_SRC = fs.readFileSync(path.join(MODULE_DIR, 'OpsConfigTab.vue'), 'utf8');

function strip(src) {
    let js = require('module').stripTypeScriptTypes(src, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    return js;
}

function loadModels() {
    const sandbox = { console };
    vm.runInNewContext(
        `${strip(AI_SRC)}\n${strip(TAB_MODEL_SRC)}\n;__r = { TH_COLUMNS, TH_COLUMNS_DEFAULT, TH_VISIBLE_COLUMNS_KEY, normalizeVisibleColumns, loadVisibleColumns, saveVisibleColumns, visibleColumnDefs, tableColumnWidth, tableScrollWidth };`,
        sandbox,
    );
    return sandbox.__r;
}

const model = loadModels();
const COLS = model.TH_COLUMNS;

describe('AI 运维列表 · 去掉产品列', () => {
    test('TH_COLUMNS 里没有 product 列', () => {
        expect(COLS.map((c) => c.key)).not.toContain('product');
        expect(AI_SRC).not.toMatch(/key:\s*'product'/);
    });

    test('默认可见列里也没有 product', () => {
        expect(model.TH_COLUMNS_DEFAULT).not.toContain('product');
        expect(model.normalizeVisibleColumns(['test_status', 'product'])).not.toContain('product');
        expect(model.normalizeVisibleColumns(['product'])).toEqual([...model.TH_COLUMNS_DEFAULT]);
    });

    test('删列后 storageKey 已升版（否则老用户本地偏好错位）', () => {
        expect(model.TH_VISIBLE_COLUMNS_KEY).toBe('th_visible_columns_v5');
        expect(Number(String(model.TH_VISIBLE_COLUMNS_KEY).replace(/\D/g, ''))).toBeGreaterThanOrEqual(5);
        // 读写都消费该常量
        const store = new Map();
        const storage = {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => { store.set(k, String(v)); },
        };
        model.saveVisibleColumns(['test_status', 'actions'], storage);
        expect(JSON.parse(store.get('th_visible_columns_v5'))).toEqual(['test_status', 'actions']);
        expect(model.loadVisibleColumns(storage)).toEqual(['test_status', 'actions']);
        expect(model.loadVisibleColumns({ getItem: () => '[]' })).toEqual([...model.TH_COLUMNS_DEFAULT]);
    });
});

describe('AI 运维列表 · 固定列', () => {
    test('actions 列带 pinned: true（数据口径保留）', () => {
        const actions = COLS.find((c) => c.key === 'actions');
        expect(actions).toBeTruthy();
        expect(actions.pinned).toBe(true);
        expect(COLS.find((c) => c.key === 'test_status').pinned).toBe(true);
        // visibleColumnDefs 保留 pinned 字段
        expect(model.visibleColumnDefs(['actions'])[0].pinned).toBe(true);
    });

    test('运维配置表固定列：环境IP 靠左、操作列靠右（fixed）', () => {
        // 新实现改用 naive-ui NDataTable：固定列由 fixed 字段控制
        const colsStart = CONFIG_SRC.indexOf('const columns: DataTableColumns<OpsConfigRow> = [');
        expect(colsStart).toBeGreaterThan(-1);
        const block = CONFIG_SRC.slice(colsStart, CONFIG_SRC.indexOf('</script>', colsStart));
        const ipStart = block.indexOf("key: 'cluster_ip'");
        const actionsStart = block.indexOf("key: 'actions'");
        expect(ipStart).toBeGreaterThan(-1);
        expect(actionsStart).toBeGreaterThan(ipStart);
        expect(block.slice(ipStart, actionsStart)).toContain("fixed: 'left'");
        expect(block.slice(actionsStart)).toContain("fixed: 'right'");
    });

    test('AI 运维表列映射通过可见列定义生成并带显式宽度', () => {
        const start = TAB_SRC.indexOf('const columns = computed<DataTableColumns<TestclawResultRow>>');
        expect(start).toBeGreaterThan(-1);
        const block = TAB_SRC.slice(start, TAB_SRC.indexOf('function rowKey', start));
        expect(block).toContain('visibleColumnDefs(visibleColumns.value)');
        expect(block).toContain('width: tableColumnWidth(def.key, def.width)');
        expect(block).toContain('align: \'center\'');
        expect(block).toContain('sorter: Boolean(def.sortable)');
    });
});

describe('AI 运维列表 · 宽度与横向滚动', () => {
    test('默认可见列宽之和等于 tableScrollWidth，并传给 NDataTable :scroll-x', () => {
        const visible = model.TH_COLUMNS_DEFAULT;
        let sum = 0;
        for (const key of visible) {
            const def = COLS.find((c) => c.key === key);
            expect(def).toBeTruthy();
            expect(def.width).toBeGreaterThan(0);
            sum += model.tableColumnWidth(key, def.width);
        }
        expect(model.tableScrollWidth(visible)).toBe(sum);
        expect(model.tableScrollWidth(visible)).toBe(1126);
        expect(TAB_SRC).toContain('const scrollX = computed(() => tableScrollWidth(visibleColumns.value));');
        expect(TAB_SRC).toContain(':scroll-x="scrollX"');
        expect(TAB_SRC).toContain('<div id="th-table-container" class="aic-table-wrap">');
    });

    test('chip 列按最小宽度加宽，其它列沿用列定义宽度', () => {
        expect(model.tableColumnWidth('verdict_counts', 208)).toBe(236);
        expect(model.tableColumnWidth('review_status', 178)).toBe(204);
        expect(model.tableColumnWidth('cluster_ip', 122)).toBe(122);
        expect(model.tableColumnWidth('verdict_counts', 300)).toBe(300);
    });
});

describe('AI 运维列表 · 运维配置列序', () => {
    test('环境IP 是运维配置表第一列（固定左侧），不是旧字段 pinnedColumns', () => {
        const colsStart = CONFIG_SRC.indexOf('const columns: DataTableColumns<OpsConfigRow> = [');
        const block = CONFIG_SRC.slice(colsStart, CONFIG_SRC.indexOf("title: '使用者'", colsStart));
        expect(block).toContain("key: 'cluster_ip'");
        expect(block).toContain("fixed: 'left'");
        // 旧字段 pinnedColumns 会把列排到末尾
        expect(CONFIG_SRC).not.toMatch(/pinnedColumns:\s*\[\s*'cluster_ip'/);
        expect(CONFIG_SRC).not.toContain('pinnedLeftColumns');
    });

    test('运维配置的过滤条靠左，视图切换贴右', () => {
        expect(CONFIG_SRC).toContain('id="ops-overview-data-view-container"');
        expect(CONFIG_SRC).toContain('class="env-quick-filters"');
        expect(CONFIG_SRC).toContain('class="ops-config-list-head"');
        const viewSwitchCss = CONFIG_SRC.slice(
            CONFIG_SRC.indexOf('.ops-config-view-switch {'),
            CONFIG_SRC.indexOf('}', CONFIG_SRC.indexOf('.ops-config-view-switch {')) + 1,
        );
        expect(viewSwitchCss).toContain('margin-left: auto;');
    });
});
