#!/bin/bash
# Core文件检查脚本
# 检查环境中的core文件，标记是否被忽略和是否已采集

# 参数: $1=开始日期 $2=结束日期 $3=采集记录JSON(可选)
# 采集记录格式: {"app_cores": {"hostname": ["file1", "file2"]}, "kernel_cores": {...}}

START_DATE="${1:-}"
END_DATE="${2:-}"
COLLECT_RECORD="${3:-}"

# 忽略规则(与collect.yaml中的core_ignore_patterns保持一致)
IGNORE_PATTERNS=(
    "/sf/data/local/dump/"
    "/sf/data/local/kdump/"
    "/sf/log/kdump/"
)

# 临时文件
TEMP_FILE="/tmp/core_check_result_$$.txt"
trap "rm -f $TEMP_FILE" EXIT

# 检查core文件位置
CORE_LOCATIONS=(
    "/sf/data/local/dump/"
    "/sf/data/local/kdump/"
    "/sf/log/kdump/"
)

echo "=== Core文件检查 ===" > "$TEMP_FILE"
echo "检查日期范围: ${START_DATE} ~ ${END_DATE}" >> "$TEMP_FILE"
echo "" >> "$TEMP_FILE"

total_cores=0
ignored_cores=0
collected_cores=0
uncollected_cores=0

# 解析采集记录中的已采集文件
declare -A collected_files
if [ -n "$COLLECT_RECORD" ]; then
    echo "已采集的Core文件:" >> "$TEMP_FILE"
    # 简单解析JSON (假设格式是 {"app_cores": {"hostname": ["file1", "file2"]}})
    echo "$COLLECT_RECORD" | grep -oE '"[^"]+\.(core|dump)"' | sed 's/"//g' | while read file; do
        collected_files["$file"]=1
        echo "  - $file [已采集]" >> "$TEMP_FILE"
    done
    echo "" >> "$TEMP_FILE"
fi

echo "发现的Core文件:" >> "$TEMP_FILE"

# 查找所有core文件
for loc in "${CORE_LOCATIONS[@]}"; do
    if [ -d "$loc" ]; then
        # 查找core文件（文件名以core-开头或后缀为.core/.dump）
        find "$loc" -name "core-*" -o -name "*.core" -o -name "*.dump" 2>/dev/null | while read core_file; do
            total_cores=$((total_cores + 1))

            # 检查是否匹配忽略规则
            is_ignored=0
            for pattern in "${IGNORE_PATTERNS[@]}"; do
                if [[ "$core_file" == "$pattern"* ]]; then
                    is_ignored=1
                    break
                fi
            done

            # 获取文件修改时间
            file_mtime=$(stat -c %y "$core_file" 2>/dev/null | cut -d' ' -f1)

            if [ "$is_ignored" -eq 1 ]; then
                ignored_cores=$((ignored_cores + 1))
                echo "  [忽略] $core_file (修改: $file_mtime)" >> "$TEMP_FILE"
            elif [ -n "${collected_files[$core_file]}" ]; then
                collected_cores=$((collected_cores + 1))
                echo "  [已采集] $core_file (修改: $file_mtime)" >> "$TEMP_FILE"
            else
                uncollected_cores=$((uncollected_cores + 1))
                echo "  [未采集!] $core_file (修改: $file_mtime)" >> "$TEMP_FILE"
            fi
        done
    fi
done

echo "" >> "$TEMP_FILE"
echo "=== 统计 ===" >> "$TEMP_FILE"
echo "总计: $total_cores" >> "$TEMP_FILE"
echo "已忽略: $ignored_cores" >> "$TEMP_FILE"
echo "已采集: $collected_cores" >> "$TEMP_FILE"
echo "未采集: $uncollected_cores" >> "$TEMP_FILE"

# 输出结果
cat "$TEMP_FILE"

# 返回状态码: 有未采集的core文件返回1, 否则返回0
if [ "$uncollected_cores" -gt 0 ]; then
    exit 1
fi
exit 0