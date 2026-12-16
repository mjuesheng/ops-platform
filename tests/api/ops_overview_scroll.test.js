'use strict';

/**
 * 运维总览「不能下拉」的回归测试。
 *
 * 出过一次的事故：
 *   pages.css 里有一条
 *     #ops-overview-tab-content, #ops-tab-content { overflow: visible; }
 *   把 #ops-tab-content 原本的 overflow:auto 覆盖掉了。
 *   运维总览的内容（56 个环境的人员表，实测约 1747px）远高于可视区（约 729px），
 *   而外层 #page-ops 是 overflow:hidden —— 超出部分被直接裁掉，页面滚不动，
 *   下面的「巡检完成度」等区块看不见也翻不到。
 *
 * 这里守住两件事：
 *   1. 裸 #ops-tab-content 必须保持 overflow:auto（兜底滚动）；
 *   2. AI 运维 tab 依赖的 #ops-tab-content.th-fill 变体必须仍是 overflow:visible
 *      （那个 tab 由表格自己滚，不希望外层再出一条滚动条）。
 *
 * 注意断言只针对「裸选择器」的 overflow；.th-fill 变体按 CSS 优先级覆盖，属正常设计。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const CSS = fs.readFileSync(path.join(ROOT, 'Web_UI/css/pages.css'), 'utf8');

/** 抽出所有 `选择器{声明}` 规则（嵌套的 @media 会被拆散，但本项目目标选择器都在顶层）。 */
function parseRules(css) {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const out = [];
    const re = /([^{}]+)\{([^{}]*)\}/g;
    let m;
    while ((m = re.exec(clean)) !== null) {
        out.push({ selector: m[1].trim(), body: m[2].trim() });
    }
    return out;
}

const RULES = parseRules(CSS);

/** 选择器列表里是否含某个「精确等于」的选择器（避免 .th-fill / :has() 变体误判）。 */
function selectorListHas(rule, exact) {
    return rule.selector.split(',').map((s) => s.trim()).includes(exact);
}

/** 取某条规则里某个属性的值。 */
function prop(body, name) {
    const m = new RegExp('(?:^|;)\\s*' + name + '\\s*:\\s*([^;}]+)').exec(body);
    return m ? m[1].trim() : null;
}

describe('运维总览 · 滚动兜底', () => {
    test('#ops-tab-content 的裸规则必须是 overflow:auto', () => {
        const decls = RULES
            .filter((r) => selectorListHas(r, '#ops-tab-content'))
            .map((r) => prop(r.body, 'overflow'))
            .filter(Boolean);

        expect(decls.length).toBeGreaterThan(0);
        // 全部（可能有多条）都必须是 auto；出现 visible 就说明兜底滚动又没了
        expect(decls).toEqual(['auto']);
    });

    test('不允许出现把 #ops-tab-content 整体设成 overflow:visible 的规则', () => {
        const bad = RULES.filter((r) =>
            selectorListHas(r, '#ops-tab-content')
            && String(prop(r.body, 'overflow') || '').includes('visible'));
        expect(bad.map((r) => r.selector)).toEqual([]);
    });

    test('AI 运维 tab 的 .th-fill 变体仍由表格自己滚（overflow:visible）', () => {
        const rule = RULES.find((r) => selectorListHas(r, '#ops-tab-content.th-fill'));
        expect(rule).toBeTruthy();
        expect(prop(rule.body, 'overflow')).toBe('visible');
    });

    test('历史容器 ID 可以保留 visible（避免影响已不存在的旧 DOM）', () => {
        const rule = RULES.find((r) => selectorListHas(r, '#ops-overview-tab-content'));
        expect(rule).toBeTruthy();
        expect(prop(rule.body, 'overflow')).toBe('visible');
    });

    test('#page-ops 仍是 overflow:hidden（高度链的前提，不能改成 auto）', () => {
        const rule = RULES.find((r) => selectorListHas(r, '#page-ops')
            && prop(r.body, 'display') === 'flex');
        expect(rule).toBeTruthy();
        expect(prop(rule.body, 'overflow')).toBe('hidden');
    });
});
