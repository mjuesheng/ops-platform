'use strict';

/**
 * 进程角色和定时任务归属判定。
 *
 * 默认保持历史行为，由 API 进程运行内嵌调度器。
 * API 设置 OPS_SCHEDULER_MODE=external 后只提供 HTTP 服务，独立 worker 接管任务。
 * OPS_DISABLE_SCHEDULER=1 优先级最高，适用于测试实例和故障排查。
 */
function isWorkerProcess(env = process.env) {
  return env.OPS_PROCESS_ROLE === 'worker';
}

function shouldRunScheduler(env = process.env) {
  if (env.OPS_DISABLE_SCHEDULER === '1') return false;
  if (isWorkerProcess(env)) return true;
  return env.OPS_SCHEDULER_MODE !== 'external';
}

module.exports = { isWorkerProcess, shouldRunScheduler };
