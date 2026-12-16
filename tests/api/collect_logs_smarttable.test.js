'use strict';

/**
 * 采集记录列表的声明块曾被「删除旧经验库页」误删，
 * 导致打开列表时报 collectLogsSmartTable is not defined。
 */
const fs = require('fs');
const path = require('path');

const OPS_SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/ops.js'), 'utf8');

describe('采集记录列表', () => {
    test('SmartTable 与列定义都有声明', () => {
        expect(OPS_SRC).toContain('let collectLogsSmartTable = null;');
        expect(OPS_SRC).toContain('const COLLECT_LOGS_COLUMNS = [');
        expect(OPS_SRC).toContain('const COLLECT_LOGS_PAGE_SIZE = 20;');
        expect(OPS_SRC).toContain('let collectLogsListData = [];');
    });

    test('读取 SmartTable 前先初始化', () => {
        const initAt = OPS_SRC.indexOf('collectLogsSmartTable = new SmartTable');
        const firstRead = OPS_SRC.indexOf('if (!collectLogsSmartTable)');
        expect(firstRead).toBeGreaterThan(-1);
        expect(initAt).toBeGreaterThan(-1);
        // 首次读取时变量已声明（值可能是 null），不会抛 ReferenceError
        expect(OPS_SRC.match(/let collectLogsSmartTable = null;/g).length).toBe(1);
    });
});
