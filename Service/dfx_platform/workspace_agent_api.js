/**
 * workspace_agent_api.js — 工作区 agent 接口
 *
 * 一行 = 一个工作区 = 一个 agent。没有"选 agent"或"绑定"的动作。
 *
 * 注意：这里**不再接受 cloud_ip 去建 shenma 工作空间**——那是
 * `POST /:id/init-runtime` 的职责，而且是两步：先定义、再初始化。
 */
const express = require('express');
const logger = require('../utils/logger');
const log = logger.createLogger('ai');
const { getCurrentUser } = require('../api_server/modules/auth');
const cfg = require('../../config');
const wa = require('./workspace_agent');
const skillSync = require('./skill_sync');
const skillDebug = require('./skill_debug');

let pool = null;

function init(dbPool) {
    pool = dbPool;
    wa.init(dbPool);
    // 预置模板：从 config/shenma.yaml seed 一条 is_builtin 的工作区（不可删）。
    // 启动时同步一次，失败只记日志，不影响服务。
    wa.seedBuiltin().catch(e => log.warn(`[工作区] 预置模板初始化失败: ${e.message}`));
    return router;
}

const router = express.Router();

function actor(req) {
    const u = getCurrentUser(req);
    if (!u) return null;
    // 工号是 userid；name/user_name 是显示名，不能当身份用
    const id = u.userid || u.name || u.username || null;
    // identity 保留 aTrust 原始字段（userid / username / group ...）：
    // 平台可暴露字段的取值函数按这套字段名读，只给归一化的 id/name 不够
    return {
        id: id != null ? String(id) : null,
        name: u.user_name || u.name || null,
        identity: u,
    };
}

function fail(res, e, fallback = 500) {
    const status = e.status || fallback;
    res.status(status).json({
        success: false,
        // message 给人看（已带可操作指引），code 给前端分支用（如 DEVICE_OFFLINE）
        error: e.message,
        code: e.code || undefined,
        errors: e.errors || undefined,
        detail: e.detail || undefined,
    });
}

/**
 * 标签筛选参数：支持 `?tags=a,b` / `?tags=a&tags=b` / body 里的数组。
 * 空 = 不筛（全部条目），这是"没选标签就看全部"的默认口径。
 */
function parseTagsParam(v) {
    if (v == null || v === '') return [];
    const list = Array.isArray(v) ? v : [v];
    return wa.normalizeTags(list.flatMap(x => String(x).split(',')));
}

/** 按标签收窄模板条目；ws 是 shapeTemplate 的输出（含 items）。 */
function scopedItems(ws, tags) {
    return wa.filterItemsByTags((ws && ws.items) || [], tags);
}


/**
 * GET /api/workspace-agents — 工作区模板列表（公共配置）
 *
 * 每条带 `my_runtime`：**当前用户**在它上面的执行机绑定状态。
 * `ready` 是"我能不能用"，不是"这个模板好不好"。
 */
router.get('/api/workspace-agents', async (req, res) => {
    try {
        const a = actor(req);
        const list = await wa.list(a && a.id);
        res.json({ success: true, workspace_agents: list });
    } catch (e) {
        log.error(`列工作区失败: ${e.message}`);
        res.status(500).json({ success: false, error: e.message });
    }
});

