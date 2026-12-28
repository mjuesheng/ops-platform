'use strict';

/**
 * 模型库页面静态检查（Vue 迁移后）。
 *
 * 行为测试在：
 *   - frontend/src/modules/model-library/modelLibraryModel.test.ts（纯函数）
 *   - frontend/src/modules/model-library/ModelLibraryPage.test.ts（组件）
 * 这里守住：页面结构、spec 接口、旧 legacy 文件不再被引用。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const VUE = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/model-library/ModelLibraryPage.vue'), 'utf8');
const MODEL = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/model-library/modelLibraryModel.ts'), 'utf8');
const API = fs.readFileSync(path.join(ROOT, 'frontend/src/api/modelLibrary.ts'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');

test('页面使用 spec 接口，不再读取 Markdown 文档', () => {
    expect(VUE + MODEL + API).toContain('/spec?id=');
    expect(VUE).toContain('ml-field-table');
    expect(VUE + MODEL).toContain('mlCapabilityRows');
    expect(MODEL).not.toContain('formatMessageContent');
    expect(MODEL).not.toContain('mlResolveDocPath');
    expect(MODEL).not.toContain('_scenarios_meta');
});

test('页面结构：模型定义页签 + 字段表；使用场景只留占位', () => {
    expect(VUE).toContain('id="ml-spec-view"');
    expect(VUE).toContain('id="ml-tab-specs"');
    expect(VUE).toContain('模型定义');
    expect(VUE + MODEL + HTML).not.toContain('ml-scene-card');
    expect(VUE + MODEL + HTML).not.toContain('id="ml-doc-title"');
});

test('模型库在 app.html 中以 Vue 组件挂载，旧 model-library.js 已退役', () => {
    expect(HTML).toContain('id="page-model-library"');
    expect(HTML).toContain('<dfx-model-library-page');
    expect(HTML).not.toContain('pages/model-library.js');
    expect(fs.existsSync(path.join(ROOT, 'Web_UI/pages/model-library.js'))).toBe(false);
});

test('模型库组件保留旧的目录/接口行为口径', () => {
    expect(VUE).toContain('从类型目录选择一个类型。');
    expect(VUE).toContain('模型库加载失败：');
    expect(VUE).toContain('类型加载失败：');
    expect(VUE).toContain('该类型没有声明接口。');
    expect(VUE).toContain('没有匹配的类型。');
    expect(VUE).toContain('使用场景说明整理中，后续补充。');
    expect(API).toContain("'/api/testclaw/model-library'");
    expect(MODEL).toContain('/^(?:sample|demo)/i');
});
