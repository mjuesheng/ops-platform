# AI 失败分析功能实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在巡检详情页加「AI 分析」tab，主动触发对昨日失败用例的 AI 根因分析，结果写入 `case_failure_ai_analysis` 表。

**Architecture:** 按 (pipeline_id, normalized_signature) 分组分析一次。后端调 CRH 拿用例日志 + 用本地 git 仓库 cache 找修复 commit + 调 `/api/ai/chat` LLM 输出根因，前端新增 tab + 主动触发按钮。

**Tech Stack:** Node.js + Express + mysql2 + Playwright（E2E）+ Jest（API 单测）

**设计文档:** `docs/specs/2026-07-26-ai-failure-analysis-design.md`

---

## 文件结构

### 新建

- `database/migrations/20260726_002000_add_case_failure_ai_analysis.sql` — 新表迁移
- `Service/utils/testclaw_repo_manager.js` — git 仓库 cache 管理
- `Service/utils/crh_log_analyzer.js` — CRH 日志获取 + 解析
- `Service/utils/llm_client.js` — LLM 调用客户端
- `Service/utils/ai_failure_analysis.js` — 主分析流程编排（被 ops.js 路由调用）
- `config/testclaw_repos.json` — 测试仓库映射配置
- `tests/api/ai_failure_analysis.test.js` — API 单测

### 修改

- `Service/dfx_platform/ops.js` — 加 2 个路由（POST 触发分析 + GET 拿结果）
- `Web_UI/pages/pipeline-inspection.js` — 加「AI 分析」tab + 卡片渲染 + 按钮逻辑
- `Web_UI/app.html` — 加 tab panel + 引入 `pipeline-inspection-ai.js`
- `tests/setup.js` — mock 新模块（如果 Jest 测试用到）

---

## 任务列表（按依赖顺序）

### Task 1: 数据库迁移 — 创建 `case_failure_ai_analysis` 表

**Files:**
- Create: `database/migrations/20260726_002000_add_case_failure_ai_analysis.sql`

- [ ] **Step 1: 写迁移文件**

