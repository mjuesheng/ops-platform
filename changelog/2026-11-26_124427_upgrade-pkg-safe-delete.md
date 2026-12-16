# 2026-11-26 12:44 升级中心两处误删正式升级包（P0）

## 问题

对齐报告（`_ops-refactor/测试环境功能迁移_生产一致性对比报告.md` F-01 / F-02）确认两处会删除已存在升级包文件的缺陷，
均在 `Service/api_server/modules/platform-upgrade/`：

1. **上传同名升级包会删掉已存在的正式包**（`index.js`）
   `finalPath` 在 `existsSync` 判断之前就被赋值，`fail(409)` 抛出后 `catch` 里无条件
   `unlink(finalPath)`，删掉的是目录里原有的包，而不是本次上传的临时文件。

2. **删除下载任务会删掉已登记/被升级历史引用的包**（`files.js`）
   `remove()` 无条件 `UPDATE platform_upgrade_package SET retired_at=NOW()` + `unlink(target)`，
   缺参考平台（`10.103.243.125:8191`）的三道校验；且对 `published_sha IS NULL` 的失败任务
   也会 `unlink(target_path)`，会误删同名的、别的任务产出的文件。

修复前实测（红）：17 项行为断言中 10 项失败，两个缺陷均可稳定复现。

## 改动

### `Service/api_server/modules/platform-upgrade/index.js`

`/packages/upload` 增加 `moved` 标志：只有本请求确实把文件 `rename` 到正式目录后才置 `true`，
失败清理只删 `moved` 为真的文件；同名冲突（409）时只清理本次上传的 `.upload` 临时文件。

### `Service/api_server/modules/platform-upgrade/files.js`

`remove()` 改为与参考平台一致：

- 只有 `published_sha` 非空（本任务确实发布过文件）才动盘，其余只删任务行；
- 动盘前三道校验：`platform_upgrade_package` 未被登记、`upgrade_record` 未引用、盘上内容
  sha256 仍等于 `published_sha`；任一不满足返回 409 并保留文件；
- 删除任务行放在文件处理之后。

适配差异：参考平台 `remove()` 在无本实例任务时不做 `retired_at` 更新，本次沿用该语义，
不再"停用包登记 + 删文件"，避免批次详情仍显示包名但执行时 404。

## 影响面

- 仅 `platform-upgrade` 模块内部（`/api/platform-upgrade/packages/upload` 与
  `DELETE /api/platform-upgrade/downloads/:id` 两个路由）。
- 不影响 `/api/upgrade/*`（旧单机升级）、不影响 HCI/SCP 升级弹窗、不涉及前端产物。

## 验证

- 新增行为测试 `/tmp/p0test.js`（假 pool + 临时目录 + 真实 express 路由），17 项断言：
  - 修前代码：10 项 FAIL（含"上传同名包后原有文件消失 size 24 -> N/A"、
    "B1 已登记升级包未拦截且文件被删"、"B5 失败任务误删同名文件"）；
  - 修后代码：17 项全 PASS（原有文件保留且内容不变、暂存目录无 `.part` 残留、
    已登记/被引用/摘要不符三种情况均 409 且文件保留、干净任务正常删除、未发布任务不碰盘）。
- `node --check` 通过（远端 `/usr/local/nodejs/bin/node --check`）。
- `systemctl restart ops-platform-v2-test` 后 `is-active`，`GET /`、`/api/envs`、
  `/api/environments`、公网 `/test/` 均 200；`/api/platform-upgrade/overview` 未登录返回 401
  （模块正常加载，非 500）；迁移检查 0 个新增、151 个已跳过。

## 回滚

```bash
BK=/root/backups/p0fix-20261126_124427
cp -a $BK/files/Service/api_server/modules/platform-upgrade/index.js \
      /root/workspace/ops-platform-v2/Service/api_server/modules/platform-upgrade/index.js
cp -a $BK/files/Service/api_server/modules/platform-upgrade/files.js \
      /root/workspace/ops-platform-v2/Service/api_server/modules/platform-upgrade/files.js
systemctl restart ops-platform-v2-test
```

整目录回滚：`tar xzf $BK/src.tgz -C /root/workspace/ops-platform-v2`（含 Service/Web_UI/config/scripts/database）。
