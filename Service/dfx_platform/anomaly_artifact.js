'use strict';

/**
 * 异常产物：执行机交回的 issue / 经验草稿，等人决定提交还是丢弃。
 *
 * 为什么要有这一层：回执原先只把 markdown 塞进 `result_summary`，页面当纯文本
 * 渲染，没有任何按钮——草稿停在那里就结束了。这里把产物当一等对象，
 * 每个产物有确定的状态和下一步。
 *
 * 状态机（只有人能动 proposed）：
 *
 *   proposed ──submit──► submitted   （issue，写回 issue_url → done）
 *   proposed ──adopt───► submitted   （经验，进草稿流水线，发布后写 experience_id）
 *   proposed ──discard─► discarded
 *   proposed ──submit失败──► failed（可重试，保留 payload）
 *
 * 设计约束：
 *   - **提交必须是显式的人工动作**。issue 进 GitLab、经验进仓库都不可逆，
 *     所以这里没有任何"自动提交"的代码路径。
 *   - 仓库必须在服务端白名单里。回执里带的 `repo.project` 只是"想要哪个"，
 *     真正的 baseUrl/token 由服务端按白名单解析 + `credential_store` 取用，
 *     绝不接受回执带来的任意地址或凭据。
 *   - 提交成功后**必须**走 `lifecycle.close()` 闭环——否则产物提交了、
 *     异常还挂在 needs_decision，"做完了"和"状态"又对不上。
 */

const log = require('../utils/logger').createLogger('anomaly_artifact');
const lifecycle = require('./lifecycle');
const {
    validateExperienceDraftPayload, normalizeExperienceDraftPayload,
} = require('./item_action');

const STATUS = ['proposed', 'submitted', 'published', 'discarded', 'failed'];
const KIND = ['issue', 'experience'];

function parseJson(v) {
    if (v == null) return null;
    if (typeof v === 'object') return v;
    try { return JSON.parse(v); } catch (e) { return null; }
}

/**
 * 由一条归一化回执建产物（幂等）。
 *
 * 幂等靠 `receipt_id` 的唯一键，不靠先查再插：两次并发回执同时"查到没有"
 * 会插两条。这里直接 INSERT，撞唯一键就当已存在返回（`deduped:true`）。
 *
 * @returns {{ok:boolean, id?:number, deduped?:boolean, code?:string, message?:string}}
 */
async function createFromReceipt(pool, ctx) {
    const c = ctx || {};
    if (!c.anomalyId || !c.kind) {
        return { ok: false, code: 'BAD_ARGS', message: '缺少 anomalyId / kind' };
    }
    if (!KIND.includes(c.kind)) {
        return { ok: false, code: 'BAD_KIND', message: `产物类型只能是 ${KIND.join('/')}` };
    }
    // 回执里的指派人一律不采信：AI 不决定派给谁。人工手改的值由 updateDraft
    // 写到 assignee_override，提交时再按「人工覆盖 / 仓库默认」取。
    const payload = Object.assign({}, c.payload || {});
    delete payload.assignee;
    delete payload.assignee_override;
    try {
        // 注意：作废旧草稿放在插入成功之后（见下方 retireOlderDrafts）。
        // 若先作废再插入，而插入因重推撞唯一键返回 deduped，
        // 就会把仍在用的旧草稿误作废。
        const [r] = await pool.query(
            `INSERT INTO ops_anomaly_artifact
                (anomaly_id, result_id, batch_id, review_id, correction_id, action_id,
                 receipt_id, kind, status, payload_json, envelope_json)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?, ?)`,
            [c.anomalyId, c.resultId || null, c.batchId || null, c.reviewId || null,
                c.correctionId || null, c.actionId || null,
                c.receiptId || null, c.kind,
                JSON.stringify(payload), c.envelope ? JSON.stringify(c.envelope) : null]);

        // 同一异常、同一 kind 只留最新一份 proposed：重新诊断会带出新草稿，
        // 旧的如果还挂着 proposed，页面上会出现两张 issue 卡，人不知道提哪个。
        await retireOlderDrafts(pool, c.anomalyId, c.kind, r.insertId);

        return { ok: true, artifact: { id: r.insertId }, id: r.insertId, deduped: false };
    } catch (e) {
        // 同一条回执重发（执行机重试是常态）不该报错，也不该多出一份草稿。
        if (e && (e.code === 'ER_DUP_ENTRY' || /Duplicate entry/.test(e.message || ''))) {
            const [rows] = await pool.query(
                'SELECT id FROM ops_anomaly_artifact WHERE receipt_id = ?', [c.receiptId]);
            const id = rows.length ? rows[0].id : null;
            return { ok: true, artifact: { id }, id, deduped: true };
        }
        log.error(`[Artifact] 建产物失败 anomaly=${c.anomalyId}: ${e && e.message}`);
        return { ok: false, code: 'INSERT_FAILED', message: e && e.message };
    }
}

