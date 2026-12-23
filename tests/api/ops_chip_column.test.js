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
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/ops.js'), 'utf8');

function extractFunction(name) {
    const start = SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`函数未找到: ${name}`);
    let i = SRC.indexOf('{', start);
    let depth = 0;
    for (; i < SRC.length; i++) {
        if (SRC[i] === '{') depth++;
        else if (SRC[i] === '}') { depth--; if (depth === 0) return SRC.slice(start, i + 1); }
    }
    throw new Error(`函数未闭合: ${name}`);
}

const sandbox = {
    escHtml: (s) => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
};
vm.createContext(sandbox);
vm.runInContext(extractFunction('thCountChips') + '\n; this.__chips = thCountChips;', sandbox);
const thCountChips = sandbox.__chips;

/** 数出一格里有几排 */
function countLines(html) {
    return (html.match(/flex-wrap:nowrap/g) || []).length;
}

describe('thCountChips · 徽章渲染', () => {
    test('按传入的行数分排（经验判定两排）', () => {
        const html = thCountChips([
            [{ n: 1, label: '疑似BUG', color: 'var(--r)' },
             { n: 2, label: '待确认', color: 'var(--y)' },
             { n: 3, label: '待人工处理', color: 'var(--pl)' }],
            [{ n: 4, label: '已知BUG', color: 'var(--b)' },
             { n: 5, label: '已知非BUG', color: 'var(--g)' }],
        ]);
        expect(countLines(html)).toBe(2);
        // 五类全在，且顺序与传入一致
        const order = ['疑似BUG', '待确认', '待人工处理', '已知BUG', '已知非BUG'];
        let last = -1;
        for (const label of order) {
            const at = html.indexOf(label);
            expect(at).toBeGreaterThan(last);
            last = at;
        }
    });

    test('数量为 0 的类仍然占位（灰色），保证位置固定', () => {
        const html = thCountChips([[
            { n: 0, label: '待处理', color: 'var(--o)' },
            { n: 5, label: '已闭环', color: 'var(--g)' },
        ]]);
        // 0 的那类要渲染出来
        expect(html).toContain('待处理');
        expect(html).toMatch(/待处理<\/span><b[^>]*>0<\/b>/);
        // 且被灰化
        expect(html).toContain('opacity:.55');
    });

    test('排内不换行（否则表格里徽章会竖着堆）', () => {
        const html = thCountChips([[{ n: 1, label: 'A', color: 'var(--r)' }]]);
        expect(html).toContain('flex-wrap:nowrap');
        expect(html).not.toContain('flex-wrap:wrap');
    });

    test('全零时整格显示 —，不显示一排灰色的 0', () => {
        const html = thCountChips([[{ n: 0, label: 'A', color: 'var(--r)' }]]);
        expect(html).toContain('—');
        expect(html).not.toContain('>0</b>');
    });

    test('零值徽章用中性灰，不保留该类的"警报色"', () => {
        // 必须混一个非零项，否则走的是"整格显示 —"分支，测不到徽章配色
        const html = thCountChips([[
            { n: 0, label: '疑似BUG', color: 'var(--r)' },
            { n: 3, label: '待确认', color: 'var(--y)' },
        ]]);
        expect(html).toContain('疑似BUG');
        // 0 的那枚不能是红的；3 的那枚照旧用黄色
        // 取出含"疑似BUG"的那个 span 的 style（从它前面的 <span title= 开始）
        const labelAt = html.indexOf('疑似BUG');
        const spanStart = html.lastIndexOf('<span title=', labelAt);
        const styleEnd = html.indexOf('>', spanStart);
        const zeroStyle = html.slice(spanStart, styleEnd);
        expect(zeroStyle).not.toContain('var(--r)');
        expect(zeroStyle).toContain('var(--t2)');
        expect(html).toContain('var(--y)');
    });

    test('tailHtml 追加在末尾（审核状态列挂 /总数）', () => {
        const html = thCountChips([[{ n: 1, label: 'A', color: 'var(--r)' }]], '<i>/22</i>');
        expect(html).toContain('<i>/22</i>');
        expect(html.lastIndexOf('/22')).toBeGreaterThan(html.lastIndexOf('A'));
    });
});

describe('列定义与调用', () => {
    test('经验判定按 3+2 分组传入（问题类 / 结论类）', () => {
        // getValue 里也有同名 case（排序），这里定位到渲染那处：
        // 用「注释 + thCountChips」的特征串切出渲染块
        const renderStart = SRC.indexOf('// 固定两排：问题类（还要处理）在上，结论类（已定性）在下');
        expect(renderStart).toBeGreaterThan(-1);
        const block = SRC.slice(renderStart, SRC.indexOf('case \'review_status\'', renderStart));
        // 五个判定类都在渲染块里
        for (const key of ['row.suspected_bug', 'row.pending', 'row.manual_processing', 'row.bug', 'row.not_bug']) {
            expect(block).toContain(key);
        }
        // 两个内层数组 → 两排。用「换行 + 缩进 + [」+ 三个空格后的 `[` 来数
        const innerArrays = (block.match(/^\s{24}\[$/gm) || []).length;
        expect(innerArrays).toBe(2);
        // 第一排是问题类，第二排是结论类：已知BUG 必须出现在待人工处理之后
        expect(block.indexOf('row.bug')).toBeGreaterThan(block.indexOf('row.manual_processing'));
    });

    test('审核状态列区分未处理/待跟进/待下发', () => {
        // getValue 里有同名 case（排序），取**最后**一处 = 渲染分支
        const renderStart = SRC.lastIndexOf("case 'review_status'");
        const block = SRC.slice(renderStart, renderStart + 2400);
        expect(block).toContain("label: '未处理'");
        expect(block).toContain("label: '待跟进'");
        expect(block).toContain("label: '待下发'");
        expect(block).toContain("label: 'AI处理中'");
        expect(block).toContain("label: '已闭环'");
        // 已闭环/无需处理分开：不再把 no_review 的「无需处理」算进已闭环
        expect(block).toContain("label: '无需处理'");
        expect(block).toContain('row.review_closed');
        expect(block).toContain('row.review_skipped');
        expect(block).toContain('经过审核/下发处理流程后结束');
        expect(block).toContain('判定为已知BUG/已知非BUG，从一开始就不需要处理');
        // 计数分两排：未处理/待跟进/待下发 一排，AI处理中/已闭环/无需处理 一排
        expect(block).toContain('thCountChips([');
        expect((block.match(/label: '/g) || []).length).toBeGreaterThanOrEqual(6);
    });

    test('storageKey 已升到 v5（旧 key 里还存着被删掉的列）', () => {
        expect(SRC).toContain("storageKey: 'th_visible_columns_v5'");
        expect(SRC).not.toContain("storageKey: 'th_visible_columns_v3'");
    });

    test('旧的五个独立计数列已从列定义移除', () => {
        expect(SRC).not.toContain("{ key: 'suspected_bug', label:");
        expect(SRC).not.toContain("{ key: 'not_bug',       label:");
        expect(SRC).toContain("{ key: 'verdict_counts', label:");
        expect(SRC).toContain("{ key: 'review_status',  label:");
    });
});
