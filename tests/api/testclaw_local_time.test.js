'use strict';

/**
 * create_time 写入口径：连接会话时区是 SYSTEM(Asia/Shanghai,+08:00)，NOW() 已是本地时间。
 * 历史问题：曾把 NOW() 当 UTC 再 CONVERT_TZ 到 +08:00，导致 create_time 比实际触发时间多 8 小时。
 */
const { localStamp, LOCAL_NOW_SQL } = require('../../Service/dfx_platform/testclaw');

describe('testclaw 本地时间口径', () => {
    test('LOCAL_NOW_SQL 直接使用 NOW()，不做二次时区换算', () => {
        expect(LOCAL_NOW_SQL.trim().toUpperCase()).toBe('NOW()');
        expect(LOCAL_NOW_SQL).not.toContain('CONVERT_TZ');
    });

    test('localStamp 产出 14 位本地时间戳，且与 UTC 相差 8 小时', () => {
        const stamp = localStamp();
        expect(stamp).toMatch(/^\d{14}$/);

        const parsed = new Date(
            `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T` +
            `${stamp.slice(8, 10)}:${stamp.slice(10, 12)}:${stamp.slice(12, 14)}Z`
        ).getTime();
        const driftMs = Math.abs(parsed - (Date.now() + 8 * 3600 * 1000));
        expect(driftMs).toBeLessThan(5000);
    });
});
