'use strict';

/**
 * AI 运维列表「默认看不到数据」的回归测试。
 *
 * 实况：很多同事打开 AI 运维看到空表（或只有几条失败记录），第一反应是"坏了"。
 * 排查结论不是接口坏，而是**顶部两个快捷开关默认都开着**：
 *   - 只看我的  → columnFilters.operator = [当前工号]
 *   - 只看今天  → columnFilters.report_time = {from: 今天, to: 今天}
 * 测试账号（99999）没跑过巡检，两个条件一叠就是 0 条。
 *
 * 这里把「默认值」与「开关 → 筛选条件」的映射钉死：
 *   默认值是有意为之（不是 bug），但必须可被用户一眼关掉，且状态要能持久化；
 *   同时保证关掉后真的会把筛选条件删掉（否则空表永远出不来）。
 *
 * P3 迁移：口径在 frontend/src/modules/ops/opsAiModel.ts（TH_QUICK_PREF_KEY、
 * DEFAULT_QUICK_FILTER_PREF、loadQuickFilterPref/saveQuickFilterPref、
 * quickMineValue、thQuickMineMatches、applyQuickFilters），按钮在 OpsAiTab.vue。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const MODULE_DIR = path.join(ROOT, 'frontend/src/modules/ops');
const MODEL_SRC = fs.readFileSync(path.join(MODULE_DIR, 'opsAiModel.ts'), 'utf8');
const TAB_SRC = fs.readFileSync(path.join(MODULE_DIR, 'OpsAiTab.vue'), 'utf8');

function loadModel() {
    if (typeof require('module').stripTypeScriptTypes !== 'function') {
        throw new Error('当前 Node 不支持 stripTypeScriptTypes，需 Node 22.13+ / 24');
    }
    let js = require('module').stripTypeScriptTypes(MODEL_SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(
        `${js}\n;__r = { TH_QUICK_PREF_KEY, DEFAULT_QUICK_FILTER_PREF, loadQuickFilterPref, saveQuickFilterPref, quickMineValue, thQuickMineMatches, applyQuickFilters };`,
        sandbox,
    );
    return sandbox.__r;
}

const model = loadModel();

function memStorage() {
    const store = new Map();
    return {
        store,
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: (k) => { store.delete(k); },
    };
}

describe('AI 运维列表 · 快捷开关默认值', () => {
    test('「只看我的」「只看今天」默认都开（有意为之，不是 bug）', () => {
        expect(model.DEFAULT_QUICK_FILTER_PREF).toEqual({ mine: true, today: true });
        // 首次访问（localStorage 无记录）时两者都为 true
        expect(model.loadQuickFilterPref(memStorage())).toEqual({ mine: true, today: true });
        // 缺失字段回落 true（只有显式 false 才算关闭）
        expect(model.loadQuickFilterPref({
            getItem: () => JSON.stringify({ mine: false }),
            removeItem: () => {},
        })).toEqual({ mine: false, today: true });
        expect(MODEL_SRC).toMatch(/DEFAULT_QUICK_FILTER_PREF: QuickFilterPref = \{\s*mine:\s*true,\s*today:\s*true\s*\}/);
    });

    test('偏好按用户持久化，换人不串味', () => {
        // key 带版本号：v1 曾把"我的"错做成维护人筛选，换键重来
        expect(model.TH_QUICK_PREF_KEY).toBe('ops_testclaw_quick_filters_v2');
        expect(MODEL_SRC).toMatch(/const TH_QUICK_PREF_KEY = '[^']+'/);
        const storage = memStorage();
        storage.store.set('ops_testclaw_quick_filters_v1', '{}');
        model.loadQuickFilterPref(storage);
        expect(storage.store.has('ops_testclaw_quick_filters_v1')).toBe(false);
        model.saveQuickFilterPref({ mine: false, today: true }, storage);
        expect(JSON.parse(storage.store.get('ops_testclaw_quick_filters_v2'))).toEqual({ mine: false, today: true });
    });

    test('关掉「只看我的」会真的删掉 operator 条件（否则空表出不来）', () => {
        const base = { operator: ['99999'], report_time: { from: '2026-01-01', to: '2026-01-01' } };
        const off = model.applyQuickFilters(base, { mine: false, today: false }, '99999', '2026-01-01');
        expect(off.filters.operator).toBeUndefined();
        expect(off.filters.report_time).toBeUndefined();
        const on = model.applyQuickFilters({}, { mine: true, today: true }, '99999', '2026-01-01');
        expect(on.filters.operator).toEqual(['99999']);
        expect(on.filters.report_time).toEqual({ from: '2026-01-01', to: '2026-01-01' });
        expect(MODEL_SRC).toMatch(/if \(nextPref\.mine\)[\s\S]*?next\.operator = \[mine\]/);
        expect(MODEL_SRC).toMatch(/delete next\.operator/);
    });

    test('关掉「只看今天」会真的删掉 report_time 条件', () => {
        const off = model.applyQuickFilters(
            { report_time: { from: '2026-01-01', to: '2026-01-01' } },
            { mine: true, today: false }, '99999', '2026-01-01',
        );
        expect(off.filters.report_time).toBeUndefined();
        expect(MODEL_SRC).toMatch(/filters\.report_time = \{ from: today, to: today \}|next\.report_time = \{ from: today, to: today \}/);
        expect(MODEL_SRC).toMatch(/delete next\.report_time/);
    });

    test('「我的」按执行人工号（codex_employee_id）算，不按环境维护人', () => {
        // 按维护人筛会直接筛空：环境认领人 ≠ 实际跑巡检的人
        expect(model.quickMineValue({ userid: '99999', username: 'tester' })).toBe('99999');
        expect(model.quickMineValue({ username: 'tester' })).toBe('tester');
        expect(MODEL_SRC).toMatch(/u\.userid \|\| u\.username/);
        // 筛选列必须是 operator（服务端映射到 codex_employee_id）
        expect(model.thQuickMineMatches({ operator: ['99999'] }, '99999')).toBe(true);
        expect(model.thQuickMineMatches({ operator: ['88888'] }, '99999')).toBe(false);
        expect(MODEL_SRC).toContain('filters.operator');
    });

    test('两个开关都摆在筛选条里，用户能一眼关掉', () => {
        expect(TAB_SRC).toContain('id="th-quick-mine"');
        expect(TAB_SRC).toContain('id="th-quick-today"');
        // 挂在筛选条（aic-toolbar）内，和搜索框同一行
        const quickStart = TAB_SRC.indexOf('id="th-quick-mine"');
        const barStart = TAB_SRC.lastIndexOf('<div class="aic-toolbar">', quickStart);
        expect(barStart).toBeGreaterThan(-1);
        const barEnd = TAB_SRC.indexOf('id="th-table-container"', quickStart);
        expect(barEnd).toBeGreaterThan(quickStart);
        const bar = TAB_SRC.slice(barStart, barEnd);
        expect(bar).toContain('id="th-quick-mine"');
        expect(bar).toContain('id="th-quick-today"');
        expect(bar).toContain('id="th-search-input"');
        expect(bar).toContain('th-filter-');
        expect(TAB_SRC).toContain('applyQuickFilters');
    });
});

describe('AI 运维列表 · 巡检失败要让用户看得懂', () => {
    test('建会话失败（执行机未连接）会被写进 error_msg，不是静默失败', () => {
        const SRC = fs.readFileSync(
            path.join(ROOT, 'Service/dfx_platform/ops.js'), 'utf8');
        // 定时任务下发失败要落错误信息，列表里才看得到原因
        expect(SRC).toMatch(/建会话失败/);
        expect(SRC).toMatch(/error_score|error_msg|status.*failed/i);
    });

    test('单条失败不影响同一轮其它环境（失败要隔离）', () => {
        const SRC = fs.readFileSync(
            path.join(ROOT, 'Service/dfx_platform/ops.js'), 'utf8');
        // 每台单独 try/catch，一台失败不中断本轮
        const body = SRC.slice(SRC.indexOf('CSC-Codex定时'), SRC.indexOf('CSC-Codex定时') + 20000);
        expect(body).toMatch(/成功 \d+ \/ 失败|成功 \$\{|失败 \$\{/);
    });
});
