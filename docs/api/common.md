# 通用说明（已迁移到 AGENTS.md）

> 跨模块通用规则已于 2026-12-17 统一迁移到仓库根 **`AGENTS.md`（唯一事实来源）**，本文件仅保留指向；接口模块文档见同目录其它文件（索引 `docs/api/README.md`）。

| 原主题 | 新位置（AGENTS.md） |
|---|---|
| 一、字符集问题（`COLLATE utf8mb4_0900_ai_ci`） | §6.5 的 5.4（参数化查询 + JOIN collation 一致） |
| 二、环境区分（Debug 8099 / 测试 18091 经代理 `/test/` / 生产 80；未指定环境默认 Debug/测试） | §3.2 |
| 三、认证信息（HCI/SCP SSH 密码后缀幂等拼接） | §3.4 |
| 四、日志规范（`log.error` / `log.info` / `log.debug`；新模块 `createLogger`；禁止 `console.*`） | §6.6 |
| 五、SSH 连接产品类型配置（hci/hci_sec/scp 的 SSH 用户、端口、节点表） | §3.4 |
| 新增/修改后台接口的文档、副本与测试同步要求 | §9 |
