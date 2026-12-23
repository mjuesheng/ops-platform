/**
 * TestClaw 运维结果 API
 * 提供运维报告的增删改查接口
 * 数据存储：testclaw_results_new（主记录）+ testclaw_anomalies（检查项）
 */

const productScope = require('./inspection_product_scope');
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const logger = require('../utils/logger');
const log = logger.createLogger('testclaw');
const { parseVersion } = require('../utils/version');
const hardwareDb = require('../export_service/hardware_db');
const reportIngest = require('./report_ingest');
const { REPORT_PROTOCOL_V2 } = reportIngest;
const runLifecycle = require('./run_lifecycle');
const experienceSync = require('./experience_sync');
const workspaceAgent = require('./workspace_agent');
const lifecycle = require('./lifecycle');
const anomalyArtifact = require('./anomaly_artifact');
const anomalyItem = require('./anomaly_item');
const resultStage = require('./result_stage');
const callerTrace = require('./caller_trace');

/** JSON 列取出来是字符串；坏数据不该让详情接口 500，解析失败当没有 */
function safeParseJson(v) {
    if (v == null) return null;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (e) { return null; }
}
const ia = require('./item_action');
const cfg = require('../../config');
const { getCurrentUser } = require('../api_server/modules/auth');

// 连接会话时区为 SYSTEM（Asia/Shanghai，+08:00），NOW() 本身就是本地时间。
// 不能再把 NOW() 当作 UTC 再 CONVERT_TZ 加 8 小时，否则 create_time 会比实际
// 触发时间多 8 小时（页面配置 03:00 的巡检会显示成 11:00）。
const LOCAL_NOW_SQL = 'NOW()';

/** 本地时间戳（yyyyMMddHHmmss），与 create_time 的本地口径一致，供 result_id/task_id 内嵌时间。 */
function localStamp() {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    return d.toISOString().replace(/[-:T]/g, '').substring(0, 14);
}

let pool = null;
let hardwarePool = null;
let config = null;

function init(dbPool, hwPool, cfg) {
    pool = dbPool;
    hardwarePool = hwPool;
    config = cfg;
    // 下发前同步门禁共用同一连接池与日志
    experienceSync.init(dbPool, logger.createLogger('experience-sync'));
    // 工作区绑定用于解析"这次该同步哪组技能"
    workspaceAgent.init(dbPool);
    return router;
}

// ==================== 辅助函数 ====================

const HARDWARE_DB_MAINTAINER_WARNING = {
    code: 'HARDWARE_DB_UNAVAILABLE',
    message: '硬件库暂时不可用，维护人信息暂不展示；巡检列表其他内容正常'
};

/**
 * 维护人只是列表展示字段，硬件库不可用时降级为空映射，不能拖垮整个列表。
 * 返回 warning 供接口透传，前端做非阻塞提示。
 */
async function loadMaintainerMap(ips) {
    const map = {};
    if (!ips.length) return { map };
    let warning;
    if (hardwarePool) {
        try {
            const maintainerMapResult = await hardwareDb.getBatchClusterMaintainer(ips);
            for (const [ip, userInfo] of maintainerMapResult) {
                map[ip] = userInfo || null;
            }
        } catch (e) {
            log.warn('[硬件DB] 批量获取维护人失败，列表降级返回:', e.message);
            warning = HARDWARE_DB_MAINTAINER_WARNING;
        }
    }

    // ACG 环境不在硬件库里（硬件库只收 HCI/SCP 集群），维护人改从 env_info 读。
    // 只补硬件库没给出来的 IP，且限定 acg 产品，避免影响 HCI/SCP 的既有口径。
    const missing = ips.filter(ip => !map[ip]);
    if (missing.length && pool) {
        try {
            const [rows] = await pool.query(
                `SELECT cluster_ip, maintainer, env_user
                   FROM env_info
                  WHERE platform_product_code = 'acg'
                    AND cluster_ip IN (${missing.map(() => '?').join(',')})`,
                missing
            );
            for (const r of rows) {
                const name = String(r.maintainer || '').trim() || String(r.env_user || '').trim();
                if (name) map[r.cluster_ip] = name;
            }
        } catch (e) {
            log.warn('[维护人回落] 从 env_info 读取 ACG 维护人失败:', e.message);
        }
    }

    return warning ? { map, warning } : { map };
}

async function fetchVersionFromHardware(clusterIp) {
    if (!clusterIp) return null;
    // 优先从 env_info.product_version 读取（由定时任务从 hardware_db 同步）
    try {
        const [rows] = await pool.query(
            `SELECT product_version FROM ${productScope.rows('env_info')} WHERE cluster_ip = ? LIMIT 1`,
            [clusterIp]
        );
        if (rows.length > 0 && rows[0].product_version) {
            const { version } = parseVersion(rows[0].product_version);
            if (version) return version;
        }
    } catch (err) {
        log.warn('[TestClaw] 从 env_info 获取版本失败:', err.message);
    }
    // fallback: 从 hardware_db 查询（通过封装层）
    if (!hardwarePool) return null;
    try {
        const ver = await hardwareDb.getNodeProductVersion(clusterIp);
        if (ver) {
            const { version } = parseVersion(ver);
            return version || null;
        }
    } catch (hwErr) {
        log.warn('[TestClaw] 获取版本失败:', hwErr.message);
    }
    return null;
}

// ==================== API 接口 ====================

/**
 * 创建巡检任务（下发时调用，生成 pending 记录等待报告回填）
 * POST /api/testclaw/tasks
 * Body: { env_name, cluster_ip, test_type, init_prompt, trigger_type }
 */
router.post('/api/testclaw/tasks', async (req, res) => {
    const { env_name, cluster_ip, test_type, init_prompt, trigger_type, target_id, deadline, agent_id } = req.body;
    const triggerType = reportIngest.normalizeTriggerType(trigger_type, 'manual');

    // 取证：这个接口曾被反复用不存在的环境建出记录，而访问日志只能看到
    // [127.0.0.1]。这里记录调用方特征（UA/Referer/Cookie/回环时的进程），
    // 让"谁调的这个接口"在日志里可回答。
    const caller = callerTrace.describeCaller(req);
    log.info(`[TestClaw] 建任务请求: env=${env_name || '-'}, type=${test_type || '-'}, ` +
        `trigger=${triggerType}, target=${target_id || '-'} | ${caller}`);

    // 下发前同步（经验共享 §7）：执行机已装技能版本落后于 hub 时，先同步，
    // 同步失败/超时 → **拒绝派发**，不带旧知识去跑。
    // 比对与等待都在拿连接之前：等回执可能几十秒，不该占着连接和锁。
    // 同步哪些技能由**工作区 agent**决定（工作区即 agent，技能组挂在它身上）。
    // 未指定工作区时回退到 sync_skills 默认值。
    let conn;
    try {
        if (target_id) {
            const scope = await workspaceAgent.resolveSkills(req.body.workspace_agent_id || null);
            const gate = await experienceSync.gateBeforeDispatch(target_id,
                scope.skills.length ? { slugs: scope.skills } : {});
            if (!gate.allowed) {
                log.warn(`[TestClaw] 下发前同步失败，拒绝派发 target=${target_id}: ` +
                    JSON.stringify(gate.detail));
                return res.status(409).json({ success: false, error: gate.code, detail: gate.detail });
            }
        }
        conn = await pool.getConnection();
    } catch (e) {
        log.error('[TestClaw] 派发前准备失败:', e.message);
        return res.status(500).json({ success: false, error: 'DISPATCH_PREPARE_FAILED' });
    }

    try {
        const timestamp = localStamp();
        const randomId = crypto.randomBytes(4).toString('hex');
        const task_id = `task_${timestamp}_${randomId}`;

        // 派发前在同一事务持久 任务 + 环境/target 授权 + 固定 run 身份/代次（§7.9.2）
        await conn.beginTransaction();
        await conn.query(
            `INSERT INTO testclaw_results_new
             (result_id, env_name, cluster_ip, test_type, trigger_type, env_status, init_prompt, create_time)
             VALUES (?, ?, ?, ?, ?, 'pending', ?, ${LOCAL_NOW_SQL})`,
            [task_id, env_name || null, cluster_ip || null, test_type || null,
                triggerType, init_prompt || null]
        );
        try {
            await runLifecycle.persistRunForDispatch(conn, {
                resultId: task_id, targetId: target_id || null, envName: env_name || null,
                deadline: deadline || null,
            });
        } catch (e) {
            // run 身份持久失败（DB 不可用等）→ 启动 AI 前拒绝，不派发
            await conn.rollback();
            log.error('[TestClaw] run 身份持久失败，拒绝派发:', e.message);
            return res.status(503).json({ error: 'RUN_PERSIST_UNAVAILABLE' });
        }
        await conn.commit();

        log.info(`[TestClaw] 创建巡检任务: task_id=${task_id}, env=${env_name}, type=${test_type}, trigger=${trigger_type || 'manual'}, target=${target_id || '-'}`);        res.json({ success: true, task_id, run_execution_id: task_id, execution_epoch: 0 });
    } catch (error) {
        try { await conn.rollback(); } catch (_) { /* ignore */ }
        log.error('[TestClaw] 创建巡检任务失败:', error.message);
        res.status(500).json({ error: error.message });
    } finally {
        conn.release();
    }
});

/**
 * 更新巡检任务状态（AI 发送失败等场景调用）
 * PATCH /api/testclaw/tasks/:task_id/status
 * Body: { status }
 */
