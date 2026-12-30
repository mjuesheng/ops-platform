/**
 * 运维页面(ops.html)相关API模块
 */

const net = require('node:net');
const productScope = require('./inspection_product_scope');
const express = require('express');
const router = express.Router();
const path = require('path');
const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);
const env = require('./env');
const experience = require('./experience');
const logger = require('../utils/logger');
const log = logger.createLogger('ops');
const config = require('../../config');
const { executeInspection, updateInspectionResult } = require('../export_service/run_inspection');
const pipeline = require('./pipeline');
const upgrade = require('./upgrade');
const { parseVersion } = require('../utils/version');
const { formatLocalDate } = require('../utils/date');
const { formatMySqlError } = require('../utils/db');
const { parseCookies } = require('../utils/cookie');
const resourceLeakModule = require('../api_server/modules/resource_leak');
const mysqlMonitorModule = require('./mysql_monitor');
const { CronExpressionParser } = require('cron-parser');
const hardwareDb = require('../export_service/hardware_db');
const aiFailureAnalysis = require('../utils/ai_failure_analysis');
const { detectHciSec } = require('../export_service/hci/client');
const sessionAccess = require('./ops_session_access');
const resultOverwrite = require('./result_overwrite');

// 数据库连接池（从server.js传入）
let pool = null;
let hardwarePool = null;
let externalService = null;
let resourceLeakRef = null;

/**
 * 并发控制的 map（避免大量并发查询数据库）
 * @param {Array} array - 要处理的数组
 * @param {Function} fn - 处理函数（返回 Promise）
 * @param {number} concurrency - 最大并发数
 * @returns {Promise<Array>} 处理结果
 */
async function mapWithConcurrency(array, fn, concurrency = 5) {
  const results = [];
  const queue = [...array];
  const workers = [];

  const worker = async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      try {
        results.push(await fn(item));
      } catch (e) {
        results.push({ error: e.message });
      }
    }
  };

  for (let i = 0; i < Math.min(concurrency, array.length); i++) {
    workers.push(worker());
  }

  await Promise.all(workers);
  return results;
}

/**
 * 构建core文件采集参数
 * @param {object} envInfo - getEnvInfo返回的环境信息
 * @param {string} startDate - 开始日期 YYYY-MM-DD
 * @param {string} endDate - 结束日期 YYYY-MM-DD
 * @returns {string|null} base64编码的special_collect_params，无core文件返回null
 */
function buildCoreFileCollectParams(envInfo, startDate, endDate) {
  if (!envInfo || !envInfo.data) {
    log.info(`[Core文件采集] 环境信息为空，跳过`);
    return null;
  }

  log.info(`[Core文件采集] 收到环境信息，app_cores=${envInfo.data.app_cores?.length || 0}, kernel_cores=${envInfo.data.kernel_cores?.length || 0}`);

  const start = new Date(startDate + 'T00:00:00');
  const end = new Date(endDate + 'T23:59:59');
  log.info(`[Core文件采集] 日期范围: ${startDate} ~ ${endDate}`);

  // 获取忽略规则（兼容新旧格式：旧=字符串数组，新=对象数组）
  const collectConfig = externalService.collect.loadCollectConfig();
  const ignorePatterns = (collectConfig?.core_ignore_patterns || []).map(p =>
    typeof p === 'string' ? p : p.pattern
  );

  const coreFiles = {
    app_core: {},
    kernel_core: {}
  };
  let hasCoreFiles = false;
  let matchedCount = 0;

  // 处理app_core文件
  if (envInfo.data.app_cores && Array.isArray(envInfo.data.app_cores)) {
    for (const core of envInfo.data.app_cores) {
      if (!core.file_time) continue;
      const fileTime = new Date(core.file_time);
      if (fileTime >= start && fileTime <= end) {
        matchedCount++;
        const hostname = core.hostname || core.host_name || 'unknown';
        const filename = core.file_name || core.name || core.filename;
        if (filename) {
          // 检查是否匹配忽略规则
          const shouldIgnore = ignorePatterns.some(pattern => filename.startsWith(pattern));
          if (shouldIgnore) {
            log.info(`[Core文件采集] 忽略文件: ${filename} (匹配规则: ${ignorePatterns.join(',')})`);
            continue;
          }
          if (!coreFiles.app_core[hostname]) {
            coreFiles.app_core[hostname] = [];
          }
          coreFiles.app_core[hostname].push(filename);
          hasCoreFiles = true;
          log.info(`[Core文件采集] 添加app_core: ${hostname}/${filename}`);
        }
      }
    }
  }

  // 处理kernel_core文件
  if (envInfo.data.kernel_cores && Array.isArray(envInfo.data.kernel_cores)) {
    for (const core of envInfo.data.kernel_cores) {
      if (!core.file_time) continue;
      const fileTime = new Date(core.file_time);
      if (fileTime >= start && fileTime <= end) {
        matchedCount++;
        const hostname = core.hostname || core.host_name || 'unknown';
        const filename = core.file_name || core.name || core.filename;
        if (filename) {
          if (!coreFiles.kernel_core[hostname]) {
            coreFiles.kernel_core[hostname] = [];
          }
          coreFiles.kernel_core[hostname].push(filename);
          hasCoreFiles = true;
          log.info(`[Core文件采集] 添加kernel_core: ${hostname}/${filename}`);
        }
      }
    }
  }

  log.info(`[Core文件采集] 日期范围内匹配文件数: ${matchedCount}, 有效文件数: ${Object.keys(coreFiles.app_core).length + Object.keys(coreFiles.kernel_core).length}`);

  const filesList = [];

  if (!hasCoreFiles) {
    log.info(`[Core文件采集] 日期范围内无有效文件（全部被忽略规则过滤），仍记录匹配文件列表`);
    return {
      encoded: null,
      hasAppCore: !!coreFiles.app_core,
      hasKernelCore: !!coreFiles.kernel_core,
      appCoreCount: 0,
      kernelCoreCount: 0,
      summary: '无有效core文件（已忽略）',
      files: filesList
    };
  }

  // 清理空对象
  if (Object.keys(coreFiles.app_core).length === 0) delete coreFiles.app_core;
  if (Object.keys(coreFiles.kernel_core).length === 0) delete coreFiles.kernel_core;

  // base64编码：btoa(unescape(encodeURIComponent(JSON.stringify(obj))))
  const jsonStr = JSON.stringify(coreFiles);
  const encoded = Buffer.from(decodeURIComponent(encodeURIComponent(jsonStr))).toString('base64');

  log.info(`[Core文件采集] 检测到core文件: ${jsonStr}`);

  // 构建文件列表用于存储
  if (envInfo.data.app_cores) {
    for (const core of envInfo.data.app_cores) {
      if (!core.file_time) continue;
      const fileTime = new Date(core.file_time);
      if (fileTime >= start && fileTime <= end) {
        const filename = core.file_name || core.name || core.filename;
        if (filename) {
          filesList.push({
            type: 'app',
            hostname: core.hostname || core.host_name || 'unknown',
            filename: filename
          });
        }
      }
    }
  }
  if (envInfo.data.kernel_cores) {
    for (const core of envInfo.data.kernel_cores) {
      if (!core.file_time) continue;
      const fileTime = new Date(core.file_time);
      if (fileTime >= start && fileTime <= end) {
        const filename = core.file_name || core.name || core.filename;
        if (filename) {
          filesList.push({
            type: 'kernel',
            hostname: core.hostname || core.host_name || 'unknown',
            filename: filename
          });
        }
      }
    }
  }

  // 返回包含编码和标记的对象
  return {
    encoded: encoded,
    hasAppCore: !!coreFiles.app_core,
    hasKernelCore: !!coreFiles.kernel_core,
    appCoreCount: Object.keys(coreFiles.app_core || {}).length,
    kernelCoreCount: Object.keys(coreFiles.kernel_core || {}).length,
    summary: buildCoreSummary(coreFiles),
    files: filesList
  };
}

/**
 * 构建core文件摘要信息
 */
function buildCoreSummary(coreFiles) {
  const parts = [];
  if (coreFiles.app_core) {
    const totalFiles = Object.values(coreFiles.app_core).flat().length;
    parts.push(`应用core(${totalFiles}个节点)`);
  }
  if (coreFiles.kernel_core) {
    const totalFiles = Object.values(coreFiles.kernel_core).flat().length;
    parts.push(`内核core(${totalFiles}个节点)`);
  }
  return parts.join(', ') || '';
}

/**
 * 初始化模块（传入数据库连接池和外部服务）
 */
function init(dbPool, hwDbPool, extService, { schedulerOwner = true } = {}) {
  pool = dbPool;
  hardwarePool = hwDbPool;
  externalService = extService;

  // 初始化资源泄露检测模块（供定时调度使用）
  resourceLeakRef = resourceLeakModule.init(pool, hwDbPool);

  // 初始化 mysql 进程监控模块（定时检查用其连接池）
  mysqlMonitorModule.init(pool);

  // 初始化经验库模块
  experience.init(dbPool);

  // 初始化 AI 失败分析模块
  aiFailureAnalysis.init(dbPool);

  // 注册经验库路由
  router.use(experience.router);

  if (schedulerOwner) {
    // 服务启动时恢复挂起的采集任务轮询
    resumePendingCollectPolls().catch(err => log.error('[启动] 恢复挂起任务失败:', err?.message || String(err)));

    // 服务启动时恢复挂起的巡检任务
    resumePendingInspectPolls().catch(err => log.error('[启动] 恢复挂起巡检任务失败:', err?.message || String(err)));
  } else {
    log.info('[启动] 外部 worker 负责恢复挂起的采集和巡检任务');
  }

  // 初始化升级模块
  upgrade.init(pool, externalService);

  // 服务启动时同步巡检项配置
  syncInspectionItemsFromConfig().catch(err => log.error('[启动] 巡检项同步失败:', err?.message || String(err)));

  if (schedulerOwner) {
    // 服务启动时预加载 TestClaw cron 缓存，避免第一轮 checkScheduledTasks 因缓存为空而漏掉触发
    loadTestClawCronCache().catch(err => log.error('[启动] 加载 TestClaw cron 缓存失败:', err?.message || String(err)));
  }

  return router;
}

/**
 * 从配置文件同步巡检项到数据库
 */
