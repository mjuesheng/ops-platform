# AI 失败分析功能设计

## 背景与目标

运维平台的失败分析 tab 显示流水线失败用例（case_failure 表），用户只能拿到失败原因首行（如 `AttributeError: 'str' object has no attribute 'get'`），定位根因需要人工：

1. 调 CRH API 拿用例日志
2. 解析日志找最后执行步骤 + traceback
3. 反查用例代码文件 + 方法
4. 查 git 历史，找失败时间窗口内的修复 commit
5. 看 commit diff 判断是否已修复

这套流程已经人工跑通（详见 2026-07-26 对 `TL5-SCP-稳定性-testclaw-jmeter测试` 用例的排查过程）。本设计把这套流程沉淀为 AI 自动分析功能，触发巡检时主动生成分析报告。

## 分析粒度

**按归并 signature 分组分析一次，不按失败条数重复分析**。

同 `(pipeline_id, normalize_failure_reason(signature))` 的多条失败聚合为 1 组，只跑 1 次 AI 分析。这跟失败分析 tab 的归并展示一致 —— 同根因失败 10 次 = 1 张卡片 = 1 次分析。

如果同 signature 的失败次数从 10 涨到 15（流水线又跑了），分析报告**保留原 LLM 结果，只更新 `failure_count` 字段**，不重跑 LLM。只有 signature 不同的新失败才触发新分析。

## 数据流

```
巡检详情页「AI 分析失败」按钮
    ↓
POST /api/ops/inspections/:id/analyze-failures
    ↓
1. 查巡检时间范围（inspection_result.start_time / end_time）+ env_ip
    ↓
2. 查巡检关联的流水线列表（参考现有 /api/ops/inspections/:id/pipeline-failures 接口的关联逻辑）
    ↓
3. 查 case_failure 表（同 pipeline_id 列表 + 时间范围 + test_result='auto_failed'）
   按 normalize_failure_reason 归并 signature 分组
   每组取代表记录（任意一条）+ 统计 failure_count
    ↓
4. 每组检查 case_failure_ai_analysis 表 (pipeline_id, signature) 是否已有记录
   - 已有：UPDATE failure_count = 新值（不重跑 LLM）
   - 没有：跑完整分析流程
    ↓
5. 完整分析流程（每组一次）：
   a. 取代表记录的 build_url（提取 build_id）+ case_id
   b. 调 CRH get_task_group_cases 拿 case_report_id
   c. 调 CRH get_case_log_by_report 拿日志全文
   d. 解析日志：
      - last_step: grep "CASE_STEP xxx.py:行号" 最后一个
      - traceback: grep "Traceback / Error"，提取最后帧 File "xxx.py", line N, in func
   e. 从 case_id 反推用例方法名（如 scp_stability_tenant_vm_high → test_scp_stability_tenant_vm_high）
   f. 测试仓库 URL + 分支：从 config/testclaw_repos.json 拿（按 pipeline_id 前缀匹配）
   g. testclaw_repo_manager.ensureRepo() 拿本地 cache（不存在则 clone，存在则 fetch + checkout）
   h. git log --since=失败时间-7d --until=失败时间+1d -- 文件路径 找修复 commit
   i. git show 取 commit diff
   j. 调 LLM 传「失败原因 + 日志末尾 2000 字 + commit diff（如有）」→ 返回结构化 JSON：
      {suspected_root_cause, fix_status, fix_commit_confidence}
   k. 写入 case_failure_ai_analysis 表
    ↓
6. 返回该巡检下所有分析结果（含本次新增 + 历史已存在）
    ↓
前端巡检详情页「AI 分析」tab 展示
```

## 数据库表

