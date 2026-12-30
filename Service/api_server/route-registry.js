'use strict';

/**
 * API 路由注册表。
 *
 * 路由顺序属于运行时契约，集中在这里维护，服务入口只负责组装依赖。
 */
function isStrictPipelineRoute(pathname) {
  const path = String(pathname || '').replace(/\/$/, '');
  return path === '/api/pipelines/sync-builds-batch'
    || path === '/api/pipelines/sync-builds-progress'
    || /^\/api\/pipelines\/[^/]+\/spec-results$/.test(path);
}

function registerRoutes(app, {
  platformProducts,
  platformSession,
  opsDbPool,
  externalService,
  routers,
  authRouter,
  handleOAuthCallback,
}) {
  const {
    monitorRouter,
    batchOpsRouter,
    vmCleanRouter,
    mysqlMonitorRouter,
    systemSettingsRouter,
    analysisSuiteRouter,
    opsRouter,
    upgradeRouter,
    dashboardRouter,
    envRouter,
    resourcePoolRouter,
    pipelineRouter,
    aiRouter,
    aiSessionRouter,
    pipelineConfigRouter,
    testSceneRouter,
    testPlanGridRouter,
    testclawRouter,
    experienceDraftRouter,
    productKnowledgeRouter,
    runLifecycleRouter,
    skillRegistryRouter,
    experienceLibraryRouter,
    productLibraryRouter,
    specialCheckRouter,
    workspaceAgentRouter,
    credentialRouter,
    anomalyReviewRouter,
    anomalyItemRouter,
    mailRouter,
  } = routers;

  app.use('/api/platform-products', platformProducts.router(opsDbPool));
  app.use('/api/platform-monitor', platformSession.authorize, require('./modules/platform-monitor').createRouter({
    pool: opsDbPool,
  }));
  app.use('/api/platform-upgrade', platformSession.authorize, require('./modules/platform-upgrade').createRouter({
    pool: opsDbPool,
    external: externalService,
  }));
  app.use(require('../dfx_platform/inspection_product_scope').middleware(opsDbPool));
  app.use(require('../dfx_platform/pipeline_product_guard').createPipelineProductGuard(opsDbPool));

  // 新版流水线接口需要真实平台身份，旧接口继续保留兼容口径。
  app.use((req, res, next) => {
    return isStrictPipelineRoute(req.path)
      ? platformSession.requireAuthenticated(req, res, next)
      : next();
  });
  app.use(monitorRouter);
  app.use(batchOpsRouter);
  app.use(vmCleanRouter);
  app.use(mysqlMonitorRouter);
  app.use(systemSettingsRouter);
  app.use(analysisSuiteRouter);
  app.use('/api/auth', authRouter);
  app.get('/oauth/callback', handleOAuthCallback);
  app.use(opsRouter);
  app.use(upgradeRouter);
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
  app.use(workspaceAgentRouter);
  app.use(credentialRouter);
  app.use(anomalyReviewRouter);
  app.use(anomalyItemRouter);
  app.use(mailRouter);
}

module.exports = { isStrictPipelineRoute, registerRoutes };