/**
 * 把同一异常、同一 kind 下除 `keepId` 之外的 proposed 草稿作废。
 *
 * 只动 proposed：已提交/已发布的是历史，不能抹；failed 的留着重试。
 */
async function retireOlderDrafts(pool, anomalyId, kind, keepId) {
    try {
        await pool.query(
            `UPDATE ops_anomaly_artifact SET status = 'discarded'
              WHERE anomaly_id = ? AND kind = ? AND status = 'proposed' AND id <> ?`,
            [anomalyId, kind, keepId]);
    } catch (e) {
        // 作废旧草稿失败不该影响新草稿入库——新草稿已经在了，这是清理动作。
        log.warn(`[Artifact] 作废旧草稿失败 anomaly=${anomalyId} kind=${kind}: ${e && e.message}`);
    }
}

/**
 * 人直接改草稿正文。
 *
 * 只能改 `proposed`：已提交的产物改了也不会同步到 GitLab/经验库，
 * 改了只会让页面和远端不一致。只允许动 title / body_md，issue 还能改
 * labels / repo（提交前定标签和目标仓库是人工整理的一部分）；
 * kind / status / external_url 一律不接受——否则人能把产物改成任意状态。
 *
 * `repo` 传空字符串表示"用默认仓库"，此时删掉 payload.repo 让提交时走
 * `resolveRepo` 的默认分支；非空则存成 `{project}`，与回执 payload 同形。
 * 仓库白名单在 `submitIssue` 里校验，这里只保证形状。
 *
 * @returns {{ok:boolean, code?:string, message?:string}}
 */
async function updateDraft(pool, artifactId, patch) {
    const p = patch || {};
    const title = typeof p.title === 'string' ? p.title.trim() : null;
    const bodyMd = typeof p.body_md === 'string' ? p.body_md : null;
    const labels = Array.isArray(p.labels) ? p.labels : null;
    const repo = typeof p.repo === 'string' ? p.repo.trim() : null;
    // 人工指定的指派人：空串表示恢复仓库默认
    const assignee = typeof p.assignee_override === 'string'
        ? p.assignee_override.trim() : null;
    if (!title && bodyMd === null && labels === null && repo === null && assignee === null) {
        return { ok: false, code: 'NOTHING_TO_UPDATE', message: '没有可更新的字段' };
    }

    const [rows] = await pool.query(
        'SELECT id, anomaly_id, kind, status, payload_json FROM ops_anomaly_artifact WHERE id = ?',
        [artifactId]);
    if (!rows.length) return { ok: false, code: 'NOT_FOUND', message: '草稿不存在' };
    // failed 是「提交失败、payload 已保留、可重试」的中间态，允许继续编辑
    if (rows[0].status !== 'proposed' && rows[0].status !== 'failed') {
        return {
            ok: false, code: 'NOT_PROPOSED',
            message: `只有待提交或提交失败的草稿能改，当前状态 ${rows[0].status}`,
        };
    }
    // 标签和仓库只属于 issue；经验草稿带着这两个字段说明调用方传错了
    if ((labels !== null || repo !== null || assignee !== null) && rows[0].kind !== 'issue') {
        return { ok: false, code: 'WRONG_KIND', message: '只有 issue 草稿有标签、仓库和指派人' };
    }

    const payload = parseJson(rows[0].payload_json) || {};
    if (title) payload.title = title;
    if (bodyMd !== null) payload.body_md = bodyMd;
    if (labels !== null) {
        const clean = [...new Set(labels.map(x => String(x == null ? '' : x).trim()).filter(Boolean))];
        if (clean.length) payload.labels = clean;
        else delete payload.labels;
    }
    if (repo !== null) {
        if (repo) payload.repo = { project: repo };
        else delete payload.repo;
    }
    if (assignee !== null) {
        if (assignee) payload.assignee_override = assignee;
        else delete payload.assignee_override;
    }

    await pool.query(
        'UPDATE ops_anomaly_artifact SET payload_json = ? WHERE id = ?',
        [JSON.stringify(payload), artifactId]);
    return { ok: true, id: artifactId, anomalyId: rows[0].anomaly_id, payload };
}

