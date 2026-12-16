#!/usr/bin/env node
/**
 * 日志采集定时任务
 * 每天检查并采集前一天的环境日志
 */

const mysql = require('mysql2/promise');
const config = require('../../config');
const { formatLocalDate } = require('../utils/date');

// 配置
const DB_CONFIG = config.getDatabaseConfig();

// 触发每日采集
async function triggerDailyCollect(pool, collectConfig) {
  try {
    if (!collectConfig.environments || collectConfig.environments.length === 0) {
      console.log('[采集定时任务] 没有配置采集环境');
      return;
    }

    // 计算前一天日期（使用本地时间）
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = formatLocalDate(yesterday);
    const dateRange = `${dateStr},${dateStr}`;

    console.log(`[采集定时任务] 开始采集 ${dateStr} 的日志...`);

    const fetch = (await import('node-fetch')).default;
    const headers = { 'Content-Type': 'application/json' };
    if (collectConfig.collect_api?.token) {
      headers['Authorization'] = collectConfig.collect_api.token;
    }
    if (collectConfig.collect_api?.cookie) {
      headers['Cookie'] = collectConfig.collect_api.cookie;
    }

    for (const env of collectConfig.environments) {
      if (!env.enabled) {
        console.log(`[采集定时任务] 环境 ${env.env_ip} 已禁用，跳过`);
        continue;
      }

      // 检查是否已采集
      const [existing] = await pool.query(
        'SELECT id FROM env_collect_log WHERE env_ip = ? AND collect_date = ?',
        [env.env_ip, dateStr]
      );

      if (existing.length > 0) {
        console.log(`[采集定时任务] 环境 ${env.env_ip} 已有 ${dateStr} 的采集记录，跳过`);
        continue;
      }

      // 构建采集参数
      const collectParams = {
        td_number: '',
        ip: env.env_ip,
        product_id: collectConfig.default_params?.product_id || 1,
        username: collectConfig.default_params?.username || 'admin',
        password: env.password,
        http_port: collectConfig.default_params?.http_port || 443,
        ssh_user: collectConfig.default_params?.ssh_user || 'root',
        ssh_port: collectConfig.default_params?.ssh_port || 22,
        login_type: collectConfig.default_params?.login_type || 2,
        collect_type: collectConfig.default_params?.collect_type || 1,
        collect_ips: env.collect_ips || '',
        collect_log_date_range: dateRange,
        collect_log_ids: collectConfig.default_params?.collect_log_ids || 'ALL',
        ske_machine_ids: collectConfig.default_params?.ske_machine_ids || '',
        only_ske_machine: collectConfig.default_params?.only_ske_machine || 0,
        special_collect_ids: collectConfig.default_params?.special_collect_ids || '',
        special_collect_params: collectConfig.default_params?.special_collect_params || '',
        spc_collect_specials: collectConfig.default_params?.spc_collect_specials || ''
      };

      try {
        const apiUrl = `${collectConfig.collect_api.base_url}/collect`;
        const response = await fetch(apiUrl, {
          method: 'POST',
          headers: headers,
          body: JSON.stringify(collectParams)
        });

        const result = await response.json();

        if (result.code === 200) {
          const taskId = result.data;
          await pool.query(
            `INSERT INTO env_collect_log
             (env_ip, task_id, collect_ips, collect_log_date_range, special_collect_ids, status, collect_date)
             VALUES (?, ?, ?, ?, ?, 'running', ?)`,
            [env.env_ip, taskId, collectParams.collect_ips, dateRange, collectParams.special_collect_ids, dateStr]
          );
          console.log(`[采集定时任务] 环境 ${env.env_ip} 采集任务已创建: ${taskId}`);
        } else {
          console.error(`[采集定时任务] 环境 ${env.env_ip} 创建采集失败:`, result.msg);
        }
      } catch (err) {
        console.error(`[采集定时任务] 环境 ${env.env_ip} 采集请求失败:`, err.message);
      }

      // 每个环境间隔2秒，避免并发过多
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  } catch (error) {
    console.error('[采集定时任务] 每日采集失败:', error.message);
  }
}

// 主函数
async function main() {
  console.log('[采集定时任务] 启动...');

  const collectConfig = config.loadCollectConfig();
  if (!collectConfig) {
    console.error('[采集定时任务] 无法加载配置，退出');
    process.exit(1);
  }

  if (!collectConfig.schedule?.enabled) {
    console.log('[采集定时任务] 定时任务未启用，退出');
    process.exit(0);
  }

  const pool = mysql.createPool(DB_CONFIG);

  // 执行每日采集
  await triggerDailyCollect(pool, collectConfig);

  console.log('[采集定时任务] 执行完成，退出');
  pool.end();
  process.exit(0);
}

main().catch(err => {
  console.error('[采集定时任务] 主进程错误:', err);
  process.exit(1);
});
