/**
 * csc-codex 运行时会话过期清理
 *
 * 平台按 config/session_cleanup.yaml 定时遍历已就绪的执行机工作区，把超过
 * 保留天数、且不在运行中的会话通过设备接口删掉：
 *
 *   GET    /api/v1/conversations?directory=<workspace>   列出会话
 *   DELETE /api/v1/conversations/{cid}                   删除会话
 *
 * 过期判断用「最后一次活动时间」：last_active_at → time.updated → time.created。
 * 创建时间只在没有活动时间时兜底，避免把创建很早但昨天还在用的长会话删掉。
 * state=active 的会话不参与删除；被删父会话的子会话一并删除，避免留下孤儿。
 *
 * 不用平台删除接口那套 409 重试逻辑：清理是无人值守的，按实际结果计数，
 * 删不掉就记 warn，下一轮再试。
 */
const config = require('../../config');
const shenma = require('./shenma');
const permissionAutoApprove = require('./permission_auto_approve');

// 设备侧认为是"正在跑"的状态；这些会话无论多老都不删
const ACTIVE_STATES = new Set(['active', 'running', 'busy', 'working', 'in_progress', 'pending']);
// 设备返回这些字样，说明会话在本地已经不存在（例如执行机手工清理过），按已删除处理
const GONE_HINTS = /thread not found|no rollout|session not found|conversation not found/i;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

let timer = null;
let running = false;
let log = console;
let dbPool = null;
let lastRun = null;

function toMs(value) {
    if (value == null || value === '') return 0;
    if (typeof value === 'number') {
        if (!Number.isFinite(value) || value <= 0) return 0;
        return value < 1e12 ? value * 1000 : value;
    }
    const str = String(value);
    if (/^\d+$/.test(str)) return toMs(Number(str));
    const parsed = Date.parse(str);
    return Number.isFinite(parsed) ? parsed : 0;
}

/** 最后一次活动时间：last_active_at → time.updated → time.created */
function lastActivityOf(session) {
    if (!session || typeof session !== 'object') return 0;
    const time = session.time || {};
    const candidates = [
        session.last_active_at, session.lastActiveAt,
        time.updated, time.created,
        session.updated_at, session.created_at
    ];
    for (const value of candidates) {
        const ms = toMs(value);
        if (ms) return ms;
    }
    return 0;
}

function stateOf(session) {
    return String((session && (session.state || session.status)) || '').toLowerCase();
}

function cidOf(session) {
    return String((session && (session.id || session.session_id || session.cid)) || '');
}

function parentOf(session) {
    return String((session && (session.parentID || session.parent_id || session.parentId)) || '');
}

function toSessionArray(payload) {
    if (Array.isArray(payload)) return payload;
    if (!payload || typeof payload !== 'object') return [];
    if (Array.isArray(payload.data)) return payload.data;
    if (Array.isArray(payload.conversations)) return payload.conversations;
    const keys = Object.keys(payload).filter(k => /^\d+$/.test(k));
    if (keys.length === 0) return [];
    return keys.sort((a, b) => Number(a) - Number(b)).map(k => payload[k]).filter(Boolean);
}

/**
 * 选出过期的会话 id：超过 cutoff 且不在运行中；父会话过期时带上所有非活跃子会话。
 */
function pickExpiredSessions(sessions, cutoff) {
    const byId = new Map();
    const children = new Map();
    for (const s of sessions) {
        const cid = cidOf(s);
        if (!cid) continue;
        byId.set(cid, s);
        const parent = parentOf(s);
        if (parent) {
            if (!children.has(parent)) children.set(parent, []);
            children.get(parent).push(cid);
        }
    }

    const expired = new Set();
    for (const s of sessions) {
        const cid = cidOf(s);
        if (!cid || expired.has(cid)) continue;
        if (ACTIVE_STATES.has(stateOf(s))) continue;
        const ts = lastActivityOf(s);
        if (!ts || ts >= cutoff) continue;
        expired.add(cid);
        const queue = [...(children.get(cid) || [])];
        while (queue.length) {
            const child = queue.shift();
            if (expired.has(child)) continue;
            const childSession = byId.get(child);
            if (childSession && ACTIVE_STATES.has(stateOf(childSession))) continue;
            expired.add(child);
            queue.push(...(children.get(child) || []));
        }
    }

    // 子会话先删：有些设备不允许删还有子会话的父会话
    const depthOf = (cid, guard = new Set()) => {
        const s = byId.get(cid);
        const parent = s ? parentOf(s) : '';
        if (!parent || guard.has(parent)) return 1;
        guard.add(cid);
        return 1 + depthOf(parent, guard);
    };
    return [...expired]
        .map(cid => ({ cid, session: byId.get(cid), depth: depthOf(cid) }))
        .sort((a, b) => b.depth - a.depth)
        .map(item => item);
}

