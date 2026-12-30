'use strict';

/**
 * API 进程内的运行时任务协调器。
 *
 * 该模块只负责定时器生命周期和错误边界，具体任务仍由领域模块提供。
 * 后续迁移到独立 worker 时，可以复用同一组任务函数和 stop 接口。
 */

function createNonOverlappingRunner(run, { onSkip = () => undefined } = {}) {
  let running = false;
  return async function runOnce() {
    if (running) {
      onSkip();
      return { skipped: true };
    }
    running = true;
    try {
      return { skipped: false, value: await run() };
    } finally {
      running = false;
    }
  };
}

function createScheduler({
  ops,
  opsWatchdog,
  reviewBatch,
  db,
  cfg,
  logger,
  log,
  disabled = process.env.OPS_DISABLE_SCHEDULER === '1',
  checkIntervalMs = 60 * 1000,
  logCleanupDelayMs = 35 * 1000,
} = {}) {
  if (!ops || !opsWatchdog || !reviewBatch || !db || !cfg || !logger || !log) {
    throw new TypeError('scheduler-runtime 缺少任务依赖');
  }

  const timers = new Set();
  let started = false;

  function registerTimer(timer) {
    timers.add(timer);
    return timer;
  }

  function start() {
    if (started) return false;
    started = true;
    if (disabled) {
      log.warn('[scheduler] disabled because OPS_DISABLE_SCHEDULER=1');
      return false;
    }

    const runScheduledCheck = createNonOverlappingRunner(
      () => ops.checkScheduledTasks(),
      { onSkip: () => log.warn('[定时任务] 上一轮通用任务检查仍在执行，跳过本轮') },
    );
    registerTimer(setInterval(() => {
      void runScheduledCheck().catch((err) =>
        log.error('[定时任务] 通用任务检查失败:', err?.message || String(err))
      );
    }, checkIntervalMs));
    log.info('[定时任务] 通用定时任务检查已启动');

    const watchdog = opsWatchdog.createWatchdog({ db, cfg, config: cfg });
    const watchdogTimer = registerTimer(setInterval(() => {
      watchdog.runOnce().catch((err) =>
        log.error('[定时任务] 巡检看门狗失败:', err?.message || String(err))
      );
    }, watchdog.params().scanIntervalMs));
    if (watchdogTimer.unref) watchdogTimer.unref();
    log.info('[定时任务] 巡检看门狗已启动（查进度 + 假死续跑）');

    let batchReclaiming = false;
    registerTimer(setInterval(() => {
      if (batchReclaiming) return;
      batchReclaiming = true;
      reviewBatch.reclaimStale(db)
        .catch((err) => log.error('[定时任务] 批次超时回收失败:', err?.message || String(err)))
        .finally(() => { batchReclaiming = false; });
    }, checkIntervalMs));

    let lastLogCleanupDate = null;
    const logCleanupCheck = () => {
      const now = new Date();
      const today = now.toISOString().slice(0, 10);
      if (now.getHours() === 4 && now.getMinutes() >= 5 && now.getMinutes() < 10 && lastLogCleanupDate !== today) {
        lastLogCleanupDate = today;
        try {
          logger.cleanupOldLogs();
          log.info('[定时任务] 旧日志清理完成');
        } catch (err) {
          log.error('[定时任务] 日志清理失败:', err?.message || String(err));
        }
      }
    };
    registerTimer(setInterval(logCleanupCheck, checkIntervalMs));
    registerTimer(setTimeout(() => {
      try {
        logger.cleanupOldLogs();
        log.info('[定时任务] 启动时旧日志清理完成');
      } catch (err) {
        log.error('[定时任务] 日志清理失败:', err?.message || String(err));
      }
      lastLogCleanupDate = new Date().toISOString().slice(0, 10);
    }, logCleanupDelayMs));
    log.info('[定时任务] 日志自动清理已启动');
    return true;
  }

  function stop() {
    for (const timer of timers) {
      clearInterval(timer);
      clearTimeout(timer);
    }
    timers.clear();
    started = false;
  }

  return { start, stop };
}

module.exports = { createNonOverlappingRunner, createScheduler };