/** GET /api/workspace-agents/:id */
router.get('/api/workspace-agents/:id', async (req, res) => {
    try {
        const a = actor(req);
        const w = await wa.getById(Number(req.params.id), a && a.id);
        if (!w) return res.status(404).json({ success: false, error: '工作区不存在' });
        res.json({ success: true, workspace_agent: w });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

/**
 * POST /api/workspace-agents
 * body: { name, work_path, skills: [...], description? }
 *
 * 建工作区 = 建 agent。公共模板，**只落平台记录，不碰任何机器**。
 * 改/删只有创建人能做；预置模板谁都不能删改。
 */
router.post('/api/workspace-agents', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const b = req.body || {};
        const w = await wa.create({
            name: b.name, work_path: b.work_path,
            // items 是 [{slug,type,tags}]；老调用方仍可只传 skills
            skills: b.skills, items: b.items,
            description: b.description, created_by: a.id,
        });
        log.info(`[工作区] 新建 ${w.name} (path=${w.work_path}) skills=${w.skills.join(',')}`);
        res.json({ success: true, workspace_agent: w });
    } catch (e) {
        fail(res, e, 400);
    }
});

/** PUT /api/workspace-agents/:id */
router.put('/api/workspace-agents/:id', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const b = req.body || {};
        const w = await wa.update(Number(req.params.id), {
            name: b.name, work_path: b.work_path,
            skills: b.skills, items: b.items,
            description: b.description,
            // 传了才改；不传保持原样（避免只改名字时把映射清空）
            required_env_vars: b.required_env_vars,
            employeeId: a.id,
        });
        res.json({ success: true, workspace_agent: w });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * DELETE /api/workspace-agents/:id
 * 只删模板记录（连带所有人对它的运行时记录），不动机器上的 shenma 工作空间。
 * 预置模板 403；非创建人 403。
 */
router.delete('/api/workspace-agents/:id', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const ok = await wa.remove(Number(req.params.id), a.id);
        res.json({ success: ok });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * GET /api/workspace-agents/:id/users
 *
 * 谁在用这个模板（在它上面初始化过执行机的人）。删除前渲染警告用：
 * 删模板会连带删掉这些人的运行时绑定，不能让操作者盲删。
 */
router.get('/api/workspace-agents/:id/users', async (req, res) => {
    try {
        const a = actor(req);
        const w = await wa.getById(Number(req.params.id), a && a.id);
        if (!w) return res.status(404).json({ success: false, error: '工作区不存在' });
        const users = await wa.listUsers(Number(req.params.id));
        res.json({ success: true, users, can_modify: !!(a && wa.canModify(w, a.id)) });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * POST /api/workspace-agents/:id/init-runtime
 * body: { cloud_ip, cloud_password, upgrade? }
 *
 * 「🔗 初始化/刷新运行时绑定」——工作空间名与目录取自这条记录。
 * 顺序：探测工具链 → [upgrade] → agent 基线 → 工作区/设备 → 能力同步 → 注入 → 落库。
 */
router.post('/api/workspace-agents/:id/init-runtime', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const b = req.body || {};
        // 初始化写的是"我的执行机"这一段，不动公共模板
        const r = await wa.initRuntime(Number(req.params.id), {
            cloudIp: b.cloud_ip, cloudPassword: b.cloud_password,
            employeeId: a.id, employeeName: a.name,
            // 默认不查更新：执行机 auto-upgrade 已开，平台插手只会多一次网络等待
            upgrade: b.upgrade === true || b.upgrade === 'true' || b.upgrade === '1',
        });
        const payload = {
            success: r.ok,
            workspace_agent: r.workspace,
            workspace_dir_error: (r.result && r.result.workspaceDirError) || null,
            // 探测到的 codex / cs-cloud 版本，前端直接展示
            tools: r.tools || null,
            // agent 基线：执行机默认 agent 是不是 codex（不是则初始化直接失败）
            agent_baseline: r.baseline || null,
            upgrade: r.upgrade || null,
            // 能力部署：初始化时已把模板的能力组装到执行机。失败不影响绑定，
            // 但必须如实告知——否则"初始化成功"的工作区进去没有能力可用。
            capabilities: r.capabilities || null,
            capability_error: r.capabilityError || null,
            // 知识库 token 注入结果（不含 token 明文）：变量名 / 地址 / 是否注入成功
            knowledge_inject: r.knowledge || null,
        };
        if (!r.ok) {
            payload.error = 'INIT_FAILED';
            payload.detail = { status: r.result && r.result.status, error: r.result && r.result.error };
            return res.status(502).json(payload);
        }
        res.json(payload);
    } catch (e) {
        fail(res, e);
    }
});

/**
 * POST /api/workspace-agents/:id/sync-skills
 * body: { force?: boolean, cloud_ip?, cloud_password? }
 *
 * 把该工作区的技能组**同步到我的执行机**：SSH 过去执行 `cs-cloud skillhub`，
 * 读本机版本、装缺失或版本不符的。
 *
 * 目标机器与 agent 名取自"我在这个工作区上的绑定"（daemon 那台机器、
 * 模板名作为 agent），不信任前端传的 agent —— 否则能往任意 agent 装东西。
 * cloud_ip/cloud_password 可以覆盖，缺省用当前用户在 user_config 里存的 CSC 配置。
 *
 * 这是通用能力的调用方之一：逻辑在 skill_sync.js，运维下发前的自动同步走同一份。
 */
/**
 * 把"能不能同步、同步哪些、用什么凭据"这一段解析出来。
 * 两个入口（普通 POST 与 SSE 流式）共用，避免校验逻辑写两遍走偏。
 * @returns {Promise<{error?:{status:number,body:object}, ctx?:object}>}
 */
async function resolveSyncContext(req) {
    const a = actor(req);
    if (!a) return { error: { status: 401, body: { success: false, error: 'UNAUTHENTICATED' } } };
    const waId = Number(req.params.id);
    const b = req.body || {};

    const ws = await wa.getById(waId, a.id);
    if (!ws) return { error: { status: 404, body: { success: false, error: 'WORKSPACE_NOT_FOUND' } } };
    // 不校验模板属主：技能装到的是**调用者自己**那台执行机，模板没被改动。
    // 越权边界由下面的 getMyRuntime 划——只能看到并操作自己那条运行时记录，
    // 没有记录就是 412，所以套模板属主判断只会让用预置模板的人无法自助。

    const mine = await wa.getMyRuntime(waId, a.id);
    if (!mine || mine.init_status !== 'ok' || !mine.daemon_id) {
        return { error: { status: 412, body: { success: false, error: 'WORKSPACE_NOT_READY',
            message: '这个工作区在你的执行机上还没初始化' } } };
    }

    // 标签作用域：页面上多选的标签随请求带来；不传就是全部条目。
    // 状态查询、安装、调试都走同一个口径，避免"看到 3 个却装了 11 个"。
    const tags = parseTagsParam(b.tags !== undefined ? b.tags : req.query.tags);
    const items = scopedItems(ws, tags);
    const slugs = items.map(it => it.slug);
    const cred = await wa.getSshCredential(a.id);
    const cloudIp = b.cloud_ip || mine.cloud_ip || cred.cloud_ip;
    const password = b.cloud_password || cred.password;
    // 范围内没有条目时不需要凭据：本来就没有要装的东西
    if (items.length && !password) {
        return { error: { status: 412, body: { success: false, error: 'NO_CREDENTIAL',
            message: '没有可用的 SSH 凭据，请先在设置页填写 CSC 执行机密码' } } };
    }
    return { ctx: { actor: a, ws, items, slugs, tags, cloudIp, password, agent: b.agent, force: !!b.force } };
}

/**
 * POST /api/workspace-agents/:id/refresh-tools
 *
 * 只 SSH 探测 codex / cs-cloud 版本并写回本页，不重做工作区初始化、不动技能。
 * 执行机上的 codex 会被 daemon 自动升级，cs-cloud 也可能换版本；没有这个
 * 入口时页面上的版本会一直停在最后一次初始化的值。
 */
router.post('/api/workspace-agents/:id/refresh-tools', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const waId = Number(req.params.id);
        const ws = await wa.getById(waId, a.id);
        if (!ws) return res.status(404).json({ success: false, error: 'WORKSPACE_NOT_FOUND' });
        const mine = await wa.getMyRuntime(waId, a.id);
        if (!mine || mine.init_status !== 'ok' || !mine.daemon_id) {
            return res.status(412).json({
                success: false, error: 'WORKSPACE_NOT_READY',
                message: '这个工作区在你的执行机上还没初始化',
            });
        }
        const b = req.body || {};
        const cred = await wa.getSshCredential(a.id);
        const cloudIp = b.cloud_ip || mine.cloud_ip || cred.cloud_ip;
        const password = b.cloud_password || cred.password;
        if (!password) {
            return res.status(412).json({
                success: false, error: 'NO_CREDENTIAL',
                message: '没有可用的 SSH 凭据，请先在设置页填写执行机密码',
            });
        }
        const r = await wa.refreshRuntimeTools({
            employeeId: a.id, workspaceAgentId: waId, cloudIp, password,
        });
        if (!r.ok) {
            return res.status(502).json({
                success: false, error: r.error || 'PROBE_FAILED',
                message: '探测执行机工具链失败，检查机器是否可达、密码是否正确',
                tools: r.tools,
            });
        }
        log.info(`[工作区] 刷新执行机信息 employee=${a.id} ws=${ws.name} ip=${cloudIp} ` +
            `codex=${(r.tools.codex || {}).version || '-'} cs-cloud=${(r.tools.cs_cloud || {}).version || '-'}`);
        res.json({ success: true, tools: r.tools, updated: r.updated });
    } catch (e) {
        fail(res, e);
    }
});

router.post('/api/workspace-agents/:id/sync-skills', async (req, res) => {
    try {
        const resolved = await resolveSyncContext(req);
        if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);
        const { actor: a, ws, items, cloudIp, password, agent, force } = resolved.ctx;

        if (!items.length) {
            return res.json({ success: true, reason: 'NO_SKILLS', result: { changed: [], skipped: [] } });
        }

        // 与 hub 的最新版本对齐；拿不到 hub 版本时就只保证"已安装"
        const expected = await wa.expectedSkillVersions(items, a.id);
        const r = await skillSync.syncSkills({
            cloudIp, password,
            // agent 是执行机上的**后端类型**（csc/codex/dsh），由配置决定；
            // 工作区名只是模板标识，cs-cloud 不认它。
            agent,                   // 不传时 skill_sync 用配置默认值
            items,
            expected,
            force,
            // git 兜底需要 hub 登录态去查条目的 sourceRepoUrl；惰性获取，
            // 只有真的撞 429 才用得上
            hubProvider: () => wa.hubContext(a.id),
        });

        log.info(`[工作区] 同步技能 employee=${a.id} ws=${ws.name} force=${force} ok=${r.ok} ` +
            `installed=${(r.installed || []).join(',') || '-'} skipped=${(r.skipped || []).join(',') || '-'}` +
            (r.ok ? '' : ` err=${r.error}`));

        if (!r.ok) {
            return res.status(502).json({
                success: false,
                error: r.error || 'SYNC_FAILED',
                message: syncErrorMessage(r),
                result: r,   // 已装/未装都带上，页面据此展示部分成功
            });
        }
        res.json({ success: true, result: r });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * GET /api/workspace-agents/:id/sync-skills/stream?force=1&agent=codex
 *
 * 与 POST /sync-skills 做同一件事，但**边做边报进度**。一个技能装几十秒
 * （大技能要逐个下载几百个资产，还会撞 429 退避），只给最终响应的话页面
 * 只能盯着"更新中…"干等，不知道卡在哪一步、还剩几个。
 *
 * 事件（SSE）：
 *   event: progress  data: { phase, message, slug?, index?, done?, total?, attempt? }
 *   event: done      data: { ok, result?, error?, message? }
 *
 * 用 GET 是因为 `EventSource` 只支持 GET，页面直接 new EventSource 即可。
 * 凭据一律用服务端存的，**不接受 URL 传密码**——query 会进访问日志。
 */
router.get('/api/workspace-agents/:id/sync-skills/stream', async (req, res) => {
    let ctx;
    try {
        // 从 query 补齐 body，复用同一套校验
        req.body = {
            force: req.query.force === '1' || req.query.force === 'true',
            agent: req.query.agent,
            tags: req.query.tags,
        };
        const resolved = await resolveSyncContext(req);
        if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);
        ctx = resolved.ctx;
    } catch (e) {
        return fail(res, e);
    }

    const { actor: a, ws, items, cloudIp, password, agent, force } = ctx;

    // 必须关掉全局 gzip：`compression()` 会把响应攒够一定字节才吐，
    // 而 SSE 是"小事件 + 长时间间隔"，缓冲区永远填不满，结果客户端一个字节
    // 都收不到——页面上就是一直停在"连接执行机…"，直到流结束才一次性到达。
    // 这里显式把 Content-Encoding 设为 identity，让 compression 直接放行。
    res.setHeader('Content-Encoding', 'identity');
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let closed = false;
    const send = (event, data) => {
        if (closed || res.writableEnded) return;
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    // 心跳：大技能下载中途可能几分钟没有事件，防止反代掐断
    const ping = setInterval(() => {
        if (!closed && !res.writableEnded) res.write(': ping\n\n');
    }, 15000);
    // 心跳不该拖住进程退出（测试里尤其明显：整个流跑完定时器还在）
    if (typeof ping.unref === 'function') ping.unref();

    const finish = (payload) => {
        clearInterval(ping);
        send('done', payload);
        if (!closed && !res.writableEnded) res.end();
    };

    req.on('close', () => {
        // 客户端断开时**不中止**远端安装：装了一半的技能让它装完，
        // 否则下次还得从头下载，反而更容易再撞 429。
        closed = true;
        clearInterval(ping);
    });

    try {
        if (!items.length) {
            return finish({ ok: true, reason: 'NO_SKILLS', result: { changed: [], skipped: [] } });
        }

        send('progress', { phase: 'prepare', message: '获取 hub 上的最新版本…' });
        const expected = await wa.expectedSkillVersions(items, a.id);
        const found = Object.keys(expected).length;
        send('progress', {
            phase: 'prepare',
            message: (found ? `已取到 ${found} 个条目的 hub 版本` : '未取到 hub 版本，只比对"是否已安装"')
                + (force ? '；将强制覆盖已是最新的条目' : ''),
        });

        const r = await skillSync.syncSkills({
            cloudIp, password, agent, items, expected, force,
            hubProvider: () => wa.hubContext(a.id),
            onProgress: ev => send('progress', ev),
        });

        log.info(`[工作区] 流式同步 employee=${a.id} ws=${ws.name} force=${force} ok=${r.ok} ` +
            `installed=${(r.installed || []).join(',') || '-'} skipped=${(r.skipped || []).join(',') || '-'}` +
            (r.ok ? '' : ` err=${r.error}`));

        if (!r.ok) {
            return finish({
                ok: false, error: r.error || 'SYNC_FAILED',
                message: syncErrorMessage(r), result: r,
            });
        }
        finish({ ok: true, result: r });
    } catch (e) {
        log.error(`[工作区] 流式同步异常: ${e.message}`);
        finish({ ok: false, error: 'SYNC_EXCEPTION', message: e.message });
    }
});

// ==================== 能力自动更新 ====================

function autoUpdateView(mine) {
    const c = cfg.loadWorkspaceAutoUpdateConfig();
    return {
        enabled: !!(mine && mine.auto_update_enabled),
        interval_hours: mine && mine.auto_update_interval_hours != null
            ? Number(mine.auto_update_interval_hours)
            : c.default_interval_hours,
        // 页面 / 手动更新 / 自动更新共用的场景选择（空 = 全部）
        scope_tags: (mine && Array.isArray(mine.scope_tags)) ? mine.scope_tags : [],
        scope_tags_configured: !!(mine && mine.scope_tags_configured),
        last_at: (mine && mine.auto_update_last_at) || null,
        last_status: (mine && mine.auto_update_last_status) || null,
        last_error: (mine && mine.auto_update_last_error) || null,
    };
}

function autoUpdateLimits() {
    const c = cfg.loadWorkspaceAutoUpdateConfig();
    return {
        min_interval_hours: c.min_interval_hours,
        max_interval_hours: c.max_interval_hours,
        default_interval_hours: c.default_interval_hours,
    };
}

/**
 * 尽力读一次执行机的调试状态。读不到不抛错，返回 checked=false，
 * 让调用方自己决定是拒绝还是提示；真正兜底在自动任务里（读不到就跳过）。
 */
async function probeDebugState(items, mine, employeeId) {
    if (!mine || mine.init_status !== 'ok' || !mine.daemon_id) {
        return { checked: false, active: null, branches: {}, error: 'WORKSPACE_NOT_READY' };
    }
    const cred = await wa.getSshCredential(employeeId);
    const cloudIp = mine.cloud_ip || (cred && cred.cloud_ip);
    const password = cred && cred.password;
    if (!cloudIp || !password) {
        return { checked: false, active: null, branches: {}, error: 'NO_CREDENTIAL' };
    }
    try {
        const st = await skillDebug.readDebugState(cloudIp, password, items || []);
        const branches = (st && st.states) || {};
        return { checked: true, active: Object.keys(branches).length > 0, branches };
    } catch (e) {
        return { checked: false, active: null, branches: {}, error: e.message };
    }
}

/** 请求里的场景标签：缺省返回 undefined（保持原范围），非法返回 null。 */
function normalizeScopeInput(raw) {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw)) return null;
    if (raw.length > 100) return null;
    const out = [];
    for (const t of raw) {
        if (typeof t !== 'string') return null;
        const v = t.trim();
        if (!v) continue;
        if (v.length > 64) return null;
        if (!out.includes(v)) out.push(v);
    }
    return out;
}

/**
 * GET /api/workspace-agents/:id/auto-update
 *
 * 自动更新配置 + 当前调试状态 + 页面可用的间隔范围。
 * 调试状态是只读探测，失败不影响配置读取。
 */
router.get('/api/workspace-agents/:id/auto-update', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const waId = Number(req.params.id);
        const ws = await wa.getById(waId, a.id);
        if (!ws) return res.status(404).json({ success: false, error: 'WORKSPACE_NOT_FOUND' });
        const mine = await wa.getMyRuntime(waId, a.id);
        const scope = (mine && mine.scope_tags) || [];
        const scoped = wa.filterItemsByTags(ws.items || [], scope);
        const debug = await probeDebugState(scoped, mine, a.id);
        res.json({
            success: true,
            auto_update: autoUpdateView(mine),
            debug,
            limits: autoUpdateLimits(),
            // 把“当前范围实际会同步哪些能力”直接给页面，避免用户对着标签猜
            resolved_items: scoped.map(it => ({
                slug: it.slug,
                type: it.type || 'skill',
                tags: Array.isArray(it.tags) ? it.tags : [],
            })),
        });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * PUT /api/workspace-agents/:id/auto-update
 * body: { enabled, interval_hours }
 *
 * 同步范围是独立的一份配置（PUT .../scope-tags），这里不再传 tags。
 * 开启前检查运行时就绪 + 调试标记（只看当前范围要同步的条目）。
 * 调试状态读取失败不阻止保存（自动任务每轮会再查，读不到就跳过），
 * 但要在响应里明确告知。
 */
router.put('/api/workspace-agents/:id/auto-update', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const waId = Number(req.params.id);
        const ws = await wa.getById(waId, a.id);
        if (!ws) return res.status(404).json({ success: false, error: 'WORKSPACE_NOT_FOUND' });

        const c = cfg.loadWorkspaceAutoUpdateConfig();
        const b = req.body || {};
        const enabled = b.enabled === true || b.enabled === 'true'
            || b.enabled === 1 || b.enabled === '1';
        const rawInterval = b.interval_hours == null ? null : Number(b.interval_hours);
        if (rawInterval != null && (!Number.isInteger(rawInterval)
            || rawInterval < c.min_interval_hours || rawInterval > c.max_interval_hours)) {
            return res.status(400).json({
                success: false, error: 'INVALID_INTERVAL',
                message: `间隔必须是 ${c.min_interval_hours}–${c.max_interval_hours} 的整数小时`,
            });
        }
        const mine = await wa.getMyRuntime(waId, a.id);
        let warning = null;
        if (enabled) {
            if (!mine || mine.init_status !== 'ok' || !mine.daemon_id) {
                return res.status(412).json({
                    success: false, error: 'WORKSPACE_NOT_READY',
                    message: '这个工作区在你的执行机上还没初始化',
                });
            }
            const cred = await wa.getSshCredential(a.id);
            const cloudIp = mine.cloud_ip || (cred && cred.cloud_ip);
            const password = cred && cred.password;
            if (!cloudIp || !password) {
                return res.status(412).json({
                    success: false, error: 'NO_CREDENTIAL',
                    message: '没有可用的 SSH 凭据，请先在设置页填写 CSC 执行机密码',
                });
            }
            const scopeTags = (mine && mine.scope_tags) || [];
            const debug = await probeDebugState(
                wa.filterItemsByTags(ws.items || [], scopeTags), mine, a.id);
            if (debug.checked && debug.active) {
                return res.status(409).json({
                    success: false, error: 'DEBUG_MODE_ACTIVE',
                    message: '执行机上有正在调试的分支，先恢复正式版再开启自动更新',
                    branches: debug.branches,
                });
            }
            if (!debug.checked) warning = '无法确认调试状态，自动任务会跳过';
        }

        const interval = rawInterval == null
            ? autoUpdateView(mine).interval_hours
            : rawInterval;
        const ok = await wa.setAutoUpdate(a.id, waId, { enabled, interval_hours: interval });
        if (!ok) {
            return res.status(412).json({
                success: false, error: 'WORKSPACE_NOT_READY',
                message: '这台机器还没有初始化，先初始化再配置自动更新',
            });
        }
        const updated = await wa.getMyRuntime(waId, a.id);
        log.info(`[工作区] 自动更新 employee=${a.id} ws=${ws.name} enabled=${enabled} `
            + `interval=${interval}h`);
        res.json({
            success: true,
            auto_update: autoUpdateView(updated),
            limits: autoUpdateLimits(),
            warning,
        });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * PUT /api/workspace-agents/:id/scope-tags
 * body: { tags: string[] }
 *
 * 「能力使用场景」的唯一写入口：页面 chips、手动更新、自动更新共用。
 * 显式空数组 = 全部（存 '[]'），与从未配置（NULL）区分。
 * 没有运行时返回 412，前端提示。
 */
router.put('/api/workspace-agents/:id/scope-tags', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const waId = Number(req.params.id);
        const ws = await wa.getById(waId, a.id);
        if (!ws) return res.status(404).json({ success: false, error: 'WORKSPACE_NOT_FOUND' });
        const tags = normalizeScopeInput((req.body || {}).tags);
        if (tags === null || tags === undefined) {
            return res.status(400).json({
                success: false, error: 'INVALID_SCOPE',
                message: 'tags 必须是字符串数组（最多 100 项，每项 ≤64 字符）',
            });
        }
        const ok = await wa.setScopeTags(a.id, waId, tags);
        if (!ok) {
            return res.status(412).json({
                success: false, error: 'WORKSPACE_NOT_READY',
                message: '这台机器还没有初始化，无法保存场景选择',
            });
        }
        res.json({ success: true, scope_tags: tags });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * 调试模式共用的前置解析：我是谁 → 模板 → 我那台执行机 → 凭据。
 *
 * 和 resolveSyncContext 的区别：这里**不读模板的技能组**，改由前端传 slugs。
 * 调试的语义是"临时把某几个技能换成某个分支"，跟模板里登记了哪些技能无关；
 * 但允许调试的技能仍然限定在模板技能组内——否则这个接口就成了"往执行机
 * 任意目录拉任意仓库"的通道。slug 会拼进远端路径和仓库地址，所以既要
 * 对白名单校验，也要保持白名单来自平台数据而不是请求体。
 */
async function resolveDebugContext(req) {
    const a = actor(req);
    if (!a) return { error: { status: 401, body: { success: false, error: 'UNAUTHENTICATED' } } };
    const waId = Number(req.params.id);
    const b = req.body || {};

    const ws = await wa.getById(waId, a.id);
    if (!ws) return { error: { status: 404, body: { success: false, error: 'WORKSPACE_NOT_FOUND' } } };

    // 调试同样受标签约束：页面当前的标签范围决定可以调哪些条目
    const tags = parseTagsParam(b.tags !== undefined ? b.tags : req.query.tags);
    const allowedItems = scopedItems(ws, tags);
    const allowed = allowedItems.map(it => it.slug);
    const wanted = Array.isArray(b.slugs) ? b.slugs.map(s => String(s || '').trim()).filter(Boolean) : [];
    const illegal = wanted.filter(s => !allowed.includes(s));
    if (illegal.length) {
        return { error: { status: 400, body: { success: false, error: 'SKILL_NOT_IN_WORKSPACE',
            message: `这些条目不在本工作区的技能组（或当前标签范围）里，不能调试：${illegal.join('、')}` } } };
    }
    const items = wanted.length
        ? allowedItems.filter(it => wanted.includes(it.slug))
        : allowedItems;
    const slugs = items.map(it => it.slug);

    const mine = await wa.getMyRuntime(waId, a.id);
    if (!mine || mine.init_status !== 'ok' || !mine.daemon_id) {
        return { error: { status: 412, body: { success: false, error: 'WORKSPACE_NOT_READY',
            message: '这个工作区在你的执行机上还没初始化' } } };
    }

    const cred = await wa.getSshCredential(a.id);
    const cloudIp = b.cloud_ip || mine.cloud_ip || cred.cloud_ip;
    const password = b.cloud_password || cred.password;
    if (!password) {
        return { error: { status: 412, body: { success: false, error: 'NO_CREDENTIAL',
            message: '没有可用的 SSH 凭据，请先在设置页填写 CSC 执行机密码' } } };
    }
    return {
        ctx: {
            actor: a, ws, mine, allowed, allowedItems, items, slugs, tags, cloudIp, password,
            branch: String(b.branch || '').trim(),
            agent: b.agent,
        },
    };
}

/**
 * GET /api/workspace-agents/:id/skills/debug?branch=<name>
 *
 * 两件事一起返回：当前哪些技能正跑调试分支（读标记文件），
 * 以及给定分支在各技能仓库里存不存在（git ls-remote）。
 * 页面每次打开调试面板都调它，所以必须是**只读且幂等**的。
 */
router.get('/api/workspace-agents/:id/skills/debug', async (req, res) => {
    try {
        req.body = { branch: req.query.branch, tags: req.query.tags };
        const resolved = await resolveDebugContext(req);
        if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);
        const { actor: a, allowedItems, items, cloudIp, password, branch, agent, tags } = resolved.ctx;

        const state = await skillDebug.readDebugState(cloudIp, password, allowedItems, agent);

        // 没填分支就只查调试状态，不白跑一遍 ls-remote
        let probe = { ok: true, results: [] };
        if (branch) {
            probe = await skillDebug.listBranchSkills({
                cloudIp, password, items, branch,
                hubProvider: () => wa.hubContext(a.id),
            });
        }
        res.json({
            success: true,
            state: state.states || {},
            branch: branch || null,
            branch_ok: probe.ok,
            branch_error: probe.ok ? null : (probe.detail || probe.error || null),
            results: probe.results || [],
            // candidates 保留 slug 数组（老前端），items 带类型/标签
            candidates: items.map(it => it.slug),
            items,
            tags,
        });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * POST /api/workspace-agents/:id/skills/debug
 * body: { slugs: [], branch, cloud_ip?, cloud_password? }
 *
 * 把选中的技能在**我的执行机**上拉成指定分支。同步返回最终结果——
 * 单个技能只有一次 clone，比 skillhub 逐资产下载快得多，
 * 不值得为它上 SSE；进度仍通过 events 回传（页面用进度条判断"在跑"）。
 */
router.post('/api/workspace-agents/:id/skills/debug', async (req, res) => {
    try {
        const resolved = await resolveDebugContext(req);
        if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);
        const { actor: a, ws, mine, items, cloudIp, password, branch, agent, tags } = resolved.ctx;
        if (!branch) {
            return res.status(400).json({ success: false, error: 'NO_BRANCH', message: '请填写分支名' });
        }
        // 与自动更新互斥：定时同步会把调试分支覆盖掉
        if (mine && mine.auto_update_enabled) {
            return res.status(409).json({
                success: false, error: 'AUTO_UPDATE_ENABLED',
                message: '自动更新已开启，先关闭自动更新再调试',
            });
        }

        const r = await skillDebug.installDebug({
            cloudIp, password, items, branch, agent,
            hubProvider: () => wa.hubContext(a.id),
        });
        log.info(`[工作区] 调试拉取 employee=${a.id} ws=${ws.name} branch=${branch} tags=${tags.join(',') || '-'} ok=${r.ok} ` +
            `installed=${(r.installed || []).map(i => `${i.slug}@${i.commit}`).join(',') || '-'} ` +
            `failed=${(r.failures || []).map(f => f.slug).join(',') || '-'}`);

        // 部分成功也是失败（ok=false）：状态码要让调用方知道"没全成"，
        // 明细照样放 result 里，页面能列出成了哪些、哪几个失败。
        if (!r.ok) {
            // 校验类失败（分支名非法/没选技能）是 400；逐技能失败是 502
            const status = /INVALID_BRANCH|NO_SKILLS/.test(r.error || '') ? 400 : 502;
            // 逐技能失败时 r.error 为空（没有全局错误码），message 要给出一句人话
            const partial = (r.failures || []).length
                ? `${(r.installed || []).length} 个已切换，${r.failures.length} 个失败：`
                    + r.failures.map(f => f.slug).join('、')
                : null;
            return res.status(status).json({
                success: false, error: r.error || 'FETCH_FAILED',
                message: /INVALID_BRANCH/.test(r.error || '') ? '分支名不合法（只允许字母数字 . _ / -）'
                    : (r.detail || partial || '调试拉取失败'),
                result: r,
            });
        }
        res.json({ success: r.ok, result: r });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * POST /api/workspace-agents/:id/skills/debug/restore
 * body: { slugs: [] }
 *
 * 把技能切回正式版：删调试目录 → 走 skillhub 重装。
 * 不传 slugs 时恢复**全部**技能组——用户点了"全部恢复"。
 */
router.post('/api/workspace-agents/:id/skills/debug/restore', async (req, res) => {
    try {
        const resolved = await resolveDebugContext(req);
        if (resolved.error) return res.status(resolved.error.status).json(resolved.error.body);
        const { actor: a, ws, items, cloudIp, password, agent, tags } = resolved.ctx;

        const r = await skillDebug.restoreDebug({ cloudIp, password, agent, items });
        log.info(`[工作区] 恢复正式版 employee=${a.id} ws=${ws.name} ok=${r.ok} ` +
            `removed=${(r.removed || []).join(',') || '-'}`);
        if (!r.ok) {
            return res.status(502).json({
                success: false,
                error: (r.sync && r.sync.error) || 'RESTORE_FAILED',
                message: '调试版本已清除，但重新安装正式版失败，请点「更新技能到执行机」重试',
                result: r,
            });
        }
        res.json({ success: true, result: r });
    } catch (e) {
        fail(res, e);
    }
});

/**
 * GET /api/workspace-agents/:id/skill-status
 *
 * 「我的执行机上，这个工作区的技能实际装了几个」——只读，不装任何东西。
 * 页面刷新时调一次，把"平台记录 8 个、机器上只有 3 个"这种偏差暴露出来。
 *
 * 评分两个来源：hub 注册表（versions）+ 磁盘（SKILL.md 是否存在）。
 * 注册表说有但磁盘没有的，算未安装——这是之前踩过的坑（skillhub status
 * 读的是自己的 registry，删了目录它照样报 Downloaded）。
 */
router.get('/api/workspace-agents/:id/skill-status', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const waId = Number(req.params.id);
        const ws = await wa.getById(waId, a.id);
        if (!ws) return res.status(404).json({ success: false, error: 'WORKSPACE_NOT_FOUND' });

        // 页面选了标签就只查范围内的条目——状态口径必须和"安装"一致。
        const tags = parseTagsParam(req.query.tags);
        const scope = scopedItems(ws, tags);
        const slugs = scope.map(it => it.slug);
        if (!slugs.length) {
            // 标签过窄导致没有条目：不是"没初始化"，直接给空结果
            return res.json({
                success: true, ready: true, tags,
                expected: 0, installed: [], missing: [], items: [], ok: true,
            });
        }
        const mine = await wa.getMyRuntime(waId, a.id);
        if (!mine || mine.init_status !== 'ok') {
            // 没初始化就没有执行机可查——这不是错误，页面显示"未初始化"即可
            return res.json({
                success: true, ready: false, reason: 'NOT_INITIALIZED', tags,
                expected: slugs.length, installed: [], missing: slugs,
            });
        }

        const cred = await wa.getSshCredential(a.id);
        const cloudIp = mine.cloud_ip || cred.cloud_ip;
        const password = cred.password;
        if (!password) {
            return res.json({
                success: true, ready: false, reason: 'NO_CREDENTIAL',
                cloud_ip: cloudIp || null, tags,
                expected: slugs.length, installed: [], missing: slugs,
            });
        }

        const r = await skillSync.readInstalled(cloudIp, password, undefined, scope);
        if (!r.ok) {
            // 查不到不等于没装；把原因带回去让页面说清楚，别假装"全部缺失"
            return res.json({
                success: true, ready: false, reason: r.error,
                detail: r.detail || null, cloud_ip: cloudIp, tags,
                expected: slugs.length, installed: [], missing: slugs,
            });
        }

        const installed = slugs.filter(s => r.versions && r.versions[s]);
        const missing = slugs.filter(s => !(r.versions && r.versions[s]));

        // 已装的还要再分一层：本机版本 vs hub 最新版本。
        // 拿不到 hub 版本（没有可用 token / hub 查不到该 slug）时不判"需更新"——
        // 宁可说"已安装"，也不要凭空冒出一次重装。
        // 正常路径沿用 expectedSkillVersions；只有拿不到版本时再查一次
        // checkSkillsExist，把“为什么没拿到”带回页面，而不是只给一句“未比对”。
        const latest = await wa.expectedSkillVersions(scope, a.id);
        let versionsReason = null;
        if (!Object.keys(latest).length) {
            const check = await wa.checkSkillsExist(scope, a.id);
            versionsReason = check.verified
                ? 'hub 上没有这些能力的版本信息'
                : (check.reason || '无法查询 hub 版本');
        }
        const statusItems = scope.map(it => {
            const slug = it.slug;
            const cur = r.versions && r.versions[slug];
            const want = latest[slug] || null;
            const base = { slug, type: it.type, tags: it.tags };
            if (!cur) return Object.assign(base, { state: 'missing', local_version: null, latest_version: want });
            if (!skillSync.isUpToDate(cur, want)) {
                return Object.assign(base, { state: 'outdated', local_version: cur.version, latest_version: want });
            }
            return Object.assign(base, { state: 'current', local_version: cur.version, latest_version: want });
        });

        res.json({
            success: true, ready: true, cloud_ip: cloudIp, tags,
            expected: slugs.length, installed, missing,
            versions: r.versions, stale: r.stale || [],
            // 三态分组，页面直接按 state 上色，不用自己比版本
            items: statusItems,
            outdated: statusItems.filter(i => i.state === 'outdated').map(i => i.slug),
            // hub 版本可用性：false 时 outdated 一定为空，页面要说明原因
            versions_checked: Object.keys(latest).length > 0,
            versions_reason: Object.keys(latest).length ? null : versionsReason,
            ok: !missing.length && !statusItems.some(i => i.state === 'outdated'),
        });
    } catch (e) {
        fail(res, e);
    }
});

/** 把同步失败的阶段与原始输出翻译成人能看的一句话。 */
function syncErrorMessage(r) {
    // 部分成功时先说清"成了几个"，否则用户看到"失败"会以为全没装
    const partial = (r.failures && r.failures.length && r.installed && r.installed.length)
        ? `已完成 ${r.installed.length} 个，剩下 ${r.failures.length} 个没装上：`
        : '';
    const base = syncErrorReason(r);
    if (!partial) return base;
    const failed = r.failures.map(f => f.slug).join('、');
    return `${partial}${failed}。${base}`;
}

function syncErrorReason(r) {
    switch (r.error) {
        case 'CLI_NOT_FOUND':
            return '执行机上没找到 cs-cloud（CoStrict 客户端未安装或不在 $HOME/.costrict/bin）';
        case 'NO_CREDENTIAL':
            return '缺少 SSH 密码，请先在设置页填写 CSC 执行机密码';
        case 'SSH_FAILED':
        case 'SSH_UNREACHABLE':
            return 'SSH 到执行机失败（连接被重置或超时，已自动重试）。'
                + '执行机 sshd 在未认证连接偏多时会直接断开握手，稍后重试即可；'
                + '若持续出现，请检查网络或执行机的 MaxStartups 设置';
        case 'RATE_LIMITED':
            return 'hub 限流（429）：hub 网关对同一条连接上的资产请求数有上限（实测第 65 个文件开始 429），'
                + '而这个技能/插件有上百个文件，cs-cloud 又是逐个文件下载、失败后从第一个重新下，'
                + '所以调大重试次数和退避时间都过不去。'
                + '绕过办法：把插件拆成单个技能分别安装（每个技能的文件数远低于上限），'
                + '或让 hub 维护方调大网关的单连接请求上限。';
        case 'BAD_JSON':
            return 'cs-cloud 输出无法解析';
        case 'SKILL_NOT_FOUND':
            return 'hub 里没有与技能名完全同名的技能（只认绝对匹配，不做模糊匹配）';
        case 'SKILL_NOT_AVAILABLE':
            return 'hub 里有同名条目，但不是已发布的技能，无法安装';
        case 'SEARCH_FAILED':
        case 'SEARCH_BAD_JSON':
            return '查询技能编号失败（安装前需要先按名字解析出编号），详见 detail';
        case 'INSTALL_FAILED':
            return '安装失败，详见 detail';
        default:
            return r.detail || '同步失败';
    }
}

/**
 * POST /api/workspace-agents/:id/skills
 * body: { slug }
 *
 * 往技能组里加一个技能。能向 hub 校验时就校验（不存在 → 400）；
 * 该用户还没初始化运行时则无法校验，放行但返回 `verified:false` + 原因。
 */
router.post('/api/workspace-agents/:id/skills', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const b = req.body || {};
        const slug = String(b.slug || '').trim();
        const r = await wa.addSkill(Number(req.params.id), slug, a.id,
            { type: b.type, tags: b.tags });
        res.json({ success: true, workspace_agent: r.workspace,
            verified: r.verified, version: r.version, reason: r.reason,
            item_type: r.type, tags: r.tags });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * PATCH /api/workspace-agents/:id/skills/:slug
 * body: { type?: 'skill'|'plugin', tags?: [] }
 *
 * 公共模板里维护单个条目的类型与标签。标签只描述"用在哪"，
 * 部署时按它筛要装哪些条目；改标签不影响执行机上已装的东西。
 */
router.patch('/api/workspace-agents/:id/skills/:slug', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const b = req.body || {};
        const r = await wa.updateItemMeta(Number(req.params.id), req.params.slug, a.id,
            { type: b.type, tags: b.tags });
        res.json({ success: true, workspace_agent: r.workspace, item: r.item });
    } catch (e) {
        fail(res, e, 400);
    }
});

/** DELETE /api/workspace-agents/:id/skills/:slug */
router.delete('/api/workspace-agents/:id/skills/:slug', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const r = await wa.removeSkill(Number(req.params.id), req.params.slug, a.id);
        res.json({ success: true, workspace_agent: r.workspace });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * GET /api/workspace-agents/skills/check?slug=xxx
 * 只查 hub，不写库。前端在输入技能名时用来即时提示存在性。
 */
router.get('/api/workspace-agents/skills/check', async (req, res) => {
    try {
        const a = actor(req);
        const slug = String(req.query.slug || '').trim();
        if (!slug) return res.status(400).json({ success: false, error: '缺少 slug' });
        // 技能和插件都可能在 hub 上：先当技能查、再当插件查，把类型带回前端，
        // 添加时就不用用户自己选"这是技能还是插件"。
        const r = await wa.detectItemType(slug, a && a.id);
        res.json({
            success: true, slug, verified: r.verified,
            exists: r.verified ? !!r.type : null,
            item_type: r.type || null,
            version: r.version || null,
            reason: r.reason || null,
        });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * GET /api/workspace-agents/:id/knowledge-status
 *
 * 「我的执行机」上的环境变量注入状态。
 *
 * 输入是两层：模板声明的变量（`required_env_vars`）+ 我在这台机器上为它们
 * 选的凭据（`env_bindings`）。**只读**，不改远端文件——页面刷新时用它是想
 * 看到状态，不是想让它重写一遍。
 * 未初始化（没有我的运行时）时返回 `initialized:false`。
 */
router.get('/api/workspace-agents/:id/knowledge-status', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const ws = await wa.getById(Number(req.params.id), a.id);
        const required = (ws && ws.required_env_vars) || [];
        const mine = await wa.getMyRuntime(Number(req.params.id), a.id);
        const bindings = (mine && mine.env_bindings) || [];
        const cred = await wa.getSshCredential(a.id);
        // 平台字段的值（模板声明 source=platform 的那些）按 aTrust 登录态
        // 算出；声明本身已在模板里，无需在这里叠加。
        const identityLits = wa.systemIdentity
            ? wa.systemIdentity.literalsFor(required, a.identity || { employeeId: a.id, employeeName: a.name })
            : {};
        const base = { required, bindings };
        if (!mine || mine.init_status !== 'ok' || !mine.cloud_ip) {
            return res.json({
                success: true, initialized: false,
                required_env_vars: required,
                env_bindings: bindings,
                knowledge_inject: {
                    ...(await wa.knowledgeInject.status({
                        cloudIp: mine && mine.cloud_ip,
                        cloudPassword: cred.password,
                        employeeId: a.id,
                        required: base.required,
                        bindings: base.bindings,
                        literals: identityLits,
                    })),
                    injected: false,
                    message: '这台执行机还没有初始化，无从谈注入',
                },
            });
        }
        const st = await wa.knowledgeInject.status({
            cloudIp: mine.cloud_ip, cloudPassword: cred.password,
            employeeId: a.id,
            required: base.required,
            bindings: base.bindings,
            literals: identityLits,
        });
        res.json({
            success: true, initialized: true,
            required_env_vars: required,
            env_bindings: bindings,
            knowledge_inject: st,
        });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * PUT /api/workspace-agents/:id/env-bindings
 * body: { bindings: [{ env_var, provider, host, label }] }
 *
 * 保存**我这台机器**为模板变量选定的凭据。
 *
 * 这是使用方自己的配置：按 (工号, 工作区) 定位，改它不影响别人，也不改模板。
 * 变量必须在模板声明过；不能选择不存在的凭据（service 层只校验形状，
 * 真取不到会在注入时逐条报）。
 */
router.put('/api/workspace-agents/:id/env-bindings', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const b = req.body || {};
        const r = await wa.setEnvBindings(Number(req.params.id), a.id, b.bindings);
        res.json({ success: true, env_bindings: r.env_bindings });
    } catch (e) {
        fail(res, e, e && e.status === 412 ? 412 : 400);
    }
});

/**
 * POST /api/workspace-agents/:id/inject-knowledge-token
 *
 * 重新注入一次（换凭据后、或初始化时注入失败后手动重试）。
 * 与初始化走同一段逻辑；**响应不含 token 明文**。
 */
router.post('/api/workspace-agents/:id/inject-knowledge-token', async (req, res) => {
    try {
        const a = actor(req);
        if (!a) return res.status(401).json({ success: false, error: 'UNAUTHENTICATED' });
        const ws = await wa.getById(Number(req.params.id), a.id);
        if (!ws) return res.status(404).json({ success: false, error: 'WORKSPACE_NOT_FOUND' });
        // 同 sync-skills：写的是调用者自己执行机上的 config.toml，不是模板。
        // 只能用自己的凭据（getSshCredential 按工号取）和地址，越权面为零。
        const mine = await wa.getMyRuntime(Number(req.params.id), a.id);
        const cred = await wa.getSshCredential(a.id);
        const cloudIp = (mine && mine.cloud_ip) || cred.cloud_ip;
        const password = cred.password;
        if (!cloudIp || !password) {
            return res.status(412).json({
                success: false, error: 'WORKSPACE_NOT_READY',
                message: '找不到这台执行机的地址或密码，请先初始化',
            });
        }
        // 平台提供值的变量（模板里 source=platform）按当前登录态算出字面值，
        // 缺了这块它们会被当成"没有凭据"而注入失败。
        const reqEnv = ws.required_env_vars || [];
        const st = await wa.knowledgeInject.inject({
            employeeId: a.id,
            cloudIp,
            cloudPassword: password,
            required: reqEnv,
            bindings: (mine && mine.env_bindings) || [],
            literals: wa.systemIdentity
                ? wa.systemIdentity.literalsFor(reqEnv, a.identity || { employeeId: a.id, employeeName: a.name })
                : {},
            // 手动点「重新注入」时人已经在页面上，知道会打断会话；
            // 但仍给 body 一个开关，便于脚本化时不重启
            restart: req.body && req.body.restart !== undefined
                ? !!req.body.restart : true,
        });
        res.json({ success: !!st.injected, knowledge_inject: st });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * 取这台执行机的地址与密码（页面按钮用）。
 * 与初始化一致：先看"我的绑定行"里的 cloud_ip，再退回用户在设置页存的 CSC 配置。
 * @returns {Promise<{cloudIp?:string, password?:string, error?:object}>}
 */
async function resolveAgentHost(req) {
    const a = actor(req);
    if (!a) return { error: { status: 401, body: { success: false, error: 'UNAUTHENTICATED' } } };
    const mine = await wa.getMyRuntime(Number(req.params.id), a.id);
    const cred = await wa.getSshCredential(a.id);
    const cloudIp = (mine && mine.cloud_ip) || cred.cloud_ip;
    const password = cred.password;
    if (!cloudIp || !password) {
        return { error: { status: 412, body: {
            success: false, error: 'WORKSPACE_NOT_READY',
            message: '找不到这台执行机的地址或密码，请先初始化',
        } } };
    }
    return { actor: a, mine, cloudIp, password };
}

/**
 * POST /api/workspace-agents/:id/check-baseline
 *
 * 查执行机的 cs-cloud 默认 agent 是不是 codex，**并写入库**。
 *
 * 不动机器配置（不执行 `config agent <name>`、不重启）——只读一个值。
 * 但读到的结果**要入库**：否则刷新页面就丢，人也说不清上次查到什么。
 * 「检查」和「入库」没必要分开——用户只想知道"现在是什么"，存不存不该他操心。
 * 真正改机器（把 csc 纠正成 codex）仍然只在「初始化/刷新」里做。
 *
 * 为什么不回密码：这里只回 agent 名与候选列表，凭据不出服务端。
 */
router.post('/api/workspace-agents/:id/check-baseline', async (req, res) => {
    try {
        const h = await resolveAgentHost(req);
        if (h.error) return res.status(h.error.status).json(h.error.body);
        const b = req.body || {};
        const cloudIp = b.cloud_ip || h.cloudIp;
        const password = b.cloud_password || h.password;
        const id = Number(req.params.id);

        const r = await wa.agentBaseline.readDefaultAgent(cloudIp, password);

        // 读成功才写库；读失败不改掉上次的结论（可能只是网络抖了一下）
        const me = actor(req);
        let saved = { updated: false };
        if (r.ok && me && me.id) {
            const baseline = {
                ok: true,
                agent: r.agent,
                changed: false,
                required_agent: wa.agentBaseline.REQUIRED_AGENT,
                candidates: r.candidates || {},
                checked_at: new Date().toISOString(),
            };
            saved = await wa.updateAgentBaseline(me.id, id, baseline);
        }

        res.json({
            success: r.ok,
            ok: r.ok,
            // 期望值 vs 实测值，页面直接对比显示
            required_agent: wa.agentBaseline.REQUIRED_AGENT,
            agent: r.agent,
            candidates: r.candidates || {},
            // 结果是否已落库；未初始化过的机器没有绑定行，存不进去
            saved: !!saved.updated,
            save_error: saved.error || null,
            code: r.code || null,
            message: r.message || null,
        });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * POST /api/workspace-agents/:id/restart-agent
 * body: { cloud_ip?, cloud_password? }
 *
 * **危险操作**：重启执行机上的 codex 子进程。当前正在跑的会话会中断。
 *
 * 这里**不做** daemon 重启（`cs-cloud restart`）。两者只差一个词，
 * 但后者会把该机器上所有会话一起打断，不属于页面按钮该做的事；
 * 真需要时由人上机执行。
 */
router.post('/api/workspace-agents/:id/restart-agent', async (req, res) => {
    try {
        const h = await resolveAgentHost(req);
        if (h.error) return res.status(h.error.status).json(h.error.body);
        const b = req.body || {};
        const cloudIp = b.cloud_ip || h.cloudIp;
        const password = b.cloud_password || h.password;

        const r = await wa.agentBaseline.restartAgent(cloudIp, password);
        res.json({ success: r.ok, ok: r.ok, code: r.code || null, message: r.message || null });
    } catch (e) {
        fail(res, e, 400);
    }
});

/**
 * POST /api/workspace-agents/:id/repair
 * body: { cloud_ip?, cloud_password? }
 *
 * **最重的操作**：按 upgrade → config agent codex → restart-agent → restart
 * 的顺序修一遍，末尾会重启 daemon，该机器上所有会话中断。
 *
 * 这不是初始化的替代品，只用于"已经不正常"的执行机。任一阶段失败即中止，
 * 回包把每一步的结果都带上，让人知道停在哪一步、为什么。
 */
router.post('/api/workspace-agents/:id/repair', async (req, res) => {
    try {
        const h = await resolveAgentHost(req);
        if (h.error) return res.status(h.error.status).json(h.error.body);
        const b = req.body || {};
        const cloudIp = b.cloud_ip || h.cloudIp;
        const password = b.cloud_password || h.password;

        const r = await wa.agentBaseline.repair(cloudIp, password, {
            baseUrl: b.base_url || undefined,
        });
        res.json({
            success: r.ok, ok: r.ok, code: r.code || null,
            message: r.message || null, steps: r.steps || [],
            failedStep: r.failedStep || null,
        });
    } catch (e) {
        fail(res, e, 400);
    }
});

/** GET /api/agents — 仅供页面参考的老助手列表（与工作区 agent 无关） */
router.get('/api/agents/legacy', (req, res) => {
    try {
        const agents = cfg.loadAiConfig().agents || {};
        res.json({
            success: true,
            note: '这些是 ai.yaml 里的老助手，用于旧的 SSH 调用方式，与工作区 agent 无关',
            agents: Object.entries(agents).map(([id, v]) => ({ id, name: v.name || id, backend: v.backend || null })),
        });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

module.exports = { init, router };
