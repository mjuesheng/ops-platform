'use strict';

/**
 * 巡检看门狗：判定 + 戳 + 落库（Service/dfx_platform/ops_watchdog.js）。
 *
 * 全部用注入的假 db / internalApi，不碰真实数据库与网络。
 */

// 跟真实 logger 模块的导出形状保持一致：导出的是**工厂** createLogger，
// 不是日志实例。早先这里 mock 成直接带 warn 的对象，掩盖了
// "require 后直接 log.warn 在线上必崩" 的 bug——测试全绿、线上每轮都失败。
const mockLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../Service/utils/logger', () => ({
    createLogger: jest.fn(() => mockLog),
    createInspectionLogger: jest.fn(() => mockLog),
}));

const wd = require('../../Service/dfx_platform/ops_watchdog');

const P = { idleNudgeSeconds: 180, maxAgeHours: 6 };
const NOW = Date.parse('2026-11-05T12:00:00+08:00');

function fakeDb() {
    const calls = [];
    return {
        calls,
        query: jest.fn(async (sql, params) => { calls.push({ sql, params }); return [{ affectedRows: 1 }]; }),
    };
}

describe('decide · 纯判定', () => {
    test('终态 done/failed → 不再管', () => {
        expect(wd.decide({ ops_progress_stage: 'done' }, P, NOW).action).toBe('done');
        expect(wd.decide({ ops_progress_stage: 'failed' }, P, NOW).action).toBe('done');
    });

    test('静默未到阈值 → wait（锚点是 ops_last_seen_at，不是 last_progress_at）', () => {
        const row = { ops_last_seen_at: new Date(NOW - 60 * 1000) }; // 60s 前有活动
        expect(wd.decide(row, P, NOW).action).toBe('wait');
    });

    test('静默达到阈值 → nudge', () => {
        const row = { ops_last_seen_at: new Date(NOW - 200 * 1000) }; // 200s 前最后活动
        const d = wd.decide(row, P, NOW);
        expect(d.action).toBe('nudge');
        expect(d.idleSeconds).toBe(200);
    });

    test('last_progress_at 不再参与判定（技能自报 ts 不作锚点）', () => {
        // 技能报了个很旧的 ts，但平台 60s 前刚观测到活动 → 不该戳
        const row = {
            ops_last_seen_at: new Date(NOW - 60 * 1000),
            last_progress_at: new Date(NOW - 999 * 1000),
        };
        expect(wd.decide(row, P, NOW).action).toBe('wait');
    });

    test('成功催办次数再多也继续戳（次数不设上限）', () => {
        const row = {
            ops_last_seen_at: new Date(NOW - 999 * 1000),
            ops_nudge_count: 50,
            ops_nudge_fail_streak: 0,
        };
        expect(wd.decide(row, P, NOW).action).toBe('nudge');
    });

    test('下发失败次数再多也继续判（不因连续失败放弃）', () => {
        // 历史字段 ops_nudge_fail_streak 已不参与判定：失败只记日志，由超时扫描收口
        const row = {
            ops_last_seen_at: new Date(NOW - 999 * 1000),
            ops_nudge_fail_streak: 50,
        };
        const d = wd.decide(row, P, NOW);
        expect(d.action).toBe('nudge');
        expect(d.idleSeconds).toBe(999);
    });

    test('没有 ops_last_seen_at 时用 create_time 作锚点', () => {
        const fresh = { create_time: new Date(NOW - 30 * 1000) };
        expect(wd.decide(fresh, P, NOW).action).toBe('wait');
        const stale = { create_time: new Date(NOW - 300 * 1000) };
        expect(wd.decide(stale, P, NOW).action).toBe('nudge');
    });

    test('超过 maxAgeHours → giveup（交给超时扫描）', () => {
        const row = {
            create_time: new Date(NOW - 7 * 3600 * 1000),
            ops_last_seen_at: new Date(NOW - 7 * 3600 * 1000),
        };
        expect(wd.decide(row, P, NOW).action).toBe('giveup');
    });

    test('SQL 侧 age_seconds 优先于 create_time 解析（防服务端时区偏差 8h 立刻 giveup）', () => {
        // 线上真实故障形态：create_time 由 NOW() 以 UTC 写入，连接按 +08 读回，
        // 刚建的记录被解析成 8 小时前。若据此判存活时长，第一条就会 giveup，永不催办。
        const row = { create_time: new Date(NOW - 8 * 3600 * 1000), age_seconds: 60 };
        const d = wd.decide(row, P, NOW);
        expect(d.action).toBe('wait');
        expect(d.idleSeconds).toBe(60);
    });

    test('没有 ops_last_seen_at 时用 age_seconds 作锚点（不再受时区偏差影响）', () => {
        const row = { create_time: new Date(NOW - 8 * 3600 * 1000), age_seconds: 400 };
        const d = wd.decide(row, P, NOW);
        expect(d.action).toBe('nudge');
        expect(d.idleSeconds).toBe(400);
    });

    test('age_seconds 已超 maxAgeHours → giveup', () => {
        const row = { age_seconds: 7 * 3600, ops_last_seen_at: new Date(NOW - 60 * 1000) };
        expect(wd.decide(row, P, NOW).action).toBe('giveup');
    });
});