/** 一条异常的全部产物（详情页用）。 */
async function listForAnomaly(pool, anomalyId) {
    // 不在 SQL 里 ORDER BY：payload_json 单条可达数百 KB，带进 filesort 会超过
    // sort_buffer_size 报 1038「Out of sort memory」，改为应用层按 id 倒序。
    const [rows] = await pool.query(
        `SELECT id, anomaly_id, kind, status, payload_json, external_url,
                submitted_by, submitted_at, error_text, batch_id, create_time
           FROM ops_anomaly_artifact
          WHERE anomaly_id = ?`, [anomalyId]);
    rows.sort((a, b) => Number(b.id) - Number(a.id));
    return rows.map(r => {
        const payload = parseJson(r.payload_json) || {};
        return {
            id: r.id,
            anomalyId: r.anomaly_id,
            kind: r.kind,
            status: r.status,
            payload,
            // 最终指派人（人工覆盖或仓库默认），前端直接展示
            assignee: assigneeForArtifact(r.kind, payload),
            // 「问题-设置」里配置的仓库名称，前端直接展示，不再显示整条地址
            repoName: repoNameForArtifact(r.kind, payload),
            externalUrl: r.external_url || null,
            submittedBy: r.submitted_by || null,
            submittedAt: r.submitted_at || null,
            errorText: r.error_text || null,
            batchId: r.batch_id || null,
            createTime: r.create_time || null,
        };
    });
}

/** 一批异常的全部产物，按 anomaly_id 分组（列表/详情批量用）。 */
async function listForAnomalies(pool, anomalyIds) {
    const ids = (anomalyIds || []).filter(Boolean);
    if (!ids.length) return new Map();
    // 同上：payload_json 很大，排序放应用层，避免 filesort 撑爆 sort buffer。
    const [rows] = await pool.query(
        `SELECT id, anomaly_id, kind, status, payload_json, external_url, error_text,
                action_id, batch_id
           FROM ops_anomaly_artifact
          WHERE anomaly_id IN (?)`, [ids]);
    rows.sort((a, b) => Number(b.id) - Number(a.id));
    const map = new Map();
    for (const r of rows) {
        if (!map.has(r.anomaly_id)) map.set(r.anomaly_id, []);
        const payload = parseJson(r.payload_json) || {};
        map.get(r.anomaly_id).push({
            id: r.id, anomalyId: r.anomaly_id, kind: r.kind, status: r.status,
            payload,
            // 最终指派人（人工覆盖或仓库默认），前端直接展示
            assignee: assigneeForArtifact(r.kind, payload),
            // 「问题-设置」里配置的仓库名称，前端直接展示，不再显示整条地址
            repoName: repoNameForArtifact(r.kind, payload),
            externalUrl: r.external_url || null, errorText: r.error_text || null,
            // 前端据此区分"诊断直接产出"和"执行机回执产出"
            actionId: r.action_id || null, batchId: r.batch_id || null,
        });
    }
    return map;
}

/**
 * 解析目标仓库，并且**只认白名单**。
 *
 * 回执里给的 `repo.project` 是一个 URL 或 `group/name`。这里拿它去
 * `gitlab.yaml` 的 `issue_repos` 里比对，命中才用；没命中就回退到默认仓库
 * （`getDefaultIssueRepo`），绝不直接信任回执里的地址。
 *
 * 返回 `{baseUrl, project, assignee}`，或 `{error}`。assignee 是该仓库配的
 * `default_assignee`（没有则为空串），由调用方决定是否真的指派。
 */
function resolveRepo(config, wanted) {
    const cfg = config.loadGitlabConfig() || {};
    const repos = cfg.issue_repos || [];
    const def = cfg.gitlab || {};

    const norm = s => String(s || '').trim().replace(/\/+$/, '').toLowerCase();
    // 回执/草稿里的 repo 常写成 `group/name`（如 52253/dfx-issues），
    // 配置里是完整 URL；按尾部 group/name 比一次，避免短名被误判成白名单外。
    const shortOf = s => {
        const t = norm(s);
        const parts = t.split('/').filter(Boolean);
        return parts.length >= 2 ? parts.slice(-2).join('/') : t;
    };
    const sameRepo = (repoLike, target) => norm(repoLike) === norm(target)
        || shortOf(repoLike) === shortOf(target);
    const assigneeOf = (repoLike) => {
        const hit = repos.find(r => sameRepo(r.project, repoLike) || norm(r.name) === norm(repoLike));
        return (hit && hit.default_assignee) || '';
    };
    const want = norm(wanted);
    if (want) {
        const hit = repos.find(r => sameRepo(r.project, want) || norm(r.name) === want);
        if (!hit) {
            return { error: `仓库 ${wanted} 不在服务端白名单（gitlab.yaml issue_repos）里，拒绝提交` };
        }
        const baseUrl = (() => {
            try { return new URL(hit.project).origin; } catch (e) { return def.base_url; }
        })();
        const project = (() => {
            try { return new URL(hit.project).pathname.replace(/^\/+|\/+$/g, ''); } catch (e) { return hit.project; }
        })();
        return { baseUrl, project, assignee: hit.default_assignee || '' };
    }
    if (def.base_url && def.project) {
        return { baseUrl: def.base_url, project: def.project, assignee: assigneeOf(def.project) };
    }
    return { error: '没有可用仓库：gitlab.yaml 未配置默认仓库，产物也没指定' };
}

