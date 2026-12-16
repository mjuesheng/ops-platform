# 经验库浏览 API（只读）

平台对经验仓库**只读**：经验的增删改一律由执行机上的技能（`ops-experience-manage`）
在自己那份克隆里提交并推送，平台不参与写入。平台维护一份本地工作副本，
每个读接口先同步到远端最新，再把文件树/内容/统计/提交历史读出来给页面显示。

> **历史说明**：这里曾经有 A14 `POST /jobs`（提交增删改任务）、A15 `GET /jobs/:id`
> （查任务）以及配套的任务队列（按文件串行、commit + push）。页面早已不再调用它们，
> 技能侧也是直接操作 git，从未走过这两个接口，因此已整体移除。
> 移除的另一个原因：写任务队列和只读同步共用一个本地工作副本，
> `ensureClone` 的 `reset --hard` 会在 commit 与 push 之间冲掉未推送的提交。

> **页面定位**：`#experience-library`（DFX环境运维知识库）分两个选项卡页：
> 「运维经验库」为只读展示——看文件树、模糊搜索、Markdown 渲染正文、看历史提交；
> 「产品知识库」展示经验仓库 `product/` 当前已发布的知识卡，接口见
> [product-library.md](./product-library.md)。要改经验点「让 AI 修改经验」
> 跳到 AI 会话（`#ai-assistant`），由经验管理技能完成写入；产品知识的写入与发布
> 仍走 `product-knowledge.md` 的审核链，本页不提供编辑入口。

git 是同步出口与审计留痕；执行机在下发前按 commit sha 同步整份工作副本。

---

## 鉴权

所有接口需 `requireVerifiedHuman`。本模块不含任何写接口，
因此不再需要 `experience_library_editor` 角色。

---

## A16 列经验文件树

`GET /api/testclaw/experience-library/files`

返回 `{ success, head, branch, files: [{path, size}], stale, sync_warning?, sync_error? }`。
首次调用会 clone 工作副本。

### 同步失败时的降级（files / commits / stats 三个读接口一致）

拉远端失败（网络不通、远端不可达、凭证失效）时**不返回 503**：本地工作副本仍可读，
接口照常返回数据，并附上

| 字段 | 说明 |
|---|---|
| `stale` | `true` 表示这次没从远端同步上，数据来自本地副本；正常为 `false` |
| `sync_warning` | 只在 `stale: true` 时出现，给页面直接展示的提示文案 |
| `sync_error` | 只在 `stale: true` 时出现，git 的原始报错（已脱敏） |

页面拿到 `stale: true` 会在文件树上方显示一条黄色提示「可能不是最新，稍后点刷新重试」，
**数据照常展示**。只有「本地副本都不存在且 clone 失败」才会返回 503 `CLONE_FAILED`。

## A17 读文件内容

`GET /api/testclaw/experience-library/files/<相对路径>`

返回 `{ success, path, head, content }`。路径含 `..` 会被拒绝；不存在返回 404。

## A16.2 提交历史

`GET /api/testclaw/experience-library/commits?limit=20`

读工作副本的真实 `git log`，页面「提交历史」区块用。
这是**仓库真实提交**，是审计留痕的权威来源。首次调用会 clone 工作副本。

页面只做概览，**最多返回 20 条**（超过按 20 截断），完整历史请到返回的
`repo_url` 仓库页面查看，页面上会给出链接。

| 参数 | 必填 | 说明 |
|---|---|---|
| `limit` | 否 | 返回条数，默认 20，上限 20 |

```json
{
  "success": true, "head": "3eb1461…", "branch": "release",
  "repo_url": "https://example.internal/t-114c2bf3/wiki-ops-experience.git",
  "limit": 20,
  "commits": [{
    "sha": "3eb1461a…（40 位）",
    "shortSha": "3eb1461",
    "author": "郝伟", "authorEmail": "user6@example.com",
    "date": "2026-11-03T22:33:00+08:00",
    "subject": "经验(新增): 经验更新",
    "body": "多行提交信息时完整返回",
    "files": ["00_ops_exp/00_经验库索引.md", "…"]
  }]
}
```

按提交时间倒序。`files` 是该提交改动的文件（`--name-only`），合并提交为空数组。
解析用 `git log -z`（NUL 分隔）+ `core.quotepath=false`，中文文件名原样、多行 body
不会被误当成文件名。

