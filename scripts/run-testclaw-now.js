// 手动触发 CSC-Codex 定时巡检（TestClaw / CSC-SSH 通道已下线）
const mysql = require('mysql2/promise');

async function main() {
  const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT || '3306'),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASS || '',
    database: process.env.DB_NAME || 'dfx_ops_console',
    waitForConnections: true,
    connectionLimit: 5
  });

  const hwPool = mysql.createPool({
    host: process.env.HW_DB_HOST || 'localhost',
    port: parseInt(process.env.HW_DB_PORT || '3306'),
    user: process.env.HW_DB_USER || 'root',
    password: process.env.HW_DB_PASS || '',
    database: process.env.HW_DB_NAME || 'hardware_db',
    waitForConnections: true,
    connectionLimit: 5
  });

  // 动态加载 ops 模块（需要先设置模块级变量）
  const path = require('path');
  process.chdir('/root/workspace/dfx-ops-console/Service');

  // 使用 require 加载（ops.js 内部会从环境变量/配置初始化）
  const { runCscCodexScheduledTasks } = require('./dfx_platform/ops');

  // 检查是否需要先 init
  const dfx = require('./dfx_platform');
  if (dfx.ops && typeof dfx.ops.init === 'function') {
    // 检查是否已初始化（通过 pool 是否存在判断）
    const fs = require('fs');
    const opsCode = fs.readFileSync('./dfx_platform/ops.js', 'utf8');
    // 直接调用，假设 init 已在 server 启动时执行
  }

  console.log('开始执行 CSC-Codex 定时巡检...');
  await runCscCodexScheduledTasks();
  console.log('执行完成');

  await pool.end();
  await hwPool.end();
}

// 失败必须让退出码非 0，否则调用方（流水线/定时器）无法感知巡检失败
main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});