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
const { createScheduler } = require('./scheduler-runtime');
const { registerRoutes } = require('./route-registry');
const { initializeModules } = require('./module-registry');
const { shouldRunScheduler } = require('../worker/process-role');
const PORT = process.env.OPS_LISTEN_PORT || config.getApiPort();
const schedulerOwner = shouldRunScheduler();

log.info(`启动模式: ${isDebug ? 'DEBUG' : 'PRODUCTION'}, 端口: ${PORT}, 本机IP: ${config.getLocalIp()}`);

// 中间件
app.use(cors());
app.use(compression());  // gzip 压缩响应，巡检历史等大 JSON 响应体可压缩 15~20 倍，显著降低传输耗时
const requestLimits = config.loadRequestLimitsConfig();
for (const rule of requestLimits.json?.large || []) {
  if (rule?.path && rule?.limit) app.use(rule.path, express.json({ limit: rule.limit }));
}
app.use(express.json({ limit: requestLimits.json?.default || '2mb' }));
app.use(express.urlencoded({ extended: true, limit: requestLimits.urlencoded?.default || '256kb' }));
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

// 初始化数据库。独立迁移模式只检查连接，不在 API 启动时写入 schema。
const ensureSchemaOnStartup = process.env.OPS_AUTO_MIGRATE !== '0';
externalService.opsDb.initDatabase({ ensureSchema: ensureSchemaOnStartup })
  .then(async () => {
    log.info(`数据库初始化完成 (${isDebug ? 'DEBUG模式' : '生产模式'})`);
    // 兼容现有默认行为。发布流程可先独立执行 `npm run migrate -- --env=debug`
    // 再以 OPS_AUTO_MIGRATE=0 启动服务，避免 API 实例承担 schema 变更职责。
    if (process.env.OPS_AUTO_MIGRATE !== '0') {
      try {
        await runMigrations();
        log.info('[启动] 数据库迁移检查完成');
      } catch (err) {
        log.error('[启动] 数据库迁移失败:', err.message);
        process.exit(1);
      }
    } else {
      log.info('[启动] OPS_AUTO_MIGRATE=0，跳过数据库迁移');
    }
    // 监控路由仍可访问健康检查模块，但后台定时任务只由 scheduler owner 启动。
    const envHealth = require('../export_service/env_health');
    envHealth.configure(externalService.opsDb, externalService.hardwareDb, monitorModule);
    monitorModule.setEnvHealthModule(envHealth);
    if (schedulerOwner) {
      envHealth.start(externalService.opsDb, externalService.hardwareDb, monitorModule);
      log.info('[启动] 环境健康检查已启动');
    } else {
      log.info('[启动] 独立 worker 接管环境健康检查');
    }
  })
  .catch(err => {
    log.error('数据库初始化失败:', err.message);
    process.exit(1);
  });

// 获取数据库连接池
const opsDbPool = externalService.opsDb.pool;
const hardwareDbPool = externalService.hardwareDb.pool;

// 初始化各功能模块。路由注册交由 route-registry 负责，避免入口文件同时承担两种职责。
const moduleRegistry = initializeModules({
  dfxPlatform,
  opsDbPool,
  hardwareDbPool,
  externalService,
  config,
  log,
  monitorModule,
  platformTestRole,
  schedulerOwner,
});
const { authRouter, handleOAuthCallback, registerAiWebSocket } = moduleRegistry;
const { routers } = moduleRegistry;

if (schedulerOwner) {
  // 轮询最近活跃执行机的待审批权限并自动回复（shenma 起 codex 会覆盖免审批配置）
  dfxPlatform.permission_auto_approve.init(opsDbPool, log);
  // 定时清理超过保留天数的 csc-codex 运行时会话（config/session_cleanup.yaml）
  dfxPlatform.session_cleanup.init(opsDbPool, log);
  // 定时把模板能力同步到已开启自动更新的执行机（config/workspace_auto_update.yaml）
  dfxPlatform.workspace_auto_update.init(opsDbPool, log);
} else {
  log.info('[启动] 独立 worker 接管定时任务，API 进程不启动任务定时器');
}

registerRoutes(app, {
  platformProducts,
  platformSession,
  opsDbPool,
  externalService,
  authRouter,
  handleOAuthCallback,
  routers,
});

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
    const msg = `请求体过大（Content-Length=${size}，请按接口文档使用允许的请求体大小）`;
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

const scheduler = createScheduler({
  ops: dfxPlatform.ops,
  opsWatchdog: dfxPlatform.ops_watchdog,
  reviewBatch: dfxPlatform.review_batch,
  db: opsDbPool,
  cfg: config,
  logger,
  log,
  disabled: !schedulerOwner,
});

const server = app.listen(PORT, process.env.OPS_LISTEN_HOST || (localTestAuth ? '127.0.0.1' : '0.0.0.0'), () => {
  log.info('========================================');
  if (localTestAuth) log.info(`本机测试登录已启用（${platformTestRole}）`);
  log.info(`API Server running on port ${PORT}`);
  log.info(`Web UI: http://localhost:${PORT}`);
  log.info('========================================');

  // 注册 WebSocket 代理（后端连 OpenClaw，转发到前端）
  registerAiWebSocket(server);

  // 服务启动后再注册定时任务（确保端口监听已开启）
  scheduler.start();
});

// 显式提高 keep-alive 超时，避免浏览器复用空闲连接时被服务端关闭导致 "Failed to fetch"
// Node 默认 keepAliveTimeout=5s，headersTimeout=60s，前端连续请求间隔若超过 5s 会触发连接重置
server.keepAliveTimeout = 120000;        // 120s
server.headersTimeout = 125000;          // 必须 > keepAliveTimeout