## A16.3 经验统计

`GET /api/testclaw/experience-library/stats`

页面「经验统计」区块用。口径对齐 `ops-experience-manage` 技能的
`analyze_experience_stats.py`。类别计数与结论分布直接复用索引扫描，
与三处索引同源。

```json
{
  "success": true, "branch": "release", "head": "3eb1461…",
  "total": 53,
  "category": { "简单经验": 38, "复杂经验": 14, "临时经验": 1 },
  "category_order": ["简单经验", "复杂经验", "临时经验"],
  "conclusion_dist": { "not_bug": 44, "known_bug": 2, "bug": 12, "pending": 23, "manual_processing": 2 },
  "env_dist": { "hci": 51, "scp": 41, "acg": 18 },
  "env_types": ["hci", "scp", "acg"],
  "category_env": { "简单经验": { "hci": 37, "scp": 31, "acg": 9 }, "…": {} },
  "by_author_category": { "dfx-ops-console": { "简单经验": 38, "复杂经验": 14, "临时经验": 1 } },
  "by_author_activity": { "dfx-ops-console": { "add": 19, "modify": 0, "lastAt": "…" } },
  "recent_activity": {
    "7d":  { "add": 0, "modify": 1, "commits": 1,
             "by_author": { "dfx-ops-console": { "add": 0, "modify": 1 } },
             "by_author_category": { "dfx-ops-console": { "简单经验": 0, "复杂经验": 0, "临时经验": 0 } } },
    "30d": { "add": 19, "modify": 0, "commits": 2,
             "by_author": { "dfx-ops-console": { "add": 19, "modify": 0 } },
             "by_author_category": { "dfx-ops-console": { "简单经验": 12, "复杂经验": 7, "临时经验": 0 } } }
  },
  "recent_windows": [ { "key": "7d", "days": 7, "label": "近一周" }, { "key": "30d", "days": 30, "label": "近一月" } ],
  "activity_note": "活跃度按 commit 级统计…非段落级精确数"
}
```

口径：

- **类别计数**：简单库按 `### 名称` 标题数，99/98 按 `.md` 文件数（排除 `00_*索引`）。
- **结论分布**：解析「结论类型」列；一条经验可命中多个结论，各自计一次。
- **产品覆盖**（hci/scp/acg）：读每条 `**环境类型**` 字段归一；
  `所有`/`全部`/`通用`/`all` 展开为三产品各计一次，故三段合计可能 > 总数。
- **按人归属**：每条经验按其在 git 历史中**首次出现**的 commit 的 author 归入三类之一。
  归因单位是**条目**不是文件——四份简单经验合集从建库起就存在，往 `04` 里新加一条
  仍然是「加它的人新增的」。所以这里逐 commit 比对条目标题集合（与「新增」列同一口径），
  绝不能按「合集文件首次出现」归因，否则会出现「简单 0 却新增 2」这种自相矛盾。
  同一份数据换一次归因口径不改总数：`Σ(按人三类) == total` 恒成立。
- **按人活跃**：commit 级近似（首次新增文件计新增，其后改动计修改），非段落级
  逐 diff 精确数——响应里 `activity_note` 如实标注，页面照实展示。
- **最近一周/一月的新增与修改**（`recent_activity`）：只把时间窗口内的 commit 计入；
  某文件在窗口内**全局首次出现**计 `add`，全局首次在窗口之外、窗口内被改计 `modify`。
  窗口内同一文件多次提交只计一次首触类型（`commits` 仍按提交次数计）。
  `by_author_category` 是窗口内**新增条目**的分类计数（修改不改变归属，不计），
  键与全量 `by_author_category` 一致（`简单经验/复杂经验/临时经验`）。
  页面「经验统计 → 按人」切换窗口时：
  - 分类列改用 `by_author_category`（窗口内新增），新增/修改列用 `by_author`；
  - 只列出窗口内有新增或修改的人，合计同步按窗口求和；
  - 页面其他存量指标（总数/类别/结论/产品覆盖）不随窗口变化。
  窗口基准时间取服务端当前时间（`computeStats` 支持注入 `now` 便于测试）。
