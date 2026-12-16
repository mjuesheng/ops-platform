# 阶段 B' 第 2 块：special-check.js 迁移到 Vue（专项检查）

- 时间：2026-12-15 14:15–14:28
- 范围：`Web_UI/pages/special-check.js` → `frontend/src/modules/special-check/SpecialCheckPage.vue`（Vue 3 + TS + naive-ui）
- 备份：`/root/backups/stageB-special-check-20261215_141819/`
- 生产环境：只读、零改动

## 改动

| # | 文件 | 改动 |
| --- | --- | --- |
| 1 | `frontend/src/modules/special-check/SpecialCheckPage.vue`（新增） | 专项检查 Vue 页：列表/元信息/同步/详情抽屉/复制/AI 修改；表格换 naive-ui `NDataTable`（列设置/列筛选/排序/分页/每页条数），加载/错误/过期请求处理保持旧语义 |
| 2 | `frontend/src/modules/special-check/SpecialCheckPage.test.ts`（新增，6 条） | 真实组件 + mock fetch：列表/元信息、搜索/清除、同步 POST+GET、加载失败、详情抽屉、AI window.open |
| 3 | `frontend/src/components/LegacyWidgets.vue` | 注册 `dfx-special-check-page` 并渲染 `SpecialCheckPage` |
| 4 | `frontend/src/components/LegacyWidgets.test.ts` | 自定义元素列表加 `dfx-special-check-page`，补该分支断言 |
| 5 | `Web_UI/app.html` | `#page-special-check` 内部改为 `<dfx-special-check-page>`；移除 `pages/special-check.js` script；资源版本号重算 |
| 6 | `Web_UI/common/nav.js` | 新增 `initSpecialCheck` / `destroySpecialCheck`，派发 `special-check-activate` / `special-check-deactivate`；pageModules 指向新包装函数 |
| 7 | `Web_UI/pages/special-check.js`（删除） | 342 行旧实现退役 |
| 8 | `tests/e2e/platform-product-shell.spec.js` | 专项检查 e2e 用例改为 naive-ui NDataTable 交互（筛选菜单/确认、列设置、分页、详情抽屉选择器）；其余断言保留精神 |

## 行为一致性要点

- 接口：GET `/api/testclaw/special-checks`；同步先 POST `/sync` 再 GET 列表；详情 GET `/api/testclaw/special-checks/:id`
- 元信息：条数、版本前 7 位、最近同步时间、stale 提示、加载/同步失败文案（`sc-meta-error`）
- 表格：序号/名称/描述/环境类型/测试类型/工具依赖/执行范围/操作列；默认每页 20、可选 20/50/100/200；列设置持久化键仍为 `ops_special_check_columns`（兼容旧 `{visible,known}` 格式）
- 列筛选/排序/分页由 naive-ui `NDataTable` 原生提供；搜索为全字段文本过滤；“清除筛选”清空搜索、列筛选、排序并回到第 1 页
- 详情：抽屉标题“检查项详情”、字段口径不变、复制按钮（已复制 1.2s 反馈）、原始配置 details
- **保留 `window.scOpenAiSession`**：`testclaw-detail.js` 仍在调用，迁移后由组件挂载时注册，保持旧行为
- AI 提示词与旧 `scOpenAiSession` 逐字一致

## 验证

- 定向：`npx vitest run src/modules/special-check/SpecialCheckPage.test.ts` 6/6
- 全量 vitest：21 文件 / 271 用例全绿，exit 0
- 全量 jest：138 套件 / 3033 用例全绿
- `npx vue-tsc --noEmit`：零错误
- 护栏：版本号一致、产物指纹一致、Web_UI 锚点全过
- 真实浏览器（缓存破坏后）：加载新 `console-assets/console.js?v=cf142cb5d5`，旧 `special-check.js` 不再加载；列表 20/页显示、元信息正常、搜索、清除筛选、列设置隐藏/恢复“描述”、分页、排序、列筛选（名称→勾选→确认）、详情抽屉、复制、关闭均正常；分页栏在 800 高视口内可见（table max-height 调整为 `max(252px, calc(100dvh - 350px))`）；console 无应用错误
- 生产环境零改动
- 说明：Playwright e2e 仍因测试机缺少 `/usr/bin/chromium` 未实际执行；专项检查 e2e 用例已按新 naive-ui DOM 改写。

## 回滚

```bash
B=/root/backups/stageB-special-check-20261215_141819
cd /root/workspace/ops-platform-v2
cp -a $B/special-check.js Web_UI/pages/special-check.js
cp -a $B/app.html Web_UI/app.html
cp -a $B/nav.js Web_UI/common/nav.js
cp -a $B/LegacyWidgets.vue frontend/src/components/LegacyWidgets.vue
cp -a $B/LegacyWidgets.test.ts frontend/src/components/LegacyWidgets.test.ts
cp -a $B/platform-product-shell.spec.js tests/e2e/platform-product-shell.spec.js
cp -a $B/console.js Web_UI/console-assets/console.js
cp -a $B/console.css Web_UI/console-assets/console.css
cp -a $B/console-assets.manifest.json Web_UI/console-assets.manifest.json
rm -rf frontend/src/modules/special-check
```
