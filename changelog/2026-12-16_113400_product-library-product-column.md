# 产品知识库：产品列去掉排序和筛选

- 时间：2026-12-16 11:22–11:34
- 范围：`frontend/src/modules/product-library/ProductLibraryPanel.vue`、`ProductLibraryPanel.test.ts`、`tests/e2e/product-library.spec.js`
- 备份：`/root/backups/product-library-product-column-20261216_113000/`（旧组件/测试/e2e、app.html + MANIFEST.sha256）
- 生产环境：未改动

## 改动

1. **产品列**：去掉 `sorter`/`sortOrder` 与 `filter`/`filterOptions`/`filterOptionValues`，表头不再出现排序三角和筛选漏斗；保留产品标签展示。
2. **清理相关筛选/排序状态**
   - 列筛选只保留 `module` / `kind`：筛选项标签生成、已选筛选 chip、`onFiltersChange` 解析、chip 移除类型都不再处理 `product`。
   - `restoreState()` 会丢弃旧持久化里的 `product` 筛选；`sortColumn === 'product'` 的旧持久化排序也一并忽略，避免“界面没有入口但请求仍带 product 条件”。
   - 移除不再使用的 `plFilterLabels` 导入。
3. **测试**
   - 新增：产品列无排序/筛选图标、其他列能力保持；旧持久化中的 product 筛选/排序被忽略（只保留 module 筛选）。
   - 原“排序”用例改用标题列；“列筛选”用例改用种类列。

## 验证

- 定向：`npx vitest run src/modules/product-library` **2 文件 / 35 条**通过（Panel 25 + Model 10）
- `vue-tsc --noEmit`：0 错误
- 全量 vitest：**29 文件 / 400 条**通过（复跑无异常）
- 全量 jest：**140 套件 / 3051 条**通过
- 构建产物：`console.js?v=dd80ad9868`、`console.css?v=67b768ca85`；版本号 / 产物指纹 / Web_UI 锚点护栏全过
- 本地真实 Chrome：`product-library.spec.js + knowledge-library-layout.spec.js` **2/2** 通过（含产品列无筛选/排序断言、种类筛选、标题排序）
- 真实测试环境：新产物已上线；因临时身份产品知识库接口 403，表格内容无法在真实环境展示（与之前一致），本地 fixture + 真实 Chrome 已覆盖表格交互
- 说明：构建期间测试机 SSH 曾短时拒绝连接，恢复后已补传本次与上一项（看板）的 changelog；未影响已写入的代码和产物。

## 回滚

```bash
B=/root/backups/product-library-product-column-20261216_113000
cd /root/workspace/ops-platform-v2
cp $B/ProductLibraryPanel.vue frontend/src/modules/product-library/ProductLibraryPanel.vue
cp $B/ProductLibraryPanel.test.ts frontend/src/modules/product-library/ProductLibraryPanel.test.ts
cp $B/product-library.spec.js tests/e2e/product-library.spec.js
cd frontend && npm run build && cd ..
node scripts/check_console_assets.js --write
node scripts/stamp_asset_versions.js --write
# 重启测试环境服务使 app.html 生效
```