- **作者归一**：按人统计前先把 git author 统一成人名，避免同一人拆成多行：
  `张三1234`（人名+工号）和 `张三` 都归一为 `张三`；纯工号 `1234` 通过
  其他 commit 的 `张三1234` 或 `user15@example.com` 反查为 `张三`。
  自动化账号（`dfx-ops-console` / `platform-batch-*` / `costrict-admin`）仍按别名归一。

## A16.5 模糊搜索经验内容

`GET /api/testclaw/experience-library/search?q=<关键词>&limit=50`

| 参数 | 必填 | 说明 |
|------|------|------|
| `q` | 是 | 查询串；按空白切词，**全部命中**才匹配（AND）。每个词不区分大小写、子串匹配 |
| `limit` | 否 | 命中文件上限，默认 50，最大 200 |

```json
{
  "success": true, "query": "登录 超时", "terms": ["登录", "超时"], "total": 1,
  "hits": [{
    "path": "00_ops_exp/99_复杂经验库/登录超时排查.md",
    "size": 1234,
    "snippets": [{ "line": 3, "text": "…现象：登录偶发超时…" }]
  }]
}
```

每个文件最多给 3 段上下文片段（命中行前后各 40 字符），页面直接展示，不必逐个打开。
缺 `q` 返回 400 `MISSING_QUERY`；无命中返回 200 且 `hits: []`。

---

## A18 执行机知识版本（阶段 6）

`GET /api/testclaw/skill-targets/:id/knowledge-status`

```json
{
  "success": true,
  "target_id": "tgt-skill-1",
  "target_revision": "env-ops@8.0.0+3ae3579",
  "platform_revision": "env-ops@8.0.0+9c1d2ab",
  "in_sync": false,
  "installed_versions": { "env-ops": "8.0.0+9c1d2ab" },
  "synced_at": "2026-10-22 11:02:00",
  "error": null
}
```

`target_revision` 是执行机当前已装技能的**版本指纹**，`platform_revision` 是 hub 上的最新版本指纹。
版本指纹的算法：技能 slug 升序排列后拼 `slug@version`，用逗号连接
（如 `env-ops@8.0.0+3ae3579`）。多技能场景下用一个字段即可表达"当前基线"。
平台取不到 hub 版本时 `platform_revision` 为 null、`error` 给出原因（不抛 500）。
要同步哪些技能由 `config/shenma.yaml` 的 `sync_skills` 决定。

---

## 下发前同步（阶段 6）

`POST /api/testclaw/tasks` 在派发前会做一次版本比对：

```
比对 target 的 knowledge_revision 与 hub 上技能的最新版本
  ├─ 一致        → 直接派发（常见路径，零开销）
  └─ 不一致      → 派 experience_sync 动作 → 等回执
                     ├─ 成功 → 放行派发
                     └─ 失败/超时 → **拒绝派发**，409 + SYNC_FAILED
```

**同步单元是 hub 上的技能条目，不是 git commit**。hub 由仓库推送自动同步，
技能与经验在同一仓库同一 commit，所以不存在"代码与经验是否兼容"的判断；
执行机侧由 `cs-cloud skillhub` 把技能落到 `$CODEX_HOME/skills/`（运行时真正加载的位置）。

拒绝时的响应：

```json
{
  "success": false,
  "error": "SYNC_FAILED",
  "detail": {
    "reason": "failed",       // failed | timeout | DISPATCH_ERROR
    "phase": "probe",         // status | install | probe
    "error": "技能自检未通过: env-ops",
    "wanted": { "env-ops": "8.0.0+9c1d2ab" },
    "target_revision": "env-ops@8.0.0+3ae3579",
    "request_id": 31
  }
}
```

`reason=timeout` 表示 target 可能离线（等待超过 `OPS_EXPERIENCE_SYNC_TIMEOUT_MS`，默认 60s）。

**执行端行为**（`experience_sync_handler.py`，调用 `cs-cloud skillhub`）：

1. `skillhub status --agent <agent> --json` 读本地已装版本 — 失败记 `phase=status`
   版本已等于期望 → 跳过安装
2. `skillhub install <slug> --agent <agent> --json` 安装/升级 — 失败记 `phase=install`
3. 自检 `<skills_root>/<slug>/SKILL.md` 存在可读、版本与期望一致 —
   失败记 `phase=probe / SKILL_NOT_INSTALLED | VERSION_MISMATCH`

