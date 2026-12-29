'use strict';

/**
 * AI 运维历史（TH 表）上方的两个快捷开关：
 *   - 只看我的：operator（服务端映射 codex_employee_id）= 当前用户
 *   - 只看今天：report_time = 今天 ~ 今天
 *
 * 默认都开；表头里直接改「执行人 / 巡检时间」时，开关要跟着变，
 * 不能出现“开关还亮着、表格其实已经按别的条件过滤”的状态。
 *
 * P3 迁移：旧页面脚本的 thQuick* 逻辑已迁入
 * frontend/src/modules/ops/opsAiModel.ts（纯逻辑），页面接线在 OpsAiTab.vue；
 * SmartTable 插槽注入改为 OpsAiTab 的 `.aic-toolbar` 一行筛选条。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const MODEL_SRC = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/opsAiModel.ts'), 'utf8');
const TAB_MODEL_SRC = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/opsAiTabModel.ts'), 'utf8');
const TAB_SRC = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/OpsAiTab.vue'), 'utf8');
const BACKEND = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');

function loadModel() {
    let js = require('module').stripTypeScriptTypes(MODEL_SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    let tabJs = require('module').stripTypeScriptTypes(TAB_MODEL_SRC, { mode: 'transform' });
    tabJs = tabJs.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(
        `${js}\n${tabJs}\n;__r = {
            TH_QUICK_PREF_KEY, DEFAULT_QUICK_FILTER_PREF,
            loadQuickFilterPref, saveQuickFilterPref,
            quickMineValue, thQuickMineMatches, thQuickTodayMatches,
            applyQuickFilters, syncQuickFromFilters, legacyMaintainerNames,
            reportTimeValues, setReportTimeRange, TH_COLUMNS,
        };`,
        sandbox,
    );
    return sandbox.__r;
}

const model = loadModel();

describe('快捷开关：位置与默认值', () => {
    test('两个按钮在表头筛选条（aic-toolbar）里，和搜索同一行，默认开启', () => {
        expect(TAB_SRC).toContain('class="aic-toolbar"');
        expect(TAB_SRC).toContain('id="th-quick-mine"');
        expect(TAB_SRC).toContain('id="th-quick-today"');
        expect(TAB_SRC).toContain("quickLabel('mine', '只看我的')");
        expect(TAB_SRC).toContain("quickLabel('today', '只看今天')");
        // 筛选条内同一行：快捷按钮 → 搜索框 → 列筛选下拉
        const barStart = TAB_SRC.indexOf('<div class="aic-toolbar">');
        const barEnd = TAB_SRC.indexOf('id="th-table-container"', barStart);
        expect(barStart).toBeGreaterThan(-1);
        expect(barEnd).toBeGreaterThan(barStart);
        const bar = TAB_SRC.slice(barStart, barEnd);
        expect(bar).toContain('id="th-quick-mine"');
        expect(bar).toContain('id="th-quick-today"');
        expect(bar).toContain('id="th-search-input"');
        expect(bar).toContain(':id="`th-filter-${item.key}`"');
        expect(bar.indexOf('id="th-quick-mine"')).toBeLessThan(bar.indexOf('id="th-search-input"'));
        // 筛选条用 flex 排在同一行
        const toolbarCss = TAB_SRC.slice(
            TAB_SRC.indexOf('.aic-toolbar {'),
            TAB_SRC.indexOf('}', TAB_SRC.indexOf('.aic-toolbar {')) + 1,
        );
        expect(toolbarCss).toContain('display: flex;');
        expect(toolbarCss).toContain('align-items: center;');
        // 不再有旧版独立快捷条容器，也没有多余说明
        expect(TAB_SRC).not.toContain('id="th-quick-filters"');
        expect(TAB_SRC).not.toContain('改表头筛选时会自动同步');
        expect(MODEL_SRC).not.toContain('改表头筛选时会自动同步');
    });

    test('默认偏好两项都开，且持久化到 localStorage', () => {
        expect(MODEL_SRC).toContain("const TH_QUICK_PREF_KEY = 'ops_testclaw_quick_filters_v2'");
        expect(MODEL_SRC).toContain('export const DEFAULT_QUICK_FILTER_PREF: QuickFilterPref = { mine: true, today: true };');
        expect(MODEL_SRC).toContain('storage.setItem(TH_QUICK_PREF_KEY');
        expect(model.TH_QUICK_PREF_KEY).toBe('ops_testclaw_quick_filters_v2');
        expect(model.DEFAULT_QUICK_FILTER_PREF).toEqual({ mine: true, today: true });

        const store = new Map();
        const storage = {
            getItem: (k) => (store.has(k) ? store.get(k) : null),
            setItem: (k, v) => { store.set(k, String(v)); },
            removeItem: (k) => { store.delete(k); },
        };
        expect(model.loadQuickFilterPref(storage)).toEqual({ mine: true, today: true });
        model.saveQuickFilterPref({ mine: false, today: true }, storage);
        expect(JSON.parse(store.get('ops_testclaw_quick_filters_v2'))).toEqual({ mine: false, today: true });
        expect(model.loadQuickFilterPref(storage)).toEqual({ mine: false, today: true });
    });

    test('当前用户按执行人工号（userid/username）识别，不按环境维护人', () => {
        expect(TAB_SRC).toContain('getOpsCurrentUser()');
        expect(TAB_SRC).toContain('currentUser.value = resolveCurrentUser(userResult.value);');
        expect(MODEL_SRC).toContain("return String(u.userid || u.username || '').trim();");
        expect(MODEL_SRC).toMatch(/u\.userid \|\| u\.username/);
        expect(model.quickMineValue({ userid: '99999', username: 'tester' })).toBe('99999');
        expect(model.quickMineValue({ username: 'tester' })).toBe('tester');
        expect(model.quickMineValue(null, { userid: '88888' })).toBe('88888');
        expect(model.quickMineValue({})).toBe('');
    });
});

describe('快捷开关：写进表格的真实筛选条件', () => {
    test('只看我的 → operator（codex_employee_id）单选当前用户；关闭则删掉', () => {
        const on = model.applyQuickFilters({}, { mine: true, today: false }, '99999', '2026-12-28');
        expect(on.filters.operator).toEqual(['99999']);
        expect(on.filters.report_time).toBeUndefined();
        const off = model.applyQuickFilters({ operator: ['99999'] }, { mine: false, today: false }, '99999', '2026-12-28');
        expect(off.filters.operator).toBeUndefined();
        expect(MODEL_SRC).toMatch(/next\.operator = \[mine\];/);
        expect(MODEL_SRC).toMatch(/delete next\.operator;/);
        expect(BACKEND).toContain("addInFilter('t.codex_employee_id', filterValues('operator'));");
    });

    test('只看今天 → report_time 的 from/to 都是今天', () => {
        const day = '2026-12-28';
        const on = model.applyQuickFilters({}, { mine: false, today: true }, '99999', day);
        expect(on.filters.report_time).toEqual({ from: day, to: day });
        const off = model.applyQuickFilters({ report_time: { from: day, to: day } }, { mine: false, today: false }, '99999', day);
        expect(off.filters.report_time).toBeUndefined();
        expect(MODEL_SRC).toMatch(/next\.report_time = \{ from: today, to: today \};/);
        expect(MODEL_SRC).toMatch(/delete next\.report_time;/);
    });

    test('切换后回第一页并重新拉数据', () => {
        const fn = TAB_SRC.slice(
            TAB_SRC.indexOf("function onToggleQuick(kind: 'mine' | 'today'): void {"),
            TAB_SRC.indexOf("function quickTitle("),
        );
        expect(fn).toContain('page.value = 1;');
        expect(fn).toContain('void loadAll();');
        // 表头直接筛选变化后同样回第一页重新加载
        const after = TAB_SRC.slice(
            TAB_SRC.indexOf('function afterFilterChange(): void {'),
            TAB_SRC.indexOf("function onToggleQuick("),
        );
        expect(after).toContain('page.value = 1;');
        expect(after).toContain('void loadAll();');
    });
});

describe('与表头直接筛选的联动', () => {
    test('每次筛选变化前，从真实筛选反推开关状态并持久化', () => {
        const after = TAB_SRC.slice(
            TAB_SRC.indexOf('function afterFilterChange(): void {'),
            TAB_SRC.indexOf("function onToggleQuick("),
        );
        expect(after).toContain('syncQuickFromFilters(filters.value, quickPref.value, mineValue(), todayStr())');
        expect(after).toContain('saveQuickFilterPref(quickPref.value);');
        const mine = '99999';
        const day = '2026-12-28';
        expect(model.syncQuickFromFilters({ operator: [mine], report_time: { from: day, to: day } }, { mine: false, today: false }, mine, day))
            .toEqual({ mine: true, today: true });
        expect(model.syncQuickFromFilters({ operator: ['88888'], report_time: { from: day, to: '2026-12-27' } }, { mine: true, today: true }, mine, day))
            .toEqual({ mine: false, today: false });
    });

    test('执行人必须是唯一且等于我，才算“只看我的”', () => {
        const mine = '99999';
        expect(model.thQuickMineMatches({ operator: [mine] }, mine)).toBe(true);
        expect(model.thQuickMineMatches({ operator: [mine, '88888'] }, mine)).toBe(false);
        expect(model.thQuickMineMatches({ operator: ['88888'] }, mine)).toBe(false);
        expect(model.thQuickMineMatches({ operator: mine }, mine)).toBe(true);
        expect(model.thQuickMineMatches({ operator: '88888' }, mine)).toBe(false);
        expect(model.thQuickMineMatches({ operator: [mine] }, '')).toBe(false);
        expect(MODEL_SRC).toContain('if (Array.isArray(fv)) return fv.length === 1 && String(fv[0]) === mine;');
        expect(MODEL_SRC).toContain('if (typeof fv === \'string\') return fv === mine;');
    });

    test('清掉上一版误写在维护人上的“我的”筛选', () => {
        const legacyNames = model.legacyMaintainerNames({ userid: '99999', username: 'tester', name: '测试员' });
        expect(legacyNames).toEqual(['测试员tester', 'tester', '测试员']);
        const cleaned = model.applyQuickFilters(
            { maintainer: ['tester'] },
            { mine: true, today: false },
            '99999',
            '2026-12-28',
            legacyNames,
        );
        expect(cleaned.filters.maintainer).toBeUndefined();
        expect(cleaned.filters.operator).toEqual(['99999']);
        // 非旧版“我的”维护人筛选不能误删
        const kept = model.applyQuickFilters(
            { maintainer: ['someone-else'] },
            { mine: true, today: false },
            '99999',
            '2026-12-28',
            legacyNames,
        );
        expect(kept.filters.maintainer).toEqual(['someone-else']);
        expect(MODEL_SRC).toContain('legacyNames.includes(vals[0])');
        expect(MODEL_SRC).toContain('delete next.maintainer;');
    });

    test('日期必须正好是今天一天，才算“只看今天”', () => {
        const day = '2026-12-28';
        expect(model.thQuickTodayMatches({ report_time: { from: day, to: day } }, day)).toBe(true);
        expect(model.thQuickTodayMatches({ report_time: { from: day, to: '2026-12-27' } }, day)).toBe(false);
        expect(model.thQuickTodayMatches({ report_time: { from: '2026-12-27', to: day } }, day)).toBe(false);
        expect(model.thQuickTodayMatches({}, day)).toBe(false);
        expect(MODEL_SRC).toContain('return fv.from === today && fv.to === today;');
    });

    test('联动结果会持久化，下次打开保持用户最后的选择', () => {
        const after = TAB_SRC.slice(
            TAB_SRC.indexOf('function afterFilterChange(): void {'),
            TAB_SRC.indexOf("function onToggleQuick("),
        );
        expect(after).toContain('quickPref.value = { mine: nextPref.mine, today: nextPref.today };');
        expect(after).toContain('saveQuickFilterPref(quickPref.value);');
        const toggle = TAB_SRC.slice(
            TAB_SRC.indexOf("function onToggleQuick(kind: 'mine' | 'today'): void {"),
            TAB_SRC.indexOf('function quickTitle('),
        );
        expect(toggle).toContain('saveQuickFilterPref(applied.pref);');
    });

    test('初始化时先写条件再请求（首次加载只应用一次）', () => {
        const loadAll = TAB_SRC.slice(
            TAB_SRC.indexOf('async function loadAll(): Promise<void> {'),
            TAB_SRC.indexOf('function buildTestclawQuerySafe()'),
        );
        const initIdx = loadAll.indexOf('if (!quickInitialized) {');
        const queryIdx = loadAll.indexOf('const params = buildTestclawQuerySafe();');
        const fetchIdx = loadAll.indexOf('getTestclawResults(params, signal)');
        expect(initIdx).toBeGreaterThan(-1);
        expect(queryIdx).toBeGreaterThan(initIdx);
        expect(fetchIdx).toBeGreaterThan(queryIdx);
        expect(loadAll.slice(initIdx, queryIdx)).toContain('applyQuickFilters(');
        expect(loadAll.slice(initIdx, queryIdx)).toContain('saveQuickFilterPref(applied.pref);');
    });
});

describe('日期范围筛选：不因值类型不同崩掉', () => {
    test('report_time 的值先归一再使用（兼容对象/数组/字符串/空值）', () => {
        expect(model.reportTimeValues({ report_time: { from: '2026-12-01', to: '2026-12-28' } }))
            .toEqual({ from: '2026-12-01', to: '2026-12-28' });
        expect(model.reportTimeValues({ report_time: null })).toEqual({ from: '', to: '' });
        expect(model.reportTimeValues({ report_time: [] })).toEqual({ from: '', to: '' });
        expect(model.reportTimeValues({ report_time: '2026-12-01' })).toEqual({ from: '', to: '' });
        expect(model.reportTimeValues({})).toEqual({ from: '', to: '' });
        // 不再直接假定 filters[key] 是数组
        expect(MODEL_SRC).not.toContain('columnFilters[key]');
        expect(TAB_SRC).not.toContain('columnFilters[key]');
    });

    test('setReportTimeRange 清空时删除 report_time，只填一端也保留', () => {
        expect(model.setReportTimeRange({}, '', '')).toEqual({});
        expect(model.setReportTimeRange({}, '2026-12-01', '')).toEqual({ report_time: { from: '2026-12-01' } });
        expect(model.setReportTimeRange({ report_time: { from: '2026-12-01' } }, '', '').report_time).toBeUndefined();
    });
});

describe('集群IP：可输入筛选 + 数字字典序', () => {
    test('列筛选改为 searchselect，表头筛选用可搜索 NSelect', () => {
        const ipCol = model.TH_COLUMNS.find((c) => c.key === 'cluster_ip');
        expect(ipCol).toBeTruthy();
        expect(ipCol.filterable).toBe(true);
        expect(ipCol.filterType).toBe('searchselect');
        expect(MODEL_SRC).toContain("filterType: 'searchselect'");
        // 页签筛选下拉对 select / searchselect 都用 filterable NSelect
        expect(TAB_SRC).toContain("def.filterType === 'select' || def.filterType === 'searchselect'");
        const selectStart = TAB_SRC.indexOf('<div v-for="item in selectFilterViews"');
        const selectBlock = TAB_SRC.slice(selectStart, TAB_SRC.indexOf('v-if="reportTimeFilterVisible"', selectStart));
        expect(selectBlock).toContain('<NSelect');
        expect(selectBlock).toContain('filterable');
        expect(selectBlock).toContain('clearable');
    });

    test('IP 选项按数字大小排序（10.84.7.9 在 10.84.7.10 前）', () => {
        expect(BACKEND).toContain("localeCompare(b, 'zh-CN', { numeric: true })");
    });
});
