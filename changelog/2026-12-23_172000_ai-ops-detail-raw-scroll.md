# 2026-12-23 17:20 同步生产 AI 运维详情「原始输出」不嵌套滚动修复

## 时间
2026-12-23 17:20

## 范围（文件）
- `Web_UI/css/pages.css`：`.tc-node pre` 去掉 `max-height:300px;overflow:auto` 改 `overflow:visible`；`.tc-check-cmd pre` 去掉 `max-height:180px;overflow:auto` 改 `overflow:visible`（对应生产 `913a77fb`）
- `Web_UI/app.html`：仅更新 `css/pages.css?v=` 版本号（旧 `f8fdb60b21` → 新 `6d14fa07ac`），其余行保持远端原样
- `tests/api/testclaw_detail_raw_scroll.test.js`：新增回归断言（两处 `pre` 不再带 `max-height`、为 `overflow:visible`）
- changelog：本文件

## 备份路径
- 远端：`/root/backups/ai-ops-detail-raw-scroll-20261223_172000/`（`files/` 含 `Web_UI/css/pages.css`、`Web_UI/app.html`、`MANIFEST.sha256`）

## 生产变更
无（生产仓库只读）。

## 改动
- 症状：AI 运维详情弹窗的逐节点输出 / 检查命令原本是独立滚动容器（`pre` 自带 `max-height`+`overflow:auto`），外层主列滚到底仍看不到被内层裁掉的内容。
- 修复：两处 `pre` 去掉限高并改 `overflow:visible`，输出完整流入主列的单层滚动，与生产 `913a77fb` 修复逻辑一致。

## 验证命令与结果
- 本地：`npx jest --no-coverage tests/api/testclaw_detail_raw_scroll.test.js` → 2 passed
- 远端：`node --check` 不适用（CSS）；`npx jest --no-coverage tests/api/testclaw_detail_raw_scroll.test.js` → 2 passed；`bash scripts/check_webui_anchors.sh` 全部通过；`systemctl restart ops-platform-v2-test.service` active；`/test/app.html` 200 且引用 `css/pages.css?v=6d14fa07ac`
- 远端（`/root/workspace/ops-platform-v2`）：`npx jest --no-coverage tests/api/testclaw_detail_raw_scroll.test.js` → 2 passed；`bash scripts/check_webui_anchors.sh` 全部通过；`systemctl restart ops-platform-v2-test.service` active；`/test/app.html` 200 且引用 `css/pages.css?v=6d14fa07ac`；`/test/css/pages.css?v=6d14fa07ac` 200
  - 提交：`52f9cb7 fix(ai-ops): 详情弹窗原始输出不再嵌套滚动`

## 回滚步骤
- 用 `/root/backups/ai-ops-detail-raw-scroll-20261223_172000/files/` 内原文件覆盖回 `/root/workspace/ops-platform-v2/` 对应路径，删除 `tests/api/testclaw_detail_raw_scroll.test.js`，`systemctl restart ops-platform-v2-test.service`。
