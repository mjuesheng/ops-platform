'use strict';

/**
 * 巡检看门狗：查进度 + 假死时"戳一下"。
 *
 * CSC-Codex 通道下，平台把巡检 prompt 发到一个运行时会话（cid 记在
 * testclaw_results_new.codex_thread_id）之后就不再管它。AI 有时会停在
 * 「等一句回应」的状态静默不动——不是死了，是需要人戳一下。
 *
 * 这里定时对处于「查询中」的 CSC-Codex 巡检记录：
 *   1. 拉会话消息（GET /api/ai/sessions/:cid/messages）
 *   2. 解析 [[OPS_PROGRESS]] 标记，得到最新进度与静默时长
 *   3. 静默超过阈值且未到终态 → 向同一会话发一句中性「请继续」
 *   4. 一直戳到有结果为止；下发失败（token/网络/平台抖动）只记日志，下一轮
 *      继续，不因连续失败提前放弃——任务最终由 90 分钟超时扫描收口
 *
 * 阈值、次数全部来自 config，不硬编码。
 */

// logger 模块导出的是工厂（{ createLogger, ... }），不是日志实例。
// 直接 require 得到的对象没有 info/warn，调用即抛 "log.warn is not a function"，
// 定时任务每轮都会失败且什么都不做。必须用 createLogger 取实例。
const log = require('../utils/logger').createLogger('ops_watchdog');
const opsProgress = require('./ops_progress');
const sessionAccess = require('./ops_session_access');

const NUDGE_TEXT = '请继续完成当前巡检任务，不要重复已完成的步骤，并输出一条最新进度标记。';

// 和 ops_progress 的 MARKER_RE 保持一致：只是从摘要里剥掉进度标记
const PROGRESS_MARKER_RE = /\[\[OPS_PROGRESS\]\][\s\S]*?\[\[\/OPS_PROGRESS\]\]/g;

/** 默认参数（config 缺失时兜底），单位秒。 */
const DEFAULTS = {
    idleNudgeSeconds: 180,      // 静默多久触发一次戳
    scanIntervalMs: 300000,     // 看门狗扫描间隔（5 分钟）
    maxAgeHours: 6,             // 超过这么久的不再管（交给超时扫描）
};

/**
 * 从配置取参数。支持三种来源（优先级从高到低）：
 *   - cfg.getOpsWatchdog() 返回的整块对象（生产 config）
 *   - cfg.opsWatchdog 直接挂的对象
 *   - cfg.get('ops.watchdog.xxx') 点路径（便于测试）
 * 全部缺失时回落 DEFAULTS。
 */
function getParams(cfg) {
    let block = {};
    try {
        if (cfg && typeof cfg.getOpsWatchdog === 'function') block = cfg.getOpsWatchdog() || {};
        else if (cfg && cfg.opsWatchdog && typeof cfg.opsWatchdog === 'object') block = cfg.opsWatchdog;
    } catch (e) { block = {}; }
    const pick = (key, dft) => {
        let v = block[key];
        if (v === undefined && cfg && typeof cfg.get === 'function') {
            try { v = cfg.get(`ops.watchdog.${key}`); } catch (e) { v = undefined; }
        }
        const n = Number(v);
        return Number.isFinite(n) && n > 0 ? n : dft;
    };
    return {
        idleNudgeSeconds: pick('idleNudgeSeconds', DEFAULTS.idleNudgeSeconds),
        scanIntervalMs: pick('scanIntervalMs', DEFAULTS.scanIntervalMs),
        maxAgeHours: pick('maxAgeHours', DEFAULTS.maxAgeHours),
    };
}

/**
 * 纯判定：这条记录要不要戳。
 * 抽成纯函数便于单测，不碰 DB/HTTP。
 *
 * @param {object} row  { ops_progress_stage, ops_progress_done, ops_progress_total,
 *                        last_progress_at, ops_nudge_count, create_time, age_seconds }
 *                      age_seconds 由 SQL 侧 TIMESTAMPDIFF(create_time, NOW()) 算出，
 *                      优先用它判断存活时长——见 decide 内的时区说明。
 * @param {object} p    参数（idleNudgeSeconds/maxAgeHours）
 * @param {number} nowMs
 * @returns {{action:'nudge'|'wait'|'done'|'giveup', reason:string, idleSeconds:number}}
 */
