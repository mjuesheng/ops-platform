# 开发规范：按改动规模分层验收与流程提效（2026-12-17 20:35）

- 时间：2026-12-17 20:30–20:40
- 范围：`docs/standards/开发规范.md`（总则 7、8.3、8.4、9.1/9.2/9.3/9.7、11.4、新增第十二章）、`CLAUDE.md`（强制测试与验收规范第 2 条、提交前检查流程、第十章开发规范补充）
- 生产：未改动（`/root/workspace/ops-platform` 只读）
- 备份：`/root/backups/standards-workflow-20261217_2035/`（`docs/standards/开发规范.md`、`docs/standards/注意列表.md`、`CLAUDE.md` 与 `MANIFEST.sha256`）

## 背景

主会话此前无论改动大小都走完整交付流水线（全量单测/jest、全量 e2e、独立子 agent 验收、整轮远端同步），小改动耗时与大改动相当；用户确认按改动规模分层验收以提速（见 `_ops-refactor/_work/workflow-optimization.md`）。

## 改动

1. `docs/standards/开发规范.md`
   - 总则第 7 条改为按第八章补测试、按第十二章分层验证；UI 改动仍须本地真实浏览器验证；独立验收/全量回归/破坏性验证仅用于 L2 或用户明确要求。
   - 8.3 由「一律独立子 agent 全量验收」改为分层：L0 对应单测 + 1 条针对性 e2e + 浅/暗各 1 张截图；L1 该模块测试 + 受影响 e2e + `test:ui-kit`；L2 全量回归 + 独立子 agent 验收（含破坏性验证与恢复后 sha 核对）。
   - 8.4 明确 L0/L1/L2 的 UI 验证证据要求。
   - 9.1/9.2 增加「同一轮多个小改动先攒齐，统一构建/盖章」；9.3 分层：提交前仍执行 `test:versions`/`test:assets`（秒级）与 `check_webui_anchors.sh`（改 `app.html` 时），L0/L1 执行 `test:ui-kit`，L2 或批次收尾执行 `check:stage0`。
   - 9.7 标注 L0/L1 单独执行 `npm run test:ui-kit`。
   - 11.4 明确任务内已授权的同类公共资产操作可沿用，仍需每次备份。
   - 新增「十二、验证分级与流程提效」12.1–12.11：L0/L1/L2 判定与必做项、用户范围优先、探针固化为正式 spec、批量构建/同步、进度文档、grep 定位读文件、任务内授权沿用、交付报告简短。
2. `CLAUDE.md`
   - 强制测试与验收规范第 2 条改为分层验证说明（L0/L1/L2，L2 才走全量回归 + 独立子 agent 验收）。
   - 提交前检查流程改为按层级验证；`check_apis.sh` 标注为「改了后端/接口时必跑」；`npm test` 标注 L0/L1 可只跑该模块测试。
   - 第十章开发规范补充分层验证要点。
3. 测试、接口、代码均未改动；本次仅规范文档更新，无需构建产物或重启服务。

## 验证

- `git diff --stat` 仅包含 `docs/standards/开发规范.md`、`CLAUDE.md` 与本次 changelog；文件 sha256 与本地镜像一致。
- 规则内部一致性核对：总则 7 / 8.3 / 8.4 / 9.x / 11.4 / 第十二章与 `CLAUDE.md` 相关条目无口径冲突；`注意列表.md` 未改（sha 与远端一致）。
- 提交后 `git status --short` 干净，已 push 到 origin/master。

## 回滚

从 `/root/backups/standards-workflow-20261217_2035/` 按 `MANIFEST.sha256` 核对后还原 `docs/standards/开发规范.md`、`CLAUDE.md`（`注意列表.md` 本次未改）。
