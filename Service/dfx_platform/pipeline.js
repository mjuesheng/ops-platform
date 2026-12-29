const { randomUUID } = require('crypto');
const { source, ownsEnvironments, canonicalProduct } = require('./pipeline_product_scope');
const { reposFor, requireRepo, labelsFor, publicRepos } = require('./issue_product_scope');
const { aliasesFor } = require('../api_server/modules/product-codes');
/**
 * Pipeline相关API模块
 * 测试套件、构建同步、失败用例等
 */

const express = require('express');
const router = express.Router();
const config = require('../../config');
const logger = require('../utils/logger');
const log = logger.createLogger('pipeline');
const { formatLocalDate } = require('../utils/date');
const { crhRequest: crhReq } = require('../utils/crh');

// ==================== 失败分析 total 缓存 ====================
// 缓存 /api/failures/all 接口的 total 查询结果（GROUP BY 全表很慢，1s+）
// 缓存 key 基于 whereClause + params，30 秒过期
// batch-mark / 单条分类 / 删除等写入操作会主动清空整个缓存
const FAILURES_TOTAL_CACHE_TTL = 30000;   // 30 秒
const failuresTotalCache = new Map();
// stage1 全量分组缓存：缓存某 whereClause 下所有分组键 + 计数 + id + 排序字段
// 翻页/排序直接从内存切片，避免每次都全表 GROUP BY
const failuresGroupCache = new Map();
// 定时清理过期项，避免内存泄漏
setInterval(() => {
    const now = Date.now();
    for (const [k, v] of failuresTotalCache) {
        if (now - v.ts > FAILURES_TOTAL_CACHE_TTL * 2) failuresTotalCache.delete(k);
    }
    for (const [k, v] of failuresGroupCache) {
        if (now - v.ts > FAILURES_TOTAL_CACHE_TTL * 2) failuresGroupCache.delete(k);
    }
}, 60000).unref();

/**
 * 把失败原因里的噪音（IP/UUID/数字/时间戳）替换为占位符，用于「相似原因归并」分组
 * 同种错误但 uuid/IP/行号不同的归并到同一个 signature
 */
const NOISE_PATTERNS = [
    // IPv4: 198.51.100.54 / 198.51.100.65
    { re: /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, repl: '<IP>' },
    // UUID: 00160e06591b495f9d86d5b29d674539 (32位十六进制) 或 8-4-4-4-12 格式
    { re: /\b[0-9a-fA-F]{32}\b/g, repl: '<UUID>' },
    { re: /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, repl: '<UUID>' },
    // 时间戳: 2026-07-25 12:34:56 / 2026-07-25T12:34:56Z
    { re: /\b\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?\b/g, repl: '<TIME>' },
    // 纯数字（行号、错误码、毫秒数等）
    { re: /\b\d+\b/g, repl: '<NUM>' },
];
function normalizeFailureReason(reason) {
    if (!reason) return '';
    let s = String(reason);
    for (const p of NOISE_PATTERNS) {
        s = s.replace(p.re, p.repl);
    }
    return s;
}

/**
 * 把 date_range 参数（today/yesterday/7d/all）转为 SQL 片段 + 参数数组
 * 基于 cf.create_time 过滤（case_failure 记录首次创建时间 ≈ 构建首次同步时间 ≈ 构建创建时间）
 * 不再使用 cf.last_occurrence（CRH 同步时间，对用户无意义）
 */
function buildDateRangeClause(dateRange) {
    const dr = String(dateRange || 'all').toLowerCase();
    if (dr === 'all' || !dr) return { sql: '', params: [] };
    const now = new Date();
    const startOfDay = d => new Date(d.getFullYear(), d.getMonth(), d.getDate());
    let start, end;
    if (dr === 'today') {
        start = startOfDay(now);
        end = new Date(now.getTime() + 24 * 3600 * 1000);
    } else if (dr === 'yesterday') {
        const yesterday = new Date(now.getTime() - 24 * 3600 * 1000);
        start = startOfDay(yesterday);
        end = new Date(start.getTime() + 24 * 3600 * 1000);
    } else if (dr === '7d') {
        start = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
        end = new Date(now.getTime() + 24 * 3600 * 1000);
    } else if (dr === '30d') {
        start = new Date(now.getTime() - 30 * 24 * 3600 * 1000);
        end = new Date(now.getTime() + 24 * 3600 * 1000);
    } else {
        return { sql: '', params: [] };
    }
    return { sql: ' AND cf.create_time >= ? AND cf.create_time < ?', params: [start, end] };
}
function invalidateFailuresTotalCache() {
    failuresTotalCache.clear();
    failuresGroupCache.clear();
}
const { updateCrhCaseResult, FAILED_REASON_TO_FAILURE_TYPE, HANDLE_RESULT_TO_PROCESS_STATUS } = require('../export_service/crh/case_sync');
const { shouldSyncFailureToCrh } = require('./system_settings');

// 数据库连接池和外部服务（从server.js传入）
let pool = null;
let hardwarePool = null;
let externalService = null;

/**
 * 初始化模块
 */
function init(dbPool, hwDbPool, extService) {
  pool = dbPool;
  hardwarePool = hwDbPool;
  externalService = extService;
  // A process restart cannot resume an in-flight CRH sync. Reclaim only jobs
  // whose heartbeat lease has expired so another live instance is not killed.
  setImmediate(() => {
    if (!pool) return;
    pool.query(`UPDATE pipeline_sync_job
                SET status='failed', errors_json=?, finished_at=UTC_TIMESTAMP(), updated_at=UTC_TIMESTAMP()
                WHERE status IN ('queued','running')
                  AND heartbeat_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE)`, [JSON.stringify([{ error: '同步任务租约过期，任务中断' }])])
      .catch(err => log.warn(`[构建同步] 清理中断任务失败: ${err.message}`));
  });
  // 服务启动后异步预热失败分析 stage1 缓存，让用户首屏直接命中（10ms 而非 852ms）
  // 用 setImmediate 确保不阻塞服务启动；预热失败不影响服务运行，下次访问会重新填
  setImmediate(async () => {
    try {
      const t0 = Date.now();
      const [r] = await pool.query(
        `SELECT
           cf.pipeline_id,
           TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf.real_case_name, ' (', 1)) as real_case_name,
           cf.failure_reason,
           MAX(cf.id) as id,
           COUNT(*) as failure_count,
           MAX(cf.create_time) as last_occurrence,
           MAX(cf.create_time) as create_time,
           MAX(cf.case_name) as case_name,
           MAX(p.name) as pipeline_name,
           MAX(p.version) as version,
           MAX(p.suite_type) as suite_type,
           MAX(p.tester) as tester
         FROM case_failure cf
         LEFT JOIN pipeline_info p ON cf.pipeline_id = p.pipeline_id
         GROUP BY cf.pipeline_id,
                  TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf.real_case_name, ' (', 1)),
                  cf.failure_reason`
      );
      const cacheKey = `failures:stage1:WHERE 1=1:[]`;
      failuresGroupCache.set(cacheKey, { value: r, ts: Date.now() });
      log.info(`[failures/all] 启动预热完成：${r.length} 个分组，耗时 ${Date.now() - t0}ms`);
    } catch (err) {
      log.error(`[failures/all] 启动预热失败：${err.message}`);
    }
  });
  return router;
}

// ==================== CRH平台请求 ====================

// Local wrapper: adapts old call style (path, method, body) to shared crhReq(host, options)
async function crhRequest(path, method = 'GET', body = null) {
  return crhReq('https://crh.sangfor.com', { path, method, body });
}

/**
 * 从CRH获取流水线编辑配置（获取编辑锁）
 * @param {string} pipelineId - 流水线ID
 * @returns {object|null} 完整配置或null
 */
async function fetchPipelineEditConfig(pipelineId, retries = 5) {
  const path = `/kong/ci_man/v1/tlx/pipeline/${pipelineId}/config?edit=true`;

  for (let attempt = 1; attempt <= retries; attempt++) {
    const result = await crhRequest(path);

    if (result.status === 200 && result.data?.code === 200 && result.data?.success) {
      return { data: result.data.data, message: result.data.message };
    }

    const msg = result.data?.message || '';
    if (msg.includes('正在编辑')) {
      log.error(`[CRH编辑锁] pipeline=${pipelineId} 被占用: ${msg}`);
      return { data: null, message: msg };
    }
    if (msg !== '查询成功！' && attempt < retries) {
      log.info(`[CRH编辑锁] pipeline=${pipelineId} 第${attempt}次获取失败(${msg})，${300 * attempt}ms后重试...`);
      await new Promise(r => setTimeout(r, 300 * attempt));
      continue;
    }

    if (attempt === retries) {
      log.error(`[CRH编辑锁] pipeline=${pipelineId} 获取失败: ${msg}`);
    }
  }

  return { data: null, message: '获取编辑锁失败' };
}

/**
 * 保存流水线配置到CRH
 * @param {object} pipelineConfig - 完整流水线配置
 * @returns {object} { success, message }
 */
async function savePipelineToCrh(pipelineConfig) {
  const data = {
    id: pipelineConfig.id,
    pipeline_config: pipelineConfig,
    save_type: 'save'
  };

  // CRH 千流保存接口在并发下会瞬时返回 code=-1 "调用千流CI接口失败，请稍后重试！"，
  // 但任务实际已写入。对这类瞬态错误做指数退避重试，能拿到成功响应，避免误判为失败。
  // 注意 CRH 错误格式: "保存失败：调用千流CI接口失败，请稍后重试！<真实原因>"
  // 真实原因是「流水线被禁用或被删除」「用户没有权限」等永久错误时，重试无意义，应直接返回。
  const isTransient = (result) => {
    if (result?.status !== 200 || result?.data?.code !== -1) return false;
    const msg = result?.data?.message || '';
    if (!/千流CI接口失败|请稍后重试/.test(msg)) return false;
    // 永久错误：流水线禁用/删除、用户无权限
    if (/流水线被禁用或被删除|流水线已禁用|没有权限|无权限|权限不足/.test(msg)) return false;
    return true;
  };

  let result;
  for (let attempt = 1; attempt <= 3; attempt++) {
    log.info(`[CRH保存] pipeline_id=${pipelineConfig.id} 开始调用 /pipeline/save`);
    result = await crhRequest('/kong/ci_man/v1/tlx/pipeline/save', 'POST', data);
    log.info(`[CRH保存] pipeline_id=${pipelineConfig.id} 完成 status=${result.status} code=${result.data?.code} msg=${result.data?.message || ''}`);

    if (result.status === 200 && result.data?.code === 200) {
      return { success: true, message: result.data.message };
    }
    if (isTransient(result) && attempt < 3) {
      log.warn(`[CRH保存] pipeline_id=${pipelineConfig.id} 千流瞬时失败，${400 * attempt}ms后第${attempt}次重试`);
      await new Promise(r => setTimeout(r, 400 * attempt));
      continue;
    }
    break;
  }
  return { success: false, message: result?.data?.message || '保存失败' };
}

/**
 * 取消CRH编辑锁
 * @param {string} pipelineId - 流水线ID
 */
async function cancelPipelineEdit(pipelineId) {
  const data = {
    id: pipelineId,
    save_type: 'cancel'
  };
  await crhRequest('/kong/ci_man/v1/tlx/pipeline/save', 'POST', data);
}

/**
 * 从 CRH 读取流水线已保存的任务列表（config?edit=false 返回真实的 committed 任务 id）
 * PUT /task 只能操作已保存(committed)任务 id，不能操作 edit=true 返回的编辑草稿 id
 * @param {string} pipelineId - CRH 流水线 ObjectId
 * @returns {Array<object>} 含 node_label 字段的已保存任务列表（空数组表示没有或拉取失败）
 */
async function fetchPipelineCommittedTasks(pipelineId) {
  const path = `/kong/ci_man/v1/tlx/pipeline/${pipelineId}/config?edit=false`;
  const result = await crhRequest(path);
  const data = result.data;
  if (result.status !== 200 || data?.code !== 200 || !data?.success || !data?.data) {
    log.warn(`[执行机标签] pipeline=${pipelineId} 读取已保存任务失败: ${data?.message || 'HTTP ' + result.status}`);
    return [];
  }
  const cfg = data.data;
  const tasks = [];
  const stages = Array.isArray(cfg.stages) ? cfg.stages : [];
  for (let stageIdx = 0; stageIdx < stages.length; stageIdx++) {
    const stage = stages[stageIdx];
    const taskField = stage.task;
    if (!Array.isArray(taskField)) continue;
    for (const inner of taskField) {
      if (!Array.isArray(inner)) continue;
      for (const t of inner) {
        // 有些流水线的已保存 task 不带 stage_index 字段，而 CRH PUT /task
        // 服务端要靠 stage_index 定位 task 所在的 stage，缺失会报
        // "list indices must be integers..., NoneType"。这里统一补上
        //（stage_index 即该 stage 在 cfg.stages 里的数组下标）。
        if (t && typeof t === 'object' && t.hasOwnProperty('node_label')) {
          if (!t.hasOwnProperty('stage_index')) {
            tasks.push({ ...t, stage_index: stageIdx });
          } else {
            tasks.push(t);
          }
        }
      }
    }
  }
  return tasks;
}

/**
 * 把流水线里所有执行步骤 task 的执行机标签 (node_label) 改成目标标签
 * 不同流水线的执行步骤名称可能不同，所以不按名称过滤，全部修改
 * 走 CRH 专用 task PUT 接口：/kong/ci_man/v1/tlx/pipeline/{pipelineId}/task?type={type}
 * 注意：PUT body 必须用 config?edit=false 返回的“已保存任务”id，
 *       config?edit=true 返回的是编辑草稿 id，PUT 定位不到，会报
 *       "list indices must be integers..., NoneType" 错误。
 * @param {string} pipelineId - CRH 流水线 ObjectId
 * @param {object} editConfig - fetchPipelineEditConfig 拿到的配置（仅用于 type / 编辑会话）
 * @param {string} nodeLabel - 目标执行机标签
 * @param {string} userIpdToken - IPD token
 * @param {string} userAuth - CRH Authorization
 * @returns {object} { success, message, updated }
 */
async function updatePipelineTaskNodeLabel(pipelineId, editConfig, nodeLabel, userIpdToken, userAuth) {
  // 1. 收集所有含 node_label 字段的“已保存”task（不是 edit=true 的草稿 id）
  const tasks = await fetchPipelineCommittedTasks(pipelineId);

  if (tasks.length === 0) {
    return { success: false, message: '该流水线没有含执行机字段的执行步骤' };
  }

  // 2. 逐个 PUT 修改 node_label（幂等，已是目标标签的跳过）
  const pipelineType = editConfig.type || 'official';
  const crhConfig = config.loadCrhConfig();
  const headers = {
    'Content-Type': 'application/json',
    'Authorization': userAuth || crhConfig.authorization || '',
    'ipd_token': userIpdToken || crhConfig.ipd_token || '',
    'Accept': '*/*'
  };
  if (crhConfig.user_id) headers['user-id'] = String(crhConfig.user_id);

  let updated = 0;
  let skipped = 0;
  for (const task of tasks) {
    if (task.node_label === nodeLabel) {
      skipped++;
      continue;
    }
    const updatedTask = { ...task, node_label: nodeLabel };
    // 部分流水线的已保存 task 缺 command 字段，PUT /task 后 CRH 内部会补一个
    // 无法 .get() 的 command 结构，导致后续 POST /save 报
    // "保存失败：'NoneType' object has no attribute 'get'"。这里显式补上与
    // 浏览器手动保存时一致的 command 空对象，避免 save 崩溃。
    if (!updatedTask.hasOwnProperty('command') || updatedTask.command == null) {
      updatedTask.command = { name: '', help: '' };
    }
    const taskPath = `/kong/ci_man/v1/tlx/pipeline/${pipelineId}/task?type=${pipelineType}`;
    log.info(`[执行机标签] pipeline=${pipelineId} task_id=${task.id} task_name=${task.name || task.task_name || ''} old=${task.node_label} new=${nodeLabel}`);
    const result = await crhReq('https://crh.sangfor.com', { path: taskPath, method: 'PUT', body: updatedTask, headers });
    log.info(`[执行机标签] pipeline=${pipelineId} PUT status=${result.status} response=${JSON.stringify(result.data || {}).substring(0, 200)}`);
    if (result.status === 200 && result.data?.code === 200 && result.data?.success) {
      updated++;
    } else {
      return { success: false, message: result.data?.message || `HTTP ${result.status}` };
    }
  }

  if (updated === 0 && skipped === tasks.length) {
    return { success: true, message: '已是该执行机，无需修改', updated: 0 };
  }
  return { success: true, message: `修改成功 ${updated} 个执行步骤`, updated };
}

/**
 * 启用/禁用流水线（CRH 专用接口）
 * CRH 只暴露 /api/cicd/pipelines/active 一个接口，通过请求体 is_active 字段控制启用/禁用。
 * 之前禁用走 /pipelines/inactive 实际是 404（路径不存在），统一走 /active + is_active 参数。
 * @param {number} numericId - 流水线的数字 ID（pipeline_info.id）
 * @param {boolean} isActive - true=启用, false=禁用
 */
async function setPipelineActive(numericId, isActive) {
  const endpoint = '/kong/ci_man/v1/api/cicd/pipelines/active';
  log.info(`[CRH启用] pipeline_id=${numericId} active=${isActive} 开始调用 ${endpoint}`);
  const result = await crhRequest(endpoint, 'POST', { pipeline_id: numericId, is_active: isActive });
  log.info(`[CRH启用] pipeline_id=${numericId} 完成 status=${result.status} code=${result.data?.code} msg=${result.data?.message || ''}`);
  if (result.status === 200 && result.data?.code === 200) {
    return { success: true, message: result.data?.message || '操作成功' };
  }
  return { success: false, message: result.data?.message || '操作失败' };
}

// ============================================================
// 注意：静态路由必须在参数化路由之前定义！
// ============================================================

