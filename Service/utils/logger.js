/**
 * 日志工具模块
 * 根据配置文件输出日志到不同文件
 */

const fs = require('fs');
const path = require('path');
const { AsyncLocalStorage } = require('async_hooks');
const config = require('../../config');

// 请求上下文存储（用于日志中自动注入工号）
const requestContext = new AsyncLocalStorage();

// 配置缓存
let logConfig = null;
let logStreams = {};

// 当前日志日期（用于按日期轮转检测）
let currentDate = '';

// 默认配置
const DEFAULT_CONFIG = {
  log_dir: '/var/log/dfx-ops-console',
  debug_log_dir: '/var/log/dfx-ops-console-debug',
  inspection_log_subdir: 'inspections',
  logs: {
    api_server: { file: 'api_server.log', level: 'info' },
    ops: { file: 'ops.log', level: 'info' },
    pipeline: { file: 'pipeline.log', level: 'info' },
    scheduler: { file: 'scheduler.log', level: 'info' },
    collect: { file: 'collect.log', level: 'info' },
    gitlab: { file: 'gitlab.log', level: 'info' },
    ai: { file: 'ai.log', level: 'info' },
    ai_failure_analysis: { file: 'ai_failure_analysis.log', level: 'info' }
  },
  console: true,
  max_age_days: 30
};

/**
 * 加载日志配置
 */
function loadLogConfig() {
  if (logConfig) {
    return logConfig;
  }

  // 从 config 模块加载日志配置
  logConfig = { ...DEFAULT_CONFIG, ...config.loadLogConfig() };

  // 确保日志目录存在
  ensureLogDir();

  return logConfig;
}

/**
 * 获取当前日志目录（根据 debug 模式选择）
 * @returns {string} 日志目录路径
 */
function getActiveLogDir() {
  const logConfig = config.loadLogConfig(); return config.isDebugMode() ? (logConfig.debug_log_dir || logConfig.log_dir) : logConfig.log_dir;
}

/**
 * 确保日志目录存在
 */
function ensureLogDir() {
  const logDir = getActiveLogDir();
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
    console.log(`[Logger] 创建日志目录: ${logDir}`);
  }
}

/**
 * 获取当天日期字符串 (YYYY-MM-DD)
 */
function getTodayDate() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * 获取当前日志日期目录路径
 * @returns {string} 如 /var/log/dfx-ops-console-debug/2026-05-27
 */
function getLogDateDir() {
  const logDir = getActiveLogDir();
  const date = getTodayDate();
  return path.join(logDir, date);
}

/**
 * 确保当前日志日期目录存在，并更新 today 软链接
 */
function ensureLogDateDir() {
  const dateDir = getLogDateDir();
  if (!fs.existsSync(dateDir)) {
    fs.mkdirSync(dateDir, { recursive: true });
  }

  // 更新 today 软链接指向当天目录
  const logDir = getActiveLogDir();
  const todayLink = path.join(logDir, 'today');
  try {
    // 先删除旧链接（可能指向昨天）
    fs.unlinkSync(todayLink);
  } catch (_) { /* 不存在则忽略 */ }
  try {
    fs.symlinkSync(dateDir, todayLink);
  } catch (_) { /* 创建失败不阻塞日志写入 */ }

  return dateDir;
}

/**
 * 获取日志文件路径（在日期子目录下）
 * @param {string} module - 模块名
 * @returns {string} 日志文件完整路径
 */
function getLogPath(module) {
  const cfg = loadLogConfig();
  const logConf = cfg.logs[module] || { file: `${module}.log` };
  const dateDir = ensureLogDateDir();
  return path.join(dateDir, logConf.file);
}

/**
 * 清理超过保留天数的旧日志日期目录
 */
function cleanupOldLogs() {
  const cfg = loadLogConfig();
  const maxAgeDays = cfg.max_age_days || 30;
  const logDir = getActiveLogDir();
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

  let entries;
  try {
    entries = fs.readdirSync(logDir);
  } catch (_) { return; }

  for (const entry of entries) {
    const entryPath = path.join(logDir, entry);

    // 清理日期目录：YYYY-MM-DD
    const dateMatch = entry.match(/^(\d{4}-\d{2}-\d{2})$/);
    if (dateMatch) {
      const dirDate = new Date(dateMatch[1] + 'T00:00:00').getTime();
      if (dirDate < cutoff) {
        try {
          fs.rmSync(entryPath, { recursive: true, force: true });
          console.log(`[Logger] 清理旧日志目录: ${entry}`);
        } catch (_) { /* 忽略删除失败 */ }
      }
      continue;
    }

    // 清理旧格式日志文件（根目录下的 .log 文件，已不再写入）
    let stats;
    try {
      stats = fs.statSync(entryPath);
    } catch (_) { continue; }
    if (!stats.isDirectory() && entry.endsWith('.log') && stats.mtimeMs < cutoff) {
      try {
        fs.unlinkSync(entryPath);
        console.log(`[Logger] 清理旧格式日志: ${entry}`);
      } catch (_) { /* 忽略删除失败 */ }
    }
  }

  // 同时清理巡检日志子目录
  const inspectionDir = path.join(logDir, cfg.inspection_log_subdir || 'inspections');
  if (fs.existsSync(inspectionDir)) {
    try {
      const envDirs = fs.readdirSync(inspectionDir);
      for (const envDir of envDirs) {
        const envPath = path.join(inspectionDir, envDir);
        if (!fs.statSync(envPath).isDirectory()) continue;
        const inspFiles = fs.readdirSync(envPath);
        for (const f of inspFiles) {
          const fPath = path.join(envPath, f);
          try {
            if (fs.statSync(fPath).mtimeMs < cutoff) {
              fs.unlinkSync(fPath);
            }
          } catch (_) { /* 忽略 */ }
        }
        // 清理空目录
        try {
          if (fs.readdirSync(envPath).length === 0) {
            fs.rmdirSync(envPath);
          }
        } catch (_) { /* 忽略 */ }
      }
    } catch (_) { /* 忽略 */ }
  }
}


