'use strict';

/**
 * AI 运维列表「列定义」的回归测试（三件事一起守）。
 *
 * 一、去掉「产品」列
 *    用户要求：产品已由顶部产品选择器限定，表里不用再重复一列。
 *    隐藏列偏好存在 localStorage，删列时必须升 storageKey，
 *    否则老用户本地存着 product，会出现「勾了但没这列」的错位。
 *
 * 二、「操作」列真正固定在右侧
 *    SmartTable 只在**列对象带 pinned === true** 时才注入 st-pinned-col + sticky；
 *    参数 pinnedRightColumns 只影响列顺序、不产生固定效果。
 *    而列映射如果把 pinned 字段丢掉，线上表现就是「没固定」。
 *    环境管理列表之所以一直是固定的，就是因为它的列定义里直接写了 pinned: true。
 *
 * 三、表格宽度不能超过容器
 *    曾经为了让表格「不被限高」把横向滚动关掉了，结果表宽 1284 > 容器 1122，
 *    右边被裁、过滤行与表格右边界对不上。
 *    现在用 table-layout:fixed + 按容器分配的列宽，这里校验列宽之和。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const OPS = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/ops.js'), 'utf8');
const CSS = fs.readFileSync(path.join(ROOT, 'Web_UI/css/pages.css'), 'utf8');

/** 取出 TH_COLUMNS 的列定义（key / width / pinned）。 */
function thColumns() {
    const start = OPS.indexOf('const TH_COLUMNS = [');
    const end = OPS.indexOf('const TH_COLUMNS_DEFAULT');
    expect(start).toBeGreaterThan(-1);
    const block = OPS.slice(start, end);
    const keys = [...block.matchAll(/key:\s*'([a-z_]+)'/g)].map((m) => m[1]);
    const widths = [...block.matchAll(/width:\s*'(\d+)px'/g)].map((m) => Number(m[1]));
    const pinned = [...block.matchAll(/key:\s*'([a-z_]+)'[\s\S]*?pinned:\s*true/g)].map((m) => m[1]);
    return { block, keys, widths, pinned };
}

const COLS = thColumns();

describe('AI 运维列表 · 去掉产品列', () => {
    test('TH_COLUMNS 里没有 product 列', () => {
        expect(COLS.keys).not.toContain('product');
        expect(COLS.block).not.toMatch(/key:\s*'product'/);
    });

    test('默认可见列里也没有 product', () => {
        const m = /const TH_COLUMNS_DEFAULT = \[([\s\S]*?)\]/.exec(OPS);
        expect(m).toBeTruthy();
        expect(m[1]).not.toContain('product');
    });

    test('删列后 storageKey 已升版（否则老用户本地偏好错位）', () => {
        const m = /storageKey:\s*'([^']+)'/.exec(OPS);
        expect(m).toBeTruthy();
        // v5 是删掉 product 列时的版本；再删/加列时必须继续往上加
        expect(Number(String(m[1]).replace(/\D/g, ''))).toBeGreaterThanOrEqual(5);
    });
});

describe('AI 运维列表 · 操作列固定在右侧', () => {
    test('actions 列带 pinned: true（SmartTable 只认这个）', () => {
        expect(COLS.pinned).toContain('actions');
    });

    test('列映射把 pinned 透传给 SmartTable（两处都要）', () => {
        // AI 运维表 + 运维总览 DataView，两处都曾把 pinned 丢掉
        expect(OPS).toContain('pinned: !!col.pinned');
        expect(OPS).toContain('pinned: col.pinned === true');
    });
});

describe('AI 运维列表 · 宽度不超出容器', () => {
    test('可见列宽 + 序号列 不超过容器 1122px', () => {
        const m = /const TH_COLUMNS_DEFAULT = \[([\s\S]*?)\]/.exec(OPS);
        const visible = [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);

        const start = OPS.indexOf('const TH_COLUMNS = [');
        const end = OPS.indexOf('const TH_COLUMNS_DEFAULT');
        const block = OPS.slice(start, end);

        let sum = 0;
        for (const key of visible) {
            const re = new RegExp("key:\\s*'" + key + "'[^\\n]*width:\\s*'(\\d+)px'");
            const hit = re.exec(block);
            expect(hit).toBeTruthy(); // 默认可见的列必须有宽度
            sum += Number(hit[1]);
        }
        const SERIAL_COL = 50;      // 序号列
        const CONTAINER = 1122;     // #ops-tab-content 可用宽度（1440 视口下实测）
        expect(sum + SERIAL_COL).toBeLessThanOrEqual(CONTAINER);
    });

    test('表格用 table-layout:fixed 按容器分配宽度', () => {
        // auto 布局以内容最小宽度为下限，9 列最小宽度仍会撑破容器
        expect(CSS).toMatch(/#ops-tab-content\.th-fill\s*>\s*#th-table-container\s+table\s*\{[^}]*table-layout:\s*fixed/);
    });
});

describe('AI 运维列表 · 运维配置列序', () => {
    test('环境IP 用 pinnedLeftColumns 排到最前（不是旧字段 pinnedColumns）', () => {
        expect(OPS).toContain("pinnedLeftColumns: ['cluster_ip']");
        // 旧字段 pinnedColumns 会被兼容逻辑一律排到末尾 —— 那正是「环境IP 跑到最后一列」的原因
        expect(OPS).not.toMatch(/pinnedColumns:\s*\[\s*'cluster_ip'/);
    });

    test('运维配置的过滤条靠左，「列设置」仍贴右', () => {
        expect(CSS).toContain('#ops-overview-data-view-container .env-quick-filters { margin-left: 0; }');
        expect(CSS).toMatch(/#ops-overview-data-view-container \.st-toolbar \.st-view-options\s*\{\s*margin-left:\s*auto/);
    });
});
