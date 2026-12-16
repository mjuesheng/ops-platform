---
name: crh-pipeline
description: 用于直接调用 CRH（深信服云资源中心 CI 平台，example.internal）流水线接口：按指定产品、项目(版本)、路径查询流水线列表，查看/修改单个流水线配置（分支、并发、定时任务、执行机标签），启用/禁用流水线。当需要直连 CRH 操作 CI 流水线时使用。
---

# CRH 流水线直接操作

**Base URL**：`https://example.internal`（HTTPS，自签证书，curl 需加 `-k`）。所有操作**直连 CRH**，不经由 dfx-ops-console 代理。

## 认证与前置

所有请求必须带以下 Header：

```
Authorization: <CRH 用户 Authorization 令牌>
ipd_token: <REDACTED>
user-id: <可选，用户 ID>
Content-Type: application/json
```

- **令牌来源**：本仓库 `config/crh.yaml` 的 `authorization` / `ipd_token` / `user_id` 是运维服务默认用户，直连脚本可直接引用；也可用用户自备令牌。
- **校验令牌**：`GET /kong/resource_man/v1/resource/globals/trees/product_dir?need_product=true`，HTTP 200 且响应 `code===200` 即有效。
- **两种流水线标识，务必分清**：
  - `id`：24 位 hex（ObjectId），如 `6a41e1a31c787d8c95e5ce5d` → 用于 `/tlx/pipeline/{id}/config`、`/pipeline/save`、`/pipeline/clone`、路径树节点等。
  - `pipeline_id`：**数字号**，如 `348840` → 专用于 `/api/cicd/pipelines/active`（启禁用）。用错标识会操作到错误流水线。

## 一、查询流水线列表（指定产品/项目/路径）

CRH 流水线按 `产品(product) → 项目/版本(version) → 路径(path)` 组织（如 `HCI → 6.12.0 → 官方/21-稳定性/监控检查`）。路径过滤在调用端完成（列表接口本身不支持 path 过滤）。

### 1.1 查询产品与版本

```bash
curl -k "https://example.internal/kong/resource_man/v1/resource/globals/trees/product_dir?need_product=true" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>" -H "user-id: <uid>"
```

响应 `data = [rootNode]`；产品 = `rootNode.child[]`（字段 `{name, id, version_list:[{name}]}`），版本 = `version_list[].name`。

### 1.2 查询某产品某项目(版本)下的路径树

```bash
curl -k "https://example.internal/kong/ci_man/v1/tlx/tree?product=HCI&version=6.12.0&get_all=true" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>"
```

返回路径树（节点含 `id`），叶子节点即具体路径，可用于筛选/批量移动。

### 1.3 查询流水线列表（核心）

```bash
curl -k "https://example.internal/kong/ci_man/v1/tlx/pipelines/list?page=1&limit=500&product=HCI&version=6.12.0&tlx=&tester=&type=official&name=&is_active=&sort_by=name&order=desc&refresh=true" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>" -H "user-id: <uid>"
```

- 参数：`page`、`limit`、`product`、`version`、`name`（模糊）、`tlx`、`tester`、`type`（`official`）、`is_active`、`sort_by`、`order`、`refresh`。
- 响应：`body.data.data` = 流水线数组（`body.count` = 总数），每行字段含 `id`(hex)、`pipeline_id`(数字)、`name`、`version`、`path`、`tester`、`is_active`、`build_info.{catalog,env_version,cpu_type,ecloud_branch,testclaw_branch,epoch_branch,concurrency,xdist,run_set}`。
- **按路径过滤**在本地做：保留 `path === 目标路径` 或 `path.startsWith(目标路径前缀)` 的行。翻页：`page` 递增直到累计行数 ≥ `count`。

示例：查「官方/21-稳定性/监控检查」路径下的流水线 = 上面列表结果过滤 `path.startsWith('官方/21-稳定性/监控检查')`。

## 二、查询单个流水线的配置

```bash
curl -k "https://example.internal/kong/ci_man/v1/tlx/pipeline/6a41e1a31c787d8c95e5ce5d/config?edit=false" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>"
```

