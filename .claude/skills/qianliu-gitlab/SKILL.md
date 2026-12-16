---
name: qianliu-gitlab
description: Use when 操作内部GitLab（code/mq/cs/bj/git）——创建MR、查diff、管理评审问题、比分支、克隆仓库
version: 2.0.1
---

# GitLab 代码协作平台 (qianliu-gitlab)

在对话中直接操作内部 GitLab：MR 查询/创建/合入、代码变更查看、评审问题管理、分支对比、文件操作、拉代码到本地。

## 支持的 GitLab 实例

| 标识 | 地址 | 说明 |
|------|------|------|
| `code` | http://example.internal | 总部（默认） |
| `mq` | http://example.internal | 民企 |
| `cs` | http://example.internal | 长沙 |
| `bj` | http://example.internal | 北京 |
| `git` | https://example.internal | 新gitlab |

不指定 `--instance` 时默认使用 `code`。

## 配置

| 平台                 | 配置文件路径                                    |
|----------------------|------------------------------------------------|
| Linux / macOS        | `~/.qianliu/config.json`                       |
| Windows (CMD)        | `%USERPROFILE%\.qianliu\config.json`           |
| Windows (PowerShell) | `$env:USERPROFILE\.qianliu\config.json`        |

访问gitlab实例获取个人令牌进行配置
```json
{
  "gitlab": {
    "token": "<REDACTED>"
  },
  "mq_gitlab": {
    "token": "<REDACTED>"
  },
  "cs_gitlab": {
    "token": "<REDACTED>"
  },
  "bj_gitlab": {
    "token": "<REDACTED>"
  },
  "git_gitlab": {
    "token": "<REDACTED>"
  }
} 

## CLI 调用速查表

**所有操作统一通过 `cli.js`，绝不用 `node -e` 或 `gitlab_api.js` 直接调用。**

**⚠️ 位置参数不能当 flag 传！** `create-mr` 的 source/target/title/assignee 都是位置参数，不存在 `--source-branch`/`--target-branch`/`--title` 这些 flags。正确：`create-mr <namespace/project> feat/xxx master "标题" 用户名`，错误：`create-mr <namespace/project> --source-branch feat/xxx --target-branch master --title "标题"`。

```bash
# MR 操作
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-mrs  <project>                        [--state --author --search --target-branch --source-branch --page --per-page]
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr    <project> <mrIid>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-diff    <project> <mrIid>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-commits <project> <mrIid>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-mr <project> <source> <target> <title> <assignee> [reviewers...]  --desc-file <path> | --desc-stdin
#                        ↑位置参数  ↑位置    ↑位置    ↑位置   ↑位置参数(用户名,非数字ID)
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js update-mr <project> <mrIid>                [--assignee --reviewers --title --desc-file --desc-stdin --labels --state-event]
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js accept-mr <project> <mrIid>                 [--remove-source-branch]

# 分支与提交
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-branches <project>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js list-commits  <project>                     [--branch --page --per-page]
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js compare       <project> <from> <to>          [--straight]

# 文件操作
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-file     <project> <filePath>            [--ref]
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-file  <project> <filePath> <branch> <commitMessage>  --content-file <path> | --content-stdin
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js update-file  <project> <filePath> <branch> <commitMessage>  --content-file <path> | --content-stdin

# 项目与克隆
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js resolve-project [dir]     # 从本地 git 仓库解析项目路径（默认当前目录）
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js is-branch-protected <project> <branch>  # 检查分支是否受保护
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-project  <project>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js clone        <project> <branch> <targetDir>  [--no-single-branch --depth]
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js resolve-user-ids <usernames...>