/**
 * 草稿最终指派人：人工在草稿里改过的 `assignee_override` 优先，否则取目标
 * 仓库的 `default_assignee`。回执自带的值已在建草稿时剥掉，不作为来源。
 */
function effectiveAssignee(config, payload) {
    const p = payload || {};
    const explicit = typeof p.assignee_override === 'string'
        ? p.assignee_override.trim() : '';
    if (explicit) return explicit;
    let wanted = '';
    if (p.repo && typeof p.repo === 'object') wanted = p.repo.project || '';
    else if (typeof p.repo === 'string') wanted = p.repo;
    const repo = resolveRepo(config, wanted);
    return repo.error ? '' : (repo.assignee || '');
}

/**
 * 平台公网地址：issue 正文里的巡检链接要用。取配置，没配就省略链接。
 */
function platformPublicBase() {
    try {
        const c = require('../../config').loadShenmaConfig() || {};
        return String(c.ops_platform_base_url || '').trim();
    } catch (e) {
        return '';
    }
}

/**
 * issue 正文末尾的「来源」块：巡检链接 + 问题序号 + 检查项摘要。
 *
 * 问题在 GitLab 里定位完后，要能一键回到原巡检去更新经验，所以把
 * 巡检数字 ID（详情页 ?id=<result_no>）、异常 ID 和专项检查序号写进正文。
 * 数据全部取自异常行，不依赖 AI；缺哪项就省略哪项。
 *
 * @param {object} anomaly 异常行，可带 raw_check / raw_data / result_no
 * @param {object} [opts] { resultNumericId, baseUrl, anomalyId }
 * @returns {string} Markdown，无可用信息时返回空串
 */
function draftSourceText(anomaly, opts = {}) {
    const a = anomaly || {};
    const ck = parseJson(a.raw_check)
        || (parseJson(a.raw_data) || {}).raw_check || {};
    const seq = ck['序号'] !== undefined && ck['序号'] !== null
        ? ck['序号'] : (a.anomaly_seq != null ? a.anomaly_seq : null);
    const name = ck['名称'] || ck.name || a.anomaly_type || a.type || '';
    const nodes = Array.isArray(ck.nodes) ? ck.nodes : [];
    const failed = nodes.filter(n => n && n.passed === false).length;
    const brief = [name, nodes.length ? `${failed}/${nodes.length} 节点未通过` : '']
        .filter(Boolean).join(' · ');

    const anomalyId = a.anomaly_id || a.id || opts.anomalyId || null;
    const resultNo = opts.resultNumericId || a.result_no || null;
    const base = String(opts.baseUrl !== undefined ? opts.baseUrl : platformPublicBase())
        .replace(/\/+$/, '');
    const url = base && resultNo ? `${base}/#testclaw-detail?id=${resultNo}` : '';

    const head = [];
    if (resultNo) head.push(`巡检 #${resultNo}`);
    if (seq !== null) head.push(`问题 #${seq}`);
    if (anomalyId) head.push(`异常 #${anomalyId}`);
    const lines = [];
    if (head.length) lines.push(`**来源**：${head.join(' · ')}`);
    if (url) lines.push(`**巡检链接**：${url}`);
    if (brief) lines.push(`**检查项**：${brief}`);
    if (!lines.length) return '';
    return ['---', ...lines].join('\n');
}

/**
 * 列表/详情 DTO 里的指派人：只有 issue 有，取人工覆盖或仓库默认。
 * 配置读取失败也不影响草稿展示，返回 null。
 */
function assigneeForArtifact(kind, payload) {
    if (kind !== 'issue') return null;
    try {
        return effectiveAssignee(require('../../config'), payload) || null;
    } catch (e) {
        return null;
    }
}

