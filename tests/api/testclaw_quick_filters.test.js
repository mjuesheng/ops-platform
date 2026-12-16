'use strict';

/**
 * AI 运维历史（TH 表）上方的两个快捷开关：
 *   - 只看我的：maintainer = 当前用户
 *   - 只看今天：report_time = 今天 ~ 今天
 *
 * 默认都开；表头里直接改「维护人 / 上报时间」时，开关要跟着变，
 * 不能出现“开关还亮着、表格其实已经按别的条件过滤”的状态。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const src = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/ops.js'), 'utf8');

describe('快捷开关：位置与默认值', () => {
    test('两个按钮在 SmartTable 筛选条里，和搜索同一行，默认开启', () => {
        expect(src).toContain('function thQuickBarHtml()');
        expect(src).toContain("btn('th-quick-mine', 'mine', pref.mine, '只看我的')");
        expect(src).toContain("btn('th-quick-today', 'today', pref.today, '只看今天')");
        // 通过筛选条尾部插槽注入，排在「清除筛选」之后；不再单独堆在表格上方
        expect(src).toContain('thSmartTable.filterBarSuffixHtml = thQuickBarHtml();');
        const st = fs.readFileSync(
            path.join(ROOT, 'Web_UI/common/smart-table.js'), 'utf8');
        expect(st).toContain('this.filterBarSuffixHtml = options.filterBarSuffixHtml');
        // 插槽在清除筛选按钮之后
        const suffixIdx = st.indexOf('${this.filterBarSuffixHtml || \'\'}');
        const clearIdx = st.indexOf('清除筛选${filterCount');
        expect(suffixIdx).toBeGreaterThan(clearIdx);
        expect(src).not.toContain('id="th-quick-filters"');
        // 没有多余说明
        expect(src).not.toContain('改表头筛选时会自动同步');
    });

    test('默认偏好两项都开，且按用户单独持久化', () => {
        expect(src).toContain("const TH_QUICK_PREF_KEY = 'ops_testclaw_quick_filters_v2'");
        expect(src).toContain('return { mine: true, today: true };');
        expect(src).toContain('localStorage.setItem(TH_QUICK_PREF_KEY');
    });

    test('当前用户按工号识别（执行人），不用环境维护人', () => {
        expect(src).toContain('api.getUserInfo()');
        expect(src).toContain('thCurrentUser = (user && user.data) ? user.data : (user || window.currentUser || {});');
        expect(src).toContain("return String(u.userid || u.username || '').trim();");
    });
});

describe('快捷开关：写进 SmartTable 的真实筛选条件', () => {
    test('只看我的 → operator（codex_employee_id）单选当前用户；关闭则删掉', () => {
        expect(src).toContain('filters.operator = [mine];');
        expect(src).toContain('delete filters.operator;');
        const backend = fs.readFileSync(
            path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');
        expect(backend).toContain("addInFilter('t.codex_employee_id', filterValues('operator'));");
    });

    test('只看今天 → report_time 的 from/to 都是今天', () => {
        expect(src).toContain("filters.report_time = { from: today, to: today };");
        expect(src).toContain('delete filters.report_time;');
    });

    test('切换后回第一页并重新拉数据', () => {
        expect(src).toContain('thSmartTable.currentPage = 1;');
        expect(src).toContain('thSmartTable._triggerServerLoad();');
    });
});

describe('与表头直接筛选的联动', () => {
    test('每次服务端加载前，从真实筛选反推开关状态', () => {
        expect(src).toContain('thSmartTable._triggerServerLoad = function () {');
        expect(src).toContain('thQuickSyncFromFilters();');
        // 只包一次
        expect(src).toContain('if (!thSmartTable._thQuickHooked)');
        expect(src).toContain('thSmartTable._thQuickHooked = true;');
    });

    test('执行人必须是唯一且等于我，才算“只看我的”', () => {
        expect(src).toContain('const fv = filters && filters.operator;');
        expect(src).toContain('return fv.length === 1 && String(fv[0]) === mine;');
        expect(src).toContain('if (typeof fv === \'string\') return fv === mine;');
    });

    test('清掉上一版误写在维护人上的“我的”筛选', () => {
        expect(src).toContain('legacy.indexOf(String(fv[0])) !== -1');
        expect(src).toContain('delete filters.maintainer;');
    });

    test('日期必须正好是今天一天，才算“只看今天”', () => {
        expect(src).toContain('return fv.from === today && fv.to === today;');
    });

    test('联动结果会持久化，下次打开保持用户最后的选择', () => {
        expect(src).toContain('thQuickPref.mine = mine;');
        expect(src).toContain('thQuickPref.today = today;');
        expect(src).toContain('thQuickSyncFromFilters();');
    });

    test('初始化时先写条件再渲染/请求', () => {
        expect(src).toContain('thQuickInit();\n    thSmartTable.render();');
    });
});

describe('日期范围筛选：不因值类型不同崩掉', () => {
    test('daterange 的值是对象，构造选项列表前先归一成数组', () => {
        const st = fs.readFileSync(
            path.join(ROOT, 'Web_UI/common/smart-table.js'), 'utf8');
        // 曾经直接 this.columnFilters[key] 当数组用，daterange 传对象时
        // filterVal.indexOf is not a function，筛选弹窗打不开。
        expect(st).toContain('const filterVal = Array.isArray(this.columnFilters[key]) ? this.columnFilters[key] : [];');
        expect(st).not.toContain('const filterVal = this.columnFilters[key] || [];');
    });
});

describe('集群IP：可输入筛选 + 数字字典序', () => {
    test('列筛选改为 searchselect，表头弹窗带搜索输入框', () => {
        expect(src).toContain("filterType: 'searchselect'");
        const st = fs.readFileSync(
            path.join(ROOT, 'Web_UI/common/smart-table.js'), 'utf8');
        expect(st).toContain("colFilterType === 'searchselect'");
        expect(st).toContain('filterSelectOptions(input)');
        expect(st).toContain('data-opt-label=');
    });

    test('IP 选项按数字大小排序（10.84.7.9 在 10.84.7.10 前）', () => {
        const backend = fs.readFileSync(
            path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');
        expect(backend).toContain("localeCompare(b, 'zh-CN', { numeric: true })");
    });
});
