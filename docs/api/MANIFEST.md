# API 清单

本文件由 `docs/api/check_apis.sh` 脚本自动生成，反映代码中的实际接口实现。
Claude 每次修改代码后必须运行脚本自检，对比文档差异。

**生成命令**：
```bash
cd "$(git rev-parse --show-toplevel)"
grep -rn "router\." Service/dfx_platform/ Service/api_server/ --include="*.js" \
  | grep -v node_modules | grep "router\.\(get\|post\|put\|delete\|patch\)" \
  | sort | python3 -c "
import sys, re
for line in sys.stdin:
    m = re.search(r\"router\.(get|post|put|delete|patch)\(['\\\"](.*?)['\\\"],\", line)
    if m:
        method = m.group(1).upper()
        path = m.group(2)
        file = line.split(':')[0].split('/')[-1]
        print(f'{method:6s} {path:55s} # {file}')
"
```

\*\*最后更新\*\*：2026-12-29
**接口总数**：见脚本 Step 1 输出（本清单只列有文档的模块）

---


## modules/monitor.js（14 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| POST | /api/monitor/enable | monitor.js |
| POST | /api/monitor/disable | monitor.js |
| GET | /api/monitor/status/:clusterIp | monitor.js |
| GET | /api/monitor/capacity | monitor.js |
| GET | /api/monitor/query | monitor.js |
| GET | /api/monitor/list | monitor.js |
| GET | /api/monitor/nodes/:clusterIp | monitor.js |
| GET | /api/monitor/processes | monitor.js |
| GET | /api/monitor/processes/config | monitor.js |
| GET | /api/monitor/processes/templates | monitor.js |
| POST | /api/monitor/processes/templates | monitor.js |
| DELETE | /api/monitor/processes/templates | monitor.js |
| POST | /api/monitor/processes/config | monitor.js |
| POST | /api/monitor/processes/config/scan | monitor.js |

## dfx_platform/ai.js

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/ai/agents | ai.js |
| GET | /api/agents/legacy | workspace_agent_api.js |
| GET | /api/ai/config | ai.js |
| POST | /api/ai/config | ai.js |
| POST | /api/ai/clear-session | ai.js |
| POST | /api/ai/chat | ai.js |
| POST | /api/ai/csc/test | ai.js |
| POST | /api/ai/csc/ssh-check | ai.js |
| POST | /api/ai/csc/init | ai.js |

## dfx_platform/workspace_agent_api.js（12 个）

模板（公共配置）= 一个工作区 = 一个 agent；机器维度在个人运行时 `ops_workspace_agent_runtime`。
预置模板不可删改；其他模板只有创建人可改删。与 ai.yaml 老助手无关。

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/workspace-agents | workspace_agent_api.js |
| GET | /api/workspace-agents/:id | workspace_agent_api.js |
| POST | /api/workspace-agents | workspace_agent_api.js |
| PUT | /api/workspace-agents/:id | workspace_agent_api.js |
| DELETE | /api/workspace-agents/:id | workspace_agent_api.js |
| POST | /api/workspace-agents/:id/init-runtime | workspace_agent_api.js |
| POST | /api/workspace-agents/:id/check-baseline | workspace_agent_api.js |
| POST | /api/workspace-agents/:id/restart-agent | workspace_agent_api.js |
| POST | /api/workspace-agents/:id/skills | workspace_agent_api.js |
| DELETE | /api/workspace-agents/:id/skills/:slug | workspace_agent_api.js |
| GET | /api/workspace-agents/skills/check | workspace_agent_api.js |
| GET | /api/workspace-agents/:id/knowledge-status | workspace_agent_api.js |
| PUT | /api/workspace-agents/:id/env-bindings | workspace_agent_api.js |
| POST | /api/workspace-agents/:id/inject-knowledge-token | workspace_agent_api.js |

## dfx_platform/ai_session.js（10 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/ai/sessions | ai_session.js |
| GET | /api/ai/sessions/codex-status | ai_session.js |
| GET | /api/ai/sessions/agents | ai_session.js |
| GET | /api/ai/sessions/runtime | ai_session.js |
| GET | /api/ai/sessions/workspaces | ai_session.js |
| POST | /api/ai/sessions | ai_session.js |
| GET | /api/ai/sessions/:cid/messages | ai_session.js |
| POST | /api/ai/sessions/:cid/prompt | ai_session.js |
| DELETE | /api/ai/sessions/:cid | ai_session.js |
| GET | /api/ai/sessions/events | ai_session.js |

