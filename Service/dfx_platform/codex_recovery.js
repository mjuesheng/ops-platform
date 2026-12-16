'use strict';

/**
 * codex app-server 连接恢复。
 *
 * cs-bridge 用 bufio.Scanner 按行读取 app-server 的 stdout，单行默认上限
 * 64KB。任何一条事件（命令输出、脚本直出）超过上限，读取循环就退出，
 * 此后**所有**会话请求都返回 503 "codex: connection closed"——不是单个
 * 会话坏了，是整个 app-server 连接断了。
 *
 * 这是 cs-bridge 的 bug，真正的修复要等 CSC 团队；平台侧能做的是：
 * 识别这个特定错误 → 重启 agent（只重启 codex 子进程）→ 等连接恢复 →
 * 把原请求重试一次。只处理这一种错误，其它 5xx / 超时原样返回，
 * 避免把真实故障掩盖成"重试一下就好了"。
 */

const logger = require('../utils/logger');
const log = logger.createLogger('codex_recovery');
const { loadShenmaConfig } = require('../../config');
const agentBaseline = require('./agent_baseline');
const workspaceAgent = require('./workspace_agent');

let pool = null;

// daemonId -> 上次尝试恢复的时间戳；冷却期内不再重启，防止请求风暴把
// agent 反复拉起。
const lastAttemptAt = new Map();
// daemonId -> 正在进行的恢复 Promise；并发请求共享同一次重启。
const inflight = new Map();

const LOST_RE = /codex:\s*connection closed|connection closed before write completed|bufio\.Scanner:\s*token too long/i;
// 读循环已死之后，会话请求的报错会退化成这两句（不再直接说 connection closed）。
// 它们也可能来自"会话真的不存在"，所以只用来触发探活确认，不能单独当断开判据。
const BACKEND_DOWN_RE = /agent backend did not handle|agent backend .*: HTTP (?:404|502|503):|codex:\s*thread not found/i;

function init(dbPool) {
    pool = dbPool;
}

function bodyOf(res) {
    return `${(res && res.text) || ''}${res && res.json ? JSON.stringify(res.json) : ''}`;
}

function isConnectionLost(res) {
    if (!res || (res.status !== 502 && res.status !== 503)) return false;
    return LOST_RE.test(bodyOf(res));
}

/** 桥读循环已死时可能出现（也可能只是会话/接口不存在），需配合探活 */
function isBackendDown(res) {
    if (!res || res.status !== 503) return false;
    return BACKEND_DOWN_RE.test(bodyOf(res));
}

/**
 * 用"查一个不存在的 thread"探活：连接正常时会返回
 * 503 UNAVAILABLE "thread not loaded: ..."，连接断了则返回
 * "codex: connection closed"。
 *
 * 不能用 `/api/v1/agents`：进程还活着时它一直报 session_active，
 * 连接已断也看不出来。
 */