- 响应 `data` 含：`pipeline_id`(数字)、`build_info`（`ecloud_branch`/`testclaw_branch`/`epoch_branch`/`concurrency`/`xdist`/`run_set`/`catalog`/`env_version`/`cpu_type`）、`stages[].task[]`（各执行步骤任务，含真实 `id`）、`timed_tasks`（定时任务，含真实 `id`）等。
- `edit=false` 返回**已保存/生效态**；`edit=true` 进入**编辑态**（占用编辑锁，拿到的是可改的草稿对象）。

## 三、修改单个流水线的配置

**标准流程（3 步，注意锁）**：

```bash
# ① 进入编辑态取完整对象（占用编辑锁）
curl -k "https://example.internal/kong/ci_man/v1/tlx/pipeline/{hex-id}/config?edit=true" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>" > edit.json

# ② 修改 json 中的字段后保存：必须包成 {id, pipeline_config, save_type:'save'}
#    pipeline_config 里放编辑态完整对象；不可平铺、不可省略 save_type
jq -n --arg id "{hex-id}" --slurpfile cfg edit.json \
  '{id:$id, pipeline_config:$cfg[0], save_type:"save"}' > save.json
curl -k -X POST "https://example.internal/kong/ci_man/v1/tlx/pipeline/save" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>" -H "Content-Type: application/json" -d @save.json

# ③ 保存成功后必须取消编辑锁（CRH save 不会自动释放）
curl -k -X POST "https://example.internal/kong/ci_man/v1/tlx/pipeline/save" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>" -H "Content-Type: application/json" \
  -d '{"id":"{hex-id}","save_type":"cancel"}'
```

- **可改字段与页面字段对照**（均已直连 CRH 实测定位）：
  - `build_info` 内：`ecloud_branch`/`testclaw_branch`/`epoch_branch`/`catalog`/`env_version`/`xdist`/`tlx`（**小写 tlx 级别**，如 `"tl2"`）/`concurrency`（**chrome 低层并发参数，如 1，不是页面"最大构建数"**）。
  - 顶层：`name`（流水线名称）/`tester`（**维护人**，逗号分隔"姓名工号"字符串如 `员佳毅00000,汪仕鑫00000`，另有 `maintainers` 单主维护人）/`desc`（描述）/`run_set`（**页面"最大构建数"**，如 `5`，取值 1–32；**含义：流水线最多同时有 5 条任务处于"执行中"，后续下发的任务进入"排队中/准备中"状态等待**）/`teardown_task`（**任务后置命令**，对象 `{"name":"recover_resource_force","help":"强制恢复资源"}`）/`tlx_tag`（**大写的 tlx 级别显示**，如 `"TL2"`，改级别时与 `build_info.tlx`、`tlx` 对象三处同步）/`timed_tasks`/`is_overtime_auto_disable`（自动禁用开关，boolean）。
- **concurrency 位置注意**：CRH 顶层**没有** `concurrency` 字段，实际在 `build_info.concurrency`（如 1）；dfx-ops-console batch-edit 的 `update_concurrency` 写顶层 `concurrency`，与 CRH 实际字段不一致，可能未真正生效。页面"最大构建数"对应的是顶层 `run_set`，不要与 `build_info.concurrency` 混用。
- 保存前如 CRH 缺 git 字段会报错，需兜底补：`repo_url` = `https://example.internal/vtt/ftd/testclaw-hci.git`、`branch` = `master`、`code_repos` 置空。
- **`/pipeline/save` 报文结构（实测，易踩）**：body 必须是 `{id: hex, pipeline_config: <编辑态完整对象>, save_type: 'save'}` 三层结构。
  - 缺 `save_type` → HTTP 400 `'save_type' is a required property`。
  - 把编辑态对象**平铺**在顶层（不带 `pipeline_config` 包装）→ `保存失败：'NoneType' object has no attribute 'name'`。该错误与 `command` 字段无关，即使不做任何修改平铺回传也会失败，不要误判成 task 缺 `command`。
  - 参考实现：`Service/dfx_platform/pipeline_config.js` 的 `savePipelineToCrh`。
