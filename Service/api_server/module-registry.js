'use strict';

/**
 * 统一初始化 API 领域模块。
 *
 * 该层只负责依赖组装，不注册 Express 路由，也不启动服务监听，便于启动入口
 * 逐步收缩为配置、基础设施和生命周期编排。
 */
function initializeModules({ dfxPlatform, opsDbPool, hardwareDbPool, externalService, config, log, monitorModule, platformTestRole, schedulerOwner = true }) {
  const opsRouter = dfxPlatform.ops.init(opsDbPool, hardwareDbPool, externalService, { schedulerOwner });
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
  const upgradeRouter = dfxPlatform.upgrade.init(opsDbPool, externalService, { schedulerOwner });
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

  return {
    authRouter,
    handleOAuthCallback,
    registerAiWebSocket,
    routers: {
      opsRouter,
      dashboardRouter,
      envRouter,
      resourcePoolRouter,
      pipelineRouter,
      aiRouter,
      aiSessionRouter,
      pipelineConfigRouter,
      testSceneRouter,
      testPlanGridRouter,
      batchOpsRouter,
      vmCleanRouter,
      mysqlMonitorRouter,
      systemSettingsRouter,
      analysisSuiteRouter,
      upgradeRouter,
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
      monitorRouter,
    },
  };
}

module.exports = { initializeModules };
