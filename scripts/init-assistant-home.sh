#!/bin/bash
# 初始化平台内置助手家目录（幂等，每次启动可跑）
set -e

REPO=/root/workspace/dfx-ops-console
ASSISTANT_HOME=/var/lib/dfx-ops-console/assistant

mkdir -p "$ASSISTANT_HOME/.claude"
mkdir -p "$ASSISTANT_HOME/.costrict/share"

# 1. instructions + 权限配置：从仓库拷贝（启动时自动覆盖）
cp -f "$REPO/Service/assistant/CLAUDE.md" "$ASSISTANT_HOME/.claude/CLAUDE.md"
cp -f "$REPO/Service/assistant/settings.json" "$ASSISTANT_HOME/.claude/settings.json"

# 2. skills：软链到项目级 skills（跟 git 走）
ln -sfn "$REPO/.claude/skills" "$ASSISTANT_HOME/.claude/skills"

# 3. auth.json：软链到主账号 csc 登录态
if [ -f /root/.costrict/share/auth.json ]; then
    ln -sfn /root/.costrict/share/auth.json "$ASSISTANT_HOME/.costrict/share/auth.json"
fi

echo "[init-assistant-home] 完成: $ASSISTANT_HOME"