# 评审操作
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-ticket-status <project> <mrIid>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-ticket-issues    <ticketId>              [--page --per-page]
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-mr-ticket-issues <project> <mrIid>      [--page --per-page]
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js create-ticket-issue                        --ticket-id --project-id --body --committer --reviewer [--types --parent-id]
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js resolve-ticket-issue <issueId> <reviewer>
node ~/.claude/skills/qianliu-gitlab/scripts/cli.js get-review-types <projectId>
```

长文本传入（避免 shell 转义问题）：
- `--desc-file <path>` / `--desc-stdin` — MR 描述（支持 markdown 格式）
- `--content-file <path>` / `--content-stdin` — 文件内容

查看完整帮助：`node ~/.claude/skills/qianliu-gitlab/scripts/cli.js help`

## MR 描述模板

创建 MR 时必须使用模板填充描述，禁止自由发挥格式。

1. 根据 MR 标题前缀选择模板：
   - `fix:` → 读取 `assets/mr-template-fix.md`
   - `feat:` → 读取 `assets/mr-template-feat.md`
   - `refactor:` → 读取 `assets/mr-template-refactor.md`
   - 其他前缀 → 暂无模板，自由填写但底部必须有 `@审核人` 行
2. 读取模板文件，将占位符替换为实际内容。模板第一行标题和所有 `<!-- -->` 注释仅供填充指导，填充后必须全部删除，不得出现在最终 MR 描述中
3. 无 TD 单号时删除 BUG ID 整段（含标题）
4. 审核人工号放在描述最底部 `审核人：@工号1 @工号2` 行，绝不在正文中再 @ 这些人
5. 创建 MR 前必须用 AskUserQuestion 询问用户审核人工号，绝不擅自指定或照抄示例中的占位工号。审核人不能包含合入人自己

新增类型模板时在 `assets/` 目录添加 `mr-template-{type}.md`，并在上方路由表中追加。

## MR 创建流程

1. **获取项目路径和合入人** — 项目路径通过 `cli.js resolve-project` 获取（自动从 git remote 解析完整 namespace/project），合入人从 `git config user.name` 提取工号（取数字后缀）
2. **询问审核人** — 用 AskUserQuestion 询问用户审核人工号列表，绝不擅自指定。审核人不能包含合入人自己
3. **查已有 MR** — `list-mrs <project> --source-branch <当前分支> --state opened`，确认是否已有同分支 MR
4. **已有 MR → 更新** — 用 `update-mr` 更新描述（按模板重写，反映全部变更），不创建新 MR
5. **无 MR → 创建** — 按模板填充描述，`create-mr` 创建
6. **询问是否发给 robot-keeper 审核** — 创建 MR 后，用 `AskUserQuestion` 工具询问用户"是否发给 robot-keeper 做构建兼容性 review？"。用户确认后分两种情况执行：

    - **有 team 场景**（当前会话通过 TeamCreate 组建了团队，robot-keeper 是活跃 teammate）：直接用 `SendMessage` 工具发给 robot-keeper，参数 `to: "robot-keeper"`，message 包含 `<project> <mr_iid>`。robot-keeper 审查完成后会自动回写 MR 评论并 SendMessage 通知。
    - **无 team 场景**（孤立的 Claude 会话，无活跃 teammate）：调用 `spawn-custom-agent` skill — `node ~/.claude/skills/spawn-custom-agent/scripts/spawn.js robot-keeper "对 MR <project>!<mr_iid> 做构建兼容性 review，回写 MR 评论并返回审查意见"` 输出 prompt，然后用 `Agent` 工具以 `subagent_type="general-purpose"` 加载该 prompt spawn 子代理。子代理扮演 robot-keeper 完成后回写 MR 评论。

    用户拒绝则跳过此步骤，进入第 7 步。
7. **更新 MR 描述** — 每次推送新提交后，必须 `update-mr` 重写描述以反映全部变更。描述永远是整体重写，不是追加

## Gotchas

- **create-mr 的参数全是位置参数**——source、target、title、assignee 都是位置参数，不能用 `--source-branch`/`--target-branch`/`--title` flag 形式传入。CLI 没有 these flags，用 flag 传会报 "至少需要 5 个位置参数"
- **assignee 必须传用户名，不能传数字 ID**——CLI 传入的数字会被当字符串，API 层的 number 类型判断无效，导致数字被当用户名去 resolveUserIds 查找，必然失败。正确：`username`，错误：`339`
- **resolve-user-ids 返回的是 GitLab 数字 ID**——这个 ID 用于 API 的 assignee_ids/reviewer_ids 字段，但不能直接当 CLI 的 assignee 参数。CLI 的 assignee 必须是用户名
- **不存在 list-projects 命令**——cli.js 没有 list-projects action。项目路径必须通过 `resolve-project` 获取，不能手动解析或猜测
- 路径格式的 project_id 含 `/` 时会自动 URL 编码，无需手动处理
- **创建 MR** 需要 Token 具有 `api` 权限；只查询则 `read_api` 即可
- **compareBranches** 的方向：`from` 为目标分支（基准），`to` 为源分支（新提交）；若方向反了会返回空结果
- **评审系统的 project_id** 与 GitLab project_id 不同。评审接口的 `project_id` 需要通过 `getReviewTypes` 获取或查看已知值
- **拉代码** 依赖本机已安装 `git` 命令，Token 通过 `oauth2:TOKEN@` 方式注入 URL 实现免密克隆；错误信息中 Token 会自动脱敏
- 不同平台的项目路径（namespace/project）相互独立，同名项目在不同实例下是不同的仓库
- **合入人（assignee）只能一个人**，代码已兼容新旧版 GitLab，但非项目成员无法被设为 assignee（API 不报错但不生效）
- **审核人通过描述 `审核人：@工号` 行指定**，不是通过 reviewer_ids API。create-mr/update-mr 会自动提取该行中的审核人，与 reviewers 参数合并去重，自动排除合入人自己（自己不能审核自己）
- **MR 描述必须走模板**——根据标题前缀选模板文件填充，绝不自由组织段落。自由发挥导致格式不统一、必填字段遗漏
- **审核人只出现在 `审核人：` 行**——绝不在正文中再 @ 审核人工号。创建 MR 前必须用 AskUserQuestion 询问用户审核人工号，绝不擅自指定或照抄示例中的占位工号。审核人不能包含合入人自己
- **长文本绝不用命令行直接传**——shell 转义必崩。MR 描述用 `--desc-file`/`--desc-stdin`，文件内容用 `--content-file`/`--content-stdin`
- **绝不用 `node -e` 调用 gitlab_api.js**——它是纯模块，没有 CLI 入口。所有 Bash 调用必须走 `cli.js`
- **MR 描述必须用 markdown 格式**——GitLab 原生渲染 markdown，用 `--desc-file` 传入 `.md` 文件
- **项目路径和 assignee 必须动态获取**——项目路径通过 `resolve-project` 获取（自动解析完整 namespace/project，避免手动解析漏掉 namespace 组件），assignee 从 `git config user.name` 提取工号（取数字后缀）。绝不硬编码或照抄示例中的占位值
- **closed 状态的 MR** 部分更新操作受限（如 assignee 可能设不上），需先 reopen
- **accept-mr 是高危操作，合入后不可撤销**——调用前必须满足三个条件：①用户显式要求合入（非 Agent 自行决定）②`merge_status` 为 `can_be_merged` ③向用户二次确认（必须先展示完整改动内容和概要，让用户看到具体改了什么，再由用户明确同意后方可调用）。不满足任一条件绝不调用
- **flag 拼写错误会被 CLI 拦截**——`--description-file` 这种错误拼写会直接报错"action X 不支持 flag: Y，可用 flags: Z"，而不是静默发空请求让 GitLab 返回 400 "至少一个参数必须提供"。CLI 对每个 action 有 allowedFlags 白名单，未知 flag 在 main() 校验阶段就被拦截。可用 flags 见 `node cli.js help` 或 `cli.js update-mr --help`
- **update-mr 无更新字段会报错**——调用 `update-mr` 必须至少带一个更新字段（`--assignee`/`--reviewers`/`--title`/`--desc-file`/`--desc-stdin`/`--labels`/`--state-event`），否则 CLI 直接报错列出可用 flags，不发出空 API 请求

## 参考

- `references/mr-operations.md` — MR 查询/创建/合入 API 示例（JS API + CLI）
- `references/mr-review.md` — 评审问题查询/创建/解决 API 示例（JS API + CLI）
- `references/branches-commits.md` — 分支/提交操作 API 示例（JS API + CLI）
- `references/files-projects.md` — 文件操作/项目信息/克隆 API 示例（JS API + CLI）
- `references/setup.md` — Token 配置方法（路径、格式、获取步骤）
- `assets/mr-template-fix.md` — bugfix MR 描述模板
- `assets/mr-template-feat.md` — 新功能 MR 描述模板
- `assets/mr-template-refactor.md` — 重构 MR 描述模板
- `scripts/gitlab_api.js` — API 模块源码（纯模块，不要 CLI 调用）
- `scripts/cli.js` — 统一 CLI 入口（所有 Bash 调用都走这个）