```sql
CREATE TABLE case_failure_ai_analysis (
  id INT PRIMARY KEY AUTO_INCREMENT,
  pipeline_id VARCHAR(64) NOT NULL,
  signature VARCHAR(255) NOT NULL,
  inspection_id INT,
  failure_count INT NOT NULL DEFAULT 0,
  case_name VARCHAR(255),
  failure_reason TEXT,
  test_repo VARCHAR(500),
  test_branch VARCHAR(128),
  test_file VARCHAR(500),
  test_method VARCHAR(255),
  last_step_line INT,
  last_step_desc VARCHAR(500),
  error_type VARCHAR(128),
  suspected_root_cause TEXT,
  fix_commit VARCHAR(64),
  fix_commit_message TEXT,
  fix_author VARCHAR(128),
  fix_date DATETIME,
  fix_status ENUM('fixed', 'unfixed', 'unknown') DEFAULT 'unknown',
  llm_raw_response TEXT,
  analysis_status ENUM('success', 'failed', 'pending') DEFAULT 'pending',
  error_msg TEXT,
  analysis_time DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_pipeline_signature (pipeline_id, signature),
  INDEX idx_inspection (inspection_id),
  INDEX idx_pipeline (pipeline_id)
);
```

迁移文件位置：`database/migrations/0NN_add_case_failure_ai_analysis.sql`（序号按当前最大值 +1）

## 后端接口

### `POST /api/ops/inspections/:id/analyze-failures`

触发分析。请求体可选 `{ force: true }` 强制重跑（忽略已有分析记录）。

响应：
```json
{
  "analyzed": 5,
  "skipped": 3,
  "failed": 1,
  "total": 9,
  "results": [{ analysis_id, pipeline_id, signature, case_name, fix_status, ... }]
}
```

### `GET /api/ops/inspections/:id/ai-analysis`

拿分析结果（给 tab 用）。返回该巡检下所有分析记录。

## 后端模块

### `Service/utils/testclaw_repo_manager.js`

仓库 cache 管理。

- `ensureRepo(repoKey)`：检查 `cache_path` 是否存在
  - 不存在：`git clone <repo_url>` 到 `cache_path`
  - 存在：`git fetch --all && git checkout <default_branch> && git pull`
- `gitLogSince(repoKey, filePath, sinceDate, untilDate)`：`git log --since=... --until=... --pretty=format:"%H|%an|%ad|%s" -- <filePath>`
- `gitShow(repoKey, commitId, filePath)`：`git show <commitId> -- <filePath>`
- `findFixCommit(repoKey, filePath, failureTime)`：组合上面两个，找失败时间前后 7 天内、修改了 `filePath` 的 commit

并发安全：同一仓库同时被多个分析请求触发时，加文件锁（`fs.writeFileSync(cache_path + '.lock', pid)` + 检查 PID 存活）。

### `Service/utils/crh_log_analyzer.js`

CRH 日志获取 + 解析。

- `getCaseLog(buildId, caseId)`：
  - 调 CRH `POST /kong/build_man/v1/task/group/cases` 拿 case_report_id
  - 调 CRH `GET /kong/spy_man/data/case/log?build_id=...&case_id=...&case_uuid=...` 拿日志全文
  - 复用 `Service/utils/crh.js` 的 token + request 封装
- `parseLastStep(logContent)`：grep `CASE_STEP\s+(\S+\.py):(\d+)` 取最后一个 → `{file, line, step_desc}`
- `parseTraceback(logContent)`：grep `Traceback|AttributeError|Error|Exception`，提取最后帧 → `{file, line, func, error_type, error_msg}`
- `parseCaseMethod(caseId)`：从 case_id（如 `scp_stability_tenant_vm_high`）映射到 `def test_scp_stability_tenant_vm_high`

### `Service/utils/llm_client.js`

LLM 调用客户端。复用 dfx-ops-console 现有的 AI 对话后端（`/api/ai/chat` 或类似），传入：

```
你是一个测试失败根因分析助手。基于以下信息判断失败根因和修复状态：

【失败原因】
AttributeError: 'str' object has no attribute 'get'

【用例日志末尾 2000 字】
...

【git 修复 commit 列表】（如有）
- f389511 [fixed]修复jmeter租户操作虚拟机测试用例 (汪仕鑫00000, 2026-07-03 10:37)
  diff:
  -    alloc_ulog = alloc_result.get("data", {}).get("ulog_id")
  +    alloc_data = alloc_result.get("data")
  +    alloc_ulog = alloc_data.get("ulog_id") if isinstance(alloc_data, dict) else None

请输出 JSON：
{
  "suspected_root_cause": "..."
  "fix_status": "fixed" | "unfixed" | "unknown",
  "fix_commit_confidence": "high" | "medium" | "low"
}
```

