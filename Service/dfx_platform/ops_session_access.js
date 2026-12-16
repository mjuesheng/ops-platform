'use strict';

/**
 * 后台任务访问 CSC-Codex 会话的直连通道。
 *
 * 定时巡检（下发）和巡检看门狗（读消息 / 戳一下）都在**没有请求上下文**的场景里
 * 工作：没有 cookie，也就没有「当前登录用户」。走 HTTP 的 /api/ai/sessions/:cid/*
 * 必然在 requireRuntime 的第一步就 401，根本走不到设备。
 *
 * 正确做法不是再想办法"猜出当前用户"，而是让巡检记录自己带着会话的去处：
 * 下发时平台手里就有运行时行，把 daemon_id / employee_id 一起写进记录
 * （codex_daemon_id / codex_employee_id）。之后读会话只认记录，不需要维护人、
 * 不需要 hardware_db、不需要重新选机器。
 *
 * 早期记录没有这两列（迁移 20261105_120000 之前下发的），退回按 cluster_ip
 * 反查维护人再选运行时；新记录永远走上面那条直路。
 */

const log = require('../utils/logger').createLogger('ops_session_access');

/** 从 "姓名+工号" 里取工号（末尾连续数字）。 */
function employeeIdOf(maintainer) {
    const s = String(maintainer || '').trim();
    return s.match(/(\d+)$/)?.[1] || '';
}

/**
 * 该维护人可用的执行机运行时。
 * 同一人可能有多台机器 / 多个工作区：优先预置工作区，其次最近更新的。
 * init_status !== 'ok' 的不选 —— daemon 和目录都不可信。
 */
async function pickRuntime(pool, maintainer) {
    const empId = employeeIdOf(maintainer);
    if (!empId) return null;
    const [rows] = await pool.query(
        `SELECT r.id AS runtime_id, r.employee_id, r.workspace_agent_id, r.daemon_id,
                r.workspace_path, r.init_status, t.is_builtin
           FROM ops_workspace_agent_runtime r
           LEFT JOIN ops_workspace_agent t ON t.id = r.workspace_agent_id
          WHERE r.employee_id = ? AND r.init_status = 'ok'
            AND r.daemon_id IS NOT NULL AND r.daemon_id <> ''
          ORDER BY COALESCE(t.is_builtin, 0) DESC, r.updated_at DESC
          LIMIT 1`,
        [empId]
    );
    return rows.length ? rows[0] : null;
}

/** 按 daemon + 工号取回运行时行（记录里已有去处时用它，不再选机器）。 */
async function runtimeByDaemon(pool, daemonId, employeeId) {
    if (!daemonId) return null;
    const [rows] = await pool.query(
        `SELECT id AS runtime_id, employee_id, workspace_agent_id, daemon_id,
                workspace_path, init_status
           FROM ops_workspace_agent_runtime
          WHERE daemon_id = ?${employeeId ? ' AND employee_id = ?' : ''}
          LIMIT 1`,
        employeeId ? [daemonId, employeeId] : [daemonId]
    );
    return rows.length ? rows[0] : null;
}

/**
 * 解析某台环境的维护人（"姓名+工号"）。查不到返回 ''。
 * 只在旧记录（没有 codex_daemon_id）的回退路径上用。
 */
async function maintainerOf(pool, clusterIp, deps = {}) {
    const hardwareDb = deps.hardwareDb || require('../export_service/hardware_db');
    try {
        const map = await hardwareDb.getBatchClusterMaintainer([clusterIp]);
        return (map && map.get(clusterIp)) || '';
    } catch (e) {
        log.warn(`[会话直连] 查询 ${clusterIp} 维护人失败: ${e.message}`);
        return '';
    }
}

/**
 * 解析一条巡检记录的会话去处，返回 { runtime, opts }。
 *
 * 优先用记录里存的 daemon（下发时写入的事实）；
 * 老记录没有时才按 cluster_ip 反查维护人。
 */
