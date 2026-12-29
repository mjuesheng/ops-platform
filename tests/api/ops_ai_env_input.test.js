'use strict';

/**
 * AI 运维「环境」框可输入的回归测试。
 *
 * 出过一次的事故：这个框原来是原生 <select>，浏览器不允许在原生下拉里打字
 * （只能按首字母跳转），而 HCI 一个产品就有 56 个环境 —— 翻列表找一台很费劲。
 * 它的 placeholder 当时却写着「选择或输入IP」，说明本意就是要能输入。
 *
 * 现在改成 <input list> + <datalist>，和本页「采集 → 环境IP」同一套做法。
 *
 * P3 迁移：表单位于 frontend/src/modules/ops/OpsAiTab.vue，展示名逻辑位于
 * opsAiModel.ts（opsAiEnvLabel）；本测试继续通过真实模型函数与组件源码守护：
 *   1. 是 input + datalist，不是 select；
 *   2. 候选由 datalist 渲染，不再往 select 里 add(Option)；
 *   3. 下发巡检读 input 绑定的 envIp，不依赖 selectedIndex（select 才有的东西）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const MODULES = path.join(ROOT, 'frontend/src/modules/ops');
const HTML = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');
const AI_TAB_SRC = fs.readFileSync(path.join(MODULES, 'OpsAiTab.vue'), 'utf8');
const COLLECT_DIALOGS_SRC = fs.readFileSync(path.join(MODULES, 'OpsCollectDialogs.vue'), 'utf8');
const AI_MODEL_SRC = fs.readFileSync(path.join(MODULES, 'opsAiModel.ts'), 'utf8');

function loadAiModel(exportsList) {
    if (typeof require('module').stripTypeScriptTypes !== 'function') {
        throw new Error('当前 Node 不支持 stripTypeScriptTypes，需 Node 22.13+ / 24');
    }
    let js = require('module').stripTypeScriptTypes(AI_MODEL_SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(`${js}\n;__r = { ${exportsList.join(', ')} };`, sandbox);
    return sandbox.__r;
}

const model = loadAiModel(['opsAiEnvLabel']);

describe('AI 运维 · 环境框可输入', () => {
    test('页面里是 input + datalist，不是 select', () => {
        // 必须是 input，并且挂了 datalist
        expect(AI_TAB_SRC).toMatch(/<input[\s\S]*?id="ops-ai-env-select"[\s\S]*?list="ops-ai-env-list"/);
        expect(AI_TAB_SRC).toContain('<datalist id="ops-ai-env-list">');
        // 不能再退回原生下拉
        expect(AI_TAB_SRC).not.toMatch(/<select[^>]*id="ops-ai-env-select"/);
        // 旧 app.html 里已不再承载运维页面表单
        expect(HTML).not.toMatch(/<select[^>]*id="ops-ai-env-select"/);
    });

    test('与「采集 → 环境IP」用同一套做法（保持两处一致）', () => {
        // 采集那边的既有实现，作为参照物存在
        expect(COLLECT_DIALOGS_SRC).toMatch(/id="ops-collect-env-ip"[\s\S]*?list="ops-collect-environments"/);
        expect(COLLECT_DIALOGS_SRC).toContain('<datalist id="ops-collect-environments">');
        // 两处 placeholder 一致
        expect(AI_TAB_SRC).toContain('placeholder="选择或输入IP"');
        expect(COLLECT_DIALOGS_SRC).toContain('placeholder="选择或输入IP"');
    });

    test('datalist 灌候选，不再 add(Option)', () => {
        const start = AI_TAB_SRC.indexOf('<datalist id="ops-ai-env-list">');
        expect(start).toBeGreaterThan(-1);
        const block = AI_TAB_SRC.slice(start, start + 500);
        expect(block).toContain('v-for="env in envs"');
        expect(block).toContain(':value="envOptionValue(env)"');
        expect(block).toContain(':label="opsAiEnvLabel(env)"');
        // 老写法：select.replaceChildren(new Option(...)) / select.add(new Option(...))
        expect(AI_TAB_SRC).not.toContain('select.add(new Option');
        expect(AI_TAB_SRC).not.toContain("new Option('选择环境'");
    });

    test('下发巡检读 input 绑定的 envIp，不依赖 selectedIndex', () => {
        const start = AI_TAB_SRC.indexOf('async function submitInspection()');
        expect(start).toBeGreaterThan(-1);
        const body = AI_TAB_SRC.slice(start, start + 2000);

        expect(body).toContain('envIp.value.trim()');
        expect(AI_TAB_SRC).toContain('function onEnvInput(event: Event): void');
        expect(AI_TAB_SRC).toContain('envIp.value = inputValue(event);');
        expect(AI_TAB_SRC).not.toContain('envSelect.selectedIndex > 0');
        expect(AI_TAB_SRC).not.toContain('envSelect.options[envSelect.selectedIndex]');
    });

    test('展示名由 opsAiEnvLabel 现算，格式与改造前一致', () => {
        expect(AI_MODEL_SRC).toContain('export function opsAiEnvLabel(env: OpsEnvRow | null | undefined, fallback = \'\'): string');
        // 格式：`IP (产品 | 版本 | 状态)`
        const label = model.opsAiEnvLabel({
            cluster_ip: '10.0.0.1', product: 'hci', version: '8.0.0', status: 'ready',
        });
        expect(label).toBe('10.0.0.1 (HCI | 8.0.0 | ready)');
        // 不存在的环境（手输未登记 IP）原样用 fallback
        expect(model.opsAiEnvLabel(null, '10.9.9.9')).toBe('10.9.9.9');
        // 下发时用它，且带 fallback（手输未登记 IP 时原样用）
        expect(AI_TAB_SRC).toContain('opsAiEnvLabel(envRecord, envIpText)');
    });

    test('候选里保留 IP → 产品/版本/状态 的展示信息', () => {
        // ACG 没有硬件库记录，env.product 会回落成 HCI，平台归属才是准的
        expect(AI_MODEL_SRC).toContain('platform_product_code');
        const label = model.opsAiEnvLabel({
            cluster_ip: '10.0.0.2', product: 'hci', platform_product_code: 'acg', version: '3.0.0', status: '',
        });
        expect(label).toBe('10.0.0.2 (ACG | 3.0.0)');
    });
});
