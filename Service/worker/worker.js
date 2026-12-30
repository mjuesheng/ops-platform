'use strict';

/**
 * Ops Platform 独立任务 worker。
 *
 * worker 复用现有领域任务函数和 scheduler-runtime，只负责进程生命周期。
 * 数据库 schema 迁移仍由独立发布步骤执行，worker 默认只检查已有数据库连接。
 */
process.env.OPS_PROCESS_ROLE = 'worker';

const isDebug = process.argv.includes('--debug');
if (!isDebug && !process.env.OPS_ENV) process.env.OPS_ENV = 'prod';

const config = require('../../config');
config.setDebugMode(isDebug);

const logger = require('../utils/logger');
const log = logger.createLogger('worker');
const dfxPlatform = require('../dfx_platform');
const externalService = require('../export_service');
const monitorModule = require('../api_server/modules/monitor');
const { createScheduler } = require('../api_server/scheduler-runtime');
const { shouldRunScheduler } = require('./process-role');

let scheduler = null;
let shuttingDown = false;

async function closePool(pool) {
  if (pool && typeof pool.end === 'function') await pool.end();
}

async function shutdown(signal = 'shutdown') {
  if (shuttingDown) return;
  shuttingDown = true;
  log.info(`[worker] 收到 ${signal}，开始停止任务和数据库连接`);
  scheduler?.stop();
  externalService.envHealth.stop();
  dfxPlatform.upgrade.stop();
  dfxPlatform.permission_auto_approve.stop();
  dfxPlatform.session_cleanup.stop();
  dfxPlatform.workspace_auto_update.stop();
  await closePool(externalService.opsDb.pool);
  log.info('[worker] 已停止');
}

async function startWorker() {
  if (!shouldRunScheduler()) {
    log.warn('[worker] 调度器被配置禁用，worker 不启动任务');
    return false;
  }

  // 发布流程应先执行 npm run migrate，再启动 worker。这里的查询只验证连接，
  // 避免 API 和 worker 同时承担 schema 变更职责。
  await externalService.opsDb.pool.query('SELECT 1');

  const opsRouter = dfxPlatform.ops.init(
    externalService.opsDb.pool,
    externalService.hardwareDb.pool,
    externalService,
    { schedulerOwner: true },
  );
  void opsRouter;

  const logDb = externalService.opsDb.pool;
  monitorModule.init(logDb, externalService.hardwareDb.pool);
  monitorModule.setEnvHealthModule(externalService.envHealth);
  externalService.envHealth.start(logDb, externalService.hardwareDb, monitorModule);
  dfxPlatform.upgrade.init(logDb, externalService, { schedulerOwner: true });
  dfxPlatform.permission_auto_approve.init(logDb, log);
  dfxPlatform.session_cleanup.init(logDb, log);
  dfxPlatform.workspace_auto_update.init(logDb, log);

  scheduler = createScheduler({
    ops: dfxPlatform.ops,
    opsWatchdog: dfxPlatform.ops_watchdog,
    reviewBatch: dfxPlatform.review_batch,
    db: logDb,
    cfg: config,
    logger,
    log,
    disabled: false,
  });
  scheduler.start();
  log.info('[worker] 独立任务 worker 已启动');
  return true;
}

async function main() {
  process.once('SIGTERM', () => void shutdown('SIGTERM').finally(() => process.exit(0)));
  process.once('SIGINT', () => void shutdown('SIGINT').finally(() => process.exit(0)));
  try {
    const started = await startWorker();
    if (!started) await shutdown('disabled');
  } catch (error) {
    log.error(`[worker] 启动失败: ${error?.stack || error?.message || String(error)}`);
    await shutdown('startup-failure');
    process.exitCode = 1;
  }
}

if (require.main === module) void main();

module.exports = { startWorker, shutdown, closePool };