// 获取测试套列表
router.get('/api/pipelines', async (req, res) => {
  try {
    const { status, suite_type, version, tester, pipeline_id, page = 1, limit = 20 } = req.query;
    let query = `SELECT p.*,
      c.type as config_type,
      c.is_active,
      c.ecloud_branch,
      c.testclaw_branch,
      c.epoch_branch,
      c.testclaw_product_branch,
      c.testclaw_product_url,
      c.git_repo,
      c.concurrency,
      c.xdist,
      c.run_set,
      c.catalog as config_catalog,
      c.cpu_type as config_cpu_type,
      c.tlx_tag as config_tlx_tag,
      c.env_version as config_env_version,
      c.description as config_description,
      COALESCE(cf_agg.issue_count, 0) as issue_count
      FROM ${source(req.productCode, 'pipeline_info', 'p')}
      LEFT JOIN (
        SELECT pipeline_id, COUNT(*) as issue_count
        FROM ${source(req.productCode, 'case_failure', 'cf')}
        GROUP BY pipeline_id
      ) cf_agg ON cf_agg.pipeline_id = p.pipeline_id
      LEFT JOIN ${source(req.productCode, 'pipeline_config', 'c')} ON p.pipeline_id = c.pipeline_id
      WHERE 1=1`;
    const params = [];

    if (pipeline_id) {
      query += ' AND p.pipeline_id = ?';
      params.push(pipeline_id);
    }
    if (status) {
      query += ' AND p.status = ?';
      params.push(status);
    }
    if (suite_type) {
      query += ' AND p.suite_type = ?';
      params.push(suite_type);
    }
    if (version) {
      query += ' AND p.version = ?';
      params.push(version);
    }
    if (tester) {
      query += ' AND p.tester LIKE ?';
      params.push(`%${tester}%`);
    }

    const [countRows] = await pool.query(`SELECT COUNT(*) as total FROM (${query}) as t`, params);
    const total = countRows[0].total;

    query += ' ORDER BY p.update_time DESC LIMIT ? OFFSET ?';
    params.push(parseInt(limit), (parseInt(page) - 1) * parseInt(limit));

    const [rows] = await pool.query(query, params);
    // 补充env_version
    for (const row of rows) {
      if (!row.env_version && row.config_env_version) {
        row.env_version = row.config_env_version;
      }
    }
    // 补充timed_tasks（try-catch保护，列不存在时跳过）
    try {
      const pipelineIds = rows.map(r => r.pipeline_id).filter(Boolean);
      if (pipelineIds.length > 0) {
        const [timedRows] = await pool.query(
          `SELECT pipeline_id, timed_tasks FROM ${source(req.productCode, 'pipeline_config')} WHERE pipeline_id IN (?)`,
          [pipelineIds]
        );
        const timedMap = {};
        for (const tr of timedRows) {
          if (tr.timed_tasks) {
            // MySQL JSON列被mysql2自动解析为对象，无需JSON.parse
            if (typeof tr.timed_tasks === 'object') {
              timedMap[tr.pipeline_id] = tr.timed_tasks;
            } else {
              try { timedMap[tr.pipeline_id] = JSON.parse(tr.timed_tasks); } catch (e) { /* skip */ }
            }
          }
        }
        for (const row of rows) {
          row.timed_tasks = timedMap[row.pipeline_id] || [];
        }
      }
    } catch (e) {
      for (const row of rows) {
        if (!row.timed_tasks) row.timed_tasks = [];
      }
    }
    res.json({ data: rows, total, page: parseInt(page), limit: parseInt(limit) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取测试套统计（静态路由，在/:id之前）
router.get('/api/pipelines/stats', async (req, res) => {
  try {
    const { version } = req.query;
    let whereClause = '1=1';
    const params = [];

    if (version) {
      whereClause += ' AND version = ?';
      params.push(version);
    }

    const [statusRows] = await pool.query(
      `SELECT status, COUNT(*) as count FROM ${source(req.productCode, 'pipeline_info')} WHERE ${whereClause} GROUP BY status`,
      params
    );

    const [typeRows] = await pool.query(
      `SELECT suite_type, COUNT(*) as count FROM ${source(req.productCode, 'pipeline_info')} WHERE ${whereClause} GROUP BY suite_type`,
      params
    );

    const [totalRows] = await pool.query(
      `SELECT COUNT(*) as total FROM ${source(req.productCode, 'pipeline_info')} WHERE ${whereClause}`,
      params
    );

    // 获取版本列表
    const [versionRows] = await pool.query(
      `SELECT DISTINCT version FROM ${source(req.productCode, 'pipeline_info')} ORDER BY version DESC`
    );
    const versions = versionRows.map(r => r.version);

    res.json({
      byStatus: statusRows,
      byType: typeRows,
      total: totalRows[0].total,
      versions: versions
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 批量获取失败统计（静态路由，在/:pipeline_id之前）
router.get('/api/pipelines/failure-stats', async (req, res) => {
  try {
    const [stats] = await pool.query(
      `SELECT pipeline_id, COUNT(DISTINCT failure_reason) as issue_count
       FROM ${source(req.productCode, 'case_result')}
       WHERE status = 'failed' AND failure_reason IS NOT NULL AND failure_reason != ''
       GROUP BY pipeline_id`
    );

    const statsMap = {};
    stats.forEach(s => statsMap[s.pipeline_id] = { issue_count: s.issue_count });

    res.json({ data: statsMap });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 最近跑过的流水线构建 ====================
// 失败分析页顶部列表：先让人看到「最近这段时间哪些流水线跑过、跑成什么样」，
// 再点进去看某一条的执行情况（跳 pipeline-detail）。
//
// 为什么不复用 pipeline_info.last_execution_*：那两个字段由同步任务按流水线维护，
// 多环境/多构建并行时会指向「最后写入的那条」而不是「最近跑完的那条」，
// 且 pipeline_build.status 会滞留 ongoing（实测 84341 的 end_time 已到 04:22 仍是 ongoing），
// 所以这里以 case_result 里出现过的 (pipeline_id, build_id) 为准实时聚合并左连 pipeline_build 补充状态。
//
// 时间口径：start_time 取 pipeline_build.start_time（构建真实触发时间），
// 缺失时回退到用例最早开始时间；end_time 反过来优先用例最晚结束时间。
// 过滤用 GREATEST 兜住「跨天还在跑」的构建：一次构建 12-21 20:22 开始、23:50 结束，
// 只按 start_time 过滤会漏掉「最近一天里结束的」，只按 end_time 过滤会漏掉「最近一天里刚开始的」。
//
// 注意：必须注册在 /:id 之前，否则 "recent-builds" 会被当成 pipeline_id。
// 注意：必须注册在 /:id 之前，否则 "recent-builds" 会被当成 pipeline_id。
router.get('/api/pipelines/recent-builds', async (req, res) => {
  try {
    // 注意：source() 无论传不传 alias 都会自己补一个表名别名，
    // 所以别名必须通过第三个参数传进去。若写成 `${source(...)} c`，
    // 未带产品头时会拼成 `case_result c`（碰巧合法），带了产品头就变成
    // `(...) case_result c` 双别名 → 语法错，只在页面上才暴露。
    const resultTable = (alias) => source(req.productCode, 'case_result', alias);
    const buildTable = (alias) => source(req.productCode, 'pipeline_build', alias);

    // 时间范围：默认「今天」。全部走固定 SQL 片段（键来自白名单，不接受用户拼接），避免注入。
    // 用 CURDATE() 而不是 NOW() - INTERVAL N DAY：「今天」要的是自然日边界，
    // 用 NOW()-1DAY 会把昨天同一时刻之后的数据也算进来，页面上显示的时间段就对不上。
    const RANGE_SQL = {
      today: { ge: 'CURDATE()', lt: 'CURDATE() + INTERVAL 1 DAY' },
      yesterday: { ge: 'CURDATE() - INTERVAL 1 DAY', lt: 'CURDATE()' },
      '7d': { ge: 'CURDATE() - INTERVAL 6 DAY', lt: 'CURDATE() + INTERVAL 1 DAY' },
      '30d': { ge: 'CURDATE() - INTERVAL 29 DAY', lt: 'CURDATE() + INTERVAL 1 DAY' },
      all: { ge: "'1970-01-01'", lt: 'CURDATE() + INTERVAL 1 DAY' },
    };
    let range = String(req.query.range ?? '').trim();
    if (!RANGE_SQL[range]) {
      // 兼容旧调用：只传 days 时折算成区间；非 1/7/30 的天数动态生成片段
      const rawDays = Number.parseInt(String(req.query.days ?? ''), 10);
      if (Number.isFinite(rawDays) && rawDays > 0) {
        const d = Math.min(Math.max(rawDays, 1), 90);
        if (d === 1) range = 'today';
        else if (d === 7) range = '7d';
        else if (d === 30) range = '30d';
        else {
          range = `d${d}`;
          RANGE_SQL[range] = {
            ge: `CURDATE() - INTERVAL ${d} DAY`,
            lt: 'CURDATE() + INTERVAL 1 DAY',
          };
        }
      } else {
        range = 'today';
      }
    }
    const rangeSql = RANGE_SQL[range];

    const keyword = String(req.query.pipeline_id ?? '').trim();
    const rawLimit = Number.parseInt(String(req.query.limit ?? '200'), 10);
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 1000) : 200;

    // 测试套白名单过滤：
    //  - suite_ids=a,b,c：显式指定要看哪几个测试套
    //  - only_suites=1：直接用 analysis_suite 里配置的启用项（失败分析页的默认口径）
    // 本系统里「测试套」和「流水线」是同一实体（pipeline_info 一行），所以两者共用 pipeline_id。
    let suiteIds = String(req.query.suite_ids ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const onlySuites = String(req.query.only_suites ?? '') === '1';
    if (!suiteIds.length && onlySuites) {
      const analysisSuite = require('./analysis_suite');
      suiteIds = await analysisSuite.getSuiteIds(pool);
      if (!suiteIds.length) {
        // 白名单为空时不能静默退化成全量（用户会以为过滤失效），明确返回空并带说明
        return res.json({
          data: [],
          range,
          total: 0,
          scope: 'suites',
          suite_ids: [],
          message: '尚未配置需要分析的测试套',
        });
      }
    }

    // 参数顺序必须与 SQL 中 ? 的出现顺序一致：scope 在先，keyword 次之，limit 最后。
    // 时间条件用固定片段直接拼进 SQL，不占位符。
    const params = [];
    let scopeSql = '';
    let pickScopeSql = '';
    if (suiteIds.length) {
      scopeSql = ` AND p.pipeline_id IN (${suiteIds.map(() => '?').join(',')})`;
      // 把测试套过滤下推进内层候选子查询。
      // pick 子查询不带 pipeline 过滤时会退化成整表扫描：实测 case_result 12 万行要 34 秒，
      // 下推后只扫命中的约 2 万行，0.07 秒。这段 ? 在 SQL 中出现得更靠前，参数要先 push。
      pickScopeSql = ` AND pipeline_id IN (${suiteIds.map(() => '?').join(',')})`;
      params.push(...suiteIds);
      params.push(...suiteIds);
    }
    let keywordSql = '';
    if (keyword) {
      // 支持按 pipeline_id 精确/包含匹配，也顺带支持按名称搜（用户手里有时只有名字）
      keywordSql = ' AND (p.pipeline_id LIKE ? OR p.name LIKE ?)';
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
    params.push(limit);

    const [rows] = await pool.query(
      `SELECT p.pipeline_id,
              p.name AS pipeline_name,
              COALESCE(p.product, '') AS product,
              COALESCE(p.version, '') AS version,
              agg.build_id,
              COALESCE(pb.status, '') AS build_status,
              COALESCE(pb.start_time, agg.min_start) AS start_time,
              COALESCE(agg.max_end, pb.end_time) AS end_time,
              pb.build_url,
              pb.build_number,
              agg.total,
              agg.passed,
              agg.failed
       FROM (
         -- 先把「落在所选时间范围内」的构建挑出来，再回表统计整次构建的完整用例数。
         -- 不能把时间条件直接写进下面这层聚合：一次构建可能跨天（84341 从 12-21 11:45 跑到 12-22 04:22），
         -- 时间条件会把窗口之前那些用例行剔掉，总数就从 3957 变成 1108，通过率也跟着失真。
         SELECT c.pipeline_id,
                c.build_id,
                COUNT(*) AS total,
                SUM(CASE WHEN c.status = 'passed' THEN 1 ELSE 0 END) AS passed,
                SUM(CASE WHEN c.status = 'failed' THEN 1 ELSE 0 END) AS failed,
                MIN(c.start_time) AS min_start,
                MAX(c.end_time) AS max_end,
                MAX(c.id) AS last_id
         FROM ${resultTable('c')}
         JOIN (
           SELECT DISTINCT pipeline_id, build_id
           FROM ${resultTable('pick_src')}
           WHERE build_id IS NOT NULL AND build_id != ''${pickScopeSql}
             -- 与时间范围有交集即算命中：开始时间早于区间上界，且结束（或开始）时间不早于下界
             AND start_time < ${rangeSql.lt}
             AND COALESCE(end_time, start_time) >= ${rangeSql.ge}
         ) pick ON pick.pipeline_id = c.pipeline_id AND pick.build_id = c.build_id
         GROUP BY c.pipeline_id, c.build_id
       ) agg
       JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON p.pipeline_id = agg.pipeline_id
       LEFT JOIN ${buildTable('pb')} ON pb.pipeline_id = agg.pipeline_id AND pb.build_id = agg.build_id
       WHERE GREATEST(
               COALESCE(pb.start_time, agg.min_start, '1970-01-01'),
               COALESCE(agg.max_end, pb.end_time, '1970-01-01')
             ) >= ${rangeSql.ge}
         AND GREATEST(
               COALESCE(pb.start_time, agg.min_start, '1970-01-01'),
               COALESCE(agg.max_end, pb.end_time, '1970-01-01')
             ) < ${rangeSql.lt}${scopeSql}${keywordSql}
       ORDER BY GREATEST(
                  COALESCE(pb.start_time, agg.min_start, '1970-01-01'),
                  COALESCE(agg.max_end, pb.end_time, '1970-01-01')
                ) DESC,
                agg.last_id DESC
       LIMIT ?`,
      params
    );

    const data = rows.map((r) => {
      const total = Number.parseInt(r.total, 10) || 0;
      const passed = Number.parseInt(r.passed, 10) || 0;
      const failed = Number.parseInt(r.failed, 10) || 0;
      return {
        pipeline_id: r.pipeline_id == null ? '' : String(r.pipeline_id),
        pipeline_name: r.pipeline_name || '',
        product: r.product || '',
        version: r.version || '',
        build_id: r.build_id == null ? '' : String(r.build_id),
        build_number: r.build_number == null ? '' : String(r.build_number),
        build_url: r.build_url || '',
        build_status: r.build_status || '',
        start_time: r.start_time,
        end_time: r.end_time,
        total,
        passed,
        failed,
        pass_rate: total > 0 ? Math.round((passed / total) * 1000) / 10 : 0,
      };
    });

    res.json({ data, range, total: data.length, suite_ids: suiteIds, scope: suiteIds.length ? 'suites' : 'all' });
  } catch (error) {
    log.error('[recent-builds] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// 同步流水线数据
/**
 * 同步流水线数据（可被API或定时任务调用）
 * @returns {Object} 同步结果
 */
async function syncPipelines(selectedProduct = null) {
  log.info('[同步] 开始同步流水线数据...');

  // 读配置放在 try 之外：读盘失败（yaml 语法错/权限）会直接 reject，
  // 而这里被 async 路由与定时器裸调用，拒绝无人接管 → 请求挂死 / 进程级未处理拒绝。
  let configuredRules;
  try {
    const pipelineConfig = config.loadPipelineConfig() || {};
    configuredRules = pipelineConfig.pipeline_sync?.sync_rules || [
      { product: 'HCI', version: '6.12.0', paths: ['官方/20-性能', '官方/21-稳定性'] },
      { product: 'HCI', version: '6.11.3', paths: ['官方/20-性能', '官方/21-稳定性'] }
    ];
  } catch (e) {
    log.error(`[同步] 读取同步配置失败: ${e.message}`);
    return { success: false, versions: [], summary: {}, details: [], errors: [{ error: `读取同步配置失败: ${e.message}` }] };
  }

  const syncRules = configuredRules.filter(rule => !selectedProduct || canonicalProduct(rule.product || 'HCI') === selectedProduct);
  const results = {
    success: true,
    versions: syncRules.map(r => r.version),
    summary: {},
    details: [],
    errors: []
  };

  try {
    for (const rule of syncRules) {
      const version = rule.version;
      const product = rule.product || 'HCI';
      const paths = rule.paths || ['官方/20-性能', '官方/21-稳定性'];

      results.summary[version] = { fetched: 0, inserted: 0, updated: 0, failed: 0, envsAdded: 0, configsInserted: 0, configsUpdated: 0 };

      const allPipelines = [];
      for (const pathPrefix of paths) {
        try {
          const pipelines = await fetchPipelinesByPath(version, pathPrefix, product, Boolean(selectedProduct));
          allPipelines.push(...pipelines);
        } catch (fetchErr) {
          // 按产品同步（API 路径）保持原有"整体中止"行为；
          // 定时全量同步（selectedProduct=null）则记录错误并继续其它规则——
          // 记录进 results.errors 后，后面的「清理已删除流水线」会整段跳过（漏拉 ≠ 删除）。
          if (selectedProduct) throw fetchErr;
          log.error(`[同步] 拉取流水线失败 ${product}/${version}/${pathPrefix}: ${fetchErr.message}`);
          results.errors.push({
            rule: `${product}/${version}/${pathPrefix}`,
            error: fetchErr.message
          });
        }
      }

      // 拉取可靠性测试流水线（预留）
      const reliabilityPipelines = await fetchReliabilityPipelines(version);
      allPipelines.push(...reliabilityPipelines);

      results.summary[version].fetched = allPipelines.length;

      // 保存到数据库
      for (const pipeline of allPipelines) {
        try {
          // 检查是否存在
          const [existing] = await pool.query(
            'SELECT id, product FROM pipeline_info WHERE pipeline_id = ?',
            [pipeline.pipeline_id]
          );

          if (selectedProduct && existing.some(row => canonicalProduct(row.product) !== selectedProduct)) {
            throw new Error('CRH 流水线已归属其他产品');
          }
          if (existing.length > 0) {
            // 更新
            await pool.query(
              `UPDATE pipeline_info SET
                pipeline_num = ?, name = ?, version = ?, suite_type = ?,
                tester = ?, \`desc\` = ?, path = ?, catalog = ?, env_version = ?,
                cpu_type = ?, module = ?, tlx_tag = ?, feature = ?,
                update_time = NOW()
              WHERE pipeline_id = ?`,
              [
                pipeline.pipeline_num, pipeline.name, pipeline.version, pipeline.suite_type,
                pipeline.tester, pipeline.desc, pipeline.path, pipeline.catalog, pipeline.env_version,
                pipeline.cpu_type, pipeline.module, pipeline.tlx_tag, pipeline.feature,
                pipeline.pipeline_id
              ]
            );
            results.summary[version].updated++;
          } else {
            // 插入
            await pool.query(
              `INSERT INTO pipeline_info (
                pipeline_id, pipeline_num, name, product, version, suite_type,
                tester, \`desc\`, path, catalog, env_version, cpu_type, module,
                tlx_tag, feature, env_ip, status, progress, success_rate
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '待执行', 0, '0%')`,
              [
                pipeline.pipeline_id, pipeline.pipeline_num, pipeline.name, product, pipeline.version, pipeline.suite_type,
                pipeline.tester, pipeline.desc, pipeline.path, pipeline.catalog, pipeline.env_version,
                pipeline.cpu_type, pipeline.module, pipeline.tlx_tag, pipeline.feature, null
              ]
            );
            results.summary[version].inserted++;
          }

          // 同步流水线配置到 pipeline_config 表
          try {
            // 获取流水线详细配置
            const configDetail = await fetchPipelineConfig(pipeline.pipeline_id);

            // 构建配置数据（优先使用详细配置，其次使用列表数据）
            // 检测 timed_tasks 列是否存在
            let hasTimedTasksColumn = false;
            try {
              const [cols] = await pool.query(`SHOW COLUMNS FROM pipeline_config LIKE 'timed_tasks'`);
              hasTimedTasksColumn = cols.length > 0;
            } catch (e) { /* ignore */ }

            const configData = {
              pipeline_id: pipeline.pipeline_id,
              pipeline_num: configDetail?.pipeline_id || pipeline.pipeline_num,
              pipeline_name: configDetail?.name || pipeline.name,
              type: configDetail?.type || pipeline.type || 'official',
              catalog: configDetail?.build_info?.catalog || pipeline.catalog,
              description: configDetail?.desc || pipeline.desc,
              tester: configDetail?.tester || pipeline.tester,
              path: configDetail?.path || pipeline.path,
              version: configDetail?.version || pipeline.version,
              ecloud_branch: configDetail?.build_info?.ecloud_branch || pipeline.ecloud_branch,
              testclaw_branch: configDetail?.build_info?.testclaw_branch || pipeline.testclaw_branch,
              epoch_branch: configDetail?.build_info?.epoch_branch || pipeline.epoch_branch,
              testclaw_product_branch: configDetail?.build_info?.testclaw_product_branch || pipeline.testclaw_product_branch,
              testclaw_product_url: configDetail?.build_info?.testclaw_product_url || pipeline.testclaw_product_url,
              git_repo: configDetail?.build_info?.git_repo || pipeline.git_repo,
              cpu_type: configDetail?.build_info?.cpu_type || pipeline.cpu_type || 'x86',
              module: configDetail?.build_info?.module || pipeline.module,
              tlx_tag: configDetail?.tlx_tag || pipeline.tlx_tag,
              feature: configDetail?.feature || pipeline.feature,
              env_version: configDetail?.build_info?.env_version || pipeline.env_version,
              concurrency: configDetail?.build_info?.concurrency || pipeline.concurrency,
              xdist: configDetail?.build_info?.xdist || pipeline.xdist,
              run_set: configDetail?.run_set || pipeline.run_set,
              is_active: configDetail?.is_active !== undefined && configDetail?.is_active !== null
                ? (configDetail.is_active ? 1 : 0)
                : (pipeline.is_active !== undefined && pipeline.is_active !== null
                    ? (pipeline.is_active ? 1 : 0)
                    : 1)
            };
            if (hasTimedTasksColumn) {
              configData.timed_tasks = configDetail?.timed_tasks ? JSON.stringify(configDetail.timed_tasks) : null;
            }

            const [configExisting] = await pool.query(
              `SELECT id, env_ips FROM ${source(selectedProduct, 'pipeline_config')} WHERE pipeline_id = ? OR pipeline_name = ?`,
              [configData.pipeline_id, configData.pipeline_name]
            );

            if (configExisting.length > 0) {
              // 更新配置，保留已有的env_ips（手动配置的环境IP）
              const updateCols = [
                'pipeline_id = ?', 'pipeline_num = ?', 'pipeline_name = ?', 'type = ?', 'catalog = ?', 'description = ?',
                'tester = ?', 'path = ?', 'version = ?', 'ecloud_branch = ?', 'testclaw_branch = ?', 'epoch_branch = ?',
                'testclaw_product_branch = ?', 'testclaw_product_url = ?', 'git_repo = ?',
                'cpu_type = ?', 'module = ?', 'tlx_tag = ?', 'feature = ?', 'env_version = ?', 'concurrency = ?',
                'xdist = ?', 'run_set = ?', 'is_active = ?', 'sync_time = NOW()'
              ];
              const updateVals = [
                configData.pipeline_id, configData.pipeline_num, configData.pipeline_name, configData.type,
                configData.catalog, configData.description, configData.tester, configData.path, configData.version,
                configData.ecloud_branch, configData.testclaw_branch, configData.epoch_branch,
                configData.testclaw_product_branch, configData.testclaw_product_url, configData.git_repo,
                configData.cpu_type, configData.module, configData.tlx_tag, configData.feature,
                configData.env_version, configData.concurrency, configData.xdist, configData.run_set,
                configData.is_active
              ];
              if (hasTimedTasksColumn) {
                updateCols.push('timed_tasks = ?');
                updateVals.push(configData.timed_tasks);
              }
              updateVals.push(configExisting[0].id);
              await pool.query(
                `UPDATE pipeline_config SET ${updateCols.join(', ')} WHERE id = ?`,
                updateVals
              );
              results.summary[version].configsUpdated++;
            } else {
              // 插入配置
              // 注意: insertCols 与 placeholders 必须一一对应，env_ips 用字面量 "''"（保留默认空字符串）
              const insertCols = [
                'pipeline_id', 'pipeline_num', 'pipeline_name', 'type', 'env_ips',
                'catalog', 'description', 'tester', 'path', 'version',
                'ecloud_branch', 'testclaw_branch', 'epoch_branch',
                'testclaw_product_branch', 'testclaw_product_url', 'git_repo',
                'cpu_type', 'module', 'tlx_tag', 'feature',
                'env_version', 'concurrency', 'xdist', 'run_set', 'is_active', 'sync_time'
              ];
              const placeholders = [
                '?', '?', '?', '?', "''",
                '?', '?', '?', '?', '?',
                '?', '?', '?',
                '?', '?', '?',
                '?', '?', '?', '?',
                '?', '?', '?', '?', '?', 'NOW()'
              ];
              if (hasTimedTasksColumn) {
                insertCols.push('timed_tasks');
                placeholders.push('?');
              }
              const insertVals = [
                configData.pipeline_id, configData.pipeline_num, configData.pipeline_name, configData.type,
                configData.catalog, configData.description, configData.tester, configData.path, configData.version,
                configData.ecloud_branch, configData.testclaw_branch, configData.epoch_branch,
                configData.testclaw_product_branch, configData.testclaw_product_url, configData.git_repo,
                configData.cpu_type, configData.module, configData.tlx_tag, configData.feature,
                configData.env_version, configData.concurrency, configData.xdist, configData.run_set,
                configData.is_active
              ];
              if (hasTimedTasksColumn) insertVals.push(configData.timed_tasks);
              await pool.query(
                `INSERT INTO pipeline_config (${insertCols.join(', ')}) VALUES (${placeholders.join(', ')})`,
                insertVals
              );
              results.summary[version].configsInserted++;
            }
          } catch (configErr) {
            log.warn(`[同步] 流水线配置写入失败 ${pipeline.name}: ${configErr.message}`);
            results.summary[version].configsFailed = (results.summary[version].configsFailed || 0) + 1;
          }

          results.details.push({
            pipeline_id: pipeline.pipeline_id,
            name: pipeline.name,
            version: pipeline.version,
            suite_type: pipeline.suite_type,
            action: existing.length > 0 ? 'updated' : 'inserted'
          });

        } catch (err) {
          log.error(`[同步] 处理流水线 ${pipeline.pipeline_id} 失败: ${err.message}`);
          results.summary[version].failed++;
          results.errors.push({
            pipeline_id: pipeline.pipeline_id,
            name: pipeline.name,
            error: err.message
          });
        }
      }
    }

    log.info(`[同步] 同步完成: ${JSON.stringify(results.summary)}`);

      // 清理CRH中已删除的流水线：本地有但CRH本次未拉取到的
      try {
        const crhPipelineIds = new Set(results.details.map(d => d.pipeline_id));

        // 两道保护必须**无条件**生效：
        //  a) 本轮任何一条同步出错就不清理（否则“没拉到”会被误判成“CRH 已删除”）；
        //  b) 删除范围恒按 config/pipeline.yaml 的 sync_rules（产品+版本+路径前缀）约束，
        //     全量同步（selectedProduct=null）也必须有这个约束，否则会把规则外/其它产品的
        //     本地流水线连历史数据一起物理删除。syncRules 为空时 coverage 为空 → 1=0 → 一条都不删。
        if (crhPipelineIds.size > 0 && !results.errors.length) {
          // 查找本地存在但CRH不存在的流水线
          const cleanupParams = [Array.from(crhPipelineIds)];
          const coverage = [];
          for (const rule of syncRules) {
            for (const prefix of rule.paths || ['官方/20-性能','官方/21-稳定性']) {
              coverage.push('(LOWER(TRIM(product))=? AND version=? AND LEFT(path,CHAR_LENGTH(?))=?)');
              cleanupParams.push(String(rule.product || 'HCI').toLowerCase(), rule.version, prefix, prefix);
            }
          }
          const covered = ' AND (' + (coverage.join(' OR ') || '1=0') + ')';
          const [localRows] = await pool.query(
            `SELECT pipeline_id FROM ${source(selectedProduct, 'pipeline_info')} WHERE pipeline_id NOT IN (?)${covered}`,
            cleanupParams
          );

          if (localRows.length > 0) {
            const deletedIds = localRows.map(r => r.pipeline_id);
            log.info(`[同步] 发现 ${deletedIds.length} 条CRH已删除的流水线，开始清理`);

            // 删除关联数据
            const relatedTables = [
              'case_failure',
              'case_result',
              'issue_info',
              'pipeline_build',
              'pipeline_config',
              'test_scene_pipeline'
            ];
            for (const table of relatedTables) {
              try {
                const [delResult] = await pool.query(
                  `DELETE FROM ${table} WHERE pipeline_id IN (?)`,
                  [deletedIds]
                );
                if (delResult.affectedRows > 0) {
                  log.info(`[同步] 清理 ${table}: 删除 ${delResult.affectedRows} 条`);
                }
              } catch (delErr) {
                log.warn(`[同步] 清理 ${table} 失败: ${delErr.message}`);
              }
            }

            // 删除主表
            const [delInfo] = await pool.query(
              `DELETE FROM pipeline_info WHERE pipeline_id IN (?)`,
              [deletedIds]
            );
            log.info(`[同步] 清理 pipeline_info: 删除 ${delInfo.affectedRows} 条`);
            results.summary.deleted = deletedIds.length;
          } else {
            results.summary.deleted = 0;
          }
        }
      } catch (cleanErr) {
        log.error(`[同步] 清理已删除流水线失败: ${cleanErr.message}`);
        results.summary.deleted = 0;
      }

    // 有错误就不能对外报成功：原来逐条流水线失败只落 errors、success 恒为 true，
    // 调用方（定时任务/界面）拿不到任何失败信号
    if (results.errors.length) results.success = false;

    return results;

  } catch (error) {
    log.error(`[同步] 同步失败: ${error.message}`);
    results.success = false;
    results.errors.push({ error: error.message });
    return results;
  }
}

/**
 * 「默认配置」里的同步规则，按当前产品过滤。
 * 与 syncPipelines 同口径同来源，避免两处各读一套规则。
 */
function syncRulesForProduct(product) {
  const pipelineConfig = config.loadPipelineConfig() || {};
  const configuredRules = pipelineConfig.pipeline_sync?.sync_rules || [
    { product: 'HCI', version: '6.12.0', paths: ['官方/20-性能', '官方/21-稳定性'] },
    { product: 'HCI', version: '6.11.3', paths: ['官方/20-性能', '官方/21-稳定性'] }
  ];
  return configuredRules.filter(rule => !product || canonicalProduct(rule.product || 'HCI') === product);
}

/**
 * 按同步规则（产品 + 版本 + 路径前缀）取本地已同步的流水线。
 * 路径用 LEFT() 前缀比较，避开 LIKE 通配符转义。
 */
async function listLocalPipelinesByRules(rules) {
  const merged = new Map();
  for (const rule of rules) {
    const codes = aliasesFor(canonicalProduct(rule.product || 'HCI'));
    const version = String(rule.version || '').trim();
    const paths = (Array.isArray(rule.paths) ? rule.paths : []).map(p => String(p || '').trim()).filter(Boolean);
    if (!codes.length || !version || !paths.length) continue;

    const pathCond = paths.map(() => '(LEFT(path, CHAR_LENGTH(?)) = ?)').join(' OR ');
    const pathParams = [];
    for (const prefix of paths) pathParams.push(prefix, prefix);
    const [rows] = await pool.query(
      `SELECT id, pipeline_id, name, version, suite_type, path FROM pipeline_info
       WHERE LOWER(TRIM(product)) IN (${codes.map(() => '?').join(',')})
         AND version = ? AND (${pathCond})`,
      [...codes, version, ...pathParams]
    );
    for (const row of rows) {
      if (!merged.has(row.pipeline_id)) merged.set(row.pipeline_id, row);
    }
  }
  return [...merged.values()];
}

/**
 * 同步构建数据（可被API或定时任务调用）
 *
 * 两种调用方语义不同，必须分开：
 * - 页面按钮 / 详情页（默认）：按「默认配置」规则范围、窗口内**重新拉取并覆盖**，
 *   让本地内容与 CRH 对齐（用户在流水线页点「同步构建」要的就是这个）。
 * - 定时任务（`incremental: true`）：沿用生产 `runPipelineSync` 的原有行为 ——
 *   遍历全部流水线、跳过已同步的 build，只补新增。凌晨自动跑，不重复拉历史。
 *   倒流到生产时定时任务行为与改造前一致，不会变成每天全窗口重拉。
 *
 * @param {string} pipeline_id - 可选，指定流水线ID
 * @param {string} product - 产品范围
 * @param {{incremental?: boolean}} [options] - incremental=true 为定时任务的增量模式
 * @returns {Object} 同步结果
 */

// 构建同步互斥锁。
//
// 定时任务改成高频（每天多次）后，上一轮没跑完（全量增量实测近 30 分钟）时
// 下一轮又到点了：两轮并发会重复拉同一批 build、互相覆盖 case_result，
// 还会把 CRH 打到限流。这里用进程内单例锁——拿不到锁直接跳过本轮并留痕，
// 不排队：高频 cron 下排队会堆成雪崩。
//
// 用函数提升实现：syncBuildsInner 声明在下面，包装函数写在前面也能调到。
let buildSyncRunning = false;
let buildSyncStartedAt = 0;

// 页面「立即同步」的进度。
//
// 单条流水线同步实测 40~60 秒，同步 3 个已选测试套就要两三分钟，直接同步等响应
// 必被网关 60s 超时切断（用户看到 Failed to fetch，实际后端还在跑）。
// 任务主状态写入 pipeline_sync_job，进程内 Map 只作为写入期间的轻量缓存，
// 查询始终按 job_id、操作者和产品范围读取，避免不同页面互相看到进度。
const manualSyncJobs = new Map();
let manualSyncStartLock = Promise.resolve();
const manualSyncRunnerId = randomUUID();

function newManualSyncState(jobId, ids, product, actorId) {
  return {
    job_id: jobId,
    pipeline_ids: ids,
    product_code: product || null,
    actor_id: actorId,
    status: 'queued',
    running: true,
    total: ids.length,
    done: 0,
    current: '',
    currentIndex: 0,
    startedAt: 0,
    finishedAt: 0,
    errors: [],
    synced: { pipelines: 0, builds: 0, cases: 0, failures: 0 },
  };
}

function publicManualSyncState(state) {
  if (!state) return null;
  return {
    job_id: state.job_id,
    status: state.status,
    running: state.status === 'queued' || state.status === 'running',
    total: state.total,
    done: state.done,
    current: state.current,
    currentIndex: state.currentIndex,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    errors: Array.isArray(state.errors) ? state.errors.slice(0, 20) : [],
    synced: { ...(state.synced || {}) },
  };
}

function decodeJson(value, fallback) {
  if (!value) return fallback;
  try { return JSON.parse(value); } catch (_) { return fallback; }
}

function releaseManualSyncCache(jobId) {
  const timer = setTimeout(() => manualSyncJobs.delete(jobId), 30 * 60 * 1000);
  timer.unref?.();
}

async function saveManualSyncJob(state) {
  manualSyncJobs.set(state.job_id, state);
  if (!pool) throw new Error('数据库未初始化');
  await pool.query(
    `INSERT INTO pipeline_sync_job
      (job_id, runner_id, product_code, actor_id, pipeline_ids_json, status, total, done,
       current_pipeline_id, current_index, errors_json, synced_json, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [state.job_id, manualSyncRunnerId, state.product_code, state.actor_id, JSON.stringify(state.pipeline_ids), state.status,
      state.total, state.done, state.current || null, state.currentIndex,
      JSON.stringify(state.errors), JSON.stringify(state.synced),
      state.startedAt ? new Date(state.startedAt) : null, state.finishedAt ? new Date(state.finishedAt) : null]
  );
}

async function updateManualSyncJob(state) {
  manualSyncJobs.set(state.job_id, state);
  if (!pool) return;
  await pool.query(
    `UPDATE pipeline_sync_job
        SET status=?, total=?, done=?, current_pipeline_id=?, current_index=?,
            errors_json=?, synced_json=?, started_at=?, finished_at=?, heartbeat_at=UTC_TIMESTAMP(), updated_at=UTC_TIMESTAMP()
      WHERE job_id=? AND actor_id=? AND product_code <=> ?`,
    [state.status, state.total, state.done, state.current || null, state.currentIndex,
      JSON.stringify(state.errors), JSON.stringify(state.synced),
      state.startedAt ? new Date(state.startedAt) : null, state.finishedAt ? new Date(state.finishedAt) : null,
      state.job_id, state.actor_id, state.product_code]
  );
}

/** 读取指定操作者在当前产品下的手动同步进度。 */
async function getManualSyncState(jobId, actorId, product = null) {
  if (!jobId || !actorId) return null;
  if (pool) {
    const [rows] = await pool.query(
      `SELECT job_id, status, total, done, current_pipeline_id, current_index,
              errors_json, synced_json,
              UNIX_TIMESTAMP(started_at) * 1000 AS started_at_ms,
              UNIX_TIMESTAMP(finished_at) * 1000 AS finished_at_ms
         FROM pipeline_sync_job
        WHERE job_id=? AND actor_id=? AND product_code <=> ? LIMIT 1`,
      [String(jobId), String(actorId), product || null]
    );
    if (rows.length) {
      const row = rows[0];
      return publicManualSyncState({
        job_id: row.job_id,
        status: row.status,
        total: Number(row.total) || 0,
        done: Number(row.done) || 0,
        current: row.current_pipeline_id || '',
        currentIndex: Number(row.current_index) || 0,
        startedAt: Number(row.started_at_ms) || 0,
        finishedAt: Number(row.finished_at_ms) || 0,
        errors: decodeJson(row.errors_json, []),
        synced: decodeJson(row.synced_json, { pipelines: 0, builds: 0, cases: 0, failures: 0 }),
      });
    }
  }
  const cached = manualSyncJobs.get(String(jobId));
  if (!cached || cached.actor_id !== String(actorId) || (cached.product_code || null) !== (product || null)) return null;
  return publicManualSyncState(cached);
}

/**
 * 手动批量同步指定流水线的构建（失败分析页「立即同步」按钮）。
 *
 * 串行跑：单条同步要打 CRH history + group overview + 用例列表，已经很重，
 * 多条再并发只会互相抢 CRH 限流。串行还能给出准确的「第几个/共几个」。
 *
 * @param {string[]} pipelineIds - 要同步的流水线 ID 列表
 * @param {string|null} product - 产品范围
 * @returns {Promise<{started:boolean, total?:number, job_id?:string, reason?:string}>}
 */
async function startManualBuildSync(pipelineIds, product = null, actorId = 'anonymous') {
  const previous = manualSyncStartLock;
  let release;
  manualSyncStartLock = new Promise(resolve => { release = resolve; });
  await previous;
  try {
    const ids = Array.from(new Set((pipelineIds || []).map((x) => String(x || '').trim()).filter(Boolean)));
    if (ids.length === 0) {
      return { started: false, reason: 'empty_selection', total: 0 };
    }
    if (ids.length > 50) {
      return { started: false, reason: 'selection_too_large', total: ids.length };
    }
    if (!pool) throw new Error('数据库未初始化');
    const [active] = await pool.query(
      `SELECT job_id, total, done FROM pipeline_sync_job
        WHERE status IN ('queued','running')
          AND heartbeat_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE)
        ORDER BY id DESC LIMIT 1`
    );
    if (active.length) {
      return { started: false, reason: 'manual_sync_busy', total: Number(active[0].total) || 0, done: Number(active[0].done) || 0 };
    }

    const state = newManualSyncState(randomUUID(), ids, product, String(actorId));
    await saveManualSyncJob(state);

    log.info(`[构建同步] 手动同步开始，共 ${ids.length} 条流水线`);

  // 不 await：立刻把控制权还给 HTTP 处理器，进度走轮询
    (async () => {
    state.status = 'running';
    state.startedAt = Date.now();
    await updateManualSyncJob(state);
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      state.current = id;
      state.currentIndex = i + 1;
      await updateManualSyncJob(state);
      try {
        // 只拉「本地完全没有」的构建。
        // 每个用例都要单独请求一次 test_result，一个 2000+ 用例的构建重拉就是几千次
        // 串行请求（实测十几分钟跑不完）。用户点按钮要的是「刚跑完的进来」，
        // 历史 ongoing 构建的补全交给定时任务，不能卡住页面。
        const r = await syncBuilds(id, product, { incremental: true, skipUnfinished: true });
        if (r && r.skipped) {
          state.errors.push({ pipeline_id: id, error: '定时任务正在同步，本轮跳过' });
        } else if (r && r.success === false) {
          state.errors.push({ pipeline_id: id, error: (r.errors && r.errors[0] && r.errors[0].error) || '同步失败' });
        } else if (r) {
          state.synced.pipelines += 1;
          state.synced.builds += r.builds || 0;
          state.synced.cases += r.cases || 0;
          state.synced.failures += r.failures || 0;
        }
      } catch (e) {
        state.errors.push({ pipeline_id: id, error: e.message });
        log.error(`[构建同步] 手动同步流水线 ${id} 失败: ${e.message}`);
      }
      state.done = i + 1;
      await updateManualSyncJob(state);
    }
    state.status = state.errors.length ? 'failed' : 'succeeded';
    state.current = '';
    state.finishedAt = Date.now();
    await updateManualSyncJob(state);
    releaseManualSyncCache(state.job_id);
    const mins = Math.round((state.finishedAt - state.startedAt) / 60000);
    log.info(`[构建同步] 手动同步结束，用时 ${mins} 分钟，失败 ${state.errors.length} 条`);
    })().catch((e) => {
      state.status = 'failed';
      state.errors.push({ error: e.message || '后台同步异常' });
      state.current = '';
      state.finishedAt = Date.now();
      void updateManualSyncJob(state).catch(err => log.warn(`[构建同步] 保存失败任务状态失败: ${err.message}`));
      releaseManualSyncCache(state.job_id);
      log.error(`[构建同步] 手动同步异常: ${e.message}`);
    });

    return { started: true, total: ids.length, job_id: state.job_id };
  } finally {
    release();
  }
}

/** 当前是否有构建同步在跑（供健康检查/接口观察用） */
function isBuildSyncRunning() { return buildSyncRunning; }

async function syncBuilds(pipeline_id = null, product = null, options = {}) {
  if (buildSyncRunning) {
    const heldMin = Math.round((Date.now() - buildSyncStartedAt) / 60000);
    log.warn(`[构建同步] 上一轮仍在进行（已 ${heldMin} 分钟），跳过本轮`);
    return {
      success: false,
      skipped: true,
      reason: 'build_sync_busy',
      running_minutes: heldMin,
      scope: '',
      mode: options.incremental === true ? 'incremental' : 'resync',
      pipelines: 0, builds: 0, cases: 0, failures: 0, errors: [],
    };
  }
  buildSyncRunning = true;
  buildSyncStartedAt = Date.now();
  try {
    return await syncBuildsInner(pipeline_id, product, options);
  } finally {
    buildSyncRunning = false;
    buildSyncStartedAt = 0;
  }
}

async function syncBuildsInner(pipeline_id = null, product = null, options = {}) {
  const incremental = options.incremental === true;
  // skipUnfinished：连「本地已有但还没跑完」的构建也跳过，只拉真正新的。
  // 手动同步用它，保证点一下按钮是分钟级而不是十几分钟；定时任务不传，慢慢补全。
  const skipUnfinished = options.skipUnfinished === true;
  const modeLabel = incremental ? '增量（定时任务）' : '重拉覆盖';
  log.info(`[构建同步] 开始同步构建任务和失败用例... ${pipeline_id ? '流水线: ' + pipeline_id : '批量'}，模式: ${modeLabel}`);
  const results = { success: true, scope: '', mode: incremental ? 'incremental' : 'resync', pipelines: 0, builds: 0, cases: 0, failures: 0, errors: [] };

  try {
    let pipelines;
    if (pipeline_id) {
      // 详情页单条同步：用户明确要看这一条，不受同步规则限制
      const [rows] = await pool.query(
        `SELECT id, pipeline_id, name, version, suite_type, path FROM ${source(product, 'pipeline_info', 'p')} WHERE pipeline_id = ?`,
        [pipeline_id]
      );
      pipelines = rows;
      results.scope = 'single';
    } else if (incremental) {
      // 定时任务：与生产 runPipelineSync 一致，遍历全部流水线（不做规则过滤）
      const [rows] = await pool.query(
        `SELECT id, pipeline_id, name, version, suite_type, path FROM ${source(product, 'pipeline_info', 'p')}`
      );
      pipelines = rows;
      results.scope = 'all';
      log.info(`[构建同步] 增量模式下待处理流水线 ${pipelines.length} 条`);
    } else {
      // 批量重拉：只处理「默认配置」里当前产品规则覆盖到的流水线
      const rules = syncRulesForProduct(product);
      if (rules.length === 0) {
        const message = `当前产品（${product || '全部'}）没有配置同步规则，请在「默认配置」里添加版本与路径`;
        log.warn(`[构建同步] ${message}`);
        results.success = false;
        results.scope = 'empty';
        results.errors.push({ error: message });
        return results;
      }
      pipelines = await listLocalPipelinesByRules(rules);
      results.scope = `${rules.length} 条规则`;
      log.info(`[构建同步] 按同步配置 ${rules.length} 条规则匹配到本地流水线 ${pipelines.length} 条`);
    }

    // 重拉窗口内全部构建是重活（每条流水线几十个 build、每个 build 再拉用例与结果），
    // 单条串行实测约 40~60 秒；这里按流水线做有界并发，避免全量重拉把总时长拖到小时级。
    const syncConfig = config.loadPipelineConfig() || {};
    const concurrency = Math.max(1, parseInt(syncConfig.pipeline_sync?.build_sync_concurrency, 10) || 4);
    log.info(`[构建同步] 并发度 ${concurrency}，待处理流水线 ${pipelines.length} 条`);

    const syncOnePipeline = async (pipeline) => {
      try {
        // 同步构建窗口：从配置读取（默认 3 天），只同步最近 N 天的构建
        // 重拉模式每次都重新拉取并覆盖本地；增量模式（定时任务）跳过已有 build
        const pipelineConfig = config.loadPipelineConfig() || {};
        const buildHistoryDays = parseInt(pipelineConfig.pipeline_sync?.build_history_days, 10) || 3;
        const cutoffTime = new Date(Date.now() - buildHistoryDays * 24 * 3600 * 1000);
        log.info(`[构建同步] 流水线 ${pipeline.name} 同步窗口: 最近 ${buildHistoryDays} 天（截止 ${cutoffTime.toISOString()}）`);

        // 增量去重要区分「已终态」和「还没跑完」：
        // 上次同步时构建还是 ongoing，本地只留了半截用例，之后增量一直跳过它，
        // 结果就是这条构建永远停在 ongoing、用例永远补不齐（线上 84341 就是这个症状）。
        // 所以只有 status 已经是终态的才跳过，ongoing/breakoff 每轮都重拉一次。
        const [existingBuilds] = await pool.query(
          `SELECT build_id, status FROM ${source(product, 'pipeline_build')} WHERE pipeline_id = ?`,
          [pipeline.pipeline_id]
        );
        // 增量模式才用于去重；重拉模式只用来判断「新增构建数」不虚高
        const FINAL_BUILD_STATUS = new Set(['success', 'fail', 'canceled', 'cancelled', 'aborted']);
        const existingBuildIds = new Set(
          existingBuilds.filter((b) => skipUnfinished
            ? true
            : FINAL_BUILD_STATUS.has(String(b.status || '').toLowerCase()))
            .map((b) => b.build_id)
        );
        // 「本地见过这条构建」的完整集合，仅用于统计新增数（不能拿它做跳过判断）
        const seenBuildIds = new Set(existingBuilds.map((b) => b.build_id));
        log.info(`[构建同步] 流水线 ${pipeline.name} 本地已有 ${existingBuilds.length} 个 build（${incremental ? '增量，跳过已同步' : '按窗口重拉覆盖'}）`);

        // 循环分页拉取 CRH history，每页 20 条
        // CRH history 接口按时间倒序返回，遇到 build.created_at < cutoffTime 停止
        const PAGE_SIZE = 20;
        const MAX_PAGES = 50; // 安全上限：50 页 × 20 = 1000 条，避免异常数据导致死循环
        let page = 1;
        let allBuilds = [];
        let reachedCutoff = false;

        while (page <= MAX_PAGES && !reachedCutoff) {
          const historyPath = `/kong/ci_man/v1/tlx/${pipeline.pipeline_id}/history?page=${page}&limit=${PAGE_SIZE}`;
          const historyResult = await crhRequest(historyPath);

          if (historyResult.status !== 200 || !historyResult.data?.data) {
            results.errors.push({ pipeline: pipeline.name, error: `CRH 构建历史查询失败（HTTP ${historyResult.status || 'unknown'}）` });
            break;
          }
          if (historyResult.data.code !== 200) {
            // ObjectId 错误等：流水线无构建记录
            if (historyResult.data.message && historyResult.data.message.includes('ObjectId')) {
              break;
            }
            results.errors.push({ pipeline: pipeline.name, error: historyResult.data.message || 'CRH 构建历史返回失败' });
            break;
          }

          const pageBuilds = Array.isArray(historyResult.data.data) ? historyResult.data.data : null;
          if (!pageBuilds || pageBuilds.length === 0) break;

          // 检查每条 build 的 created_at 是否在窗口内
          for (const build of pageBuilds) {
            let createdAt = null;
            if (build.created_at) {
              // created_at 可能是 ISO 字符串或秒级时间戳
              const num = Number(build.created_at);
              createdAt = Number.isFinite(num) && num > 1e9
                ? new Date(num * 1000)
                : new Date(build.created_at);
            } else if (build.start_time) {
              const num = Number(build.start_time);
              createdAt = Number.isFinite(num) && num > 1e9
                ? new Date(num * 1000)
                : new Date(build.start_time);
            }
            // 早于 cutoffTime → 跳过，并标记停止分页（CRH 按时间倒序，后续都是更早的）
            if (createdAt && createdAt < cutoffTime) {
              reachedCutoff = true;
              break;
            }
            allBuilds.push(build);
          }

          // 当前页数据不足 PAGE_SIZE，说明已是最后一页
          if (pageBuilds.length < PAGE_SIZE) break;
          page++;
        }

        log.info(`[构建同步] 流水线 ${pipeline.name} 窗口内构建记录 ${allBuilds.length} 条${reachedCutoff ? '（已到时间窗口边界）' : ''}`);

        if (allBuilds.length === 0) {
          results.pipelines++;
          return;
        }
        results.pipelines++;

        for (const build of allBuilds) {
          try {
            const groupId = build.group_id;
            if (!groupId) {
              log.info(`[构建同步] 跳过: build 无 group_id`);
              continue;
            }

            // 获取 build_id 后判断是否已同步过，已同步的跳过（增量去重）
            // 注：build_id 需要从 group overview 拿（tasks[0].build_id），所以这里先发请求
            // 后续若 CRH history 接口直接返回 build_id，可以提前判断避免无效请求

            // 获取任务组详情（group_id 是字符串，需要 URL 编码）
            const encodedGroupId = encodeURIComponent(groupId);
            const groupPath = `/kong/build_man/v1/task/group/${encodedGroupId}/overview?taskGroupId=${encodedGroupId}&owner=&related_to_me=false&name=`;
            const groupResult = await crhRequest(groupPath);

            if (groupResult.status === 403) {
              const errorMsg = groupResult.data?.message || groupResult.data?.error || '权限不足';
              log.warn(`[构建同步] groupResult 403错误: ${errorMsg}, groupId=${groupId}`);
              results.errors.push({ pipeline: pipeline.name, build_id: build.build_id || '', error: `构建任务组无权访问：${errorMsg}` });
              continue;
            }

            if (groupResult.status !== 200 || !groupResult.data) {
              log.info(`[构建同步] 跳过: groupResult 失败, status=${groupResult.status}`);
              results.errors.push({ pipeline: pipeline.name, build_id: build.build_id || '', error: `构建任务组查询失败（HTTP ${groupResult.status || 'unknown'}）` });
              continue;
            }

            // CRH API返回结构: { code, success, data: { placeholder_task_efficiency: [...] } }
            // crhRequest 解析为: { status, data: { code, success, data: { placeholder_task_efficiency } } }
            const groupData = groupResult.data.data || groupResult.data;
            const tasks = groupData.placeholder_task_efficiency?.[0]?.tasks || [];
            if (tasks.length === 0) {
              log.info(`[构建同步] 跳过: tasks 为空`);
              continue;
            }

            const buildId = tasks[0]?.build_id;
            if (!buildId) {
              log.info(`[构建同步] 跳过: buildId 为空`);
              continue;
            }

            // 增量模式（定时任务）：已同步过的 build 直接跳过，避免重复拉用例与结果
            if (incremental && existingBuildIds.has(buildId)) {
              continue;
            }
            // 重拉模式不做跳过：窗口内每次都重新拉取，靠下面的 upsert 覆盖本地。
            // 本地已有该 build 时只有「新增构建数」不再计数，避免统计虚高。
            const isNewBuildRecord = !seenBuildIds.has(buildId);

            // 保存构建记录
            // 解析中文时长字符串为秒数，如 "3小时30分钟10秒" → 12610
            let durationSeconds = null;
            const durationStr = build.last_cost_seconds || build.duration || '';
            if (typeof durationStr === 'string' && durationStr.trim()) {
              const hours = (durationStr.match(/(\d+)小时/) || [0, 0])[1];
              const minutes = (durationStr.match(/(\d+)分钟/) || [0, 0])[1];
              const seconds = (durationStr.match(/(\d+)秒/) || [0, 0])[1];
              if (hours || minutes || seconds) {
                durationSeconds = (parseInt(hours) || 0) * 3600 + (parseInt(minutes) || 0) * 60 + (parseInt(seconds) || 0);
              }
            } else if (typeof durationStr === 'number') {
              durationSeconds = durationStr;
            }

            const buildData = {
              pipeline_id: pipeline.pipeline_id,
              build_id: buildId,
              group_id: groupId,
              build_number: build.build_id || build.pipeline_id || '',
              status: build.last_status || build.status || '',
              start_time: build.created_at || (build.start_time ? new Date(build.start_time * 1000) : null),
              end_time: build.update_time || (build.end_time ? new Date(build.end_time * 1000) : null),
              duration: durationSeconds,
              build_url: `https://crh.sangfor.com/#/ares/test-manage/test-task/report/case-report/?id=${buildId}`
            };

            await pool.query(
              `INSERT INTO pipeline_build (pipeline_id, build_id, group_id, build_number, status, start_time, end_time, duration, build_url)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON DUPLICATE KEY UPDATE
                 group_id=VALUES(group_id),
                 build_number=IFNULL(VALUES(build_number), build_number),
                 status=VALUES(status),
                 start_time=IFNULL(VALUES(start_time), start_time),
                 end_time=VALUES(end_time),
                 duration=VALUES(duration),
                 build_url=VALUES(build_url)`,
              [buildData.pipeline_id, buildData.build_id, buildData.group_id, buildData.build_number,
               buildData.status, buildData.start_time, buildData.end_time, buildData.duration, buildData.build_url]
            );
            if (isNewBuildRecord) results.builds++;

            // 获取构建用例详情
            const casesPath = '/kong/build_man/v1/task/group/cases';
            const casesBody = { object_id: buildId, case_base_info: { id_list: [], layer_list: [], level_list: [], tag: [], x_feature: [] }, type: 'features' };
            const casesResult = await crhRequest(casesPath, 'POST', casesBody);

            if (casesResult.status !== 200 || !casesResult.data?.data) {
              results.errors.push({ pipeline: pipeline.name, build_id: buildId, error: `构建用例查询失败（HTTP ${casesResult.status || 'unknown'}）` });
              continue;
            }

            const testCases = casesResult.data.data;
            if (!Array.isArray(testCases) || testCases.length === 0) continue;

            for (const testCase of testCases) {
              const caseId = testCase.id;
              const rawName = testCase.name || caseId;

              let startTime = testCase.start_time ? new Date(testCase.start_time) : null;
              let endTime = testCase.end_time ? new Date(testCase.end_time) : null;

              const isFailed = testCase.test_result === 'auto_failed';
              const status = isFailed ? 'failed' : 'passed';

              // 所有用例统一从test_result接口获取真实数据
              const resultPath = `/kong/build_man/v1/task/${caseId}/test_result`;
              const caseResultResp = await crhRequest(resultPath);

              let realCaseName = rawName;
              let envInfo = '';
              let failureReason = null;
              let crhCaseResult = null;

              if (caseResultResp.status === 200 && caseResultResp.data?.data) {
                const caseData = caseResultResp.data.data;
                const caseExecuteDetail = caseData.case_execute_detail;
                // 从cluster_infos获取真实的执行环境IP
                if (caseExecuteDetail?.cluster_infos && Array.isArray(caseExecuteDetail.cluster_infos) && caseExecuteDetail.cluster_infos.length > 0) {
                  envInfo = caseExecuteDetail.cluster_infos[0].cluster_ip || '';
                }
                // 获取开始时间和结束时间
                if (caseData.start_time) {
                  startTime = new Date(caseData.start_time);
                }
                if (caseData.end_time) {
                  endTime = new Date(caseData.end_time);
                }
                // 失败用例获取失败原因
                if (isFailed && caseExecuteDetail?.statusDetails?.message) {
                  failureReason = caseExecuteDetail.statusDetails.message;
                }
                // CRH 标记字段回填
                crhCaseResult = {
                  test_result: caseData.test_result || null,
                  test_result_detail: caseData.test_result_detail || null,
                  handle_result: caseData.handle_result || null,
                  result_desc: caseData.result_desc || null
                };
              }

              // 截断过长的字段，防止数据库写入失败
              // real_case_name/case_name: varchar(256), env_info: varchar(128), failure_reason: text(无限制)
              realCaseName = realCaseName.substring(0, 256);
              envInfo = envInfo.substring(0, 128);
              const caseNameTruncated = rawName.substring(0, 256);

              try {
                await pool.query(
                  `INSERT INTO case_result (pipeline_id, build_id, case_id, case_name, real_case_name, env_info, status, failure_reason, build_url, start_time, end_time, execute_time)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
                   ON DUPLICATE KEY UPDATE status=VALUES(status), case_name=VALUES(case_name), real_case_name=VALUES(real_case_name), env_info=VALUES(env_info), failure_reason=VALUES(failure_reason), build_url=VALUES(build_url), start_time=VALUES(start_time), end_time=VALUES(end_time)`,
                  [pipeline.pipeline_id, buildId, caseId, caseNameTruncated, realCaseName, envInfo, status, failureReason || null, buildData.build_url, startTime, endTime]
                );
                results.cases++;
              } catch (e) {
                log.error(`[构建同步] 存储用例失败: ${e.message}`);
                results.errors.push({ pipeline: pipeline.name, build_id: buildId, case_id: caseId, error: `存储用例失败：${e.message}` });
              }

              // 处理失败用例
              if (isFailed && failureReason) {

                const reasonKey = failureReason.substring(0, 500);
                // CRH 标记字段
                const crhTr = crhCaseResult?.test_result || 'auto_failed';
                const crhTrd = crhCaseResult?.test_result_detail ? JSON.stringify(crhCaseResult.test_result_detail) : null;
                const crhHr = crhCaseResult?.handle_result || 'unhandle';
                const crhRd = crhCaseResult?.result_desc || null;

                // 查找现有记录，基于pipeline_id和case_id匹配
                const [existing] = await pool.query(
                  'SELECT id, failure_count, build_urls, env_infos, case_duplicate_id FROM case_failure WHERE pipeline_id = ? AND case_id = ?',
                  [pipeline.pipeline_id, caseId]
                );

                if (existing.length > 0) {
                  // build_urls 是历史 JSON 列，脏值直接 JSON.parse 会抛，进而跳过本条 build 的剩余用例
                  let existingUrls = [];
                  try {
                    existingUrls = existing[0].build_urls ? JSON.parse(existing[0].build_urls) : [];
                  } catch (_) {
                    existingUrls = [];
                  }
                  if (!Array.isArray(existingUrls)) existingUrls = [];
                  const isNewBuild = !existingUrls.includes(buildData.build_url);
                  if (isNewBuild) {
                    existingUrls.push(buildData.build_url);
                  }
                  // 更新环境信息列表
                  let envInfos = existing[0].env_infos ? existing[0].env_infos.split(',') : [];
                  if (envInfo && !envInfos.includes(envInfo)) {
                    envInfos.push(envInfo);
                  }
                  // case_duplicate_id 追加模式（JSON 数组去重）
                  let dupIds = [];
                  try { dupIds = existing[0].case_duplicate_id ? JSON.parse(existing[0].case_duplicate_id) : []; } catch(e) { dupIds = []; }
                  if (!dupIds.includes(caseId)) dupIds.push(caseId);
                  // 覆盖更新用例名和失败原因，同时回填 CRH 标记
                  // failure_count 只在新 build_id 出现时 +1，避免同一 build 反复同步导致虚高
                  // last_occurrence 取最大值，记录最近一次真实失败时间（来自 case_result.start_time）
                  // 注意：handle_result / test_result / test_result_detail / result_desc 是本地分类字段，
                  // 系统设置 sync_failure_to_crh=false 时 CRH 同步过来不更新这些字段，保留本地人工标注值
                  await pool.query(
                    'UPDATE case_failure SET real_case_name = ?, failure_reason = ?, env_info = ?, env_infos = ?, failure_count = failure_count + ?, build_urls = ?, case_duplicate_id = ?, last_occurrence = GREATEST(IFNULL(last_occurrence, ?), ?) WHERE id = ?',
                    [realCaseName, reasonKey, envInfo, envInfos.join(','), isNewBuild ? 1 : 0, JSON.stringify(existingUrls), JSON.stringify(dupIds), startTime, startTime, existing[0].id]
                  );
                } else {
                  // 新增失败记录：分类字段使用本地默认值，不写 CRH 拉的 handle_result/test_result 等
                  // （系统设置 sync_failure_to_crh=false 时，CRH 同步过来不更新本地分类，保留本地人工标注）
                  // last_occurrence 记录最近一次真实失败时间（来自 case_result.start_time，前端展示/过滤都用这个）
                  await pool.query(
                    `INSERT INTO case_failure (pipeline_id, case_id, case_name, real_case_name, env_info, env_infos, failure_reason, failure_count, build_urls, case_duplicate_id, test_result, test_result_detail, handle_result, result_desc, last_occurrence)
                     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'auto_failed', NULL, 'unhandle', NULL, ?)`,
                    [pipeline.pipeline_id, caseId, caseNameTruncated, realCaseName, envInfo, envInfo, reasonKey, JSON.stringify([buildData.build_url]), JSON.stringify([caseId]), startTime]
                  );
                  results.failures++;
                }
              }
            }
          } catch (e) {
            log.error(`[构建同步] 处理构建失败: ${e.message}`);
            results.errors.push({ pipeline: pipeline.name, build_id: build.build_id || '', error: e.message });
          }
        }
      } catch (e) {
        results.errors.push({ pipeline: pipeline.name, error: e.message });
      }
    };

    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, pipelines.length) }, async () => {
      while (cursor < pipelines.length) {
        await syncOnePipeline(pipelines[cursor++]);
      }
    });
    await Promise.all(workers);

    log.info(`[构建同步] 完成: pipelines=${results.pipelines}, builds=${results.builds}, cases=${results.cases}, failures=${results.failures}`);
    // 逐条流水线失败只落 errors、从不翻 success，导致定时任务永远认为“同步成功”。
    // 有错误就必须报失败，否则调用方拿不到任何信号。
    if (results.errors.length) results.success = false;
    return results;
  } catch (error) {
    log.error('[构建同步] 失败:', error);
    results.errors.push({ error: error.message });
    results.success = false;
    return results;
  }
}

// ==================== API路由 ====================

router.post('/api/pipelines/sync', async (req, res) => {
  const results = await syncPipelines(req.productCode);
  if (!results.success) {
    res.status(500).json(results);
  } else {
    res.json(results);
  }
});

/**
 * 查询 CRH 可用执行机列表
 * 转发 CRH /kong/ci_man/v1/api/cicd/node/select?paginate=false&label_name={label}
 * 返回结构：{ data: [{ label, node: [{ name, occupancy_status, operating_system }], total }] }
 * 前端用 label 字段做执行机下拉
 */
router.get('/api/pipelines/executors', async (req, res) => {
  try {
    const label = (req.query.label || '稳定性').trim();
    const userIpdToken = req.headers['x-crh-token'] || '';
    const userAuth = req.headers['x-crh-auth'] || '';
    const crhConfig = config.loadCrhConfig();
    const headers = {
      'Authorization': userAuth || crhConfig.authorization || '',
      'ipd_token': userIpdToken || crhConfig.ipd_token || '',
      'Accept': '*/*'
    };
    if (crhConfig.user_id) headers['user-id'] = String(crhConfig.user_id);

    const path = `/kong/ci_man/v1/api/cicd/node/select?paginate=false&label_name=${encodeURIComponent(label)}`;
    const result = await crhReq('https://crh.sangfor.com', { path, method: 'GET', headers });
    if (result.status === 200 && result.data?.code === 200 && result.data?.success) {
      res.json({ success: true, data: result.data.data || [] });
    } else {
      log.warn(`[执行机列表] 查询失败 label=${label} status=${result.status} msg=${result.data?.message || ''}`);
      res.status(502).json({ success: false, error: result.data?.message || `CRH 查询失败 (HTTP ${result.status})` });
    }
  } catch (e) {
    log.error('[执行机列表] 接口异常:', e.message);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/api/pipelines/sync-builds', async (req, res) => {
  const { pipeline_id } = req.body;
  const results = await syncBuilds(pipeline_id, req.productCode);
  res.json(results);
});

// 手动批量同步：失败分析页「立即同步」按钮。
// 只同步用户勾选的测试套（流水线），不跑全量——页面要的就是「我选的这几条」立刻有数。
// 后台异步执行，立即返回；进度用 GET /api/pipelines/sync-builds-progress 轮询。
router.post('/api/pipelines/sync-builds-batch', async (req, res) => {
  try {
    const ids = Array.isArray(req.body?.pipeline_ids) ? req.body.pipeline_ids : [];
    const r = await startManualBuildSync(ids, req.productCode, req.platformActor?.id || 'anonymous');
    if (!r.started) {
      return res.status(409).json({
        success: false, started: false, reason: r.reason, total: r.total || 0, done: r.done || 0,
        error: r.reason === 'empty_selection' ? '请先勾选至少一个测试套'
          : r.reason === 'selection_too_large' ? '一次最多同步 50 个测试套'
            : '已有手动同步在进行中，请等待完成',
      });
    }
    res.json({ success: true, started: true, total: r.total, job_id: r.job_id });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 手动同步进度（页面轮询用）
router.get('/api/pipelines/sync-builds-progress', async (req, res) => {
  try {
    const jobId = String(req.query.job_id || '').trim();
    const state = await getManualSyncState(jobId, req.platformActor?.id, req.productCode);
    if (!state) return res.status(404).json({ success: false, error: '同步任务不存在或已无权访问' });
    res.json({ success: true, data: state });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// 从CI系统拉取指定路径的流水线
async function fetchPipelinesByPath(version, pathPrefix, product = 'HCI', requireComplete = false) {
  const PAGE_SIZE = 500;
  let allPipelines = [];
  let page = 1;
  let hasMore = true;

  while (hasMore) {
    const queryString = [
      `page=${page}`,
      `limit=${PAGE_SIZE}`,
      `tlx=`,
      `tester=`,
      `type=official`,
      `name=`,
      `is_active=`,
      `sort_by=name`,
      `order=desc`,
      `refresh=true`,
      `product=${product}`,
      `version=${version}`
    ].join('&');

    const pageResult = await crhRequest(`/kong/ci_man/v1/tlx/pipelines/list?${queryString}`);

    const reqOk = pageResult.status === 200 && pageResult.data?.code === 200 && pageResult.data?.success;
    if (requireComplete && !reqOk) {
      throw new Error('获取当前产品流水线失败，本次同步中止');
    }
    const fetchedPipelines = reqOk ? (pageResult.data?.data?.data || []) : [];
    const total = pageResult.data?.count || 0;

    if (!reqOk) {
      // 拉取失败必须可感知。原来只在 status!==200 时打日志并当成空结果，
      // 而"空结果"会被后面的「清理 CRH 已删除流水线」当成"这批都删了"，
      // 连同 case_failure / pipeline_build 等历史数据一起物理删除。
      // 注意 status=200 但 code!=200（CRH 返回业务错误）同样落在 !reqOk 里。
      const fetchErrMsg = pageResult.data?.message || ('HTTP ' + pageResult.status);
      log.error(`[同步] 获取流水线列表失败(page=${page}): ${fetchErrMsg}`);
      throw new Error(`获取流水线列表失败(page=${page}): ${fetchErrMsg}`);
    }

    allPipelines = allPipelines.concat(fetchedPipelines);

    if (fetchedPipelines.length < PAGE_SIZE || allPipelines.length >= total) {
      hasMore = false;
    } else {
      page++;
    }
  }

  // 过滤指定路径的流水线
  const filtered = allPipelines.filter(p =>
    p.path && p.path.startsWith(pathPrefix)
  ).map(p => ({
    pipeline_id: p.id,
    pipeline_num: p.pipeline_id || null,
    name: p.name,
    version: p.version || version,
    suite_type: getSuiteTypeFromPath(p.path),
    tester: p.tester || null,
    desc: p.desc || null,
    path: p.path || null,
    type: p.type || 'official',
    catalog: p.build_info?.catalog || null,
    env_version: p.build_info?.env_version || null,
    cpu_type: p.build_info?.cpu_type || null,
    module: p.build_info?.module || null,
    tlx_tag: p.tlx_tag || null,
    feature: p.feature || null,
    ecloud_branch: p.build_info?.ecloud_branch || null,
    testclaw_branch: p.build_info?.testclaw_branch || null,
    epoch_branch: p.build_info?.epoch_branch || null,
    concurrency: p.build_info?.concurrency || null,
    xdist: p.build_info?.xdist || null,
    run_set: p.run_set || null,
    is_active: p.is_active ? 1 : 0
  }));

  log.info(`[同步] ${version} ${pathPrefix}: 获取 ${filtered.length} 条流水线 (总拉取 ${allPipelines.length} 条)`);
  return filtered;
}

// 获取单个流水线的详细配置
async function fetchPipelineConfig(pipelineId) {
  const result = await crhRequest(`/kong/ci_man/v1/tlx/pipeline/${pipelineId}/config?edit=false`);
  if (result.status === 200 && result.data?.code === 200 && result.data?.success) {
    return result.data.data;
  }
  return null;
}

// CRH timed_tasks 同步+save 成功后，从 CRH 拉一次最新 config（不带 edit lock），
// 把 timed_tasks 回写本地 pipeline_config.timed_tasks，保证本地与 CRH 100% 一致
// （含真实 id / creator / update_at 等字段，避免存前端提交的简化版破坏前端展示）
async function syncTimedTasksToLocal(pipeline_id) {
  try {
    const latestCfg = await fetchPipelineConfig(pipeline_id);
    if (!latestCfg) {
      log.warn(`[定时任务回写] 拉取最新 config 失败 pipeline_id=${pipeline_id}`);
      return false;
    }
    const latestTasks = Array.isArray(latestCfg.timed_tasks) ? latestCfg.timed_tasks : [];
    // MySQL JSON 列接受字符串或对象；统一存字符串避免驱动差异
    const tasksJson = JSON.stringify(latestTasks);
    // 检查列存在性（与 batch-edit 同款防御）
    let hasCol = false;
    try {
      const [cols] = await pool.query(`SHOW COLUMNS FROM pipeline_config LIKE 'timed_tasks'`);
      hasCol = cols.length > 0;
    } catch (e) { /* ignore */ }
    if (!hasCol) {
      log.warn(`[定时任务回写] pipeline_config.timed_tasks 列不存在，跳过 pipeline_id=${pipeline_id}`);
      return false;
    }
    // pipeline_id 不是 UNIQUE 索引（仅 idx_pipeline_id 普通索引），不能用 ON DUPLICATE KEY UPDATE
    // 改成先 UPDATE，未命中再 INSERT；并用子查询避免重复 pipeline_id 多行时被命中
    const [updRes] = await pool.query(
      'UPDATE pipeline_config SET timed_tasks = ?, update_time = NOW() WHERE pipeline_id = ?',
      [tasksJson, pipeline_id]
    );
    if (updRes.affectedRows === 0) {
      await pool.query(
        'INSERT INTO pipeline_config (pipeline_id, timed_tasks, update_time) VALUES (?, ?, NOW())',
        [pipeline_id, tasksJson]
      );
    }
    log.info(`[定时任务回写] pipeline_config.timed_tasks 已同步 pipeline_id=${pipeline_id} tasks=${latestTasks.length}`);
    return true;
  } catch (err) {
    log.warn(`[定时任务回写] 失败 pipeline_id=${pipeline_id} err=${err.message}`);
    return false;
  }
}

// 从path推断suite_type
function getSuiteTypeFromPath(path) {
  if (!path) return 'performance';
  if (path.includes('/20-性能') || path.includes('/20-性能')) return 'performance';
  if (path.includes('/21-稳定性')) return 'stability';
  if (path.includes('/23-可靠性')) return 'reliability';
  return 'performance';
}

// 获取可靠性测试流水线（预留接口）
async function fetchReliabilityPipelines(version) {
  // TODO: 后续实现可靠性测试流水线拉取
  return [];
}

// 创建测试套
router.post('/api/pipelines', async (req, res) => {
  try {
    const data = req.body;
    const [result] = await pool.query(
      `INSERT INTO pipeline_info (pipeline_id, pipeline_num, name, product, version, suite_type, tester, path, env_version, cpu_type, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '待执行')`,
      [data.pipeline_id, data.pipeline_num, data.name, data.product || 'HCI', data.version, data.suite_type, data.tester, data.path, data.env_version, data.cpu_type]
    );
    res.json({ success: true, id: result.insertId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ============================================================
// 参数化路由（:id 或 :pipeline_id）
// ============================================================

// 获取测试套详情（支持 id 或 pipeline_id）
router.get('/api/pipelines/:id', async (req, res, next) => {
  if (req.params.id === 'available') return next();
  try {
    const { id } = req.params;
    const [rows] = await pool.query(
      `SELECT p.*,
        c.type as config_type,
        c.ecloud_branch,
        c.testclaw_branch,
        c.epoch_branch,
        c.testclaw_product_branch,
        c.testclaw_product_url,
        c.git_repo,
        c.concurrency,
        c.xdist,
        c.run_set,
        c.is_active,
        c.catalog as config_catalog,
        c.cpu_type as config_cpu_type,
        c.tlx_tag as config_tlx_tag,
        c.env_version as config_env_version,
        c.description as config_description
       FROM ${source(req.productCode, 'pipeline_info', 'p')}
       LEFT JOIN ${source(req.productCode, 'pipeline_config', 'c')} ON p.pipeline_id = c.pipeline_id
       WHERE ${/^\d+$/.test(id) ? 'p.id = ? OR p.pipeline_id = ?' : 'p.pipeline_id = ?'}
       LIMIT 1`,
      /^\d+$/.test(id) ? [id, id] : [id]
    );
    if (rows.length === 0) {
      return res.status(404).json({ error: '测试套不存在' });
    }
    res.json(rows[0]);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 查询某条流水线在 CRH 持久化的现有 timed_tasks（带真实 id）
// 用于前端提交批量编辑前匹配 id，避免"全删全加"导致 CRH 报"流水线被禁用或被删除"
router.get('/api/pipelines/:id/crh-timed-tasks', async (req, res) => {
  try {
    const { id } = req.params;
    // id 既可能是 pipeline_info 自增主键（纯数字），也可能是 CRH pipeline_id（24 位 hex）
    // 必须按形态分发查询：CRH id 传入时若用 `WHERE id = ?`，MySQL 会把 hex 字符串隐式转成
    // 数字（截取前导数字），命中错误的记录。例如 '68d4a513ec38958cdb9bde23' 被截成 68，
    // 命中 id=68 的别的流水线，导致返回错误的 pipeline_id。
    let crhPipelineId = id;
    try {
      const isNumericId = /^\d+$/.test(id);
      const sql = isNumericId
        ? `SELECT pipeline_id FROM ${source(req.productCode, 'pipeline_info')} WHERE id = ? OR pipeline_id = ? LIMIT 1`
        : `SELECT pipeline_id FROM ${source(req.productCode, 'pipeline_info')} WHERE pipeline_id = ? LIMIT 1`;
      const params = isNumericId ? [id, id] : [id];
      const [rows] = await pool.query(sql, params);
      if (rows.length > 0 && rows[0].pipeline_id) {
        crhPipelineId = rows[0].pipeline_id;
      }
    } catch (e) { /* 走默认 id */ }

    const cfg = await fetchPipelineConfig(crhPipelineId);
    if (!cfg) {
      return res.status(404).json({ error: 'CRH 流水线配置不存在或不可达', pipeline_id: crhPipelineId });
    }
    const timedTasks = Array.isArray(cfg.timed_tasks) ? cfg.timed_tasks : [];
    res.json({ pipeline_id: crhPipelineId, timed_tasks: timedTasks });
  } catch (error) {
    log.error(`[CRH定时任务查询] pipeline_id=${id} 失败: ${error.message}`);
    res.status(500).json({ error: error.message });
  }
});

// 更新测试套（本地DB + 同步CRH）
router.put('/api/pipelines/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const data = req.body;
    const { pipeline_id, sync_to_crh = true, ...updateFields } = data;

    // 1. 更新本地数据库
    if (Object.keys(updateFields).length > 0) {
      const fields = [];
      const values = [];
      for (const [key, value] of Object.entries(updateFields)) {
        if (['name', 'version', 'suite_type', 'tester', 'path', 'catalog', 'desc', 'env_version', 'cpu_type', 'module'].includes(key)) {
          fields.push(`${key} = ?`);
          values.push(value);
        }
      }
      if (fields.length > 0) {
        fields.push('update_time = NOW()');
        values.push(id);
        await pool.query(
          `UPDATE pipeline_info SET ${fields.join(', ')} WHERE id = ?`,
          values
        );
      }
    }

    // 2. 同步到CRH（如果需要）
    if (sync_to_crh && pipeline_id) {
      log.info(`[流水线编辑] 开始同步到CRH: pipeline_id=${pipeline_id}`);

      // 获取编辑锁
      const { data: editConfig, message: lockMsg } = await fetchPipelineEditConfig(pipeline_id);
      if (!editConfig) {
        // 正在编辑时返回具体用户信息
        const errMsg = (lockMsg && lockMsg.includes('正在编辑')) ? lockMsg : '无法获取CRH编辑锁，可能正在被其他人编辑';
        return res.status(400).json({ error: errMsg });
      }

      // 更新编辑配置
      if (updateFields.name) editConfig.name = updateFields.name;
      if (updateFields.desc) editConfig.desc = updateFields.desc;
      if (updateFields.tester) editConfig.tester = updateFields.tester;
      if (updateFields.path) editConfig.path = updateFields.path;
      if (updateFields.catalog) editConfig.build_info = editConfig.build_info || {};
      if (updateFields.catalog) editConfig.build_info.catalog = updateFields.catalog;
      if (updateFields.env_version) {
        editConfig.build_info = editConfig.build_info || {};
        editConfig.build_info.env_version = updateFields.env_version;
      }
      if (updateFields.ecloud_branch) {
        editConfig.build_info = editConfig.build_info || {};
        editConfig.build_info.ecloud_branch = updateFields.ecloud_branch;
      }
      if (updateFields.testclaw_branch) {
        editConfig.build_info = editConfig.build_info || {};
        editConfig.build_info.testclaw_branch = updateFields.testclaw_branch;
      }
      if (updateFields.epoch_branch) {
        editConfig.build_info = editConfig.build_info || {};
        editConfig.build_info.epoch_branch = updateFields.epoch_branch;
      }
      if (updateFields.concurrency !== undefined) {
        editConfig.build_info = editConfig.build_info || {};
        editConfig.build_info.concurrency = updateFields.concurrency;
      }
      if (updateFields.xdist !== undefined) {
        editConfig.build_info = editConfig.build_info || {};
        editConfig.build_info.xdist = updateFields.xdist;
      }
      if (updateFields.run_set) {
        editConfig.build_info = editConfig.build_info || {};
        editConfig.build_info.run_set = updateFields.run_set;
      }

      // 保存到CRH
      const saveResult = await savePipelineToCrh(editConfig);
      if (!saveResult.success) {
        await cancelPipelineEdit(pipeline_id);
        return res.status(500).json({ error: `CRH保存失败: ${saveResult.message}` });
      }

      log.info(`[流水线编辑] CRH同步成功: pipeline_id=${pipeline_id}`);
    }

    res.json({ success: true });
  } catch (error) {
    log.error('[流水线编辑] 更新失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 删除测试套
router.delete('/api/pipelines/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const [result] = await pool.query('DELETE FROM pipeline_info WHERE id = ?', [id]);
    res.json({ success: result.affectedRows > 0 });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * 为单条流水线同步定时任务到 CRH（场景级批量提交复用）。
 * 等价于 batch-edit 的 action=update_timed_tasks 分支，但接受显式参数而非路由上下文，
 * 返回单条流水线的执行结果，便于场景级接口并行汇总。
 *
 * @param {number} pipelineInfoId - pipeline_info.id（自增主键）
 * @param {Array} timedTasks - 前端构造好的 CRH timed_task 列表
 * @param {object} opts - { repoUrl, repoBranch, userIpdToken, userAuth }
 * @returns {Promise<{ name, error, ok }>} 成功时 error 为空，失败时 error 为原因
 */
async function syncPipelineTimedTasks(pipelineInfoId, timedTasks, opts = {}) {
  const o = opts || {};
  const userIpdToken = o.userIpdToken || '';
  const userAuth = o.userAuth || '';
  const repoUrl = (o.repoUrl && o.repoUrl.trim()) || 'https://git.sangfor.com/vtt/ftd/testclaw-hci.git';
  const repoBranch = (o.repoBranch && o.repoBranch.trim()) || 'master';
  let name = '';
  try {
    const [infoRows] = await pool.query(
      'SELECT pipeline_id, name FROM pipeline_info WHERE id = ? LIMIT 1',
      [pipelineInfoId]
    );
    if (infoRows.length === 0) return { name, error: '流水线不存在' };
    const pipeline_id = infoRows[0].pipeline_id;
    name = infoRows[0].name;

    if (!userIpdToken || !userAuth) {
      return { name, error: '修改定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置' };
    }

    const { data: editConfig, message: lockMsg } = await fetchPipelineEditConfig(pipeline_id);
    if (!editConfig) {
      return { name, error: `无法获取CRH编辑锁: ${lockMsg || '可能被其他人编辑或前一次提交未释放锁'}` };
    }

    const numericPipelineId = editConfig.pipeline_id;
    const pipelineType = editConfig.type || 'official';
    const oldTasks = editConfig.timed_tasks || [];

    // CRH /pipeline/save 强制校验 git 链接，空值会报「无效的 git 链接: .git」。
    // 校验字段含 repository、code_repos 等嵌套字段，全部兜底合法值。
    editConfig.repo_url = repoUrl;
    editConfig.branch = repoBranch;
    if (!editConfig.repository) editConfig.repository = repoUrl;
    if (Array.isArray(editConfig.code_repos) && editConfig.code_repos.length === 0) {
      editConfig.code_repos = [{ repo_url: repoUrl, branch: repoBranch }];
    } else if (Array.isArray(editConfig.code_repos)) {
      editConfig.code_repos = editConfig.code_repos.map(r => ({
        ...r,
        repo_url: r.repo_url || repoUrl,
        branch: r.branch || repoBranch
      }));
    }
    if (editConfig.build_info && !editConfig.build_info.repo_url) {
      editConfig.build_info.repo_url = repoUrl;
    }
    const isGitUrl = (u) => typeof u === 'string' && /\.git(\?|#|$)/.test(u);
    if (Array.isArray(editConfig.repository)) {
      editConfig.repository = editConfig.repository.map(r => ({
        ...r,
        repo_url: r.repo_url || repoUrl,
        url: isGitUrl(r.url) ? r.url : repoUrl,
        branch: r.branch || repoBranch
      }));
    } else if (editConfig.repository && typeof editConfig.repository === 'object') {
      if (!editConfig.repository.git_url) editConfig.repository.git_url = repoUrl;
      if (!isGitUrl(editConfig.repository.url)) editConfig.repository.url = repoUrl;
      if (!editConfig.repository.repo_url) editConfig.repository.repo_url = repoUrl;
      if (!editConfig.repository.branch) editConfig.repository.branch = repoBranch;
    }
    if (Array.isArray(editConfig.code_repos)) {
      editConfig.code_repos = editConfig.code_repos.map(r => ({
        ...r,
        repo_url: r.repo_url || repoUrl,
        url: isGitUrl(r.url) ? r.url : repoUrl,
        branch: r.branch || repoBranch
      }));
    }

    const syncResult = await syncTimedTasksToCrh(pipeline_id, pipelineType, numericPipelineId, oldTasks, timedTasks, userIpdToken, userAuth);
    if (!syncResult.success) {
      await cancelPipelineEdit(pipeline_id);
      return { name, error: `CRH定时任务同步失败: ${syncResult.message}` };
    }

    const saveResult = await savePipelineToCrh(editConfig);
    if (!saveResult.success) {
      await cancelPipelineEdit(pipeline_id);
      return { name, error: `CRH保存失败(定时任务): ${saveResult.message}` };
    }

    await cancelPipelineEdit(pipeline_id);

    // 回写本地 pipeline_config.timed_tasks：从 CRH 拉最新 config（带真实 id）保证本地与 CRH 一致
    await syncTimedTasksToLocal(pipeline_id);

    // 回写仓库地址到 pipeline_config，供前端「流水线编辑」查看
    try {
      await pool.query(
        'UPDATE pipeline_config SET testclaw_product_url = ?, update_time = NOW() WHERE pipeline_id = ?',
        [editConfig.repo_url, pipeline_id]
      );
    } catch (e) {
      log.warn(`[场景定时任务] 回写 testclaw_product_url 失败 pipeline_id=${pipeline_id} err=${e.message}`);
    }

    return { name, error: '' };
  } catch (err) {
    log.error(`[场景定时任务] pipeline_info_id=${pipelineInfoId} 失败: ${err.message}`);
    return { name, error: err.message };
  }
}

// 批量编辑流水线
router.post('/api/pipelines/batch-edit', async (req, res) => {
  try {
    const { pipeline_ids, action, values } = req.body;
    if (!pipeline_ids || !Array.isArray(pipeline_ids) || pipeline_ids.length === 0) {
      return res.status(400).json({ error: '请选择至少一条流水线' });
    }
    if (!action) {
      return res.status(400).json({ error: '缺少操作类型' });
    }

    const results = { success: [], failed: [] };

    // 单条流水线批量编辑逻辑：提取为独立函数，以便有界并发并行处理。
    // 每条流水线在 CRH 的编辑锁(draft)相互独立，跨流水线并发安全。
    const batchEditOne = async (id) => {
      let pipeline_name = '';
      try {
        // 1. 查询 pipeline_info 获取 pipeline_id 和 name
        const [infoRows] = await pool.query(
          `SELECT pipeline_id, name FROM ${source(req.productCode, 'pipeline_info')} WHERE id = ? LIMIT 1`,
          [id]
        );
        if (infoRows.length === 0) {
          results.failed.push({ id, error: '流水线不存在' });
          return;
        }
        const pipeline_id = infoRows[0].pipeline_id;
        const pipeline_name = infoRows[0].name;

        // 2. 查询 pipeline_config 获取配置
        const [configRows] = await pool.query(
          `SELECT id, env_version, ecloud_branch, testclaw_branch, epoch_branch, catalog, tester FROM ${source(req.productCode, 'pipeline_config')} WHERE pipeline_id = ? LIMIT 1`,
          [pipeline_id]
        );

        // 3. 构造 update 数据
        const updateFields = {};
        let newEnvVersion = '';

        if (action === 'add_env') {
          if (!values || values.length === 0) {
            results.failed.push({ id, error: '添加环境不能为空' });
            return;
          }
          const existingEnv = configRows.length > 0 && configRows[0].env_version ? configRows[0].env_version : '';
          const existingSet = new Set(existingEnv.trim().split(/[,\s]+/).filter(p => p));
          values.forEach(ip => {
            if (ip && !existingSet.has(ip)) {
              existingSet.add(ip);
            }
          });
          newEnvVersion = Array.from(existingSet).join(' ');
          updateFields.env_version = newEnvVersion;
        } else if (action === 'remove_env') {
          if (!values || values.length === 0) {
            results.failed.push({ id, error: '删除环境不能为空' });
            return;
          }
          const existingEnv = configRows.length > 0 && configRows[0].env_version ? configRows[0].env_version : '';
          const removeSet = new Set(values);
          const kept = existingEnv.trim().split(/[,\s]+/).filter(p => p && !removeSet.has(p));
          newEnvVersion = kept.join(' ');
          updateFields.env_version = newEnvVersion;
        } else if (action === 'remove_all_env') {
          const existingEnv = configRows.length > 0 && configRows[0].env_version ? configRows[0].env_version : '';
          updateFields.env_version = '';
        } else if (action === 'add_tester') {
          if (!values || values.length === 0) {
            results.failed.push({ id, error: '添加测试人员不能为空' });
            return;
          }
          const existingTester = configRows.length > 0 && configRows[0].tester ? configRows[0].tester : '';
          const existingSet = new Set(existingTester.split(',').map(t => t.trim()).filter(t => t));
          values.forEach(name => {
            const trimmed = String(name).trim();
            if (trimmed && !existingSet.has(trimmed)) {
              existingSet.add(trimmed);
            }
          });
          updateFields.tester = Array.from(existingSet).join(',');
        } else if (action === 'remove_tester') {
          if (!values || values.length === 0) {
            results.failed.push({ id, error: '删除测试人员不能为空' });
            return;
          }
          const existingTester = configRows.length > 0 && configRows[0].tester ? configRows[0].tester : '';
          // remove 时大小写不敏感 + 子串包含匹配：输入"许昌胜"可匹配到"许昌胜00000"
          const lowerRemove = values.map(v => String(v).trim().toLowerCase()).filter(v => v);
          const kept = existingTester.split(',').map(t => t.trim()).filter(t => {
            if (!t) return false;
            const lt = t.toLowerCase();
            return !lowerRemove.some(r => lt.includes(r));
          });
          updateFields.tester = kept.join(',');
        } else if (action === 'overwrite_env') {
          // 直接覆盖原环境（values 为空数组即清空）
          const newIps = (values || []).filter(v => v && v.trim());
          updateFields.env_version = newIps.join(' ');
        } else if (action === 'update_ecloud') {
          if (!values || values.trim() === '') {
            results.failed.push({ id, error: 'ecloud分支不能为空' });
            return;
          }
          updateFields.ecloud_branch = values.trim();
        } else if (action === 'update_epoch') {
          if (!values || values.trim() === '') {
            results.failed.push({ id, error: 'epoch分支不能为空' });
            return;
          }
          updateFields.epoch_branch = values.trim();
        } else if (action === 'update_catalog') {
          if (!values || values.trim() === '') {
            results.failed.push({ id, error: '用例目录不能为空' });
            return;
          }
          updateFields.catalog = values.trim();
        } else if (action === 'update_timed_tasks') {
          const newTimedTasks = req.body.timed_tasks || [];
          // 检查timed_tasks列是否存在
          let hasTimedTasksColumn = false;
          try {
            const [cols] = await pool.query(`SHOW COLUMNS FROM pipeline_config LIKE 'timed_tasks'`);
            hasTimedTasksColumn = cols.length > 0;
          } catch (e) { /* ignore */ }
          if (hasTimedTasksColumn) {
            updateFields.timed_tasks = JSON.stringify(newTimedTasks);
          }
        } else if (action === 'update_active') {
          // 批量启用/禁用流水线。values: 'enable' | 'disable'
          if (!values || (values !== 'enable' && values !== 'disable')) {
            results.failed.push({ id, error: '启用状态值无效（应为 enable 或 disable）' });
            return;
          }
          updateFields.is_active = values === 'enable' ? 1 : 0;
        } else if (action === 'update_concurrency') {
          // 批量修改并发数。values: 整数 1~N
          const n = parseInt(values, 10);
          if (!Number.isInteger(n) || n < 1) {
            results.failed.push({ id, error: '并发数值无效（应为正整数）' });
            return;
          }
          updateFields.concurrency = n;
        } else if (action === 'update_overtime_auto_disable') {
          // 批量修改"超时自动禁用流水线"开关。values: 'enable' | 'disable'
          if (!values || (values !== 'enable' && values !== 'disable')) {
            results.failed.push({ id, error: '超时自动禁用值无效（应为 enable 或 disable）' });
            return;
          }
          updateFields.is_overtime_auto_disable = values === 'enable' ? 1 : 0;
        } else if (action === 'update_executor_label') {
          // 批量修改流水线所有执行步骤 task 的执行机标签（node_label）
          // values: { node_label }（不同流水线的执行步骤名称可能不同，不做名称过滤）
          const v = values || {};
          const nodeLabel = (typeof v === 'string' ? v : v.node_label || '').trim();
          if (!nodeLabel) {
            results.failed.push({ id, error: '执行机标签不能为空' });
            return;
          }
          // 标记：本 action 不写 pipeline_config 表字段，只走 CRH task PUT
          // 后续 CRH 同步逻辑根据 updateFields.executorLabelMeta 触发
          updateFields.executorLabelMeta = { node_label: nodeLabel };
        } else if (action === 'delete_env_timed_tasks') {
          // 批量删除指定环境的定时任务：对所有选中流水线，从 CRH 当前 timed_tasks 里
          // 过滤掉 tag === target_env 或 variables.ENV_VERSION === target_env 的任务，
          // 其余任务保留。CRH 同步走 timed_task DELETE API，与 update_timed_tasks 路径一致。
          const targetEnv = (values && (values.env || values.target_env)) || '';
          if (!targetEnv) {
            results.failed.push({ id, error: '删除环境定时任务需要指定目标环境 IP（values.env）' });
            return;
          }
          // 不写 pipeline_config 表字段，仅触发下方 CRH 同步分支
          updateFields.deleteEnvTimedTasksMeta = { target_env: targetEnv };
        } else {
          results.failed.push({ id, error: `未知操作: ${action}` });
          return;
        }

        // 4. 更新 pipeline_config 表（update_executor_label 不写 DB，只走 CRH task PUT）
        const dbUpdateFields = { ...updateFields };
        delete dbUpdateFields.executorLabelMeta;
        delete dbUpdateFields.deleteEnvTimedTasksMeta;
        // update_active 的 is_active 依赖 CRH 启用/禁用结果，不能乐观写入——
        // 否则 CRH 失败时 DB 已显示目标状态，造成"界面显示启用/实际 CRH 仍禁用"的假象。
        // 统一推迟到 CRH 同步成功后回写（见下方 is_active 回写）。
        const isActiveUpdate = updateFields.is_active !== undefined;
        if (isActiveUpdate) delete dbUpdateFields.is_active;

        log.info(`[批量编辑] 开始处理流水线 id=${id} pipeline_id=${pipeline_id} action=${action}`);

        const { data: editConfig, message: lockMsg } = await fetchPipelineEditConfig(pipeline_id);
        log.info(`[批量编辑] fetchPipelineEditConfig result: ${editConfig ? '有数据' : 'null/undefined'} msg=${lockMsg}`);
        if (editConfig) {
          const numericPipelineId = editConfig.pipeline_id;
          if (updateFields.env_version !== undefined) {
            editConfig.build_info = editConfig.build_info || {};
            editConfig.build_info.env_version = updateFields.env_version;
          }
          if (updateFields.ecloud_branch) {
            editConfig.build_info = editConfig.build_info || {};
            editConfig.build_info.ecloud_branch = updateFields.ecloud_branch;
          }
          if (updateFields.epoch_branch) {
            editConfig.build_info = editConfig.build_info || {};
            editConfig.build_info.epoch_branch = updateFields.epoch_branch;
          }
          if (updateFields.catalog) {
            editConfig.build_info = editConfig.build_info || {};
            editConfig.build_info.catalog = updateFields.catalog;
          }
          if (updateFields.is_active !== undefined) {
            editConfig.is_active = updateFields.is_active ? 1 : 0;
          }
          if (updateFields.tester !== undefined) {
            // 批量编辑测试人员：把合并后的 tester 列表同步到 CRH editConfig
            editConfig.tester = updateFields.tester;
          }
          if (updateFields.concurrency !== undefined) {
            // 并发数：CRH editConfig 里的 concurrency 字段
            editConfig.concurrency = updateFields.concurrency;
          }
          if (updateFields.is_overtime_auto_disable !== undefined) {
            // 超时自动禁用流水线开关：CRH editConfig 顶层字段
            editConfig.is_overtime_auto_disable = updateFields.is_overtime_auto_disable === 1;
          }

          // 定时任务：使用CRH timed_task CRUD API同步，完成后需调用pipeline save持久化
          if (updateFields.timed_tasks !== undefined) {
            const userIpdToken = req.headers['x-crh-token'] || '';
            const userAuth = req.headers['x-crh-auth'] || '';
            if (!userIpdToken || !userAuth) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: '修改定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置' });
              return;
            }

            const newTasks = JSON.parse(updateFields.timed_tasks);
            const pipelineType = editConfig.type || 'official';
            const oldTasks = editConfig.timed_tasks || [];

            // CRH /pipeline/save 强制校验 git 链接，空值会报「无效的 git 链接: .git」
            // CRH 校验的字段不止顶层 repo_url，还包括 repository、code_repos 等嵌套字段。
            // 全部填上默认合法值兜底，用户可通过请求体覆盖。
            const DEFAULT_REPO_URL = 'https://git.sangfor.com/vtt/ftd/testclaw-hci.git';
            const DEFAULT_REPO_BRANCH = 'master';
            const repoUrl = (req.body.repo_url && req.body.repo_url.trim()) || editConfig.repo_url || DEFAULT_REPO_URL;
            const repoBranch = (req.body.repo_branch && req.body.repo_branch.trim()) || editConfig.branch || DEFAULT_REPO_BRANCH;
            editConfig.repo_url = repoUrl;
            editConfig.branch = repoBranch;
            // 兜底所有可能的 git 字段
            if (!editConfig.repository) editConfig.repository = repoUrl;
            if (Array.isArray(editConfig.code_repos) && editConfig.code_repos.length === 0) {
                editConfig.code_repos = [{ repo_url: repoUrl, branch: repoBranch }];
            } else if (Array.isArray(editConfig.code_repos)) {
                editConfig.code_repos = editConfig.code_repos.map(r => ({
                    ...r,
                    repo_url: r.repo_url || repoUrl,
                    branch: r.branch || repoBranch
                }));
            }
            if (editConfig.build_info && !editConfig.build_info.repo_url) {
                editConfig.build_info.repo_url = repoUrl;
            }
            // repository 可能是对象或数组，CRH 校验 git 链接的来源
            // 注意：repository[].url 可能是 code review 平台地址（非 .git 结尾），CRH 校验会失败
            // 所以 url 也要用 git URL 覆盖（除非已经是 .git 结尾的合法 URL）
            const isGitUrl = (u) => typeof u === 'string' && /\.git(\?|#|$)/.test(u);
            if (Array.isArray(editConfig.repository)) {
                editConfig.repository = editConfig.repository.map(r => ({
                    ...r,
                    repo_url: r.repo_url || repoUrl,
                    url: isGitUrl(r.url) ? r.url : repoUrl,
                    branch: r.branch || repoBranch
                }));
            } else if (editConfig.repository && typeof editConfig.repository === 'object') {
                if (!editConfig.repository.git_url) editConfig.repository.git_url = repoUrl;
                if (!isGitUrl(editConfig.repository.url)) editConfig.repository.url = repoUrl;
                if (!editConfig.repository.repo_url) editConfig.repository.repo_url = repoUrl;
                if (!editConfig.repository.branch) editConfig.repository.branch = repoBranch;
            }
            // code_repos 同样处理
            if (Array.isArray(editConfig.code_repos)) {
                editConfig.code_repos = editConfig.code_repos.map(r => ({
                    ...r,
                    repo_url: r.repo_url || repoUrl,
                    url: isGitUrl(r.url) ? r.url : repoUrl,
                    branch: r.branch || repoBranch
                }));
            }
            // 临时调试：dump editConfig 顶层字段名 + 嵌套 build_info/code_info 的 repo_url
            const editConfigKeys = Object.keys(editConfig).join(',');
            log.info(`[批量编辑] 准备 save pipeline_id=${pipeline_id} repo_url=${repoUrl} branch=${repoBranch} repository=${JSON.stringify(editConfig.repository || {}).substring(0,300)} code_repos=${JSON.stringify(editConfig.code_repos || []).substring(0,300)} build_info.repo_url=${editConfig.build_info?.repo_url || '(none)'} top_keys=${editConfigKeys}`);

            // timed_task CRUD API 需要编辑锁，所以在 syncTimedTasksToCrh 完成后才释放
            const syncResult = await syncTimedTasksToCrh(pipeline_id, pipelineType, numericPipelineId, oldTasks, newTasks, userIpdToken, userAuth);
            if (!syncResult.success) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: `CRH定时任务同步失败: ${syncResult.message}` });
              return;
            }
            log.info(`[批量编辑] CRH定时任务同步成功: pipeline_id=${pipeline_id} ${syncResult.message}`);

            // timed_task CRUD 只是暂存，需要调用 pipeline save 才能真正持久化到 CRH
            const saveResult = await savePipelineToCrh(editConfig);
            if (!saveResult.success) {
              log.warn(`[批量编辑] CRH保存失败(定时任务) pipeline_id=${pipeline_id} msg=${saveResult.message}`);
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: `CRH保存失败(定时任务): ${saveResult.message}` });
              return;
            }
            log.info(`[批量编辑] CRH定时任务save成功: pipeline_id=${pipeline_id}`);

            // timed_task 同步+保存完成后释放编辑锁
            await cancelPipelineEdit(pipeline_id);
            // 回写本地 pipeline_config.timed_tasks：从 CRH 拉最新 config（带真实 id）保证本地与 CRH 一致
            await syncTimedTasksToLocal(pipeline_id);
            // 定时任务场景下，把兜底的 git 链接回写到平台 pipeline_config 表（前端「流水线编辑」里能看到）
            if (req.body.action === 'update_timed_tasks') {
              try {
                // pipeline_config 表用 testclaw_product_url 字段存仓库地址
                const [updRes] = await pool.query(
                  'UPDATE pipeline_config SET testclaw_product_url = ?, update_time = NOW() WHERE pipeline_id = ?',
                  [editConfig.repo_url, pipeline_id]
                );
                if (updRes.affectedRows > 0) {
                  log.info(`[批量编辑] pipeline_config 已回写 testclaw_product_url=${editConfig.repo_url} pipeline_id=${pipeline_id}`);
                } else {
                    // pipeline_config 没记录，尝试回写到 pipeline_info 表的 path 字段作为兜底
                    log.info(`[批量编辑] pipeline_config 无记录，跳过 DB 回写 pipeline_id=${pipeline_id}`);
                }
              } catch (e) {
                log.warn(`[批量编辑] 回写 pipeline_config.testclaw_product_url 失败 pipeline_id=${pipeline_id} err=${e.message}`);
              }
            }
          } else if (updateFields.deleteEnvTimedTasksMeta) {
            // 批量删除指定环境的定时任务：
            // 从 CRH 当前 timed_tasks 里过滤掉 tag == target_env 或 variables.ENV_VERSION == target_env 的任务，
            // 其余任务保留。走 timed_task DELETE API 删除，最后 /save 持久化。
            const userIpdToken = req.headers['x-crh-token'] || '';
            const userAuth = req.headers['x-crh-auth'] || '';
            if (!userIpdToken || !userAuth) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: '删除定时任务需要 CRH 令牌和 IPD 令牌，请在设置页面配置' });
              return;
            }
            const targetEnv = updateFields.deleteEnvTimedTasksMeta.target_env;
            const pipelineType = editConfig.type || 'official';
            const oldTasks = Array.isArray(editConfig.timed_tasks) ? editConfig.timed_tasks : [];

            // 过滤：保留不属于目标环境的任务
            const keptTasks = oldTasks.filter(t => {
              const tag = String(t.tag || '');
              if (tag === targetEnv) return false;
              const vars = Array.isArray(t.variables) ? t.variables : [];
              const envVar = vars.find(v => v.name === 'ENV_VERSION');
              if (envVar && String(envVar.value || '') === targetEnv) return false;
              return true;
            });
            const removedCount = oldTasks.length - keptTasks.length;
            log.info(`[批量编辑] delete_env_timed_tasks pipeline_id=${pipeline_id} target_env=${targetEnv} old=${oldTasks.length} kept=${keptTasks.length} removed=${removedCount}`);

            if (removedCount === 0) {
              // 该流水线没有目标环境的定时任务，直接释放锁、记 success（用户能看到"未匹配到任务"）
              await cancelPipelineEdit(pipeline_id);
              results.success.push({ id, pipeline_id, name: pipeline_name, message: `未匹配到环境 ${targetEnv} 的定时任务` });
              return;
            }

            // 兜底 git 字段，与 update_timed_tasks 路径一致
            const DEFAULT_REPO_URL = 'https://git.sangfor.com/vtt/ftd/testclaw-hci.git';
            const DEFAULT_REPO_BRANCH = 'master';
            editConfig.repo_url = editConfig.repo_url || DEFAULT_REPO_URL;
            editConfig.branch = editConfig.branch || DEFAULT_REPO_BRANCH;
            if (!editConfig.repository) editConfig.repository = DEFAULT_REPO_URL;
            if (Array.isArray(editConfig.code_repos) && editConfig.code_repos.length === 0) {
              editConfig.code_repos = [{ repo_url: DEFAULT_REPO_URL, branch: DEFAULT_REPO_BRANCH }];
            }

            // 走 timed_task DELETE：传 oldTasks = 当前 CRH 任务，newTasks = 保留的任务
            // syncTimedTasksToCrh 会算 diff（旧有新无 → DELETE），把目标环境的任务删掉
            const syncResult = await syncTimedTasksToCrh(pipeline_id, pipelineType, numericPipelineId, oldTasks, keptTasks, userIpdToken, userAuth);
            if (!syncResult.success) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: `CRH定时任务同步失败: ${syncResult.message}` });
              return;
            }
            log.info(`[批量编辑] CRH定时任务删除同步成功: pipeline_id=${pipeline_id} deleted=${syncResult.details?.deleted || 0}`);

            const saveResult = await savePipelineToCrh(editConfig);
            if (!saveResult.success) {
              log.warn(`[批量编辑] CRH保存失败(删除环境定时任务) pipeline_id=${pipeline_id} msg=${saveResult.message}`);
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: `CRH保存失败(删除环境定时任务): ${saveResult.message}` });
              return;
            }
            log.info(`[批量编辑] CRH删除环境定时任务save成功: pipeline_id=${pipeline_id}`);
            await cancelPipelineEdit(pipeline_id);
            // 回写本地 pipeline_config.timed_tasks：与 CRH 一致
            await syncTimedTasksToLocal(pipeline_id);
          } else if (updateFields.is_active !== undefined) {
            // 启用/禁用流水线：CRH 有专门的 /pipelines/active 接口
            // 不能走 pipeline/save（save 不处理 is_active 字段）
            const activeResult = await setPipelineActive(numericPipelineId, updateFields.is_active === 1);
            if (!activeResult.success) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, name: pipeline_name, error: `CRH启用/禁用失败: ${activeResult.message}` });
              return;
            }
            // 成功后释放编辑锁（setPipelineActive 不会自己释放锁）
            await cancelPipelineEdit(pipeline_id);
            // CRH 确认成功后回写 DB，保证 pipeline_config.is_active 与 CRH 真实状态一致
            try {
              const inActive = updateFields.is_active === 1 ? 1 : 0;
              if (configRows.length > 0) {
                await pool.query('UPDATE pipeline_config SET is_active = ?, sync_time = NOW() WHERE pipeline_id = ?', [inActive, pipeline_id]);
              } else {
                await pool.query('INSERT INTO pipeline_config (pipeline_name, pipeline_id, is_active, sync_time) VALUES (?, ?, ?, ?)', [pipeline_name, pipeline_id, inActive, new Date()]);
              }
            } catch (e) {
              log.warn(`[批量编辑] 回写 pipeline_config.is_active 失败 pipeline_id=${pipeline_id} err=${e.message}`);
            }
          } else if (updateFields.executorLabelMeta) {
            // 修改流水线执行步骤里指定 task 的执行机标签
            // 走 CRH 专用 task PUT 接口（不走 pipeline/save）
            const userIpdToken = req.headers['x-crh-token'] || '';
            const userAuth = req.headers['x-crh-auth'] || '';
            if (!userIpdToken || !userAuth) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: '修改执行机标签需要 CRH 令牌和 IPD 令牌，请在设置页面配置' });
              return;
            }
            const { node_label: nodeLabel } = updateFields.executorLabelMeta;
            const taskResult = await updatePipelineTaskNodeLabel(pipeline_id, editConfig, nodeLabel, userIpdToken, userAuth);
            if (!taskResult.success) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: `CRH执行机标签更新失败: ${taskResult.message}` });
              return;
            }
            // PUT 只是“暂存”任务修改，需再 POST /save (save_type=save) 提交才生效
            // （与浏览器流程一致：GET edit=true → PUT task → POST save → POST save cancel）
            // 注意这里的 editConfig 是 edit=true 返回的“编辑草稿”配置，
            // 提交 save 的动作本身只提交已 PUT 的 task，不依赖草稿 id。
            const commitResult = await savePipelineToCrh(editConfig);
            if (!commitResult.success) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: `CRH执行机标签保存失败: ${commitResult.message}` });
              return;
            }
            log.info(`[批量编辑] CRH执行机标签更新成功 pipeline_id=${pipeline_id} node_label=${nodeLabel} 更新${taskResult.updated}个执行步骤`);
            await cancelPipelineEdit(pipeline_id);
          } else {
            // 非定时任务操作：使用pipeline save API
            const saveResult = await savePipelineToCrh(editConfig);
            if (!saveResult.success) {
              await cancelPipelineEdit(pipeline_id);
              results.failed.push({ id, error: `CRH保存失败: ${saveResult.message}` });
              return;
            }
            // save 成功后仍需显式释放编辑锁（CRH save 不会自动释放）
            await cancelPipelineEdit(pipeline_id);
          }
          if (Object.keys(dbUpdateFields).length > 0) {
            const dbFields = [];
            const dbValues = [];
            for (const [key, value] of Object.entries(dbUpdateFields)) {
              dbFields.push(`${key} = ?`);
              dbValues.push(value);
            }
            dbFields.push('sync_time = NOW()');
            dbValues.push(pipeline_id);

            if (configRows.length > 0) {
              await pool.query(`UPDATE pipeline_config SET ${dbFields.join(', ')} WHERE pipeline_id = ?`, dbValues);
            } else {
              const insertFields = ['pipeline_name', 'pipeline_id', ...Object.keys(dbUpdateFields), 'sync_time'];
              const insertPlaceholders = insertFields.map(() => '?').join(', ');
              const insertValues = [pipeline_name, pipeline_id, ...Object.values(dbUpdateFields), new Date()];
              await pool.query(`INSERT INTO pipeline_config (${insertFields.join(', ')}) VALUES (${insertPlaceholders})`, insertValues);
            }
          }
          log.info(`[批量编辑] CRH同步成功: pipeline_id=${pipeline_id}`);
          // 同步成功后更新 pipeline_info 表
          if (updateFields.env_version !== undefined) {
            await pool.query('UPDATE pipeline_info SET env_version = ?, update_time = NOW() WHERE pipeline_id = ?', [updateFields.env_version, pipeline_id]);
          }
          if (updateFields.ecloud_branch) {
            await pool.query('UPDATE pipeline_info SET update_time = NOW() WHERE pipeline_id = ?', [pipeline_id]);
          }
          if (updateFields.epoch_branch) {
            await pool.query('UPDATE pipeline_info SET update_time = NOW() WHERE pipeline_id = ?', [pipeline_id]);
          }
          if (updateFields.catalog) {
            await pool.query('UPDATE pipeline_info SET catalog = ?, update_time = NOW() WHERE pipeline_id = ?', [updateFields.catalog, pipeline_id]);
          }
          if (updateFields.tester !== undefined) {
            // 同步 tester 到 pipeline_info 表（保持与 pipeline_config 一致）
            await pool.query('UPDATE pipeline_info SET tester = ?, update_time = NOW() WHERE pipeline_id = ?', [updateFields.tester, pipeline_id]);
          }
        } else {
          // 拿不到 CRH 编辑锁：必须报错给前端，否则前端会误以为成功（CRH 同步实际被跳过），
          // 用户看到"提示都成功了"但流水线状态没有任何变化，下一次提交仍会被锁拦截。
          // 典型表现：第一次批量编辑后编辑锁未释放（save 成功但 cancel 失败/超时），
          // 后续 N 次提交全部静默跳过 CRH 同步，但接口返回 results.success，前端 toast "成功"。
          log.warn(`[批量编辑] 无法获取CRH编辑锁(id=${pipeline_id} msg=${lockMsg})，跳过CRH同步`);
          results.failed.push({ id, name: pipeline_name, error: `无法获取CRH编辑锁: ${lockMsg || '可能被其他人编辑或前一次提交未释放锁'}` });
          return;
        }

        results.success.push({ id, pipeline_id, name: pipeline_name });
      } catch (err) {
        log.error(`[批量编辑] 处理流水线 id=${id} 失败: ${err.message}`);
        results.failed.push({ id, error: err.message, name: pipeline_name });
      }
    };

    // 并发处理：每条流水线的 CRH 编辑锁相互独立，可安全并行。
    // 用有界并发池控制并发数，避免一次性发起过多 CRH 请求触发限流。
    const batchConfig = config.loadPipelineConfig() || {};
    const concurrency = Math.max(1, parseInt(batchConfig.batch_edit_concurrency, 10) || 20);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, pipeline_ids.length) }, async () => {
      while (cursor < pipeline_ids.length) {
        const id = pipeline_ids[cursor++];
        await batchEditOne(id);
      }
    });
    await Promise.all(workers);

    res.json(results);
  } catch (error) {
    log.error('[批量编辑] 批量编辑失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 批量移动流水线到指定版本+路径（调用 CRH pipeline/clone copy=false）
router.post('/api/pipelines/batch-move', async (req, res) => {
  try {
    const { pipeline_ids, target } = req.body;
    if (!pipeline_ids || !Array.isArray(pipeline_ids) || pipeline_ids.length === 0) {
      return res.status(400).json({ error: '请选择至少一条流水线' });
    }
    if (!target || !target.product || !target.version || !target.path || !target.node_id) {
      return res.status(400).json({ error: '缺少目标位置参数（product/version/path/node_id）' });
    }

    const results = { success: [], failed: [] };

    for (const id of pipeline_ids) {
      try {
        const [infoRows] = await pool.query(
          `SELECT pipeline_id, name, tester, product FROM ${source(req.productCode, 'pipeline_info')} WHERE id = ? LIMIT 1`,
          [id]
        );
        if (infoRows.length === 0) {
          results.failed.push({ id, error: '流水线不存在' });
          continue;
        }
        const feature = infoRows[0].pipeline_id;
        if (!feature) {
          results.failed.push({ id, error: '流水线缺少 CRH pipeline_id' });
          continue;
        }

        const [configRows] = await pool.query(
          `SELECT type FROM ${source(req.productCode, 'pipeline_config')} WHERE pipeline_id = ? LIMIT 1`,
          [feature]
        );
        const pipelineType = (configRows.length > 0 && configRows[0].type) || 'official';
        const tester = infoRows[0].tester || req.body.tester || '';

        // CRH clone API 参数语义：
        //   id      = 源流水线的 ObjectId（pipeline_info.pipeline_id）
        //   feature = 目标特性树节点 id（来自 /tlx/tree 接口）
        // 参考 CRH 源码 pipeline_config_controller_impl.py: db_config.find_one({"_id": body.id})
        const cloneBody = {
          product: target.product,
          version: target.version,
          path: target.path,
          id: feature,
          feature: target.node_id,
          tester,
          type: pipelineType,
          copy: false
        };

        log.info(`[批量移动] id=${id} objectId=${feature} -> product=${target.product} version=${target.version} path=${target.path} node=${target.node_id}`);
        const crhResult = await crhRequest('/kong/ci_man/v1/tlx/pipeline/clone', 'POST', cloneBody);
        log.info(`[批量移动] CRH响应 id=${id} status=${crhResult.status} code=${crhResult.data?.code} success=${crhResult.data?.success} msg=${crhResult.data?.message || ''}`);

        if (crhResult.status === 200 && crhResult.data?.code === 200 && crhResult.data?.success) {
          await pool.query(
            'UPDATE pipeline_info SET product = ?, version = ?, path = ?, update_time = NOW() WHERE id = ?',
            [target.product, target.version, target.path, id]
          );
          await pool.query(
            'UPDATE pipeline_config SET version = ?, path = ?, sync_time = NOW() WHERE pipeline_id = ?',
            [target.version, target.path, feature]
          ).catch((e) => { throw new Error(`CRH 已克隆，但本地 pipeline_config 更新失败: ${e.message}`); });
          results.success.push({ id, pipeline_id: feature });
        } else {
          const errMsg = crhResult.data?.message || `CRH HTTP ${crhResult.status}`;
          results.failed.push({ id, error: errMsg });
        }
      } catch (err) {
        log.error(`[批量移动] 处理流水线 id=${id} 失败: ${err.message}`);
        results.failed.push({ id, error: err.message });
      }
    }

    res.json(results);
  } catch (error) {
    log.error('[批量移动] 批量移动失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 获取 CRH 流水线树（按 product + version 拉取，用于批量移动选择目标路径）
router.get('/api/crh/pipeline-tree', async (req, res) => {
  try {
    const { product, version } = req.query;
    if (!product || !version) {
      return res.status(400).json({ error: '缺少 product 或 version 参数' });
    }
    const result = await crhRequest(
      `/kong/ci_man/v1/tlx/tree?product=${encodeURIComponent(product)}&version=${encodeURIComponent(version)}&get_all=true`
    );
    if (result.status === 200 && result.data?.code === 200 && result.data?.success) {
      res.json({ code: 0, data: result.data.data || [] });
    } else {
      res.status(502).json({ code: -1, error: result.data?.message || 'CRH请求失败' });
    }
  } catch (error) {
    log.error('[CRH] 获取流水线树失败:', error.message);
    res.status(500).json({ code: -1, error: error.message });
  }
});

// 单个流水线同步构建 - 统一调用 syncBuilds 函数
router.post('/api/pipelines/:pipeline_id/sync-builds', async (req, res) => {
  const { pipeline_id } = req.params;
  log.info(`[构建同步] 开始同步单个流水线: ${pipeline_id}`);

  const results = await syncBuilds(pipeline_id, req.productCode);
  res.json(results);
});

// 单个流水线失败统计
router.get('/api/pipelines/:pipeline_id/failure-stats', async (req, res) => {
  try {
    const { pipeline_id } = req.params;

    const [stats] = await pool.query(
      `SELECT COUNT(*) as total_failures,
              COUNT(CASE WHEN failure_type = '待确认' THEN 1 END) as pending_count,
              COUNT(CASE WHEN failure_type != '待确认' AND failure_type != '已处理' THEN 1 END) as classified_count
       FROM ${source(req.productCode, 'case_failure')} WHERE pipeline_id = ?`,
      [pipeline_id]
    );

    res.json(stats[0] || { total_failures: 0, pending_count: 0, classified_count: 0 });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取失败用例列表
router.get('/api/pipelines/:pipeline_id/failures', async (req, res) => {
  try {
    const { pipeline_id } = req.params;
    const { limit = 50 } = req.query;

    const [rows] = await pool.query(
      `SELECT * FROM ${source(req.productCode, 'case_failure')} WHERE pipeline_id = ? ORDER BY create_time DESC LIMIT ?`,
      [pipeline_id, parseInt(limit)]
    );

    res.json({ data: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 聚合失败用例
router.get('/api/pipelines/:pipeline_id/failures/aggregated', async (req, res) => {
  try {
    const { pipeline_id } = req.params;

    const [rows] = await pool.query(
      `SELECT case_name, failure_reason, COUNT(*) as count,
              GROUP_CONCAT(DISTINCT env_info) as env_infos
       FROM ${source(req.productCode, 'case_failure')}
       WHERE pipeline_id = ?
       GROUP BY case_name, failure_reason
       ORDER BY count DESC`,
      [pipeline_id]
    );

    res.json({ data: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 聚合用例统计
router.get('/api/pipelines/:pipeline_id/cases/aggregated', async (req, res) => {
  let conn;
  try {
    const { pipeline_id } = req.params;

    // 可选 build_id：失败分析页的「最近执行」列表点进来时只统计那一次构建。
    // 不传则维持原口径（该流水线全部历史构建聚合），页面上的「查看全部」走这条分支。
    const buildId = String(req.query.build_id ?? '').trim();
    const hasBuild = buildId !== '';
    const buildClause = hasBuild ? ' AND build_id = ?' : '';
    const buildClauseCr = hasBuild ? ' AND cr.build_id = ?' : '';

    // 提高 group_concat_max_len，避免 JSON_ARRAYAGG 在 1024 字节处截断 build_details 数组
    // MySQL 默认 group_concat_max_len=1024，每条 build_details JSON 约 100 字节，截断后只剩约 10 条
    // pool.query 每次可能拿不同连接，SET SESSION 只对当前连接有效，所以用 getConnection 锁定同一连接
    conn = await pool.getConnection();
    await conn.query("SET SESSION group_concat_max_len = 10000000");

    // 按real_case_name分组，统计成功和失败次数
    // 注意：real_case_name 形如「用例名 (uuid) (env)」，CRH 每次执行产生不同 UUID 后缀，
    // 同一用例会变成多条独立记录。剥掉后缀再聚合，统计才一致
    const [rows] = await conn.query(
      `SELECT TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(real_case_name, ' (', 1)) as real_case_name,
              COUNT(*) as total_runs,
              SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) as pass_count,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as fail_count,
              MAX(CASE WHEN status = 'failed' THEN failure_reason END) as last_failure_reason,
              MAX(execute_time) as last_execute_time
       FROM ${source(req.productCode, 'case_result')}
       WHERE pipeline_id = ? AND real_case_name IS NOT NULL AND real_case_name != ''${buildClause}
       GROUP BY TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(real_case_name, ' (', 1))
       ORDER BY fail_count DESC, real_case_name`,
      hasBuild ? [pipeline_id, buildId] : [pipeline_id]
    );

    // 获取失败用例的详细失败原因（聚合），包含 issue_url 和分类信息
    // 同样剥掉 real_case_name 后缀再 GROUP BY，让带 UUID 的变体合并到同一用例
    // 由于 MySQL only_full_group_by 限制，子查询引用 cr.pipeline_id/cr.real_case_name 等列会报错，
    // 改为先按归并后的 case_name + failure_reason 聚合基础信息，再用 GROUP_CONCAT 取 representative case 的 id 做关联
    const [failureDetails] = await conn.query(
      `SELECT TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cr.real_case_name, ' (', 1)) as real_case_name,
              cr.failure_reason,
              COUNT(*) as count,
              GROUP_CONCAT(DISTINCT cr.env_info SEPARATOR '; ') as env_infos,
              JSON_ARRAYAGG(
                JSON_OBJECT(
                  'build_url', cr.build_url,
                  'env_info', cr.env_info,
                  'start_time', cr.start_time,
                  'end_time', cr.end_time
                )
              ) as build_details,
              MAX(cr.id) as representative_cr_id,
              MAX(cr.pipeline_id) as pipeline_id
       FROM ${source(req.productCode, 'case_result', 'cr')}
       WHERE cr.pipeline_id = ? AND cr.status = 'failed' AND cr.real_case_name IS NOT NULL AND cr.real_case_name != ''${buildClauseCr}
       GROUP BY TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cr.real_case_name, ' (', 1)), cr.failure_reason`,
      hasBuild ? [pipeline_id, buildId] : [pipeline_id]
    );

    // 用 representative_cr_id 批量拉对应的 case_failure 元数据（一次查全部，避免 N+1）
    const repIds = failureDetails.map(f => f.representative_cr_id).filter(Boolean);
    let cfMetaMap = {};
    if (repIds.length > 0) {
      const [cfRows] = await conn.query(
        `SELECT cr.id as cr_id, cf2.id as failure_id, cf2.issue_url, cf2.failure_type,
                cf2.process_status, cf2.test_result, cf2.handle_result, cf2.result_desc,
                cf2.test_result_detail
         FROM ${source(req.productCode, 'case_result', 'cr')}
         JOIN ${source(req.productCode, 'case_failure', 'cf2')}
           ON cf2.pipeline_id = cr.pipeline_id
          AND TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf2.real_case_name, ' (', 1))
             = TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cr.real_case_name, ' (', 1))
          AND cf2.failure_reason = cr.failure_reason
         WHERE cr.id IN (${repIds.map(() => '?').join(',')})
         ORDER BY cf2.id DESC`,
        repIds
      );
      for (const r of cfRows) {
        if (!cfMetaMap[r.cr_id]) cfMetaMap[r.cr_id] = r;
      }
    }

    // 构建失败详情映射
    const failureMap = {};
    failureDetails.forEach(f => {
      if (!failureMap[f.real_case_name]) {
        failureMap[f.real_case_name] = [];
      }

      let buildDetails = [];
      try {
        if (typeof f.build_details === 'string') {
          buildDetails = JSON.parse(f.build_details);
        } else if (Array.isArray(f.build_details)) {
          buildDetails = f.build_details;
        }
      } catch (e) {
        buildDetails = [];
      }

      // 不去重 build_url：同 build_url 上多个 case 失败是正常的（一个构建里跑多个用例同原因失败）
      // 之前按 build_url 去重导致 110 条失败只剩 11 条不同 build_url，用户看到「失败 100 次，详情 10 条」
      const uniqueBuildDetails = buildDetails;

      failureMap[f.real_case_name].push({
        failure_reason: f.failure_reason,
        count: f.count,
        env_infos: f.env_infos,
        build_details: uniqueBuildDetails,
        failure_id: (cfMetaMap[f.representative_cr_id] || {}).failure_id,
        issue_url: (cfMetaMap[f.representative_cr_id] || {}).issue_url,
        failure_type: (cfMetaMap[f.representative_cr_id] || {}).failure_type || '待确认',
        process_status: (cfMetaMap[f.representative_cr_id] || {}).process_status || '待确认',
        test_result: (cfMetaMap[f.representative_cr_id] || {}).test_result || 'auto_failed',
        handle_result: (cfMetaMap[f.representative_cr_id] || {}).handle_result || 'unhandle',
        result_desc: (cfMetaMap[f.representative_cr_id] || {}).result_desc || '',
        test_result_detail: (cfMetaMap[f.representative_cr_id] || {}).test_result_detail || null
      });
    });

    // 从 case_failure 表查每个用例的最新失败时间（按归并后的 case_name 聚合）
    // 用 cf.create_time（case_failure 记录首次创建时间 ≈ 构建首次同步时间 ≈ 构建创建时间）
    // 不再用 cf.last_occurrence（CRH 同步时间，对用户无意义）
    const [failureTimeRows] = await conn.query(
      `SELECT TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf.real_case_name, ' (', 1)) as real_case_name,
              MAX(cf.create_time) as last_failure_time,
              COUNT(*) as failure_count_in_cf
       FROM ${source(req.productCode, 'case_failure', 'cf')}
       WHERE cf.pipeline_id = ? AND cf.test_result = 'auto_failed'
         AND cf.real_case_name IS NOT NULL AND cf.real_case_name != ''
       GROUP BY TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf.real_case_name, ' (', 1))`,
      [pipeline_id]
    );
    const failureTimeMap = {};
    failureTimeRows.forEach(r => {
      failureTimeMap[r.real_case_name] = {
        last_failure_time: r.last_failure_time,
        failure_count_in_cf: parseInt(r.failure_count_in_cf, 10) || 0
      };
    });

    // 从 case_failure 表按 case_name + 归并 signature 聚合，返回每个 reason 的失败次数 + 失败记录列表
    // case_result 表数据可能滞后（如今天的 case_failure 180 条但 case_result 0 条），
    // 用 case_failure 表的数据补充展示「该原因在 case_failure 表里失败 Y 次」+ 失败记录列表
    //
    // 关键：reason 用 normalizeFailureReason 归并后的 signature 作 key（不直接用原始 reason）
    // 这样同签名但 IP/UUID/版本号不同的失败会合并到同一组，与失败分析 tab 的归并语义一致
    // 例：descriptor.version=198.51.100.21 vs 198.51.100.65 归并到同一 signature
    //
    // 失败记录列表每项包含: last_occurrence (CRH 同步时间，不用展示) + build_create_time (构建创建时间) + build_urls + env_info
    // 前端弹窗里展示「构建创建时间」(用户关心) 而不是「CRH 同步时间」(用户不关心)
    const [cfRows] = await conn.query(
      `SELECT TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf.real_case_name, ' (', 1)) as real_case_name,
              cf.real_case_name as full_case_name,
              cf.failure_reason as failure_reason,
              cf.last_occurrence as last_occurrence,
              cf.create_time as create_time,
              cf.build_urls as build_urls,
              cf.env_info as env_info,
              cf.env_infos as env_infos,
              cf.case_id as case_id
       FROM ${source(req.productCode, 'case_failure', 'cf')}
       WHERE cf.pipeline_id = ? AND cf.test_result = 'auto_failed'
         AND cf.real_case_name IS NOT NULL AND cf.real_case_name != ''
         AND cf.failure_reason IS NOT NULL AND cf.failure_reason != ''
       ORDER BY cf.create_time DESC
       LIMIT 5000`,
      [pipeline_id]
    );

    // 构建索引：case_name → normalized_signature → {count, last_time, time_list[]}
    // time_list[] 每项 = { time, build_urls[], env_info }
    // 同一个 signature 下可能有多个原始 reason（IP/UUID/版本号不同），合并它们的记录
    const cfByReasonMap = {};
    cfRows.forEach(r => {
      if (!cfByReasonMap[r.real_case_name]) cfByReasonMap[r.real_case_name] = {};
      const sig = normalizeFailureReason(r.failure_reason);
      if (!cfByReasonMap[r.real_case_name][sig]) {
        cfByReasonMap[r.real_case_name][sig] = {
          cf_count: 0,
          cf_last_time: null,
          cf_time_list: []
        };
      }
      const slot = cfByReasonMap[r.real_case_name][sig];
      slot.cf_count += 1;

      // 解析 build_urls（JSON 数组字符串）
      let buildUrls = [];
      if (r.build_urls) {
        try {
          const parsed = JSON.parse(r.build_urls);
          if (Array.isArray(parsed)) buildUrls = parsed.filter(Boolean);
          else if (typeof parsed === 'string') buildUrls = [parsed];
        } catch (e) {
          buildUrls = String(r.build_urls).split(/[\s,]+/).filter(Boolean);
        }
      }

      // 每行 case_failure 是一条独立失败记录，不去重（同时间同 build_url 也算多次失败）
      // 从 real_case_name 末尾的 (xxx) 提取环境标识，env_info 字段为空时用这个
      let envLabel = r.env_info || (r.env_infos ? String(r.env_infos).split(',')[0] : '') || '';
      if (!envLabel && r.full_case_name) {
          // real_case_name 形如「分布式防火墙管理面稳定性用例 (uuid) (gw1)」，取最后一个括号内容
          const m = String(r.full_case_name).match(/\(([^()]+)\)\s*$/);
          if (m) envLabel = m[1];
      }

      slot.cf_time_list.push({
        time: r.last_occurrence || r.create_time,  // 优先真实失败时间（last_occurrence，来自 case_result.start_time），回退同步刷表时间
        build_urls: buildUrls,
        env_info: envLabel,
        full_case_name: r.full_case_name || '',
        case_id: r.case_id || ''
      });

      // 取最新的 last_time / last_occurrence 作为卡片"最近失败时间"
      const cur = slot.cf_last_time ? new Date(slot.cf_last_time) : null;
      const cand = r.last_occurrence ? new Date(r.last_occurrence) : null;
      if (cand && (!cur || cand > cur)) slot.cf_last_time = r.last_occurrence;
    });
    // 时间列表按时间倒序 + 最多保留 200 条
    Object.keys(cfByReasonMap).forEach(caseName => {
      Object.keys(cfByReasonMap[caseName]).forEach(sig => {
        const slot = cfByReasonMap[caseName][sig];
        slot.cf_time_list.sort((a, b) => new Date(b.time) - new Date(a.time));
        slot.cf_time_list = slot.cf_time_list.slice(0, 200);
      });
    });

    // 用 case_failure 表的数据补充每个 failure_detail 的 cf_count + cf_time_list
    // 按 normalizeFailureReason(fd.failure_reason) 索引匹配，与归并语义一致
    Object.keys(failureMap).forEach(caseName => {
      // 先按 normalize signature 合并同签名的 failure_details（原始 reason 文本不同但归并后同 signature）
      // 否则用户会在卡片里看到两张「同签名但 IP/UUID/版本号不同」的卡片，重复
      const sigMap = {};
      const dedupedFds = [];
      failureMap[caseName].forEach(fd => {
        const sig = normalizeFailureReason(fd.failure_reason);
        if (sigMap[sig] === undefined) {
          sigMap[sig] = dedupedFds.length;
          dedupedFds.push({ ...fd });
        } else {
          const slot = dedupedFds[sigMap[sig]];
          // 合并 count + build_details（case_result 表的构建记录）
          slot.count = (parseInt(slot.count, 10) || 0) + (parseInt(fd.count, 10) || 0);
          if (Array.isArray(fd.build_details) && fd.build_details.length > 0) {
            slot.build_details = (slot.build_details || []).concat(fd.build_details);
          }
          // 合并 env_infos
          if (fd.env_infos && (!slot.env_infos || slot.env_infos.indexOf(fd.env_infos) === -1)) {
            slot.env_infos = slot.env_infos ? `${slot.env_infos} | ${fd.env_infos}` : fd.env_infos;
          }
        }
      });

      // 附加 cf_count + cf_time_list
      dedupedFds.forEach(fd => {
        const sig = normalizeFailureReason(fd.failure_reason);
        const cfData = (cfByReasonMap[caseName] || {})[sig] || {};
        fd.cf_count = cfData.cf_count || 0;
        fd.cf_last_time = cfData.cf_last_time || null;
        fd.cf_time_list = cfData.cf_time_list || [];
      });

      failureMap[caseName] = dedupedFds;
    });

    // 合并数据
    const result = rows.map(r => ({
      ...r,
      failure_details: failureMap[r.real_case_name] || [],
      last_failure_time: (failureTimeMap[r.real_case_name] || {}).last_failure_time || null,
      failure_count_in_cf: (failureTimeMap[r.real_case_name] || {}).failure_count_in_cf || 0
    }));

    // 返回该 pipeline 下所有失败原因选项（剥后缀归并后），用于详情页失败原因下拉
    const [reasonOptions] = await conn.query(
      `SELECT cf.failure_reason as failure_reason, COUNT(*) as cnt
       FROM ${source(req.productCode, 'case_failure', 'cf')}
       WHERE cf.pipeline_id = ? AND cf.test_result = 'auto_failed'
         AND cf.failure_reason IS NOT NULL AND cf.failure_reason != ''
       GROUP BY cf.failure_reason
       ORDER BY cnt DESC`,
      [pipeline_id]
    );

    res.json({
      data: result,
      failure_reason_options: reasonOptions.map(r => ({
        failure_reason: r.failure_reason,
        count: parseInt(r.cnt, 10) || 0
      }))
    });
  } catch (error) {
    log.error('[cases/aggregated] 错误:', error);
    res.status(500).json({ error: error.message });
  } finally {
    if (conn) conn.release();
  }
});

// 环境统计
// ==================== 最新一次构建概况 ====================

// 失败分析页顶部区块的数据源：返回该流水线「最近一次执行」的构建元信息、
// 成功/失败统计与失败用例明细，用于把「这次跑挂了什么」与历史累计列表区分开。
//
// 取 build 的优先级：
//   1) pipeline_build：有状态/耗时/构建链接等元信息，按 start_time 倒序取最新
//   2) case_result 兜底：定时同步可能只落了执行明细没有构建记录，此时按 execute_time 推
router.get('/api/pipelines/:pipeline_id/spec-results', async (req, res) => {
  try {
    const { pipeline_id } = req.params;
    const buildId = String(req.query.build_id ?? '').trim();
    const resultTable = source(req.productCode, 'case_result');

    // 不传 build_id 时取「最近一次有执行结果的构建」：
    // 先按 case_result 里真实出现过的 build_id 找，再看 pipeline_build 元信息。
    let targetBuild = buildId;
    if (!targetBuild) {
      const [latest] = await pool.query(
        `SELECT build_id FROM ${resultTable}
         WHERE pipeline_id = ? AND build_id IS NOT NULL AND build_id != ''
         ORDER BY start_time DESC, id DESC LIMIT 1`,
        [pipeline_id]
      );
      if (!latest.length) {
        return res.json({ data: { build: null, summary: { total: 0, passed: 0, failed: 0, skipped: 0 }, specs: [] } });
      }
      targetBuild = latest[0].build_id;
    }

    const [rows] = await pool.query(
      `SELECT case_id, case_name, real_case_name, env_info, status,
              failure_reason, start_time, end_time, build_url
       FROM ${resultTable}
       WHERE pipeline_id = ? AND build_id = ?
       ORDER BY status DESC, case_name`,
      [pipeline_id, targetBuild]
    );

    // real_case_name 形如「规格名 (ACG:IP gw0)」，规格名本身可能带括号，
    // 所以只从「(ACG:」这种环境标记处截断，保留规格名里的括号。
    const ENV_MARK = /\s*\(ACG:([^)]*)\)\s*$/;
    const specSourceName = (row) => String(row.real_case_name || row.case_name || '').trim();
    const specName = (row) => {
      const raw = specSourceName(row);
      const cut = raw.search(/\s*\(ACG:/);
      return cut > 0 ? raw.slice(0, cut).trim() : raw;
    };
    // env_info 列全库为空（实测 128624 行全 EMPTY），环境只能从用例名尾巴里取。
    const specEnv = (row) => {
      const raw = specSourceName(row);
      const m = raw.match(ENV_MARK);
      return m ? m[1].trim() : '';
    };
    // 分类：real_case_name/case_name 是唯一稳定的规格标识（case_id 每次构建都换 UUID，failure_reason 只有部分带 tag）。
    // 用名称里的业务关键词归模块，取不到就落「其它」。
    const SPEC_CATEGORY_RULES = [
      ['算力池', /算力池/],
      ['敏感词与内容安全', /敏感词/],
      ['限流与SLO', /限流|SLO|子规则/],
      ['配额', /配额/],
      ['访问控制与标签', /访问控制|Header|白名单|统计标签|采集标签|标签/],
      ['用户与权限', /用户|组管理员|权限/],
      ['提供商与模型', /提供商|供应商|模型/],
      ['业务组', /业务组/],
      ['APIKey', /APIKey/],
      ['路由容量', /路由/],
      ['告警与通知', /告警|通知|webhook/],
      ['品牌定制', /品牌/]
    ];
    const specCategory = (row) => {
      const name = specSourceName(row);
      for (const [label, re] of SPEC_CATEGORY_RULES) {
        if (re.test(name)) return label;
      }
      return '其它';
    };

    // 同一规格会在多个环境各跑一次，case_name 只是环境后缀不同（形如「规格名 (ACG:IP gw0)」）。
    // 按规格名合并：任一环境失败即判失败，环境列表全部保留，避免页面上同名规格重复出现。
    const merged = new Map();
    for (const row of rows) {
      const name = specName(row);
      const key = name || row.case_id || String(Math.random());
      let item = merged.get(key);
      if (!item) {
        item = {
          spec_code: name,
          spec_name: name,
          category: specCategory(row),
          result: row.status,
          envs: [],
          failure_reason: '',
          start_time: row.start_time,
          end_time: row.end_time,
          duration: null,
          build_url: row.build_url || ''
        };
        merged.set(key, item);
      }
      // 失败优先：只要有环境失败，这条规格就是失败
      if (row.status === 'failed') {
        item.result = 'failed';
        if (!item.failure_reason && row.failure_reason) item.failure_reason = row.failure_reason;
      } else if (item.result !== 'failed' && row.status) {
        item.result = row.status;
      }
      const env = String(row.env_info || '').trim() || specEnv(row);
      if (env && !item.envs.includes(env)) item.envs.push(env);
      // 起止时间取覆盖区间，耗时按整段算
      if (row.start_time && (!item.start_time || row.start_time < item.start_time)) item.start_time = row.start_time;
      if (row.end_time && (!item.end_time || row.end_time > item.end_time)) item.end_time = row.end_time;
      if (row.start_time && row.end_time) {
        const diff = (new Date(row.end_time) - new Date(row.start_time)) / 1000;
        if (diff > 0) item.duration = Math.max(item.duration || 0, Math.round(diff));
      }
    }

    const specs = Array.from(merged.values()).map((item) => ({
      ...item,
      env_info: item.envs.join(' / '),
      env_count: item.envs.length
    }));

    const passed = specs.filter((s) => s.result === 'passed').length;
    const failed = specs.filter((s) => s.result === 'failed').length;

    const buildMeta = await pool.query(
      `SELECT build_id, status, start_time, end_time, duration, build_number, build_url
       FROM ${source(req.productCode, 'pipeline_build')}
       WHERE pipeline_id = ? AND build_id = ? LIMIT 1`,
      [pipeline_id, targetBuild]
    );
    const meta = buildMeta[0][0] || {};

    res.json({
      data: {
        build: {
          build_id: targetBuild,
          status: meta.status || '',
          build_number: meta.build_number || '',
          start_time: meta.start_time || null,
          // 同 latest-build：pipeline_build.end_time 是记录写入时间，偏早，优先取用例实际结束
          end_time: specs.reduce((acc, s) => (s.end_time && (!acc || s.end_time > acc) ? s.end_time : acc), null) || meta.end_time || null,
          build_url: meta.build_url || ''
        },
        summary: { total: specs.length, passed, failed, skipped: specs.length - passed - failed },
        specs
      }
    });
  } catch (error) {
    log.error('[spec-results] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/api/pipelines/:pipeline_id/latest-build', async (req, res) => {
  let conn = null;
  try {
    const { pipeline_id } = req.params;
    // 别名必须走 source() 的第三个参数：它自己会补表名别名，外面再写一个就成了双别名。
    const buildTable = (alias) => source(req.productCode, 'pipeline_build', alias);
    const resultTable = (alias) => source(req.productCode, 'case_result', alias);

    // 可选 build_id：从失败分析页的「最近执行」列表点进来时看的是指定那一次构建，
    // 不能再用 ORDER BY ... LIMIT 1 去猜「最新」——用户点的可能就是历史构建。
    const buildId = String(req.query.build_id ?? '').trim();
    const hasBuild = buildId !== '';
    const buildWhere = hasBuild ? ' AND build_id = ?' : '';

    // 选取「最新一次有执行结果的构建」。
    // 以 case_result 里出现过的 build_id 为准再左连 pipeline_build：构建刚触发时已有记录但用例结果还没同步，
    // 直接按 pipeline_build 取最新会拿到 0/0/0 的空壳。
    // 排序用真实 start_time，不用 execute_time——后者是同步写入时间，后补同步会把它改成更晚的值。
    // end_time 反过来优先取用例实际结束时间：pipeline_build.end_time 记的是构建记录写入时间，实测偏早数小时。
    const [rows] = await pool.query(
      `SELECT agg.build_id,
              agg.total,
              agg.passed,
              agg.failed,
              COALESCE(pb.start_time, agg.min_start) AS start_time,
              COALESCE(agg.max_end, pb.end_time) AS end_time,
              pb.duration,
              pb.status,
              pb.build_number,
              pb.build_url
       FROM (
         SELECT build_id,
                COUNT(*) AS total,
                SUM(CASE WHEN status = 'passed' THEN 1 ELSE 0 END) AS passed,
                SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
                MIN(start_time) AS min_start,
                MAX(end_time) AS max_end,
                MAX(id) AS last_id
         FROM ${resultTable('agg_src')}
         WHERE pipeline_id = ? AND build_id IS NOT NULL AND build_id != ''${buildWhere}
         GROUP BY build_id
       ) agg
       LEFT JOIN ${buildTable('pb')}
         ON pb.pipeline_id = ? AND pb.build_id = agg.build_id
       ORDER BY COALESCE(pb.start_time, agg.min_start) DESC, agg.last_id DESC
       LIMIT 1`,
      hasBuild ? [pipeline_id, buildId, pipeline_id] : [pipeline_id, pipeline_id]
    );

    if (rows.length === 0) {
      return res.json({ data: { has_build: false } });
    }

    const row = rows[0];

    // 失败用例按「用例名」归并，同一 case 在多环境执行只出现一行。
    // 环境从 real_case_name 末尾的 " (ACG:10.x.x.x gw0)" 后缀解析——env_info 列整表为空，不能用。
    // 多环境时把环境集合一并返回，页面据此看出「是哪几个环境挂的」。
    conn = await pool.getConnection();
    await conn.query('SET SESSION group_concat_max_len = 1000000');

    const [failureRows] = await conn.query(
      `SELECT TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(real_case_name, ' (', 1)) AS case_name,
              COUNT(*) AS failure_rows,
              COUNT(DISTINCT CASE WHEN real_case_name LIKE '% (%)'
                    THEN TRIM(SUBSTRING_INDEX(SUBSTRING_INDEX(real_case_name, ' (', -1), ')', 1))
                    ELSE NULL END) AS env_count,
              GROUP_CONCAT(DISTINCT CASE WHEN real_case_name LIKE '% (%)'
                    THEN TRIM(SUBSTRING_INDEX(SUBSTRING_INDEX(real_case_name, ' (', -1), ')', 1))
                    ELSE NULL END ORDER BY 1 SEPARATOR '||') AS env_list,
              MAX(failure_reason) AS failure_reason
       FROM ${resultTable('agg_src')}
       WHERE pipeline_id = ? AND build_id = ? AND status = 'failed'
         AND real_case_name IS NOT NULL AND real_case_name != ''
       GROUP BY TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(real_case_name, ' (', 1))
       ORDER BY env_count DESC, failure_rows DESC, case_name
       LIMIT 300`,
      [pipeline_id, row.build_id]
    );
    res.json({
      data: {
        has_build: true,
        build: {
          build_id: row.build_id,
          build_number: row.build_number || row.build_id,
          status: row.status || '',
          start_time: row.start_time,
          end_time: row.end_time,
          duration: row.duration == null ? null : parseInt(row.duration, 10),
          build_url: row.build_url || ''
        },
        summary: {
          total: parseInt(row.total, 10) || 0,
          passed: parseInt(row.passed, 10) || 0,
          failed: parseInt(row.failed, 10) || 0,
          pass_rate:
            parseInt(row.total, 10) > 0
              ? Math.round((parseInt(row.passed, 10) / parseInt(row.total, 10)) * 1000) / 10
              : 0,
          failed_case_count: failureRows.length
        },
        failures: failureRows.map((r) => ({
          case_name: r.case_name || '',
          failure_reason: r.failure_reason || '',
          env_count: parseInt(r.env_count, 10) || 0,
          envs: (r.env_list || '').split('||').filter(Boolean),
          failure_rows: parseInt(r.failure_rows, 10) || 0
        }))
      }
    });
  } catch (error) {
    log.error('[latest-build] 错误:', error);
    res.status(500).json({ error: error.message });
  } finally {
    if (conn) conn.release();
  }
});

router.get('/api/pipelines/:pipeline_id/env-stats', async (req, res) => {
  try {
    const { pipeline_id } = req.params;

    const [buildStats] = await pool.query(
      `SELECT SUBSTRING_INDEX(SUBSTRING_INDEX(build_url, 'id=', -1), '&', 1) as build_id, COUNT(*) as count
       FROM ${source(req.productCode, 'pipeline_build')} WHERE pipeline_id = ? GROUP BY build_id`,
      [pipeline_id]
    );

    const [envStats] = await pool.query(
      `SELECT env_info, COUNT(*) as failure_count, SUM(failure_count) as total_failures
       FROM ${source(req.productCode, 'case_failure')}
       WHERE pipeline_id = ? AND env_info IS NOT NULL AND env_info != ''
       GROUP BY env_info ORDER BY total_failures DESC`,
      [pipeline_id]
    );

    res.json({ data: { totalBuilds: buildStats.length, envStats } });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 失败用例操作 ====================

// 更新失败用例（支持自动创建 + CRH 双向同步）
router.put('/api/failures/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { failure_type, process_status, issue_url, pipeline_id, case_name, failure_reason, env_info,
            test_result, test_result_detail, handle_result, result_desc, resource_id, updater } = req.body;

    // 如果 id 是 'new' 或 'null' 或无效，尝试查找或创建记录
    if (id === 'new' || id === 'null' || !id || id === 'undefined') {
      if (!pipeline_id || !case_name || !failure_reason) {
        return res.status(400).json({ error: 'Missing required fields for creating new failure record' });
      }

      // 先查找是否存在匹配的记录
      const [existing] = await pool.query(
        `SELECT id FROM ${source(req.productCode, 'case_failure')} WHERE pipeline_id = ? AND case_name = ? AND failure_reason = ?`,
        [pipeline_id, case_name, failure_reason]
      );

      if (existing.length > 0) {
        // 更新现有记录
        const tr = test_result || 'auto_failed';
        const hr = handle_result || 'unhandle';
        const trd = test_result_detail ? JSON.stringify(test_result_detail) : null;
        const ft = failure_type || (test_result_detail?.failed_reason && FAILED_REASON_TO_FAILURE_TYPE[test_result_detail.failed_reason]) || '待确认';
        const ps = process_status || (handle_result && HANDLE_RESULT_TO_PROCESS_STATUS[handle_result]) || '待确认';
        await pool.query(
          'UPDATE case_failure SET failure_type = ?, process_status = ?, test_result = ?, test_result_detail = ?, handle_result = ?, result_desc = ?, update_time = NOW() WHERE id = ?',
          [ft, ps, tr, trd, hr, result_desc || null, existing[0].id]
        );
        invalidateFailuresTotalCache();
        return res.json({ success: true, id: existing[0].id });
      }

      // 创建新记录
      const tr = test_result || 'auto_failed';
      const hr = handle_result || 'unhandle';
      const trd = test_result_detail ? JSON.stringify(test_result_detail) : null;
      const ft = failure_type || (test_result_detail?.failed_reason && FAILED_REASON_TO_FAILURE_TYPE[test_result_detail.failed_reason]) || '待确认';
      const ps = process_status || (handle_result && HANDLE_RESULT_TO_PROCESS_STATUS[handle_result]) || '待确认';
      const [result] = await pool.query(
        `INSERT INTO case_failure (pipeline_id, case_id, case_name, failure_reason, failure_type, process_status, env_info, failure_count, test_result, test_result_detail, handle_result, result_desc, create_time, update_time)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, NOW(), NOW())`,
        [pipeline_id, case_name, case_name, failure_reason, ft, ps, env_info || '', tr, trd, hr, result_desc || null]
      );

      return res.json({ success: true, id: result.insertId });
    }

    const updates = [];
    const values = [];

    if (failure_type) { updates.push('failure_type = ?'); values.push(failure_type); }
    if (process_status) { updates.push('process_status = ?'); values.push(process_status); }
    if (issue_url !== undefined) { updates.push('issue_url = ?'); values.push(issue_url); }
    if (test_result) { updates.push('test_result = ?'); values.push(test_result); }
    if (test_result_detail !== undefined) { updates.push('test_result_detail = ?'); values.push(test_result_detail ? JSON.stringify(test_result_detail) : null); }
    if (handle_result) { updates.push('handle_result = ?'); values.push(handle_result); }
    if (result_desc !== undefined) { updates.push('result_desc = ?'); values.push(result_desc); }

    // 从新字段反向映射旧字段（如旧字段未传则自动推导）
    if (test_result_detail && test_result_detail.failed_reason && !failure_type) {
      const mapped = FAILED_REASON_TO_FAILURE_TYPE[test_result_detail.failed_reason];
      if (mapped) { updates.push('failure_type = ?'); values.push(mapped); }
    }
    if (handle_result && !process_status) {
      const mapped = HANDLE_RESULT_TO_PROCESS_STATUS[handle_result];
      if (mapped) { updates.push('process_status = ?'); values.push(mapped); }
    }

    if (updates.length === 0) {
      return res.status(400).json({ error: 'No fields to update' });
    }

    updates.push('update_time = NOW()');
    values.push(id);

    await pool.query(`UPDATE case_failure SET ${updates.join(', ')} WHERE id = ?`, values);
    invalidateFailuresTotalCache();
    res.json({ success: true });

    // 异步同步到 CRH（不阻塞响应）
    // 1. 同步当前记录的所有 case_duplicate_id
    // 2. 同步同聚合组（同 pipeline_id + real_case_name + failure_reason）的其他记录
    // 系统设置 sync_failure_to_crh 控制是否同步（默认 false，仅本地数据库修改）
    (async () => {
      try {
        if (!(await shouldSyncFailureToCrh())) {
          log.info(`[失败分类] sync_failure_to_crh=false 跳过 CRH 同步 record_id=${id}`);
          return;
        }
        const [rows] = await pool.query(
          `SELECT id, pipeline_id, real_case_name, failure_reason, case_id, case_duplicate_id, test_result, test_result_detail, handle_result, result_desc FROM ${source(req.productCode, 'case_failure')} WHERE id = ?`,
          [id]
        );
        if (rows.length === 0) return;
        const row = rows[0];
        const trd = typeof row.test_result_detail === 'string' ? JSON.parse(row.test_result_detail) : row.test_result_detail;
        const syncPayload = {
          test_result: row.test_result || 'auto_failed',
          test_result_detail: trd || {},
          handle_result: row.handle_result || 'unhandle',
          result_desc: row.result_desc || '',
          updater: updater || 'dfx-ops-console'
        };

        // 收集所有需要同步的 case_duplicate_id（当前记录 + 同聚合组的其他记录）
        // case_duplicate_id 为空时用 case_id 作为 fallback（case_id 本身就是 CRH 用例副本 ID）
        const allDupIds = new Set();
        const collectDupIds = (dupIdStr, fallbackCaseId) => {
          try {
            const ids = dupIdStr ? JSON.parse(dupIdStr) : [];
            if (Array.isArray(ids) && ids.length > 0) {
              ids.forEach(did => allDupIds.add(did));
              return;
            }
          } catch(e) {}
          // fallback: case_id 就是 CRH 用例副本 ID
          if (fallbackCaseId) allDupIds.add(fallbackCaseId);
        };

        // 当前记录
        collectDupIds(row.case_duplicate_id, row.case_id);

        // 同聚合组的其他记录（含 case_id fallback）
        const [siblings] = await pool.query(
          `SELECT case_id, case_duplicate_id FROM ${source(req.productCode, 'case_failure')} WHERE pipeline_id = ? AND real_case_name = ? AND failure_reason = ? AND id != ?`,
          [row.pipeline_id, row.real_case_name, row.failure_reason, id]
        );
        siblings.forEach(s => collectDupIds(s.case_duplicate_id, s.case_id));

        // 同时把当前记录的 case_id 也补充进 case_duplicate_id 数组（确保后续同步可用）
        if (row.case_id) {
          let curIds = [];
          try { curIds = row.case_duplicate_id ? JSON.parse(row.case_duplicate_id) : []; } catch(e) {}
          if (!Array.isArray(curIds)) curIds = [];
          if (!curIds.includes(row.case_id)) {
            curIds.push(row.case_id);
            pool.query('UPDATE case_failure SET case_duplicate_id = ? WHERE id = ?', [JSON.stringify(curIds), id]).catch(() => {});
          }
        }

        // 批量同步到 CRH
        let syncOk = 0, syncFail = 0;
        for (const dupId of allDupIds) {
          try {
            await updateCrhCaseResult(dupId, {
              case_id: dupId,
              resource_id: resource_id || '',
              ...syncPayload
            });
            syncOk++;
          } catch(e) {
            syncFail++;
            log.warn(`[CRH同步] case_duplicate_id=${dupId} 同步失败: ${e.message}`);
          }
        }
        log.info(`[CRH同步] 失败记录 ${id}: 同步${syncOk}个成功, ${syncFail}个失败`);

        // 同步更新同聚合组其他记录的标记字段（保持平台内一致）
        if (siblings.length > 0) {
          await pool.query(
            `UPDATE case_failure SET test_result = ?, test_result_detail = ?, handle_result = ?, result_desc = ?, update_time = NOW()
             WHERE pipeline_id = ? AND real_case_name = ? AND failure_reason = ? AND id != ?`,
            [row.test_result, row.test_result_detail, row.handle_result, row.result_desc,
             row.pipeline_id, row.real_case_name, row.failure_reason, id]
          );
          invalidateFailuresTotalCache();
        }
      } catch (e) {
        log.warn(`[CRH同步] 失败记录 ${id} 同步到 CRH 失败: ${e.message}`);
      }
    })();
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 提交失败原因issue
router.post('/api/failures/:id/issue', async (req, res) => {
  try {
    const { id } = req.params;
    const { baseUrl, project, token } = req.body;

    const gitlabConfig = externalService.gitlab.loadGitlabConfig().gitlab;
    const [failRows] = await pool.query(`SELECT * FROM ${source(req.productCode, 'case_failure')} WHERE id = ?`, [id]);

    if (failRows.length === 0) {
      return res.status(404).json({ error: '失败记录不存在' });
    }

    const failure = failRows[0];
    const gitlabToken = token || gitlabConfig.token || '';

    if (!gitlabToken && !req.productCode) {
      return res.status(401).json({ error: '缺少 GitLab 访问令牌' });
    }

    const issueData = {
      title: `失败：${failure.case_name}`,
      description: `**失败原因**: ${failure.failure_reason}\n**环境**: ${failure.env_info || '未知'}`,
      labels: gitlabConfig.labels || '待排查'
    };
    let result;
    if (req.productCode) {
      const cfg = externalService.gitlab.loadGitlabConfig();
      const repos = reposFor(cfg, req.productCode);
      const preferred = repos.find(repo => !repo.product_label_prefix) || repos[0];
      const target = project || preferred?.project;
      if (!target) return res.status(409).json({ error: '当前产品未配置提单仓库' });
      const targetBase = baseUrl || new URL(target, gitlabConfig.base_url).origin;
      const repo = requireRepo(cfg, req.productCode, targetBase, target);
      const targetToken = token || repo.token || (targetBase === gitlabConfig.base_url ? gitlabToken : '');
      if (!targetToken) return res.status(401).json({error:'缺少目标仓库的 GitLab 访问令牌'});
      const created = await require('./env').createGitLabIssue({ ...issueData, labels: labelsFor(issueData.labels, repo, req.productCode),
        baseUrl: targetBase, project: target, token: targetToken });
      result = { url: created.issue_url };
    } else {
      result = await externalService.gitlab.createIssue(issueData);
    }

    await pool.query('UPDATE case_failure SET issue_url = ? WHERE id = ?', [result.url, id]);

    res.json({ success: true, issue_url: result.url });
  } catch (error) {
    res.status(error.status || 500).json({ error: error.message });
  }
});

// ==================== 跨流水线失败分析API ====================

/**
 * 失败分析 tab 顶部总览卡片
 * GET /api/failures/overview
 * 返回 4 个卡片需要的指标：
 *   total                  失败总条数（按 failure_count 求和）
 *   unclassified_count     未分类条数（failure_type='待确认' 或 NULL）
 *   unclassified_pct       未分类占比
 *   top_failure_type       Top1 失败类型 {name, count}
 *   top_pipeline           Top1 失败流水线 {name, count}
 *   issue_linked_count     已挂 GitLab Issue 条数（issue_url 非空）
 *   type_distribution      failure_type 分布 [{name, count, pct}]
 *   process_distribution   process_status 分布 [{name, count}]
 */
router.get('/api/failures/overview', async (req, res) => {
  try {
    /*
     * 过滤口径必须和 /api/failures 列表完全一致，否则「卡片说 100 条、列表只有 20 条」。
     * 前端把用户选的时间范围 + 测试套 + 勾选的构建一起送进来：
     *   date_range   today/yesterday/7d/30d/all
     *   pipeline_ids 逗号分隔（测试套多选）
     *   build_ids    逗号分隔（上方列表勾选的构建）
     * case_failure 没有 build_id，用 case_result(build_id, case_id) 半连接，和列表同一写法。
     */
    const {
      date_range = 'all',
      pipeline_ids,
      build_ids,
    } = req.query;

    const cfTable = source(req.productCode, 'case_failure', 'cf');
    let scopeSql = '';
    const scopeParams = [];

    if (pipeline_ids) {
      const ids = String(pipeline_ids).split(',').map((s) => s.trim()).filter(Boolean);
      if (ids.length === 0) {
        return res.json({
          total: 0, unclassified_count: 0, unclassified_pct: 0,
          top_failure_type: { name: '-', count: 0 }, top_pipeline: { name: '-', count: 0 },
          issue_linked_count: 0, type_distribution: [], process_distribution: [],
        });
      }
      scopeSql += ` AND cf.pipeline_id IN (${ids.map(() => '?').join(',')})`;
      scopeParams.push(...ids);
    }

    if (build_ids) {
      const bids = String(build_ids).split(',').map((s) => s.trim()).filter(Boolean);
      if (bids.length === 0) {
        return res.json({
          total: 0, unclassified_count: 0, unclassified_pct: 0,
          top_failure_type: { name: '-', count: 0 }, top_pipeline: { name: '-', count: 0 },
          issue_linked_count: 0, type_distribution: [], process_distribution: [],
        });
      }
      const crTable = source(req.productCode, 'case_result', 'cr');
      scopeSql += ` AND (cf.pipeline_id, cf.case_id) IN (
        SELECT cr.pipeline_id, cr.case_id FROM ${crTable}
        WHERE cr.build_id IN (${bids.map(() => '?').join(',')})
      )`;
      scopeParams.push(...bids);
    }

    const dr = buildDateRangeClause(date_range);
    const whereSql = `WHERE 1=1${dr.sql}${scopeSql}`;
    const whereParams = [...dr.params, ...scopeParams];

    // 1) failure_type 分布 + 未分类统计
    const [typeRows] = await pool.query(`
      SELECT
        COALESCE(NULLIF(cf.failure_type, ''), '待确认') AS ft,
        SUM(cf.failure_count) AS cnt
      FROM ${cfTable}
      ${whereSql}
      GROUP BY ft
      ORDER BY cnt DESC
    `, whereParams);

    let total = 0;
    let unclassifiedCount = 0;
    const typeDist = [];
    for (const r of typeRows) {
      total += Number(r.cnt);
      if (r.ft === '待确认') unclassifiedCount = Number(r.cnt);
      typeDist.push({ name: r.ft, count: Number(r.cnt) });
    }
    typeDist.forEach(d => { d.pct = total > 0 ? Math.round(d.count * 100 / total) : 0; });

    const unclassifiedPct = total > 0 ? Math.round(unclassifiedCount * 100 / total) : 0;
    const topFailureType = typeDist.find(d => d.name !== '待确认') || { name: '-', count: 0 };

    // 2) Top1 失败流水线（在当前筛选范围内）
    const piTable = source(req.productCode, 'pipeline_info', 'pi');
    const [pipelineRows] = await pool.query(`
      SELECT cf.pipeline_id, pi.name AS pipeline_name, SUM(cf.failure_count) AS cnt
      FROM ${cfTable}
      LEFT JOIN ${piTable} ON pi.pipeline_id = cf.pipeline_id
      ${whereSql}
        AND cf.pipeline_id IS NOT NULL AND cf.pipeline_id != ''
      GROUP BY cf.pipeline_id, pi.name
      ORDER BY cnt DESC
      LIMIT 1
    `, whereParams);
    const topPipeline = pipelineRows[0]
      ? { name: pipelineRows[0].pipeline_name || pipelineRows[0].pipeline_id, count: Number(pipelineRows[0].cnt) }
      : { name: '-', count: 0 };

    // 3) 已挂 Issue 数
    const [issueRow] = await pool.query(`
      SELECT COUNT(*) AS cnt FROM ${cfTable}
      ${whereSql} AND cf.issue_url IS NOT NULL AND cf.issue_url != ''
    `, whereParams);
    const issueLinkedCount = Number(issueRow[0].cnt);

    // 4) process_status 分布
    const [procRows] = await pool.query(`
      SELECT
        COALESCE(NULLIF(cf.process_status, ''), '待确认') AS ps,
        SUM(cf.failure_count) AS cnt
      FROM ${cfTable}
      ${whereSql}
      GROUP BY ps
      ORDER BY cnt DESC
    `, whereParams);
    const procDist = procRows.map(r => ({ name: r.ps, count: Number(r.cnt) }));

    res.json({
      total,
      unclassified_count: unclassifiedCount,
      unclassified_pct: unclassifiedPct,
      top_failure_type: topFailureType,
      top_pipeline: topPipeline,
      issue_linked_count: issueLinkedCount,
      type_distribution: typeDist,
      process_distribution: procDist,
    });
  } catch (error) {
    log.error('[失败总览] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取所有流水线失败数据（支持筛选、排序、分页）
 */
router.get('/api/failures/all', async (req, res) => {
  try {
    const { page = 1, limit = 20, pipeline_id, pipeline_ids, build_ids, version, suite_type, case_name, failure_reason, failure_type, process_status, handle_result, pipeline_name, test_result, scene_id, group_similar = '0', date_range = 'all', sort = 'failure_count_desc' } = req.query;

    let whereClause = 'WHERE 1=1';
    const params = [];
    // 默认只看真正失败的（auto_failed），排除 unexecuted / passed 等非失败记录
    // 用户在前端可以通过 test_result=auto_failed,passed 显式选择其他状态
    if (!test_result) {
      whereClause += ' AND cf.test_result = ?';
      params.push('auto_failed');
    }

    if (pipeline_id) {
      whereClause += ' AND cf.pipeline_id = ?';
      params.push(pipeline_id);
    }
    /*
     * 按构建过滤：前端选中「哪几次执行」后，下方失败用例必须只显示那几次构建的用例。
     * case_failure 没有 build_id，只有 case_id，所以用 case_result(build_id, case_id) 做半连接。
     * 用 IN 子查询而不是 JOIN，避免一个用例在多次构建里重复时把失败次数放大。
     */
    if (build_ids) {
      const bids = String(build_ids).split(',').map((item) => item.trim()).filter(Boolean);
      if (bids.length === 0) {
        return res.json({ data: [], total: 0, page: parseInt(page), limit: parseInt(limit) });
      }
      // source() 传入 alias 时它自己会补上别名，不能再手动加 'cr'
      const crTable = source(req.productCode, 'case_result', 'cr');
      whereClause += ` AND (cf.pipeline_id, cf.case_id) IN (
        SELECT cr.pipeline_id, cr.case_id FROM ${crTable}
        WHERE cr.build_id IN (${bids.map(() => '?').join(',')})
      )`;
      params.push(...bids);
    }
    // 多流水线过滤：前端「测试套多选」直接映射到这里（测试套 == 流水线）
    if (pipeline_ids) {
      const ids = String(pipeline_ids).split(',').map((item) => item.trim()).filter(Boolean);
      if (ids.length === 0) {
        return res.json({ data: [], total: 0, page: parseInt(page), limit: parseInt(limit) });
      }
      whereClause += ` AND cf.pipeline_id IN (${ids.map(() => '?').join(',')})`;
      params.push(...ids);
    }
    if (scene_id) {
      // 按场景过滤：取场景内所有 pipeline_id，匹配任一即可
      const [sceneRows] = await pool.query(
        `SELECT pipeline_id FROM ${source(req.productCode, 'test_scene_pipeline')} WHERE scene_id = ?`,
        [scene_id]
      );
      if (sceneRows.length === 0) {
        return res.json({ data: [], total: 0, page: parseInt(page), limit: parseInt(limit) });
      }
      const placeholders = sceneRows.map(() => '?').join(',');
      whereClause += ` AND cf.pipeline_id IN (${placeholders})`;
      params.push(...sceneRows.map(r => r.pipeline_id));
    }
    if (version) {
      whereClause += ' AND p.version = ?';
      params.push(version);
    }
    if (suite_type) {
      whereClause += ' AND p.suite_type = ?';
      params.push(suite_type);
    }
    if (case_name) {
      whereClause += ' AND (cf.real_case_name LIKE ? OR cf.case_name LIKE ?)';
      params.push(`%${case_name}%`, `%${case_name}%`);
    }
    if (failure_reason) {
      whereClause += ' AND cf.failure_reason LIKE ?';
      params.push(`%${failure_reason}%`);
    }
    if (failure_type) {
      const items = String(failure_type).split(',').filter(Boolean);
      if (items.length === 1) {
        whereClause += ' AND cf.failure_type = ?';
        params.push(items[0]);
      } else if (items.length > 1) {
        whereClause += ` AND cf.failure_type IN (${items.map(() => '?').join(',')})`;
        params.push(...items);
      }
    }
    if (process_status) {
      whereClause += ' AND cf.process_status = ?';
      params.push(process_status);
    }
    if (pipeline_name) {
      whereClause += ' AND p.name LIKE ?';
      params.push(`%${pipeline_name}%`);
    }
    if (handle_result) {
      const items = String(handle_result).split(',').filter(Boolean);
      if (items.length === 1) {
        whereClause += ' AND cf.handle_result = ?';
        params.push(items[0]);
      } else if (items.length > 1) {
        whereClause += ` AND cf.handle_result IN (${items.map(() => '?').join(',')})`;
        params.push(...items);
      }
    }
    if (test_result) {
      const items = String(test_result).split(',').filter(Boolean);
      if (items.length === 1) {
        whereClause += ' AND cf.test_result = ?';
        params.push(items[0]);
      } else if (items.length > 1) {
        whereClause += ` AND cf.test_result IN (${items.map(() => '?').join(',')})`;
        params.push(...items);
      }
    }
    // 时间范围过滤（today/yesterday/7d/all）
    const dr = buildDateRangeClause(date_range);
    if (dr.sql) {
      whereClause += dr.sql;
      params.push(...dr.params);
    }

    // 排序
    // stage1 全量分组结果缓存（30s），所有翻页/排序/搜索都从内存切片
    // stage2 只用 50 个 id 回 JOIN case_failure 取详情字段
    // 排序字段 last_occurrence 已弃用，统一改用 create_time（构建创建时间）
    let sortField = 'failure_count';
    let sortDir = 'DESC';
    if (sort) {
      const sortMap = {
        'failure_count': 'failure_count',
        'last_occurrence': 'create_time',  // 兼容前端旧参数，实际按 create_time 排序
        'create_time': 'create_time',
        'failure_reason': 'failure_reason',
        'pipeline_name': 'pipeline_name',
        'case_name': 'case_name',
      };
      const m = sort.match(/^(.+?)_(asc|desc)$/);
      if (m && sortMap[m[1]]) {
        sortField = sortMap[m[1]];
        sortDir = m[2].toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
      }
    }

    // stage1：全量分组（缓存命中时直接从内存切片）
    // 始终 JOIN pipeline_info + 投影 case_name，让所有排序共用同一缓存 key
    // 不同 whereClause/filter 才分开缓存，sort 共用
    const stage1PipelineJoin = `LEFT JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON cf.pipeline_id = p.pipeline_id`;

    // 缓存 key：只依赖 whereClause + params，sort 共用
    const stage1CacheKey = `failures:stage1:${req.productCode ? req.productCode + ':' : ''}${whereClause}:${JSON.stringify(params)}`;
    let groupRows = failuresGroupCache.get(stage1CacheKey);
    if (!groupRows) {
      const [r] = await pool.query(
        `SELECT
           cf.pipeline_id,
           TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf.real_case_name, ' (', 1)) as real_case_name,
           cf.failure_reason,
           MAX(cf.id) as id,
           COUNT(*) as failure_count,
           MAX(cf.create_time) as last_occurrence,
           MAX(cf.create_time) as create_time,
           MAX(cf.case_name) as case_name,
           MAX(p.name) as pipeline_name,
           MAX(p.version) as version,
           MAX(p.suite_type) as suite_type,
           MAX(p.tester) as tester
         FROM ${source(req.productCode, 'case_failure', 'cf')}
         ${stage1PipelineJoin}
         ${whereClause}
         GROUP BY cf.pipeline_id,
                  TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf.real_case_name, ' (', 1)),
                  cf.failure_reason`,
        params
      );
      groupRows = { value: r, ts: Date.now() };
      failuresGroupCache.set(stage1CacheKey, groupRows);
    }
    const allGroupsRaw = groupRows.value;
    // 相似原因归并：把 IP/UUID/数字/时间戳替换为占位符后按归并 signature 全局聚合
    // 跨流水线合并（同 signature 不同 pipeline_id 合为一组），保留涉及的 pipeline 列表
    const useGroupSimilar = String(group_similar) === '1' || String(group_similar) === 'true';
    let allGroups;
    if (useGroupSimilar) {
      // 相似原因归并：跨流水线合并（同 signature 不同 pipeline_id 合并）的逻辑只用于「按相似原因」左侧聚合视图。
      // 这里是「按用例列表」视图，应保留 pipeline_id + case_name 维度，只对 failure_reason 做归并，
      // 否则同一签名跨多个用例累加，失败次数会变成「该签名跨所有用例所有流水线的总和」，对单条用例无意义。
      // 归并 key 改为 pipeline_id + real_case_name(剥后缀) + signature
      const map = new Map();
      for (const r of allGroupsRaw) {
        const sig = normalizeFailureReason(r.failure_reason);
        const caseName = r.real_case_name;
        const groupKey = `${r.pipeline_id}||${caseName}||${sig}`;
        const rCount = parseInt(r.failure_count, 10) || 0;
        const cur = map.get(groupKey);
        if (!cur) {
          map.set(groupKey, {
            ...r,
            failure_reason: r.failure_reason,  // 保留原始 reason 作为代表展示
            group_signature: sig,
            group_member_count: 1,
            failure_count: rCount,
            pipeline_count: 1,
            pipeline_names: r.pipeline_name ? [r.pipeline_name] : [],
            member_reasons: [r.failure_reason],
          });
        } else {
          cur.failure_count = (parseInt(cur.failure_count, 10) || 0) + rCount;
          if (!cur.last_occurrence || (r.last_occurrence && r.last_occurrence > cur.last_occurrence)) cur.last_occurrence = r.last_occurrence;
          if (!cur.create_time || (r.create_time && r.create_time > cur.create_time)) cur.create_time = r.create_time;
          if (r.id > cur.id) cur.id = r.id;
          cur.group_member_count += 1;
          if (r.pipeline_name && cur.pipeline_names.indexOf(r.pipeline_name) === -1) {
            cur.pipeline_names.push(r.pipeline_name);
            cur.pipeline_count = cur.pipeline_names.length;
          }
          if (r.failure_reason && cur.member_reasons.indexOf(r.failure_reason) === -1) {
            cur.member_reasons.push(r.failure_reason);
          }
        }
      }
      allGroups = Array.from(map.values());
    } else {
      // 非 group_similar：也强制 failure_count 为 number
      allGroups = allGroupsRaw.map(r => ({ ...r, failure_count: parseInt(r.failure_count, 10) || 0 }));
    }
    const total = allGroups.length;

    // 内存排序
    // Date 对象用 getTime() 比较，避免 String() 转换（23K 行 × 多次比较会很慢）
    const sortKey = sortField;
    const dir = sortDir === 'ASC' ? 1 : -1;
    allGroups.sort((a, b) => {
      const va = a[sortKey];
      const vb = b[sortKey];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      // Date 对象 / number
      if (va instanceof Date && vb instanceof Date) return (va - vb) * dir;
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
      // 字符串：直接按字符比较
      const sa = String(va);
      const sb = String(vb);
      return (sa < sb ? -1 : sa > sb ? 1 : 0) * dir;
    });

    // 内存切片
    const offset = (parseInt(page) - 1) * parseInt(limit);
    const pageGroups = allGroups.slice(offset, offset + parseInt(limit));
    if (pageGroups.length === 0) {
      return res.json({ data: [], total, page: parseInt(page), limit: parseInt(limit) });
    }

    // stage2：用 50 个 id 回 JOIN case_failure 取完整字段
    // pipeline_name/version/suite_type/tester 都从 stage1 缓存合并，stage2 不再 JOIN pipeline_info
    const pageIds = pageGroups.map(r => r.id);
    const placeholders = pageIds.map(() => '?').join(',');
    const [rawRows] = await pool.query(
      `SELECT
          cf2.id, cf2.pipeline_id,
          TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(cf2.real_case_name, ' (', 1)) as real_case_name,
          cf2.failure_reason,
          cf2.case_id, cf2.case_name, cf2.env_info, cf2.failure_type,
          cf2.process_status, cf2.issue_url, cf2.update_time,
          cf2.test_result, cf2.test_result_detail, cf2.handle_result, cf2.result_desc
       FROM ${source(req.productCode, 'case_failure', 'cf2')}
       WHERE cf2.id IN (${placeholders})
       ORDER BY FIELD(cf2.id, ${placeholders})`,
      [...pageIds, ...pageIds]
    );

    // 用 stage1 缓存合并 failure_count / last_occurrence / create_time / pipeline_name 等
    const gMap = new Map(pageGroups.map(r => [r.id, r]));
    const rows = rawRows.map(r => {
      const g = gMap.get(r.id) || {};
      return {
        ...r,
        failure_count: parseInt(g.failure_count, 10) || 0,
        last_occurrence: g.last_occurrence,
        create_time: g.create_time,
        pipeline_name: g.pipeline_name || '',
        version: g.version || '',
        suite_type: g.suite_type || '',
        tester: g.tester || '',
        // group_similar=1 时的归并元数据（之前丢失）
        group_signature: g.group_signature,
        group_member_count: g.group_member_count,
        pipeline_count: g.pipeline_count,
        pipeline_names: g.pipeline_names,
        member_reasons: g.member_reasons,
      };
    });

    res.json({
      data: rows,
      total: total,
      page: parseInt(page),
      limit: parseInt(limit)
    });
  } catch (error) {
    log.error('[失败分析] 获取数据失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// CRH 对齐的枚举选项（前端分类编辑表单使用）
const { TEST_RESULT_OPTIONS, HANDLE_RESULT_OPTIONS, FAIL_REASON_OPTIONS, BLOCKED_REASON_OPTIONS } = require('../export_service/crh/case_sync');

router.get('/api/failures/crh-options', (req, res) => {
  res.json({
    test_result_options: TEST_RESULT_OPTIONS,
    handle_result_options: HANDLE_RESULT_OPTIONS,
    fail_reason_options: FAIL_REASON_OPTIONS,
    blocked_reason_options: BLOCKED_REASON_OPTIONS
  });
});

/**
 * 按失败原因聚合查询
 * GET /api/failures/grouped-by-reason?keyword=&pipeline_id=&min_count=&limit=
 * 返回每个 failure_reason 的失败次数、涉及流水线数、涉及记录ID
 */
router.get('/api/failures/grouped-by-reason', async (req, res) => {
  try {
    const { keyword, pipeline_id, pipeline_ids, build_ids, min_count = 1, limit = 100, group_similar = '0', date_range = 'all' } = req.query;
    const params = [];
    let where = "WHERE cf.test_result = 'auto_failed'";
    if (keyword) {
      where += ' AND cf.failure_reason LIKE ?';
      params.push(`%${keyword}%`);
    }
    if (pipeline_id) {
      where += ' AND cf.pipeline_id = ?';
      params.push(pipeline_id);
    }
    if (pipeline_ids) {
      const ids = String(pipeline_ids).split(',').map((item) => item.trim()).filter(Boolean);
      if (ids.length === 0) return res.json({ data: [], total: 0 });
      where += ` AND cf.pipeline_id IN (${ids.map(() => '?').join(',')})`;
      params.push(...ids);
    }
    // 同上：与失败列表共用同一批构建，保证「上方列出的执行」和「下方相似原因」口径一致
    if (build_ids) {
      const bids = String(build_ids).split(',').map((item) => item.trim()).filter(Boolean);
      if (bids.length === 0) return res.json({ data: [], total: 0 });
      const crTable = source(req.productCode, 'case_result', 'cr');
      where += ` AND (cf.pipeline_id, cf.case_id) IN (
        SELECT cr.pipeline_id, cr.case_id FROM ${crTable}
        WHERE cr.build_id IN (${bids.map(() => '?').join(',')})
      )`;
      params.push(...bids);
    }
    const dr = buildDateRangeClause(date_range);
    if (dr.sql) {
      where += dr.sql;
      params.push(...dr.params);
    }
    const minCount = parseInt(min_count) || 1;
    const limitN = Math.min(parseInt(limit) || 100, 500);
    const useSimilar = String(group_similar) === '1' || String(group_similar) === 'true';

    // 先拉精确分组，再 JS 层归并（跨流水线聚合 signature）
    const [rawRows] = await pool.query(
      `SELECT cf.failure_reason as failure_reason,
            cf.pipeline_id as pipeline_id,
            COUNT(*) as fail_count,
            COUNT(DISTINCT cf.pipeline_id) as pipeline_count,
            SUM(CASE WHEN cf.handle_result IS NULL OR cf.handle_result = 'unhandle' THEN 1 ELSE 0 END) as unhandled_count,
            MAX(cf.id) as id,
            MAX(cf.create_time) as last_occurrence,
            MAX(p.name) as pipeline_name
       FROM ${source(req.productCode, 'case_failure', 'cf')}
       LEFT JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON cf.pipeline_id = p.pipeline_id
       ${where}
       GROUP BY cf.failure_reason, cf.pipeline_id
       HAVING fail_count >= ?
       ORDER BY fail_count DESC
       LIMIT ?`,
      [...params, minCount, useSimilar ? limitN * 5 : limitN]
    );

    let rows;
    if (useSimilar) {
      const map = new Map();
      for (const r of rawRows) {
        const sig = normalizeFailureReason(r.failure_reason);
        const rCount = parseInt(r.fail_count, 10) || 0;  // 强制 number
        const cur = map.get(sig);
        if (!cur) {
          map.set(sig, {
            failure_reason: r.failure_reason,  // 代表原文
            group_signature: sig,
            fail_count: rCount,
            pipeline_count: 1,
            pipeline_names: r.pipeline_name ? [r.pipeline_name] : [],
            unhandled_count: parseInt(r.unhandled_count, 10) || 0,
            member_reasons: [r.failure_reason],
            last_occurrence: r.last_occurrence,
          });
        } else {
          cur.fail_count = (parseInt(cur.fail_count, 10) || 0) + rCount;
          cur.unhandled_count = (parseInt(cur.unhandled_count, 10) || 0) + (parseInt(r.unhandled_count, 10) || 0);
          if (r.pipeline_name && cur.pipeline_names.indexOf(r.pipeline_name) === -1) {
            cur.pipeline_names.push(r.pipeline_name);
            cur.pipeline_count = cur.pipeline_names.length;
          }
          if (r.failure_reason && cur.member_reasons.indexOf(r.failure_reason) === -1) {
            cur.member_reasons.push(r.failure_reason);
          }
          if (!cur.last_occurrence || (r.last_occurrence && r.last_occurrence > cur.last_occurrence)) cur.last_occurrence = r.last_occurrence;
        }
      }
      rows = Array.from(map.values())
        .filter(r => r.fail_count >= minCount)
        .sort((a, b) => b.fail_count - a.fail_count)
        .slice(0, limitN);
    } else {
      rows = rawRows.map(r => ({
        failure_reason: r.failure_reason,
        fail_count: parseInt(r.fail_count, 10) || 0,
        pipeline_count: parseInt(r.pipeline_count, 10) || 0,
        unhandled_count: parseInt(r.unhandled_count, 10) || 0,
      }));
    }
    res.json({ data: rows, total: rows.length });
  } catch (error) {
    log.error('[失败原因聚合] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 按原始 failure_reason 数组批量查询失败用例（用于「相似原因分组」右侧详情）
 * GET /api/failures/by-reasons?reasons=reason1||reason2||...&pipeline_id=xxx&limit=200
 * reasons 用 || 分隔（避免 reason 内含逗号导致拆分错乱）
 */
router.get('/api/failures/by-reasons', async (req, res) => {
  try {
    const { reasons, pipeline_id, pipeline_ids, build_ids, limit = 200, date_range = 'all' } = req.query;
    if (!reasons) return res.json({ data: [], total: 0 });
    const reasonList = String(reasons).split('||').filter(Boolean);
    if (reasonList.length === 0) return res.json({ data: [], total: 0 });

    const params = [];
    let where = "WHERE cf.test_result = 'auto_failed'";
    where += ` AND cf.failure_reason IN (${reasonList.map(() => '?').join(',')})`;
    params.push(...reasonList);
    if (pipeline_id) {
      where += ' AND cf.pipeline_id = ?';
      params.push(pipeline_id);
    }
    if (pipeline_ids) {
      const ids = String(pipeline_ids).split(',').map((item) => item.trim()).filter(Boolean);
      if (ids.length === 0) return res.json({ data: [], total: 0 });
      where += ` AND cf.pipeline_id IN (${ids.map(() => '?').join(',')})`;
      params.push(...ids);
    }
    // 相似原因右侧详情也要落在同一批构建上，否则点开分组看到的用例和上方列表对不上
    if (build_ids) {
      const bids = String(build_ids).split(',').map((item) => item.trim()).filter(Boolean);
      if (bids.length === 0) return res.json({ data: [], total: 0 });
      const crTable = source(req.productCode, 'case_result', 'cr');
      where += ` AND (cf.pipeline_id, cf.case_id) IN (
        SELECT cr.pipeline_id, cr.case_id FROM ${crTable}
        WHERE cr.build_id IN (${bids.map(() => '?').join(',')})
      )`;
      params.push(...bids);
    }
    const dr = buildDateRangeClause(date_range);
    if (dr.sql) {
      where += dr.sql;
      params.push(...dr.params);
    }
    const limitN = Math.min(parseInt(limit) || 200, 1000);

    const [rows] = await pool.query(
      `SELECT cf.id, cf.pipeline_id, cf.failure_reason, cf.failure_type, cf.handle_result,
              cf.test_result, cf.case_name, cf.real_case_name, cf.create_time as last_occurrence,
              cf.create_time, cf.process_status, p.name as pipeline_name, p.version, p.suite_type, p.tester
       FROM ${source(req.productCode, 'case_failure', 'cf')}
       LEFT JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON cf.pipeline_id = p.pipeline_id
       ${where}
       ORDER BY cf.create_time DESC
       LIMIT ?`,
      [...params, limitN]
    );
    res.json({ data: rows, total: rows.length });
  } catch (error) {
    log.error('[按原因查用例] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 自动分类规则：按 failure_reason 文本正则匹配，归到 7 类 failure_type 之一。
 * 规则按顺序匹配，命中即归类。重复执行幂等（已分类的不再覆盖）。
 * 顺序很重要：越具体的规则越靠前。
 */
const FAILURE_AUTOCLASSIFY_RULES = [
  // 缺少环境：资源池里根本没这个资源 / 环境缺镜像 / SCP 纳管未配置
  {
    failure_type: '缺少环境',
    patterns: [
      'ResourceNotExist\\w*Error',
      '没有找到存储',
      '没有空闲的_\\w+资源',
      '未找到集群IP.*的az_id',
      'ids为None.*请传入ids',
      '资源申请条件为空',
      'NoneRemoteServerAllocated.*0 remote server allocated',
      '没有空闲的_\\w+',
      '无可用NFV镜像',
      '环境中无.*NFV.*镜像',
      '未在 SCP 纳管.*集群列表中找到',
      '缺少参数.*storage_tag_id',
      '当前模板.*不存在对应的ARM模板',
      '未找到非 ISO 镜像',
      '可用镜像.*空',
      '资源树中既无 classic 也无 vpc 网络',
    ],
  },
  // 基础设施：网络、连接、超时、命令执行失败、存储负载过高
  {
    failure_type: '基础设施',
    patterns: [
      'HTTPSConnectionPool',
      'ConnectionError',
      'RequestError.*host',
      'TimeoutException.*过了\\d+\\s*s',
      'OSError.*执行命令失败',
      'Connection.*timed out',
      'connect.*timeout',
      'TimeoutError.*timed out',
      'CommandFailedError.*执行命令失败',
      'timed out\\b',
      '存储.*已经负载过高',
      '可配置空间为0',
      '登录用户过多',
    ],
  },
  // 环境故障：环境本身的健康问题（认证/SSH/集群状态/SSH 连接失败）
  {
    failure_type: '环境故障',
    patterns: [
      'SCP虚拟机SSH不可达',
      '主备模式下备节点.*未恢复正常',
      'vm_channel激活失败',
      'identity check error',
      '请输入验证码',
      '用户名不存在或密码错误',
      'admin scope登录失败',
      '获取资源池列表失败: 401',
      'scope.*40[13]',
      '\\[ApiFail\\]用户名不存在',
      'SCP集群状态异常.*offline',
      '集群状态异常.*offline',
      '实际.*offline',
      '\\[ApiFail\\]未找到节点可访问目标位置',
      '\\[ApiFail\\]未获取到节点可访问目标存储',
      'WaitUntilException.*创建ssh连接失败',
      'ssh连接失败',
    ],
  },
  // 自动化问题：脚本本身 bug
  {
    failure_type: '自动化问题',
    patterns: [
      'IndexError',
      'AttributeError.*NoneType',
      'AttributeError.*list.*object.*has no attribute',
      'AttributeError.*has no attribute',
      'TypeError.*cannot unpack',
      'TypeError',
      'KeyError',
      'ValueError',
      'cannot unpack non-iterable',
      'sub selector of the selector is not a class',
      'list index out of range',
      'the first sub selector.*not a class',
    ],
  },
  // 产品 bug：日志检查、断言、功能不通过
  {
    failure_type: '产品bug',
    patterns: [
      'LogException.*期望日志',
      '期望日志status为success.*实际为failed',
      '日志预检查失败',
      'assert False',
      'AssertionError.*实际.*期望',
      'AssertionError.*期望.*实际',
      '\\[TaskFail\\]导入虚拟机失败',
      '\\[ApiFail\\]获取存储卷列表信息失败',
    ],
  },
  // 测试设计：依赖数据未找到
  {
    failure_type: '测试设计',
    patterns: [
      'DependentNotFoundError',
      'Found 0 data.*but only one is needed',
      'do not found the data of',
    ],
  },
  // 产品变更：旧用例不适用新版本
  {
    failure_type: '产品变更',
    patterns: [
      'api args has not param',
      '未找到.*az_id.*当前集群列表',
    ],
  },
];

function classifyFailureReason(reason) {
  if (!reason) return null;
  for (const rule of FAILURE_AUTOCLASSIFY_RULES) {
    for (const p of rule.patterns) {
      try {
        if (new RegExp(p).test(reason)) return rule.failure_type;
      } catch (e) {
        // 非法正则跳过
      }
    }
  }
  return null;
}

/**
 * POST /api/failures/auto-classify
 * 按正则规则给「待确认」状态的失败记录批量标 failure_type。
 * 不动 process_status / handle_result / test_result（避免污染 CRH 同步状态）。
 * 不触发 CRH 同步（仅本地数据库修改）。
 *
 * body: {
 *   dry_run: true|false   默认 true，仅返回每类会命中多少条，不写库
 *   limit:  number        默认 0 = 全部待确认记录
 * }
 *
 * 返回: { dry_run, total_pending, classified: {缺少环境:N,...}, unmatched, sample_unmatched: [...] }
 */
router.post('/api/failures/auto-classify', async (req, res) => {
  try {
    const dry_run = req.body.dry_run !== false;
    const limit = parseInt(req.body.limit, 10) || 0;

    // 拉所有「待确认」记录的 id + failure_reason
    const sql = limit > 0
      ? `SELECT id, failure_reason FROM ${source(req.productCode, 'case_failure')} WHERE failure_type = ? OR failure_type IS NULL ORDER BY id DESC LIMIT ?`
      : `SELECT id, failure_reason FROM ${source(req.productCode, 'case_failure')} WHERE failure_type = ? OR failure_type IS NULL ORDER BY id DESC`;
    const params = limit > 0 ? ['待确认', limit] : ['待确认'];
    const [rows] = await pool.query(sql, params);

    const classified = {};
    const unmatchedIds = [];
    const matchedGroups = {}; // failure_type → [{id, reason}]

    for (const r of rows) {
      const ft = classifyFailureReason(r.failure_reason);
      if (ft) {
        classified[ft] = (classified[ft] || 0) + 1;
        if (!matchedGroups[ft]) matchedGroups[ft] = [];
        matchedGroups[ft].push({ id: r.id, reason: r.failure_reason });
      } else {
        unmatchedIds.push(r.id);
      }
    }

    const totalPending = rows.length;
    const matchedCount = Object.values(classified).reduce((s, n) => s + n, 0);

    if (!dry_run && matchedCount > 0) {
      // 按类批量 UPDATE，每类一次 SQL
      let updatedTotal = 0;
      for (const [ft, items] of Object.entries(matchedGroups)) {
        const ids = items.map(x => x.id);
        const placeholders = ids.map(() => '?').join(',');
        await pool.query(
          `UPDATE case_failure SET failure_type = ?, update_time = NOW() WHERE id IN (${placeholders})`,
          [ft, ...ids]
        );
        updatedTotal += ids.length;
      }
      invalidateFailuresTotalCache();
      log.info(`[自动分类] 实写 ${updatedTotal} 条 (待确认总数 ${totalPending}, 未匹配 ${unmatchedIds.length})`);
    } else if (dry_run) {
      log.info(`[自动分类] Dry-run 预演 (待确认 ${totalPending}, 命中 ${matchedCount}, 未匹配 ${unmatchedIds.length})`);
    }

    res.json({
      dry_run,
      total_pending: totalPending,
      matched: matchedCount,
      unmatched: unmatchedIds.length,
      classified,
      sample_unmatched: rows.filter(r => unmatchedIds.includes(r.id)).slice(0, 10).map(r => (r.failure_reason || '').substring(0, 120)),
    });
  } catch (error) {
    log.error('[自动分类] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 按失败原因批量标注
 * POST /api/failures/batch-mark
 * body: { failure_reason | failure_reasons, test_result, test_result_detail, handle_result, result_desc, pipeline_id? }
 *   - failure_reason: 单个失败原因文本（旧用法，保留兼容）
 *   - failure_reasons: 多个失败原因文本数组（新用法，按选中的多条 case 批量标注）
 * 同步更新所有匹配的 case_failure 记录 + 异步批量同步到 CRH
 */
router.post('/api/failures/batch-mark', async (req, res) => {
  try {
    const { failure_reason, failure_reasons, case_ids, test_result, test_result_detail, handle_result, result_desc, pipeline_id, updater } = req.body;

    // 反向映射旧字段
    const ft = (test_result_detail && test_result_detail.failed_reason) ? (FAILED_REASON_TO_FAILURE_TYPE[test_result_detail.failed_reason] || '待确认') : '待确认';
    const ps = handle_result ? (HANDLE_RESULT_TO_PROCESS_STATUS[handle_result] || '待确认') : '待确认';
    const trdJson = test_result_detail ? JSON.stringify(test_result_detail) : null;

    // 优先级：case_ids（按主键 id 精确匹配） > failure_reasons（多个 reason 文本） > failure_reason（单个 reason 文本）
    let rows = [];
    let whereClause = '';
    let queryParams = [];

    if (Array.isArray(case_ids) && case_ids.length > 0) {
      // 按主键 id 精确匹配选中行
      const idList = case_ids.map(Number).filter(n => Number.isInteger(n) && n > 0);
      if (idList.length === 0) return res.status(400).json({ error: 'case_ids 必须是有效的正整数数组' });
      const placeholders = idList.map(() => '?').join(',');
      whereClause = `WHERE id IN (${placeholders})`;
      queryParams = idList;
      if (pipeline_id) { whereClause += ' AND pipeline_id = ?'; queryParams.push(pipeline_id); }
      [rows] = await pool.query(
        `SELECT id, pipeline_id, real_case_name, case_id, case_duplicate_id, failure_reason FROM ${source(req.productCode, 'case_failure')} ${whereClause}`,
        queryParams
      );
    } else {
      // 按 failure_reason 文本批量匹配
      const reasonList = Array.isArray(failure_reasons) && failure_reasons.length > 0
        ? failure_reasons.map(s => s && s.trim()).filter(Boolean)
        : (failure_reason ? [failure_reason.trim()] : []);
      if (reasonList.length === 0) return res.status(400).json({ error: 'case_ids 或 failure_reason 或 failure_reasons 必填' });
      const placeholders = reasonList.map(() => '?').join(',');
      queryParams = [...reasonList];
      whereClause = `WHERE failure_reason IN (${placeholders})`;
      if (pipeline_id) { whereClause += ' AND pipeline_id = ?'; queryParams.push(pipeline_id); }
      [rows] = await pool.query(
        `SELECT id, pipeline_id, real_case_name, case_id, case_duplicate_id, failure_reason FROM ${source(req.productCode, 'case_failure')} ${whereClause}`,
        queryParams
      );
    }

    if (rows.length === 0) {
      return res.json({ success: true, updated: 0, message: '无匹配记录' });
    }

    if (!test_result) return res.status(400).json({ error: 'test_result 必填' });

    // 批量更新平台侧记录（按主键 id 列表精确更新）
    const idPlaceholders = rows.map(() => '?').join(',');
    const updateParams = [test_result, trdJson, handle_result || 'unhandle', result_desc || null, ft, ps, ...rows.map(r => r.id)];
    await pool.query(
      `UPDATE case_failure
       SET test_result = ?, test_result_detail = ?, handle_result = ?, result_desc = ?, failure_type = ?, process_status = ?, update_time = NOW()
       WHERE id IN (${idPlaceholders})`,
      updateParams
    );
    // 主动失效 total 缓存（数据变更后 total 可能变化）
    invalidateFailuresTotalCache();

    const updatedIds = rows.map(r => r.id);
    res.json({ success: true, updated: rows.length, ids: updatedIds });

    // 异步批量同步到 CRH
    // 系统设置 sync_failure_to_crh 控制是否同步（默认 false，仅本地数据库修改）
    (async () => {
      if (!(await shouldSyncFailureToCrh())) {
        const reasonPreview = (failure_reason || (Array.isArray(failure_reasons) ? failure_reasons.join(' | ') : '') || `[case_ids 模式: ${rows.length}条]`).substring(0, 50);
        log.info(`[CRH批量同步] sync_failure_to_crh=false 跳过 failure_reason=${reasonPreview} records=${rows.length}`);
        return;
      }
      let syncOk = 0, syncFail = 0;
      const allDupIds = new Set();
      for (const row of rows) {
        // 收集 case_duplicate_id，fallback 用 case_id
        let dupIds = [];
        try { dupIds = row.case_duplicate_id ? JSON.parse(row.case_duplicate_id) : []; } catch(e) { dupIds = []; }
        if (!Array.isArray(dupIds) || dupIds.length === 0) {
          if (row.case_id) dupIds = [row.case_id];
        }
        dupIds.forEach(did => allDupIds.add(did));
      }

      for (const dupId of allDupIds) {
        try {
          await updateCrhCaseResult(dupId, {
            case_id: dupId,
            test_result,
            test_result_detail: test_result_detail || {},
            handle_result: handle_result || 'unhandle',
            result_desc: result_desc || '',
            updater: updater || 'dfx-ops-console'
          });
          syncOk++;
        } catch(e) {
          syncFail++;
          log.warn(`[CRH批量同步] case_duplicate_id=${dupId} 失败: ${e.message}`);
        }
      }
      const reasonPreview = (failure_reason || (Array.isArray(failure_reasons) ? failure_reasons.join(' | ') : '') || `[case_ids 模式: ${rows.length}条]`).substring(0, 50);
      log.info(`[CRH批量同步] failure_reason=${reasonPreview}: 平台${rows.length}条, CRH同步${syncOk}个成功, ${syncFail}个失败`);

      // 把 case_id 回填到 case_duplicate_id（确保后续可重试）
      for (const row of rows) {
        if (!row.case_id) continue;
        let curIds = [];
        try { curIds = row.case_duplicate_id ? JSON.parse(row.case_duplicate_id) : []; } catch(e) { curIds = []; }
        if (!Array.isArray(curIds)) curIds = [];
        if (!curIds.includes(row.case_id)) {
          curIds.push(row.case_id);
          try { await pool.query('UPDATE case_failure SET case_duplicate_id = ? WHERE id = ?', [JSON.stringify(curIds), row.id]); } catch(e) {}
        }
      }
    })();
  } catch (error) {
    log.error('[批量标注] 失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取筛选选项
 */
router.get('/api/failures/filter-options', async (req, res) => {
  try {
    const [pipelines] = await pool.query(
      `SELECT DISTINCT pipeline_id, name FROM ${source(req.productCode, 'pipeline_info')} WHERE name IS NOT NULL ORDER BY name`
    );
    const [versions] = await pool.query(
      `SELECT DISTINCT version FROM ${source(req.productCode, 'pipeline_info')} WHERE version IS NOT NULL ORDER BY version DESC`
    );
    const [suiteTypes] = await pool.query(
      `SELECT DISTINCT suite_type FROM ${source(req.productCode, 'pipeline_info')} WHERE suite_type IS NOT NULL ORDER BY suite_type`
    );
    const [failureTypes] = await pool.query(
      `SELECT DISTINCT failure_type FROM ${source(req.productCode, 'case_failure')} WHERE failure_type IS NOT NULL ORDER BY failure_type`
    );
    const [processStatuses] = await pool.query(
      `SELECT DISTINCT process_status FROM ${source(req.productCode, 'case_failure')} WHERE process_status IS NOT NULL ORDER BY process_status`
    );

    res.json({
      data: {
        pipelines: pipelines,
        versions: versions.map(v => v.version),
        suite_types: suiteTypes.map(s => s.suite_type),
        failure_types: failureTypes.map(f => f.failure_type),
        process_statuses: processStatuses.map(p => p.process_status)
      }
    });
  } catch (error) {
    log.error('[失败分析] 获取筛选选项失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取失败详情（构建列表）
 */
router.get('/api/failures/:id/builds', async (req, res) => {
  try {
    const { id } = req.params;

    // 获取失败记录信息
    const [failRows] = await pool.query(
      `SELECT * FROM ${source(req.productCode, 'case_failure')} WHERE id = ?`,
      [id]
    );

    if (failRows.length === 0) {
      return res.status(404).json({ error: '失败记录不存在' });
    }

    const failure = failRows[0];

    // 解析build_urls获取构建详情
    let builds = [];
    if (failure.build_urls) {
      try {
        builds = JSON.parse(failure.build_urls);
      } catch (e) {
        builds = failure.build_urls.split('\n').filter(u => u.trim());
      }
    }

    // 查询相关的case_result记录获取更多信息
    const [caseResults] = await pool.query(
      `SELECT cr.*, cr.env_info
       FROM ${source(req.productCode, 'case_result', 'cr')}
       WHERE cr.pipeline_id = ? AND cr.real_case_name = ? AND cr.failure_reason = ?
       ORDER BY cr.create_time DESC`,
      [failure.pipeline_id, failure.real_case_name || failure.case_name, failure.failure_reason]
    );

    // 合并数据
    const result = caseResults.map(cr => ({
      env_info: cr.env_info,
      failure_reason: cr.failure_reason,
      create_time: cr.create_time,
      build_url: cr.build_url || builds.find(b => b.includes(cr.build_id)) || null,
      issue_url: failure.issue_url
    }));

    res.json({ data: result });
  } catch (error) {
    log.error('[失败分析] 获取详情失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 用例环境聚合API ====================

/**
 * 获取用例执行环境聚合数据
 * 按流水线名称+用例名称聚合，展示用例在不同环境下的执行情况
 */
router.get('/api/cases/environments', async (req, res) => {
  try {
    const { env_ip, page = 1, limit = 50 } = req.query;
    const offset = (parseInt(page) - 1) * parseInt(limit);

    // 构建查询条件
    let whereClause = 'WHERE cr.real_case_name IS NOT NULL AND cr.real_case_name != \'\'';
    const params = [];

    if (env_ip) {
      whereClause += ' AND cr.env_info = ?';
      params.push(env_ip);
    }

    // 获取总数
    const [countRows] = await pool.query(
      `SELECT COUNT(DISTINCT CONCAT(p.name, '|', cr.real_case_name)) as total
       FROM ${source(req.productCode, 'case_result', 'cr')}
       JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON cr.pipeline_id = p.pipeline_id
       ${whereClause}`,
      params
    );
    const total = countRows[0]?.total || 0;

    // 获取聚合数据
    const [rows] = await pool.query(
      `SELECT
        p.name as pipeline_name,
        cr.real_case_name as case_name,
        GROUP_CONCAT(DISTINCT cr.env_info ORDER BY cr.env_info) as env_list,
        MAX(CASE WHEN cr.status = 'passed' THEN 1 ELSE 0 END) as has_success,
        COUNT(*) as total_runs,
        SUM(CASE WHEN cr.status = 'passed' THEN 1 ELSE 0 END) as pass_count
       FROM ${source(req.productCode, 'case_result', 'cr')}
       JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON cr.pipeline_id = p.pipeline_id
       ${whereClause}
       GROUP BY p.name, cr.real_case_name
       ORDER BY total_runs DESC
       LIMIT ? OFFSET ?`,
      [...params, parseInt(limit), offset]
    );

    // 获取所有环境IP列表（用于筛选下拉框）
    const [envRows] = await pool.query(
      `SELECT DISTINCT env_info FROM ${source(req.productCode, 'case_result')} WHERE env_info IS NOT NULL AND env_info != '' ORDER BY env_info`
    );

    res.json({
      data: rows,
      total: total,
      env_options: envRows.map(r => r.env_info)
    });
  } catch (error) {
    log.error('[用例环境] 获取数据失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 配置管理API ====================

/**
 * 获取配置
 */
router.get('/api/config/:key', async (req, res) => {
  try {
    const key = req.productCode && req.params.key === 'test_suite_default'
      ? 'test_suite_default:' + req.productCode : req.params.key;

    const [rows] = await pool.query(
      'SELECT config_value FROM user_config WHERE config_key = ?',
      [key]
    );

    if (rows.length === 0) {
      return res.json({ data: null });
    }

    res.json({ data: rows[0].config_value });
  } catch (error) {
    log.error('[配置] 获取失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 保存配置
 */
router.put('/api/config/:key', async (req, res) => {
  try {
    const key = req.productCode && req.params.key === 'test_suite_default'
      ? 'test_suite_default:' + req.productCode : req.params.key;
    const { value } = req.body;

    if (!value) {
      return res.status(400).json({ error: '缺少配置值' });
    }

    // 使用INSERT ... ON DUPLICATE KEY UPDATE
    await pool.query(
      `INSERT INTO user_config (config_key, config_value) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE config_value = ?, update_time = NOW()`,
      [key, value, value]
    );

    log.info(`[配置] 保存成功: ${key}`);
    res.json({ success: true });
  } catch (error) {
    log.error('[配置] 保存失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取GitLab配置
 */
router.get('/api/gitlab/config', async (req, res) => {
  try {
    const gitlabConfig = config.loadGitlabConfig();

    const repos = reposFor(gitlabConfig, req.productCode);
    const preferred = repos.find(repo => !repo.product_label_prefix) || repos[0];
    res.json({
      base_url: req.productCode && preferred ? new URL(preferred.project, gitlabConfig.gitlab?.base_url).origin : gitlabConfig.gitlab?.base_url || 'http://code.sangfor.org',
      project: req.productCode ? preferred?.project || '' : gitlabConfig.gitlab?.project || '',
      assignee: gitlabConfig.gitlab?.assignee || '',
      labels: gitlabConfig.gitlab?.labels || [],
      issue_repos: publicRepos(repos)
    });
  } catch (error) {
    res.json({
      base_url: 'http://code.sangfor.org',
      project: '',
      assignee: '',
      labels: [],
      issue_repos: []
    });
  }
});

/**
 * 获取看板统计数据
 */
router.get('/api/stats', async (req, res) => {
  try {
    // 总流水线数
    const [totalRows] = await pool.query(`SELECT COUNT(*) as total FROM ${source(req.productCode, 'pipeline_info')}`);
    const totalPipelines = totalRows[0].total;

    // 运行中的流水线
    const [runningRows] = await pool.query(`SELECT COUNT(*) as count FROM ${source(req.productCode, 'pipeline_info')} WHERE status = 'running'`);
    const runningPipelines = runningRows[0].count;

    // 今日失败数
    const [todayFailureRows] = await pool.query(`
      SELECT COUNT(*) as count FROM ${source(req.productCode, 'case_failure')}
      WHERE DATE(create_time) = CURDATE()
    `);
    const todayFailures = todayFailureRows[0].count;

    // 待处理失败数
    const [pendingRows] = await pool.query(`
      SELECT COUNT(*) as count FROM ${source(req.productCode, 'case_failure')}
      WHERE process_status IN ('待确认', '待处理', '') OR process_status IS NULL
    `);
    const pendingFailures = pendingRows[0].count;

    // 最近失败
    const [recentFailures] = await pool.query(`
      SELECT DISTINCT p.name as pipeline_name, cf.create_time
      FROM ${source(req.productCode, 'case_failure', 'cf')}
      JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON cf.pipeline_id = p.pipeline_id
      ORDER BY cf.create_time DESC
      LIMIT 5
    `);

    // 失败分类统计
    const [failureTypes] = await pool.query(`
      SELECT failure_type as type, COUNT(*) as count
      FROM ${source(req.productCode, 'case_failure')}
      GROUP BY failure_type
      ORDER BY count DESC
      LIMIT 10
    `);

    res.json({
      data: {
        total_pipelines: totalPipelines,
        running_pipelines: runningPipelines,
        today_failures: todayFailures,
        pending_failures: pendingFailures,
        recent_failures: recentFailures,
        failure_types: failureTypes
      }
    });
  } catch (error) {
    log.error('[统计] 获取失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

/**
 * 获取流水线详情
 */
router.get('/api/pipelines-detail/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const [rows] = await pool.query(
      `SELECT p.*,
        c.type as config_type,
        c.ecloud_branch,
        c.testclaw_branch,
        c.epoch_branch,
        c.testclaw_product_branch,
        c.testclaw_product_url,
        c.git_repo,
        c.concurrency,
        c.xdist,
        c.run_set,
        c.is_active,
        c.description as config_description
       FROM ${source(req.productCode, 'pipeline_info', 'p')}
       LEFT JOIN ${source(req.productCode, 'pipeline_config', 'c')} ON p.pipeline_id = c.pipeline_id
       WHERE p.id = ? OR p.pipeline_id = ?
       LIMIT 1`,
      [id, id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Pipeline not found' });
    }

    const pipeline = rows[0];

    // 获取用例列表
    const [cases] = await pool.query(`
      SELECT case_name, status, failure_reason, create_time
      FROM ${source(req.productCode, 'case_result')}
      WHERE pipeline_id = ?
      ORDER BY create_time DESC
      LIMIT 100
    `, [pipeline.pipeline_id]);

    res.json({
      data: {
        ...pipeline,
        cases: cases
      }
    });
  } catch (error) {
    log.error('[流水线详情] 获取失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 流水线失败Issue模板 ====================


// 获取流水线失败的Issue模板数据
router.get('/api/pipelines/failures/:failure_id/issue-template', async (req, res) => {
  try {
    const { failure_id } = req.params;

    // 获取失败记录
    const [failureRows] = await pool.query(
      `SELECT cf.*, p.name as pipeline_name
       FROM ${source(req.productCode, 'case_failure', 'cf')}
       LEFT JOIN ${source(req.productCode, 'pipeline_info', 'p')} ON cf.pipeline_id = p.pipeline_id
       WHERE cf.id = ?`,
      [failure_id]
    );

    if (failureRows.length === 0) {
      return res.status(404).json({ error: '失败记录不存在' });
    }

    const failure = failureRows[0];
    const pipelineId = failure.pipeline_id;
    const caseName = failure.case_name;
    const failureReason = failure.failure_reason;

    // 获取所有构建详情（相同失败原因的）
    const [buildDetails] = await pool.query(
      `SELECT cr.build_url, cr.env_info, cr.start_time, cr.end_time
       FROM ${source(req.productCode, 'case_result', 'cr')}
       WHERE cr.pipeline_id = ? AND cr.real_case_name = ? AND cr.failure_reason = ?
       ORDER BY cr.start_time DESC`,
      [pipelineId, caseName, failureReason]
    );

    // 去重 build_url
    const seenUrls = new Set();
    const uniqueBuilds = buildDetails.filter(item => {
      if (seenUrls.has(item.build_url)) return false;
      seenUrls.add(item.build_url);
      return true;
    });

    // 提取环境信息
    const envInfoSet = new Set();
    uniqueBuilds.forEach(b => {
      if (b.env_info) envInfoSet.add(b.env_info);
    });
    const envInfo = Array.from(envInfoSet).join('; ') || 'N/A';

    // 构建问题时间列表（构建时间和链接）
    const problemTimes = uniqueBuilds.slice(0, 10).map((b, idx) => {
      const startTime = b.start_time ? formatLocalDate(new Date(b.start_time)) + ' ' + new Date(b.start_time).toLocaleTimeString('zh-CN') : '-';
      return `${startTime} [查看构建](${b.build_url || '#'})`;
    }).join('\n');

    // 获取采集日志链接（按环境IP和日期）
    const collectLinksMap = {};
    for (const b of uniqueBuilds) {
      if (b.env_info && b.start_time) {
        // 从 env_info 提取 IP
        const ipMatch = b.env_info.match(/\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}/);
        if (ipMatch) {
          const envIp = ipMatch[0];
          const date = formatLocalDate(new Date(b.start_time));

          if (!collectLinksMap[envIp]) {
            collectLinksMap[envIp] = {};
          }
          if (!collectLinksMap[envIp][date]) {
            // 查询采集日志
            if (!await ownsEnvironments(pool, req.productCode, envIp)) continue;
            const collectLog = await externalService.opsDb.getCollectLog(envIp, date, req.productCode);
            if (collectLog) {
              collectLinksMap[envIp][date] = collectLog.download_link;
            }
          }
        }
      }
    }

    // 构建采集日志链接文本
    let collectLogLinks = '';
    const collectEntries = [];
    for (const [envIp, dates] of Object.entries(collectLinksMap)) {
      for (const [date, link] of Object.entries(dates)) {
        collectEntries.push(`${envIp} ${date}日志: ${link}`);
      }
    }
    if (collectEntries.length > 0) {
      collectLogLinks = collectEntries.join('\n');
    }

    // 获取存储的模板并补充采集日志
    let tdTemplate = failure.td_template || '';
    if (tdTemplate && collectLogLinks) {
      // 替换采集日志占位符
      tdTemplate = tdTemplate.replace('(查看Issue时自动补充)', collectLogLinks);
      // 如果没有占位符但有采集日志，在环境信息后面补充
      if (!tdTemplate.includes(collectLogLinks) && tdTemplate.includes('环境IP信息或排障日志链接')) {
        tdTemplate = tdTemplate.replace(/(\*\*采集日志链接：\*\*\n)([^\n]*\n)/, `$1${collectLogLinks}\n`);
      }
    }

    res.json({
      pipeline_name: failure.pipeline_name || 'N/A',
      case_name: failure.real_case_name || caseName,
      failure_reason: failureReason,
      problem_count: uniqueBuilds.length,
      problem_times: problemTimes,
      env_info: envInfo,
      collect_log_links: collectLogLinks,
      td_template: tdTemplate
    });
  } catch (error) {
    log.error('[Issue模板] 获取失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== CRH 定时任务 CRUD ====================

/**
 * 使用用户ipd_token调用CRH timed_task API
 * @param {string} pipelineId - CRH流水线ObjectId
 * @param {string} pipelineType - 流水线类型（如 'official', 'tlx'）
 * @param {string} method - HTTP方法：POST(添加)/PUT(修改)/DELETE(删除)
 * @param {number|null} taskId - 定时任务ID（DELETE时必传）
 * @param {object|null} body - 请求体
 * @param {string} userIpdToken - 用户的ipd_token
 */
/**
 * CRH timed_task API 请求（需要编辑锁，在同一个 keep-alive 连接中完成）
 * @param {string} pipelineId - CRH流水线ObjectId
 * @param {string} pipelineType - 流水线类型
 * @param {string} method - HTTP方法
 * @param {number|null} taskId - 定时任务ID（DELETE时必传）
 * @param {object|null} body - 请求体
 * @param {string} userIpdToken - 用户的ipd_token
 */
async function crhTimedTaskRequest(pipelineId, pipelineType, method, taskId, body, userIpdToken, userAuth, skipLockCheck) {
  // 构建用户认证 headers
  const crhConfig = config.loadCrhConfig();
  const userHeaders = {
    'Content-Type': 'application/json',
    'Authorization': userAuth || crhConfig.authorization || '',
    'ipd_token': userIpdToken || crhConfig.ipd_token || '',
    'Accept': '*/*'
  };
  if (crhConfig.user_id) userHeaders['user-id'] = String(crhConfig.user_id);

  // 1. 获取编辑锁。
  // 仅当调用方未预先持有锁时查一次；编辑锁早由 fetchPipelineEditConfig 获取，
  // 同一流水线的多个任务无须反复 GET edit=true（每次都是多余的 CRH 请求）。
  if (!skipLockCheck) {
    const lockResult = await crhReq('https://crh.sangfor.com', { path: `/kong/ci_man/v1/tlx/pipeline/${pipelineId}/config?edit=true`, method: 'GET', headers: userHeaders });
    log.info(`[timed_task] Lock status: ${lockResult.status}, body: ${JSON.stringify(lockResult.data).substring(0, 100)}`);
    if (lockResult.status !== 200) {
      return { status: lockResult.status, data: null };
    }
  }

  // 2. timed_task 操作
  let timedTaskPath;
  if (method === 'DELETE') {
    timedTaskPath = `/kong/ci_man/v1/tlx/pipeline/${pipelineId}/timed_task?timed_task_id=${taskId}&type=${pipelineType}`;
  } else {
    timedTaskPath = `/kong/ci_man/v1/tlx/pipeline/${pipelineId}/timed_task?type=${pipelineType}`;
  }

  const taskResult = await crhReq('https://crh.sangfor.com', { path: timedTaskPath, method, body, headers: userHeaders });
  log.info(`[timed_task] ${method} status=${taskResult.status} response: ${JSON.stringify(taskResult.data).substring(0, 200)}`);
  return { status: taskResult.status, data: taskResult.data };
}

/**
 * 对比新旧定时任务列表，计算增删改操作并执行
 * @param {string} pipelineId - CRH流水线ObjectId
 * @param {string} pipelineType - 流水线类型
 * @param {number} numericPipelineId - CRH数字pipeline_id
 * @param {array} oldTasks - CRH上原有的定时任务
 * @param {array} newTasks - 用户提交的新定时任务列表
 * @param {string} userIpdToken - 用户ipd_token
 * @param {string} userAuth - 用户CRH令牌(Authorization)
 * @returns {object} { success, message, details }
 */
async function syncTimedTasksToCrh(pipelineId, pipelineType, numericPipelineId, oldTasks, newTasks, userIpdToken, userAuth) {
  const details = { added: 0, updated: 0, deleted: 0, errors: [] };

  // CRH /pipeline/save 要求 timed_task 的 trigger_time 在该 pipeline 内全局唯一，
  // 重复 time 的任务除第一次出现外，save 时会被静默丢弃成 id:null 的孤儿数据，
  // 表现为"批量编辑多环境只生效第一个"。这里在前端提交后、调 CRH 之前做一次硬校验。
  const seenTime = new Map();
  const dupTimes = [];
  for (const t of (newTasks || [])) {
    const time = t?.trigger_datetime?.trigger_time || t?.trigger_time || '';
    if (!time) continue;
    if (seenTime.has(time)) {
      dupTimes.push(time);
    } else {
      seenTime.set(time, true);
    }
  }
  if (dupTimes.length > 0) {
    const msg = `定时任务 trigger_time 必须唯一，以下时间重复出现: ${dupTimes.join(', ')}。请为每个环境分配不同的触发时间。`;
    log.warn(`[定时任务CRH同步] pipeline=${pipelineId} ${msg}`);
    return { success: false, message: msg, details };
  }

  const oldTaskMap = {};
  for (const t of (oldTasks || [])) {
    if (t.id) oldTaskMap[Number(t.id)] = t;
  }

  const newTaskIds = new Set();
  for (const t of (newTasks || [])) {
    if (t.id) newTaskIds.add(Number(t.id));
  }

  // 编辑锁早由调用方 fetchPipelineEditConfig 获取，任务级无须反复查锁，
  // 同一流水线内的任务保持串行（同一个编辑草稿会话内顺序写入更安全），
  // 仅去掉每个任务前多余的 GET config?edit=true。

  // 1. 删除：旧有新无
  for (const oldId of Object.keys(oldTaskMap)) {
    const numId = Number(oldId);
    if (!newTaskIds.has(numId)) {
      const result = await crhTimedTaskRequest(pipelineId, pipelineType, 'DELETE', numId, null, userIpdToken, userAuth, true);
      if (result.status === 200 && result.data?.success) {
        details.deleted++;
        log.info(`[定时任务CRH同步] 删除任务 id=${oldId} pipeline=${pipelineId}`);
      } else {
        details.errors.push(`删除任务${oldId}失败: ${result.data?.message || '未知错误'}`);
      }
    }
  }

  // 2. 新增和修改
  for (const newTask of (newTasks || [])) {
    const taskVars = (newTask.variables || []).map(v => ({ ...v }));
    // 默认新增 custom_tag 变量，值为标签(tag)
    const tagValue = newTask.tag || '';
    if (!taskVars.some(v => v.name === 'custom_tag')) {
      taskVars.push({ name: 'custom_tag', value: tagValue });
    }

    const taskBody = {
      pipeline_id: numericPipelineId,
      branch: newTask.branch || 'master',
      is_active: newTask.is_active !== false,
      repo_url: newTask.repo_url || '',
      tag: tagValue,
      trigger_datetime: {
        trigger_date: newTask.trigger_datetime?.trigger_date || newTask.trigger_date || [],
        trigger_time: newTask.trigger_datetime?.trigger_time || newTask.trigger_time || '00:00:00'
      },
      trigger_datetime_type: newTask.trigger_datetime_type || 'week',
      variables: taskVars,
      deleted: false
    };

    const numNewId = Number(newTask.id);
    if (newTask.id && oldTaskMap[numNewId]) {
      // 修改：旧有新也有
      taskBody.id = numNewId;
      const result = await crhTimedTaskRequest(pipelineId, pipelineType, 'PUT', null, taskBody, userIpdToken, userAuth, true);
      if (result.status === 200 && result.data?.success) {
        details.updated++;
        log.info(`[定时任务CRH同步] 更新任务 id=${numNewId} pipeline=${pipelineId}`);
      } else {
        details.errors.push(`更新任务${numNewId}失败: ${result.data?.message || '未知错误'}`);
      }
    } else {
      // 新增
      const result = await crhTimedTaskRequest(pipelineId, pipelineType, 'POST', null, taskBody, userIpdToken, userAuth, true);
      if (result.status === 200 && result.data?.success) {
        details.added++;
        log.info(`[定时任务CRH同步] 新增任务 pipeline=${pipelineId}`);
      } else {
        details.errors.push(`新增任务失败: ${result.data?.message || '未知错误'}`);
      }
    }
  }

  const hasErrors = details.errors.length > 0;
  return {
    success: !hasErrors,
    message: hasErrors ? details.errors.join('; ') : `同步完成: 新增${details.added}, 修改${details.updated}, 删除${details.deleted}`,
    details
  };
}

// 获取CRH产品目录树（产品+版本）
router.get('/api/crh/product-tree', async (req, res) => {
  try {
    const result = await crhRequest('/kong/resource_man/v1/resource/globals/trees/product_dir?need_product=true');
    if (result.status === 200 && result.data?.code === 200 && result.data?.success) {
      // 提取产品和版本结构，简化返回
      const tree = result.data.data || [];
      const rootNode = tree[0];
      const products = (rootNode?.child || []).filter(p => !req.productCode || canonicalProduct(p.name) === req.productCode).map(p => ({
        name: p.name,
        id: p.id,
        versions: (p.version_list || []).map(v => v.name)
      }));
      res.json({ code: 0, data: products });
    } else {
      res.status(502).json({ code: -1, error: result.data?.message || 'CRH请求失败' });
    }
  } catch (error) {
    log.error('[CRH] 获取产品目录树失败:', error.message);
    res.status(500).json({ code: -1, error: error.message });
  }
});

// 验证CRH令牌有效性（需要CRH令牌+IPD令牌）
router.post('/api/crh/validate-token', async (req, res) => {
  try {
    const { ipd_token, authorization } = req.body || {};
    if (!ipd_token || !authorization) {
      return res.json({ code: -1, error: 'ipd_token 和 authorization 参数不能为空', data: { valid: false, message: '令牌参数不完整' } });
    }

    const crhConfig = config.loadCrhConfig();
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': authorization,
      'ipd_token': ipd_token,
      'Accept': '*/*'
    };
    if (crhConfig.user_id) headers['user-id'] = String(crhConfig.user_id);

    // 用用户传入的两个令牌调用产品目录接口验证
    const result = await crhReq('https://crh.sangfor.com', { path: '/kong/resource_man/v1/resource/globals/trees/product_dir?need_product=true', method: 'GET', headers });

    if (result.status === 200 && result.data?.code === 200) {
      res.json({ code: 0, data: { valid: true, message: 'Token 有效' } });
    } else {
      const msg = result.data?.message || result.data?.detail || '验证失败';
      res.json({ code: -1, data: { valid: false, message: msg } });
    }
  } catch (error) {
    log.error('[CRH] Token验证失败:', error.message);
    res.json({ code: -1, data: { valid: false, message: error.message } });
  }
});

// ==================== 流水线同步配置（流水线页「默认配置」弹窗） ====================
// 配置落在 config/pipeline.yaml 的 pipeline_sync 段，与「系统设置 → 定时任务」共用同一份：
// 页面改完即可生效（syncPipelines 每次执行都现读），不必重启服务。
// 这里只写 enabled / cron / sync_rules，其余字段（description、build_history_days…）原样保留。

const SYNC_RULE_PRODUCTS = ['HCI', 'SCP', 'ACG'];
const SYNC_MAX_RULES = 200;
const SYNC_MAX_PATHS = 50;

/** 规则里的产品统一存 CRH 口径的名称（HCI/SCP/ACG），同步时直接作为 CRH product 参数。 */
function normalizeSyncProduct(raw) {
  const code = canonicalProduct(raw);
  if (!code) return null;
  return SYNC_RULE_PRODUCTS.find(name => name.toLowerCase() === code) || null;
}

function normalizeSyncRules(rules) {
  if (!Array.isArray(rules)) throw new Error('rules 必须是数组');
  if (rules.length > SYNC_MAX_RULES) throw new Error(`规则不能超过 ${SYNC_MAX_RULES} 条`);
  const seen = new Set();
  return rules.map((rule) => {
    const product = normalizeSyncProduct(rule && rule.product);
    if (!product) throw new Error(`未知产品：${(rule && rule.product) || ''}`);
    const version = String((rule && rule.version) || '').trim();
    if (!version) throw new Error('规则的版本不能为空');
    const paths = [...new Set((Array.isArray(rule.paths) ? rule.paths : [])
      .map(path => String(path).trim()).filter(path => path !== ''))];
    if (paths.length === 0) throw new Error(`${product} ${version} 至少要有一个路径`);
    if (paths.length > SYNC_MAX_PATHS) throw new Error(`单条规则路径不能超过 ${SYNC_MAX_PATHS} 个`);
    const key = `${product} ${version}`;
    if (seen.has(key)) throw new Error(`${key} 重复配置`);
    seen.add(key);
    return { product, version, paths };
  });
}

function normalizeSyncCron(raw) {
  const cron = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!cron) throw new Error('执行时间（cron）不能为空');
  if (cron.split(' ').length !== 5) throw new Error('执行时间必须是 5 段式 cron');
  return cron;
}

/** 已同步过的版本（pipeline_info 历史值），CRH 产品目录不可用时给版本候选兜底。 */
async function syncedVersionsByProduct(productCode) {
  const [rows] = await pool.query(
    `SELECT DISTINCT product, version FROM ${source(productCode, 'pipeline_info')}
     WHERE version IS NOT NULL AND version <> ''`
  );
  const map = {};
  for (const row of rows) {
    const name = normalizeSyncProduct(row.product);
    if (!name) continue;
    if (!map[name]) map[name] = [];
    if (!map[name].includes(row.version)) map[name].push(row.version);
  }
  return map;
}

function pipelineSyncConfigView(req) {
  const pipelineConfig = config.loadPipelineConfig() || {};
  const sync = pipelineConfig.pipeline_sync || {};
  return {
    enabled: sync.enabled !== false,
    cron: sync.cron || '0 4 * * *',
    rules: Array.isArray(sync.sync_rules) ? sync.sync_rules : [],
    products: SYNC_RULE_PRODUCTS.map(name => ({ code: name.toLowerCase(), name }))
  };
}

/** CRH 目录树 → 全部节点路径（子节点路径按 / 拼接父节点名）。 */
function flattenCrhTreePaths(nodes, parent = '') {
  const paths = [];
  for (const node of Array.isArray(nodes) ? nodes : []) {
    const name = node && typeof node.name === 'string' ? node.name.trim() : '';
    if (!name) continue;
    const current = parent ? `${parent}/${name}` : name;
    paths.push(current);
    if (Array.isArray(node.child) && node.child.length > 0) paths.push(...flattenCrhTreePaths(node.child, current));
  }
  return paths;
}

/** 拉某产品某版本下的全部 CRH 流水线（不加路径前缀过滤，供路径候选使用）。 */
async function fetchPipelinesByVersion(product, version) {
  const PAGE_SIZE = 500;
  const all = [];
  for (let page = 1; page <= 20; page++) {
    const query = [
      `page=${page}`, `limit=${PAGE_SIZE}`, 'tlx=', 'tester=', 'type=official', 'name=', 'is_active=',
      'sort_by=name', 'order=desc', 'refresh=true',
      `product=${encodeURIComponent(product)}`, `version=${encodeURIComponent(version)}`
    ].join('&');
    const result = await crhRequest(`/kong/ci_man/v1/tlx/pipelines/list?${query}`);
    if (result.status !== 200 || result.data?.code !== 200 || result.data?.success !== true) {
      throw new Error(result.data?.message || `CRH 查询失败 (HTTP ${result.status})`);
    }
    const rows = result.data?.data?.data || [];
    all.push(...rows);
    const total = result.data?.count || 0;
    if (rows.length < PAGE_SIZE || all.length >= total) break;
  }
  return all;
}

// 读取同步配置：开关、cron、规则，以及按产品分组的已同步版本
router.get('/api/pipeline-sync/config', async (req, res) => {
  try {
    res.json({ ...pipelineSyncConfigView(req), versions_by_product: await syncedVersionsByProduct(req.productCode) });
  } catch (error) {
    log.error('[同步配置] 读取失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 保存同步配置：页面提交完整规则清单，这里整体替换
router.put('/api/pipeline-sync/config', async (req, res) => {
  try {
    const body = req.body || {};
    const cron = normalizeSyncCron(body.cron);
    const rules = normalizeSyncRules(body.rules);
    const current = config.loadPipelineConfig() || {};
    const next = {
      ...current,
      pipeline_sync: { ...(current.pipeline_sync || {}), enabled: body.enabled !== false, cron, sync_rules: rules }
    };
    if (!config.savePipelineConfig(next)) return res.status(500).json({ error: '保存配置失败' });
    log.info(`[同步配置] 已保存 enabled=${next.pipeline_sync.enabled} cron=${cron} rules=${rules.length}`);
    res.json({ ...pipelineSyncConfigView(req), versions_by_product: await syncedVersionsByProduct(req.productCode) });
  } catch (error) {
    log.warn('[同步配置] 保存失败:', error.message);
    res.status(400).json({ error: error.message });
  }
});

// 路径前缀候选：paths 是该产品+版本下真实流水线的 path（与同步过滤同口径），
// tree_paths 是 CRH 目录树里存在但当前没有流水线的路径（仅供了解结构/预配置）。
router.get('/api/pipeline-sync/path-options', async (req, res) => {
  try {
    const product = normalizeSyncProduct(req.query.product);
    if (!product) return res.status(400).json({ error: '缺少 product 或产品未知' });
    const version = String(req.query.version || '').trim();
    if (!version) return res.status(400).json({ error: '缺少 version' });

    const pipelines = await fetchPipelinesByVersion(product, version);
    const live = [...new Set(pipelines.map(p => p.path).filter(path => typeof path === 'string' && path !== ''))].sort();

    let treePaths = [];
    try {
      const tree = await crhRequest(
        `/kong/ci_man/v1/tlx/tree?product=${encodeURIComponent(product)}&version=${encodeURIComponent(version)}&get_all=true`
      );
      if (tree.status === 200 && tree.data?.code === 200 && tree.data?.success) {
        treePaths = flattenCrhTreePaths(Array.isArray(tree.data.data) ? tree.data.data : []);
      }
    } catch (e) {
      // 树拉不到不影响主候选，前端用已保存的路径兜底
      log.warn(`[同步配置] 读取 CRH 目录树失败 ${product} ${version}: ${e.message}`);
    }

    const liveSet = new Set(live);
    res.json({ paths: live, tree_paths: [...new Set(treePaths)].filter(path => !liveSet.has(path)).sort() });
  } catch (error) {
    log.warn('[同步配置] 读取路径候选失败:', error.message);
    res.status(502).json({ error: error.message });
  }
});

module.exports = {
  init,
  router,
  syncPipelines,
  syncBuilds,
  isBuildSyncRunning,
  startManualBuildSync,
  getManualSyncState,
  // 导出函数供外部调用（避免HTTP调用）
  runPipelineSync,
  normalizeFailureReason,
  syncPipelineTimedTasks,
  fetchPipelineEditConfig,
  savePipelineToCrh,
  cancelPipelineEdit,
  syncTimedTasksToCrh
};

/**
 * 执行流水线同步（供 ops.js 定时任务调用）
 */
async function runPipelineSync() {
  try {
    // 1. 同步流水线
    const results = await syncPipelines();
    if (results.success) {
      log.info(`[流水线同步] 流水线同步完成`);
    } else {
      log.error(`[流水线同步] 流水线同步失败`);
    }

    // 2. 同步构建：定时任务走增量（与改造前生产行为一致），不重复拉历史窗口
    const buildResults = await syncBuilds(null, null, { incremental: true });
    if (buildResults.success) {
      log.info(`[流水线同步] 构建同步完成`);
    } else {
      log.error(`[流水线同步] 构建同步失败`);
    }

    const reasons = [...(results.errors || []), ...(buildResults.errors || [])]
      .map(e => (e.pipeline ? `${e.pipeline}: ${e.error}` : e.error)).filter(Boolean);
    return { success: results.success && buildResults.success, error: reasons.length ? reasons.join('; ') : undefined };
  } catch (error) {
    log.error(`[流水线同步] 执行失败: ${error.message}`);
    return { success: false, error: error.message };
  }
}
