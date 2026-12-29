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
 *
 * P4 迁移后：数据模型在 testclawArgumentModel.ts，视图在 TestclawArgumentBlock.vue /
 * TestclawDispositionBlock.vue / TestclawReviewSide.vue。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { stripTypeScriptTypes } = require('module');

const MODEL_DIR = path.join(__dirname, '../../frontend/src/modules/testclaw-detail');
const READ = (file) => fs.readFileSync(path.join(MODEL_DIR, file), 'utf8');
const argBlock = READ('TestclawArgumentBlock.vue');
const dispBlock = READ('TestclawDispositionBlock.vue');
const reviewSide = READ('TestclawReviewSide.vue');

function loadModel(files, expr) {
    const strip = (file) => stripTypeScriptTypes(READ(file), { mode: 'transform' })
        .replace(/^import[\s\S]*?;\s*$/gm, '')
        .replace(/^export\s+/gm, '');
    const js = files.map(strip).join('\n');
    const sandbox = { console };
    vm.createContext(sandbox);
    return vm.runInContext(`${js}\n;(${expr});`, sandbox);
}

const model = loadModel(
    ['tcTypes.ts', 'testclawDetailModel.ts', 'testclawArgumentModel.ts'],
    `{
        tcArgumentOf, buildArgumentView, tcArgBoundary,
        TC_REASONING_LABELS, TC_HYPO_STATUS, TC_WARRANT_STRENGTH
    }`);

describe('结构化论证：解析与降级', () => {
    test('tcArgumentOf 同时兼容 JSON 字符串和已解析对象', () => {
        const arg = { claim: '结论一句话' };
        expect(model.tcArgumentOf({ disposition_argument: JSON.stringify(arg) })).toEqual(arg);
        expect(model.tcArgumentOf({ disposition_argument: arg })).toEqual(arg);
        expect(model.tcArgumentOf({ disposition_argument: '' })).toBeNull();
        expect(model.tcArgumentOf(null)).toBeNull();
    });

    test('没有论证时返回 null，调用方继续走旧渲染', () => {
        expect(model.buildArgumentView({ id: 1 })).toBeNull();
        // 页面按 argView 是否存在二选一：有论证渲染 ArgumentBlock，否则回到诊断摘要 + 证据链
        expect(dispBlock).toContain('const argView = computed(() => buildArgumentView(props.item));');
        expect(dispBlock).toContain('<TestclawArgumentBlock v-if="argView" :item="item" />');
        expect(dispBlock).toContain('<template v-if="!argView">');
    });

    test('旧版证据链文案与逐条渲染仍在', () => {
        expect(dispBlock).toContain('诊断摘要');
        expect(dispBlock).toContain('证据链（{{ evidenceTexts.length }} 条）');
        expect(dispBlock).toContain("typeof e === 'string' ? e : JSON.stringify(e)");
        expect(reviewSide).toContain('证据链（{{ evidenceTexts.length }} 条）');
    });
});

