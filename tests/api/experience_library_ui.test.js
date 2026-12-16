'use strict';

/**
 * 技能经验库维护页的**纯前端**逻辑（只读展示 + 跳转 AI 会话）。
 *
 * 本页已改为只读：不在这里改经验，而是跳到 AI 会话由经验管理技能改。
 * 这里钉住三件容易回归的事：
 *
 *  1. 预填提示词必须带「经验管理技能」指令 + 文件相对路径；
 *     有选中文本时再带上那段文字帮助定位，没有就不带（不能把空串塞进去）。
 *  2. 经验正文 Markdown 渲染复用 AI 会话那套（`formatMessageContent`），
 *     不再自己写一套；该函数缺失时退回纯文本转义，不能把原始 HTML 注进来。
 *  3. 页面里不应再留任何写入口函数（提交/新建/删除）——它们已删除。
 *
 * 全局 jest 是 node 环境，这里用 vm 从源码里取出纯函数片段执行，
 * 不引入 jsdom（项目也没装）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC_PATH = path.join(__dirname, '../../Web_UI/pages/experience-library.js');
const SRC = fs.readFileSync(SRC_PATH, 'utf8');

/** 从源码抓取一个具名函数声明（简单按花括号配平，够用）。 */
function extractFunction(name) {
    const start = SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`函数未找到: ${name}`);
    let i = SRC.indexOf('{', start);
    let depth = 0;
    for (; i < SRC.length; i++) {
        if (SRC[i] === '{') depth++;
        else if (SRC[i] === '}') {
            depth--;
            if (depth === 0) return SRC.slice(start, i + 1);
        }
    }
    throw new Error(`函数未闭合: ${name}`);
}

const escapeHtmlElSrc = extractFunction('escapeHtmlEl');

/** 在独立的 vm 上下文里跑一段拼装好的代码，返回其暴露的对象。 */
function runInSandbox(body, extraGlobals = {}) {
    const sandbox = { console, ...extraGlobals };
    vm.createContext(sandbox);
    // 先装载源码里的 escapeHtmlEl（经验库页的渲染依赖它）
    vm.runInContext(escapeHtmlElSrc, sandbox);
    return vm.runInContext(body, sandbox);
}

describe('经验库维护页 · 预填提示词', () => {
    // eLCurrentFile / elBuildPrompt 共享一个上下文，才能模拟"选中某文件后"的行为
    function buildWith(currentFile) {
        const body = `
            let elCurrentFile = ${JSON.stringify(currentFile)};
            ${extractFunction('elBuildPrompt')}
            ({ prompt: elBuildPrompt, setFile: f => { elCurrentFile = f; } })
        `;
        return runInSandbox(body);
    }

    test('无文件、无选区：提示词仍要求用经验管理技能，并说明还没选文件', () => {
        const { prompt } = buildWith(null);
        const text = prompt();
        expect(text).toContain('经验管理技能');
        expect(text).toContain('还没有选中具体文件');
        expect(text).not.toContain('（相对路径）：'); // 没文件就不拼空路径
    });

    test('选了文件：提示词带上文件相对路径', () => {
        const { prompt } = buildWith('00_ops_exp/99_复杂经验库/登录超时排查.md');
        const text = prompt();
        expect(text).toContain('经验管理技能');
        expect(text).toContain('经验文件（相对路径）：00_ops_exp/99_复杂经验库/登录超时排查.md');
        expect(text).not.toContain('要修改的就是这段文字'); // 没选区不带定位块
    });

    test('选中一段文字：提示词额外带上该段帮助定位（代码块包起来）', () => {
        const { prompt } = buildWith('00_ops_exp/99_复杂经验库/登录超时排查.md');
        const text = prompt('偶发超时，重试后恢复');
        expect(text).toContain('经验文件（相对路径）：00_ops_exp/99_复杂经验库/登录超时排查.md');
        expect(text).toContain('要修改的就是这段文字');
        expect(text).toContain('偶发超时，重试后恢复');
        expect(text).toContain('```');
    });

    test('选区两端空白被裁掉；纯空白选区等同没有选区', () => {
        const { prompt } = buildWith('a/b.md');
        expect(prompt('  前后有空格  ')).toContain('前后有空格');
        expect(prompt('   ')).not.toContain('要修改的就是这段文字');
    });
});

describe('经验库维护页 · 相对链接归一', () => {
    function normalize(curDir, rel) {
        const body = `${extractFunction('elNormalizeRelPath')}
            ({ norm: elNormalizeRelPath })`;
        return runInSandbox(body).norm(curDir, rel);
    }

    test('同目录文件名直接拼接', () => {
        expect(normalize('00_ops_exp/99_复杂经验库', '乙.md'))
            .toBe('00_ops_exp/99_复杂经验库/乙.md');
    });
    test('.. 回到上级目录', () => {
        expect(normalize('00_ops_exp/99_复杂经验库', '../01_x.md'))
            .toBe('00_ops_exp/01_x.md');
    });
    test('越界（.. 超出根）返回 null', () => {
        expect(normalize('', '../x.md')).toBeNull();
        expect(normalize('a', '../../x.md')).toBeNull();
    });
    test('多余 ./ 与空段被忽略', () => {
        expect(normalize('a/b', './c/./d.md')).toBe('a/b/c/d.md');
    });
});

describe('经验库维护页 · Markdown 渲染', () => {
    function renderWith(hasFormatter) {
        const globals = hasFormatter
            ? { formatMessageContent: md => `<RENDERED>${md}</RENDERED>` }
            : {};
        const body = `${extractFunction('elRenderMarkdown')}
            ({ render: elRenderMarkdown })`;
        return runInSandbox(body, globals);
    }

    test('复用了 AI 会话的 formatMessageContent（存在时直接委托）', () => {
        const { render } = renderWith(true);
        expect(render('# 标题')).toBe('<RENDERED># 标题</RENDERED>');
    });

    test('formatMessageContent 不存在时退回纯文本转义，并包成 pre 保留换行', () => {
        const { render } = renderWith(false);
        const html = render('a < b & c\n第二行');
        expect(html).toContain('&lt;');
        expect(html).toContain('&amp;');
        expect(html).toContain('<pre');
        expect(html).toContain('第二行');
        // 不能把原始标签注入
        expect(html).not.toContain('<b>');
    });

    test('恶意内容在兜底路径下被转义，不会形成可执行标签', () => {
        const { render } = renderWith(false);
        const html = render('<img src=x onerror=alert(1)>');
        expect(html).not.toContain('<img');
        expect(html).toContain('&lt;img');
    });
});

describe('经验库维护页 · 写入口已移除', () => {
    const removed = [
        'submitElUpdate', 'submitElCreate', 'submitElDelete', 'submitElJob',
        'openElCreateModal', 'closeElCreateModal',
        'elFileDeletable', 'refreshElDeleteButton',
    ];
    test.each(removed)('不再定义 %s（只读页不应保留写入逻辑）', name => {
        expect(SRC).not.toContain(`function ${name}(`);
    });

    test('不再有对 jobs 写接口的 POST 调用', () => {
        // 页面只读展示任务列表，不应再 POST /jobs 提交写入
        expect(SRC).not.toMatch(/method:\s*['"]POST['"]/);
    });

    test('保留跳转 AI 会话入口，且不再依赖本地会话键', () => {
        expect(SRC).toContain('function elOpenAiSession(');
        expect(SRC).toContain("params.set('src', 'el')");
        expect(SRC).not.toContain('el:ai:thread');
        expect(SRC).toContain('#ai-assistant?');
    });
});
