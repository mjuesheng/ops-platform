#!/usr/bin/env node
/**
 * 巡检执行脚本
 * 用法: node run_inspection.js --type scp --ip 198.51.100.72 --user admin --ssh-user sysadm --password "Test@123" --start 2026-04-09 --end 2026-04-10
 */

const path = require('path');
const mysql = require('mysql2/promise');

const inspection = require('./inspection_service');
const { formatLocalDate } = require('../utils/date');

// 解析命令行参数
function parseArgs() {
  const args = {
    type: 'hci',
    ip: null,
    user: 'admin',
    ssh_user: 'root',
    password: null,
    start: null,
    end: null,
    inspection_id: null,
    db_host: null,
    db_port: 3306,
    db_user: null,
    db_password: '',
    db_name: null
  };

  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const key = arg.substring(2).replace(/-/g, '_');
      const value = argv[i + 1];
      if (value && !value.startsWith('--')) {
        args[key] = value;
        i++;
      }
    }
  }

  return args;
}


/**
 * 解析SCP状态
 */
function parseScpState(state, status) {
  if (status === 4) return '超时';
  if (state === 'finish') return '完成';
  if (state === 'failure') return '失败';
  return state || '未知';
}

/**
 * 解析SCP告警状态
 */
function parseScpAlertStatus(status) {
  if (status === 1) return '已处理';
  if (status === 0) return '未处理';
  return '未知';
}

/**
 * 保存去重后的日志到数据库
 */
