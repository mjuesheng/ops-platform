# AI 巡检因「知识库 token 认证失败」直接终止 —— 根因与修复

- 时间：2026-11-26 17:45
- 范围：仅测试环境 `10.84.48.204:/root/workspace/ops-platform-v2`（服务 `ops-platform-v2-test`）
- 未触碰：生产 `ops-platform-old-18080`、`Web_UI/**`（本次改动全在 Service 与 config）
- 备份：`/root/backups/knowledge-token-20261126_1740/files.tar.gz` + `md5-before.txt`

## 现象

AI 巡检在步骤 0 直接终止，未做任何集群检查：

```
知识库 token 文件存在：/config/.ops-experience/token，但同步 wiki-ops-experience/78sgyy 时认证失败：
remote: Failed to authenticate user
fatal: Authentication failed
```

`[[OPS_PROGRESS]] stage=failed done=0 total=5`，task_id `task_20261126165721_00cd3ef3`。

## 排查过程

| 检查 | 结果 |
| --- | --- |
| 平台凭据 `ops_credential#51`（owner 79816，`git-common-shenma`，40 位） | **有效**：对 `wiki-ops-experience.git` 执行 `git ls-remote` 返回 HEAD |
| 执行机 `10.103.93.186` 上 `/config/.ops-experience/token` | 26 位 `glpat-…`，对该仓库 **认证失败**（即报错里那个文件） |
| 执行机 SSH 会话 HOME | `/root`（`/root/.codex`、`/root/.ops-experience`） |
| 执行机 codex daemon 进程 HOME（`/proc/<pid>/environ`） | **`/config`**（config 在 `/config/.codex/config.toml`） |
| 平台注入落点 | `/root/.codex/config.toml`（daemon 不读） |
| `/config/.codex/config.toml` | 没有 `shell_environment_policy` 段 → 技能环境里没有 `OPS_WIKI_TOKEN` |
| 其余 6 台执行机 daemon HOME | 都是 `/root`，与配置一致，所以只有这台暴露 |

两条根因：

1. **注入家目录硬编码**：`config/knowledge_inject.yaml` 的 `codex_home: '/root/.codex'`。
   机器上 SSH 与 daemon 的 HOME 不同时，注入"成功"但落到没人读的文件里 ——
   所以页面上点「重新注入」永远不生效。
2. **技能以文件优先**：`ops-experience-match` / `ops-special-check-manage` 取 token 顺序是
   「`--token` → `~/.ops-experience/token` → 环境变量」。平台只写环境变量，文件留着旧 token，
   文件优先 → 环境变量再新也没用。技能文档本身也写着"平台把 token 写到配置文件里"。

## 改动

| 文件 | 改动 |
| --- | --- |
| `Service/dfx_platform/knowledge_inject.js` | 新增 `resolveRuntimeHome()`：注入前探执行机上 codex 的 HOME（读 `codex app-server` 的 `/proc/<pid>/environ`，再确认 `<HOME>/.codex` 存在），失败回落配置值；`codexConfigPath(c, home)` 与 `expandHome()` 都用它；`inject()/status()/revoke()` 三处统一。新增 `token_files` 镜像：注入成功后把同一个值再写成文件（复用 `file` 处理器，`force` 覆盖）。 |
| `Service/dfx_platform/inject/file.js` | 支持 `force`：归属由平台配置声明（`token_files`）时允许覆盖已有文件；模板声明的任意路径仍保留 `FOREIGN_FILE` 保护。 |
| `config/knowledge_inject.yaml` | 新增 `token_files: { OPS_WIKI_TOKEN: '~/.ops-experience/token' }`，含注释说明为什么文件优先、`~` 按探测到的 HOME 展开。 |

不改的前端/模板：`token_files` 是部署级配置，模板 `required_env_vars` 不动，页面无需改；
这样也不会被「设置 → 工作区 Agent」的模板保存覆盖掉。

## 修好的现场（执行机 10.103.93.186）

- `/config/.ops-experience/token` 现在由平台写入：41 字节（40 位 token + 换行）、`600`、
  sha256 与凭据 51 完全一致。原文件已备份为 `token.bak-*`。
- `/config/.codex/config.toml` 出现且只有一段托管块，TOML 解析通过（6 个变量：
  `GITLAB_TOKEN_GIT_SANGFOR_COM` / `OPS_WIKI_TOKEN` / `OPS_CHECK_GIT_TOKEN` /
  `OPS_USER_NAME` / `OPS_USER_EMAIL` / `OPS_USER_ID`）。

## 验证

| 检查 | 结果 |
| --- | --- |
| `node --check` 三个文件 | 通过 |
| `loadKnowledgeInjectConfig()` | `token_files = {"OPS_WIKI_TOKEN":"~/.ops-experience/token"}` |
| 直接调 `knowledgeInject.inject`（`restart=false`，不打断会话） | `codex_config=/config/.codex/config.toml`，`paths=[config, /config/.ops-experience/token]`，`OPS_WIKI_TOKEN ok=true` |
| 写入后 TOML 合法性（`tomli`） | `TOML OK；变量数 = 6`，无重复表 |
| 在 `HOME=/config` 下重跑出问题的脚本 | `sync_knowledge: 已拉取，版本 8633a1fcc59a`（修复前同一条命令认证失败） |
| 服务重启后 | `active`，`/test/` 200、`/api/envs` 200、`/api/workspace-agents` 200，无新增 ERROR |

未重启 codex（`restart=false`）：会话没被打断。文件路径已即时生效，环境变量下次注入/重启时生效。

## 回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/knowledge-token-20261126_1740/files.tar.gz
systemctl restart ops-platform-v2-test
```
执行机侧如需还原 token 文件：`mv /config/.ops-experience/token.bak-<时间> /config/.ops-experience/token`。

## 仍需人处理 / 未做

1. 该执行机 `COLLECT_TOKEN`、`GITLAB_TOKEN_MQ_CODE_SANGFOR_COM` 仍是 `NO_BINDING`（用户没选凭据），
   `dfx-collect-log` 与 mq GitLab 相关技能会拿不到 token。要在「设置 → 工作区 Agent」里补齐。
2. 已在 `config/index.js` 里没有改 —— `token_files` 只加在 `knowledge_inject.yaml`。
   若把这份 yaml 拷到生产，生产也会按新逻辑注入；`codex_home` 仍是 `/root/.codex`（探测失败时兜底）。
3. `/root/.codex/config.toml` 里 16:58 写入的旧托管块保留未动（daemon 不读，无害）。
4. `status()` 只检查主落点（codex 配置），没有把镜像文件纳入"已注入"判定；
   行为是"宁可少报"，不会造成误判为已注入。