/**
 * 获取日志写入流（按日期目录轮转）
 * @param {string} logPath - 日志文件路径
 * @returns {fs.WriteStream}
 */
function getLogStream(logPath) {
  const today = getTodayDate();

  // 日期切换时关闭旧流，下次写入会自动创建新日期目录的流
  if (currentDate && currentDate !== today) {
    currentDate = today;
    Object.values(logStreams).forEach(stream => {
      if (stream && !stream.destroyed) stream.end();
    });
    logStreams = {};
  }

  currentDate = today;

  if (!logStreams[logPath]) {
    // 确保日期目录存在
    ensureLogDateDir();
    logStreams[logPath] = fs.createWriteStream(logPath, { flags: 'a' });
  }
  return logStreams[logPath];
}

/**
 * 格式化本地时间戳
 * @returns {string} 格式化的本地时间 (如 2026-04-09 11:33:29)
 */
function formatLocalTimestamp() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/**
 * 格式化日志消息
 * @param {string} level - 日志级别
 * @param {string} module - 模块名
 * @param {string} message - 日志消息
 * @returns {string} 格式化后的日志
 */
function formatLog(level, module, message) {
  const timestamp = formatLocalTimestamp();
  const store = requestContext.getStore();
  const employeeId = store?.employeeId;
  if (employeeId) {
    return `[${timestamp}] [${level.toUpperCase()}] [${module}] [${employeeId}] ${message}\n`;
  }
  // 获取不到工号时记录IP
  const clientIp = store?.clientIp;
  if (clientIp) {
    return `[${timestamp}] [${level.toUpperCase()}] [${module}] [${clientIp}] ${message}\n`;
  }
  return `[${timestamp}] [${level.toUpperCase()}] [${module}] ${message}\n`;
}

/**
 * 写入日志
 * @param {string} module - 模块名
 * @param {string} level - 日志级别
 * @param {string} message - 日志消息
 */
function writeLog(module, level, message) {
  const cfg = loadLogConfig();
  const logConf = cfg.logs[module] || { level: 'info' };

  // 检查日志级别
  const levels = ['debug', 'info', 'warn', 'error'];
  const currentLevel = levels.indexOf(logConf.level || 'info');
  const msgLevel = levels.indexOf(level);

  if (msgLevel < currentLevel) {
    return;
  }

  const formatted = formatLog(level, module, message);

  // 写入文件
  try {
    const logPath = getLogPath(module);
    const stream = getLogStream(logPath);
    stream.write(formatted);
  } catch (error) {
    console.error(`[Logger] 写入日志失败: ${error.message}`);
  }

  // 控制台输出
  if (cfg.console) {
    const consoleMsg = formatted.trim();
    if (level === 'error') {
      console.error(consoleMsg);
    } else if (level === 'warn') {
      console.warn(consoleMsg);
    } else {
      console.log(consoleMsg);
    }
  }
}

/**
 * 创建模块日志器
 * @param {string} module - 模块名
 * @returns {Object} 日志器对象
 */
function createLogger(module) {
  // 确保配置已加载
  loadLogConfig();

  // 兼容 console 风格的多参数调用：log.info('a:', b, c) → 'a: b c'
  const joinArgs = (args) => args.map(a =>
    typeof a === 'string' ? a :
    (a === undefined ? 'undefined' :
     a === null ? 'null' :
     (a instanceof Error ? a.stack : JSON.stringify(a)))
  ).join(' ');

  return {
    debug: (...args) => writeLog(module, 'debug', joinArgs(args)),
    info: (...args) => writeLog(module, 'info', joinArgs(args)),
    warn: (...args) => writeLog(module, 'warn', joinArgs(args)),
    error: (...args) => writeLog(module, 'error', joinArgs(args)),
    log: (...args) => writeLog(module, 'info', joinArgs(args))
  };
}


// 导出
module.exports = {
  createLogger,
  ensureLogDateDir,
  requestContext,
  cleanupOldLogs
};