async function resolveForRecord(pool, row, deps = {}) {
    let runtime = null;

    if (row.codex_daemon_id) {
        runtime = await runtimeByDaemon(pool, row.codex_daemon_id, row.codex_employee_id);
        if (!runtime) {
            return { error: `会话所在执行机 ${row.codex_daemon_id} 的运行时已不存在` };
        }
    } else {
        // 旧记录回退：按环境找维护人，再选一台就绪机器
        const maintainer = await maintainerOf(pool, row.cluster_ip, deps);
        if (!maintainer) return { error: `环境 ${row.cluster_ip} 未找到维护人（旧记录无 daemon 信息）` };
        runtime = await pickRuntime(pool, maintainer);
        if (!runtime) return { error: `维护人 ${maintainer} 没有已就绪的执行机运行时` };
    }

    const shenma = deps.shenma || require('./shenma');
    let tokenInfo = null;
    try {
        tokenInfo = await shenma.getValidToken(pool, runtime.employee_id);
    } catch (e) {
        return { error: `取 ${runtime.employee_id} 的 token 失败: ${e.message}` };
    }
    if (!tokenInfo || !tokenInfo.token) {
        return { error: `执行机运行时 ${runtime.employee_id} 无可用 token` };
    }

    return { runtime, opts: { token: tokenInfo.token, base_url: tokenInfo.baseUrl } };
}

/**
 * 按环境 IP 解析（下发时用；那时还没有记录）。
 * 这是唯一需要维护人的场景——要决定把这条巡检交给谁。
 */
async function resolveForEnv(pool, clusterIp, deps = {}) {
    const maintainer = await maintainerOf(pool, clusterIp, deps);
    if (!maintainer) return { error: `环境 ${clusterIp} 未找到维护人` };

    const runtime = await pickRuntime(pool, maintainer);
    if (!runtime) return { error: `维护人 ${maintainer} 没有已就绪的执行机运行时` };

    const shenma = deps.shenma || require('./shenma');
    let tokenInfo = null;
    try {
        tokenInfo = await shenma.getValidToken(pool, runtime.employee_id);
    } catch (e) {
        return { error: `取 ${runtime.employee_id} 的 token 失败: ${e.message}` };
    }
    if (!tokenInfo || !tokenInfo.token) {
        return { error: `执行机运行时 ${runtime.employee_id} 无可用 token` };
    }

    return { maintainer, runtime, opts: { token: tokenInfo.token, base_url: tokenInfo.baseUrl } };
}

/**
 * 生成一个「读消息 / 发消息」的访问器，形如 internalApi(method, path, body)，
 * 与看门狗原本的 HTTP 版同签名，便于替换与单测。
 *
 * @param {object} ctx { pool, row, hardwareDb?, shenma?, aiSession? }
 * @returns {(method:string, path:string, body?:object) => Promise<object>}
 */
function makeSessionApi(ctx) {
    const aiSession = ctx.aiSession || require('./ai_session');
    let resolved = null;

    const cidOf = (path) => {
        const m = String(path).match(/\/api\/ai\/sessions\/([^/?]+)/);
        return m ? decodeURIComponent(m[1]) : '';
    };

    return async function sessionApi(method, path, body = null) {
        if (!resolved) {
            resolved = await resolveForRecord(ctx.pool, ctx.row, ctx);
        }
        if (resolved.error) {
            const err = new Error(resolved.error);
            err.status = 412;
            throw err;
        }

        const cid = cidOf(path);
        if (!cid) throw new Error(`无法从路径解析会话 cid: ${path}`);
        const { runtime, opts } = resolved;

        if (method === 'GET' && /\/messages$/.test(path)) {
            const r = await aiSession.proxyToDevice(
                runtime.daemon_id,
                `/api/v1/conversations/${encodeURIComponent(cid)}/messages`,
                opts
            );
            if (r.status !== 200) {
                const detail = r.json?.error?.message || r.text || '';
                const err = new Error(`HTTP ${r.status}: ${detail || '获取消息失败'}`);
                err.status = r.status;
                err.detail = detail;
                throw err;
            }
            return r.json;
        }

        if (method === 'POST' && /\/prompt$/.test(path)) {
            const r = await aiSession.proxyToDevice(
                runtime.daemon_id,
                `/api/v1/conversations/${encodeURIComponent(cid)}/prompt/async`,
                { method: 'POST', ...opts, body: { parts: body?.parts || [], agent: 'Default' } }
            );
            if (r.status !== 200 && r.status !== 202) {
                const detail = r.json?.error?.message || r.text || '';
                const err = new Error(`HTTP ${r.status}: ${detail || '发送消息失败'}`);
                err.status = r.status;
                err.detail = detail;
                // 409 = 会话正有 turn 在跑（THREAD_BUSY），不是真正的下发失败
                err.busy = r.status === 409
                    || /busy|still running|正在运行|进行中/i.test(String(detail));
                throw err;
            }
            return r.json || { ok: true };
        }

        throw new Error(`不支持的方法/路径: ${method} ${path}`);
    };
}

module.exports = {
    employeeIdOf,
    pickRuntime,
    runtimeByDaemon,
    maintainerOf,
    resolveForEnv,
    resolveForRecord,
    makeSessionApi,
};
