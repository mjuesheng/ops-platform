'use strict';

/**
 * AI 运维详情右栏：结构化论证（disposition_argument）的渲染回归。
 *
 * 背景：原来证据链只是一串平铺的事实，人看不出"这些事实凭什么推出结论、
 * 还缺什么、什么情况下结论会失效"。新技能会给 disposition_argument：
 * claim / warrants / hypotheses / coverage / rebuttals / qualifier。
 *
 * 页面策略：
 *   - 有论证 → 只显示「结论一句话 + 推导简述 + 边界摘要」，明细默认折叠；
 *   - 没有论证（旧数据）→ 保持原来的"诊断摘要 + 证据链罗列"，不做改写；
 *   - 边界拆成假设 / 缺口 / 反证三块，不再混在一起。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const src = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/testclaw-detail.js'), 'utf8');

describe('结构化论证：解析与降级', () => {
    test('tcArgumentOf 同时兼容 JSON 字符串和已解析对象', () => {
        expect(src).toContain('function tcArgumentOf(item)');
        expect(src).toContain("if (typeof v === 'string') v = parseRaw(v)");
        expect(src).toContain("return has ? v : null");
    });

    test('没有论证时返回空串，调用方继续走旧渲染', () => {
        expect(src).toContain('function tcRenderArgumentBlock(item)');
        expect(src).toContain('const arg = tcArgumentOf(item);\n    if (!arg) return \'\';');
        // 有论证才替换旧的诊断摘要 + 证据链
        expect(src).toContain('${argBlock || `');
        expect(src).toContain('${argBlock ? \'\' : `');
    });

    test('旧版证据链文案与逐条渲染仍在', () => {
        expect(src).toContain('诊断摘要</div>');
        expect(src).toContain('证据链（${Array.isArray(evidence) ? evidence.length : 0} 条）');
        expect(src).toContain("e => `<div>· ${escHtml(typeof e === 'string' ? e : JSON.stringify(e))}</div>`");
    });
});

describe('结构化论证：简述 + 折叠详细', () => {
    test('默认渲染结论、推导简述和展开按钮', () => {
        expect(src).toContain('推导简述</div>');
        expect(src).toContain('展开详细推导');
        expect(src).toContain('收起详细推导');
        expect(src).toContain('function tcToggleArgDetails(btn)');
        expect(src).toContain('aria-expanded');
        expect(src).toContain('data-target="${escHtml(boxId)}"');
    });

    test('明细折叠区包含四类依据，且默认 display:none', () => {
        expect(src).toContain('id="${escHtml(boxId)}" style="display:none');
        expect(src).toContain("tcArgSection('理论依据（结论依赖的规则 / 理论）'");
        expect(src).toContain("tcArgSection('事实依据'");
        expect(src).toContain("tcArgSection('假设与排除'");
        expect(src).toContain("tcArgSection('结论成立的边界'");
        expect(src).toContain("tcArgSection('诊断摘要（原文）'");
    });

    test('推理方式、假设状态、依据强度有中文映射', () => {
        expect(src).toContain('TC_REASONING_LABELS');
        expect(src).toContain('abduction: \'溯因推理\'');
        expect(src).toContain('TC_HYPO_STATUS');
        expect(src).toContain('adopted: { label: \'✓ 采纳\'');
        expect(src).toContain('rejected: { label: \'✗ 排除\'');
        expect(src).toContain('unverified: { label: \'? 未验证\'');
        expect(src).toContain('TC_WARRANT_STRENGTH');
    });
});

describe('结构化论证：结论成立的边界', () => {
    test('假设 / 缺口 / 反证三块分开渲染，各有颜色', () => {
        expect(src).toContain("block('var(--b)', '假设（未验证的前提）'");
        expect(src).toContain("block('var(--y)', '证据缺口'");
        expect(src).toContain("block('var(--r)', '反证条件（出现即结论失效）'");
    });

    test('缺口带影响说明，反证带 condition → then', () => {
        expect(src).toContain('`${t}；影响：${String(g.impact)}`');
        expect(src).toContain('${cond} → ${String(r.then)}');
    });

    test('未验证前提显式标注，不冒充已验证', () => {
        expect(src).toContain("a.verified === false ? `${t}（未验证）` : t");
    });
});

describe('结构化论证：进入左右两栏', () => {
    test('有待审记录时进入 TC 定性趋向区块', () => {
        // argBlock 在 tcRenderDispositionBlock 里构造并插入
        expect(src).toContain('const argBlock = tcRenderArgumentBlock(item);');
    });

    test('无审核行的条目（已处理/非问题）也能看到论证', () => {
        expect(src).toContain('${tcRenderArgumentBlock(item)}\n        <div style="margin-top:10px;display:flex');
    });
});
