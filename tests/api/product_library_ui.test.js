'use strict';

/**
 * 产品知识库页面静态检查（Vue 迁移后）。
 *
 * 行为测试在：
 *   - frontend/src/modules/product-library/productLibraryModel.test.ts（纯函数）
 *   - frontend/src/modules/product-library/ProductLibraryPanel.test.ts（组件）
 *   - frontend/src/modules/knowledge-library/KnowledgeLibraryPage.test.ts（标签与全局桥）
 * 这里守住：页面结构、只读接口、旧 legacy 文件不再被引用。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const VUE = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/product-library/ProductLibraryPanel.vue'), 'utf8');
const MODEL = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/product-library/productLibraryModel.ts'), 'utf8');
const API = fs.readFileSync(path.join(ROOT, 'frontend/src/api/productLibrary.ts'), 'utf8');
const PAGE = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/knowledge-library/KnowledgeLibraryPage.vue'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');

test('产品知识库随知识库页以 Vue 组件挂载，旧 product-library.js 已退役', () => {
    expect(HTML).toContain('<dfx-knowledge-library-page');
    expect(HTML).not.toContain('pages/product-library.js');
    expect(PAGE).toContain('id="kb-panel-product"');
    expect(PAGE).toContain('ProductLibraryPanel');
    expect(fs.existsSync(path.join(ROOT, 'Web_UI/pages/product-library.js'))).toBe(false);
});

test('知识库全局桥 switchKbTab / kbRefresh 移到 KnowledgeLibraryPage，产品面板由页驱动', () => {
    expect(PAGE).toContain('function switchKbTab(');
    expect(PAGE).toContain('function kbRefresh(');
    expect(PAGE).toContain('win.switchKbTab = switchKbTab');
    expect(PAGE).toContain('win.kbRefresh = kbRefresh');
    expect(PAGE).toContain('win.destroyProductLibraryPage = destroyProductLibraryPage');
    expect(PAGE).toContain('win.elOpenAiSession = elOpenAiSession');
    expect(VUE).toContain('defineExpose({ activate, refresh, reset, closeDetail })');
    expect(VUE).not.toContain('win.switchKbTab');
    expect(VUE).not.toContain('win.kbRefresh');
});

test('只读接口与旧的持久化键保持一致', () => {
    expect(API).toContain("'/api/testclaw/product-library'");
    expect(MODEL).toContain('product_library_columns');
    expect(MODEL).toContain('product_library_columns_state');
    expect(VUE + MODEL + API).not.toMatch(/method:\s*['"](POST|PUT|DELETE|PATCH)['"]/);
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

test('产品知识库表格内容居中，搜索框聚焦样式与输入框一致', () => {
    for (const key of ['product', 'module', 'title', 'kind', 'source', 'approved_at']) {
        expect(VUE).toMatch(new RegExp(`key: '${key}'[^\\n]*align: 'center'`));
    }
    expect(VUE).toContain('.product-library-panel :deep(.pl-title .kb-card-title)');
    expect(VUE).toContain('display: inline-block;');
    expect(VUE).toContain('--n-box-shadow-focus: 0 0 0 3px rgba(0, 212, 255, 0.15) !important;');
    expect(VUE).toContain('--n-border-focus: 1px solid var(--c) !important;');
    expect(VUE).toContain('outline: none !important;');
});
