// AI 失败分析主流程编排
// 参考 docs/specs/2026-07-26-ai-failure-analysis-design.md
//
// 职责：
// 1. analyzeInspectionFailures：根据巡检 ID 查时间范围 + 关联流水线 + 失败用例
// 2. groupBySignature：按 normalizeFailureReason 归并相同根因
// 3. analyzeSignatureGroup：对每组调 CRH 拿日志 → git 找修复 commit → LLM 输出根因 → 写库
// 4. 已分析过的（同 pipeline_id + signature）只更新 failure_count，不重跑 LLM（除非 force=true）
//
// 数据库池通过 init(pool) 注入，与 ops.js 保持一致的模式。

const { createLogger } = require('./logger');
const log = createLogger('ai_failure_analysis');

const { getCaseLog, parseLastStep, parseTraceback, parseCaseMethod } = require('./crh_log_analyzer');
const repoMgr = require('./testclaw_repo_manager');
const { analyzeRootCause } = require('./llm_client');
const { normalizeFailureReason } = require('../dfx_platform/pipeline');

let pool = null;

// 运行状态：inspectionId → { startedAt, total, analyzed, skipped, failed, currentGroups: [{signature, case_name, step, stepStatus}] }
// 重复触发同 inspectionId 时返回 already_running + 当前进度
const runningState = new Map();

function init(dbPool) {
  pool = dbPool;
}

function getRunningStatus(inspectionId) {
  if (!runningState.has(inspectionId)) return null;
  const s = runningState.get(inspectionId);
  return {
    startedAt: s.startedAt,
    total: s.total,
    analyzed: s.analyzed,
    skipped: s.skipped,
    failed: s.failed,
    currentGroups: s.currentGroups.map(g => ({ ...g }))
  };
}

/**
 * 查指定 pipeline_ids + 时间窗口内（按 case_result.start_time）的失败用例聚合
 * 复用 ops.js pipeline-failures 的过滤思路：env_info + start_time 范围 + status failed
 * 这里返回 case_failure 维度的记录（含 build_urls 供 CRH 反查日志）
 */
async function getFailuresByPipelineAndTime(pipelineIds, envIp, startTime, endTime) {
  if (!pool) throw new Error('ai_failure_analysis not initialized: pool is null');
  if (pipelineIds.length === 0) return [];

  // 先查时间窗口内该环境失败的 case_result，拿 pipeline_id + case_name + 失败时间
  const placeholders = pipelineIds.map(() => '?').join(',');
  const [crRows] = await pool.query(
    `SELECT pipeline_id, real_case_name, case_name, MAX(start_time) as last_failure_time
     FROM case_result
     WHERE env_info = ?
       AND start_time >= ? AND start_time <= ?
       AND pipeline_id IN (${placeholders})
       AND status IN ('fail', 'failed', 'error', 'Failed', 'Error')
     GROUP BY pipeline_id, real_case_name, case_name`,
    [envIp, startTime, endTime, ...pipelineIds]
  );
  if (crRows.length === 0) return [];

  // 关联 case_failure 拿 failure_reason + build_urls
  // case_name 维度匹配：cf.real_case_name 或 cf.case_name 任一等于 cr 的 real_case_name/case_name
  const [cfRows] = await pool.query(
    `SELECT id, pipeline_id, case_id, real_case_name, case_name, failure_reason, build_urls, create_time
     FROM case_failure
     WHERE pipeline_id IN (${placeholders})
       AND test_result = 'auto_failed'`,
    pipelineIds
  ).catch(() => [[]]);

  // 按 (pipeline_id, real_case_name) 关联，把 build_urls 拼到 cr 行
  const cfMap = new Map();
  for (const cf of cfRows) {
    const names = [cf.real_case_name, cf.case_name].filter(Boolean);
    for (const n of names) {
      const key = `${cf.pipeline_id}|${n}`;
      if (!cfMap.has(key)) cfMap.set(key, cf);
    }
  }
  const rows = [];
  for (const cr of crRows) {
    const names = [cr.real_case_name, cr.case_name].filter(Boolean);
    const cf = names.map(n => cfMap.get(`${cr.pipeline_id}|${n}`)).find(Boolean);
    if (!cf) continue;
    rows.push({
      id: cf.id,
      pipeline_id: cr.pipeline_id,
      case_id: cf.case_id,
      real_case_name: cr.real_case_name || cf.real_case_name,
      case_name: cr.case_name || cf.case_name,
      failure_reason: cf.failure_reason,
      build_urls: cf.build_urls,
      create_time: cr.last_failure_time || cf.create_time,
      last_failure_time: cr.last_failure_time
    });
  }
  return rows;
}

function groupBySignature(rows) {
  const groups = new Map();
  for (const r of rows) {
    const sig = normalizeFailureReason(r.failure_reason);
    if (!sig) continue;
    if (!groups.has(sig)) {
      groups.set(sig, { signature: sig, rep: r, all: [] });
    }
    groups.get(sig).all.push(r);
  }
  for (const g of groups.values()) {
    g.failure_count = g.all.length;
  }
  return Array.from(groups.values());
}

