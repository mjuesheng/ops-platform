/**
 * AI 会话模块 —— 复用 shenma cloud proxy 读写用户运行时的会话
 *
 * shenma 的会话页本身就是一个前端客户端，经 cloud proxy 调设备本地控制面：
 *   {base}/cloud-api/cloud/device/{daemon_id}/proxy/api/v1/...
 * 本模块做薄代理转发 + 鉴权（用工作区绑定行上该用户的 token），
 * 并提供跳转到 shenma 会话页的链接。
 *
 * 不新建会话引擎 —— 发消息/读消息全部转发到设备控制面。
 */

const express = require('express');
const logger = require('../utils/logger');
const log = logger.createLogger('ai_session');
const { loadShenmaConfig } = require('../../config');
const { getCurrentUser } = require('../api_server/modules/auth');
const shenma = require('./shenma');
const codexRecovery = require('./codex_recovery');
const workspaceAgent = require('./workspace_agent');
const permissionAutoApprove = require('./permission_auto_approve');
const sessionCleanup = require('./session_cleanup');
const sessionResidual = require('./session_residual');

/** 直接转发到设备 cloud proxy，不经恢复逻辑（探针也用它，避免递归） */
function deviceRequest(daemonId, subPath, opts = {}) {
    const cfg = loadShenmaConfig();
    return shenma.shenmaRequest(`${cfg.device_proxy_prefix}/${daemonId}/proxy${subPath}`, opts);
}

/**
 * codex 存活探针：查一个不存在的 thread。
 * 连接正常 → 503 UNAVAILABLE "thread not loaded: ..."；连接断开 → "codex: connection closed"。
 * 不能用 /api/v1/agents 代替：读取循环已死时它仍报 session_active。
 */
function probeCodex(daemonId, opts = {}) {
    return deviceRequest(daemonId, '/api/v1/conversations/00000000-0000-0000-0000-000000000000', {
        token: opts.token,
        base_url: opts.base_url,
    });
}

/**
 * 转发到设备 cloud proxy
 * @param {string} daemonId
 * @param {string} subPath - 形如 /api/v1/conversations
 * @param {object} opts - { method, token, body, base_url }
 */
async function proxyToDevice(daemonId, subPath, opts = {}) {
    // 登记最近活跃的执行机，permission_auto_approve 只对这些机器轮询待审批。
    // 运维运行期间平台不一定持续访问设备，用 watchdog 的轮询续期即可。
    if (daemonId && opts.token) {
        permissionAutoApprove.touchDevice(daemonId, opts);
        permissionAutoApprove.noteRequest(daemonId, subPath, opts.method);
    }
    // 所有 codex 会话请求都走这里。cs-bridge 的 stdout 读取循环一断，
    // 全部会话都会 503；由 codex_recovery 识别并重启 agent 后重试一次。
    return codexRecovery.withCodexRecovery(
        daemonId,
        () => deviceRequest(daemonId, subPath, opts),
        () => probeCodex(daemonId, opts)
    );
}

/**
 * 把设备返回的会话列表统一成数组。
 *
 * 设备直接回数组，但本模块的 GET /api/ai/sessions 会 Object.assign({}, list, {directory})，
 * 数组被摊成 `{"0":{...},"1":{...},directory:'...'}`。批量删除必须能同时吃这两种形状，
 * 只判 Array.isArray 会把有会话的情况当成空列表，于是"一个都不删"却不报错。
 */
function toSessionArray(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== 'object') return [];
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.sessions)) return payload.sessions;
  if (Array.isArray(payload.conversations)) return payload.conversations;
  // 数字键对象：按 key 排序还原顺序
  const keys = Object.keys(payload).filter(k => /^\d+$/.test(k));
  if (keys.length === 0) return [];
  return keys.sort((a, b) => Number(a) - Number(b)).map(k => payload[k]).filter(Boolean);
}

/**
 * 设备代理失败时统一组织错误响应。
 *
 * 执行机掉线时 shenma 的 device proxy 固定回 404 {error:'device not connected'}，
 * 直接透传只会让页面看到一句"获取会话列表失败"，看不出是执行机的问题。
 * 这里识别这个确定信号，换成能照着排查的描述（哪台执行机、该去查什么），
 * 并把 HTTP 状态改成 503；其他失败保持原状态码和原来的兜底文案。
 *
 * 对齐生产：/root/workspace/ops-platform/Service/dfx_platform/ai_session.js（逐字一致）。
 */
function deviceFailure(r, vt, fallbackError) {
    const detail = r.json || r.text;
    const raw = typeof detail === 'string' ? detail : JSON.stringify(detail || '');
    if (/device\s+not\s+connected/i.test(raw)) {
        const ip = (vt && vt.row && vt.row.cloud_ip) || '';
        const base = String((vt && vt.baseUrl) || loadShenmaConfig().base_url || '')
            .replace(/\/+$/, '');
        const shenmaUrl = base ? `${base}/` : '';
        return {
            status: 503,
            body: {
                error: `执行机${ip ? ` ${ip} ` : ''}已掉线：cs-cloud agent 没有连上 ${shenmaUrl}。`
                    + '请检查执行机状态或在设置-AI配置-CSC执行机中重新安装cs-bridge+codex',
                code: 'DEVICE_OFFLINE',
                cloud_ip: ip || null,
                daemon_id: (vt && vt.daemonId) || null,
                detail,
            },
        };
    }
    return { status: r.status, body: { error: fallbackError, detail } };
}

function cidOf(session) {
  return String((session && (session.id || session.session_id || session.cid)) || '');
}

