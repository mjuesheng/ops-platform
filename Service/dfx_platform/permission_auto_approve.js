/**
 * codex 权限自动接收
 *
 * shenma 平台启动 codex 时会覆盖 ~/.codex/config.toml 的审批设置，无人值守的
 * 运维任务会在工具调用处停下来等审批。这里按 shenma 会话页「自动接收权限」的
 * 同一套接口做平台侧轮询：
 *
 *   GET  /api/v1/permissions
 *   POST /api/v1/permissions/{id}/reply   {"decision":"acceptForSession"}
 *
 * 只轮询最近被平台访问过的执行机（proxyToDevice 会登记），设备闲置超过
 * device_ttl_ms 后停止；每条回复都写操作日志，便于审计。
 */
const config = require('../../config');
const shenma = require('./shenma');

// daemonId -> { token, base_url, lastSeen, warnAt }
const devices = new Map();
// daemonId -> Set<sessionId>：只给平台自己发过 prompt 的会话自动审批，
// 不碰同一台机器上别人在 shenma 页面开的会话
const sessions = new Map();
// daemonId -> Set<permissionId> 已回复过的 id，权限消失后清理
const replied = new Map();
// daemonId -> { at, parentOf: Map<sessionId, parentId|null> }
// 子代理会创建独立会话，审批里的 sessionID 是子会话；用它回溯父会话白名单
const convCache = new Map();
// 已经从库里恢复过白名单的执行机（服务重启后内存为空，需要从持久化恢复）
const ownedLoaded = new Set();
// daemonId -> Promise：恢复白名单的查询还没回来时，先等它，避免第一轮轮询漏批
const ownedLoading = new Map();

let timer = null;
let ticking = false;
let log = console;
let dbPool = null;

function cfg() {
    return config.loadPermissionAutoApproveConfig();
}

function touchDevice(daemonId, opts = {}) {
    if (!daemonId) return;
    const prev = devices.get(daemonId) || {};
    const token = opts.token || prev.token;
    if (!token) return;
    devices.set(daemonId, {
        token,
        base_url: opts.base_url || prev.base_url || '',
        lastSeen: Date.now(),
        warnAt: prev.warnAt || 0,
    });
    // 服务重启后内存白名单为空；第一次碰到该执行机时从库里恢复
    if (dbPool && !ownedLoaded.has(daemonId)) {
        ownedLoaded.add(daemonId);
        const loading = loadOwnedSessions(daemonId).catch((e) => {
            ownedLoaded.delete(daemonId);
            log.warn(`[PERM] 恢复会话白名单失败 daemon=${daemonId}: ${e.message}`);
        });
        ownedLoading.set(daemonId, loading);
        loading.then(() => {
            if (ownedLoading.get(daemonId) === loading) ownedLoading.delete(daemonId);
        });
    }
}

async function loadOwnedSessions(daemonId) {
    if (!dbPool) return;
    const c = cfg();
    const [rows] = await dbPool.query(
        'SELECT `session_id` FROM `ops_ai_session_owned`'
        + ' WHERE `daemon_id` = ? AND `last_seen_at` > (NOW() - INTERVAL ? DAY)',
        [daemonId, c.owned_retention_days]
    );
    const set = sessions.get(daemonId) || new Set();
    for (const r of rows || []) {
        const cid = String(r.session_id || '');
        if (cid) set.add(cid);
    }
    if (set.size) sessions.set(daemonId, set);
    log.info(`[PERM] 恢复会话白名单 daemon=${daemonId} count=${set.size}`);
}

function rememberOwned(daemonId, cid) {
    if (!dbPool) return;
    dbPool.query(
        'INSERT INTO `ops_ai_session_owned` (`session_id`, `daemon_id`) VALUES (?, ?)'
        + ' ON DUPLICATE KEY UPDATE `daemon_id` = VALUES(`daemon_id`),'
        + ' `last_seen_at` = CURRENT_TIMESTAMP',
        [cid, daemonId]
    ).catch((e) => {
        log.warn(`[PERM] 记录会话归属失败 session=${cid}: ${e.message}`);
    });
}

function permissionId(item) {
    if (!item || typeof item !== 'object') return null;
    const id = item.id != null ? item.id
        : (item.permission_id != null ? item.permission_id
            : (item.request_id != null ? item.request_id : null));
    return id == null ? null : String(id);
}

// 权限条目里的会话标识：codex 用 sessionID，其它后端可能叫 session_id/conversation_id
function sessionId(item) {
    if (!item || typeof item !== 'object') return null;
    const id = item.sessionID != null ? item.sessionID
        : (item.session_id != null ? item.session_id
            : (item.conversation_id != null ? item.conversation_id
                : (item.conversationID != null ? item.conversationID : null)));
    return id == null || id === '' ? null : String(id);
}

/**
 * 平台每次发 prompt 前调用，把该会话登记为"我们自己发起的"。
 * 只登记 POST .../conversations/{cid}/prompt*，单纯浏览会话不登记。
 */