## dfx_platform/dashboard.js（10 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/dashboard/overview | dashboard.js |
| GET | /api/dashboard/recent-tasks | dashboard.js |
| GET | /api/dashboard/env-trend | dashboard.js |
| GET | /api/dashboard/executors | dashboard.js |
| GET | /api/dashboard/summary | dashboard.js |
| GET | /api/dashboard/compare | dashboard.js |
| GET | /api/dashboard/recent-activities | dashboard.js |
| GET | /api/dashboard/env-status | dashboard.js |
| GET | /api/dashboard/issue-stats | dashboard.js |
| GET | /api/issues | dashboard.js |

## dfx_platform/detail.js（11 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/hardware/clusters/search | detail.js |
| POST | /api/environments/import | detail.js |
| DELETE | /api/environments/:envKey | detail.js |
| POST | /api/environments/batch-remove | detail.js |
| GET | /api/envs | detail.js |
| GET | /api/environments | detail.js |
| GET | /api/gitlab/config | detail.js |
| GET | /api/hardware/env/:ip | detail.js |
| POST | /api/issues/create | detail.js |
| GET | /api/gitlab/repos | detail.js |
| GET | /api/gitlab/issues | detail.js |
| GET | /api/hardware/node/:esn | detail.js |

## dfx_platform/experience.js（10 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/experience/scripts/:filename | experience.js |
| GET | /api/experience/:id | experience.js |
| POST | /api/experience | experience.js |
| PUT | /api/experience/:id | experience.js |
| DELETE | /api/experience/:id | experience.js |
| POST | /api/experience/match | experience.js |
| POST | /api/experience/execute | experience.js |
| GET | /api/experience/list | experience.js |
| GET | /api/experience/scripts | experience.js |
| POST | /api/experience/scripts | experience.js |

## dfx_platform/ops.js（28 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/ops/logs/:log_id | ops.js |
| GET | /api/ops/logs/:log_id/default-repo | ops.js |
| GET | /api/ops/gitlab/config | ops.js |
| POST | /api/ops/logs/:log_id/issue | ops.js |
| PUT | /api/ops/logs/:log_id | ops.js |
| GET | /api/collect/env-config | ops.js |
| POST | /api/collect/env-config | ops.js |
| GET | /api/collect/config | ops.js |
| POST | /api/collect/config | ops.js |
| GET | /api/collect/logs | ops.js |
| GET | /api/collect/all-logs | ops.js |
| GET | /api/schedule/config | ops.js |
| POST | /api/schedule/config | ops.js |
| POST | /api/collect/trigger | ops.js |
| POST | /api/collect/trigger-all | ops.js |
| GET | /api/collect/status/:task_id | ops.js |
| GET | /api/collect/env-info | ops.js |
| GET | /api/ops/environments | ops.js |
| GET | /api/ops/item-types | ops.js |
| GET | /api/ops/inspections/:id/items | ops.js |
| GET | /api/ops/stats | ops.js |
| GET | /api/ops/inspections | ops.js |
| GET | /api/ops/inspections/:id | ops.js |
| GET | /api/ops/inspections/:id/logs | ops.js |
| POST | /api/ops/inspection | ops.js |

## dfx_platform/pipeline_config.js（11 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/pipeline-configs | pipeline_config.js |
| GET | /api/pipeline-configs/:id | pipeline_config.js |
| POST | /api/pipeline-configs | pipeline_config.js |
| PUT | /api/pipeline-configs/:id | pipeline_config.js |
| DELETE | /api/pipeline-configs/:id | pipeline_config.js |
| POST | /api/pipeline-configs/batch | pipeline_config.js |
| GET | /api/env-pipelines | pipeline_config.js |
| GET | /api/env-pipelines/:env_ip | pipeline_config.js |
| PUT | /api/env-pipelines/:env_ip | pipeline_config.js |
| GET | /api/pipeline-configs/options | pipeline_config.js |
| POST | /api/pipeline-configs/batch-env | pipeline_config.js |
| GET | /api/pipelines/available | pipeline_config.js |
| POST | /api/env-pipelines/:env_ip/pipelines | pipeline_config.js |

