'use strict';

/**
 * 回执信封 —— 把"执行机回了什么"拆成两层。
 *
 * 为什么要拆：现在四个 `kind` 各自定义字段，`summary` 是个万能字段——
 * issue 草稿、经验正文、重查结论、失败原因全塞进去，平台只能当纯文本存进
 * `result_summary`。想加一个产物类型就要动一次校验和写库；执行机也要为每种
 * 类型记不同的 body 形状。更根本的问题是"失败"被当成了内容类型
 * （`kind=failed`），于是"issue 生成失败"既不是 issue 也不是 failed。
 *
 * 新结构：
 *   {envelope: {version, receipt_id, batch_id, item, kind, outcome, diverged,
 *               diverged_reason, acted, executor, started_at, finished_at},
 *    payload:  {...}}          ← 按 kind 变化
 *
 * `kind`     = 我产出了什么（issue / experience_draft / diagnosis / no_output / error）
 * `outcome`  = 我干成了没有（ok / error / skipped / partial）
 *
 * 两者正交，所以"issue 生成失败"能准确表达成 `kind=issue, outcome=error`。
 *
 * 这个模块**只做归一化与校验**，不碰数据库：老格式映射、字段裁剪、
 * 白名单校验全在纯函数里，可以单独测。写库在 review_batch 里。
 */

/** 内容类型。顺序无意义。 */
const KINDS = ['issue', 'experience_draft', 'diagnosis', 'no_output', 'error'];

/** 处理结果。`skipped` 必须给理由；`partial` 必须在 summary 里说停在哪。 */
const OUTCOMES = ['ok', 'error', 'skipped', 'partial'];

/** `error.stage` 的合法值：出问题的是哪一步。 */
const ERROR_STAGES = ['collect', 'render', 'submit', 'unknown'];

const DISPOSITIONS = ['product_issue', 'non_product_issue', 'undetermined'];
const VERDICTS = ['suspected_bug', 'known_non_bug'];

const LIMITS = {
    title: 200,
    body: 40 * 1024,
    summary: 2000,
    error: 500,
    divergedReason: 512,
};

function clip(v, n) {
    const s = v == null ? '' : String(v);
    return s.length > n ? s.slice(0, n) : s;
}