function noteRequest(daemonId, subPath, method) {
    if (!daemonId || (method || 'GET').toUpperCase() !== 'POST') return;
    const m = /\/api\/v1\/conversations\/([^/?#]+)\/prompt/.exec(subPath || '');
    if (!m) return;
    let cid;
    try { cid = decodeURIComponent(m[1]); } catch (e) { cid = m[1]; }
    if (!cid) return;
    const set = sessions.get(daemonId) || new Set();
    set.add(cid);
    sessions.set(daemonId, set);
    rememberOwned(daemonId, cid);
}

function extractList(json) {
    if (Array.isArray(json)) return json;
    if (!json || typeof json !== 'object') return [];
    for (const key of ['data', 'permissions', 'items', 'list']) {
        if (Array.isArray(json[key])) return json[key];
    }
    return [];
}

function describe(item) {
    const tool = item.permission || item.tool_name || '';
    const cmd = (item.metadata && item.metadata.title)
        || (Array.isArray(item.patterns) && item.patterns.join('; '))
        || item.command || item.cmd || '';
    const parts = [];
    if (tool) parts.push(String(tool));
    if (cmd) parts.push(String(cmd).slice(0, 120));
    return parts.length ? ` ${parts.join(' ')}` : '';
}

/**
 * 审批记录落库，供会话页面查看（sessionID 就是会话 id）。
 * 失败只告警，不影响放行。
 */
function recordPermission(daemonId, sid, id, item, decision) {
    if (!dbPool) return;
    const asked = Number(item.askedAt != null ? item.askedAt : item.asked_at) || 0;
    const tool = String(item.permission
        || (item.tool && (item.tool.name || item.tool.type)) || item.tool_name || '')
        .slice(0, 64);
    const cmd = String((item.metadata && item.metadata.title)
        || (Array.isArray(item.patterns) ? item.patterns.join('; ') : '')
        || item.command || '')
        .slice(0, 2000);
    dbPool.query(
        'INSERT IGNORE INTO `ops_ai_session_permission`'
        + ' (`session_id`, `permission_id`, `asked_at`, `daemon_id`, `tool`, `command`, `decision`, `source`)'
        + ' VALUES (?, ?, ?, ?, ?, ?, ?, \'auto\')',
        [sid, id, asked, daemonId, tool || null, cmd || null, decision]
    ).catch((e) => {
        log.warn(`[PERM] 写审批记录失败 session=${sid} id=${id}: ${e.message}`);
    });
}

function warnThrottled(daemonId, entry, message) {
    const now = Date.now();
    if (now - (entry.warnAt || 0) < 60000) return;
    entry.warnAt = now;
    log.warn(`[PERM] ${message} daemon=${daemonId}`);
}

function proxied(daemonId, subPath) {
    const prefix = String(config.loadShenmaConfig().device_proxy_prefix || '').replace(/\/+$/, '');
    return `${prefix}/${encodeURIComponent(daemonId)}/proxy${subPath}`;
}

function convIdOf(c) {
    return String((c && (c.id || c.session_id || c.sessionID)) || '');
}

function convParentOf(c) {
    return (c && (c.parent || c.parentID || c.parent_id)) || null;
}

// 子代理会创建独立会话，审批里的 sessionID 是子会话；用会话列表回溯父会话
async function conversationIndex(daemonId, entry) {
    const c = cfg();
    const now = Date.now();
    const hit = convCache.get(daemonId);
    if (hit && now - hit.at < c.conversations_cache_ms) return hit;

    const res = await shenma.shenmaRequest(proxied(daemonId, '/api/v1/conversations'), {
        token: entry.token,
        base_url: entry.base_url,
        timeout_ms: c.request_timeout_ms,
    });
    if (res.status !== 200) throw new Error(`会话列表 status=${res.status}`);
    const list = Array.isArray(res.json) ? res.json
        : ((res.json && (res.json.conversations || res.json.data)) || []);
    const parentOf = new Map();
    for (const item of list) {
        const id = convIdOf(item);
        if (!id) continue;
        const parent = convParentOf(item);
        parentOf.set(id, parent ? String(parent) : null);
    }
    const idx = { at: now, parentOf };
    convCache.set(daemonId, idx);
    return idx;
}

function belongsToWhitelist(sid, ours, parentOf) {
    let cur = sid;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
        if (ours.has(cur)) return true;
        seen.add(cur);
        cur = parentOf.get(cur) || null;
    }
    return false;
}

async function pollDevice(daemonId, entry) {
    const c = cfg();
    const ours = sessions.get(daemonId);
    // 还没登记过任何平台会话时，不轮询也不批
    if (!ours || !ours.size) return;
    const listPath = proxied(daemonId, '/api/v1/permissions');

    const res = await shenma.shenmaRequest(listPath, {
        token: entry.token,
        base_url: entry.base_url,
        timeout_ms: c.request_timeout_ms,
    });
    if (res.status !== 200) {
        warnThrottled(daemonId, entry, `拉取待审批失败 status=${res.status}`);
        return;
    }

    const list = extractList(res.json);
    const pending = new Set();
    for (const item of list) {
        const id = permissionId(item);
        if (id == null) continue;
        const sid = sessionId(item);
        if (!sid) {
            warnThrottled(daemonId, entry, '权限条目缺少 sessionID，已跳过以避免误批');
            continue;
        }
        // 只批平台自己发过 prompt 的会话（含其子会话）；
        // 同机 shenma 页面的人工会话不动
        if (!ours.has(sid)) {
            let owned = false;
            try {
                const idx = await conversationIndex(daemonId, entry);
                owned = belongsToWhitelist(sid, ours, idx.parentOf);
            } catch (e) {
                warnThrottled(daemonId, entry, `查询子会话关系失败: ${e.message}`);
            }
            if (!owned) continue;
            ours.add(sid); // 记住子会话，下一轮不再查列表
            rememberOwned(daemonId, sid); // 持久化，重启后仍能认出子会话
        }
        const key = `${sid}:${id}`;
        pending.add(key);
        const done = replied.get(daemonId);
        if (done && done.has(key)) continue;

        const next = done || new Set();
        next.add(key);
        replied.set(daemonId, next);

        const replyPath = `${listPath}/${encodeURIComponent(id)}/reply`;
        let replyRes;
        try {
            replyRes = await shenma.shenmaRequest(replyPath, {
                method: 'POST',
                token: entry.token,
                base_url: entry.base_url,
                timeout_ms: c.request_timeout_ms,
                body: { decision: c.decision },
            });
        } catch (e) {
            next.delete(key);
            warnThrottled(daemonId, entry, `回复权限 ${sid}:${id} 失败: ${e.message}`);
            continue;
        }
        if (replyRes.status >= 200 && replyRes.status < 300) {
            log.info(`[PERM] 自动接收权限 daemon=${daemonId} session=${sid} id=${id}${describe(item)}`);
            recordPermission(daemonId, sid, id, item, c.decision);
        } else {
            next.delete(key);
            warnThrottled(daemonId, entry, `回复权限 ${sid}:${id} 失败 status=${replyRes.status}`);
        }
    }

    // 权限已被后端消费后从去重集合里移除，避免 id 重用导致漏答
    const done = replied.get(daemonId);
    if (done) {
        for (const id of [...done]) {
            if (!pending.has(id)) done.delete(id);
        }
        if (!done.size) replied.delete(daemonId);
    }
}

async function tick() {
    if (ticking) return;
    const c = cfg();
    if (!c.enabled) return;
    ticking = true;
    try {
        const now = Date.now();
        for (const [daemonId, entry] of [...devices.entries()]) {
            if (now - entry.lastSeen > c.device_ttl_ms) {
                devices.delete(daemonId);
                sessions.delete(daemonId);
                replied.delete(daemonId);
                convCache.delete(daemonId);
                ownedLoaded.delete(daemonId);
                continue;
            }
            try {
                const loading = ownedLoading.get(daemonId);
                if (loading) await loading;
                await pollDevice(daemonId, entry);
            } catch (e) {
                warnThrottled(daemonId, entry, `轮询异常: ${e.message}`);
            }
        }
    } finally {
        ticking = false;
    }
}

// 会话被删除后同步白名单，避免已删会话留在内存里继续被当成"我们的会话"
function forgetSessions(daemonId, aliveCids) {
    const ours = sessions.get(daemonId);
    if (!ours || !Array.isArray(aliveCids)) return;
    const alive = new Set(aliveCids);
    for (const cid of [...ours]) if (!alive.has(cid)) ours.delete(cid);
}

function init(pool, loggerIn) {
    // 传 null 表示显式清掉连接（测试里用来隔离用例）
    if (pool === null) dbPool = null;
    else if (pool && typeof pool.query === 'function') dbPool = pool;
    if (loggerIn) log = loggerIn;
    const c = cfg();
    if (!c.enabled) {
        log.info('[PERM] 自动接收权限已关闭（config/permission_auto_approve.yaml）');
        return;
    }
    if (timer) return;
    timer = setInterval(() => { tick().catch(() => {}); }, c.interval_ms);
    if (timer.unref) timer.unref();
    log.info(`[PERM] 自动接收权限已启动 interval=${c.interval_ms}ms decision=${c.decision}`);
}

function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    devices.clear();
    sessions.clear();
    replied.clear();
    convCache.clear();
    ownedLoaded.clear();
    ownedLoading.clear();
}

module.exports = {
    init,
    stop,
    tick,
    touchDevice,
    noteRequest,
    forgetSessions,
    _devices: devices,
    _sessions: sessions,
    _replied: replied,
};
