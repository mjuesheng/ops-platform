'use strict';

/**
 * AI 运维详情记录里的经验ID跳转（防回归）：
 *
 *  1. 详情弹窗正文里出现经验库登记过的 8 位 ID 时要加链接，
 *     且只认白名单（索引 + 本条异常自带），不能把任意 hex 都标成入口；
 *  2. 点击在新标签页打开 `#experience-library?expId=...`；
 *  3. 经验库页（Vue 迁移后）读到 expId 后按 `/ids` 索引定位文件并高亮。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const detail = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/testclaw-detail.js'), 'utf8');
const page = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/knowledge-library/KnowledgeLibraryPage.vue'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/knowledge-library/ExperienceLibraryPanel.vue'), 'utf8');
const api = fs.readFileSync(path.join(ROOT, 'frontend/src/api/knowledgeLibrary.ts'), 'utf8');
const model = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/knowledge-library/knowledgeLibraryModel.ts'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'Web_UI/css/pages.css'), 'utf8');

describe('AI 运维详情记录：经验ID 可点跳转', () => {
    test('打开弹窗后给正文里的经验ID加链接', () => {
        expect(detail).toContain('tcLinkExperienceIds(modal, item);');
        expect(detail).toContain("fetch(`${API_BASE}/api/testclaw/experience-library/ids`)");
        expect(detail).toContain('tcItemExperienceIds(item)');
        expect(detail).toContain('tcWrapExperienceIds(modal, known)');
    });

    test('只给白名单里的ID加链接，其他 8 位 hex 保持原样', () => {
        expect(detail).toContain("const re = /\\b([0-9a-f]{8})\\b/gi;");
        expect(detail).toContain('if (!known.has(id)) continue;');
        // 链接节点本身不能再被重复包裹
        expect(detail).toContain("'A', 'SCRIPT', 'STYLE', 'PRE', 'CODE', 'MARK'");
    });

    test('点击在新标签页打开经验库并带 expId', () => {
        expect(detail).toContain("e.target.closest('.tc-exp-id')");
        expect(detail).toContain('tcOpenExperienceDetail(expLink.dataset.expId);');
        expect(detail).toContain("window.open(`${base}#experience-library?expId=${encodeURIComponent(expId)}`, '_blank', 'noopener')");
    });
});

describe('经验库页：expId 深链定位并高亮', () => {
    test('初始化/激活读页面参数 expId 并交给经验库定位', () => {
        expect(model).toContain('export function readExpIdFromHash(');
        expect(page).toContain('const expId = readExpIdFromHash(window.location.hash);');
        expect(page).toContain('void experienceRef.value?.activate(expId);');
        expect(panel).toContain('async function activate(expId?: string)');
        expect(panel).toContain('if (wanted) await openExperienceId(wanted);');
    });

    test('先查 /ids 索引，查不到再退回全文搜索', () => {
        expect(panel).toContain('function loadIdIndex()');
        expect(panel).toContain('getExperienceIds()');
        expect(panel).toContain('searchExperience(expId, 1)');
        expect(api).toContain('`${KL_API}/ids`');
        expect(api).toContain('`${KL_API}/search?q=${encodeURIComponent(q)}${suffix}`');
        expect(api).toContain('limit=${encodeURIComponent(String(limit))}');
        expect(panel).toContain('await openFile(filePath);');
        expect(panel).toContain('highlightExperienceId(viewerInner.value, expId);');
    });

    test('高亮命中并滚动到第一处', () => {
        expect(model).toContain('export function highlightExperienceId(');
        expect(model).toContain("mark.className = 'el-exp-highlight';");
        expect(model).toContain("first.scrollIntoView({ block: 'center', behavior: 'smooth' })");
    });

    test('样式已定义', () => {
        expect(css).toContain('.tc-exp-id{');
        expect(css).toContain('.el-exp-highlight{');
    });
});
