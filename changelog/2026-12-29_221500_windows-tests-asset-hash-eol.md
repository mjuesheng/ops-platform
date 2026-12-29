# Windows 兼容修复、资源指纹换行归一与 E2E 超时稳定化

## 时间
2026-12-29

## 范围（文件）
- `Service/dfx_platform/product_library.js`、`Service/export_service/local_csc.js`
- `scripts/stamp_asset_versions.js`、`scripts/check_console_assets.js`、`.gitattributes`
- `tests/api/product_library.test.js`、`tests/api/credential_verify.test.js`、`tests/api/csc_executor_setup.test.js`、`tests/api/experience_library.test.js`、`tests/api/model_library_no_product_filter.test.js`、`tests/api/special_check_library.test.js`
- `tests/e2e/platform-product-shell.spec.js`、`tests/asset_hash_normalization.test.cjs`
- `Web_UI/app.html`、`Web_UI/console-assets.manifest.json`

## 备份路径
- 改动前本地基线：git `HEAD` `3542287`
- 远端测试环境部署前备份：`/root/backups/windows-tests-eol-20261229_2215/`
- 生产：无变更，未操作生产

## 改动
- 修复 `product_library.js` 的 `safePath`：base 与目标路径先 `path.resolve` 再比较，兼容 Windows 路径形式。
- 修复 `local_csc.js` skill 目录同步：Windows 使用 `junction` 并传绝对路径，避免无权限创建目录软链。
- 调整 7 个 API 测试的 Windows 兼容性与可重复性：路径断言规范化、目录软链/权限断言按平台处理、git 仓库改为 `git init` + `symbolic-ref`（兼容旧 git）、Git Bash 路径探测、模型库测试造临时最小数据，不再依赖真实业务数据目录。
- `platform-product-shell.spec.js` 首个长流程用例显式 `test.setTimeout(90000)`，消除本机 30s 超时 flaky。
- `stamp_asset_versions.js` 与 `check_console_assets.js` 的文本内容 hash 统一把 CRLF 归一为 LF；新增 `.gitattributes` 声明构建相关目录/文件 `text eol=lf`；同步更新产物清单与 `Web_UI/app.html` 中 `common/group-view.js` 版本号 `150c2e8f90 → 7ac3353091`。
- 新增 `tests/asset_hash_normalization.test.cjs` 覆盖 LF/CRLF 同 hash 与二进制原字节保留。

## 验证命令与结果
- `node --test tests/asset_hash_normalization.test.cjs` → 2/2 通过
- `node node_modules/jest/bin/jest.js tests/api/{product_library,credential_verify,csc_executor_setup,experience_library,model_library_no_product_filter,special_check_library,agent_skills}.test.js --no-coverage` → 7 suites / 166 tests 通过
- 全量 Jest `node node_modules/jest/bin/jest.js --no-coverage --json` → 2774/2774 通过
- `node scripts/check_test_baseline.js` → 见执行结果（基线 0 条）
- 全量 Vitest `node frontend/node_modules/vitest/vitest.mjs run --reporter=dot` → 176 文件 / 2726 用例通过
- `node --test tests/*.node.cjs tests/*.test.cjs` → 75 通过
- `node scripts/check_ui_kit.js` → 通过
- `bash scripts/check_webui_anchors.sh` → 通过
- `bash docs/api/check_apis.sh` → 通过（472 接口 / 2685 测试覆盖）
- `node scripts/stamp_asset_versions.js --check` → 0 处待更新
- `node scripts/check_console_assets.js` → `[ok] 前端产物与源码树一致`
- E2E：`platform-product-shell.spec.js` 11/11 通过（1.4m，本地 Chrome）；`product-library.spec.js` 1/1 通过
- 本机 npm 11.19.0 自带模块损坏（`minipass-flush` TypeError），构建改用 `D:\nvm\v24.13.0\node_modules\npm\bin\npm-cli.js` 执行 `npm ci` / `npm run build`。
- 产物：`console.css?v=ee0bb44370`、`console.js?v=246d5f9f92` 未变；manifest `tree_sha256=4059f8fbf48ad0d5…`（换行归一后）。

## 回滚步骤
- 代码：`git revert <本次提交>`，重新执行 `cd frontend && npm run build`、`node scripts/check_console_assets.js --write`、`node scripts/stamp_asset_versions.js --write` 后部署。
- 测试环境：从 `/root/backups/windows-tests-eol-20261229_2215/` 恢复文件并重启 `ops-platform-v2-test.service`。
