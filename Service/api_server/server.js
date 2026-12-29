/**
 * API Server 入口文件
 * 只负责初始化和注册各功能模块，不包含具体接口逻辑
 */

const express = require('express');
const cors = require('cors');
const path = require('path');
const compression = require('compression');

// 配置模块
const { redactBody } = require('./redact_body');
const config = require('../../config');

// 日志模块
const logger = require('../utils/logger');

// 检查是否调试模式（通过命令行参数 --debug）
const isDebug = process.argv.includes('--debug');

// 设置 debug 模式（供所有模块使用）
config.setDebugMode(isDebug);

const localTestAuth = isDebug && process.env.OPS_PLATFORM_TEST_AUTH === '1' &&
    process.env.OPS_ENV !== 'prod' && !process.argv.includes('--env=prod');
const platformTestRole = localTestAuth ? process.env.OPS_PLATFORM_TEST_ROLE || 'viewer' : null;
if (localTestAuth) {
    const { debug, production } = config.loadDatabaseConfig().platform_db || {};
    const sameDatabase = production && debug?.host === production.host &&
        Number(debug?.port || 3306) === Number(production.port || 3306) && debug?.database === production.database;
    if (!debug?.host || !debug.database || sameDatabase) {
        throw new Error('测试登录需要在 config/database.yaml 中配置独立的 platform_db.debug 数据库');
    }
}

const log = logger.createLogger('api_server');
const { requestContext } = logger;

// DFX Platform 功能模块
const dfxPlatform = require('../dfx_platform');

// 外部服务模块
const externalService = require('../export_service');

// Auth 模块（延迟加载，避免循环依赖）
let authModule = null;
function getAuthModule() {
    if (!authModule) {
        authModule = require('./modules/auth');
    }
    return authModule;
}

// 数据库迁移模块
// 生产环境设置 OPS_ENV=prod，让迁移脚本使用生产数据库配置
const runMigrations = (() => {
  if (!isDebug) {
    process.env.OPS_ENV = 'prod';
  }
  const migrateModule = require('../../database/migrate');
  return migrateModule.runMigrations;
})();

// 创建Express应用
const app = express();
const platformProducts = require('./modules/platform-products');
const platformSession = require('./modules/platform-session');
const PORT = process.env.OPS_LISTEN_PORT || config.getApiPort();

log.info(`启动模式: ${isDebug ? 'DEBUG' : 'PRODUCTION'}, 端口: ${PORT}, 本机IP: ${config.getLocalIp()}`);

// 中间件
app.use(cors());
app.use(compression());  // gzip 压缩响应，巡检历史等大 JSON 响应体可压缩 15~20 倍，显著降低传输耗时
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(['/api','/reports'], platformProducts.scope);

// API 请求日志中间件（记录所有 /api/ 请求）
app.use('/api/', (req, res, next) => {
    const start = Date.now();
    const method = req.method;
    const reqPath = req.path;
    const clientIp = req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
                     req.socket.remoteAddress?.replace('::ffff:', '') ||
                     '127.0.0.1';

    // 获取工号，获取不到时用 IP
    let employeeId = null;
    try {
        const userInfo = getAuthModule().getCurrentUser(req);
        if (userInfo && (userInfo.userid || userInfo.name)) {
            employeeId = userInfo.userid || userInfo.name;
        }
    } catch (_) { /* auth模块未初始化 */ }

    // 设置请求上下文（logger 自动读取）
    requestContext.run({ employeeId, clientIp }, () => {

    // 捕获响应完成后记录
    const originalEnd = res.end;
    res.end = function(...args) {
        const duration = Date.now() - start;
        const status = res.statusCode;
        const statusLevel = status >= 400 ? 'ERROR' : 'INFO';

        // 过滤敏感信息
        let logData = '';
        if (['POST', 'PUT', 'PATCH'].includes(method) && req.body) {
            logData = ` body=${JSON.stringify(redactBody(req.body))}`.substring(0, 500);
        }

        const logMsg = `[API] ${method} ${reqPath}${logData} → ${status} (${duration}ms)`;

        if (statusLevel === 'ERROR') {
            log.error(logMsg);
        } else {
            log.info(logMsg);
        }

        return originalEnd.apply(this, args);
    };

    next();

    }); // requestContext.run end
});

