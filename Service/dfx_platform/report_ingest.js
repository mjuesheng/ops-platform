/**
 * report_ingest.js — 运维报告稳定关联接收（P-C / S02-S03，方案 §6.5）
 *
 * 目标：报告重传不再产生重复异常行；机器更新与人工结论彻底分离；协议版本可对账。
 *
 * 关键规则（§6.5 步骤 1-8）：
 *  - 事务外验证协议/UUID/环境/字段大小/规范机器 hash；事务内锁定运行；
 *  - 规范异常键 upsert 机器字段 + 追加机器快照，**不**更新人工字段/事件/批准；
 *  - 正常完整报告中消失的规范条目 is_current=0，保留反馈/草案/旧引用/全部证据；
 *  - 中断报告（check_completeness=partial）只 upsert 已给条目，不执行缺项退当前；
 *  - 协议/源修订先于内容去重：低版本 409、同版本不同 hash → REPORT_REVISION_CONFLICT、
 *    同版本同 hash 幂等、高版本接受；
 *  - 同业务 report_hash 不增加 machine_revision、不重复派发；
 *  - v2 重复/缺失/不合法 UUID → 422 且定位条目；
 *  - 历史/legacy 无 UUID 项保留 legacy 键，不按描述或序号合并；无法证明关联标 uncorrelated_legacy。
 */
const crypto = require('crypto');
const cfg = require('../../config');

const REPORT_PROTOCOL_V2 = 'v2';

// ---------- 规范化与哈希 ----------

/** 递归按键排序的规范 JSON 字节（与技能侧 _canonical.py 一致）。 */
function canonicalBytes(obj) {
    return Buffer.from(JSON.stringify(sortKeys(obj)), 'utf8');
}

function sortKeys(obj) {
    if (Array.isArray(obj)) return obj.map(sortKeys);
    if (obj && typeof obj === 'object') {
        const out = {};
        for (const k of Object.keys(obj).sort()) out[k] = sortKeys(obj[k]);
        return out;
    }
    return obj;
}