async function listRuntimes() {
    const [rows] = await dbPool.query(
        `SELECT employee_id, daemon_id, workspace_path, session_retention_days
           FROM ops_workspace_agent_runtime
          WHERE init_status = 'ok'
            AND daemon_id IS NOT NULL AND daemon_id <> ''
            AND workspace_path IS NOT NULL AND workspace_path <> ''
            AND workspace_id IS NOT NULL AND workspace_id <> ''`);
    return rows || [];
}

async function deviceRequest(runtime, pathAndQuery, method, timeoutMs) {
    const cfg = config.loadShenmaConfig();
    const token = await shenma.getValidToken(dbPool, runtime.employee_id);
    if (!token || !token.token) throw new Error('执行机 token 不可用');
    const prefix = cfg.device_proxy_prefix || '/device';
    const url = `${prefix}/${runtime.daemon_id}/proxy${pathAndQuery}`;
    return shenma.shenmaRequest(url, {
        method: method || 'GET',
        token: token.token,
        base_url: token.baseUrl,
        timeout_ms: timeoutMs
    });
}

async function listSessions(runtime, timeoutMs) {
    const query = '/api/v1/conversations?directory=' + encodeURIComponent(runtime.workspace_path);
    const res = await deviceRequest(runtime, query, 'GET', timeoutMs);
    if (res.status !== 200) {
        throw new Error(`列出会话失败：执行机返回 ${res.status}`);
    }
    return toSessionArray(res.json);
}

async function deleteSession(runtime, cid, timeoutMs) {
    const res = await deviceRequest(runtime,
        `/api/v1/conversations/${encodeURIComponent(cid)}`, 'DELETE', timeoutMs);
    if (res.status === 200 || res.status === 204) return { ok: true };
    if (res.status === 404) return { ok: true, gone: true };
    const detail = `${res.text || ''} ${JSON.stringify(res.json || '')}`.trim();
    if (GONE_HINTS.test(detail)) return { ok: true, gone: true };
    return { ok: false, status: res.status, detail: detail.slice(0, 300) };
}

async function purgeSessionRecords(daemonId, deletedIds, aliveIds) {
    if (deletedIds.length) {
        await dbPool.query('DELETE FROM ops_ai_session_permission WHERE session_id IN (?)',
            [deletedIds]);
        await dbPool.query('DELETE FROM ops_ai_session_owned WHERE session_id IN (?)',
            [deletedIds]);
    }
    try {
        permissionAutoApprove.forgetSessions(daemonId, aliveIds);
    } catch (_) { /* 审批缓存清理失败不影响删除结果 */ }
}

async function cleanupRuntime(runtime, cfg, summary, retentionDays) {
    const sessions = await listSessions(runtime, cfg.request_timeout_ms);
    summary.scanned += sessions.length;

    const now = Date.now();
    const cutoff = now - retentionDays * 24 * 60 * 60 * 1000;
    const expired = pickExpiredSessions(sessions, cutoff);
    summary.expired += expired.length;
    if (expired.length === 0) {
        const alive = sessions.map(cidOf).filter(Boolean);
        permissionAutoApprove.forgetSessions(runtime.daemon_id, alive);
        return;
    }

    const deletedIds = [];
    const baseDelay = Math.max(0, Number(cfg.delete_interval_ms) || 0);
    for (const item of expired) {
        const remaining = cfg.max_delete_per_run - summary.deleted;
        if (remaining <= 0) break;
        let deviceStatus = 0;
        try {
            const result = await deleteSession(runtime, item.cid, cfg.request_timeout_ms);
            deviceStatus = Number(result.status) || 0;
            if (result.ok) {
                summary.deleted += 1;
                deletedIds.push(item.cid);
            } else {
                summary.failed += 1;
                if (summary.errors.length < 10) {
                    summary.errors.push({
                        daemon_id: runtime.daemon_id,
                        cid: item.cid,
                        status: result.status,
                        detail: result.detail
                    });
                }
            }
        } catch (err) {
            summary.failed += 1;
            if (summary.errors.length < 10) {
                summary.errors.push({
                    daemon_id: runtime.daemon_id,
                    cid: item.cid,
                    detail: err.message
                });
            }
        }
        const wait = deviceStatus === 429 ? Math.max(baseDelay, 2000) : baseDelay;
        if (wait > 0) await sleep(wait);
    }

    const deleted = new Set(deletedIds);
    const alive = sessions.map(cidOf).filter(cid => cid && !deleted.has(cid));
    await purgeSessionRecords(runtime.daemon_id, deletedIds, alive);
}

/**
 * 执行一轮清理。定时任务和测试都走这里。
 * @param {{force?: boolean}} [options]
 */