/**
 * 列表/详情 DTO 里的仓库显示名：优先用「问题-设置」里配置的仓库名称，
 * 匹配不到时退回 group/name，避免把整条仓库地址直接展示给人。
 */
function repoNameForArtifact(kind, payload) {
    if (kind !== 'issue') return null;
    const repo = payload && payload.repo;
    const raw = repo && typeof repo === 'object'
        ? (repo.project || repo.name || '')
        : (repo || '');
    if (!raw) return null;
    const norm = s => String(s || '').trim().replace(/\/+$/, '').toLowerCase();
    const splitOf = s => String(s || '').split('/').filter(Boolean);
    const shortOf = s => {
        const parts = splitOf(s);
        return parts.length >= 2 ? parts.slice(-2).join('/').toLowerCase() : '';
    };
    const displayShort = s => {
        const parts = splitOf(s);
        return parts.length >= 2 ? parts.slice(-2).join('/') : String(s || '');
    };
    try {
        const cfg = require('../../config').loadGitlabConfig() || {};
        const repos = cfg.issue_repos || [];
        const target = norm(raw);
        const targetShort = shortOf(raw);
        const targetName = norm(repo && repo.name);
        // 只给单个仓库名（如 dfx-issues）时按 URL 最后一段匹配
        const targetLeaf = splitOf(raw).length === 1 ? target : '';
        const hit = repos.find(r => {
            const name = norm(r.name);
            const project = norm(r.project);
            const projectLeaf = targetLeaf ? (splitOf(project).pop() || '') : '';
            return (name && (name === target || name === targetName))
                || (project && project === target)
                || (project && targetShort && shortOf(project) === targetShort)
                || (project && targetLeaf && projectLeaf === targetLeaf);
        });
        if (hit) return hit.name || displayShort(hit.project) || raw;
    } catch (e) { /* 配置读不到就退回短名 */ }
    return displayShort(raw);
}

/**
 * 提交 issue 到 GitLab。人工触发、不可逆。
 *
 * @param {object} deps  {pool, config, credentialStore, createIssue}
 *        createIssue 注入是为了测试能换掉网络调用，形状与 env.createGitLabIssue 一致。
 */
