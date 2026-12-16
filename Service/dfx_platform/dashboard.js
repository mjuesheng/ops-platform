/**
 * 看板页面(dashboard.html)相关API模块
 */

const productScope = require('./inspection_product_scope');
const express = require('express');
const router = express.Router();

// 数据库连接池和外部服务（从server.js传入）
let pool = null;
let externalService = null;

/**
 * 初始化模块
 */
function init(dbPool, extService) {
  pool = dbPool;
  externalService = extService;
  return router;
}

// ==================== 监控概览 ====================
router.get('/api/dashboard/monitor-summary', async (req, res) => {
  try {
    // 通过 externalService 获取环境列表
    const envList = await externalService.opsDb.getEnvironments();

    let total = envList.length;
    let monitored = 0;
    const collectErrors = [];

    for (const env of envList) {
      if (env.monitor_enabled === 1) monitored++;

      // 检查最近24小时采集失败
      // 注：实际采集状态需要查询 env_collect_log 表
    }

    // 查询最近24小时采集失败的环境
    const [failedCollects] = await pool.query(
      `SELECT DISTINCT env_ip
       FROM ${productScope.rows('env_collect_log')}
       WHERE status = 'failed'
         AND create_time >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
       ORDER BY env_ip`
    );

    res.json({
      total,
      monitored,
      collectErrors: failedCollects.map(r => r.env_ip)
    });
  } catch (error) {
    console.error('[dashboard/monitor-summary] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 环境健康概览 ====================
router.get('/api/dashboard/health-summary', async (req, res) => {
  try {
    // 通过 externalService 获取环境列表（包含计算后的 status）
    const envList = await externalService.opsDb.getEnvironments();

    // 统计环境状态
    let total = envList.length;
    let storageAlertCount = 0, offlineAlertCount = 0;

    for (const env of envList) {
      // 解析告警
      if (env.alerts) {
        try {
          const alerts = typeof env.alerts === 'string' ? JSON.parse(env.alerts) : env.alerts;
          if (alerts.storageAlerts?.length > 0) storageAlertCount++;
          if (alerts.offlineNodes?.length > 0) offlineAlertCount++;
        } catch {}
      }
    }

    res.json({
      total,
      storageAlerts: storageAlertCount,
      offlineAlerts: offlineAlertCount
    });
  } catch (error) {
    console.error('[dashboard/health-summary] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 运维概览 ====================
router.get('/api/dashboard/ops-summary', async (req, res) => {
  try {
    // 自动运维启用数（inspect_enabled 或 collect_enabled）
    const [opsStats] = await pool.query(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN inspect_enabled = 1 THEN 1 ELSE 0 END) as inspectEnabled,
        SUM(CASE WHEN collect_enabled = 1 THEN 1 ELSE 0 END) as collectEnabled,
        SUM(CASE WHEN inspect_enabled = 1 OR collect_enabled = 1 THEN 1 ELSE 0 END) as anyEnabled
       FROM ${productScope.rows('env_info')}`
    );

    // 运维产生的 issue 数量（关联了 env_ip 的 issue）
    const [issueStats] = await pool.query(
      `SELECT COUNT(*) as total FROM ${productScope.rows('issue_info')} WHERE env_ip IS NOT NULL AND env_ip != ''`
    );

    res.json({
      total: opsStats[0]?.total || 0,
      inspectEnabled: opsStats[0]?.inspectEnabled || 0,
      collectEnabled: opsStats[0]?.collectEnabled || 0,
      anyEnabled: opsStats[0]?.anyEnabled || 0,
      issueCount: issueStats[0]?.total || 0
    });
  } catch (error) {
    console.error('[dashboard/ops-summary] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== Issue 统计 ====================
router.get('/api/dashboard/issue-summary', async (req, res) => {
  try {
    // 按状态统计
    const [statusStats] = await pool.query(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = '开启' OR status = '待处理' THEN 1 ELSE 0 END) as openCount,
        SUM(CASE WHEN status = '关闭' OR status = '已解决' THEN 1 ELSE 0 END) as closedCount,
        SUM(CASE WHEN status = '处理中' THEN 1 ELSE 0 END) as processingCount
       FROM ${productScope.rows('issue_info')}`
    );

    // 按严重程度统计
    const [severityStats] = await pool.query(
      `SELECT severity, COUNT(*) as count
       FROM ${productScope.rows('issue_info')}
       WHERE severity IS NOT NULL
       GROUP BY severity
       ORDER BY count DESC`
    );

    // 按负责人统计（Top 5）
    const [ownerStats] = await pool.query(
      `SELECT owner, COUNT(*) as count
       FROM ${productScope.rows('issue_info')}
       WHERE owner IS NOT NULL AND owner != ''
       GROUP BY owner
       ORDER BY count DESC
       LIMIT 5`
    );

    res.json({
      status: statusStats[0] || { total: 0, openCount: 0, closedCount: 0, processingCount: 0 },
      severity: severityStats,
      owners: ownerStats
    });
  } catch (error) {
    console.error('[dashboard/issue-summary] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 看板汇总数据 ====================
router.get('/api/dashboard/summary', async (req, res) => {
  try {
    const { version } = req.query;

    // 构建版本过滤条件
    const versionFilter = version ? 'WHERE version = ?' : '';
    const params = version ? [version] : [];

    // 测试套统计
    const [suiteRows] = await pool.query(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = '执行中' THEN 1 ELSE 0 END) as running,
        SUM(CASE WHEN status = '已完成' THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN status = '待执行' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status = '失败' THEN 1 ELSE 0 END) as failed,
        SUM(CASE WHEN status = '中断' THEN 1 ELSE 0 END) as interrupted
       FROM ${productScope.rows('pipeline_info')} ${versionFilter}`,
      params
    );

    // 环境统计（使用 externalService 获取带 status 的数据）
    const envList = await externalService.opsDb.getEnvironments();
    let envTotal = envList.length;
    let envIdle = 0, envInUse = 0, envError = 0;
    for (const env of envList) {
      if (env.status === '空闲') envIdle++;
      else if (env.status === '使用中') envInUse++;
      else if (env.status === '异常' || env.status === '离线') envError++;
    }

    // 问题统计
    const [issueRows] = await pool.query(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = '待处理' THEN 1 ELSE 0 END) as open
       FROM ${productScope.rows('issue_info')}`
    );

    // 按类型统计
    const [byTypeRows] = await pool.query(
      `SELECT suite_type as type, COUNT(*) as count
       FROM ${productScope.rows('pipeline_info')} ${versionFilter}
       GROUP BY suite_type`,
      params
    );

    // 按责任人统计
    const [byOwnerRows] = await pool.query(
      `SELECT tester as owner,
        COUNT(*) as total,
        SUM(CASE WHEN status = '执行中' THEN 1 ELSE 0 END) as running,
        SUM(CASE WHEN status = '已完成' THEN 1 ELSE 0 END) as completed,
        SUM(CASE WHEN status = '失败' THEN 1 ELSE 0 END) as failed
       FROM ${productScope.rows('pipeline_info')} ${versionFilter}
       GROUP BY tester
       ORDER BY total DESC
       LIMIT 10`,
      params
    );

    res.json({
      suite: suiteRows[0] || { total: 0, running: 0, completed: 0, pending: 0, failed: 0, interrupted: 0 },
      env: { total: envTotal, idle: envIdle, inUse: envInUse, error: envError },
      issue: issueRows[0] || { total: 0, open: 0 },
      byType: byTypeRows,
      byOwner: byOwnerRows
    });
  } catch (error) {
    console.error('[dashboard/summary] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 问题列表 ====================
router.get('/api/issues', async (req, res) => {
  try {
    const { status, severity, limit = 20, offset = 0 } = req.query;

    let query = `SELECT * FROM ${productScope.rows('issue_info')} WHERE 1=1`;
    const params = [];

    if (status) {
      query += ' AND status = ?';
      params.push(status);
    }
    if (severity) {
      query += ' AND severity = ?';
      params.push(severity);
    }

    query += ' ORDER BY create_time DESC LIMIT ? OFFSET ?';
    params.push(parseInt(limit), parseInt(offset));

    const [rows] = await pool.query(query, params);

    // 获取总数
    let countQuery = `SELECT COUNT(*) as total FROM ${productScope.rows('issue_info')} WHERE 1=1`;
    const countParams = [];
    if (status) {
      countQuery += ' AND status = ?';
      countParams.push(status);
    }
    if (severity) {
      countQuery += ' AND severity = ?';
      countParams.push(severity);
    }
    const [countRows] = await pool.query(countQuery, countParams);

    res.json({ data: rows, total: countRows[0].total });
  } catch (error) {
    console.error('[issues] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 看板概览数据 ====================
router.get('/api/dashboard/overview', async (req, res) => {
  try {
    const [envRows] = await pool.query(`SELECT COUNT(*) as total FROM ${productScope.rows('env_info')}`);
    const [idleRows] = await pool.query(`SELECT COUNT(*) as total FROM ${productScope.rows('env_info')} WHERE status = '空闲'`);
    const [busyRows] = await pool.query(`SELECT COUNT(*) as total FROM ${productScope.rows('env_info')} WHERE status = '使用中'`);
    const [warningRows] = await pool.query(`SELECT COUNT(*) as total FROM ${productScope.rows('env_info')} WHERE status = '异常'`);
    const [taskRows] = await pool.query(
      `SELECT COUNT(*) as total FROM ${productScope.rows('task_info')} WHERE DATE(create_time) = CURDATE()`
    );
    const [runningRows] = await pool.query(
      `SELECT COUNT(*) as total FROM ${productScope.rows('task_info')} WHERE status = 'running'`
    );

    res.json({
      totalEnvs: envRows[0].total,
      idleEnvs: idleRows[0].total,
      busyEnvs: busyRows[0].total,
      warningEnvs: warningRows[0].total,
      todayTasks: taskRows[0].total,
      runningTasks: runningRows[0].total
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 最近任务列表 ====================
router.get('/api/dashboard/recent-tasks', async (req, res) => {
  try {
    const { limit = 10 } = req.query;

    const [rows] = await pool.query(
      `SELECT t.id, t.task_name, t.status, t.priority, t.create_time, t.start_time, t.end_time,
              e.cluster_ip as env_ip, p.name as pipeline_name
       FROM ${productScope.rows('task_info', 't')}
       LEFT JOIN ${productScope.rows('env_info', 'e')} ON t.env_id = e.id
       LEFT JOIN ${productScope.rows('pipeline_info', 'p')} ON t.pipeline_id = p.id
       ORDER BY t.create_time DESC
       LIMIT ?`,
      [parseInt(limit)]
    );

    res.json({ data: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 环境使用趋势 ====================
router.get('/api/dashboard/env-trend', async (req, res) => {
  try {
    const { days = 7 } = req.query;

    const [rows] = await pool.query(
      `SELECT DATE(create_time) as date,
              COUNT(*) as total_tasks,
              SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) as completed_tasks,
              SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) as failed_tasks
       FROM ${productScope.rows('task_info')}
       WHERE create_time >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
       GROUP BY DATE(create_time)
       ORDER BY date`,
      [parseInt(days)]
    );

    res.json({ data: rows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 执行器状态 ====================
router.get('/api/dashboard/executors', async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, name, ip, port, status, last_heartbeat, running_tasks
       FROM executor
       ORDER BY last_heartbeat DESC`
    );

    const now = new Date();
    const enrichedRows = rows.map(row => {
      const lastHeartbeat = row.last_heartbeat ? new Date(row.last_heartbeat) : null;
      const isOnline = lastHeartbeat && (now - lastHeartbeat) < 2 * 60 * 1000;
      return { ...row, online: isOnline };
    });

    res.json({ data: enrichedRows });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== 版本对比数据 ====================
router.get('/api/dashboard/compare', async (req, res) => {
  try {
    // 获取所有版本列表
    const [versionRows] = await pool.query(
      `SELECT DISTINCT version FROM ${productScope.rows('pipeline_info')} ORDER BY version DESC`
    );
    const versions = versionRows.map(r => r.version);

    // 获取每个版本的统计数据
    const versionStats = [];
    for (const version of versions) {
      const [suiteRows] = await pool.query(
        `SELECT
          COUNT(*) as total,
          SUM(CASE WHEN status = '执行中' THEN 1 ELSE 0 END) as running,
          SUM(CASE WHEN status = '已完成' THEN 1 ELSE 0 END) as completed,
          SUM(CASE WHEN status = '待执行' THEN 1 ELSE 0 END) as pending,
          SUM(CASE WHEN status = '失败' THEN 1 ELSE 0 END) as failed,
          SUM(CASE WHEN status = '中断' THEN 1 ELSE 0 END) as interrupted
         FROM ${productScope.rows('pipeline_info')} WHERE version = ?`,
        [version]
      );

      const [issueRows] = await pool.query(
        `SELECT COUNT(*) as open FROM ${productScope.rows('issue_info')} WHERE status = '待处理'`
      );

      versionStats.push({
        version,
        suite: suiteRows[0] || { total: 0, running: 0, completed: 0, pending: 0, failed: 0 },
        issue: { open: issueRows[0]?.open || 0 }
      });
    }

    res.json({
      versions,
      data: versionStats
    });
  } catch (error) {
    console.error('[dashboard/compare] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 最近活动时间线 ====================
router.get('/api/dashboard/recent-activities', async (req, res) => {
  try {
    const { version, limit = 10 } = req.query;
    const limitInt = parseInt(limit);

    // 分别查询三种活动，然后合并
    let activities = [];

    // 测试套活动
    const versionFilter = version ? 'WHERE version = ?' : '';
    const suiteQuery = `SELECT 'suite' as type, id, name as title, status, tester as operator, update_time as time, version, CONCAT('流水线 #', id, ' ', name) as summary FROM ${productScope.rows('pipeline_info')} WHERE update_time IS NOT NULL ${version ? 'AND version = ?' : ''} ORDER BY update_time DESC LIMIT ?`;
    const suiteParams = version ? [version, limitInt] : [limitInt];
    const [suiteRows] = await pool.query(suiteQuery, suiteParams);
    activities.push(...suiteRows);

    // 采集活动
    const [collectRows] = await pool.query(
      `SELECT 'collect' as type, id, env_ip as title, status, '系统' as operator, create_time as time, '' as version, CONCAT('采集 ', env_ip) as summary FROM ${productScope.rows('env_collect_log')} WHERE create_time IS NOT NULL ORDER BY create_time DESC LIMIT ?`,
      [limitInt]
    );
    activities.push(...collectRows);

    // 巡检活动
    const [inspectRows] = await pool.query(
      `SELECT 'inspect' as type, id, env_ip as title, status, COALESCE(inspector, '系统') as operator, create_time as time, '' as version, CONCAT('巡检 ', env_ip) as summary FROM ${productScope.rows('inspection_result')} WHERE create_time IS NOT NULL ORDER BY create_time DESC LIMIT ?`,
      [limitInt]
    );
    activities.push(...inspectRows);

    // 按时间排序并取前 limit 条
    activities.sort((a, b) => new Date(b.time) - new Date(a.time));
    activities = activities.slice(0, limitInt);

    // 格式化时间
    const formattedActivities = activities.map(a => ({
      ...a,
      timeStr: formatTimeAgo(a.time)
    }));

    res.json({ data: formattedActivities });
  } catch (error) {
    console.error('[dashboard/recent-activities] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 环境巡检状态 ====================
router.get('/api/dashboard/env-status', async (req, res) => {
  try {
    const { days = 7 } = req.query;

    // 通过 externalService 获取环境列表
    const envList = await externalService.opsDb.getEnvironments();
    const envIps = envList.map(e => e.cluster_ip);

    // 获取最近巡检结果
    const [inspectResults] = await pool.query(
      `SELECT env_ip, status, end_time, create_time
       FROM ${productScope.rows('inspection_result')}
       WHERE create_time >= DATE_SUB(NOW(), INTERVAL ? DAY)
       ORDER BY create_time DESC`,
      [parseInt(days)]
    );

    // 获取最近采集结果
    const [collectResults] = await pool.query(
      `SELECT env_ip, status, update_time, create_time
       FROM ${productScope.rows('env_collect_log')}
       WHERE create_time >= DATE_SUB(NOW(), INTERVAL ? DAY)
       ORDER BY create_time DESC`,
      [parseInt(days)]
    );

    // 按环境分组，取最新记录
    const latestInspect = {};
    for (const r of inspectResults) {
      if (!latestInspect[r.env_ip]) {
        latestInspect[r.env_ip] = r;
      }
    }

    const latestCollect = {};
    for (const r of collectResults) {
      if (!latestCollect[r.env_ip]) {
        latestCollect[r.env_ip] = r;
      }
    }

    // 统计
    const stats = {
      total: envIps.length,
      inspected: Object.keys(latestInspect).length,
      notInspected: envIps.length - Object.keys(latestInspect).length,
      collectSuccess: collectResults.filter(r => r.status === 'completed').length,
      collectFailed: collectResults.filter(r => r.status === 'failed').length,
      inspectFailed: inspectResults.filter(r => r.status === 'failed').length
    };

    // 未巡检环境列表
    const notInspectedEnvs = envIps.filter(ip => !latestInspect[ip]);

    // 采集/巡检失败的环境
    const failedEnvs = new Set([
      ...collectResults.filter(r => r.status === 'failed').map(r => r.env_ip),
      ...inspectResults.filter(r => r.status === 'failed').map(r => r.env_ip)
    ]);

    res.json({
      stats,
      notInspectedEnvs,
      failedEnvs: Array.from(failedEnvs),
      latestInspect,
      latestCollect
    });
  } catch (error) {
    console.error('[dashboard/env-status] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 问题统计 ====================
router.get('/api/dashboard/issue-stats', async (req, res) => {
  try {
    const { days = 7 } = req.query;

    // 最近N天问题统计
    const [recentStats] = await pool.query(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN severity = '紧急' THEN 1 ELSE 0 END) as urgent,
        SUM(CASE WHEN severity = '高' THEN 1 ELSE 0 END) as high,
        SUM(CASE WHEN severity = '中' THEN 1 ELSE 0 END) as medium,
        SUM(CASE WHEN severity = '低' THEN 1 ELSE 0 END) as low,
        SUM(CASE WHEN status = '待处理' THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN status = '处理中' THEN 1 ELSE 0 END) as processing,
        SUM(CASE WHEN status = '已解决' THEN 1 ELSE 0 END) as resolved
       FROM ${productScope.rows('issue_info')}
       WHERE create_time >= DATE_SUB(NOW(), INTERVAL ? DAY)`,
      [parseInt(days)]
    );

    // 按环境统计问题
    const [byEnv] = await pool.query(
      `SELECT env_ip, COUNT(*) as count
       FROM ${productScope.rows('issue_info')}
       WHERE create_time >= DATE_SUB(NOW(), INTERVAL ? DAY)
         AND env_ip IS NOT NULL AND env_ip != ''
       GROUP BY env_ip
       ORDER BY count DESC
       LIMIT 10`,
      [parseInt(days)]
    );

    // 总问题数（不限时间）
    const [totalStats] = await pool.query(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN status = '待处理' THEN 1 ELSE 0 END) as pending
       FROM ${productScope.rows('issue_info')}`
    );

    res.json({
      recent: recentStats[0] || {},
      byEnv: byEnv,
      total: totalStats[0] || {}
    });
  } catch (error) {
    console.error('[dashboard/issue-stats] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 异常 TopN ====================
/**
 * 聚合异常事件，返回最近 N 条异常用于 L1 Dashboard TopN
 * GET /api/dashboard/anomalies?limit=6
 */
router.get('/api/dashboard/anomalies', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 6;
    const anomalies = [];

    // 1. 流水线失败（最近24小时，从 pipeline_build 表）
    try {
      const [pipelineFailures] = await pool.query(
        `SELECT env_ip, pipeline_name, create_time
         FROM ${productScope.rows('pipeline_build')}
         WHERE status = 'failed' AND create_time >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
         ORDER BY create_time DESC
         LIMIT ?`,
        [Math.floor(limit / 2)]
      );

      pipelineFailures.forEach(r => {
        anomalies.push({
          time: r.create_time,
          env_ip: r.env_ip,
          level: 'critical',
          message: `流水线「${r.pipeline_name}」失败`
        });
      });
    } catch (_) {}

    // 2. AI 巡检待确认（最近24小时）
    try {
      const [aiPending] = await pool.query(
        `SELECT cluster_ip, pending, create_time
         FROM ${productScope.rows('testclaw_results_new')}
         WHERE pending > 0 AND create_time >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
         ORDER BY create_time DESC
         LIMIT ?`,
        [Math.floor(limit / 2)]
      );

      aiPending.forEach(r => {
        anomalies.push({
          time: r.create_time,
          env_ip: r.cluster_ip,
          level: 'warning',
          message: `AI巡检 ${r.pending} 个待确认`
        });
      });
    } catch (_) {}

    // 按时间倒序，取 top N
    anomalies.sort((a, b) => new Date(b.time) - new Date(a.time));
    res.json({ success: true, data: anomalies.slice(0, limit) });
  } catch (error) {
    console.error('[dashboard/anomalies] 错误:', error);
    res.status(500).json({ error: error.message });
  }
});

// ==================== 辅助函数 ====================
function formatTimeAgo(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  const now = new Date();
  const diff = Math.floor((now - date) / 1000);

  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)}分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}小时前`;
  if (diff < 604800) return `${Math.floor(diff / 86400)}天前`;
  return date.toLocaleDateString('zh-CN');
}

module.exports = {
  init,
  router
};