describe('结构化论证：简述 + 折叠详细', () => {
    test('默认渲染结论、推导简述和展开按钮', () => {
        expect(argBlock).toContain('推导简述');
        expect(argBlock).toContain('展开详细推导');
        expect(argBlock).toContain('收起详细推导');
        expect(argBlock).toContain('aria-expanded');
        expect(argBlock).toContain(':data-target="view.boxId"');
        const view = model.buildArgumentView({
            id: 7,
            disposition_argument: {
                claim: '磁盘写满导致失败',
                derivation: ['证据 E1 显示磁盘满'],
            },
        });
        expect(view.boxId).toBe('tc-arg-details-7');
        expect(view.hasClaim).toBe(true);
        expect(view.claim).toBe('磁盘写满导致失败');
        expect(view.steps).toEqual([{ no: 1, text: '证据 E1 显示磁盘满' }]);
    });

    test('明细折叠区包含四类依据，且默认折叠', () => {
        expect(argBlock).toContain('const detailsOpen = ref(false);');
        expect(argBlock).toContain('v-show="detailsOpen"');
        expect(argBlock).toContain(':id="view.boxId"');
        expect(argBlock).toContain('理论依据（结论依赖的规则 / 理论）');
        expect(argBlock).toContain('事实依据');
        expect(argBlock).toContain('假设与排除');
        expect(argBlock).toContain('结论成立的边界');
        expect(argBlock).toContain('诊断摘要（原文）');
        // 只有一句话结论、没有任何明细时 hasDetails 为 false，不渲染折叠区
        expect(model.buildArgumentView({
            id: 8,
            disposition_argument: { claim: '只有结论' },
        }).hasDetails).toBe(false);
        expect(model.buildArgumentView({
            id: 9,
            disposition_argument: { claim: '有依据', warrants: [{ id: 'W1', text: '规则' }] },
        }).hasDetails).toBe(true);
    });

    test('推理方式、假设状态、依据强度有中文映射', () => {
        expect(model.TC_REASONING_LABELS.abduction).toBe('溯因推理');
        expect(model.TC_HYPO_STATUS.adopted.label).toBe('✓ 采纳');
        expect(model.TC_HYPO_STATUS.rejected.label).toBe('✗ 排除');
        expect(model.TC_HYPO_STATUS.unverified.label).toBe('? 未验证');
        expect(Object.keys(model.TC_WARRANT_STRENGTH).length).toBeGreaterThan(0);
        const view = model.buildArgumentView({
            id: 10,
            disposition_argument: { claim: '溯因结果', reasoning_mode: 'abduction' },
        });
        expect(view.mode).toBe('溯因推理');
    });
});

describe('结构化论证：结论成立的边界', () => {
    test('假设 / 缺口 / 反证三块分开渲染，各有颜色', () => {
        const b = model.tcArgBoundary({
            coverage: {
                assumptions: [{ fact: '假设A' }],
                gaps: [{ fact: '缺口G' }],
            },
            rebuttals: [{ condition: '条件C', then: '结论失效' }],
        }, {});
        expect(b.blocks.map(x => [x.key, x.title, x.color])).toEqual([
            ['assumptions', '假设（未验证的前提）', 'var(--b)'],
            ['gaps', '证据缺口', 'var(--y)'],
            ['rebuttals', '反证条件（出现即结论失效）', 'var(--r)'],
        ]);
        expect(argBlock).toContain('v-for="b in view.boundaryBlocks"');
        expect(argBlock).toContain(':style="cardStyle(b.color)"');
    });

    test('缺口带影响说明，反证带 condition → then', () => {
        const b = model.tcArgBoundary({
            coverage: { gaps: [{ fact: '缺少重启日志', impact: '无法确认是否自恢复' }] },
            rebuttals: [{ condition: '重启后恢复', then: '不是产品缺陷' }],
        }, {});
        expect(b.blocks.find(x => x.key === 'gaps').rows)
            .toEqual(['缺少重启日志；影响：无法确认是否自恢复']);
        expect(b.blocks.find(x => x.key === 'rebuttals').rows)
            .toEqual(['重启后恢复 → 不是产品缺陷']);
    });

    test('未验证前提显式标注，不冒充已验证', () => {
        const b = model.tcArgBoundary({
            coverage: {
                assumptions: [
                    { fact: '前提X', verified: false },
                    { fact: '前提Y', verified: true },
                ],
            },
        }, {});
        expect(b.blocks.find(x => x.key === 'assumptions').rows)
            .toEqual(['前提X（未验证）', '前提Y']);
        expect(argBlock).toContain('v-for="(r, ri) in b.rows"');
        expect(argBlock).toContain('· {{ r }}');
    });
});

describe('结构化论证：进入左右两栏', () => {
    test('有待审记录时进入 TC 定性趋向区块', () => {
        expect(dispBlock).toContain('const argView = computed(() => buildArgumentView(props.item));');
        expect(dispBlock).toContain('<TestclawArgumentBlock v-if="argView" :item="item" />');
    });

    test('无审核行的条目（已处理/非问题）也能看到论证', () => {
        // 右栏多个分支（待审面板 + 无需处理面板）都渲染论证区块
        const hits = reviewSide.match(/<TestclawArgumentBlock v-if="argView" :item="item" \/>/g) || [];
        expect(hits.length).toBeGreaterThanOrEqual(2);
    });
});