错误码：`CLI_NOT_FOUND`、`CLI_FAILED`、`BAD_JSON`、`TIMEOUT`、`SKILL_NOT_INSTALLED`、
`SKILL_UNREADABLE`、`VERSION_MISMATCH`、`NO_SKILLS`。

**幂等**：同步请求按 `target_id:版本指纹` 唯一；同一版本重复派发复用一个请求与一个动作。

**不阻断的情形**：

- target 未在 `ops_skill_target` 登记（不归本机制管）；
- 平台自己取不到 hub 最新版本，或 hub 上没有目标技能（同步能力不可用 ≠ 版本落后）。

---

## 索引一致性（阶段 3）

三处索引的数字**一律由服务端扫描文件算出**，请求体里的数字不被采信：

- `00_ops_exp/00_经验库索引.md` — 主索引（各检查项经验数、复杂经验数、结论分布）
- `经验查询.md` — 完整经验清单 + 结论类型分布
- `00_ops_exp/99_复杂经验库/00_复杂经验索引.md`、`98_临时经验库/00_临时经验库索引.md` — 文档列表

写入任务在 commit 前执行 `verifyIndexes()`：任何数字与真实条目数不符即失败，
**不允许带着不一致的索引推送**。

改写是幂等的：数字没变就不落盘，不会因空白对齐产生无意义的 diff。

---

## 冲突与安全

- push 前（`rebase_before_push: true`）先 `pull --rebase`；冲突 → 任务 `failed` + `conflict_files`，
  **中止 rebase，绝不 force push**。
- 写入路径**不** `reset --hard`：已存在的副本只 `fetch`，本地变更不会被冲掉；
  冲突留给 push 前的 rebase 暴露。只有首次建副本才 clone。
- git 凭证来自部署注入（私钥文件 / 环境变量），不进配置文件、日志、API 响应。
- 所有 git 操作全局串行（一个工作副本），不同文件的任务可并行准备、串行提交。

---

## 配置

`config/experience_git.yaml`：

| 键 | 说明 |
|---|---|
| `repo_url` | 仓库地址。当前 `https://example.internal/t-114c2bf3/wiki-ops-experience.git`（经验库 + 产品知识库） |
| `branch` | 同步分支。当前 `release`——`main` 受保护，不允许程序直推 |
| `work_dir` | 平台本地克隆目录 |
| `experience_rel_path` | 经验库在仓库内的相对路径（当前 `experience`） |
| `auth_key_path` | SSH 私钥路径（部署注入，留空用系统默认） |
| `auth_token_env` | HTTPS token 的环境变量名（不写明文） |
| `user_name` / `user_email` | **committer** 身份，固定为平台服务账号 |
| `author_email_domain` | **author** 邮箱域名，author 为 `<触发人工号>@<domain>` |
| `rebase_before_push` | push 前是否 rebase（默认 true） |

### commit 身份

每次写入的 commit：

```
author    = <触发人姓名> <工号@example.internal>              ← 认证层给的，不是前端传的
committer = dfx-ops-console <user7@example.com>    ← 平台服务账号
```

工号取自 `getCurrentUser(req).userid`、显示名取 `user_name`，在**入队时**写进
`payload.author` 固定下来；执行任务时直接使用，老任务没有该字段则退回服务身份。

注意：git 服务端**不校验** author 与推送所用 token 是否同一人（实测随便填的
`probe@local` 照样被接受），所以 author 必须由平台认证层填写，不能接受前端传入。

### 凭证

token 由部署注入，不写配置文件、不进仓库、不进日志、不出现在任何 API 响应里：

- 环境变量名由 `auth_token_env` 指定，当前 `OPS_EXPERIENCE_GIT_TOKEN`；
- 部署位置 `/etc/dfx-ops-console.env`（权限 600），由 systemd `EnvironmentFile` 加载；
- 当前 token 来源：郝伟（工号 59032）在 `example.internal` 的平台 token；
- 认证方式：`http.<repo_url>.extraheader = AUTHORIZATION: bearer <token>`；
- 轮换：改 `/etc/dfx-ops-console.env` 后 `systemctl restart dfx-ops-console.service`。

---

## 测试

`tests/api/experience_library.test.js` — 19 个用例，用真实临时 git 仓库端到端验证：
增删改、索引自动对齐、幂等、权限门禁、目录穿越防护、冲突不强推。
