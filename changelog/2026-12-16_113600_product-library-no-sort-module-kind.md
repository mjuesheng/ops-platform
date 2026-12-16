# 产品知识库：模块/种类列去掉排序

- 时间：2026-12-16 11:31–11:36
- 范围：`frontend/src/modules/product-library/ProductLibraryPanel.vue`、`ProductLibraryPanel.test.ts`、`tests/e2e/product-library.spec.js`
- 备份：`/root/backups/product-library-no-sort-module-kind-20261216_114000/`（旧组件/测试/e2e、app.html + MANIFEST.sha256）
- 生产环境：未改动

## 改动

1. **去掉模块、种类列排序**：移除 `sorter`/`sortOrder`，表头不再出现排序三角；模块、种类的筛选保留。
   - 当前仅「标题」「批准时间」两列可排序（配合上一轮产品列无排序/筛选，排序只保留这两列）。
2. **旧持久化兼容**：`restoreState()` 改用 `PL_SORTABLE_COLUMNS = ['title', 'approved_at']` 校验，旧存储里的 `product`/`module`/`kind` 排序都会被忽略，避免界面没有排序入口但请求仍带 `sort=`。
3. **测试**
   - 单测：产品列无排序/筛选；模块、种类列无排序但保留筛选；标题、批准时间仍可排序；新增 `it.each(['product','module','kind'])` 验证旧持久化里的这些排序被忽略（共 28 条 Panel 用例）。
   - e2e：增加模块、种类表头无排序图标且有筛选图标的断言，筛选与排序交互分别使用种类列/标题列。

## 验证

- 定向：`npx vitest run src/modules/product-library` **2 文件 / 38 条**通过（Panel 28 + Model 10）
- `vue-tsc --noEmit`：0 错误
- 全量 vitest：**29 文件 / 403 条**通过
- 全量 jest：**140 套件 / 3051 条**通过
- 构建产物：`console.js?v=c153f0b8b2`、`console.css?v=d2a37b9d29`；版本号 / 产物指纹 / Web_UI 锚点护栏全过
- 本地真实 Chrome：`product-library.spec.js` 通过（含模块/种类无排序、产品无排序/筛选、种类筛选、标题排序）

## 回滚

```bash
B=/root/backups/product-library-no-sort-module-kind-20261216_114000
cd /root/workspace/ops-platform-v2
cp $B/ProductLibraryPanel.vue frontend/src/modules/product-library/ProductLibraryPanel.vue
cp $B/ProductLibraryPanel.test.ts frontend/src/modules/product-library/ProductLibraryPanel.test.ts
cp $B/product-library.spec.js tests/e2e/product-library.spec.js
cd frontend && npm run build && cd ..
node scripts/check_console_assets.js --write
node scripts/stamp_asset_versions.js --write
# 重启测试环境服务使 app.html 生效
```
