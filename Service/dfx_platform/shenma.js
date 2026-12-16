/**
 * CoStrict 云平台（shenma）对接模块 —— csc 运行时绑定
 *
 * 职责：把用户配置的运行时机器（cloud_ip + ssh 密码）绑定到 shenma：
 *   1. SSH 读运行时机器上的 auth.json，取 casdoor token（用户级）
 *   2. SSH 读 device_v2.json，取设备 daemon_id（真设备身份）
 *   3. 用 token 查 shenma 设备表，daemon_id(长) → 短 id
 *   4. 幂等创建/复用固定名工作空间（dfx_env_ops）
 *   5. 结果由调用方落到工作区绑定行（ops_workspace_agent_runtime）
 *
 * 注意：machine_id 是噪音（多机可能相同），不参与任何逻辑。
 * 本模块无 router，只导出函数；HTTP 用已装依赖 node-fetch(v3, ESM)。
 */

const logger = require('../utils/logger');
const log = logger.createLogger('shenma');
const { loadShenmaConfig } = require('../../config');
const { execCommand } = require('../api_server/modules/ssh');

// 同一个人并发请求时只允许一个刷新在飞：refresh_token 是一次性的，
// 多个请求同时拿同一个去刷新，成功一个、其余全 401 tokenInvalid。
const refreshingTokens = new Map();

/**
 * 解码 JWT payload（不验签，仅读取 claims；服务端会验签）
 * @param {string} token
 * @returns {object|null}
 */
function decodeJwtPayload(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length < 2) return null;
    try {
        let payload = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        payload += '='.repeat((4 - (payload.length % 4)) % 4);
        return JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
    } catch (err) {
        log.warn(`JWT 解码失败: ${err.message}`);
        return null;
    }
}

/**
 * 发起 shenma HTTP 请求（带 casdoor token + x-costrict 头）
 * @param {string} path - 完整路径（含前导 /）
 * @param {object} opts - { method, token, body, base_url, timeout_ms }
 * @returns {Promise<{status:number, json:object|null, text:string}>}
 */
