/**
 * 总览统计分桶：按经验判定（verdict）计，含 manual_processing
 */
const { computeVerdictStats } = require('../../Service/dfx_platform/testclaw');

const row = (verdict, disposition) => ({ verdict, disposition });

describe('computeVerdictStats', () => {
    test('五类经验判定各自成桶', () => {
        const r = computeVerdictStats([
            row('suspected_bug'),
            row('suspected_bug'),
            row('known_bug'),
            row('known_non_bug'),
            row('manual_processing'),
            row('pending'),
        ]);
        expect(r).toEqual({
            suspected_bug: 2, pending: 1, known_bug: 1,
            known_non_bug: 1, manual_processing: 1,
        });
    });

    // 原先 manual_processing 不在任何桶里，总数会大于各项之和
    test('manual_processing 不再被漏掉', () => {
        const r = computeVerdictStats([row('manual_processing'), { verdict: 'manual_processing' }]);
        expect(r.manual_processing).toBe(2);
    });

    test('verdict 为空或未识别归入待确认', () => {
        const r = computeVerdictStats([row(null), row(''), row('something_new')]);
        expect(r.pending).toBe(3);
    });

    test('与 disposition 无关：同一条记录不会因诊断结果改变经验判定分桶', () => {
        const r = computeVerdictStats([row('suspected_bug', 'product_issue')]);
        expect(r.suspected_bug).toBe(1);
        expect(r.known_bug).toBe(0);
    });

    test('空数组全零，五桶之和恒等于总数', () => {
        expect(Object.values(computeVerdictStats([])).reduce((a, b) => a + b, 0)).toBe(0);
        const rows = [row('suspected_bug'), row('pending'), row('known_bug'),
            row('known_non_bug'), row('manual_processing'), row('')];
        expect(Object.values(computeVerdictStats(rows)).reduce((a, b) => a + b, 0)).toBe(rows.length);
    });
});