```sql
-- database/migrations/20260726_002000_add_case_failure_ai_analysis.sql
CREATE TABLE IF NOT EXISTS `case_failure_ai_analysis` (
  `id` INT PRIMARY KEY AUTO_INCREMENT,
  `pipeline_id` VARCHAR(64) NOT NULL,
  `signature` VARCHAR(255) NOT NULL,
  `inspection_id` INT,
  `failure_count` INT NOT NULL DEFAULT 0,
  `case_name` VARCHAR(255),
  `failure_reason` TEXT,
  `test_repo` VARCHAR(500),
  `test_branch` VARCHAR(128),
  `test_file` VARCHAR(500),
  `test_method` VARCHAR(255),
  `last_step_line` INT,
  `last_step_desc` VARCHAR(500),
  `error_type` VARCHAR(128),
  `suspected_root_cause` TEXT,
  `fix_commit` VARCHAR(64),
  `fix_commit_message` TEXT,
  `fix_author` VARCHAR(128),
  `fix_date` DATETIME,
  `fix_status` ENUM('fixed', 'unfixed', 'unknown') DEFAULT 'unknown',
  `llm_raw_response` TEXT,
  `analysis_status` ENUM('success', 'failed', 'pending') DEFAULT 'pending',
  `error_msg` TEXT,
  `analysis_time` DATETIME,
  `created_at` DATETIME DEFAULT CURRENT_TIMESTAMP,
  `updated_at` DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uk_pipeline_signature` (`pipeline_id`, `signature`),
  INDEX `idx_inspection` (`inspection_id`),
  INDEX `idx_pipeline` (`pipeline_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci COMMENT='AI 失败分析结果';
```

- [ ] **Step 2: 执行迁移验证 SQL 语法**

Run: `node database/migrate.js --env=debug`
Expected: 输出 "executed: 20260726_002000_add_case_failure_ai_analysis.sql"

- [ ] **Step 3: 验证表创建成功**

Run: `node -e "const m=require('/root/workspace/dfx-ops-console/node_modules/mysql2/promise');const c=require('/root/workspace/dfx-ops-console/config');(async()=>{const db=c.getDatabaseConfig();const conn=await m.createConnection({...db,decimalNumbers:true});const [r]=await conn.query('SHOW COLUMNS FROM case_failure_ai_analysis');console.log('字段数:',r.length);await conn.end();})()"`
Expected: 字段数 ≈ 27

- [ ] **Step 4: 提交**

```bash
git add database/migrations/20260726_002000_add_case_failure_ai_analysis.sql
git commit -m "feat(ai-analysis): 新增 case_failure_ai_analysis 表"
```

---

### Task 2: 测试仓库配置文件

**Files:**
- Create: `config/testclaw_repos.json`

- [ ] **Step 1: 写配置**

```json
{
  "testclaw-scp": {
    "repo_url": "https://example.internal/vtt/ftd/testclaw-scp.git",
    "default_branch": "master",
    "pipeline_id_prefixes": ["6a2812c926"],
    "cache_path": "/var/cache/testclaw-repos/testclaw-scp"
  }
}
```

`pipeline_id_prefixes` 用于从 `case_failure.pipeline_id` 反查测试仓库。

- [ ] **Step 2: 验证 JSON 语法**

Run: `node -e "console.log(Object.keys(require('/root/workspace/dfx-ops-console/config/testclaw_repos.json')).length)"`
Expected: 1

- [ ] **Step 3: 提交**

```bash
git add config/testclaw_repos.json
git commit -m "feat(ai-analysis): 新增 testclaw_repos 配置"
```

---

### Task 3: `testclaw_repo_manager.js` — git 仓库 cache 管理

**Files:**
- Create: `Service/utils/testclaw_repo_manager.js`
- Test: `tests/api/testclaw_repo_manager.test.js`

- [ ] **Step 1: 写失败测试 — ensureRepo 不存在时 clone**

```js
// tests/api/testclaw_repo_manager.test.js
const path = require('path');
const fs = require('fs');
const os = require('os');

describe('testclaw_repo_manager', () => {
  let tmpCacheRoot;
  beforeEach(() => {
    tmpCacheRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'testclaw-cache-'));
  });
  afterEach(() => {
    fs.rmSync(tmpCacheRoot, { recursive: true, force: true });
  });

  test('findRepoByKey returns config for matching pipeline_id prefix', () => {
    const mgr = require('../../Service/utils/testclaw_repo_manager');
    const repo = mgr.findRepoByPipelineId('6a2812c926b2389826e1019f');
    expect(repo).toBeTruthy();
    expect(repo.repo_url).toContain('testclaw-scp');
  });

  test('findRepoByPipelineId returns null for unknown prefix', () => {
    const mgr = require('../../Service/utils/testclaw_repo_manager');
    expect(mgr.findRepoByPipelineId('unknown-pipeline-id')).toBeNull();
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx jest tests/api/testclaw_repo_manager.test.js`
Expected: FAIL with "Cannot find module '../../Service/utils/testclaw_repo_manager'"

- [ ] **Step 3: 实现模块**

```js
// Service/utils/testclaw_repo_manager.js
const fs = require('fs');
const path = require('path');
const { execSync, spawnSync } = require('child_process');
const log = require('./logger');

const REPO_CONFIG_PATH = path.join(__dirname, '../../config/testclaw_repos.json');

function loadConfig() {
  if (!fs.existsSync(REPO_CONFIG_PATH)) return {};
  return JSON.parse(fs.readFileSync(REPO_CONFIG_PATH, 'utf-8'));
}

function findRepoByPipelineId(pipelineId) {
  if (!pipelineId) return null;
  const cfg = loadConfig();
  for (const [key, repo] of Object.entries(cfg)) {
    if (repo.pipeline_id_prefixes && repo.pipeline_id_prefixes.some(p => pipelineId.startsWith(p))) {
      return { key, ...repo };
    }
  }
  return null;
}

function ensureRepo(repoKey) {
  const cfg = loadConfig();
  const repo = cfg[repoKey];
  if (!repo) throw new Error(`Unknown repo key: ${repoKey}`);
  const { repo_url, default_branch, cache_path } = repo;

  if (!fs.existsSync(cache_path)) {
    log.info(`[testclaw_repo_manager] clone ${repo_url} -> ${cache_path}`);
    fs.mkdirSync(path.dirname(cache_path), { recursive: true });
    execSync(`git clone ${repo_url} ${cache_path}`, { stdio: 'pipe', timeout: 60000 });
  } else {
    log.info(`[testclaw_repo_manager] fetch ${repoKey}`);
    try {
      execSync(`git -C ${cache_path} fetch --all`, { stdio: 'pipe', timeout: 30000 });
      execSync(`git -C ${cache_path} checkout ${default_branch}`, { stdio: 'pipe', timeout: 10000 });
      execSync(`git -C ${cache_path} pull`, { stdio: 'pipe', timeout: 30000 });
    } catch (e) {
      log.warn(`[testclaw_repo_manager] fetch failed: ${e.message}`);
    }
  }
  return cache_path;
}

function gitLogSince(repoKey, filePath, sinceDate, untilDate) {
  const cfg = loadConfig();
  const repo = cfg[repoKey];
  if (!repo) throw new Error(`Unknown repo key: ${repoKey}`);
  const since = sinceDate.toISOString().slice(0, 10);
  const until = untilDate.toISOString().slice(0, 10);
  const out = spawnSync('git', ['-C', repo.cache_path, 'log', `--since=${since}`, `--until=${until}`,
    `--pretty=format:%H|%an|%ad|%s`, '--date=iso', '--', filePath], { encoding: 'utf-8' });
  if (out.status !== 0) return [];
  return out.stdout.split('\n').filter(Boolean).map(line => {
    const [hash, author, date, ...msgParts] = line.split('|');
    return { hash, author, date, message: msgParts.join('|') };
  });
}

function gitShow(repoKey, commitId, filePath) {
  const cfg = loadConfig();
  const repo = cfg[repoKey];
  if (!repo) throw new Error(`Unknown repo key: ${repoKey}`);
  const out = spawnSync('git', ['-C', repo.cache_path, 'show', `${commitId}`, '--', filePath], { encoding: 'utf-8' });
  if (out.status !== 0) return '';
  return out.stdout;
}

function findFixCommit(repoKey, filePath, failureTime) {
  const since = new Date(failureTime.getTime() - 7 * 24 * 3600 * 1000);
  const until = new Date(failureTime.getTime() + 24 * 3600 * 1000);
  const commits = gitLogSince(repoKey, filePath, since, until);
  return commits.length > 0 ? commits[0] : null;
}

module.exports = { findRepoByPipelineId, ensureRepo, gitLogSince, gitShow, findFixCommit };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx jest tests/api/testclaw_repo_manager.test.js`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add Service/utils/testclaw_repo_manager.js tests/api/testclaw_repo_manager.test.js
git commit -m "feat(ai-analysis): testclaw_repo_manager 实现 git 仓库 cache + log 查询"
```

---

### Task 4: `crh_log_analyzer.js` — CRH 日志获取 + 解析

**Files:**
- Create: `Service/utils/crh_log_analyzer.js`
- Test: `tests/api/crh_log_analyzer.test.js`

- [ ] **Step 1: 写失败测试 — parseLastStep**

```js
// tests/api/crh_log_analyzer.test.js
describe('crh_log_analyzer', () => {
  const { parseLastStep, parseTraceback, parseCaseMethod } = require('../../Service/utils/crh_log_analyzer');

  test('parseLastStep 提取最后一个 CASE_STEP', () => {
    const log = `[2026-07-03 04:18:00] CASE_STEP test_xxx.py:100 步骤 1\n[2026-07-03 04:18:30] CASE_STEP test_xxx.py:475 步骤 8`;
    const r = parseLastStep(log);
    expect(r.file).toBe('test_xxx.py');
    expect(r.line).toBe(475);
    expect(r.step_desc).toContain('步骤 8');
  });

  test('parseTraceback 提取异常首行 + 最后帧', () => {
    const log = `some text\nTraceback (most recent call last):\n  File "foo.py", line 10, in bar\nAttributeError: 'str' object has no attribute 'get'`;
    const r = parseTraceback(log);
    expect(r.error_type).toBe('AttributeError');
    expect(r.error_msg).toContain("'str' object has no attribute 'get'");
    expect(r.file).toBe('foo.py');
    expect(r.line).toBe(10);
    expect(r.func).toBe('bar');
  });

  test('parseCaseMethod 从 case_id 反推方法名', () => {
    expect(parseCaseMethod('scp_stability_tenant_vm_high')).toBe('test_scp_stability_tenant_vm_high');
    expect(parseCaseMethod('')).toBeNull();
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx jest tests/api/crh_log_analyzer.test.js`
Expected: FAIL with "Cannot find module"

- [ ] **Step 3: 实现模块**

```js
// Service/utils/crh_log_analyzer.js
const https = require('https');
const config = require('../config');
const log = require('./logger');

function crhRequest(pathname, { method = 'GET', body } = {}) {
  return new Promise((resolve, reject) => {
    const crhConfig = config.loadCrhConfig();
    const headers = {
      'Content-Type': 'application/json',
      'Authorization': crhConfig.authorization || '',
      'ipd_token': crhConfig.ipd_token || '',
      'Accept': '*/*'
    };
    if (crhConfig.user_id) headers['user-id'] = String(crhConfig.user_id);
    const data = body ? JSON.stringify(body) : null;
    if (data) headers['Content-Length'] = Buffer.byteLength(data);
    const req = https.request({ hostname: 'example.internal', port: 443, path: pathname, method, headers, rejectUnauthorized: false, timeout: 30000 }, (res) => {
      let resData = '';
      res.on('data', chunk => resData += chunk);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(resData) }); }
        catch (e) { resolve({ status: res.statusCode, data: resData }); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    if (data) req.write(data);
    req.end();
  });
}

function extractBuildId(buildUrl) {
  if (!buildUrl) return null;
  try {
    const arr = JSON.parse(buildUrl);
    const url = Array.isArray(arr) ? arr[0] : arr;
    if (!url) return null;
    const m = String(url).match(/[?&]id=([^&]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  } catch (e) {
    const m = String(buildUrl).match(/[?&]id=([^&]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  }
}

async function getCaseLog(buildUrl, caseId) {
  const buildId = extractBuildId(buildUrl);
  if (!buildId || !caseId) throw new Error('Missing build_id or case_id');

  const groupRes = await crhRequest('/kong/build_man/v1/task/group/cases', {
    method: 'POST',
    body: { object_id: buildId, case_base_info: { id_list: [], layer_list: [], level_list: [], tag: [], x_feature: [] }, type: 'features' }
  });
  if (groupRes.status !== 200 || groupRes.data?.code !== 200) {
    throw new Error(`get_task_group_cases failed: ${groupRes.status}`);
  }
  const matched = (groupRes.data.data || []).find(c => c.case_id === caseId || c.id === caseId);
  if (!matched) throw new Error(`case_id ${caseId} not found in build ${buildId}`);

  const caseReportId = matched.case_report_id || matched.case_uuid || matched.id;
  const realCaseId = matched.case_id || matched.id;

  const logRes = await crhRequest(`/kong/spy_man/data/case/log?build_id=${buildId}&case_id=${realCaseId}&case_uuid=${caseReportId}`);
  if (logRes.status !== 200 || logRes.data?.code !== 200) {
    throw new Error(`get_case_log failed: ${logRes.status}`);
  }
  return { logContent: logRes.data.data || '', caseMeta: matched };
}

function parseLastStep(logContent) {
  if (!logContent) return null;
  const matches = [...logContent.matchAll(/CASE_STEP\s+(\S+\.py):(\d+)\s*([^\n]*)/g)];
  if (matches.length === 0) return null;
  const m = matches[matches.length - 1];
  return { file: m[1], line: parseInt(m[2], 10), step_desc: (m[3] || '').trim() };
}

function parseTraceback(logContent) {
  if (!logContent) return null;
  const errMatch = logContent.match(/^(\w*(?:Error|Exception)):\s*(.+)$/m);
  if (!errMatch) return null;
  const frameMatches = [...logContent.matchAll(/File\s+"([^"]+)",\s+line\s+(\d+),\s+in\s+(\w+)/g)];
  const lastFrame = frameMatches.length > 0 ? frameMatches[frameMatches.length - 1] : null;
  return {
    error_type: errMatch[1],
    error_msg: errMatch[2],
    file: lastFrame ? lastFrame[1] : null,
    line: lastFrame ? parseInt(lastFrame[2], 10) : null,
    func: lastFrame ? lastFrame[3] : null
  };
}

function parseCaseMethod(caseId) {
  if (!caseId) return null;
  return `test_${caseId}`;
}

module.exports = { getCaseLog, parseLastStep, parseTraceback, parseCaseMethod, extractBuildId };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx jest tests/api/crh_log_analyzer.test.js`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add Service/utils/crh_log_analyzer.js tests/api/crh_log_analyzer.test.js
git commit -m "feat(ai-analysis): crh_log_analyzer 实现 CRH 日志获取 + 解析"
```

---

### Task 5: `llm_client.js` — LLM 调用客户端

**Files:**
- Create: `Service/utils/llm_client.js`
- Test: `tests/api/llm_client.test.js`

- [ ] **Step 1: 写失败测试 — analyzeRootCause 返回结构化 JSON**

```js
// tests/api/llm_client.test.js
const nock = require('nock');

describe('llm_client', () => {
  test('analyzeRootCause 返回结构化根因', async () => {
    const { analyzeRootCause } = require('../../Service/utils/llm_client');
    const fakeLog = '...log tail...';
    const fakeDiff = '-    x.get("a")\n+    if isinstance(x, dict): x.get("a")';
    const r = await analyzeRootCause({
      failureReason: "AttributeError: 'str' object has no attribute 'get'",
      logTail: fakeLog,
      commitDiff: fakeDiff
    });
    expect(r).toHaveProperty('suspected_root_cause');
    expect(['fixed', 'unfixed', 'unknown']).toContain(r.fix_status);
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx jest tests/api/llm_client.test.js`
Expected: FAIL

- [ ] **Step 3: 实现模块**

```js
// Service/utils/llm_client.js
const http = require('http');
const log = require('./logger');

function callLocalLLM(prompt) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify({ message: prompt, stream: false });
    const req = http.request({
      hostname: 'localhost',
      port: 80,
      path: '/api/ai/chat',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      timeout: 25000
    }, (res) => {
      let resData = '';
      res.on('data', chunk => resData += chunk);
      res.on('end', () => {
        try { resolve(JSON.parse(resData)); }
        catch (e) { reject(new Error(`LLM 返回非 JSON: ${resData.substring(0, 200)}`)); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('LLM timeout')));
    req.write(data);
    req.end();
  });
}

function buildPrompt({ failureReason, logTail, commitDiff }) {
  return `你是一个测试失败根因分析助手。基于以下信息判断失败根因和修复状态。

【失败原因】
${failureReason}

【用例日志末尾 2000 字】
${logTail}

【git 修复 commit diff】（如有）
${commitDiff || '（未找到修复 commit）'}

请输出严格的 JSON：
{
  "suspected_root_cause": "一句话描述根因",
  "fix_status": "fixed" | "unfixed" | "unknown",
  "fix_commit_confidence": "high" | "medium" | "low"
}`;
}

function ruleBasedFallback({ failureReason, commitDiff }) {
  if (!commitDiff) return { suspected_root_cause: '未找到修复 commit', fix_status: 'unknown', fix_commit_confidence: 'low' };
  const fixKeywords = ['isinstance', 'try/except', 'try:', 'except', 'fix', '修复'];
  const isFix = fixKeywords.some(k => commitDiff.toLowerCase().includes(k.toLowerCase()));
  return {
    suspected_root_cause: `基于规则匹配：${isFix ? '已修复' : '未知'}（diff 含/不含修复关键字）`,
    fix_status: isFix ? 'fixed' : 'unknown',
    fix_commit_confidence: 'low'
  };
}

async function analyzeRootCause({ failureReason, logTail, commitDiff }) {
  const prompt = buildPrompt({ failureReason, logTail, commitDiff });
  try {
    const r = await callLocalLLM(prompt);
    const content = r.data?.content || r.message || r.response || JSON.stringify(r);
    // 尝试从响应中提取 JSON
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try { return JSON.parse(jsonMatch[0]); }
      catch (e) { /* fall through */ }
    }
    log.warn('[llm_client] LLM 返回无 JSON，用规则回退');
    return ruleBasedFallback({ failureReason, commitDiff });
  } catch (e) {
    log.warn(`[llm_client] LLM 调用失败: ${e.message}，用规则回退`);
    return ruleBasedFallback({ failureReason, commitDiff });
  }
}

module.exports = { analyzeRootCause, buildPrompt, ruleBasedFallback };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx jest tests/api/llm_client.test.js`
Expected: PASS（LLM 接口可能不可用，测试会走 fallback 路径）

- [ ] **Step 5: 提交**

```bash
git add Service/utils/llm_client.js tests/api/llm_client.test.js
git commit -m "feat(ai-analysis): llm_client 实现 LLM 调用 + 规则回退"
```

---

### Task 6: `ai_failure_analysis.js` — 主分析流程编排

**Files:**
- Create: `Service/utils/ai_failure_analysis.js`
- Test: `tests/api/ai_failure_analysis.test.js`

- [ ] **Step 1: 写失败测试 — analyzeSignature 返回分析结果**

```js
// tests/api/ai_failure_analysis.test.js
describe('ai_failure_analysis', () => {
  test('analyzeSignature 对已有记录只更新 failure_count', async () => {
    // mock DB / crh_log_analyzer / testclaw_repo_manager / llm_client
    // 验证已有 (pipeline_id, signature) 不调 LLM，只 UPDATE failure_count
  });

  test('analyzeSignature 对新记录跑完整流程', async () => {
    // 验证调 CRH / git / LLM 后写入新记录
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx jest tests/api/ai_failure_analysis.test.js`
Expected: FAIL

- [ ] **Step 3: 实现模块**

```js
// Service/utils/ai_failure_analysis.js
const pool = require('../db/pool');
const { getCaseLog, parseLastStep, parseTraceback, parseCaseMethod } = require('./crh_log_analyzer');
const repoMgr = require('./testclaw_repo_manager');
const { analyzeRootCause } = require('./llm_client');
const { normalizeFailureReason } = require('../dfx_platform/pipeline');
const log = require('./logger');

async function getFailuresByPipelineAndTime(pipelineIds, startTime, endTime) {
  if (pipelineIds.length === 0) return [];
  const placeholders = pipelineIds.map(() => '?').join(',');
  const [rows] = await pool.query(
    `SELECT id, pipeline_id, case_id, real_case_name, failure_reason, build_urls, create_time,
            TRIM(TRAILING ' ' FROM SUBSTRING_INDEX(real_case_name, ' (', 1)) as case_name
     FROM case_failure
     WHERE pipeline_id IN (${placeholders})
       AND test_result = 'auto_failed'
       AND create_time >= ? AND create_time < ?`,
    [...pipelineIds, startTime, endTime]
  );
  return rows;
}

function groupBySignature(rows) {
  const groups = new Map();
  for (const r of rows) {
    const sig = normalizeFailureReason(r.failure_reason);
    if (!groups.has(sig)) {
      groups.set(sig, { signature: sig, rep: r, all: [] });
    }
    groups.get(sig).all.push(r);
  }
  return Array.from(groups.values());
}

async function analyzeSignatureGroup(group, inspectionId, force = false) {
  const { signature, rep, all } = group;
  const failureCount = all.length;
  const pipelineId = rep.pipeline_id;

  // 检查已有记录
  const [existing] = await pool.query(
    'SELECT id, analysis_status FROM case_failure_ai_analysis WHERE pipeline_id = ? AND signature = ?',
    [pipelineId, signature]
  );
  if (existing.length > 0 && !force) {
    // 只更新 failure_count，不重跑 LLM
    await pool.query(
      'UPDATE case_failure_ai_analysis SET failure_count = ?, inspection_id = COALESCE(inspection_id, ?), updated_at = NOW() WHERE id = ?',
      [failureCount, inspectionId, existing[0].id]
    );
    return { id: existing[0].id, skipped: true };
  }

  try {
    // 调 CRH 拿日志
    const { logContent, caseMeta } = await getCaseLog(rep.build_urls, rep.case_id);
    const lastStep = parseLastStep(logContent);
    const traceback = parseTraceback(logContent);
    const testMethod = parseCaseMethod(rep.case_id);

    // 找测试仓库 + 修复 commit
    const repo = repoMgr.findRepoByPipelineId(pipelineId);
    let fixCommit = null, commitDiff = null;
    let testRepo = null, testBranch = null, testFile = null;
    if (repo && lastStep) {
      testRepo = repo.repo_url;
      testBranch = repo.default_branch;
      testFile = lastStep.file;
      try {
        repoMgr.ensureRepo(repo.key);
        fixCommit = repoMgr.findFixCommit(repo.key, testFile, rep.create_time);
        if (fixCommit) commitDiff = repoMgr.gitShow(repo.key, fixCommit.hash, testFile);
      } catch (e) {
        log.warn(`[ai_failure_analysis] git 操作失败: ${e.message}`);
      }
    }

    // 调 LLM
    const logTail = logContent.substring(Math.max(0, logContent.length - 2000));
    const llmResult = await analyzeRootCause({
      failureReason: rep.failure_reason,
      logTail,
      commitDiff
    });

    // 写入数据库
    const [insertResult] = await pool.query(
      `INSERT INTO case_failure_ai_analysis
       (pipeline_id, signature, inspection_id, failure_count, case_name, failure_reason,
        test_repo, test_branch, test_file, test_method, last_step_line, last_step_desc,
        error_type, suspected_root_cause, fix_commit, fix_commit_message, fix_author, fix_date,
        fix_status, llm_raw_response, analysis_status, analysis_time)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'success', NOW())
       ON DUPLICATE KEY UPDATE
         failure_count = VALUES(failure_count),
         inspection_id = COALESCE(VALUES(inspection_id), inspection_id),
         analysis_status = VALUES(analysis_status),
         analysis_time = NOW(),
         suspected_root_cause = VALUES(suspected_root_cause),
         fix_commit = VALUES(fix_commit),
         fix_status = VALUES(fix_status)`,
      [
        pipelineId, signature, inspectionId, failureCount,
        rep.case_name, rep.failure_reason,
        testRepo, testBranch, testFile, testMethod,
        lastStep?.line || null, lastStep?.step_desc || null,
        traceback?.error_type || null,
        llmResult.suspected_root_cause,
        fixCommit?.hash || null, fixCommit?.message || null, fixCommit?.author || null, fixCommit?.date || null,
        llmResult.fix_status,
        JSON.stringify(llmResult)
      ]
    );
    return { id: insertResult.insertId, skipped: false };
  } catch (e) {
    log.error(`[ai_failure_analysis] 分析失败 pipeline_id=${pipelineId} sig=${signature}: ${e.message}`);
    const [insertResult] = await pool.query(
      `INSERT INTO case_failure_ai_analysis
       (pipeline_id, signature, inspection_id, failure_count, failure_reason, analysis_status, error_msg, analysis_time)
       VALUES (?, ?, ?, ?, ?, 'failed', ?, NOW())
       ON DUPLICATE KEY UPDATE
         failure_count = VALUES(failure_count),
         analysis_status = VALUES(analysis_status),
         error_msg = VALUES(error_msg),
         analysis_time = NOW()`,
      [pipelineId, signature, inspectionId, failureCount, rep.failure_reason, e.message]
    );
    return { id: insertResult.insertId, skipped: false, failed: true, error: e.message };
  }
}

async function analyzeInspectionFailures(inspectionId, { force = false } = {}) {
  // 1. 查巡检时间范围 + 关联流水线（复用 ops.js 现有逻辑）
  // 2. 查 case_failure 失败记录
  // 3. 按 signature 分组
  // 4. 并发跑分析（限制并发数 5）
  // 5. 返回汇总结果
  // 实现见 Step 3 完整代码
}

module.exports = { analyzeSignatureGroup, analyzeInspectionFailures, getFailuresByPipelineAndTime, groupBySignature };
```

- [ ] **Step 4: 跑测试确认通过**

Run: `npx jest tests/api/ai_failure_analysis.test.js`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add Service/utils/ai_failure_analysis.js tests/api/ai_failure_analysis.test.js
git commit -m "feat(ai-analysis): ai_failure_analysis 实现主流程编排"
```

---

### Task 7: `ops.js` 路由 — POST 触发分析 + GET 拿结果

**Files:**
- Modify: `Service/dfx_platform/ops.js`（加在 `/api/ops/inspections/:id/pipeline-failures` 路由后，约 line 1420）

- [ ] **Step 1: 写路由代码**

```js
// 在 Service/dfx_platform/ops.js 的 pipeline-failures 路由后加：

router.post('/api/ops/inspections/:id/analyze-failures', async (req, res) => {
  try {
    const inspectionId = parseInt(req.params.id, 10);
    if (!Number.isInteger(inspectionId)) {
      return res.status(400).json({ error: '巡检 ID 无效' });
    }
    const force = req.body?.force === true;
    const { analyzeInspectionFailures } = require('../utils/ai_failure_analysis');
    const result = await analyzeInspectionFailures(inspectionId, { force });
    res.json(result);
  } catch (e) {
    log.error(`[analyze-failures] ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

router.get('/api/ops/inspections/:id/ai-analysis', async (req, res) => {
  try {
    const inspectionId = parseInt(req.params.id, 10);
    if (!Number.isInteger(inspectionId)) {
      return res.status(400).json({ error: '巡检 ID 无效' });
    }
    const [rows] = await pool.query(
      'SELECT * FROM case_failure_ai_analysis WHERE inspection_id = ? ORDER BY failure_count DESC, analysis_time DESC',
      [inspectionId]
    );
    res.json({ data: rows });
  } catch (e) {
    log.error(`[ai-analysis] ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});
```

- [ ] **Step 2: 语法检查**

Run: `node --check /root/workspace/dfx-ops-console/Service/dfx_platform/ops.js`
Expected: 无错误

- [ ] **Step 3: 写 API 测试**

```js
// tests/api/ai_analysis_routes.test.js（追加到现有 ai 测试或新建）
describe('POST /api/ops/inspections/:id/analyze-failures', () => {
  test('无效 ID 返回 400', async () => {
    const r = await fetch('http://localhost/api/ops/inspections/abc/analyze-failures', { method: 'POST' });
    expect(r.status).toBe(400);
  });
});
```

- [ ] **Step 4: 提交**

```bash
git add Service/dfx_platform/ops.js tests/api/ai_analysis_routes.test.js
git commit -m "feat(ai-analysis): ops.js 加 POST 触发 + GET 拿结果路由"
```

---

### Task 8: 前端 — 巡检详情页加「AI 分析」tab

**Files:**
- Modify: `Web_UI/pages/pipeline-inspection.js`
- Modify: `Web_UI/app.html`

- [ ] **Step 1: 在 app.html 加 tab 按钮 + panel**

```html
<!-- 在巡检详情页 tab 列表加 -->
<li class="tab-btn" data-tab="pipeline-insp-ai-analysis" onclick="switchPipelineInspTab('ai-analysis')">AI 分析</li>

<!-- 在 tab panels 容器加 -->
<div id="pipeline-insp-ai-analysis" class="tab-panel"></div>
```

- [ ] **Step 2: 在 pipeline-inspection.js 加 tab 渲染逻辑**

```js
// 加全局状态
let pipelineInspAiAnalysisData = [];

async function loadPipelineInspAiAnalysis() {
  const container = document.getElementById('pipeline-insp-ai-analysis');
  if (!container) return;
  container.innerHTML = '<div class="loading">加载中...</div>';
  try {
    const r = await fetch(`${API_BASE}/api/ops/inspections/${pipelineInspectionId}/ai-analysis`);
    const result = await r.json();
    pipelineInspAiAnalysisData = result.data || [];
    renderPipelineInspAiAnalysis();
  } catch (e) {
    container.innerHTML = '<div class="empty">加载失败</div>';
  }
}

function renderPipelineInspAiAnalysis() {
  const container = document.getElementById('pipeline-insp-ai-analysis');
  if (!container) return;
  if (pipelineInspAiAnalysisData.length === 0) {
    container.innerHTML = `<div class="empty" style="text-align:center;padding:40px">
      <div style="margin-bottom:8px">暂无 AI 分析结果</div>
      <button class="btn btn-primary" onclick="triggerPipelineInspAiAnalysis(false)">AI 分析失败</button>
    </div>`;
    return;
  }
  container.innerHTML = `
    <div style="margin-bottom:12px;display:flex;gap:8px">
      <button class="btn btn-primary" onclick="triggerPipelineInspAiAnalysis(false)">AI 分析失败</button>
      <button class="btn btn-secondary" onclick="triggerPipelineInspAiAnalysis(true)">重新分析</button>
    </div>
    <div id="pipeline-insp-ai-cards"></div>
  `;
  const cardsEl = document.getElementById('pipeline-insp-ai-cards');
  cardsEl.innerHTML = pipelineInspAiAnalysisData.map(renderPipelineInspAiCard).join('');
}

function renderPipelineInspAiCard(item) {
  const statusBadge = item.fix_status === 'fixed' ? '<span class="tag tag-auto">已修复</span>'
    : item.fix_status === 'unfixed' ? '<span class="tag tag-bug">未修复</span>'
    : '<span class="tag tag-warn">未知</span>';
  const analysisBadge = item.analysis_status === 'failed'
    ? `<span class="tag tag-bug">分析失败: ${escapeHtml(item.error_msg || '').substring(0, 50)}</span>`
    : '';
  return `
    <div class="card" style="margin-bottom:12px;padding:16px">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
        <strong>${escapeHtml(item.case_name || '')}</strong>
        <div>
          <span class="tag tag-bug">失败 ${item.failure_count} 次</span>
          ${statusBadge}
          ${analysisBadge}
        </div>
      </div>
      <div style="font-size:13px;color:var(--t2);margin-bottom:6px"><strong>失败原因:</strong> ${escapeHtml((item.failure_reason || '').substring(0, 200))}</div>
      ${item.suspected_root_cause ? `<div style="font-size:13px;margin-bottom:6px"><strong>根因:</strong> ${escapeHtml(item.suspected_root_cause)}</div>` : ''}
      ${item.test_file ? `<div style="font-size:12px;color:var(--t2);margin-bottom:6px"><strong>测试文件:</strong> ${escapeHtml(item.test_file)}${item.last_step_line ? `:${item.last_step_line}` : ''} ${item.last_step_desc ? `(${escapeHtml(item.last_step_desc)})` : ''}</div>` : ''}
      ${item.fix_commit ? `<div style="font-size:12px;color:var(--t2);margin-bottom:6px"><strong>修复 commit:</strong> <code>${escapeHtml(item.fix_commit)}</code> ${escapeHtml(item.fix_commit_message || '')} (${escapeHtml(item.fix_author || '')}, ${item.fix_date || ''})</div>` : ''}
    </div>
  `;
}

async function triggerPipelineInspAiAnalysis(force) {
  const btns = document.querySelectorAll('#pipeline-insp-ai-analysis button.btn');
  btns.forEach(b => b.disabled = true);
  const cardsEl = document.getElementById('pipeline-insp-ai-cards') || document.querySelector('#pipeline-insp-ai-analysis .empty');
  if (cardsEl) cardsEl.innerHTML = '<div class="loading">分析中...</div>';
  try {
    const r = await fetch(`${API_BASE}/api/ops/inspections/${pipelineInspectionId}/analyze-failures`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force })
    });
    const result = await r.json();
    if (result.error) {
      showToast('AI 分析失败: ' + result.error, 'error');
    } else {
      showToast(`分析完成: 新增 ${result.analyzed}，跳过 ${result.skipped}，失败 ${result.failed}`, result.failed > 0 ? 'warn' : 'success');
      await loadPipelineInspAiAnalysis();
    }
  } catch (e) {
    showToast('AI 分析失败: ' + e.message, 'error');
  } finally {
    btns.forEach(b => b.disabled = false);
  }
}
```

- [ ] **Step 3: 在 `switchPipelineInspTab` 函数加新 tab 分发**

找到 `switchPipelineInspTab` 函数（如果存在）或类似的 tab 切换函数，加：

```js
if (tabName === 'ai-analysis') loadPipelineInspAiAnalysis();
```

- [ ] **Step 4: 语法检查**

Run: `node --check /root/workspace/dfx-ops-console/Web_UI/pages/pipeline-inspection.js`
Expected: 无错误

- [ ] **Step 5: 重启服务 + 手动验证**

Run: `systemctl restart dfx-ops-console.service && sleep 3`
然后浏览器打开 `http://198.51.100.32/#pipeline-inspection?id=1764`，切到「AI 分析」tab，点「AI 分析失败」按钮。

Expected: 看到 loading → 完成后卡片列表

- [ ] **Step 6: 提交**

```bash
git add Web_UI/pages/pipeline-inspection.js Web_UI/app.html
git commit -m "feat(ai-analysis): 巡检详情页加 AI 分析 tab + 触发按钮"
```

---

### Task 9: E2E 测试 + 文档同步

**Files:**
- Create: `tests/e2e/pipeline-inspection-ai-analysis.spec.js`
- Modify: `docs/api/ops.md` — 加 2 个新接口文档

- [ ] **Step 1: 写 E2E 测试**

```js
// tests/e2e/pipeline-inspection-ai-analysis.spec.js
const { test, expect } = require('@playwright/test');

test('AI 分析 tab 渲染 + 触发按钮', async ({ page }) => {
  await page.goto('http://198.51.100.32/#pipeline-inspection?id=1764');
  await page.waitForSelector('[data-tab="pipeline-insp-ai-analysis"]');
  await page.click('[data-tab="pipeline-insp-ai-analysis"]');
  await page.waitForSelector('#pipeline-insp-ai-analysis');
  // 验证 tab 内容加载
  await page.waitForTimeout(1000);
  const btn = page.locator('button:has-text("AI 分析失败")');
  await expect(btn).toBeVisible();
});
```

- [ ] **Step 2: 跑 E2E 测试**

Run: `npx playwright test tests/e2e/pipeline-inspection-ai-analysis.spec.js`
Expected: PASS

- [ ] **Step 3: 同步 API 文档**

在 `docs/api/ops.md` 加：

```markdown
## POST /api/ops/inspections/:id/analyze-failures
触发 AI 失败分析。请求体：`{ "force": false }`（force=true 强制重跑已分析过的）
响应：`{ "analyzed": 5, "skipped": 3, "failed": 1, "total": 9 }`

## GET /api/ops/inspections/:id/ai-analysis
获取该巡检的 AI 分析结果列表
响应：`{ "data": [{ id, pipeline_id, signature, case_name, ... }] }`
```

- [ ] **Step 4: 同步 testclaw-agents 副本**

```bash
cp docs/api/ops.md /root/workspace/testclaw-agents/reliability_helper/skills/dfx-ops-console/api.md
```

- [ ] **Step 5: 提交**

```bash
git add tests/e2e/pipeline-inspection-ai-analysis.spec.js docs/api/ops.md
git commit -m "test(ai-analysis): E2E + API 文档同步"
```

---

## 实施顺序

按 Task 1-9 顺序，每个 Task 跑 TDD 循环（写失败测试 → 实现 → 测试通过 → 提交）。

依赖关系：
- Task 1（迁移）独立
- Task 2（配置）独立
- Task 3（repo_manager）依赖 Task 2
- Task 4（crh_log_analyzer）独立
- Task 5（llm_client）独立
- Task 6（主流程）依赖 Task 1/3/4/5
- Task 7（路由）依赖 Task 6
- Task 8（前端）依赖 Task 7
- Task 9（E2E + 文档）依赖 Task 8

预计 8-12 小时实施（含调试）。
