'use strict';

/**
 * 专项检查页面静态检查（Vue 迁移后）。
 *
 * 行为测试在：
 *   - frontend/src/modules/special-check/specialCheckModel.test.ts（列定义/筛选/持久化）
 *   - frontend/src/modules/special-check/SpecialCheckPage.test.ts（组件）
 *   - tests/e2e/platform-product-shell.spec.js（真实浏览器：列宽与居中）
 * 这里守住：列定义统一居中，名称/描述不再左对齐。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const MODEL = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/special-check/specialCheckModel.ts'), 'utf8');
const PAGE = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/special-check/SpecialCheckPage.vue'), 'utf8');

test('专项检查列定义全部居中（含名称/描述）', () => {
    for (const key of ['id', 'name', 'description', 'envs', 'types', 'deps', 'scope', 'ops']) {
        expect(MODEL).toMatch(new RegExp(`key: '${key}'[^\\n]*align: 'center'`));
    }
    expect(MODEL).not.toContain("align: 'left'");
});

test('专项检查表头与单元格跟随列定义居中，标签容器居中', () => {
    expect(PAGE).toContain('align: def.align,');
    expect(PAGE).toContain('titleAlign: def.align,');
    expect(PAGE).toContain("justify-content:center");
});