async function submitIssue(pool, artifactId, opts, deps) {
    const d = deps || {};
    const who = (opts && opts.by) || null;

    const [rows] = await pool.query(
        `SELECT id, anomaly_id, kind, status, payload_json FROM ops_anomaly_artifact WHERE id = ?`,
        [artifactId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '产物不存在' };
    }
    const a = rows[0];
    if (a.kind !== 'issue') {
        return { ok: false, code: 'WRONG_KIND', httpStatus: 409,
            message: '这条产物不是 issue，不能提交到 GitLab' };
    }
    if (a.status === 'submitted') {
        return { ok: false, code: 'ALREADY_SUBMITTED', httpStatus: 409, message: '这条产物已经提交过了' };
    }
    if (a.status === 'discarded') {
        return { ok: false, code: 'DISCARDED', httpStatus: 409, message: '这条产物已被丢弃' };
    }

    const payload = parseJson(a.payload_json) || {};
    if (!payload.title || !payload.body_md) {
        return { ok: false, code: 'INCOMPLETE_PAYLOAD', httpStatus: 409,
            message: '产物缺 title / body_md，无法提交；请让执行机重发或手工整理' };
    }

    const repo = resolveRepo(d.config, payload.repo && payload.repo.project);
    if (repo.error) {
        return { ok: false, code: 'REPO_NOT_ALLOWED', httpStatus: 400, message: repo.error };
    }

    // 凭据一律由服务端按仓库地址取，不读回执里的任何 token 字段。
    const auth = await d.credentialStore.withAuth(repo.baseUrl, { ownerId: who });
    if (auth.error) {
        return { ok: false, code: 'NO_CREDENTIAL', httpStatus: 400, message: auth.error };
    }
    const token = (() => {
        try { return new URL(auth.url).password; } catch (e) { return null; }
    })();
    if (!token) {
        return { ok: false, code: 'NO_CREDENTIAL', httpStatus: 400, message: '取到的凭据里没有 token' };
    }

    // 正文末尾补「来源」：巡检链接 + 问题序号，方便从 issue 回到巡检更新经验
    let sourceText = '';
    try {
        const [anRows] = await pool.query(
            `SELECT a.id, a.type, a.raw_data,
                    (SELECT r.id FROM testclaw_results_new r
                      WHERE r.result_id = a.result_id LIMIT 1) AS result_no
               FROM testclaw_anomalies a WHERE a.id = ?`, [a.anomaly_id]);
        if (anRows.length) {
            sourceText = draftSourceText(anRows[0], {
                resultNumericId: anRows[0].result_no,
            });
        }
    } catch (e) {
        log.warn(`[Artifact] 取巡检来源失败 anomaly=${a.anomaly_id}: ${e.message}`);
    }

    let result;
    try {
        result = await d.createIssue({
            title: payload.title,
            description: payload.body_md + (sourceText ? `\n\n${sourceText}\n` : ''),
            baseUrl: repo.baseUrl,
            project: repo.project,
            token,
            labels: Array.isArray(payload.labels) ? payload.labels : undefined,
            // 人工在草稿里改过就用改后的值，否则用仓库的 default_assignee。
            // 回执里的 assignee 在建草稿时已经剥掉，不会影响这里。
            assignee: effectiveAssignee(d.config, payload) || undefined,
        });
    } catch (e) {
        const msg = (e && e.message) || '提交失败';
        await pool.query(
            `UPDATE ops_anomaly_artifact
                SET status = 'failed', error_text = ?, submitted_by = ?
              WHERE id = ?`, [String(msg).slice(0, 2000), who, artifactId]);
        log.error(`[Artifact] 提交 issue 失败 #${artifactId}: ${msg}`);
        return { ok: false, code: 'SUBMIT_FAILED', httpStatus: 502, message: msg };
    }
    if (!result || !result.issue_url) {
        const msg = 'GitLab 未返回 issue 地址';
        await pool.query(
            `UPDATE ops_anomaly_artifact
                SET status = 'failed', error_text = ?, submitted_by = ? WHERE id = ?`,
            [msg, who, artifactId]);
        return { ok: false, code: 'SUBMIT_FAILED', httpStatus: 502, message: msg };
    }

    await pool.query(
        `UPDATE ops_anomaly_artifact
            SET status = 'submitted', external_url = ?, submitted_by = ?,
                submitted_at = NOW(), error_text = NULL
          WHERE id = ?`, [result.issue_url, who, artifactId]);

    // 闭环：产物提交了但异常还挂在 needs_decision 就是假完成（或者说明明做完了）
    const closed = await lifecycle.close(pool, a.anomaly_id, {
        reason: 'issue_filed', issueUrl: result.issue_url,
    });
    if (!closed.ok) {
        // 产物已提交是事实，不回滚；把状态刷一遍让页面把它抬进 needs_decision 并说明
        log.error(`[Artifact] issue 已提交但闭环失败 anomaly=${a.anomaly_id}: ${closed.message}`);
    }
    return { ok: true, artifactId, issueUrl: result.issue_url, closed: closed.ok };
}

/**
 * 采纳经验草稿：把 artifact 的内容填进 `anomaly_experience_draft`，等后续
 * render → review → publish 流水线处理。人工触发。
 *
 * 这里**只建草稿**，不发布——发布是不可逆的，走 `experience_draft.js` 已有的
 * 那条流水线（它有自己的审核闸门）。artifact 停在 `submitted` 而不是
 * `published`：真正发布完成时由 publish 的结果回报把它推到 `published` 并闭环。
 *
 * 复用 `anomaly_experience_draft` 的既有形状（`draft_content_json` +
 * `canonical_content` + `content_hash`），因为下游 render/review/publish
 * 全都按这三列工作，另起一套等于把那半条流水线重写一遍。
 */
