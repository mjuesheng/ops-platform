/**
 * AI 运维历史「状态」列：completed → 巡检完成；confirm_status=confirmed → 已审核。
 *
 * P3 迁移：状态口径纯逻辑在 frontend/src/modules/ops/opsAiModel.ts
 * （TESTCLAW_STATUS_LABELS / statusMeta / filterOptionLabel），
 * 表格适配在 opsAiTabModel.ts（tableStatusMeta：已审核一律绿色），
 * 渲染在 OpsAiTab.vue renderStatusCell。本测试加载真实模型函数校验行为。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MODULE_DIR = path.join(__dirname, '../../frontend/src/modules/ops');
const AI_SRC = fs.readFileSync(path.join(MODULE_DIR, 'opsAiModel.ts'), 'utf8');
const TAB_MODEL_SRC = fs.readFileSync(path.join(MODULE_DIR, 'opsAiTabModel.ts'), 'utf8');
const TAB_SRC = fs.readFileSync(path.join(MODULE_DIR, 'OpsAiTab.vue'), 'utf8');

function strip(src) {
    let js = require('module').stripTypeScriptTypes(src, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    return js;
}

function loadModels() {
    const sandbox = { console };
    vm.runInNewContext(
        `${strip(AI_SRC)}\n${strip(TAB_MODEL_SRC)}\n;__r = { TESTCLAW_STATUS_LABELS, statusMeta, filterOptionLabel, tableStatusMeta, tableReviewChips, visibleColumnDefs };`,
        sandbox,
    );
    return sandbox.__r;
}

const model = loadModels();

describe('AI 运维历史状态列', () => {
    test('标签映射：completed=巡检完成、running=巡检中；筛选下拉也用同一套', () => {
        expect(model.TESTCLAW_STATUS_LABELS).toMatchObject({
            stability: '稳定性',
            reliability: '可靠性',
            completed: '巡检完成',
            running: '巡检中',
            failed: '失败',
            pending: '查询中',
            timeout: '超时',
        });
        // 只校验 AI 运维表的 statusLabels：不能出现旧的「已完成」
        const labelsBlock = AI_SRC.slice(
            AI_SRC.indexOf('export const TESTCLAW_STATUS_LABELS'),
            AI_SRC.indexOf('};', AI_SRC.indexOf('export const TESTCLAW_STATUS_LABELS')) + 2,
        );
        expect(labelsBlock).toContain("completed: '巡检完成'");
        expect(labelsBlock).toContain("running: '巡检中'");
        expect(labelsBlock).not.toContain('已完成');
        // 状态列渲染不含「已完成」
        expect(TAB_SRC).not.toContain('已完成');
        // 筛选下拉沿用同一套标签：test_type / test_status 两列
        expect(model.filterOptionLabel('test_type', 'completed')).toBe('巡检完成');
        expect(model.filterOptionLabel('test_status', 'completed')).toBe('巡检完成');
        expect(model.filterOptionLabel('test_type', 'stability')).toBe('稳定性');
        expect(AI_SRC).toContain("if (columnKey === 'test_status' || columnKey === 'test_type')");
    });

    test('completed 未确认：巡检完成，蓝色', () => {
        const meta = model.tableStatusMeta({ test_status: 'completed', confirm_status: 'unconfirmed' });
        expect(meta.label).toBe('巡检完成');
        expect(meta.color).toBe('var(--b)');
        expect(meta.label).not.toContain('已审核');
    });

    test('running 未确认：巡检中', () => {
        const meta = model.tableStatusMeta({ test_status: 'running' });
        expect(meta.label).toBe('巡检中');
        expect(meta.color).toBe('var(--y)');
    });

    test('已确认就显示已审核（绿色），不看巡检状态', () => {
        for (const st of ['completed', 'failed', 'running']) {
            const meta = model.tableStatusMeta({ test_status: st, confirm_status: 'confirmed' });
            expect(meta.label).toBe('已审核');
            expect(meta.color).toBe('var(--g)');
            expect(meta.tip).toContain('该巡检记录已确认审核');
        }
    });

    test('确认状态为其他值时不显示已审核', () => {
        const meta = model.tableStatusMeta({ test_status: 'completed', confirm_status: null });
        expect(meta.label).not.toContain('已审核');
        expect(meta.label).toBe('巡检完成');
        const raw = model.statusMeta({ test_status: 'completed', confirm_status: null });
        expect(raw.label).toBe('巡检完成');
    });

    test('OpsAiTab 状态列走 tableStatusMeta 渲染 label/color/tip', () => {
        const start = TAB_SRC.indexOf('function renderStatusCell(row: TestclawResultRow): VNode');
        expect(start).toBeGreaterThan(-1);
        const block = TAB_SRC.slice(start, start + 900);
        expect(block).toContain('const meta = tableStatusMeta(row);');
        expect(block).toContain('meta.color');
        expect(block).toContain('meta.label');
        expect(TAB_SRC).toContain('return renderStatusCell(row);');
    });
});
