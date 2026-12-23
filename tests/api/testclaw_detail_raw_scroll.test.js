'use strict';

/**
 * AI 运维详情弹窗「原始输出」不再嵌套滚动：
 * 逐节点输出 .tc-node pre 与检查命令 .tc-check-cmd pre 不能自带 max-height/overflow:auto，
 * 否则外层主列滚到底仍看不到被内层裁掉的内容（生产 913a77fb）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const CSS = fs.readFileSync(path.join(ROOT, 'Web_UI/css/pages.css'), 'utf8');

describe('AI 运维详情原始输出不嵌套滚动', () => {
    test('.tc-node pre 不再限制 max-height 且 overflow:visible', () => {
        const m = CSS.match(/\.tc-node pre\{[^}]*\}/);
        expect(m).toBeTruthy();
        expect(m[0]).not.toContain('max-height');
        expect(m[0]).not.toContain('overflow:auto');
        expect(m[0]).toContain('overflow:visible');
    });

    test('.tc-check-cmd pre 不再限制 max-height 且 overflow:visible', () => {
        const m = CSS.match(/\.tc-check-cmd pre\{[^}]*\}/);
        expect(m).toBeTruthy();
        expect(m[0]).not.toContain('max-height');
        expect(m[0]).not.toContain('overflow:auto');
        expect(m[0]).toContain('overflow:visible');
    });
});
