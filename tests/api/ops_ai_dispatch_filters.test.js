'use strict';

/**
 * 下发 AI 巡检：时间范围与维护人筛选
 *
 * 2026-12-09 第二次调整：时间控件改为复用 Vue 组件
 *   —— 控件是 dfx-ops-time-range（naive-ui NDatePicker datetimerange），
 *      与「监控中心」用同一个组件、同一套预设，外观统一。
 *   P3 迁移后表单整体由 OpsAiTab.vue 渲染，直接消费 OpsTimeRange.vue，
 *   不再经过 old ops.js / LegacyWidgets 自定义元素桥接；值仍落在两个隐藏 input。
 *
 * 维护人：上方下拉已删除，筛选统一走表格列（这里只校验"确实删掉了"）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const MODULES = path.join(ROOT, 'frontend/src/modules/ops');
const HTML = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');
const AI_TAB_SRC = fs.readFileSync(path.join(MODULES, 'OpsAiTab.vue'), 'utf8');
const COMP = fs.readFileSync(path.join(MODULES, 'OpsTimeRange.vue'), 'utf8');
// 时间计算纯逻辑已抽到独立模块（可单测），预设定义在那里
const TIME_RANGE = fs.readFileSync(path.join(MODULES, 'timeRange.ts'), 'utf8');
const AI_MODEL_SRC = fs.readFileSync(path.join(MODULES, 'opsAiModel.ts'), 'utf8');
const TESTCLAW = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');

function loadAiModel(exportsList) {
    if (typeof require('module').stripTypeScriptTypes !== 'function') {
        throw new Error('当前 Node 不支持 stripTypeScriptTypes，需 Node 22.13+ / 24');
    }
    let js = require('module').stripTypeScriptTypes(AI_MODEL_SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(`${js}\n;__r = { ${exportsList.join(', ')} };`, sandbox);
    return sandbox.__r;
}

const model = loadAiModel(['defaultOpsAiTimeRange', 'TH_COLUMNS']);

describe('AI 巡检 · 时间范围控件', () => {
    test('表单里用 OpsTimeRange 组件承载', () => {
        expect(AI_TAB_SRC).toContain("import OpsTimeRange from './OpsTimeRange.vue'");
        expect(AI_TAB_SRC).toContain('<OpsTimeRange');
        expect(AI_TAB_SRC).toContain('id="ops-ai-time-range"');
        // 上一版手写面板的 DOM 必须已清除（旧页面与 app.html）
        for (const dead of ['ops-ai-time-combo', 'tf-time-panel', 'ops-ai-time-preset']) {
            expect(HTML).not.toContain(dead);
            expect(AI_TAB_SRC).not.toContain(dead);
        }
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
        expect(AI_TAB_SRC).not.toContain('tf-time-custom');
        expect(AI_TAB_SRC).not.toContain('tf-time-apply');
    });

    test('组件以 props/emit 直接接入 OpsAiTab（不再走自定义元素桥接）', () => {
        expect(AI_TAB_SRC).toContain(':start="rangeStart"');
        expect(AI_TAB_SRC).toContain(':end="rangeEnd"');
        expect(AI_TAB_SRC).toContain(':preset="rangePreset"');
        expect(AI_TAB_SRC).toContain('@change="onTimeRangeChange"');
        expect(COMP).toContain("(e: 'change', v: { start: string; end: string; preset: string }): void");
        // 旧自定义元素桥接已下线
        expect(HTML).not.toContain('<dfx-ops-time-range');
        expect(HTML).not.toContain('ops-ai-time-range');
    });
});

describe('AI 巡检 · 时间值的桥接', () => {
    test('两个隐藏 input 作为唯一值载体（供既有逻辑读取）', () => {
        expect(AI_TAB_SRC).toMatch(/<input id="ops-ai-start-date" type="hidden" :value="rangeStart" \/>/);
        expect(AI_TAB_SRC).toMatch(/<input id="ops-ai-end-date" type="hidden" :value="rangeEnd" \/>/);
        // 旧页面已不再承担表单渲染
        expect(HTML).not.toContain('id="ops-ai-start-date"');
        expect(HTML).not.toContain('id="ops-ai-end-date"');
    });

    test('表单提供时间变更处理并写回范围', () => {
        expect(AI_TAB_SRC).toContain('function onTimeRangeChange(value: { start: string; end: string; preset: string }): void');
        expect(AI_TAB_SRC).toContain('rangeStart.value = value.start;');
        expect(AI_TAB_SRC).toContain('rangeEnd.value = value.end;');
        expect(AI_TAB_SRC).toContain('rangePreset.value = value.preset;');
    });

    test('默认值仍是昨天 0 点 ~ 今天 0 点', () => {
        expect(AI_MODEL_SRC).toMatch(/const yesterday = new Date\(today\.getTime\(\) - 24 \* 60 \* 60 \* 1000\)/);
        const range = model.defaultOpsAiTimeRange(new Date(2026, 0, 15, 13, 45));
        expect(range).toEqual({ start: '2026-01-14T00:00', end: '2026-01-15T00:00' });
        expect(AI_TAB_SRC).toContain('const defaultRange = defaultOpsAiTimeRange();');
    });

    test('上一版手写面板的 JS 已彻底移除', () => {
        const sources = [AI_TAB_SRC, COMP, TIME_RANGE].join('\n');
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
            expect(sources).not.toContain(dead);
        }
    });
});

describe('AI 巡检 · 维护人筛选（只在表格里）', () => {
    test('上方表单不再有维护人下拉（避免两个重复入口）', () => {
        expect(HTML).not.toContain('ops-ai-maintainer-filter');
        expect(HTML).not.toContain('onOpsAiMaintainerChange()');
        expect(AI_TAB_SRC).not.toContain('ops-ai-maintainer-filter');
        expect(AI_TAB_SRC).not.toContain('onOpsAiMaintainerChange');
        expect(AI_MODEL_SRC).not.toContain('ops-ai-maintainer-filter');
        expect(AI_MODEL_SRC).not.toContain('function populateAiMaintainerFilter(');
        expect(AI_MODEL_SRC).not.toContain('function onOpsAiMaintainerChange(');
    });

    test('维护人筛选由表格列提供，且可筛选', () => {
        const col = model.TH_COLUMNS.find((item) => item.key === 'maintainer');
        expect(col).toBeTruthy();
        expect(col.label).toBe('维护人');
        expect(col.filterable).toBe(true);
        expect(col.filterType).toBe('select');
    });

    test('服务端支持按维护人过滤（映射到集群 IP），且 ACG 从 env_info 回落', () => {
        expect(TESTCLAW).toContain("filterValues('maintainer')");
        expect(TESTCLAW).toContain('meta.maintainerByIp');
        expect(TESTCLAW).toMatch(/platform_product_code = 'acg'/);
    });
});
