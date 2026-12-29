# 流水线第一章节功能问题修复

## 范围

- 基于远端 `origin/main@354228793f1c5b121e82144282df00825fe0c68` 复评并修复第一章节流水线问题。
- 第二章节安全问题按用户要求暂缓，本次没有修改密码返回、CORS 或 Cookie 策略。
- 未连接真实 CRH、数据库、内部认证或执行机环境，页面和接口契约优先保证可用。

## 变更

- 新增批量构建同步的严格身份校验、产品范围校验和 50 条上限。
- 新增 `pipeline_sync_job` 迁移，任务使用 `job_id`、操作者、产品范围和心跳租约持久化，进度查询禁止跨任务读取。
- 规格统计卡片优先使用去重后的规格结果，`real_case_name` 优先参与规格解析。
- CRH history、任务组、用例查询和结果写入失败会进入同步结果 `errors`。
- 更新 API 契约、API 清单、README、部署指南、架构报告和已完成迁移方案状态。
- 补充流水线 API 契约测试、产品守卫测试和严格认证测试。

## 备份与回滚

改动前备份和校验清单位于 `/private/tmp/ops-platform-first-chapter-20261229_223231/`。该路径是当前受限工作区中可写的备份位置，对应项目规范要求的改动前快照。

回滚时恢复该备份中的原文件，并按提交记录回退数据库迁移。生产环境不应直接删除 `pipeline_sync_job`，应先确认没有运行中的任务。

## 验证

- `node --check` 已覆盖所有修改的 JavaScript 和测试文件。
- `bash docs/api/check_apis.sh` 通过，代码接口 472 个，API 测试用例 2685 个。
- `npm run check:webui` 通过。
- `npm run test:versions` 通过。
- `git -c core.whitespace=cr-at-eol diff --check` 通过。
- `node --test tests/pipeline-product.node.cjs` 未能启动，当前根目录缺少 `express` 依赖。
- `npm run test:assets` 未通过，前端源码已变更但本地依赖安装受内部 npm 源不可达影响，未能重建 `Web_UI/console-assets`。

## 验收关注点

- 登录后带 `x-platform-product` 访问批量同步接口，返回 `job_id` 并使用该编号轮询。
- 切换产品或使用其他操作者读取任务时返回 404。
- 超过 50 个流水线 ID 返回 409。
- 规格明细可用时详情页主卡片显示规格数量，规格接口不可用时明确显示用例总数。
