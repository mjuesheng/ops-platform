# 模型库页面 Vue 最佳实践修复（第 2 项）

- 时间：2026-12-16 11:00–11:12
- 范围：`frontend/src/modules/model-library/ModelLibraryPage.vue`、`ModelLibraryPage.test.ts`
- 备份：`/root/backups/model-library-vue-fix-20261216_111000/`（含 MANIFEST.sha256、旧 Vue/测试、旧 app.html）
- 生产环境：只读、零改动

## 改动

1. **shallowRef**：`catalog`、`specData` 都是整体替换的大对象（只在 fetch 成功后整块赋值，不做深层修改），从 `ref` 改为 `shallowRef`，减少对目录/类型详情的深度响应式代理；行为不变。
2. **请求取消与卸载清理**：
   - `loadCatalog()` / `openSpec()` 各自使用 `AbortController`，新请求前 abort 上一个；
   - `reload()` 刷新时 abort 进行中的目录/类型请求；
   - `onBeforeUnmount` 中 abort 两个 controller，并递增 `catalogRequest`/`specRequest`，确保卸载后晚到的响应不会写回组件状态；
   - 移除空的 `deactivate` 函数和 `model-library-deactivate` 监听（旧实现只是空函数，保留没有意义；`activate` 仍保留“仅目录为空时加载”的缓存行为）。
3. **测试**：`ModelLibraryPage.test.ts` 12 → 15 条，新增/加强：
   - 切换类型时取消旧类型请求（信号 aborted）且晚到响应不覆盖当前类型；
   - 卸载时取消进行中的目录请求，且 `model-library-activate` 监听已移除（不再请求）；
   - 卸载时取消进行中的类型请求；
   - 刷新（reload）时取消进行中的类型请求，晚到响应不覆盖刷新结果。

## 验证

- 定向：`npx vitest run src/modules/model-library` **2 文件 / 23 条**通过（ModelLibraryPage 15 + modelLibraryModel 8）
- `vue-tsc --noEmit`：0 错误
- 全量 vitest：**29 文件 / 391 条**全绿（含工作区中并行进行的 test-plan 改动）
- 全量 jest：**3050 条**全绿（含并行新增的 test_plan_grid 测试）
- 护栏：`stamp_asset_versions --check`、`check_console_assets`、`check_webui_anchors.sh` 全过
- 构建产物：`console.js?v=c9b9b54b3f`、`console.css?v=4d24059c7a`
- 本地真实 Chrome（ops-platform-v2-local）：`platform-product-shell.spec.js -g "模型库"` 通过；本地 `vitest src/modules/model-library` 23/23 通过
- 真实测试环境只读探测：`#/model-library` 页面加载新资源，临时身份下 `/api/testclaw/model-library` 返回 403（预期），应用层 console error / pageerror 为 0
- 注：本次会话为侧会话，工具限制无法启动独立子 agent 做验收，已在本地与真实环境完成自动化 + 浏览器验证；建议主会话补一次独立验收。

## 备注

- 工作区当前还有其他人并行修改的 `test-plan` 相关未提交文件；本次只改了上述两个模型库文件，未触碰其他文件，也未执行 git commit。

## 回滚

```bash
B=/root/backups/model-library-vue-fix-20261216_111000
cd /root/workspace/ops-platform-v2
cp $B/ModelLibraryPage.vue frontend/src/modules/model-library/ModelLibraryPage.vue
cp $B/ModelLibraryPage.test.ts frontend/src/modules/model-library/ModelLibraryPage.test.ts
cp $B/app.html Web_UI/app.html
cd frontend && npm run build && cd ..
node scripts/check_console_assets.js --write
node scripts/stamp_asset_versions.js --write
# 重启测试环境服务使 app.html 生效
```