- **save 后必须 cancel 释放锁**，否则后续 `edit=true` 会报"正在编辑，被其他人占用"。
- 顶层 `id`、`pipeline_id`、`created` 等内部标识**不要改**；未修改的 `stages[].task[]`、`timed_tasks` 原样带回（已保存任务必须带 `id`）。
  - task 缺 `command` 字段时补 `command` 空对象（针对**任务级后置操作**报 `'NoneType' object has no attribute 'get'`；与上面 save 的 `name` 报错无关）。
  - `stages[].task` 在实测中存在**嵌套两层数组**（`task[0][0]` 才是任务对象），取 task 时要兼容 `Array.isArray` 展开，否则遍历不到真实任务字段。
- 同接口瞬时失败报"调用千流CI接口失败，请稍后重试！"，指数退避重试 3 次；永久失败报"流水线被禁用或被删除"/"没有权限"则重试无用。

### 构建配置（build_info）字段对照（已直连 CRH 实测）

页面「构建配置」全部字段位于 `build_info`（公共配置；不同模块可自定义会体现在顶层 `tlx` 对象的层配置里）：

- **框架选择**：`git_repo` = `testclaw` 或 `e-cloud`。
- **testclaw 变体**：`testclaw_product_url`（产品仓库地址）、`testclaw_product_branch`（产品仓库分支）、`testclaw_branch`、`catalog`（用例目录，一行一个）、`case_filter`（用例过滤条件，如 `all`）、`env_version`（资源版本号）、`concurrency`（并发构建数）、`xdist`（并行粒度：`loadscope`=类级别并发）、`jenkinsrerun`（失败重跑次数，0=不重跑）。
- **e-cloud 变体**：`ecloud_branch`、`epoch_branch`、`ignore`（需忽略目录）、`module`（用例过滤条件，同 `all_case_tag`，如 `mark_status__stable`）、`case_level`（用例级别）、`tlx`（小写 TLx 级别，如 `tl2`）、`languge`（**注意 CRH 字段名拼写就是 `languge`**，`zh_CN`=中文版）、`cpu_type`（CPU 架构 `x86`）、`smock_deploy`（smock 部署方式，`None`=不启用）。
- **环境配置**（仅流水线未申请资源时生效）：`env_version`（ENV_VERSION 集群版本）、`acloud_env_version`（ACLOUD，仅非 HCI 生效）、`acmp_env_version`（ACMP，SCP/ACMP 生效）。
- **其他配置**：`concurrency`（并发构建数）、`chrome_docker`（UI 容器数，0=无 UI 用例）、`jenkinsrerun`（失败重跑次数，0=不重跑）、`res_record_enable`（是否记录 api 请求，0=否）。

### 定时任务（timed_tasks）获取与编辑

**获取**：`GET /kong/ci_man/v1/tlx/pipeline/{hex-id}/config?edit=false` → 读 `data.timed_tasks[]`。每个任务含真实字段：`id`(数字，修改/删除必用)、`branch`、`repo_url`、`tag`、`is_active`、`trigger_datetime.{trigger_date:[0..6], trigger_time:"HH:MM:SS"}`、`trigger_datetime_type`(如 `week`)、`variables[]`（如 `ENV_VERSION`、`custom_tag`=tag）。示例（4 条、每天 02:15/08:15/14:15/20:15）：

```bash
curl -k "https://example.internal/kong/ci_man/v1/tlx/pipeline/{hex-id}/config?edit=false" -H "Authorization: .." -H "ipd_token: .."
# data.timed_tasks = [{ id:36515, branch:"master", repo_url:"..testclaw-hci.git", tag:"198.51.100.11",
#   trigger_datetime:{ trigger_date:[0,1,2,3,4,5,6], trigger_time:"02:15:00" },
#   trigger_datetime_type:"week", variables:[{name:"ENV_VERSION",value:"198.51.100.11"},{name:"custom_tag",value:"198.51.100.11"}] }, ...]
```

**编辑（专用 timed_task 接口，直连）**——流程：占编辑锁 → 增删改 → **save 提交** → 释放锁：