async function adoptExperience(pool, artifactId, opts, deps) {
    const d = deps || {};
    const who = (opts && opts.by) || null;

    const [rows] = await pool.query(
        'SELECT id, anomaly_id, kind, status, payload_json FROM ops_anomaly_artifact WHERE id = ?',
        [artifactId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '产物不存在' };
    }
    const a = rows[0];
    if (a.kind !== 'experience') {
        return { ok: false, code: 'WRONG_KIND', httpStatus: 409,
            message: '这条产物不是经验草稿，不能采纳为经验' };
    }
    if (a.status !== 'proposed' && a.status !== 'failed') {
        return { ok: false, code: 'NOT_ADOPTABLE', httpStatus: 409,
            message: `产物当前状态是 ${a.status}，不能采纳` };
    }

    const payload = parseJson(a.payload_json) || {};
    if (!payload.title || !payload.body_md) {
        return { ok: false, code: 'INCOMPLETE_PAYLOAD', httpStatus: 409,
            message: '产物缺 title / body_md，无法采纳；请让执行机重发或手工整理' };
    }
    // 草稿阶段已经区分新增/修改；修改必须有目标经验ID和非空修改点，否则不进库。
    const draft = normalizeExperienceDraftPayload(payload);
    const draftErr = validateExperienceDraftPayload(draft, 'payload');
    if (!draftErr.ok) {
        return { ok: false, code: draftErr.code, httpStatus: 409, message: draftErr.message };
    }

    const [anam] = await pool.query(
        'SELECT id, result_id, source_uuid, source_hash, machine_revision FROM testclaw_anomalies WHERE id = ?',
        [a.anomaly_id]);
    if (!anam.length) {
        return { ok: false, code: 'ANOMALY_NOT_FOUND', httpStatus: 404, message: '所属异常不存在' };
    }
    const an = anam[0];

    // 内容形状对齐 generate_experience 的产出，下游 render 不用区分来源
    const content = {
        title: payload.title,
        body_md: payload.body_md,
        experience_kind: payload.experience_kind || null,
        operation: draft.operation,
        target_experience_id: draft.target_experience_id,
        change_points: draft.change_points,
        experience_id: payload.experience_id || null,
        source: 'artifact',
    };

    try {
        const ins = await (d.insertDraft || insertDraftFromArtifact)(pool, {
            anomalyId: an.id, resultId: an.result_id, sourceUuid: an.source_uuid,
            sourceHash: an.source_hash, machineRevision: an.machine_revision,
            content, who,
        });
        await pool.query(
            `UPDATE ops_anomaly_artifact
                SET status = 'submitted', submitted_by = ?, submitted_at = NOW(),
                    external_url = ?
              WHERE id = ?`, [who, `draft:${ins.draftId}`, artifactId]);
        return { ok: true, artifactId, draftId: ins.draftId };
    } catch (e) {
        log.error(`[Artifact] 采纳经验失败 #${artifactId}: ${e && e.message}`);
        return { ok: false, code: 'ADOPT_FAILED', httpStatus: 500, message: e && e.message };
    }
}

/** 默认实现：按 `generate_experience` 结果的形状写草案（status='draft'）。 */
async function insertDraftFromArtifact(pool, ctx) {
    const canonicalBytes = (obj) => {
        // 与 experience_draft.js 的规则保持一致：键排序后 JSON
        const sort = (v) => {
            if (Array.isArray(v)) return v.map(sort);
            if (v && typeof v === 'object') {
                return Object.keys(v).sort().reduce((o, k) => { o[k] = sort(v[k]); return o; }, {});
            }
            return v;
        };
        return JSON.stringify(sort(obj));
    };
    const crypto = require('crypto');
    const operation = ctx.content.operation === 'update' ? 'update' : 'create';
    const targetId = operation === 'update'
        ? (ctx.content.target_experience_id || ctx.content.experience_id || null)
        : null;
    const experienceId = targetId || ctx.content.experience_id || null;
    const bytes = canonicalBytes(ctx.content);
    const hash = crypto.createHash('sha256').update(bytes).digest('hex');
    const [ins] = await pool.query(
        `INSERT INTO anomaly_experience_draft
            (anomaly_id, result_id, source_uuid, operation, target_experience_id,
             experience_id, status, source_hash, source_machine_revision,
             draft_version, draft_content_json, canonical_content, content_hash, created_by)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', ?, ?, 1, ?, ?, ?, ?)`,
        [ctx.anomalyId, ctx.resultId || null, ctx.sourceUuid || null,
            operation, targetId, experienceId, ctx.sourceHash || null,
            ctx.machineRevision || 0, JSON.stringify(ctx.content), bytes, hash, ctx.who]);
    return { draftId: ins.insertId };
}

/** 丢弃产物。留着行（审计），只改状态。 */
async function discard(pool, artifactId, opts) {
    const who = (opts && opts.by) || null;
    const [rows] = await pool.query(
        'SELECT id, anomaly_id, status FROM ops_anomaly_artifact WHERE id = ?', [artifactId]);
    if (!rows.length) {
        return { ok: false, code: 'NOT_FOUND', httpStatus: 404, message: '产物不存在' };
    }
    if (rows[0].status === 'submitted' || rows[0].status === 'published') {
        return { ok: false, code: 'ALREADY_OUT', httpStatus: 409,
            message: '这条产物已经提交/发布了，不能再丢弃' };
    }
    await pool.query(
        `UPDATE ops_anomaly_artifact
            SET status = 'discarded', submitted_by = ?, submitted_at = NOW()
          WHERE id = ?`, [who, artifactId]);
    return { ok: true, anomalyId: rows[0].anomaly_id };
}

