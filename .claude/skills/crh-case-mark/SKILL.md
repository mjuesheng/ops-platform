---
name: crh-case-mark
description: 对 CRH 平台用例进行标记分类（测试结果、失败原因、处理结果），支持单条/按失败原因批量标记并同步到 CRH。用于失败原因聚合分析、批量标注、单条用例分类。
---

# CRH 用例标记分类

通过 dfx-ops-console API 对失败用例进行标记分类，自动同步到 CRH 平台。
支持按失败原因聚合分析 + 批量标注，以及单条用例分类。

## 工作流：按失败原因批量标注

### 1. 按失败原因聚合查询（支持关键词搜索）

```bash
# 搜索包含 "KeyError" 的失败原因，按次数倒序
curl "http://example.internal/api/failures/grouped-by-reason?keyword=KeyError&limit=50"

# 指定流水线内聚合
curl "http://example.internal/api/failures/grouped-by-reason?pipeline_id=6a2935cb26b2389826e101b6&limit=50"

# 只看次数≥10 的失败原因
curl "http://example.internal/api/failures/grouped-by-reason?min_count=10&limit=200"
```

返回示例：

```json
{
  "data": [
    {
      "failure_reason": "KeyError: 'host'",
      "fail_count": 120,
      "pipeline_count": 3,
      "unhandled_count": 120
    }
  ],
  "total": 1
}
```

字段说明：
- `fail_count` — 该失败原因累计失败次数
- `pipeline_count` — 涉及多少条流水线
- `unhandled_count` — 其中尚未处理（handle_result 为 unhandle 或 NULL）的记录数

### 2. 对该失败原因批量标注

```bash
curl -X POST "http://example.internal/api/failures/batch-mark" \
  -H "Content-Type: application/json" \
  -d '{
    "failure_reason": "KeyError: '\''host'\''",
    "test_result": "auto_failed",
    "test_result_detail": {
      "failed_reason": "automation_issues",
      "failed_reason_detail": {
        "product_bug": [],
        "lack_env": [],
        "infrastructure": [],
        "product_changes": [],
        "automation_issues": ["lack_exception"],
        "case_errors": [],
        "hardware_errors": [],
        "other": []
      },
      "blocked_reason": "",
      "blocked_reason_detail": ""
    },
    "handle_result": "handling",
    "result_desc": "批量标注：自动化问题-缺少异常",
    "updater": "dfx-ops-console"
  }'
```

可选参数：
- `pipeline_id` — 只标注该流水线下匹配的记录（不传则跨所有流水线）

返回：

```json
{
  "success": true,
  "updated": 120,
  "ids": [35650, 35651, ...]
}
```

平台侧同步更新 `test_result/test_result_detail/handle_result/result_desc/failure_type/process_status`，并异步遍历所有 `case_duplicate_id`（fallback 用 `case_id`）批量同步到 CRH。

### 3. 验证

查询批量标注后剩余未处理数：

```bash
curl "http://example.internal/api/failures/grouped-by-reason?keyword=KeyError"
# unhandled_count 应为 0
```

---

## 工作流：单条用例分类

```bash
# 查询失败用例列表
curl "http://example.internal/api/failures/all?limit=10000"

# 标记单条
curl -X PUT "http://example.internal/api/failures/{id}" \
  -H "Content-Type: application/json" \
  -d '{
    "test_result": "auto_failed",
    "test_result_detail": {
      "failed_reason": "automation_issues",
      "failed_reason_detail": {
        "product_bug": [],
        "lack_env": [],
        "infrastructure": [],
        "product_changes": [],
        "automation_issues": ["lack_exception"],
        "case_errors": [],
        "hardware_errors": [],
        "other": []
      },
      "blocked_reason": "",
      "blocked_reason_detail": ""
    },
    "handle_result": "handling",
    "result_desc": "备注内容"
  }'
```

单条标注会同步更新同聚合组（同 pipeline_id + real_case_name + failure_reason）的其他 case_failure 记录，并批量同步所有 case_duplicate_id 到 CRH。

---

## 枚举值参考

### test_result

| 值 | 含义 |
|---|---|
| auto_successed | 自动化成功 |
| auto_failed | 自动化失败 |
| unexecuted | 未执行 |
| running | 执行中 |
| block | 阻塞 |
| debug_successed | 调试成功 |

### failed_reason（test_result=auto_failed 时必填）

| 值 | 含义 | 子选项 |
|---|---|---|
| product_bug | 产品bug | BugID 列表 (数组) |
| product_changes | 产品变更 | demand_change/ui_change/api_change/dev_change |
| lack_env | 缺少环境 | 30+ 环境子选项 |
| infrastructure | 基础设施 | auto_frame/pipeline_frame/auto_factory/machine_room_malfunction/gitlab/other |
| test_design | 测试设计 | 无子选项 |
| env_malfunction | 环境故障 | case_errors + hardware_errors + other |
| automation_issues | 自动化问题 | ui_wait/lack_exception/execution_node_does_not_match/business_timeout/control_env_for_not_env/code_for_debug/not_adapted_to_arm_and_c86/not_adapted_to_low_latency/not_adapted_to_english_and_international/other |

### blocked_reason（test_result=block 时必填）

| 值 | 含义 |
|---|---|
| product_bug | 产品bug |
| lack_env | 缺少环境 |
| infrastructure | 基础设施 |
| lack_tool | 缺少工具 |
| undelivered | 未交付 |
| test_design | 测试设计 |
| auto_incomplete | 自动化未完成 |
| other | 其他 |

### handle_result（test_result=auto_failed 时必填）

| 值 | 含义 |
|---|---|
| handling | 处理中 |
| waiting_bug_to_fixed | 等待bug解决 |
| waiting_resource | 等待资源 |
| waiting_others_to_fixed | 等待他人解决 |
| rerun_for_local | 本地重跑中 |
| rerun_for_ci | CI重跑中 |
| unmodified_and_local_rerun_passed | 未修改&本地重跑通过 |
| unmodified_and_ci_rerun_passed | 未修改&CI重跑通过 |
| modified_and_local_rerun_passed | 修改&本地重跑通过 |
| modified_and_ci_rerun_passed | 修改&CI重跑通过 |
| manual_passed | 人工执行通过 |
| delete_case | 删除用例 |
| waiting_modify | 等待测试设计修改 |

完整子选项结构通过 `GET /api/failures/crh-options` 获取。

## 注意

- 标记保存后自动异步同步到 CRH（PUT /task/{case_duplicate_id}/test_result）
- 同步构建（sync-builds）时会从 CRH 回填标记到平台
- 旧字段 failure_type/process_status 自动从新字段推导，保持兼容
- case_duplicate_id 为空时用 case_id 作为 fallback（case_id 本身即 CRH 用例副本 ID）
