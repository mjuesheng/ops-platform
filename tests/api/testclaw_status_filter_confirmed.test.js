'use strict';

/**
 * AI 运维历史的「状态」列筛选：列表把已审核（confirm_status='confirmed'）
 * 并进状态列展示，筛选项也要有「已审核」；按巡检状态筛时须排除已确认记录。
 */
const fs = require('fs');
const path = require('path');

const { buildStatusFilter } = require('../../Service/dfx_platform/testclaw');

const ROOT = path.join(__dirname, '../..');
const BACKEND = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');
const OPS = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/ops.js'), 'utf8');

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
        expect(BACKEND).not.toContain('addInFilter(RESULT_STATUS_SQL, filterValues(\'test_status\'))');
    });

    test('筛选项查询带 confirm_status，并把 confirmed 加入状态选项', () => {
        expect(BACKEND).toContain('SELECT DISTINCT ${RESULT_STATUS_SQL} AS status, t.confirm_status,');
        expect(BACKEND).toContain("if (r.confirm_status === 'confirmed') status.push('confirmed');");
    });

    test('页面状态文案含「已审核」', () => {
        const matches = OPS.match(/'confirmed': '已审核'/g) || [];
        expect(matches.length).toBeGreaterThanOrEqual(2);
        expect(OPS).toContain("(col.key === 'test_type' || col.key === 'test_status') ? statusLabels");
    });
});
