# 架构优化计划执行

## 时间

2026-12-29

## 范围

按用户授权执行既定优化计划，跳过第六部分安全专项。改动集中在 API 初始化边界、
定时任务生命周期、硬件字段模型、前端兼容桥、请求体配置、资源构建校验、核心 API 契约、
失效脚本和部署文档。

## 备份

改动前备份位于 `/private/tmp/ops-platform-plan-execution-20261229_231601/`，包含
`MANIFEST.sha256`。当前受限工作区无法写入项目规范中的 `/root/backups`，因此使用可写临时目录保存快照。

## 改动

- 新增 `module-registry.js` 和 `route-registry.js`，将 API 模块初始化和路由注册从服务入口拆出。
- 新增 `scheduler-runtime.js`，集中管理定时器生命周期，避免通用任务检查重入。
- 新增 `hardware-domain.js`，统一硬件环境字段归一和批量记录模型。
- `LegacyWidgets.vue` 中业务页面改用异步组件，通用宿主仍保持兼容。
- 新增 `config/request_limits.yaml`，普通 JSON、URL 编码和报告接口使用分级限制。
- 新增 Vite 构建元数据，资源校验改用源码树指纹和构建元数据，不依赖文件修改时间。
- 新增 `docs/api/openapi.json` 和 `scripts/check_openapi_contract.js`。
- 移除 `package.json` 中指向不存在文件的 `scheduler` 和 `inspect-scheduler` 脚本。
- 新增 `scripts/check_package_scripts.js` 和 systemd 部署模板。
- 更新 README、部署文档、TestClaw API 文档、架构报告计划记录和接口索引。

## 验证

- JavaScript 语法检查通过。
- 硬件领域、路由匹配、调度器生命周期测试共 7 个通过。
- `node scripts/check_package_scripts.js` 通过。
- `node scripts/check_openapi_contract.js` 通过。
- `bash docs/api/check_apis.sh` 通过，代码接口 472 个，测试用例 2687 个。
- 前端资源构建、数据库迁移、完整 Jest、Vitest、vue-tsc、Playwright 和真实外部系统验证受当前环境限制未完成。

## 未执行范围

第六部分安全专项未执行，包括密码返回、敏感配置、CORS、Cookie、CSRF、权限审计和内联事件注入。

## 回滚

使用备份目录恢复本轮变更文件，数据库迁移单独按迁移记录回滚。生产环境未执行重启、迁移或部署操作。
