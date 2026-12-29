'use strict';

/**
 * 硬件库维护人降级
 *
 * 后端适配（2026-12-09）：loadMaintainerMap 增加了「ACG 从 env_info 回落」，
 * 返回值从固定 `{ map, warning: ... }` 改为按需带 warning。
 * 1) 硬件库异常 → 空映射 + HARDWARE_DB_UNAVAILABLE warning
 * 2) 只有出现 warning 时才把它放进返回对象
 * 3) ACG 环境从 env_info.maintainer / env_user 回落
 *
 * P3 迁移：前端消费处从旧页面脚本改为
 * frontend/src/modules/ops/opsAiModel.ts（findHwWarning）与
 * OpsAiTab.vue（notifyHwWarning，5 分钟节流 + warning toast）。
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const TESTCLAW = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');
const AI_MODEL_SRC = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/opsAiModel.ts'), 'utf8');
const AI_TAB_SRC = fs.readFileSync(path.join(ROOT, 'frontend/src/modules/ops/OpsAiTab.vue'), 'utf8');
const HARDWARE_DB = fs.readFileSync(path.join(ROOT, 'Service/export_service/hardware_db.js'), 'utf8');
const UTILS = fs.readFileSync(path.join(ROOT, 'Web_UI/common/utils.js'), 'utf8');

function loadFindHwWarning() {
    let js = require('module').stripTypeScriptTypes(AI_MODEL_SRC, { mode: 'transform' });
    js = js.replace(/^import[\s\S]*?;\s*$/gm, '').replace(/^export\s+/gm, '');
    const sandbox = { console };
    vm.runInNewContext(`${js}\n;__r = { findHwWarning, HW_WARN_INTERVAL_MS };`, sandbox);
    return sandbox.__r;
}

const { findHwWarning, HW_WARN_INTERVAL_MS } = loadFindHwWarning();

describe('硬件库维护人降级', () => {
    test('列表维护人查询走 loadMaintainerMap，失败返回空映射 + warning', () => {
        expect(TESTCLAW).toContain('async function loadMaintainerMap(ips)');
        expect(TESTCLAW).toContain("code: 'HARDWARE_DB_UNAVAILABLE'");
        // 降级分支确实带上 warning
        expect(TESTCLAW).toMatch(/warning\s*=\s*HARDWARE_DB_MAINTAINER_WARNING/);
        expect(TESTCLAW).toContain('const maintainerLookup = await loadMaintainerMap(ips);');
        expect(TESTCLAW).toContain('const warnings = maintainerLookup.warning ? [maintainerLookup.warning] : [];');
    });

    test('ACG 环境维护人从 env_info 回落（不在硬件库里）', () => {
        // 只对硬件库没给出的 IP 回落，且限定 acg 产品
        expect(TESTCLAW).toContain("const missing = ips.filter(ip => !map[ip]);");
        expect(TESTCLAW).toMatch(/platform_product_code = 'acg'/);
        // maintainer 优先，空了再用 env_user
        expect(TESTCLAW).toMatch(/r\.maintainer/);
        expect(TESTCLAW).toMatch(/r\.env_user/);
    });

    test('列表和 env-stats 都把 warnings 透传给前端', () => {
        expect(TESTCLAW).toContain('limit: pageSize,\n            warnings');
        expect(TESTCLAW).toContain('res.json({ success: true, data, warnings });');
    });

    test('硬件库连接池设置 3 秒连接超时', () => {
        expect(HARDWARE_DB).toContain('connectTimeout: 3000');
    });

    test('前端读取 warnings 并做非阻塞 warning toast', () => {
        expect(AI_MODEL_SRC).toContain("item.code === 'HARDWARE_DB_UNAVAILABLE'");
        expect(AI_MODEL_SRC).toContain('export function findHwWarning(warnings: unknown): string');
        expect(AI_TAB_SRC).toContain('findHwWarning(res.warnings)');
        expect(AI_TAB_SRC).toContain('window.showToast(message, \'warning\')');
        expect(UTILS).toContain("type === 'warning'");
    });

    test('findHwWarning 只提取 HARDWARE_DB_UNAVAILABLE 的 message，容错非法入参', () => {
        expect(findHwWarning([
            { code: 'OTHER', message: '忽略我' },
            { code: 'HARDWARE_DB_UNAVAILABLE', message: '硬件库暂不可用' },
        ])).toBe('硬件库暂不可用');
        expect(findHwWarning([{ code: 'HARDWARE_DB_UNAVAILABLE', message: '  ' }])).toBe('');
        expect(findHwWarning([null, 'x', { code: 'HARDWARE_DB_UNAVAILABLE' }])).toBe('');
        expect(findHwWarning('not-array')).toBe('');
        expect(findHwWarning(null)).toBe('');
    });

    test('warning toast 5 分钟节流（避免每次刷新都弹）', () => {
        const fn = AI_TAB_SRC.slice(
            AI_TAB_SRC.indexOf('function notifyHwWarning(message: string): void {'),
            AI_TAB_SRC.indexOf('function applyProductMap'),
        );
        expect(fn).toContain('if (!window.showToast) return;');
        expect(fn).toContain('if (!window._thHwWarnedAt || now - window._thHwWarnedAt > HW_WARN_INTERVAL_MS) {');
        expect(fn).toContain("window.showToast(message, 'warning');");
        expect(fn).toContain('window._thHwWarnedAt = now;');
        expect(HW_WARN_INTERVAL_MS).toBe(300000);
    });
});