function isProbeAlive(res) {
    if (!res) return false;
    if (isConnectionLost(res)) return false;
    if (res.status >= 200 && res.status < 500) return true;
    return /thread not loaded/i.test(bodyOf(res));
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function resolveCredentials(daemonId) {
    if (!pool) return null;
    const [rows] = await pool.query(
        'SELECT employee_id FROM ops_workspace_agent_runtime WHERE daemon_id = ? LIMIT 1',
        [daemonId]
    );
    const employeeId = rows[0] && rows[0].employee_id;
    if (!employeeId) return null;
    const cred = await workspaceAgent.getSshCredential(employeeId);
    if (!cred || !cred.cloud_ip || !cred.password) return null;
    return cred;
}

async function restartAndWait(daemonId, probe) {
    const cfg = loadShenmaConfig();
    const cred = await resolveCredentials(daemonId);
    if (!cred) {
        log.warn(`codex 连接断开（daemon=${daemonId}），但取不到执行机 SSH 凭据，跳过自动恢复`);
        return false;
    }

    log.warn(`codex 连接断开（daemon=${daemonId}），自动重启 agent 恢复`);
    const r = await agentBaseline.restartAgent(cred.cloud_ip, cred.password);
    if (!r || !r.ok) {
        log.error(`自动重启 agent 失败（daemon=${daemonId}）：${(r && r.error) || '未知错误'}`);
        return false;
    }

    const deadline = Date.now() + cfg.codex_recovery_wait_ms;
    while (Date.now() < deadline) {
        await sleep(cfg.codex_recovery_poll_interval_ms);
        let probeRes = null;
        try {
            probeRes = await probe();
        } catch (err) {
            log.warn(`恢复探活失败（daemon=${daemonId}）：${err.message}`);
            continue;
        }
        if (isProbeAlive(probeRes)) {
            log.info(`codex 连接已恢复（daemon=${daemonId}）`);
            return true;
        }
    }

    log.error(`重启后 codex 连接仍未恢复（daemon=${daemonId}）`);
    return false;
}

async function recover(daemonId, probe) {
    const cfg = loadShenmaConfig();
    if (!cfg.codex_recovery_enabled) return false;

    const now = Date.now();
    const last = lastAttemptAt.get(daemonId) || 0;
    if (now - last < cfg.codex_recovery_cooldown_ms) return false;
    if (inflight.has(daemonId)) return inflight.get(daemonId);

    lastAttemptAt.set(daemonId, now);
    const p = restartAndWait(daemonId, probe)
        .catch(err => {
            log.error(`自动恢复异常（daemon=${daemonId}）：${err.message}`);
            return false;
        })
        .finally(() => inflight.delete(daemonId));
    inflight.set(daemonId, p);
    return p;
}

/**
 * 执行一次设备代理请求；命中"codex 连接已断"时自动恢复并重试一次。
 *
 * @param {string} daemonId
 * @param {Function} call      真正的请求
 * @param {Function} probe     恢复后的探活请求（返回 { status, ... }）
 */
async function withCodexRecovery(daemonId, call, probe) {
    const first = await call();
    if (isConnectionLost(first)) {
        const recovered = await recover(daemonId, probe);
        if (!recovered) return first;
        const retried = await call();
        // 让调用方能告诉页面"这次请求经历过自动恢复"，否则用户只会看到
        // 消息晚到几秒，不知道执行机端的 codex 被重启过、上一轮可能中断。
        if (retried && typeof retried === 'object') retried.codexRecovered = true;
        return retried;
    }

    // 读循环死掉后，会话接口多报 "agent backend did not handle ..." /
    // "agent backend ...: HTTP 404"，光看文案和"会话真的不存在"分不开，
    // 探一次活再决定，避免把普通 404 当成故障去重启。
    if (isBackendDown(first) && (await probeState(daemonId, probe)) === 'lost') {
        // 故意不重试原请求：把桥读挂的往往就是这条请求本身（老会话历史过大，
        // 一读就再次撑爆 scanner）。重试会立刻把刚恢复的桥再读挂，反而让
        // 其它会话一起不可用；把错误如实返回，由页面提示用户。
        //
        // 打标记给调用方：这种 5xx 的文案里常带 "conversation not found"，
        // 不能当成"会话本来就不存在"（删除接口曾因此误报成功）。
        if (first && typeof first === 'object') first.codexBridgeDown = true;
        await recover(daemonId, probe);
    }
    return first;
}

/**
 * 主动探活：`thread/list` 在连接断掉时会降级成 200（只返回 live threads），
 * 调用方看不到错误，所以页面需要单独探一次真实 app-server。
 *
 * @returns {Promise<'alive'|'lost'|'unknown'>}
 */
async function probeState(daemonId, probe) {
    let res = null;
    try {
        res = await probe();
    } catch (err) {
        log.warn(`codex 探活请求失败（daemon=${daemonId}）：${err.message}`);
        return 'unknown';
    }
    if (isConnectionLost(res)) return 'lost';
    return isProbeAlive(res) ? 'alive' : 'unknown';
}

/**
 * 探活并在命中连接断开时**后台**触发恢复，不等恢复完成——供页面展示进度：
 * `{ alive, recovering }`。恢复本身是分钟级（重启 + 等 app-server 起来），
 * 阻塞页面请求只会让用户以为页面卡死。
 */
async function probeAndRecover(daemonId, probe) {
    const state = await probeState(daemonId, probe);
    if (state !== 'lost') return { alive: state === 'alive', recovering: false };

    const cfg = loadShenmaConfig();
    if (!cfg.codex_recovery_enabled) return { alive: false, recovering: false };

    log.warn(`codex 探活发现连接断开（daemon=${daemonId}），触发恢复`);
    recover(daemonId, probe).catch(() => {});
    return { alive: false, recovering: true };
}

module.exports = {
    init,
    isConnectionLost,
    isProbeAlive,
    probeState,
    probeAndRecover,
    recover,
    withCodexRecovery,
};