async function saveDeduplicatedLogsToDb(conn, inspectionId, deduplicatedLogs) {
  if (!deduplicatedLogs || deduplicatedLogs.length === 0) {
    return 0;
  }

  let count = 0;

  for (const log of deduplicatedLogs) {
    const logType = log.log_type || 'hci_ulog';
    const logId = log.id || '';
    const occurrenceCount = log.occurrence_count || 1;
    const timePeriod = log.time_period || '';
    const tdTemplate = log.td_template || '';
    const result = log.result || {};

    try {
      if (logType === 'hci_ulog') {
        // HCI ulog 字段 - status 已经在 log_processor 中处理好了
        await conn.execute(
          `INSERT INTO inspection_log
           (inspection_id, log_type, log_id, occurrence_count, time_period, td_template,
            hostname, target, type, description, status, errcode_tracing,
            object_type, operator, start_time, end_time)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [inspectionId, logType, logId, occurrenceCount, timePeriod, tdTemplate,
           result.hostname || '', result.target || '', result.type || '',
           result.description || '', result.status || '未知', result.errcode_tracing || '',
           result.object_type || '', result.operator || '',
           result.start_time || null, result.end_time || null]
        );
        count++;

      } else if (logType === 'hci_alert') {
        // HCI alert 字段
        await conn.execute(
          `INSERT INTO inspection_log
           (inspection_id, log_type, log_id, occurrence_count, time_period, td_template,
            hostname, target, type, description, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [inspectionId, logType, logId, occurrenceCount, timePeriod, tdTemplate,
           result.hostname || '', result.target || '', result.type || '',
           result.description || '', '告警']
        );
        count++;

      } else if (logType === 'scp_ulog') {
        // SCP ulog 字段
        await conn.execute(
          `INSERT INTO inspection_log
           (inspection_id, log_type, log_id, occurrence_count, time_period, td_template,
            object_type, object_name, action, description, state, ha_result, error_code)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [inspectionId, logType, logId, occurrenceCount, timePeriod, tdTemplate,
           result.object_type || '', result.object_name || '', result.action || '',
           result.description || '', parseScpState(result.state, result.status),
           result.ha_result || '', result.error_code || '']
        );
        count++;

      } else if (logType === 'scp_alert') {
        // SCP alert 字段
        await conn.execute(
          `INSERT INTO inspection_log
           (inspection_id, log_type, log_id, occurrence_count, time_period, td_template,
            alarm_name, severity_level, status, object_type, object_name, description, suggestion, \`group\`)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [inspectionId, logType, logId, occurrenceCount, timePeriod, tdTemplate,
           result.alarm_name || '', result.severity_level || '',
           parseScpAlertStatus(result.status), result.object_type || '',
           result.object_name || '', result.description || '',
           result.suggestion || '', result.group || '']
        );
        count++;
      }
    } catch (err) {
      console.error(`[ERROR] 保存日志失败: ${err.message}`);
    }
  }

  return count;
}

// 更新巡检结果到数据库
async function updateInspectionResult(inspectionId, stats, status, report, dbConfig) {
  const conn = await mysql.createConnection({
    host: dbConfig.host,
    port: dbConfig.port || 3306,
    user: dbConfig.user,
    password: dbConfig.password || '',
    database: dbConfig.database
  });

  try {
    await conn.execute(
      `UPDATE inspection_result SET
        end_time = NOW(),
        total_ulog = ?,
        success_ulog = ?,
        fail_ulog = ?,
        timeout_ulog = ?,
        total_alert = ?,
        status = ?,
        report = ?
       WHERE id = ?`,
      [stats.total_ulog || 0, stats.success_ulog || 0, stats.fail_ulog || 0,
       stats.timeout_ulog || 0, stats.total_alert || 0, status, report, inspectionId]
    );
    console.log(`[INFO] 巡检结果已更新到数据库 (ID: ${inspectionId}, 状态: ${status})`);

    // 保存去重后的日志到数据库
    const allLogs = [
      ...(stats.deduplicated_ulog || []),
      ...(stats.deduplicated_alert || [])
    ];
    console.log(`[DEBUG] 准备保存日志: ulog=${(stats.deduplicated_ulog || []).length}, alert=${(stats.deduplicated_alert || []).length}, 总计=${allLogs.length}`);

    if (allLogs.length > 0) {
      const savedCount = await saveDeduplicatedLogsToDb(conn, inspectionId, allLogs);
      console.log(`[INFO] 保存去重日志到数据库: ${savedCount}条`);
    } else {
      console.log(`[DEBUG] 没有去重日志需要保存`);
    }
  } finally {
    await conn.end();
  }
}

/**
 * 流水线巡检：列出该环境所有启用流水线，统计昨天的执行情况
 * 每条流水线生成一条 inspection_log 记录，target=流水线名称，log_id=pipeline_id
 * - 有执行记录：description = "通过X/失败Y/总Z，最后执行时间T"，status=0（全通过）或1（有失败）
 * - 无执行记录：description = "未执行"，status=3（跳过）
 */
async function runPipelineCheck({ envIp, start, end, inspectionId, dbConfig }) {
  const mysql = require('mysql2/promise');
  const conn = await mysql.createConnection({
    host: dbConfig.host,
    user: dbConfig.user,
    password: dbConfig.password,
    database: dbConfig.database,
    charset: 'utf8mb4'
  });

  try {
    // 1. 查询本环境在巡检时间范围内有 case_result 的所有流水线
    //    pipeline_config.env_ips 经常为空，不能用作过滤，改用 case_result.env_info 直接匹配
    //    a) 先从 case_result 中找本环境范围内的所有 pipeline_id（不区分状态）
    //    b) 再回查 pipeline_config 拿流水线名（缺失时回退到 pipeline_info）
    const [caseRows] = await conn.query(
      `SELECT pipeline_id, COUNT(*) AS total,
              SUM(CASE WHEN status = 'pass' OR status = 'success' THEN 1 ELSE 0 END) AS pass_count,
              SUM(CASE WHEN status = 'fail' OR status = 'error' OR status = 'failed' OR status = 'Failed' OR status = 'Error' THEN 1 ELSE 0 END) AS fail_count,
              MAX(start_time) AS last_exec_time
       FROM case_result
       WHERE env_info = ? AND start_time >= ? AND start_time < ?
       GROUP BY pipeline_id`,
      [envIp, start, end]
    );

    // case_result 里查到的 pipeline_id 列表
    const pipelineIds = caseRows.map(r => r.pipeline_id).filter(Boolean);
    // 执行统计（key=pipeline_id）
    const executionStats = {};
    for (const r of caseRows) {
      executionStats[r.pipeline_id] = {
        total: r.total,
        pass: r.pass_count,
        fail: r.fail_count,
        lastTime: r.last_exec_time
      };
    }

    // 2. 拿 pipeline_id 列表查 pipeline_config 取流水线名（前端常用名）
    let pipelines = [];
    if (pipelineIds.length > 0) {
      const [pcRows] = await conn.query(
        `SELECT pipeline_id, pipeline_name, catalog
         FROM pipeline_config
         WHERE pipeline_id IN (?)`,
        [pipelineIds]
      );
      const pcMap = new Map();
      for (const p of pcRows) pcMap.set(p.pipeline_id, p);

      // pipeline_config 缺失时回退到 pipeline_info
      const missingIds = pipelineIds.filter(pid => !pcMap.has(pid));
      if (missingIds.length > 0) {
        const [piRows] = await conn.query(
          `SELECT pipeline_id, name AS pipeline_name, catalog
           FROM pipeline_info
           WHERE pipeline_id IN (?)`,
          [missingIds]
        ).catch(() => []);
        for (const p of piRows) {
          if (!pcMap.has(p.pipeline_id)) pcMap.set(p.pipeline_id, p);
        }
      }

      pipelines = pipelineIds.map(pid => ({
        pipeline_id: pid,
        pipeline_name: pcMap.get(pid)?.pipeline_name || '-',
        catalog: pcMap.get(pid)?.catalog || ''
      }));
    }

    // 3. 为每条流水线生成一条 inspection_log
    let count = 0;
    const executedCount = Object.keys(executionStats).length;
    let summary = `${pipelines.length} 条流水线（已执行 ${executedCount} / 未执行 ${pipelines.length - executedCount}）`;
    for (const p of pipelines) {
      const stat = executionStats[p.pipeline_id];
      let description, status;
      if (stat) {
        description = `通过 ${stat.pass}/${stat.total}，失败 ${stat.fail}/${stat.total}，最后执行 ${stat.lastTime ? new Date(stat.lastTime).toLocaleString('zh-CN') : '-'}`;
        status = stat.fail > 0 ? 1 : 0;
      } else {
        description = `未执行（${start} 至 ${end} 无运行记录）`;
        status = 3;
      }
      await conn.execute(
        `INSERT INTO inspection_log
         (inspection_id, log_type, log_id, occurrence_count, time_period, td_template,
          hostname, target, type, description, status, errcode_tracing)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [inspectionId, 'pipeline_check', p.pipeline_id, 1,
         `${start} ~ ${end}`, '',
         envIp, p.pipeline_name || '-', 'pipeline_check',
         description, status, '']
      );
      count++;
    }

    return { count, summary };
  } finally {
    await conn.end();
  }
}

/**
 * 执行巡检（函数形式，供其他模块调用）
 */
async function executeInspection(options) {
  const {
    type = 'hci',
    ip,
    user = 'admin',
    password,
    start,
    end,
    inspection_id,
    dbConfig,
    items = []  // 巡检项列表，包含 script 类型的巡检项
  } = options;

  console.log(`\n正在执行 ${type.toUpperCase()} 环境巡检...`);
  console.log(`IP: ${ip}, 用户: ${user}`);
  console.log(`时间范围: ${start} ~ ${end}`);
  console.log(`巡检ID: ${inspection_id || '无'}`);
  console.log(`巡检项: ${items.length > 0 ? items.join(', ') : '默认(ulog+alert)'}\n`);

  // 执行内置巡检（ulog + alert）
  const stats = await inspection.runInspection(
    type,
    ip,
    user,
    password,
    start,
    end
  );

  // 执行脚本巡检项
  const scriptResults = [];
  if (items.length > 0) {
    const scriptItems = items.filter(item => item.type === 'script');
    for (const item of scriptItems) {
      if (!item.script_path) {
        console.log(`[WARN] 巡检项 ${item.code} 缺少 script_path，跳过`);
        continue;
      }

      try {
        console.log(`[INFO] 执行脚本巡检项: ${item.code}`);
        const result = await inspection.runScriptInspection({
          scriptPath: item.script_path,
          scriptParams: item.script_params,
          envIp: ip,
          password: password,
          startDate: start,
          endDate: end
        });

        scriptResults.push({
          code: item.code,
          ...result
        });

        console.log(`[INFO] 脚本巡检项 ${item.code} 完成: count=${result.count}, success=${result.success}`);
      } catch (err) {
        console.error(`[ERROR] 脚本巡检项 ${item.code} 执行失败: ${err.message}`);
        scriptResults.push({
          code: item.code,
          success: false,
          count: 0,
          summary: `执行失败: ${err.message}`,
          error: err.message
        });
      }
    }

    // 执行内置 pipeline_check 巡检项：列出该环境所有启用流水线，统计昨天执行情况
    if (items.some(item => item.code === 'pipeline_check')) {
      try {
        console.log(`[INFO] 执行流水线巡检 (pipeline_check)`);
        const pipelineResult = await runPipelineCheck({
          envIp: ip,
          start,
          end,
          inspectionId: inspection_id,
          dbConfig
        });
        scriptResults.push({
          code: 'pipeline_check',
          success: true,
          count: pipelineResult.count,
          summary: pipelineResult.summary
        });
        console.log(`[INFO] 流水线巡检完成: ${pipelineResult.count} 条流水线, ${pipelineResult.summary}`);
      } catch (err) {
        console.error(`[ERROR] 流水线巡检执行失败: ${err.message}`);
        scriptResults.push({
          code: 'pipeline_check',
          success: false,
          count: 0,
          summary: `执行失败: ${err.message}`,
          error: err.message
        });
      }
    }
  }

  const deduplicatedCount = (stats.deduplicated_ulog?.length || 0) + (stats.deduplicated_alert?.length || 0);

  console.log(`\n${'='.repeat(50)}`);
  console.log(`巡检结果:`);
  console.log(`  原始总操作数: ${stats.total_ulog || 0}`);
  console.log(`  成功: ${stats.success_ulog || 0}`);
  console.log(`  失败: ${stats.fail_ulog || 0}`);
  console.log(`  超时: ${stats.timeout_ulog || 0}`);
  console.log(`  原始告警数: ${stats.total_alert || 0}`);
  if (scriptResults.length > 0) {
    console.log(`  脚本巡检项:`);
    for (const sr of scriptResults) {
      console.log(`    - ${sr.code}: count=${sr.count}, success=${sr.success}`);
    }
  }
  if (stats.login_failed) {
    console.log(`  登录失败: True`);
  }
  console.log(`${'='.repeat(50)}\n`);

  // 更新数据库
  if (inspection_id && dbConfig) {
    const ulogCount = (stats.deduplicated_ulog || []).length;
    const alertCount = (stats.deduplicated_alert || []).length;
    // fetch_error 表示 ulog/alert API 调不通（socket hang up / 请求超时 / 网络异常），结果不可信
    // 此时即使 ulog/alert 都为 0，也不能算"无数据"，应标记为 failed 让用户知道要重巡检
    const hasFetchError = !!(stats.ulog_fetch_error || stats.alert_fetch_error);

    // 构建报告，包含详细错误信息
    let report;
    let status;
    if (stats.login_failed) {
      const errorMsg = stats.login_error || '未知错误';
      status = 'failed';
      report = `环境类型: ${type}\nIP: ${ip}\n用户: ${user}\n密码: ${password}\n时间: ${start} ~ ${end}\n状态: 登录失败\n错误详情: ${errorMsg}\n建议: 请检查用户名密码是否正确，或确认账户未被锁定`;
    } else if (hasFetchError) {
      status = 'failed';
      const errs = [];
      if (stats.ulog_fetch_error) errs.push(`操作日志获取失败: ${stats.ulog_fetch_error}`);
      if (stats.alert_fetch_error) errs.push(`告警日志获取失败: ${stats.alert_fetch_error}`);
      report = `环境类型: ${type}\nIP: ${ip}\n用户: ${user}\n时间: ${start} ~ ${end}\n状态: 获取失败（API 调不通）\n错误详情:\n  - ${errs.join('\n  - ')}\n建议: 请稍后重试，或检查平台 secret API 服务是否正常（socket hang up / 请求超时通常为网络抖动或平台负载高）`;
    } else if (ulogCount === 0 && alertCount === 0 && stats.total_ulog === 0) {
      // 未获取到数据但非登录失败的情况
      status = 'completed';
      report = `环境类型: ${type}\nIP: ${ip}\n用户: ${user}\n时间: ${start} ~ ${end}\n状态: 无数据\n去重后操作日志数: 0\n去重后告警日志数: 0\n提示: 指定时间范围内无日志数据`;
    } else {
      status = 'completed';
      report = `环境类型: ${type}\nIP: ${ip}\n用户: ${user}\n时间: ${start} ~ ${end}\n状态: 完成\n去重后操作日志数: ${ulogCount}\n去重后告警日志数: ${alertCount}\n超时日志数: ${stats.timeout_ulog || 0}`;
    }

    // 如果有脚本巡检结果，添加到报告中
    if (scriptResults.length > 0) {
      report += '\n\n脚本巡检项结果:';
      for (const sr of scriptResults) {
        report += `\n  - ${sr.code}: ${sr.summary || 'N/A'}`;
      }
    }

    await updateInspectionResult(parseInt(inspection_id), stats, status, report, dbConfig);
  }

  // 返回结果
  return {
    success: !stats.login_failed,
    inspection_id: inspection_id ? parseInt(inspection_id) : null,
    stats: {
      total_ulog: stats.total_ulog || 0,
      success_ulog: stats.success_ulog || 0,
      fail_ulog: stats.fail_ulog || 0,
      timeout_ulog: stats.timeout_ulog || 0,
      total_alert: stats.total_alert || 0,
      deduplicated_count: deduplicatedCount,
      login_failed: stats.login_failed || false,
      app_cores: stats.app_cores || [],
      kernel_cores: stats.kernel_cores || [],
      core_error: stats.core_error || null,
      banners: stats.banners || [],
      banner_ignored: stats.banner_ignored || 0,
      // 拉取失败标记必须带给调用方：ops.js 三个消费点靠这两个字段判断 hasFetchError，
      // 字段缺失时它们读到 undefined，会把已经判成 failed 的巡检再覆盖成 completed
      // （表现为“列表页成功、详情页无数据”）。
      ulog_fetch_error: stats.ulog_fetch_error || null,
      alert_fetch_error: stats.alert_fetch_error || null
    },
    script_results: scriptResults
  };
}

// 主函数（命令行入口）
async function main() {
  const args = parseArgs();

  // 设置默认时间
  if (!args.start || !args.end) {
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    args.start = args.start || formatLocalDate(yesterday);
    args.end = args.end || formatLocalDate(today);
  }

  // 数据库配置
  let dbConfig = null;
  if (args.db_host && args.db_name) {
    dbConfig = {
      host: args.db_host,
      port: parseInt(args.db_port) || 3306,
      user: args.db_user,
      password: args.db_password || '',
      database: args.db_name
    };
    console.log(`[INFO] 使用数据库: ${args.db_host}:${args.db_port}/${args.db_name}`);
  }

  // 执行巡检
  try {
    const result = await executeInspection({
      type: args.type,
      ip: args.ip,
      user: args.user,
      password: args.password,
      start: args.start,
      end: args.end,
      inspection_id: args.inspection_id,
      dbConfig: dbConfig
    });

    console.log(`\n__JSON_OUTPUT__:${JSON.stringify(result)}`);
    process.exit(result.success ? 0 : 1);

  } catch (err) {
    console.error(`[ERROR] 巡检失败: ${err.message}`);

    const result = {
      success: false,
      inspection_id: args.inspection_id ? parseInt(args.inspection_id) : null,
      stats: {
        total_ulog: 0,
        success_ulog: 0,
        fail_ulog: 0,
        timeout_ulog: 0,
        total_alert: 0,
        deduplicated_count: 0,
        login_failed: true
      },
      error: err.message
    };
    console.log(`\n__JSON_OUTPUT__:${JSON.stringify(result)}`);

    process.exit(1);
  }
}

module.exports = {
  executeInspection,
  updateInspectionResult
};

// 命令行入口
if (require.main === module) {
  main();
}