// 获取客户端IP
app.get('/api/client/ip', (req, res) => {
  const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() ||
             req.socket.remoteAddress?.replace('::ffff:', '') ||
             '127.0.0.1';
  res.json({ ip });
});

// 静态文件服务（Web UI）
const WEB_UI_PATH = path.join(__dirname, '../../Web_UI');
// 静态文件：版本靠 URL 中 `?v=` 参数控制，缓存策略按"能不能安全复用副本"分开。
app.use(express.static(WEB_UI_PATH, {
    setHeaders(res, path) {
        if (path.endsWith('.html')) {
            // 壳页面必须实时：app.html 里的 ?v= 决定加载哪版脚本，被缓存就会一直用旧脚本
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
        } else if (path.endsWith('.js') || path.endsWith('.css')) {
            // 只允许"存副本 + 每次回源校验"，不要 no-store。
            // no-store 让浏览器连副本都不留，于是每次整页刷新都要重下全部脚本
            // （实测 44 个 js/css 约 4.5MB，客户端 ~5 秒）；换成 no-cache 后
            // 内容没变返回 304 空响应，变了返回 200 新内容 —— 新鲜度不变，传输量归零。
            res.setHeader('Cache-Control', 'no-cache');
        }
    }
}));

// ==================== 初始化模块 ====================

// monitor 模块提前加载，供 env_health 初始化和路由注册共用
const monitorModule = require('./modules/monitor');

// 初始化数据库
externalService.opsDb.initDatabase()
  .then(async () => {
    log.info(`数据库初始化完成 (${isDebug ? 'DEBUG模式' : '生产模式'})`);
    // 自动执行待定迁移
    try {
      await runMigrations();
      log.info('[启动] 数据库迁移检查完成');
    } catch (err) {
      log.error('[启动] 数据库迁移失败:', err.message);
      process.exit(1);
    }
    // 启动环境健康检查（替代原 alertMonitor）
    const envHealth = require('../export_service/env_health');
    envHealth.start(externalService.opsDb, externalService.hardwareDb, monitorModule);
    monitorModule.setEnvHealthModule(envHealth);
    log.info('[启动] 环境健康检查已启动');
  })
  .catch(err => {
    log.error('数据库初始化失败:', err.message);
    process.exit(1);
  });

// 获取数据库连接池
const opsDbPool = externalService.opsDb.pool;
const hardwareDbPool = externalService.hardwareDb.pool;

// 初始化各功能模块并注册路由
const opsRouter = dfxPlatform.ops.init(opsDbPool, hardwareDbPool, externalService);
const dashboardRouter = dfxPlatform.dashboard.init(opsDbPool, externalService);
const envRouter = dfxPlatform.env.init(opsDbPool, hardwareDbPool, externalService);
const resourcePoolRouter = dfxPlatform.resourcePool.init(opsDbPool, hardwareDbPool, externalService);
const pipelineRouter = dfxPlatform.pipeline.init(opsDbPool, hardwareDbPool, externalService);
const { router: aiRouter, registerWebSocket: registerAiWebSocket } = dfxPlatform.ai.init(opsDbPool);
const aiSessionRouter = dfxPlatform.ai_session.init(opsDbPool);
const pipelineConfigRouter = dfxPlatform.pipeline_config.init(opsDbPool);
dfxPlatform.pipeline_config.setHardwarePool(hardwareDbPool);
dfxPlatform.pipeline_config.setOpsPool(opsDbPool);
const testSceneRouter = dfxPlatform.test_scene.init(opsDbPool);
const testPlanGridRouter = dfxPlatform.test_plan_grid.init(opsDbPool, log);
const batchOpsRouter = dfxPlatform.batch_ops.router;
const vmCleanRouter = dfxPlatform.vm_clean.router;
const mysqlMonitorRouter = dfxPlatform.mysql_monitor.init(opsDbPool);
const systemSettingsModule = dfxPlatform.system_settings.init(opsDbPool);
const systemSettingsRouter = systemSettingsModule.router;
const analysisSuiteModule = dfxPlatform.analysis_suite.init(opsDbPool);
const analysisSuiteRouter = analysisSuiteModule.router;
const upgradeRouter = dfxPlatform.upgrade.init(opsDbPool, externalService);
const testclawRouter = dfxPlatform.testclaw.init(opsDbPool, hardwareDbPool, config);
const experienceDraftRouter = dfxPlatform.experience_draft.init(opsDbPool, log);
const productKnowledgeRouter = dfxPlatform.product_knowledge.init(opsDbPool, log);
const runLifecycleRouter = dfxPlatform.run_lifecycle.init(opsDbPool, log);
const skillRegistryRouter = dfxPlatform.skill_registry.init(opsDbPool, log);
const experienceLibraryRouter = dfxPlatform.experience_library.init(opsDbPool, log);
const productLibraryRouter = dfxPlatform.product_library.init(opsDbPool, log);
const specialCheckRouter = dfxPlatform.special_check_library.init(opsDbPool, log);
const workspaceAgentRouter = dfxPlatform.workspace_agent_api.init(opsDbPool);
const credentialRouter = dfxPlatform.credential_api.init(opsDbPool);
const anomalyReviewRouter = dfxPlatform.anomaly_review_api.init(opsDbPool);
const anomalyItemRouter = dfxPlatform.anomaly_item_api.init(opsDbPool);
const mailRouter = dfxPlatform.mail.init();
const monitorRouter = monitorModule.init(opsDbPool, hardwareDbPool);
const { init: initAuth, handleOAuthCallback } = require('./modules/auth');
const authRouter = initAuth(opsDbPool, { testRole: platformTestRole });