function sha256(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function canonicalHash(obj) {
    return sha256(canonicalBytes(obj));
}

/** 规范异常键：uuid:<uuid> 或 legacy:<既有 id>。 */
function sourceItemKey(item, legacyId) {
    const uuid = extractUuid(item);
    if (uuid) return `uuid:${uuid}`;
    return `legacy:${legacyId != null ? legacyId : 'unknown'}`;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function extractUuid(item) {
    if (!item) return null;
    for (const cand of [item.uuid, item.source_uuid, item.raw_data && item.raw_data.uuid]) {
        if (typeof cand === 'string') {
            const m = cand.match(UUID_RE);
            if (m) return m[0].toLowerCase();
        }
    }
    return null;
}

/** 业务报告哈希：覆盖条目/检查状态/时间窗口/环境/知识版本；排除传输修订/请求 ID/凭据/发送时间。 */
function businessReportHash(rawReport, envCtx, checkState, knowledgeRevision) {
    const items = (rawReport.anomalies || []).map(a => ({
        key: sourceItemKey(a, a.id),
        verdict: a.verdict || null,
        type: a.type || null,
        desc_hash: sha256(Buffer.from(String(a.description || ''), 'utf8')),
        // 草稿是业务内容：补充/修改草稿后重推必须让 hash 变化，否则会走幂等分支只刷新条目、
        // 不更新 raw_report 与草稿投影。缺字段的老报告取 null，不影响既有 hash。
        issue_draft: a.issue_draft || null,
        experience_draft: a.experience_draft || null,
    }));
    const payload = {
        env: {
            cluster_ip: envCtx.cluster_ip || envCtx.init_ip || null,
            product_version: envCtx.product_version || null,
            env_name: envCtx.env_name || null,
        },
        items,
        check: checkState || {},
        knowledge_revision: knowledgeRevision || null,
    };
    return canonicalHash(payload);
}

// ---------- 校验 ----------

/**
 * 这份请求像不像一份真实的巡检报告。
 *
 * 背景：POST /api/reports/json 之前对任何 JSON 都照单全收，执行机上的探针脚本
 * （name="probe_key_task_id"、content={"a":1} 之类）会往运维任务表写进一条
 * "巡检记录"，列表里和真实巡检长得一模一样，实际数据全空。
 *
 * 判断依据不是名字好不好看，而是**这份报告有没有指向一个真实环境**：
 *
 *   1. env_context 里有合法 IP（cluster_ip / init_ip / master_ip / nodes）
 *   2. 顶层 clusterIp 是合法 IP
 *   3. name 本身是合法 IP 或标准环境名（hci-<ip> / eds-<ip> 之类）
 *
 * task_id 只是"关联到哪次运行"的凭据，不是环境证据。它是否真实存在由
 * ingestReport 在事务里校验。只有 task_id、没有任何环境指向的报告一律拒收——
 * 否则调试脚本随手编一个 task_id（甚至字符串 "None"）就能写进运维历史库。
 *
 * 注意不能只要求"有 cluster_ip"：探针 probe_base 就带了真实 IP，
 * 但 name 是 "probe_base"，实际不是这台环境的巡检，所以第 4 条要检查名字格式。
 */
const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const ENV_NAME_RE = /^(?:[a-z]+-)?(?:\d{1,3}\.){3}\d{1,3}(?:\s|$)/i;

function isIpv4(v) {
    if (typeof v !== 'string') return false;
    const s = v.trim();
    if (!IPV4_RE.test(s)) return false;
    return s.split('.').every(n => Number(n) >= 0 && Number(n) <= 255);
}

/** 名字是不是"标准环境名"——产品前缀+IP，或纯 IP。probe_base 这类不算。 */
function isStandardEnvName(v) {
    return typeof v === 'string' && ENV_NAME_RE.test(v.trim());
}

// 调试/探针专用命名。这类名字不是环境，不能作为入库依据。
const PROBE_NAME_RE = /(^|[^a-z0-9])(probe|debug|connectivity|dfx[-_]?test|smoke|ops-report-probe)([^a-z0-9]|$)/i;

// 客户端常见"空值"写法。Python 的 None 序列化后是字符串 "None"，
// 在 JS 里是真值——之前就是被它绕过了 task_id 校验。
const PLACEHOLDER_TASK_ID_RE = /^(none|null|undefined|nil|false|0|<preview>|-)$/i;

function normalizeTaskId(value) {
    if (value == null) return null;
    const s = String(value).trim();
    if (!s || PLACEHOLDER_TASK_ID_RE.test(s)) return null;
    return s;
}

function extractIpFromText(value) {
    if (!value) return null;
    const m = String(value).match(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/);
    return m && isIpv4(m[1]) ? m[1] : null;
}

// 记录来源：manual / scheduled / rerun / external。旧数据为 NULL。
// UPDATE 时 fallback 传 null，COALESCE 会保留任务行原有的来源，不会被报告覆盖。
const TRIGGER_TYPES = new Set(['manual', 'scheduled', 'rerun', 'external']);
function normalizeTriggerType(value, fallback = null) {
    const s = String(value == null ? '' : value).trim().toLowerCase();
    return TRIGGER_TYPES.has(s) ? s : fallback;
}

function looksLikeRealReport({ taskId, envName, clusterIp, envCtx }) {
    const ctx = envCtx || {};
    const named = String(envName || '').trim();
    const ctxName = String(ctx.env_name || '').trim();
    const tid = normalizeTaskId(taskId);

    // 名字本身不是环境名，但报告自称指向某个环境 —— 两者对不上时以名字为准拒收。
    // 实例：探针 probe_base 的 name 是 "probe_base"，env_context.env_name 却是
    // "hci-198.51.100.128"。报告不是这台环境的巡检，只是借用了一个 IP。
    if (named && !isStandardEnvName(named) && isStandardEnvName(ctxName)) {
        return { ok: false, reason: 'name_mismatch' };
    }

    // 调试/探针命名一律拒绝——task_id 不能给这类报告兜底。
    if (PROBE_NAME_RE.test(named) || PROBE_NAME_RE.test(ctxName)) {
        return { ok: false, reason: 'probe_name' };
    }

    // task_id 只记录，不作为"环境证据"；它是否真实存在由 ingestReport 校验。
    if (isIpv4(ctx.cluster_ip) || isIpv4(ctx.init_ip) || isIpv4(ctx.master_ip)) {
        return { ok: true, reason: 'env_context_ip', taskId: tid };
    }
    if (Array.isArray(ctx.nodes) && ctx.nodes.some(n => isIpv4(n && n.ip))) {
        return { ok: true, reason: 'env_context_nodes', taskId: tid };
    }
    if (isIpv4(clusterIp)) return { ok: true, reason: 'cluster_ip', taskId: tid };
    if (isStandardEnvName(named)) return { ok: true, reason: 'env_name', taskId: tid };
    if (extractIpFromText(named) || extractIpFromText(ctxName)) {
        return { ok: true, reason: 'name_ip', taskId: tid };
    }

    // 只有 task_id、没有任何环境指向 → 拒收。
    return { ok: false, reason: tid ? 'task_id_without_env' : 'no_env_reference' };
}

/**
 * “已诊断”的判定：必须有显式诊断产物。
 * 匹配阶段写入的 verdict 只是机器结论，不代表走过诊断；只看 verdict 会把
 * 所有匹配异常的条目都当成已诊断，要求它们提供 disposition_argument。
 */
function hasExplicitDiagnosis(anomaly) {
    if (!anomaly || typeof anomaly !== 'object') return false;
    const text = v => (typeof v === 'string' ? v.trim() : String(v == null ? '' : v).trim());
    const evidence = Array.isArray(anomaly.disposition_evidence)
        ? anomaly.disposition_evidence.filter(x => text(x)) : [];
    return !!(text(anomaly.disposition)
        || text(anomaly.disposition_confidence)
        || text(anomaly.diagnosis_note)
        || evidence.length
        || anomaly.disposition_argument != null);
}

/**
 * 事务外校验。返回 { ok, code, httpStatus, detail }。
 * 不合法 UUID / 重复 / 缺失 → 422 且定位条目（§6.5 步骤 7）。
 */
function validateReport(rawReport, protocolVersion) {
    const anomalies = rawReport.anomalies || [];
    const errors = [];
    // 不阻断入库的问题：缺诊断结果属于"要被人看见并打回去"的正常状态，
    // 不是脏数据。随响应返回给执行机，让人知道这条没带诊断。
    const warnings = [];
    const seen = new Map();

    if (protocolVersion === REPORT_PROTOCOL_V2) {
        anomalies.forEach((a, idx) => {
            const uuid = extractUuid(a);
            if (!uuid) {
                errors.push({ index: idx, reason: 'missing_uuid' });
                return;
            }
            if (seen.has(uuid)) {
                errors.push({ index: idx, reason: 'duplicate_uuid', uuid, first_index: seen.get(uuid) });
            } else {
                seen.set(uuid, idx);
            }
        });
    }

    // 待确认异常缺"趋向四字段"→ **告警，不拒收**。
    //
    // 早先这里是硬错误、整份报告 422。理由当时是"没有趋向就没法审"，
    // 但真实运维里"诊断漏跑了"本身就是一种要被人看见的状态：人应当在页面上
    // 看到这条没诊断，然后点「重新诊断」打回去。整份拒收会让它连页面都进不来，
    // 更谈不上打回去。
    //
    // 现在：缺字段 → 收进 warnings 随响应返回（执行机知道这条推送没带诊断），
    // 条目照常入库；diagnose_state 自然推成 none → review_pending_undiagnosed。
    // verdict 本身非法仍然硬拒，脏数据不能借这个口子混进来。
    anomalies.forEach((a, idx) => {
        if ((a.verdict || null) !== 'pending') return;
        const missing = [];
        if (!a.disposition) missing.push('disposition');
        if (!a.disposition_confidence) missing.push('disposition_confidence');
        if (!Array.isArray(a.disposition_evidence) || !a.disposition_evidence.length) {
            missing.push('disposition_evidence');
        }
        if (!a.diagnosis_note) missing.push('diagnosis_note');
        if (missing.length) {
            warnings.push({
                index: idx,
                uuid: extractUuid(a) || null,
                reason: 'pending_missing_disposition_fields',
                missing,
                hint: '这条没带诊断结果，已按"未诊断"入库，等待人工触发重新诊断',
            });
        }
    });

    // 已诊断的异常必须带规范的结构化论证。展示层可以兼容没有该字段的历史数据，
    // 但新报告不能借兼容口子把旧格式混进来。
    //
    // 注意：`verdict` 不等于“诊断过”。匹配阶段会给每个异常写机器结论
    // （known_non_bug/suspected_bug…），这些条目没有走诊断，不能要求论证。
    // 只有出现显式诊断字段（disposition/confidence/note/evidence/argument）
    // 才算已诊断——与“诊断前已定性的不要动”的约定一致。
    const argumentErrors = [];
    anomalies.forEach((a, idx) => {
        const verdict = a.verdict || null;
        const diagnosed = verdict === 'pending' ? false : hasExplicitDiagnosis(a);
        if (!diagnosed) return;
        const arg = a.disposition_argument;
        if (arg == null) {
            argumentErrors.push({
                index: idx,
                uuid: extractUuid(a) || null,
                reason: 'missing_disposition_argument',
                hint: '已诊断的异常必须提供 disposition_argument（结构化论证）',
            });
            return;
        }
        if (typeof arg !== 'object' || Array.isArray(arg)) {
            argumentErrors.push({
                index: idx,
                uuid: extractUuid(a) || null,
                reason: 'invalid_disposition_argument',
                hint: 'disposition_argument 必须是对象',
            });
            return;
        }
        const claim = typeof arg.claim === 'string' ? arg.claim.trim() : '';
        const derivation = Array.isArray(arg.derivation)
            ? arg.derivation.filter(x => String(x == null ? '' : x).trim()) : [];
        if (!claim || !derivation.length) {
            argumentErrors.push({
                index: idx,
                uuid: extractUuid(a) || null,
                reason: 'incomplete_disposition_argument',
                missing: [!claim ? 'claim' : null, !derivation.length ? 'derivation' : null].filter(Boolean),
                hint: 'disposition_argument 至少要有 claim 和 derivation',
            });
        }
    });

    if (errors.length || argumentErrors.length) {
        return {
            ok: false,
            code: argumentErrors.length ? 'DIAGNOSIS_ARGUMENT_REQUIRED' : 'INVALID_ANOMALY_ITEMS',
            httpStatus: 422,
            detail: { errors: errors.concat(argumentErrors) },
        };
    }
    return { ok: true, warnings };
}

// ---------- 运行锁定与提交 ----------

/**
 * 接收一份报告。
 * @param {object} deps { pool, log }
 * @param {object} req { raw_report, protocol_version, report_revision, task_id,
 *                       env_name, init_prompt, product_version, envCtx, stats,
 *                       check_completeness, completion_source, knowledge_revision }
 * @returns {object} { httpStatus, body }
 */
async function ingestReport(deps, input) {
    const { pool, log } = deps;
    const {
        raw_report, protocol_version = 'legacy', report_revision = 0,
        task_id, env_name, init_prompt, product_version, envCtx = {}, stats = {},
        check_completeness = 'unknown', completion_source = 'skill',
        knowledge_revision = null, trigger_type = null,
    } = input;
    const triggerType = normalizeTriggerType(trigger_type, null);

    // 1) 事务外校验
    const v = validateReport(raw_report, protocol_version);
    if (!v.ok) {
        return { httpStatus: v.httpStatus, body: { success: false, error: v.code, ...v.detail } };
    }

    const anomalies = raw_report.anomalies || [];
    const clusterIp = envCtx.cluster_ip || envCtx.init_ip || null;
    const businessHash = businessReportHash(raw_report, envCtx,
        { status: envCtx.status, total: stats.total, check_completeness }, knowledge_revision);

    const connection = await pool.getConnection();
    try {
        await connection.beginTransaction();

        // 2) 锁定运行：按 task_id 命中则更新；否则必须是已登记环境的独立报告
        const normalizedTaskId = normalizeTaskId(task_id);
        let row = null;
        if (normalizedTaskId) {
            const [rows] = await connection.query(
                'SELECT * FROM testclaw_results_new WHERE result_id = ? FOR UPDATE', [normalizedTaskId]);
            if (rows.length) row = rows[0];
            if (!row) {
                // 带了 task_id 却找不到对应运行 → 拒收，绝不新建。
                // 旧逻辑在这里 INSERT，调试/探针随手编一个 task_id 就能进历史库。
                //
                // 排查提示：这条查询用的是裸表名（不经 productScope），
                // 所以"查不到"只可能是 task_id 真的不存在。若确认数据在库里
                // 却走到这里，先查是不是打到了另一个部署（测试/生产串了）。
                log.warn(`[报告入库] 拒收 task_id 不存在: ${normalizedTaskId}`
                    + ` env=${env_name || '无'} ip=${clusterIp || '无'}`
                    + ` protocol=${protocol_version}`);
                await connection.rollback();
                return { httpStatus: 409, body: {
                    success: false, error: 'TASK_NOT_FOUND',
                    detail: { task_id: normalizedTaskId },
                    message: 'task_id 不存在，报告未入库；调试请用 X-Ops-Report-Mode: validate-only',
                } };
            }
        } else {
            // 无 task_id（legacy/外部推送）：必须指向 env_info 里已登记的环境。
            const knownIp = clusterIp || extractIpFromText(env_name)
                || extractIpFromText(envCtx.env_name);
            const [envRows] = knownIp
                ? await connection.query(
                    'SELECT 1 FROM env_info WHERE cluster_ip = ? LIMIT 1', [knownIp])
                : [[]];
            if (!knownIp || !envRows.length) {
                await connection.rollback();
                return { httpStatus: 422, body: {
                    success: false, error: 'UNKNOWN_ENVIRONMENT',
                    detail: { cluster_ip: knownIp || null, env_name: env_name || null },
                    message: '报告未指向已登记环境，未入库；调试请用 X-Ops-Report-Mode: validate-only',
                } };
            }
        }

        let resultId;
        let updated = false;
        if (row) {
            // 3) 协议/源修订先于内容去重
            const protoCheck = checkProtocol(row, protocol_version, report_revision, businessHash);
            if (!protoCheck.ok) {
                await connection.rollback();
                return { httpStatus: protoCheck.httpStatus,
                         body: { success: false, error: protoCheck.code, detail: protoCheck.detail } };
            }
            // 4) 同业务 hash 幂等：不增加 machine_revision、不重复派发。
            //    但草稿投影仍按本次内容补跑一遍：平台草稿规则会演进（比如放开
            //    non_product_issue 的 issue_draft），客户端原样重推也能补上之前被
            //    丢弃/缺失的草稿；createFromReceipt 按 receipt_id 幂等，
            //    未处理（proposed）的刷新、已处理的不覆盖。
            if (protoCheck.idempotent) {
                await ingestReportedDrafts(connection, row.result_id, anomalies);
                await connection.commit();
                return { httpStatus: 200, body: {
                    success: true, result_id: row.result_id, updated: true,
                    idempotent: true, item_count: anomalies.length,
                    report_protocol_version: row.report_protocol_version,
                    source_report_revision: row.source_report_revision,
                    machine_revision: row.machine_revision,
                } };
            }
            resultId = row.result_id;
            updated = true;
            const nextMachineRevision = row.machine_revision + 1;
            // reportUpdateParams 最后一项是 WHERE 用的 resultId；会话 id 要插在它前面
            const updParams = reportUpdateParams({ raw_report, envCtx, stats, init_prompt,
                product_version, env_name, clusterIp, knowledge_revision,
                check_completeness, completion_source, nextMachineRevision,
                protocol_version, report_revision, businessHash, resultId });
            const updResultId = updParams.pop();
            await connection.query(
                `UPDATE testclaw_results_new SET
                   env_status = ?, report_time = ?, init_time = ?,
                   test_executed = ?, frontend_authenticated = ?,
                   suspected_bug = ?, known_bug = ?, known_non_bug = ?, pending = ?,
                   total = ?, actionable_count = ?,
                   env_context = ?, stats = ?,
                   -- 报告不带提示词时保留任务创建时的原值：以前直接写 NULL，
                   -- 会把 init_prompt 冲掉；而列表按 init_prompt LIKE 'probe%' 判调试任务，
                   -- NULL 会让整行在列表里隐形（2026-11-27 实测）。
                   init_prompt = COALESCE(?, init_prompt),
                   raw_report = ?, product_version = ?,
                   -- 同理：报告没给环境名时不要把已有名字冲成 NULL
                   env_name = COALESCE(?, env_name),
                   machine_revision = ?, report_protocol_version = ?,
                   source_report_revision = ?, report_hash = ?, experience_revision = ?,
                   check_completeness = ?, completion_source = ?,
                   -- 来源只在报告明确带了才覆盖；否则保留任务创建时的值
                   trigger_type = COALESCE(?, trigger_type),
                   -- 本次命中的任务号：补写关联，便于按 task_id 追溯/清理
                   source_task_id = COALESCE(?, source_task_id),
                   -- 会话 id 只在本次报告带了才更新；没带就保留旧值（不清空）。
                   -- 空值本身合法（非平台下发），但不能因为一次没带就抹掉已知的会话。
                   codex_thread_id = COALESCE(?, codex_thread_id)
                 WHERE result_id = ?`,
                [...updParams, triggerType, normalizedTaskId,
                    raw_report.codex_thread_id || null, updResultId]);
        } else {
            resultId = newResultId();
            const [ins] = await connection.query(
                `INSERT INTO testclaw_results_new
                 (result_id, env_name, test_type, trigger_type, cluster_ip,
                  report_time, init_time, env_status, test_executed, frontend_authenticated,
                  suspected_bug, known_bug, known_non_bug, pending, total, actionable_count,
                  env_context, stats, init_prompt, raw_report, product_version,
                  source_task_id, machine_revision, report_protocol_version,
                  source_report_revision, report_hash, experience_revision,
                  check_completeness, completion_source, codex_thread_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [resultId, env_name, envCtx.test_type || null, triggerType || 'external', clusterIp,
                 raw_report.report_time || null, envCtx.init_time || null,
                 envCtx.status || 'unknown',
                 envCtx.test_execution_time && envCtx.test_execution_time.executed ? 1 : 0,
                 envCtx.frontend_authenticated ? 1 : 0,
                 stats.suspected_bug || 0, stats.known_bug || 0, stats.known_non_bug || 0,
                 stats.pending || 0, stats.total || 0, stats.actionable_count || 0,
                 JSON.stringify(envCtx), JSON.stringify(stats), init_prompt || null,
                 JSON.stringify(raw_report), product_version || null,
                 normalizedTaskId || null, 1, protocol_version, report_revision, businessHash,
                 knowledge_revision, check_completeness, completion_source,
                 raw_report.codex_thread_id || null]);
            void ins;
        }

        // 5) 规范异常键 upsert 机器字段 + 追加机器快照
        await upsertAnomalies(deps, connection, {
            resultId, anomalies, protocolVersion: protocol_version,
            checkCompleteness: check_completeness,
        });

        await connection.commit();
        log && log.info(`[ReportIngest] ${updated ? '更新' : '新建'} result=${resultId}, items=${anomalies.length}, proto=${protocol_version}`);
        return { httpStatus: 200, body: {
            success: true, result_id: resultId, updated,
            item_count: anomalies.length,
            report_protocol_version: protocol_version,
            source_report_revision: report_revision,
            machine_revision: updated ? undefined : 1,
            report_hash: businessHash,
            // 不阻断入库的问题（如缺诊断结果），执行机据此知道哪些条目没带诊断
            warnings: v.warnings && v.warnings.length ? v.warnings : undefined,
        } };
    } catch (err) {
        try { await connection.rollback(); } catch (e) { /* ignore */ }
        throw err;
    } finally {
        connection.release();
    }
}

function newResultId() {
    const ts = new Date().toISOString().replace(/[-:T]/g, '').substring(0, 14);
    return `${ts}_${crypto.randomBytes(4).toString('hex')}`;
}

function reportUpdateParams(o) {
    return [
        o.envCtx.status || 'unknown', o.raw_report.report_time || null, o.envCtx.init_time || null,
        o.envCtx.test_execution_time && o.envCtx.test_execution_time.executed ? 1 : 0,
        o.envCtx.frontend_authenticated ? 1 : 0,
        o.stats.suspected_bug || 0, o.stats.known_bug || 0, o.stats.known_non_bug || 0,
        o.stats.pending || 0, o.stats.total || 0, o.stats.actionable_count || 0,
        JSON.stringify(o.envCtx), JSON.stringify(o.stats), o.init_prompt || null,
        JSON.stringify(o.raw_report), o.product_version || null, o.env_name || null,
        o.nextMachineRevision, o.protocol_version, o.report_revision, o.businessHash,
        o.knowledge_revision, o.check_completeness, o.completion_source, o.resultId,
    ];
}

/**
 * 协议/源修订检查（§6.5 步骤 5）。
 * 返回 { ok, idempotent, httpStatus, code }。
 */
function checkProtocol(row, protocolVersion, reportRevision, businessHash) {
    // 行里还没有任何已入库报告（覆盖重跑清空后 raw_report=NULL）时，残留的
    // 协议/修订/hash 只是上一轮的元数据，不代表本轮已有报告。此时必须按基线
    // 接收，否则新报告会被判成 idempotent（200 但不写）或 409 冲突而丢失。
    if (row.raw_report == null) {
        return { ok: true, idempotent: false };
    }
    const curProto = row.report_protocol_version || 'legacy';
    const curRev = row.source_report_revision || 0;

    // 同协议且同修订：同 hash 幂等，不同 hash 冲突
    if (protocolVersion === curProto && reportRevision === curRev) {
        if (row.report_hash && row.report_hash === businessHash) {
            return { ok: true, idempotent: true };
        }
        return { ok: false, httpStatus: 409, code: 'REPORT_REVISION_CONFLICT',
                 detail: { protocol: protocolVersion, revision: reportRevision } };
    }
    // v2 对 legacy：首次升级建基线（不比较旧 machine_revision）
    if (protocolVersion === REPORT_PROTOCOL_V2 && curProto === 'legacy') {
        return { ok: true, idempotent: false };
    }
    // legacy 对 v2：降级 409
    if (protocolVersion === 'legacy' && curProto === REPORT_PROTOCOL_V2) {
        return { ok: false, httpStatus: 409, code: 'PROTOCOL_DOWNGRADE',
                 detail: { current: curProto, incoming: protocolVersion } };
    }
    // 同协议、更高修订：合法接受
    if (protocolVersion === curProto && reportRevision > curRev) {
        return { ok: true, idempotent: false };
    }
    // 同协议、更低修订：409（低版本即使同内容也拒绝）
    if (protocolVersion === curProto && reportRevision < curRev) {
        return { ok: false, httpStatus: 409, code: 'REPORT_REVISION_STALE',
                 detail: { current: curRev, incoming: reportRevision } };
    }
    // 未知组合：接受（保守）
    return { ok: true, idempotent: false };
}

/**
 * 规范异常键 upsert + 机器快照追加 + is_current 退场（§6.5 步骤 3-4）。
 */
async function upsertAnomalies(deps, connection, o) {
    const { resultId, anomalies, protocolVersion, checkCompleteness } = o;
    const presentKeys = new Set();

    for (const a of anomalies) {
        const uuid = extractUuid(a);
        const raw = a.raw_data || {};
        const key = sourceItemKey(a, a.id);

        // 查规范行（按 result_id + source_item_key）
        const [existing] = await connection.query(
            `SELECT id, machine_revision, source_hash, canonical_anomaly_id
             FROM testclaw_anomalies WHERE result_id = ? AND source_item_key = ? FOR UPDATE`,
            [resultId, key]);

        const machineFields = extractMachineFields(a, raw);
        const sourceHash = canonicalHash(machineFields);

        if (existing.length) {
            const row = existing[0];
            // 同 hash → 不增加 machine_revision（幂等），但必须重新置为当前：
            // 覆盖重跑会先把所有异常 is_current=0，若新报告内容和上一轮完全一样，
            // 这里若直接 continue，报告会入库而异常永久不可见。
            if (row.source_hash && row.source_hash === sourceHash) {
                await connection.query(
                    'UPDATE testclaw_anomalies SET is_current = 1 WHERE id = ?',
                    [row.id]);
                presentKeys.add(key);
                continue;
            }
            // 更新机器字段；**不**触碰人工字段（developer_outcome/root_cause_status/…）
            await connection.query(
                `UPDATE testclaw_anomalies SET
                   source = ?, type = ?, description = ?, verdict = ?, verdict_label = ?,
                   is_actionable = ?, match_percent = ?, experience_id = ?,
                   experience_desc = ?, experience_basis = ?,
                   disposition = ?, disposition_confidence = ?, disposition_evidence = ?,
                   disposition_argument = ?, diagnosis_note = ?,
                   raw_data = ?, source_uuid = ?, machine_revision = machine_revision + 1,
                   source_hash = ?, is_current = 1
                 WHERE id = ?`,
                [machineFields.source, machineFields.type, machineFields.description,
                 machineFields.verdict, machineFields.verdict_label,
                 machineFields.is_actionable, machineFields.match_percent,
                 machineFields.experience_id, machineFields.experience_desc,
                 machineFields.experience_basis,
                 machineFields.disposition, machineFields.disposition_confidence,
                 machineFields.disposition_evidence, machineFields.disposition_argument,
                 machineFields.diagnosis_note,
                 JSON.stringify(raw), uuid, sourceHash, row.id]);
            await appendSnapshot(deps, connection, {
                canonicalId: row.canonical_anomaly_id || row.id,
                originalId: row.id, resultId, machineRevision: (row.machine_revision || 0) + 1,
                sourceHash, rawData: raw, origin: protocolVersion === REPORT_PROTOCOL_V2 ? 'report_v2' : 'report_v2',
            });
        } else {
            // 新建规范行
            const [ins] = await connection.query(
                `INSERT INTO testclaw_anomalies
                 (result_id, source, type, description, verdict, verdict_label,
                  is_actionable, match_percent, experience_id, experience_desc,
                  experience_basis, disposition, disposition_confidence,
                  disposition_evidence, disposition_argument, diagnosis_note,
                  raw_data, source_uuid, source_item_key,
                  machine_revision, source_hash, is_current, lifecycle_state)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 1, ?)`,
                [resultId, machineFields.source || null, machineFields.type || null,
                 machineFields.description || null, machineFields.verdict || null,
                 machineFields.verdict_label || null, machineFields.is_actionable,
                 machineFields.match_percent, machineFields.experience_id,
                 machineFields.experience_desc, machineFields.experience_basis,
                 machineFields.disposition, machineFields.disposition_confidence,
                 machineFields.disposition_evidence, machineFields.disposition_argument,
                 machineFields.diagnosis_note,
                 JSON.stringify(raw), uuid, key, sourceHash,
                 // 有趋向 → 马上会建审核行，进 reviewing；没趋向 → idle 等人提纠正。
                 // 这里只给初值，之后一律由 lifecycle.sync 按实际行推导。
                 machineFields.disposition ? 'reviewing' : 'idle']);
            const newId = ins.insertId;
            await connection.query(
                'UPDATE testclaw_anomalies SET canonical_anomaly_id = ? WHERE id = ?',
                [newId, newId]);
            await appendSnapshot(deps, connection, {
                canonicalId: newId, originalId: newId, resultId, machineRevision: 1,
                sourceHash, rawData: raw, origin: 'report_v2',
            });
        }
        presentKeys.add(key);
    }

    // is_current 退场：仅完整报告才退场（partial 只 upsert 已给条目，保留既有当前条目）
    if (checkCompleteness === 'complete' && protocolVersion === REPORT_PROTOCOL_V2
        && presentKeys.size > 0) {
        const keys = Array.from(presentKeys);
        // source_item_key 为 NULL 的行必须显式退场：SQL 里 NULL NOT IN (...) 恒为 NULL，
        // 只写 NOT IN 会让旧版 JSON 上报留下的重复行永远留在 is_current=1。
        await connection.query(
            `UPDATE testclaw_anomalies SET is_current = 0
             WHERE result_id = ? AND is_current = 1
               AND (source_item_key IS NULL OR source_item_key NOT IN (?))`,
            [resultId, keys]);
    }
    // partial：记 coverage_gap 供对账（不改 is_current）
    if (checkCompleteness === 'partial') {
        // 不执行缺项退当前；既有当前条目保留
    }

    // 已经退场的异常，其 pending 审核/纠正/排队动作必须一起作废，
    // 否则页面和“待审核”计数会一直挂着上一份报告的内容。
    await invalidateStaleWorkflow(connection, resultId);

    // 动作/阶段模型的问题项（v2 状态机）。与审核行是两套记录：
    // 审核行是"人怎么裁的"的流水，问题项是"这条现在处于什么阶段"的唯一载体。
    // 两者都建，是因为审核流水有审计价值，而阶段必须由动作推导。
    try {
        await ensureItems(connection, resultId, deps.log);
    } catch (e) {
        // 问题项建不出来不该让整份报告回滚——异常行和审核行都已经写好了，
        // 人照样能从审核路径处理；只是详情里会少"阶段"这一栏。
        log && log.warn(`[ReportIngest] 建问题项失败 result=${resultId}: ${e.message}`);
    }

    // 诊断技能随报告推上来的草稿（issue / 经验）落成产物。
    // 必须在 ensureItems 之后：草稿挂在问题项上，人从问题项里看它、提交它。
    await ingestReportedDrafts(connection, resultId, anomalies);

    // 为"有定性趋向"的当前异常生成待审记录（人审核后执行机再提交 issue/经验）。
    // 没有趋向的不进队列——那说明还没排查完，审也没得审。
    // 幂等：已有 pending 的不重复建，报告重推不会堆多条待办。
    await ensurePendingReviews(connection, resultId, deps.log);
}

/**
 * 报告里带的诊断草稿 → `ops_anomaly_artifact`。
 *
 * 是"诊断直接交上来的"，不是执行机回执，所以没有 action_id / batch_id，
 * 幂等键用 `diagnosis:<result_id>:<uuid>:<kind>`：同一份报告重推不会堆草稿；
 * 带上 result_id 是因为同一确定性 uuid 会出现在不同天/不同报告里，不带会被
 * 前一份报告的产物占住唯一键，新报告的草稿落不了库。
 *
 * 该不该带由技能侧校验（product_issue 必有 issue_draft 等），这里只搬运：
 * 有就落、没有就不落，不按 disposition 过滤。`non_product_issue` 也可带
 * issue_draft（备选），`undetermined` 带了也照落。
 */
async function ingestReportedDrafts(connection, resultId, anomalies) {
    const artifact = require('./anomaly_artifact');
    const db = { query: (...args) => connection.query(...args) };

    const [items] = await connection.query(
        `SELECT id, anomaly_id FROM ops_anomaly_item WHERE result_id = ?`, [resultId]);
    if (!items.length) return;
    const itemByAnomaly = new Map(items.map(r => [Number(r.anomaly_id), r.id]));

    const [anomalyRows] = await connection.query(
        `SELECT id, source_uuid FROM testclaw_anomalies
          WHERE result_id = ? AND is_current = 1`, [resultId]);
    const byUuid = new Map();
    anomalyRows.forEach(r => { if (r.source_uuid) byUuid.set(r.source_uuid, r); });

    for (const a of anomalies) {
        const uuid = extractUuid(a);
        const row = uuid && byUuid.get(uuid);
        if (!row) continue;
        const itemId = itemByAnomaly.get(Number(row.id));
        if (!itemId) continue;

        const drafts = [
            ['issue', a.issue_draft],
            ['experience', a.experience_draft],
        ];
        for (const [kind, payload] of drafts) {
            if (!payload || typeof payload !== 'object') continue;
            if (!payload.title) continue;   // 没标题的草稿没意义，跳过

            // anomalyId 必须是**异常 id**，不是 item id。itemId 只用来确认
            // 这条异常确实有对应的问题项；产物表按 anomaly_id 索引，
            // 传成 itemId 会让草稿挂到一条不相干的异常上，详情页永远查不到。
            const r = await artifact.createFromReceipt(db, {
                anomalyId: row.id,
                resultId,
                kind,
                payload,
                receiptId: `diagnosis:${resultId}:${uuid}:${kind}`,
            });
            if (!r.ok) {
                if (typeof log !== 'undefined' && log && log.warn) {
                    log.warn(`[ReportIngest] 草稿入库失败 uuid=${uuid} kind=${kind}: ${r.message}`);
                }
            }
        }
    }
}

/**
 * 为本次结果的**全部当前异常**建问题项。
 *
 * 与 ensurePendingReviews 的区别：那个只给有趋向的建（审核得有个东西可审），
 * 这个给每一条都建——没有趋向的异常也要能在「补充处理」里被选动作
 * （比如人判断"这不成立"直接关闭，或者让 AI 重新诊断）。
 *
 * `diagnose_state` 初值由 anomaly_item.diagnoseStateOf 从 disposition 判断：
 * 有确定趋向 → settled，待定 → undetermined，没有 → none。
 */
async function ensureItems(connection, resultId, log) {
    const [rows] = await connection.query(
        `SELECT a.id, a.result_id, a.verdict, a.disposition, a.disposition_confidence,
                a.disposition_evidence, a.disposition_argument, a.diagnosis_note, r.cluster_ip
           FROM testclaw_anomalies a
           LEFT JOIN testclaw_results_new r ON r.result_id = a.result_id
          WHERE a.result_id = ? AND a.is_current = 1`,
        [resultId]);
    if (!rows.length) return;

    const item = require('./anomaly_item');
    const db = { query: (...args) => connection.query(...args) };
    for (const a of rows) {
        try {
            await item.ensureItem(db, {
                resultId,
                anomalyId: a.id,
                verdict: a.verdict,
                diagnoseState: item.diagnoseStateOf(a),
                diagnoseSummary: a.disposition ? {
                    disposition: a.disposition,
                    confidence: a.disposition_confidence,
                    evidence: parseJson(a.disposition_evidence, []),
                    note: a.diagnosis_note || null,
                    argument: parseJson(a.disposition_argument, null),
                } : null,
                clusterIp: a.cluster_ip || null,
            });
        } catch (e) {
            // 单条失败不能拖垮整份报告：审核行还在，人照样能处理；
            // 问题项缺了会在详情里显示成"没建"，比整份报告入库失败好。
            log && log.warn(`生成问题项失败 anomaly=${a.id}: ${e.message}`);
        }
    }
}

/**
 * 把本次入库的"有趋向的当前异常"补成待审记录。
 *
 * 注意用的是同一个 connection（在事务里），保证入库与待审记录一致。
 */
async function ensurePendingReviews(connection, resultId, log) {
    const [rows] = await connection.query(
        `SELECT a.id, a.result_id, a.source_uuid, a.verdict, a.disposition,
                a.disposition_confidence, a.disposition_evidence, a.disposition_argument,
                a.diagnosis_note, a.type, a.description, i.id AS item_id
           FROM testclaw_anomalies a
           LEFT JOIN ops_anomaly_item i
             ON i.anomaly_id = a.id AND i.result_id = a.result_id
          WHERE a.result_id = ? AND a.is_current = 1 AND a.disposition IS NOT NULL
            AND a.disposition <> ''`,
        [resultId]);
    if (!rows.length) return;

    // 是否建审核行统一由 ensureReviewForPendingWork 判断：verdict 是「无需处理」
    // 但仍有草稿/待审行时必须回流，不能只凭经验判定把人挡在审核之外。
    const review = require('./anomaly_review');
    for (const a of rows) {
        try {
            await review.ensureReviewForPendingWork(
                { query: (...args) => connection.query(...args) },
                { resultId, anomalyId: a.id, itemId: a.item_id, anomaly: a });
        } catch (e) {
            // 单条失败不能拖垮整份报告的入库；记下来即可
            log && log.warn(`生成待审记录失败 anomaly=${a.id}: ${e.message}`);
        }
    }
}

/** JSON 列可能是字符串、已解析对象或 NULL，统一成数组。 */
function parseJson(v, fallback) {
    if (v == null || v === '') return fallback;
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch (e) { return fallback; }
}

/**
 * 按 UTF-8 字节截断，避免 TEXT(65535) 的 description 列把整份报告打成 500。
 * 完整原文仍在 raw_data 里，这里只截展示字段。
 */
function truncateUtf8(text, maxBytes) {
    const buf = Buffer.from(String(text), 'utf8');
    if (buf.length <= maxBytes) return text;
    return buf.subarray(0, Math.max(0, maxBytes)).toString('utf8').replace(/\uFFFD+$/, '');
}

function capDescription(description) {
    if (!description) return description;
    const maxBytes = Number(cfg.loadReportConfig().anomaly_description_max_bytes) || 60000;
    const bytes = Buffer.byteLength(description, 'utf8');
    if (bytes <= maxBytes) return description;
    const note = `\n…（描述超长已截断，原文 ${bytes} 字节，完整内容见 raw_data）`;
    const keep = Math.max(0, maxBytes - Buffer.byteLength(note, 'utf8'));
    return truncateUtf8(description, keep) + note;
}

function extractMachineFields(a, raw) {
    const source = a.source || '';
    let type = '';
    // SCP 的 /ulogs 没有 type：操作名在 action，对象类型在 object_type；ACG 控制台日志用 api_type
    if (source === '操作日志') type = (raw.raw_log && (raw.raw_log.type || raw.raw_log.otype || raw.raw_log.alert_type
        || raw.raw_log.action || raw.raw_log.api_type || raw.raw_log.object_type)) || a.type || '';
    else if (source === '前台告警') type = (raw.raw_alert && (raw.raw_alert.type || raw.raw_alert.alert_type || raw.raw_alert.object_type)) || a.type || '';
    else if (source === '专项检查') type = (raw.raw_check && (raw.raw_check['名称'] || raw.raw_check.name)) || a.type || '';
    else if (source === '测试日志') type = raw.log_path ? '测试日志' : (a.type || '');
    if (!type) type = a.type || '';
    const description = capDescription((raw.all_descriptions || [])[0] || raw.description
        || (raw.raw_log && raw.raw_log.description) || (raw.raw_alert && raw.raw_alert.description)
        || a.description || '');
    const mr = raw.match_result || a.match_result || {};
    return {
        source: source || null, type: type || null, description: description || null,
        verdict: a.verdict || null, verdict_label: a.verdict_label || null,
        is_actionable: a.is_actionable ? 1 : 0,
        match_percent: mr.match_percent || null, experience_id: mr.experience_id || null,
        experience_desc: mr['经验描述'] || null, experience_basis: mr['经验依据'] || null,
        // 定性趋向（AI 排查结论）——与 verdict（机器判定）分开，不可互相覆盖
        disposition: a.disposition || null,
        disposition_confidence: a.disposition_confidence || null,
        disposition_evidence: Array.isArray(a.disposition_evidence)
            ? JSON.stringify(a.disposition_evidence) : null,
        // 论证结构原样透传：平台不解释内容，只保证完整存下来给页面渲染。
        // 不是对象就不带（validateReport 已告警），避免把脏字符串写进 JSON 列。
        disposition_argument: (a.disposition_argument && typeof a.disposition_argument === 'object'
            && !Array.isArray(a.disposition_argument))
            ? JSON.stringify(a.disposition_argument) : null,
        diagnosis_note: a.diagnosis_note || null,
    };
}

/**
 * 非当前异常（is_current=0）名下的待办作废：
 * - pending 审核 → superseded，并从待下发批次摘掉
 * - pending 纠正 → cancelled
 * - queued 动作 → cancelled
 * - 没有剩余 pending 审核的 pending 批次 → cancelled
 * approved/rejected、历史动作、artifact 仍保留供审计。
 */
async function invalidateStaleWorkflow(connection, resultId) {
    const [rv] = await connection.query(
        `UPDATE ops_anomaly_review r
           JOIN testclaw_anomalies a ON a.id = r.anomaly_id
            SET r.status = 'superseded', r.batch_id = NULL, r.processing_state = 'done'
          WHERE r.result_id = ? AND a.is_current = 0 AND r.status = 'pending'`,
        [resultId]);
    const [co] = await connection.query(
        `UPDATE ops_anomaly_correction c
           JOIN testclaw_anomalies a ON a.id = c.anomaly_id
            SET c.status = 'cancelled', c.processing_state = 'done', c.resolved_at = NOW()
          WHERE c.result_id = ? AND a.is_current = 0 AND c.status = 'pending'`,
        [resultId]);
    const [ac] = await connection.query(
        `UPDATE ops_anomaly_action ac
           JOIN ops_anomaly_item i ON i.id = ac.item_id
           JOIN testclaw_anomalies a ON a.id = i.anomaly_id
            SET ac.state = 'cancelled', ac.finished_at = NOW()
          WHERE i.result_id = ? AND a.is_current = 0 AND ac.state = 'queued'`,
        [resultId]);
    const [bt] = await connection.query(
        `UPDATE ops_review_batch b
            SET b.status = 'cancelled', b.finished_at = NOW()
          WHERE b.result_id = ? AND b.status = 'pending'
            AND NOT EXISTS (SELECT 1 FROM ops_anomaly_review r
                             WHERE r.batch_id = b.id AND r.status = 'pending')`,
        [resultId]);
    return {
        reviews: rv.affectedRows, corrections: co.affectedRows,
        actions: ac.affectedRows, batches: bt.affectedRows,
    };
}

async function appendSnapshot(deps, connection, o) {
    await connection.query(
        `INSERT INTO testclaw_anomaly_machine_snapshot
         (canonical_anomaly_id, original_anomaly_id, result_id, machine_revision,
          source_hash, raw_data, snapshot_origin)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [o.canonicalId, o.originalId, o.resultId, o.machineRevision, o.sourceHash,
         JSON.stringify(o.rawData || {}), o.origin || 'report_v2']);
}

module.exports = {
    ingestReport, validateReport, checkProtocol, canonicalHash, canonicalBytes,
    sourceItemKey, extractUuid, businessReportHash, REPORT_PROTOCOL_V2,
    ingestReportedDrafts, looksLikeRealReport, isIpv4,
    normalizeTaskId, extractIpFromText, normalizeTriggerType,
    invalidateStaleWorkflow, extractMachineFields, upsertAnomalies,
};
