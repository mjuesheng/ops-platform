# 人员管理表格布局优化（2026-12-17 21:25）

- **范围（文件）**：`frontend/src/modules/personnel/ownerStats.ts`、`frontend/src/modules/personnel/PersonnelPage.vue`、`frontend/src/modules/personnel/ownerStats.test.ts`、`tests/e2e/personnel-table-layout.spec.js`（新增）
- **备份路径（远端）**：`/root/backups/personnel-table-20261217_2135/`（MANIFEST.sha256 记录修改前文件与构建产物）
- **生产变更**：无（仅测试环境 `/root/workspace/ops-platform-v2`；生产只读）
- **层级**：L0 样式微调（不改接口、数据逻辑与页面结构）

## 改动

1. `ownerStats.ts`：`OWNER_COLUMNS` 列宽由像素（100/80/100/80/100/100/120）改为百分比并按内容分配：人员 18%、维护环境 12%、负责测试套 14%、执行中 12%、待处理问题 15%、已完成轮次 14%、操作 15%（合计 100%）；列顺序、key、标签、排序与筛选属性不变。
2. `PersonnelPage.vue`（scoped 样式，仅作用于 `#detail-owner-table-container`）：
   - `.smart-table-scroll table` 设 `table-layout: fixed; width: 100%; min-width: 900px`，列宽按列定义百分比稳定分布；
   - 表头、单元格统一 `text-align: center`，左右内边距 8px；
   - 表头 `.st-column-label`、`.st-sort` 居中（排序箭头与文字成组居中）；
   - 操作列按钮取消右侧外边距，改为相邻按钮 8px 间距，按钮组整体居中。
3. `ownerStats.test.ts`：新增用例校验各列宽度为百分比、合计 100%、宽列（人员/操作/负责测试套）大于窄列。
4. 新增 `tests/e2e/personnel-table-layout.spec.js`：用 express fixture 渲染人员页，断言 `table-layout: fixed`、列顺序与各列宽度占比（±1px）、表头/单元格文字居中、表头标签与操作按钮组中心偏移 ≤1px，并输出暗色/浅色截图 `_work/personnel-table/{dark,light}.png`。

未改动公共资产（`Web_UI/common/*`、`Web_UI/css/*`、`console-assets` 仅按 §8.1 重建产物并盖章，影响面为全部控制台页面的产物版本号更新，无样式/逻辑变化）。

## 验证

本地（`D:\core3\_ops-refactor\_work\ops-platform-v2-local`）：

- `npx vitest run src/modules/personnel` → 4 文件 56 通过
- `cd frontend && npx vue-tsc --noEmit` → exit 0
- 构建：`cd frontend && npm run build` → console.css 92.08 kB / console.js 1,830.28 kB；`node scripts/check_console_assets.js --write`（源码树 84 文件 `tree_sha256=e0a1dd360075bf9e…`）；`node scripts/stamp_asset_versions.js --write` → `console.js?v=ceb5703b8b`、`console.css?v=2576d25625`
- `npx playwright test tests/e2e/personnel-table-layout.spec.js --reporter=line` → 1 passed；截图复核 `_work/personnel-table/dark.png` 与 `light.png`：列宽稳定、全部列居中
- 本地副本无 `.git`，`npm run test:ui-kit` 无法执行（依赖 git diff），由远端扫描覆盖

远端（`/root/workspace/ops-platform-v2`）：

- 备份与上传：见下文「远端记录」
- 远端门禁：见下文「远端记录」

## 远端记录

- 修改前核对：远端 `HEAD=5149afd`，`git status --porcelain` 干净；相关文件 sha 与本地改动前一致（`ownerStats.ts` 8ae2e660…、`PersonnelPage.vue` 0998307d…、`ownerStats.test.ts` a8017e4b…、`console.js` 92f5fe69…、`console.css` 3418e972…、`manifest` b928f62e…）。
- 备份：`/root/backups/personnel-table-20261217_2135/`（7 个修改前文件 + `MANIFEST.sha256`）。
- 上传：`ownerStats.ts`、`PersonnelPage.vue`、`ownerStats.test.ts`、`tests/e2e/personnel-table-layout.spec.js`（新增）、`Web_UI/console-assets/console.js`、`Web_UI/console-assets/console.css`、`Web_UI/console-assets.manifest.json`、本 changelog；`node scripts/stamp_asset_versions.js --write` 更新 `Web_UI/app.html` 2 处（`console.js?v=ceb5703b8b`、`console.css?v=2576d25625`；`base-path.js?v=a60e31d94b` 保持不变）。上传后 sha256 本地与远端一致（`e583e3a9…`、`ee72bc02…`、`eb330f05…`、`4e1622c9…`、`ceb5703b8b…`、`2576d25625…`、`9c86d9ad…`、`c4d2013f…`）。
- 远端门禁：`npm run test:versions` 版本号全部一致（0 需更新）；`npm run test:assets` 产物与源码树一致；`npm run test:ui-kit` 扫描 5 个新增/改动文件 0 违规；`bash scripts/check_webui_anchors.sh --quiet` exit 0；`cd frontend && npx vue-tsc --noEmit` exit 0；`cd frontend && npx vitest run src/modules/personnel` 4 文件 56 通过。
- 提交与推送：随本文件同批提交（`fix(personnel): 优化人员管理表格列宽与居中`），并推送至 origin/master；重启 `ops-platform-v2-test.service` 后核对 `/test/` 页面引用新产物版本。

## 回滚

- 恢复备份目录 `/root/backups/personnel-table-20261217_2135/` 中修改前存在的 7 个文件（`ownerStats.ts`、`PersonnelPage.vue`、`ownerStats.test.ts`、`app.html`、`console-assets/console.js`、`console-assets/console.css`、`console-assets.manifest.json`）到原位置，删除新增的 `tests/e2e/personnel-table-layout.spec.js`，执行 `systemctl restart ops-platform-v2-test.service`，访问 `/test/` 核对 `app.html` 产物版本回退到 `console.js?v=92f5fe693f` / `console.css?v=3418e9722e`。