```bash
# ① 占编辑锁（保存好返回的 data 对象，后面 save 直接用它）
curl -k "https://example.internal/kong/ci_man/v1/tlx/pipeline/{hex-id}/config?edit=true" -H "Authorization: .." -H "ipd_token: .." > edit.json

# ② 新增（POST）或修改（PUT，body 加 "id":<数字任务id>）
curl -k -X PUT "https://example.internal/kong/ci_man/v1/tlx/pipeline/{hex-id}/timed_task?type=official" \
  -H "Authorization: .." -H "ipd_token: .." -H "Content-Type: application/json" \
  -d '{
    "pipeline_id": 348840, "branch": "master", "is_active": true,
    "repo_url": "https://example.internal/vtt/ftd/testclaw-hci.git", "tag": "198.51.100.12",
    "trigger_datetime": { "trigger_date": [0,1,2,3,4,5,6], "trigger_time": "02:15:00" },
    "trigger_datetime_type": "week", "deleted": false,
    "variables": [{ "name": "ENV_VERSION", "value": "198.51.100.12" }, { "name": "custom_tag", "value": "198.51.100.12" }]
  }'

# 删除（用已有任务数字 id）
curl -k -X DELETE "https://example.internal/kong/ci_man/v1/tlx/pipeline/{hex-id}/timed_task?timed_task_id=36515&type=official" \
  -H "Authorization: .." -H "ipd_token: .."

# ③ 用第 ② 步占锁时拿到的编辑态对象（**不要再取一次**，再次 edit=true 会返回空 data 导致 save 400
#    `'name' is a required property - 'pipeline_config'`），包成 {id, pipeline_config, save_type:'save'} 提交
jq -n --arg id "{hex-id}" --slurpfile cfg edit.json '{id:$id, pipeline_config:$cfg[0], save_type:"save"}' > save.json
curl -k -X POST "https://example.internal/kong/ci_man/v1/tlx/pipeline/save" \
  -H "Authorization: .." -H "ipd_token: .." -H "Content-Type: application/json" -d @save.json

# ④ 释放编辑锁
curl -k -X POST "https://example.internal/kong/ci_man/v1/tlx/pipeline/save" \
  -H "Authorization: .." -H "ipd_token: .." -H "Content-Type: application/json" -d '{"id":"{hex-id}","save_type":"cancel"}'
```

**注意事项**：
- **`timed_task` 接口返回"定时任务添加成功，点击保存后生效！"只是写入草稿，必须再走第 ③ 步 `pipeline/save` 才落盘**。只做 `cancel` 解锁会把新增任务全部丢弃（编辑态任务数回落原值），表现为"接口都成功但配置没变"。执行后务必用 `config?edit=false` 复核已保存态。
- `trigger_time` 在同一流水线内必须**全局唯一**——重复时间的任务除第一条外会被 CRH 静默丢弃成 `id:null` 孤儿（表现为"批量多环境只生效第一个"）。提交前先校验去重。
  - 多环境批量添加时，非冲突不意味着时间可以完全一样：CRH 允许用**秒位**错开（如 `03:47:00`、`03:47:01`…），实测同一流水线用秒位区分 14 个环境可正常共存。
- `variables` 应含 `custom_tag`（值=tag）；不同环境通过 `variables` 里的 `ENV_VERSION` 等区分（对应页面多环境定时任务）。
- `tag` 字段取值与 `ENV_VERSION`/`custom_tag` 保持一致（都填环境 IP）。
- `type` 一般是 `official`；`pipeline_id` 用数字号。
- 备选途径：也可整体改 `config?edit=true` 对象里的 `timed_tasks` 数组后走 `POST /pipeline/save`（同样受 trigger_time 唯一性约束，且同样需要 `pipeline_config` 包装）。
- **保存必须复用占锁时拿到的对象**。拿到编辑态后在别处再 `GET config?edit=true`，返回的是 `data:{}`（空对象），用它去 save 会 400 `'name' is a required property - 'pipeline_config'`。正确做法：占锁一次 → 把该对象留在内存/文件 → 增删改 → 用这个对象 save。
- **`save` 报 `保存失败：'user_id'` 且无改动也复现 → 清空 `timing_plan` 再保存**。部分流水线带旧版 `timing_plan` 字段（内嵌 `trigger_url`/`trigger_branch`，是 `timed_tasks` 之前的老模型），其引用人或关联数据已失效，服务端解析时抛 `'user_id'`。置 `pipeline_config.timing_plan = []` 后保存即成功；新模型下定时任务只看 `timed_tasks`，清空不影响实际调度。
- **`config?edit=true` 偶发返回 `查询流水线配置信息失败：'user_id'`**（`data:{}`），不是锁被占，重试 2–6 次即可成功；重试之间先 `save {id, save_type:'cancel'}` 清一下残留锁。脚本必须对占锁做重试，并在**所有失败分支**都解锁，否则残留锁会让后续请求持续失败。
- 不同流水线的模板差异要沿用自身字段：`repo_url` 可能是 `testclaw-hci.git` 也可能是 `tlx.git`，`tag` 可能为空；新增任务时从该流水线已有 `timed_tasks` 里取一条作模板，不要全局硬编码。

