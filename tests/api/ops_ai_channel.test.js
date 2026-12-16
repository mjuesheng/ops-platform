'use strict';

/**
 * 「AI巡检」菜单的通道列表：只剩 CSC-Codex 一条。
 *
 * TestClaw / CSC(SSH) 两个通道已下线（后端调度器与 /api/testclaw/env-crons
 * 的对应列为都不再读写）。前端若还把这两项摆出来，用户打开开关永远等不到
 * 巡检，只是白等——所以这里把这个约束钉死在源码上。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const OPS_SRC = fs.readFileSync(
    path.join(__dirname, '../../Web_UI/pages/ops.js'), 'utf8');

function fnSource(name) {
    let start = OPS_SRC.indexOf(`async function ${name}(`);
    if (start < 0) start = OPS_SRC.indexOf(`function ${name}(`);
    if (start < 0) throw new Error(`未找到 ${name}`);
    let depth = 0, end = OPS_SRC.indexOf('{', start);
    for (let j = end; j < OPS_SRC.length; j++) {
        if (OPS_SRC[j] === '{') depth++;
        else if (OPS_SRC[j] === '}') { depth--; if (depth === 0) { end = j; break; } }
    }
    return OPS_SRC.slice(start, end + 1);
}

/** 把 renderAIChannelStep 装进沙箱，返回它渲染出的 innerHTML（一级菜单） */
function renderChannelStep() {
    const el = { innerHTML: '', style: {} };
    const sandbox = {
        _aiPickerEl: el,
        _placeAIPicker: () => {},
        describeAIChannelState: () => ({ count: 0, labels: [] }),
        escHtml: (s) => String(s == null ? '' : s),
        renderAITypeStep: () => {},
    };
    vm.runInNewContext([
        fnSource('renderAIChannelStep'),
        ';__r = renderAIChannelStep;',
    ].join('\n'), sandbox);
    sandbox.__r('cluster-198.51.100.13', 0);
    return el.innerHTML;
}

/** 渲染运维总览的 actions 按钮组 */
function renderActions(row) {
    const sandbox = {
        escHtml: (v) => String(v == null ? '' : v),
        tcEnvCronMap: {},
        tcDefaultCron: '0 2 * * *',
        cronToDesc: (c) => String(c),
    };
    vm.runInNewContext([
        fnSource('renderOpsOverviewActionsButtons'),
        ';__r = renderOpsOverviewActionsButtons;',
    ].join('\n'), sandbox);
    return sandbox.__r(row);
}

describe('AI巡检通道菜单只剩 CSC-Codex', () => {
    test('一级菜单不出现 TestClaw / CSC（SSH）选项', () => {
        const html = renderChannelStep();
        expect(html).toContain('CSC-Codex');
        expect(html).not.toContain('TestClaw');
        expect(html).not.toMatch(/CSC（SSH）/);
    });

    test('源码里 channels 数组只有一个 key: csc_codex', () => {
        const src = fnSource('renderAIChannelStep');
        const keys = [...src.matchAll(/key:\s*'([a-z_]+)'/g)].map(m => m[1]);
        expect(keys).toEqual(['csc_codex']);
    });

    test('环境行按钮：只有 CSC-Codex 开关计入“已启用”，旧通道标黄提示迁移', () => {
        const html = renderActions({
            env_key: 'e1', cluster_ip: '198.51.100.13', product: 'hci',
            csc_codex_stability_enabled: 1, csc_codex_reliability_enabled: 0,
            testclaw_stability_enabled: 1,
        });
        expect(html).toContain('AI巡检');
        expect(html).toContain('CSC-Codex稳定性');
        // 旧通道不能混进类型摘要
        expect(html).not.toContain('TestClaw稳定性');
        // 但要提示迁移（title 里说明旧通道已下线）
        expect(html).toContain('已下线');
    });

    test('通道 × 类型仍映射到 csc_codex_* 两列', () => {
        const sandbox = {};
        vm.runInNewContext([
            fnSource('aiChannelField'),
            ';__r = aiChannelField;',
        ].join('\n'), sandbox);
        expect(sandbox.__r('csc_codex', 'stability')).toBe('csc_codex_stability_enabled');
        expect(sandbox.__r('csc_codex', 'reliability')).toBe('csc_codex_reliability_enabled');
    });
});
