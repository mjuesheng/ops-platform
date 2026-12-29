'use strict';

/**
 * 「经验判定」「审核状态」两列的徽章渲染。
 *
 * 这两列把十几个数字塞进一个单元格，几条硬约束，破了就不好读：
 *   1. 每一类的**位置固定**——0 也要占位（灰掉），否则纵向扫一列时同一类
 *      在不同行左右错位，很难比对；
 *   2. 经验判定必须**两排**：问题类在上（疑似/待确认/待人工），结论类在下
 *      （已知BUG/已知非BUG），位置固定；
 *   3. 排内不换行（表格是 table-layout:auto，靠内容撑宽），否则徽章竖着堆；
 *   4. 整格全零时显示 —，不显示一排灰色的 0。
 *
 * P3 迁移：徽章数据口径在 frontend/src/modules/ops/opsAiModel.ts
 * （verdictChips / reviewChips），渲染在 OpsAiTab.vue（chipNode / chipGroupNode）。
 * 本测试加载真实模型函数校验数据分组，并对渲染模板与样式做结构断言。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MODULES = path.join(__dirname, '../../frontend/src/modules/ops');
const SRC = fs.readFileSync(path.join(MODULES, 'opsAiModel.ts'), 'utf8');
const TAB_SRC = fs.readFileSync(path.join(MODULES, 'OpsAiTab.vue'), 'utf8');

function loadModel(exportsList) {
    if (typeof require('module').stripTypeScriptTypes !== 'function') {
        throw new Error('当前 Node 不支持 stripTypeScriptTypes，需 Node 22.13+ / 24');
    }
    let js = require('module').stripTypeScriptTypes(SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(`${js}\n;__r = { ${exportsList.join(', ')} };`, sandbox);
    return sandbox.__r;
}

const model = loadModel([
    'verdictChips',
    'reviewChips',
    'TH_COLUMNS',
    'TH_COLUMNS_DEFAULT',
    'TH_VISIBLE_COLUMNS_KEY',
]);

function cssBlock(selector) {
    const start = TAB_SRC.indexOf(selector);
    expect(start).toBeGreaterThan(-1);
    const end = TAB_SRC.indexOf('}', start);
    return TAB_SRC.slice(start, end + 1);
}

describe('thCountChips · 徽章渲染（新模型 + 新模板）', () => {
    test('按传入的行数分排（经验判定两排）', () => {
        const group = model.verdictChips({
            suspected_bug: 1, pending: 2, manual_processing: 3, bug: 4, not_bug: 5,
        });
        expect(group.rows).toHaveLength(2);
        expect(group.rows[0].map((item) => item.label))
            .toEqual(['疑似BUG', '待确认', '待人工处理']);
        expect(group.rows[1].map((item) => item.label))
            .toEqual(['已知BUG', '已知非BUG']);
        expect(group.rows[0].map((item) => item.n)).toEqual([1, 2, 3]);
        expect(group.rows[1].map((item) => item.n)).toEqual([4, 5]);
        // 两类徽章的配色沿用旧实现：问题类红/黄/紫，结论类蓝/绿
        expect(group.rows[0].map((item) => item.color))
            .toEqual(['var(--r)', 'var(--y)', 'var(--pl)']);
        expect(group.rows[1].map((item) => item.color)).toEqual(['var(--b)', 'var(--g)']);
        expect(group.empty).toBe(false);
    });

    test('数量为 0 的类仍然占位（灰色），保证位置固定', () => {
        // 0 也必须在 rows 里占位，不能过滤掉
        const verdict = model.verdictChips({ suspected_bug: 0, pending: 0, manual_processing: 0, bug: 0, not_bug: 0 });
        expect(verdict.rows[0]).toHaveLength(3);
        expect(verdict.rows[1]).toHaveLength(2);
        expect(verdict.rows.flat().every((item) => item.n === 0)).toBe(true);
        expect(verdict.empty).toBe(true);

        const review = model.reviewChips({
            review_untouched: 0, review_followup: 0, review_queued: 0,
            review_processing: 0, review_closed: 0, review_skipped: 0,
        });
        expect(review.rows.flat().map((item) => item.label))
            .toEqual(['未处理', '待跟进', '待下发', 'AI处理中', '已闭环', '无需处理']);
        expect(review.empty).toBe(true);

        // 0 值徽章渲染成中性灰 + 半透明
        expect(TAB_SRC).toContain('const zero = !(Number(item.n) > 0);');
        expect(TAB_SRC).toContain("const color = zero ? 'var(--t2)' : item.color;");
        expect(TAB_SRC).toContain("if (zero) style.opacity = '0.55';");
    });

    test('排内不换行（否则表格里徽章会竖着堆）', () => {
        const rowCss = cssBlock(':deep(.aic-chips-row) {');
        expect(rowCss).toContain('flex-wrap: nowrap;');
        expect(rowCss).not.toContain('flex-wrap: wrap');
        // 模板按 group.rows 逐排渲染
        expect(TAB_SRC).toContain('for (const line of group.rows)');
        expect(TAB_SRC).toContain("h('div', { class: 'aic-chips-row' }, line.map((item) => chipNode(item)))");
    });

    test('全零时整格显示 —，不显示一排灰色的 0', () => {
        const group = model.verdictChips({ suspected_bug: 0, pending: 0, manual_processing: 0, bug: 0, not_bug: 0 });
        expect(group.empty).toBe(true);
        expect(TAB_SRC).toContain('if (group.empty) {');
        expect(TAB_SRC).toContain("children.push(h('span', { class: 'aic-muted' }, '—'));");
    });

    test('零值徽章用中性灰，不保留该类的"警报色"', () => {
        // 必须混一个非零项，否则 empty 为 true 走整格显示 — 分支
        const group = model.verdictChips({ suspected_bug: 0, pending: 3, manual_processing: 0, bug: 0, not_bug: 0 });
        expect(group.empty).toBe(false);
        expect(group.rows[0][0]).toMatchObject({ label: '疑似BUG', n: 0, color: 'var(--r)' });
        expect(group.rows[0][1]).toMatchObject({ label: '待确认', n: 3, color: 'var(--y)' });
        // 渲染时 0 的那枚改为灰色，非 0 仍保留原色
        const chipStart = TAB_SRC.indexOf('function chipNode(item: ChipItem): VNode');
        const chipBlock = TAB_SRC.slice(chipStart, chipStart + 600);
        expect(chipBlock).toContain("const color = zero ? 'var(--t2)' : item.color;");
        expect(chipBlock).not.toContain("var(--r)");
    });

    test('tail 追加在末尾（审核状态列提示早期数据）', () => {
        const group = model.reviewChips({
            review_untouched: 1, review_followup: 0, review_queued: 0,
            review_processing: 0, review_closed: 1, review_skipped: 0,
            review_without_item: 2,
        });
        expect(group.tail).toBe('2 条为早期数据（问题项机制上线前，无处理记录），已按未处理计');
        // 渲染上 tail 排在 rows 之后
        const groupFn = TAB_SRC.slice(
            TAB_SRC.indexOf('function chipGroupNode(group: ChipGroup): VNode'),
            TAB_SRC.indexOf('function renderStatusCell'),
        );
        expect(groupFn).toContain('if (group.tail)');
        expect(groupFn.indexOf('if (group.tail)')).toBeGreaterThan(groupFn.indexOf('for (const line of group.rows)'));
        expect(groupFn).toContain("h('span', { class: 'aic-tail', title: group.tail }, '?')");
    });
});

describe('列定义与调用', () => {
    test('经验判定按 3+2 分组传入（问题类 / 结论类）', () => {
        const src = SRC;
        expect(src).toContain('export function verdictChips(row: TestclawResultRow): ChipGroup');
        for (const key of ['row.suspected_bug', 'row.pending', 'row.manual_processing', 'row.bug', 'row.not_bug']) {
            expect(src).toContain(key);
        }
        // 两排：第一排问题类，第二排结论类
        const fnStart = src.indexOf('export function verdictChips(');
        const block = src.slice(fnStart, src.indexOf('export function reviewChips(', fnStart));
        expect(block.indexOf('row.bug')).toBeGreaterThan(block.indexOf('row.manual_processing'));
        const innerArrays = (block.match(/^\s{4}\[$/gm) || []).length;
        expect(innerArrays).toBe(2);
        // 第一排问题类 3 项、第二排结论类 2 项
        const arrays = block.split(/^\s{4}\[$/m).slice(1);
        expect(arrays).toHaveLength(2);
        for (const key of ['row.suspected_bug', 'row.pending', 'row.manual_processing']) {
            expect(arrays[0]).toContain(key);
        }
        expect(arrays[0]).not.toContain('row.bug');
        for (const key of ['row.bug', 'row.not_bug']) {
            expect(arrays[1]).toContain(key);
        }
    });

    test('审核状态列区分未处理/待跟进/待下发', () => {
        const group = model.reviewChips({
            review_untouched: 1, review_followup: 2, review_queued: 3,
            review_processing: 4, review_closed: 5, review_skipped: 6,
        });
        expect(group.rows).toHaveLength(2);
        expect(group.rows[0].map((item) => item.label)).toEqual(['未处理', '待跟进', '待下发']);
        expect(group.rows[1].map((item) => item.label)).toEqual(['AI处理中', '已闭环', '无需处理']);
        // 已闭环/无需处理分开：不再把 no_review 的「无需处理」算进已闭环
        expect(SRC).toContain('row.review_closed');
        expect(SRC).toContain('row.review_skipped');
        expect(SRC).toContain('经过审核/下发处理流程后结束');
        expect(SRC).toContain('判定为已知BUG/已知非BUG，从一开始就不需要处理');

        // 早期计数：review_closed 缺失时回落到 review_done
        const legacy = model.reviewChips({ review_done: 7 });
        expect(legacy.rows[1][1].n).toBe(7);
        const explicit = model.reviewChips({ review_done: 7, review_closed: 2 });
        expect(explicit.rows[1][1].n).toBe(2);

        // 渲染分支：审核状态单元格由 tableReviewChips 提供，降级显示 —
        expect(TAB_SRC).toContain('const group = tableReviewChips(row);');
        expect(TAB_SRC).toContain("if (!group) return h('span', { class: 'aic-muted' }, '—');");
    });

    test('storageKey 已升到 v5（旧 key 里还存着被删掉的列）', () => {
        expect(model.TH_VISIBLE_COLUMNS_KEY).toBe('th_visible_columns_v5');
        expect(SRC).not.toContain("storageKey: 'th_visible_columns_v3'");
        // 读写偏好都消费该常量
        expect(SRC).toContain('loadVisibleColumns');
        expect(SRC).toContain('TH_VISIBLE_COLUMNS_KEY');
    });

    test('旧的五个独立计数列已从列定义移除', () => {
        const keys = model.TH_COLUMNS.map((col) => col.key);
        expect(keys).not.toContain('suspected_bug');
        expect(keys).not.toContain('pending');
        expect(keys).not.toContain('manual_processing');
        expect(keys).not.toContain('bug');
        expect(keys).not.toContain('not_bug');
        expect(keys).toContain('verdict_counts');
        expect(keys).toContain('review_status');
        expect(SRC).not.toContain("key: 'suspected_bug'");
        expect(SRC).not.toContain("key: 'not_bug'");
    });
});
