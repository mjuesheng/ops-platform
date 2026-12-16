/**
 * workspace_agent.js — 工作区 agent（模板 = 公共配置，运行时 = 个人执行机）
 *
 * 模型（用户确认）：
 *   **创建一个新工作区 = 创建一个新 agent**，反之亦然。没有"选 agent"或"绑定"的动作。
 *   与 ai.yaml 里的老助手（personal / reliability_helper / …）**无关**，不迁移、不引用。
 *
 * 两层，**不能混**：
 *   - **模板（公共）** `ops_workspace_agent`：名字、工作路径、技能组。大家共用同一份，
 *     类似一个"配置模板"。它不含任何机器信息——机器是每个人的。
 *   - **运行时（个人）** `ops_workspace_agent_runtime`：某人在自己的执行机上把这个模板
 *     初始化成 shenma 工作空间的结果（设备 / daemon / workspace_id / 状态）。
 *     唯一键 `(employee_id, workspace_agent_id)`：一人一模板一份，互不覆盖。
 *
 * 预置模板：环境运维强绑定"目录 + 技能组"，平台内置一条（`is_builtin=1`，
 * 名字/路径/技能组取自 config/shenma.yaml），**不允许删除**；
 * 未指定工作区时就用它（替代原来回退 sync_skills 的做法）。
 */
const logger = require('../utils/logger');
const log = logger.createLogger('ai');
const cfg = require('../../config');
const shenma = require('./shenma');
const skillSync = require('./skill_sync');
const skillhub = require('./skillhub_client');
const knowledgeInject = require('./knowledge_inject');
const agentBaseline = require('./agent_baseline');
// 模板保存时就挡住危险路径（绝对路径 / 无 .. / 非伪文件系统 / 非敏感系统文件）
const fsguard = require('./inject/fsguard');
// 平台内置身份变量：aTrust 登录态 → 执行机环境变量（经验库提交人溯源）
const systemIdentity = require('./inject/system_identity');

let pool = null;

function init(dbPool) {
    pool = dbPool;
    return module.exports;
}

/** 工作区/agent 名：非空、无控制字符、不超长。 */
function validateName(name) {
    const n = String(name || '').trim();
    if (!n) return '工作区名不能为空';
    if (n.length > 120) return '工作区名过长（>120）';
    if (/[\x00-\x1f]/.test(n)) return '工作区名不能包含控制字符';
    if (/[\s]/.test(n)) return '工作区名不能包含空白（它同时是 shenma 工作空间名）';
    return null;
}

/** 工作路径：必须是绝对路径，且不含 ..。初始化时会被拿去做 mkdir。 */
function validateWorkPath(p) {
    const s = String(p || '').trim();
    if (!s) return '工作路径不能为空';
    if (!s.startsWith('/')) return '工作路径必须是绝对路径';
    if (s.includes('..')) return '工作路径不允许包含 ..';
    if (s.length > 500) return '工作路径过长（>500）';
    return null;
}

function normalizeSkills(skills) {
    const errs = cfg.validateAgentSkills(
        (skills || []).map(s => (typeof s === 'string' ? { name: s } : s)));
    if (errs.length) {
        const e = new Error('技能组不合法');
        e.status = 400;
        e.errors = errs;
        throw e;
    }
    return (skills || [])
        .map(s => (typeof s === 'string' ? s : (s && (s.name || s.slug))))
        .filter(Boolean);
}

// 模板里的条目只有两种：技能与插件。类型决定安装后落盘的位置与校验方式。
const ITEM_TYPES = ['skill', 'plugin'];
const ITEM_TAG_MAX = 10;
const ITEM_TAG_LEN = 24;

function normalizeItemType(type) {
    return ITEM_TYPES.includes(type) ? type : 'skill';
}

/**
 * 标签规范化：去空白、去控制字符、去重、限长限量。
 * 标签是自由文本（"巡检"、"知识库"），但绝不能被拼进 shell 或 SQL，
 * 这里只做形状收敛；真正的安全边界在查询参数化与前端转义。
 */
function normalizeTags(tags) {
    const list = Array.isArray(tags) ? tags : (tags == null ? [] : [tags]);
    const out = [];
    for (const raw of list) {
        const t = String(raw == null ? '' : raw)
            .replace(/[\u0000-\u001f<>]/g, '')
            .trim()
            .slice(0, ITEM_TAG_LEN);
        if (!t || out.includes(t)) continue;
        out.push(t);
        if (out.length >= ITEM_TAG_MAX) break;
    }
    return out;
}

/** 从 items_json 解析出 { slug: {type, tags} }；坏数据当空对象处理。 */
function parseItemMeta(json) {
    const v = parseJson(json, {});
    const out = {};
    if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
    for (const [slug, info] of Object.entries(v)) {
        if (!slug) continue;
        const it = info && typeof info === 'object' ? info : {};
        out[slug] = { type: normalizeItemType(it.type), tags: normalizeTags(it.tags) };
    }
    return out;
}

/**
 * 模板的完整条目：skills_json 提供 slug 顺序，items_json 提供类型与标签。
 * 老数据没有 items_json 时全部按"技能、无标签"处理。
 */
function parseItems(skillsJson, itemsJson) {
    const meta = parseItemMeta(itemsJson);
    return parseSkills(skillsJson).map(slug => Object.assign(
        { slug }, meta[slug] || { type: 'skill', tags: [] }));
}

/**
 * 部署时按标签收窄范围：没选标签 = 全部；选了则命中**任一**标签即入选。
 * 前端把用户的选择持久化后作为 tags 传进来，状态查询与安装共用这个口径。
 */
function filterItemsByTags(items, tags) {
    const sel = normalizeTags(tags);
    const list = Array.isArray(items) ? items : [];
    if (!sel.length) return list.slice();
    return list.filter(it => ((it && it.tags) || []).some(t => sel.includes(t)));
}

/**
 * 把前端的 items（[{slug,type,tags}]）规范化成 { skills, meta }。
 * 也接受旧版的字符串数组（全部按技能处理）。
 */
function normalizeItemsInput(input) {
    const raw = Array.isArray(input) ? input : [];
    const errs = cfg.validateAgentSkills(
        raw.map(s => (typeof s === 'string' ? { name: s } : { name: (s && (s.slug || s.name)) || '' })));
    if (errs.length) {
        const e = new Error('技能组不合法');
        e.status = 400;
        e.errors = errs;
        throw e;
    }
    const skills = [];
    const meta = {};
    for (const rawItem of raw) {
        const it = typeof rawItem === 'string' ? { slug: rawItem } : (rawItem || {});
        const slug = String(it.slug || it.name || '').trim();
        if (!slug) continue;
        skills.push(slug);
        meta[slug] = { type: normalizeItemType(it.type), tags: normalizeTags(it.tags) };
    }
    return { skills, meta };
}

/** 只保留仍在技能组里的条目元数据；新加的 slug 默认技能、无标签。 */
function pruneMeta(meta, skills) {
    const out = {};
    for (const slug of skills) out[slug] = meta[slug] || { type: 'skill', tags: [] };
    return out;
}

function parseSkills(json) {
    if (!json) return [];
    try {
        const v = typeof json === 'string' ? JSON.parse(json) : json;
        return Array.isArray(v) ? v.filter(x => typeof x === 'string') : [];
    } catch (_) {
        return [];
    }
}

/** 通用 JSON 列解析：坏数据返回 fallback，不抛（读路径不该因单列脏数据整行失败）。 */
function parseJson(json, fallback) {
    if (json == null) return fallback;
    try {
        return typeof json === 'string' ? JSON.parse(json) : json;
    } catch (_) {
        return fallback;
    }
}

/** 环境变量名：必须是合法 shell 标识符，否则执行机上注入的配置无意义。 */
const ENV_VAR_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * 校验并规范化**模板声明的环境变量需求**（只有变量名和用途，不含凭据）。
 *
 * 模板是所有人共用的，所以这里绝不能出现"用哪条凭据"——那是使用方的事。
 * 只做三类检查：
 *   1. env_var 是合法 shell 标识符（否则注入过去没有进程能读到）；
 *   2. 同一个变量名不能声明两次（谁覆盖谁看顺序，属于配置事故）；
 *   3. 说明是可选的短文本。
 */
