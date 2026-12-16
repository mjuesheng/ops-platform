# 阶段 0：重构护栏（测试网 + 路由装配检查 + 产物指纹）

- 时间：2026-12-08 20:00–20:20
- 范围：只动测试、脚本、配置，**未改任何业务代码**
- 关联方案：`_ops-refactor/重构方案_分阶段_20261207.md` 阶段 0

## 一、为什么做

进入重构前必须先有能兜住的安全网。接入时实测发现三件比预想更糟的事：

1. **`npm test` 根本跑不起来** —— `node_modules/.bin/jest` 符号链接丢失，报 `sh: 1: jest: not found`。
   所以"提交前跑 npm test"这条约定实际上从未被执行过。
2. **测试套件本来就大面积红** —— 134→135 个套件里 37 个失败，2960 个用例里 236 个失败。
   其中约 25 个套件是**脱敏残留**造成的（仓库被批量脱敏，把测试里的字面量也替换成了 `<REDACTED>`，
   导致期望值与代码实际输出对不上），另有 12 个是其它原因。
3. **`npm run test:coverage` 脚本里没有 `--coverage`** —— 名字叫覆盖率，实际不收集覆盖率。

在此状态下"重构要保持测试全绿"是无法执行的，所以本轮把目标改成：
**让测试能跑 + 让失败可见 + 让失败只减不增 + 让不可达接口显形。**

## 二、改了什么

### 新增文件

| 文件 | 作用 |
| --- | --- |
| `tests/assembly_routes.test.js` | 静态装配检查：扫描所有 `router.X('/api/...')` 声明，与 `server.js` 的挂载关系比对，**不启服务、不连库**，5 条断言双向防腐烂 |
| `tests/assembly/routes.allowlist.json` | 路由「死活判定表」：5 个已确认不可达的路由文件 / 43 条路由，逐条写明归域、原因、结论 |
| `tests/baseline/jest-failures.txt` | Jest 失败基线（236 条），棘轮比对用 |
| `scripts/check_test_baseline.js` | 失败用例棘轮：`--record` 记录基线，默认比对；出现基线外的新失败则退出码 1 |
| `scripts/stamp_asset_versions.js` | 把 `app.html` 里 43 个资源引用的 `?v=` 改成文件内容 sha256 前 10 位；`--check` 用于 CI |
| `scripts/check_console_assets.js` | 前端产物指纹：比对 `console-assets` 产物哈希与 `frontend/src` 源码树哈希，抓"源码改了没重建" |
| `Web_UI/console-assets.manifest.json` | 上述指纹清单（放在产物目录外面，避免被 vite `emptyOutDir` 清掉） |

### 修改文件

| 文件 | 改动 | 风险 |
| --- | --- | --- |
| `package.json` | 只改 `scripts`：修 `test:coverage` 加 `--coverage`；新增 `test:node`、`test:ratchet`、`test:ratchet:record`、`test:assets`、`test:versions`、`check:stage0` | 无（不改依赖、不改 start） |
| `jest.config.js` | 新增 `coverageThreshold`（语句 34 / 分支 31 / 函数 36 / 行 35，取自实测基线并留约 0.6pp 余量） | 无（仅 `--coverage` 时生效） |
| `tests/api/test_plan_format.test.js` | 沙箱加载从"硬编码单个文件"改成按 `TEST_PLAN_SOURCES` 清单拼接，为阶段 4 拆分 `test-plan.js` 扫清障碍 | 无（行为不变，24 个用例照旧通过） |

### 环境修复（不在代码里）

- `node_modules/.bin/jest` → `../jest/bin/jest.js` 符号链接补回（devDependencies 本身是装全的，只是 bin 链接丢了）。

## 三、怎么验证

```bash
cd /root/workspace/ops-platform-v2

npm test                      # 应能正常启动 jest（原先直接 jest: not found）
npm run test:node             # 32 个 node:test 用例，27 过 / 5 挂（基线）
npm run test:ratchet          # 比对失败基线，应输出 [ok] 没有新增失败（基线 236 / 本次 236）
npm run test:assets           # 应输出 [ok] 前端产物与源码树一致
npm run test:versions         # 报告 app.html 的版本号漂移（当前 43 处全部漂移，尚未写入）
npx jest tests/assembly_routes.test.js   # 5 条断言全过
```

实测结果（2026-12-08 20:20）：

- `npm test`：135 套件 / 37 失败，2960 用例 / 236 失败 —— 与基线逐条一致，无新增
- `test:node`：32 用例 / 27 过 / 5 挂
- `test:ratchet`：`[ok] 没有新增失败（基线 236 条，本次 236 条）`
- `test:assets`：`[ok] 前端产物与源码树一致`
- `assembly_routes`：5/5 通过

### 突变检验（证明检查真的会抓，不是摆设）

| 检查 | 故意造的故障 | 结果 |
| --- | --- | --- |
| 路由装配 | 从判定表删掉 `experience.js` 一条 | ✕ 断言 2 失败（未登记的就不可达） |
| 路由装配 | 往判定表塞一条指向已挂载文件的假条目 | ✕ 断言 3 失败（条目必须仍然不可达） |
| 产物指纹 | 往 `frontend/src/main.ts` 追加一行注释 | ✕ 报"源码已改动但产物没重建" |
| 产物指纹 | 还原后 | ✓ 恢复 `[ok]` |

## 四、本轮查明的不可达接口（43 条，比方案里写的 34 条多）

| 文件 | 路由数 | 结论 |
| --- | --- | --- |
| `Service/dfx_platform/report/weekly.js` | 12 | 待定（全仓无 require） |
| `Service/dfx_platform/daily_report.js` | 11 | 待定（index 导出但 server 从不 init） |
| `Service/dfx_platform/experience.js` | 10 | **本轮新发现**：index.js 里根本没有它，完全孤儿，疑为被 `experience_draft`/`experience_library` 取代的旧实现 |
| `Service/dfx_platform/weekly_report.js` | 6 | 待定（与 `report/weekly.js` 重复） |
| `Service/dfx_platform/report.js` | 4 | 待定 |

## 五、未做（需要拍板）

1. **`app.html` 的版本号没有实际写入**。`node scripts/stamp_asset_versions.js --write` 会一次性改掉 43 个引用（其中 10 个原本没有 `?v=`）。`app.html` 属于 `CLAUDE.md` 的共享资产红线，改动影响全部控制台页面，所以本轮只交付脚本与检查，**没有执行写入**。
2. **没修那 236 个失败用例**。其中约 25 个套件是脱敏残留（`<REDACTED>` 混进了断言的字面量），修法需要逐个确认"原本的期望值到底是什么"，属于语义判断，不能机械替换。建议单独排一个批次处理。

## 六、回滚

```bash
cd /root/workspace/ops-platform-v2
rm -f tests/assembly_routes.test.js scripts/stamp_asset_versions.js \
      scripts/check_console_assets.js scripts/check_test_baseline.js \
      Web_UI/console-assets.manifest.json
rm -rf tests/assembly tests/baseline
cp /root/stage0/backup-package.json.*        package.json
cp /root/stage0/backup-jest.config.js.*      jest.config.js
# test_plan_format.test.js 与 console-assets/.bin 链接无需回滚（前者等价，后者是修复）
```

服务不需要重启：本轮改动不触及 `Service/` 与 `Web_UI/` 的运行时行为。
实测：`ops-platform-v2-test` 保持 active，`/health` 返回 200。
