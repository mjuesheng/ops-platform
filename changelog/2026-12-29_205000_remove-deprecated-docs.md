# 2026-12-29 删除已废弃的规范与通用说明指针文档

## 时间

2026-12-29 20:45 – 20:50（Asia/Shanghai）

## 范围（文件）

| 文件 | 改动 |
|---|---|
| `docs/standards/开发规范.md` | 删除（旧规范迁移到 AGENTS.md 后仅剩指向与章节映射表） |
| `docs/standards/注意列表.md` | 删除（旧 UI 监视清单已迁入 AGENTS.md §11.2，仅剩指向） |
| `docs/standards/` | 目录清空后删除 |
| `docs/api/common.md` | 删除（通用说明已迁入 AGENTS.md，仅剩指向） |
| `AGENTS.md` | §1 文档定位表移除已删除的三个指针文档行 |
| `docs/api/README.md` | 目录索引移除 `common.md` 行 |
| `docs/api/check_apis.sh` | 文档统计排除列表移除 `common.md` |
| `scripts/check_ui_kit.js` | 注释里的白名单评审路径由 `docs/standards/开发规范.md` 改为 `AGENTS.md §8.6` |
| `tests/check_ui_kit.test.cjs` | `isScannedPath` 用例中的文档路径改为现存 `docs/api/README.md` |
| `changelog/2026-12-29_205000_remove-deprecated-docs.md` | 本 changelog |

## 备份

本地 `D:\core3\_ops-refactor\_work\backups\remove-legacy-docs-20261229_2050\`（8 个文件 + `MANIFEST.sha256`）。

## 生产变更

无。仅本地仓库与测试环境无关。

## 改动

- 删除 3 个已废弃的旧规范/通用说明指针文档及空目录 `docs/standards/`。
- 清理仓库内指向这些文档的引用（`AGENTS.md`、`docs/api/README.md`、`docs/api/check_apis.sh`、`scripts/check_ui_kit.js` 注释、`tests/check_ui_kit.test.cjs`）。
- 保留：`README.md`、`DEPLOY.md`、`docs/platform-integration.md`、`docs/api/*.md`（有效参考）、`docs/design|specs|plans|superpowers/`（AGENTS.md §1 仍列为设计与历史方案归档）。

## 验证

| 命令 | 结果 |
|---|---|
| `node --check scripts/check_ui_kit.js` | 通过（exit 0） |
| `node --test tests/check_ui_kit.test.cjs` | 12 tests pass / 0 fail（exit 0） |
| 定向引用搜索（排除 changelog 历史记录与 .understand-anything 生成索引） | `docs/standards`、`开发规范.md`、`注意列表`、`docs/api/common.md` 无残留引用 |

## 回滚步骤

1. 从备份目录恢复 3 个被删文件与修改过的文件（按 `MANIFEST.sha256` 校验）。
2. 或对本次提交执行 `git revert <本次提交>`，并恢复 `docs/standards/` 目录内文件。
