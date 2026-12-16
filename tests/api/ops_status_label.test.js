/**
 * AI 运维历史「状态」列：completed → 巡检完成；confirm_status=confirmed → 已审核。
 * 这一列是前端 renderCell 拼 HTML，直接把 case 块抽出来跑，比字符串断言更靠谱。
 */
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '../../Web_UI/pages/ops.js'), 'utf8');

function caseBlock(src, key) {
    const start = src.indexOf(`case '${key}': {`);
    expect(start).toBeGreaterThan(-1);
    let depth = 0;
    for (let i = src.indexOf('{', start); i < src.length; i++) {
        if (src[i] === '{') depth++;
        else if (src[i] === '}') {
            depth--;
            if (depth === 0) return src.slice(start, i + 1);
        }
    }
    throw new Error('case block 没有闭合');
}

const LABELS = {
    stability: '稳定性', reliability: '可靠性',
    completed: '巡检完成', running: '巡检中', failed: '失败',
    pending: '查询中', timeout: '超时',
};
const escHtml = (s) => String(s == null ? '' : s)
    .replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function renderStatus(row) {
    const body = caseBlock(SRC, 'test_status')
        .replace("case 'test_status': {", '')
        .replace(/\}\s*$/, '');
    // eslint-disable-next-line no-new-func
    const fn = new Function('row', 'labels', 'escHtml', 'opsProgressTooltip', body);
    return fn(row, LABELS, escHtml, () => '');
}

describe('AI 运维历史状态列', () => {
    test('标签映射：completed=巡检完成、running=巡检中；筛选下拉也用同一套', () => {
        // 只校验 AI 运维表的 statusLabels；ops.js 里还有巡检任务历史表（row.status），
        // 它的 completed 仍叫「已完成」，是另一列，不能混在一起断言。
        const labelsBlock = SRC.slice(
            SRC.indexOf('const statusLabels = {'),
            SRC.indexOf('};', SRC.indexOf('const statusLabels = {')) + 2
        );
        expect(labelsBlock).toContain("'completed': '巡检完成', 'running': '巡检中'");
        expect(labelsBlock).not.toContain('已完成');
        expect(caseBlock(SRC, 'test_status')).not.toContain('已完成');
        expect(SRC).toContain("(col.key === 'test_type' || col.key === 'test_status') ? statusLabels");
    });

    test('completed 未确认：巡检完成，蓝色', () => {
        const html = renderStatus({ test_status: 'completed', confirm_status: 'unconfirmed' });
        expect(html).toContain('巡检完成');
        expect(html).toContain('color:var(--b)');
        expect(html).not.toContain('已审核');
    });

    test('running 未确认：巡检中', () => {
        const html = renderStatus({ test_status: 'running' });
        expect(html).toContain('巡检中');
    });

    test('已确认就显示已审核（绿色），不看巡检状态', () => {
        for (const st of ['completed', 'failed', 'running']) {
            const html = renderStatus({ test_status: st, confirm_status: 'confirmed' });
            expect(html).toContain('已审核');
            expect(html).toContain('color:var(--g)');
            expect(html).toContain('该巡检记录已确认审核');
        }
    });

    test('确认状态为其他值时不显示已审核', () => {
        const html = renderStatus({ test_status: 'completed', confirm_status: null });
        expect(html).not.toContain('已审核');
    });
});