## 四、启用/禁用单个流水线

```bash
# 启用
curl -k -X POST "https://example.internal/kong/ci_man/v1/api/cicd/pipelines/active" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>" -H "Content-Type: application/json" \
  -d '{"pipeline_id": 348840, "is_active": true}'

# 禁用
curl -k -X POST "https://example.internal/kong/ci_man/v1/api/cicd/pipelines/active" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>" -H "Content-Type: application/json" \
  -d '{"pipeline_id": 348840, "is_active": false}'
```

- **`pipeline_id` 必须是数字号**（列表/配置响应里的 `pipeline_id` 字段，如 `348840`），不能用 24 位 hex `id`。
- 启禁用**不能**走 `/pipeline/save`（save 不处理 `is_active` 字段）。

## 五、批量移动流水线

```bash
curl -k -X POST "https://example.internal/kong/ci_man/v1/tlx/pipeline/clone" \
  -H "Authorization: <token>" -H "ipd_token: <ipd>" -H "Content-Type: application/json" \
  -d '{"product":"HCI","version":"7.0.0","path":"新路径","id":"{源hex-id}","feature":"{目标tree节点id}","tester":"","type":"official","copy":false}'
```

- `id` = 源流水线 ObjectId（hex）；`feature` = 目标特性树节点 id（来自 `/tlx/tree`）；`copy=false` 表示移动（`copy=true` 为复制副本）。
- 成功后建议按新 `product/version/path` 重新查询列表核对。

## 六、环境管理（稳定性运维，纯 CRH 脚本）

**场景**：保证"每个环境只跑被分配的流水线"（环境独占）。CRH 的定时任务 `variables` 里有 `ENV_VERSION` 时**覆盖**（而非合并）构建参数 `env_version`——所以环境归属完全由定时任务控制即可。

**脚本**：`scripts/crh-env-manage.mjs`（直连 CRH，非 dfx-ops-console；读 `config/crh.yaml` 令牌，可用 `CRH_CONFIG` 环境变量覆盖）。五个子命令对应五步独立能力：

```bash
node scripts/crh-env-manage.mjs index   --product HCI --versions 6.12.0 --path 官方/21-稳定性 [--env 10.x] [--limit N] [--json out.json]
node scripts/crh-env-manage.mjs add     --pipeline <hex-id> --env 10.1,10.2 --every 6 [--start HH:MM] [--dry-run]
node scripts/crh-env-manage.mjs remove  --pipeline <hex-id> --env 10.1 [--dry-run]
node scripts/crh-env-manage.mjs ensure  --product HCI --versions 6.12.0,7.0.0 --path 官方/21-稳定性 --env 10.1 --pipeline <目标hex-id> --every 6 [--dry-run]
node scripts/crh-env-manage.mjs builds  --pipeline <hex-id|数字号> [--days 3] [--limit N] [--json out.json]
```