function normalizeRequiredEnvVars(list) {
    if (list === undefined || list === null) return null;
    if (!Array.isArray(list)) {
        const e = new Error('required_env_vars 必须是数组');
        e.status = 400;
        throw e;
    }
    const out = [];
    const seen = new Set();
    list.forEach((raw, i) => {
        const it = raw || {};
        const envVar = String(it.env_var || '').trim();
        const description = String(it.description || '').trim();
        if (!ENV_VAR_RE.test(envVar)) {
            const e = new Error(
                `第 ${i + 1} 个环境变量名不合法: "${envVar}"`
                + '（只能是字母、数字、下划线，且不能以数字开头，例如 OPS_WIKI_TOKEN）');
            e.status = 400;
            throw e;
        }
        if (seen.has(envVar)) {
            const e = new Error(`环境变量 ${envVar} 声明了多次，只能保留一条`);
            e.status = 400;
            throw e;
        }
        seen.add(envVar);

        // 注入类型：决定这个变量以什么物理方式落到执行机
        // （codex 配置 / 文件 / git 凭据 / 系统 profile.d）。
        // 缺省 codex_env —— 老数据没有这个字段，零迁移。
        const type = String(it.type || knowledgeInjectDefaultType()).trim() || 'codex_env';
        if (!knowledgeInject.TYPES.includes(type)) {
            const e = new Error(
                `环境变量 ${envVar} 的注入类型 "${type}" 不被支持，`
                + `可用：${knowledgeInject.TYPES.join(' / ')}`);
            e.status = 400;
            throw e;
        }

        // 值的来源：credential（使用者选凭据，默认）| platform（平台按登录态给）
        const source = String(it.source || 'credential').trim() || 'credential';
        if (!knowledgeInject.SOURCES.includes(source)) {
            const e = new Error(
                `环境变量 ${envVar} 的来源 "${source}" 不被支持，`
                + `可用：${knowledgeInject.SOURCES.join(' / ')}`);
            e.status = 400;
            throw e;
        }

        const row = { env_var: envVar, description: description || '', type };
        if (source === 'platform') {
            // 平台提供：必须指明取白名单里的哪个字段，否则取不到值
            const field = String(it.platform || '').trim();
            if (!systemIdentity.isExposedField(field)) {
                const e = new Error(
                    `环境变量 ${envVar} 的来源是「平台提供」，`
                    + `但字段 "${field}" 不在平台可暴露清单里，`
                    + `可用：${systemIdentity.exposedFields().join(' / ')}`);
                e.status = 400;
                throw e;
            }
            row.source = 'platform';
            row.platform = field;
        }

        if (type === 'file') {
            // 凭据文件必须给出落到哪个路径；其余类型不需要（也不保存，避免跨类型误用）
            const path = String(it.path || '').trim();
            if (!path) {
                const e = new Error(
                    `环境变量 ${envVar} 的注入类型是「凭据文件」，必须指定写入路径`
                    + '（例如 /root/.ops-experience/token）');
                e.status = 400;
                throw e;
            }
            // 本地静态检查：绝对路径、无 ..、不在伪文件系统/敏感系统文件里。
            // 执行机上还会再查（符号链接、目录），这里先把明显写错的挡在保存之前。
            const guard = fsguard.assertSafePath(path);
            if (!guard.ok) {
                const e = new Error(`环境变量 ${envVar} 的路径 ${path} 不可用：${guard.message}`);
                e.status = 400;
                e.code = guard.code;
                throw e;
            }
            row.path = guard.path;
        }
        out.push(row);
    });
    return out;
}

/** 默认注入类型。抽成函数便于将来改成可配置，也避免在循环里写魔法字符串。 */
function knowledgeInjectDefaultType() {
    return knowledgeInject.DEFAULT_TYPE;
}

/**
 * 校验并规范化**使用方为每个变量选定的凭据**。
 *
 * 只接受模板里声明过的变量（多出来的没意义，还会掩盖模板没声明却偷偷注入），
 * 且每条都必须是"某个已保存的凭据"（provider/host/label 三元组）。
 * 凭据**是否真的存在**不在这里查——可以先绑、后补凭据；
 * 注入时取不到会逐条报 NO_CREDENTIAL，页面上看得见。
 */
function normalizeEnvBindings(list, requiredEnvVars) {
    if (list === undefined || list === null) return null;
    if (!Array.isArray(list)) {
        const e = new Error('env_bindings 必须是数组');
        e.status = 400;
        throw e;
    }
    const allowed = new Set((requiredEnvVars || []).map(r => r.env_var));
    const out = [];
    const seen = new Set();
    list.forEach((raw, i) => {
        const it = raw || {};
        const envVar = String(it.env_var || '').trim();
        const provider = String(it.provider || 'gitlab').trim() || 'gitlab';
        const host = String(it.host || '').trim();
        const label = it.label == null ? '' : String(it.label).trim();
        // 整条空（用户还没选）就跳过，不算错
        if (!envVar && !host) return;
        if (!allowed.has(envVar)) {
            const e = new Error(
                `第 ${i + 1} 条绑定指向未声明的变量 "${envVar}"`
                + '（模板里没有声明它，请先在模板一侧加上）');
            e.status = 400;
            throw e;
        }
        if (!host) {
            const e = new Error(`变量 ${envVar} 还没选凭据`);
            e.status = 400;
            throw e;
        }
        if (seen.has(envVar)) {
            const e = new Error(`环境变量 ${envVar} 绑定多次，只能保留一条`);
            e.status = 400;
            throw e;
        }
        seen.add(envVar);
        out.push({ env_var: envVar, provider, host, label });
    });
    return out;
}

/** 从库里读出的 JSON 列还原成数组（读不出就当没有，不让坏数据挡住页面）。 */
function parseJsonList(json) {
    if (!json) return [];
    try {
        const v = typeof json === 'string' ? JSON.parse(json) : json;
        return Array.isArray(v) ? v.filter(x => x && x.env_var) : [];
    } catch (_) {
        return [];
    }
}

/** 通用字符串数组列（如自动更新的场景标签）。 */
function parseStringList(json) {
    if (!json) return [];
    try {
        const v = typeof json === 'string' ? JSON.parse(json) : json;
        return Array.isArray(v) ? v.filter(x => typeof x === 'string' && x.trim()) : [];
    } catch (_) {
        return [];
    }
}

/**
 * 读模板声明的环境变量需求。
 *
 * 与 `parseJsonList` 的区别：读路径也要补齐缺省 `type`。老数据里没有这个字段，
 * 但对外的形状必须一致，否则前端拿到 `undefined` 会渲染成空的类型徽标。
 * 只补不改库——默认值将来要改只需改代码，不用回填历史数据。
 */
function parseRequiredEnvVars(json) {
    return parseJsonList(json).map(x => (
        x.type ? x : Object.assign({}, x, { type: knowledgeInjectDefaultType() })
    ));
}

/**
 * 模板的形状。带着**当前用户**在它上面的运行时状态（`my_runtime`），
 * 以及"是否已就绪"（= 我在我的执行机上初始化过）。
 */
function shapeTemplate(row, myRuntime) {
    if (!row) return null;
    const rt = myRuntime || null;
    return {
        id: row.id,
        name: row.name,
        work_path: row.work_path,
        // skills 保留为 slug 字符串数组（下发门禁等老调用方依赖它）；
        // items 是同一批条目的完整视图（含类型与标签），部署页按它展示与筛选。
        skills: parseSkills(row.skills_json),
        items: parseItems(row.skills_json, row.items_json),
        // 模板声明的环境变量需求（不含凭据——凭据是使用方各自选的）
        required_env_vars: parseRequiredEnvVars(row.required_env_vars),
        is_builtin: !!row.is_builtin,
        description: row.description,
        owner_id: row.owner_id,
        created_by: row.created_by,
        created_at: row.created_at,
        updated_at: row.updated_at,
        // 我在我的执行机上的那一段
        my_runtime: rt ? shapeRuntime(rt) : null,
        ready: !!(rt && rt.init_status === 'ok' && rt.workspace_id),
    };
}