function decide(row, p, nowMs) {
    const stage = row.ops_progress_stage || null;
    if (stage === 'done' || stage === 'failed') {
        return { action: 'done', reason: `终态 ${stage}`, idleSeconds: 0 };
    }
    // 次数不设上限：成功多少次、失败多少次都继续催，直到有结果。
    // 下发失败（409 之外的 token/网络/平台抖动）不参与判定，任务最终由
    // 90 分钟超时扫描收口——催办本身只负责"叫醒"，不负责"判死"。
    // 静默锚点用「平台最近一次观测到会话有新活动的时间」，不再用技能自报的 ts。
    // 没有该值时回落创建时间（刚建、还没观测过）。
    //
    // 存活时长必须走 DB 侧 age_seconds：create_time 默认由 SQL NOW()/CURRENT_TIMESTAMP
    // 写入，而 MySQL 服务端时区与应用连接时区不一定一致（本机 MySQL 是 UTC、连接按
    // +08:00 解析），把 create_time 直接转 JS Date 会偏 8 小时——刚建出来的记录会被
    // 判成「超过 maxAgeHours」而立刻 giveup，催办永远发不出去。
    const createdMs = row.create_time ? Date.parse(row.create_time) : NaN;
    const ageSeconds = row.age_seconds != null && Number.isFinite(Number(row.age_seconds))
        ? Math.max(0, Number(row.age_seconds))
        : (Number.isFinite(createdMs) ? Math.max(0, Math.round((nowMs - createdMs) / 1000)) : null);
    // 太老的记录不再干预，交给超时扫描
    if (ageSeconds != null && ageSeconds > p.maxAgeHours * 3600) {
        return { action: 'giveup', reason: `超过 ${p.maxAgeHours}h 未完成`, idleSeconds: 0 };
    }
    const base = row.ops_last_seen_at ? Date.parse(row.ops_last_seen_at) : NaN;
    const anchorMs = Number.isFinite(base)
        ? base
        : (ageSeconds != null ? nowMs - ageSeconds * 1000 : NaN);
    if (!Number.isFinite(anchorMs)) {
        return { action: 'wait', reason: '无可用时间锚点', idleSeconds: 0 };
    }
    const idleSeconds = Math.max(0, Math.round((nowMs - anchorMs) / 1000));
    if (idleSeconds >= p.idleNudgeSeconds) {
        return { action: 'nudge', reason: `静默 ${idleSeconds}s≥${p.idleNudgeSeconds}s`, idleSeconds };
    }
    return { action: 'wait', reason: `静默 ${idleSeconds}s 未到阈值`, idleSeconds };
}

/** 取最近一条助手消息的正文（去掉进度标记），用作失败原因摘要：太长时留头（根因）+ 尾（处置建议）。 */
function lastAssistantSummary(data, maxChars = 420) {
    try {
        const msgs = opsProgress.normalizeMessages(data);
        for (let i = msgs.length - 1; i >= 0; i--) {
            const role = (msgs[i].info && msgs[i].info.role) || msgs[i].role;
            // 有些数据源不带 role：不当作非助手消息，避免取不到摘要
            if (role && role !== 'assistant') continue;
            const text = opsProgress.messageTextOf(msgs[i])
                .replace(PROGRESS_MARKER_RE, ' ')
                .replace(/\s+/g, ' ')
                .trim();
            if (!text) continue;
            if (text.length <= maxChars) return text;
            const head = 150;
            return `${text.slice(0, head)}…${text.slice(-(maxChars - head))}`;
        }
    } catch (_) {
        // 摘要拿不到不影响收口，error_msg 至少还有兜底文案
    }
    return '';
}

/**
 * 技能用 stage=done/failed 宣告「这一轮结束了」，平台要据此把记录收口。
 * 不收口的话记录会一直是 pending，直到 90 分钟超时扫描才被写成
 * 「AI 未提交报告」——真实失败原因（如环境认证失败）就丢了，组运行也要白等 90 分钟。
 * 只更新仍是 pending 的记录，避免覆盖报告已入库后的状态。
 */
async function closeOnTerminalProgress(row, progress, data, deps) {
    const { db } = deps;
    const stage = progress && progress.stage;
    const note = lastAssistantSummary(data);
    const reason = stage === 'failed'
        ? `AI 判定本轮任务失败${note ? `：${note}` : ''}`
        : `AI 已结束本轮任务，但巡检报告未入库${note ? `：${note}` : ''}`;
    const [r] = await db.query(
        `UPDATE testclaw_results_new
            SET env_status = 'failed',
                stop_reason = COALESCE(stop_reason, ?),
                error_msg = COALESCE(error_msg, ?),
                finished_at = COALESCE(finished_at, ?)
          WHERE result_id = ? AND env_status = 'pending'`,
        [stage === 'failed' ? 'ai_failed' : 'ai_done_no_report', reason.slice(0, 1000),
            new Date(), row.result_id]
    );
    if (!r || !r.affectedRows) return null;
    log.warn(`[巡检看门狗] 记录 ${row.result_id} 按技能终态(${stage})收口：${reason.slice(0, 160)}`);
    return { action: 'closed', stage, reason };
}