- **能力 0 `index`**：反向索引。扫指定产品/版本/路径下流水线的每条 config（`edit=false`），收集 `build_info.env_version` + 定时任务 `ENV_VERSION`，反查某环境被哪些流水线引用。可用于"确认环境只跑指定流水线"的前置核对。
- **能力 1 `add`**：为流水线添加环境（统一走定时任务，目标是不再依赖构建参数 `env_version`）。
  - `--every X` 为触发间隔小时，每个环境生成 **24/X 条**任务（X 必须能整除 24；每 6h → 4 条）。`--start HH:MM` 指定首条时间，默认"当前下一整点"起算、按 X 递增。
  - **多环境错开**：CRH 要求同流水线内 `trigger_time` 全局唯一（重复会被静默丢弃成 `id:null` 孤儿、只生效第一条）→ 脚本自动按环境错开起始小时（容量 = 2X 个环境：前 X 个整点、后 X 个 :30），超容量直接报错。
  - **对账现有任务**：目标环境已有定时任务时复用其 id 更新触发时间（支持"改周期 / 重复执行幂等"），多删少补，避免全删全加触发 CRH 报错。
  - 添加后**从构建参数 `env_version` 去掉这些环境**（统一定时任务驱动），其余环境不动。
- **能力 2 `remove`**：从流水线移除环境（**构建参数与定时任务同时去掉**）：
  - 定时任务有 `ENV_VERSION` 且只有该环境 → 整条删除；`ENV_VERSION` 含多环境 → 只去掉该 IP（保留任务）。
  - 定时任务无 `ENV_VERSION`（走构建参数）→ 只从构建参数 `env_version` 去掉。
  - **删空兜底**：移除后流水线既无构建参数环境、定时任务也无任何 `ENV_VERSION` → **自动禁用流水线**（没有环境可跑，不许裸跑）。
- **能力 3 `ensure`**：组合实现环境独占 = `index`（找所有引用该环境的流水线）→ 非目标流水线逐个 `remove` → 目标流水线 `add`（对账）。
- **一律先 `--dry-run` 看计划再执行**（纯打印不占锁不改数据）；实际执行内部自动"占编辑锁 → 定时任务 diff → 改 env_version → save → 释放锁"。

## 七、查看构建任务（稳定性运维，纯 CRH 脚本）

**场景**：查看某条流水线跑过哪些构建记录（只读，不改数据）。接口与 dfx-ops-console 构建同步同源（`Service/dfx_platform/pipeline.js` 的同步逻辑），此处只做查询展示。

```bash
node scripts/crh-env-manage.mjs builds --pipeline 68d3848eec38958cdb9bde21 --days 7 --limit 10 [--json out.json]
```

- `--pipeline` 传 **hex id**（24 位）或**数字号**均可（数字号会自动在 HCI 列表中反查 hex）；`--days` 查询窗口（默认 3 天，按 `created_at` 倒序分页到窗口边界）；`--limit` 最多输出条数；`--json` 导出完整字段。
- 输出每条：触发时间、状态（中文化：成功/失败/排队中/运行中/已取消/超时等）、耗时、`build_id`、构建报告链接。
- **接口链路**：① `GET /kong/ci_man/v1/tlx/{hex-id}/history?page=N&limit=20`（构建历史，**注意是 hex id**，传数字号会报 "is not a valid ObjectId"）→ ② `GET /kong/build_man/v1/task/group/{groupId}/overview?taskGroupId={groupId}&owner=&related_to_me=false&name=` 取 `data.placeholder_task_efficiency[0].tasks[0].build_id` → ③ 报告页 `https://example.internal/#/ares/test-manage/test-task/report/case-report/?id={build_id}`。
- 构建记录包含定时任务触发与**手动/其他方式触发**的所有历史；仍在排队、任务组未生成的构建可能没有 `group_id`（显示"无 group_id"，属正常）。

### 7.1 失败构建日志判别（三场景）

```bash
node scripts/crh-env-manage.mjs builds --pipeline <hex-id|数字号> --log [--status fail] [--tail 100]
node scripts/crh-env-manage.mjs buildlog <build_id> [--tail 100] [--save out.txt]  # 按 build_id 直接拉构建日志
node scripts/crh-env-manage.mjs run <hex-id|数字号> [--catelog X] [--case-branch B] [--tlx-branch B] [--case-filter F] [--arch A] [--dry-run]  # 手动触发
```

`buildlog` 按真实 build_id（如 `CRH_FUNC_TestClaw_New_38145`，从 `builds` 列表或 overview `tasks[0].build_id` 取）直接拉取该构建的 Jenkins Console 日志。