function isPlainObject(v) {
    return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 把任意形状的回执归一化成 `{envelope, payload}`。
 *
 * - 带 `envelope` → 走新路径，严格校验；
 * - 不带 → 走老路径，把 `{kind, summary, error, new_disposition, evidence}`
 *   映射成等价物。
 *
 * 返回 `{ok:true, receipt}` 或 `{ok:false, code, message, httpStatus}`。
 * 老路径**不生成可提交的产物**（没有 title/repo，建了也提交不了），
 * 所以 `issue` / `experience_draft` 的老回执只落正文，由 `legacy:true` 标记，
 * 页面据此给「手动整理成 issue」的兜底入口。
 */
function normalize(payload) {
    const p = isPlainObject(payload) ? payload : {};
    if (isPlainObject(p.envelope)) return fromEnvelope(p);
    return fromLegacy(p);
}

function fromEnvelope(p) {
    const e = p.envelope;
    const version = Number(e.version) || 1;
    const kind = e.kind;
    const outcome = e.outcome || 'ok';

    if (!KINDS.includes(kind)) {
        return { ok: false, code: 'BAD_KIND', httpStatus: 400,
            message: `未知回执类型 ${kind}，只能是 ${KINDS.join('/')}` };
    }
    if (!OUTCOMES.includes(outcome)) {
        return { ok: false, code: 'BAD_OUTCOME', httpStatus: 400,
            message: `outcome 只能是 ${OUTCOMES.join('/')}` };
    }

    const item = isPlainObject(e.item) ? e.item : {};
    const key = item.source_item_key;
    const uuid = item.source_uuid;
    const anomalyId = item.anomaly_id;
    // action_id 是**首选**定位方式：同一 item 可能先 revise_issue 再 submit_issue
    // （同名不同 id），同批也可能两条 diagnose。只有 action_id 唯一，
    // 靠 (batch, anomaly, action) 三件套会认错行。
    // 但它是可选的——过渡期执行机可能还没解析提示词里那一行。
    const actionId = item.action_id != null ? Number(item.action_id) : null;
    if (!key && !uuid && !anomalyId && !actionId) {
        return { ok: false, code: 'MISSING_KEY', httpStatus: 400,
            message: '回执必须带 item.source_item_key / source_uuid / anomaly_id / action_id 之一' };
    }
    if (actionId != null && (!Number.isFinite(actionId) || !Number.isInteger(actionId) || actionId <= 0)) {
        return { ok: false, code: 'BAD_ACTION_ID', httpStatus: 400,
            message: `item.action_id 必须是正整数，收到 ${JSON.stringify(item.action_id)}` };
    }

    const payloadIn = isPlainObject(p.payload) ? p.payload : {};
    // 放在 payload 校验之前：同样是"缺 summary"，先告诉人"跳过得说理由"
    // 比"no_output 缺 summary"更接近他需要改的那件事。
    if (outcome === 'skipped' && !payloadIn.summary) {
        return { ok: false, code: 'SKIPPED_WITHOUT_REASON', httpStatus: 400,
            message: 'outcome=skipped 必须说明为什么跳过（payload.summary）' };
    }
    const checked = validatePayload(kind, outcome, payloadIn);
    if (!checked.ok) return checked;

    const diverged = e.diverged === true || e.diverged === 1;
    if (diverged && !e.diverged_reason) {
        // 说"不一致"却不说哪里不一致，人无从裁决——当成没标，别造出半条信号。
        return { ok: false, code: 'DIVERGED_WITHOUT_REASON', httpStatus: 400,
            message: 'diverged=true 时必须给 diverged_reason：人要知道哪里不一致才能裁决' };
    }
    return {
        ok: true,
        legacy: false,
        receipt: {
            version,
            legacy: false,
            receiptId: e.receipt_id ? clip(e.receipt_id, 64) : null,
            kind,
            outcome,
            diverged,
            divergedReason: diverged ? clip(e.diverged_reason, LIMITS.divergedReason) : null,
            acted: Array.isArray(e.acted) ? e.acted.slice(0, 32).map(a => clip(a, 64)) : [],
            executor: isPlainObject(e.executor) ? e.executor : null,
            startedAt: e.started_at || null,
            finishedAt: e.finished_at || null,
            key: key || null,
            uuid: uuid || null,
            anomalyId: anomalyId || null,
            actionId,
            payload: checked.payload,
            raw: e,
        },
    };
}

/**
 * 按 kind 校验 payload。
 *
 * 只做"能不能用"的判断，不做业务判断（比如 issue 该不该提）。长度上限
 * 存在的意义是防止一条回执把 result_summary 撑爆、把页面卡死。
 */
function validatePayload(kind, outcome, payload) {
    // error 是"干失败了"的内容类型，必定 outcome=error；反过来 outcome=error
    // 也可以带别的 kind（issue 生成失败），那种情况 payload 里得有 error。
    if (kind === 'error' && outcome === 'ok') {
        return { ok: false, code: 'BAD_OUTCOME_FOR_ERROR', httpStatus: 400,
            message: 'kind=error 时 outcome 不能是 ok' };
    }

    switch (kind) {
        case 'issue': {
            if (outcome === 'error') break;
            const title = payload.title;
            const body = payload.body_md;
            if (!title || !body) {
                return { ok: false, code: 'ISSUE_MISSING_FIELDS', httpStatus: 400,
                    message: 'issue 必须带 payload.title 和 payload.body_md，否则无法提交' };
            }
            break;
        }
        case 'experience_draft': {
            if (outcome === 'error') break;
            if (!payload.title || !payload.body_md) {
                return { ok: false, code: 'EXPERIENCE_MISSING_FIELDS', httpStatus: 400,
                    message: 'experience_draft 必须带 payload.title 和 payload.body_md' };
            }
            break;
        }
        case 'diagnosis': {
            if (outcome === 'error') break;
            if (!DISPOSITIONS.includes(payload.disposition)) {
                return { ok: false, code: 'BAD_DISPOSITION', httpStatus: 400,
                    message: `diagnosis.disposition 只能是 ${DISPOSITIONS.join('/')}` };
            }
            if (payload.verdict != null && !VERDICTS.includes(payload.verdict)) {
                return { ok: false, code: 'BAD_VERDICT', httpStatus: 400,
                    message: `diagnosis.verdict 只能是 ${VERDICTS.join('/')}（不是 bug/not_bug）` };
            }
            break;
        }
        case 'no_output': {
            if (!payload.summary) {
                return { ok: false, code: 'NO_OUTPUT_MISSING_SUMMARY', httpStatus: 400,
                    message: 'no_output 必须带 payload.summary 说明查到了什么' };
            }
            break;
        }
        case 'error':
            if (!payload.error) {
                return { ok: false, code: 'ERROR_MISSING_REASON', httpStatus: 400,
                    message: 'kind=error 必须带 payload.error' };
            }
            break;
        default:
            break;
    }
    if (outcome === 'error' && !payload.error && kind !== 'error') {
        return { ok: false, code: 'ERROR_MISSING_REASON', httpStatus: 400,
            message: 'outcome=error 必须带 payload.error' };
    }

    return { ok: true, payload: trimPayload(kind, payload) };
}

function trimPayload(kind, payload) {
    const out = Object.assign({}, payload);
    if (out.title != null) out.title = clip(out.title, LIMITS.title);
    if (out.body_md != null) out.body_md = clip(out.body_md, LIMITS.body);
    if (out.summary != null) out.summary = clip(out.summary, LIMITS.summary);
    if (out.error != null) out.error = clip(out.error, LIMITS.error);

    if (kind === 'error') {
        out.stage = ERROR_STAGES.includes(out.stage) ? out.stage : 'unknown';
    }
    if (kind === 'diagnosis') {
        out.evidence = Array.isArray(out.evidence)
            ? out.evidence.slice(0, 50).map(x => clip(x, 500)) : [];
    }
    if (kind === 'issue') {
        out.labels = Array.isArray(out.labels)
            ? out.labels.slice(0, 20).map(x => clip(x, 64)) : [];
        // repo 只保留 baseUrl/project 两个字符串：不接受任意 token/凭据，
        // 提交时一律走服务端 credential_store 取，回执里带什么都不能用它。
        if (isPlainObject(out.repo)) {
            out.repo = { baseUrl: clip(out.repo.baseUrl, 256), project: clip(out.repo.project, 256) };
        }
    }
    return out;
}

/**
 * 老格式映射（过渡期）。
 *
 *   老 kind=issue              → {kind:'issue', outcome:'ok', payload:{body_md:summary}}
 *   老 kind=experience_draft   → {kind:'experience_draft', outcome:'ok', payload:{body_md:summary}}
 *   老 kind=rediagnosed        → {kind:'diagnosis', outcome:'ok', payload:{disposition, verdict?, evidence}}
 *   老 kind=failed             → {kind:'error', outcome:'error', payload:{error}}
 *
 * 老回执没有 title/repo，所以 `legacy:true`：页面给「手动整理」入口，
 * **不建可提交的 artifact**（建了也提交不了，只会让人点空按钮）。
 *
 * 老路径也**不做严格校验**：老技能还在跑，硬拒会丢掉真实结论。
 * 但 `rediagnosed` 缺 disposition 是硬伤（写回会清掉已有趋向），仍报错。
 */
function fromLegacy(p) {
    const key = p.source_item_key || null;
    const uuid = p.source_uuid || null;
    const anomalyId = p.anomaly_id || null;
    // 老格式也认 action_id：过渡期执行机可能已经能解析提示词里那一行，
    // 但还没升级成信封格式。认它能让这类回执落到对的动作行上，
    // 而不是退化成"按 anomaly 找一条审核行"。
    const legacyActionId = p.action_id != null ? Number(p.action_id) : null;
    const actionId = Number.isFinite(legacyActionId) && legacyActionId > 0 ? legacyActionId : null;
    if (!key && !uuid && !anomalyId && !actionId) {
        return { ok: false, code: 'MISSING_KEY', httpStatus: 400,
            message: '回执必须带 source_item_key / source_uuid / anomaly_id / action_id 之一' };
    }

    const legacyKind = p.kind;
    let kind;
    let outcome = 'ok';
    let payload = {};

    switch (legacyKind) {
        case 'issue':
            kind = 'issue';
            payload = { body_md: clip(p.summary, LIMITS.body), summary: clip(p.summary, LIMITS.summary) };
            break;
        case 'experience_draft':
            kind = 'experience_draft';
            payload = { body_md: clip(p.summary, LIMITS.body), summary: clip(p.summary, LIMITS.summary) };
            break;
        case 'rediagnosed': {
            kind = 'diagnosis';
            const disp = p.new_disposition;
            if (!DISPOSITIONS.includes(disp)) {
                return { ok: false, code: 'BAD_DISPOSITION', httpStatus: 400,
                    message: `rediagnosed 必须带合法 new_disposition（${DISPOSITIONS.join('/')}）` };
            }
            payload = {
                disposition: disp,
                verdict: VERDICTS.includes(p.new_verdict) ? p.new_verdict : undefined,
                evidence: Array.isArray(p.evidence) ? p.evidence.slice(0, 50).map(x => clip(x, 500)) : [],
                summary: clip(p.summary, LIMITS.summary),
            };
            break;
        }
        case 'failed':
            kind = 'error';
            outcome = 'error';
            payload = { error: clip(p.error || p.summary || '处理失败', LIMITS.error), stage: 'unknown' };
            break;
        default:
            return { ok: false, code: 'BAD_KIND', httpStatus: 400,
                message: `未知回执类型 ${legacyKind}` };
    }

    return {
        ok: true,
        legacy: true,
        receipt: {
            version: 1,
            legacy: true,
            receiptId: p.receipt_id ? clip(p.receipt_id, 64) : null,
            kind,
            outcome,
            diverged: false,
            divergedReason: null,
            acted: [],
            executor: null,
            startedAt: null,
            finishedAt: null,
            key,
            uuid,
            anomalyId,
            actionId,
            legacyKind,
            payload,
            raw: p,
        },
    };
}

/** 起草类动作：产物是"还没交出去"的草稿。 */
const DRAFT_ACTIONS = ['gen_issue_draft', 'gen_exp_draft'];
/** 提交类动作：回执即"已经交出去了"，不该再产草稿。 */
const COMMIT_ACTIONS = ['submit_issue', 'submit_exp',
                        'revise_then_submit_issue', 'revise_then_submit_exp',
                        'submit_user_issue', 'submit_user_exp'];

/**
 * 这个动作这次的产物是"草稿"还是"已提交"？
 *
 * 提交类动作的回执如果带出 `issue_url` / `experience_id`，说明东西已经进
 * GitLab / 经验库了。此时再建一份 `proposed` 草稿，页面会出现"已提交却还有
 * 提交按钮"，`lifecycle.derive` 也会因为存在待提交产物把整条异常卡在
 * needs_decision——真实踩过（anomaly 271）。
 *
 * 情况不明时按"草稿"处理：宁可多个人工确认的按钮，也不能把没提交的东西
 * 当成已提交。
 *
 * @param {string} action 动作名（可能为空——老路径回执不带 action_id）
 * @param {object} payload 回执 payload
 */
function outcomeIsCommitted(action, payload) {
    if (!COMMIT_ACTIONS.includes(action)) return false;
    const p = payload || {};
    if (action === 'submit_exp' || action === 'revise_then_submit_exp'
        || action === 'submit_user_exp') {
        return p.experience_id != null && p.experience_id !== '';
    }
    return p.issue_url != null && p.issue_url !== '';
}

/**
 * 起草类动作却带了提交凭据——执行机把活干串了。
 *
 * 只查起草类：`submit_*` 多带一份草稿正文是白给的，忽略即可，不算冲突。
 * 诊断类不在此列：诊断回执里带 `issue_draft` 是契约要求，与"提交凭据"
 * 不是一回事。
 */
function commitDraftConflict(action, payload) {
    if (!DRAFT_ACTIONS.includes(action)) return null;
    const p = payload || {};
    const proof = [];
    if (p.issue_url != null && p.issue_url !== '') proof.push('issue_url');
    if (p.experience_id != null && p.experience_id !== '') proof.push('experience_id');
    if (!proof.length) return null;
    return `动作 ${action} 不提交，回执里却带了提交凭据（${proof.join(' / ')}）`;
}

/** 每个动作建几个 kind 的产物。 */
function kindsForAction(action, payload) {
    const p = payload || {};
    switch (action) {
        case 'gen_issue_draft': return ['issue'];
        case 'gen_exp_draft': return ['experience'];
        case 'submit_issue':
        case 'revise_then_submit_issue':
            return outcomeIsCommitted(action, p) ? [] : ['issue'];
        case 'submit_exp':
        case 'revise_then_submit_exp':
            return outcomeIsCommitted(action, p) ? [] : ['experience'];
        // 人工直接提交不需要平台再补草稿：正文本来就不在平台里，
        // 回执失败也不能凭空造一份出来。
        case 'submit_user_issue':
        case 'submit_user_exp':
            return [];
        default: return null;   // 由调用方按 kind 决定
    }
}

/**
 * 一个回执要不要建 artifact。
 *
 * 只有"有结构化内容、能真的提交出去"的才建：`issue` / `experience_draft`
 * 且 outcome 是 ok/partial，且不是老格式（老格式没有 title/repo）。
 */
function artifactKindOf(receipt) {
    if (!receipt) return null;
    // 老格式正文只有 body_md，没有 title / repo —— 建出 artifact 也提交不了，
    // 页面上就是个点了会报错的按钮。这类回执走「手动整理成 issue」兜底入口。
    // `legacy` 在 receipt 上（不是包在外面的结果对象上），调用方常只拿到 receipt。
    if (receipt.legacy) return null;
    if (!['ok', 'partial'].includes(receipt.outcome)) {
        // 失败也可能带半个草稿，但不建：交给人看 summary / error，
        // 让执行机重跑比让人去修一份残缺草稿划算。
        return null;
    }
    if (receipt.kind === 'issue') return 'issue';
    if (receipt.kind === 'experience_draft') return 'experience';
    return null;
}

/**
 * 一个回执要不要建 artifact —— **可能不止一个**。
 *
 * 诊断回执可以同时带 issue 草稿和经验草稿（product_issue 下经验可选），
 * 所以这里的返回值是数组而不是单个 kind。
 *
 * 判定内容：
 *   - `issue` / `experience_draft` 回执：各自一个
 *   - `diagnosis` 回执：看 payload 里带了哪几份草稿，可能有 0~2 个
 *   - 其它 / 失败 / 老格式：空数组
 *
 * 传了 `action` 时按动作再拦一道：提交类动作已经交出去了，不再产草稿；
 * 这种情况下 `kind=issue` 回执里的 `issue_draft` 字段也一并忽略（那是执行机
 * 多塞的），免得页面上"已提交 + 待提交"同屏。
 */
function artifactKindsOf(receipt, action) {
    if (!receipt) return [];
    if (receipt.legacy) return [];
    if (!['ok', 'partial'].includes(receipt.outcome)) return [];

    const p = receipt.payload || {};
    // 提交类动作已经交出去了：别再建「待提交」产物。这条要先于 kind 判断，
    // 因为执行机可能在提交回执里又塞了一份草稿字段。
    if (action && COMMIT_ACTIONS.includes(action) && outcomeIsCommitted(action, p)) return [];
    if (action) {
        const fixed = kindsForAction(action, p);
        if (fixed) return fixed;
    }

    if (receipt.kind === 'issue') return ['issue'];
    if (receipt.kind === 'experience_draft') return ['experience'];
    if (receipt.kind === 'diagnosis') {
        // 带着提交凭据的诊断是自相矛盾的：诊断只下结论，不下手提交。
        // 这种回执按"结论有效、凭据作废"处理——草稿照建，凭据后面
        // `commitDraftConflict` 会记一条警告。
        const kinds = [];
        if (p.issue_draft && typeof p.issue_draft === 'object') kinds.push('issue');
        if (p.experience_draft && typeof p.experience_draft === 'object') {
            kinds.push('experience');
        }
        return kinds;
    }
    return [];
}

/** artifact 的初始状态：等人提交。 */
function artifactStatusOf() {
    return 'proposed';
}

module.exports = {
    KINDS, OUTCOMES, ERROR_STAGES, DISPOSITIONS, VERDICTS, LIMITS,
    DRAFT_ACTIONS, COMMIT_ACTIONS,
    normalize, artifactKindOf, artifactKindsOf, artifactStatusOf,
    outcomeIsCommitted, commitDraftConflict, kindsForAction,
};