function shapeRuntime(r) {
    if (!r) return null;
    return {
        cloud_ip: r.cloud_ip,
        device_id: r.device_id,
        daemon_id: r.daemon_id,
        workspace_id: r.workspace_id,
        workspace_name: r.workspace_name,
        workspace_path: r.workspace_path,
        init_status: r.init_status,
        init_error: r.init_error,
        last_init_at: r.last_init_at,
        // 初始化时探测到的工具链版本，页面用来判断客户端是否太旧
        codex_version: r.codex_version,
        cs_cloud_version: r.cs_cloud_version,
        codex_path: r.codex_path,
        tools_checked_at: r.tools_checked_at,
        // 我为模板变量选的凭据（每人各自一份，别和模板的 required_env_vars 混用）
        env_bindings: parseJsonList(r.env_bindings),
        // 上次初始化时检查到的默认 agent。漏了这个字段前端永远显示"未检查"，
        // 即便库里已经存了值（getMyRuntime 已解过 JSON，这里可能是对象也可能
        // 是字符串，交给 parseJson 统一处理）。
        agent_baseline: r.agent_baseline == null ? null : parseJson(r.agent_baseline, null),
        // 能力自动更新（每人每工作区各一份）。页面直接渲染，不再单独请求。
        auto_update_enabled: !!r.auto_update_enabled,
        auto_update_interval_hours: Number(r.auto_update_interval_hours ?? 12),
        // 页面 / 手动更新 / 自动更新共用的「能力使用场景」选择
        scope_tags: parseStringList(r.scope_tags_json || ''),
        scope_tags_configured: r.scope_tags_json != null,
        auto_update_last_at: r.auto_update_last_at || null,
        auto_update_last_status: r.auto_update_last_status || null,
        auto_update_last_error: r.auto_update_last_error || null,
        ready: r.init_status === 'ok' && !!r.workspace_id,
    };
}

/**
 * 全部模板（公共列表，不按创建人隔离——模板属于平台）。
 * 传入 employeeId 时附带该用户在每个模板上的运行时状态。
 */
async function list(employeeId) {
    if (!pool) return [];
    const [rows] = await pool.query(
        'SELECT * FROM ops_workspace_agent ORDER BY is_builtin DESC, created_at ASC');
    const mine = employeeId ? await listMyRuntimes(employeeId) : new Map();
    // 删除会影响"所有用过这个模板的人"，列表里就带上人数，删除确认时不用再请求
    const [cnt] = await pool.query(
        `SELECT workspace_agent_id, COUNT(*) AS n
           FROM ops_workspace_agent_runtime
          GROUP BY workspace_agent_id`);
    const counts = new Map(cnt.map(r => [Number(r.workspace_agent_id), Number(r.n)]));
    return rows.map(r => Object.assign(
        shapeTemplate(r, mine.get(Number(r.id))),
        { user_count: counts.get(Number(r.id)) || 0 }));
}

async function listMyRuntimes(employeeId) {
    const [rows] = await pool.query(
        'SELECT * FROM ops_workspace_agent_runtime WHERE employee_id = ?', [employeeId]);
    const m = new Map();
    for (const r of rows) m.set(Number(r.workspace_agent_id), r);
    return m;
}

async function getById(id, employeeId) {
    if (!pool) return null;
    const [rows] = await pool.query('SELECT * FROM ops_workspace_agent WHERE id = ?', [id]);
    if (!rows.length) return null;
    const rt = employeeId ? await getMyRuntime(id, employeeId) : null;
    return shapeTemplate(rows[0], rt);
}

/** 不带个人状态的原始模板行（内部用）。 */
async function getTemplateRow(id) {
    if (!pool) return null;
    const [rows] = await pool.query('SELECT * FROM ops_workspace_agent WHERE id = ?', [id]);
    return rows.length ? rows[0] : null;
}

async function getByName(name, employeeId) {
    if (!pool) return null;
    const [rows] = await pool.query('SELECT * FROM ops_workspace_agent WHERE name = ?', [name]);
    if (!rows.length) return null;
    const rt = employeeId ? await getMyRuntime(rows[0].id, employeeId) : null;
    return shapeTemplate(rows[0], rt);
}

/**
 * 某人在自己执行机上**已就绪**的所有工作区，供会话按工作区切换。
 *
 * 只返回 init_status='ok' 且有 workspace_id 的：codex 那边要靠 workspace_id /
 * workspace_path 定位目录，未就绪的选了也是空的。
 */
async function listReadyRuntimes(employeeId) {
    if (!pool || !employeeId) return [];
    const [rows] = await pool.query(
        `SELECT r.*, t.name AS agent_name, t.work_path AS agent_work_path,
                t.skills_json, t.is_builtin
           FROM ops_workspace_agent_runtime r
           JOIN ops_workspace_agent t ON t.id = r.workspace_agent_id
          WHERE r.employee_id = ?
            AND r.init_status = 'ok'
            AND r.workspace_id IS NOT NULL
          ORDER BY t.is_builtin DESC, r.id ASC`,
        [employeeId]);
    return rows.map(r => ({
        workspace_agent_id: Number(r.workspace_agent_id),
        name: r.agent_name,
        template_work_path: r.agent_work_path,
        skills: parseSkills(r.skills_json),
        is_builtin: !!r.is_builtin,
        cloud_ip: r.cloud_ip,
        device_id: r.device_id,
        daemon_id: r.daemon_id,
        workspace_id: r.workspace_id,
        workspace_name: r.workspace_name,
        workspace_path: r.workspace_path,
        last_init_at: r.last_init_at,
        employee_name: r.employee_name || '',
        session_retention_days: Number(r.session_retention_days ?? 7),
    }));
}

/**
 * 设置「我这台执行机、这个工作区」的会话保留天数。
 * 0 表示不自动清理；返回 false 表示没有这个运行时（或不是本人的）。
 */
async function setSessionRetention(employeeId, workspaceAgentId, days) {
    if (!pool || !employeeId) return false;
    const [result] = await pool.query(
        `UPDATE ops_workspace_agent_runtime
            SET session_retention_days = ?
          WHERE employee_id = ? AND workspace_agent_id = ?`,
        [days, employeeId, workspaceAgentId]);
    return result.affectedRows > 0;
}

/** 场景标签清洗：去空白、去空、去重、保序。空选择 = 全部（存 NULL）。 */
function normalizeScopeTags(tags) {
    if (!Array.isArray(tags)) return null;
    const out = [];
    for (const t of tags) {
        if (typeof t !== 'string') continue;
        const v = t.trim();
        if (v && !out.includes(v)) out.push(v);
    }
    return out;
}

function scopeTagsJson(tags) {
    const clean = normalizeScopeTags(tags);
    // 显式保存空数组也要落成 '[]'，与“从未配置”（NULL=全部）区分开
    return JSON.stringify(clean || []);
}

/**
 * 设置「我这台执行机、这个工作区」的能力自动更新。
 * 由关到开时清空 last_at，让下一轮扫描立即执行一次；关闭不改 last_at（保留
 * 上次结果供页面展示）。同步范围是独立的一份配置（setScopeTags）。
 * 返回 false 表示没有这个运行时（或不是本人的）。
 */
async function setAutoUpdate(employeeId, workspaceAgentId, opts) {
    if (!pool || !employeeId) return false;
    const enabled = !!(opts && opts.enabled);
    const interval = Math.floor(Number(opts && opts.interval_hours));
    const [rows] = await pool.query(
        `SELECT auto_update_enabled FROM ops_workspace_agent_runtime
          WHERE employee_id = ? AND workspace_agent_id = ?`,
        [employeeId, workspaceAgentId]);
    if (!rows.length) return false;
    const wasEnabled = !!rows[0].auto_update_enabled;
    const resetLastAt = enabled && !wasEnabled;
    const [result] = await pool.query(
        `UPDATE ops_workspace_agent_runtime
            SET auto_update_enabled = ?,
                auto_update_interval_hours = ?
                ${resetLastAt ? ', auto_update_last_at = NULL' : ''}
          WHERE employee_id = ? AND workspace_agent_id = ?`,
        [enabled ? 1 : 0, interval, employeeId, workspaceAgentId]);
    return result.affectedRows > 0;
}

/**
 * 保存「能力使用场景」选择。页面 chips、手动更新、自动更新共用这一份；
 * 显式传空数组表示“全部”，与从未配置（NULL）区分。
 */
async function setScopeTags(employeeId, workspaceAgentId, tags) {
    if (!pool || !employeeId) return false;
    const [result] = await pool.query(
        `UPDATE ops_workspace_agent_runtime
            SET scope_tags_json = ?
          WHERE employee_id = ? AND workspace_agent_id = ?`,
        [scopeTagsJson(tags), employeeId, workspaceAgentId]);
    return result.affectedRows > 0;
}

async function getMyRuntime(workspaceAgentId, employeeId) {
    if (!pool || !employeeId) return null;
    const [rows] = await pool.query(
        `SELECT * FROM ops_workspace_agent_runtime
         WHERE employee_id = ? AND workspace_agent_id = ?`,
        [employeeId, workspaceAgentId]);
    if (!rows.length) return null;
    const row = rows[0];
    // 原始行，但把 JSON 列解出来——调用方几乎都要用，别让每处各自 parse
    row.env_bindings = parseJsonList(row.env_bindings);
    row.scope_tags = parseStringList(row.scope_tags_json || '');
    row.scope_tags_configured = row.scope_tags_json != null;
    if (row.agent_baseline != null) row.agent_baseline = parseJson(row.agent_baseline, null);
    return row;
}