/**
 * 草稿内容摘要。
 *
 * 只摘**会被念进提示词的部分**：标题、正文、以及 issue 的 labels/repo。
 * 不比整个 payload——payload 里可能有执行机附带的额外字段，它们不进提示词，
 * 变了也不影响 AI 提交了什么，拿来比只会出现假告警。
 */
function draftDigest(payload) {
    const p = payload || {};
    const stable = keyOrder({
        title: String(p.title || ''),
        body_md: String(p.body_md || ''),
        labels: Array.isArray(p.labels) ? p.labels.map(String) : [],
        repo: p.repo && typeof p.repo === 'object' ? String(p.repo.project || '') : '',
    });
    return require('crypto').createHash('sha256')
        .update(JSON.stringify(stable)).digest('hex');
}

/** 键排序后再序列化：`{a,b}` 与 `{b,a}` 必须得到同一摘要。 */
function keyOrder(o) {
    const out = {};
    for (const k of Object.keys(o).sort()) out[k] = o[k];
    return out;
}

/**
 * 提交回执到达时，核对"提交的是不是当前这份草稿"。
 *
 * 返回 `{ changed: false }` 表示一致或无法判断（没记下发快照的老动作行）；
 * `changed: true` 时带上差异说明，供页面提示与审计。
 *
 * 为什么要在服务端判：人在页面上看到的是**当前**草稿，执行机手上是**下发
 * 那一刻**的草稿。两者不一致时，提交结果回到了页面上却标着"已提交"，
 * 人会误以为提交的就是自己刚改的那版（真实案例：结果 32 的异常 293，
 * 下发后 15 小时人在页面上补了日志链接）。
 */
async function compareWithDispatched(pool, { actionId }) {
    if (!actionId) return { changed: false };
    const [acts] = await pool.query(
        'SELECT draft_digest, draft_snapshot_json FROM ops_anomaly_action WHERE id = ?', [actionId]);
    if (!acts.length || !acts[0].draft_digest) return { changed: false };

    // 比对的基准是**下发时**那份草稿（快照里的 artifactId），不是
    // `ops_anomaly_action.artifact_id`——那一列只在回执新建草稿时回填，
    // 提交类动作本来就是空的（提交的不产出新草稿）。
    const snapShot = parseJson(acts[0].draft_snapshot_json) || {};
    const artifactId = snapShot.artifactId;
    if (!artifactId) return { changed: false };

    const [arts] = await pool.query(
        'SELECT payload_json, status FROM ops_anomaly_artifact WHERE id = ?', [artifactId]);
    if (!arts.length) return { changed: false };

    const current = draftDigest(parseJson(arts[0].payload_json) || {});
    if (current === acts[0].draft_digest) return { changed: false };

    return {
        changed: true,
        artifactId,
        dispatchedTitle: String(snapShot.title || ''),
        currentTitle: String((parseJson(arts[0].payload_json) || {}).title || ''),
        reason: '草稿在下发后被改过，执行机按旧版内容提交',
    };
}

/**
 * 这条异常有没有"已下发但还没回执"的提交类动作。
 *
 * 有的话，人此刻改草稿不会影响那一份正在跑的提示词——执行机用的是下发那一刻
 * 的正文。页面据此提示"需要重新下发"，避免改完以为就生效了。
 */
async function hasInflightSubmit(pool, anomalyId) {
    if (!anomalyId) return false;
    // "还没回执"= 入批后仍停在 queued / running。已到 issue_valid / failed /
    // diverged 的都不算——那种情况下手上有结果，改草稿不会影响已发生的事。
    const [rows] = await pool.query(
        `SELECT 1 FROM ops_anomaly_action a
           JOIN ops_anomaly_item i ON i.id = a.item_id
          WHERE i.anomaly_id = ?
            AND a.action IN ('submit_issue','revise_then_submit_issue','submit_exp','revise_then_submit_exp')
            AND a.batch_id IS NOT NULL AND a.state IN ('queued','running')
          LIMIT 1`, [anomalyId]);
    return rows.length > 0;
}

module.exports = {
    STATUS, KIND,
    createFromReceipt, listForAnomaly, listForAnomalies,
    resolveRepo, effectiveAssignee, draftSourceText, submitIssue, adoptExperience, discard,
    updateDraft,
    draftDigest, compareWithDispatched, hasInflightSubmit,
};