// 把执行机返回的原始错误翻译成用户能看懂的原因。
// 只回 "执行机返回 503" 时用户无从判断，实测常见的是活跃/幽灵子会话。
function deleteFailureError(status, body, text) {
  const raw = [
    body && body.error && (body.error.message || body.error),
    body && body.message,
    body && body.detail,
    typeof text === 'string' ? text : '',
  ].filter(x => typeof x === 'string').join(' | ');
  if (/no rollout found/i.test(raw)) {
    return '会话仍在运行或没有可删除的历史记录（no rollout found）；'
      + '请等待会话结束，或重启执行机后再试';
  }
  if (/thread not loaded/i.test(raw)) {
    return '执行机尚未加载该会话（thread not loaded）；请稍后重试，必要时重启执行机';
  }
  if (/thread not found|conversation not found/i.test(raw)) {
    return '执行机找不到该会话（可能已删除，或执行机重启后未加载）';
  }
  return raw ? `执行机返回 ${status}: ${raw.slice(0, 300)}` : `执行机返回 ${status}`;
}

/**
 * 会话是否正有一轮在跑。
 *
 * 为什么必须单独探一次：设备的 `prompt/async` 对**正在运行**的会话
 * 照样回 200 `{accepted:true}`，但它开新一轮时会**打断/丢弃当前 turn**
 * （实测 rollout 里落 `turn_aborted reason=interrupted`）。也就是说
 * 只看投递接口的返回码，永远分不清"这次真排上队了"还是"把别人正在跑的
 * 那轮冲掉了"。下发批次、运行时会话页发消息都必须先问这一句。
 *
 * 判据只有会话详情的 `state`/`status`：`active` = 正在跑；`stopped` = 空。
 * `message_count` 不可用（实测恒为 0）。
 *
 * @returns {Promise<{ok:boolean, busy:boolean|null, state:string|null, reason?:string}>}
 *   ok=false 表示**探不到**：不代表空闲，调用方应按自己的策略处理。
 */
async function conversationBusy(daemonId, threadId, opts = {}) {
    if (!daemonId || !threadId) {
        return { ok: false, busy: null, state: null, reason: 'MISSING_ARGS' };
    }
    let resp;
    try {
        resp = await proxyToDevice(daemonId, `/api/v1/conversations/${encodeURIComponent(threadId)}`, {
            method: 'GET', token: opts.token, base_url: opts.base_url,
        });
    } catch (e) {
        return { ok: false, busy: null, state: null, reason: `PROBE_FAILED: ${e.message}` };
    }
    if (resp.status !== 200) {
        return { ok: false, busy: null, state: null,
                 reason: `PROBE_HTTP_${resp.status}` };
    }
    let j = resp.json;
    if (!j && resp.text) {
        try { j = JSON.parse(resp.text); } catch (_) { j = null; }
    }
    if (!j) return { ok: false, busy: null, state: null, reason: 'UNPARSABLE_BODY' };
    const state = j.state || j.status || null;
    if (!state) return { ok: false, busy: null, state: null, reason: 'NO_STATE_FIELD' };
    return { ok: true, busy: state === 'active', state };
}


/**
 * 构造 shenma 会话页跳转链接
 * source 是换行分隔的三元组：workspace_id \n device_id(短) \n dirPath
 */
function buildSessionUrl(row, slug) {
    const cfg = loadShenmaConfig();
    const wsSlug = slug || 'workspace-khaos-common';
    const source = [row.workspace_id || '', row.device_id || '', row.workspace_path || ''].join('\n');
    return `${cfg.base_url}/workflow-web/${wsSlug}/sessions?source=${encodeURIComponent(source)}`;
}

