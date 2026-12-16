#!/bin/bash
#============================================================
# 脚本巡检项示例
#
# 用法: ./example_check.sh [参数...]
#
# 输出格式: JSON (stdout)
# {
#   "code": "检查项代码",
#   "count": 发现数量,
#   "summary": "结果摘要",
#   "details": [...]  // 可选，详细数据
# }
#
# 变量替换: 通过 script_params 传入
#   {env_ip}   - 环境IP
#   {password} - 密码
#   {start_date} - 开始日期
#   {end_date}   - 结束日期
#============================================================

# 脚本参数（通过数据库 script_params 字段传入）
ENV_IP="$1"
START_DATE="$2"
END_DATE="$3"

# 脚本代码（与数据库 inspection_item_types.code 一致）
SCRIPT_CODE="example_check"

#============================================================
# 在这里编写你的巡检逻辑
#============================================================

# 示例：检查磁盘使用率
check_disk() {
    echo "检查磁盘使用率..."

    # 实际使用时替换为真实的环境检查命令
    # 例如通过 SSH 连接到环境执行命令

    # 模拟检查结果
    DISK_ISSUES=0
    SUMMARY="磁盘使用率正常"

    # 返回 JSON 结果
    cat <<EOF
{
  "code": "${SCRIPT_CODE}",
  "count": ${DISK_ISSUES},
  "summary": "${SUMMARY}",
  "details": []
}
EOF
}

# 示例：检查后台进程
check_process() {
    echo "检查后台进程..."

    PROCESS_ISSUES=0
    SUMMARY="所有关键进程运行正常"

    cat <<EOF
{
  "code": "${SCRIPT_CODE}",
  "count": ${PROCESS_ISSUES},
  "summary": "${SUMMARY}",
  "details": []
}
EOF
}

# 示例：检查网络连通性
check_network() {
    echo "检查网络连通性..."

    NETWORK_ISSUES=0
    SUMMARY="网络连通正常"

    cat <<EOF
{
  "code": "${SCRIPT_CODE}",
  "count": ${NETWORK_ISSUES},
  "summary": "${SUMMARY}",
  "details": []
}
EOF
}

# 主函数
main() {
    echo "[${SCRIPT_CODE}] 开始巡检..."
    echo "[${SCRIPT_CODE}] 环境IP: ${ENV_IP:-未指定}"
    echo "[${SCRIPT_CODE}] 日期范围: ${START_DATE:-未指定} ~ ${END_DATE:-未指定}"

    # 选择要执行的检查（这里作为示例，可以根据参数或逻辑选择）
    check_disk
}

main "$@"