'use strict';

/**
 * AI 运维历史的「状态」列筛选：列表把已审核（confirm_status='confirmed'）
 * 并进状态列展示，筛选项也要有「已审核」；按巡检状态筛时须排除已确认记录。
 *
 * P3 迁移：后端规则仍在 Service/dfx_platform/testclaw.js；
 * 前端状态文案/筛选项翻译迁入 frontend/src/modules/ops/opsAiModel.ts
 * （TESTCLAW_STATUS_LABELS、filterOptionLabel、statusMeta）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { buildStatusFilter } = require('../../Service/dfx_platform/testclaw');

const ROOT = path.join(__dirname, '../..');
const BACKEND = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');
const MODEL_SRC = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/opsAiModel.ts'), 'utf8');
const TAB_MODEL_SRC = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/opsAiTabModel.ts'), 'utf8');
const TAB_SRC = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/OpsAiTab.vue'), 'utf8');

function loadModels() {
    let js = require('module').stripTypeScriptTypes(MODEL_SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    let tabJs = require('module').stripTypeScriptTypes(TAB_MODEL_SRC, { mode: 'transform' });
    tabJs = tabJs.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(
        `${js}\n${tabJs}\n;__r = {
            TESTCLAW_STATUS_LABELS, statusMeta, filterOptionLabel,
            columnFilterOptions, buildFilterSelectOptions, tableStatusMeta,
        };`,
        sandbox,
    );
    return sandbox.__r;
}

const model = loadModels();

describe('状态列筛选 · buildStatusFilter', () => {
    test('只选巡检状态：排除已审核记录', () => {
        const f = buildStatusFilter(['failed', 'completed']);
        expect(f.params).toEqual(['failed', 'completed']);
        expect(f.clause).toContain('IN (?,?)');
        expect(f.clause).not.toContain("confirm_status = 'confirmed'");
        expect(f.clause).toContain("confirm_status IS NULL OR t.confirm_status <> 'confirmed'");
    });

    test('只选已审核：只匹配已确认记录', () => {
        const f = buildStatusFilter(['confirmed']);
        expect(f.clause).toBe("(t.confirm_status = 'confirmed')");
        expect(f.params).toEqual([]);
    });

    test('已审核 + 巡检状态：OR 合并', () => {
        const f = buildStatusFilter(['confirmed', 'failed']);
        expect(f.clause.startsWith('(')).toBe(true);
        expect(f.clause).toContain("t.confirm_status = 'confirmed'");
        expect(f.clause).toContain(' OR ');
        expect(f.params).toEqual(['failed']);
    });

    test('空条件返回 null', () => {
        expect(buildStatusFilter([])).toBeNull();
    });
});

describe('状态列筛选 · 前后端接线', () => {
    test('列表查询走 buildStatusFilter', () => {
        expect(BACKEND).toContain("buildStatusFilter(filterValues('test_status'))");
        expect(BACKEND).not.toContain("addInFilter(RESULT_STATUS_SQL, filterValues('test_status'))");
    });

    test('筛选项查询带 confirm_status，并把 confirmed 加入状态选项', () => {
        expect(BACKEND).toContain('SELECT DISTINCT ${RESULT_STATUS_SQL} AS status, t.confirm_status,');
        expect(BACKEND).toContain("if (r.confirm_status === 'confirmed') status.push('confirmed');");
    });

    test('页面状态文案含「已审核」，筛选下拉翻译 confirmed', () => {
        const matches = MODEL_SRC.match(/已审核/g) || [];
        expect(matches.length).toBeGreaterThanOrEqual(2);
        expect(MODEL_SRC).toContain("confirmed: '已审核'");
        expect(MODEL_SRC).toContain("if (columnKey === 'test_status' || columnKey === 'test_type') {");
        expect(model.TESTCLAW_STATUS_LABELS.confirmed).toBe('已审核');
        expect(model.filterOptionLabel('test_status', 'confirmed')).toBe('已审核');
        expect(model.filterOptionLabel('test_type', 'confirmed')).toBe('已审核');
        expect(model.filterOptionLabel('test_status', 'completed')).toBe('巡检完成');
        expect(model.filterOptionLabel('test_status', 'unknown')).toBe('未执行');
    });

    test('状态筛选选项来自后端（含 confirmed）并经统一翻译，已审核记录展示为已审核', () => {
        const options = model.buildFilterSelectOptions('test_status', {
            test_status: ['failed', 'completed', 'confirmed'],
        });
        expect(options).toEqual([
            { label: '失败', value: 'failed' },
            { label: '巡检完成', value: 'completed' },
            { label: '已审核', value: 'confirmed' },
        ]);
        expect(model.columnFilterOptions('test_status', { test_status: [] })).toEqual([]);
        expect(TAB_SRC).toContain('buildFilterSelectOptions(def.key, filterOptions.value)');

        const meta = model.statusMeta({ test_status: 'failed', confirm_status: 'confirmed' });
        expect(meta.label).toBe('已审核');
        const green = model.tableStatusMeta({ test_status: 'failed', confirm_status: 'confirmed' });
        expect(green.label).toBe('已审核');
        expect(green.color).toBe('var(--g)');
    });
});