app.use('/api/platform-products', platformProducts.router(opsDbPool));
app.use('/api/platform-monitor', platformSession.authorize, require('./modules/platform-monitor').createRouter({pool: opsDbPool}));
app.use('/api/platform-upgrade', platformSession.authorize, require('./modules/platform-upgrade').createRouter({pool: opsDbPool, external: externalService}));
app.use(require('../dfx_platform/inspection_product_scope').middleware(opsDbPool));
app.use(require('../dfx_platform/pipeline_product_guard').createPipelineProductGuard(opsDbPool));
// These newer pipeline APIs expose user-triggered background jobs or the
// latest build data. Keep the legacy pipeline read compatibility while making
// the new endpoints require an actual platform identity.
app.use((req, res, next) => {
    const path = req.path.replace(/\/$/, '');
    const protectedRoute = path === '/api/pipelines/sync-builds-batch'
        || path === '/api/pipelines/sync-builds-progress'
        || /^\/api\/pipelines\/[^/]+\/spec-results$/.test(path);
    return protectedRoute ? platformSession.requireAuthenticated(req, res, next) : next();
});
app.use(monitorRouter);
app.use(batchOpsRouter);
app.use(vmCleanRouter);
app.use(mysqlMonitorRouter);
app.use(systemSettingsRouter);
app.use(analysisSuiteRouter);
app.use('/api/auth', authRouter);
// OAuth 回调路由（不在 /api/ 下）
app.get('/oauth/callback', handleOAuthCallback);
app.use(opsRouter);  // ops 路由（不含升级，升级已拆分至 upgrade 模块）
app.use(upgradeRouter);  // 升级路由 /api/upgrade/*
app.use(dashboardRouter);
app.use(envRouter);
app.use(resourcePoolRouter);
app.use(pipelineRouter);
app.use(aiRouter);
app.use(aiSessionRouter);
app.use(pipelineConfigRouter);
app.use(testSceneRouter);
app.use(testPlanGridRouter);
app.use(testclawRouter);
app.use(experienceDraftRouter);
app.use(productKnowledgeRouter);
app.use(runLifecycleRouter);
app.use(skillRegistryRouter);
app.use(experienceLibraryRouter);
app.use(productLibraryRouter);
app.use(specialCheckRouter);
// 轮询最近活跃执行机的待审批权限并自动回复（shenma 起 codex 会覆盖免审批配置）
dfxPlatform.permission_auto_approve.init(opsDbPool, log);
// 定时清理超过保留天数的 csc-codex 运行时会话（config/session_cleanup.yaml）
// 注意：这两个 init 会自建定时器，不受 OPS_DISABLE_SCHEDULER 约束；
// 测试环境通过对应 yaml 的 enabled: false 关闭。
dfxPlatform.session_cleanup.init(opsDbPool, log);
// 定时把模板能力同步到已开启自动更新的执行机（config/workspace_auto_update.yaml）
dfxPlatform.workspace_auto_update.init(opsDbPool, log);
app.use(workspaceAgentRouter);
app.use(credentialRouter);
app.use(anomalyReviewRouter);
app.use(anomalyItemRouter);
app.use(mailRouter);

