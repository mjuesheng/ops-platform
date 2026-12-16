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
 * 这条测试守住：
 *   1. app.html 里是 input + datalist，不是 select；
 *   2. syncAiEnvSelect 往 datalist 里灌候选，而不是往 select 里 add(Option)；
 *   3. 下发巡检时读的是 input.value，不再依赖 selectedIndex（select 才有的东西）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const HTML = fs.readFileSync(path.join(ROOT, 'Web_UI/app.html'), 'utf8');
const OPS = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/ops.js'), 'utf8');

describe('AI 运维 · 环境框可输入', () => {
    test('页面里是 input + datalist，不是 select', () => {
        // 必须是 input，并且挂了 datalist
        expect(HTML).toMatch(/<input[^>]*id="ops-ai-env-select"[^>]*list="ops-ai-env-list"/);
        expect(HTML).toContain('<datalist id="ops-ai-env-list">');
        // 不能再退回原生下拉
        expect(HTML).not.toMatch(/<select[^>]*id="ops-ai-env-select"/);
    });

    test('与「采集 → 环境IP」用同一套做法（保持两处一致）', () => {
        // 采集那边的既有实现，作为参照物存在
        expect(HTML).toMatch(/<input[^>]*id="ops-collect-env-ip"[^>]*list="ops-collect-environments"/);
        expect(HTML).toContain('<datalist id="ops-collect-environments">');
        // 两处 placeholder 一致
        expect(HTML).toContain('placeholder="选择或输入IP"');
    });

    test('syncAiEnvSelect 往 datalist 灌候选，不再 add(Option)', () => {
        const start = OPS.indexOf('function syncAiEnvSelect()');
        expect(start).toBeGreaterThan(-1);
        const body = OPS.slice(start, start + 1600);

        expect(body).toContain("getElementById('ops-ai-env-list')");
        expect(body).toContain('list.appendChild');
        // 老写法：select.replaceChildren(new Option(...)) / select.add(new Option(...))
        expect(body).not.toContain('select.add(new Option');
        expect(body).not.toContain("new Option('选择环境'");
    });

    test('下发巡检读 input.value，不依赖 selectedIndex', () => {
        // 取 startTestClawInspection 到 envName 那一段
        const start = OPS.indexOf('async function startTestClawInspection()');
        expect(start).toBeGreaterThan(-1);
        const body = OPS.slice(start, start + 2000);

        expect(body).toContain('envSelect?.value');
        expect(body).not.toContain('envSelect.selectedIndex > 0');
        expect(body).not.toContain('envSelect.options[envSelect.selectedIndex]');
    });

    test('展示名由 opsAiEnvLabel 现算，格式与改造前一致', () => {
        expect(OPS).toContain('function opsAiEnvLabel(env, fallback)');
        // 格式：`IP (产品 | 版本 | 状态)`
        const start = OPS.indexOf('function opsAiEnvLabel(');
        const body = OPS.slice(start, start + 900);
        expect(body).toContain('${ip} (${details.filter(Boolean).join(\' | \')})');
        // 下发时用它，且带 fallback（手输未登记 IP 时原样用）
        expect(OPS).toContain('opsAiEnvLabel(findOpsEnvRecord(envIp), envIp)');
    });

    test('候选里保留 IP → 产品/版本/状态 的展示信息', () => {
        const start = OPS.indexOf('function opsAiEnvLabel(');
        const body = OPS.slice(start, start + 900);
        // ACG 没有硬件库记录，env.product 会回落成 HCI，平台归属才是准的
        expect(body).toContain('platform_product_code');
    });
});
