# 2026-11-26 14:26 补齐生产漂移（skill_debug / workspace_agent_api）

## 背景

批次 2 回流 `workspace_agent_api.js` 时，用的是本地 11-25 的生产快照。
复核发现生产在 **11-26 14:15 又推进了 4 个提交**（HEAD 由 `96a0bf16` → `eef0bea0`），
其中 2 个真实提交正好落在本轮回流过的文件上：

| 提交 | 内容 |
| --- | --- |
| `3e88b84c` | fix: 调试模式检查分支/拉取插件时用 hub 的真实仓库地址 |
| `8625d46f` | fix: 调试分支探测的 hubProvider 用当前登录人 |

后果：测试侧已装的 `workspace_agent_api.js` 落后 10 行，`skill_debug.js` 落后 33 行
（385 → 418 行）。若不补，调试面板查插件仓库地址仍走技能约定、且 hubProvider 用的是空用户。

## 改动

| 文件 | 变化 | 来源 |
| --- | --- | --- |
| `Service/dfx_platform/workspace_agent_api.js` | 1388 → 1392 行；`resolveDebugContext` 返回的 ctx 增加 `actor`，`listBranchSkills` / `installDebug` 传 `hubProvider: () => wa.hubContext(a.id)` | 生产 HEAD `c9268fa1` |
| `Service/dfx_platform/skill_debug.js` | 385 → 418 行；新增 `resolveRepoUrl()`（插件按 hub 条目 `sourceRepoUrl` 取仓库地址，技能仍用 `GIT_BASE/<slug>.git`），仓库地址缓存 10 分钟 | 生产 HEAD `db9e2f0a` |

依赖核实（补齐前）：
- `skillhub_client.js` 两棵树字节一致（`3ab60c8a`），新代码 `require('./skillhub_client')` 可解析；
- `workspace_agent.js` 两棵树已一致（`33be569b`，批次 2 装的），且已导出 `hubContext`（`workspace_agent.js:1525`）；
- `skill_sync.js`（同一时刻被另一路改造过，`9792f6cf`）仍导出 `runRemote`、`q`（`skill_sync.js:1256`），`skill_debug` 的依赖未断。

## 验证

- 两文件 `sha256` 与生产 HEAD 完全一致：
  `workspace_agent_api.js c9268fa18f524615`、`skill_debug.js db9e2f0aa702aa07`；
- `node --check` 通过；
- 重启后模块加载错误（Cannot find / SyntaxError / ReferenceError / TypeError）**0 条**；
- 两个定时器仍按 yaml 关闭：`[SESSION-CLEANUP] 过期清理已关闭`、`[WORKSPACE-AUTO] 自动更新已关闭`；
- 健康检查：`/`、`/api/envs`、`/api/environments`、`/api/workspace-agents`、公网 `/test/` 均 200；
- `/api/workspace-agents/1/skills/debug` 返回 401（需会话，属预期，非 500）；
- 非 401 的 ERROR：**0 行**。

## 教训（已写入 `_ops-refactor/生产回流清单.md`）

1. 不要用本地快照判断"生产当前是什么"——回流前必须从服务器实时取目标文件并比对 sha256。
2. 回流的批次收尾时，应重新跑一次 `git log <基线>..HEAD --name-only`，确认没有新提交落在已回流文件上。

## 影响面

仅测试服两个后端文件；未动前端、未重建 `console-assets`；生产树未被修改（生产本次变动来自它自己的发布流程）。

## 回滚

```bash
BK=/root/backups/p0fix-20261126_124427
cp -a $BK/src.tgz /tmp/rb.tgz && tar xzf /tmp/rb.tgz -C /root/workspace/ops-platform-v2
systemctl restart ops-platform-v2-test
```
