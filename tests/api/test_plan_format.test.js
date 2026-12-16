'use strict';

/**
 * 测试计划"整理为标准格式"按钮 — 宽松解析器单元测试
 *
 * 测试对象：Web_UI/pages/test-plan.js 中的 tpLooseParseItems / tpSerializeCardsToText / tpSerializeCardsToWeekText
 *
 * 测试方式：test-plan.js 是浏览器端 script（function 挂在闭包内），用 vm.runInContext 在沙箱里执行，
 * 然后从 sandbox 上读取函数。沙箱补最小化的 document/window/fetch mock 避免顶层语句报错。
 *
 * 拆分说明（阶段 0.4）：原来这里硬编码"读 Web_UI/pages/test-plan.js 这一个文件"，
 * 导致页面一旦拆成多个文件，本测试必然全挂。现在改成按下面的清单顺序拼接后一起执行，
 * 拆分时只需把拆出来的文件按依赖顺序追加进 TEST_PLAN_SOURCES，本测试的逻辑不用动。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

// 顺序即拼接顺序：被依赖的放前面
const TEST_PLAN_SOURCES = [
    path.resolve(__dirname, '../../Web_UI/pages/test-plan.js'),
];

function loadSandbox() {
    const missing = TEST_PLAN_SOURCES.filter(file => !fs.existsSync(file));
    if (missing.length) {
        // 明确报"源文件不见了"，而不是让沙箱里的 ReferenceError 混淆判断
        throw new Error('test-plan 源文件缺失：' + missing.join(', '));
    }
    // 用换行 + 分号分隔，避免前一个文件末行缺分号时与后一个文件粘连成语法错误
    const src = TEST_PLAN_SOURCES
        .map(file => fs.readFileSync(file, 'utf8'))
        .join('\n;\n');
    const sandbox = {
        console,
        document: {
            addEventListener: () => {},
            querySelectorAll: () => [],
            getElementById: () => null,
        },
        window: { addEventListener: () => {} },
        fetch: () => Promise.resolve({ json: async () => ({}) }),
        setTimeout, clearTimeout,
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    return sandbox;
}

function toMpCards(items) {
    return items.map(it => ({
        status: it.status || 'todo',
        status_text: it.status_text || '',
        name: it.name || '',
        owner: it.owner || '',
        workload: it.workload !== null && it.workload !== undefined ? it.workload : '',
        wrap: false,
    }));
}

function toWpCards(items) {
    return items.map(it => ({
        status: it.status || 'todo',
        status_text: it.status_text || '',
        remark: it.remark || '',
        name: it.name || '',
        owner: it.owner || '',
        workload: it.workload !== null && it.workload !== undefined ? it.workload : '',
        wrap: false,
    }));
}

describe('test-plan 整理为标准格式 — tpLooseParseItems', () => {
    let sandbox;
    beforeAll(() => { sandbox = loadSandbox(); });

    test('1. 纯描述无字段 → 1 事项，描述对，其他字段空占位', () => {
        const items = sandbox.tpLooseParseItems('完成 HCI 7.0.0 SRM 容灾测试方案设计');
        expect(items).toHaveLength(1);
        expect(items[0].name).toBe('完成 HCI 7.0.0 SRM 容灾测试方案设计');
        expect(items[0].owner).toBe('');
        expect(items[0].workload).toBeNull();
        expect(items[0].status).toBe('todo');
        expect(items[0].status_text).toBe('');
    });

    test('2. 描述+责任人+工作量但无进展 → 周模式 [计划] 完整 + [进展] 进度空', () => {
        const text = '完成HCI7.0.0 SRM容灾测试方案设计\n责任人：郝伟59032\n工作量：5人天';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(1);
        expect(items[0].owner).toBe('@郝伟59032');
        expect(items[0].workload).toBe(5);
        expect(items[0].status).toBe('todo');

        const out = sandbox.tpSerializeCardsToWeekText(toWpCards(items));
        expect(out).toContain('[计划]');
        expect(out).toContain('[进展]');
        expect(out).toContain('1）完成HCI7.0.0 SRM容灾测试方案设计');
        expect(out).toContain('2）责任人：@郝伟59032');
        expect(out).toContain('3）工作量：5人天');
        // [进展] 段进展为空（保留占位行）
        const progSection = out.split('[进展]')[1];
        expect(progSection).toContain('1）进展：');
    });

    test('3. 已有 [计划]+[进展] 但事项数不对齐 → 按序号合并，缺的留空', () => {
        const text = '[计划]\n事项1：\n  1）完成方案设计\n  2）责任人：@郝伟59032\n  3）工作量：5人天\n  4）进展：60%\n\n[进展]\n事项1:\n  1）进展：60%\n  2）备注：测试';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(1);
        expect(items[0].name).toBe('完成方案设计');
        expect(items[0].owner).toBe('@郝伟59032');
        expect(items[0].workload).toBe(5);
        expect(items[0].status).toBe('prog');
        expect(items[0].status_text).toBe('60%');
        expect(items[0].remark).toBe('测试');

        const out = sandbox.tpSerializeCardsToWeekText(toWpCards(items));
        const progSection = out.split('[进展]')[1];
        expect(progSection).toContain('1）进展：60%');
        expect(progSection).toContain('2）备注：测试');
    });

    test('4. 多事项空行分隔 → 每块 1 事项', () => {
        const text = '事项1完成方案设计\n责任人：郝伟59032\n\n事项2做性能测试\n责任人：李四12345\n工作量：3人天';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(2);
        expect(items[0].name).toBe('事项1完成方案设计');
        expect(items[0].owner).toBe('@郝伟59032');
        expect(items[1].name).toBe('事项2做性能测试');
        expect(items[1].owner).toBe('@李四12345');
        expect(items[1].workload).toBe(3);
    });

    test('5. "1、xxx 2、yyy" 无空行 → 按行首编号切事项', () => {
        const text = '1、第一项\n2、第二项';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(2);
        expect(items[0].name).toBe('第一项');
        expect(items[1].name).toBe('第二项');
    });

    test('6. 多行描述（中间空行不切）→ 多行用 \\n 连接到 name', () => {
        const text = '第一行描述\n第二行描述\n\n第二事项';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(2);
        expect(items[0].name).toBe('第一行描述\n第二行描述');
        expect(items[1].name).toBe('第二事项');
    });

    test('7. 月计划模式（无 [进展] 段）→ 进展抽到 4）进展，留空或填百分比', () => {
        const text = '完成HCI7.0.0 SRM容灾测试方案设计\n进展：50%';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(1);
        expect(items[0].status).toBe('prog');
        expect(items[0].status_text).toBe('50%');

        const out = sandbox.tpSerializeCardsToText(toMpCards(items));
        expect(out).toContain('1）完成HCI7.0.0 SRM容灾测试方案设计');
        expect(out).toContain('2）责任人：');
        expect(out).toContain('3）工作量：人天');
        expect(out).toContain('4）进展：50%');
    });

    test('8. 空文本 → 返回空数组', () => {
        expect(sandbox.tpLooseParseItems('')).toEqual([]);
        expect(sandbox.tpLooseParseItems('   \n\n  ')).toEqual([]);
    });

    test('9. 已完成/阻塞进展识别', () => {
        const text = '事项1\n进展：~~已完成~~\n\n事项2\n进展：~~阻塞~~';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(2);
        expect(items[0].status).toBe('done');
        expect(items[1].status).toBe('block');
    });

    test('10. 责任人多种格式识别 (@前缀/无@/带括号工号)', () => {
        const cases = [
            { input: '事项1\n责任人：@郝伟59032', expectOwner: '@郝伟59032' },
            { input: '事项1\n责任人：郝伟59032', expectOwner: '@郝伟59032' },
            { input: '事项1\n责任人：郝伟(59032)', expectOwner: '@郝伟59032' },
        ];
        for (const c of cases) {
            const items = sandbox.tpLooseParseItems(c.input);
            expect(items[0].owner).toBe(c.expectOwner);
        }
    });

    test('11. 工作量多种单位识别 (人天/天/人/d/D/day/人/天)', () => {
        const cases = [
            '事项1\n工作量：5人天',
            '事项1\n工作量：5天',
            '事项1\n工作量：5人',
            '事项1\n工作量：5d',
            '事项1\n工作量：5D',
            '事项1\n工作量：5day',
            '事项1\n工作量：5.5人天',
            '事项1\n工作量：5',
        ];
        const expected = [5, 5, 5, 5, 5, 5, 5.5, 5];
        for (let i = 0; i < cases.length; i++) {
            const items = sandbox.tpLooseParseItems(cases[i]);
            expect(items[0].workload).toBe(expected[i]);
        }
    });

    test('12. 行首编号 + 顿号切事项（用户列举 1、2、3、 无空行）', () => {
        const text = '1、工作1 1d\n2、工作2 2d\n3、工作3 3d';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(3);
        expect(items[0].name).toBe('工作1');
        expect(items[0].workload).toBe(1);
        expect(items[1].name).toBe('工作2');
        expect(items[1].workload).toBe(2);
        expect(items[2].name).toBe('工作3');
        expect(items[2].workload).toBe(3);
    });

    test('13. 行首编号 + 点号 / 半角括号切事项', () => {
        const cases = [
            '1.工作A 1天\n2.工作B 2天',
            '1)工作A 1天\n2)工作B 2天',
            '1）工作A 1天\n2）工作B 2天',
        ];
        for (const t of cases) {
            const items = sandbox.tpLooseParseItems(t);
            expect(items).toHaveLength(2);
            expect(items[0].name).toBe('工作A');
            expect(items[0].workload).toBe(1);
            expect(items[1].name).toBe('工作B');
        }
    });

    test('14. 描述尾随工作量识别（"工作1 1d" / "工作2 2天"）', () => {
        const items = sandbox.tpLooseParseItems('完成容灾方案设计 1d');
        expect(items[0].name).toBe('完成容灾方案设计');
        expect(items[0].workload).toBe(1);
        const items2 = sandbox.tpLooseParseItems('完成容灾方案设计 2.5人天');
        expect(items2[0].name).toBe('完成容灾方案设计');
        expect(items2[0].workload).toBe(2.5);
    });

    test('15. [进展] 段事项名称沿用 [计划] 段，按出现顺序对齐', () => {
        const text = '[计划]\n事项1：\n  1）完成方案设计\n  2）责任人：@郝伟59032\n  3）工作量：5人天\n\n[进展]\n  1）进展：60%\n  2）备注：测试中';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(1);
        expect(items[0].name).toBe('完成方案设计');
        expect(items[0].owner).toBe('@郝伟59032');
        expect(items[0].status).toBe('prog');
        expect(items[0].status_text).toBe('60%');
        expect(items[0].remark).toBe('测试中');
    });

    test('16. 标准格式字段行（1）2）3）4）后跟关键字:值）不被当成事项边界', () => {
        const text = '事项1：\n  1）完成方案设计\n  2）责任人：@郝伟59032\n  3）工作量：5人天\n  4）进展：60%';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(1);
        expect(items[0].name).toBe('完成方案设计');
        expect(items[0].owner).toBe('@郝伟59032');
        expect(items[0].workload).toBe(5);
        expect(items[0].status).toBe('prog');
        expect(items[0].status_text).toBe('60%');
    });

    test('17. [进展] 段多事项无标题，1）进展/2）进展 按行切分对齐 [计划]', () => {
        const text = '[计划]\n1、工作A 5人天\n2、工作B 3人天\n\n[进展]\n1）进展：60%\n2）进展：30%';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(2);
        expect(items[0].name).toBe('工作A');
        expect(items[0].workload).toBe(5);
        expect(items[0].status).toBe('prog');
        expect(items[0].status_text).toBe('60%');
        expect(items[1].name).toBe('工作B');
        expect(items[1].workload).toBe(3);
        expect(items[1].status_text).toBe('30%');
    });

    test('18. [进展] 段无 [计划] 段：1）进展/2）进展 也按行切分多事项', () => {
        const items = sandbox.tpLooseParseItems('[进展]\n1）进展：60%\n2）进展：30%');
        expect(items).toHaveLength(2);
        expect(items[0].status_text).toBe('60%');
        expect(items[1].status_text).toBe('30%');
    });

    test('19. 单事项多字段无标题(1）责任人 2）工作量 3）进展)不切，视为1事项', () => {
        const text = '1）完成方案\n2）责任人：@郝伟59032\n3）工作量：5人天';
        const items = sandbox.tpLooseParseItems(text);
        expect(items).toHaveLength(1);
        expect(items[0].name).toBe('完成方案');
        expect(items[0].workload).toBe(5);
    });
});

describe('test-plan 透视表导入 — tpIsBinaryExcel（真实二进制 Excel 检测）', () => {
    const sandbox = loadSandbox();
    const U8 = v => new TextEncoder().encode(v);

    test('1. 识别真实 .xls 二进制(OLE2 魔数 D0 CF 11 E0...)', () => {
        const file = { name: '计划.xls' };
        const buf = new Uint8Array([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).buffer;
        expect(sandbox.tpIsBinaryExcel(file, buf)).toBe(true);
    });

    test('2. .xlsx 扩展名直接判定为二进制', () => {
        expect(sandbox.tpIsBinaryExcel({ name: '计划.xlsx' }, new ArrayBuffer(4))).toBe(true);
    });

    test('3. HTML 伪 xls(含 <table>) 判定为非二进制', () => {
        const file = { name: 'template.xls' };
        const buf = U8('<html><body><table><tr><td>x</td></tr></table></body></html>').buffer;
        expect(sandbox.tpIsBinaryExcel(file, buf)).toBe(false);
    });

    test('4. 纯文本非二进制 判定为非二进制', () => {
        const file = { name: 'note.txt' };
        const buf = U8('hello world 不是二进制').buffer;
        expect(sandbox.tpIsBinaryExcel(file, buf)).toBe(false);
    });

    test('5. 无扩展名的小文件且非魔数 判定为非二进制', () => {
        const file = { name: 'unknown' };
        const buf = new ArrayBuffer(4);
        expect(sandbox.tpIsBinaryExcel(file, buf)).toBe(false);
    });
});