const fs = require('fs');
const UPGRADE_PKG_DIR = config.loadUpgradePkgConfig().upgrade_pkg?.mount_path || '/var/dfx-ops-console/upgrade_pkg';
if (!fs.existsSync(UPGRADE_PKG_DIR)) {
  fs.mkdirSync(UPGRADE_PKG_DIR, { recursive: true });
  log.info(`[启动] 已创建升级包目录: ${UPGRADE_PKG_DIR}`);
} else {
  log.info(`[启动] 升级包目录: ${UPGRADE_PKG_DIR}`);
}

// ==================== 调试接口 ====================

// 手动触发 CSC-Codex 定时巡检（TestClaw / CSC-SSH 通道已下线，此接口只驱动 CSC-Codex）
app.post('/api/debug/testclaw-trigger', async (req, res) => {
  try {
    await dfxPlatform.ops.runCscCodexScheduledTasks();
    res.json({ success: true, message: 'CSC-Codex 定时巡检已触发' });
  } catch (err) {
    log.error('[/api/debug/testclaw-trigger]', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

// ==================== 健康检查 ====================

app.get('/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// 根路径直接返回 app.html（不重定向，地址栏保持为 /）
function injectTitle(content) {
  const title = PORT === 8099 ? 'DFX运维平台(debug)' : 'DFX运维平台';
  content = content.replace(/<title>[^<]*<\/title>/, `<title>${title}</title>`);
  content = content.replace(/>稳定性测试平台</g, `>${title}<`);
  return content;
}

app.get('/', (req, res) => {
  const filePath = path.join(WEB_UI_PATH, 'app.html');
  let content = fs.readFileSync(filePath, 'utf8');
  content = injectTitle(content);
  // 壳页面不能缓存：app.html 里的 ?v= 是前端资源的版本号，壳被缓存住就会
  // 一直加载旧的 JS，改完修复用户刷新也看不到。
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.type('html').send(content);
});

// ==================== 错误处理 ====================

// SPA fallback: 对于非 API、非静态文件的请求，返回 app.html（支持前端路由）
app.use((req, res, next) => {
  // 跳过 API 路由和静态文件请求
  if (req.path.startsWith('/api/') || req.path.includes('.')) {
    return next();
  }
  const filePath = path.join(WEB_UI_PATH, 'app.html');
  let content = fs.readFileSync(filePath, 'utf8');
  content = injectTitle(content);
  res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.type('html').send(content);
});

app.use((err, req, res, next) => {
  // body-parser 超限会抛 entity.too.large；之前统一包成 500，
  // 客户端（如 ops-report 推送脚本）会以为是服务端故障并连续重试。
  if (err && err.type === 'entity.too.large') {
    const size = req.headers['content-length'] || 'unknown';
    const msg = `请求体过大（Content-Length=${size}，上限 50MB）`;
    log.error(`[Error] ${msg} ${req.method} ${req.originalUrl} from ${req.socket && req.socket.remoteAddress}`);
    return res.status(413).json({ error: msg });
  }
  log.error(`[Error] ${err.message}`);
  res.status(err && err.status >= 400 && err.status < 500 ? err.status : 500)
    .json({ error: err.message });
});

// ==================== 平台信息接口 ====================
app.get('/api/system-info', (req, res) => {
  res.json({
    isProduction: config.isProductionEnv(),
    productionDomain: config.getProductionDomain(),
    productionIp: config.getProductionIp(),
    localIp: config.getLocalIp(),
    debugMode: config.isDebugMode()
  });
});

// ==================== 启动服务 ====================

// 初始化平台内置助手家目录（幂等）
try {
  require('child_process').execSync('bash scripts/init-assistant-home.sh', {
    cwd: path.join(__dirname, '..', '..'),
    stdio: 'inherit'
  });
} catch (err) {
  console.error('[server] init-assistant-home 失败:', err.message);
  // 不阻塞启动
}

const server = app.listen(PORT, process.env.OPS_LISTEN_HOST || (localTestAuth ? '127.0.0.1' : '0.0.0.0'), () => {
  log.info('========================================');
  if (localTestAuth) log.info(`本机测试登录已启用（${platformTestRole}）`);
  log.info(`API Server running on port ${PORT}`);
  log.info(`Web UI: http://localhost:${PORT}`);
  log.info('========================================');

  // 注册 WebSocket 代理（后端连 OpenClaw，转发到前端）
  registerAiWebSocket(server);

  // 服务启动后再注册定时任务（确保端口监听已开启）
  startScheduledTasks();
});

// 显式提高 keep-alive 超时，避免浏览器复用空闲连接时被服务端关闭导致 "Failed to fetch"
// Node 默认 keepAliveTimeout=5s，headersTimeout=60s，前端连续请求间隔若超过 5s 会触发连接重置
server.keepAliveTimeout = 120000;        // 120s
server.headersTimeout = 125000;          // 必须 > keepAliveTimeout

// ==================== 定时任务 ====================

function startScheduledTasks() {
  // Test-instance guard: never run scheduled jobs against real environments after importing production data.
  if (process.env.OPS_DISABLE_SCHEDULER === '1') {
    log.warn('[scheduler] disabled because OPS_DISABLE_SCHEDULER=1');
    return;
  }
  const CHECK_INTERVAL = 60 * 1000; // 每分钟检查一次

  // 启动通用定时任务检查（包括采集、巡检、流水线同步等所有配置的任务）
  // 必须接住拒绝：async 函数直接作为 setInterval 回调时，reject 没人接管，
  // 会变成未处理的 Promise 拒绝（Node 18+ 默认直接退进程），而这正是每分钟都要跑的循环
  setInterval(() => {
    Promise.resolve()
      .then(() => dfxPlatform.ops.checkScheduledTasks())
      .catch(err => log.error('[定时任务] 通用任务检查失败:', err?.message || String(err)));
  }, CHECK_INTERVAL);
  log.info('[定时任务] 通用定时任务检查已启动');

  // 巡检看门狗：查 CSC-Codex 运行时会话进度，静默过久就发一句「继续」。
  // env-ops 技能每推进一步写 [[OPS_PROGRESS]] 标记，这里解析并把假死救回来。
  const opsWatchdog = dfxPlatform.ops_watchdog.createWatchdog({ db: opsDbPool, cfg: config, config });
  const watchdogTimer = setInterval(() => {
    opsWatchdog.runOnce().catch(err =>
      log.error('[定时任务] 巡检看门狗失败:', err?.message || String(err))
    );
  }, opsWatchdog.params().scanIntervalMs);
  if (watchdogTimer.unref) watchdogTimer.unref();
  log.info('[定时任务] 巡检看门狗已启动（查进度 + 假死续跑）');

  // 审核批次回执心跳：先看执行机会话还忙不忙——busy 就继续等；空闲 5 分钟
  // 催回执，空闲 10 分钟才回收；探测不到状态才退回 30 分钟兜底。
  // 只改状态 + 写原因、只催回执，不自动重发（重发会再造一份 issue/经验草稿）。
  // 没有这一步，执行机一断，这条结果就永远停在 env_status='ai_processing'。
  // 探测是网络调用，一轮可能超过一个 tick；用 in-flight 标记避免叠跑重复催办。
  let batchReclaiming = false;
  setInterval(() => {
    if (batchReclaiming) return;
    batchReclaiming = true;
    dfxPlatform.review_batch.reclaimStale(opsDbPool)
      .catch(err => log.error('[定时任务] 批次超时回收失败:', err?.message || String(err)))
      .finally(() => { batchReclaiming = false; });
  }, CHECK_INTERVAL);

  // 日志文件清理：每天凌晨 4 点清理超过保留天数的日志文件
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
  setInterval(logCleanupCheck, CHECK_INTERVAL);
  // 启动时也执行一次
  setTimeout(() => {
    try {
      logger.cleanupOldLogs();
      log.info('[定时任务] 启动时旧日志清理完成');
    } catch (err) {
      log.error('[定时任务] 日志清理失败:', err?.message || String(err));
    }
    lastLogCleanupDate = new Date().toISOString().slice(0, 10);
  }, 35 * 1000);
  log.info('[定时任务] 日志自动清理已启动');


}

// ==================== 定时任务 ====================
