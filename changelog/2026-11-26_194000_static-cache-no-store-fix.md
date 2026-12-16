# 「服务响应很慢」定位与修复：静态资源 no-store + 自己加的 SSH 探测开销

- 时间：2026-11-26 19:40
- 范围：仅测试环境 `10.84.48.204:/root/workspace/ops-platform-v2`（服务 `ops-platform-v2-test`）
- 未触碰：生产 `ops-platform-old-18080`、`Web_UI/**`、`console-assets/**`、网关
- 备份：`/root/backups/perf-cache-20261126_1935/files.tar.gz` + `md5-before.txt`

## 结论先说

**后端接口不慢，慢在每次整页刷新都要重新下载全部前端脚本。**

| 测量点 | 结果 |
| --- | --- |
| 服务端接口（直连 18091） | `/api/envs` 19-38ms、`/api/ops/environments` 19ms、`/api/ops/overview-stats` 19ms、`/api/testclaw/results` 17ms |
| 经公网网关 | 同样 6-23ms |
| MySQL | 22 连接（20 idle），无慢查询、无锁等待 |
| 服务内存 | 116-151MB 稳定（静置 90s 不涨），fd 45、线程 11 均不变 → 无泄漏 |
| 最近 90 分钟请求 | 208 个；<300ms 197 个，300ms-1s 2 个，1-5s 9 个（都是设计上的长轮询 / 需要 SSH 的接口），无 ≥5s |
| **静态资源** | 全部 `.js/.css` 发 `no-cache, no-store, must-revalidate` → 浏览器**连副本都不存**，每次刷新整份重下 |
| 从客户端（Windows）实测 12 个大文件 | **3,101 KB / 3.3 s**（链路约 950KB/s）→ 整页 44 个 js/css 约 4.5MB ≈ 5 秒 |
| 同样 12 个文件带 ETag 回源（修复后） | **0 KB / 0.41 s**（全部 304） |

## 根因

### 1. 静态资源用 `no-store`（真正的原因）

`Service/api_server/server.js` 的 `express.static` 对所有 `.html/.js/.css` 设：

```js
res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
```

`no-store` 的语义是"不许存副本"，于是浏览器既不用内存/磁盘缓存，也不会发
`If-None-Match` 做条件请求 —— 服务端明明支持 304（ETag 校验正常），却永远走不到。
前端一次整页加载要 44 个 js/css、约 4.5MB，在客户端链路上就是 5 秒左右；
而且**每一次刷新、每一个新标签、每次 SSO 回跳都要重付一次**。

这解释了两个现象：
- 点一下/刷一下特别慢，但看接口耗时就几十毫秒；
- 页面在下载资源时，同域的 API 请求会被挤在连接里排队，感觉"整站都卡"。

### 2. 我上一轮引入的 SSH 探测开销

修知识库 token 时加的 `resolveRuntimeHome()` 每次注入/查状态都要跑 2 条 SSH
（实测 0.38s/条）。`knowledge-status`、`skill-status` 因此凭空多约 0.76s。

## 改动

| 文件 | 改动 |
| --- | --- |
| `Service/api_server/server.js` | 静态资源策略按类型拆开：`.html` 维持 `no-cache, no-store, must-revalidate`（壳页面带 `?v=` 版本号，必须实时）；`.js/.css` 改为 `no-cache`（允许存副本、每次回源用 ETag 校验）。内容没变 → 304 空响应；内容变了 → 200 新内容。**新鲜度与原来完全一致**，只是不再重复传 4MB+。 |
| `Service/dfx_platform/knowledge_inject.js` | `resolveRuntimeHome()` 增加进程内 TTL 缓存（10 分钟，按执行机 IP，只缓存成功结果；失败仍每次重试）。 |

## 验证

| 检查 | 结果 |
| --- | --- |
| 修复后响应头 | `/test/pages/ops.js` → `no-cache`；`console-assets/console.js` → `no-cache`；`css/pages.css` → `no-cache`；`/test/`（壳）仍 `no-cache, no-store, must-revalidate` |
| 条件请求 | `pages/ops.js` / `console-assets/console.js` / `css/pages.css` 带 `If-None-Match` → **304，body 0B** |
| 客户端 12 个大文件回源 | 传输 0.0 KB、耗时 **0.41s**（修复前 3,101KB / 3.3s） |
| `knowledgeInject.status()` 连测 | 第 1 次 1076ms（含 2 条 SSH 探测）→ 第 2/3 次 **353ms / 388ms**（命中缓存） |
| `node --check` 两个文件 | 通过 |
| 重启后 | `active`，`/test/` 200，四个热点接口 16-38ms，内存 116-151MB 稳定 |

## 顺带查明：确实有一个泄漏，但不是平台服务

`agent-browser` 插件的 Chromium 从 **14:32** 起跑到现在（约 5 小时），
其中一个 renderer 常驻 **20.6% CPU / 830MB RSS**，启动它的进程早已退出
（PPID=1，孤儿进程，`--user-data-dir=/tmp/agent-browser-chrome-ae393525-…`）。

- **不是**平台服务拉的，也**不是** ACG 升级执行器的浏览器（那个用 Playwright 默认配置）；
- 不影响接口响应（机器 load 0.8，多核），但白烧一个核 + 830MB；
- 未擅自清理（可能是别人/其它 agent 的自动化）。

## 回滚

```bash
cd /root/workspace/ops-platform-v2
tar -xzf /root/backups/perf-cache-20261126_1935/files.tar.gz
systemctl restart ops-platform-v2-test
```

## 已知边界

- 只把 `.js/.css` 改成可缓存；`app.html` 仍 `no-store`，所以壳页面每次都会重下
  （163KB，压缩后约 30KB），这是有意保留的。
- 没有引入长缓存（`max-age=31536000, immutable`）。虽然页面普遍用 `?v=` 版本号，
  但今天已发生过多次 `app.html` 被整份覆盖导致版本号回退的事故，长缓存会把
  这类问题放大成"用户看不到修复"，所以只做"回源校验"这一档。
- 想再快需要动打包/HTTP2（当前 44 个独立 js 请求），属前端构建范围，未做。
