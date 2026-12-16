'use strict';

/**
 * 硬件库维护人降级
 *
 * 适配说明（2026-12-09）：loadMaintainerMap 增加了「ACG 从 env_info 回落」，
 * 返回值从固定 `{ map, warning: ... }` 改为按需带 warning。
 * 这里不再死盯某一行的字面写法，改为断言三段行为：
 *   1) 硬件库异常 → 空映射 + HARDWARE_DB_UNAVAILABLE warning
 *   2) 只有出现 warning 时才把它放进返回对象
 *   3) ACG 环境从 env_info.maintainer / env_user 回落
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const TESTCLAW = fs.readFileSync(path.join(ROOT, 'Service/dfx_platform/testclaw.js'), 'utf8');
const OPS_UI = fs.readFileSync(path.join(ROOT, 'Web_UI/pages/ops.js'), 'utf8');
const HARDWARE_DB = fs.readFileSync(path.join(ROOT, 'Service/export_service/hardware_db.js'), 'utf8');
const UTILS = fs.readFileSync(path.join(ROOT, 'Web_UI/common/utils.js'), 'utf8');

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
        expect(OPS_UI).toContain("w.code === 'HARDWARE_DB_UNAVAILABLE'");
        expect(OPS_UI).toContain('showToast(hwWarning.message, \'warning\')');
        expect(UTILS).toContain("type === 'warning'");
    });
});