`run` 手动触发：`POST /kong/ci_man/v1/api/cicd/pipelines/{数字pid}/start`（body：`git_url` + `git_branch` + `variables[]`）。变量 id/default 自动从 config `variables` + `build_info` 取（catelog/case_filter/case_branch/tlx_branch/arch），可用 `--catelog`、`--case-branch`（=testclaw_hci 分支）等覆盖；`--dry-run` 只打印请求体不提交。**触发前会真实在对应环境跑用例，需确认**；返回 `data` 为新任务/构建 id（如 14077702）。

对最近一条（或 `--status` 指定状态）构建自动做三场景判别并拉日志。**判据是"有没有真实 `build_id`"，不是 `progress`**——`prepare_test_code` 卡住但 overview 里已有真实 build_id（如 `CRH_FUNC_TestClaw_New_38145`）时，构建日志照样能拉，必须拉日志看根因，不能只看 progress 就下结论：

- **场景 A：无真实 build_id → 测试任务未创建成功**。overview 任务里没有 `build_id`（任务组内无 task 或 `case_number=null/0`），`get_build_log` 拉不到。常见原因：`testclaw_product_branch` 分支未推送/不存在、执行机标签无可用节点、环境申请失败。
- **场景 B：有真实 build_id 但无用例（`case_ids` 空）→ 准备/构建用例阶段失败，直接拉构建日志看根因**。自动调 `get_build_log` 拉 **Jenkins Console 全文**，剥 ANSI 后打印关键报错行 + 尾部，真实错误直接现形（范例：`uv pip install` 报 `error: Distribution not found at: file:///.../test-models` →「下载依赖失败」，系 testclaw-hci 分支 pyproject.toml 引用了同级 `test-models` 目录而 CRH 只 clone 了 testclaw/testclaw-hci）。
- **场景 C：有 build_id 且有用例（`case_ids` 非空）→ 直接看用例失败原因**。`group/cases` 返回用例列表，对失败用例（`test_result` 含 `fail`/`auto_failed`）逐个调 `spy_man case/log` 拉取用例日志全文，可看到具体报错（如环境缺失端口组 `NotExistResourceException`、SSH 步骤失败等）。

**接口链路（日志）**：
- **拉构建日志（Jenkins Console 全文，场景 B 主接口）**：`GET /kong/build_man/v1/task/get_build_log/{build_id}?start=0&limit=10485760` → `data.console_log` 为带 ANSI 的 Jenkins console 全文（strip `\x1b[8m...\x1b[0m` secret 块与颜色序列后阅读），另有 `data.build_result`/`task_status`/`count`。
- 反查用例：`POST /kong/build_man/v1/task/group/cases`，body=`{object_id: buildId, case_base_info:{id_list:[],layer_list:[],level_list:[],tag:[],x_feature:[]}, type:'features'}` → `data[]` 各含 `case_id`/`case_report_id`(或 `case_uuid`)/`test_result`/`test_result_detail`。
- 拉用例日志：`GET /kong/spy_man/data/case/log?build_id={buildId}&case_id={caseId}&case_uuid={caseReportId}` → `data` 为日志全文。
- overview 任务阶段：`GET /kong/build_man/v1/task/group/{groupId}/overview` → `placeholder_task_efficiency[0].tasks[0]` 含 `progress`（`prepare_test_code`/`collect_case`/`finished` 等）、`build_id`、`build_result`、`jenkins_build_url`、`data.case_ids`。
- `get_build_log` 与 `spy_man case/log` 的层级不同：前者是**构建级**（覆盖 prepare/collect 等准备阶段，场景 B 靠它定位根因），后者是**用例级**（场景 C）。

## 八、接口速查表

