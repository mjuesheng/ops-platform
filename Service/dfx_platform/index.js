/**
 * DFX Platform 模块入口
 * 按页面功能划分的API模块集合
 */

const ops = require('./ops');
const ops_watchdog = require('./ops_watchdog');
const dashboard = require('./dashboard');
const env = require('./env');
const resourcePool = require('./resource_pool');
const pipeline = require('./pipeline');
const ai = require('./ai');
const ai_session = require('./ai_session');
const report = require('./report');
const pipeline_config = require('./pipeline_config');
const test_scene = require('./test_scene');
const test_plan = require('./test_plan');
const test_plan_grid = require('./test_plan_grid');
const personal_plan = require('./personal_plan');
const weekly_plan = require('./weekly_plan');
const batch_ops = require('./batch_ops');
const vm_clean = require('./vm_clean');
const mysql_monitor = require('./mysql_monitor');
const system_settings = require('./system_settings');
const upgrade = require('./upgrade');
const testclaw = require('./testclaw');
const experience_draft = require('./experience_draft');
const product_knowledge = require('./product_knowledge');
const run_lifecycle = require('./run_lifecycle');
const skill_registry = require('./skill_registry');
const experience_library = require('./experience_library');
const product_library = require('./product_library');
const special_check_library = require('./special_check_library');
const permission_auto_approve = require('./permission_auto_approve');
const session_cleanup = require('./session_cleanup');
const workspace_auto_update = require('./workspace_auto_update');
const workspace_agent_api = require('./workspace_agent_api');
const credential_api = require('./credential_api');
const anomaly_review = require('./anomaly_review');
const review_batch = require('./review_batch');
const anomaly_review_api = require('./anomaly_review_api');
const anomaly_item_api = require('./anomaly_item_api');
const anomaly_item = require('./anomaly_item');
const item_action = require('./item_action');
const anomaly_artifact = require('./anomaly_artifact');
const mail = require('./mail');
const daily_report = require('./daily_report');
const weekly_report = require('./weekly_report');

module.exports = {
  ops,
  ops_watchdog,
  dashboard,
  env,
  resourcePool,
  pipeline,
  ai,
  ai_session,
  report,
  pipeline_config,
  test_scene,
  test_plan,
  test_plan_grid,
  personal_plan,
  weekly_plan,
  batch_ops,
  vm_clean,
  mysql_monitor,
  system_settings,
  upgrade,
  testclaw,
  experience_draft,
  product_knowledge,
  run_lifecycle,
  skill_registry,
  experience_library,
  product_library,
  special_check_library,
  permission_auto_approve,
  session_cleanup,
  workspace_auto_update,
  workspace_agent_api,
  credential_api,
  anomaly_review,
  review_batch,
  anomaly_review_api,
  anomaly_item_api,
  anomaly_item,
  item_action,
  anomaly_artifact,
  mail,
  daily_report,
  weekly_report,
  // 导出共享函数
  createGitLabIssue: env.createGitLabIssue
};