## dfx_platform/pipeline.js（48 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/pipelines | pipeline.js |
| GET | /api/pipelines/stats | pipeline.js |
| GET | /api/pipelines/failure-stats | pipeline.js |
| GET | /api/pipelines/recent-builds | pipeline.js |
| POST | /api/pipelines/sync | pipeline.js |
| GET | /api/pipelines/executors | pipeline.js |
| POST | /api/pipelines/sync-builds | pipeline.js |
| POST | /api/pipelines/sync-builds-batch | pipeline.js |
| GET | /api/pipelines/sync-builds-progress | pipeline.js |
| POST | /api/pipelines | pipeline.js |
| GET | /api/pipelines/:id | pipeline.js |
| GET | /api/pipelines/:id/crh-timed-tasks | pipeline.js |
| PUT | /api/pipelines/:id | pipeline.js |
| DELETE | /api/pipelines/:id | pipeline.js |
| POST | /api/pipelines/batch-edit | pipeline.js |
| POST | /api/pipelines/batch-move | pipeline.js |
| GET | /api/crh/pipeline-tree | pipeline.js |
| POST | /api/pipelines/:pipeline_id/sync-builds | pipeline.js |
| GET | /api/pipelines/:pipeline_id/failure-stats | pipeline.js |
| GET | /api/pipelines/:pipeline_id/failures | pipeline.js |
| GET | /api/pipelines/:pipeline_id/failures/aggregated | pipeline.js |
| GET | /api/pipelines/:pipeline_id/cases/aggregated | pipeline.js |
| GET | /api/pipelines/:pipeline_id/spec-results | pipeline.js |
| GET | /api/pipelines/:pipeline_id/latest-build | pipeline.js |
| GET | /api/pipelines/:pipeline_id/env-stats | pipeline.js |
| PUT | /api/failures/:id | pipeline.js |
| POST | /api/failures/:id/issue | pipeline.js |
| GET | /api/failures/overview | pipeline.js |
| GET | /api/failures/all | pipeline.js |
| GET | /api/failures/crh-options | pipeline.js |
| GET | /api/failures/grouped-by-reason | pipeline.js |
| GET | /api/failures/by-reasons | pipeline.js |
| POST | /api/failures/auto-classify | pipeline.js |
| POST | /api/failures/batch-mark | pipeline.js |
| GET | /api/failures/filter-options | pipeline.js |
| GET | /api/failures/:id/builds | pipeline.js |
| GET | /api/cases/environments | pipeline.js |
| GET | /api/config/:key | pipeline.js |
| PUT | /api/config/:key | pipeline.js |
| GET | /api/gitlab/config | pipeline.js |
| GET | /api/stats | pipeline.js |
| GET | /api/pipelines-detail/:id | pipeline.js |
| GET | /api/pipelines/failures/:failure_id/issue-template | pipeline.js |
| GET | /api/crh/product-tree | pipeline.js |
| POST | /api/crh/validate-token | pipeline.js |
| GET | /api/pipeline-sync/config | pipeline.js |
| PUT | /api/pipeline-sync/config | pipeline.js |
| GET | /api/pipeline-sync/path-options | pipeline.js |

## dfx_platform/report.js（4 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/reports | report.js |
| GET | /api/reports/:id | report.js |
| DELETE | /api/reports/:id | report.js |
| POST | /api/reports | report.js |

## dfx_platform/test_scene.js（7 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| DELETE | /api/test-scenes/:id | test_scene.js |
| GET | /api/test-scenes/:id | test_scene.js |
| POST | /api/test-scenes/:id/pipelines | test_scene.js |
| DELETE | /api/test-scenes/:id/pipelines/:pipeline_id | test_scene.js |
| PUT | /api/test-scenes/:id/pipelines | test_scene.js |
| GET | /api/test-scenes | test_scene.js |
| POST | /api/test-scenes | test_scene.js |
| PUT | /api/test-scenes/:id | test_scene.js |
## dfx_platform/test_plan_grid.js（2 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/test-plan/grid | test_plan_grid.js |
| PUT | /api/test-plan/grid | test_plan_grid.js |
## dfx_platform/batch_ops.js（2 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| POST | /api/batch-ops/execute | batch_ops.js |
| POST | /api/batch-ops/upload | batch_ops.js |
## dfx_platform/product_knowledge.js（7 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| POST | /api/testclaw/product-knowledge/drafts | product_knowledge.js |
| GET | /api/testclaw/product-knowledge/drafts/:id | product_knowledge.js |
| PATCH | /api/testclaw/product-knowledge/drafts/:id | product_knowledge.js |
| POST | /api/testclaw/product-knowledge/drafts/:id/review | product_knowledge.js |
| POST | /api/testclaw/product-knowledge/drafts/:id/publish | product_knowledge.js |
| GET | /api/testclaw/product-knowledge/:product_id | product_knowledge.js |
| POST | /api/testclaw/product-knowledge/:product_id/source-checks | product_knowledge.js |