async function analyzeSignatureGroup(group, inspectionId, force = false, onProgress = null) {
  const { signature, rep, all } = group;
  const failureCount = all.length;
  const pipelineId = rep.pipeline_id;
  const caseName = String(rep.real_case_name || rep.case_name || '').split(' (')[0].trim();

  const report = (step, stepStatus, extra = {}) => {
    if (onProgress) onProgress({ signature, case_name: caseName, pipeline_id: pipelineId, step, stepStatus, ...extra });
  };

  report('check_existing', 'start');
  // 检查已有记录
  const [existing] = await pool.query(
    'SELECT id, analysis_status FROM case_failure_ai_analysis WHERE pipeline_id = ? AND signature = ?',
    [pipelineId, signature]
  );
  if (existing.length > 0 && !force) {
    await pool.query(
      `UPDATE case_failure_ai_analysis
       SET failure_count = ?, inspection_id = COALESCE(inspection_id, ?), updated_at = NOW()
       WHERE id = ?`,
      [failureCount, inspectionId, existing[0].id]
    );
    report('check_existing', 'skipped');
    return { id: existing[0].id, skipped: true };
  }
  report('check_existing', 'success');

  try {
    report('crh_log', 'start');
    const { logContent, caseMeta } = await getCaseLog(rep.build_urls, rep.case_id);
    report('crh_log', 'success', { logLength: logContent.length });

    const lastStep = parseLastStep(logContent);
    const traceback = parseTraceback(logContent);
    const testMethod = parseCaseMethod(rep.case_id);

    report('git_fix', 'start');
    const repo = repoMgr.findRepoByPipelineId(pipelineId);
    let fixCommit = null, commitDiff = null;
    let testRepo = null, testBranch = null, testFile = null;
    if (repo && lastStep) {
      testRepo = repo.repo_url;
      testBranch = repo.default_branch;
      testFile = lastStep.file;
      try {
        repoMgr.ensureRepo(repo.key);
        fixCommit = repoMgr.findFixCommit(repo.key, testFile, rep.create_time);
        if (fixCommit) commitDiff = repoMgr.gitShow(repo.key, fixCommit.hash, testFile);
      } catch (e) {
        log.warn(`[ai_failure_analysis] git 操作失败 pipeline=${pipelineId}: ${e.message}`);
      }
    }
    report('git_fix', 'success', { hasFix: !!fixCommit });

    report('llm', 'start');
    const logTail = logContent.substring(Math.max(0, logContent.length - 2000));
    const llmResult = await analyzeRootCause({
      failureReason: rep.failure_reason,
      logTail,
      commitDiff
    });
    report('llm', 'success', { fix_status: llmResult.fix_status });

    report('db_write', 'start');
    await pool.query(
      `INSERT INTO case_failure_ai_analysis
       (pipeline_id, signature, inspection_id, failure_count, case_name, failure_reason,
        test_repo, test_branch, test_file, test_method, last_step_line, last_step_desc,
        error_type, suspected_root_cause, fix_commit, fix_commit_message, fix_author, fix_date,
        fix_status, llm_raw_response, analysis_status, analysis_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'success', NOW())
       ON DUPLICATE KEY UPDATE
         failure_count = VALUES(failure_count),
         inspection_id = COALESCE(VALUES(inspection_id), inspection_id),
         case_name = VALUES(case_name),
         test_file = VALUES(test_file),
         last_step_line = VALUES(last_step_line),
         last_step_desc = VALUES(last_step_desc),
         error_type = VALUES(error_type),
         suspected_root_cause = VALUES(suspected_root_cause),
         fix_commit = VALUES(fix_commit),
         fix_commit_message = VALUES(fix_commit_message),
         fix_author = VALUES(fix_author),
         fix_date = VALUES(fix_date),
         fix_status = VALUES(fix_status),
         llm_raw_response = VALUES(llm_raw_response),
         analysis_status = 'success',
         error_msg = NULL,
         analysis_time = NOW()`,
      [
        pipelineId, signature, inspectionId, failureCount, caseName, rep.failure_reason,
        testRepo, testBranch, testFile, testMethod,
        lastStep?.line || null, lastStep?.step_desc || null,
        traceback?.error_type || null,
        llmResult.suspected_root_cause,
        fixCommit?.hash || null, fixCommit?.message || null, fixCommit?.author || null, fixCommit?.date || null,
        llmResult.fix_status,
        llmResult.llm_raw_response || JSON.stringify(llmResult)
      ]
    );
    report('db_write', 'success');
    return { skipped: false };
  } catch (e) {
    log.error(`[ai_failure_analysis] 分析失败 pipeline=${pipelineId} sig=${signature}: ${e.message}`);
    report('crh_log', 'failed', { error: e.message });
    await pool.query(
      `INSERT INTO case_failure_ai_analysis
       (pipeline_id, signature, inspection_id, failure_count, failure_reason, analysis_status, error_msg, analysis_time)
       VALUES (?, ?, ?, ?, ?, 'failed', ?, NOW())
       ON DUPLICATE KEY UPDATE
         failure_count = VALUES(failure_count),
         inspection_id = COALESCE(VALUES(inspection_id), inspection_id),
         analysis_status = 'failed',
         error_msg = VALUES(error_msg),
         analysis_time = NOW()`,
      [pipelineId, signature, inspectionId, failureCount, rep.failure_reason, e.message]
    ).catch(err => log.error(`[ai_failure_analysis] 写 failed 记录失败: ${err.message}`));
    return { skipped: false, failed: true, error: e.message };
  }
}

