'use strict';

/**
 * 升级记录「uncertain 的耗时一直涨」的回归测试。
 *
 * 真实事故（2026-12-02，用户报「112 小时 23 分」）：
 *   1. ACG 升级脚本 17:34 发起，17:47 崩了（控制台操作失败：'ip'）
 *   2. 回执 ok=false / may_have_started=true
 *      → update(..., 'uncertain', '从持久执行回执恢复')
 *   3. update() 只在**终态**时写 finished_at：
 *        finished_at = IF(?, COALESCE(finished_at, NOW()), finished_at)
 *      而 terminal = {succeeded, failed, cancelled} 里没有 uncertain
 *      → finished_at 永远 NULL、active_ip 也不清
 *   4. 前端 durationOf(started_at, finished_at=null) 把「现在」当结束时间
 *      → 耗时无限增长；同时 reconcile() 每分钟把它当活跃任务再扫一遍
 *
 * 修法：把 uncertain 加进 terminal —— 它本来就是终态语义（执行进程已消失，
 * 只是结果要人工核对；人工核对走 resolve()）。
 *
 * 这条测试守住三件事：
 *   A. terminal 必须含 uncertain；
 *   B. update() 的 finished_at 写入仍由 terminal 驱动（不能被改成别的判断）；
 *   C. 升级记录接口必须返回 started_at / finished_at（否则前端算不出耗时）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const SRC = fs.readFileSync(
    path.join(ROOT, 'Service/api_server/modules/platform-upgrade/batches.js'), 'utf8');

/** 从源码里取出 terminal 集合的元素。 */
function terminalSet() {
    const m = /const terminal\s*=\s*new Set\(\[([^\]]*)\]\)/.exec(SRC);
    expect(m).toBeTruthy();
    return m[1].split(',').map((s) => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
}

/** 取某个函数体（到下一个同级 function 为止）。 */
function fnBody(name) {
    const start = SRC.indexOf('async function ' + name + '(');
    const start2 = start >= 0 ? start : SRC.indexOf('function ' + name + '(');
    expect(start2).toBeGreaterThan(-1);
    const rest = SRC.slice(start2 + 10);
    const next = rest.search(/\n  (?:async )?function /);
    return next > 0 ? SRC.slice(start2, start2 + 10 + next) : SRC.slice(start2, start2 + 1200);
}

describe('升级任务 · 终态集合', () => {
    test('uncertain 必须算终态（否则 finished_at 不写，耗时无限增长）', () => {
        expect(terminalSet()).toContain('uncertain');
    });

    test('真正还在跑的三种状态不能算终态', () => {
        const set = terminalSet();
        for (const live of ['pending', 'starting', 'running']) {
            expect(set).not.toContain(live);
        }
    });

    test('succeeded / failed / cancelled 仍是终态（不能为了修 uncertain 把它删掉）', () => {
        const set = terminalSet();
        for (const t of ['succeeded', 'failed', 'cancelled']) expect(set).toContain(t);
    });
});

describe('升级任务 · update() 写 finished_at', () => {
    test('finished_at 仍由「是否终态」驱动，不是靠状态名硬编码', () => {
        const body = fnBody('update');
        // 写入语句里必须出现 terminal.has(status) 作为 finished_at 的开关
        expect(body).toMatch(/finished_at=IF\(\?/);
        expect(body).toContain('terminal.has(status)');
        // 不允许写死成只有某几个状态才写结束时间
        expect(body).not.toMatch(/finished_at=IF\(status\s*IN/);
    });

    test('终态时同时释放 active_ip（否则 reconcile 会反复扫它）', () => {
        const body = fnBody('update');
        expect(body).toMatch(/active_ip=IF\(\?/);
        expect(body).toContain('terminal.has(status)');
    });
});

describe('升级任务 · 回执恢复路径', () => {
    test('回执恢复用 update()，因此走的是同一套终态判断', () => {
        const body = fnBody('reconcile');
        expect(body).toContain('从持久执行回执恢复');
        // 关键：必须通过 update() 落状态，不要直接写裸 SQL（绕过 finished_at 逻辑）
        expect(body).toMatch(/await update\(t\.id,/);
    });

    test('结果不明时标 uncertain（宁可让人核对，也不谎报成功）', () => {
        const body = fnBody('reconcile');
        // ok=false 且「可能已开始」→ uncertain；只有确定没开始时才 failed
        expect(body).toMatch(/may_have_started===false/);
        expect(body).toContain("'uncertain'");
    });
});

describe('升级记录接口 · 前端算耗时需要的字段', () => {
    test('acgRecords 返回 started_at 与 finished_at', () => {
        const body = fnBody('acgRecords');
        expect(body).toContain('started_at');
        expect(body).toContain('finished_at');
    });

    test('acgRecords 返回 status（前端按状态渲染徽章）', () => {
        expect(fnBody('acgRecords')).toContain('t.status');
    });
});
