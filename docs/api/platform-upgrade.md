# 环境升级

在顶部产品库选择 HCI&SCP、ACG 或 SKE，打开「环境与资源 → 环境升级」。从环境列表的行内「升级」进入时，批次表单会预选该环境。查看数据需要登录原平台，提交任务需要操作员，停用升级包、删除下载文件和人工核对需要管理员。HCI&SCP、SKE 的停止操作也需要管理员。原单环境升级窗口继续处理原有的交互式中断。

## 部署

通过原项目的数据库迁移流程应用环境产品归属迁移及 `20261123_120000_platform_upgrade.sql`。升级中心使用现有 `env_info`、`upgrade_record` 及原平台配置的升级包挂载目录。新批次保存当时的产品。旧记录优先使用原记录中的产品快照，HCI_SEC 并入 HCI，SKE 和 SKE_BUSINESS 并入 SKE。缺少产品快照的记录使用当前登记环境的产品。

HCI&SCP、SKE 复用原升级脚本、虚拟机检查、中断交互和升级记录。ACG 在原 API 服务所在主机使用 Python 3、Playwright Python 包及 Chromium。Chromium 需要信任目标设备的 HTTPS 证书。分片下载需要 Node.js 20.3 或更高版本和支持硬链接的升级包目录。

| 配置项 | 用途 |
| --- | --- |
| `OPS_UPGRADE_DOWNLOAD_ORIGINS` | 逗号分隔的受信任 HTTP(S) 制品库源，包含非默认端口。为空时仍支持本地已挂载文件登记。下载 URL 应直接指向文件。 |
| `OPS_UPGRADE_PYTHON` | ACG 执行器的 Python，默认 `python3`。 |
| `OPS_CHROME_PATH` | 自定义 Chromium 可执行文件，可省略以使用 Playwright 安装的版本。 |
| `OPS_UPGRADE_SESSIONS` | 操作员在各设备上的个人会话目录，默认为 `/var/lib/dfx-ops-console/upgrade-sessions`。 |
| `OPS_UPGRADE_LOG_DIR` | ACG 的目标日志及结果回执，默认为 `/var/lib/dfx-ops-console/upgrade-jobs`。 |

### ACG 登录与执行

在可打开浏览器的受控执行机上，以平台执行器的操作系统账号运行以下命令。将示例地址和操作员工号换为实际登记环境和当前登录平台身份。每位操作员分别登录其有权限管理的设备。

```sh
python3 scripts/upgrade/acg_console_upgrade.py --login --ip 192.0.2.10 --actor example-operator
```

在浏览器中完成设备的正常登录，在终端按 Enter。程序验证设备来源及升级页，私有保存此人员在此设备上的会话。会话过期时重复登录。确认密码仅传入当前执行进程。

登记挂载目录内的文件并填写版本。ACG 使用含有可辨识 x86 或 ARM 架构的 `.bin` 文件名，HCI&SCP、SKE 使用 `.pkg`。平台保存 SHA-256 并在执行前复核。ACG 可先核对设备架构，或选择「仅演练进入导入页」检查个人会话。正式 ACG 升级通过原采集 SSH 凭据读取设备架构，匹配后执行升级并核实完成信号。

### 记录、取消与恢复

批次中每个目标独立保存状态和日志。同一环境不能同时属于多个活动批次。同一请求编号可重试创建。设备升级可能在控制台关闭后继续，执行效果无法确认的任务显示「待人工核对」。管理员核对设备状态并保存依据后释放该环境。服务恢复时会同步原升级记录与 ACG 回执，避免自动重放升级。多实例部署应固定任务到原执行主机并保存其会话、回执与日志目录。

制品下载在同一挂载目录写入临时文件，验证响应范围和长度，完成后原子发布。下载后在「升级包」中登记文件。删除已完成的下载会检查文件摘要和引用，已被升级包或原升级记录引用的文件将保留。

## 本地验证

已安装项目依赖后可用 Node.js 24 运行 `node --test tests/platform-upgrade.test.cjs`。默认测试使用隔离数据库、模拟设备和本机 HTTP 制品源。指定 `OPS_UPGRADE_TEST_BROWSER` 为本机 Chromium/Edge 的可执行文件，会打开真实浏览器验证升级界面。测试设备使用文档保留地址，不调用设备端升级脚本。