async function shenmaRequest(path, opts = {}) {
    const cfg = loadShenmaConfig();
    const base = opts.base_url || cfg.base_url;
    const url = `${base}${path}`;
    const fetch = (await import('node-fetch')).default;
    const headers = {
        'Accept': 'application/json',
        'x-costrict': cfg.costrict_header
    };
    if (opts.token) headers['Authorization'] = `Bearer ${opts.token}`;
    const init = { method: opts.method || 'GET', headers };
    if (opts.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(opts.body);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeout_ms || cfg.http_timeout_ms);
    try {
        const resp = await fetch(url, { ...init, signal: controller.signal });
        const text = await resp.text();
        let json = null;
        try { json = text ? JSON.parse(text) : null; } catch (_) { /* 非 JSON */ }
        return { status: resp.status, json, text };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * 通过 SSH 按候选路径读取远端 JSON 文件
 * @param {string} cloudIp
 * @param {string} password
 * @param {string[]} candidatePaths
 * @returns {Promise<{data:object|null, path:string|null}>}
 */
async function readRemoteJson(cloudIp, password, candidatePaths) {
    const cfg = loadShenmaConfig();
    for (const p of candidatePaths) {
        const cmd = `cat ${p} 2>/dev/null`;
        try {
            const res = await execCommand(cloudIp, 'root', password, cmd, 22, cfg.ssh_timeout_ms);
            if (res && res.code === 0 && res.output && res.output.trim()) {
                return { data: JSON.parse(res.output), path: p };
            }
        } catch (err) {
            log.warn(`SSH 读取 ${p} 失败(${cloudIp}): ${err.message}`);
        }
    }
    return { data: null, path: null };
}

/**
 * SSH 读运行时机器的 auth.json
 * @returns {Promise<{auth:object|null, path:string|null}>}
 */
async function readAuthJson(cloudIp, password) {
    const cfg = loadShenmaConfig();
    const paths = cfg.auth_json_paths || [];
    const found = [];
    for (const p of paths) {
        try {
            const res = await execCommand(cloudIp, 'root', password, `cat ${p} 2>/dev/null`, 22, cfg.ssh_timeout_ms);
            if (!res || res.code !== 0 || !res.output || !res.output.trim()) continue;
            const data = JSON.parse(res.output);
            const claims = decodeJwtPayload(data.access_token) || {};
            const expMs = claims.exp ? claims.exp * 1000 : 0;
            const updMs = data.updated_at ? (Date.parse(data.updated_at) || 0) : 0;
            found.push({ data, path: p, score: expMs || updMs });
        } catch (err) {
            log.warn(`SSH 读取 ${p} 失败(${cloudIp}): ${err.message}`);
        }
    }
    if (!found.length) return { data: null, path: null };
    // 同一台机器可能同时存在 /config 和 /root 两份 auth.json（不同安装来源），
    // cs-bridge 实际用的是自己 HOME 下那份。按 access_token 的 exp 取最新，
    // 否则会读到早就过期、refresh 也失效的旧副本，初始化直接失败。
    found.sort((a, b) => b.score - a.score);
    if (found.length > 1) {
        const fmt = ms => (ms ? new Date(ms).toISOString() : '-');
        log.info(`[AUTH] ${cloudIp} 发现多份 auth.json，选用 ${found[0].path}（exp=${fmt(found[0].score)}），`
            + `忽略 ${found.slice(1).map(x => `${x.path}(exp=${fmt(x.score)})`).join(', ')}`);
    }
    return { data: found[0].data, path: found[0].path };
}

/**
 * SSH 读运行时机器的 device_v2.json（取设备 daemon_id）
 * @returns {Promise<{device:object|null, path:string|null}>}
 */
async function readDeviceJson(cloudIp, password) {
    const cfg = loadShenmaConfig();
    return readRemoteJson(cloudIp, password, cfg.device_json_paths);
}

/**
 * SSH 确保运行时机器上的工作空间目录存在
 * shenma 只登记路径，不会创建目录；目录缺失时 daemon 的 filewatcher 会持续报
 * "failed to watch directory"，所以配置阶段就要把它建出来。
 * @returns {Promise<{ok:boolean, path:string, error:string|null}>}
 */
async function ensureWorkspaceDir(cloudIp, password, dirPath) {
    const cfg = loadShenmaConfig();
    if (!dirPath) return { ok: false, path: dirPath, error: 'workspace_dir 未配置' };
    const cmd = `mkdir -p ${dirPath} && test -d ${dirPath} && echo OK`;
    try {
        const res = await execCommand(cloudIp, 'root', password, cmd, 22, cfg.ssh_timeout_ms);
        if (res && res.code === 0 && /OK/.test(res.output || '')) {
            return { ok: true, path: dirPath, error: null };
        }
        return { ok: false, path: dirPath, error: (res && (res.error || res.output)) || `exit ${res && res.code}` };
    } catch (err) {
        return { ok: false, path: dirPath, error: err.message };
    }
}

/**
 * 读取本地控制面 lk-key（备用直连路径；失败不致命）
 * @returns {Promise<string|null>}
 */
async function readLkKey(cloudIp, password) {
    const cfg = loadShenmaConfig();
    const paths = ['/config/.costrict/cs-bridge/config.json', '/root/.costrict/cs-bridge/config.json'];
    const r = await readRemoteJson(cloudIp, password, paths);
    if (r.data && r.data.api_key) return r.data.api_key;
    return null;
}

/**
 * 无交互刷新 casdoor token
 * @param {object} p - { base_url, refresh_token, state }
 * @returns {Promise<{access_token:string, refresh_token:string, state:string}|null>}
 */
async function refreshToken({ base_url, refresh_token, state }) {
    const cfg = loadShenmaConfig();
    if (!refresh_token) return null;
    const path = `${cfg.refresh_api}?provider=${cfg.refresh_provider}&state=${encodeURIComponent(state || '')}`;
    const res = await module.exports.shenmaRequest(path, {
        method: 'GET', token: refresh_token, base_url
    });
    if (res.status === 200 && res.json && res.json.data && res.json.data.access_token) {
        return {
            access_token: res.json.data.access_token,
            refresh_token: res.json.data.refresh_token || refresh_token,
            state: res.json.data.state || state
        };
    }
    log.warn(`token 刷新失败 status=${res.status} ${res.text ? res.text.slice(0, 200) : ''}`);
    return null;
}

/**
 * 解析 shenma 设备：daemon_id(长) → 短 id
 * @returns {Promise<{id:string, deviceId:string, displayName:string}|null>}
 */
async function resolveDevice(token, daemonId) {
    const cfg = loadShenmaConfig();
    const res = await module.exports.shenmaRequest(cfg.devices_api, { token });
    if (res.status !== 200 || !res.json) {
        log.warn(`查询设备列表失败 status=${res.status}`);
        return null;
    }
    const devices = res.json.devices || res.json.data || [];
    const hit = devices.find(d => d.deviceId === daemonId);
    return hit || null;
}

/**
 * 探测设备是否真的连在 shenma 上。
 *
 * 为什么必须走代理：设备表里有这台机器，不等于它现在连着。`/cloud-api/api/devices`
 * 返回的是登记记录，设备掉线后记录依旧在。只有经 `device/<daemon>/proxy` 转发
 * 到设备本身的请求，才反映长连接是否活着——这也是会话走的那条路。
 *
 * 判定口径：HTTP 200 算在线；404 且 body 含 device not connected 算离线（这是
 * shenma 网关对"设备不在线"的固定回应）；其它非 200 也按不可用处理并带上原文，
 * 不把 5xx 当成"能用"。网络异常不算在线——宁可让人去查，也不要给假绿。
 *
 * 探测路径用会话列表 `/api/v1/conversations` 而不是 `/api/v1/health`：
 * 后者在设备上没注册，代理会把请求落到网关自身路由、回一句 `404 page not found`，
 * 那种 404 分不清是"设备离线"还是"设备就绪但没这个接口"。
 * `/api/v1/conversations` 是会话真正走的那条路，在线就一定 200。
 *
 * @returns {Promise<{ok:boolean, status?:number, code?:string, message:string}>}
 */
async function probeDeviceOnline(token, daemonId) {
    const cfg = loadShenmaConfig();
    const path = `${cfg.device_proxy_prefix}/${daemonId}/proxy/api/v1/conversations`;
    try {
        const r = await module.exports.shenmaRequest(path, { token });
        if (r.status === 200) return { ok: true, status: 200, message: '' };
        const text = String((r.json && (r.json.error || r.json.message)) || r.text || '');
        if (/device not connected/i.test(text)) {
            return {
                ok: false, status: r.status, code: 'DEVICE_OFFLINE',
                message: '执行机未连线 shenma（device not connected）：机器本身可达，'
                    + '但它到 shenma 的长连接断了。请检查执行机上的 agent/daemon 是否在运行、'
                    + '网络是否正常，恢复后再初始化',
            };
        }
        return {
            ok: false, status: r.status, code: 'DEVICE_PROBE_FAILED',
            message: `执行机在线探测失败（HTTP ${r.status}）：${text.slice(0, 200) || '无响应体'}`,
        };
    } catch (err) {
        return {
            ok: false, code: 'DEVICE_PROBE_ERROR',
            message: `执行机在线探测异常：${err.message}`,
        };
    }
}

/**
 * 幂等确保工作空间存在
 * @returns {Promise<{id:string, name:string, path:string|null, created:boolean}|null>}
 */
/**
 * 打开工作空间的「自动接收权限」开关。
 *
 * 这只是 shenma 客户端的偏好设置：后端仍会生成待审批，必须有客户端去轮询
 * 并回复才会放行。所以设置它只能保证 shenma 页面勾选状态一致，不能替代
 * permission_auto_approve 的平台侧轮询。
 */
async function setWorkspaceAutoAccept(token, workspaceId, enabled = true) {
    if (!token || !workspaceId) return { ok: false };
    const cfg = loadShenmaConfig();
    const res = await module.exports.shenmaRequest(
        `${cfg.workspaces_api}/${encodeURIComponent(workspaceId)}`,
        { method: 'PUT', token, base_url: cfg.base_url, body: { settings: { autoAccept: enabled } } }
    );
    if (res.status >= 200 && res.status < 300) return { ok: true };
    log.warn(`设置工作空间自动接收权限失败 id=${workspaceId} status=${res.status}`);
    return { ok: false, status: res.status };
}

// 每个工作区只成功设置一次；失败按 10 分钟冷却重试，避免每次取 token 都打接口
const autoAcceptEnsured = new Set();
const autoAcceptAttemptAt = new Map();
function ensureWorkspaceAutoAccept(token, workspaceId, baseUrl) {
    if (!token || !workspaceId || autoAcceptEnsured.has(workspaceId)) return;
    const last = autoAcceptAttemptAt.get(workspaceId) || 0;
    if (Date.now() - last < 10 * 60 * 1000) return;
    autoAcceptAttemptAt.set(workspaceId, Date.now());
    module.exports.setWorkspaceAutoAccept(token, workspaceId, true)
        .then(r => {
            if (r.ok) {
                autoAcceptEnsured.add(workspaceId);
                log.info(`[SHENMA] 工作空间已开启自动接收权限 workspace=${workspaceId}`);
            }
        })
        .catch(() => {});
}

/**
 * 找可复用的工作空间：优先同名且同一设备；设备短 id 变了（重装 cs-bridge /
 * 重新注册设备后 shenma 会发新 id）时，若同名工作空间只有唯一一个，就复用它。
 *
 * 为什么必须复用：工作空间名在用户范围内唯一，旧工作空间还挂在旧 deviceId 上，
 * 直接创建会 409 "workspace name already exists"；而只按新 deviceId 查又找不到，
 * 初始化就卡在"工作空间创建失败"。
 */
function pickWorkspace(list, name, shortDeviceId) {
    const exact = list.find(w => w.name === name && w.deviceId === shortDeviceId);
    if (exact) return { ws: exact, reused: false };
    const same = list.filter(w => w.name === name);
    if (same.length === 1) {
        log.warn(`[SHENMA] 工作空间 ${name} 的 deviceId 与当前设备不一致`
            + `（旧=${same[0].deviceId || '-'} 当前=${shortDeviceId}），复用旧工作空间`);
        return { ws: same[0], reused: true };
    }
    return null;
}

async function ensureWorkspace(token, shortDeviceId, name, dirPath) {
    const cfg = loadShenmaConfig();
    // 1. 全量拉取，客户端筛（查询参数被服务端忽略）
    let res = await module.exports.shenmaRequest(cfg.workspaces_api, { token });
    if (res.status !== 200 || !res.json) {
        log.warn(`查询工作空间失败 status=${res.status}`);
        return null;
    }
    const list = res.json.workspaces || res.json.data || [];
    const found = pickWorkspace(list, name, shortDeviceId);
    if (found) {
        const dir = (found.ws.directories || [])[0] || {};
        return {
            id: found.ws.id, name: found.ws.name, path: dir.path || null,
            created: false, reusedStaleDevice: found.reused,
        };
    }
    // 2. 不存在 → 创建
    const body = {
        name,
        deviceId: shortDeviceId,
        directories: [{ name, path: dirPath, isDefault: true }]
    };
    res = await module.exports.shenmaRequest(cfg.workspaces_api, { method: 'POST', token, body });
    if (res.status === 201 || res.status === 200) {
        const w = (res.json && (res.json.workspace || res.json.data)) || res.json || {};
        return { id: w.id, name: w.name || name, path: dirPath, created: true };
    }
    // 3. 409：并发下他人已建 / 旧设备留下同名工作空间 → 重查当复用
    if (res.status === 409) {
        const r2 = await module.exports.shenmaRequest(cfg.workspaces_api, { token });
        const list2 = (r2.json && (r2.json.workspaces || r2.json.data)) || [];
        const found2 = pickWorkspace(list2, name, shortDeviceId);
        if (found2) {
            const dir = (found2.ws.directories || [])[0] || {};
            return {
                id: found2.ws.id, name: found2.ws.name, path: dir.path || null,
                created: false, reusedStaleDevice: found2.reused,
            };
        }
    }
    log.warn(`创建工作空间失败 status=${res.status} ${res.text ? res.text.slice(0, 200) : ''}`);
    return null;
}

/**
 * 完整 bootstrap：一个 (用户, 机器) 的运行时绑定
 * @param {object} p - { employeeId, employeeName, cloudIp, cloudPassword,
 *                       workspaceName?, workspaceDir?, agentId? }
 *   workspaceName/workspaceDir 不传则用全局默认（shenma.yaml），
 *   传了则按指定值建/取——不同工作区可以绑不同 agent。
 * @returns {Promise<object>} 绑定结果（含 status）
 */
async function bootstrapRuntime({ employeeId, employeeName, cloudIp, cloudPassword,
                                  workspaceName, workspaceDir, agentId }) {
    const cfg = loadShenmaConfig();
    const wsName = workspaceName || cfg.workspace_name;
    const wsDir = workspaceDir || cfg.workspace_dir;
    const result = {
        status: 'pending', error: null,
        employeeId, employeeName, cloudIp,
        daemonId: null, deviceId: null,
        workspaceId: null, workspaceName: wsName, workspacePath: null,
        agentId: agentId || null,
        token: null, refreshToken: null, tokenState: null,
        baseUrl: cfg.base_url, tokenExpiryAt: null, lkKey: null,
        deviceDisplayName: null
    };

    if (!cloudIp || !cloudPassword) {
        result.status = 'no_auth';
        result.error = '缺少 cloud_ip 或 cloud_password';
        return result;
    }

    // 1. 读 auth.json
    let auth, authPath;
    try {
        const r = await readAuthJson(cloudIp, cloudPassword);
        auth = r.data; authPath = r.path;
    } catch (err) {
        result.status = 'no_auth';
        result.error = `SSH/读文件异常: ${err.message}`;
        return result;
    }
    if (auth && auth.lkKey === undefined && auth.api_key) auth.lkKey = auth.api_key; // 兼容：auth.json 无 lk-key
    if (!auth || !auth.access_token) {
        result.status = 'no_auth';
        result.error = `机器上未找到有效 auth.json（${authPath || '候选路径均缺失'}）`;
        return result;
    }

    // 2. 解码 token，安全门：工号必须匹配当前登录用户
    let payload = decodeJwtPayload(auth.access_token);
    const baseUrl = auth.base_url || cfg.base_url;
    result.baseUrl = baseUrl;

    // 2b. token 若已过期，先尝试刷新
    const nowSec = Math.floor(Date.now() / 1000);
    if (payload && payload.exp && payload.exp < nowSec) {
        const refreshed = await refreshToken({
            base_url: baseUrl, refresh_token: auth.refresh_token, state: auth.state
        });
        if (refreshed) {
            auth = { ...auth, ...refreshed };
            payload = decodeJwtPayload(auth.access_token);
        } else {
            result.status = 'refresh_failed';
            result.error = 'auth.json 中 token 已过期且刷新失败';
            return result;
        }
    }

    // 安全门：token 归属人 == 当前用户
    const tokenEmpId = payload && (payload.id || payload.employee_number || payload.preferred_username);
    if (!tokenEmpId || String(tokenEmpId) !== String(employeeId)) {
        result.status = 'user_mismatch';
        result.error = `token 归属工号(${tokenEmpId || '未知'}) 与当前用户(${employeeId}) 不一致`;
        return result;
    }

    result.token = auth.access_token;
    result.refreshToken = auth.refresh_token || null;
    result.tokenState = auth.state || null;
    if (payload && payload.exp) result.tokenExpiryAt = new Date(payload.exp * 1000);

    // 3. 读 device_v2.json → daemon_id
    let device = null;
    try {
        const rd = await readDeviceJson(cloudIp, cloudPassword);
        device = rd.data;
    } catch (err) {
        log.warn(`读取 device_v2.json 异常(${cloudIp}): ${err.message}`);
    }
    const daemonId = device && (device.device_id || device.deviceId || device.daemon_id);
    if (!daemonId) {
        result.status = 'device_unresolved';
        result.error = '机器上未找到 device_v2.json 中的 device_id';
        return result;
    }
    result.daemonId = daemonId;

    // 4. daemon_id(长) → 短 id
    const dev = await resolveDevice(auth.access_token, daemonId);
    if (!dev) {
        result.status = 'device_unresolved';
        result.error = `shenma 设备表中未匹配到 daemon_id=${daemonId}`;
        return result;
    }
    result.deviceId = dev.id;
    result.deviceDisplayName = dev.displayName || null;

    // 5. 幂等建/取工作空间（按调用方指定的名字与目录）
    const ws = await ensureWorkspace(auth.access_token, dev.id, wsName, wsDir);
    if (!ws) {
        result.status = 'create_failed';
        result.error = '工作空间创建失败';
        return result;
    }
    result.workspaceId = ws.id;
    result.workspaceName = ws.name;
    result.workspacePath = ws.path || wsDir;

    // 5.1 目录实体化：shenma 只登记路径，目录本身要由这里建出来。
    //     失败不致命（绑定已经成立），但要把原因带回给调用方，便于在页面上提示。
    const dir = await ensureWorkspaceDir(cloudIp, cloudPassword, result.workspacePath);
    if (!dir.ok) {
        result.workspaceDirError = dir.error;
        log.warn(`创建工作空间目录失败(${cloudIp} ${dir.path}): ${dir.error}`);
    }

    // 6. 读 lk-key（备用直连；失败不致命）
    try {
        result.lkKey = await readLkKey(cloudIp, cloudPassword);
    } catch (_) { /* ignore */ }

    // 7. 真在线探测：前面每一步都不要求设备连着 shenma——读 auth.json /
    //    device_v2.json 是 SSH 直连执行机，查设备表 / 建工作空间是 shenma 的
    //    管理接口（写登记记录，不需要设备参与）。所以设备到 shenma 的长连接
    //    断了，这一路照样全绿，最后写一个 init_status='ok' 的假状态。
    //    会话是走 device/<daemon>/proxy 转发到设备的，那条路才要设备在线，
    //    于是出现"初始化成功、建会话却 device not connected"。
    //    这里补一次真实的代理探测，把"绑定成立"和"设备可用"分开。
    const online = await probeDeviceOnline(result.token, daemonId);
    result.deviceOnline = online.ok;
    result.onlineProbe = online;
    if (!online.ok) {
        result.status = 'device_offline';
        result.error = online.message;
        return result;
    }

    result.status = 'ok';
    return result;
}

/**
 * 读取某用户的工作区绑定（含 token 列）。
 *
 * token 是人级的，挂在每个人的绑定行上；同一人的多行必然一致
 * （来自同一份 auth.json、同一个 JWT subject）。
 */
async function getRuntimes(dbPool, employeeId) {
    if (!dbPool || !employeeId) return [];
    try {
        const [rows] = await dbPool.query(
            `SELECT r.*, t.name AS agent_name, t.is_builtin
               FROM ops_workspace_agent_runtime r
               LEFT JOIN ops_workspace_agent t ON t.id = r.workspace_agent_id
              WHERE r.employee_id = ?
              ORDER BY r.shenma_token IS NULL, r.init_status = 'ok' DESC, r.id ASC`,
            [employeeId]
        );
        return rows || [];
    } catch (err) {
        log.error(`查询工作区绑定失败: ${err.message}`);
        return [];
    }
}

/**
 * 取该用户的有效 token（临期则刷新并**整批回写**）。
 *
 * 不再有"默认运行时"这个概念：token 属于人，取哪一行都一样。
 * 刷新必须按 employee_id 更新这个人**所有**绑定行 —— 只更新一行会让
 * 其余行留着旧 token 和旧 refresh_token，下次取到它就会用一个已被
 * 换掉的 refresh_token 去刷新，直接失败。
 *
 * @returns {Promise<{token:string, baseUrl:string, row:object}|null>}
 */
async function refreshEmployeeToken(dbPool, employeeId, cfg) {
    // 拿到锁后重新读一行：并发请求里可能已经有人刷新并回写了，
    // 这时直接用新 token，避免再拿一个已被换掉的 refresh_token 去刷新。
    const [rows] = await dbPool.query(
        `SELECT * FROM ops_workspace_agent_runtime
          WHERE employee_id = ? AND shenma_token IS NOT NULL
          ORDER BY token_expiry_at IS NULL DESC, token_expiry_at DESC, id ASC
          LIMIT 1`,
        [employeeId]
    );
    const row = rows && rows[0];
    if (!row) return { missing: true };
    const expiry = row.token_expiry_at ? new Date(row.token_expiry_at).getTime() : 0;
    if (expiry && (expiry - Date.now()) >= cfg.refresh_skew_ms) {
        return { token: row.shenma_token, row, expiry };
    }

    const refreshed = await refreshToken({
        base_url: row.base_url || cfg.base_url,
        refresh_token: row.shenma_refresh_token, state: row.token_state
    });
    if (!refreshed) return { failed: true, row, expiry };

    const token = refreshed.access_token;
    const p = decodeJwtPayload(token);
    const expiryAt = p && p.exp ? new Date(p.exp * 1000) : null;
    try {
        await dbPool.query(
            `UPDATE ops_workspace_agent_runtime
                SET shenma_token=?, shenma_refresh_token=?, token_state=?, token_expiry_at=?
              WHERE employee_id = ?`,
            [token, refreshed.refresh_token, refreshed.state, expiryAt, employeeId]
        );
    } catch (err) {
        log.warn(`回写刷新 token 失败: ${err.message}`);
    }
    return { token, row, expiry: expiryAt ? expiryAt.getTime() : expiry };
}

async function getValidToken(dbPool, employeeId) {
    const cfg = loadShenmaConfig();
    if (!dbPool || !employeeId) return null;
    let row;
    try {
        const [rows] = await dbPool.query(
            `SELECT * FROM ops_workspace_agent_runtime
              WHERE employee_id = ? AND shenma_token IS NOT NULL
              ORDER BY token_expiry_at IS NULL DESC, token_expiry_at DESC, id ASC
              LIMIT 1`,
            [employeeId]
        );
        row = rows && rows[0];
    } catch (err) {
        log.error(`查询 token 失败: ${err.message}`);
        return null;
    }
    if (!row) return null;
    let token = row.shenma_token;
    let expiry = row.token_expiry_at ? new Date(row.token_expiry_at).getTime() : 0;
    if (expiry && (expiry - Date.now()) < cfg.refresh_skew_ms) {
        const key = String(employeeId);
        let inflight = refreshingTokens.get(key);
        if (!inflight) {
            inflight = refreshEmployeeToken(dbPool, employeeId, cfg);
            refreshingTokens.set(key, inflight);
            Promise.resolve(inflight).catch(() => {}).then(() => {
                if (refreshingTokens.get(key) === inflight) refreshingTokens.delete(key);
            });
        }
        let result = null;
        try {
            result = await inflight;
        } catch (err) {
            log.warn(`token 刷新异常 employee=${employeeId}: ${err.message}`);
        }
        if (result && result.token) {
            token = result.token;
            row = result.row || row;
            expiry = result.expiry || expiry;
        } else if (!expiry || expiry <= Date.now()) {
            log.error(`token 刷新失败且已过期 employee=${employeeId}`);
            return null;
        } else {
            // 刷新失败但 access token 还没真正过期：继续用。
            // 以前这里直接返回 null，一个临期判断就把还能用的 token 丢了。
            log.warn(`token 刷新失败，继续使用未过期 token employee=${employeeId}`);
        }
    }
    // 老工作区可能从没设置过；首次取到 token 时补一次（成功一次后不再打）
    ensureWorkspaceAutoAccept(token, row.workspace_id, row.base_url || cfg.base_url);
    return { token, baseUrl: row.base_url || cfg.base_url, row };
}

module.exports = {
    decodeJwtPayload,
    shenmaRequest,
    readAuthJson,
    readDeviceJson,
    readLkKey,
    refreshToken,
    resolveDevice,
    probeDeviceOnline,
    ensureWorkspace,
    setWorkspaceAutoAccept,
    ensureWorkspaceAutoAccept,
    ensureWorkspaceDir,
    bootstrapRuntime,
    getRuntimes,
    getValidToken
};
