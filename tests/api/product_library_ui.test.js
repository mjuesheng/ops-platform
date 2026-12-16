'use strict';

/**
 * 产品知识库页面静态检查（Vue 迁移后）。
 *
 * 行为测试在：
 *   - frontend/src/modules/product-library/productLibraryModel.test.ts（纯函数）
 *   - frontend/src/modules/product-library/ProductLibraryPanel.test.ts（组件）
 * 这里守住：页面结构、只读接口、旧 legacy 文件不再被引用。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const VUE = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/product-library/ProductLibraryPanel.vue'), 'utf8');
const MODEL = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/product-library/productLibraryModel.ts'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');

test('产品知识库在 app.html 中以 Vue 组件挂载，旧 product-library.js 已退役', () => {
    expect(HTML).toContain('id="kb-panel-product"');
    expect(HTML).toContain('<dfx-product-library-page');
    expect(HTML).not.toContain('pages/product-library.js');
    expect(fs.existsSync(path.join(ROOT, 'Web_UI/pages/product-library.js'))).toBe(false);
});

test('仍保留知识库两个全局桥：switchKbTab / kbRefresh', () => {
    expect(VUE).toContain('function switchKbTab(');
    expect(VUE).toContain('function kbRefresh(');
    expect(VUE).toContain('win.switchKbTab');
    expect(VUE).toContain('win.kbRefresh');
    expect(VUE).toContain('destroyProductLibraryPage');
});

test('只读接口与旧的持久化键保持一致', () => {
    expect(MODEL).toContain("'/api/testclaw/product-library'");
    expect(MODEL).toContain('product_library_columns');
    expect(MODEL).toContain('product_library_columns_state');
    expect(VUE + MODEL).not.toMatch(/method:\s*['"](POST|PUT|DELETE|PATCH)['"]/);
});

test('抽屉与详情字段沿用旧结构', () => {
    for (const id of ['pl-head', 'pl-sync-warning', 'pl-table', 'pl-mask', 'pl-drawer', 'pl-d-title', 'pl-d-kid', 'pl-d-body']) {
        expect(VUE).toContain(`id="${id}"`);
    }
    for (const title of ['适用范围', '知识陈述', '来源引用', '派生结论', '知识缺口', '原始卡片 JSON']) {
        expect(VUE).toContain(title);
    }
    expect(VUE).toContain('kb-card-title');
});
