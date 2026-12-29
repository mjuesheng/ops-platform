'use strict';

/**
 * 采集记录列表的声明块曾因「删除旧经验库页」误删，导致打开列表时报
 * collectLogsSmartTable is not defined。P3 迁移后旧页面脚本
 * 退役，等价守护改为校验新实现 OpsCollectDialogs.vue / opsCollectModel.ts：
 * 列表数据源与常量必须声明，且所有读取都发生在声明之后。
 */
const fs = require('fs');
const path = require('path');

const MODULES = path.join(__dirname, '../../frontend/src/modules/ops');
const MODEL_SRC = fs.readFileSync(path.join(MODULES, 'opsCollectModel.ts'), 'utf8');
const DIALOG_SRC = fs.readFileSync(path.join(MODULES, 'OpsCollectDialogs.vue'), 'utf8');

describe('采集记录列表（新实现）', () => {
    test('采集记录常量与数据源都有声明', () => {
        expect(MODEL_SRC).toContain('export const COLLECT_LOGS_PAGE_SIZE = 20;');
        expect(MODEL_SRC).toContain('export const COLLECT_CONFIG_PAGE_SIZE = 50;');
        expect(DIALOG_SRC).toContain('const collectLogsList = shallowRef<CollectLogRow[]>([]);');
        expect(DIALOG_SRC).toContain('const collectLogsListVisible = ref(false);');
    });

    test('列表分页读取发生在数据源声明之后且只声明一次', () => {
        const decl = DIALOG_SRC.indexOf('const collectLogsList = shallowRef<CollectLogRow[]>([]);');
        const paginateAt = DIALOG_SRC.indexOf(
            'paginateRows(collectLogsList.value, logsListPage.value, COLLECT_LOGS_PAGE_SIZE)');
        const templateAt = DIALOG_SRC.indexOf('collectLogsList.length');
        expect(decl).toBeGreaterThan(-1);
        expect(paginateAt).toBeGreaterThan(-1);
        expect(templateAt).toBeGreaterThan(-1);
        // 首次读取时变量已声明，不会抛 ReferenceError
        expect(paginateAt).toBeGreaterThan(decl);
        expect(templateAt).toBeGreaterThan(decl);
        expect(DIALOG_SRC.match(/const collectLogsList = shallowRef<CollectLogRow\[\]>\(\[\]\);/g).length).toBe(1);
    });

    test('列表分页每页 20 条且使用统一分页模型', () => {
        expect(MODEL_SRC).toContain('export function paginateRows<T>(rows: T[], page: number, pageSize: number)');
        expect(DIALOG_SRC).not.toContain('new SmartTable');
        // 新实现不再依赖旧页面脚本
        expect(DIALOG_SRC).not.toContain('ops.js');
    });
});
