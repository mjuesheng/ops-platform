'use strict';

/**
 * AI 运维历史巡检栏的「环境」选择控件。
 *
 * 历史：原来是 <select>（不能打字搜索），后来改成一版自制组合框，
 * 由 aiEnvSortOptions / aiEnvFilterOptions 两个纯函数负责排序与过滤。
 * 现在产品侧已改成 input + datalist：#ops-ai-env-select 为输入框，
 * #ops-ai-env-list 为候选列表，过滤交给浏览器原生 datalist，
 * 标签由 opsAiEnvLabel() 统一生成，候选项由 syncAiEnvSelect() 填充。
 *
 * 因此本文件改为校验「现行实现」的契约：
 *   1. opsAiEnvLabel 的标签格式（IP + 产品 | 版本 | 状态 的降级规则）
 *   2. syncAiEnvSelect 的填充行为（取哪个值、跳过空值、保留用户已输入、
 *      填完回调 onOpsAiEnvSelect）
 *   3. 页面接线（input/datalist 的 id、初始化调用点）
 *
 * 注意：旧版「按字典序 + IP 数字顺序排序」的能力在当前实现里已不存在
 * （syncAiEnvSelect 直接按 opsEnvDataCache 原序遍历，未排序）。
 * 这里不假装它还在，也不删掉这条认知——见文件末尾的 TODO 说明。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const OPS_SRC = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/ops.js'), 'utf8');
const APP_SRC = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');

function extractFunction(name) {
    const start = OPS_SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`函数未找到: ${name}`);
    let i = OPS_SRC.indexOf('{', start);
    let depth = 0;
    for (; i < OPS_SRC.length; i++) {
        if (OPS_SRC[i] === '{') depth++;
        else if (OPS_SRC[i] === '}') {
            depth--;
            if (depth === 0) return OPS_SRC.slice(start, i + 1);
        }
    }
    throw new Error(`函数未闭合: ${name}`);
}

/** 把纯函数装进沙箱执行，返回沙箱（可取里面的函数） */
function loadPure(...names) {
    const sandbox = {};
    vm.createContext(sandbox);
    vm.runInContext(names.map(extractFunction).join('\n'), sandbox);
    return sandbox;
}