## dfx_platform/credential_api.js（4 个）

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/credentials | credential_api.js |
| POST | /api/credentials | credential_api.js |
| DELETE | /api/credentials/:host | credential_api.js |
| GET | /api/credentials/resolve | credential_api.js |

## dfx_platform/anomaly_review_api.js（19 个）

定性趋向审核（文档见 `testclaw.md` 第五节）。`:resultId` 同时接受自增 id 与 result_id。
`decide` 落库后把结论投递到这次检查的会话供执行机后续提交，投递失败可 `redeliver`。

| 方法 | 路径 | 文件 |
|------|------|------|
| GET | /api/testclaw/results/:resultId/reviews | anomaly_review_api.js |
| GET | /api/testclaw/results/:resultId/review-session | anomaly_review_api.js |
| POST | /api/testclaw/results/:resultId/review-session | anomaly_review_api.js |
| POST | /api/testclaw/reviews/:id/decide | anomaly_review_api.js |
| POST | /api/testclaw/reviews/:id/redeliver | anomaly_review_api.js |
| POST | /api/testclaw/reviews/:id/resubmit | anomaly_review_api.js |
| GET | /api/testclaw/results/:resultId/batches | anomaly_review_api.js |
| POST | /api/testclaw/results/:resultId/batches | anomaly_review_api.js |
| GET | /api/testclaw/batches/:id | anomaly_review_api.js |
| POST | /api/testclaw/batches/:id/receipt | anomaly_review_api.js |
| POST | /api/testclaw/batches/:id/finalize | anomaly_review_api.js |
| POST | /api/testclaw/batches/:id/redispatch | anomaly_review_api.js |
| GET | /api/testclaw/actions | anomaly_review_api.js |
| GET | /api/testclaw/results/:resultId/corrections | anomaly_review_api.js |
| POST | /api/testclaw/results/:resultId/anomalies/:anomalyId/corrections | anomaly_review_api.js |
| GET | /api/testclaw/results/:resultId/corrections/pending | anomaly_review_api.js |
| POST | /api/testclaw/corrections/:id/dispatch | anomaly_review_api.js |
| POST | /api/testclaw/corrections/:id/dismiss | anomaly_review_api.js |
| POST | /api/testclaw/corrections/:id/requeue | anomaly_review_api.js |

审核批次（文档见 `testclaw.md` 第六节）：一个环境一次下发，执行机整批处理并逐条回执，
取代"逐条下发 + 人在会话里等"。回执按 `source_item_key`/`source_uuid`/`anomaly_id`
三选一定位，幂等；已处理的审核行不再进待审队列。

纠正（第七、八节）与审核批次混装：`POST .../batches` 可带 `correction_ids`，
纠正随批下达；`POST .../corrections` 默认只建单（`dispatch` 默认 false），
`GET .../corrections/pending` 供页面把待下达的纠正计进同一个下发数字。

异常产物（文档见 `testclaw.md` 6.5.3）：诊断或回执带出的 issue / 经验草稿，
落 `ops_anomaly_artifact`，等人决定提交或丢弃。标准流程是下发执行机；
`submit` / `adopt` 是平台直连的应急回退入口（页面灰色小字、二次确认）。

| 方法 | 路径 | 实现 |
|---|---|---|
| GET | /api/testclaw/anomalies/:id/artifacts | anomaly_review_api.js |
| PATCH | /api/testclaw/artifacts/:id | anomaly_review_api.js |
| POST | /api/testclaw/artifacts/:id/submit | anomaly_review_api.js |
| POST | /api/testclaw/artifacts/:id/adopt | anomaly_review_api.js |
| POST | /api/testclaw/artifacts/:id/discard | anomaly_review_api.js |

