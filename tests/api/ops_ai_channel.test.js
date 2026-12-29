'use strict';

/**
 * 「AI巡检」菜单的通道列表：只剩 CSC-Codex 一条。
 *
 * TestClaw / CSC(SSH) 两个通道已下线（后端调度器与 /api/testclaw/env-crons
 * 的对应列为都不再读写）。前端若还把这两项摆出来，用户打开开关永远等不到
 * 巡检，只是白等——所以这里把这个约束钉死在新实现源码上。
 *
 * P3 迁移：实现已从旧 ops.js 迁至 frontend/src/modules/ops/opsConfigModel.ts
 * 与 OpsConfigTab.vue；本测试通过 Node stripTypeScriptTypes 加载真实模型函数，
 * 并对菜单模板做静态断言。
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MODULES = path.join(__dirname, '../../frontend/src/modules/ops');
const CONFIG_TAB_SRC = fs.readFileSync(path.join(MODULES, 'OpsConfigTab.vue'), 'utf8');
const CONFIG_MODEL_SRC = fs.readFileSync(path.join(MODULES, 'opsConfigModel.ts'), 'utf8');
const CRON_MODEL_SRC = fs.readFileSync(path.join(MODULES, 'opsCronModel.ts'), 'utf8');

function stripTs(src) {
    if (typeof require('module').stripTypeScriptTypes !== 'function') {
        throw new Error('当前 Node 不支持 stripTypeScriptTypes，需 Node 22.13+ / 24');
    }
    let js = require('module').stripTypeScriptTypes(src, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    return js;
}

function loadConfigModel(exportsList) {
    const sandbox = { console };
    vm.runInNewContext(
        `${stripTs(CRON_MODEL_SRC)}\n${stripTs(CONFIG_MODEL_SRC)}\n;__r = { ${exportsList.join(', ')} };`,
        sandbox,
    );
    return sandbox.__r;
}

const model = loadConfigModel([
    'describeAiButton',
    'aiChannelField',
    'aiChannelTitle',
    'LEGACY_AI_HINT',
]);

describe('AI巡检通道菜单只剩 CSC-Codex', () => {
    test('一级菜单不出现 TestClaw / CSC（SSH）选项', () => {
        const start = CONFIG_TAB_SRC.indexOf('const AI_MENU_CHANNELS');
        expect(start).toBeGreaterThan(-1);
        const end = CONFIG_TAB_SRC.indexOf('];', start);
        const block = CONFIG_TAB_SRC.slice(start, end);
        expect(block).toContain("key: 'csc_codex'");
        expect(block).toContain('CSC-Codex');
        expect(block).not.toContain('TestClaw');
        expect(block).not.toMatch(/CSC（SSH）/);
        // 菜单渲染循环消费该清单（不再是旧手写 HTML）
        expect(CONFIG_TAB_SRC).toContain('v-for="channel in AI_MENU_CHANNELS"');
    });

    test('通道清单只有一个 key: csc_codex', () => {
        const start = CONFIG_TAB_SRC.indexOf('const AI_MENU_CHANNELS');
        const end = CONFIG_TAB_SRC.indexOf('];', start);
        const block = CONFIG_TAB_SRC.slice(start, end);
        const keys = [...block.matchAll(/key:\s*'([a-z_]+)'/g)].map((m) => m[1]);
        expect(keys).toEqual(['csc_codex']);
    });

    test('环境行按钮：只有 CSC-Codex 开关计入“已启用”，旧通道标黄提示迁移', () => {
        const state = model.describeAiButton({
            env_key: 'e1', cluster_ip: '198.51.100.13', product: 'hci',
            csc_codex_stability_enabled: 1, csc_codex_reliability_enabled: 0,
            testclaw_stability_enabled: 1,
        });
        expect(state.text).toContain('AI巡检');
        expect(state.text).toContain('CSC-Codex稳定性');
        // 旧通道不能混进类型摘要
        expect(state.text).not.toContain('TestClaw稳定性');
        // 但要提示迁移（title 里说明旧通道已下线）
        expect(state.title).toContain('已下线');
        expect(state.tone).toBe('enabled');
        expect(model.LEGACY_AI_HINT).toContain('已下线');

        // 仅旧通道开启时标黄并提示旧通道已停用
        const legacy = model.describeAiButton({
            env_key: 'e2', cluster_ip: '198.51.100.14', product: 'hci',
            csc_codex_stability_enabled: 0, csc_stability_enabled: 1,
        });
        expect(legacy.tone).toBe('legacy');
        expect(legacy.suffix).toBe('(旧通道已停用:CSC稳定性)');
        expect(legacy.title).toContain('已下线');
        expect(model.aiChannelTitle('testclaw')).toContain('已下线');
        expect(model.aiChannelTitle('csc')).toContain('已下线');
    });

    test('通道 × 类型仍映射到 csc_codex_* 两列', () => {
        expect(model.aiChannelField('csc_codex', 'stability')).toBe('csc_codex_stability_enabled');
        expect(model.aiChannelField('csc_codex', 'reliability')).toBe('csc_codex_reliability_enabled');
    });
});