/**
 * 保存**我这台机器**为模板变量选定的凭据。
 *
 * 这是使用方自己的配置，所以按 (工号, 工作区) 定位；改它不影响别人。
 * 变量必须在模板声明过（`normalizeEnvBindings` 会挡）。
 */
async function setEnvBindings(workspaceAgentId, employeeId, bindings) {
    if (!pool) throw new Error('数据库未初始化');
    const ws = await getById(workspaceAgentId, employeeId);
    if (!ws) { const e = new Error('工作区不存在'); e.status = 404; throw e; }
    const normalized = normalizeEnvBindings(bindings, ws.required_env_vars);
    const [r] = await pool.query(
        `UPDATE ops_workspace_agent_runtime SET env_bindings = ?
         WHERE employee_id = ? AND workspace_agent_id = ?`,
        [normalized ? JSON.stringify(normalized) : null, employeeId, workspaceAgentId]);
    if (!r.affectedRows) {
        const e = new Error('这台机器还没有初始化，先初始化再选凭据');
        e.status = 412;
        throw e;
    }
    return { env_bindings: normalized || [] };
}

/**
 * 新建模板（= 新建 agent）。公共配置，**不碰任何机器**。
 * 机器信息属于个人运行时，见 initRuntime。
 *
 * @param {{name:string, work_path:string, skills:string[], description?:string, created_by?:string}} p
 */