function init(dbPool) {
    codexRecovery.init(dbPool);
    const router = express.Router();
    const scope = require('./ai-product-scope');
    async function evidence(vt) {
        return scope.sessionEvidence(dbPool, vt.actor, 'device:' + vt.daemonId, vt.daemonId);
    }
    async function allowedConversation(vt, product, cid) {
        const owners = await evidence(vt);
        if (owners.has(cid)) return owners.get(cid) === product;
        const dir = vt.row.workspace_path;
        const remote = await proxyToDevice(vt.daemonId, '/api/v1/conversations'
            + (dir ? '?directory=' + encodeURIComponent(dir) : ''), {token:vt.token, base_url:vt.baseUrl});
        if (remote.status !== 200) return false;
        return scope.visibleSessions(toSessionArray(remote.json), owners, product).some(s => cidOf(s) === cid);
    }


    // 会话删除后清理平台记录；失败不影响删除结果，只告警。
    // aliveCids 是删除后重新拉到的会话列表：顺便把该执行机上已经没有会话的
    // 审批记录一起清掉（列表为空可能不可信，此时只删目标，不做全量清理）。
    async function purgePermissionRecords(cids, daemonId, aliveCids, product) {
        const ids = (cids || []).filter(Boolean);
        try {
            if (ids.length) {
                await dbPool.query(
                    'DELETE FROM `ops_ai_session_permission` WHERE `session_id` IN (?)' + (product ? ' AND daemon_id=?' : ''),
                    product ? [ids, daemonId] : [ids]
                );
                await dbPool.query(
                    'DELETE FROM `ops_ai_session_owned` WHERE `session_id` IN (?)' + (product ? ' AND daemon_id=?' : ''),
                    product ? [ids, daemonId] : [ids]
                );
            }
            if (product || !daemonId || !Array.isArray(aliveCids) || !aliveCids.length) return;

            await dbPool.query(
                'DELETE FROM `ops_ai_session_permission`'
                + ' WHERE `daemon_id` = ? AND `session_id` NOT IN (?)',
                [daemonId, aliveCids]
            );
            await dbPool.query(
                'DELETE FROM `ops_ai_session_owned`'
                + ' WHERE `daemon_id` = ? AND `session_id` NOT IN (?)',
                [daemonId, aliveCids]
            );

            // 同步自动审批的会话白名单，避免已删会话继续留在内存里
            permissionAutoApprove.forgetSessions(daemonId, aliveCids);
        } catch (e) {
            log.warn(`[AI] 清理会话审批记录失败: ${e.message}`);
        }
    }

    // 取当前用户的运行时（含有效 token）
    //
    // 会话必须落在**某个已就绪的工作区**上：daemon 与目录都来自该工作区的绑定行，
    // token 也挂在同一行。不传 workspace_agent_id 时默认用预置工作区，
    // 这样"没指定"仍然能工作，但不再有独立的"默认运行时"概念。
    async function requireRuntime(req, res) {
        const currentUser = getCurrentUser(req);
        // 工号是 userid；name 是显示名
        const employeeId = currentUser?.userid || currentUser?.name || currentUser?.username;
        if (!employeeId) {
            res.status(401).json({ error: '未获取到用户工号' });
            return null;
        }
        const empId = String(employeeId);
        const rawWaId = req.query.workspace_agent_id || (req.body && req.body.workspace_agent_id);
        let waId = rawWaId ? Number(rawWaId) : null;
        if (!waId) {
            const builtin = await workspaceAgent.getBuiltinTemplate();
            waId = builtin ? Number(builtin.id) : null;
        }
        if (!waId) {
            res.status(412).json({ error: '预置工作区尚未创建', status: 'workspace_not_ready' });
            return null;
        }
        const chosen = await workspaceAgent.getMyRuntime(waId, empId);
        if (!chosen || chosen.init_status !== 'ok' || !chosen.workspace_id || !chosen.daemon_id) {
            res.status(412).json({
                error: '该工作区在你的执行机上尚未初始化，请先在设置页初始化',
                status: 'workspace_not_ready',
            });
            return null;
        }
        const base = await shenma.getValidToken(dbPool, empId);
        if (!base || !base.token) {
            res.status(412).json({ error: '该用户尚无可用 token，请先在设置页完成 csc 初始化', status: 'unbound' });
            return null;
        }
        const runtime = {
            actor: empId, token: base.token,
            baseUrl: base.baseUrl,
            daemonId: chosen.daemon_id,
            row: {
                workspace_id: chosen.workspace_id,
                workspace_path: chosen.workspace_path,
                workspace_name: chosen.workspace_name,
                cloud_ip: chosen.cloud_ip,
                device_id: chosen.device_id,
                daemon_id: chosen.daemon_id,
                workspace_agent_id: waId,
            },
        };
        if (req.productCode) {
            const cid = req.params.cid || (req.path.endsWith('/events') ? req.query.session_id : null);
            if ((req.path.endsWith('/events') && (typeof cid !== 'string' || !cid))
                || (cid && !await allowedConversation(runtime, req.productCode, cid))) {
                res.status(404).json({error:'当前产品没有该会话'});
                return null;
            }
        }
        return runtime;
    }

    // 列会话：按当前运行时的工作空间目录过滤
    // 设备上的 /api/v1/conversations 返回该设备全部目录的会话，且只认 ?directory= 这一个参数
    // （?workspace_id / ?workspace / 相关请求头都无效，已实测）。目录取自运行时绑定，不采信前端传参。
    router.get('/api/ai/sessions', async (req, res) => {
        try {
            const vt = await requireRuntime(req, res);
            if (!vt) return;
            const dirPath = (vt.row && vt.row.workspace_path) || '';
            const subPath = dirPath
                ? `/api/v1/conversations?directory=${encodeURIComponent(dirPath)}`
                : '/api/v1/conversations';
            const r = await proxyToDevice(vt.daemonId, subPath, { token: vt.token, base_url: vt.baseUrl });
            if (r.status !== 200) {
                const f = deviceFailure(r, vt, '获取会话列表失败');
                return res.status(f.status).json(f.body);
            }
            if (req.productCode) {
                const list = scope.visibleSessions(toSessionArray(r.json), await evidence(vt), req.productCode);
                return res.json({conversations:list, directory:dirPath || null});
            }
            res.json(Object.assign({}, r.json, { directory: dirPath || null }));
        } catch (err) {
            log.warn(`列会话失败: ${err.message}`);
            res.status(500).json({ error: err.message });
        }
    });

    // codex 连接状态 + 主动恢复。
    //
    // 连接断开时 thread/list 会降级成 200（只返回 live threads），列表接口本身
    // 看不出问题，只是历史会话变少。页面进入时调这里探一次真实 app-server；
    // 恢复是分钟级操作，这里立即返回 { alive, recovering } 让页面展示进度并
    // 自行轮询，不阻塞任何会话请求。
    router.get('/api/ai/sessions/codex-status', async (req, res) => {
        try {
            const vt = await requireRuntime(req, res);
            if (!vt) return;
            const status = await codexRecovery.probeAndRecover(
                vt.daemonId,
                () => probeCodex(vt.daemonId, { token: vt.token, base_url: vt.baseUrl })
            );
            res.json(status);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // agent / 模型列表
    router.get('/api/ai/sessions/agents', async (req, res) => {
        try {
            const vt = await requireRuntime(req, res);
            if (!vt) return;
            const r = await proxyToDevice(vt.daemonId, '/api/v1/agents', { token: vt.token, base_url: vt.baseUrl });
            if (r.status !== 200) {
                const f = deviceFailure(r, vt, '获取 agent 列表失败');
                return res.status(f.status).json(f.body);
            }
            res.json(r.json);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // 建会话：目录一律由服务端按运行时绑定注入，不信前端传的值。
    // 缺了这个参数，会话会落到设备默认目录，之后按目录过滤就看不到自己刚建的会话。
    //
    // task_id 可选：巡检下发时带上，会话建成就把 id 挂到那条巡检记录上，
    // 列表「AI会话」列才能直接跳到原会话。写库放在这里而不是让前端回填——
    // 后端本来就拿到了设备返回的会话 id，不存在"前端拿到又丢掉"的窗口。
    router.post('/api/ai/sessions', async (req, res) => {
        try {
            const vt = await requireRuntime(req, res);
            if (!vt) return;
            const body = Object.assign({}, req.body || {});
            const taskId = typeof body.task_id === 'string' ? body.task_id.trim() : '';
            if (req.productCode) {
                if (taskId && !await scope.taskInProduct(dbPool,taskId,req.productCode)) return res.status(404).json({error:'当前产品没有该任务'});
                const parent = body.parentID || body.parent_id;
                if (parent && !await allowedConversation(vt,req.productCode,parent)) return res.status(404).json({error:'当前产品没有该父会话'});
            }
            delete body.task_id; // 不转发给设备，设备不认识这个字段
            // title 也不转发（设备建会话时忽略它），建完用 PATCH 单独设置，见下
            const dirPath = (vt.row && vt.row.workspace_path) || '';
            if (dirPath) body.directory = dirPath;
            else delete body.directory;
            const r = await proxyToDevice(vt.daemonId, '/api/v1/conversations', {
                method: 'POST', token: vt.token, base_url: vt.baseUrl, body
            });
            if (r.status !== 200 && r.status !== 201) {
                const f = deviceFailure(r, vt, '创建会话失败');
                return res.status(f.status).json(f.body);
            }
            const created = r.json || {};
            const cid = created.id || created.session_id || created.cid;
            await scope.recordSession(dbPool, vt.actor, 'device:' + vt.daemonId, cid, req.productCode);
            // 巡检会话按「环境 + 时间」命名，便于在会话列表里区分是哪次巡检。
            // 设备建会话时不接受 title（实测传了也被忽略，仍生成 "New session - ..."），
            // 只能建完再 PATCH 改名；改名不动会话状态，失败也不影响巡检本身。
            const wantTitle = typeof body.title === 'string' ? body.title.trim() : '';
            delete body.title;
            if (cid && wantTitle) {
                try {
                    const t = await proxyToDevice(vt.daemonId,
                        `/api/v1/conversations/${encodeURIComponent(cid)}`,
                        { method: 'PATCH', token: vt.token, base_url: vt.baseUrl, body: { title: wantTitle } });
                    if (t.status !== 200) {
                        log.warn(`[AISession] 会话 ${cid} 改名失败 HTTP ${t.status}，保留设备默认标题`);
                    }
                } catch (e) {
                    log.warn(`[AISession] 会话 ${cid} 改名异常: ${e.message}`);
                }
            }
            if (taskId && cid) {
                try {
                    // 连同 daemon / 工号一起写回：后台任务（看门狗）据此直连会话，
                    // 不需要再靠环境反查维护人，也不会因旧记录缺字段轮询失败直到超时。
                    const [upd] = await dbPool.query(
                        `UPDATE testclaw_results_new
                            SET codex_thread_id = COALESCE(codex_thread_id, ?),
                                codex_daemon_id = ?, codex_employee_id = ?
                          WHERE result_id = ?` + (req.productCode ? ' AND platform_product_code=?' : ''),
                        req.productCode
                            ? [String(cid), vt.daemonId, vt.actor, taskId, req.productCode]
                            : [String(cid), vt.daemonId, vt.actor, taskId]);
                    if (upd.affectedRows === 0) {
                        log.warn(`[AISession] 会话 ${cid} 未挂到巡检记录：task_id=${taskId} 不存在`);
                    }
                } catch (e) {
                    // 挂不上只影响列表里的会话链接，不能让已建好的会话凭空失败
                    log.warn(`[AISession] 回写会话信息失败: task_id=${taskId}, ${e.message}`);
                }
            }
            res.json(created);
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // 读消息（前端轮询）
    //
    // 透传分页参数：设备侧 /messages 支持 ?limit=N 取最新 N 条、
    // ?before=<messageId> 取该条之前的更早内容。两者都是白名单透传，
    // 不做任何本地解析——分页语义由设备侧负责，平台只转发。
    // 都不传时行为与以前完全一致（整段返回）。
    router.get('/api/ai/sessions/:cid/messages', async (req, res) => {
        try {
            const vt = await requireRuntime(req, res);
            if (!vt) return;
            const qs = new URLSearchParams();
            const limit = Number(req.query.limit);
            if (Number.isFinite(limit) && limit > 0) qs.set('limit', String(Math.min(Math.floor(limit), 500)));
            const before = typeof req.query.before === 'string' ? req.query.before.trim() : '';
            if (before) qs.set('before', before);
            const suffix = qs.toString() ? `?${qs.toString()}` : '';
            const r = await proxyToDevice(vt.daemonId, `/api/v1/conversations/${encodeURIComponent(req.params.cid)}/messages${suffix}`, {
                token: vt.token, base_url: vt.baseUrl
            });
            if (r.status !== 200) {
                const f = deviceFailure(r, vt, '获取消息失败');
                return res.status(f.status).json(f.body);
            }
            // 设备返回的是消息数组。以前 Object.assign({}, 数组) 会把它摊成 {"0":..,"1":..}
            // 这种对象——前端能兜住，但数组语义丢了。数组就原样返回。
            if (Array.isArray(r.json)) return res.json(r.json);
            res.json(Object.assign({}, r.json, r.codexRecovered ? { codex_recovered: true } : {}));
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // 当前会话的权限审批记录（平台自动接收权限时落库；随会话删除级联清理）
    router.get('/api/ai/sessions/:cid/permissions', async (req, res) => {
        try {
            const vt = await requireRuntime(req, res);
            if (!vt) return;
            const [rows] = await dbPool.query(
                'SELECT `permission_id`, `asked_at`, `daemon_id`, `tool`, `command`, `decision`, `source`'
                + ' FROM `ops_ai_session_permission` WHERE `session_id` = ?' + (req.productCode ? ' AND daemon_id=?' : '')
                + ' ORDER BY `asked_at` DESC, `id` DESC LIMIT 200',
                req.productCode ? [req.params.cid, vt.daemonId] : [req.params.cid]
            );
            res.json({ permissions: rows });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // 发消息
    router.post('/api/ai/sessions/:cid/prompt', async (req, res) => {
        try {
            const vt = await requireRuntime(req, res);
            if (!vt) return;
            const body = req.body || {};
            // 会话还在跑上一轮时不要发：设备会接受这次投递，代价是打断旧 turn。
            // 页面一直靠 SSE 的 session.status 猜忙闲，没收到事件就以为空闲，
            // 结果点了发送看着像成功，实际上把上一轮冲掉了。这里以设备为准。
            const busy = await conversationBusy(vt.daemonId, req.params.cid,
                { token: vt.token, base_url: vt.baseUrl });
            if (busy.ok && busy.busy) {
                return res.status(409).json({
                    error: '会话正在执行上一轮，消息没有发送。等它停下来再发，否则会打断当前这轮；'
                        + '若确实需要中断，请到 shenma.sangfor.com.cn 处理。',
                    code: 'THREAD_BUSY', state: busy.state,
                    hint: 'shenma.sangfor.com.cn',
                });
            }
            const r = await proxyToDevice(vt.daemonId, `/api/v1/conversations/${encodeURIComponent(req.params.cid)}/prompt/async`, {
                method: 'POST', token: vt.token, base_url: vt.baseUrl, body
            });
            if (r.status !== 200 && r.status !== 202) {
                const f = deviceFailure(r, vt, '发送失败');
                return res.status(f.status).json(f.body);
            }
            // codex_recovered：这次发送触发过自动恢复（执行机 agent 被重启过），
            // 页面据此提示用户"上一轮可能中断"，而不是只看到消息晚到几秒。
            res.json(Object.assign({}, r.json || { accepted: true }, r.codexRecovered ? { codex_recovered: true } : {}));
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // 删会话：直接删设备上的会话，工作流 web 上同步消失（同一份数据，不是两份）。
    // 实测 DELETE /api/v1/conversations/:id 返回 { ok:true, data:{ deleted:true, id } }，
    // 删除后列表里不再出现。
    /**
     * 批量删除会话
     * POST /api/ai/sessions/batch-delete
     * Body: { cids: string[], include_children?: boolean }   include_children 默认 true
     *
     * 父子语义（这是这个接口存在的理由）：
     *   - 选中父会话 → 连同它下面所有层级的子会话一起删
     *   - 选中子会话 → 只删它自己，父会话不受影响
     *
     * 为什么必须由平台自己展开子会话，而不是指望设备级联删除：
     * 设备的 DELETE /api/v1/conversations/:cid 只删指定那一条，实测不会带走
     * 子会话（子会话的 parentID 随后指向一个不存在的会话，前端会把它们
     * 当成孤立会话平铺到顶层——看起来就像"删了父会话，子会话全冒出来了"）。
     *
     * 单条删除的"必须确认真删掉"语义沿用 DELETE /api/ai/sessions/:cid：
     * 设备回 not found 时不能当成功了，要再列一次确认。这里同理，只是逐条做。
     */
    router.post('/api/ai/sessions/batch-delete', async (req, res) => {
        try {
            const raw = req.body && req.body.cids;
            if (!Array.isArray(raw) || raw.length === 0) {
                return res.status(400).json({ error: 'cids 必须是非空数组' });
            }
            const includeChildren = req.body.include_children !== false;
            const wanted = [...new Set(raw.map(c => String(c || '').trim()).filter(Boolean))];
            if (wanted.length === 0) {
                return res.status(400).json({ error: 'cids 里没有有效的会话 id' });
            }

            const vt = await requireRuntime(req, res);
            if (!vt) return;

            const dirPath = (vt.row && vt.row.workspace_path) || '';
            const listPath = dirPath
                ? `/api/v1/conversations?directory=${encodeURIComponent(dirPath)}`
                : '/api/v1/conversations';

            let sessions = [];
            try {
                const list = await proxyToDevice(vt.daemonId, listPath, { token: vt.token, base_url: vt.baseUrl });
                sessions = toSessionArray(list.json);
            } catch (err) {
                return res.status(502).json({
                    error: `读取会话列表失败，无法确定子会话范围: ${err.message}`,
                    code: 'LIST_FAILED',
                });
            }

            if (req.productCode) {
                sessions = scope.visibleSessions(sessions, await evidence(vt), req.productCode);
                const visible = new Set(sessions.map(cidOf));
                if (wanted.some(id => !visible.has(id))) return res.status(404).json({error:'当前产品没有所选会话'});
            }

            // 会话 id 与父级指向的字段名在设备上有两种写法，统一取
            const parentOf = (s) => String((s && (s.parentID || s.parent_id)) || '');

            // 父 → 直接子。只认列表里真实存在的父级，和历史上前端的处理一致。
            const childrenMap = new Map();
            const known = new Set();
            for (const s of sessions) {
                const cid = cidOf(s);
                if (!cid) continue;
                known.add(cid);
            }
            for (const s of sessions) {
                const cid = cidOf(s);
                const p = parentOf(s);
                if (!cid || !p || p === cid || !known.has(p)) continue;
                if (!childrenMap.has(p)) childrenMap.set(p, []);
                childrenMap.get(p).push(cid);
            }

            // 展开：父会话递归带上所有后代；子会话只删自己。
            // 用显式队列而不是递归，避免异常数据里 parentID 成环时把进程打爆。
            // 顺便记下每个会话的层级，删除顺序按层级从深到浅。
            const depthOf = new Map();
            const queue = wanted.map(cid => ({ cid, depth: 0 }));
            while (queue.length) {
                const { cid, depth } = queue.shift();
                if (!cid || depthOf.has(cid)) continue;
                if (!known.has(cid)) continue; // 列表里没有的交给下面逐条删除去报
                depthOf.set(cid, depth);
                if (includeChildren) {
                    for (const child of (childrenMap.get(cid) || [])) {
                        if (!depthOf.has(child)) queue.push({ cid: child, depth: depth + 1 });
                    }
                }
            }
            // 用户显式选中但列表里没列出来的，也尝试删（可能刚创建，列表还没刷到）
            for (const cid of wanted) if (!depthOf.has(cid)) depthOf.set(cid, 0);

            const targets = new Set(depthOf.keys());
            const deleted = [];
            const failed = [];
            // 先删子再删父：万一设备将来改成级联删除，也不会因为父先没了导致子删除报错
            const order = [...targets].sort((a, b) => (depthOf.get(b) || 0) - (depthOf.get(a) || 0));

            for (const cid of order) {
                try {
                    const r = await proxyToDevice(vt.daemonId, `/api/v1/conversations/${encodeURIComponent(cid)}`, {
                        method: 'DELETE', token: vt.token, base_url: vt.baseUrl,
                    });
                    if (r.codexBridgeDown) {
                        failed.push({ cid, error: '执行机桥接读取被中断，请稍后重试' });
                        continue;
                    }
                    if (r.status === 200) { deleted.push(cid); continue; }

                    // not found 不能当成功——和单条删除同一套判断
                    const body = r.json || {};
                    const detailText = [
                        body.error && body.error.message,
                        body.message,
                        body.detail,
                        typeof r.text === 'string' ? r.text : '',
                    ].filter(x => typeof x === 'string').join('\n');
                    if (r.status === 404 || /not found/i.test(detailText)) {
                        // 以列表为准复核：真没了才算删掉
                        let stillThere = true;
                        try {
                            const again = await proxyToDevice(vt.daemonId, '/api/v1/conversations', {
                                token: vt.token, base_url: vt.baseUrl,
                            });
                            const convs = toSessionArray(again.json);
                            stillThere = convs.some(c => cidOf(c) === cid);
                        } catch (e) {
                            stillThere = true; // 查不清就当还在，绝不谎报
                        }
                        if (stillThere) {
                            const why = deleteFailureError(r.status, body, r.text);
                            failed.push({ cid, status: r.status, error: `删除未生效，会话仍存在；${why}` });
                        }
                        else deleted.push(cid);
                        continue;
                    }
                    failed.push({
                        cid,
                        status: r.status,
                        error: deleteFailureError(r.status, body, r.text),
                    });
                } catch (err) {
                    failed.push({ cid, error: err.message });
                }
            }

            const alive = [...known].filter(id => !deleted.includes(id));
            await purgePermissionRecords(deleted, vt.daemonId, alive, req.productCode);
            log.info(`[批量删除会话] 请求 ${wanted.length} 个，展开后 ${targets.size} 个，`
                + `成功 ${deleted.length}，失败 ${failed.length}`);
            res.json({
                success: failed.length === 0,
                requested: wanted.length,
                expanded: targets.size,
                deleted,
                failed,
            });
        } catch (err) {
            log.error(`[批量删除会话] ${err.message}`);
            res.status(500).json({ error: err.message });
        }
    });

    router.delete('/api/ai/sessions/:cid', async (req, res) => {
        try {
            const vt = await requireRuntime(req, res);
            if (!vt) return;
            const r = await proxyToDevice(vt.daemonId, `/api/v1/conversations/${encodeURIComponent(req.params.cid)}`, {
                method: 'DELETE', token: vt.token, base_url: vt.baseUrl
            });
            // 读循环被这条会话读挂时，设备回 503 且文案里常带
            // "conversation not found"——实际会话还在（刷新列表仍能看到），
            // 不能当成"已经删掉了"。平台已自动重启执行机，让用户稍后重试。
            if (r.codexBridgeDown) {
                return res.status(503).json({
                    error: '删除会话失败：该会话历史过大，执行机桥接读取时被中断（平台已自动重启执行机）。'
                        + '会话没有被删除；请稍后重试，或联系管理员直接在执行机上清理。',
                    code: 'CODEX_BRIDGE_DOWN',
                    detail: r.json || r.text,
                });
            }
            // 执行机掉线的 404 不是"会话不存在"，先单独识别，避免走后面的 notFound 分支
            const offline = deviceFailure(r, vt, '删除会话失败');
            if (offline.body.code === 'DEVICE_OFFLINE') {
                return res.status(offline.status).json(offline.body);
            }
            if (r.status === 200) {
                let alive;
                try {
                    const list = await proxyToDevice(vt.daemonId, '/api/v1/conversations', {
                        token: vt.token, base_url: vt.baseUrl,
                    });
                    alive = toSessionArray(list.json).map(cidOf).filter(Boolean);
                } catch (e) {
                    log.warn(`删除后扫描会话列表失败，跳过孤儿审批记录清理：${e.message}`);
                }
                await purgePermissionRecords([req.params.cid], vt.daemonId, alive, req.productCode);
                return res.json({ deleted: true, already_gone: false, id: req.params.cid });
            }
            // "not found" 不等于"已经删掉了"：执行机重启后旧会话不在内存里，
            // 删除接口会回 "codex: thread not found"，实际文件还在（列表里仍有），
            // 旧逻辑据此谎报删除成功，用户刷新后会话又回来了。
            // 必须用会话列表确认真没了，查不到就宁可报失败。
            const body = r.json || {};
            const detailText = [
                body.error && body.error.message,
                body.message,
                body.detail,
                typeof r.text === 'string' ? r.text : '',
            ].filter(x => typeof x === 'string').join('\n');
            const notFound = r.status === 404 || /not found/i.test(detailText);
            if (!notFound) {
                return res.status(r.status).json({
                    error: deleteFailureError(r.status, body, r.text),
                    code: 'DELETE_FAILED',
                    detail: r.json || r.text,
                });
            }

            let stillExists = false;
            let alive;
            try {
                const list = await proxyToDevice(vt.daemonId, '/api/v1/conversations', {
                    token: vt.token, base_url: vt.baseUrl,
                });
                const convs = toSessionArray(list.json);
                stillExists = convs.some(c => String(c.id) === req.params.cid);
                alive = convs.map(cidOf).filter(Boolean);
            } catch (err) {
                log.warn(`删除后确认会话是否仍存在失败（cid=${req.params.cid}）：${err.message}`);
                stillExists = true; // 查不清就当还在，绝不谎报已删除
            }
            if (stillExists) {
                return res.status(409).json({
                    error: '删除未生效：该会话仍存在。执行机重启后旧会话不在内存里，删除接口只认已加载的会话；'
                        + `请稍后重试，或联系管理员在执行机上直接清理。原因：${deleteFailureError(r.status, body, r.text)}`,
                    code: 'SESSION_NOT_REMOVED',
                    id: req.params.cid,
                });
            }
            await purgePermissionRecords([req.params.cid], vt.daemonId, alive, req.productCode);
            res.json({ deleted: true, already_gone: true, id: req.params.cid });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // 生成事件流（SSE 透传）
    //
    // 设备有真正的流式接口 /api/v1/events（Accept: text/event-stream），
    // 它不在 /openapi.json 的 37 个路径里，但实测可用。事件序列：
    //   server.connected → message.updated（新消息开始）→ message.part.updated（文本增量）
    //   → session.status{type:idle}（本轮结束）→ server.heartbeat（保活）
    // 前端据此实时追加文字，而不是轮询 + 假装逐字。
    router.get('/api/ai/sessions/events', async (req, res) => {
        let vt;
        try {
            vt = await requireRuntime(req, res);
            if (!vt) return;
        } catch (err) {
            return res.status(500).json({ error: err.message });
        }
        const cfg = loadShenmaConfig();
        const dirPath = (vt.row && vt.row.workspace_path) || '';
        const url = `${cfg.base_url}${cfg.device_proxy_prefix}/${vt.daemonId}/proxy/api/v1/events`
            + (dirPath ? `?directory=${encodeURIComponent(dirPath)}` : '');
        const headers = { 'Accept': 'text/event-stream', 'Authorization': `Bearer ${vt.token}` };
        if (dirPath) headers['x-workspace-directory'] = dirPath;

        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no'); // 让 nginx 不要缓冲
        res.flushHeaders();

        const controller = new AbortController();
        let closed = false;
        const cleanup = () => {
            if (closed) return;
            closed = true;
            controller.abort();
        };
        res.on('close', cleanup);

        try {
            const fetch = (await import('node-fetch')).default;
            const upstream = await fetch(url, { headers, signal: controller.signal });
            if (!upstream.ok) {
                const detail = await upstream.text().catch(() => '');
                res.write(`event: error\ndata: ${JSON.stringify({ status: upstream.status, detail: detail.slice(0, 300) })}\n\n`);
                return res.end();
            }
            const write = req.productCode ? scope.scopedStream(req.query.session_id, frame => res.write(frame))
                : chunk => res.write(chunk);
            upstream.body.on('data', chunk => {
                if (closed) return;
                try { write(chunk); } catch { cleanup(); res.end(); }
            });
            upstream.body.on('end', () => { res.end(); });
            upstream.body.on('error', (err) => {
                if (!closed) res.write(`event: error\ndata: ${JSON.stringify({ detail: err.message })}\n\n`);
                res.end();
            });
        } catch (err) {
            if (!closed) {
                res.write(`event: error\ndata: ${JSON.stringify({ detail: err.message })}\n\n`);
                res.end();
            }
        }
    });

    // 我的工作区绑定（含 shenma 跳转链接）。
    // 以前叫"运行时列表"并区分默认项；现在就是**我的绑定列表**，
    // 每一项都是一个具体工作区，不再有 is_default。
    router.get('/api/ai/sessions/runtime', async (req, res) => {
        try {
            const currentUser = getCurrentUser(req);
            const employeeId = currentUser?.userid || currentUser?.name || currentUser?.username;
            if (!employeeId) return res.status(401).json({ error: '未获取到用户工号' });
            const rows = await workspaceAgent.listMyRuntimeRows(String(employeeId));
            const list = rows.map(r => ({
                workspace_agent_id: r.workspace_agent_id,
                workspace_name: r.name,
                cloud_ip: r.cloud_ip,
                daemon_id: r.daemon_id,
                device_id: r.device_id,
                workspace_id: r.workspace_id,
                workspace_path: r.workspace_path,
                init_status: r.init_status,
                init_error: r.init_error,
                last_init_at: r.last_init_at,
                session_url: buildSessionUrl({
                    workspace_id: r.workspace_id,
                    device_id: r.device_id,
                    workspace_path: r.workspace_path,
                }, req.query.slug)
            }));
            res.json({ runtimes: list });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    /**
     * 我可选的工作区（CSC-Codex 会话按工作区切换用）。
     *
     * 只列**在我的执行机上已就绪**的工作区：没有 workspace_id / workspace_path 的
     * 绑定在 codex 那边定位不到目录，列出来也选不了。
     * 数据源是 ops_workspace_agent_runtime（一人一模板一行），所以一个人
     * 初始化了多个工作区时，这里能拿到全部。
     */
    router.get('/api/ai/sessions/workspaces', async (req, res) => {
        try {
            const currentUser = getCurrentUser(req);
            const employeeId = currentUser?.userid || currentUser?.name || currentUser?.username;
            if (!employeeId) return res.status(401).json({ error: '未获取到用户工号' });
            const list = await workspaceAgent.listReadyRuntimes(String(employeeId));
            res.json({ workspaces: list });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // 以下 4 条会话清理路由**逐字对齐生产** /root/workspace/ops-platform/Service/dfx_platform/ai_session.js。
    // 测试环境此前漏移植这 4 条，导致页面（Web_UI/pages/ai-chat.js）恒显示
    // “平台配置读取失败 / 保存失败 / 检查失败”，而 session_cleanup.getStatus、
    // session_residual.scan/clean、workspace_agent.setSessionRetention 三个实现都已存在、无人调用。

    // 每个人按自己的工作区设置会话保留天数；0 表示该工作区不自动清理。
    // 只能改自己的运行时，employee_id 一律取登录态，不信前端。
    router.post('/api/ai/sessions/workspace-retention', async (req, res) => {
        try {
            const currentUser = getCurrentUser(req);
            const employeeId = currentUser?.userid || currentUser?.name || currentUser?.username;
            if (!employeeId) return res.status(401).json({ error: '未获取到用户工号' });
            const workspaceAgentId = Number((req.body || {}).workspace_agent_id);
            const days = Number((req.body || {}).retention_days);
            if (!Number.isInteger(workspaceAgentId) || workspaceAgentId <= 0) {
                return res.status(400).json({ error: 'workspace_agent_id 不合法' });
            }
            if (!Number.isInteger(days) || days < 0 || days > 3650) {
                return res.status(400).json({ error: '保留天数必须是 0-3650 的整数' });
            }
            const ok = await workspaceAgent.setSessionRetention(
                String(employeeId), workspaceAgentId, days);
            if (!ok) return res.status(404).json({ error: '没有找到你的这个工作区' });
            res.json({
                success: true,
                data: { workspace_agent_id: workspaceAgentId, retention_days: days }
            });
        } catch (err) {
            res.status(500).json({ error: err.message });
        }
    });

    // 平台级自动清理配置（只读）：平台没有管理员角色，总配置只展示不修改。
    router.get('/api/ai/sessions/cleanup-status', async (req, res) => {
        const currentUser = getCurrentUser(req);
        const employeeId = currentUser?.userid || currentUser?.name || currentUser?.username;
        if (!employeeId) return res.status(401).json({ error: '未获取到用户工号' });
        try {
            res.json({ success: true, data: sessionCleanup.getStatus() });
        } catch (err) {
            log.error(`读取会话清理状态失败: ${err.message}`);
            res.status(500).json({ error: err.message });
        }
    });

    // 检查当前用户执行机上的残留会话：会话文件已不存在、绑定还在 active 的记录。
    // 只读，不改执行机数据；需要平台已存该用户的 CSC 凭据。
    router.get('/api/ai/sessions/residual', async (req, res) => {
        try {
            const currentUser = getCurrentUser(req);
            const employeeId = currentUser?.userid || currentUser?.name || currentUser?.username;
            if (!employeeId) return res.status(401).json({ error: '未获取到用户工号' });
            const r = await sessionResidual.scan(String(employeeId));
            if (!r.ok) {
                const status = r.code === 'NO_CREDENTIAL' || r.code === 'NO_RUNTIME' ? 412 : 502;
                return res.status(status).json({ error: r.message, code: r.code });
            }
            res.json({ success: true, data: r.data });
        } catch (err) {
            log.error(`残留会话检查异常: ${err.message}`);
            res.status(500).json({ error: err.message });
        }
    });

    // 清理残留会话：只释放已由执行机确认“无会话文件”的绑定，不删文件、不删行。
    router.post('/api/ai/sessions/residual/clean', async (req, res) => {
        try {
            const currentUser = getCurrentUser(req);
            const employeeId = currentUser?.userid || currentUser?.name || currentUser?.username;
            if (!employeeId) return res.status(401).json({ error: '未获取到用户工号' });
            const ids = Array.isArray((req.body || {}).session_ids) ? req.body.session_ids : null;
            if (!ids) return res.status(400).json({ error: 'session_ids 必须是数组' });
            const r = await sessionResidual.clean(String(employeeId), ids);
            if (!r.ok) {
                const status = r.code === 'BAD_IDS' ? 400
                    : (r.code === 'NO_CREDENTIAL' || r.code === 'NO_RUNTIME' ? 412 : 502);
                return res.status(status).json({ error: r.message, code: r.code });
            }
            res.json({ success: r.data.errors.length === 0, data: r.data });
        } catch (err) {
            log.error(`残留会话清理异常: ${err.message}`);
            res.status(500).json({ error: err.message });
        }
    });

    return router;
}

module.exports = { init, buildSessionUrl, proxyToDevice, conversationBusy, deviceFailure };