async function syncInspectionItemsFromConfig() {
  try {
    const yaml = require('js-yaml');
    const fs = require('fs');
    const path = require('path');

    const configPath = path.join(__dirname, '../../config/inspection_items.yaml');
    if (!fs.existsSync(configPath)) {
      log.warn('[巡检项同步] 配置文件不存在: ' + configPath);
      return;
    }

    const config = yaml.load(fs.readFileSync(configPath, 'utf8'));
    if (!config) {
      log.warn('[巡检项同步] 配置文件为空');
      return;
    }

    const allItems = [];

    // 合并 builtin 和 script 巡检项
    if (config.builtin) {
      allItems.push(...config.builtin.map(item => ({ ...item, type: 'builtin' })));
    }
    if (config.script) {
      allItems.push(...config.script.map(item => ({ ...item, type: 'script' })));
    }

    if (allItems.length === 0) {
      log.warn('[巡检项同步] 没有找到任何巡检项配置');
      return;
    }

    log.info(`[巡检项同步] 开始同步，共 ${allItems.length} 个巡检项`);

    for (const item of allItems) {
      // 检查是否已存在
      const [existing] = await pool.query(
        'SELECT id FROM inspection_item_types WHERE code = ?',
        [item.code]
      );

      if (existing.length > 0) {
        // 更新
        await pool.query(
          `UPDATE inspection_item_types SET
            name = ?, icon = ?, description = ?, category = ?, type = ?,
            script_path = ?, script_params = ?, is_default = ?, sort_order = ?, enabled = ?
          WHERE code = ?`,
          [
            item.name, item.icon || '📋', item.description || '',
            item.category || 'system', item.type,
            item.script_path || null, item.script_params || null,
            item.is_default ? 1 : 0, item.sort_order || 0, item.enabled !== false ? 1 : 0,
            item.code
          ]
        );
        log.info(`[巡检项同步] 更新: ${item.code}`);
      } else {
        // 插入
        await pool.query(
          `INSERT INTO inspection_item_types
            (code, name, icon, description, category, type, script_path, script_params, is_default, sort_order, enabled)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            item.code, item.name, item.icon || '📋', item.description || '',
            item.category || 'system', item.type,
            item.script_path || null, item.script_params || null,
            item.is_default ? 1 : 0, item.sort_order || 0, item.enabled !== false ? 1 : 0
          ]
        );
        log.info(`[巡检项同步] 新增: ${item.code}`);
      }
    }

    log.info('[巡检项同步] 完成');
  } catch (error) {
    const errMsg = error?.message || error?.toString() || String(error) || '未知错误';
    console.error('[巡检项同步] 失败:', errMsg);
    log.error('[巡检项同步] 失败:', errMsg);
  }
}

/**
 * 服务启动时检查并恢复采集任务
 * 遍历所有启用自动采集的环境，针对每个环境检查是否有成功的采集记录
 * 如果没有成功的记录，则触发新的采集任务（并行执行，不阻塞）
 */
async function resumePendingCollectPolls() {
  try {
    // 获取所有启用自动采集的环境（单节点环境 cluster_ip 为 NULL，跳过 — 采集/巡检暂不支持单节点）
    const envRowsAll = await externalService.opsDb.getCollectEnabledEnvs();
    const envRows = envRowsAll.filter(e => e.cluster_ip); // 只取集群环境
    if (envRows.length === 0) {
      log.info('[启动恢复] 没有启用自动采集的环境（集群环境）');
      return;
    }

    log.info(`[启动恢复] 检查 ${envRows.length} 个启用采集的环境（已过滤单节点）`);

    // 获取采集日期（昨天）
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = formatLocalDate(yesterday);
    const dateRange = `${dateStr},${dateStr}`;

    // 并行处理所有环境
    const promises = envRows.map(async (env) => {
      const envIp = env.env_ip;

      try {
        // 检查是否已有成功的采集记录
        const collectCheck = await externalService.opsDb.checkCollectExists(envIp, dateStr);

        if (collectCheck.exists && collectCheck.status === 'success') {
          log.info(`[启动恢复] 环境 ${envIp} 日期 ${dateStr} 已存在成功的采集记录，跳过`);
          return;
        }

        if (collectCheck.exists && collectCheck.status === 'running') {
          // 继续轮询（不阻塞其他环境）
          log.info(`[启动恢复] 环境 ${envIp} 存在采集中任务，继续轮询`);
          // 检查是否超时
          const [createRows] = await pool.query(
            `SELECT create_time FROM ${productScope.rows('env_collect_log')} WHERE env_ip = ? AND collect_date = ? AND status = ? ORDER BY id DESC LIMIT 1`,
            [envIp, dateStr, 'running']
          );
          if (createRows.length > 0) {
            const createTime = new Date(createRows[0].create_time);
            const now = new Date();
            const diffMinutes = (now - createTime) / (1000 * 60);
            if (diffMinutes > 180) {
              // 超时，标记失败并触发重新采集
              await pool.query(
                'UPDATE env_collect_log SET status = ?, error_msg = ? WHERE id = ?',
                ['failed', '服务重启后恢复超时', collectCheck.id]
              );
              log.info(`[启动恢复] 环境 ${envIp} 任务超时(${Math.round(diffMinutes)}分钟)，标记失败并重新采集`);
              await triggerCollectForEnv(envIp, dateRange);
            } else {
              // 继续轮询
              pollTaskStatus(collectCheck.task_id, collectCheck.id, envIp);
            }
          }
          return;
        }

        // 没有记录或失败，触发新采集
        log.info(`[启动恢复] 环境 ${envIp} 日期 ${dateStr} 没有成功的采集记录，触发采集`);
        await triggerCollectForEnv(envIp, dateRange);

      } catch (err) {
        log.error(`[启动恢复] 处理环境 ${envIp} 失败: ${err.message}`);
      }
    });

    // 等待所有任务启动（不等待采集完成）
    await Promise.all(promises);
    log.info('[启动恢复] 环境采集任务启动完成');

  } catch (error) {
    log.error('[启动恢复] 检查采集任务失败:', error?.message || String(error));
  }
}

/**
 * 服务启动时检查并恢复巡检任务
 * 遍历所有启用自动巡检的环境，针对每个环境检查是否有成功的巡检记录
 * 如果没有成功的记录，则触发新的巡检任务（并行执行，不阻塞）
 */
async function resumePendingInspectPolls() {
  try {
    const scheduleConfig = config.loadInspectConfig().inspect || { enabled: true, cron: '0 3 * * *' };
    if (!scheduleConfig.enabled) {
      log.info('[启动恢复] 巡检调度未启用');
      return;
    }

    // 查询启用自动巡检的环境（仅集群环境，单节点暂不支持巡检）
    const [envs] = await pool.query(
      `SELECT env_key, env_type, cluster_ip FROM ${productScope.rows('env_info')} WHERE inspect_enabled = 1 AND cluster_ip IS NOT NULL`
    );
    if (envs.length === 0) {
      log.info('[启动恢复] 没有启用自动巡检的环境（集群环境）');
      return;
    }

    log.info(`[启动恢复] 检查 ${envs.length} 个启用巡检的环境（已过滤单节点）`);

    const today = formatLocalDate(new Date());
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = formatLocalDate(yesterday);

    const promises = envs.map(async (env) => {
      const envIp = env.cluster_ip;

      try {
        // 检查今天是否已有成功的巡检记录
        const [existing] = await pool.query(
          `SELECT id, status, inspector FROM ${productScope.rows('inspection_result')} WHERE env_ip = ? AND DATE(create_time) = ? ORDER BY id DESC LIMIT 1`,
          [envIp, today]
        );

        if (existing.length > 0) {
          const record = existing[0];
          if (record.status === 'completed') {
            log.info(`[启动恢复] 环境 ${envIp} 今日已有成功的巡检记录，跳过`);
            return;
          }
          if (record.status === 'running') {
            log.info(`[启动恢复] 环境 ${envIp} 存在巡检中任务，继续轮询`);
            return;
          }
          // failed 或其他状态，触发新巡检
          log.info(`[启动恢复] 环境 ${envIp} 今日存在失败的巡检记录，触发新巡检`);
        } else {
          log.info(`[启动恢复] 环境 ${envIp} 今日没有巡检记录，触发巡检`);
        }

        const todayStr = formatLocalDate(new Date());
        await triggerInspectForEnv(envIp, yesterdayStr, todayStr);
      } catch (err) {
        log.error(`[启动恢复] 处理环境 ${envIp} 巡检失败: ${err.message}`);
      }
    });

    await Promise.all(promises);
    log.info('[启动恢复] 环境巡检任务启动完成');
  } catch (error) {
    log.error('[启动恢复] 检查巡检任务失败:', error?.message || String(error));
  }
}

/**
 * 触发指定环境的巡检任务
 */
async function triggerInspectForEnv(envIp, startDateStr, endDateStr) {
  const authInfo = await externalService.hardwareDb.getClusterAuthInfo(envIp);
  if (!authInfo.password) {
    log.error(`[启动恢复] 环境 ${envIp} 未找到密码，跳过`);
    return;
  }

  try {
    // 创建巡检记录
    // inspect_end_date 保留原始巡检结束日期，避免 end_time 被 NOW() 覆盖后丢失
    // start_time/end_time 仍按原逻辑（end_time 会被 NOW() 覆盖为完成时间戳）
    // inspect_end_date = endDateStr（巡检时间窗口的原始结束日期，半开区间 [start, end)）
    const [result] = await pool.query(
      `INSERT INTO inspection_result
       (env_ip, env_type, status, inspector, start_time, end_time, inspect_end_date)
       VALUES (?, ?, 'running', 'auto-inspect', ?, ?, ?)`,
      [envIp, authInfo.productType || 'hci', startDateStr, startDateStr, endDateStr]
    );
    const inspectionId = result.insertId;
    log.info(`[启动恢复] 环境 ${envIp} 巡检记录已创建: ID=${inspectionId}`);

    // 获取数据库配置
    const dbConfig = config.getDatabaseConfig();
    // 从 products.yaml 读取产品类型对应的前台用户名和 SSH 用户名
    const product = (authInfo.productType || 'hci').toLowerCase();
    const productConfig = config.loadProductsConfig()[product] || config.loadProductsConfig().hci;
    const frontUser = productConfig.front_user || 'admin';
    const sshUser = productConfig.ssh_user || 'root';

    // 获取默认巡检项列表，创建巡检项记录（与 runDailyInspectTask 对齐）
    const [itemTypes] = await pool.query(
      'SELECT * FROM inspection_item_types WHERE is_default = 1 AND enabled = 1 ORDER BY sort_order'
    );
    for (const itemType of itemTypes) {
      await pool.query(
        `INSERT INTO inspection_items (inspection_id, item_type_id, item_code, status)
         VALUES (?, ?, ?, 'pending')`,
        [inspectionId, itemType.id, itemType.code]
      );
    }

    log.info(`[启动恢复] 开始执行巡检: ID=${inspectionId}, IP=${envIp}, 巡检项=${itemTypes.map(i => i.code).join(',')}`);

    executeInspection({
      type: authInfo.productType || 'hci',
      ip: envIp,
      user: frontUser,
      password: authInfo.password,
      ssh_user: sshUser,
      productType: product,
      inspection_id: inspectionId,
      start: startDateStr,
      end: endDateStr,
      items: itemTypes,  // 传递巡检项列表，触发 pipeline_check 等内置项
      dbConfig: {
        host: dbConfig.host,
        port: dbConfig.port || 3306,
        user: dbConfig.user,
        password: dbConfig.password || '',
        database: dbConfig.database
      }
    }).then(async (inspectionResult) => {
      log.info(`[启动恢复] 巡检 ID=${inspectionId} 完成`);

      // 获取巡检日期范围（用于 core 文件过滤）
      // 注意：end_time 在巡检完成时被 NOW() 覆盖为完成时间戳，不能用于日期范围过滤
      // 使用 inspect_end_date（原始结束日期），缺失时回退到 end_time（旧记录兼容）
      const [inspRows] = await pool.query(
        `SELECT start_time, end_time, inspect_end_date FROM ${productScope.rows('inspection_result')} WHERE id = ?`,
        [inspectionId]
      );
      const inspStartTime = inspRows.length > 0 ? inspRows[0].start_time : null;
      const inspEndTime = inspRows.length > 0 ? (inspRows[0].inspect_end_date || inspRows[0].end_time) : null;

      const stats = inspectionResult?.stats || {};
      if (!inspectionResult.success || stats.login_failed) {
        await pool.query(
          `UPDATE inspection_result SET end_time = NOW(), status = 'failed', report = ? WHERE id = ?`,
          [JSON.stringify(stats), inspectionId]
        );
        await pool.query(
          `UPDATE inspection_items SET status = 'failed', error_msg = ? WHERE inspection_id = ?`,
          ['登录失败或认证错误', inspectionId]
        );
        await sendInspectionNotification(envIp, inspectionId, 'failed', stats);
        return;
      }

      // 操作日志检查
      const opItem = itemTypes.find(item => item.code === 'operation_log');
      if (opItem) {
        const failUlog = stats.fail_ulog || 0;
        const timeoutUlog = stats.timeout_ulog || 0;
        const ulogFetchError = stats.ulog_fetch_error;
        if (ulogFetchError) {
          await pool.query(
            `UPDATE inspection_items SET status = 'failed', result_count = 0, result_summary = ?, error_msg = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'operation_log'`,
            [`获取失败（API 调不通）`, ulogFetchError, inspectionId]
          );
        } else {
          await pool.query(
            `UPDATE inspection_items SET status = 'completed', result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'operation_log'`,
            [failUlog + timeoutUlog, `失败${failUlog}条, 超时${timeoutUlog}条`, inspectionId]
          );
        }
      }

      // 告警日志检查
      const alertItem = itemTypes.find(item => item.code === 'alert_log');
      if (alertItem) {
        const alertCount = stats.total_alert || 0;
        const alertFetchError = stats.alert_fetch_error;
        if (alertFetchError) {
          await pool.query(
            `UPDATE inspection_items SET status = 'failed', result_count = 0, result_summary = ?, error_msg = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'alert_log'`,
            [`获取失败（API 调不通）`, alertFetchError, inspectionId]
          );
        } else {
          await pool.query(
            `UPDATE inspection_items SET status = 'completed', result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'alert_log'`,
            [alertCount, `发现${alertCount}条告警`, inspectionId]
          );
        }
      }

      // Core 文件检查
      const coreItem = itemTypes.find(item => item.code === 'core_file');
      if (coreItem && stats.core_error) {
        // SSH 扫描节点失败：结果不可信，不能静默当成"无core文件"，标记 failed 并写 error_msg
        await pool.query(
          `UPDATE inspection_items SET status = 'failed', result_count = 0, result_summary = ?, error_msg = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'core_file'`,
          [`获取失败（SSH连接异常）`, stats.core_error, inspectionId]
        );
      } else if (coreItem) {
        const allAppCores = stats.app_cores || [];
        const allKernelCores = stats.kernel_cores || [];

        // 日期范围过滤采用半开区间 [startDate, endDateExclusive)
        // 例：start=8.1 00:00, inspect_end_date=8.2 → 仅含 8.1 全天的 core（不包含 8.2）
        //     start=8.1 00:00, inspect_end_date=8.3 → 含 8.1 + 8.2 的 core
        const startDate = inspStartTime ? new Date(new Date(inspStartTime).setHours(0, 0, 0, 0)) : null;
        const endDateExclusive = inspEndTime ? new Date(new Date(inspEndTime).setHours(0, 0, 0, 0)) : null;
        const inRange = (fileTime) => {
          if (!fileTime) return false;
          const t = new Date(fileTime);
          if (startDate && t < startDate) return false;
          if (endDateExclusive && t >= endDateExclusive) return false;
          return true;
        };
        const appCores = startDate && endDateExclusive ? allAppCores.filter(c => inRange(c.file_time)) : allAppCores;
        const kernelCores = startDate && endDateExclusive ? allKernelCores.filter(c => inRange(c.file_time)) : allKernelCores;
        const totalCores = appCores.length + kernelCores.length;

        const collectConfig = externalService.collect.loadCollectConfig();
        const ignorePatterns = (collectConfig?.core_ignore_patterns || []).map(p =>
          typeof p === 'string' ? p : p.pattern
        );
        const isIgnored = (fileName) => ignorePatterns.some(pattern => fileName?.startsWith(pattern));

        const coreFileDetails = [];
        let ignoredCount = 0;
        for (const c of appCores) {
          const ignored = isIgnored(c.file_name);
          if (ignored) ignoredCount++;
          coreFileDetails.push({
            name: c.file_name, path: c.file_path, hostname: c.hostname || envIp,
            time: c.file_time || null, size: c.file_size || 0,
            status: ignored ? 'ignored' : 'uncollected'
          });
        }
        for (const c of kernelCores) {
          const ignored = isIgnored(c.file_name);
          if (ignored) ignoredCount++;
          coreFileDetails.push({
            name: c.file_name, path: c.file_path, hostname: c.hostname || envIp,
            time: c.file_time || null, size: c.file_size || 0,
            status: ignored ? 'ignored' : 'uncollected'
          });
        }

        const uncollectedCount = totalCores - ignoredCount;
        let summary = totalCores === 0 ? '无core文件' : `发现${totalCores}个core文件`;
        if (ignoredCount > 0) summary += `（已忽略${ignoredCount}个）`;
        if (coreFileDetails.length > 0) summary += `\n__CORE_FILES_JSON__:${JSON.stringify(coreFileDetails)}`;

        await pool.query(
          `UPDATE inspection_items SET status = ?, result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'core_file'`,
          [uncollectedCount > 0 ? 'warning' : 'completed', totalCores, summary, inspectionId]
        );
      }

      // pipeline_check 由 runPipelineCheck 直接写入 inspection_log，不写 inspection_items
      // 但仍需要在 inspection_items 中标记完成（前端按 inspection_items 是否存在决定卡片是否显示）
      const pipelineItem = itemTypes.find(item => item.code === 'pipeline_check');
      if (pipelineItem) {
        await pool.query(
          `UPDATE inspection_items SET status = 'completed', result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'pipeline_check'`,
          ['流水线巡检完成（详见日志列表）', inspectionId]
        );
      }

      // banner_alert：run_inspection.js 中已直接更新，这里兜底再确认
      const bannerItem = itemTypes.find(item => item.code === 'banner_alert');
      if (bannerItem) {
        await pool.query(
          `UPDATE inspection_items SET status = 'completed', end_time = NOW() WHERE inspection_id = ? AND item_code = 'banner_alert' AND status = 'pending'`,
          [inspectionId]
        );
      }

      // 若 ulog/alert API 调不通，run_inspection.js 已把 status='failed' 写入并写好 report；
      // 这里不能再覆盖成 completed，否则会出现"列表页成功 + 详情页获取失败"的不一致
      const hasFetchError = !!(stats.ulog_fetch_error || stats.alert_fetch_error);
      await pool.query(
        `UPDATE inspection_result SET end_time = NOW(), status = ?, confirmed = 0 WHERE id = ?`,
        [hasFetchError ? 'failed' : 'completed', inspectionId]
      );
      await sendInspectionNotification(envIp, inspectionId, hasFetchError ? 'failed' : 'completed', stats);
    }).catch(async (err) => {
      const errorMsg = err?.message || String(err);
      log.error(`[启动恢复] 巡检 ID=${inspectionId} 失败: ${errorMsg}`);
      await pool.query(
        `UPDATE inspection_result SET end_time = NOW(), status = 'failed', report = ? WHERE id = ?`,
        [errorMsg, inspectionId]
      );
      await sendInspectionNotification(envIp, inspectionId, 'failed', {});
    });

  } catch (err) {
    log.error(`[启动恢复] 环境 ${envIp} 创建巡检记录失败: ${err.message}`);
  }
}

/**
 * 触发指定环境的采集任务
 */
async function triggerCollectForEnv(envIp, dateRange) {
  const authInfo = await externalService.hardwareDb.getClusterAuthInfo(envIp);
  if (!authInfo.password) {
    log.error(`[启动恢复] 环境 ${envIp} 未找到密码，跳过`);
    return;
  }

  const collectIps = await externalService.hardwareDb.getClusterNodeIps(envIp);
  if (!collectIps) {
    log.error(`[启动恢复] 环境 ${envIp} 未找到节点IP，跳过`);
    return;
  }

  const dateStr = (dateRange || '').split(',')[0];

  // 获取环境信息，检查core文件
  let specialCollectParams = null;
  let coreInfo = { collect_core: 0, collect_kernel_core: 0 };
  let coreFilesList = null;
  try {
    const envInfo = await externalService.collect.getEnvInfo({
      ip: envIp,
      password: authInfo.password,
      productType: authInfo.productType
    });
    const coreResult = buildCoreFileCollectParams(envInfo, dateStr, dateStr);
    if (coreResult) {
      specialCollectParams = coreResult.encoded;
      coreInfo = {
        collect_core: coreResult.hasAppCore ? 1 : 0,
        collect_kernel_core: coreResult.hasKernelCore ? 1 : 0
      };
      coreFilesList = coreResult.files;
    }
  } catch (envInfoErr) {
    // 区分不同类型的错误，给出更友好的提示
    const errMsg = envInfoErr.message || String(envInfoErr);
    let friendlyMsg = errMsg;

    if (errMsg.includes('aborted') || errMsg.includes('ECONNABORTED')) {
      friendlyMsg = `连接超时（${envIp} 无法访问采集平台）`;
    } else if (errMsg.includes('ECONNREFUSED')) {
      friendlyMsg = `连接被拒绝（采集平台服务未启动）`;
    } else if (errMsg.includes('ETIMEDOUT')) {
      friendlyMsg = `连接超时（网络不可达）`;
    } else if (errMsg.includes('getaddrinfo') || errMsg.includes('ENOTFOUND')) {
      friendlyMsg = `DNS解析失败（无法找到采集平台地址）`;
    }

    log.warn(`[启动恢复] 环境 ${envIp} 获取环境信息失败: ${friendlyMsg}`);
  }

  const collectParams = externalService.collect.buildCollectParams(
    envIp,
    authInfo.productType,
    authInfo.password,
    dateRange,
    collectIps,
    specialCollectParams ? { special_collect_params: specialCollectParams } : {}
  );

  const result = await externalService.collect.triggerCollect(collectParams);

  const recordId = await externalService.opsDb.createCollectLog({
    env_ip: envIp,
    task_id: result.taskId,
    collect_ips: collectIps,
    collect_log_date_range: dateRange,
    special_collect_ids: collectParams.special_collect_ids,
    collect_date: dateStr,
    ...coreInfo,
    core_files: coreFilesList
  });

  // 启动后台轮询（不阻塞）
  pollTaskStatus(result.taskId, recordId, envIp);
  log.info(`[启动恢复] 环境 ${envIp} 采集任务已创建: ${result.taskId}, recordId: ${recordId}`);
}

// ==================== 环境列表 ====================
router.get('/api/ops/environments', async (req, res) => {
  try {
    const envRows = await externalService.opsDb.getEnvironments();
    const hardwareAdapter = require('../export_service/hardware_adapter');

    // 用 hardware_adapter 批量补 user_info / product / group_info / arch（单节点也支持）
    // env_info 历史行 env_key 可能为空（早期只写了 env_type / cluster_ip），
    // 批量键按与 hardware_adapter 相同的规则兜底，否则这些行查不到 product/manage_ip。
    const envKeyOf = (e) => e.env_key
      || (e.env_type === 'SINGLE' ? `single-${e.id}` : `cluster-${e.cluster_ip}`);
    const envKeys = [...new Set(envRows.map(envKeyOf).filter(Boolean))];
    let maintainerMap = new Map();
    let productMap = new Map();
    let groupInfoMap = new Map();
    let archMap = new Map();
    let displayNameMap = new Map();
    let manageIpMap = new Map();
    if (envKeys.length > 0) {
      try {
        const [byKeys, maintainers, groupInfos, archs] = await Promise.all([
          hardwareAdapter.getBatchByKeys(envKeys),
          hardwareAdapter.getBatchMaintainersByKeys(envKeys),
          hardwareAdapter.getBatchGroupInfoByKeys(envKeys),
          hardwareAdapter.getBatchArchByKeys(envKeys)
        ]);
        for (const [k, v] of byKeys) {
          productMap.set(k, v.product);
          if (v.displayName) displayNameMap.set(k, v.displayName);
          if (v.manageIp) manageIpMap.set(k, v.manageIp);
        }
        maintainerMap = maintainers;
        groupInfoMap = groupInfos;
        archMap = archs;
      } catch (hwErr) {
        log.warn('[运维总览] 批量查询 hardware_adapter 失败:', hwErr.message);
      }
    }

    // 从 hardware_db 获取节点密码信息（SINGLE 环境用 manage_ip，CLUSTER 用 cluster_ip）
    const enrichedEnvs = await mapWithConcurrency(envRows, async (env) => {
      const envKey = envKeyOf(env);
      const isSingle = env.env_type === 'SINGLE';
      const manageIp = manageIpMap.get(envKey) || env.manage_ip;
      const authKey = isSingle ? manageIp : env.cluster_ip;
      let authInfo = { password: null, nodeIp: null, productType: '', ssh_user: '', ssh_port: null };
      if (authKey) {
        try {
          authInfo = await externalService.hardwareDb.getClusterAuthInfo(authKey);
        } catch (e) {
          log.warn(`[运维总览] 获取集群 ${authKey} 认证信息失败:`, e.message);
        }
      }
      const product = (productMap.get(envKey) || '').toLowerCase();
      const pv = env.product_version;
      const parsed = parseVersion(pv);
      // 环境运维页「AI运维 → 高级选项」要按环境管理里登记的值预填 SSH / 前台凭据，
      // 所以这里回传 ACG 的 collect_password / acg_password（2026-11-26 按用户要求恢复；
      // /api/environments 列表仍不回传口令）。
      return {
        ...env,
        node_password: authInfo.password,
        node_ip: authInfo.nodeIp,
        product_type: authInfo.productType,
        // ACG 没有硬件库记录，authInfo 里这两项为空；直接覆盖会让「按环境登记值预填」拿不到值
        ssh_user: authInfo.ssh_user || env.ssh_user || '',
        ssh_port: authInfo.ssh_port || env.ssh_port || null,
        env_id: env.id,
        env_key: env.env_key,
        env_type: env.env_type || (isSingle ? 'SINGLE' : 'CLUSTER'),
        // 单节点环境补 display_name / manage_ip / env_name，前端下拉/表格显示真实 IP
        display_name: displayNameMap.get(envKey) || env.display_name || '',
        manage_ip: manageIpMap.get(envKey) || env.manage_ip || '',
        user_info: maintainerMap.get(envKey) || '',
        product: product || parsed.product || 'HCI',
        group_info: groupInfoMap.get(envKey) || '',
        arch: archMap.get(envKey) || '-',
        version: pv ? parsed.version : (env.version || '-')
      };
    }, 5);

    res.json({ data: enrichedEnvs });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== HCI 涉密检测 ====================
// 前端切换环境时主动调用，根据前台 sm_mode 字段判断是否涉密
// 返回 {is_secure, front_user}：涉密用 sysadmin，普通用 admin
router.get('/api/ops/detect-hci-sec', async (req, res) => {
  try {
    const envIp = req.query.envIp || req.query.env_ip;
    if (!envIp) return res.status(400).json({ error: 'envIp 参数必填' });
    const isSecure = await detectHciSec(envIp);
    const frontUser = isSecure ? 'sysadmin' : 'admin';
    res.json({ env_ip: envIp, is_secure: isSecure, front_user: frontUser });
  } catch (error) {
    log.error('[detect-hci-sec] error:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 巡检项类型 ====================
// 获取所有巡检项类型
router.get('/api/ops/item-types', async (req, res) => {
  try {
    const [rows] = await pool.query(
      'SELECT * FROM inspection_item_types WHERE enabled = 1 ORDER BY sort_order'
    );
    res.json({ data: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取巡检的巡检项列表
router.get('/api/ops/inspections/:id/items', async (req, res) => {
  try {
    const { id } = req.params;
    const [rows] = await pool.query(
      `SELECT ii.*, iit.name, iit.icon, iit.description, iit.category
       FROM ${productScope.rows('inspection_items', 'ii')}
       LEFT JOIN inspection_item_types iit ON ii.item_type_id = iit.id
       WHERE ii.inspection_id = ?
       ORDER BY iit.sort_order`,
      [id]
    );
    res.json({ data: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 巡检统计 ====================
router.get('/api/ops/stats', async (req, res) => {
  try {
    const stats = await externalService.opsDb.getInspectionStats();
    res.json(stats);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 运维总览统计 ====================
// 一次返回三个时段（今天/昨天/近7天）的巡检+AI运维聚合数据：
//   ranges:        [{key,label,runs,pass,fail,rate}] 巡检通过率
//   summary:       环境数 / 当前时段巡检数 / 通过 / 失败 / AI 运维次数
//   failTops:      当前时段失败最多的环境 Top 8（fail 降序）
//   aiRecent:      最近 AI 运维 8 条（含状态/疑似BUG数）
//   recentEvents:  最近 12 条 AI 运维巡检事件（流水线巡检已废弃，不再返回）
router.get('/api/ops/overview-stats', async (req, res) => {
  try {
    const dbPool = pool;
    if (!dbPool) return res.status(500).json({ error: 'DB pool 未初始化' });

    // 三个时段的时间区间
    // 本地日期（不能用 toISOString：那是 UTC，凌晨 0-8 点会把"今天"算成前一天）
    const localDate = (offsetDays = 0) => {
      const d = new Date(Date.now() + offsetDays * 86400000);
      return d.getFullYear() + '-'
        + String(d.getMonth() + 1).padStart(2, '0') + '-'
        + String(d.getDate()).padStart(2, '0');
    };
    const rangeDefs = [
      { key: 'today',     label: '今天',     start: localDate(0) + ' 00:00:00', end: localDate(0) + ' 23:59:59' },
      { key: 'yesterday', label: '昨天',     start: localDate(-1) + ' 00:00:00', end: localDate(-1) + ' 23:59:59' },
      { key: '7days',     label: '最近 7 天', start: localDate(-6) + ' 00:00:00', end: localDate(0) + ' 23:59:59' }
    ];

    // 三段通过率聚合 —— 数据源是 AI 巡检（testclaw_results_new），传统巡检已停用。
    // 状态口径必须和 AI 运维列表一致（testclaw.js buildResultListRow）：
    //   error/incomplete → 失败；test_running → 进行中；
    //   非标准状态但有报告数据 → 通过；pending/timeout → 未结束，不进分母。
    const ranges = [];
    for (const r of rangeDefs) {
      const [rows] = await dbPool.query(
        `SELECT
           COUNT(*) AS runs,
           SUM(CASE
                 WHEN env_status = 'completed' THEN 1
                 WHEN env_status IN ('error', 'incomplete') THEN 0
                 WHEN env_status IN ('pending', 'timeout', 'test_running') THEN 0
                 WHEN COALESCE(report_time, finished_at) IS NOT NULL OR total > 0 THEN 1
                 ELSE 0
               END) AS pass,
           SUM(CASE
                 WHEN env_status = 'failed' THEN 1
                 WHEN env_status IN ('error', 'incomplete') THEN 1
                 ELSE 0
               END) AS fail
         FROM ${productScope.rows('testclaw_results_new')}
         WHERE create_time >= ? AND create_time <= ?`,
        [r.start, r.end]
      );
      const stat = rows[0] || { runs: 0, pass: 0, fail: 0 };
      const rate = stat.runs > 0 ? Math.round((Number(stat.pass) / stat.runs) * 100) : 0;
      ranges.push({ key: r.key, label: r.label, runs: Number(stat.runs) || 0, pass: Number(stat.pass) || 0, fail: Number(stat.fail) || 0, rate });
    }

    // 当前时段（默认今天，可由 ?range= 参数覆盖）
    const currentKey = ['today', 'yesterday', '7days'].includes(req.query.range) ? req.query.range : 'today';
    const currentRange = rangeDefs.find(r => r.key === currentKey);
    const current = ranges.find(r => r.key === currentKey);

    // 当前时段失败 Top 8 —— 改按 AI 巡检的失败条数聚合
    // （AI 表没有 fail_ulog/total_ulog，用失败记录数代替原来的失败操作数）
    let failTops = [];
    try {
      const [ft] = await dbPool.query(
        `SELECT COALESCE(cluster_ip, env_name) AS env_ip,
                COUNT(*) AS runs,
                SUM(CASE WHEN env_status IN ('failed', 'error', 'incomplete') THEN 1 ELSE 0 END) AS fail_ulog_total,
                SUM(COALESCE(total, 0)) AS total_ulog_total,
                MAX(create_time) AS last_time
         FROM ${productScope.rows('testclaw_results_new')}
         WHERE create_time >= ? AND create_time <= ?
         GROUP BY COALESCE(cluster_ip, env_name)
         HAVING fail_ulog_total > 0
         ORDER BY fail_ulog_total DESC
         LIMIT 8`,
        [currentRange.start, currentRange.end]
      );
      failTops = ft;
    } catch (e) { /* 表未初始化时忽略 */ }

    // 最近 AI 运维 8 条
    let aiRecent = [];
    try {
      const [aiRows] = await dbPool.query(
        `SELECT id, result_id, env_name, test_type, cluster_ip, report_time, env_status,
                total, known_non_bug AS not_bug, suspected_bug, known_bug AS bug, pending
         FROM ${productScope.rows('testclaw_results_new')}
         ORDER BY create_time DESC
         LIMIT 8`
      );
      aiRecent = aiRows;
    } catch (e) {
      // testclaw 表可能未初始化，忽略
    }

    // 最近 12 条巡检事件：流水线巡检（inspection_result）已废弃，改读 AI 运维记录
    let recentEvents = [];
    try {
      const [aiEvents] = await dbPool.query(
        `SELECT id, env_name, cluster_ip, test_type, env_status, total, suspected_bug, known_bug, pending,
                report_time, create_time
         FROM ${productScope.rows('testclaw_results_new')}
         ORDER BY create_time DESC
         LIMIT 12`
      );
      recentEvents = aiEvents;
    } catch (e) {
      // testclaw 表可能未初始化，忽略
    }

    // 环境总数（env_info 表的所有环境）— envList 在下方定义，这里先用占位，下面再赋值
    let envCount = 0;

    // AI 运维次数（当前时段）
    let aiRuns = 0;
    try {
      const [aiCountRows] = await dbPool.query(
        `SELECT COUNT(*) AS cnt FROM ${productScope.rows('testclaw_results_new')} WHERE create_time >= ? AND create_time <= ?`,
        [currentRange.start, currentRange.end]
      );
      aiRuns = aiCountRows[0]?.cnt || 0;
    } catch (e) { /* ignore */ }

    // ===== 环境覆盖度（按使用人维度）=====
    // 应巡环境：该使用人名下所有环境（env_info 表全量，单节点环境暂不参与巡检，过滤掉）
    const [envList] = await dbPool.query(
      `SELECT env_key, env_type, cluster_ip, maintainer, inspect_enabled
       FROM ${productScope.rows('env_info')}
       WHERE cluster_ip IS NOT NULL
       ORDER BY cluster_ip`
    );
    envCount = envList.length;

    // 从 hardware_db 获取真实的 maintainer（env_info.maintainer 是冗余字段，以 hardware_db 为准）
    const clusterIps = envList.map(e => e.cluster_ip);
    let maintainerInfoMap = new Map();
    try {
      if (hardwarePool && clusterIps.length > 0) {
        maintainerInfoMap = await hardwareDb.getBatchClusterMaintainer(clusterIps);
      }
    } catch (e) {
      log.warn('[overview-stats] 获取 maintainer 失败:', e.message);
    }
    envList.forEach(e => {
      e.maintainer = maintainerInfoMap.get(e.cluster_ip) || e.maintainer || '';
    });

    // 当前时段已巡环境（env_ip -> 最新一条 inspection_result 状态/确认/失败数）
    const [inspectedRows] = await dbPool.query(
      `SELECT env_ip, status, confirmed, fail_ulog, total_ulog, total_alert
       FROM ${productScope.rows('inspection_result')}
       WHERE create_time >= ? AND create_time <= ?
       ORDER BY create_time DESC`,
      [currentRange.start, currentRange.end]
    );
    const inspectedMap = new Map();  // env_ip -> 最新一条
    for (const r of inspectedRows) {
      if (!inspectedMap.has(r.env_ip)) inspectedMap.set(r.env_ip, r);
    }

    // 维度 1：按使用人聚合（应巡=该使用人所有环境数 / 已巡=当前时段有巡检的环境数 / 有问题 / 未确认）
    const maintainerMap = new Map();  // maintainer -> {expected, inspected, problem, unconfirmed, envs:[]}
    for (const e of envList) {
      const m = (e.maintainer || '未分配').trim() || '未分配';
      if (!maintainerMap.has(m)) {
        maintainerMap.set(m, { maintainer: m, expected: 0, inspected: 0, problem: 0, unconfirmed: 0, envs: [] });
      }
      const entry = maintainerMap.get(m);
      entry.expected += 1;  // 应巡 = 该使用人名下所有环境
      const insp = inspectedMap.get(e.cluster_ip);
      if (insp) {
        entry.inspected += 1;
        const hasFail = (insp.fail_ulog || 0) > 0 || (insp.total_alert || 0) > 0 || insp.status === 'failed';
        if (hasFail) entry.problem += 1;
        if (!insp.confirmed) entry.unconfirmed += 1;
      }
      entry.envs.push({
        env_ip: e.cluster_ip,
        maintainer: m,
        inspect_enabled: e.inspect_enabled === 1,
        inspected: !!insp,
        status: insp?.status,
        confirmed: !!insp?.confirmed,
        fail_ulog: insp?.fail_ulog || 0,
        total_ulog: insp?.total_ulog || 0,
        total_alert: insp?.total_alert || 0
      });
    }
    const maintainerCoverage = [...maintainerMap.values()]
      .map(e => ({
        ...e,
        rate: e.expected > 0 ? Math.min(100, Math.round((e.inspected / e.expected) * 100)) : (e.inspected > 0 ? 100 : 0),
        problemRate: e.inspected > 0 ? Math.round((e.problem / e.inspected) * 100) : 0
      }))
      .sort((a, b) => b.expected - a.expected || a.maintainer.localeCompare(b.maintainer));

    // 维度 2：未巡检环境（该使用人名下所有环境中，当前时段没巡检记录的）
    const uninspectedEnvs = envList
      .filter(e => !inspectedMap.has(e.cluster_ip))
      .map(e => ({ env_ip: e.cluster_ip, maintainer: (e.maintainer || '未分配').trim() || '未分配' }));

    // 维度 3：巡检有问题环境（当前时段已巡，且 fail_ulog/total_alert > 0 或 status=failed）
    const problemEnvs = envList
      .filter(e => {
        const insp = inspectedMap.get(e.cluster_ip);
        if (!insp) return false;
        return (insp.fail_ulog || 0) > 0 || (insp.total_alert || 0) > 0 || insp.status === 'failed';
      })
      .map(e => {
        const insp = inspectedMap.get(e.cluster_ip);
        return {
          env_ip: e.cluster_ip,
          maintainer: (e.maintainer || '未分配').trim() || '未分配',
          status: insp.status,
          fail_ulog: insp.fail_ulog || 0,
          total_ulog: insp.total_ulog || 0,
          total_alert: insp.total_alert || 0,
          confirmed: !!insp.confirmed
        };
      })
      .sort((a, b) => (b.fail_ulog + b.total_alert) - (a.fail_ulog + a.total_alert));

    // 维度 4：未确认环境（已巡但 confirmed=0）
    const unconfirmedEnvs = envList
      .filter(e => {
        const insp = inspectedMap.get(e.cluster_ip);
        return insp && !insp.confirmed;
      })
      .map(e => {
        const insp = inspectedMap.get(e.cluster_ip);
        return {
          env_ip: e.cluster_ip,
          maintainer: (e.maintainer || '未分配').trim() || '未分配',
          status: insp.status,
          fail_ulog: insp.fail_ulog || 0,
          total_alert: insp.total_alert || 0
        };
      });

    res.json({
      ranges,
      current: currentKey,
      summary: {
        envCount,
        runs: current.runs,
        pass: current.pass,
        fail: current.fail,
        rate: current.rate,
        aiRuns,
        expectedEnvs: envList.length,
        inspectedEnvs: inspectedMap.size,
        uninspectedCount: uninspectedEnvs.length,
        problemCount: problemEnvs.length,
        unconfirmedCount: unconfirmedEnvs.length
      },
      failTops: failTops.map(r => ({
        env_ip: r.env_ip,
        runs: r.runs,
        fail_ulog_total: r.fail_ulog_total || 0,
        total_ulog_total: r.total_ulog_total || 0,
        last_time: r.last_time
      })),
      aiRecent,
      recentEvents: recentEvents.map(r => ({
        id: r.id,
        env_ip: r.cluster_ip || r.env_name || '-',
        env_name: r.env_name,
        test_type: r.test_type,
        status: r.env_status,
        suspected_bug: r.suspected_bug || 0,
        pending: r.pending || 0,
        total: r.total || 0,
        report_time: r.report_time,
        create_time: r.create_time
      })),
      maintainerCoverage,
      uninspectedEnvs,
      problemEnvs,
      unconfirmedEnvs
    });
  } catch (error) {
    log.error('[overview-stats] error:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 巡检历史列表 ====================
// 获取某环境所有巡检的 inspection_log 列表（按 log_type 过滤），分页 + 按时间倒序
// 用于 issues 页面的"提交 Issue"弹窗浏览/勾选日志（不限最近一次巡检）
// 注意：此路由必须放在 /api/ops/inspections/:id 之前，否则 :id 会先匹配 latest-logs
router.get('/api/ops/inspections/latest-logs', async (req, res) => {
  try {
    const { env_ip, log_type, page = 1, limit = 50, keyword = '' } = req.query;
    if (!env_ip) return res.json({ code: 0, data: [], total: 0 });

    const pageNum = Math.max(1, parseInt(page));
    const limitNum = Math.min(200, Math.max(1, parseInt(limit)));
    const offset = (pageNum - 1) * limitNum;

    // 先查该环境所有巡检的 id 列表
    const [inspRows] = await pool.query(
      `SELECT id FROM ${productScope.rows('inspection_result')} WHERE env_ip = ? ORDER BY id DESC`,
      [env_ip]
    );
    if (inspRows.length === 0) return res.json({ code: 0, data: [], total: 0 });
    const inspIds = inspRows.map(r => r.id);

    // 构建查询：inspection_log JOIN inspection_result 拿到环境所有日志
    let whereCause = `WHERE il.inspection_id IN (?) AND il.log_type = ?`;
    const params = [inspIds, log_type];
    if (keyword) {
      whereCause += ` AND (il.hostname LIKE ? OR il.action LIKE ? OR il.description LIKE ? OR il.object_name LIKE ? OR il.alarm_name LIKE ? OR il.operator LIKE ?)`;
      const kw = `%${keyword}%`;
      params.push(kw, kw, kw, kw, kw, kw);
    }

    // 先查总数
    const [countRows] = await pool.query(
      `SELECT COUNT(*) as cnt FROM ${productScope.rows('inspection_log', 'il')} ${whereCause}`,
      params
    );
    const total = countRows[0].cnt;

    // 查分页数据
    const [logs] = await pool.query(
      `SELECT il.*, ir.env_ip, ir.start_time as inspection_start_time FROM ${productScope.rows('inspection_log', 'il')} LEFT JOIN ${productScope.rows('inspection_result', 'ir')} ON ir.id = il.inspection_id ${whereCause} ORDER BY il.id DESC LIMIT ? OFFSET ?`,
      [...params, limitNum, offset]
    );
    res.json({ code: 0, data: logs, total, page: pageNum, limit: limitNum });
  } catch (error) {
    log.error('[Ops] 获取巡检日志失败:', error.message);
    res.status(500).json({ code: 1, error: error.message });
  }
});

router.get('/api/ops/inspections', async (req, res) => {
  try {
    const { maintainer } = req.query;
    // 真分页：列表只取当前页；列筛选/排序/搜索全部下推，count 走同一套条件
    let filters = {};
    if (req.query.filters) {
      try { filters = JSON.parse(req.query.filters) || {}; } catch (e) { filters = {}; }
    }
    const filterValues = key => {
      const v = filters[key];
      if (v == null) return [];
      return (Array.isArray(v) ? v : [v]).map(String).filter(Boolean);
    };
    const queryParams = {
      page: req.query.page,
      limit: req.query.limit,
      search: req.query.search,
      sort_column: req.query.sortColumn,
      sort_direction: req.query.sortDirection,
      env_ip_list: filterValues('env_ip'),
      env_type_list: filterValues('env_type'),
      status_list: filterValues('status'),
      trigger_type_list: filterValues('trigger_type'),
      confirm_status_list: filterValues('confirmed'),
    };

    // 版本/维护人不在 inspection_result 里：先映射成环境 IP 再过滤，
    // 且必须在分页之前，否则 total 和页码会不准。
    const wantVersion = filterValues('version');
    const wantMaintainer = filterValues('maintainer');
    if (maintainer) wantMaintainer.push(String(maintainer));
    if (wantVersion.length || wantMaintainer.length) {
      const meta = await inspectionIpMeta();
      let ips = null;
      if (wantVersion.length) {
        ips = Object.keys(meta.versionByIp).filter(ip => wantVersion.includes(meta.versionByIp[ip]));
      }
      if (wantMaintainer.length) {
        const matched = Object.keys(meta.maintainerByIp)
          .filter(ip => wantMaintainer.includes(meta.maintainerByIp[ip]));
        ips = ips === null ? matched : ips.filter(ip => matched.includes(ip));
      }
      if (!ips || !ips.length) {
        return res.json({ data: [], total: 0 });
      }
      queryParams.env_ip_list = ips;
    }

    const result = await externalService.opsDb.getInspections(queryParams);
    const rows = result.data;
    const total = result.total;

    // 从 env_info 获取版本信息，从 hardware_db 获取维护人
    const envIps = await productScope.currentEnvironmentIps(pool, [...new Set(rows.map(r => r.env_ip))]);
    let versionMap = new Map();
    let maintainerMap = new Map();

    // 从 env_info 批量读取 product_version（已由定时任务从 hardware_db 同步）
    if (envIps.length > 0) {
      try {
        const envRows = await externalService.opsDb.getEnvironments();
        const envMap = new Map(envRows.map(e => [e.cluster_ip, e]));
        envIps.forEach(ip => {
          const env = envMap.get(ip);
          if (env && env.product_version) {
            const { version } = parseVersion(env.product_version);
            versionMap.set(ip, version);
          }
        });
      } catch (envErr) {
        log.warn('[巡检历史] 从 env_info 读取版本信息失败:', envErr.message);
      }
    }

    if (envIps.length > 0 && hardwarePool) {
      try {
        // 批量查询维护人信息
        const maintainerMapResult = await hardwareDb.getBatchClusterMaintainer(envIps);
        for (const [ip, userInfo] of maintainerMapResult) {
          maintainerMap.set(ip, userInfo || null);
        }
      } catch (hwErr) {
        log.warn('[巡检历史] 查询硬件数据库维护人失败:', hwErr.message);
      }
    }

    // 为每条巡检记录统计巡检项成功率和去重后的日志类型数量
    // 用 2 条批量聚合查询替代逐条 N+1 查询（每条记录原来发 2 个 SQL，limit 大时往返数千次，
    // 并发/高负载下连接池排障导致秒级延迟。改为按 inspection_id 一次 GROUP BY 聚合 + 内存关联）
    const rowIds = rows.map(r => r.id);
    const idPlaceholder = rowIds.map(() => '?').join(',');
    let itemStatsMap = new Map();
    let logStatsMap = new Map();
    if (rowIds.length > 0) {
      const [itemStatsRows] = await pool.query(
        `SELECT
          inspection_id,
          COUNT(*) as total_items,
          SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as success_items
         FROM ${productScope.rows('inspection_items')}
         WHERE inspection_id IN (${idPlaceholder})
         GROUP BY inspection_id`,
        rowIds
      );
      itemStatsRows.forEach(r => itemStatsMap.set(r.inspection_id, r));

      const [statsRows] = await pool.query(
        `SELECT
          inspection_id,
          COUNT(DISTINCT CASE WHEN status = '失败' OR state = '失败' OR state = 'failure' THEN id END) as fail_count,
          COUNT(DISTINCT CASE WHEN log_type LIKE '%alert' THEN id END) as alert_count,
          COUNT(DISTINCT CASE WHEN status = '超时' OR state = '超时' OR state = 'failure' THEN id END) as timeout_count,
          COUNT(DISTINCT CASE WHEN issue_url IS NOT NULL AND issue_url != '' THEN id END) as issue_count
         FROM ${productScope.rows('inspection_log')}
         WHERE inspection_id IN (${idPlaceholder})
         GROUP BY inspection_id`,
        rowIds
      );
      statsRows.forEach(r => logStatsMap.set(r.inspection_id, r));
    }

    let enrichedRows = rows.map((row) => {
      const itemStats = itemStatsMap.get(row.id) || {};
      const stats = logStatsMap.get(row.id) || {};

      // 解析版本号
      let rawVersion = versionMap.get(row.env_ip) || '';
      let productVersion = rawVersion;
      if (rawVersion) {
        // 尝试提取产品类型和版本：如 "HCI-6.5.1" 或 "SCP 2.5.0"
        const hciMatch = rawVersion.match(/^(HCI[-_]?)(\d+\.\d+\.\d+)/i);
        const scpMatch = rawVersion.match(/^(SCP[-_]?)(\d+\.\d+)/i);
        if (hciMatch) {
          productVersion = hciMatch[2]; // 6.5.1
        } else if (scpMatch) {
          productVersion = scpMatch[2]; // 2.5
        }
      }

      return {
        ...row,
        total_items: itemStats.total_items || 0,
        success_items: itemStats.success_items || 0,
        fail_ulog: stats.fail_count || 0,
        total_alert: stats.alert_count || 0,
        timeout_ulog: stats.timeout_count || 0,
        issue_count: stats.issue_count || 0,
        trigger_type: row.inspector === 'auto-inspect' ? 'scheduled' : 'manual',
        confirmed: row.confirmed,
        confirm_status: row.confirmed == 1 ? 'confirmed' : 'unconfirmed',
        confirmed_by: row.confirmed_by,
        confirmed_time: row.confirmed_time,
        product_version: productVersion,
        maintainer: maintainerMap.get(row.env_ip) || null
      };
    });

    res.json({ data: enrichedRows, total });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 巡检历史的筛选候选值（全量，不随分页变化）
router.get('/api/ops/inspections/filter-options', async (req, res) => {
  try {
    const facets = await externalService.opsDb.getInspectionFacets();
    const uniq = arr => [...new Set(arr.filter(Boolean).map(String))]
      .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
    const envIp = facets.map(r => r.env_ip);
    const envType = facets.map(r => r.env_type);
    const status = facets.map(r => r.status);
    const meta = await inspectionIpMeta();
    const ips = new Set(envIp);
    const versionByIp = {};
    const maintainerByIp = {};
    for (const ip of ips) {
      if (meta.versionByIp[ip]) versionByIp[ip] = meta.versionByIp[ip];
      if (meta.maintainerByIp[ip]) maintainerByIp[ip] = meta.maintainerByIp[ip];
    }
    res.json({
      env_ip: uniq(envIp),
      env_type: uniq(envType),
      status: uniq(status),
      version: uniq(Object.values(versionByIp)),
      maintainer: uniq(Object.values(maintainerByIp)),
      // 展示值是派生的，候选值固定
      trigger_type: ['scheduled', 'manual'],
      confirmed: ['已确认', '待确认'],
      version_by_ip: versionByIp,
      maintainer_by_ip: maintainerByIp,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取单个巡检详情
router.get('/api/ops/inspections/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const [rows] = await pool.query(`SELECT * FROM ${productScope.rows('inspection_result')} WHERE id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: '巡检记录不存在' });
    }

    const [statsRows] = await pool.query(
      `SELECT
        SUM(CASE WHEN status = '失败' OR state = '失败' OR state = 'failure' THEN 1 ELSE 0 END) as fail_count,
        SUM(CASE WHEN log_type LIKE '%alert' THEN 1 ELSE 0 END) as alert_count,
        SUM(CASE WHEN status = '超时' OR state = '超时' OR state = 'failure' THEN 1 ELSE 0 END) as timeout_count,
        SUM(CASE WHEN issue_url IS NOT NULL AND issue_url != '' THEN 1 ELSE 0 END) as issue_count
       FROM ${productScope.rows('inspection_log')} WHERE inspection_id = ?`,
      [id]
    );

    const result = rows[0];
    result.fail_ulog = statsRows[0].fail_count || 0;
    result.total_alert = statsRows[0].alert_count || 0;
    result.timeout_ulog = statsRows[0].timeout_count || 0;
    result.issue_count = statsRows[0].issue_count || 0;

    // 查询巡检范围内的日志采集记录
    // 使用 inspect_end_date（原始巡检结束日期，半开区间）生成日期列表；
    // inspect_end_date 缺失时（旧记录）回退到 end_time（兼容历史数据，但可能多包含完成当天）
    // 巡检时间语义：[start_time, inspect_end_date) 半开区间
    //   - start_time = 8.1 00:00, inspect_end_date = 8.2 → 仅 8.1 一天，对应 1 个采集文件
    //   - start_time = 8.1 00:00, inspect_end_date = 8.3 → 8.1 + 8.2 两天，对应 2 个采集文件
    // 注：用日期字符串比较避免 timezone 问题（inspect_end_date 是 DATE 列，按 UTC 解析会偏 8 小时）
    const collectLogs = [];
    const rawInspectEndDate = result.inspect_end_date || result.end_time;
    if (result.env_ip && result.start_time && rawInspectEndDate) {
      // 提取 YYYY-MM-DD 字符串进行日期比较（避免 new Date('2026-08-04') 按 UTC 解析导致多 1 天）
      const startDateStr = formatLocalDate(new Date(result.start_time));
      const endDateStr = typeof rawInspectEndDate === 'string'
        ? String(rawInspectEndDate).slice(0, 10)
        : formatLocalDate(new Date(rawInspectEndDate));

      // 生成 [startDate, endDate) 半开区间内的日期列表
      const dates = [];
      const startParts = startDateStr.split('-').map(Number);
      const endParts = endDateStr.split('-').map(Number);
      const cur = new Date(startParts[0], startParts[1] - 1, startParts[2]);
      const end = new Date(endParts[0], endParts[1] - 1, endParts[2]);
      while (cur < end) {
        dates.push(formatLocalDate(cur));
        cur.setDate(cur.getDate() + 1);
      }

      // 查询每个日期的采集记录
      for (const date of dates) {
        const [collectRows] = await pool.query(
          `SELECT id, env_ip, collect_log_date_range, download_link, status, process, error_msg, collect_date, create_time
           FROM ${productScope.rows('env_collect_log')}
           WHERE env_ip = ? AND collect_date = ?
           ORDER BY id DESC LIMIT 1`,
          [result.env_ip, date]
        );
        if (collectRows.length > 0) {
          collectLogs.push(collectRows[0]);
        } else {
          // 没有采集记录，标记为未采集
          collectLogs.push({
            env_ip: result.env_ip,
            collect_date: date,
            status: 'not_collected',
            download_link: null
          });
        }
      }
    }

    result.collect_logs = collectLogs;

    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取巡检日志列表
// 获取某环境最新一次 completed 巡检的 inspection_log 列表（按 log_type 过滤）
// 用于 issues 页面的"提交 Issue"弹窗选择日志
router.get('/api/ops/inspections/:id/logs', async (req, res) => {
  try {
    const { id } = req.params;
    const { status, log_type, page = 1, limit = 50 } = req.query;

    let query = `SELECT * FROM ${productScope.rows('inspection_log')} WHERE inspection_id = ?`;
    const params = [id];

    if (status) {
      query += ' AND status = ?';
      params.push(status);
    }
    if (log_type) {
      query += ' AND log_type LIKE ?';
      params.push(`%${log_type}%`);
    }

    query += ' ORDER BY id LIMIT ? OFFSET ?';
    params.push(parseInt(limit), (parseInt(page) - 1) * parseInt(limit));

    const [rows] = await pool.query(query, params);

    // 获取总数
    let countQuery = `SELECT COUNT(*) as total FROM ${productScope.rows('inspection_log')} WHERE inspection_id = ?`;
    const countParams = [id];
    if (status) {
      countQuery += ' AND status = ?';
      countParams.push(status);
    }
    if (log_type) {
      countQuery += ' AND log_type LIKE ?';
      countParams.push(`%${log_type}%`);
    }
    const [countRows] = await pool.query(countQuery, countParams);

    // 为每条日志查询是否有相似的已关联issue的历史日志
    const enrichedRows = await Promise.all(rows.map(async (log) => {
      const similarCondition = buildSimilarLogCondition(log);
      if (similarCondition) {
        const [similarRows] = await pool.query(
          `SELECT id, inspection_id, issue_url, create_time, hostname
           FROM ${productScope.rows('inspection_log')}
           WHERE ${similarCondition.condition}
             AND id != ?
             AND issue_url IS NOT NULL
             AND issue_url != ''
           ORDER BY create_time DESC
           LIMIT 1`,
          [...similarCondition.params, log.id]
        );
        if (similarRows.length > 0) {
          return {
            ...log,
            similar_issue: {
              log_id: similarRows[0].id,
              inspection_id: similarRows[0].inspection_id,
              issue_url: similarRows[0].issue_url,
              create_time: similarRows[0].create_time,
              hostname: similarRows[0].hostname
            }
          };
        }
      }
      return log;
    }));

    res.json({ data: enrichedRows, total: countRows[0].total, page: parseInt(page), limit: parseInt(limit) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取巡检关联的流水线失败用例（按环境IP+巡检时间范围过滤）
// 返回与"测试套-失败分析"一致的结构，仅过滤当前环境在巡检时间范围内执行过的流水线失败用例
router.get('/api/ops/inspections/:id/pipeline-failures', async (req, res) => {
  try {
    const { id } = req.params;

    // 1. 获取巡检基本信息（env_ip / start_time / end_time / inspect_end_date）
    const [inspectionRows] = await pool.query(
      `SELECT id, env_ip, env_type, start_time, end_time, inspect_end_date, create_time FROM ${productScope.rows('inspection_result')} WHERE id = ?`,
      [id]
    );
    if (inspectionRows.length === 0) {
      return res.json({ data: [], total: 0, inspection: null });
    }
    const inspection = inspectionRows[0];
    const envIp = inspection.env_ip;

    // 巡检时间范围：
    // - startTime = 巡检开始时间
    // - endTime = 巡检结束日期（inspect_end_date 优先；end_time 已被 NOW() 覆盖为完成时间戳，不能用）
    //   两者都缺失时回退到 create_time
    const startTime = inspection.start_time || inspection.create_time;
    const endTime = inspection.inspect_end_date || inspection.end_time || inspection.create_time;
    if (!envIp || !startTime || !endTime) {
      return res.json({ data: [], total: 0, inspection });
    }

    // 2. 查询时间范围内该环境失败的 case_result，按用例聚合得到本次失败次数
    //    （pipeline_config.env_ips 经常为空，不能用作过滤；改用 case_result.env_info 直接匹配）
    //    endTime 为日期字符串（如 "2026-08-02"），等价于 0:00:00，即半开区间，仅含 start_time <= endTime 0:00 的记录
    //    若 end_time 是完成时间戳（旧记录兼容），则可能多包含几小时，但不会多包含整个次日
    const [caseResultRows] = await pool.query(
      `SELECT pipeline_id, real_case_name, case_name, failure_reason,
              COUNT(*) AS range_fail_count, MAX(start_time) AS range_last_occurrence
       FROM ${productScope.rows('case_result')}
       WHERE env_info = ?
         AND start_time >= ? AND start_time <= ?
         AND status IN ('fail', 'failed', 'error', 'Failed', 'Error')
       GROUP BY pipeline_id, real_case_name, case_name, failure_reason`,
      [envIp, startTime, endTime]
    );

    if (caseResultRows.length === 0) {
      return res.json({ data: [], total: 0, inspection });
    }

    // 3. 取这些用例关联的 pipeline_id，用于查询流水线名和 case_failure 详情
    const pipelineIds = [...new Set(caseResultRows.map(r => r.pipeline_id).filter(Boolean))];

    // 查流水线名：先查 pipeline_config（前端常用名），缺失时回退到 pipeline_info
    let pipelineNameMap = new Map();
    if (pipelineIds.length > 0) {
      const [pcRows] = await pool.query(
        `SELECT pipeline_id, pipeline_name FROM ${productScope.rows('pipeline_config')} WHERE pipeline_id IN (?)`,
        [pipelineIds]
      ).catch(() => [[]]);
      for (const p of pcRows) pipelineNameMap.set(p.pipeline_id, p.pipeline_name);
      const missingIds = pipelineIds.filter(pid => !pipelineNameMap.has(pid));
      if (missingIds.length > 0) {
        const [piRows] = await pool.query(
          `SELECT pipeline_id, name as pipeline_name FROM ${productScope.rows('pipeline_info')} WHERE pipeline_id IN (?)`,
          [missingIds]
        ).catch(() => [[]]);
        for (const p of piRows) {
          if (!pipelineNameMap.has(p.pipeline_id)) pipelineNameMap.set(p.pipeline_id, p.pipeline_name);
        }
      }
    }

    // 4. 关联 case_failure 表获取失败分类/处理结果等字段
    let caseFailureMap = new Map();
    if (pipelineIds.length > 0) {
      const [cfRows] = await pool.query(
        `SELECT id, pipeline_id, case_name, real_case_name, failure_reason,
                failure_type, process_status, test_result, handle_result,
                result_desc, issue_url, failure_count, last_occurrence
         FROM ${productScope.rows('case_failure')}
         WHERE pipeline_id IN (?)`,
        [pipelineIds]
      );
      for (const cf of cfRows) {
        const names = new Set([cf.real_case_name, cf.case_name].filter(Boolean));
        for (const name of names) {
          const key = `${cf.pipeline_id}|${name}|${cf.failure_reason}`;
          if (!caseFailureMap.has(key)) caseFailureMap.set(key, cf);
        }
      }
    }

    // 5. 组装结果（与 /api/failures/all 字段对齐）
    const data = caseResultRows.map((r, idx) => {
      const key = `${r.pipeline_id}|${r.real_case_name || r.case_name}|${r.failure_reason}`;
      const cf = caseFailureMap.get(key) || {};
      return {
        id: cf.id || `tmp-${idx}`,
        pipeline_id: r.pipeline_id,
        pipeline_name: pipelineNameMap.get(r.pipeline_id) || '-',
        case_name: r.case_name,
        real_case_name: r.real_case_name || r.case_name,
        failure_reason: r.failure_reason,
        // 巡检时间范围内的失败次数
        failure_count: r.range_fail_count,
        total_failure_count: cf.failure_count || r.range_fail_count,
        last_occurrence: r.range_last_occurrence,
        test_result: cf.test_result || 'auto_failed',
        handle_result: cf.handle_result || cf.process_status || 'unhandle',
        failure_type: cf.failure_type || '待确认',
        process_status: cf.process_status || '待确认',
        result_desc: cf.result_desc || '',
        issue_url: cf.issue_url || '',
        _inspection_range_count: r.range_fail_count
      };
    });

    res.json({ data, total: data.length, inspection });
  } catch (error) {
    log.error('[ops] 获取巡检流水线失败用例失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 触发 AI 失败分析（按 signature 分组分析，结果写入 case_failure_ai_analysis 表）
router.post('/api/ops/inspections/:id/analyze-failures', async (req, res) => {
  try {
    const inspectionId = parseInt(req.params.id, 10);
    if (!Number.isInteger(inspectionId) || inspectionId <= 0) {
      return res.status(400).json({ error: '巡检 ID 无效' });
    }
    const force = req.body && req.body.force === true;
    const result = await aiFailureAnalysis.analyzeInspectionFailures(inspectionId, { force });
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    res.json(result);
  } catch (error) {
    log.error('[ops] AI 失败分析失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 获取 AI 失败分析结果列表
router.get('/api/ops/inspections/:id/ai-analysis', async (req, res) => {
  try {
    const inspectionId = parseInt(req.params.id, 10);
    if (!Number.isInteger(inspectionId) || inspectionId <= 0) {
      return res.status(400).json({ error: '巡检 ID 无效' });
    }
    const [rows] = await pool.query(
      `SELECT id, pipeline_id, signature, inspection_id, failure_count, case_name, failure_reason,
              test_repo, test_branch, test_file, test_method, last_step_line, last_step_desc,
              error_type, suspected_root_cause, fix_commit, fix_commit_message, fix_author, fix_date,
              fix_status, llm_raw_response, analysis_status, error_msg, analysis_time, updated_at
       FROM case_failure_ai_analysis
       WHERE inspection_id = ?
       ORDER BY failure_count DESC, analysis_time DESC`,
      [inspectionId]
    );
    res.json({ data: rows, total: rows.length });
  } catch (error) {
    log.error('[ops] 获取 AI 分析结果失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 获取 AI 失败分析当前运行状态（用于退出后回来查看是否还在跑）
router.get('/api/ops/inspections/:id/analyze-status', async (req, res) => {
  try {
    const inspectionId = parseInt(req.params.id, 10);
    if (!Number.isInteger(inspectionId) || inspectionId <= 0) {
      return res.status(400).json({ error: '巡检 ID 无效' });
    }
    const running = aiFailureAnalysis.getRunningStatus(inspectionId);
    res.json({ running: !!running, progress: running });
  } catch (error) {
    log.error('[ops] 获取 AI 分析运行状态失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 确认巡检记录
router.post('/api/ops/inspections/:id/confirm', async (req, res) => {
  try {
    const { id } = req.params;
    const { username } = req.body;

    if (!username) {
      return res.status(400).json({ error: '缺少用户名' });
    }

    // 检查巡检记录是否存在
    const [rows] = await pool.query(`SELECT * FROM ${productScope.rows('inspection_result')} WHERE id = ?`, [id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: '巡检记录不存在' });
    }

    // 更新确认状态
    await pool.query(
      `UPDATE inspection_result SET confirmed = 1, confirmed_by = ?, confirmed_time = NOW() WHERE id = ?`,
      [username, id]
    );

    res.json({ success: true, message: '确认成功' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 开始巡检 ====================
router.post('/api/ops/inspection', async (req, res) => {
  try {
    const { env_ip, env_type = 'hci', start_date, end_date, user, ssh_user, password, port, items } = req.body;

    if (!env_ip) {
      return res.status(400).json({ error: '请选择环境IP' });
    }

    // 默认时间范围：昨天到今天
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    const startTime = start_date || formatLocalDate(yesterday);
    const endTime = end_date || formatLocalDate(today);
    const portValue = port || 22;

    // 确定要执行的巡检项
    let inspectionItems = [];
    if (items && items.length > 0) {
      // 用户指定的巡检项
      const [itemTypes] = await pool.query(
        'SELECT * FROM inspection_item_types WHERE code IN (?) AND enabled = 1',
        [items]
      );
      inspectionItems = itemTypes;
    } else {
      // 默认巡检项（操作日志和告警日志）
      const [itemTypes] = await pool.query(
        'SELECT * FROM inspection_item_types WHERE is_default = 1 AND enabled = 1 ORDER BY sort_order'
      );
      inspectionItems = itemTypes;
    }

    // 创建巡检记录
    // inspect_end_date 保留原始巡检结束日期（endTime），避免 end_time 被 NOW() 覆盖后丢失
    const [result] = await pool.query(
      `INSERT INTO inspection_result (env_ip, env_type, start_time, end_time, inspect_end_date, status, inspector)
       VALUES (?, ?, ?, ?, ?, 'running', ?)`,
      [env_ip, env_type, startTime, endTime, endTime, user || 'admin']
    );
    const inspectionId = result.insertId;

    // 创建巡检项记录
    for (const itemType of inspectionItems) {
      await pool.query(
        `INSERT INTO inspection_items (inspection_id, item_type_id, item_code, status)
         VALUES (?, ?, ?, 'pending')`,
        [inspectionId, itemType.id, itemType.code]
      );
    }

    // 获取数据库配置并构建命令参数
    const dbConfig = config.getDatabaseConfig();

    // 构建命令
    // 从 products.yaml 读取产品类型对应的前台用户名和 SSH 用户名
    // HCI 环境：通过 wget HCI 前台登录页探测是否涉密（HTML 含 'Sangfor Infosecurity sCloud'），
    // 是涉密则使用 hci_sec 配置（front_user=sysadmin、ssh_user=root），否则 hci（admin/root）
    // SCP 环境：直接走 scp 配置
    let envTypeLower = (env_type || 'hci').toLowerCase();
    if (envTypeLower === 'hci' || envTypeLower === 'hci_sec') {
      try {
        const isSec = await detectHciSec(env_ip);
        envTypeLower = isSec ? 'hci_sec' : 'hci';
        log.info(`[巡检] HCI 前台涉密探测: IP=${env_ip} → ${isSec ? '涉密(hci_sec)' : '普通(hci)'}`);
      } catch (e) {
        log.warn(`[巡检] HCI 前台探测失败，回退到 ${envTypeLower === 'hci_sec' ? 'hci_sec(按env_type)' : 'hci'}:`, e.message);
      }
    }
    const productConfig = config.loadProductsConfig()[envTypeLower] || config.loadProductsConfig().hci;
    const frontUser = productConfig.front_user || 'admin';
    const sshUser = ssh_user || productConfig.ssh_user || 'root';

    // 构建要执行的巡检项代码列表
    const itemCodes = inspectionItems.map(item => item.code);

    log.info(`[巡检] 开始巡检 ID=${inspectionId}, IP=${env_ip}:${portValue}, 类型=${env_type}, 前台用户=${frontUser}, SSH用户=${sshUser}, 巡检项=${itemCodes.join(',')}`);

    // 异步执行巡检
    executeInspection({
      type: envTypeLower,
      ip: env_ip,
      user: frontUser,
      password: password || 'admin',
      start: startTime,
      end: endTime,
      inspection_id: inspectionId,
      items: inspectionItems,  // 传递完整的巡检项对象，包含 type, script_path 等信息
      dbConfig: {
        host: dbConfig.host,
        port: dbConfig.port || 3306,
        user: dbConfig.user,
        password: dbConfig.password || '',
        database: dbConfig.database
      }
    })
      .then(async (result) => {
        log.info(`[巡检] ID=${inspectionId} 完成, result:`, JSON.stringify(result.stats));

        if (!result.success || result.stats.login_failed) {
          // 注入登录上下文（前台/SSH 账号密码），便于失败详情页展示，便于排查与复测
          const sshPwdUsed = password ? password + 'sangfornetwork' : '';
          const statsWithContext = {
            ...result.stats,
            login_user: frontUser || '',
            login_password: password || '',
            ssh_user: sshUser || '',
            ssh_password: sshPwdUsed
          };
          const reportJson = JSON.stringify(statsWithContext);
          await pool.query(
            `UPDATE inspection_result SET end_time = NOW(), status = 'failed', report = ? WHERE id = ?`,
            [reportJson, inspectionId]
          );
          // 更新所有巡检项状态为失败
          await pool.query(
            `UPDATE inspection_items SET status = 'failed', error_msg = ? WHERE inspection_id = ?`,
            [reportJson, inspectionId]
          );
          await sendInspectionNotification(env_ip, inspectionId, 'failed', statsWithContext);
          return;
        }

        // 更新内置巡检项的结果
        if (result.stats) {
          // 操作日志检查
          const ulogItem = inspectionItems.find(item => item.code === 'operation_log');
          if (ulogItem) {
            const failCount = result.stats.fail_ulog || 0;
            const timeoutCount = result.stats.timeout_ulog || 0;
            const ulogFetchError = result.stats.ulog_fetch_error;
            if (ulogFetchError) {
              // API 调不通（socket hang up / 请求超时 / 网络异常）：标记为 failed 并写 error_msg
              await pool.query(
                `UPDATE inspection_items SET status = 'failed', result_count = 0, result_summary = ?, error_msg = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'operation_log'`,
                [`获取失败（API 调不通）`, ulogFetchError, inspectionId]
              );
            } else {
              await pool.query(
                `UPDATE inspection_items SET status = 'completed', result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'operation_log'`,
                [failCount + timeoutCount, `失败${failCount}条，超时${timeoutCount}条`, inspectionId]
              );
            }
          }

          // 告警日志检查
          const alertItem = inspectionItems.find(item => item.code === 'alert_log');
          if (alertItem) {
            const alertCount = result.stats.total_alert || 0;
            const alertFetchError = result.stats.alert_fetch_error;
            if (alertFetchError) {
              await pool.query(
                `UPDATE inspection_items SET status = 'failed', result_count = 0, result_summary = ?, error_msg = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'alert_log'`,
                [`获取失败（API 调不通）`, alertFetchError, inspectionId]
              );
            } else {
              await pool.query(
                `UPDATE inspection_items SET status = 'completed', result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'alert_log'`,
                [alertCount, `发现${alertCount}条告警`, inspectionId]
              );
            }
          }

          // Core文件检查
          const coreItem = inspectionItems.find(item => item.code === 'core_file');
          if (coreItem && result.stats.core_error) {
            // SSH 扫描失败：结果不可信，不能静默当成"无core文件"，标记 failed 并写 error_msg
            await pool.query(
              `UPDATE inspection_items SET status = 'failed', result_count = 0, result_summary = ?, error_msg = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'core_file'`,
              [`获取失败（SSH连接异常）`, result.stats.core_error, inspectionId]
            );
          } else if (coreItem) {
            const allAppCores = result.stats.app_cores || [];
            const allKernelCores = result.stats.kernel_cores || [];

            // 按巡检日期范围过滤core文件（只显示范围内的core）
            const startDate = new Date(startTime + 'T00:00:00');
            const endDate = new Date(endTime + 'T23:59:59');
            const appCores = allAppCores.filter(c => {
              if (!c.file_time) return false;
              const fileTime = new Date(c.file_time);
              return fileTime >= startDate && fileTime <= endDate;
            });
            const kernelCores = allKernelCores.filter(c => {
              if (!c.file_time) return false;
              const fileTime = new Date(c.file_time);
              return fileTime >= startDate && fileTime <= endDate;
            });
            const totalCores = appCores.length + kernelCores.length;

            // 获取采集记录，检查哪些core文件已被采集
            const collectConfig = externalService.collect.loadCollectConfig();
            // 兼容新旧格式：旧=字符串数组，新=对象数组
            const ignorePatterns = (collectConfig?.core_ignore_patterns || []).map(p =>
              typeof p === 'string' ? p : p.pattern
            );

            // 过滤被忽略的core文件
            const ignoredCores = [];
            const activeCores = [];

            for (const core of appCores) {
              const isIgnored = ignorePatterns.some(p => core.file_name?.startsWith(p));
              if (isIgnored) {
                ignoredCores.push(core);
              } else {
                activeCores.push({ ...core, type: 'app' });
              }
            }
            for (const core of kernelCores) {
              activeCores.push({ ...core, type: 'kernel' });
            }

            // 获取该环境当天的采集记录
            const [collectRows] = await pool.query(
              `SELECT collect_core, collect_kernel_core, core_files, download_link FROM ${productScope.rows('env_collect_log')}
               WHERE env_ip = ? AND collect_date = ? AND status = 'success'
               ORDER BY create_time DESC LIMIT 1`,
              [env_ip, formatLocalDate(new Date())]
            );

            // 解析采集记录中的core文件列表
            let collectedCoreFiles = new Set();
            if (collectRows.length > 0 && collectRows[0].core_files) {
              try {
                const coreFilesJson = collectRows[0].core_files;
                const coreFiles = typeof coreFilesJson === 'string' ? JSON.parse(coreFilesJson) : coreFilesJson;
                if (coreFiles.app_core) {
                  for (const files of Object.values(coreFiles.app_core)) {
                    for (const f of files) collectedCoreFiles.add(f);
                  }
                }
                if (coreFiles.kernel_core) {
                  for (const files of Object.values(coreFiles.kernel_core)) {
                    for (const f of files) collectedCoreFiles.add(f);
                  }
                }
              } catch (e) {
                log.warn(`[Core检查] 解析采集记录失败: ${e.message}`);
              }
            }

            // 标记哪些core文件已被采集
            const collectedCores = [];
            const uncollectedCores = [];
            for (const core of activeCores) {
              if (collectedCoreFiles.has(core.file_name)) {
                collectedCores.push(core);
              } else {
                uncollectedCores.push(core);
              }
            }

            let summary = '';
            if (totalCores === 0) {
              summary = '无core文件';
            } else {
              const parts = [];
              parts.push(`应用core: ${appCores.length}个`);
              if (kernelCores.length > 0) parts.push(`内核core: ${kernelCores.length}个`);
              if (ignoredCores.length > 0) parts.push(`已忽略: ${ignoredCores.length}个`);
              summary = parts.join(', ');

              // 构建详细文件信息（JSON格式便于前端解析）
              const coreFileDetails = [];

              // 被忽略的文件
              for (const c of ignoredCores) {
                coreFileDetails.push({
                  name: c.file_name,
                  path: c.file_path,
                  hostname: c.hostname || 'unknown',
                  time: c.file_time || null,
                  size: c.file_size || 0,
                  status: 'ignored'
                });
              }

              // 未采集的文件
              for (const c of uncollectedCores) {
                coreFileDetails.push({
                  name: c.file_name,
                  path: c.file_path,
                  hostname: c.hostname || 'unknown',
                  time: c.file_time || null,
                  size: c.file_size || 0,
                  status: 'uncollected'
                });
              }

              // 已采集的文件
              for (const c of collectedCores) {
                coreFileDetails.push({
                  name: c.file_name,
                  path: c.file_path,
                  hostname: c.hostname || 'unknown',
                  time: c.file_time || null,
                  size: c.file_size || 0,
                  status: 'collected'
                });
              }

              summary += `\n__CORE_FILES_JSON__:${JSON.stringify(coreFileDetails)}`;
            }

            await pool.query(
              `UPDATE inspection_items SET status = ?, result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'core_file'`,
              [uncollectedCores.length > 0 ? 'warning' : 'completed', totalCores, summary, inspectionId]
            );
          }

          // 横幅告警检查
          const bannerItem = inspectionItems.find(item => item.code === 'banner_alert');
          if (bannerItem) {
            const banners = result.stats.banners || [];
            const ignoredCount = result.stats.banner_ignored || 0;
            const activeCount = banners.length - ignoredCount;

            // 将 banner 数据序列化为 JSON 存储在 result_summary 中
            const bannerSummary = JSON.stringify({
              banners: banners,
              ignored_count: ignoredCount,
              active_count: activeCount
            });

            await pool.query(
              `UPDATE inspection_items SET status = ?, result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'banner_alert'`,
              [activeCount > 0 ? 'warning' : 'completed', banners.length, bannerSummary, inspectionId]
            );
            log.info(`[巡检] 横幅告警 ID=${inspectionId}: 总数=${banners.length}, 忽略=${ignoredCount}, 有效=${activeCount}`);
          }
        }

        // 更新脚本巡检项的结果
        if (result.script_results && result.script_results.length > 0) {
          for (const sr of result.script_results) {
            const scriptItem = inspectionItems.find(item => item.code === sr.code);
            if (scriptItem) {
              await pool.query(
                `UPDATE inspection_items SET status = ?, result_count = ?, result_summary = ?, error_msg = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = ?`,
                [sr.success ? 'completed' : 'failed', sr.count || 0, sr.summary || '', sr.error || '', inspectionId, sr.code]
              );
            }
          }
        }

        // 发送巡检完成通知
        await sendInspectionNotification(env_ip, inspectionId, 'completed', result.stats);
      })
      .catch(async (err) => {
        log.error(`[巡检] ID=${inspectionId} 失败:`, err.message);
        await pool.query(
          `UPDATE inspection_result SET end_time = NOW(), status = 'failed', report = ? WHERE id = ?`,
          [err.message, inspectionId]
        );
        // 更新所有巡检项状态为失败
        await pool.query(
          `UPDATE inspection_items SET status = 'failed', error_msg = ? WHERE inspection_id = ?`,
          [err.message, inspectionId]
        );

        // 发送巡检失败通知
        await sendInspectionNotification(env_ip, inspectionId, 'failed', {});
      });

    res.json({
      success: true,
      message: '巡检已启动',
      inspection_id: inspectionId,
      env_ip,
      env_type,
      start_time: startTime,
      end_time: endTime,
      items: itemCodes
    });
  } catch (error) {
    log.error('[巡检] 执行失败:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 巡检日志详情 ====================
router.get('/api/ops/logs/:log_id', async (req, res) => {
  try {
    const logId = req.params.log_id;

    // 先获取日志记录
    const inspectionLog = await externalService.opsDb.getInspectionLogById(logId);
    if (!inspectionLog) {
      return res.status(404).json({ error: '日志记录不存在' });
    }

    // 通过日志的 inspection_id 获取巡检记录（用于获取采集链接）
    const inspection = await externalService.opsDb.getInspection(inspectionLog.inspection_id);

    // 查询采集日志链接
    let collectLinks = [];
    // 使用 inspect_end_date 保留原始巡检结束日期（避免 end_time 被 NOW() 覆盖后误算采集范围）
    const logInspectEndDate = inspection && (inspection.inspect_end_date || inspection.end_time);
    if (inspection && inspection.start_time && logInspectEndDate) {
      // 提取 YYYY-MM-DD 字符串进行日期比较（避免 timezone 问题）
      const startDateStr = formatLocalDate(new Date(inspection.start_time));
      const endDateStr = typeof logInspectEndDate === 'string'
        ? String(logInspectEndDate).slice(0, 10)
        : formatLocalDate(new Date(logInspectEndDate));

      // 生成日期范围内的所有日期（半开区间，endDate 当天不含）
      // 例：start=8.1, inspect_end_date=8.2 → 仅 [8.1]（巡检 8.1 一整天，1 个采集文件）
      //     start=8.1, inspect_end_date=8.3 → [8.1, 8.2]（跨 2 天，2 个采集文件）
      const dates = [];
      const startParts = startDateStr.split('-').map(Number);
      const endParts = endDateStr.split('-').map(Number);
      const cur = new Date(startParts[0], startParts[1] - 1, startParts[2]);
      const end = new Date(endParts[0], endParts[1] - 1, endParts[2]);
      while (cur < end) {
        dates.push(formatLocalDate(cur));
        cur.setDate(cur.getDate() + 1);
      }

      for (const date of dates) {
        const collectLog = await externalService.opsDb.getCollectLog(inspection.env_ip, date);
        if (collectLog) {
          collectLinks.push({ date, link: collectLog.download_link });
        }
      }
    }

    // 查询相似的历史日志（相同日志类型和描述，且已关联issue）
    let similarLogs = [];
    if (inspectionLog.type || inspectionLog.description) {
      const similarCondition = buildSimilarLogCondition(inspectionLog);
      if (similarCondition) {
        const [similarRows] = await pool.query(
          `SELECT id, inspection_id, log_type, type, description, action, alarm_name,
                  status, state, issue_url, create_time, hostname
           FROM ${productScope.rows('inspection_log')}
           WHERE ${similarCondition.condition}
             AND id != ?
             AND issue_url IS NOT NULL
             AND issue_url != ''
           ORDER BY create_time DESC
           LIMIT 10`,
          [...similarCondition.params, logId]
        );
        similarLogs = similarRows;
      }
    }

    // 返回日志对象，附加 collect_links 和 similar_logs
    // 对历史 td_template 兼容：如果没有 SSH_INFO，动态注入（用本环境的 SSH 凭证）
    let enrichedTdTemplate = inspectionLog.td_template || '';
    if (enrichedTdTemplate && inspection && inspection.env_ip && !/SSH_INFO/.test(enrichedTdTemplate)) {
      try {
        const sshInfo = await hardwareDb.getClusterAuthInfo(inspection.env_ip);
        if (sshInfo && sshInfo.ssh_user && sshInfo.password) {
          const port = sshInfo.ssh_port || 22;
          // SSH_INFO 里的 IP 优先取 td_template 已有 IP（节点 IP），提取不到则用 env_ip
          // 1) "### 2.3" 段下一行（HCI/SCP ulog/alert 模板）
          // 2) "### 环境基础信息" 段下一行（操作日志类型模板）
          const section23Match = enrichedTdTemplate.match(/### 2\.3[^\n]*\n([^\n]*)/);
          const envBasicMatch = enrichedTdTemplate.match(/### 环境基础信息[^\n]*\n([^\n]*)/);
          const existingIp = (section23Match ? section23Match[1].trim() : '')
            || (envBasicMatch ? envBasicMatch[1].trim() : '');
          const sshIp = existingIp || inspection.env_ip;
          // SSH 密码补 sangfornetwork 后缀（HCI/SCP 通用规则，与 inspection_service.js / experience.js 一致）
          const rawPwd = sshInfo.password || '';
          const sshPwd = rawPwd.includes('sangfornetwork') ? rawPwd : `${rawPwd}sangfornetwork`;
          const sshBlock = `\n\n[SSH_INFO]\nIP: ${sshIp}\nPORT: ${port}\nUSER: ${sshInfo.ssh_user}\nPASSWORD: ${sshPwd}\n[/SSH_INFO]`;

          // 优先在 "### 2.3" 段末尾追加（下一个 ### 之前）
          const section23Regex = /(### 2\.3[^\n]*\n[\s\S]*?)(?=\n### |\n## |$)/;
          // 其次在 "### 环境基础信息" 段末尾追加
          const envBasicRegex = /(### 环境基础信息[^\n]*\n[\s\S]*?)(?=\n### |\n## |$)/;
          // 最后兜底：在 "## 环境信息" 段末尾追加
          const envInfoRegex = /(## 环境信息[\s\S]*?)(?=\n## |$)/;

          if (section23Regex.test(enrichedTdTemplate)) {
            enrichedTdTemplate = enrichedTdTemplate.replace(section23Regex, `$1${sshBlock}`);
          } else if (envBasicRegex.test(enrichedTdTemplate)) {
            enrichedTdTemplate = enrichedTdTemplate.replace(envBasicRegex, `$1${sshBlock}`);
          } else if (envInfoRegex.test(enrichedTdTemplate)) {
            enrichedTdTemplate = enrichedTdTemplate.replace(envInfoRegex, `$1${sshBlock}`);
          } else {
            // 都不匹配，追加到末尾
            enrichedTdTemplate = enrichedTdTemplate + '\n\n' + sshBlock;
          }
        }
      } catch (e) {
        log.error('[ops] 注入 SSH_INFO 失败:', e.message);
      }
    }

    res.json({ ...inspectionLog, td_template: enrichedTdTemplate, collect_links: collectLinks, similar_logs: similarLogs });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

/**
 * 构建相似日志查询条件
 * 根据日志类型确定匹配字段
 */
function buildSimilarLogCondition(log) {
  const logType = log.log_type;
  const params = [];
  let conditions = [];

  // 基本条件：日志类型相同
  conditions.push('log_type = ?');
  params.push(logType);

  // 根据日志类型添加匹配条件
  if (logType === 'hci_ulog' || logType === 'hci_alert') {
    // HCI日志：匹配type和description
    if (log.type) {
      conditions.push('type = ?');
      params.push(log.type);
    }
    if (log.description) {
      // 描述模糊匹配（去除首尾空格，匹配前100个字符）
      const descKey = log.description.trim().substring(0, 100);
      if (descKey.length >= 10) {
        conditions.push('description LIKE ?');
        params.push(`${descKey}%`);
      }
    }
  } else if (logType === 'scp_ulog') {
    // SCP操作日志：匹配action和description
    if (log.action) {
      conditions.push('action = ?');
      params.push(log.action);
    }
    if (log.description) {
      const descKey = log.description.trim().substring(0, 100);
      if (descKey.length >= 10) {
        conditions.push('description LIKE ?');
        params.push(`${descKey}%`);
      }
    }
  } else if (logType === 'scp_alert') {
    // SCP告警日志：匹配alarm_name和description
    if (log.alarm_name) {
      conditions.push('alarm_name = ?');
      params.push(log.alarm_name);
    }
    if (log.description) {
      const descKey = log.description.trim().substring(0, 100);
      if (descKey.length >= 10) {
        conditions.push('description LIKE ?');
        params.push(`${descKey}%`);
      }
    }
  }

  if (conditions.length === 1) {
    // 只有日志类型条件，不足以判断相似
    return null;
  }

  return {
    condition: conditions.join(' AND '),
    params: params
  };
}

// ==================== 创建日志关联的GitLab Issue ====================

// 获取默认仓库（根据日志类型或产品类型）
router.get('/api/ops/logs/:log_id/default-repo', async (req, res) => {
  try {
    const logId = req.params.log_id;

    // 获取日志信息
    const inspectionLog = await externalService.opsDb.getInspectionLogById(logId);
    if (!inspectionLog) {
      return res.status(404).json({ error: '日志记录不存在' });
    }

    // 获取巡检记录以获取环境IP
    const inspection = await externalService.opsDb.getInspection(inspectionLog.inspection_id);
    if (!inspection) {
      return res.status(404).json({ error: '巡检记录不存在' });
    }

    // 获取环境的产品类型
    const authInfo = await externalService.hardwareDb.getClusterAuthInfo(inspection.env_ip);

    // 构建匹配条件
    const context = {
      product_type: authInfo.productType,
      log_type: inspectionLog.log_type,
      env_ip: inspection.env_ip
    };

    // 获取默认仓库
    const defaultRepo = config.getDefaultIssueRepo(context);

    res.json({
      default_repo: defaultRepo,
      context: context
    });
  } catch (error) {
    log.error('[GitLab] 获取默认仓库失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// 获取GitLab配置（仓库列表）
router.get('/api/ops/gitlab/config', async (req, res) => {
  try {
    const gitlabConfig = config.loadGitlabConfig();
    res.json({
      issue_repos: gitlabConfig.issue_repos || [],
      default_gitlab: gitlabConfig.gitlab || {}
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.post('/api/ops/logs/:log_id/issue', async (req, res) => {
  try {
    const logId = req.params.log_id;
    const { baseUrl, project, title, assignee, labels, description, token } = req.body;

    log.info('[GitLab] 创建日志Issue请求:', { logId, title, baseUrl, project });

    // 调用共享的创建Issue函数
    const result = await env.createGitLabIssue({
      title, description, baseUrl, project, token, assignee, labels
    });

    // 更新日志记录的 issue_url
    await pool.query('UPDATE inspection_log SET issue_url = ? WHERE id = ?', [result.issue_url, logId]);

    res.json(result);
  } catch (error) {
    log.error('[GitLab] 创建Issue失败:', error.message);
    res.status(error.status || 500).json({ error: error.message, details: error.details });
  }
});

// ==================== 更新日志信息 ====================
router.put('/api/ops/logs/:log_id', async (req, res) => {
  try {
    const logId = req.params.log_id;
    const { issue_url } = req.body;

    if (issue_url !== undefined) {
      await pool.query('UPDATE inspection_log SET issue_url = ? WHERE id = ?', [issue_url, logId]);
    }

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 定时采集配置 ====================

// 获取环境采集配置
router.get('/api/collect/env-config', async (req, res) => {
  try {
    const envRows = await externalService.opsDb.getEnvironments();

    // 从 hardware_db 获取版本和状态（限流避免连接池耗尽）
    // SINGLE 环境的 cluster_ip 即 manage_ip，hardware_db 已支持按 manage_ip 反查
    const enrichedEnvs = await mapWithConcurrency(envRows, async (env) => {
      const isSingle = env.env_type === 'SINGLE';
      let authInfo = { productType: '', ssh_user: '', ssh_port: null, password: null };

      if (env.cluster_ip) {
        authInfo = await externalService.hardwareDb.getClusterAuthInfo(env.cluster_ip);
      }

      // 查询最近的采集状态（单节点用 env_key 兜底，但 env_collect_log.env_ip 仍是 cluster_ip，单节点不会有记录）
      const envIdentifier = env.cluster_ip || env.env_key;
      const [collectLogs] = await pool.query(
        `SELECT status, error_msg, collect_date FROM ${productScope.rows('env_collect_log')}
         WHERE env_ip = ?
         ORDER BY id DESC LIMIT 1`,
        [envIdentifier]
      );

      const lastCollect = collectLogs[0] || {};

      // 从 env_info.product_version 读取版本（已由定时任务从 hardware_db 同步）
      let clusterVersion = env.product_version || '-';
      const statusMap = { 'idle': '空闲', 'busy': '使用中', 'warning': '异常' };
      let envStatus = '-';
      if (!isSingle && env.cluster_ip && authInfo.productType !== 'scp') {
        const cluster = await externalService.hardwareDb.getClusterInfo(env.cluster_ip);
        envStatus = statusMap[cluster?.cluster_status] || '-';
      }

      return {
        env_key: env.env_key,
        env_type: env.env_type || (isSingle ? 'SINGLE' : 'CLUSTER'),
        env_ip: env.cluster_ip || env.env_key,
        cluster_ip: env.cluster_ip || null,
        version: clusterVersion,
        status: envStatus,
        collect_enabled: env.collect_enabled || 0,
        inspect_enabled: env.inspect_enabled || 0,
        notify_enabled: env.notify_enabled || 0,
        testclaw_stability_enabled: env.testclaw_stability_enabled || 0,
        testclaw_reliability_enabled: env.testclaw_reliability_enabled || 0,
        csc_stability_enabled: env.csc_stability_enabled || 0,
        csc_reliability_enabled: env.csc_reliability_enabled || 0,
        csc_codex_stability_enabled: env.csc_codex_stability_enabled || 0,
        csc_codex_reliability_enabled: env.csc_codex_reliability_enabled || 0,
        product_type: authInfo.productType,
        ssh_user: authInfo.ssh_user,
        ssh_port: authInfo.ssh_port,
        password: authInfo.password || null,
        collect_error: authInfo.password ? null : '密码获取失败',
        last_collect_status: lastCollect.status || null,
        last_collect_error: lastCollect.error_msg || null
      };
    }, 3);

    res.json({ data: enrichedEnvs });
  } catch (error) {
    log.error('[采集配置] 查询失败:', error);
    res.status(500).json({ error: error.message });
  }
});

// 保存环境采集配置
router.post('/api/collect/env-config', async (req, res) => {
  try {
    const { configs } = req.body;
    if (!configs || !Array.isArray(configs)) {
      return res.status(400).json({ error: '无效的配置数据' });
    }

    const updated = await externalService.opsDb.batchUpdateCollectConfig(configs);

    // 仅对"本次被启用自动巡检"的环境逐个触发巡检，不再全量扫 inspect_enabled=1 的所有环境
    // 否则用户切换 A 环境的开关，会把今天尚未成功巡检的 B 环境也一起拉去巡检
    const enabledConfigs = configs.filter(c => c.inspect_enabled === 1);
    if (enabledConfigs.length > 0) {
      const today = formatLocalDate(new Date());
      const yesterday = new Date();
      yesterday.setDate(yesterday.getDate() - 1);
      const yesterdayStr = formatLocalDate(yesterday);

      // configs 里要么给 env_ip（即 cluster_ip），要么给 env_key（如 single-10127 / cluster-198.51.100.99）
      // env_key 形如 "cluster-<ip>"，需查 env_info 拿到真实 cluster_ip
      const needLookup = enabledConfigs.filter(c => !c.env_ip && c.env_key);
      let envKeyToIp = {};
      if (needLookup.length > 0) {
        const keys = needLookup.map(c => c.env_key);
        const [rows] = await pool.query(
          `SELECT env_key, cluster_ip FROM ${productScope.rows('env_info')} WHERE env_key IN (?) AND cluster_ip IS NOT NULL`,
          [keys]
        );
        for (const r of rows) envKeyToIp[r.env_key] = r.cluster_ip;
      }

      for (const c of enabledConfigs) {
        const envIp = c.env_ip || envKeyToIp[c.env_key];
        if (!envIp) {
          log.warn(`[配置变更巡检] 未找到环境 ${c.env_key || c.env_ip} 的 cluster_ip，跳过`);
          continue;
        }

        // 已有 completed 巡检记录的环境跳过，避免重复巡检
        const [existing] = await pool.query(
          `SELECT id, status FROM ${productScope.rows('inspection_result')} WHERE env_ip = ? AND DATE(create_time) = ? ORDER BY id DESC LIMIT 1`,
          [envIp, today]
        );
        if (existing.length > 0 && existing[0].status === 'completed') {
          log.info(`[配置变更巡检] 环境 ${envIp} 今日已有成功的巡检记录，跳过`);
          continue;
        }
        if (existing.length > 0 && existing[0].status === 'running') {
          log.info(`[配置变更巡检] 环境 ${envIp} 存在巡检中任务，跳过`);
          continue;
        }

        triggerInspectForEnv(envIp, yesterdayStr, today).catch(err => {
          log.error(`[配置变更巡检] 环境 ${envIp} 触发失败:`, err.message);
        });
      }
    }

    res.json({ success: true, updated });
  } catch (error) {
    log.error('[采集配置] 保存失败:', error);
    res.status(500).json({ error: error.message });
  }
});

// 获取采集配置文件
router.get('/api/collect/config', async (req, res) => {
  try {
    const config = externalService.collect.loadCollectConfig();
    if (!config) {
      return res.status(404).json({ error: '配置文件不存在' });
    }
    const safeConfig = {
      ...config,
      collect_api: {
        ...config.collect_api,
        token: config.collect_api?.token ? '***已设置***' : '',
        cookie: config.collect_api?.cookie ? '***已设置***' : ''
      }
    };
    res.json({ data: safeConfig });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 更新采集配置文件
router.post('/api/collect/config', async (req, res) => {
  try {
    const newConfig = req.body;
    const currentConfig = externalService.collect.loadCollectConfig() || {};

    const mergedConfig = {
      ...currentConfig,
      ...newConfig,
      collect_api: {
        ...currentConfig.collect_api,
        ...newConfig.collect_api,
        token: newConfig.collect_api?.token || currentConfig.collect_api?.token || '',
        cookie: newConfig.collect_api?.cookie || currentConfig.collect_api?.cookie || ''
      }
    };

    externalService.collect.saveCollectConfig(mergedConfig);
    res.json({ success: true, message: '配置已更新' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取采集日志列表
router.get('/api/collect/logs', async (req, res) => {
  try {
    const rows = await externalService.opsDb.getCollectLogs(req.query);
    res.json({ data: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取所有采集记录（支持按环境过滤）
router.get('/api/collect/all-logs', async (req, res) => {
  try {
    const { env_ip, limit } = req.query;
    const filters = { limit: parseInt(limit) || 100 };
    if (env_ip) filters.env_ip = env_ip;
    const rows = await externalService.opsDb.getCollectLogs(filters);
    res.json({ data: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 定时任务配置 ====================

// 获取定时任务配置
router.get('/api/schedule/config', async (req, res) => {
  try {
    const collectConfig = config.loadCollectConfig();
    const inspectConfig = config.loadInspectConfig();
    const pipelineConfig = config.loadPipelineConfig();
    const resourceLeakConfig = config.loadResourceLeakConfig();
    const probeConfig = config.loadProbeConfig();
    const issueSyncConfig = config.loadIssueSyncConfig();
    const scheduleConfig = config.getScheduleConfig();

    const responseData = {
      ...(collectConfig.schedule || {}),
      ...(inspectConfig || {}),
      ...(pipelineConfig || {}),
      ...(resourceLeakConfig || {}),
      ...(probeConfig || {}),
      ...(issueSyncConfig || {})
    };
    res.json({ data: responseData });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 保存定时任务配置
router.post('/api/schedule/config', async (req, res) => {
  try {
    const { collect, inspect, pipeline_sync, resource_leak, env_probe, issue_sync } = req.body;

    const scheduleConfig = {
      collect: {
        enabled: collect?.enabled ?? true,
        cron: collect?.cron || '0 2 * * *',
        description: collect?.description || ''
      },
      inspect: {
        enabled: inspect?.enabled ?? true,
        cron: inspect?.cron || '0 3 * * *',
        description: inspect?.description || ''
      },
      pipeline_sync: {
        enabled: pipeline_sync?.enabled ?? true,
        cron: pipeline_sync?.cron || '0 4 * * *',
        description: pipeline_sync?.description || '',
        sync_rules: pipeline_sync?.sync_rules || config.loadPipelineConfig().pipeline_sync?.sync_rules || []
      },
      resource_leak: {
        enabled: resource_leak?.enabled ?? true,
        cron: resource_leak?.cron || '0 2 * * *',
        days: resource_leak?.days || 7,
        description: resource_leak?.description || ''
      },
      issue_sync: {
        enabled: issue_sync?.enabled ?? true,
        cron: issue_sync?.cron || '0 5 * * *',
        description: issue_sync?.description || ''
      }
    };

    // 环境探活只在页面显式提交时保存，避免旧前端缓存把已有关闭状态改回默认
    if (env_probe) {
      scheduleConfig.env_probe = {
        enabled: env_probe.enabled ?? true,
        cron: env_probe.cron || '0 */1 * * *',
        description: env_probe.description || ''
      };
    }

    const success = config.saveScheduleConfig(scheduleConfig);
    if (success) {
      // 清除缓存，强制下次重新加载
      config.clearCollectConfigCache();
      config.clearInspectConfigCache();
      config.clearMonitorConfigCache();

      log.info(`[定时任务] 配置已更新: 采集=${scheduleConfig.collect.cron}, 巡检=${scheduleConfig.inspect.cron}, 流水线同步=${scheduleConfig.pipeline_sync.cron}, 泄露检测=${scheduleConfig.resource_leak.cron} days=${scheduleConfig.resource_leak.days}, 问题同步=${scheduleConfig.issue_sync.cron}`);

      res.json({
        success: true,
        message: '定时任务配置已保存，将在下次检查周期生效',
        data: scheduleConfig
      });
    } else {
      res.status(500).json({ error: '保存配置失败' });
    }
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 采集任务 ====================

// 触发单个环境采集
router.post('/api/collect/trigger', async (req, res) => {
  try {
    const { env_ip, start_date, end_date } = req.body;

    if (!env_ip) {
      return res.status(400).json({ error: '缺少环境IP' });
    }

    const collectConfig = externalService.collect.loadCollectConfig();
    if (!collectConfig) {
      return res.status(400).json({ error: '采集配置不存在' });
    }

    // 获取环境认证信息
    const authInfo = await externalService.hardwareDb.getClusterAuthInfo(env_ip);
    if (!authInfo.password) {
      return res.status(400).json({ error: '未找到节点密码' });
    }

    // 获取集群所有节点IP
    const collectIps = await externalService.hardwareDb.getClusterNodeIps(env_ip);
    if (!collectIps) {
      return res.status(400).json({ error: '未找到节点IP列表' });
    }

    // 计算日期范围：如果未传入日期则使用配置中的偏移量
    let startDate, endDate;
    if (start_date && end_date) {
      startDate = start_date;
      endDate = end_date;
    } else {
      const collectConfig = externalService.collect.loadCollectConfig();
      const dateOffset = collectConfig?.schedule?.collect_date_offset ?? -1;
      if (typeof dateOffset === 'number') {
        const targetDate = new Date();
        targetDate.setDate(targetDate.getDate() + dateOffset);
        startDate = formatLocalDate(targetDate);
      } else {
        startDate = dateOffset;
      }
      endDate = startDate;
    }

    const dateRange = `${startDate},${endDate}`;

    // 检查是否已有正在运行的采集任务
    const collectCheck = await externalService.opsDb.checkCollectExists(env_ip, startDate);
    if (collectCheck.exists && collectCheck.status === 'running') {
      return res.status(400).json({ error: `日期 ${startDate} 已有正在运行的采集任务，请等待完成后重试` });
    }

    // 检查是否已采集成功（仅检查开始日期）
    if (collectCheck.exists && collectCheck.status === 'success') {
      return res.status(400).json({ error: `日期 ${startDate} 已有成功的采集记录` });
    }

    // 获取环境信息，检查是否有采集日期范围内的core文件
    let specialCollectParams = null;
    let coreInfo = { collect_core: 0, collect_kernel_core: 0 };
    let coreFilesList = null;
    try {
      const envInfo = await externalService.collect.getEnvInfo({
        ip: env_ip,
        password: authInfo.password,
        productType: authInfo.productType
      });
      const coreResult = buildCoreFileCollectParams(envInfo, startDate, endDate);
      if (coreResult) {
        specialCollectParams = coreResult.encoded;
        coreInfo = {
          collect_core: coreResult.hasAppCore ? 1 : 0,
          collect_kernel_core: coreResult.hasKernelCore ? 1 : 0
        };
        coreFilesList = coreResult.files;
      }
    } catch (envInfoErr) {
      const errMsg = envInfoErr.message || String(envInfoErr);
      let friendlyMsg = errMsg;
      if (errMsg.includes('aborted') || errMsg.includes('ECONNABORTED')) {
        friendlyMsg = `连接超时`;
      } else if (errMsg.includes('ECONNREFUSED')) {
        friendlyMsg = `连接被拒绝`;
      } else if (errMsg.includes('ETIMEDOUT')) {
        friendlyMsg = `连接超时`;
      }
      log.warn(`[采集] 环境 ${env_ip} 获取环境信息失败: ${friendlyMsg}，将跳过core文件采集`);
    }

    // 构建采集参数
    const collectParams = externalService.collect.buildCollectParams(
      env_ip,
      authInfo.productType,
      authInfo.password,
      dateRange,
      collectIps,
      specialCollectParams ? { special_collect_params: specialCollectParams } : {}
    );

    // 触发采集
    const result = await externalService.collect.triggerCollect(collectParams);

    // 创建采集记录
    const recordId = await externalService.opsDb.createCollectLog({
      env_ip,
      task_id: result.taskId,
      collect_ips: collectIps,
      collect_log_date_range: dateRange,
      special_collect_ids: collectParams.special_collect_ids,
      collect_date: startDate,
      ...coreInfo,
      core_files: coreFilesList
    });

    // 启动后台轮询
    pollTaskStatus(result.taskId, recordId, env_ip);

    res.json({ success: true, task_id: result.taskId, record_id: recordId, date_range: dateRange });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 触发所有启用环境采集
router.post('/api/collect/trigger-all', async (req, res) => {
  try {
    const collectConfig = externalService.collect.loadCollectConfig();
    if (!collectConfig) {
      return res.status(400).json({ error: '采集配置不存在' });
    }

    const envRows = await externalService.opsDb.getCollectEnabledEnvs();
    if (envRows.length === 0) {
      return res.status(400).json({ error: '没有启用采集的环境' });
    }

    // 从配置读取采集日期偏移量
    const dateOffset = collectConfig?.schedule?.collect_date_offset ?? -1;

    let dateStr;
    if (typeof dateOffset === 'number') {
      const targetDate = new Date();
      targetDate.setDate(targetDate.getDate() + dateOffset);
      dateStr = formatLocalDate(targetDate);
    } else {
      dateStr = dateOffset;
    }
    const dateRange = `${dateStr},${dateStr}`;

    log.info(`[批量采集] 采集日期: ${dateStr}（偏移量: ${dateOffset}），共 ${envRows.length} 个环境`);

    const results = [];

    for (const env of envRows) {
      const collectCheck = await externalService.opsDb.checkCollectExists(env.env_ip, dateStr);

      // 如果已有正在运行的采集任务，跳过
      if (collectCheck.exists && collectCheck.status === 'running') {
        results.push({ env_ip: env.env_ip, status: 'skipped', reason: '已有正在运行的采集任务' });
        continue;
      }

      if (collectCheck.exists && collectCheck.status === 'success') {
        results.push({ env_ip: env.env_ip, status: 'skipped', reason: '已存在成功的采集记录' });
        continue;
      } else if (collectCheck.exists && collectCheck.status !== 'success') {
        log.info(`[批量采集] 环境 ${env.env_ip} 存在失败的采集记录(${collectCheck.status})，将重试采集`);
      }

      const authInfo = await externalService.hardwareDb.getClusterAuthInfo(env.env_ip);
      if (!authInfo.password) {
        results.push({ env_ip: env.env_ip, status: 'skipped', reason: '未找到密码' });
        continue;
      }

      // 获取集群所有节点IP
      const collectIps = await externalService.hardwareDb.getClusterNodeIps(env.env_ip);
      if (!collectIps) {
        results.push({ env_ip: env.env_ip, status: 'skipped', reason: '未找到节点IP' });
        continue;
      }

      // 获取环境信息，检查是否有采集日期范围内的core文件
      let specialCollectParams = null;
      let coreInfo = { collect_core: 0, collect_kernel_core: 0 };
      let coreFilesList = null;
      try {
        const envInfo = await externalService.collect.getEnvInfo({
          ip: env.env_ip,
          password: authInfo.password,
          productType: authInfo.productType
        });
        const coreResult = buildCoreFileCollectParams(envInfo, dateStr, dateStr);
        if (coreResult) {
          specialCollectParams = coreResult.encoded;
          coreInfo = {
            collect_core: coreResult.hasAppCore ? 1 : 0,
            collect_kernel_core: coreResult.hasKernelCore ? 1 : 0
          };
          coreFilesList = coreResult.files;
        }
      } catch (envInfoErr) {
        const errMsg = envInfoErr.message || String(envInfoErr);
        let friendlyMsg = errMsg;
        if (errMsg.includes('aborted') || errMsg.includes('ECONNABORTED')) {
          friendlyMsg = `连接超时`;
        } else if (errMsg.includes('ECONNREFUSED')) {
          friendlyMsg = `连接被拒绝`;
        } else if (errMsg.includes('ETIMEDOUT')) {
          friendlyMsg = `连接超时`;
        }
        log.warn(`[批量采集] 环境 ${env.env_ip} 获取环境信息失败: ${friendlyMsg}`);
      }

      const collectParams = externalService.collect.buildCollectParams(
        env.env_ip,
        authInfo.productType,
        authInfo.password,
        dateRange,
        collectIps,
        specialCollectParams ? { special_collect_params: specialCollectParams } : {}
      );

      try {
        const result = await externalService.collect.triggerCollect(collectParams);
        const recordId = await externalService.opsDb.createCollectLog({
          env_ip: env.env_ip,
          task_id: result.taskId,
          collect_ips: collectIps,
          collect_log_date_range: dateRange,
          special_collect_ids: collectParams.special_collect_ids,
          collect_date: dateStr,
          ...coreInfo,
          core_files: coreFilesList
        });

        pollTaskStatus(result.taskId, recordId, env.env_ip);
        results.push({ env_ip: env.env_ip, status: 'success', task_id: result.taskId });
      } catch (err) {
        // 创建失败记录
        await externalService.opsDb.createCollectLog({
          env_ip: env.env_ip,
          task_id: null,
          collect_ips: collectIps,
          collect_log_date_range: dateRange,
          special_collect_ids: collectParams.special_collect_ids,
          collect_date: dateStr,
          status: 'failed',
          error_msg: err.message
        });
        results.push({ env_ip: env.env_ip, status: 'error', error: err.message });
      }
    }

    res.json({ success: true, results });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 查询采集任务状态
router.get('/api/collect/status/:task_id', async (req, res) => {
  try {
    const taskId = req.params.task_id;
    const [rows] = await pool.query(`SELECT * FROM ${productScope.rows('env_collect_log')} WHERE task_id = ?`, [taskId]);

    if (rows.length === 0) {
      return res.status(404).json({ error: '采集记录不存在' });
    }

    res.json({ data: rows[0] });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 获取环境基础信息（用于确认采集内容）
router.get('/api/collect/env-info', async (req, res) => {
  try {
    const { ip, password, product_type } = req.query;

    if (!ip || !password) {
      return res.status(400).json({ error: '缺少IP或密码参数' });
    }

    const result = await externalService.collect.getEnvInfo({
      ip,
      password,
      productType: product_type || 'hci'
    });

    res.json(result);
  } catch (error) {
    log.error('[环境信息] 获取失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 辅助函数 ====================

/**
 * 后台轮询采集任务状态
 */
async function pollTaskStatus(taskId, recordId, envIp) {
  const maxAttempts = 60;
  let attempts = 0;

  const poll = async () => {
    attempts++;
    try {
      const status = await externalService.collect.getCollectStatus(taskId);

      log.info(`[采集轮询] 任务 ${taskId} (${envIp}) 状态: ${status.status}, 进度: ${status.process}%`);

      if (status.status === 2) {
        await externalService.opsDb.updateCollectStatus(recordId, 'success', {
          process: 100,
          download_link: status.downloadLink
        });
        log.info(`[采集轮询] 任务 ${taskId} (${envIp}) 采集成功，停止轮询`);
        // 即使平台返回成功，也检查采集日志中是否有节点失败
        const errorDetail = await getCollectionLogFromEnv(envIp);
        if (errorDetail && errorDetail.hasError) {
          await sendEnvErrorNotification(envIp, '采集部分失败', errorDetail.summary);
        }
        return; // 采集成功，停止轮询
      } else if (status.status === 3) {
        let errorMsg = status.error || '采集失败';
        // 友好化常见错误
        if (/aborted|ECONNABORTED/i.test(errorMsg)) {
          errorMsg = '采集平台连接超时（采集进程被异常中断）';
        } else if (/ECONNREFUSED/i.test(errorMsg)) {
          errorMsg = '采集平台连接被拒绝（采集服务未启动）';
        } else if (/ETIMEDOUT/i.test(errorMsg)) {
          errorMsg = '采集平台连接超时（网络不可达）';
        }
        // 尝试从环境采集日志获取更详细的失败原因
        const errorDetail = await getCollectionLogFromEnv(envIp);
        if (errorDetail && errorDetail.hasError) {
          errorMsg = errorDetail.summary;
        }
        await externalService.opsDb.updateCollectStatus(recordId, 'failed', {
          error_msg: errorMsg
        });
        // 发送错误通知给维护人
        await sendEnvErrorNotification(envIp, '采集失败', errorMsg);
        log.info(`[采集轮询] 任务 ${taskId} (${envIp}) 采集失败，停止轮询`);
        return; // 采集失败，停止轮询
      } else {
        await externalService.opsDb.updateCollectStatus(recordId, 'running', {
          process: status.process
        });
      }
    } catch (err) {
      log.error(`[采集轮询] 检查任务 ${taskId} 失败:`, err.message);
    }

    if (attempts < maxAttempts) {
      setTimeout(() => {
        poll().catch(err => log.error(`[采集轮询] 递归轮询异常 ${taskId} (${envIp}):`, err.message));
      }, 3 * 60 * 1000);
    } else {
      // 超时分支必须自带兜底：这里在定时器/异步链上，抛错会变成未处理的 Promise 拒绝
      try {
        await externalService.opsDb.updateCollectStatus(recordId, 'failed', {
          error_msg: '轮询超时'
        });
        // 发送错误通知给维护人
        await sendEnvErrorNotification(envIp, '采集超时', '采集任务轮询超时');
        log.info(`[采集轮询] 任务 ${taskId} (${envIp}) 轮询超时，停止轮询`);
      } catch (err) {
        log.error(`[采集轮询] 标记超时失败 ${taskId} (${envIp}):`, err.message);
      }
    }
  };

  poll().catch(err => log.error(`[采集轮询] 启动轮询失败 ${taskId} (${envIp}):`, err.message));
}

/**
 * 每日采集定时任务
 */
async function runDailyCollectTask() {
  try {
    const scheduleConfig = config.loadCollectConfig().schedule?.collect || { enabled: true, cron: '0 2 * * *' };
    if (!scheduleConfig.enabled) {
      return;
    }

    const envRows = await externalService.opsDb.getCollectEnabledEnvs();
    if (envRows.length === 0) {
      log.info('[每日采集] 没有启用采集的环境');
      return;
    }

    // 从配置读取采集日期偏移量
    const collectConfig = externalService.collect.loadCollectConfig();
    const dateOffset = collectConfig?.schedule?.collect_date_offset ?? -1;

    let dateStr;
    if (typeof dateOffset === 'number') {
      const targetDate = new Date();
      targetDate.setDate(targetDate.getDate() + dateOffset);
      dateStr = formatLocalDate(targetDate);
    } else {
      // 如果是具体日期字符串
      dateStr = dateOffset;
    }
    const dateRange = `${dateStr},${dateStr}`;

    log.info(`[每日采集] 开始采集 ${dateStr} 的日志（偏移量: ${dateOffset}），共 ${envRows.length} 个环境...`);

    for (const env of envRows) {
      const collectCheck = await externalService.opsDb.checkCollectExists(env.env_ip, dateStr);

      // 如果已有正在运行的采集任务，跳过
      if (collectCheck.exists && collectCheck.status === 'running') {
        log.info(`[每日采集] 环境 ${env.env_ip} 已有正在运行的采集任务，跳过`);
        continue;
      }

      if (collectCheck.exists && collectCheck.status === 'success') {
        log.info(`[每日采集] 环境 ${env.env_ip} 已有${dateStr}成功的采集记录，跳过`);
        continue;
      } else if (collectCheck.exists && collectCheck.status !== 'success') {
        log.info(`[每日采集] 环境 ${env.env_ip} 存在失败的采集记录(${collectCheck.status})，将重试采集`);
      }

      const authInfo = await externalService.hardwareDb.getClusterAuthInfo(env.env_ip);
      if (!authInfo.password) {
        log.info(`[每日采集] 环境 ${env.env_ip} 未找到密码，跳过`);
        // 发送错误通知给维护人
        await sendEnvErrorNotification(env.env_ip, '密码获取失败', '无法从硬件库获取环境密码');
        continue;
      }

      // 获取集群所有节点IP
      const collectIps = await externalService.hardwareDb.getClusterNodeIps(env.env_ip);
      if (!collectIps) {
        log.info(`[每日采集] 环境 ${env.env_ip} 未找到节点IP，跳过`);
        // 发送错误通知给维护人
        await sendEnvErrorNotification(env.env_ip, '节点信息获取失败', '无法从硬件库获取集群节点IP');
        continue;
      }

      // 获取环境信息，检查是否有采集日期范围内的core文件
      let specialCollectParams = null;
      let coreInfo = { collect_core: 0, collect_kernel_core: 0 };
      let coreFilesList = null;
      try {
        log.info(`[每日采集] 环境 ${env.env_ip} 获取环境信息...`);
        const envInfo = await externalService.collect.getEnvInfo({
          ip: env.env_ip,
          password: authInfo.password,
          productType: authInfo.productType
        });
        log.info(`[每日采集] 环境 ${env.env_ip} 环境信息获取成功，开始构建core文件采集参数...`);
        const coreResult = buildCoreFileCollectParams(envInfo, dateStr, dateStr);
        if (coreResult) {
          specialCollectParams = coreResult.encoded;
          coreInfo = {
            collect_core: coreResult.hasAppCore ? 1 : 0,
            collect_kernel_core: coreResult.hasKernelCore ? 1 : 0
          };
          coreFilesList = coreResult.files;
          log.info(`[每日采集] 环境 ${env.env_ip} 发现采集日期范围内的core文件，将一并采集`);
        } else {
          log.info(`[每日采集] 环境 ${env.env_ip} 没有需要采集的core文件`);
        }
      } catch (envInfoErr) {
        const errMsg = envInfoErr.message || String(envInfoErr);
        let friendlyMsg = errMsg;
        if (errMsg.includes('aborted') || errMsg.includes('ECONNABORTED')) {
          friendlyMsg = `连接超时`;
        } else if (errMsg.includes('ECONNREFUSED')) {
          friendlyMsg = `连接被拒绝`;
        } else if (errMsg.includes('ETIMEDOUT')) {
          friendlyMsg = `连接超时`;
        }
        log.warn(`[每日采集] 环境 ${env.env_ip} 获取环境信息失败: ${friendlyMsg}，将跳过core文件采集`);
      }

      log.info(`[每日采集] 环境 ${env.env_ip} 构建采集参数...`);
      const collectParams = externalService.collect.buildCollectParams(
        env.env_ip,
        authInfo.productType,
        authInfo.password,
        dateRange,
        collectIps,
        specialCollectParams ? { special_collect_params: specialCollectParams } : {}
      );
      log.info(`[每日采集] 环境 ${env.env_ip} 采集参数构建完成，节点数: ${collectIps?.length || 0}`);

      // 采集任务创建的通用函数
      const createCollectTask = async () => {
        log.info(`[每日采集] 环境 ${env.env_ip} 触发采集...`);
        const result = await externalService.collect.triggerCollect(collectParams);
        log.info(`[每日采集] 环境 ${env.env_ip} 采集触发成功，任务ID: ${result.taskId}`);
        const recordId = await externalService.opsDb.createCollectLog({
          env_ip: env.env_ip,
          task_id: result.taskId,
          collect_ips: collectIps,
          collect_log_date_range: dateRange,
          special_collect_ids: collectParams.special_collect_ids || collectParams.spc_collect_specials || '',
          collect_date: dateStr,
          ...coreInfo,
          core_files: coreFilesList
        });
        log.info(`[每日采集] 环境 ${env.env_ip} 采集记录已创建，recordId: ${recordId}`);
        pollTaskStatus(result.taskId, recordId, env.env_ip);
      };

      try {
        await createCollectTask();
      } catch (err) {
        const errorMsg = err.message || '';
        log.error(`[每日采集] 环境 ${env.env_ip} 创建失败: ${errorMsg}`);

        // 只有明确是SSH连接失败时，才尝试开启SSH端口
        // 登录失败（用户名密码错误）不应该触发SSH端口开启
        const isScp = (authInfo.productType || '').toLowerCase() === 'scp';
        const isSshConnectionError = errorMsg.includes('Connection refused') ||
                                      errorMsg.includes('ECONNREFUSED') ||
                                      errorMsg.includes('ssh: connect to host') ||
                                      errorMsg.includes('Network is unreachable') ||
                                      errorMsg.includes('Connection timed out') ||
                                      errorMsg.includes('ETIMEDOUT');

        if (isScp && isSshConnectionError) {
          log.info(`[每日采集] 检测到 SSH 连接失败，尝试开启 SSH 端口...`);
          try {
            const sshResult = await externalService.scp.ensureSshEnabled(
              env.env_ip,
              'admin',
              authInfo.password
            );
            if (!sshResult.wasEnabled) {
              log.info(`[每日采集] SSH 端口已开启，等待 5 秒后重试...`);
              await new Promise(resolve => setTimeout(resolve, 5000));
              await createCollectTask();
              continue;
            } else {
              log.info(`[每日采集] SSH 端口已经是开启状态，连接失败可能是其他原因`);
            }
          } catch (sshErr) {
            log.error(`[每日采集] 开启 SSH 端口失败: ${sshErr.message}`);
          }
        }

        // 创建失败记录，方便在页面上查看
        await externalService.opsDb.createCollectLog({
          env_ip: env.env_ip,
          task_id: null,
          collect_ips: collectIps,
          collect_log_date_range: dateRange,
          special_collect_ids: collectParams.special_collect_ids || collectParams.spc_collect_specials || '',
          collect_date: dateStr,
          status: 'failed',
          error_msg: errorMsg
        });

        // 发送错误通知给维护人
        await sendEnvErrorNotification(env.env_ip, '采集失败', errorMsg);
      }

      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  } catch (error) {
    log.error('[每日采集] 执行失败:', error.message);
  }
}

const lastTaskExecution = {};  // 通用任务执行时间记录
let lastTaskCleanupTime = 0;
const TASK_EXECUTION_CLEANUP_INTERVAL = 2 * 60 * 60 * 1000; // 2小时清理一次

// 清理过期的 lastTaskExecution 记录（保留含当天日期的 key）
function cleanupTaskExecution() {
  const today = formatLocalDate(new Date());
  for (const key of Object.keys(lastTaskExecution)) {
    const val = String(lastTaskExecution[key]);
    if (!val.includes(today)) {
      delete lastTaskExecution[key];
    }
  }
  lastTaskCleanupTime = Date.now();
}

// 定时巡检 cron 缓存，只剩 CSC-Codex 一组开关：
// { [env_ip]: { csc_codex_stability_enabled, csc_codex_reliability_enabled,
//               csc_codex_stability_cron, csc_codex_reliability_cron } }
// 变量名沿用 testclawCronCache 是历史原因；TestClaw / CSC-SSH 两个通道已下线，
// 它们的 *_enabled / *_cron 列不再参与调度（列还在库里，只是没人读）。
let testclawCronCache = null;
let testclawCronCacheTime = 0;
const TC_CRON_CACHE_TTL = 10 * 60 * 1000; // 10分钟兜底刷新
const TC_TASK_TIMEOUT_MINUTES = 90; // 巡检任务超时时间（分钟），pending 超过此时间标记为 failed

function getTestclawDefaultCron() {
  return config.loadTestclawConfig().testclaw.default_cron || '0 3 * * *';
}

async function loadTestClawCronCache() {
  try {
    const [envs] = await pool.query(
      `SELECT cluster_ip,
              csc_codex_stability_enabled, csc_codex_reliability_enabled,
              csc_codex_stability_cron, csc_codex_reliability_cron
       FROM ${productScope.rows('env_info')}
       WHERE csc_codex_stability_enabled = 1 OR csc_codex_reliability_enabled = 1`
    );
    testclawCronCache = {};
    for (const env of envs) {
      testclawCronCache[env.cluster_ip] = {
        csc_codex_stability_enabled: !!env.csc_codex_stability_enabled,
        csc_codex_reliability_enabled: !!env.csc_codex_reliability_enabled,
        csc_codex_stability_cron: env.csc_codex_stability_cron,
        csc_codex_reliability_cron: env.csc_codex_reliability_cron
      };
    }
    testclawCronCacheTime = Date.now();
  } catch (err) {
    log.error('[TestClaw] cron缓存刷新失败:', err?.message || String(err));
    testclawCronCache = null;
  }
}

function refreshTestClawCronCache() {
  testclawCronCache = null;
}

function isTestClawCronCacheStale() {
  return !testclawCronCache || (Date.now() - testclawCronCacheTime) > TC_CRON_CACHE_TTL;
}

/**
 * 解析 cron 表达式并判断当前是否应该执行
 * @param {string} cronExpr - cron 表达式（5位）
 * @param {string} taskKey - 任务唯一标识
 * @returns {boolean} 是否应该执行
 */
function shouldRunCronTask(cronExpr, taskKey) {
  const now = new Date();
  const cronParts = cronExpr.split(' ');

  if (cronParts.length < 2) return false;

  const currentHour = now.getHours();
  const currentMinute = now.getMinutes();

  const cronMinute = cronParts[0];
  const cronHour = cronParts[1];

  let shouldRun = false;
  let executionKey;

  // 解析分钟
  if (cronMinute.startsWith('*/')) {
    // 每 n 分钟执行，如 "*/5 * * * *"
    const interval = parseInt(cronMinute.substring(2)) || 1;
    shouldRun = currentMinute % interval === 0;
    executionKey = `${formatLocalDate(now)}-${currentHour}-${Math.floor(currentMinute / interval)}`;
  } else if (cronHour.startsWith('*/')) {
    // 每 n 小时执行，如 "0 */6 * * *"
    const interval = parseInt(cronHour.substring(2)) || 6;
    const targetMinute = parseInt(cronMinute) || 0;
    shouldRun = currentMinute === targetMinute && currentHour % interval === 0;
    executionKey = `${formatLocalDate(now)}-${currentHour}`;
  } else {
    // 固定时间执行，如 "0 13 * * *"
    const targetHour = parseInt(cronHour) || 0;
    const targetMinute = parseInt(cronMinute) || 0;
    shouldRun = currentHour === targetHour && currentMinute === targetMinute;
    executionKey = formatLocalDate(now);
  }

  // 检查是否已执行
  if (shouldRun && lastTaskExecution[taskKey] !== executionKey) {
    lastTaskExecution[taskKey] = executionKey;
    return true;
  }

  return false;
}

/**
 * 通过 HTTP 内部调用 API
 * @param {string} method - HTTP 方法
 * @param {string} path - API 路径
 * @param {Object} body - 请求体
 */
async function callInternalApi(method, path, body = null) {
  const http = require('http');
  const port = config.getApiPort();

  return new Promise((resolve, reject) => {
    const options = {
      hostname: '127.0.0.1',
      port: port,
      path: path,
      method: method,
      headers: {
        'Content-Type': 'application/json'
      }
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (e) {
          resolve({ success: res.statusCode === 200, data });
        }
      });
    });

    req.on('error', reject);

    if (body) {
      req.write(JSON.stringify(body));
    }
    req.end();
  });
}

/**
 * 通用定时任务调度器
 * 遍历所有任务配置，检查并执行到时的任务
 */
async function checkScheduledTasks() {
  // 定期清理过期的任务执行记录
  if (Date.now() - lastTaskCleanupTime > TASK_EXECUTION_CLEANUP_INTERVAL) {
    cleanupTaskExecution();
  }

  // 超时扫描：pending 超过 90 分钟的巡检任务标记为 failed
  try {
    const [stale] = await pool.query(
      `UPDATE testclaw_results_new
          SET env_status = 'failed',
              -- 超时失败必须留下原因，否则记录只显示 failed、没有任何线索。
              error_msg = COALESCE(error_msg, CONCAT('巡检超时：', ?, ' 分钟内 AI 未提交报告')),
              stop_reason = COALESCE(stop_reason, 'timeout'),
              -- 与生产一致：超时也要有结束时间，否则只能按"现在-创建时间"推断
              finished_at = COALESCE(finished_at, ?)
        WHERE env_status = 'pending'
          AND create_time < DATE_SUB(NOW(), INTERVAL ? MINUTE)`,
      [TC_TASK_TIMEOUT_MINUTES, new Date(), TC_TASK_TIMEOUT_MINUTES]
    );
    if (stale.affectedRows > 0) {
      log.info(`[超时扫描] 标记 ${stale.affectedRows} 条巡检任务为失败（超过${TC_TASK_TIMEOUT_MINUTES}分钟）`);
    }
  } catch (e) {
    log.error(`[超时扫描] 扫描失败: ${e.message}`);
  }

  const collectConfig = config.loadCollectConfig();
  const inspectConfig = config.loadInspectConfig();
  const pipelineConfig = config.loadPipelineConfig();
  const resourceLeakConfig = config.loadResourceLeakConfig();
  const mysqlMonitorConfig = config.loadMysqlMonitorConfig();
  const probeConfig = config.loadProbeConfig();
  const issueSyncConfig = config.loadIssueSyncConfig();

  // 合并采集、巡检、流水线同步、资源泄露检测、mysql 进程监控、环境探活和问题同步的定时配置
  const scheduleConfig = {
    ...(collectConfig.schedule || {}),
    ...(inspectConfig || {}),
    ...(pipelineConfig || {}),
    ...(resourceLeakConfig || {}),
    ...(mysqlMonitorConfig?.schedule ? { mysql_monitor: mysqlMonitorConfig.schedule } : {}),
    ...(probeConfig || {}),
    ...(issueSyncConfig || {}),
  };

  for (const [taskName, taskConfig] of Object.entries(scheduleConfig)) {
    if (!taskConfig.enabled) continue;

    if (shouldRunCronTask(taskConfig.cron, taskName)) {
      executeTaskByName(taskName);
    }
  }

  // TestClaw 定时巡检：每个环境按独立 cron 定时触发
  if (isTestClawCronCacheStale()) {
    await loadTestClawCronCache();
  }

  // 定时巡检只剩 CSC-Codex 一个通道（TestClaw / CSC-SSH 已下线）。
  //
  // 以前这里是三个分支共用一个 for + break：哪个环境先到点就 break 掉整轮，
  // 同轮里别的环境（包括别的通道）永远轮不到。现在只有一个通道，仍用 drain
  // 语义——先把所有到点的环境收集起来，再整体跑一次，而不是 break。
  if (testclawCronCache) {
    let codexDue = false;
    for (const [envIp, crons] of Object.entries(testclawCronCache)) {
      const stDue = crons.csc_codex_stability_enabled &&
        shouldRunCronTask(crons.csc_codex_stability_cron || getTestclawDefaultCron(), `csc-codex-stab-${envIp}`);
      const relDue = crons.csc_codex_reliability_enabled &&
        shouldRunCronTask(crons.csc_codex_reliability_cron || getTestclawDefaultCron(), `csc-codex-rel-${envIp}`);
      if (stDue || relDue) { codexDue = true; break; }
    }
    if (codexDue) runCscCodexScheduledTasks();
  }
}

/**
 * 根据任务名执行任务
 * @param {string} taskName - 任务名称
 */
function executeTaskByName(taskName) {
  log.info(`[定时任务] 开始执行任务: ${taskName}`);

  switch (taskName) {
    case 'collect':
      runDailyCollectTask();
      break;
    case 'inspect':
      runDailyInspectTask();
      break;
    case 'pipeline_sync':
      runPipelineSyncTask();
      break;
    case 'resource_leak':
      executeResourceLeakTask();
      break;
    case 'mysql_monitor':
      executeMysqlMonitorTask();
      break;
    case 'env_probe':
      runAcgEnvProbeTask();
      break;
    case 'issue_sync':
      runIssueSyncTask();
      break;
    default:
      log.warn(`[定时任务] 未知任务: ${taskName}`);
  }
}

/**
 * 执行问题同步定时任务
 * 走和问题管理页「同步」按钮同一个接口，避免两套同步逻辑。
 */
async function runIssueSyncTask() {
  try {
    log.info('[问题同步] ========== 定时同步开始 ==========');
    const r = await callInternalApi('POST', '/api/team/issues/sync');
    if (r && r.success) {
      log.info(`[问题同步] 定时同步完成: ${JSON.stringify(r.data || {})}`);
    } else {
      log.error(`[问题同步] 定时同步失败: ${(r && r.error) || '未知错误'}`);
    }
  } catch (e) {
    log.error('[问题同步] 定时同步异常: ' + e.message);
  }
}

/**
 * 执行流水线同步任务
 */
async function runPipelineSyncTask() {
  try {
    log.info('[流水线同步] 开始同步...');

    const result = await pipeline.runPipelineSync();

    if (result.success) {
      log.info('[流水线同步] 同步任务完成');
    } else {
      log.error(`[流水线同步] 同步任务失败: ${result.error}`);
    }
  } catch (error) {
    log.error(`[流水线同步] 执行失败: ${error.message}`);
  }
}

/**
 * 执行资源泄露检测定时任务
 */
async function executeResourceLeakTask() {
  try {
    const resourceLeakConfig = config.loadResourceLeakConfig();
    const days = resourceLeakConfig.resource_leak?.days || 7;

    log.info(`[资源泄露] ========== 定时检测开始 days=${days} ==========`);

    const [rows] = await pool.query(`SELECT cluster_ip FROM ${productScope.rows('env_info')}`);
    for (const row of rows) {
      const clusterIp = row.cluster_ip;
      try {
        const nodeIps = await resourceLeakRef.getClusterNodeIps(clusterIp);
        if (!nodeIps || nodeIps.length === 0) {
          log.info(`[资源泄露] 集群 ${clusterIp} 无可用节点，跳过检测`);
          continue;
        }
        await resourceLeakRef.runLeakDetection(nodeIps, clusterIp, days, 0);
      } catch (e) {
        log.warn(`[资源泄露] 集群 ${clusterIp} 定时检测失败: ${e.message}`);
      }
    }

    log.info('[资源泄露] ========== 定时检测完成 ==========');
  } catch (e) {
    log.error('[资源泄露] 定时检测异常: ' + e.message);
  }
}

/**
 * 执行 mysql 进程监控定时检查（每天 05:00 读各节点探针日志）
 */
async function executeMysqlMonitorTask() {
  try {
    log.info('[mysql监控] ========== 定时检查开始 ==========');
    await mysqlMonitorModule.runDailyCheck();
    log.info('[mysql监控] ========== 定时检查完成 ==========');
  } catch (e) {
    log.error('[mysql监控] 定时检查异常: ' + e.message);
  }
}

/**
 * 执行 ACG 环境定时探活（复用环境管理的手动探活逻辑）
 */
async function runAcgEnvProbeTask() {
  try {
    log.info('[环境探活] ========== 定时探活开始 ==========');
    const [rows] = await pool.query(
      "SELECT * FROM env_info WHERE platform_product_code = 'acg' AND cluster_ip IS NOT NULL ORDER BY env_key"
    );
    if (rows.length === 0) {
      log.info('[环境探活] 没有 ACG 环境，跳过');
      return;
    }
    let online = 0;
    for (const row of rows) {
      try {
        const result = await env.probeAcgEnvironment(row);
        if (result.online) online += 1;
        log.info(`[环境探活] ${row.env_key}(${row.cluster_ip}) ${result.probe_status}` +
          (result.probe_error ? ` - ${result.probe_error}` : ''));
      } catch (e) {
        log.warn(`[环境探活] ${row.env_key} 探活失败: ${e.message}`);
      }
    }
    log.info(`[环境探活] ========== 定时探活完成：共 ${rows.length} 个，在线 ${online} 个，离线 ${rows.length - online} 个 ==========`);
  } catch (e) {
    log.error('[环境探活] 定时探活异常: ' + e.message);
  }
}

/**
 * 判断当前时间是否应该执行（匹配 cron 表达式）
 * @param {string|null} envCron - 环境私有 cron，null 表示使用默认值
 * @param {string} [dedupKey] - 去重标识
 * @returns {boolean} true=应执行，false=跳过
 */
function shouldRunNow(envCron, dedupKey) {
  let cronExpr = envCron || getTestclawDefaultCron();
  try {
    const parts = cronExpr.trim().split(/\s+/);
    if (parts.length > 5) {
      cronExpr = parts.slice(1, 6).join(' ');
    }
    const interval = CronExpressionParser.parse(cronExpr);
    const prev = interval.prev().toDate();
    const now = new Date();
    if ((now - prev) >= 2 * 60 * 1000) return false;

    if (dedupKey) {
      const cronParts = cronExpr.split(' ');
      const currentHour = now.getHours();
      const currentMinute = now.getMinutes();
      const cronMinute = cronParts[0] || '0';
      const cronHour = cronParts[1] || '*';
      let executionKey;
      if (cronMinute.startsWith('*/')) {
        const intv = parseInt(cronMinute.substring(2)) || 1;
        executionKey = `${formatLocalDate(now)}-${currentHour}-${Math.floor(currentMinute / intv)}`;
      } else if (cronHour.startsWith('*/')) {
        executionKey = `${formatLocalDate(now)}-${currentHour}`;
      } else {
        executionKey = formatLocalDate(now);
      }
      const taskKey = `tcnow-${dedupKey}`;
      if (lastTaskExecution[taskKey] === executionKey) return false;
      lastTaskExecution[taskKey] = executionKey;
    }
    return true;
  } catch (err) {
    log.warn('[Cron] 解析失败，跳过执行:', cronExpr, err.message);
    return false;
  }
}


/**
 * 从 "姓名+工号" 形式的维护人字符串中拆出姓名与工号
 * @returns {{empId: string, name: string}}
 */
function splitMaintainer(maintainer) {
  const s = String(maintainer || '').trim();
  const empId = s.match(/(\d+)$/)?.[1] || '';
  const name = empId ? s.slice(0, s.length - empId.length).trim() : s;
  return { empId, name };
}

/**
 * 查询某个使用人自己的 user_config 行（只认同一个人，不做任何模糊匹配）
 *
 * maintainer 是 hardware_db 拼成的 "姓名+工号"（如 "sample-user00000"），
 * user_config.employee_name 只存姓名、工号在 employee_id 列。
 * 工号可解析时按工号精确匹配；解析不出工号时才按姓名精确匹配（过滤空串脏数据）。
 *
 * 禁止 LIKE 之类模糊匹配——employee_name 存在空串脏行，`LIKE '%'` 恒真会命中他人配置，
 * 导致巡检实际跑在别人的云主机上（报告也随之发给那台机器的主人）。
 * 同样地，工号已解析却查不到配置时**不回退姓名匹配**：否则同名的另一位同事的配置会被借用，
 * 等于重演上面的事故。此时返回 null，由上层按"未配置"跳过。
 *
 * @returns {Promise<object|null>} 解析后的 config_value 对象
 */
async function queryUserConfigForMaintainer(maintainer) {
  const { empId, name } = splitMaintainer(maintainer);
  let rows = [];
  if (empId) {
    [rows] = await pool.query(`SELECT config_value FROM user_config WHERE employee_id = ? ORDER BY id LIMIT 1`, [empId]);
  } else if (name) {
    [rows] = await pool.query(
      `SELECT config_value FROM user_config WHERE employee_name = ? AND employee_name <> '' ORDER BY id LIMIT 1`,
      [name]
    );
  }
  if (rows.length === 0) return null;
  return JSON.parse(rows[0].config_value);
}

/**
 * 读取环境的自定义提示词（env_info.custom_prompt）
 * @returns {Promise<string|null>}
 */
async function getEnvCustomPrompt(clusterIp) {
  if (!clusterIp) return null;
  try {
    const [rows] = await pool.query(
      `SELECT custom_prompt FROM ${productScope.rows('env_info')} WHERE cluster_ip = ? LIMIT 1`,
      [clusterIp]
    );
    return rows.length > 0 ? (rows[0].custom_prompt || null) : null;
  } catch (e) {
    log.warn(`[Prompt] 读取环境 ${clusterIp} custom_prompt 失败: ${e.message}`);
    return null;
  }
}

/**
 * 读取全局公共提示词模板（inspect.yaml.prompt_template）
 * 留空 → 返回代码兜底默认模板（与历史 buildCombinedCSCPrompt 输出一致）
 */
function getCommonPromptTemplate() {
  const inspectConfig = config.loadInspectConfig?.() || {};
  const inspect = inspectConfig.inspect || {};
  const tpl = inspect.prompt_template;
  if (tpl && typeof tpl === 'string' && tpl.trim()) {
    return tpl;
  }
  // 逐字段写法：多环境时整份模板按环境重复展开（见 renderWithCommonTemplate），
  // 所以这里描述的是「一套环境」要做的事，而不是「所有环境」的总述。
  return `请使用env-ops下的技能根据测试类型进行巡检\n【环境{{index}}】\n环境IP：{{env_ip}}\n产品类型：{{product_type}}\n测试类型：{{test_type}}\n前台账户/密码：{{user}}/{{password}}\n后台账户/密码：{{ssh_user}}/{{full_password}}\n巡检时间范围：{{time_range}}`;
}

/**
 * 渲染单个环境块：拼接 env_ip / product_type / test_type / 凭据 / test_suite
 */

/**
 * 用公共模板 + 各环境数据渲染最终 prompt。
 *
 * 和 custom_prompt 同一套占位符（renderEnvPlaceholders），多环境时整体
 * 按环境重复展开——以前这里是 {{env_block}}/{{env_count_text}} 的整块写法，
 * 等于同一份模板被两种语法解释，跟 custom_prompt 又形成一个新的分裂口。
 * 现在只有一个渲染器、一套占位符。
 */
function renderWithCommonTemplate(envDataList) {
  const timeRange = getInspectionTimeRange();
  const allTypes = [...new Set(envDataList.flatMap(e => e.enabledTypes || []))];
  const typeLabel = allTypes.map(t => String(t).replace('检查', '')).join(' + ');
  const tpl = getCommonPromptTemplate();
  return envDataList
    .map(env => renderEnvPlaceholders(tpl, env, { timeRange, typeLabel }))
    .join('\n\n');
}

/**
 * 逐字段占位符表 —— 后端与前端共用的唯一口径。
 *
 * 为什么要有这张表：同一个 custom_prompt 字段，以前后端认
 * {{env_block}}/{{env_count_text}}、前端（手动下发）认
 * {{user}}/{{password}}，用户改好的模板定时任务跑起来一半不生效。
 * 现在统一为逐字段语法，手动下发和定时任务渲染结果一致。
 *
 * 和 frontend/src/modules/ops/opsAiModel.ts 的 renderOpsAiPromptTemplate 必须保持一致：
 * 那边是浏览器里渲染手动下发用的，这边是服务端渲染定时/预览用的。
 * 两边字段语义若有出入，就是日志里最难查的一类问题（"同样的模板两个结果"）。
 */
function renderEnvPlaceholders(tpl, env, ctx) {
  const types = env.enabledTypes || [];
  const typeLabel = ctx.typeLabel || types.map(t => String(t).replace('检查', '')).join(' + ');
  return tpl
    .replace(/\{\{index\}\}/g, String(env.index == null ? '' : env.index))
    .replace(/\{\{env_ip\}\}/g, env.envIp || '')
    .replace(/\{\{product_type\}\}/g, env.productType || '')
    .replace(/\{\{type_label\}\}/g, typeLabel)
    .replace(/\{\{test_type\}\}/g, types.join(' + ') || `${typeLabel}检查`)
    .replace(/\{\{user\}\}/g, env.user || '')
    // 密码缺失时写「未配置」而不是留空：这条 prompt 是发给 AI 的，
    // 「前台账户/密码：admin/」会被当成空密码，AI 可能据此反复试错。
    .replace(/\{\{password\}\}/g, env.password || '（未配置）')
    .replace(/\{\{ssh_user\}\}/g, env.ssh_user || '')
    // 同理，空密码不加 sangfornetwork 后缀：会拼出一个光秃秃的
    // 'sangfornetwork'，看着像真凭据其实不是。
    .replace(/\{\{full_password\}\}/g,
      env.fullPassword || (env.password ? `${env.password}sangfornetwork` : '（未配置）'))
    .replace(/\{\{test_suite\}\}/g, env.testSuite || 'vstone.t')
    .replace(/\{\{time_range\}\}/g, ctx.timeRange);
}

/**
 * 渲染最终 prompt。三条路径优先级从高到低：
 *   1. customPrompt 含 {{> common_template}} → 内联公共模板结果，再渲染自定义部分
 *   2. customPrompt 非空 → 用它整体覆盖，按环境逐个渲染后拼起来
 *   3. 都没有 → 公共模板
 *
 * 多环境时（定时任务常见）逐字段模板会**按环境重复展开**，用 {{index}}
 * 区分是第几套。以前这里只取 envDataList[0]，多环境自定义模板下
 * 第二套及以后的凭据/地址根本没进 prompt，AI 只能猜。
 */
function renderInspectionPrompt(envDataList, customPrompt = null) {
  if (!customPrompt) {
    return renderWithCommonTemplate(envDataList);
  }
  const timeRange = getInspectionTimeRange();
  const allTypes = [...new Set(envDataList.flatMap(e => e.enabledTypes || []))];
  const typeLabel = allTypes.map(t => String(t).replace('检查', '')).join(' + ');
  const ctx = { timeRange, typeLabel };

  // 含 common_template 占位符 → 先把公共模板渲染好内联进去，再渲染自定义部分。
  // 内联结果已经是成品文本，不能再对它做一轮占位符替换（否则里面恰好像
  // {{user}} 的字样会被二次替换）。
  const COMMON = '{{> common_template}}';
  const hasCommon = customPrompt.includes(COMMON) || /\{\{>\s*common_template\s*\}\}/.test(customPrompt);
  if (hasCommon) {
    const out = [];
    for (const env of envDataList) {
      const commonRendered = renderWithCommonTemplate([env]);
      // 每个环境一份：自定义部分并用该环境的数据渲染
      const own = customPrompt.replace(/\{\{>\s*common_template\s*\}\}/g, '\u0000COMMON\u0000');
      const rendered = renderEnvPlaceholders(own, env, ctx).replace(/\u0000COMMON\u0000/g, commonRendered);
      out.push(rendered);
    }
    return out.join('\n\n');
  }

  // 整体覆盖：按环境重复展开
  return envDataList
    .map(env => renderEnvPlaceholders(customPrompt, env, ctx))
    .join('\n\n');
}

/**
 * 以固定并发跑一批任务，返回 [{ ok, value } | { ok:false, error }]，保持输入顺序。
 * 单个任务抛错不影响同批其他任务——巡检里这是必须的：一套环境凭据坏了
 * 不该拖垮同一维护人另外几套。
 */
async function runWithConcurrency(items, worker, concurrency) {
  const results = new Array(items.length);
  let next = 0;
  const size = Math.max(1, Number(concurrency) || 1);
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = { ok: true, value: await worker(items[i], i) };
      } catch (error) {
        results[i] = { ok: false, error };
      }
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * 获取巡检时间范围：前一天0点到当天0点（24小时窗口）
 */
function getInspectionTimeRange() {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
  const today = new Date(y, m, d);
  const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
  const pad = n => String(n).padStart(2, '0');
  const fmt = dt => `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
  return `${fmt(yesterday)} ~ ${fmt(today)}`;
}

/**
 * 拼接 CSC 多环境的合并 prompt
 * 兼容旧调用：未传 customPrompt 时走公共模板渲染
 */
function buildCombinedCSCPrompt(envDataList, customPrompt = null) {
  return renderInspectionPrompt(envDataList, customPrompt);
}

// ==================== CSC-Codex 定时巡检 ====================
// 与上面的 CSC-SSH 定时巡检并行存在：开关是 env_info 上独立的 csc_codex_* 两列，
// 下发走执行机会话（建会话 → 发 prompt），因此巡检记录天然带 codex_thread_id，
// 列表能显示「会话」链接，看门狗也能顺着 cid 推进度。SSH 那条通道一行不动。

/** CSC-Codex 通道写入 test_type 的名字，与前端手工下发（startCscCodexInspection）保持一致 */
const CSC_CODEX_TEST_TYPE = {
  stability: 'CSC-Codex稳定性巡检',
  reliability: 'CSC-Codex可靠性巡检',
  combined: 'CSC-Codex综合巡检',
};

/**
 * CSC-Codex 定时巡检入口：遍历开启 csc_codex_* 的环境，按维护人分组下发。
 * 定时巡检的唯一通道：走执行机会话，不需要 CSC 云主机 SSH 配置。
 */
async function runCscCodexScheduledTasks() {
  try {
    // 除巡检开关外，把「维护人回退」与「ACG 凭据」需要的列一并取出来：
    // 硬件库没有 ACG 记录（实测 fastapi_db.environment 只有 HCI/SCP），
    // 这两项只能从 env_info 本身拿。
    const [envs] = await pool.query(
      `SELECT cluster_ip, env_key, platform_product_code,
              maintainer, env_user, ssh_user, ssh_port,
              acg_username, acg_password, front_password, collect_password, product_version,
              csc_codex_stability_enabled, csc_codex_reliability_enabled,
              csc_codex_stability_cron, csc_codex_reliability_cron
       FROM ${productScope.rows('env_info')}
       WHERE csc_codex_stability_enabled = 1 OR csc_codex_reliability_enabled = 1`
    );

    if (envs.length === 0) {
      log.info('[CSC-Codex定时] 没有开启 CSC-Codex 巡检的环境，跳过');
      return;
    }
    log.info(`[CSC-Codex定时] 发现 ${envs.length} 个开启 CSC-Codex 巡检的环境`);

    const ips = envs.map(e => e.cluster_ip);
    let maintainerMap = {}, typeMap = {};
    if (ips.length > 0 && hardwarePool) {
      try {
        maintainerMap = Object.fromEntries(await hardwareDb.getBatchClusterMaintainer(ips));
        typeMap = Object.fromEntries(await hardwareDb.getBatchClusterProduct(ips));
      } catch (e) {
        log.warn('[CSC-Codex定时] 查询hardware_db失败:', e?.message || String(e));
      }
    }

    const byMaintainer = {};
    for (const env of envs) {
      const isAcg = String(env.platform_product_code || '').toLowerCase() === 'acg';
      // 维护人：HCI/SCP 以硬件库为准（原逻辑不动）；ACG 在硬件库里没有记录，
      // 回落 env_info 上登记的维护人/使用人 —— 否则整批 ACG 环境会被静默跳过。
      const m = maintainerMap[env.cluster_ip] || env.maintainer || env.env_user || null;
      if (!m) {
        log.warn(`[CSC-Codex定时] ${env.cluster_ip} 未登记维护人/使用人（硬件库与 env_info 都没有），跳过本次巡检`);
        continue;
      }
      // 和预览共用同一个判定函数，只差 respectCron：下发要看是否到点
      const enabledTypes = deriveCscCodexTypes(env, true);
      if (enabledTypes.length === 0) continue;
      // 凭据必须补进 envData。以前这里只塞了 IP/产品/类型，模板渲染
      // {{user}}/{{password}} 时拿到 undefined，prompt 里就出现
      // "前台账户/密码：undefined/undefined" —— AI 拿着这种凭据没法登录。
      // 另两个通道（TestClaw/CSC）一直都有这一步，这里是漏了。
      let authInfo = null;
      try {
        authInfo = await hardwareDb.getClusterAuthInfo(env.cluster_ip);
      } catch (e) {
        log.warn(`[CSC-Codex定时] 取 ${env.cluster_ip} 凭据失败:`, e?.message || String(e));
      }
      // HCI/SCP：硬件库有密码，沿用原行为（含 sangfornetwork 后缀）。
      // ACG：硬件库查不到，改用 env_info 登记的三套口令。
      let cred = null;
      if (authInfo?.password) {
        cred = {
          productType: authInfo.productType,
          user: authInfo.user || 'admin',
          ssh_user: authInfo.ssh_user || 'root',
          password: authInfo.password,
          fullPassword: `${authInfo.password}sangfornetwork`,
        };
      } else if (isAcg) {
        cred = acgCredentialFromEnvRow(env);
        if (!cred) {
          log.warn(`[CSC-Codex定时] ${env.cluster_ip}（ACG）未登记 SSH 口令（collect_password），跳过本次巡检`);
          continue;
        }
      }
      // 拿不到密码就不下发：巡检本来就要登录环境，没有凭据跑了也只会失败，
      // 反而会生成一堆"登录失败"的异常噪音。和另两个通道的处理保持一致。
      if (!cred) {
        log.warn(`[CSC-Codex定时] ${env.cluster_ip} 没有可用凭据，跳过本次巡检`);
        continue;
      }
      if (!byMaintainer[m]) byMaintainer[m] = [];
      byMaintainer[m].push({
        index: byMaintainer[m].length + 1,
        envIp: env.cluster_ip,
        productType: typeMap[env.cluster_ip] || cred.productType || env.platform_product_code || 'HCI',
        user: cred.user,
        ssh_user: cred.ssh_user,
        password: cred.password,
        fullPassword: cred.fullPassword,
        enabledTypes
      });
    }

    const CSC_CODEX_CONCURRENCY = 3;
    // 熔断状态按执行机（employee_id）共享：一台执行机不可达时，本轮剩余
    // 环境直接跳过，不再为每个环境建一条注定失败的占位记录。
    const circuit = { brokenRuntimes: new Map() };
    for (const [maintainer, envDataList] of Object.entries(byMaintainer)) {
      const results = await runWithConcurrency(
        envDataList,
        (envData) => runSingleCscCodexInspection(maintainer, envData, circuit),
        CSC_CODEX_CONCURRENCY
      );
      const okCount = results.filter(r => r.ok).length;
      const skipCount = results.filter(r => r.skipped).length;
      log.info(`[CSC-Codex定时] 维护人 ${maintainer} 本轮完成: 成功 ${okCount} / 失败 ${results.length - okCount} / 跳过 ${skipCount}`);
    }

    log.info('[CSC-Codex定时] 本轮定时巡检完成');
  } catch (error) {
    log.error(`[CSC-Codex定时] 执行失败: ${error.message}`);
  }
}

/**
 * 单环境 CSC-Codex 巡检：建任务 → 选执行机 → 建会话并挂 cid → 发 prompt。
 * 任何一步失败都把任务标 failed，不留停在 pending 却永远没人推进度的记录。
 */
async function runSingleCscCodexInspection(maintainer, envData, circuit = {}) {
  if (!maintainer || !envData) return { ok: false, reason: 'bad_input' };

  const envSummary = `${envData.envIp}(${envData.productType})`;

  // 会话必须落在某个已就绪的执行机工作区上（daemon / 目录 / token 都在那一行）
  const runtime = await pickCodexRuntimeForMaintainer(maintainer);
  if (!runtime) {
    log.warn(`[CSC-Codex定时] 维护人 ${maintainer} 没有已就绪的执行机运行时，跳过 ${envSummary}`);
    return { ok: false, reason: 'no_runtime' };
  }

  // 熔断：同一台执行机本轮已经因不可达失败过，剩余环境不再建任务。
  const broken = circuit.brokenRuntimes && circuit.brokenRuntimes.get(runtime.employee_id);
  if (broken) {
    log.warn(`[CSC-Codex定时] 执行机 ${runtime.employee_id} 本轮已失败（${broken}），跳过 ${envSummary}`);
    return { ok: true, skipped: true, reason: 'executor_down' };
  }

  // 幂等：同环境已有在跑的任务，本轮不再建新任务，避免重叠和重复占位。
  try {
    const [inflight] = await pool.query(
      `SELECT 1 FROM ${productScope.rows('testclaw_results_new')}
        WHERE cluster_ip = ? AND env_status IN ('pending','test_running')
          AND create_time >= DATE_SUB(NOW(), INTERVAL 6 HOUR)
        LIMIT 1`, [envData.envIp]);
    if (inflight.length > 0) {
      log.warn(`[CSC-Codex定时] ${envSummary} 已有在跑的巡检任务，跳过本轮`);
      return { ok: true, skipped: true, reason: 'in_flight' };
    }
  } catch (e) {
    log.warn(`[CSC-Codex定时] 检查在跑任务失败（继续下发）: ${e.message}`);
  }

  const customPrompt = await getEnvCustomPrompt(envData.envIp);
  const basePrompt = buildCombinedCSCPrompt([envData], customPrompt);
  log.info(`[CSC-Codex定时] 开始巡检: ${envSummary}（维护人: ${maintainer}，执行机: ${runtime.employee_id}${customPrompt ? ', 使用自定义提示词' : ''}）`);

  const testTypeName = envData.enabledTypes.length === 1 && envData.enabledTypes[0] === '稳定性检查'
    ? CSC_CODEX_TEST_TYPE.stability : envData.enabledTypes.length === 1 && envData.enabledTypes[0] === '可靠性检查'
    ? CSC_CODEX_TEST_TYPE.reliability : CSC_CODEX_TEST_TYPE.combined;

  let task_id = null;
  try {
    const taskRes = await callInternalApi('POST', '/api/testclaw/tasks', {
      env_name: envData.envIp,
      cluster_ip: envData.envIp,
      test_type: testTypeName,
      init_prompt: basePrompt,
      trigger_type: 'scheduled',
      // 派发前门禁按 runtime 维度比对技能版本；不传 target_id 门禁不会执行。
      target_id: runtime.runtime_id,
      workspace_agent_id: runtime.workspace_agent_id,
    });
    task_id = taskRes?.task_id || null;
  } catch (e) {
    log.error(`[CSC-Codex定时] 创建任务记录失败: ${e.message}`);
  }
  if (!task_id) {
    log.error(`[CSC-Codex定时] ${envSummary} 未拿到 task_id，本轮不下发`);
    return { ok: false, reason: 'no_task_id' };
  }

  try {
    const { cid } = await dispatchCscCodexSession(runtime, basePrompt, task_id,
      buildInspectionSessionTitle(envData.envIp));
    log.info(`[CSC-Codex定时] 已下发: ${envSummary}（维护人: ${maintainer}, task_id=${task_id}, cid=${cid}）`);
    return { ok: true };
  } catch (err) {
    const msg = err.message || String(err);
    log.error(`[CSC-Codex定时] 下发失败: ${envSummary} - ${msg}`);
    // 执行机不可达时熔断本轮剩余环境，避免每个环境各建一条失败占位。
    if (circuit.brokenRuntimes
        && /ECONNREFUSED|Connection refused|EHOSTUNREACH|ETIMEDOUT|ssh: .*refused/i.test(msg)) {
      circuit.brokenRuntimes.set(runtime.employee_id, String(msg).slice(0, 200));
      log.warn(`[CSC-Codex定时] 执行机 ${runtime.employee_id} 不可达，本轮剩余环境跳过`);
    }
    await callInternalApi('PATCH', `/api/testclaw/tasks/${task_id}/status`, {
      status: 'failed', error_msg: msg
    }).catch(() => {});
    return { ok: false, error: msg };
  }
}

/**
 * 按环境 IP 重建一次巡检所需的凭据。
 *
 * 为什么不用「记录里存的提示词」：init_prompt 在收到报告时会被回填成摘要
 * （如「可靠性测试环境运维巡检报告… | reliability_helper环境运维」），
 * 已经不是当初下发的原文，原样重发等于让 AI 去看摘要而不是去巡检。
 *
 * 凭据来源必须和手动下发一致：
 *   - 后台密码 / ssh_user / 端口 ← getClusterAuthInfo（前端 node_password 也是这个）
 *   - 前台账户 ← products.yaml 的 front_user，HCI 还要先探涉密（涉密是 sysadmin）
 * 拿到不齐时返回 { ok:false }，由调用方明说缺什么、拒绝下发；绝不拼 undefined。
 */
async function resolveInspectionCredential(clusterIp, productHint) {
  if (!clusterIp) return { ok: false, reason: '记录里没有环境 IP' };

  let authInfo = {};
  try {
    authInfo = await externalService.hardwareDb.getClusterAuthInfo(clusterIp) || {};
  } catch (e) {
    return { ok: false, reason: `取 ${clusterIp} 凭据失败: ${e.message}` };
  }
  if (!authInfo.password) return { ok: false, reason: `${clusterIp} 没有可用的后台密码` };

  // 产品类型优先用配置里的（env_info / hardware_adapter），拿不到才用记录里的
  let product = String(productHint || authInfo.productType || 'hci').toLowerCase();
  const productsConfig = config.loadProductsConfig();
  if (!productsConfig[product]) product = 'hci';

  // HCI 才有涉密/普通之分；探测失败按普通处理（和手动下发的前端行为一致）
  let frontUser = productsConfig[product].front_user || 'admin';
  if (product === 'hci') {
    try {
      if (await detectHciSec(clusterIp)) frontUser = 'sysadmin';
    } catch (e) {
      log.warn(`[重跑] ${clusterIp} 涉密探测失败，按普通 HCI 处理: ${e.message}`);
    }
  }

  return {
    ok: true,
    envData: {
      index: 1,
      envIp: clusterIp,
      productType: product.toUpperCase(),
      user: frontUser,
      password: authInfo.password,
      ssh_user: authInfo.ssh_user || productsConfig[product].ssh_user || 'root',
      fullPassword: `${authInfo.password}${productsConfig[product].password_suffix || 'sangfornetwork'}`,
    }
  };
}

/** 记录里的 test_type 还原成巡检类型；认不出返回空数组，不猜 */
function inspectionTypesFromTestType(testType) {
  const t = String(testType || '');
  if (t === CSC_CODEX_TEST_TYPE.stability) return ['稳定性检查'];
  if (t === CSC_CODEX_TEST_TYPE.reliability) return ['可靠性检查'];
  if (t === CSC_CODEX_TEST_TYPE.combined) return ['稳定性检查', '可靠性检查'];
  return [];
}

/**
 * 重新执行一次巡检（详情页「重新执行运维」）。
 *
 * 与定时任务走同一套渲染与下发：resolveInspectionCredential 取凭据 →
 * derive/render 提示词 → 建任务 → 建会话发 prompt。区别只有两点：
 *   - 类型从原记录还原（用户在页面上看到的是哪类，就重跑哪类）
 *   - 执行机取当前登录用户自己的运行时，而不是维护人的
 */
async function rerunInspection(opts) {
  const { row, employeeId, mode } = opts || {};
  if (!row) return { ok: false, code: 'NOT_FOUND', message: '巡检记录不存在' };

  const clusterIp = row.cluster_ip || row.env_name;
  if (!clusterIp) return { ok: false, code: 'NO_ENV', message: '该记录没有环境 IP，无法重跑' };

  if (productScope.current() && !await productScope.ownsEnvironments(pool, [clusterIp])) {
    return { ok: false, code: 'ENV_PRODUCT_MISMATCH', message: '该执行环境已不属于当前产品，无法重跑' };
  }
  const types = inspectionTypesFromTestType(row.test_type);
  if (types.length === 0) {
    return {
      ok: false, code: 'UNKNOWN_TYPE',
      message: `无法识别的巡检类型「${row.test_type || '空'}」，只能重跑稳定性/可靠性/综合巡检`
    };
  }

  // 产品类型来自硬件库（env_info 表里没有 product 列；env_type 只是 SINGLE/CLUSTER
  // 部署形态，不是产品）。查不到交给 resolveInspectionCredential 按 HCI 兜底。
  let productHint = '';
  try {
    const map = await externalService.hardwareDb.getBatchClusterProduct([clusterIp]);
    productHint = (map && typeof map.get === 'function' ? map.get(clusterIp) : '') || '';
  } catch (e) {
    log.warn(`[重跑] 查 ${clusterIp} 产品类型失败: ${e.message}`);
  }

  const cred = await resolveInspectionCredential(clusterIp, productHint);
  if (!cred.ok) return { ok: false, code: 'NO_CREDENTIAL', message: cred.reason };

  const runtime = await pickCodexRuntimeForEmployee(employeeId);
  if (!runtime) {
    return { ok: false, code: 'NO_RUNTIME', message: '当前账号没有已就绪的执行机，无法下发' };
  }

  const envData = { ...cred.envData, enabledTypes: types };
  const customPrompt = await getEnvCustomPrompt(clusterIp);
  const basePrompt = buildCombinedCSCPrompt([envData], customPrompt);
  const testTypeName = types.length === 1 && types[0] === '稳定性检查'
    ? CSC_CODEX_TEST_TYPE.stability
    : types.length === 1 && types[0] === '可靠性检查'
      ? CSC_CODEX_TEST_TYPE.reliability
      : CSC_CODEX_TEST_TYPE.combined;

  let taskId = null;
  if (mode === 'overwrite') {
    // 覆盖 = 这一轮巡检的结果连同其审核链路整单作废：异常、问题项、审核、
    // 纠正单、批次、动作/回执、产物、经验草稿、反馈事件、AI 任务、执行机快照
    // 全部硬删除，只保留记录行、外部问题单和审计事件。新一轮报告回来时从零重建。
    //
    // create_time 必须一起刷新：超时判定看的就是它（testclaw.js 列表查询 4h、
    // ops.js 超时扫描 90min）。复用的老记录 create_time 是几天前的，不刷新的话
    // 这条刚下发的 pending 记录下一次被列表扫到就会被立刻标成 timeout/failed——
    // 用户看到的就是"点了重跑，直接变成超时"。这里顺便把 run_deadline 也重置，
    // 免得它带着上一轮的时间点。
    taskId = row.result_id || row.task_id;
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      // 还有人正在审核/执行时拒绝覆盖，避免把别人手里的活抽走。
      const active = await resultOverwrite.hasActiveWork(conn, taskId);
      if (active.batches > 0 || active.actions > 0 || active.ai_actions > 0) {
        await conn.rollback();
        return {
          ok: false, code: 'REVIEW_IN_PROGRESS',
          message: `原记录还有正在执行的审核/动作（批次 ${active.batches}、动作 ${active.actions}、AI 任务 ${active.ai_actions}），请等结束或取消后再覆盖`,
        };
      }
      await resultOverwrite.clearResultWorkflow(conn, taskId);
      await conn.query(
        `UPDATE testclaw_results_new
            SET env_status = 'pending', test_type = ?, init_prompt = ?,
                report_time = NULL, init_time = NULL, total = 0, pending = 0,
                actionable_count = 0, suspected_bug = 0, known_bug = 0, known_non_bug = 0,
                error_msg = NULL, raw_report = NULL, csc_raw_content = NULL,
                codex_thread_id = NULL,
                -- 重跑是新一轮报告：必须清掉上一轮的协议/修订/哈希。
                -- 否则新报告（默认 revision=1）会被 checkProtocol 判成
                -- idempotent（返回成功但不更新）或 409 REPORT_REVISION_CONFLICT，
                -- 记录卡在 pending、最后变 failed，覆盖根本不生效。
                report_hash = NULL, source_report_revision = 0, machine_revision = 0,
                -- report_protocol_version 是 NOT NULL DEFAULT 'legacy'，不能置 NULL；
                -- 置 legacy 后，新报告无论是 legacy(revision 1 > 0) 还是 v2(升级) 都会放行。
                report_protocol_version = 'legacy',
                check_completeness = 'unknown', completion_source = NULL,
                trigger_type = 'rerun',
                create_time = CONVERT_TZ(NOW(), '+00:00', '+08:00'),
                run_deadline = NULL, stop_reason = NULL,
                last_progress_at = NULL, last_runtime_contact_at = NULL
          WHERE result_id = ?`,
        [testTypeName, basePrompt, taskId]
      );
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  } else {
    const taskRes = await callInternalApi('POST', '/api/testclaw/tasks', {
      env_name: row.env_name || clusterIp,
      cluster_ip: clusterIp,
      test_type: testTypeName,
      init_prompt: basePrompt,
      trigger_type: 'rerun',
      target_id: runtime.runtime_id,
      workspace_agent_id: runtime.workspace_agent_id,
    });
    taskId = taskRes?.task_id || null;
    if (!taskId) return { ok: false, code: 'TASK_FAILED', message: '创建任务记录失败' };
    // 关联重跑来源（这一列本来就是为此准备的），详情页能显示"由 XX 重跑"
    try {
      await pool.query(
        'UPDATE testclaw_results_new SET retry_of_run_id = ? WHERE result_id = ?',
        [row.result_id || row.task_id, taskId]
      );
    } catch (e) {
      log.warn(`[重跑] 写 retry_of_run_id 失败（不影响执行）: ${e.message}`);
    }
  }

  try {
    await dispatchCscCodexSession(runtime, basePrompt, taskId, buildInspectionSessionTitle(clusterIp));
  } catch (e) {
    await callInternalApi('PATCH', `/api/testclaw/tasks/${taskId}/status`, {
      status: 'failed', error_msg: e.message
    }).catch(() => {});
    return { ok: false, code: 'DISPATCH_FAILED', message: `下发失败: ${e.message}`, task_id: taskId };
  }

  log.info(`[重跑] ${clusterIp} 已重新下发（mode=${mode || 'new'}, task_id=${taskId}, `
    + `类型=${types.join('/')}, 执行机=${runtime.employee_id}）`);
  return { ok: true, task_id: taskId, mode: mode || 'new', types };
}

/** 按工号挑自己的一台已就绪执行机（重跑用：不借别人的机器） */
async function pickCodexRuntimeForEmployee(employeeId) {
  if (!employeeId) return null;
  try {
    // 复用定时链路的选机逻辑：优先预置工作区(is_builtin)，其次最近更新的；
    // init_status 必须是 ok。employeeIdOf 只取末尾数字，纯工号直接可用。
    return await sessionAccess.pickRuntime(pool, String(employeeId));
  } catch (e) {
    log.warn(`[重跑] 查执行机运行时失败: ${e.message}`);
    return null;
  }
}

/**
 * 为该维护人挑一台已就绪的执行机运行时。
 *
 * maintainer 是 hardware_db 拼成的「姓名+工号」；工号决定是哪个人。
 * 同一人可能有多台机器 / 多个工作区：优先预置工作区，其次最近更新的一台。
 * init_status !== 'ok' 的不选 —— 它的 daemon 和目录都不可信。
 */
async function pickCodexRuntimeForMaintainer(maintainer) {
  try {
    return await sessionAccess.pickRuntime(pool, maintainer);
  } catch (e) {
    log.warn(`[CSC-Codex定时] 查询执行机运行时失败(${maintainer}): ${e.message}`);
    return null;
  }
}

/**
 * 在维护人的执行机上建会话并下发巡检 prompt —— 等价于前端 startCscCodexInspection 的两步。
 *
 * 不走 HTTP /api/ai/sessions：那条路由的鉴权取的是「当前请求用户」，定时任务没有请求上下文。
 * 这里用同一个运行时行 + 同一套 proxyToDevice 转发，语义一致。
 *
 * 建会话成功后立刻把 cid 写回巡检记录：看门狗只扫有 cid 的 pending 记录，
 * 写不进去这条巡检就永远不会被推进度，列表上也挂不出会话链接。
 */
/**
 * 巡检会话的名称：「环境 IP + 下发时刻」。
 *
 * 目的不是好看，是能在会话列表里一眼认出是哪台环境哪一次巡检——以前所有巡检
 * 会话都叫 "New session - <时间>"，同一天跑几台环境就分不清谁是谁。
 */
function buildInspectionSessionTitle(envIp) {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${envIp} ${stamp}`;
}

async function dispatchCscCodexSession(runtime, basePrompt, taskId, sessionTitle) {
  const shenma = require('./shenma');
  const aiSession = require('./ai_session');

  const tokenInfo = await shenma.getValidToken(pool, runtime.employee_id);
  if (!tokenInfo || !tokenInfo.token) {
    throw new Error(`执行机运行时 ${runtime.employee_id} 无可用 token，需先在设置页重新初始化`);
  }
  const opts = { token: tokenInfo.token, base_url: tokenInfo.baseUrl };

  const createBody = {};
  if (runtime.workspace_path) createBody.directory = runtime.workspace_path;
  const created = await aiSession.proxyToDevice(runtime.daemon_id, '/api/v1/conversations', {
    method: 'POST', ...opts, body: createBody
  });
  if (created.status !== 200 && created.status !== 201) {
    const detail = created.json?.error?.message || created.json?.error?.code || created.text || '';
    throw new Error(`建会话失败: ${detail || created.status}`);
  }
  const cid = created.json?.id || created.json?.session_id || created.json?.cid;
  if (!cid) throw new Error('建会话失败: 设备未返回会话 id');

  // 会话名按「环境 + 时间」标，方便在会话列表里认出是哪次巡检。
  // 设备建会话时不认 title（实测被忽略），只能建完再 PATCH。
  try {
    const renamed = await aiSession.proxyToDevice(
      runtime.daemon_id, `/api/v1/conversations/${encodeURIComponent(cid)}`,
      { method: 'PATCH', ...opts, body: { title: sessionTitle } }
    );
    if (renamed.status !== 200) {
      log.warn(`[CSC-Codex定时] 会话 ${cid} 改名失败 HTTP ${renamed.status}，保留默认标题`);
    }
  } catch (e) {
    log.warn(`[CSC-Codex定时] 会话 ${cid} 改名异常: ${e.message}`);
  }

  // 连同 daemon / 工号一起写回：后台任务（看门狗）据此直连会话，
  // 不需要再靠环境反查维护人、也不需要任何用户身份。
  const [upd] = await pool.query(
    `UPDATE testclaw_results_new
        SET codex_thread_id = ?, codex_daemon_id = ?, codex_employee_id = ?
      WHERE result_id = ?`,
    [String(cid), runtime.daemon_id, runtime.employee_id, taskId]
  );
  if (upd.affectedRows === 0) {
    log.warn(`[CSC-Codex定时] 会话 ${cid} 未挂到巡检记录：task_id=${taskId} 不存在`);
  }

  // task_id 和报告上报地址必须随消息带过去。
  // 技能的 {PLATFORM_BASE} 只是占位符，指望平台给；不写就落回技能内置默认（生产根地址），
  // 测试环境部署在 /test 下时报告会推到生产 → 那边没有这条 task_id → 409、报告不入库。
  // 地址口径与审核批次回执（review_batch.buildBatchPrompt）一致。
  const reportBase = String((config.loadShenmaConfig() || {}).dfx_ops_console_base_url || '')
    .replace(/\/+$/, '');
  const reportHint = reportBase
    ? `\n\n【报告上报】报告写完后 POST ${reportBase}/api/reports/json（body 带 task_id 与 content），不要推给其它环境。`
    : '';
  const text = `${basePrompt}${reportHint}\n\ntask_id: ${taskId}`;
  const sent = await aiSession.proxyToDevice(
    runtime.daemon_id,
    `/api/v1/conversations/${encodeURIComponent(cid)}/prompt/async`,
    { method: 'POST', ...opts, body: { parts: [{ type: 'text', text }], agent: 'Default' } }
  );
  if (sent.status !== 200 && sent.status !== 202) {
    const detail = sent.json?.error?.message || sent.json?.error?.code || sent.text || '';
    throw new Error(`下发 prompt 失败: ${detail || sent.status}`);
  }

  return { cid };
}// ==================== 自动巡检定时任务 ====================

// 释放超过 timeout_hours 仍在 running 的卡死巡检记录
// 轻量级，可在巡检调度入口处多次调用
async function releaseStuckInspections() {
  try {
    const scheduleConfig = config.loadInspectConfig().inspect || { timeout_hours: 2 };
    const timeoutHours = Number(scheduleConfig.timeout_hours) > 0 ? Number(scheduleConfig.timeout_hours) : 2;
    const [stuckRows] = await pool.query(
      `SELECT id FROM ${productScope.rows('inspection_result')} WHERE status = ? AND start_time < DATE_SUB(NOW(), INTERVAL ? HOUR)`,
      ['running', timeoutHours]
    );
    if (stuckRows.length === 0) return 0;
    log.warn(`[自动巡检] 发现 ${stuckRows.length} 条卡死 running 记录（>${timeoutHours}h），自动标记为 timeout`);
    const stuckIds = stuckRows.map(r => r.id);
    await pool.query(
      'UPDATE inspection_result SET status = ?, end_time = NOW(), report = ? WHERE id IN (?)',
      ['timeout', JSON.stringify({ reason: `巡检执行超时（>${timeoutHours}h），由系统自动标记`, released_at: new Date().toISOString() }), stuckIds]
    );
    await pool.query(
      'UPDATE inspection_items SET status = ?, end_time = NOW(), error_msg = CONCAT(IFNULL(error_msg, ""), " [系统自动标记: 巡检执行超时]") WHERE inspection_id IN (?) AND status = ?',
      ['timeout', stuckIds, 'pending']
    );
    return stuckRows.length;
  } catch (err) {
    log.error('[自动巡检] 释放卡死记录失败:', err.message);
    return 0;
  }
}

async function runDailyInspectTask() {
  try {
    const scheduleConfig = config.loadInspectConfig().inspect || { enabled: true, cron: '0 3 * * *', timeout_hours: 2 };
    if (!scheduleConfig.enabled) {
      log.info('[自动巡检] 巡检调度未启用');
      return;
    }

    // 释放超过 timeout_hours 仍在 running 的卡死记录，避免阻塞后续巡检
    await releaseStuckInspections();

    // 查询启用自动巡检的环境
    const [envs] = await pool.query(
      `SELECT cluster_ip FROM ${productScope.rows('env_info')} WHERE inspect_enabled = 1`
    );

    if (envs.length === 0) {
      log.info('[自动巡检] 没有启用自动巡检的环境');
      return;
    }

    const today = formatLocalDate(new Date());
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = formatLocalDate(yesterday);

    log.info(`[自动巡检] 开始巡检，共 ${envs.length} 个环境，日期范围: ${yesterdayStr}...`);

    for (const env of envs) {
      const envIp = env.cluster_ip;

      try {
      // 检查今天是否已有成功的巡检记录
      const [existing] = await pool.query(
        `SELECT id, status FROM ${productScope.rows('inspection_result')} WHERE env_ip = ? AND DATE(create_time) = ?`,
        [envIp, today]
      );

      if (existing.length > 0) {
        const existingStatus = existing[0].status;
        if (existingStatus === 'completed') {
          log.info(`[自动巡检] 环境 ${envIp} 今日已有成功的巡检记录，跳过`);
          continue;
        } else {
          log.info(`[自动巡检] 环境 ${envIp} 今日存在失败的巡检记录(${existingStatus})，将重试巡检`);
        }
      }

      // 获取认证信息
      const authInfo = await externalService.hardwareDb.getClusterAuthInfo(envIp);
      if (!authInfo.password) {
        log.warn(`[自动巡检] 环境 ${envIp} 未找到密码，跳过`);
        continue;
      }

      // HCI 前台涉密探测：涉密环境改用 hci_sec 配置（front_user=sysadmin）
      // mapProductNewToOld 不再按版本号推断 hci_sec，需要主动探测前台 sm_mode
      let envTypeLower = (authInfo.productType || 'hci').toLowerCase();
      if (envTypeLower === 'hci' || envTypeLower === 'hci_sec') {
        try {
          const isSec = await detectHciSec(envIp);
          envTypeLower = isSec ? 'hci_sec' : 'hci';
          log.info(`[自动巡检] HCI 前台涉密探测: IP=${envIp} → ${isSec ? '涉密(hci_sec)' : '普通(hci)'}`);
        } catch (e) {
          log.warn(`[自动巡检] HCI 前台探测失败，回退到 ${envTypeLower}:`, e.message);
        }
      }

        // 获取默认巡检项列表
        const [itemTypes] = await pool.query(
          'SELECT * FROM inspection_item_types WHERE is_default = 1 AND enabled = 1 ORDER BY sort_order'
        );

        // 创建巡检记录
        // inspect_end_date 保留原始巡检结束日期（today），避免 end_time 被 NOW() 覆盖后丢失
        const todayStr = formatLocalDate(new Date());
        const [result] = await pool.query(
          `INSERT INTO inspection_result
(env_ip, env_type, status, inspector, start_time, end_time, inspect_end_date)
           VALUES (?, ?, 'running', 'auto-inspect', ?, ?, ?)`,
          [envIp, envTypeLower, yesterdayStr, yesterdayStr, todayStr]
        );

        const inspectionId = result.insertId;
        log.info(`[自动巡检] 环境 ${envIp} 巡检记录已创建: ID=${inspectionId}`);

        // 创建巡检项记录
        for (const itemType of itemTypes) {
          await pool.query(
            `INSERT INTO inspection_items (inspection_id, item_type_id, item_code, status)
             VALUES (?, ?, ?, 'pending')`,
            [inspectionId, itemType.id, itemType.code]
          );
        }

        // 获取数据库配置
        const dbConfig = config.getDatabaseConfig();

        // 执行巡检
        // 从 products.yaml 读取产品类型对应的前台用户名和 SSH 用户名
        const productConfig = config.loadProductsConfig()[envTypeLower] || config.loadProductsConfig().hci;
        const frontUser = productConfig.front_user || 'admin';
        const sshUser = productConfig.ssh_user || 'root';

        log.info(`[自动巡检] 开始执行: ID=${inspectionId}, IP=${envIp}, 类型=${envTypeLower}, 前台用户=${frontUser}, SSH用户=${sshUser}, 巡检项=${itemTypes.map(i => i.code).join(',')}`);

        // 执行巡检
        executeInspection({
          type: envTypeLower,
          ip: envIp,
          user: frontUser,
          password: authInfo.password,
          start: yesterdayStr,
          end: todayStr,
          inspection_id: inspectionId,
          items: itemTypes,  // 传递巡检项列表
          dbConfig: {
            host: dbConfig.host,
            port: dbConfig.port || 3306,
            user: dbConfig.user,
            password: dbConfig.password || '',
            database: dbConfig.database
          }
        })
          .then(async (result) => {
            log.info(`[自动巡检] ID=${inspectionId} 完成`);

            // 获取巡检日期范围（用于core文件过滤）
            // 注意：end_time 在巡检完成时被 NOW() 覆盖，不能用于日期范围过滤
            // 使用 inspect_end_date（原始结束日期），缺失时回退到 end_time（旧记录兼容）
            const [inspRows] = await pool.query(
              `SELECT start_time, end_time, inspect_end_date FROM ${productScope.rows('inspection_result')} WHERE id = ?`,
              [inspectionId]
            );
            const inspStartTime = inspRows.length > 0 ? inspRows[0].start_time : null;
            const inspEndTime = inspRows.length > 0 ? (inspRows[0].inspect_end_date || inspRows[0].end_time) : null;

            if (!result.success || result.stats.login_failed) {
              const sshPwdUsed = authInfo.password ? authInfo.password + 'sangfornetwork' : '';
              const statsWithContext = {
                ...result.stats,
                login_user: frontUser || '',
                login_password: authInfo.password || '',
                ssh_user: sshUser || '',
                ssh_password: sshPwdUsed
              };
              const reportJson = JSON.stringify(statsWithContext);
              await pool.query(
                `UPDATE inspection_result SET status = 'failed', report = ? WHERE id = ?`,
                [reportJson, inspectionId]
              );
              await pool.query(
                `UPDATE inspection_items SET status = 'failed', error_msg = ? WHERE inspection_id = ?`,
                [reportJson, inspectionId]
              );
              await sendInspectionNotification(envIp, inspectionId, 'failed', statsWithContext);
              return;
            }

            // 更新巡检项结果
            const stats = result.stats || {};

            // 操作日志检查
            const opItem = itemTypes.find(item => item.code === 'operation_log');
            if (opItem) {
              const failUlog = stats.fail_ulog || 0;
              const timeoutUlog = stats.timeout_ulog || 0;
              await pool.query(
                `UPDATE inspection_items SET status = 'completed', result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'operation_log'`,
                [failUlog + timeoutUlog, `失败${failUlog}条, 超时${timeoutUlog}条`, inspectionId]
              );
            }

            // 告警日志检查
            const alertItem = itemTypes.find(item => item.code === 'alert_log');
            if (alertItem) {
              const alertCount = stats.total_alert || 0;
              await pool.query(
                `UPDATE inspection_items SET status = 'completed', result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'alert_log'`,
                [alertCount, `发现${alertCount}条告警`, inspectionId]
              );
            }

            // Core文件检查
            const coreItem = itemTypes.find(item => item.code === 'core_file');
            if (coreItem && stats.core_error) {
              // SSH 扫描节点失败：结果不可信，不能静默当成"无core文件"，标记 failed 并写 error_msg
              await pool.query(
                `UPDATE inspection_items SET status = 'failed', result_count = 0, result_summary = ?, error_msg = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'core_file'`,
                [`获取失败（SSH连接异常）`, stats.core_error, inspectionId]
              );
            } else if (coreItem) {
              const allAppCores = stats.app_cores || [];
              const allKernelCores = stats.kernel_cores || [];

              // 按巡检日期范围过滤core文件（只显示范围内的core）
              // 半开区间 [startDate, endDateExclusive)：start=8.1, inspect_end_date=8.2 → 仅 8.1 一天
              const startDate = inspStartTime ? new Date(new Date(inspStartTime).setHours(0, 0, 0, 0)) : null;
              const endDateExclusive = inspEndTime ? new Date(new Date(inspEndTime).setHours(0, 0, 0, 0)) : null;
              const inRange = (fileTime) => {
                if (!fileTime) return false;
                const t = new Date(fileTime);
                if (startDate && t < startDate) return false;
                if (endDateExclusive && t >= endDateExclusive) return false;
                return true;
              };
              const appCores = startDate && endDateExclusive ? allAppCores.filter(c => inRange(c.file_time)) : allAppCores;
              const kernelCores = startDate && endDateExclusive ? allKernelCores.filter(c => inRange(c.file_time)) : allKernelCores;
              const totalCores = appCores.length + kernelCores.length;

              // 获取采集配置中的忽略规则
              const collectConfig = externalService.collect.loadCollectConfig();
              // 兼容新旧格式：旧=字符串数组，新=对象数组
              const ignorePatterns = (collectConfig?.core_ignore_patterns || []).map(p =>
                typeof p === 'string' ? p : p.pattern
              );

              // 过滤被忽略的core文件（用文件名匹配，不是路径）
              const isIgnored = (fileName) => {
                return ignorePatterns.some(pattern => fileName?.startsWith(pattern));
              };

              // 构建详细文件信息（JSON格式）
              const coreFileDetails = [];
              let ignoredCount = 0;
              for (const c of appCores) {
                const ignored = isIgnored(c.file_name);
                if (ignored) {
                  ignoredCount++;
                }
                coreFileDetails.push({
                  name: c.file_name,
                  path: c.file_path,
                  hostname: c.hostname || envIp,
                  time: c.file_time || null,
                  size: c.file_size || 0,
                  status: ignored ? 'ignored' : 'uncollected'
                });
              }
              for (const c of kernelCores) {
                const ignored = isIgnored(c.file_name);
                if (ignored) {
                  ignoredCount++;
                }
                coreFileDetails.push({
                  name: c.file_name,
                  path: c.file_path,
                  hostname: c.hostname || envIp,
                  time: c.file_time || null,
                  size: c.file_size || 0,
                  status: ignored ? 'ignored' : 'uncollected'
                });
              }

              // 只有未采集的文件才标记warning，忽略的不算问题
              const uncollectedCount = totalCores - ignoredCount;
              let summary = totalCores === 0 ? '无core文件' : `发现${totalCores}个core文件`;
              if (ignoredCount > 0) {
                summary += `（已忽略${ignoredCount}个）`;
              }
              if (coreFileDetails.length > 0) {
                summary += `\n__CORE_FILES_JSON__:${JSON.stringify(coreFileDetails)}`;
              }

              await pool.query(
                `UPDATE inspection_items SET status = ?, result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'core_file'`,
                [uncollectedCount > 0 ? 'warning' : 'completed', totalCores, summary, inspectionId]
              );
            }

            // pipeline_check / banner_alert 也必须回填：
            // runDailyInspectTask 开头把全部 is_default 巡检项插成 pending，
            // 若这里只写 operation_log / alert_log / core_file，这两张卡片会永远停在“待执行”。
            // 口径与手动巡检（上方 banner 分支）及启动恢复路径保持一致。
            const pipelineItem = itemTypes.find(item => item.code === 'pipeline_check');
            if (pipelineItem) {
              await pool.query(
                `UPDATE inspection_items SET status = 'completed', result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'pipeline_check'`,
                ['流水线巡检完成（详见日志列表）', inspectionId]
              );
            }

            const bannerItem = itemTypes.find(item => item.code === 'banner_alert');
            if (bannerItem) {
              const banners = stats.banners || [];
              const ignoredCount = stats.banner_ignored || 0;
              const activeCount = banners.length - ignoredCount;
              const bannerSummary = JSON.stringify({
                banners: banners,
                ignored_count: ignoredCount,
                active_count: activeCount
              });
              await pool.query(
                `UPDATE inspection_items SET status = ?, result_count = ?, result_summary = ?, end_time = NOW() WHERE inspection_id = ? AND item_code = 'banner_alert'`,
                [activeCount > 0 ? 'warning' : 'completed', banners.length, bannerSummary, inspectionId]
              );
            }

            // 更新巡检结果状态
            // 无论是定时任务还是手动触发，巡检完成后都需要人工确认，设置为待确认
            // 若 ulog/alert API 调不通，run_inspection.js 已把 status='failed' 写入并写好 report；
            // 这里不能再覆盖成 completed，否则会出现"列表页成功 + 详情页获取失败"的不一致
            const hasFetchError = !!(stats.ulog_fetch_error || stats.alert_fetch_error);
            await pool.query(
              `UPDATE inspection_result SET status = ?, end_time = NOW(), confirmed = 0 WHERE id = ?`,
              [hasFetchError ? 'failed' : 'completed', inspectionId]
            );

            await sendInspectionNotification(envIp, inspectionId, hasFetchError ? 'failed' : 'completed', result.stats);
          })
          .catch(async (err) => {
            const errorMsg = err.message || '';
            log.error(`[自动巡检] ID=${inspectionId} 失败: ${errorMsg}`);

            await pool.query(
              `UPDATE inspection_result SET status = 'failed', report = ? WHERE id = ?`,
              [errorMsg, inspectionId]
            );

            await sendInspectionNotification(envIp, inspectionId, 'failed', {});
          });

          } catch (err) {
        log.error(`[自动巡检] 环境 ${envIp} 创建巡检记录失败:`, err.message);
      }

      // 每个环境间隔2秒
      await new Promise(resolve => setTimeout(resolve, 2000));
    }

    log.info('[自动巡检] 执行完成');
  } catch (error) {
    log.error('[自动巡检] 执行失败:', error.message);
  }
}/**
 * 发送巡检完成通知
 * @param {string} envIp - 环境IP
 * @param {number} inspectionId - 巡检ID
 * @param {string} status - 状态 (completed/failed)
 * @param {Object} stats - 统计数据
 */
async function sendInspectionNotification(envIp, inspectionId, status, stats) {
  try {
    // 先检查环境是否启用自动通知
    const [envRows] = await pool.query(
      `SELECT notify_enabled FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`,
      [envIp]
    );

    if (!envRows.length || !envRows[0].notify_enabled) {
      log.info(`[巡检通知] 环境 ${envIp} 未启用自动通知，跳过`);
      return { success: false, message: '环境未启用自动通知' };
    }

    const alertConfig = externalService.alert.loadAlertConfig();

    if (!alertConfig.enabled) {
      log.info(`[巡检通知] 告警功能未启用`);
      return { success: false, message: '告警功能未启用' };
    }

    const totalUlog = stats.total_ulog || 0;
    const failUlog = stats.fail_ulog || 0;
    const timeoutUlog = stats.timeout_ulog || 0;
    const totalAlert = stats.total_alert || 0;

    // Core 文件信息
    const appCores = stats.app_cores || [];
    const kernelCores = stats.kernel_cores || [];
    const totalCores = appCores.length + kernelCores.length;
    const hasCores = totalCores > 0;

    // 判断是否需要通知
    const isSuccess = status === 'completed';
    const hasAlert = totalAlert > 0;
    const hasFailure = failUlog > 0;
    const hasTimeout = timeoutUlog > 0;

    // 获取环境维护人信息
    const clusterInfo = await externalService.hardwareDb.getClusterInfo(envIp);
    const maintainerName = clusterInfo?.user_info || null;

    // 构建日志详情链接
    const apiPort = config.getApiPort();
    const localIp = config.getLocalIp();
    const publicBase = (process.env.OPS_PUBLIC_BASE_URL || `http://${localIp}:${apiPort}`) + (process.env.OPS_PUBLIC_BASE_PATH || '');
    const detailLink = `${publicBase}/log-detail.html?id=${inspectionId}`;

    // 构建消息
    const statusText = isSuccess ? '✅ 完成' : '❌ 失败';
    const alertText = hasAlert ? `，告警 **${totalAlert}** 条` : '';
    const failText = hasFailure ? `，失败 **${failUlog}** 条` : '';
    const timeoutText = hasTimeout ? `，超时 **${timeoutUlog}** 条` : '';

    // 尝试通过姓名在频道成员中搜索获取工号
    let maintainerUsername = null;
    let maintainerId = null;
    // 从配置获取通知频道ID
    const notifyChannelId = alertConfig.modules?.inspection?.notify_channel || alertConfig.default_channel || '';
    if (!notifyChannelId) {
      log.warn(`[巡检通知] 未配置通知频道，跳过频道通知`);
    }
    if (maintainerName && notifyChannelId) {
      try {
        const dim = new externalService.alert.DimAlert();
        const userInfo = await dim.searchUserInChannel(maintainerName, notifyChannelId);
        if (userInfo) {
          maintainerUsername = userInfo.username;
          maintainerId = userInfo.id;
          log.info(`[巡检通知] 找到维护人 ${maintainerName} -> 工号: ${maintainerUsername}`);
        } else {
          log.warn(`[巡检通知] 未在频道成员中找到 ${maintainerName}，仅显示姓名`);
        }
      } catch (err) {
        log.error(`[巡检通知] 搜索用户失败:`, err.message);
      }
    }


    // 构建core文件信息行
    let coreText = '';
    if (hasCores) {
      coreText = `\n**Core文件**: ⚠️ 发现 ${totalCores} 个（应用 ${appCores.length} 个，内核 ${kernelCores.length} 个）`;
    }

    // 发送私信给维护人（不再发送到群频道）
    if (maintainerUsername) {
      try {
        const privateMessage = `### 🔍 环境巡检通知

**环境IP**: ${envIp}
**巡检ID**: ${inspectionId}
**状态**: ${statusText}${coreText}
**结果**: 总操作 ${totalUlog} 条${failText}${timeoutText}${alertText}

[查看详情](${detailLink})`;
        const dim = new externalService.alert.DimAlert();
        await dim.sendToUser(maintainerUsername, privateMessage);
        log.info(`[巡检通知] ID=${inspectionId} 维护人通知发送成功: ${maintainerUsername}`);
      } catch (err) {
        log.error(`[巡检通知] ID=${inspectionId} 维护人通知发送失败:`, err.message);
      }
    } else {
      log.warn(`[巡检通知] ID=${inspectionId} 未找到维护人工号，跳过通知`);
    }

    return { success: true };
  } catch (err) {
    log.error(`[巡检通知] ID=${inspectionId} 发送失败:`, err.message);
    return { success: false, error: err.message };
  }
}

/**
 * 从被采集环境读取采集日志，提取失败原因
 * 通过 SSH 到主控节点读取 /sf/log/today/lmt_collection_log.log
 * @param {string} envIp - 环境IP（主控节点）
 * @returns {Promise<{hasError: boolean, summary: string, failedNodes: string[], clusterErrors: string[]}|null>}
 */
async function getCollectionLogFromEnv(envIp) {
  try {
    const authInfo = await externalService.hardwareDb.getClusterAuthInfo(envIp);
    if (!authInfo.password) {
      log.warn(`[采集日志] 环境 ${envIp} 无密码，无法读取日志`);
      return null;
    }

    const password = authInfo.password;
    const sshUser = authInfo.ssh_user || 'root';
    const sshPort = authInfo.ssh_port || 22;

    const safePassword = String(password).replace(/['$`\\]/g, '');
    const safeEnvIp = String(envIp).replace(/['$`\\]/g, '');
    const safeSshUser = String(sshUser).replace(/['$`\\]/g, '');
    const safeSshPort = String(sshPort).replace(/[^0-9]/g, '');

    // 读取采集日志，只取 ERROR 行（避免大日志传输）
    const cmd = `sshpass -p '${safePassword}' ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 -p ${safeSshPort} ${safeSshUser}@${safeEnvIp} "grep 'ERROR' /sf/log/today/lmt_collection_log.log 2>/dev/null | tail -50" 2>/dev/null`;

    const { exec } = require('child_process');
    const { promisify } = require('util');
    const execAsync = promisify(exec);

    const { stdout } = await execAsync(cmd, { timeout: 30000 });
    if (!stdout || !stdout.trim()) {
      return { hasError: false, summary: '', failedNodes: [], clusterErrors: [] };
    }

    const errorLines = stdout.trim().split('\n').filter(l => l.includes('ERROR'));
    if (errorLines.length === 0) {
      return { hasError: false, summary: '', failedNodes: [], clusterErrors: [] };
    }

    const failedNodes = [];
    const clusterErrors = [];
    const diskFullPaths = []; // 记录磁盘满的路径，后续查分区

    for (const line of errorLines) {
      // 匹配: failed download file ... from X.X.X.X, error: XXX
      const downloadMatch = line.match(/failed download file .*? from (\d+\.\d+\.\d+\.\d+), error: (.+)/);
      if (downloadMatch) {
        const ip = downloadMatch[1];
        const errReason = downloadMatch[2].trim();
        // 去重：同一个 IP 可能有多条错误（.tgz + _result.json）
        if (!failedNodes.find(n => n.ip === ip)) {
          failedNodes.push({ ip, error: errReason });
        }
        // 记录磁盘满的路径
        if (errReason.includes('No space left on device')) {
          const pathMatch = line.match(/failed download file (.*?) from/);
          if (pathMatch) {
            diskFullPaths.push({ ip, path: pathMatch[1].trim() });
          }
        }
        continue;
      }

      // 匹配集群级错误: failed update cluster progress data / failed copy cluster files / failed to merge ...
      const clusterMatch = line.match(/ERROR: (failed (?:update|copy|merge)[^,]+),?\s*error: (.+)/);
      if (clusterMatch) {
        const action = clusterMatch[1].trim();
        const errReason = clusterMatch[2].trim();
        // 去重
        if (!clusterErrors.find(e => e.action === action)) {
          clusterErrors.push({ action, error: errReason });
        }
      }
    }

    if (failedNodes.length === 0 && clusterErrors.length === 0) {
      return { hasError: false, summary: '', failedNodes: [], clusterErrors: [] };
    }

    // 如果有磁盘满的路径，查对应节点的分区信息
    let diskInfoLines = [];
    if (diskFullPaths.length > 0) {
      // 按节点分组查询
      const ipsToCheck = [...new Set(diskFullPaths.map(p => p.ip))];
      for (const ip of ipsToCheck) {
        const paths = diskFullPaths.filter(p => p.ip === ip).map(p => p.path);
        const safeSshUserLocal = String(sshUser).replace(/['$`\\]/g, '');
        const safePasswordLocal = String(password).replace(/['$`\\]/g, '');
        // 用 df 查出出错路径所在的分区
        const dfCmd = `sshpass -p '${safePasswordLocal}' ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 -p ${sshPort} ${safeSshUserLocal}@${ip} "df -h ${paths.join(' ')} 2>/dev/null" 2>/dev/null`;
        try {
          const { stdout: dfOut } = await execAsync(dfCmd, { timeout: 15000 });
          if (dfOut && dfOut.trim()) {
            const dfLines = dfOut.trim().split('\n');
            for (const dl of dfLines) {
              const parts = dl.split(/\s+/);
              if (parts.length >= 6 && parts[parts.length - 2] !== 'Avail') {
                const mount = parts[parts.length - 1];
                const size = parts[1];
                const used = parts[2];
                const avail = parts[3];
                const usePct = parts[4];
                diskInfoLines.push(`${ip}: ${mount} (${size} total, ${avail} avail, ${usePct} used) - 写入路径: ${paths.join(', ')}`);
              }
            }
          }
        } catch (dfErr) {
          log.warn(`[采集日志] 查询 ${ip} 分区信息失败: ${dfErr.message}`);
        }
      }
    }

    // 构建摘要
    const summaryParts = [];
    if (failedNodes.length > 0) {
      summaryParts.push(`${failedNodes.length} 个节点采集失败:`);
      for (const n of failedNodes) {
        const friendly = n.error.includes('No space left on device') ? '磁盘满' :
                         n.error.includes('Operation not permitted') ? '权限拒绝' :
                         n.error.includes('Connection refused') ? '连接被拒绝' :
                         n.error.includes('timed out') ? '连接超时' : n.error;
        summaryParts.push(`- ${n.ip}: ${friendly}`);
      }
    }
    if (clusterErrors.length > 0) {
      summaryParts.push(`集群级错误:`);
      for (const e of clusterErrors) {
        summaryParts.push(`- ${e.action}: ${e.error}`);
      }
    }
    if (diskInfoLines.length > 0) {
      summaryParts.push(`磁盘分区详情:`);
      for (const d of diskInfoLines) {
        summaryParts.push(`- ${d}`);
      }
    }

    return {
      hasError: true,
      summary: summaryParts.join('\n'),
      failedNodes: failedNodes.map(n => n.ip),
      clusterErrors: clusterErrors.map(e => e.action)
    };
  } catch (err) {
    log.warn(`[采集日志] 读取环境 ${envIp} 日志失败: ${err.message}`);
    return null;
  }
}

/**
 * 获取集群节点分区信息
 * @param {string} envIp - 环境IP（主控节点）
 * @returns {Promise<string>} 分区信息字符串
 */
async function getClusterDiskInfo(envIp) {
  try {
    // 获取集群所有节点IP
    const nodeIps = await externalService.hardwareDb.getClusterNodeIps(envIp);
    if (!nodeIps || nodeIps.length === 0) {
      return '';
    }

    const authInfo = await externalService.hardwareDb.getClusterAuthInfo(envIp);
    if (!authInfo.password) {
      return '';
    }

    const password = authInfo.password;
    const sshUser = authInfo.ssh_user || 'root';
    const sshPort = authInfo.ssh_port || 22;

    const safePassword = String(password).replace(/['$`\\]/g, '');
    const safeSshUser = String(sshUser).replace(/['$`\\]/g, '');
    const safeNodeIps = nodeIps.map(ip => String(ip).replace(/['$`\\]/g, '')).join(' ');

    // SSH执行df命令获取分区信息
    const checkDiskCmd = `for ip in ${safeNodeIps}; do echo "=== $ip ==="; sshpass -p '${safePassword}' ssh -o StrictHostKeyChecking=no -o ConnectTimeout=5 -p ${sshPort} ${safeSshUser}@$ip "df -h | grep -E '/sf/data/local|/sf/log|/$'" 2>/dev/null; done`;

    const { exec } = require('child_process');
    const { promisify } = require('util');
    const execAsync = promisify(exec);

    try {
      const { stdout } = await execAsync(checkDiskCmd, { timeout: 60000 });
      if (!stdout.trim()) {
        return '';
      }

      // 解析输出，提取关键分区信息
      const lines = stdout.split('\n');
      const result = [];
      let currentNode = '';

      for (const line of lines) {
        if (line.startsWith('===')) {
          if (currentNode && result.length > 0) {
            result.push(''); // 节点之间空行分隔
          }
          currentNode = line.replace(/===/g, '').trim();
          result.push(`**节点: ${currentNode}**`);
        } else if (line.trim()) {
          // 提取分区大小信息
          const parts = line.split(/\s+/);
          if (parts.length >= 6) {
            const mount = parts[parts.length - 1];
            const used = parts[parts.length - 3];
            const available = parts[parts.length - 2];
            const usePercent = parts[parts.length - 4];
            result.push(`- ${mount}: ${used}/${used + available} (${usePercent})`);
          }
        }
      }

      return result.length > 0 ? '\n\n**分区信息**:\n' + result.join('\n') : '';
    } catch (execErr) {
      log.warn(`[分区信息] 执行失败: ${execErr.message}`);
      return '';
    }
  } catch (err) {
    log.warn(`[分区信息] 获取失败: ${err.message}`);
    return '';
  }
}

/**
 * 发送环境错误通知给维护人（私信）
 * @param {string} envIp - 环境IP
 * @param {string} errorType - 错误类型（采集失败/巡检失败/密码获取失败等）
 * @param {string} errorMsg - 错误信息
 */
async function sendEnvErrorNotification(envIp, errorType, errorMsg) {
  try {
    // 先检查环境是否启用自动通知
    const [envRows] = await pool.query(
      `SELECT notify_enabled FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`,
      [envIp]
    );

    if (!envRows.length || !envRows[0].notify_enabled) {
      log.info(`[错误通知] 环境 ${envIp} 未启用自动通知，跳过`);
      return { success: false, message: '环境未启用自动通知' };
    }

    const alertConfig = externalService.alert.loadAlertConfig();

    if (!alertConfig.enabled) {
      log.info(`[错误通知] 告警功能未启用`);
      return { success: false, message: '告警功能未启用' };
    }

    // 获取环境维护人信息
    const clusterInfo = await externalService.hardwareDb.getClusterInfo(envIp);
    const maintainerName = clusterInfo?.user_info || null;

    if (!maintainerName) {
      log.warn(`[错误通知] 环境 ${envIp} 未找到维护人，跳过通知`);
      return { success: false, message: '未找到维护人' };
    }

    // 从配置获取通知频道ID
    const notifyChannelId = alertConfig.modules?.inspection?.notify_channel || alertConfig.default_channel || '';

    // 搜索维护人工号
    let maintainerUsername = null;
    if (maintainerName && notifyChannelId) {
      try {
        const dim = new externalService.alert.DimAlert();
        const userInfo = await dim.searchUserInChannel(maintainerName, notifyChannelId);
        if (userInfo) {
          maintainerUsername = userInfo.username;
          log.info(`[错误通知] 找到维护人 ${maintainerName} -> 工号: ${maintainerUsername}`);
        }
      } catch (err) {
        log.error(`[错误通知] 搜索用户失败:`, err.message);
      }
    }

    if (!maintainerUsername) {
      log.warn(`[错误通知] 环境 ${envIp} 未找到维护人工号，跳过通知`);
      return { success: false, message: '未找到维护人工号' };
    }

    // 构建消息
    // 采集失败时获取分区信息
    let diskInfo = '';
    if (errorType.includes('采集')) {
      diskInfo = await getClusterDiskInfo(envIp);
    }

    const message = `### ⚠️ 环境异常通知

**环境IP**: ${envIp}
**错误类型**: ${errorType}
**错误信息**: ${errorMsg}
${diskInfo}

请及时处理。`;

    const dim = new externalService.alert.DimAlert();
    await dim.sendToUser(maintainerUsername, message);
    log.info(`[错误通知] 环境 ${envIp} 通知发送成功: ${maintainerUsername}`);

    return { success: true };
  } catch (err) {
    log.error(`[错误通知] 环境 ${envIp} 发送失败:`, err.message);
    return { success: false, error: err.message };
  }
}


// ==================== TestClaw 环境级 Cron 配置 ====================

/**
 * 获取所有环境的 TestClaw cron 配置
 * GET /api/testclaw/env-crons
 */
router.get('/api/testclaw/env-crons', async (req, res) => {
  try {
    const [envs] = await pool.query(
      `SELECT env_key, cluster_ip AS env_ip,
              csc_codex_stability_enabled,
              csc_codex_reliability_enabled,
              csc_codex_stability_cron,
              csc_codex_reliability_cron
       FROM ${productScope.rows('env_info')}
       WHERE csc_codex_stability_enabled = 1 OR csc_codex_reliability_enabled = 1`
    );
    // 同时返回 env_key 用于前端 cron 缓存的 key（兼容旧 env_ip）
    res.json({ success: true, data: envs, defaultCron: getTestclawDefaultCron() });
  } catch (err) {
    log.error('[TestClaw env-crons GET]', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

/**
 * 批量更新环境的巡检 cron 配置（只剩 CSC-Codex 一组）
 * PATCH /api/testclaw/env-crons
 * Body: { updates: [{ env_ip, csc_codex_stability_cron, csc_codex_reliability_cron }, ...] }
 * cron 传 null 表示恢复使用默认配置
 *
 * 路径名沿用 testclaw，是历史原因（前端已在这个 URL 上）；TestClaw/CSC-SSH
 * 两组 cron 已随通道下线，传进来也不再写库——否则前端留着旧请求会把已废弃的
 * 列悄悄改掉。
 */
router.patch('/api/testclaw/env-crons', async (req, res) => {
  try {
    const { updates } = req.body;
    if (!Array.isArray(updates) || updates.length === 0) {
      return res.status(400).json({ success: false, message: 'updates 为空' });
    }
    for (const item of updates) {
      if (!item.env_ip && !item.env_key) continue;
      const fields = [];
      const values = [];
      if (item.csc_codex_stability_cron !== undefined) {
        fields.push('csc_codex_stability_cron = ?');
        values.push(item.csc_codex_stability_cron === null ? getTestclawDefaultCron() : String(item.csc_codex_stability_cron).trim());
      }
      if (item.csc_codex_reliability_cron !== undefined) {
        fields.push('csc_codex_reliability_cron = ?');
        values.push(item.csc_codex_reliability_cron === null ? getTestclawDefaultCron() : String(item.csc_codex_reliability_cron).trim());
      }
      if (fields.length === 0) continue;
      // 兼容 env_key（推荐）和旧 env_ip（cluster_ip）
      const whereVal = item.env_key || item.env_ip;
      const isEnvKey = typeof whereVal === 'string' && net.isIP(whereVal) === 0;
      values.push(whereVal);
      await pool.query(
        `UPDATE env_info SET ${fields.join(', ')} WHERE ${isEnvKey ? 'env_key' : 'cluster_ip'} = ?${productScope.writeClause()}`,
        values
      );
    }
    refreshTestClawCronCache();
    res.json({ success: true });
  } catch (err) {
    log.error('[TestClaw env-crons PATCH]', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// ==================== 存储列表 ====================
router.get('/api/ops/storage', async (req, res) => {
  try {
    const data = req.productCode ? [] : await hardwareDb.getStorageList();
    res.json({ data });
  } catch (error) {
    log.error('[存储] 查询失败:', error.message);
    res.status(500).json({ error: error.message });
  }
});

// ==================== AI 巡检提示词模板 ====================
// 公共模板存 config/inspect.yaml.prompt_template，环境级覆盖存 env_info.custom_prompt

// 读取公共提示词模板
router.get('/api/ops/inspection-prompt/template', (req, res) => {
  try {
    const tpl = getCommonPromptTemplate();
    res.json({ success: true, data: { template: tpl } });
  } catch (err) {
    log.error('[InspectionPrompt] 读取公共模板失败:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 保存公共提示词模板
router.put('/api/ops/inspection-prompt/template', async (req, res) => {
  try {
    const { template } = req.body || {};
    if (typeof template !== 'string') {
      return res.status(400).json({ success: false, message: 'template 必填且为字符串' });
    }
    const old = config.loadInspectConfig() || { inspect: {} };
    const newCfg = {
      inspect: {
        ...(old.inspect || {}),
        prompt_template: template
      }
    };
    const ok = config.saveInspectConfig(newCfg);
    if (config.clearInspectConfigCache) config.clearInspectConfigCache();
    res.json({ success: ok, data: { template } });
  } catch (err) {
    log.error('[InspectionPrompt] 保存公共模板失败:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 读取环境级自定义提示词
router.get('/api/ops/inspection-prompt/env', async (req, res) => {
  try {
    const { cluster_ip } = req.query;
    if (!cluster_ip) return res.status(400).json({ success: false, message: 'cluster_ip 必填' });
    const [rows] = await pool.query(
      `SELECT cluster_ip, custom_prompt FROM ${productScope.rows('env_info')} WHERE cluster_ip = ? LIMIT 1`,
      [cluster_ip]
    );
    if (rows.length === 0) return res.status(404).json({ success: false, message: '环境不存在' });
    res.json({ success: true, data: { cluster_ip, custom_prompt: rows[0].custom_prompt || '' } });
  } catch (err) {
    log.error('[InspectionPrompt] 读取环境提示词失败:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 保存环境级自定义提示词（空字符串表示恢复使用公共模板）
router.put('/api/ops/inspection-prompt/env', async (req, res) => {
  try {
    const { cluster_ip, custom_prompt } = req.body || {};
    if (!cluster_ip) return res.status(400).json({ success: false, message: 'cluster_ip 必填' });
    if (typeof custom_prompt !== 'string') return res.status(400).json({ success: false, message: 'custom_prompt 必填且为字符串' });
    const [result] = await pool.query(
      `UPDATE env_info SET custom_prompt = ? WHERE cluster_ip = ?${productScope.writeClause()}`,
      [custom_prompt || null, cluster_ip]
    );
    if (result.affectedRows === 0) return res.status(404).json({ success: false, message: '环境不存在' });
    res.json({ success: true, data: { cluster_ip, custom_prompt: custom_prompt || '' } });
  } catch (err) {
    log.error('[InspectionPrompt] 保存环境提示词失败:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 预览最终渲染后的 prompt（不创建任务，仅渲染）
/**
 * 按 env_info 一行推导巡检类型 —— 只看 CSC-Codex 这组开关。
 *
 * TestClaw 与 CSC-SSH 两个通道已下线，只有 CSC-Codex 会真实下发。
 * 预览和调度器必须调同一个函数，否则又是"预览显示的和实际跑的不一致"。
 * 以前预览写死 ['稳定性检查','可靠性检查']，跟任何环境都对不上。
 *
 * @param {object} row env_info 一行（需含 csc_codex_* 两列）
 * @param {boolean} respectCron true=还要看 cron 是否此刻到点（下发用）；
 *                             false=只要开关开就算（预览用，随时点开都要有结果）
 */
/**
 * ACG 环境的定时巡检凭据：从 env_info 自带的字段拼。
 *
 * 为什么单独一条路：ACG 没有硬件库记录，`getClusterAuthInfo()` 对它只会返回空 password。
 * 三套口令互不派生（与升级、AI运维手动下发同一口径）：
 *   前台（控制台）      ：acg_username + 按版本取列——3.2.0_P 起 front_password，更低版本 acg_password
 *   后台（SSH）          ：ssh_user / collect_password
 * **ACG 的 SSH 口令不加 `sangfornetwork` 后缀**——那是 HCI/SCP 的约定，加了反而登录失败。
 *
 * 缺 SSH 口令直接返回 null，由调用方跳过：宁可不下发，也不要拿半套凭据去巡检，
 * 那只会生成一堆"登录失败"的异常噪音。
 */
// ACG 控制台代际判定：3.2.0_P 起迁移到 30991 平台控制台，前台口令列是 front_password；
// 更低版本走 /xos 老控制台，前台口令列是 acg_password。
// 口径与升级执行器 scripts/upgrade/acg_console_upgrade.py 的 need_new_console() 完全一致 ——
// 升级 / 定时巡检 / 手动下发预填三处必须同源，否则会出现“升级能登、巡检登不上”。
const ACG_NEW_CONSOLE_MIN_VERSION = [3, 2, 0, 'P', 0];

function acgVersionKey(text) {
  const m = /(\d+)\.(\d+)\.(\d+)(?:_([A-Za-z]+)(\d*))?/.exec(String(text || ''));
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), String(m[4] || '').toUpperCase(), Number(m[5] || 0)];
}

function acgNeedNewConsole(text) {
  const key = acgVersionKey(text);
  if (!key) return false; // 版本未知按老控制台处理，与改造前行为一致
  for (let i = 0; i < ACG_NEW_CONSOLE_MIN_VERSION.length; i += 1) {
    if (key[i] === ACG_NEW_CONSOLE_MIN_VERSION[i]) continue;
    return key[i] > ACG_NEW_CONSOLE_MIN_VERSION[i];
  }
  return true;
}

function acgConsolePassword(row) {
  const r = row || {};
  const newPwd = String(r.front_password || '').trim();
  const legacyPwd = String(r.acg_password || '').trim();
  return acgNeedNewConsole(r.product_version) ? (newPwd || legacyPwd) : (legacyPwd || newPwd);
}

function acgCredentialFromEnvRow(env) {
  const r = env || {};
  const sshPassword = String(r.collect_password || '').trim();
  if (!sshPassword) return null;
  // 前台口令按控制台代际取列，见 acgConsolePassword() 注释
  const front = acgConsolePassword(r);
  return {
    productType: 'ACG',
    user: String(r.acg_username || '').trim() || 'admin',
    ssh_user: String(r.ssh_user || '').trim() || 'root',
    password: front,
    fullPassword: sshPassword,
  };
}

function deriveCscCodexTypes(row, respectCron) {
  const r = row || {};
  const due = (enabled, cron, key) => {
    if (!enabled) return false;
    if (!respectCron) return true;
    return shouldRunNow(cron || getTestclawDefaultCron(), key);
  };
  const out = [];
  if (due(r.csc_codex_stability_enabled, r.csc_codex_stability_cron, `csc-codex-stab-${r.cluster_ip}`)) {
    out.push('稳定性检查');
  }
  if (due(r.csc_codex_reliability_enabled, r.csc_codex_reliability_cron, `csc-codex-rel-${r.cluster_ip}`)) {
    out.push('可靠性检查');
  }
  return out;
}

router.post('/api/ops/inspection-prompt/preview', async (req, res) => {
  try {
    const { cluster_ip, test_types, custom_prompt } = req.body || {};
    if (!cluster_ip) return res.status(400).json({ success: false, message: 'cluster_ip 必填' });
    // 取环境配置（产品类型 + 实际开启的巡检类型）
    const [envRows] = await pool.query(
      `SELECT cluster_ip, csc_codex_stability_enabled, csc_codex_reliability_enabled,
              csc_codex_stability_cron, csc_codex_reliability_cron
         FROM ${productScope.rows('env_info')} WHERE cluster_ip = ? LIMIT 1`,
      [cluster_ip]
    );
    if (envRows.length === 0) return res.status(404).json({ success: false, message: '环境不存在' });
    // 类型来自和调度器同一个函数（respectCron=false：预览随时点开都要有结果，
    // 不因为"现在不是巡检时刻"就显示空）
    const types = (Array.isArray(test_types) && test_types.length > 0)
      ? test_types
      : deriveCscCodexTypes(envRows[0], false);
    const authInfo = await externalService.hardwareDb.getClusterAuthInfo(cluster_ip);
    const envData = {
      index: 1,
      envIp: cluster_ip,
      productType: authInfo?.productType || 'HCI',
      user: authInfo?.user || 'admin',
      ssh_user: authInfo?.ssh_user || 'root',
      password: authInfo?.password || '',
      // 空密码不加后缀：否则预览框里会显示一个光秃秃的 'sangfornetwork'，
      // 看着像真凭据其实不是
      fullPassword: authInfo?.password ? authInfo.password + 'sangfornetwork' : '',
      enabledTypes: types,
      testSuite: 'vstone.t'
    };
    // custom_prompt 优先用请求体传入（前端预览编辑中），否则读库
    let cp = custom_prompt;
    if (typeof cp !== 'string') {
      cp = await getEnvCustomPrompt(cluster_ip);
    }
    const rendered = renderInspectionPrompt([envData], cp || null);
    // task_id 占位（预览不含真实 task_id）
    const withTaskId = `${rendered}\n\ntask_id: <preview>`;
    // 一个巡检类型都没开 → 调度器根本不会下发，预览要如实说明
    const warning = types.length === 0
      ? '该环境未启用任何 CSC-Codex 巡检类型，定时任务不会对它下发巡检（预览仅供参考）'
      : null;
    res.json({ success: true, data: { prompt: withTaskId, using_custom: !!cp, types, warning } });
  } catch (err) {
    log.error('[InspectionPrompt] 预览渲染失败:', err.message);
    res.status(500).json({ success: false, message: err.message });
  }
});

// 巡检历史的版本/维护人映射：来自 env_info 与 hardware_db，按 5 分钟缓存。
// 服务端分页要在分页前把“版本/维护人”翻译成环境 IP 列表，不能只过滤当前页。
const inspectionMetaByProduct = new Map();

async function inspectionIpMeta() {
  const product = productScope.current();
  const cached = inspectionMetaByProduct.get(product);
  if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached;
  const facets = await externalService.opsDb.getInspectionFacets();
  const ips = await productScope.currentEnvironmentIps(pool, [...new Set(facets.map(r => r.env_ip).filter(Boolean))]);
  const versionByIp = {};
  const maintainerByIp = {};
  if (ips.length) {
    try {
      const envRows = await externalService.opsDb.getEnvironments();
      const envMap = new Map(envRows.map(e => [e.cluster_ip, e]));
      for (const ip of ips) {
        const env = envMap.get(ip);
        if (env && env.product_version) {
          const { version } = parseVersion(env.product_version);
          if (version) versionByIp[ip] = String(version);
        }
      }
    } catch (e) {
      log.warn(`[巡检历史] 筛选映射读取版本失败: ${e.message}`);
    }
    if (hardwarePool) {
      try {
        const mmap = await hardwareDb.getBatchClusterMaintainer(ips);
        for (const [ip, name] of (mmap instanceof Map ? mmap : new Map(Object.entries(mmap || {})))) {
          if (name) maintainerByIp[ip] = String(name);
        }
      } catch (e) {
        log.warn(`[巡检历史] 筛选映射读取维护人失败: ${e.message}`);
      }
    }
  }
  const meta = { at: Date.now(), versionByIp, maintainerByIp };
  inspectionMetaByProduct.set(product, meta);
  return meta;
}

module.exports = {
  init,
  router,
  runDailyCollectTask,
  runDailyInspectTask,
  checkScheduledTasks,
  runCscCodexScheduledTasks,
  rerunInspection,
  // 巡检任务超时阈值（分钟）。testclaw 列表接口的 on-read 兜底也用它，
  // 保证"调度器启用的生产"和"OPS_DISABLE_SCHEDULER=1 的测试环境"判定口径一致。
  tcTaskTimeoutMinutes: () => TC_TASK_TIMEOUT_MINUTES,
  loadCollectConfig: () => externalService?.collect?.loadCollectConfig(),
  // 仅供单元测试使用，不对外提供服务接口
  _internal: {
    splitMaintainer,
    queryUserConfigForMaintainer,
    pickCodexRuntimeForMaintainer,
    dispatchCscCodexSession,
    runSingleCscCodexInspection,
    // 提示词渲染：手动下发（前端）和定时任务（这里）必须同一套口径，
    // 靠单测把两边的字段语义钉死
    renderInspectionPrompt,
    renderWithCommonTemplate,
    renderEnvPlaceholders,
    deriveCscCodexTypes,
    buildInspectionSessionTitle,
    setPoolForTest: (p) => { pool = p; }
  }
};