router.patch('/api/testclaw/tasks/:task_id/status', async (req, res) => {
    try {
        const { task_id } = req.params;
        const { status, error_msg } = req.body;

        const validStatuses = ['pending', 'completed', 'failed', 'timeout'];
        if (!validStatuses.includes(status)) {
            return res.status(400).json({ error: `无效状态，允许值: ${validStatuses.join('/')}` });
        }

        // 仅 failed 状态携带 error_msg 时才写入，避免 pending→timeout 自动标记场景覆盖已有错误详情
        const updates = [status];
        let setClause = `env_status = ?`;
        if (status === 'failed' && error_msg !== undefined) {
            setClause += `, error_msg = ?`;
            updates.push(String(error_msg).slice(0, 16384)); // text 字段上限保护
        }
        updates.push(task_id);

        const [result] = await pool.query(
            `UPDATE testclaw_results_new SET ${setClause} WHERE result_id = ?`,
            updates
        );

        if (result.affectedRows === 0) {
            return res.status(404).json({ error: '任务不存在' });
        }

        log.info(`[TestClaw] 更新任务状态: task_id=${task_id}, status=${status}${status === 'failed' && error_msg ? `, error=${String(error_msg).slice(0, 200)}` : ''}`);
        res.json({ success: true });
    } catch (error) {
        log.error('[TestClaw] 更新任务状态失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 上报运维结果（JSON 格式，参数同 POST /api/reports）
 * POST /api/reports/json
 * Body: { name, content, description?, source?, task_id? }
 */
router.post('/api/reports/json', async (req, res) => {
    try {
        const { name, content, description, source, task_id } = req.body;

        if (!name) {
            return res.status(400).json({ error: '缺少 name 参数' });
        }
        if (!content) {
            return res.status(400).json({ error: '缺少 content 参数' });
        }

        let raw_report;
        try {
            raw_report = JSON.parse(content);
        } catch (parseErr) {
            return res.status(400).json({ error: 'content 不是合法的 JSON 格式' });
        }

        // 来源校验：这个接口没有鉴权，任何脚本都能往运维任务表写记录。
        // 只放行"确实指向一个环境"的报告。task_id 不再是环境证据——它必须
        // 真实存在于库里（见下方归属校验），否则一律拒收。
        // 调试技能请带 X-Ops-Report-Mode: validate-only，只校验、不落库。
        const normalizedTaskId = reportIngest.normalizeTaskId(task_id);
        // legacy 客户端把 task_id 放在报告内容里（raw_report.task_id），
        // 而 push_to_dfx.py 只在 v2 才把它提升到 HTTP 顶层字段。
        // 这里做一次兼容：内容里有、且真实存在，就作为关联凭据。
        const contentTaskId = reportIngest.normalizeTaskId(raw_report.task_id);
        if (req.productCode) {
            const env = raw_report.env_context || {};
            const taskIds = [normalizedTaskId, contentTaskId].filter(Boolean);
            if (!await productScope.belongs(pool, 'testclaw_results_new', 'result_id', taskIds) ||
                !await productScope.ownsEnvironments(pool, [env.cluster_ip, env.init_ip])) {
                return res.status(404).json({error: '当前产品下找不到报告对应的巡检或环境'});
            }
        }
        // 报告显式带了来源才覆盖；否则 UPDATE 时保留任务行创建时的值。
        const reportTriggerType = reportIngest.normalizeTriggerType(req.body.trigger_type, null);
        const dryRun = req.get('x-ops-report-mode') === 'validate-only'
            || req.body.dry_run === true;
        {
            const ec = raw_report.env_context || {};
            const verdict = reportIngest.looksLikeRealReport({
                taskId: normalizedTaskId,
                envName: name || ec.env_name,
                clusterIp: ec.cluster_ip || ec.init_ip,
                envCtx: ec,
            });
            if (!verdict.ok) {
                log.warn(`[报告入库] 拒收：不像真实巡检报告（name=${JSON.stringify(String(name).slice(0, 60))}, `
                    + `task_id=${normalizedTaskId || '无'}, 原因=${verdict.reason}）`);
                return res.status(400).json({
                    error: '报告缺少环境标识（需要 env_context 中的 cluster_ip/init_ip，'
                        + '或形如 hci-198.51.100.13 的环境名），不予入库',
                    code: 'NOT_AN_INSPECTION_REPORT',
                    reason: verdict.reason,
                });
            }
            if (dryRun) {
                const v = reportIngest.validateReport(
                    raw_report, req.body.report_protocol_version || 'legacy');
                log.info(`[报告入库] dry-run 校验：name=${JSON.stringify(String(name).slice(0, 60))}, `
                    + `task_id=${normalizedTaskId || '无'}, shape=${verdict.reason}, valid=${v.ok}`);
                return res.status(v.ok ? 200 : (v.httpStatus || 400)).json({
                    success: v.ok, persisted: false, dry_run: true,
                    accepted: v.ok, reason: verdict.reason,
                    error: v.ok ? undefined : v.code,
                    detail: v.detail, warnings: v.warnings,
                });
            }
        }

        // v2 报告走稳定关联接收（§6.5）；legacy 保持原路径
        const protocolVersion = req.body.report_protocol_version || 'legacy';
        if (protocolVersion === REPORT_PROTOCOL_V2) {
            // 兼容 legacy 客户端：task_id 在报告内容里、且真实存在时，作为关联凭据。
            let v2TaskId = normalizedTaskId;
            if (!v2TaskId && contentTaskId) {
                const [contentRows] = await pool.query(
                    `SELECT 1 FROM ${productScope.rows('testclaw_results_new')} WHERE result_id = ? LIMIT 1`, [contentTaskId]);
                if (contentRows.length) v2TaskId = contentTaskId;
            }
            const envCtx0 = raw_report.env_context || {};
            const clusterIp0 = envCtx0.cluster_ip || envCtx0.init_ip;
            const productVersion0 = await fetchVersionFromHardware(clusterIp0);
            const r = await reportIngest.ingestReport(
                { pool, log },
                {
                    raw_report, protocol_version: protocolVersion,
                    report_revision: req.body.report_revision || 0,
                    task_id: v2TaskId,
                    // env_name 存环境标识，不存报告标题（"… 运维报告"）；标题在 raw_report.name 里。
                    env_name: envCtx0.env_name || clusterIp0 || name,
                    trigger_type: reportTriggerType,
                    init_prompt: [description, source].filter(Boolean).join(' | '),
                    product_version: productVersion0, envCtx: envCtx0,
                    stats: raw_report.stats || {},
                    check_completeness: req.body.check_completeness || raw_report.check_completeness || 'unknown',
                    completion_source: req.body.completion_source || 'skill',
                    knowledge_revision: req.body.knowledge_revision || raw_report.experience_revision || null,
                });
            return res.status(r.httpStatus).json(r.body);
        }

        const contentSize = Buffer.byteLength(content, 'utf8');
        const maxSizeMB = config.loadReportConfig().max_file_size_mb || 50;
        if (contentSize > maxSizeMB * 1024 * 1024) {
            return res.status(400).json({ error: `报告内容超过限制(${maxSizeMB}MB)` });
        }

        const timestamp = localStamp();
        const randomId = crypto.randomBytes(4).toString('hex');
        const result_id = `${timestamp}_${randomId}`;

        const envCtx = raw_report.env_context || {};
        const stats = raw_report.stats || {};
        const anomalies = raw_report.anomalies || [];
        const clusterIp = envCtx.cluster_ip || envCtx.init_ip;
        // env_name 存环境标识，不存报告标题（"… 运维报告"）；标题在 raw_report.name 里。
        const env_name = envCtx.env_name || clusterIp || name;

        // 归属校验：顶层 task_id 必须真实存在；只有报告内容里的 task_id
        // 真实存在才用于关联；两者都没有的独立报告必须指向 env_info 里已登记的环境。
        // 否则调试/探针流量会直接进运维历史库。
        let effectiveTaskId = normalizedTaskId;
        if (!effectiveTaskId && contentTaskId) {
            const [contentRows] = await pool.query(
                `SELECT id, result_id FROM ${productScope.rows('testclaw_results_new')} WHERE result_id = ? LIMIT 1`,
                [contentTaskId]
            );
            if (contentRows.length > 0) {
                effectiveTaskId = contentRows[0].result_id;
                log.info(`[TestClaw] 按报告内容 task_id 关联: ${effectiveTaskId}`);
            }
        }

        let matchedResultId = null;
        let isTaskUpdate = false;
        if (normalizedTaskId) {
            const [existing] = await pool.query(
                `SELECT id, result_id FROM ${productScope.rows('testclaw_results_new')} WHERE result_id = ?`,
                [normalizedTaskId]
            );
            if (existing.length > 0) {
                matchedResultId = existing[0].result_id;
                isTaskUpdate = true;
                log.info(`[TestClaw] task_id 匹配成功: ${normalizedTaskId} → 更新现有记录`);
            } else {
                // 带上产品上下文：这个接口曾被产品域过滤误杀（task_id 属 acg
                // 但请求带 hci 头 → 查不到 → 409），记清楚才查得动。
                log.warn(`[TestClaw] 拒收：task_id 不存在（${normalizedTaskId}）`
                    + ` product=${req.productCode || '无'} path=${req.path}`
                    + ` ua=${JSON.stringify(String(req.get('user-agent') || '').slice(0, 40))}`);
                return res.status(409).json({
                    error: 'task_id 不存在，报告未入库；调试请用 X-Ops-Report-Mode: validate-only',
                    code: 'TASK_NOT_FOUND',
                    task_id: normalizedTaskId,
                    product_scope: req.productCode || null,
                });
            }
        } else if (effectiveTaskId) {
            matchedResultId = effectiveTaskId;
            isTaskUpdate = true;
        } else {
            const knownIp = clusterIp || reportIngest.extractIpFromText(env_name)
                || reportIngest.extractIpFromText(envCtx.env_name);
            const [envRows] = knownIp
                ? await pool.query(`SELECT 1 FROM ${productScope.rows('env_info')} WHERE cluster_ip = ? LIMIT 1`, [knownIp])
                : [[]];
            if (!knownIp || !envRows.length) {
                log.warn(`[TestClaw] 拒收：未指向已登记环境（cluster_ip=${knownIp || '无'}, `
                    + `env_name=${envCtx.env_name || '无'}）`);
                return res.status(422).json({
                    error: '报告未指向已登记环境，未入库；调试请用 X-Ops-Report-Mode: validate-only',
                    code: 'UNKNOWN_ENVIRONMENT',
                    cluster_ip: knownIp || null,
                });
            }
        }

        const productVersion = await fetchVersionFromHardware(clusterIp);
        const init_prompt = [description, source].filter(Boolean).join(' | ');

        // task_id 匹配已在上面完成。只要 result_id 命中就走 UPDATE（不限制 env_status）——
        // 历史只允许 pending 才更新，导致 failed（90分钟超时扫描或 csc.chat 启动失败）的 task
        // 永远等不到 AI 推送回填，AI 推送被迫走 INSERT 兜底，造成"一失败一成功"双记录。
        const finalResultId = isTaskUpdate ? matchedResultId : result_id;

        const connection = await pool.getConnection();
        try {
            await connection.beginTransaction();

            if (isTaskUpdate) {
                // UPDATE 已有 task_ 记录：填入报告数据，状态改为 completed（覆盖原 pending/failed 状态）
                await connection.query(
                    `UPDATE testclaw_results_new SET
                      env_status = 'completed', report_time = ?, init_time = ?,
                      test_executed = ?, frontend_authenticated = ?,
                      suspected_bug = ?, known_bug = ?, known_non_bug = ?, pending = ?,
                      total = ?, actionable_count = ?,
                      env_context = ?, stats = ?, init_prompt = ?,
                      raw_report = ?, product_version = ?, env_name = ?,
                      trigger_type = COALESCE(?, trigger_type),
                      source_task_id = COALESCE(?, source_task_id)
                     WHERE result_id = ?`,
                    [
                        raw_report.report_time || null,
                        envCtx.init_time || null,
                        envCtx.test_execution_time?.executed ? 1 : 0,
                        envCtx.frontend_authenticated ? 1 : 0,
                        stats.suspected_bug || 0,
                        stats.known_bug || 0,
                        stats.known_non_bug || 0,
                        stats.pending || 0,
                        stats.total || 0,
                        stats.actionable_count || 0,
                        JSON.stringify(envCtx),
                        JSON.stringify(stats),
                        init_prompt || null,
                        JSON.stringify(raw_report),
                        productVersion || null,
                        env_name || null,
                        reportTriggerType,
                        effectiveTaskId || null,
                        matchedResultId
                    ]
                );
            } else {
                // 兜底：原有 INSERT 逻辑（task_id 为空或未匹配到）
                await connection.query(
                    `INSERT INTO testclaw_results_new
                     (result_id, env_name, test_type, trigger_type, cluster_ip,
                      report_time, init_time,
                      env_status, test_executed, frontend_authenticated,
                      suspected_bug, known_bug, known_non_bug, pending, total, actionable_count,
                      env_context, stats, init_prompt, raw_report, product_version)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        result_id,
                        env_name,
                        envCtx.test_type || null,
                        reportTriggerType || 'external',
                        clusterIp || null,
                        raw_report.report_time || null,
                        envCtx.init_time || null,
                        envCtx.status || 'unknown',
                        envCtx.test_execution_time?.executed ? 1 : 0,
                        envCtx.frontend_authenticated ? 1 : 0,
                        stats.suspected_bug || 0,
                        stats.known_bug || 0,
                        stats.known_non_bug || 0,
                        stats.pending || 0,
                        stats.total || 0,
                        stats.actionable_count || 0,
                        JSON.stringify(envCtx),
                        JSON.stringify(stats),
                        init_prompt || null,
                        JSON.stringify(raw_report),
                        productVersion || null
                    ]
                );
            }

            if (anomalies.length > 0) {
                const anomalyValues = anomalies.map(a => {
                    const raw = a.raw_data || {};
                    // 新格式：type/description 在 raw_data 内部，顶层可能为空
                    // type 统一从 raw_data 内部提取（优先级高于顶层 a.type），确保新格式 raw_log.type 优先于 otype
                    const source = a.source || '';
                    let type = '';
                    // SCP 的 /ulogs 没有 type：操作名在 action，对象类型在 object_type；
                    // ACG 控制台日志用 api_type。少这几个字段时 SCP/ACG 的类型列会整列空白。
                    if (source === '操作日志') type = raw.raw_log?.type || raw.raw_log?.otype || raw.raw_log?.alert_type
                        || raw.raw_log?.action || raw.raw_log?.api_type || raw.raw_log?.object_type || a.type || '';
                    else if (source === '前台告警') type = raw.raw_alert?.type || raw.raw_alert?.alert_type || raw.raw_alert?.object_type || a.type || '';
                    else if (source === '专项检查') type = raw.raw_check?.['名称'] || raw.raw_check?.name || a.type || '';
                    else if (source === '测试日志') type = raw.log_path ? '测试日志' : (a.type || '');
                    if (!type) type = a.type || '';
                    // description 统一从 raw_data 内部优先提取
                    let description = (raw.all_descriptions || [])[0] || raw.description || raw.raw_log?.description || raw.raw_alert?.description || a.description || '';
                    const matchResult = raw.match_result || a.match_result || {};
                    return [
                        finalResultId,
                        source || null,
                        type || null,
                        description || null,
                        a.verdict || null,
                        a.verdict_label || null,
                        a.is_actionable ? 1 : 0,
                        matchResult.match_percent || null,
                        matchResult.experience_id || null,
                        matchResult.经验描述 || null,
                        matchResult.经验依据 || null,
                        JSON.stringify(raw)
                    ];
                });
                await connection.query(
                    `INSERT INTO testclaw_anomalies
                     (result_id, source, type, description, verdict, verdict_label,
                      is_actionable, match_percent, experience_id, experience_desc,
                      experience_basis, raw_data)
                     VALUES ?`,
                    [anomalyValues]
                );
            }

            await connection.commit();
            if (isTaskUpdate) {
                log.info(`[TestClaw] JSON上报(更新)成功: ${matchedResultId}, 检查项: ${anomalies.length}, version=${productVersion}`);
                res.json({ success: true, result_id: matchedResultId, updated: true, item_count: anomalies.length });
            } else {
                log.info(`[TestClaw] JSON上报成功: ${result_id}, 检查项: ${anomalies.length}, version=${productVersion}`);
                res.json({ success: true, result_id, item_count: anomalies.length });
            }
        } catch (err) {
            await connection.rollback();
            throw err;
        } finally {
            connection.release();
        }
    } catch (error) {
        log.error('[TestClaw] JSON上报失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 列出所有运维结果
 * GET /api/testclaw/results
 */
router.get('/api/testclaw/results', async (req, res) => {
    try {
        // 超时兜底（on-read，不依赖定时任务）：
        // 生产由 checkScheduledTasks 每分钟把"pending 超过 90 分钟"的记录标成 failed；
        // 测试环境 OPS_DISABLE_SCHEDULER=1 时那个调度器不启动，兜底就永不执行，
        // 记录会一直停在 pending（页面显示"查询中"）。这里按同一口径兜一次，
        // 阈值与原因文案都取自 ops.TC_TASK_TIMEOUT_MINUTES，两边表现一致。
        try {
            // 延迟 require：ops.js 体量大，且与 testclaw 之前无顶部互相引用，
            // 保持在函数内引用（与本文件 830 行同一风格），避免加载顺序问题。
            const opsModule = require('./ops');
            const timeoutMinutes = opsModule.tcTaskTimeoutMinutes();
            const [timeoutResult] = await pool.query(
                `UPDATE testclaw_results_new
                 SET env_status = 'failed',
                     error_msg = COALESCE(error_msg, CONCAT('巡检超时：', ?, ' 分钟内 AI 未提交报告')),
                     stop_reason = COALESCE(stop_reason, 'timeout'),
                     -- 兜底收口同样要落结束时间（与定时扫描、watchdog 口径一致）
                     finished_at = COALESCE(finished_at, ${LOCAL_NOW_SQL})
                 WHERE env_status = 'pending'
                   AND create_time < DATE_SUB(${LOCAL_NOW_SQL}, INTERVAL ? MINUTE)
                   ${req.productCode ? 'AND platform_product_code = ?' : ''}`,
                req.productCode
                    ? [timeoutMinutes, timeoutMinutes, req.productCode]
                    : [timeoutMinutes, timeoutMinutes]
            );
            if (timeoutResult.affectedRows > 0) {
                log.info(`[TestClaw] 标记超时任务: ${timeoutResult.affectedRows} 条（超过${timeoutMinutes}分钟）`);
            }
        } catch (e) {
            log.warn('[TestClaw] 标记超时任务失败:', e.message);
        }

        const { env_name, hide_empty, include_test } = req.query;
        // 真分页：前端只请求当前页。limit 钳制上限，避免又变回全量拉取。
        const pageNum = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
        const pageSize = Math.min(500, Math.max(1, parseInt(req.query.limit || '20', 10) || 20));
        const offset = (pageNum - 1) * pageSize;

        let whereClause = 'WHERE 1=1';
        const params = [];

        if (env_name) {
            whereClause += ' AND env_name LIKE ?';
            params.push(`%${env_name}%`);
        }

        // 列筛选：SmartTable serverSide 传 JSON，形如 {"test_status":["failed"]}
        let filters = {};
        if (req.query.filters) {
            try { filters = JSON.parse(req.query.filters) || {}; } catch (e) { filters = {}; }
        }
        const filterValues = key => {
            const v = filters[key];
            if (v == null) return [];
            return (Array.isArray(v) ? v : [v]).map(String).filter(Boolean);
        };
        const addInFilter = (expr, values) => {
            if (!values.length) return;
            whereClause += ` AND ${expr} IN (${values.map(() => '?').join(',')})`;
            params.push(...values);
        };

        const statusFilter = buildStatusFilter(filterValues('test_status'));
        if (statusFilter) {
            whereClause += ` AND ${statusFilter.clause}`;
            params.push(...statusFilter.params);
        }
        addInFilter('t.test_type', filterValues('test_type'));
        addInFilter('t.product_version', filterValues('version'));
        addInFilter('t.cluster_ip', filterValues('cluster_ip'));
        // 「只看我的」按记录的执行人过滤。codex_employee_id 是触发巡检时写入的
        // 工号，定时任务同样会带；不能用硬件库的维护人代替——环境认领人
        // 和实际跑巡检的人常常不是同一个。
        addInFilter('t.codex_employee_id', filterValues('operator'));

        const timeFilter = buildResultTimeRangeFilter(filters.report_time);
        if (timeFilter) {
            whereClause += ` AND ${timeFilter.clause}`;
            params.push(...timeFilter.params);
        }

        // 产品/维护人来自 hardware_db，不能直接 SQL 过滤：先把选中的名称
        // 映射回集群 IP，再按 IP 过滤。只在真的用到这两个筛选时才查映射。
        const productFilter = filterValues('product');
        const maintainerFilter = filterValues('maintainer');
        if (productFilter.length || maintainerFilter.length) {
            const meta = await resultIpMeta();
            let ips = null;
            if (productFilter.length) {
                const matched = Object.keys(meta.productByIp)
                    .filter(ip => productFilter.includes(meta.productByIp[ip]));
                ips = matched;
            }
            if (maintainerFilter.length) {
                const matched = Object.keys(meta.maintainerByIp)
                    .filter(ip => maintainerFilter.includes(meta.maintainerByIp[ip]));
                ips = ips === null ? matched : ips.filter(ip => matched.includes(ip));
            }
            if (!ips || !ips.length) {
                whereClause += ' AND 1=0';
            } else {
                addInFilter('t.cluster_ip', ips);
            }
        }

        // 文本搜索：环境名/集群IP/版本/结果ID
        const search = String(req.query.search || '').trim();
        if (search) {
            const like = `%${search}%`;
            whereClause += ' AND (t.env_name LIKE ? OR t.cluster_ip LIKE ?'
                + ' OR t.product_version LIKE ? OR t.result_id LIKE ?)';
            params.push(like, like, like, like);
        }

        // 默认显示全部状态：failed / timeout / pending 都是有效运行态，
        // 不能藏起来，否则真实的失败巡检会失去可见性。
        // 只有主动传 hide_empty=1 才隐藏"建了任务但无报告"的空壳。
        if (hide_empty === '1' || hide_empty === 'true') {
            whereClause += " AND NOT (t.result_id LIKE 'task\\_%' AND t.raw_report IS NULL"
                + " AND t.env_status IN ('pending','failed','timeout'))";
        }

        // 默认隐藏调试/探针命名；清理历史数据时带 include_test=1 查看。
        if (include_test !== '1' && include_test !== 'true') {
            whereClause += " AND NOT (COALESCE(t.env_name,'') LIKE 'probe%'"
                + " OR COALESCE(t.env_name,'') IN ('t','unknown')"
                + " OR COALESCE(t.init_prompt,'') LIKE 'probe%')";
        }

        // 审核状态是逐条现算的多表聚合，不能直接写进 SQL。先按其余条件取出
        // 候选 result_id，算出每条各状态的数量，只保留选中状态 > 0 的结果；
        // 这样分页和 total 仍然准确（已闭环不作为过滤项）。
        const reviewStages = normalizeReviewFilterStages(filterValues('review_status'));
        if (reviewStages.length) {
            const [candRows] = await pool.query(
                `SELECT t.result_id FROM testclaw_results_new t ${whereClause}`,
                params
            );
            const candidates = candRows.map(r => r.result_id).filter(Boolean);
            let matched = candidates;
            if (candidates.length) {
                try {
                    const stageMap = await resultStage.computeResultStageCounts(pool, candidates);
                    matched = filterResultIdsByStage(stageMap, candidates, reviewStages);
                } catch (e) {
                    log.warn('[TestClaw] 审核状态过滤计算失败，忽略该过滤:', e.message);
                }
            }
            if (matched.length) {
                addInFilter('t.result_id', matched);
            } else {
                whereClause += ' AND 1=0';
            }
        }

        const [rows] = await pool.query(
            `SELECT t.id, t.result_id, t.env_name, t.test_type, t.cluster_ip,
                    t.report_time, t.env_context, t.env_status,
                    t.total, t.known_non_bug AS not_bug, t.suspected_bug,
                    t.known_bug AS bug, t.pending, t.actionable_count,
                    t.confirm_status, t.product_version, t.create_time,
                    t.error_msg, t.codex_thread_id,
                    t.ops_progress_stage, t.ops_progress_done, t.ops_progress_total,
                    t.last_progress_at, t.ops_nudge_count
             FROM ${productScope.rows('testclaw_results_new', 't')}
             ${whereClause}
             ${resultOrderBy(req.query.sortColumn, req.query.sortDirection)}
             LIMIT ? OFFSET ?`,
            [...params, pageSize, offset]
        );

        const [countRows] = await pool.query(
            `SELECT COUNT(*) as total FROM ${productScope.rows('testclaw_results_new', 't')} ${whereClause}`,
            params
        );

        // 从 hardware_db.cluster 批量获取维护人，注入到每行
        const ips = await productScope.currentEnvironmentIps(pool, [...new Set(rows.map(r => r.cluster_ip).filter(Boolean))]);
        const maintainerLookup = await loadMaintainerMap(ips);
        const maintainerMap = maintainerLookup.map;
        const warnings = maintainerLookup.warning ? [maintainerLookup.warning] : [];

        // 待人工处理没有独立的结果表列（results 表只存四个历史计数，
        // manual_processing 是后加的判定桶），按一次聚合查询从 anomalies 现算，
        // 避免给表加列再回填历史数据。
        const manualMap = {};
        if (rows.length) {
            const resultIds = rows.map(r => r.result_id).filter(Boolean);
            if (resultIds.length) {
                const [mpRows] = await pool.query(
                    `SELECT result_id, COUNT(*) AS cnt FROM ${productScope.rows('testclaw_anomalies')}
                      WHERE result_id IN (?) AND is_current = 1
                        AND verdict = 'manual_processing'
                      GROUP BY result_id`,
                    [resultIds]
                );
                mpRows.forEach(x => { manualMap[x.result_id] = Number(x.cnt) || 0; });
            }
        }

        // 审核状态三分类（待处理/AI处理中/已闭环）要现算：ops_anomaly_item.stage
        // 是快照会过期，前端全按现算的 stage 渲染。只算当前页的 result_id，
        // 算不出就整列留空，不影响列表其余列。
        let stageMap = new Map();
        if (rows.length) {
            const rids = rows.map(r => r.result_id).filter(Boolean);
            if (rids.length) {
                try {
                    stageMap = await resultStage.computeResultStageCounts(pool, rids);
                } catch (e) {
                    log.warn('[TestClaw] 计算审核状态失败，该列留空:', e.message);
                }
            }
        }

        const data = rows.map(r => buildResultListRow(r, maintainerMap, manualMap, stageMap));

        res.json({
            data,
            total: countRows[0].total,
            page: pageNum,
            limit: pageSize,
            warnings
        });
    } catch (error) {
        log.error('[TestClaw] 获取列表失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 列筛选的候选值（全量，不随当前页变化）
 * GET /api/testclaw/results/filter-options
 *
 * 改服务端分页后前端只有当前页数据，筛选下拉不能再从行数据里现取，
 * 否则选项会只剩这一页出现过的值。这里按与列表相同的可见性口径返回
 * DISTINCT 值；产品/维护人来自 hardware_db，按集群 IP 映射。
 *
 * 注意：必须声明在 `/results/:id` 之前，否则会被 :id 路由捕获。
 */
router.get('/api/testclaw/results/filter-options', async (req, res) => {
    try {
        const includeTest = req.query.include_test === '1' || req.query.include_test === 'true';
        let visible = 'WHERE 1=1';
        if (!includeTest) {
            visible += " AND NOT (COALESCE(t.env_name,'') LIKE 'probe%'"
                + " OR COALESCE(t.env_name,'') IN ('t','unknown')"
                + " OR COALESCE(t.init_prompt,'') LIKE 'probe%')";
        }
        const [rows] = await pool.query(
            `SELECT DISTINCT ${RESULT_STATUS_SQL} AS status, t.confirm_status,
                    t.test_type, t.product_version, t.cluster_ip
               FROM ${productScope.rows('testclaw_results_new', 't')}
               ${visible}`);
        const uniq = (arr) => [...new Set(arr.filter(Boolean).map(String))]
            .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
        const status = [];
        const testType = [];
        const version = [];
        const clusterIp = [];
        for (const r of rows) {
            if (r.status) status.push(r.status);
            // 状态列会把已确认记录显示成「已审核」，筛选项里也要有这个值。
            if (r.confirm_status === 'confirmed') status.push('confirmed');
            if (r.test_type) testType.push(r.test_type);
            if (r.product_version) version.push(r.product_version);
            if (r.cluster_ip) clusterIp.push(r.cluster_ip);
        }
        const meta = await resultIpMeta();
        const visibleIps = new Set(clusterIp);
        const productByIp = {};
        const maintainerByIp = {};
        for (const ip of visibleIps) {
            if (meta.productByIp[ip]) productByIp[ip] = meta.productByIp[ip];
            if (meta.maintainerByIp[ip]) maintainerByIp[ip] = meta.maintainerByIp[ip];
        }
        const product = uniq(Object.values(productByIp));
        const maintainer = uniq(Object.values(maintainerByIp));
        res.json({
            test_status: uniq(status),
            test_type: uniq(testType),
            version: uniq(version),
            cluster_ip: uniq(clusterIp),
            product,
            maintainer,
            // 当前页渲染产品列用；筛选下拉不需要，但省一次 /products 请求
            product_by_ip: productByIp,
            maintainer_by_ip: maintainerByIp,
        });
    } catch (error) {
        log.error(`获取运维历史筛选选项失败: ${error.message}`);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取单个运维结果详情
 * GET /api/testclaw/results/:id
 */
/**
 * 重新执行一次运维巡检
 * POST /api/testclaw/results/:id/rerun
 * Body: { mode: 'new' | 'overwrite' }   默认 new
 *
 * 用途：有的巡检结果明显有问题（环境不通、AI 理解偏了），用户想原样再跑一次。
 *
 * 为什么不能直接复用记录里的 init_prompt：报告回填时那一列被覆盖成了摘要
 * （「…巡检报告，疑似BUG=0… | xxx环境运维」），已经不是当初下发的原文。
 * 所以这里按 cluster_ip 重新取凭据、重新渲染提示词——口径与定时任务一致。
 *
 * new：新建一条记录，retry_of_run_id 指向原记录（原记录保留，便于对比）
 * overwrite：复用原任务号，整单作废本轮结果及审核链路（异常/审核/问题项/
 *            动作/批次等硬删除，外部问题单和审计事件保留），重新下发
 */
router.post('/api/testclaw/results/:id/rerun', async (req, res) => {
    try {
        const mode = req.body?.mode === 'overwrite' ? 'overwrite' : 'new';

        const [rows] = await pool.query(
            `SELECT * FROM ${productScope.rows('testclaw_results_new')} WHERE id = ? LIMIT 1`,
            [req.params.id]
        );
        if (rows.length === 0) {
            return res.status(404).json({ success: false, message: '巡检记录不存在' });
        }

        const currentUser = getCurrentUser(req);
        const employeeId = currentUser?.userid || currentUser?.name || currentUser?.username;
        if (!employeeId) {
            return res.status(401).json({ success: false, message: '未获取到用户工号' });
        }

        // 覆盖模式复用原任务号；原巡检还在跑时旧会话可能在新会话之后推报告，
        // 把新结果覆盖掉。先拦住，等结束再重跑，或改选“新建一条记录”。
        if (mode === 'overwrite' && ['pending', 'test_running'].includes(rows[0].env_status)) {
            return res.status(409).json({
                success: false,
                code: 'RUN_IN_PROGRESS',
                message: '原巡检仍在执行，不能覆盖；请等结束后重跑，或选择“新建一条记录”',
            });
        }

        const opsModule = require('./ops');
        const out = await opsModule.rerunInspection({ row: rows[0], employeeId: String(employeeId), mode });
        if (!out.ok) {
            // 凭据/运行时缺失是"当前环境不满足"，不是服务端错误；
            // 还有正在执行的审核/动作时是状态冲突
            const status = out.code === 'NOT_FOUND' ? 404
                : out.code === 'DISPATCH_FAILED' ? 502
                    : out.code === 'REVIEW_IN_PROGRESS' ? 409
                        : 400;
            return res.status(status).json({ success: false, code: out.code, message: out.message, task_id: out.task_id });
        }
        res.json({ success: true, task_id: out.task_id, mode: out.mode, types: out.types });
    } catch (err) {
        log.error(`[POST /api/testclaw/results/${req.params.id}/rerun] ${err.message}`);
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get('/api/testclaw/results/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const [rows] = await pool.query(
            `SELECT * FROM ${productScope.rows('testclaw_results_new')} WHERE id = ?`,
            [id]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: '结果不存在' });
        }

        // 只取本轮报告仍有效的异常。报告重推（追加）会把旧异常的 is_current
        // 置 0，不过滤的话详情页会同时列出上一轮的异常和它们的审核链路。
        //
        // 带 page/limit 时走真分页：筛选/排序在 SQL 完成，只返回当前页。
        const resultId = rows[0].result_id;
        // 详情页是「待审记录正在生成」的展示点：先把有草稿的无需处理项
        // 回流成 pending（幂等），避免用户刷新也永远等不到审核行。
        try {
            await require('./anomaly_review_api').backfillPendingReviews(resultId);
        } catch (e) {
            log.warn(`详情页补齐待审记录失败 result=${resultId}: ${e.message}`);
        }
        const paged = req.query.page != null || req.query.limit != null;
        let anomalyTotal = null;
        let anomalies;
        let filterOptions = null;
        if (paged) {
            const pageNum = Math.max(1, parseInt(req.query.page || '1', 10) || 1);
            const pageSize = Math.min(500, Math.max(1, parseInt(req.query.limit || '50', 10) || 50));
            const { where, params: fparams } = buildAnomalyWhere(
                resultId, parseFilterJson(req.query.filters), String(req.query.search || '').trim());
            const sortExpr = anomalyOrderBy(req.query.sortColumn);
            const sortDir = String(req.query.sortDirection || '').toLowerCase() === 'desc' ? 'DESC' : 'ASC';
            const [countRows] = await pool.query(
                `SELECT COUNT(*) AS total FROM ${productScope.rows('testclaw_anomalies', 'a')}
                   LEFT JOIN ${productScope.rows('ops_anomaly_item', 'i')}
                     ON i.anomaly_id = a.id AND i.result_id = a.result_id
                  ${where}`, fparams);
            anomalyTotal = countRows[0].total;
            // raw_data 单条能到数百 KB，带 a.* 进 filesort 会超过 sort_buffer_size
            // （默认 256KB）直接报 1038 Out of sort memory。排序分页只在窄列上做，
            // 拿到 id 后再按主键回表取整行——顺序以 id 列表为准。
            // 表名仍走产品作用域派生表；回表按 id 取整行，id 来自已过滤的结果，不越权。
            const [pageIdRows] = await pool.query(
                `SELECT a.id FROM ${productScope.rows('testclaw_anomalies', 'a')}
                   LEFT JOIN ${productScope.rows('ops_anomaly_item', 'i')}
                     ON i.anomaly_id = a.id AND i.result_id = a.result_id
                  ${where}
                  ORDER BY ${sortExpr} ${sortDir}, a.id ASC
                  LIMIT ? OFFSET ?`,
                [...fparams, pageSize, (pageNum - 1) * pageSize]);
            const pageIds = pageIdRows.map(r => r.id);
            if (pageIds.length) {
                const [wideRows] = await pool.query(
                    'SELECT * FROM testclaw_anomalies WHERE id IN (?)', [pageIds]);
                const byId = new Map(wideRows.map(r => [r.id, r]));
                anomalies = pageIds.map(pid => byId.get(pid)).filter(Boolean);
            } else {
                anomalies = [];
            }
            // 真分页后当前页代表不了全量，列筛选的候选值必须单独给。
            // 状态是派生文字（阶段 + 两个维度），按与前端同一套规则现算后去重。
            const [optRows] = await pool.query(
                `SELECT a.source, a.type, a.verdict, a.disposition, i.stage,
                        i.process_state, i.diagnose_state,
                        EXISTS (SELECT 1 FROM ops_anomaly_action aa WHERE aa.item_id = i.id) AS dispatched
                   FROM ${productScope.rows('testclaw_anomalies', 'a')}
                   LEFT JOIN ${productScope.rows('ops_anomaly_item', 'i')}
                     ON i.anomaly_id = a.id AND i.result_id = a.result_id
                  WHERE a.result_id = ? AND a.is_current = 1`, [resultId]);
            const uniqSorted = key => [...new Set(optRows
                .map(r => r[key])
                .filter(v => v != null && v !== ''))]
                .map(String)
                .sort((x, y) => x.localeCompare(y, 'zh-CN', { numeric: true }));
            const statusSet = new Set();
            let hasUntouched = false;
            let hasFollowup = false;
            optRows.forEach(r => {
                const label = anomalyStatusLabel(r.stage, r.process_state, r.diagnose_state, r.verdict);
                if (label) statusSet.add(label);
                const bucket = resultStage.classifyStage(r.verdict, r.stage, null, !!r.dispatched);
                if (bucket === 'untouched') hasUntouched = true;
                else if (bucket === 'followup') hasFollowup = true;
            });
            if (hasUntouched) statusSet.add('未处理');
            if (hasFollowup) statusSet.add('待跟进');
            filterOptions = {
                source: uniqSorted('source'),
                type: uniqSorted('type'),
                verdict: uniqSorted('verdict'),
                disposition: uniqSorted('disposition'),
                status: ANOMALY_STATUS_OPTION_ORDER.filter(l => statusSet.has(l)),
            };
        } else {
            // 和分页分支同一个坑：WHERE result_id 走 uk_result_item，ORDER BY id 只能
            // filesort，raw_data 一宽就超过 sort_buffer_size 报 1038。这里不在 SQL 里
            // 排序，取回来按 id 在内存里排。
            [anomalies] = await pool.query(
                `SELECT * FROM ${productScope.rows('testclaw_anomalies')}
                  WHERE result_id = ? AND is_current = 1`,
                [resultId]
            );
            anomalies.sort((a, b) => Number(a.id) - Number(b.id));
        }

        const row = rows[0];
        const rawReport = row.raw_report;

        // 从 raw_report 中提取 match_result 补充到每个 anomaly
        if (anomalies.length > 0 && rawReport) {
            const report = typeof rawReport === 'string' ? JSON.parse(rawReport) : rawReport;
            const matchMap = {};
            const uuidMap = {};
            (report.anomalies || []).forEach(a => {
                if (a.match_result) {
                    if (a.type) matchMap[a.type] = a.match_result;
                    const raw = a.raw_data || {};
                    if (raw.uuid) uuidMap[raw.uuid] = a.match_result;
                    // 新格式：match_result 在 raw_data 内部
                    if (raw.match_result && !a.match_result) {
                        if (a.type) matchMap[a.type] = raw.match_result;
                        if (raw.uuid) uuidMap[raw.uuid] = raw.match_result;
                    }
                } else {
                    // match_result 可能直接在 raw_data 里
                    const raw = a.raw_data || {};
                    if (raw.match_result) {
                        if (a.type) matchMap[a.type] = raw.match_result;
                        if (raw.uuid) uuidMap[raw.uuid] = raw.match_result;
                    }
                }
            });
            anomalies.forEach(a => {
                if (!a.match_result) {
                    // 先尝试 UUID 匹配，再尝试 type 匹配
                    const raw = typeof a.raw_data === 'string' ? JSON.parse(a.raw_data) : (a.raw_data || {});
                    if (raw.uuid && uuidMap[raw.uuid]) {
                        a.match_result = uuidMap[raw.uuid];
                    } else if (a.type && matchMap[a.type]) {
                        a.match_result = matchMap[a.type];
                    } else if (raw.match_result) {
                        a.match_result = raw.match_result;
                    }
                }
            });
        }

        // 统计数字始终覆盖本轮全部异常，不受当前页/筛选影响
        let byVerdict;
        let actionableCount = 0;
        let statsTotal;
        if (paged) {
            const [vrows] = await pool.query(
                `SELECT verdict, COUNT(*) AS c, SUM(is_actionable = 1) AS act
                   FROM ${productScope.rows('testclaw_anomalies')}
                  WHERE result_id = ? AND is_current = 1
                  GROUP BY verdict`, [resultId]);
            byVerdict = {
                suspected_bug: 0, pending: 0, known_bug: 0, known_non_bug: 0, manual_processing: 0,
            };
            statsTotal = 0;
            for (const r of vrows) {
                const v = r.verdict || '';
                const c = Number(r.c) || 0;
                if (v === 'suspected_bug') byVerdict.suspected_bug += c;
                else if (v === 'known_bug') byVerdict.known_bug += c;
                else if (v === 'known_non_bug') byVerdict.known_non_bug += c;
                else if (v === 'manual_processing') byVerdict.manual_processing += c;
                else byVerdict.pending += c;
                statsTotal += c;
                actionableCount += Number(r.act) || 0;
            }
        } else {
            actionableCount = anomalies.filter(a => a.is_actionable === 1).length;
            byVerdict = computeVerdictStats(anomalies);
            statsTotal = anomalies.length;
        }
        const verdictCounts = {
            known_non_bug: byVerdict.known_non_bug,
            known_bug: byVerdict.known_bug,
            pending: byVerdict.pending,
            suspected_bug: byVerdict.suspected_bug,
        };

        const stats = {
            total: statsTotal,
            known_non_bug: verdictCounts.known_non_bug,
            known_bug: verdictCounts.known_bug,
            pending: verdictCounts.pending,
            suspected_bug: verdictCounts.suspected_bug,
            actionable_count: actionableCount,
            non_actionable_count: statsTotal - actionableCount,
            // 总览卡用的分桶：按经验判定（verdict）统计，含 manual_processing。
            // 上面的四个历史字段保留给旧调用方，页面只用这份。
            by_verdict: byVerdict,
        };

        // 按 verdict 分组供详情页展示
        const verdictGroups = {
            pending: anomalies.filter(a => a.verdict === 'pending'),
            bug: anomalies.filter(a => a.verdict === 'known_bug'),
            not_bug: anomalies.filter(a => a.verdict === 'known_non_bug')
        };

        // 闭环状态：页面要能一眼答"这条做完了吗、卡在哪"。
        // 单独一次查询把三张过程表捞回来，按 anomaly_id 分桶后交给 derive，
        // 避免 N+1。anomalies 为空时整段跳过。
        if (anomalies.length) {
            const ids = anomalies.map(a => a.id);
            const [rvRows] = await pool.query(
                `SELECT id, anomaly_id, status, processing_state, diverged, diverged_reason,
                        batch_id, next_action, next_action_note,
                        target_disposition, target_verdict
                   FROM ${productScope.rows('ops_anomaly_review')}
                  WHERE anomaly_id IN (?)
                  ORDER BY id DESC`, [ids]);
            const [corrRows] = await pool.query(
                `SELECT id, anomaly_id, status, processing_state, diverged, batch_id
                   FROM ${productScope.rows('ops_anomaly_correction')}
                  WHERE anomaly_id IN (?)
                  ORDER BY id DESC`, [ids]);
            // 批次按批号取（只取这些行真正挂过的批），不能按 result_id 全捞：
            // 同一环境下别的异常的批次会让这条错显示成"执行机处理中"。
            const batchIds = [...new Set([
                ...rvRows.map(r => r.batch_id),
                ...corrRows.map(c => c.batch_id),
            ].filter(Boolean))];
            const batchRows = batchIds.length
                ? (await pool.query(
                    `SELECT id, status, total, done_count, failed_count
                       FROM ${productScope.rows('ops_review_batch')} WHERE id IN (?)`, [batchIds]))[0]
                : [];
            // 产物：执行机交回的 issue / 经验草稿，等人提交。
            // derive 靠它区分"有产物待决定"和"失败/分歧"两种 needs_decision。
            const artBy = await anomalyArtifact.listForAnomalies(pool, ids);

            const bucket = (list) => {
                const m = {};
                list.forEach(x => { (m[x.anomaly_id] = m[x.anomaly_id] || []).push(x); });
                return m;
            };
            const rvBy = bucket(rvRows);
            const coBy = bucket(corrRows);

            anomalies.forEach(a => {
                const d = lifecycle.derive({
                    anomaly: a,
                    reviews: rvBy[a.id] || [],
                    corrections: coBy[a.id] || [],
                    batches: batchRows,
                    artifacts: artBy.get(a.id) || [],
                });
                a.lifecycle = d;
                // 页面上要能看到"执行机交回来了什么、我还得决定什么"
                a.artifacts = artBy.get(a.id) || [];
                // 裁决过的审核行把动作链一并带回来——人回头看要能看见
                // 自己当初要求了什么，此前详情弹窗裁决后什么都不显示。
                //
                // superseded 必须排除：重新打开异常时，旧裁决行被标成 superseded
                // 再新建一条 pending，旧行上的 next_action 是**已被撤销的那次**
                // （例如"直接关闭"）。留着它，刚退回待审的异常上就会写着
                // "上次要求的动作：直接关闭"，人以为这仍然有效。
                const latest = (rvBy[a.id] || [])
                    .filter(r => r.status !== 'pending' && r.status !== 'superseded')
                    .sort((x, y) => (y.id || 0) - (x.id || 0))[0];
                a.review_next_action = latest ? latest.next_action : null;
            });

            // 问题项阶段 + 动作：新状态机的对外面孔。
            // 只读展示——写动作走 /api/testclaw/items/:id/actions。
            // 过渡期老数据没有 item 行，缺的就留空，页面据此隐藏阶段列。
            const itemsByAnomaly = await anomalyItem.listItemsByAnomaly(pool, rows[0].result_id);
            const itemIds = [...itemsByAnomaly.values()].map(i => i.id);
            const actsByItem = await anomalyItem.listActions(pool, itemIds);
            anomalies.forEach(a => {
                const it = itemsByAnomaly.get(a.id);
                if (!it) { a.item = null; a.dispatched = false; return; }
                // 「未处理」还是「待跟进」只看有没有下发过：
                // 第一次需要人处理算未处理，下发过又回到人工环节才叫待跟进。
                // 前端页面只有这一份判据，拿到动作历史才能算，所以后端直接下发。
                a.dispatched = (actsByItem[it.id] || []).length > 0;
                // 阶段以**现算**为准，不信列里的缓存值。
                // ops_anomaly_item.stage 是 refreshStage 写进去的快照：只要有一条
                // 写动作的路径忘了调它（或数据被直接改过），列就停在旧值上，
                // 而前端完全按这个 stage 决定右栏渲染什么——于是出现
                // "动作明明是 queued、右栏一个按钮都没有"。两个维度加动作本身
                // 就是全部依据，现算是纯函数、零成本，没有理由信那个可能过期的列。
                const stage = ia.deriveStage({
                    actions: actsByItem[it.id] || [],
                    diagnoseState: it.diagnose_state,
                    processState: it.process_state,
                });
                a.item = {
                    id: it.id,
                    entry_group: it.entry_group,
                    // 两个维度独立下发，页面自己组合显示（「待处理 · 诊断有结论」）
                    process_state: it.process_state || ia.PROCESS_STATE.PENDING,
                    process_state_text: ia.PROCESS_STATE_TEXT[it.process_state]
                        || ia.PROCESS_STATE_TEXT.pending,
                    stage: stage,
                    stage_text: ia.STAGE_TEXT[stage] || stage,
                    diagnose_state: it.diagnose_state,
                    diagnose_state_text: ia.DIAGNOSE_STATE_TEXT[it.diagnose_state]
                        || ia.DIAGNOSE_STATE_TEXT.none,
                    cluster_ip: it.cluster_ip || null,
                    actions: (actsByItem[it.id] || []).map(x => ({
                        id: x.id,
                        action: x.action,
                        state: x.state,
                        seq: x.seq,
                        group_id: x.group_id,
                        batch_id: x.batch_id,
                        note: x.note,
                        target_disposition: x.target_disposition,
                        artifact_id: x.artifact_id,
                        error_text: x.error_text,
                        // 回执正文：失败/发散时人靠它判断下一步怎么指示
                        result: safeParseJson(x.result_json),
                        finished_at: x.finished_at || null,
                    })),
                };
            });
        }

        const summary = paged ? await computeAnomalySummary(resultId) : null;
        res.json({
            data: {
                ...row,
                stats,
                actionable: actionableCount,
                verdict_groups: paged ? {} : verdictGroups,
                summary,
                filter_options: filterOptions,
            },
            anomalies,
            total: anomalyTotal == null ? anomalies.length : anomalyTotal,
        });
    } catch (error) {
        log.error('[TestClaw] 获取详情失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 某条异常在当前筛选/排序下的位置。
 *
 * 结果表改成真分页后，前端拿不到全量行，「下发明细里点定位」不能靠前端数组
 * 找下标。这里用与列表完全相同的 WHERE/ORDER BY 算出它前面有多少行，
 * 前端据此翻页再高亮。
 *
 * GET /api/testclaw/results/:id/anomalies/:anomalyId/position
 *   ?filters=<json>&search=&sortColumn=&sortDirection=&limit=
 * 返回 { matched, rank, page }：matched=false 表示这条不在当前筛选结果里，
 * 调用方应清筛选后再问一次。
 */
router.get('/api/testclaw/results/:id/anomalies/:anomalyId/position', async (req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT result_id FROM ${productScope.rows('testclaw_results_new')} WHERE id = ?`, [req.params.id]);
        if (!rows.length) return res.status(404).json({ success: false, message: '结果不存在' });
        const resultId = rows[0].result_id;
        const anomalyId = parseInt(req.params.anomalyId, 10);
        if (!Number.isInteger(anomalyId)) {
            return res.status(400).json({ success: false, message: '异常ID不合法' });
        }
        const limit = Math.min(500, Math.max(1, parseInt(req.query.limit || '20', 10) || 20));
        const { where, params } = buildAnomalyWhere(
            resultId, parseFilterJson(req.query.filters), String(req.query.search || '').trim());
        const sortExpr = anomalyOrderBy(req.query.sortColumn);
        const desc = String(req.query.sortDirection || '').toLowerCase() === 'desc';
        const from = `FROM ${productScope.rows('testclaw_anomalies', 'a')}
                        LEFT JOIN ${productScope.rows('ops_anomaly_item', 'i')}
                          ON i.anomaly_id = a.id AND i.result_id = a.result_id
                       ${where}`;
        const [target] = await pool.query(
            `SELECT a.id AS id, ${sortExpr} AS sort_key ${from} AND a.id = ?`,
            [...params, anomalyId]);
        if (!target.length) {
            return res.json({ success: true, matched: false, rank: 0, page: 1, limit });
        }
        const key = target[0].sort_key;
        // 与列表的 ORDER BY expr dir, a.id ASC 对齐：值相同按 id 升序
        const before = desc
            ? `(${sortExpr} > ? OR (${sortExpr} = ? AND a.id < ?))`
            : `(${sortExpr} < ? OR (${sortExpr} = ? AND a.id < ?))`;
        const [cnt] = await pool.query(
            `SELECT COUNT(*) AS c ${from} AND ${before}`,
            [...params, key, key, anomalyId]);
        const rank = Number(cnt[0].c) || 0;
        res.json({ success: true, matched: true, rank, page: Math.floor(rank / limit) + 1, limit });
    } catch (err) {
        log.error(`[GET /api/testclaw/results/${req.params.id}/anomalies/${req.params.anomalyId}/position] ${err.message}`);
        res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * 删除运维结果
 * DELETE /api/testclaw/results/:id
 */
router.delete('/api/testclaw/results/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const [rows] = await pool.query(
            `SELECT result_id FROM ${productScope.rows('testclaw_results_new')} WHERE id = ?`,
            [id]
        );

        if (rows.length === 0) {
            return res.status(404).json({ error: '结果不存在' });
        }

        await pool.query(`DELETE FROM testclaw_results_new WHERE id = ?`, [id]);
        log.info(`[TestClaw] 删除结果: id=${id}`);
        res.json({ success: true });
    } catch (error) {
        log.error('[TestClaw] 删除失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 更新确认状态
 * PATCH /api/testclaw/results/:id/confirm
 */
router.patch('/api/testclaw/results/:id/confirm', async (req, res) => {
    try {
        const { id } = req.params;
        const { confirmed } = req.body;

        if (typeof confirmed !== 'number') {
            return res.status(400).json({ error: 'confirmed 必须是 0 或 1' });
        }

        const [rows] = await pool.query(
            `SELECT id FROM ${productScope.rows('testclaw_results_new')} WHERE id = ?`,
            [id]
        );
        if (rows.length === 0) {
            return res.status(404).json({ error: '结果不存在' });
        }

        await pool.query(
            `UPDATE testclaw_results_new SET confirm_status = ? WHERE id = ?`,
            [confirmed ? 'confirmed' : 'unconfirmed', id]
        );
        log.info(`[TestClaw] 更新确认状态: id=${id}, confirmed=${confirmed}`);
        res.json({ success: true });
    } catch (error) {
        log.error('[TestClaw] 更新确认失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 根据集群IP批量查询产品名称
 * POST /api/testclaw/products
 * Body: { cluster_ips: ["ip1", "ip2", ...] }
 */
router.post('/api/testclaw/products', async (req, res) => {
    try {
        const { cluster_ips } = req.body;
        if (!Array.isArray(cluster_ips) || cluster_ips.length === 0) {
            return res.json({});
        }
        // product 字段来自 hardware_db 的 cluster 表（通过封装层）
        const activeIps = await productScope.currentEnvironmentIps(pool, cluster_ips);
        const productMap = activeIps.length ? await hardwareDb.getBatchClusterProduct(activeIps) : new Map();
        const map = Object.create(null);
        if (req.productCode) {
            const [history] = await pool.query(`SELECT DISTINCT cluster_ip FROM ${productScope.rows('testclaw_results_new')}
                WHERE cluster_ip IN (?)`, [cluster_ips]);
            for (const row of history) map[row.cluster_ip] = req.productCode;
        }
        for (const [ip, product] of productMap) {
            map[ip] = product || 'HCI';
        }
        res.json(map);
    } catch (error) {
        log.error('[TestClaw] 查询产品失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取报告内容
 * GET /api/testclaw/report/:id
 */
router.get('/api/testclaw/report/:id', async (req, res) => {
    try {
        const { id } = req.params;

        const [rows] = await pool.query(
            `SELECT raw_report FROM ${productScope.rows('testclaw_results_new')} WHERE id = ?`,
            [id]
        );

        if (rows.length === 0) {
            return res.status(404).send('报告不存在');
        }

        if (!rows[0].raw_report) {
            return res.status(404).send('报告不存在');
        }

        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.send(rows[0].raw_report);
    } catch (error) {
        log.error('[TestClaw] 获取报告失败:', error.message);
        res.status(500).send('读取报告失败: ' + error.message);
    }
});

/**
 * 获取 TestClaw 运维统计
 * GET /api/testclaw/stats
 */
router.get('/api/testclaw/stats', async (req, res) => {
    try {
        // 按测试类型统计（区分稳定性 / 可靠性）
        const [rows] = await pool.query(
            `SELECT
                test_type,
                env_context,
                report_time,
                total,
                confirm_status
             FROM ${productScope.rows('testclaw_results_new')}`
        );

        const stability = { total: 0, completed: 0, unconfirmed: 0 };
        const reliability = { total: 0, completed: 0, unconfirmed: 0 };
        for (const r of rows) {
            const testType = r.test_type;
            const t = testType === 'stability' ? stability : reliability;
            t.total++;
            // 统计已完成
            let done = false;
            try {
                const ctx = typeof r.env_context === 'string' ? JSON.parse(r.env_context) : r.env_context;
                const tx = ctx?.test_execution_time;
                if (tx?.end_time || r.report_time || r.total > 0) done = true;
            } catch (_) {}
            if (done) t.completed++;
            // 统计待确认
            if (r.confirm_status === 'unconfirmed') t.unconfirmed++;
        }

        res.json({ stability, reliability });
    } catch (error) {
        log.error('[TestClaw] 获取统计失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 按环境聚合最新 AI 巡检统计
 * GET /api/testclaw/env-stats
 */
router.get('/api/testclaw/env-stats', async (req, res) => {
    try {
        const [rows] = await pool.query(
            `SELECT t.cluster_ip, t.test_type, t.env_status AS status,
                    t.suspected_bug, t.known_bug AS bug, t.pending, t.report_time
             FROM ${productScope.rows('testclaw_results_new', 't')}
             INNER JOIN (
                 SELECT cluster_ip, MAX(create_time) AS max_ct
                 FROM ${productScope.rows('testclaw_results_new')}
                 GROUP BY cluster_ip
             ) latest
               ON t.cluster_ip = latest.cluster_ip AND t.create_time = latest.max_ct
             ORDER BY t.cluster_ip`
        );

        // 补充维护人信息
        const ips = await productScope.currentEnvironmentIps(pool, [...new Set(rows.map(r => r.cluster_ip).filter(Boolean))]);
        const maintainerLookup = await loadMaintainerMap(ips);
        const maintainerMap = maintainerLookup.map;
        const warnings = maintainerLookup.warning ? [maintainerLookup.warning] : [];

        const data = rows.map(r => ({
            cluster_ip: r.cluster_ip,
            test_type: r.test_type,
            status: r.status,
            suspected_bug: r.suspected_bug || 0,
            bug: r.bug || 0,
            pending: r.pending || 0,
            report_time: r.report_time,
            maintainer: maintainerMap[r.cluster_ip]
        }));

        res.json({ success: true, data, warnings });
    } catch (error) {
        log.error('[TestClaw] 获取 env-stats 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 获取环境的 AI 巡检异常详情（行展开用）
 * GET /api/testclaw/anomalies?cluster_ip=xxx&limit=20
 */
router.get('/api/testclaw/anomalies', async (req, res) => {
    try {
        const { cluster_ip, limit = 20 } = req.query;
        if (!cluster_ip) return res.json({ success: true, data: [] });

        const [resultRows] = await pool.query(
            `SELECT result_id FROM ${productScope.rows('testclaw_results_new')}
             WHERE cluster_ip = ?
             ORDER BY create_time DESC
             LIMIT 1`,
            [cluster_ip]
        );

        if (!resultRows.length) return res.json({ success: true, data: [] });

        const resultId = resultRows[0].result_id;

        const [anomalies] = await pool.query(
            `SELECT a.verdict, a.verdict_label, a.description, a.experience_desc, a.match_percent
             FROM ${productScope.rows('testclaw_anomalies', 'a')}
             WHERE a.result_id = ?
             ORDER BY a.id DESC
             LIMIT ?`,
            [resultId, parseInt(limit)]
        );

        res.json({ success: true, data: anomalies });
    } catch (error) {
        log.error('[TestClaw] 获取 anomalies 失败:', error.message);
        res.status(500).json({ error: error.message });
    }
});

/**
 * 巡检时间范围筛选，入参是 SmartTable daterange 给的 {from:'YYYY-MM-DD', to:'YYYY-MM-DD'}。
 * 列表展示的是 report_time，尚未出报告时回落 create_time，筛选口径保持一致。
 * 返回 {clause, params}；格式不对或两头都空时返回 null（忽略该筛选）。
 */
// 审核状态过滤：只开放需要人工处理/正在处理的状态。已闭环是终态、量最大
// 且无需人工操作，不做快捷过滤（表格里仍显示计数）。
const REVIEW_FILTER_STAGES = ['untouched', 'followup', 'queued', 'processing'];

// 过滤参数归一化：忽略未知值（包括 done）和空值
function normalizeReviewFilterStages(values) {
    const arr = Array.isArray(values) ? values : [values];
    return arr
        .map(v => String(v == null ? '' : v).trim())
        .filter(v => REVIEW_FILTER_STAGES.includes(v));
}

// 从现算的 stage 计数里挑出「选中状态计数 > 0」的结果 id
function filterResultIdsByStage(stageMap, resultIds, stages) {
    const want = normalizeReviewFilterStages(stages);
    if (!want.length) return Array.isArray(resultIds) ? resultIds.slice() : [];
    const map = stageMap instanceof Map ? stageMap : new Map(Object.entries(stageMap || {}));
    return (resultIds || []).filter(rid => {
        // Map 的 key 可能来自 DB（数字），普通对象 key 是字符串，两种都兜住
        const c = map.has(rid) ? map.get(rid) : map.get(String(rid));
        if (!c) return false;
        return want.some(k => (Number(c[k]) || 0) > 0);
    });
}

function buildResultTimeRangeFilter(timeRange) {
    if (!timeRange || typeof timeRange !== 'object' || Array.isArray(timeRange)) return null;
    const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s);
    const from = String(timeRange.from || '').trim();
    const to = String(timeRange.to || '').trim();
    const expr = 'COALESCE(t.report_time, t.create_time)';
    const clause = [];
    const params = [];
    if (isDate(from)) { clause.push(`${expr} >= ?`); params.push(`${from} 00:00:00`); }
    if (isDate(to)) { clause.push(`${expr} <= ?`); params.push(`${to} 23:59:59`); }
    if (!clause.length) return null;
    return { clause: clause.join(' AND '), params };
}

/**
 * 把 testclaw_results_new 的一行组装成列表页要用的行。
 *
 * maintainerMap: cluster_ip → 维护人；manualMap: result_id → 待人工处理条数；
 * stageMap: result_id → { pending, processing, done, without_item }（审核状态）。
 * 三者都由调用方批量查好传入，避免这里再查库（列表是全量加载）。
 */
function buildResultListRow(r, maintainerMap, manualMap, stageMap) {
    let testStatus = r.env_status || 'unknown';
    const rowMaintainer = (maintainerMap && maintainerMap[r.cluster_ip]) || null;

    // 明确的失败态不能被下面"有报告数据 → completed"的兼容逻辑吞掉：
    // error = 巡检本身报错，incomplete = 报告不完整，都按 failed 展示；
    // test_running 按 running 展示，而不是被误判成完成。
    if (testStatus === 'error' || testStatus === 'incomplete') testStatus = 'failed';
    else if (testStatus === 'test_running') testStatus = 'running';

    // 兼容旧记录：env_status 为 ready/unknown 等非标准值，但有报告数据，视为 completed
    if (!['pending', 'completed', 'failed', 'timeout', 'running'].includes(testStatus)) {
        try {
            const ctx = typeof r.env_context === 'string' ? JSON.parse(r.env_context) : r.env_context;
            const tx = ctx && ctx.test_execution_time;
            const endTime = tx && (tx.end_time || tx.execution_end);
            if (endTime || r.report_time || r.total > 0) {
                testStatus = 'completed';
            } else if (tx && (tx.execution_start || tx.start_time) && !endTime) {
                testStatus = 'running';
            }
        } catch (_) { /* 旧数据 env_context 非法时保持原状态 */ }
    }
    return {
        id: r.id, result_id: r.result_id, env_name: r.env_name,
        test_type: r.test_type, cluster_ip: r.cluster_ip,
        report_time: r.report_time,
        test_status: testStatus,
        total: r.total,
        not_bug: r.not_bug,
        suspected_bug: r.suspected_bug || 0,
        bug: r.bug,
        pending: r.pending,
        manual_processing: (manualMap && manualMap[r.result_id]) || 0,
        total_items: r.total,
        actionable: r.actionable_count,
        confirm_status: r.confirm_status,
        product_version: r.product_version,
        create_time: r.create_time,
        maintainer: rowMaintainer,
        error_msg: r.error_msg || null,
        // 这次检查落在哪个 AI 会话上；没有会话（非平台下发）为 null，
        // 页面上不给链接而不是给一个点进去看不到东西的死链。
        codex_thread_id: r.codex_thread_id || null,
        // 诊断后审核状态三分类（与经验判定是不同维度）。null 表示没算出来
        // （降级），页面显示 —；0 表示确实为零，两者要能分清。
        review_pending: stageMap && stageMap.has(r.result_id) ? stageMap.get(r.result_id).pending : null,
        review_untouched: stageMap && stageMap.has(r.result_id) ? stageMap.get(r.result_id).untouched : null,
        review_followup: stageMap && stageMap.has(r.result_id) ? stageMap.get(r.result_id).followup : null,
        review_queued: stageMap && stageMap.has(r.result_id) ? stageMap.get(r.result_id).queued : null,
        review_processing: stageMap && stageMap.has(r.result_id) ? stageMap.get(r.result_id).processing : null,
        review_done: stageMap && stageMap.has(r.result_id) ? stageMap.get(r.result_id).done : null,
        review_without_item: stageMap && stageMap.has(r.result_id) ? stageMap.get(r.result_id).without_item : null,
    };
}

/**
 * 按经验判定（verdict）分桶，供详情页总览卡使用。
 *
 * 总览看的是"这条问题经验上算哪类"：疑似BUG / 待确认 / 已知BUG / 已知非BUG /
 * 待人工处理。表格里的「诊断结果」（disposition）是另一个维度，两者各自展示。
 *
 * manual_processing 原先漏在所有桶之外，导致总数大于各项之和；这里单独成桶，
 * 五桶互斥、和恒等于数组长度。verdict 为空或未识别的值统一计入"待确认"。
 */
function computeVerdictStats(anomalies) {
    const out = {
        suspected_bug: 0, pending: 0, known_bug: 0, known_non_bug: 0, manual_processing: 0,
    };
    (anomalies || []).forEach(a => {
        if (!a) return;
        const v = a.verdict || '';
        if (v === 'suspected_bug') out.suspected_bug += 1;
        else if (v === 'known_bug') out.known_bug += 1;
        else if (v === 'known_non_bug') out.known_non_bug += 1;
        else if (v === 'manual_processing') out.manual_processing += 1;
        else out.pending += 1;
    });
    return out;
}

/**
 * 分页模式下给操作栏用的全局汇总。
 *
 * 表格只拿当前页，但「待处理 N / 可下发 N」必须覆盖整轮异常，否则翻页后数字
 * 会跟着变。这里只取状态字段和动作状态（不取 raw_data/描述），按与前端
 * 一致的规则现算，不再把整轮异常全部塞给浏览器。
 */
async function computeAnomalySummary(resultId) {
    const empty = {
        total: 0, pending: 0, untouched: 0, followup: 0, queued: 0,
        processing: 0, done: 0, reviewable: 0, undelivered: 0, dispatchable: 0,
    };
    const [anoms] = await pool.query(
        `SELECT id, verdict FROM ${productScope.rows('testclaw_anomalies')} WHERE result_id = ? AND is_current = 1`, [resultId]);
    if (!anoms.length) return empty;

    const [items] = await pool.query(
        `SELECT id, anomaly_id, process_state, diagnose_state
           FROM ${productScope.rows('ops_anomaly_item')} WHERE result_id = ?`, [resultId]);
    const itemByAnomaly = new Map(items.map(i => [i.anomaly_id, i]));
    const itemIds = items.map(i => i.id);
    const actsByItem = new Map();
    if (itemIds.length) {
        const [acts] = await pool.query(
            `SELECT item_id, state FROM ops_anomaly_action WHERE item_id IN (?)`, [itemIds]);
        for (const a of acts) {
            if (!actsByItem.has(a.item_id)) actsByItem.set(a.item_id, []);
            actsByItem.get(a.item_id).push(a);
        }
    }
    const stageOf = id => {
        const it = itemByAnomaly.get(id);
        if (!it) return ia.STAGE.REVIEW_PENDING_UNDIAGNOSED;
        return ia.deriveStage({
            actions: actsByItem.get(it.id) || [],
            diagnoseState: it.diagnose_state,
            processState: it.process_state,
        });
    };

    const [reviews] = await pool.query(
        `SELECT r.anomaly_id, r.status, r.delivery_status, r.batch_id, r.processing_state
           FROM ${productScope.rows('ops_anomaly_review', 'r')}
           JOIN (SELECT anomaly_id, MAX(id) AS mid FROM ${productScope.rows('ops_anomaly_review')}
                  WHERE result_id = ? GROUP BY anomaly_id) x ON x.mid = r.id`, [resultId]);
    const reviewBy = new Map(reviews.map(r => [r.anomaly_id, r]));

    const [corrections] = await pool.query(
        `SELECT c.anomaly_id, c.status, c.batch_id
           FROM ${productScope.rows('ops_anomaly_correction', 'c')}
           JOIN (SELECT anomaly_id, MAX(id) AS mid FROM ${productScope.rows('ops_anomaly_correction')}
                  WHERE result_id = ? GROUP BY anomaly_id) x ON x.mid = c.id`, [resultId]);
    const corrBy = new Map(corrections.map(c => [c.anomaly_id, c]));

    const summary = { ...empty, total: anoms.length };
    const dispatchable = new Set();
    for (const anom of anoms) {
        const stage = stageOf(anom.id);
        const rv = reviewBy.get(anom.id);
        const it = itemByAnomaly.get(anom.id);
        const dispatched = !!(it && (actsByItem.get(it.id) || []).length);
        const bucket = (rv && rv.processing_state === 'processing')
            ? 'processing' : resultStage.classifyStage(anom.verdict, stage, rv, dispatched);
        if (bucket === 'processing') summary.processing++;
        else if (bucket === 'done') summary.done++;
        else {
            summary.pending++;
            if (bucket === 'untouched') summary.untouched++;
            else if (bucket === 'queued') summary.queued++;
            else summary.followup++;
        }
        const active = stage !== ia.STAGE.CLOSED && stage !== ia.STAGE.NO_REVIEW
            && stage !== ia.STAGE.AI_PROCESSING;
        if (rv && rv.status === 'pending' && active) summary.reviewable++;
        if (rv && rv.status !== 'pending' && rv.delivery_status === 'failed') summary.undelivered++;

        const queued = it && (actsByItem.get(it.id) || []).some(a => a.state === 'queued');
        const decidable = rv && (rv.status === 'approved' || rv.status === 'rejected')
            && !rv.batch_id && rv.processing_state !== 'done';
        const corr = corrBy.get(anom.id);
        const corrPending = corr && corr.status === 'pending' && !corr.batch_id;
        if (active && (queued || decidable || corrPending)) dispatchable.add(anom.id);
    }
    summary.dispatchable = dispatchable.size;
    return summary;
}

/**
 * 展示状态归一化（与 buildResultListRow 保持一致），供 SQL 侧筛选/排序/选项去重。
 * 注意这里只覆盖能落成 SQL 的规则；旧数据里靠 env_context 时间判断 running 的
 * 少数情况按"有报告数据即完成"处理，与页面展示可能有极少数差异。
 */
const RESULT_STATUS_SQL = `CASE
    WHEN t.env_status IN ('error','incomplete') THEN 'failed'
    WHEN t.env_status = 'test_running' THEN 'running'
    WHEN t.env_status IN ('pending','completed','failed','timeout','running') THEN t.env_status
    WHEN (t.report_time IS NOT NULL OR t.total > 0) THEN 'completed'
    ELSE COALESCE(t.env_status, 'unknown')
  END`;

/**
 * 状态列筛选。列表把已审核（confirm_status='confirmed'）并进同一列展示，
 * 筛选必须按同样的展示口径：选「已审核」匹配已确认记录；选巡检状态时排除
 * 已确认记录，否则筛「失败」会混进一批显示「已审核」的行。
 */
function buildStatusFilter(statusValues) {
    const wantsConfirmed = statusValues.includes('confirmed');
    const plainStatuses = statusValues.filter(v => v !== 'confirmed');
    const parts = [];
    const params = [];
    if (wantsConfirmed) parts.push("t.confirm_status = 'confirmed'");
    if (plainStatuses.length) {
        parts.push(`(${RESULT_STATUS_SQL} IN (${plainStatuses.map(() => '?').join(',')})`
            + " AND (t.confirm_status IS NULL OR t.confirm_status <> 'confirmed'))");
        params.push(...plainStatuses);
    }
    if (!parts.length) return null;
    return { clause: `(${parts.join(' OR ')})`, params };
}

/**
 * 详情表格的异常筛选/排序（服务端分页）。
 *
 * 筛选/排序都在 SQL 里做，翻页才不会"只在当前页筛"。口径必须和页面显示一致：
 * 状态列是 `item.stage` + 两个维度拼出来的**文字**，所以筛选按同样的组合反查，
 * 不能只按 stage 匹配（否则「无需处理 · 未诊断」会把有诊断结论的也带出来）。
 */
function parseFilterJson(raw) {
    if (!raw) return {};
    try { return JSON.parse(raw) || {}; } catch (e) { return {}; }
}

const ANOMALY_OVERRIDE_STAGES = new Set(['queued', 'ai_processing', 'reject_fixing', 'closed']);
const ANOMALY_STAGE_LABELS = {
    supplement: '可补充处理',
    queued: '待下发',
    ai_processing: 'AI 处理中',
    reject_fixing: '需重新指示',
    closed: '已闭环',
};

/** 与前端 tcStatusText 同一套规则：执行态直接给阶段名，其余按两个维度拼 */
function anomalyStatusLabel(stage, processState, diagnoseState, verdict) {
    if (!stage) return null;
    if (ANOMALY_OVERRIDE_STAGES.has(stage)) return ANOMALY_STAGE_LABELS[stage] || stage;
    // 待人工处理落在 no_review，但它是待办而不是"无需处理"
    if (stage === 'no_review' && verdict === 'manual_processing') return '待人工处理';
    const proc = processState === 'none_needed' ? '无需处理' : '待处理';
    const diag = diagnoseState === 'settled' ? '诊断有结论'
        : diagnoseState === 'undetermined' ? '诊断无结论' : '未诊断';
    return `${proc} · ${diag}`;
}

/** 筛选选项的展示顺序（先看要人动手的，再看闭环的） */
const ANOMALY_STATUS_OPTION_ORDER = [
    '未处理', '待跟进',
    '待处理 · 未诊断', '待处理 · 诊断有结论', '待处理 · 诊断无结论',
    '可补充处理', '待下发', 'AI 处理中', '需重新指示',
    '待人工处理',
    '无需处理 · 未诊断', '无需处理 · 诊断有结论', '无需处理 · 诊断无结论',
    '已闭环',
];

const ANOMALY_PHASE_SQL = (proc, diag) => `i.stage IS NOT NULL`
    + ` AND i.stage NOT IN ('queued','ai_processing','reject_fixing','closed')`
    + ` AND IFNULL(i.process_state, 'pending') = '${proc}'`
    + ` AND IFNULL(i.diagnose_state, 'none') = '${diag}'`;

/** 展示文案 → SQL 条件。值全部来自这张表，不接受用户输入拼进 SQL。 */
const ANOMALY_STATUS_FILTER_SQL = {
    // 两个汇总口径：以「是否下发过」为分界，和列表/详情顶部一致
    '未处理': "NOT EXISTS (SELECT 1 FROM ops_anomaly_action aa WHERE aa.item_id = i.id)"
        + " AND (i.stage IN ('review_pending_undiagnosed','review_pending_diagnosed',"
        + "'supplement','approve_pending','reject_fixing')"
        + " OR (a.verdict = 'manual_processing' AND i.stage = 'no_review'))",
    '待跟进': "EXISTS (SELECT 1 FROM ops_anomaly_action aa WHERE aa.item_id = i.id)"
        + " AND (i.stage IN ('review_pending_undiagnosed','review_pending_diagnosed',"
        + "'supplement','approve_pending','reject_fixing')"
        + " OR (a.verdict = 'manual_processing' AND i.stage = 'no_review'))",
    '可补充处理': "i.stage = 'supplement'",
    '待下发': "i.stage = 'queued'",
    'AI 处理中': "i.stage = 'ai_processing'",
    '需重新指示': "i.stage = 'reject_fixing'",
    '待人工处理': "i.stage = 'no_review' AND a.verdict = 'manual_processing'",
    '已闭环': "i.stage = 'closed'",
    '待处理 · 未诊断': ANOMALY_PHASE_SQL('pending', 'none'),
    '待处理 · 诊断有结论': ANOMALY_PHASE_SQL('pending', 'settled'),
    '待处理 · 诊断无结论': ANOMALY_PHASE_SQL('pending', 'undetermined'),
    '无需处理 · 未诊断': ANOMALY_PHASE_SQL('none_needed', 'none'),
    '无需处理 · 诊断有结论': ANOMALY_PHASE_SQL('none_needed', 'settled'),
    '无需处理 · 诊断无结论': ANOMALY_PHASE_SQL('none_needed', 'undetermined'),
};

/** 服务端排序白名单；派生列（对象/匹配度/主机/风险等级）不在 SQL 里，不可跨页排序 */
const ANOMALY_SORT_SQL = {
    pid: 'a.id', source: 'a.source', type: 'a.type', verdict: 'a.verdict',
    disposition: 'a.disposition', status: "IFNULL(i.stage, '')",
};

function anomalyOrderBy(sortColumn) {
    return ANOMALY_SORT_SQL[String(sortColumn || '')] || 'a.id';
}

/**
 * 分页/定位共用的 WHERE。`filters` 是前端列筛选，`search` 是表格顶部搜索框。
 */
function buildAnomalyWhere(resultId, filters, search) {
    const f = (filters && typeof filters === 'object' && !Array.isArray(filters)) ? filters : {};
    let where = 'WHERE a.result_id = ? AND a.is_current = 1';
    const params = [resultId];
    const vals = key => {
        const v = f[key];
        if (v == null) return [];
        return (Array.isArray(v) ? v : [v]).map(String).filter(Boolean);
    };
    const addIn = (expr, values) => {
        if (!values.length) return;
        where += ` AND ${expr} IN (${values.map(() => '?').join(',')})`;
        params.push(...values);
    };
    addIn('a.source', vals('source'));
    addIn('a.type', vals('type'));
    addIn('a.verdict', vals('verdict'));
    addIn('a.disposition', vals('disposition'));
    const pid = vals('pid');
    if (pid.length) {
        where += ` AND CAST(a.id AS CHAR) IN (${pid.map(() => '?').join(',')})`;
        params.push(...pid);
    }
    const statusLabels = vals('status');
    if (statusLabels.length) {
        const conds = statusLabels.map(l => ANOMALY_STATUS_FILTER_SQL[l] || '1=0');
        where += ` AND (${conds.join(' OR ')})`;
    }
    if (search) {
        const like = `%${search}%`;
        where += ' AND (a.source LIKE ? OR a.type LIKE ? OR a.verdict_label LIKE ?'
            + ' OR a.description LIKE ? OR CAST(a.id AS CHAR) LIKE ?)';
        params.push(like, like, like, like, like);
    }
    return { where, params };
}

/** 服务端排序白名单。派生列（产品/维护人/审核状态）依赖外部库或多表聚合，不支持跨页排序。 */
const RESULT_SORT_SQL = {
    test_status: RESULT_STATUS_SQL,
    test_type: 't.test_type',
    cluster_ip: 't.cluster_ip',
    version: 't.product_version',
    total: 't.total',
    report_time: 'COALESCE(t.report_time, t.create_time)',
    verdict_counts: '(t.suspected_bug * 100000000'
        + ' + (t.suspected_bug + t.pending + t.known_bug + t.known_non_bug) * 10000'
        + ' + t.pending * 100 + t.known_bug)',
};

function resultOrderBy(sortColumn, sortDirection) {
    const expr = RESULT_SORT_SQL[String(sortColumn || '')];
    if (!expr) return 'ORDER BY t.create_time DESC';
    const dir = String(sortDirection || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    return `ORDER BY ${expr} ${dir}, t.create_time DESC`;
}

// 产品/维护人筛选需要把名称映射回集群 IP；映射来自 hardware_db，按 5 分钟缓存，
// 避免每次翻页都打一遍外部库。
const resultMetaByProduct = new Map();

async function resultIpMeta() {
    const product = productScope.current();
    const cached = resultMetaByProduct.get(product);
    if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached;
    const [ipRows] = await pool.query(
        `SELECT DISTINCT cluster_ip FROM ${productScope.rows('testclaw_results_new')}
          WHERE cluster_ip IS NOT NULL AND cluster_ip <> ''`);
    const ips = await productScope.currentEnvironmentIps(pool, ipRows.map(r => r.cluster_ip).filter(Boolean));
    const productByIp = {};
    const maintainerByIp = {};
    if (ips.length && hardwarePool) {
        try {
            const [prodMap, maintainerMap] = await Promise.all([
                hardwareDb.getBatchClusterProduct(ips),
                hardwareDb.getBatchClusterMaintainer(ips),
            ]);
            const asMap = v => (v instanceof Map
                ? v : new Map(Object.entries(v || {})));
            for (const [ip, name] of asMap(prodMap)) {
                if (name) productByIp[ip] = String(name);
            }
            for (const [ip, name] of asMap(maintainerMap)) {
                if (name) maintainerByIp[ip] = String(name);
            }
        } catch (e) {
            log.warn(`专项筛选映射查询失败: ${e.message}`);
        }
    }
    // ACG 环境不在硬件库里，维护人改从 env_info 读——否则按维护人筛选 ACG 时
    // matched 为空，下面会拼出 WHERE 1=0，看起来就是「过滤不可用」。
    const missing = ips.filter(ip => !maintainerByIp[ip]);
    if (missing.length) {
        try {
            const [rows] = await pool.query(
                `SELECT cluster_ip, maintainer, env_user
                   FROM env_info
                  WHERE platform_product_code = 'acg'
                    AND cluster_ip IN (${missing.map(() => '?').join(',')})`,
                missing
            );
            for (const r of rows) {
                const name = String(r.maintainer || '').trim() || String(r.env_user || '').trim();
                if (name) maintainerByIp[r.cluster_ip] = name;
            }
        } catch (e) {
            log.warn(`[专项筛选] 从 env_info 读取 ACG 维护人失败: ${e.message}`);
        }
    }
    const meta = { at: Date.now(), productByIp, maintainerByIp };
    resultMetaByProduct.set(product, meta);
    return meta;
}

module.exports = {
    init, router, computeVerdictStats, buildResultListRow, localStamp, LOCAL_NOW_SQL,
    // 详情表服务端分页：筛选条件/状态文案/排序白名单（供单测直接校验）
    parseFilterJson, buildAnomalyWhere, anomalyStatusLabel, anomalyOrderBy,
    // 列表页巡检时间范围筛选
    buildResultTimeRangeFilter,
    // 列表页状态列筛选（含已审核）/ 审核状态筛选（未处理/待跟进/待下发/AI处理中）
    buildStatusFilter,
    REVIEW_FILTER_STAGES, normalizeReviewFilterStages, filterResultIdsByStage,
};