describe('AI 巡检 · 环境选择控件', () => {
    describe('opsAiEnvLabel：候选标签格式', () => {
        const label = (env, fallback) =>
            loadPure('opsAiEnvLabel').opsAiEnvLabel(env, fallback);

        test('常规环境 → IP (产品 | 版本 | 状态)', () => {
            expect(label({ cluster_ip: '10.0.0.10', platform_product_code: 'hci', version: '6.8', cluster_status: 'running' }))
                .toBe('10.0.0.10 (HCI | 6.8 | running)');
        });

        test('版本缺失或为 - 时不出现空段', () => {
            expect(label({ cluster_ip: '10.0.0.2', platform_product_code: 'scp', version: '-', cluster_status: 'running' }))
                .toBe('10.0.0.2 (SCP | running)');
        });

        test('版本与产品同名时不重复显示（避免 HCI (HCI | HCI | running)）', () => {
            expect(label({ cluster_ip: '10.0.0.3', platform_product_code: 'acg', version: 'acg', cluster_status: 'online' }))
                .toBe('10.0.0.3 (ACG | online)');
        });

        test('平台归属优先于硬件库回落的产品（ACG 环境没有硬件库记录）', () => {
            // 后端会把无硬件库记录的 ACG 环境 product 回落成 HCI，platform_product_code 才准
            expect(label({ cluster_ip: '10.0.0.4', product: 'hci', platform_product_code: 'acg', cluster_status: 'running' }))
                .toContain('ACG');
        });

        test('产品缺省回落 HCI；IP 缺省依次回落 display_name / manage_ip / env_name / fallback', () => {
            expect(label({ display_name: '单节点A' })).toBe('单节点A (HCI)');
            expect(label({ manage_ip: '10.9.9.9' })).toBe('10.9.9.9 (HCI)');
            expect(label({ env_name: 'env-x' })).toBe('env-x (HCI)');
            expect(label(null, '占位')).toBe('占位');
        });
    });

    describe('syncAiEnvSelect：候选项填充', () => {
        /**
         * 构造最小 DOM 桩，执行 syncAiEnvSelect，返回被填充的 option 列表。
         * 只提供该函数真正用到的 API（getElementById / createElement /
         * appendChild / replaceChildren / value）。
         */
        function runSync({ cache, selectedValue = '', hasInput = true }) {
            const appended = [];
            const input = { value: selectedValue };
            const list = {
                children: [],
                replaceChildren() { this.children.length = 0; appended.length = 0; },
                appendChild(node) { appended.push(node); this.children.push(node); },
            };
            const sandbox = {
                opsEnvDataCache: cache,
                // 维护人筛选未选中 → 返回 null，syncAiEnvSelect 走"不过滤"路径。
                // 维护人筛选本身的行为由 ops_ai_dispatch_filters 覆盖，这里不重复测。
                opsAiMaintainerFilterValue: () => '',
                opsEnvMaintainer: () => '',
                opsEnvKey: e => e.cluster_ip || e.env_key || e.display_name || '',
                document: {
                    getElementById: id => {
                        if (id === 'ops-ai-env-select') return hasInput ? input : null;
                        if (id === 'ops-ai-env-list') return list;
                        return null;
                    },
                    createElement: () => ({ value: '', label: '', textContent: '' }),
                },
                // 记录是否在填充完成后回调
                onOpsAiEnvSelect: () => { sandbox.__called = true; },
            };
            vm.createContext(sandbox);
            vm.runInContext(
                extractFunction('opsAiEnvLabel') + '\n'
                + extractFunction('aiEnvAllowedValues') + '\n'
                + extractFunction('syncAiEnvSelect'),
                sandbox
            );
            sandbox.syncAiEnvSelect();
            return { options: appended, input, called: sandbox.__called === true };
        }

        const cache = () => ([
            { cluster_ip: '10.0.0.2', platform_product_code: 'scp', version: '5.1', cluster_status: 'running' },
            { cluster_ip: '10.0.0.10', platform_product_code: 'hci', version: '6.8', cluster_status: 'running' },
            { env_key: 'single-a', platform_product_code: 'hci', cluster_status: 'running' },
        ]);

        test('每个环境生成一个 option，value 取 cluster_ip / env_key', () => {
            const { options } = runSync({ cache: cache() });
            expect(options.map(o => o.value)).toEqual(['10.0.0.2', '10.0.0.10', 'single-a']);
        });

        test('label 与 textContent 同时写入（不同浏览器取其一）', () => {
            const { options } = runSync({ cache: cache() });
            expect(options[0].label).toBe('10.0.0.2 (SCP | 5.1 | running)');
            expect(options[0].textContent).toBe('10.0.0.2 (SCP | 5.1 | running)');
        });

        test('没有可用标识的环境被跳过，不产生空 option', () => {
            const { options } = runSync({
                cache: [...cache(), { platform_product_code: 'hci' }, { cluster_ip: '' }],
            });
            expect(options).toHaveLength(3);
            expect(options.every(o => o.value)).toBe(true);
        });

        test('刷新候选不清掉用户已经选/已经输入的值', () => {
            const { input } = runSync({ cache: cache(), selectedValue: '10.0.0.10' });
            expect(input.value).toBe('10.0.0.10');
        });

        test('用户没输入时不写入空值', () => {
            const { input } = runSync({ cache: cache(), selectedValue: '' });
            expect(input.value).toBe('');
        });

        test('填充完成后回调 onOpsAiEnvSelect（触发表格按环境过滤）', () => {
            const { called } = runSync({ cache: cache() });
            expect(called).toBe(true);
        });

        test('页面元素不存在时安全返回，不抛错', () => {
            expect(() => runSync({ cache: cache(), hasInput: false })).not.toThrow();
        });
    });

    describe('页面接线', () => {
        test('app.html 用 input + datalist 承载环境选择（可打字搜索）', () => {
            expect(APP_SRC).toContain('id="ops-ai-env-select"');
            expect(APP_SRC).toContain('id="ops-ai-env-list"');
            expect(APP_SRC).toContain('<datalist id="ops-ai-env-list">');
            // input 必须绑定到 datalist，否则候选不会弹出
            expect(APP_SRC).toContain('list="ops-ai-env-list"');
        });

        test('ops.js 提供 syncAiEnvSelect 并在适当时机调用', () => {
            expect(OPS_SRC).toContain('function syncAiEnvSelect()');
            expect(OPS_SRC).toContain('function onOpsAiEnvSelect()');
            // 至少有一个调用点（初始化 / 数据刷新后）
            const calls = OPS_SRC.match(/syncAiEnvSelect\(\)/g) || [];
            expect(calls.length).toBeGreaterThanOrEqual(2);
        });

        test('AI 面板里读取用户输入走的是 ops-ai-env-select', () => {
            expect(OPS_SRC).toContain("document.getElementById('ops-ai-env-select')");
        });
    });

    /**
     * TODO（已知能力缺口，2026-12-09 记录）
     *
     * 旧版组合框有「按字典序 + IP 数字顺序（2 排在 10 前）排序」的能力，
     * 由 aiEnvSortOptions 实现。现版本 syncAiEnvSelect 直接遍历
     * opsEnvDataCache，未做任何排序，因此候选顺序完全取决于后端返回顺序。
     *
     * 这是产品侧在改造成 input + datalist 时丢掉的能力，不是测试问题。
     * 若要补回，应在 syncAiEnvSelect 里对 opsEnvDataCache 排序后再填充
     * （IP 段需按数值比较），然后在此处补回相应断言。
     * 在补回之前，本文件不保留一条"假装它还在"的排序断言。
     */
});
