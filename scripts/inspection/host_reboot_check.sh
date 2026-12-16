#!/bin/bash
#============================================================
# 主机重启检查巡检项
#
# 用法: ./host_reboot_check.sh <env_ip> <password>
#
# 输出: JSON 格式到 stdout（进度信息一律走 stderr，否则调用方 JSON.parse 会失败）
#============================================================

ENV_IP="$1"
PASSWORD="$2"

SCRIPT_CODE="host_reboot_check"

echo "[${SCRIPT_CODE}] 开始检查主机重启状态..." >&2

# 检查参数
if [ -z "$ENV_IP" ]; then
    echo "{\"code\":\"${SCRIPT_CODE}\",\"count\":0,\"summary\":\"参数错误：缺少环境IP\"}"
    exit 1
fi

# 通过 SSH 执行 uptime 命令
# root 口令 = 平台传入的前台口令 + 产品口令后缀。后缀不在脚本内硬编码：
# 优先取环境变量 HCI_SSH_PASSWORD_SUFFIX，其次读 config/products.yaml 里各产品共用的
# password_suffix；都取不到时按无后缀执行（不做静默拼接）。
SUFFIX="${HCI_SSH_PASSWORD_SUFFIX:-}"
if [ -z "$SUFFIX" ]; then
    _OPS_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
    if [ -f "$_OPS_ROOT/config/products.yaml" ]; then
        SUFFIX=$(grep -m1 '^[[:space:]]*password_suffix:' "$_OPS_ROOT/config/products.yaml" \
            | sed 's/.*password_suffix: *//' | tr -d '"' | tr -d "'" \
            | sed 's/[[:space:]]*#.*$//' | xargs)
    fi
fi
SSH_PASSWORD="${PASSWORD}${SUFFIX}"

# 执行 uptime 并解析结果
# 格式示例: 17:17:06 up 90 days,  7:46,  2 users,  load average: 18.20, 19.07, 20.12
UPINFO=$(sshpass -p "$SSH_PASSWORD" ssh -o StrictHostKeyChecking=no -o ConnectTimeout=10 root@"$ENV_IP" "uptime" 2>/dev/null)

if [ $? -ne 0 ] || [ -z "$UPINFO" ]; then
    echo "{\"code\":\"${SCRIPT_CODE}\",\"count\":0,\"summary\":\"SSH连接失败或命令执行失败\",\"details\":{\"error\":\"无法连接到主机 ${ENV_IP}\"}}"
    exit 1
fi

echo "[${SCRIPT_CODE}] uptime 输出: ${UPINFO}" >&2

# 解析 uptime 天数
# 匹配 "up XX days" 或 "up XX day"
DAYS=$(echo "$UPINFO" | grep -oP 'up\s+\d+\s+day' | grep -oP '\d+' | head -1)

# 如果没有匹配到 days，可能格式是 "up 1:15" 或 "up 5 min"
if [ -z "$DAYS" ]; then
    # 检查是否是分钟格式 "up x min" 或 "up x mins"
    MINS=$(echo "$UPINFO" | grep -oP 'up\s+\d+\s+min' | grep -oP '\d+' | head -1)
    if [ -n "$MINS" ]; then
        DAYS=0
        echo "[${SCRIPT_CODE}] 主机运行时间不足1天（${MINS}分钟）" >&2
    else
        # 检查小时格式 "up 1:15"
        HOURS=$(echo "$UPINFO" | grep -oP 'up\s+\d+:\d+' | grep -oP '\d+' | head -1)
        if [ -n "$HOURS" ]; then
            DAYS=0
            echo "[${SCRIPT_CODE}] 主机运行时间不足1天（约${HOURS}小时）" >&2
        else
            DAYS=-1
            echo "[${SCRIPT_CODE}] 无法解析运行时间" >&2
        fi
    fi
fi

echo "[${SCRIPT_CODE}] 解析的天数: ${DAYS}" >&2

# 判断是否发生重启
# 如果 DAYS <= 1，认为昨天或今天发生了重启
if [ "$DAYS" -le 1 ] 2>/dev/null; then
    COUNT=1
    if [ "$DAYS" -eq 0 ]; then
        SUMMARY="主机今天发生重启（运行时间不足1天）"
    else
        SUMMARY="主机昨天发生重启（运行${DAYS}天）"
    fi
else
    COUNT=0
    SUMMARY="主机运行正常（已运行${DAYS}天）"
fi

# 输出 JSON 结果
cat <<EOF
{
  "code": "${SCRIPT_CODE}",
  "count": ${COUNT},
  "summary": "${SUMMARY}",
  "details": {
    "uptime_info": "${UPINFO}",
    "days": ${DAYS},
    "env_ip": "${ENV_IP}",
    "reboot_detected": $([ "$COUNT" -eq 1 ] && echo "true" || echo "false")
  }
}
EOF