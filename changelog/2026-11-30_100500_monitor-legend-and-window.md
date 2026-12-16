# 2026-11-30 10:05 监控看板：去掉采样窗口文案 + 图例限高滚动

## 一、改动

| 文件 | 改动 |
| --- | --- |
| `frontend/src/modules/monitoring/MonitoringCenter.vue` | 删除面板下方的「采样窗口 … · 步长 N 秒 · 数据源直查，口径同「ACG 总览」」整段；连带删除只服务它的 `.monitor-window` 规则（-258 字节） |
| `frontend/src/components/RangeChart.vue` | 图例 `.chart-legend` 加 `max-height: 84px` + `overflow-y: auto` + `overscroll-behavior: contain`，自定义 8px 细滚动条（参考 Grafana 图例限高） |

`time()` 函数保留——告警中心表格仍在用（`active_at`）。
`RangeChart.vue` 全仓只有 `MonitoringCenter.vue` 引用，改动不影响其它页面。

## 二、为什么需要限高

改前图例项数不设上限，最长的一个面板有 **104 条序列**：
`scrollHeight` 实测 **1348px**，把卡片撑成一条长条，同排另一张卡被拉出大片空白。

改后：图例固定 84px（约 4 行），超出滚动；卡片高度不再随序列数增长。

实测（HCI `cluster-10.84.10.76`）：

| 面板 | 图例项 | clientHeight | scrollHeight | 是否滚动 |
| --- | --- | --- | --- | --- |
| 磁盘使用率 Top 10 | 104 | 84 | 1348 | 是 |
| 网络吞吐 | 13 | 84 | 246 | 是 |
| Top 20 进程 | 25 / 24 | 84 | 171 / 146 | 是 |
| CPU / 内存 / 负载 | 3 | 21 | 21 | 否（不溢出，正常显示） |

## 三、验证

- 「采样窗口」「步长」文案在 ACG/HCI 两个产品下均已消失。
- 10 张面板正常渲染（canvas 10/10），无 JS 报错。
- 图例溢出时 `scrollTop` 可从 0 滚到 62（内容可滚动）。
- `npm run typecheck` 通过；`npm run build` 通过。
- 产物核对：`console.css` 含 `.chart-legend[data-v-*]::-webkit-scrollbar{width:8px}`、`max-height:84px`。
- 资源版本：`console.js/css?v=20261130-lg3`。
- 注：无头 Chrome 里滚动条宽度测不出（该环境滚动条被压到 2px），真实浏览器按 CSS 渲染 8px 细滚动条。

## 四、回滚

```bash
cp /root/backups/mon-legend-20261130_094455/MonitoringCenter.vue /root/workspace/ops-platform-v2/frontend/src/modules/monitoring/
cp /root/backups/mon-legend-20261130_094455/RangeChart.vue /root/workspace/ops-platform-v2/frontend/src/components/
cp /root/backups/mon-legend-20261130_094455/app.html /root/workspace/ops-platform-v2/Web_UI/
cp -r /root/backups/mon-legend-20261130_094455/console-assets /root/workspace/ops-platform-v2/Web_UI/
systemctl restart ops-platform-v2-test
```