/**
 * 对一条记录执行：拉消息 → 写进度 → 判定 →（必要时）戳。
 *
 * 依赖注入：db（mysql2 pool）、httpGet/httpPost（内部 API 调用）、cfg、nowMs。
 * 便于单测；生产由 tick() 注入真实实现。
 */
async function processOne(row, deps) {
    const { db, internalApi, p, nowMs } = deps;
    const cid = row.codex_thread_id;
    if (!cid) return { action: 'skip', reason: '无会话 cid' };

    // 1. 拉会话消息
    let data = null;
    let progress = null;
    try {
        data = await internalApi('GET', `/api/ai/sessions/${encodeURIComponent(cid)}/messages`);
    } catch (e) {
        log.warn(`[巡检看门狗] 拉会话 ${cid} 消息失败: ${e.message}`);
        // 拉不到也继续按既有锚点判，不因一次网络抖动漏判
    }

    // 2. 平台侧「动没动」判断：比对消息指纹，指纹变了＝有新活动。
    //    这一步完全不依赖技能是否写进度标记——技能不报，活动照样能观测到。
    if (data) {
        const sig = opsProgress.fingerprint(data);
        const prevSig = row.ops_last_msg_sig || null;
        const active = sig !== prevSig;
        if (active) {
            // 有新内容 → 记一次「最近活动」并推进指纹；last_progress_at 也顺带刷新给页面看
            await db.query(
                `UPDATE testclaw_results_new
                    SET ops_last_msg_sig = ?, ops_last_seen_at = ?, last_progress_at = ?
                  WHERE result_id = ?`,
                [sig, new Date(nowMs), new Date(nowMs), row.result_id]
            ).catch(e => log.warn(`[巡检看门狗] 写活动失败 ${row.result_id}: ${e.message}`));
            row.ops_last_msg_sig = sig;
            row.ops_last_seen_at = new Date(nowMs);
            row.last_progress_at = new Date(nowMs);
        }

        // 2.1 进度展示：技能报了就解析并落库；没报就保持原样（不报错、不参与判定）
        progress = opsProgress.latestProgress(data, { nowMs });
        if (progress && progress.stage) {
            await db.query(
                `UPDATE testclaw_results_new
                    SET ops_progress_stage=?, ops_progress_done=?, ops_progress_total=?
                  WHERE result_id=?`,
                [progress.stage, progress.done, progress.total, row.result_id]
            ).catch(e => log.warn(`[巡检看门狗] 写进度失败 ${row.result_id}: ${e.message}`));
            row.ops_progress_stage = progress.stage;
            row.ops_progress_done = progress.done;
            row.ops_progress_total = progress.total;
        }
    }

    // 2.2 技能已宣告 done/failed → 立刻把记录收口，别让真实失败原因被 90 分钟超时覆盖
    if (data && progress && (progress.stage === 'failed' || progress.stage === 'done')) {
        try {
            const closed = await closeOnTerminalProgress(row, progress, data, { db });
            if (closed) return closed;
            // 记录已不是 pending（报告刚好入库/别人已收口）→ 别再去戳
            return { action: 'done', stage: progress.stage, reason: 'already_closed' };
        } catch (e) {
            log.warn(`[巡检看门狗] 终态收口失败 ${row.result_id}: ${e.message}`);
            return { action: 'done', stage: progress.stage, reason: 'terminal_marker' };
        }
    }

    // 3. 判定
    const d = decide(row, p, nowMs);
    if (d.action === 'giveup') {
        // 放弃是静默的，之前线上就是「一直不催也没人知道」——留一行日志便于排查
        log.warn(`[巡检看门狗] 放弃记录 ${row.result_id}：${d.reason}`);
    }
    if (d.action !== 'nudge') return d;

    // 4. 戳：向同一会话发一句「继续」
    try {
        await internalApi('POST', `/api/ai/sessions/${encodeURIComponent(cid)}/prompt`, {
            parts: [{ type: 'text', text: NUDGE_TEXT }],
        });
        // 只累加次数，不刷 last_seen_at／last_progress_at——
        // 戳本身不算"AI 有新活动"，静默仍由下一轮指纹比对决定。
        await db.query(
            `UPDATE testclaw_results_new
                SET ops_nudge_count = ops_nudge_count + 1
              WHERE result_id = ?`,
            [row.result_id]
        ).catch(e => log.warn(`[巡检看门狗] 记戳次数失败 ${row.result_id}: ${e.message}`));
        log.info(`[巡检看门狗] 已向会话 ${cid}（记录 ${row.result_id}）发「继续」：${d.reason}`);
        return { action: 'nudge', reason: d.reason, idleSeconds: d.idleSeconds, cid };
    } catch (e) {
        // 409 = 会话正有 turn 在跑（THREAD_BUSY）。这不是下发失败，
        // 而是 AI 正在干活：刷活动心跳，等这一轮结束再戳。
        if (e && (e.busy || e.status === 409)) {
            await db.query(
                `UPDATE testclaw_results_new
                    SET ops_last_seen_at = NOW()
                  WHERE result_id = ?`,
                [row.result_id]
            ).catch(err => log.warn(`[巡检看门狗] 记 busy 心跳失败 ${row.result_id}: ${err.message}`));
            log.info(`[巡检看门狗] 会话 ${cid} 正在执行，跳过本轮催办：${e.message}`);
            return { action: 'wait', reason: '会话正在执行', idleSeconds: d.idleSeconds };
        }
        // 其他下发失败（token 过期、网络抖动、平台暂不可用）→ 只记日志，
        // 下一轮扫描接着催；不累计、不放弃，任务由超时扫描收口。
        log.warn(`[巡检看门狗] 戳会话 ${cid} 失败（下一轮重试）: ${e.message}`);
        return { action: 'wait', reason: `戳失败: ${e.message}`, idleSeconds: d.idleSeconds };
    }
}

