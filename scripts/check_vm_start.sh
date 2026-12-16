#!/bin/bash
# 检查虚拟机启动失败原因
# 在目标节点执行，输出qm start命令失败的相关日志

echo "=== 检查虚拟机启动失败原因 ==="
echo "执行时间: $(date)"
echo "当前节点: $(hostname)"
echo ""

echo "--- 检查 sfvt_vtpdaemon 日志 ---"
zgrep  "safe_run_cmd qm start failed" /sf/log/*/vt/sfvt_vtpdaemon.log* 2>/dev/null | tail -20

echo ""
echo "--- 检查最近的 qm start 错误 ---"
dmesg | grep -i "qm start" 2>/dev/null | tail -10

echo ""
echo "=== 检查完成 ==="