LLM 返回 JSON，解析后写入数据库。如果 LLM 接口不可用，回退到纯规则版（diff 含 `isinstance` / `try/except` / `fix` 关键字则判定为 fixed）。

### `Service/dfx_platform/ops.js` — 新增路由

参考现有 `/api/ops/inspections/:id/pipeline-failures` 的实现，新增两个路由：

- `POST /api/ops/inspections/:id/analyze-failures` — 触发分析
- `GET /api/ops/inspections/:id/ai-analysis` — 拿分析结果

## 前端

### `Web_UI/pages/pipeline-inspection.js` — 新增「AI 分析」tab

参考现有 tab 结构，加：

```js
{
  key: 'ai-analysis',
  label: 'AI 分析',
  render: () => renderPipelineInspAiAnalysis()
}
```

`renderPipelineInspAiAnalysis`：
- 顶部按钮「AI 分析失败」+ 「重新分析」
- loading 状态显示进度（X/Y 完成）
- 卡片列表：每个 (pipeline_id, signature) 一张卡片
  - 标题：用例名 + 失败次数徽章 + 修复状态徽章（已修复/未修复/未知）
  - 内容：失败原因 / 根因 / 修复 commit（点击跳 gitlab）/ 修复人 / 修复时间 / 测试文件:行号
  - 按钮：查看构建（CRH 报告）

### `Web_UI/app.html`

新增 `<div id="pipeline-insp-ai-analysis" class="tab-panel">` panel。

## 配置文件

### `config/testclaw_repos.json`

```json
{
  "testclaw-scp": {
    "repo_url": "https://example.internal/vtt/ftd/testclaw-scp.git",
    "default_branch": "master",
    "pipeline_id_prefixes": ["6a2812c926", "6b"],
    "cache_path": "/var/cache/testclaw-repos/testclaw-scp"
  }
}
```

`pipeline_id_prefixes` 用前缀匹配 case_failure.pipeline_id → 找对应仓库。后续可以扩展更多仓库（testclaw-epoch 等）。

## 错误处理

单条失败记录分析失败不阻塞整体：

- CRH 接口失败：`analysis_status='failed'`, `error_msg='CRH API timeout'`
- 仓库未配置（pipeline_id 没匹配到 prefix）：`analysis_status='failed'`, `error_msg='No repo configured for pipeline_id xxx'`
- LLM 调用超时：回退纯规则版，`llm_raw_response='[rule-based fallback]'`
- git clone 失败：`analysis_status='failed'`, `error_msg='git clone failed: ...'`

失败记录在「AI 分析」tab 显示「分析失败: xxx 错误原因」+ 「重试」按钮（单条重跑）。

## 并发与超时

- 单次接口调用整体超时 5 分钟（前端 loading 显示）
- 单条失败记录分析超时 30 秒（CRH 10s + git 10s + LLM 10s）
- 同巡检并发分析：用 `Promise.all` 并发跑所有 signature 组，但限制并发数 5（避免 CRH 限流）
- 仓库 cache 文件锁：同一仓库同时只能 1 个进程 fetch

## 测试

### 单元测试

`tests/api/ai-analysis.test.js`：
- mock CRH API 返回固定日志
- mock git 仓库（用 testclaw-scp 真实仓库的某个 commit）
- 测试 `parseLastStep` / `parseTraceback` / `findFixCommit`
- 测试归并 signature 分组逻辑
- 测试已有记录的更新 vs 新增

### E2E 测试

`tests/e2e/pipeline-inspection.spec.js`：
- 打开巡检详情页
- 切到「AI 分析」tab
- 点「AI 分析失败」按钮
- 等待分析完成
- 验证卡片展示

## YAGNI 边界

明确不做：
- 定时任务自动跑（只做主动触发）
- git 仓库 URL 自动从 CRH 拿（用手动配置）
- LLM 接口新接入（复用现有 AI 对话后端，后续可换）
- 多流水线仓库自动发现（手动配 prefixes）
- 报告 PDF 导出
- 历史趋势分析
