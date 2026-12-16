# 环境运维：「AI运维」页签改名 + 高级选项适配 ACG

- 时间：2026-11-26 15:30
- 范围：仅测试环境 `10.84.48.204:/root/workspace/ops-platform-v2`（服务 `ops-platform-v2-test`）
- 未触碰：生产 `ops-platform-old-18080`、`Web_UI/console-assets/`（未重建）
- 备份：`/root/backups/aiops-tab-20261126_1530/files.tar.gz`（6 个文件改动前原件）+ `md5-before.txt`

## 需求

1. 环境运维里「AI运维历史」页签改名为「AI运维」。
2. 「高级选项」适配 ACG：输入项为 SSH端口 / SSH用户 / SSH密码 / 前台用户 / 前台密码，
   且优先从环境管理登记值自动填充。
3. 去掉「环境类型」下拉，产品改为读当前产品配置。

## 改动

| 文件 | 改动 |
| --- | --- |
| `Web_UI/pages/ops.js` | 页签文案「AI运维历史」→「AI运维」（含 active 匹配与注释）；新增 `findOpsEnvRecord` / `opsCurrentProduct` / `opsEnvProduct`；占位符渲染改读 5 个字段；`filterTestclawOptionsByEnv` 改为按环境登记值预填 5 项；下发前校验前台密码，ACG 额外校验 SSH 密码；环境下拉的产品标签改用 `platform_product_code` |
| `Web_UI/app.html` | 高级选项：删「环境类型」下拉，拆出「SSH密码」「前台密码」；页签文案与注释同步改名；`pages/ops.js` 版本号 `20261126t` → `20261126-aiops1` |
| `Service/dfx_platform/ops.js` | `/api/ops/environments` 恢复回传 `collect_password` / `acg_password`（按用户明确选择）；`ssh_user` / `ssh_port` 在硬件库取不到时回落到 `env_info` 登记值（以前被空值覆盖） |
| `tests/api/inspection_prompt.test.js` | 去掉 `ops-ai-type-select` 假 DOM；vm 沙箱补注入 3 个新 helper |
| `tests/e2e/platform-product-shell.spec.js` | 按钮名断言 `AI运维历史` → `AI运维` |
| `docs/platform-integration.md` | 页面路径「环境运维 → AI运维历史」→「环境运维 → AI运维」 |

## 产品口径（去环境类型后）

- 产品一律取 `env_info.platform_product_code`；环境记录缺失时读 `PlatformProduct.current()`。
  环境下拉本身已按当前产品过滤（hci 56 / scp 14 / acg 9），两处口径不会打架。
- ACG：前台用户 ← `acg_username`，前台密码 ← `acg_password`，SSH 用户/端口 ← `ssh_user` / `ssh_port`，
  SSH 密码 ← `collect_password`；SSH 密码与前台密码互不派生。
- HCI/SCP：前台密码 ← 硬件库 `node_password`；SSH 密码留空时按老规则自动补 `sangfornetwork`，
  行为与改动前一致（实测 9 位前台密码 → 23 位 SSH 密码，带后缀）。
- 手改优先：两个密码框用 dirty 标记，端口/用户用"仍是默认值"判断，用户改过就不再被覆盖。

## 验证

- `node --check`：`Web_UI/pages/ops.js`、`Service/dfx_platform/ops.js`、两个测试文件全部通过。
- `jest tests/api/inspection_prompt.test.js`：40 项，8 失败 32 通过 —— **与改动前逐条同名**，
  8 项失败均为既有问题（测试文件被 11-26 脱敏污染成 `<REDACTED>`、会话名断言写死 `10.103.180.40`），
  本次未新增失败、也未顺手修。
- `jest tests/api/ops.test.js`：39 项，5 失败 34 通过，全部为既有失败，同类原因：
  `csc_cloud_password` 期望 `p79579` 实际 `<REDACTED>`（脱敏污染测试夹具）、
  会话名断言写死 `10.84.6.244`。本次改到的 `/api/ops/environments` 用例单独跑
  `-t environments` → 1 passed。`ops_chip_column` / `ops_ai_channel` / `ops_status_label` 三个套件全 PASS。
