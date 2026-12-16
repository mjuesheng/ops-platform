'use strict';

/**
 * AI 运维详情记录里的经验ID跳转（防回归）：
 *
 *  1. 详情弹窗正文里出现经验库登记过的 8 位 ID 时要加链接，
 *     且只认白名单（索引 + 本条异常自带），不能把任意 hex 都标成入口；
 *  2. 点击在新标签页打开 `#experience-library?expId=...`；
 *  3. 经验库页读到 expId 后按 `/ids` 索引定位文件并高亮。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const detail = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/testclaw-detail.js'), 'utf8');
const library = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/experience-library.js'), 'utf8');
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
    test('初始化读页面参数 expId', () => {
        expect(library).toContain("params.expId");
        expect(library).toContain('loadElFileTree().then(() => {');
        expect(library).toContain('if (expId) elOpenExperienceId(expId);');
    });

    test('先查 /ids 索引，查不到再退回全文搜索', () => {
        expect(library).toContain('function elOpenExperienceId(id)');
        expect(library).toContain('`${EL_API}/ids`');
        expect(library).toContain('`${EL_API}/search?q=${encodeURIComponent(expId)}&limit=1`');
        expect(library).toContain('await openElFile(encodeURIComponent(filePath));');
        expect(library).toContain('elHighlightExperienceId(expId);');
    });

    test('高亮命中并滚动到第一处', () => {
        expect(library).toContain('function elHighlightExperienceId(id)');
        expect(library).toContain("mark.className = 'el-exp-highlight';");
        expect(library).toContain("first.scrollIntoView({ block: 'center', behavior: 'smooth' })");
    });

    test('样式已定义', () => {
        expect(css).toContain('.tc-exp-id{');
        expect(css).toContain('.el-exp-highlight{');
    });
});