/** 扫一批「查询中」的 CSC-Codex 记录，逐条处理。 */
async function tick(deps) {
    const { db, p, nowMs } = deps;
    // CSC-Codex 通道的记录：有会话 cid、仍是查询中、还没落终态
    const [rows] = await db.query(
        `SELECT result_id, cluster_ip, codex_thread_id, codex_daemon_id, codex_employee_id,
                ops_progress_stage, ops_progress_done,
                ops_progress_total, last_progress_at, ops_nudge_count, create_time,
                TIMESTAMPDIFF(SECOND, create_time, NOW()) AS age_seconds,
                ops_last_msg_sig, ops_last_seen_at
           FROM testclaw_results_new
          WHERE env_status = 'pending'
            AND codex_thread_id IS NOT NULL AND codex_thread_id <> ''
            AND (ops_progress_stage IS NULL OR ops_progress_stage NOT IN ('done','failed'))
          ORDER BY create_time ASC
          LIMIT 20`
    );
    const results = [];
    for (const row of rows) {
        try {
            // 每条记录一个访问器：会话去处直接取自记录（下发时写入的 daemon / 工号），
            // 不走 HTTP 用户接口——后台任务没有登录态，也不需要知道"当前用户"。
            const api = deps.makeSessionApi
                ? deps.makeSessionApi(row)
                : sessionAccess.makeSessionApi({ pool: db, row });
            results.push(await processOne(row, { ...deps, internalApi: api }));
        } catch (e) {
            log.warn(`[巡检看门狗] 处理记录 ${row.result_id} 异常: ${e.message}`);
        }
    }
    return results;
}

/** 进程内调自己的 HTTP 接口（与 ops.js callInternalApi 同形）。
 *
 * 只用于**不需要用户身份**的接口（如 /api/testclaw/tasks）。会话读写必须走
 * ops_session_access：那些路由要取「当前登录用户」，后台进程没有 cookie，
 * 发过去必然 401。 */
function makeInternalApi(config) {
    const http = require('http');
    return function internalApi(method, path, body = null) {
        const port = config.getApiPort();
        return new Promise((resolve, reject) => {
            const req = http.request({
                hostname: '127.0.0.1', port, path, method,
                headers: { 'Content-Type': 'application/json' },
            }, (res) => {
                let data = '';
                res.on('data', c => data += c);
                res.on('end', () => {
                    let json = null;
                    try { json = JSON.parse(data); } catch (e) { json = { raw: data }; }
                    if (res.statusCode >= 400) {
                        const err = new Error(`HTTP ${res.statusCode}: ${(json && (json.error || json.detail)) || data.slice(0, 120)}`);
                        err.status = res.statusCode;
                        err.body = json;
                        return reject(err);
                    }
                    resolve(json);
                });
            });
            req.on('error', reject);
            if (body) req.write(JSON.stringify(body));
            req.end();
        });
    };
}

/**
 * 生产入口：把真实依赖包起来。
 * @param {object} opts { db, cfg, config }
 */
function createWatchdog(opts) {
    const { db, cfg } = opts;
    return {
        params: () => getParams(cfg),
        async runOnce() {
            const p = getParams(cfg);
            return tick({ db, p, nowMs: Date.now() });
        },
    };
}

module.exports = {
    decide,
    processOne,
    tick,
    createWatchdog,
    makeInternalApi,
    getParams,
    NUDGE_TEXT,
    DEFAULTS,
};