async function create(p = {}) {
    if (!pool) throw new Error('数据库未初始化');
    const nameErr = validateName(p.name);
    if (nameErr) { const e = new Error(nameErr); e.status = 400; throw e; }
    const pathErr = validateWorkPath(p.work_path);
    if (pathErr) { const e = new Error(pathErr); e.status = 400; throw e; }
    // items 是带 type/tags 的新形状；只传 skills 的老调用方仍按"全部技能、无标签"处理。
    const norm = p.items !== undefined
        ? normalizeItemsInput(p.items)
        : { skills: normalizeSkills(p.skills), meta: null };
    const requiredVars = normalizeRequiredEnvVars(p.required_env_vars);

    try {
        const [ins] = await pool.query(
            `INSERT INTO ops_workspace_agent
             (name, work_path, skills_json, items_json, description, required_env_vars, created_by)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [String(p.name).trim(), String(p.work_path).trim(), JSON.stringify(norm.skills),
             norm.meta ? JSON.stringify(norm.meta) : null,
             p.description ? String(p.description).slice(0, 512) : null,
             requiredVars ? JSON.stringify(requiredVars) : null,
             p.created_by || null]);
        return getById(ins.insertId, p.created_by || null);
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') {
            const err = new Error(`工作区模板名已存在: ${p.name}`);
            err.status = 409;
            throw err;
        }
        throw e;
    }
}

/** 改模板。预置模板不可改；其他模板**只有创建人能改**。 */
async function update(id, p = {}) {
    if (!pool) throw new Error('数据库未初始化');
    const cur = await getTemplateRow(id);
    if (!cur) { const e = new Error('工作区不存在'); e.status = 404; throw e; }
    assertCanModify(cur, p.employeeId, '修改');

    const sets = [];
    const args = [];
    if (p.name !== undefined) {
        const err = validateName(p.name);
        if (err) { const e = new Error(err); e.status = 400; throw e; }
        sets.push('name = ?'); args.push(String(p.name).trim());
    }
    if (p.work_path !== undefined) {
        const err = validateWorkPath(p.work_path);
        if (err) { const e = new Error(err); e.status = 400; throw e; }
        sets.push('work_path = ?'); args.push(String(p.work_path).trim());
    }
    if (p.items !== undefined) {
        const norm = normalizeItemsInput(p.items);
        sets.push('skills_json = ?'); args.push(JSON.stringify(norm.skills));
        sets.push('items_json = ?'); args.push(JSON.stringify(norm.meta));
    } else if (p.skills !== undefined) {
        // 只改 skills 时保留仍在组里的标签，新加的按默认值补
        const skills = normalizeSkills(p.skills);
        const meta = pruneMeta(parseItemMeta(cur.items_json), skills);
        sets.push('skills_json = ?'); args.push(JSON.stringify(skills));
        sets.push('items_json = ?'); args.push(JSON.stringify(meta));
    }
    if (p.description !== undefined) {
        sets.push('description = ?');
        args.push(p.description ? String(p.description).slice(0, 512) : null);
    }
    if (p.required_env_vars !== undefined) {
        const req = normalizeRequiredEnvVars(p.required_env_vars);
        sets.push('required_env_vars = ?');
        args.push(req ? JSON.stringify(req) : null);
    }
    if (!sets.length) return getById(id, p.employeeId || null);

    args.push(id);
    try {
        await pool.query(`UPDATE ops_workspace_agent SET ${sets.join(', ')} WHERE id = ?`, args);
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') {
            const err = new Error('同名工作区模板已存在');
            err.status = 409;
            throw err;
        }
        throw e;
    }
    return getById(id, p.employeeId || null);
}

/**
 * 谁能改/删这条模板：
 *   - **删除**：预置模板谁都不能删；其他模板只有创建人能删；
 *   - **修改**：属主（owner_id）优先，其次创建人；预置模板的属主是固定的
 *     指定工号（迁移里写死 59032），所以"预置不可改"变成"只有属主能改"。
 */
function assertCanModify(cur, employeeId, action) {
    const isDelete = action === '删除';
    if (cur.is_builtin && isDelete) {
        const e = new Error('预置工作区不允许删除');
        e.status = 403;
        throw e;
    }
    const allowedIds = [cur.owner_id, cur.created_by]
        .filter(Boolean).map(String);
    if (!employeeId || !allowedIds.includes(String(employeeId))) {
        const e = new Error(cur.is_builtin
            ? `预置工作区只有指定维护人可以${action}`
            : `只有创建人能${action}这个工作区`);
        e.status = 403;
        throw e;
    }
}

/**
 * 是否允许这个人改这个工作区（不抛错版本，供路由做条件判断）。
 * 规则与 assertCanModify 一致；删除的预置限制不在这里判，由调用方按 action 决定。
 */
function canModify(cur, employeeId) {
    if (!cur || !employeeId) return false;
    const allowedIds = [cur.owner_id, cur.created_by].filter(Boolean).map(String);
    return allowedIds.includes(String(employeeId));
}

/** 从 user_config 读该用户的 CSC 执行机地址与 SSH 密码（不返回给前端）。 */
async function getSshCredential(employeeId) {
    const out = { cloud_ip: null, password: null };
    if (!pool || !employeeId) return out;
    try {
        const [rows] = await pool.query(
            'SELECT config_value FROM user_config WHERE employee_id = ?', [String(employeeId)]);
        if (!rows.length) return out;
        const c = typeof rows[0].config_value === 'string'
            ? JSON.parse(rows[0].config_value) : (rows[0].config_value || {});
        out.cloud_ip = c.csc_cloud_ip || null;
        out.password = c.csc_cloud_password || null;
    } catch (e) {
        log.warn(`[工作区] 读 CSC 凭据失败: ${e.message}`);
    }
    return out;
}

/**
 * 该用户视角下这些技能的**期望版本**（hub 最新）。
 * 拿不到 hub 版本时返回空对象 —— 此时同步退化为"只保证已安装"，
 * 不会因为查不到版本就把所有技能重装一遍。
 *
 * @param {object} [hubCtx] 可选的 hub 凭据 `{token, workspaceId}`。初始化流程里
 *   刚拿到 token，还没落库；不传就退回按工号从 runtime 行里取。
 */
async function expectedSkillVersions(slugs, employeeId, hubCtx) {
    try {
        const r = hubCtx
            ? { verified: true, versions: await skillhub.latestVersions(slugs, hubCtx) }
            : await checkSkillsExist(slugs, employeeId);
        if (!r || !r.verified || !r.versions) return {};
        // checkSkillsExist → skillhub_client.latestVersions 直接给的是
        // { slug: '版本号' }（字符串），不是 { slug: { latest } }。
        // 早先按对象取 info.latest，拿到永远是 undefined，于是这里恒返回 {}——
        // 表现为"同步时 expected 为空，只保证已安装、从不比对版本"。
        // 两种形状都兼容，避免上游再改一次就静默退化。
        const out = {};
        for (const [slug, info] of Object.entries(r.versions)) {
            const v = (info && typeof info === 'object')
                ? (info.latest || info.version)
                : info;
            if (v) out[slug] = String(v);
        }
        return out;
    } catch (e) {
        log.warn(`[工作区] 取 hub 期望版本失败: ${e.message}`);
        return {};
    }
}

/** 删模板。预置不可删；其他只允许创建人删。删模板连带清掉所有人对它的运行时记录。 */
async function remove(id, employeeId) {
    if (!pool) throw new Error('数据库未初始化');
    const cur = await getTemplateRow(id);
    if (!cur) return false;
    assertCanModify(cur, employeeId, '删除');
    await pool.query('DELETE FROM ops_workspace_agent_runtime WHERE workspace_agent_id = ?', [id]);
    const [r] = await pool.query('DELETE FROM ops_workspace_agent WHERE id = ?', [id]);
    return r.affectedRows > 0;
}

/**
 * 初始化时顺手把模板的能力组同步到执行机后的结果，压成一句能直接展示的原因。
 * 没有条目 / 全部成功时返回 null。
 */
function capabilityErrorMessage(r) {
    if (!r || r.ok || r.reason === 'NO_SKILLS') return null;
    const failed = (r.failures || []).map(f => {
        const why = f.detail || f.error || f.phase || '失败';
        return `${f.slug}：${why}`;
    });
    const msg = failed.length
        ? `能力安装失败：${failed.join('；')}`
        : `能力安装失败：${r.detail || r.error || r.phase || '未知原因'}`;
    return msg.slice(0, 900);
}

/**
 * 在我的执行机上初始化/刷新这个模板的运行时。
 *
 * 写的是 `ops_workspace_agent_runtime`（按当前用户），**不动模板**——
 * 模板是公共的，机器是个人的。工作空间名与目录取自模板。
 *
 * @param {number} id 模板 id
 * @param {{employeeId:string, employeeName?:string, cloudIp:string, cloudPassword:string}} p
 */
async function initRuntime(id, p = {}) {
    if (!pool) throw new Error('数据库未初始化');
    const tpl = await getTemplateRow(id);
    if (!tpl) { const e = new Error('工作区不存在'); e.status = 404; throw e; }
    if (!p.employeeId) { const e = new Error('未获取到用户工号'); e.status = 401; throw e; }
    if (!p.cloudIp) { const e = new Error('缺少执行机 IP'); e.status = 400; throw e; }
    if (!p.cloudPassword) { const e = new Error('缺少执行机后台密码'); e.status = 400; throw e; }

    const employeeId = String(p.employeeId);
    log.info(`[工作区] 初始化 ${tpl.name} → ${p.cloudIp}:${tpl.work_path} (工号 ${employeeId})`);

    // 前置检查：工作区最终跑的是 codex 会话，机器上没有 codex 就没有意义。
    // 这一步失败要**明确拒绝初始化**，否则会绑定出一份永远用不了的工作区。
    const tools = await skillSync.probeTools(p.cloudIp, p.cloudPassword);
    if (!tools.codex.installed) {
        const msg = '执行机上没有找到 codex 命令（已查 PATH 及 shenma.yaml 的 '
            + 'remote_path_prepend），请先安装 CoStrict/codex 客户端';
        await upsertMyRuntime({
            employeeId, employeeName: p.employeeName, workspaceAgentId: id,
            cloudIp: p.cloudIp, initStatus: 'failed', initError: msg,
            tools,
        });
        const e = new Error(msg);
        e.status = 412;
        e.code = 'CODEX_NOT_FOUND';
        e.detail = { tools };
        throw e;
    }

    // 可选升级：执行机上 `auto-upgrade` 默认是 on，daemon 自己会查更新，
    // 所以这里默认**不跑**。开启时也放在基线之前——升级替换的是 cs-cloud 二进制，
    // 有可能把 config.json 迁移掉，先设的 default_agent 会被冲。
    // 失败不阻断：最坏是版本旧，不是不能用。
    let upgrade = null;
    if (p.upgrade) {
        upgrade = await agentBaseline.upgrade(p.cloudIp, p.cloudPassword);
        if (!upgrade.ok) {
            log.warn(`[工作区] ${p.cloudIp} 升级检查失败（不阻断）：${upgrade.message}`);
        }
    }

    // agent 基线：codex 装着不等于会被用。cs-cloud 的内置默认 agent 是 csc，
    // 若不能纠正成 codex，后续所有会话都跑在 csc 上——技能不加载、
    // `shell_environment_policy` 不生效、注入的环境变量全部落空。
    // 所以这里失败要**拒绝初始化**，不能给出一个"能跑但跑错引擎"的工作区。
    const baseline = await agentBaseline.ensure(p.cloudIp, p.cloudPassword, agentBaseline.REQUIRED_AGENT);
    if (!baseline.ok) {
        const msg = `执行机的默认 agent 不是 codex，且无法纠正：${baseline.message}`;
        await upsertMyRuntime({
            employeeId, employeeName: p.employeeName, workspaceAgentId: id,
            cloudIp: p.cloudIp, initStatus: 'failed', initError: msg,
            tools, agentBaseline: { ...baseline, upgraded_to: upgrade && upgrade.version },
        });
        const e = new Error(msg);
        e.status = 412;
        e.code = baseline.code === 'AGENT_NOT_INSTALLED' ? 'CODEX_NOT_FOUND' : 'BASELINE_FAILED';
        e.detail = { baseline, upgrade, tools };
        throw e;
    }
    if (baseline.changed) {
        log.info(`[工作区] ${p.cloudIp} agent 基线已纠正：${baseline.message}`);
    }

    const res = await shenma.bootstrapRuntime({
        employeeId,
        employeeName: p.employeeName || employeeId,
        cloudIp: p.cloudIp,
        cloudPassword: p.cloudPassword,
        // 工作空间名与目录都取自**模板**（公共配置），机器来自调用方（个人）
        workspaceName: tpl.name,
        workspaceDir: tpl.work_path,
    });

    // 设备掉线单独处理：绑定（device / workspace / token）其实已经成立，
    // 只是设备此刻没连 shenma。不能报成 ok——那会得到一个"初始化成功但建不了会话"
    // 的假绿状态；也不必让用户重做前面几步——恢复连接后再点一次初始化即可，
    // 前面全是幂等的。
    if (res.status === 'device_offline') {
        const msg = res.error || '执行机未连线 shenma';
        await upsertMyRuntime({
            employeeId, employeeName: p.employeeName, workspaceAgentId: id,
            cloudIp: p.cloudIp, initStatus: 'failed', initError: msg,
            // 绑定信息照存：设备恢复后不必重新解析 daemon/workspace
            deviceId: res.deviceId || null, daemonId: res.daemonId || null,
            workspaceId: res.workspaceId, workspaceName: res.workspaceName || tpl.name,
            workspacePath: res.workspacePath || tpl.work_path,
            token: res.token, refreshToken: res.refreshToken, tokenState: res.tokenState,
            tokenExpiryAt: res.tokenExpiryAt, baseUrl: res.baseUrl, lkKey: res.lkKey,
            tools,
        });
        const e = new Error(msg);
        e.status = 412;
        e.code = 'DEVICE_OFFLINE';
        e.detail = { onlineProbe: res.onlineProbe, tools };
        throw e;
    }

    if (res.status !== 'ok' || !res.workspaceId) {
        await upsertMyRuntime({
            employeeId, employeeName: p.employeeName, workspaceAgentId: id,
            cloudIp: p.cloudIp, initStatus: 'failed',
            initError: String(res.error || res.status || '初始化失败').slice(0, 1000),
        });
        return { ok: false, workspace: await getById(id, employeeId), result: res };
    }

    // 能力同步：绑定成功 != 工作区能用。模板定义了这台机器该装哪些技能/插件，
    // 没装上的话用户进去会发现能力都不在——"初始化成功"就成了假绿。
    // 必须在初始化里做完（幂等：已是最新的会跳过）。
    // 放在环境变量注入之前：注入会重启 codex，让这次装上的能力在重启后一起加载。
    // 失败不把 init_status 打成 failed：绑定本身是好的，页面还能点「更新能力」
    // 重试；用 capabilities 明确告知哪里没成，而不是假装一切都好。
    const templateItems = parseItems(tpl.skills_json, tpl.items_json);
    let capabilities = null;
    if (templateItems.length) {
        const hubCtx = (res.token && res.workspaceId)
            ? { token: res.token, workspaceId: res.workspaceId } : null;
        const expected = await expectedSkillVersions(templateItems, employeeId, hubCtx);
        log.info(`[工作区] 同步能力 ${templateItems.map(i => i.slug).join('、')} → ${p.cloudIp}`);
        try {
            capabilities = await skillSync.syncSkills({
                cloudIp: p.cloudIp,
                password: p.cloudPassword,
                items: templateItems,
                expected,
                hubProvider: () => hubCtx || hubContext(employeeId),
                onProgress: ev => {
                    if (ev && ev.message) log.info(`[工作区] ${ev.message}`);
                },
            });
        } catch (e) {
            // 同步抛异常也不能把绑定结果吞掉：工作区已建好，能力这一步单报。
            log.warn(`[工作区] 能力同步异常 ${e.message}`);
            capabilities = { ok: false, error: 'SYNC_THREW', detail: e.message };
        }
        if (capabilities.ok) {
            log.info(`[工作区] 能力就绪 installed=${(capabilities.installed || []).join(',') || '-'} `
                + `skipped=${(capabilities.skipped || []).join(',') || '-'}`);
        } else {
            log.warn(`[工作区] 能力同步失败 ${capabilities.error || capabilities.phase || ''} `
                + `${(capabilities.failures || []).map(f => `${f.slug}:${f.error}`).join(',') || capabilities.reason || ''}`);
        }
    }

    // 注入环境变量：模板说"需要哪些变量"，`env_bindings` 说"我这些变量各用哪条凭据"。
    // 两层缺一不可——只声明没绑定 = 不知道该注入什么凭据，逐条报 NO_BINDING。
    // 失败**不阻断**初始化（工作区本身可用，只是依赖那些变量的技能会失败）。
    //
    // 平台字段的值（模板里声明 source=platform 的那些）：
    // 来自 aTrust 登录态，按 `platform` 指定的白名单字段算出，作为**字面值**
    // 直接下发，不需要用户配置。经验库提交要靠它把 author 写成真人。
    // 变量清单归模板，这里只按声明算值。
    const required = parseRequiredEnvVars(tpl.required_env_vars);
    const existing = await getMyRuntime(id, employeeId);
    const bindings = (existing && existing.env_bindings) || [];
    const knowledge = await knowledgeInject.inject({
        employeeId,
        cloudIp: p.cloudIp,
        cloudPassword: p.cloudPassword,
        required,
        bindings,
        literals: systemIdentity.literalsFor(required, {
            employeeId, employeeName: p.employeeName,
        }),
        // 刚初始化完还没有会话在跑，重启 codex 是安全的
        restart: true,
    });

    await upsertMyRuntime({
        employeeId, employeeName: p.employeeName, workspaceAgentId: id,
        cloudIp: p.cloudIp, initStatus: 'ok', initError: null,
        deviceId: res.deviceId || null, daemonId: res.daemonId || null,
        workspaceId: res.workspaceId, workspaceName: res.workspaceName || tpl.name,
        workspacePath: res.workspacePath || tpl.work_path,
        // token 挂在绑定行上：这一行既是"哪个工作区"，也是"用什么凭据访问"
        token: res.token, refreshToken: res.refreshToken, tokenState: res.tokenState,
        tokenExpiryAt: res.tokenExpiryAt, baseUrl: res.baseUrl, lkKey: res.lkKey,
        tools,
        agentBaseline: {
            ...baseline,
            upgraded_to: upgrade && upgrade.ok ? upgrade.version : null,
        },
    });

    return {
        ok: true, workspace: await getById(id, employeeId), result: res, tools,
        baseline, upgrade, knowledge,
        capabilities,
        capabilityError: capabilityErrorMessage(capabilities),
    };
}

async function upsertMyRuntime(v) {
    try {
        await pool.query(
            `INSERT INTO ops_workspace_agent_runtime
             (employee_id, employee_name, workspace_agent_id, cloud_ip,
              device_id, daemon_id, workspace_id, workspace_name, workspace_path,
              init_status, init_error, last_init_at,
              shenma_token, shenma_refresh_token, token_state, token_expiry_at, base_url, lk_key,
              codex_version, cs_cloud_version, codex_path, tools_checked_at, env_bindings,
              agent_baseline)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
               employee_name = VALUES(employee_name), cloud_ip = VALUES(cloud_ip),
               device_id = VALUES(device_id), daemon_id = VALUES(daemon_id),
               workspace_id = VALUES(workspace_id), workspace_name = VALUES(workspace_name),
               workspace_path = VALUES(workspace_path), init_status = VALUES(init_status),
               init_error = VALUES(init_error), last_init_at = NOW(),
               -- token 是人级的：只在本次拿到了新 token 时才覆盖，
               -- 否则（例如初始化失败）不能把已有的好 token 冲成 NULL
               shenma_token = COALESCE(VALUES(shenma_token), shenma_token),
               shenma_refresh_token = COALESCE(VALUES(shenma_refresh_token), shenma_refresh_token),
               token_state = COALESCE(VALUES(token_state), token_state),
               token_expiry_at = COALESCE(VALUES(token_expiry_at), token_expiry_at),
               base_url = COALESCE(VALUES(base_url), base_url),
               lk_key = COALESCE(VALUES(lk_key), lk_key),
               codex_version = COALESCE(VALUES(codex_version), codex_version),
               cs_cloud_version = COALESCE(VALUES(cs_cloud_version), cs_cloud_version),
               codex_path = COALESCE(VALUES(codex_path), codex_path),
               tools_checked_at = COALESCE(VALUES(tools_checked_at), tools_checked_at),
               -- 绑定是使用者自己选的，初始化流程不碰它；
               -- 传了才写（例如"保存我的凭据选择"走专门的接口）
               env_bindings = COALESCE(VALUES(env_bindings), env_bindings),
               -- 同理：只在本次真检查过时才覆盖，避免"重试保存"把上次的结论冲掉
               agent_baseline = COALESCE(VALUES(agent_baseline), agent_baseline)`,
            [v.employeeId, v.employeeName || null, v.workspaceAgentId, v.cloudIp,
             v.deviceId || null, v.daemonId || null, v.workspaceId || null,
             v.workspaceName || null, v.workspacePath || null,
             v.initStatus, v.initError || null,
             v.token || null, v.refreshToken || null, v.tokenState || null,
             v.tokenExpiryAt || null, v.baseUrl || null, v.lkKey || null,
             (v.tools && v.tools.codex && v.tools.codex.version) || null,
             (v.tools && v.tools.cs_cloud && v.tools.cs_cloud.version) || null,
             (v.tools && v.tools.codex && v.tools.codex.path) || null,
             v.tools ? new Date() : null,
             v.envBindings !== undefined
                 ? (v.envBindings ? JSON.stringify(v.envBindings) : null) : null,
             v.agentBaseline !== undefined
                 ? (v.agentBaseline ? JSON.stringify(v.agentBaseline) : null) : null]);
    } catch (e) {
        // 同机器同路径被别人占了（uk_war_host_path）→ 明确告诉调用方
        if (e.code === 'ER_DUP_ENTRY') {
            const err = new Error(
                `这台机器上该路径已被其他工作区占用（${v.cloudIp}:${v.workspacePath}）`);
            err.status = 409;
            throw err;
        }
        throw e;
    }
}

/**
 * 只更新默认 agent 的检查结果（供页面「检查」按钮用）。
 *
 * 与 `upsertMyRuntime` 的区别：**只碰 `agent_baseline` 这一列**。检查是轻量操作，
 * 不该顺手改写 init_status / token / 工具链版本等字段。
 *
 * 检查本身不改机器配置，但结果要落库——否则刷新页面就丢，人也说不清上次查到什么。
 * 只更新已存在的行：没初始化过的机器还没有这个绑定，检查结果也无处可存，
 * 返回 `updated: false` 让调用方如实告知。
 */
async function updateAgentBaseline(employeeId, workspaceAgentId, baseline) {
    try {
        const [r] = await pool.query(
            `UPDATE ops_workspace_agent_runtime
                SET agent_baseline = ?
              WHERE employee_id = ? AND workspace_agent_id = ?`,
            [baseline ? JSON.stringify(baseline) : null, employeeId, workspaceAgentId]);
        return { updated: !!(r && r.affectedRows > 0) };
    } catch (e) {
        log.error('updateAgentBaseline 失败', e);
        return { updated: false, error: e.message };
    }
}

/**
 * 只刷新执行机的工具链版本（codex / cs-cloud），不动其它字段、不重做初始化。
 * 供「刷新信息」按钮和安装完成回调使用。
 */
async function refreshRuntimeTools({ employeeId, workspaceAgentId, cloudIp, password }) {
    if (!cloudIp || !password) return { ok: false, error: 'NO_CREDENTIAL' };
    const tools = await skillSync.probeTools(cloudIp, password);
    if (!tools.ok) return { ok: false, error: 'PROBE_FAILED', tools };
    try {
        const [r] = await pool.query(
            `UPDATE ops_workspace_agent_runtime
                SET codex_version = COALESCE(?, codex_version),
                    cs_cloud_version = COALESCE(?, cs_cloud_version),
                    codex_path = COALESCE(?, codex_path),
                    tools_checked_at = NOW()
              WHERE employee_id = ? AND workspace_agent_id = ?`,
            [tools.codex.version, tools.cs_cloud.version, tools.codex.path,
             employeeId, workspaceAgentId]);
        return { ok: true, updated: !!(r && r.affectedRows > 0), tools };
    } catch (e) {
        log.error('refreshRuntimeTools 失败', e);
        return { ok: false, error: 'DB_FAILED', detail: e.message, tools };
    }
}

/** 安装流程结束后按机器 IP 刷新：同一台机器上的所有绑定一起更新。 */
async function refreshRuntimeToolsByIp(cloudIp, password) {
    if (!cloudIp || !password) return { ok: false, error: 'NO_CREDENTIAL' };
    const tools = await skillSync.probeTools(cloudIp, password);
    if (!tools.ok) return { ok: false, error: 'PROBE_FAILED', tools };
    try {
        const [r] = await pool.query(
            `UPDATE ops_workspace_agent_runtime
                SET codex_version = COALESCE(?, codex_version),
                    cs_cloud_version = COALESCE(?, cs_cloud_version),
                    codex_path = COALESCE(?, codex_path),
                    tools_checked_at = NOW()
              WHERE cloud_ip = ?`,
            [tools.codex.version, tools.cs_cloud.version, tools.codex.path, cloudIp]);
        return { ok: true, updated: !!(r && r.affectedRows > 0), tools };
    } catch (e) {
        log.error('refreshRuntimeToolsByIp 失败', e);
        return { ok: false, error: 'DB_FAILED', detail: e.message, tools };
    }
}

/**
 * 解析"这次该用哪组技能"。
 *
 * 技能来自**模板**（公共配置）；给了工作区 id 就用它的，没给就用**预置模板**。
 */
async function resolveSkills(workspaceAgentId) {
    // skills 只返回技能：插件不参与经验库同步/下发门禁（那是技能的 SKILL.md 机制）。
    // 需要完整清单的调用方用 items。
    const pack = (tpl, source) => {
        const items = parseItems(tpl.skills_json, tpl.items_json);
        return {
            skills: items.filter(i => i.type === 'skill').map(i => i.slug),
            items,
            source,
            workspace: shapeTemplate(tpl),
        };
    };
    if (workspaceAgentId) {
        const tpl = await getTemplateRow(workspaceAgentId);
        if (!tpl) return { skills: [], items: [], source: 'not_found', workspace: null };
        return pack(tpl, 'workspace_agent');
    }
    const builtin = await getBuiltinTemplate();
    if (!builtin) return { skills: [], items: [], source: 'none', workspace: null };
    return pack(builtin, 'builtin');
}

async function getBuiltinTemplate() {
    if (!pool) return null;
    const [rows] = await pool.query(
        'SELECT * FROM ops_workspace_agent WHERE is_builtin = 1 ORDER BY id ASC LIMIT 1');
    return rows.length ? rows[0] : null;
}

/**
 * 我在执行机上的**全部**工作区绑定（含未初始化的，用于设置页展示状态）。
 * 与 listReadyRuntimes 的区别：这里不筛 init_status，页面上要能看到失败原因。
 */
async function listMyRuntimeRows(employeeId) {
    if (!pool || !employeeId) return [];
    const [rows] = await pool.query(
        `SELECT r.*, t.name AS agent_name, t.work_path AS agent_work_path, t.is_builtin
           FROM ops_workspace_agent_runtime r
           JOIN ops_workspace_agent t ON t.id = r.workspace_agent_id
          WHERE r.employee_id = ?
          ORDER BY t.is_builtin DESC, r.id ASC`, [employeeId]);
    return rows.map(r => ({
        workspace_agent_id: Number(r.workspace_agent_id),
        name: r.agent_name,
        is_builtin: !!r.is_builtin,
        cloud_ip: r.cloud_ip,
        device_id: r.device_id,
        daemon_id: r.daemon_id,
        workspace_id: r.workspace_id,
        workspace_name: r.workspace_name,
        workspace_path: r.workspace_path,
        init_status: r.init_status,
        init_error: r.init_error,
        last_init_at: r.last_init_at,
        codex_version: r.codex_version,
        cs_cloud_version: r.cs_cloud_version,
        tools_checked_at: r.tools_checked_at,
    }));
}

/**
 * 某个模板的**全部使用者**（所有在它上面初始化过执行机的人）。
 *
 * 删除模板会连带删掉这些人的运行时绑定——他们机器上的工作空间还在，
 * 但平台不再能通过这些绑定跑任务。删除前要把名单摆给操作者看，
 * 不能只问一句"确定吗"。
 */
async function listUsers(id) {
    if (!pool) return [];
    const [rows] = await pool.query(
        `SELECT employee_id, employee_name, cloud_ip, init_status, last_init_at
           FROM ops_workspace_agent_runtime
          WHERE workspace_agent_id = ?
          ORDER BY init_status = 'ok' DESC, last_init_at DESC`, [id]);
    return rows.map(r => ({
        employee_id: String(r.employee_id),
        employee_name: r.employee_name || null,
        cloud_ip: r.cloud_ip || null,
        init_status: r.init_status,
        last_init_at: r.last_init_at,
    }));
}

/**
 * 校验技能在 hub 上是否**真实存在**。
 *
 * token / workspace_id 取自该用户已初始化的运行时（hub 要登录态）。
 * 用户还没初始化过执行机时无法校验 —— 返回 `{ verified: false, reason }`，
 * 由调用方决定是"拒收"还是"放行但标记未校验"（当前策略：放行但标记）。
 *
 * @returns {Promise<{verified:boolean, missing:string[], versions:object, reason?:string}>}
 */
/** 取 hub 调用所需的 token / workspace_id；拿不到时返回原因而不是抛错。 */
async function hubContext(employeeId) {
    let vt = null;
    try {
        vt = employeeId ? await shenma.getValidToken(pool, employeeId) : null;
    } catch (e) {
        log.warn(`[工作区] 取 hub token 失败: ${e.message}`);
    }
    if (!vt || !vt.token) {
        // 别把“token 过期”说成“没有运行时”。先看看运行时到底在不在、有没有凭据，
        // 页面要给的是一句能照着处理的话。
        if (!pool || !employeeId) {
            return { error: '未获取到用户工号，无法向 hub 校验技能是否存在' };
        }
        let rows = [];
        try {
            const [r] = await pool.query(
                `SELECT shenma_token FROM ops_workspace_agent_runtime
                  WHERE employee_id = ? AND init_status = 'ok'
                  ORDER BY id ASC LIMIT 1`,
                [employeeId]);
            rows = r || [];
        } catch (_) { /* 查询失败按“没有运行时”处理 */ }
        if (!rows.length) {
            return { error: '你还没有可用的执行机运行时，无法向 hub 校验技能是否存在' };
        }
        if (!rows[0].shenma_token) {
            return { error: '执行机还没有 shenma 登录凭据，请先初始化执行机' };
        }
        return { error: 'shenma 登录凭据已失效，请重新登录或重新初始化执行机后再比对版本' };
    }
    const workspaceId = (vt.row && vt.row.workspace_id) || cfg.loadShenmaConfig().workspace_id;
    if (!workspaceId) {
        return { error: '运行时没有工作空间 id，无法向 hub 校验技能是否存在' };
    }
    return { token: vt.token, workspaceId };
}

async function checkSkillsExist(slugs, employeeId) {
    const wanted = (slugs || []).filter(Boolean).map(s => (
        typeof s === 'string'
            ? { slug: s, type: 'skill' }
            : { slug: s.slug || s.name, type: normalizeItemType(s.type) }
    )).filter(x => x.slug);
    if (!wanted.length) return { verified: true, missing: [], versions: {} };
    const hc = await hubContext(employeeId);
    if (hc.error) return { verified: false, missing: [], versions: {}, reason: hc.error };
    const versions = await skillhub.latestVersions(wanted, hc);
    const missing = wanted.filter(w => !versions[w.slug]).map(w => w.slug);
    return { verified: true, missing, versions };
}

/**
 * 加条目时自动识别类型：先当技能查，查不到再当插件查。
 * 两个都不是（或 hub 不可校验）时 type 为 null，由调用方决定默认值。
 */
async function detectItemType(slug, employeeId) {
    const hc = await hubContext(employeeId);
    if (hc.error) return { verified: false, type: null, reason: hc.error };
    const hit = await skillhub.probeItem(slug, hc);
    return { verified: true, type: hit ? hit.type : null, version: hit ? hit.version : null };
}

/**
 * 技能组增删。只改 `skills_json`，权限判断与 update 一致
 * （预置模板只有属主能改，其他模板只有创建人能改）。
 *
 * 新增时**尽量校验 hub 存在性**：能校验就校验，不存在直接 400；
 * 不能校验（用户还没初始化运行时）则放行，但响应带 `verified:false` + 原因。
 */
async function addSkill(id, slug, employeeId, opts = {}) {
    if (!pool) throw new Error('数据库未初始化');
    const cur = await getTemplateRow(id);
    if (!cur) { const e = new Error('工作区不存在'); e.status = 404; throw e; }
    assertCanModify(cur, employeeId, '修改');

    const nameErr = cfg.validateAgentSkills([{ name: slug }]);
    if (nameErr.length) {
        const e = new Error('技能名不合法'); e.status = 400; e.errors = nameErr; throw e;
    }
    // 没显式指定类型时让 hub 自己说：加插件不用用户先知道它是插件
    let type = opts.type === undefined || opts.type === null || opts.type === ''
        ? null
        : normalizeItemType(opts.type);
    const tags = normalizeTags(opts.tags);
    if (!type) {
        const det = await detectItemType(slug, employeeId);
        type = det.type || 'skill';
    }
    const skills = parseSkills(cur.skills_json);
    if (skills.includes(slug)) {
        const e = new Error(`技能组里已有 ${slug}`); e.status = 409; throw e;
    }

    const check = await checkSkillsExist([{ slug, type }], employeeId);
    if (check.verified && check.missing.length) {
        const kind = type === 'plugin' ? '插件' : '技能';
        const e = new Error(`hub 上不存在该${kind}: ${slug}`);
        e.status = 400;
        throw e;
    }

    const next = skills.concat([slug]);
    const meta = parseItemMeta(cur.items_json);
    meta[slug] = { type, tags };
    await pool.query('UPDATE ops_workspace_agent SET skills_json = ?, items_json = ? WHERE id = ?',
        [JSON.stringify(next), JSON.stringify(meta), id]);
    return {
        workspace: await getById(id, employeeId),
        verified: check.verified,
        version: check.versions[slug] || null,
        reason: check.reason || null,
        type,
        tags,
    };
}

/** 改单个条目的类型或标签（不动技能组本身）。标签是公共模板的维护内容。 */
async function updateItemMeta(id, slug, employeeId, p = {}) {
    if (!pool) throw new Error('数据库未初始化');
    const cur = await getTemplateRow(id);
    if (!cur) { const e = new Error('工作区不存在'); e.status = 404; throw e; }
    assertCanModify(cur, employeeId, '修改');
    if (!parseSkills(cur.skills_json).includes(slug)) {
        const e = new Error(`技能组里没有 ${slug}`); e.status = 404; throw e;
    }
    const meta = parseItemMeta(cur.items_json);
    const prev = meta[slug] || { type: 'skill', tags: [] };
    meta[slug] = {
        type: p.type !== undefined ? normalizeItemType(p.type) : prev.type,
        tags: p.tags !== undefined ? normalizeTags(p.tags) : prev.tags,
    };
    await pool.query('UPDATE ops_workspace_agent SET items_json = ? WHERE id = ?',
        [JSON.stringify(meta), id]);
    return { workspace: await getById(id, employeeId), item: Object.assign({ slug }, meta[slug]) };
}

async function removeSkill(id, slug, employeeId) {
    if (!pool) throw new Error('数据库未初始化');
    const cur = await getTemplateRow(id);
    if (!cur) { const e = new Error('工作区不存在'); e.status = 404; throw e; }
    assertCanModify(cur, employeeId, '修改');

    const skills = parseSkills(cur.skills_json);
    if (!skills.includes(slug)) {
        const e = new Error(`技能组里没有 ${slug}`); e.status = 404; throw e;
    }
    const next = skills.filter(s => s !== slug);
    const meta = parseItemMeta(cur.items_json);
    delete meta[slug];
    await pool.query('UPDATE ops_workspace_agent SET skills_json = ?, items_json = ? WHERE id = ?',
        [JSON.stringify(next), JSON.stringify(meta), id]);
    return { workspace: await getById(id, employeeId) };
}

/**
 * 供对话/下发：按 id 或 name 找到工作区模板，
 * 并带上**该用户**在它上面的运行时（`my_runtime`）。
 */
async function resolve(idOrName, employeeId) {
    if (!idOrName && !employeeId) return null;
    if (!idOrName) {
        // 没指定 → 预置模板 + 我的运行时
        const builtin = await getBuiltinTemplate();
        if (!builtin) return null;
        const rt = await getMyRuntime(builtin.id, employeeId);
        return shapeTemplate(builtin, rt);
    }
    const byId = /^\d+$/.test(String(idOrName)) ? await getById(Number(idOrName), employeeId) : null;
    return byId || (await getByName(String(idOrName), employeeId)) || null;
}

/**
 * 预置模板的属主：固定为这个工号，**只有他能改**（团队约定，写死在代码里；
 * 换人时同时改迁移 20261022_160000 与这里）。
 */
const BUILTIN_OWNER_ID = '59032';

/**
 * 首次 seed 预置模板：从 config/shenma.yaml 取名字/路径/技能组。
 *
 * **只在不存在时创建，已存在一律不动** —— 预置模板由属主在页面上维护，
 * 启动时若覆盖写回，属主的修改每次重启都会丢。shenma.yaml 只是首次种子值。
 */
async function seedBuiltin() {
    if (!pool) return null;
    const sc = cfg.loadShenmaConfig();
    const name = sc.workspace_name;
    const workPath = sc.workspace_dir;
    // sync_skills 支持字符串或 {slug,type,tags}，方便首次建模板时就带标签
    const seeded = normalizeItemsInput(sc.sync_skills);
    const skills = seeded.skills;
    // 首次建模板时带上声明的环境变量（之后以数据库为准，维护人可在页面增删）
    const reqVars = normalizeRequiredEnvVars(sc.required_env_vars);
    const desc = '预置：环境运维使用的工作区（首次由 config/shenma.yaml 生成，之后由维护人维护）';
    try {
        const [rows] = await pool.query(
            'SELECT * FROM ops_workspace_agent WHERE is_builtin = 1 ORDER BY id ASC LIMIT 1');
        if (rows.length) return rows[0].id;
        const [ins] = await pool.query(
            `INSERT INTO ops_workspace_agent
             (name, work_path, skills_json, items_json, description, required_env_vars, is_builtin, owner_id, created_by)
             VALUES (?, ?, ?, ?, ?, ?, 1, ?, 'system')`,
            [name, workPath, JSON.stringify(skills), JSON.stringify(seeded.meta), desc,
                reqVars && reqVars.length ? JSON.stringify(reqVars) : null, BUILTIN_OWNER_ID]);
        log.info(`[工作区] 预置模板已创建 ${name} (${workPath}) skills=${skills.join(',')}`
            + ` owner=${BUILTIN_OWNER_ID}`);
        return ins.insertId;
    } catch (e) {
        if (e.code === 'ER_DUP_ENTRY') {
            log.warn(`[工作区] 预置模板名被占用，跳过：${e.message}`);
            return null;
        }
        throw e;
    }
}

module.exports = {
    BUILTIN_OWNER_ID,
    init,
    create,
    list,
    getById,
    getByName,
    getTemplateRow,
    getMyRuntime,
    setSessionRetention,
    setAutoUpdate,
    setScopeTags,
    updateAgentBaseline,
    setEnvBindings,
    listMyRuntimeRows,
    listReadyRuntimes,
    listUsers,
    canModify,
    getSshCredential,
    expectedSkillVersions,
    update,
    remove,
    initRuntime,
    refreshRuntimeTools,
    refreshRuntimeToolsByIp,
    knowledgeInject,
    systemIdentity,
    agentBaseline,
    checkSkillsExist,
    hubContext,
    detectItemType,
    addSkill,
    updateItemMeta,
    removeSkill,
    resolveSkills,
    parseItems,
    filterItemsByTags,
    normalizeTags,
    normalizeItemType,
    ITEM_TYPES,
    resolve,
    seedBuiltin,
    getBuiltinTemplate,
    validateName,
    validateWorkPath,
};