| 操作 | Method + Path | 关键参数/报文 |
|------|--------------|----------------|
| 产品+版本 | GET `/kong/resource_man/v1/resource/globals/trees/product_dir?need_product=true` | — |
| 路径树 | GET `/kong/ci_man/v1/tlx/tree` | `product`、`version`、`get_all=true` |
| 流水线列表 | GET `/kong/ci_man/v1/tlx/pipelines/list` | `product`、`version`、`page`、`limit`、`name`、`is_active`；path 本地过滤 |
| 查配置 | GET `/kong/ci_man/v1/tlx/pipeline/{hex-id}/config?edit=false` | `edit=true` 为编辑态(占锁) |
| 保存配置 | POST `/kong/ci_man/v1/tlx/pipeline/save` | body=`{id:hex, pipeline_config:编辑态完整对象, save_type:'save'}`（**必须三层包装**） |
| 定时任务增改删 | POST/PUT/DELETE `/kong/ci_man/v1/tlx/pipeline/{hex-id}/timed_task?type=official` | 改删后须再走 save 才落盘 |
| 取消锁 | POST `/kong/ci_man/v1/tlx/pipeline/save` | body=`{id, save_type:'cancel'}` |
| 启/禁用 | POST `/kong/ci_man/v1/api/cicd/pipelines/active` | body=`{pipeline_id:数字, is_active:true/false}` |
| 移动 | POST `/kong/ci_man/v1/tlx/pipeline/clone` | body=`{id:hex, feature:目标节点id, product, version, path, type, copy:false}` |
| 构建历史 | GET `/kong/ci_man/v1/tlx/{hex-id}/history` | `page`、`limit=20`；**hex id**；无记录报 "not a valid ObjectId" |
| 任务组详情 | GET `/kong/build_man/v1/task/group/{groupId}/overview` | `taskGroupId`、`owner`、`related_to_me`、`name`；取`tasks[0].build_id`/`progress`/`jenkins_build_url`；403=无权限 |
| 反查用例 | POST `/kong/build_man/v1/task/group/cases` | body=`{object_id:buildId, case_base_info:{...}, type:'features'}`；取 `case_id`/`case_report_id`/`test_result` |
| 拉构建日志 | GET `/kong/build_man/v1/task/get_build_log/{build_id}` | `start=0&limit=10485760`；`data.console_log` 为 Jenkins console 全文（含ANSI需剥） |
| 触发流水线 | POST `/kong/ci_man/v1/api/cicd/pipelines/{pid}/start` | body=`{git_url,git_branch,variables:[{name,id,value}]}`；返回 `data`=新任务/构建id；写操作需确认 |
| 拉用例日志 | GET `/kong/spy_man/data/case/log` | `build_id`、`case_id`、`case_uuid`(=case_report_id)；`data`为日志全文；仅用例级 |
| 令牌校验 | GET 产品目录接口 | 200 + `code===200` 有效 |

## 九、常见错误与注意事项

- **`pipeline_id`(数字) 与 `id`(hex) 混用**：启禁用传 hex 会操作到错误流水线；路径/配置类接口传数字号会 404。一律从列表/配置响应取对应字段。
- **编辑锁**：`edit=true` 占用锁，`/pipeline/save` 提交后**不会自动释放**，必须再 POST `{id, save_type:'cancel'}`；否则他人/后续 `edit=true` 会报"正在编辑，被其他人占用"。
- **`edit=false` vs `edit=true`**：只有 `edit=false`（已保存态）的任务 `id` 可用于按任务修改；`edit=true` 返回的是草稿 id，用于任务级改时会报 `list indices must be integers..., NoneType`。
- **`save` 报文必须三层包装（高频坑）**：`{id, pipeline_config:{...}, save_type:'save'}`。
  - 平铺编辑态对象 → `保存失败：'NoneType' object has no attribute 'name'`（**即使不做任何修改也复现**，因此不要误判为 task 缺 `command`）。
  - 缺 `save_type` → HTTP 400 `'save_type' is a required property`。
- **`timed_task` 增删改不会自动落盘**：接口返回"添加成功，点击保存后生效！"后必须 `pipeline/save`；仅 `cancel` 解锁会丢弃改动（编辑态条数回落）。改完用 `config?edit=false` 复核。
- **task 缺 `command`**：部分已保存 task 无 `command` 字段，**任务级**操作会报 `'NoneType' object has no attribute 'get'`，需给 task 补 `command` 空对象（与 save 的 `name` 报错无关）。
- **`stages[].task` 是嵌套两层数组**（`stages[0].task[0][0]` 才是任务对象），遍历时要用 `Array.isArray` 展开。
- **路径类接口响应慢/瞬时失败**：CRH 偶发 5xx/超时属瞬时，重试即可；"流水线被禁用或被删除"/"没有权限"是永久错误，需先启用流水线或核对令牌。
