# ACG 环境管理：口令明文显示 + 必填标识不再换行 + 新增「前端密码」

- 时间：2026-11-26 16:15
- 范围：仅测试环境 `10.84.48.204:/root/workspace/ops-platform-v2`（服务 `ops-platform-v2-test`）
- 未触碰：生产 `ops-platform-old-18080`、`Web_UI/console-assets/`（未重建）、`Web_UI/css/*`
- 备份：`/root/backups/acg-pwd-20261126_1605/`（前端两文件）、
  `/root/backups/acg-front-pwd-20261126_1610/`（`files.tar.gz` + `env_info` 数据 `env_info-rows.sql.gz`，`gzip -t` 通过）

## 需求

1. ACG 环境管理页，所有密码不隐藏，直接显示出来。
2. 顺便优化编辑环境页排版：控件对齐、必填标识放在文字后面且不换行。
3. ACG 环境信息新增「前端密码」，默认 `Admin@123`，在编辑页展示。

## 改动

| 文件 | 改动 |
| --- | --- |
| `Web_UI/app.html` | ACG 弹窗两个口令框 `type=password` → `type=text`（`autocomplete=off`）；三个必填标签把「文字 + 星号」包进 `white-space:nowrap` 的 span；新增 `<input id="acg-front-password">` |
| `Web_UI/pages/environments.js` | `openAcgEditModal` 回填 `collect_password` / `acg_password` / `front_password`；`openAcgOnboardModal` 前端密码默认 `Admin@123`；`submitAcgOnboard` 提交 `front_password`；编辑提示文案改为「密码已填入当前登记值；清空后保存表示不修改」 |
| `Service/dfx_platform/env.js` | `/api/envs` 对 ACG 行保留三条口令（其它产品、以及 `/api/environments` 仍剥离，`publicEnvRow` 增加 `front_password`）；ACG 接入插入与编辑更新支持 `front_password`，空值兜底 `Admin@123` |
| `database/migrations/20261126_161500_env_info_front_password.sql` | 新增 `env_info.front_password varchar(256)`（`AFTER acg_password`）；ACG 行按 `Admin@123` 补齐 |

## 排版修正依据（实测，不是目测）

`.acg-form > label` 是 `display:grid`，标签里的「文字」「必填星号 span」「input」各自成为独立网格行：

- 修前：`集群 IP *` 的星号落在第二行，其 input 顶边 445、`XASSOS 密码` 538，而同排其它 input 是 434 / 526（差 11~12px）。
- 修后：星号与文字同一行（`starInlineWithText: true`），同排 input 顶边一致（364/434/503/572/641），五排无错位。
- 只改 `app.html` 的标记，没动 `Web_UI/css/pages.css`（并发方正在改该文件）。

## 数据库

- 迁移已由 `node database/migrate.js --env=prod` 执行：`[执行] 20261126_161500_env_info_front_password.sql`，1 个新迁移、159 个跳过，`migration_lock` 现有 160 条。
- 回填结果：ACG 9 条 `front_password='Admin@123'`；`hci` 56 条、`scp` 14 条该列均为 NULL（未写入）。

## 验证

- `node --check`：`env.js`、`environments.js` 通过。
- 接口：
  - `GET /api/envs`（acg）→ `front_password` / `acg_password` / `collect_password` 均在；
  - `GET /api/environments`（acg）→ 三条口令均不返回（边界未扩大）；
  - `POST /api/environments/acg` 不带 `front_password` → 落库 `Admin@123`；
  - `PATCH /api/environments/acg/:envKey` 改 `front_password` → 落库生效；
  - 冒烟环境 `acg-smoke-front` 已删除，产品分布恢复 ACG 9 / HCI 56 / SCP 14。
- 浏览器（Playwright，1440×1000，ACG 产品）：
  - 编辑弹窗：`前端密码` 存在、`type=text`、值 `Admin@123`，与「XASSOS 账号 / XASSOS 密码」同一排；三个口令全部明文可见。
  - 新建弹窗：`前端密码` 默认 `Admin@123`、非必填。
  - 控制台错误 0。

## ⚠️ 仍需决策（沿用上一轮结论）

1. 导入的 9 个 ACG 环境里，7 个 `acg_password` 仍是 `v1:iv:tag:ct` 密文（`10.103.243.100`、`10.103.243.105` 现在是 10 位明文），
   编辑页会把这串密文当口令显示；服务进程没有 `OPS_SECRET_KEY`，接口无法解密。
   修法：用 `scripts/import_acg_environments.js` 重导明文，或给服务配 `OPS_SECRET_KEY` 后解密。
2. 新增的「前端密码」目前只作为环境登记信息展示与保存，**尚未接入任何执行链路**
   （AI 巡检的「前台密码」仍取 `acg_password`，ACG 升级仍取 `acg_password`/`collect_password`）。
   要让它参与下发需另改，等确认。
3. ACG 弹窗现在三套口令都明文常显，任何能打开环境管理页的人都能看到；这是本次需求的有意结果。

## 回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/acg-front-pwd-20261126_1610/files.tar.gz
# 代码回滚后如需回滚数据：
# gunzip -c /root/backups/acg-front-pwd-20261126_1610/env_info-rows.sql.gz > /tmp/env_info.sql
# mysql dfx_ops_console < /tmp/env_info.sql
systemctl restart ops-platform-v2-test
```

列回滚（如需彻底删除该字段）：
```sql
ALTER TABLE `env_info` DROP COLUMN `front_password`;
DELETE FROM `migration_lock` WHERE `filename` = '20261126_161500_env_info_front_password.sql';
```
