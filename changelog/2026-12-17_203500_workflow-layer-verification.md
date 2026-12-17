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

## 补充：开发规范过期与冗余清理（2026-12-17 20:45）

- 范围：`docs/standards/开发规范.md`（编号重排第一章 1.1–1.10、第五章 5.1–5.6、第六章 6.1–6.7、第十二章 12.1–12.9；总则第 8 条改写）
- 备份：`/root/backups/standards-cleanup-20261217_2041/`（`docs/standards/开发规范.md`、本 changelog 与 `MANIFEST.sha256`）

### 删除的重复条目

- 旧 1.1「Vue 3 `<script setup>` + Composition API」→ 与 4.1 重复，保留 4.1。
- 旧 1.11「提交信息 `type(scope): 中文描述`」→ 与 10.4 重复，保留 10.4。
- 旧 6.7「异步防竞态」→ 与 4.12 重复，删除。
- 旧 12.10「任务内授权沿用」→ 并入 11.4。
- 旧 12.8 + 12.9 进度文档/读文件合并为 12.8。

### 按代码事实更正的过期条目

- 1.6 后端文件名由「snake_case 强制」改为「以 snake_case 为主（历史 kebab 文件不改名）」；1.7 legacy 入口由 `sc*/pl*/ml*/el*` 前缀改为「沿用 `initXxx`/`destroyXxx`，旧前缀不再新增」；1.8 缩进按实际文件（前端 2 空格，后端沿用文件既有缩进，无 `.editorconfig`）。
- 3.2 去掉「产品知识库暂保持 `plBuildCardsQuery`，后续切换」这一过时预判，改为一般性说明：新代码统一走 `api/<domain>.ts` 与 `useServerPage`，既有页面保持各自分页契约、后续迁移再切换（事实：`useServerPage` 目前仅被测试与 `api/pagination.ts` 注释引用，尚无页面接入）。
- 4.14 `window` 全局声明集中 `legacy.d.ts` 由强制改建议（现有代码有 19 处 `window as unknown as` 存量）。
- 5.2 合并旧 5.3 的接口文档同步要求；6.1 增加 `{ code, msg, data }` 与旧 `{ error }` 兼容说明；6.6 增加 `window.showToast` 与 naive-ui `useMessage` 两种反馈方式。
- 5.6 明确 Grafana `config/monitor.json` 仅存在于生产仓库 `/root/workspace/ops-platform`，测试环境无此文件，属生产变更。
- 7.1 范围限定为「新增/重构的 `*Model.ts`、API 层、脚本与后端模块」强制文件头注释，页面/组件用注释说明复杂逻辑（现有 `EnvironmentsPage.vue` 等并无文件头）。
- 8.8 改为「后端/接口改动提交前执行 `check_apis.sh`」；8.9 describe 实际写法为 `describe('组件 场景')` 中文描述（非 `·` 分隔）。
- 8.3/8.4 精简为指向第十二章；9.7 去掉执行频次重复；12.2/12.3 去重；12.7 改为引用 9.1–9.3。
- 11.4 吸收任务内已授权同类操作沿用规则（不逐轮重复请示）。
- 总则第 8 条「代码整洁」合并原分散项（未用代码、`console.log`、空 `catch`、硬编码凭据）。

### 事实核查依据

- `package.json` scripts（`check:stage0`、`test:ratchet`、`test:versions`、`test:assets`、`test:node`、`test:coverage`）、`jest.config.js` 覆盖率门槛（语句 34 / 分支 31 / 函数 36 / 行 35）、`frontend/tsconfig.json`（`strict`、`noUnusedLocals`、`noUnusedParameters`）、`frontend/src` 目录结构、`Web_UI/app.html` 自定义元素挂载、`scripts/check_ui_kit.js` 规则、`docs/api/MANIFEST.md` 生成方式、远端 `git status` 与文件 sha256。

## 回滚

从 `/root/backups/standards-workflow-20261217_2035/` 按 `MANIFEST.sha256` 核对后还原 `docs/standards/开发规范.md`、`CLAUDE.md`（`注意列表.md` 本次未改）。开发规范清理改动按 `/root/backups/standards-cleanup-20261217_2041/MANIFEST.sha256` 还原。
