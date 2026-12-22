# 2026-12-22 11:30 流水线运行总览数据为 0、测试套展开格式与详情弹窗尺寸优化

## 时间
2026-12-22 11:30

## 范围（文件）
- `Service/dfx_platform/pipeline_product_scope.js`
- `Service/dfx_platform/pipeline_config.js`
- `tests/pipeline-env-pipelines.node.cjs`（新增）
- `tests/e2e/pipeline-workspace.spec.js`
- `frontend/src/modules/pipeline/PipelineManagement.vue`
- `frontend/src/modules/pipeline/PipelineManagement.test.ts`
- `frontend/src/modules/pipeline/PipelineSuiteList.vue`
- `frontend/src/modules/pipeline/PipelineSuiteList.test.ts`
- `Web_UI/app.html`、`Web_UI/console-assets/console.js`、`console.css`、`Web_UI/console-assets.manifest.json`
- `docs/api/pipeline-config.md`
- `changelog/2026-12-22_113000_pipeline-overview-and-detail-modal.md`

## 备份路径
- 远端：`/root/backups/pipeline-overview-modal-20261222_114500/`（含 MANIFEST.sha256）
- 本地构建产物备份：`D:\core3\_ops-refactor\_work\backup-console-assets-20261222_112326`

## 生产变更
无（仅测试环境 `/root/workspace/ops-platform-v2`）。

## 改动
1. 运行总览全 0：`env_version` 带别名前缀（如 `acg_stability_10.103.243.100`）时，`pipeline_product_scope.js` 新增 `stripEnvAlias`，`ownsEnvironments` 与 `pipeline_config.js` 环境流水线聚合按末尾 IP 关联环境；新增回归测试 `tests/pipeline-env-pipelines.node.cjs`。
2. 测试套展开信息分组展示：`PipelineSuiteList.vue` 展开区按「基本信息 / 仓库与分支 / 其它」分组，字段标签+值网格排版，长文本整行换行；`:deep` 样式作用于 NDataTable 展开行。
3. 详情弹窗不再全屏：`PipelineManagement.vue` 详情 NModal 由旧全屏改用卡片弹窗 `width: 920px; max-width: calc(100vw - 48px)`，内容区 `max-height: 60vh` 内部滚动。
4. 单测/e2e 同步更新，接口文档补充 env_version 别名匹配说明。

## 验证命令与结果
- 本地：`node --test tests/pipeline-env-pipelines.node.cjs tests/pipeline-product.node.cjs` 通过
- 本地：`npx vitest run src/modules/pipeline` 通过；`PipelineManagement.test.ts` 13、`PipelineSuiteList.test.ts` 28 通过；`npx vue-tsc --noEmit` 无输出
- 本地 e2e：`npx playwright test tests/e2e/pipeline-workspace.spec.js` 2 passed；截图 `_work/pipeline-workspace/{expand,detail}-{light,dark}.png` 人工核对通过
- 远端（测试环境 10.84.48.204:/root/workspace/ops-platform-v2，备份 `/root/backups/pipeline-overview-modal-20261222_114500/`，md5 全部一致）：`node --check` 通过；`node --test tests/pipeline-env-pipelines.node.cjs tests/pipeline-product.node.cjs` 5 pass；`npx vue-tsc --noEmit` 通过；`npx vitest run src/modules/pipeline` 21 files / 420 tests 全过；`npm run test:ui-kit` 通过（扫描 6 个文件无违规）；`test:versions`/`test:assets` 通过；`bash scripts/check_webui_anchors.sh` 全部通过；`bash docs/api/check_apis.sh` 完成；重启 `ops-platform-v2-test.service` active；`http://127.0.0.1:18091/app.html` 200，引用 `base-path.js?v=a60e31d94b`、`console.css?v=a9290cde6d`、`console.js?v=a41cb88bf3`。注：`tests/e2e/smart-table-test-suite.spec.js` 本地运行 9 passed / 多例失败（旧 SmartTable 断言，既有失败，与本次无关）；本地无 Chromium 远端未跑 e2e。
- 提交：`feat(pipeline): 修复运行总览数据为 0 并优化测试套展开格式与详情弹窗`

## 回滚步骤
用备份目录内文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径，执行 `systemctl restart ops-platform-v2-test.service` 并确认 `/test/app.html` 引用旧产物版本。