describe('processOne · 拉消息 → 落进度 → 判 → 戳', () => {
    const ROW = () => ({
        result_id: 'task-1',
        codex_thread_id: 'cid-abc',
        ops_nudge_count: 0,
        ops_nudge_fail_streak: 0,
        create_time: new Date(NOW - 600 * 1000),
        last_progress_at: null,
        ops_last_msg_sig: null,
        ops_last_seen_at: null,
    });

    test('无 cid → 跳过', async () => {
        const db = fakeDb();
        const r = await wd.processOne({ result_id: 'x', codex_thread_id: null }, {
            db, internalApi: jest.fn(), p: P, nowMs: NOW,
        });
        expect(r.action).toBe('skip');
        expect(db.query).not.toHaveBeenCalled();
    });

    const MSG = (text) => ({ messages: [{ parts: [{ type: 'text', text }] }] });

    test('指纹变了（有新活动）→ 刷新 seen_at、落进度、不戳', async () => {
        const db = fakeDb();
        const internalApi = jest.fn(async () => MSG(
            '[[OPS_PROGRESS]] stage=complex-verify done=2 total=5 ts=2026-11-05T11:59:30+08:00 [[/OPS_PROGRESS]]'));
        const row = ROW();          // 无 prev 指纹 → 视为有变化
        const r = await wd.processOne(row, { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('wait');   // 刚观测到活动，静默 0，不戳
        // 写了活动锚点
        expect(db.calls.some(c => /ops_last_seen_at/.test(c.sql))).toBe(true);
        // 也落了解析到的进度
        expect(db.calls.some(c => /ops_progress_stage/.test(c.sql))).toBe(true);
        // 只 GET，没 POST prompt
        expect(internalApi).toHaveBeenCalledTimes(1);
        expect(internalApi.mock.calls[0][0]).toBe('GET');
    });

    test('指纹没变 + 上次活动早于阈值 → 戳', async () => {
        const db = fakeDb();
        const data = MSG('没有进度标记的普通输出');
        const sig = require('../../Service/dfx_platform/ops_progress').fingerprint(data);
        const internalApi = jest.fn(async (method) => method === 'GET' ? data : { ok: true });
        const row = ROW();
        row.ops_last_msg_sig = sig;                     // 与当前一致 → 无变化
        row.ops_last_seen_at = new Date(NOW - 400 * 1000); // 400s 前最后一次活动
        const r = await wd.processOne(row, { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('nudge');
        const post = internalApi.mock.calls.find(c => c[0] === 'POST');
        expect(post).toBeTruthy();
        expect(post[1]).toBe('/api/ai/sessions/cid-abc/prompt');
        expect(post[2].parts[0].text).toContain('请继续');
        expect(db.calls.some(c => /ops_nudge_count = ops_nudge_count \+ 1/.test(c.sql))).toBe(true);
        const nudgeUpdate = db.calls.find(c => /ops_nudge_count = ops_nudge_count \+ 1/.test(c.sql));
        // 戳不应伪造活动：不应在戳时写 ops_last_seen_at
        expect(nudgeUpdate.sql).not.toMatch(/ops_last_seen_at/);
    });

    test('下发失败 → 只记日志，不落失败次数、不算一次成功催办', async () => {
        const db = fakeDb();
        const data = MSG('没有进度标记的普通输出');
        const sig = require('../../Service/dfx_platform/ops_progress').fingerprint(data);
        const internalApi = jest.fn(async (method) => {
            if (method === 'GET') return data;
            throw new Error('HTTP 502');
        });
        const row = ROW();
        row.ops_last_msg_sig = sig;
        row.ops_last_seen_at = new Date(NOW - 400 * 1000);
        const r = await wd.processOne(row, { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('wait');
        // 失败不再落任何计数：下一轮扫描继续催，直到超时扫描收口
        expect(db.calls.some(c => /ops_nudge_fail_streak/.test(c.sql))).toBe(false);
        expect(db.calls.some(c => /ops_nudge_count = ops_nudge_count \+ 1/.test(c.sql))).toBe(false);
    });

    test('409 会话忙 → 不累加失败、刷活动心跳，等 turn 结束再戳', async () => {
        const db = fakeDb();
        const data = MSG('没有进度标记的普通输出');
        const sig = require('../../Service/dfx_platform/ops_progress').fingerprint(data);
        const internalApi = jest.fn(async (method) => {
            if (method === 'GET') return data;
            throw Object.assign(new Error('HTTP 409: session busy: codex turn still running'), {
                status: 409, busy: true,
            });
        });
        const row = ROW();
        row.ops_last_msg_sig = sig;
        row.ops_last_seen_at = new Date(NOW - 400 * 1000);
        const r = await wd.processOne(row, { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('wait');
        expect(r.reason).toBe('会话正在执行');
        // busy 不算失败：不累计、不增加催办次数，只刷新活动心跳
        expect(db.calls.some(c => /ops_nudge_fail_streak/.test(c.sql))).toBe(false);
        const busyUpdate = db.calls.find(c => /ops_last_seen_at = NOW\(\)/.test(c.sql));
        expect(busyUpdate).toBeTruthy();
        expect(db.calls.some(c => /ops_nudge_count = ops_nudge_count \+ 1/.test(c.sql))).toBe(false);
    });

    test('历史失败次数很高也继续发 POST（失败不再触发放弃）', async () => {
        const db = fakeDb();
        const data = MSG('plain');
        const sig = require('../../Service/dfx_platform/ops_progress').fingerprint(data);
        const internalApi = jest.fn(async (method) => method === 'GET' ? data : { ok: true });
        const row = ROW();
        row.ops_last_msg_sig = sig;
        row.ops_last_seen_at = new Date(NOW - 400 * 1000);
        row.ops_nudge_fail_streak = 99;
        const r = await wd.processOne(row, { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('nudge');
        expect(internalApi.mock.calls.some(c => c[0] === 'POST')).toBe(true);
    });

    test('技能不报进度也不影响判断：无标记但指纹没变照样能戳', async () => {
        const db = fakeDb();
        const data = MSG('plain assistant text, no marker');
        const sig = require('../../Service/dfx_platform/ops_progress').fingerprint(data);
        const internalApi = jest.fn(async (m) => m === 'GET' ? data : { ok: true });
        const row = ROW();
        row.ops_last_msg_sig = sig;
        row.ops_last_seen_at = new Date(NOW - 400 * 1000);
        const r = await wd.processOne(row, { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('nudge');
        // 没解析到进度，就不应写 ops_progress_stage
        expect(db.calls.some(c => /ops_progress_stage/.test(c.sql))).toBe(false);
    });

    const TERMINAL_MSG = (stage, conclusion) => ({
        messages: [{
            info: { role: 'assistant' },
            parts: [{ type: 'text', text:
                `${conclusion}\n[[OPS_PROGRESS]] stage=${stage} done=0 total=5 ts=2026-11-05T11:59:30+08:00 [[/OPS_PROGRESS]]` }],
        }],
    });

    test('技能已宣告 failed → 立刻收口为失败，原因取 AI 结论，不再等 90 分钟超时', async () => {
        const db = fakeDb();
        const internalApi = jest.fn(async () => TERMINAL_MSG('failed', '❌ 未完成，环境认证失败：HTTP 403 用户名不存在或密码错误'));
        const r = await wd.processOne(ROW(), { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('closed');
        const upd = db.calls.find(c => /SET env_status = 'failed'/.test(c.sql));
        expect(upd).toBeTruthy();
        expect(upd.sql).toMatch(/env_status = 'pending'/);          // 只收口仍是 pending 的记录
        expect(upd.params[0]).toBe('ai_failed');
        expect(String(upd.params[1])).toContain('环境认证失败');
        expect(upd.sql).toMatch(/finished_at = COALESCE\(finished_at, \?\)/);   // 补结束时间，列表「巡检时间」才显示得出来
        expect(String(upd.params[1])).not.toContain('OPS_PROGRESS'); // 摘要去掉进度标记
        // 已宣告失败就不再戳
        expect(internalApi.mock.calls.some(c => c[0] === 'POST')).toBe(false);
    });

    test('技能已宣告 done → 报告未入库同样收口（按失败记，避免伪装成完成）', async () => {
        const db = fakeDb();
        const internalApi = jest.fn(async () => TERMINAL_MSG('done', '全部步骤完成'));
        const r = await wd.processOne(ROW(), { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('closed');
        const upd = db.calls.find(c => /SET env_status = 'failed'/.test(c.sql));
        expect(upd.params[0]).toBe('ai_done_no_report');
        expect(String(upd.params[1])).toContain('报告未入库');
    });

    test('记录已不是 pending（报告刚好入库）→ 不覆盖，也不戳', async () => {
        const calls = [];
        const db = { calls, query: jest.fn(async (sql, params) => { calls.push({ sql, params }); return [{ affectedRows: 0 }]; }) };
        const internalApi = jest.fn(async () => TERMINAL_MSG('failed', 'boom'));
        const r = await wd.processOne(ROW(), { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('done');
        expect(internalApi.mock.calls.some(c => c[0] === 'POST')).toBe(false);
    });

    test('拉消息失败也能按时间锚点判并戳', async () => {
        const db = fakeDb();
        const internalApi = jest.fn(async (method) => {
            if (method === 'GET') throw new Error('boom');
            return { ok: true };
        });
        const row = ROW();
        row.ops_last_seen_at = new Date(NOW - 400 * 1000); // 400s 前
        const r = await wd.processOne(row, { db, internalApi, p: P, nowMs: NOW });
        expect(r.action).toBe('nudge');
    });
});

describe('tick · 只扫查询中的 CSC-Codex 记录', () => {
    test('SQL 条件包含 pending + 有 cid + 未终态', async () => {
        const db = { query: jest.fn(async () => [[]]) };
        await wd.tick({ db, internalApi: jest.fn(), p: P, nowMs: NOW });
        const sql = db.query.mock.calls[0][0];
        expect(sql).toMatch(/env_status = 'pending'/);
        expect(sql).toMatch(/codex_thread_id IS NOT NULL/);
        expect(sql).toMatch(/NOT IN \('done','failed'\)/);
        // 存活时长在 SQL 侧算，避免 MySQL 服务端时区与连接时区不一致时判错
        expect(sql).toMatch(/TIMESTAMPDIFF\(SECOND, create_time, NOW\(\)\) AS age_seconds/);
    });

    test('SQL 选出 cluster_ip：直连要靠它反查维护人', async () => {
        const db = { query: jest.fn(async () => [[]]) };
        await wd.tick({ db, p: P, nowMs: NOW });
        expect(db.query.mock.calls[0][0]).toMatch(/cluster_ip/);
    });

    test('每条记录用各自的访问器，不共用一条无身份的 HTTP 通道', async () => {
        const rows = [
            { result_id: 'r1', cluster_ip: '10.0.0.1', codex_thread_id: 'cid-1', create_time: new Date(NOW - 60e3) },
            { result_id: 'r2', cluster_ip: '10.0.0.2', codex_thread_id: 'cid-2', create_time: new Date(NOW - 60e3) },
        ];
        const db = {
            query: jest.fn(async (sql) => {
                if (/FROM testclaw_results_new/.test(sql)) return [rows, []];
                return [{ affectedRows: 1 }, []];
            }),
        };
        const seen = [];
        const makeSessionApi = jest.fn((row) => {
            seen.push(row.result_id);
            return async () => ({ messages: [{ parts: [{ type: 'text', text: 'plain' }] }] });
        });

        await wd.tick({ db, p: P, nowMs: NOW, makeSessionApi });

        expect(seen).toEqual(['r1', 'r2']);
        expect(seen).toHaveLength(2); // 不复用、不共享
    });
});

describe('getParams · 配置化', () => {
    test('从 cfg 读取，缺失回落默认', () => {
        const cfg = { get: (k) => k === 'ops.watchdog.idleNudgeSeconds' ? 240 : undefined };
        const p = wd.getParams(cfg);
        expect(p.idleNudgeSeconds).toBe(240);
        expect(p.maxAgeHours).toBe(wd.DEFAULTS.maxAgeHours);
    });

    test('默认值：5 分钟一轮、静默 180s；不再有失败次数上限', () => {
        const p = wd.getParams(undefined);
        expect(p.scanIntervalMs).toBe(300000);
        expect(p.idleNudgeSeconds).toBe(180);
        expect(p.maxNudgeFailStreak).toBeUndefined();
    });
});

describe('logger 用法 · 防「log.warn is not a function」回归', () => {
    test('模块加载时通过 createLogger 取实例，而不是直接用模块导出', () => {
        // 真实模块只导出 { createLogger, ... }；若这里直接 require 后 dot-call，
        // 线上定时任务每轮都会抛 "log.warn is not a function"。
        const loggerMod = require('../../Service/utils/logger');
        expect(loggerMod.createLogger).toHaveBeenCalled();
        // 加载后模块内所有日志调用都落到实例上（不会因缺方法抛错）
        expect(() => mockLog.warn('x')).not.toThrow();
    });
});

describe('超时收口 · 必须落 finished_at', () => {
    // 生产 ops.js 的超时扫描写了 finished_at；测试侧曾漏这一行，
    // 导致超时记录没有结束时间，只能按「现在 - 创建时间」推断。
    const fsx = require('fs');
    const pathx = require('path');
    const root = pathx.join(__dirname, '../..');
    const opsSrc = fsx.readFileSync(pathx.join(root, 'Service/dfx_platform/ops.js'), 'utf8');
    const tcSrc = fsx.readFileSync(pathx.join(root, 'Service/dfx_platform/testclaw.js'), 'utf8');
    const wdSrc = fsx.readFileSync(pathx.join(root, 'Service/dfx_platform/ops_watchdog.js'), 'utf8');

    test('定时超时扫描写 finished_at（与生产口径一致）', () => {
        const start = opsSrc.indexOf('超时扫描：pending 超过');
        expect(start).toBeGreaterThan(-1);
        const block = opsSrc.slice(start, start + 900);
        expect(block).toContain("env_status = 'failed'");
        expect(block).toContain("stop_reason = COALESCE(stop_reason, 'timeout')");
        expect(block).toContain('finished_at = COALESCE(finished_at, ?)');
        // 参数顺序：超时分钟数、new Date()、超时分钟数
        expect(block).toContain('TC_TASK_TIMEOUT_MINUTES, new Date(), TC_TASK_TIMEOUT_MINUTES');
    });

    test('读时兜底也写 finished_at（测试侧独有逻辑）', () => {
        const start = tcSrc.indexOf('超时兜底（on-read');
        expect(start).toBeGreaterThan(-1);
        const block = tcSrc.slice(start, start + 1500);
        expect(block).toContain("env_status = 'failed'");
        expect(block).toContain("stop_reason = COALESCE(stop_reason, 'timeout')");
        expect(block).toContain('finished_at = COALESCE(finished_at,');
    });

    test('三处收口都用 COALESCE，不覆盖已有结束时间', () => {
        expect(wdSrc).toContain('finished_at = COALESCE(finished_at, ?)');
        expect(opsSrc).toContain('finished_at = COALESCE(finished_at, ?)');
        expect(tcSrc).toContain('finished_at = COALESCE(finished_at,');
    });
});