- 注：会话进行到一半时 `node_modules/.bin/jest` 消失（他人并发 npm 操作），`npx jest` 失效，
  后续改用 `node node_modules/jest/bin/jest.js --forceExit` 复跑，结论按上面两套超集记录。
- Playwright（服务器本机 `http://127.0.0.1/test/?platform_product=…`，1440×900）：
  - ACG：页签 `[运维总览, AI运维, 运维配置]`，无 `AI运维历史`；高级选项 5 项齐全且「环境类型」为 0；
    选 `200.201.11.235` 后预填 SSH端口 22 / SSH用户 root / SSH密码 11 字符 / 前台用户 admin / 前台密码 57 字符；
    渲染结果 `product=ACG`、SSH 密码不带后缀；控制台错误 0。
  - HCI：预填 SSH端口 22 / SSH用户 root / SSH密码 空 / 前台用户 admin / 前台密码 9 字符；
    渲染 `product=HCI`、SSH 密码 23 字符且带后缀；控制台错误 0。
- `/api/ops/environments`：ACG 行已含 `ssh_user`(root) / `ssh_port`(22) / `acg_username` / `acg_password` / `collect_password`；
  HCI 行 `node_password` 正常；产品隔离仍是 56/14/9。

## ⚠️ 发现（未改，需用户决策）

1. **导入的 9 个 ACG 环境 `acg_password` 存的是 AES-GCM 密文**，形如 `v1:<iv>:<tag>:<ct>`
   （parts 长度 2/16/24/12~16），不是明文；`collect_password` 是 11 位明文。
   后果：本次「前台密码」自动填充会把这段密文填进去，AI 与 ACG 升级执行器都会拿它登录失败
   （`platform-upgrade/batches.js:154` 同样是直取 `acg_password`）。
   服务进程没有 `OPS_SECRET_KEY`，接口无法自行解密。修法二选一：
   - 用 `scripts/import_acg_environments.js` 重跑一次，`--file` 里 `acg_password` 放明文；或
   - 给服务配置 `OPS_SECRET_KEY`，在 `/api/ops/environments` 返回前解密。
2. **SSH端口目前不参与下发**：提示词模板没有 `{{ssh_port}}`，后端 `renderEnvPlaceholders` 也不支持，
   所以该输入框只做预填与展示。要让 AI 知道非 22 端口，需前后端同时加占位符（本次未做，避免扩大范围）。
3. 「环境类型」删掉后，`Web_UI/css/pages.css` 里 `#ops-aicheck-form-panel .tf-type{width:100px}`
   已成死样式；该文件同时被别人改动中，未动。
4. `docs/api/testclaw.md`、`Web_UI/pages/testclaw-detail.js` 注释里仍写「AI运维历史」，纯文字引用，未动。
5. 验证期间发现 `testclaw_results_new` 有两条 `manual` 待处理记录（id 6263 `14:38:04`、id 6264 `15:28:56`，
   都是 `10.103.243.100`）。查询页面域名/凭据形态可见 6264 产生于并发方在 ACG 产品下的页面点击（产品标签已是 ACG、
   提示词无 `sangfornetwork` 后缀），6263 更早。两条都不是本次改动触发的，未删除，留待产生方自行清理（4h 后自动转 timeout）。
6. 本次提交时另有并发改动落在同一棵树（`env_info.env_category` 迁移、`environments.js`、`pages.css`、`app.html` 的
   ACG「类型」下拉）。`app.html` 在 15:28:35 被对方整份写入，把本次一条占位符文案回滚过；已按当前内容重新打补丁
   （`placeholder="留空则自动补后缀"`），双方改动现均完整。

## 回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/aiops-tab-20261126_1530/files.tar.gz
systemctl restart ops-platform-v2-test
systemctl is-active ops-platform-v2-test
```
