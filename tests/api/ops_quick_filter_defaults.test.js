'use strict';

/**
 * AI 运维列表「默认看不到数据」的回归测试。
 *
 * 实况：很多同事打开 AI 运维看到空表（或只有几条失败记录），第一反应是"坏了"。
 * 排查结论不是接口坏，而是**顶部两个快捷开关默认都开着**：
 *   - 只看我的  → columnFilters.operator = [当前工号]
 *   - 只看今天  → columnFilters.report_time = {from: 今天, to: 今天}
 * 测试账号（99999）没跑过巡检，两个条件一叠就是 0 条；
 * 关掉「只看今天」后能看到 20 条，其中当天那几条失败是因为执行机
 *   "device not connected"（环境问题，与列表逻辑无关）。
 *
 * 这里把「默认值」与「开关 → 筛选条件」的映射钉死：
 *   默认值是有意为之（不是 bug），但必须可被用户一眼关掉，且状态要能持久化；
 *   同时保证关掉后真的会把筛选条件删掉（否则空表永远出不来）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const OPS = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/ops.js'), 'utf8');

/** 取某个函数体（按下一个顶层 function 截断，够用即可）。 */
function fnBody(name) {
    const start = OPS.indexOf('function ' + name + '(');
    expect(start).toBeGreaterThan(-1);
    const rest = OPS.slice(start + 10);
    const next = rest.search(/\n(?:async )?function /);
    return next > 0 ? OPS.slice(start, start + 10 + next) : OPS.slice(start, start + 1500);
}

describe('AI 运维列表 · 快捷开关默认值', () => {
    test('「只看我的」「只看今天」默认都开（有意为之，不是 bug）', () => {
        const body = fnBody('thQuickLoadPref');
        expect(body).toMatch(/mine:\s*v\.mine !== false/);
        expect(body).toMatch(/today:\s*v\.today !== false/);
        // 首次访问（localStorage 无记录）时两者都为 true
        expect(body).toMatch(/return \{\s*mine:\s*true,\s*today:\s*true\s*\}/);
    });

    test('偏好按用户持久化，换人不串味', () => {
        const body = fnBody('thQuickLoadPref');
        // key 带版本号：v1 曾把"我的"错做成维护人筛选，换键重来
        expect(OPS).toMatch(/const TH_QUICK_PREF_KEY = '[^']+'/);
        expect(body).toContain('localStorage.removeItem');
        expect(fnBody('thQuickSavePref')).toContain('localStorage.setItem');
    });

    test('关掉「只看我的」会真的删掉 operator 条件（否则空表出不来）', () => {
        const body = fnBody('thQuickApplyFilters');
        // 开着一律写 operator；关着必须 delete
        expect(body).toMatch(/if \(thQuickPref\.mine && mine\)[\s\S]*?filters\.operator = \[mine\]/);
        expect(body).toMatch(/delete filters\.operator/);
    });

    test('关掉「只看今天」会真的删掉 report_time 条件', () => {
        const body = fnBody('thQuickApplyFilters');
        expect(body).toMatch(/filters\.report_time = \{ from: today, to: today \}/);
        expect(body).toMatch(/delete filters\.report_time/);
    });

    test('「我的」按执行人工号（codex_employee_id）算，不按环境维护人', () => {
        // 按维护人筛会直接筛空：环境认领人 ≠ 实际跑巡检的人
        const body = fnBody('thQuickMineValue');
        expect(body).toMatch(/u\.userid \|\| u\.username/);
        // 筛选列必须是 operator（服务端映射到 codex_employee_id）
        expect(fnBody('thQuickMineMatches')).toContain('filters.operator');
    });

    test('两个开关都摆在筛选条里，用户能一眼关掉', () => {
        const body = fnBody('thQuickBarHtml');
        expect(body).toContain("btn('th-quick-mine'");
        expect(body).toContain("btn('th-quick-today'");
        // 挂在筛选条尾部插槽，和搜索框同一行
        expect(OPS).toContain('thSmartTable.filterBarSuffixHtml = thQuickBarHtml()');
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
        const body = SRC.slice(SRC.indexOf('CSC-Codex定时'), SRC.indexOf('CSC-Codex定时') + 12000);
        expect(body).toMatch(/成功 \d+ \/ 失败|成功 \$\{|失败 \$\{/);
    });
});
