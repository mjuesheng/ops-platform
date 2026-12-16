'use strict';

/**
 * 知识库（运维经验库）页面静态检查（Vue 迁移后）。
 *
 * 行为测试在：
 *   - frontend/src/modules/knowledge-library/knowledgeLibraryModel.test.ts（纯函数）
 *   - frontend/src/modules/knowledge-library/ExperienceLibraryPanel.test.ts（经验库组件）
 *   - frontend/src/modules/knowledge-library/KnowledgeLibraryPage.test.ts（标签/全局桥）
 * 这里守住：页面结构、旧 legacy 文件退役、提示词/Markdown/只读约束没有回退。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const DIR = path.join(ROOT, 'frontend/src/modules/knowledge-library');
const PANEL = fs.readFileSync(path.join(DIR, 'ExperienceLibraryPanel.vue'), 'utf8');
const PAGE = fs.readFileSync(path.join(DIR, 'KnowledgeLibraryPage.vue'), 'utf8');
const MODEL = fs.readFileSync(path.join(DIR, 'knowledgeLibraryModel.ts'), 'utf8');
const API = fs.readFileSync(path.join(ROOT, 'frontend/src/api/knowledgeLibrary.ts'), 'utf8');
const HTML = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');
const NAV = fs.readFileSync(path.join(ROOT, 'Web_UI/common/nav.js'), 'utf8');
const ALL = PANEL + PAGE + MODEL + API;

test('知识库在 app.html 中以 Vue 组件挂载，旧 experience-library.js 已退役', () => {
    expect(HTML).toContain('id="page-experience-library"');
    expect(HTML).toContain('<dfx-knowledge-library-page');
    expect(HTML).not.toContain('pages/experience-library.js');
    expect(HTML).not.toContain('id="el-sel-float"');
    expect(fs.existsSync(path.join(ROOT, 'Web_UI/pages/experience-library.js'))).toBe(false);
});

test('nav.js 改用进入/离开事件驱动 Vue 经验库，不再引用旧 init/destroy', () => {
    expect(NAV).toContain("init: initExperienceLibrary, destroy: destroyExperienceLibrary");
    expect(NAV).toContain("new Event('knowledge-library-activate')");
    expect(NAV).toContain("new Event('knowledge-library-deactivate')");
    expect(NAV).not.toContain('initExperienceLibraryPage');
    expect(NAV).not.toContain('destroyExperienceLibraryPage');
});

test('页头/标签/经验库结构沿用旧 id 与类名，旧脚本函数不再内联在 app.html', () => {
    for (const id of ['kb-tab-experience', 'kb-tab-product', 'kb-panel-experience', 'kb-panel-product',
        'el-head', 'el-search-input', 'el-search-clear', 'el-sync-warning', 'el-search-results', 'el-file-tree',
        'el-editor-title', 'el-view', 'el-stats-note', 'el-stats', 'el-commit-more']) {
        expect(PAGE + PANEL).toContain(id);
    }
    expect(HTML).not.toContain("onclick=\"switchKbTab(");
    expect(HTML).not.toContain('onElSearchInput');
    expect(PAGE).toContain('id="kb-tab-experience"');
    expect(PAGE).toContain('id="kb-tab-product"');
    expect(PANEL).toContain('class="el-dir-head"');
    expect(PANEL).toContain('class="el-file-item"');
    expect(PANEL).toContain('class="kb-search-hit"');
    expect(PANEL).toContain('kb-text-action');
});

test('预填提示词必须带经验管理技能指令与文件相对路径，选区可选', () => {
    expect(MODEL).toContain('请使用经验管理技能修改技能经验库。');
    expect(MODEL).toContain('先按下面的相对路径找到经验文件，再动手改：');
    expect(MODEL).toContain('经验文件（相对路径）：');
    expect(MODEL).toContain('还没有选中具体文件，请先问我改哪一个文件');
    expect(MODEL).toContain('要修改的就是这段文字');
    expect(PANEL).toContain('params.set(\'src\', \'el\')');
    expect(PANEL).toContain('#ai-assistant?');
});

test('经验正文 Markdown 复用 formatMessageContent，缺失时纯文本转义兜底', () => {
    expect(MODEL).toContain('formatMessageContent');
    expect(MODEL).toContain('allowRelativeLinks: true');
    expect(MODEL).toContain('<pre style="white-space:pre-wrap;word-break:break-word;font-family:inherit;margin:0">');
    expect(MODEL).toContain('escapeHtmlEl(md)');
});

test('页面保持只读：不再有写入口函数，也不发 POST 请求', () => {
    const removed = [
        'submitElUpdate', 'submitElCreate', 'submitElDelete', 'submitElJob',
        'openElCreateModal', 'closeElCreateModal',
        'elFileDeletable', 'refreshElDeleteButton',
    ];
    for (const name of removed) expect(ALL).not.toContain(name);
    expect(ALL).not.toMatch(/method:\s*['"]POST['"]/);
    expect(ALL).not.toContain('el:ai:thread');
});

test('经验库全局桥由 KnowledgeLibraryPage 注册，并保留 elOpenAiSession 兼容入口', () => {
    expect(PAGE).toContain('win.elOpenAiSession = elOpenAiSession');
    expect(PAGE).toContain('win.elOpenAiSessionForSelection = elOpenAiSessionForSelection');
    expect(PAGE).toContain('function elOpenAiSession(');
    expect(PANEL).toContain('defineExpose({ activate, refresh, openFile, openExperienceId, openAiSession, openAiSelection })');
});

test('选中浮层点击/页内锚点改写/单次解码的回归锚点', () => {
    expect(PANEL).toContain("target.closest?.('#el-sel-float')");
    expect(PANEL).toContain('anchor.pathname === window.location.pathname && anchor.hash');
    // 展开箭头自带 toggle，行点击不能再切一次
    expect(PANEL).toContain(".n-data-table-expand-trigger");
    // 搜索框聚焦样式与普通输入框一致（filter-input / 模型库搜索框同款）
    expect(PANEL).toContain('--n-box-shadow-focus: 0 0 0 3px rgba(0, 212, 255, 0.15) !important;');
    expect(PANEL).toContain('--n-border-focus: 1px solid var(--c) !important;');
    expect(PANEL).toContain('outline: none !important;');
    // 阅读区撑满可用高度：定高容器 + flex-basis 0 + 显式 min-height（覆盖 min-height:auto，长正文不撑高、展开折叠项不压矮）+ 网格行约束
    expect(PANEL).toContain('height: 100%;');
    expect(PANEL).toContain('flex: 1 0 0;');
    expect(PANEL).toContain('grid-template-rows: minmax(0, 1fr);');
    expect(PANEL).toContain('min-height: max(clamp(420px, 59vh, 740px), calc(100vh - 318px));');
    // 窄屏恢复固定高度
    expect(PANEL).toContain('height: 250px;');
    expect(PANEL).toContain('height: 510px;');
    // 标题与下方选项卡统一 24px 间距
    expect(PAGE).toContain('margin: 0 0 24px;');
    expect(PAGE).not.toContain('var(--section-gap');
    // 相对链接归一函数不再自己 decode，避免组件解码后又解一次
    const resolve = MODEL.slice(MODEL.indexOf('export function elResolveRelativeFile('));
    const block = resolve.slice(0, resolve.indexOf('\n}'));
    expect(block).not.toContain('decodeURIComponent');
});
