#!/bin/bash
# 挂载 Windows 共享目录到本地
# 用法: mount_upgrade_pkg.sh [debug]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OPS_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# 读取配置
CONFIG_FILE="$OPS_ROOT/config/upgrade.yaml"
if [ ! -f "$CONFIG_FILE" ]; then
    echo "[挂载] 配置文件不存在: $CONFIG_FILE"
    exit 0
fi

# 解析 YAML（简单读取）
UNC_PATH=$(grep "unc_path:" "$CONFIG_FILE" | head -1 | sed 's/.*unc_path: *//' | tr -d '"' | tr -d "'" | xargs)
MOUNT_PATH=$(grep "mount_path:" "$CONFIG_FILE" | head -1 | sed 's/.*mount_path: *//' | tr -d '"' | tr -d "'" | xargs)
USERNAME=$(grep "username:" "$CONFIG_FILE" | head -1 | sed 's/.*username: *//' | tr -d '"' | tr -d "'" | xargs)
PASSWORD=$(grep "password:" "$CONFIG_FILE" | head -1 | sed 's/.*password: *//' | tr -d '"' | tr -d "'" | xargs)

if [ -z "$UNC_PATH" ] || [ -z "$MOUNT_PATH" ]; then
    echo "[挂载] 配置缺失 unc_path 或 mount_path"
    exit 1
fi

# 检查是否已挂载
if mountpoint -q "$MOUNT_PATH" 2>/dev/null; then
    echo "[挂载] 已挂载: $MOUNT_PATH"
    exit 0
fi

# 确保挂载点目录存在
if [ ! -d "$MOUNT_PATH" ]; then
    mkdir -p "$MOUNT_PATH"
    echo "[挂载] 创建挂载点: $MOUNT_PATH"
fi

# 执行挂载
if [ -n "$USERNAME" ]; then
    mount.cifs "$UNC_PATH" "$MOUNT_PATH" -o "username=$USERNAME,password=$PASSWORD,iocharset=utf8" 2>&1
else
    mount.cifs "$UNC_PATH" "$MOUNT_PATH" -o "iocharset=utf8" 2>&1
fi

if [ $? -eq 0 ]; then
    echo "[挂载] 挂载成功: $MOUNT_PATH <- $UNC_PATH"
else
    echo "[挂载] 挂载失败，可能已挂载或网络不可达"
    exit 0
fi