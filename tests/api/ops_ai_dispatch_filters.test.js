'use strict';

/**
 * 下发 AI 巡检：时间范围与维护人筛选
 *
 * 2026-12-09 第二次调整：时间控件改为复用 Vue 组件
 *   —— 控件是 dfx-ops-time-range（naive-ui NDatePicker datetimerange），
 *      与「监控中心」用同一个组件、同一套预设，外观统一。
 *   legacy 侧只做桥接：监听 ops-ai-time-change，把值写进两个隐藏 input。
 *
 * 维护人：上方下拉已删除，筛选统一走表格列（这里只校验"确实删掉了"）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const HTML = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');
const OPS = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/ops.js'), 'utf8');
const COMP = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/OpsTimeRange.vue'), 'utf8');
// 时间计算纯逻辑已抽到独立模块（可单测），预设定义在那里
const TIME_RANGE = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/timeRange.ts'), 'utf8');
const WIDGETS = fs.readFileSync(path.join(ROOT, 'frontend/src/components/LegacyWidgets.vue'), 'utf8');
const TESTCLAW = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');

describe('AI 巡检 · 时间范围控件', () => {
    test('表单里用 dfx-ops-time-range 自定义元素承载', () => {
        expect(HTML).toContain('<dfx-ops-time-range');
        expect(HTML).toContain('id="ops-ai-time-range"');
        // 上一版手写面板的 DOM 必须已清除
        expect(HTML).not.toContain('ops-ai-time-combo');
        expect(HTML).not.toContain('tf-time-panel');
        expect(HTML).not.toContain('ops-ai-time-preset');
    });

    test('组件用 naive-ui 的 datetimerange（与监控中心同款）', () => {
        expect(COMP).toContain("import { NDatePicker } from 'naive-ui'");
        expect(COMP).toContain('type="datetimerange"');
        expect(COMP).toContain(':shortcuts="shortcuts"');
        expect(COMP).toContain(":actions=\"['confirm']\"");
    });

    test('预设包含 6 小时 / 24 小时 / 7 天（均有 15 分钟到 30 天）', () => {
        for (const [label, minutes] of [
            ['15 分钟', 15], ['1 小时', 60], ['6 小时', 360],
            ['24 小时', 1440], ['7 天', 10080], ['15 天', 21600], ['30 天', 43200],
        ]) {
            expect(TIME_RANGE).toContain(`label: '${label}'`);
            expect(TIME_RANGE).toContain(`minutes: ${minutes}`);
        }
        // 组件本身不再自己定义预设，只消费
        expect(COMP).toContain("from './timeRange'");
        expect(COMP).not.toContain("label: '15 分钟'");
    });

    test('自定义时间窗由日历选择（组件内建，不再自造输入框）', () => {
        // datetimerange 自带起止时间输入与日历面板
        expect(COMP).toContain('start-placeholder');
        expect(COMP).toContain('end-placeholder');
        // 不再有上一版的手写自定义窗 DOM
        expect(HTML).not.toContain('tf-time-custom');
        expect(HTML).not.toContain('tf-time-apply');
    });

    test('自定义元素已注册并接入 LegacyWidgets', () => {
        expect(WIDGETS).toContain("customElements.get('dfx-ops-time-range')");
        expect(WIDGETS).toContain('OpsTimeRange');
        expect(WIDGETS).toContain('ops-ai-time-change');
    });
});

describe('AI 巡检 · 时间值的桥接', () => {
    test('两个隐藏 input 作为唯一值载体（供既有逻辑读取）', () => {
        expect(HTML).toContain('id="ops-ai-start-date"');
        expect(HTML).toContain('id="ops-ai-end-date"');
        expect(HTML).toMatch(/<input type="hidden" id="ops-ai-start-date">/);
    });

    test('ops.js 提供桥接函数并监听组件事件', () => {
        expect(OPS).toContain('function initOpsAiTimeRange()');
        expect(OPS).toContain('function onOpsAiTimeChange(ev)');
        expect(OPS).toContain('function setOpsAiTimeValue(start, end)');
        expect(OPS).toContain('function defaultOpsAiTimeRange()');
        expect(OPS).toContain("addEventListener('ops-ai-time-change'");
        expect(OPS).toContain('initOpsAiTimeRange();');
    });

    test('默认值仍是昨天 0 点 ~ 今天 0 点', () => {
        expect(OPS).toMatch(/const yesterday = new Date\(today\.getTime\(\) - 24 \* 60 \* 60 \* 1000\)/);
    });

    test('上一版手写面板的 JS 已彻底移除', () => {
        for (const dead of [
            'function toggleOpsAiTimePanel',
            'function pickOpsAiTimePreset',
            'function applyOpsAiCustomTime',
            'function syncOpsAiTimeBtnText',
            'function bindOpsAiTimeOutside',
            'function closeOpsAiTimePanel',
            'function initOpsAiTimePreset',
            'function onOpsAiTimePresetChange',
            'function opsAiTimePresetRange',
            'function applyOpsAiTimePreset',
            'function markOpsAiTimeCustom',
        ]) {
            expect(OPS).not.toContain(dead);
        }
    });
});

describe('AI 巡检 · 维护人筛选（只在表格里）', () => {
    test('上方表单不再有维护人下拉（避免两个重复入口）', () => {
        expect(HTML).not.toContain('ops-ai-maintainer-filter');
        expect(HTML).not.toContain('onOpsAiMaintainerChange()');
        expect(OPS).not.toContain('function populateAiMaintainerFilter(');
        expect(OPS).not.toContain('function onOpsAiMaintainerChange(');
    });

    test('维护人筛选由表格列提供，且可筛选', () => {
        expect(OPS).toMatch(/\{ key: 'maintainer',\s+label: '维护人'/);
        expect(OPS).toMatch(/filterType: 'select'/);
        expect(OPS).toContain("'maintainer'");
    });

    test('服务端支持按维护人过滤（映射到集群 IP），且 ACG 从 env_info 回落', () => {
        expect(TESTCLAW).toContain("filterValues('maintainer')");
        expect(TESTCLAW).toContain('meta.maintainerByIp');
        expect(TESTCLAW).toMatch(/platform_product_code = 'acg'/);
    });
});
