'use strict';

/**
 * AI 运维详情记录里的经验ID跳转（防回归）：
 *
 *  1. 详情弹窗正文里出现经验库登记过的 8 位 ID 时要加链接，
 *     且只认白名单（索引 + 本条异常自带），不能把任意 hex 都标成入口；
 *  2. 点击在新标签页打开 `#experience-library?expId=...`；
 *  3. 经验库页（Vue 迁移后）读到 expId 后按 `/ids` 索引定位文件并高亮。
 *
 * P4 迁移后：经验 ID 识别/链接逻辑在 testclawReviewModel.ts，
 * 弹窗 DOM 包裹与点击在 TestclawAnomalyModal.vue。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stripTypeScriptTypes } = require('module');

const ROOT = path.join(__dirname, '../..');
const MODEL_DIR = path.join(ROOT, 'frontend/src/modules/testclaw-detail');
const modal = fs.readFileSync(path.join(MODEL_DIR, 'TestclawAnomalyModal.vue'), 'utf8');
const page = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/knowledge-library/KnowledgeLibraryPage.vue'), 'utf8');
const panel = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/knowledge-library/ExperienceLibraryPanel.vue'), 'utf8');
const api = fs.readFileSync(path.join(ROOT, 'frontend/src/api/knowledgeLibrary.ts'), 'utf8');
const model = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/knowledge-library/knowledgeLibraryModel.ts'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'Web_UI/css/pages.css'), 'utf8');

function loadModel(files, expr) {
    const strip = (file) => stripTypeScriptTypes(
        fs.readFileSync(path.join(MODEL_DIR, file), 'utf8'), { mode: 'transform' })
        .replace(/^import[\s\S]*?;\s*$/gm, '')
        .replace(/^export\s+/gm, '');
    const js = files.map(strip).join('\n');
    const sandbox = { console };
    vm.createContext(sandbox);
    return vm.runInContext(`${js}\n;(${expr});`, sandbox);
}

const reviewModel = loadModel(
    ['tcTypes.ts', 'testclawDetailModel.ts', 'testclawReviewModel.ts'],
    '{ tcItemExperienceIds, tcTextExpIds, tcExperienceUrl }');

describe('AI 运维详情记录：经验ID 可点跳转', () => {
    test('打开弹窗后给正文里的经验ID加链接', () => {
        // 拉取经验库 ID 索引；条目记录自带经验 ID 也并入白名单
        expect(modal).toContain("tcRequest('GET', '/api/testclaw/experience-library/ids'");
        expect(modal).toContain('function ensureExpIds(): void');
        expect(modal).toContain('ensureExpIds();');
        expect(modal).toContain('tcItemExperienceIds(it)');
        expect(modal).toContain('wrapExperienceIds(root, known)');
        expect(modal).toContain('applyExpLinks()');
        // 模型层：条目自带 ID 归一为小写、去重
        expect(reviewModel.tcItemExperienceIds({
            experience_id: 'ABCDEF12',
            match_result: { experience_id: 'abcdef12' },
        })).toEqual(['abcdef12']);
        expect(reviewModel.tcItemExperienceIds({
            experience_id: '12345678',
            match_result: { experience_id: '87654321' },
        })).toEqual(['12345678', '87654321']);
    });

    test('只给白名单里的ID加链接，其他 8 位 hex 保持原样', () => {
        expect(modal).toContain('/\\b([0-9a-f]{8})\\b/gi');
        expect(modal).toContain('if (!known.has(id)) continue;');
        // 链接节点本身不能再被重复包裹
        expect(modal).toContain("'INPUT', 'TEXTAREA', 'BUTTON', 'SELECT', 'A', 'SCRIPT', 'STYLE', 'PRE', 'CODE', 'MARK'");
        expect(modal).toContain('NodeFilter.SHOW_TEXT');
        // 模型层：白名单外的 8 位 hex 不返回
        expect(reviewModel.tcTextExpIds('见 abcdef12 与 11111111', new Set(['abcdef12'])))
            .toEqual(['abcdef12']);
    });

    test('点击在新标签页打开经验库并带 expId', () => {
        expect(modal).toContain('closest(\'.tc-exp-id\')');
        expect(modal).toContain('openExperienceDetail(asStr(expLink.getAttribute(\'data-exp-id\')))');
        expect(modal).toContain('tcExperienceUrl(window.location.href, id)');
        expect(modal).toContain('window.open(url, \'_blank\', \'noopener\')');
        // 模型层：拼 #experience-library?expId=...，非法 ID 返回空串
        expect(reviewModel.tcExperienceUrl(
            'http://127.0.0.1/ops/app.html#page-x', 'ABCDEF12'))
            .toBe('http://127.0.0.1/ops/app.html#experience-library?expId=abcdef12');
        expect(reviewModel.tcExperienceUrl('http://127.0.0.1/app.html', 'not-an-id')).toBe('');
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
