# Ops Platform API 文档

本文档记录所有 API 接口，供 AI 理解和调用。

## 目录索引

| 模块 | 文件 | 说明 |
|------|------|------|
| 清单 | [MANIFEST.md](./MANIFEST.md) | **接口清单（自动生成，修改代码后必须自检对比）** |
| OpenAPI 核心契约 | [openapi.json](./openapi.json) | 健康检查和流水线核心接口的机器可读契约 |
| 运维 | [ops.md](./ops.md) | 巡检、环境、统计、任务调度 |
| 测试场景 | [test-scenes.md](./test-scenes.md) | 场景管理、流水线关联 |
| DFX计划 | [test-plan.md](./test-plan.md) | 整体表格（grid）读写与规范化校验 |
| 问题管理 | [issues.md](./issues.md) | 团队 GitLab issue 聚合与同步、人员/仓库/责任田设置、同步配置、实时 issue 查询 |
| 采集 | [collect.md](./collect.md) | 日志采集配置和触发 |
| 经验库 | [experience.md](./experience.md) | 问题诊断脚本管理 |
| 监控 | [monitor.md](./monitor.md) | Prometheus 监控、进程管理 |
| 环境管理 | [env.md](./env.md) | 硬件信息、环境导入删除、GitLab集成、节点认证 |
| 资源池 | [resource-pool.md](./resource-pool.md) | 资源池查询、注册、更新、释放、删除（集成 testclaw resource-helper） |
| 流水线 | [pipeline.md](./pipeline.md) | 流水线 CRUD、同步、失败用例、配置管理 |
| 流水线配置 | [pipeline-config.md](./pipeline-config.md) | 环境流水线配置、批量操作 |
| Dashboard | [dashboard.md](./dashboard.md) | 概览、统计、趋势、执行器 |
| AI 对话 | [ai.md](./ai.md) | AI 对话、Agent 配置、Session 管理、csc 运行时绑定 |
| AI 会话 | [ai-session.md](./ai-session.md) | 运行时 AI 会话（复用 shenma cloud proxy） |
| TestClaw | [testclaw.md](./testclaw.md) | 巡检任务管理、报告推送、结果查询、状态流转 |
| 经验草案与动作 | [experience-draft.md](./experience-draft.md) | v2 报告稳定关联、反馈事件、AI 草案生成、草案/渲染/审核/发布、持久动作（P-C） |
| 产品知识维护 | [product-knowledge.md](./product-knowledge.md) | 产品白皮书知识卡独立管线 K01-K05、三类产品动作、审核门禁（P11） |
| run 生命周期与执行端 | [run-lifecycle.md](./run-lifecycle.md) | run 状态/恢复 R01-R03、回执查询 Q01、执行端登记 A11-A13/W05/W08（P-D） |
| 经验库维护 | [experience-library.md](./experience-library.md) | 经验仓库只读浏览：文件树、搜索、正文渲染、提交历史 |
| 产品知识库浏览 | [product-library.md](./product-library.md) | 只读展示经验仓库 `product/` 当前已发布知识卡：K12-K15 |
| 模型库 | [model-library.md](./model-library.md) | test-models 模型定义只读浏览：7 个模型、typed 类型、接口与 Input/Output 字段 |
| 报告 | [report.md](./report.md) | 报告 CRUD |
| 日报 | [daily-report.md](./daily-report.md) | 日报模板 CRUD、TD数据拉取、日报生成、自动邮件 |
| 周报与日报扩展 | [weekly-report.md](./weekly-report.md) | TD筛选、截图、周报生成 |
| 升级 | [upgrade.md](./upgrade.md) | HCI 升级包列表、挂起 VM 预检测 |
| 邮件 | [mail.md](./mail.md) | 邮件配置查询、邮件发送 |
| 认证与凭据 | [auth.md](./auth.md) | IDTrust 登录/登出/用户信息、GitLab Token 校验、平台凭据服务端存储（`/api/credentials`，按 provider 归档，一人多份） |

---

## 一、接口自检

### 自检命令

每次修改代码后，执行：

```bash
bash docs/api/check_apis.sh
```

或手动生成清单：

```bash
cd "$(git rev-parse --show-toplevel)"
grep -rn "router\.(get|post|put|delete|patch)(" \
  Service/dfx_platform/ Service/api_server/ \
  --include="*.js" \
  | grep -v "node_modules" \
  | sort | python3 -c "
import sys, re
for line in sys.stdin:
    m = re.search(r\"router\.(get|post|put|delete|patch)\(['\\\"](.*?)['\\\"],\",
line)
    if m:
        method = m.group(1).upper()
        path = m.group(2)
        file = line.split(':')[0].split('/')[-1]
        print(f'{method:6s} {path:55s} # {file}')
"
```

### 差异对比

对比结果与 `MANIFEST.md` 中的接口清单，发现差异后同步更新对应模块 .md 文件。

### 自检流程

Claude 必须按以下步骤自检：

1. **改代码前**：先跑自检命令，记录当前接口清单
2. **改代码后**：再跑一遍，对比差异（新增/删除/修改）
3. **同步文档**：新增/删除/修改接口 → 更新 `docs/api/` 对应模块文件
4. **同步测试用例**：新增/修改接口 → 更新 `tests/api/` 对应测试
5. **提交前确认**：接口实现与 `docs/api/` 文档完全一致

### 快速验证（提交前必做）

```bash
git diff --name-only | grep -E "^(Service/)" && echo "需要检查 docs/api/ 是否同步更新"
```

---

## 二、开发规范

### 接口变更要求

每次新增或修改接口时，必须：

1. **同步更新对应模块的 .md 文件**
2. **同步更新 `testclaw-agents/reliability_helper/skills/dfx-ops-console/api.md` 中的对应章节**
3. **同步补充或更新 `tests/api/` 下的测试用例**
4. **禁止在接口实现和文档不一致时提交代码**

### 提交前检查

```
git diff --name-only | xargs -I{} sh -c '
  case {} in
    Service/api_server/*) echo "需要更新 docs/api/" ;;
    Service/dfx_platform/*) echo "需要更新 docs/api/" ;;
    Service/export_service/*) echo "需要更新 docs/api/" ;;
  esac
'
```

---

更新时间：2026-12-29。流水线手动同步接口已采用 `job_id` 持久化任务状态，详见 [pipeline.md](./pipeline.md) 3.3.1–3.3.3。