async function runOnce(options = {}) {
    config.clearSessionCleanupConfigCache();
    const cfg = config.loadSessionCleanupConfig();
    if (!cfg.enabled && !options.force) {
        return { skipped: 'disabled' };
    }
    if (running) return { skipped: 'running' };
    if (!dbPool) return { skipped: 'no-db' };

    running = true;
    const startedAt = Date.now();
    const summary = {
        started_at: new Date(startedAt).toISOString(),
        retention_days: cfg.retention_days,
        runtimes: 0,
        scanned: 0,
        expired: 0,
        deleted: 0,
        failed: 0,
        errors: []
    };

    try {
        const runtimes = await listRuntimes();
        // 每个人每个工作区各有一行配置；同一执行机同一目录（多人共用）时
        // 取最大保留天数，任何一个人选了「不清理」(0) 就跳过整个目录，
        // 避免有人用更短的保留天数删掉别人共享工作区的会话。
        const groups = new Map();
        for (const runtime of runtimes) {
            const key = `${runtime.daemon_id}|${runtime.workspace_path}`;
            const raw = Number(runtime.session_retention_days);
            const days = Number.isFinite(raw) && raw >= 0 ? Math.floor(raw) : cfg.retention_days;
            const group = groups.get(key);
            if (!group) {
                groups.set(key, { runtime, days, disabled: days === 0 });
            } else if (days === 0) {
                group.disabled = true;
            } else if (!group.disabled) {
                group.days = Math.max(group.days, days);
            }
        }
        for (const group of groups.values()) {
            if (cfg.max_delete_per_run - summary.deleted <= 0) break;
            if (group.disabled) {
                summary.skipped_disabled = (summary.skipped_disabled || 0) + 1;
                continue;
            }
            summary.runtimes += 1;
            try {
                await cleanupRuntime(group.runtime, cfg, summary, group.days);
            } catch (err) {
                summary.failed += 1;
                if (summary.errors.length < 10) {
                    summary.errors.push({
                        daemon_id: group.runtime.daemon_id,
                        workspace_path: group.runtime.workspace_path,
                        detail: err.message
                    });
                }
            }
        }
    } finally {
        running = false;
        summary.elapsed_ms = Date.now() - startedAt;
        lastRun = summary;
        const level = summary.failed ? 'warn' : 'info';
        log[level](`[SESSION-CLEANUP] runtimes=${summary.runtimes} scanned=${summary.scanned}`
            + ` expired=${summary.expired} deleted=${summary.deleted}`
            + ` failed=${summary.failed} skipped_disabled=${summary.skipped_disabled || 0}`);
        for (const err of summary.errors) {
            log.warn(`[SESSION-CLEANUP] 删除失败 daemon=${err.daemon_id}`
                + `${err.cid ? ` cid=${err.cid}` : ''} ${err.status || ''} ${err.detail || ''}`);
        }
    }
    return summary;
}

function schedule(delayMs, intervalMs) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
        timer = null;
        try {
            await runOnce();
        } catch (err) {
            log.warn(`[SESSION-CLEANUP] 本轮执行异常：${err.message}`);
        }
        try {
            const next = config.loadSessionCleanupConfig();
            schedule(next.interval_ms, next.interval_ms);
        } catch (_) {
            schedule(intervalMs || 60 * 60 * 1000);
        }
    }, Math.max(0, delayMs));
    // 不阻止进程退出
    if (timer.unref) timer.unref();
}

function init(pool, loggerIn) {
    if (pool === null) {
        dbPool = null;
        stop();
        return;
    }
    if (pool && typeof pool.query === 'function') dbPool = pool;
    if (loggerIn) log = loggerIn;

    const cfg = config.loadSessionCleanupConfig();
    if (!cfg.enabled) {
        log.info('[SESSION-CLEANUP] 过期清理已关闭（config/session_cleanup.yaml）');
        return;
    }
    if (timer) return;
    log.info(`[SESSION-CLEANUP] 已启动：保留 ${cfg.retention_days} 天，`
        + `间隔 ${Math.round(cfg.interval_ms / 60000)} 分钟，`
        + `${cfg.startup_delay_ms ? `首次延迟 ${Math.round(cfg.startup_delay_ms / 60000)} 分钟` : '立即执行'}`);
    schedule(cfg.startup_delay_ms, cfg.interval_ms);
}

function stop() {
    if (timer) clearTimeout(timer);
    timer = null;
}

/**
 * 平台级配置只读快照：总开关、频率等由部署文件控制，平台没有管理员角色，
 * 页面只展示不修改。
 */
function getStatus() {
    config.clearSessionCleanupConfigCache();
    const cfg = config.loadSessionCleanupConfig();
    return {
        enabled: cfg.enabled,
        interval_ms: cfg.interval_ms,
        startup_delay_ms: cfg.startup_delay_ms,
        retention_days: cfg.retention_days,
        max_delete_per_run: cfg.max_delete_per_run,
        delete_interval_ms: cfg.delete_interval_ms,
        request_timeout_ms: cfg.request_timeout_ms,
        last_run: lastRun,
    };
}

module.exports = {
    init,
    stop,
    runOnce,
    getStatus,
    getLastRun: () => lastRun,
    // 供测试和排查使用
    _internals: { lastActivityOf, pickExpiredSessions, toSessionArray, cidOf, stateOf }
};