async function analyzeInspectionFailures(inspectionId, opts = {}) {
  if (!pool) throw new Error('ai_failure_analysis not initialized: pool is null');
  const { force = false, concurrency = 5 } = opts;

  // 重复触发保护：同 inspectionId 已在跑则返回 already_running
  if (runningState.has(inspectionId)) {
    return { already_running: true, progress: getRunningStatus(inspectionId) };
  }

  // 初始化运行状态
  const state = {
    startedAt: new Date(),
    total: 0,
    analyzed: 0,
    skipped: 0,
    failed: 0,
    currentGroups: []
  };
  runningState.set(inspectionId, state);

  try {
    // 1. 查巡检
    // 注意：end_time 在巡检完成时被 NOW() 覆盖为完成时间戳，不能用作巡检结束日期
    // 使用 inspect_end_date（原始结束日期），缺失时回退到 end_time（旧记录兼容）
    const [inspectionRows] = await pool.query(
      'SELECT id, env_ip, start_time, end_time, inspect_end_date, create_time FROM inspection_result WHERE id = ?',
      [inspectionId]
    );
    if (inspectionRows.length === 0) {
      return { error: `巡检 ${inspectionId} 不存在` };
    }
    const inspection = inspectionRows[0];
    const envIp = inspection.env_ip;
    const startTime = inspection.start_time || inspection.create_time;
    const endTime = inspection.inspect_end_date || inspection.end_time || inspection.create_time;
    if (!envIp || !startTime || !endTime) {
      return { error: '巡检缺少 env_ip/start_time/inspect_end_date' };
    }

    // 2. 查时间范围内该环境失败用例的 pipeline_ids
    const [crRows] = await pool.query(
      `SELECT DISTINCT pipeline_id
       FROM case_result
       WHERE env_info = ?
         AND start_time >= ? AND start_time <= ?
         AND status IN ('fail', 'failed', 'error', 'Failed', 'Error')`,
      [envIp, startTime, endTime]
    );
    const pipelineIds = crRows.map(r => r.pipeline_id).filter(Boolean);
    if (pipelineIds.length === 0) {
      return { total: 0, analyzed: 0, skipped: 0, failed: 0, inspection };
    }

    // 3. 查失败 case_failure
    const failures = await getFailuresByPipelineAndTime(pipelineIds, envIp, startTime, endTime);
    if (failures.length === 0) {
      return { total: 0, analyzed: 0, skipped: 0, failed: 0, inspection };
    }

    // 4. 按 signature 归并
    const groups = groupBySignature(failures);
    log.info(`[ai_failure_analysis] inspection=${inspectionId} failures=${failures.length} groups=${groups.length}`);
    state.total = groups.length;

    // 5. 并发跑分析（限制并发数）
    const results = [];
    for (let i = 0; i < groups.length; i += concurrency) {
      const batch = groups.slice(i, i + concurrency);
      const batchResults = await Promise.all(
        batch.map(g => {
          // 进度回调：把当前组的状态推到 currentGroups
          const onProgress = (p) => {
            const idx = state.currentGroups.findIndex(x => x.signature === p.signature);
            const entry = {
              signature: p.signature,
              case_name: p.case_name,
              pipeline_id: p.pipeline_id,
              step: p.step,
              stepStatus: p.stepStatus,
              extra: p
            };
            if (idx >= 0) {
              state.currentGroups[idx] = entry;
            } else {
              state.currentGroups.push(entry);
            }
          };
          return analyzeSignatureGroup(g, inspectionId, force, onProgress).catch(e => ({
            skipped: false, failed: true, error: e.message
          }));
        })
      );
      results.push(...batchResults);
      // 批次结束统计已完成的
      state.analyzed += results.filter(r => !r.skipped && !r.failed).length - state.analyzed;
      state.skipped += results.filter(r => r.skipped).length - state.skipped;
      state.failed += results.filter(r => r.failed).length - state.failed;
    }

    const analyzed = results.filter(r => !r.skipped && !r.failed).length;
    const skipped = results.filter(r => r.skipped).length;
    const failed = results.filter(r => r.failed).length;

    return { total: groups.length, analyzed, skipped, failed, inspection };
  } finally {
    runningState.delete(inspectionId);
  }
}

module.exports = {
  init,
  getFailuresByPipelineAndTime,
  groupBySignature,
  analyzeSignatureGroup,
  analyzeInspectionFailures,
  getRunningStatus
};
