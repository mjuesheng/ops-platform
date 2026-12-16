#!/bin/bash
# 接口自检脚本
# 用法: bash docs/api/check_apis.sh
# 功能：
#   1. 扫描代码中的接口
#   2. 检查接口是否已写入文档
#   3. 检查接口是否已有测试用例

set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

echo "============================================"
echo "  API 自检：代码 → 文档 → 测试"
echo "============================================"
echo ""

# ---- Step 1: 扫描代码中的所有接口 ----
echo "【Step 1】扫描代码中的接口..."
CODE_APIS=$(grep -rn "router\." Service/dfx_platform/ Service/api_server/ --include="*.js" \
  | grep -v node_modules | grep "router\.\(get\|post\|put\|delete\|patch\)" \
  | sort | python3 -c "
import sys, re
for line in sys.stdin:
    m = re.search(r\"router\.(get|post|put|delete|patch)\(['\\\"](.*?)['\\\"],\", line)
    if m:
        method = m.group(1).upper()
        path = m.group(2)
        file = line.split(':')[0].split('/')[-1]
        print(f'{method} {path} #{file}')
" 2>/dev/null)

TOTAL=$(echo "$CODE_APIS" | grep -v '^$' | wc -l)
echo "  代码中接口总数: $TOTAL"
echo ""

# ---- Step 2: 提取文档中的接口清单 ----
echo "【Step 2】检查文档同步..."
DOC_FILES=$(find docs/api -name "*.md" ! -name "README.md" ! -name "MANIFEST.md" ! -name "check_apis.sh" ! -name "common.md" 2>/dev/null)
DOC_COUNT=0
for f in $DOC_FILES; do
  count=$(grep -cE "GET|POST|PUT|DELETE|PATCH" "$f" 2>/dev/null || true)
  DOC_COUNT=$((DOC_COUNT + ${count:-0}))
done
echo "  文档接口总数: $DOC_COUNT (约)"
echo ""

# ---- Step 3: 提取测试文件中的接口 ----
echo "【Step 3】检查测试覆盖..."

# 获取测试文件列表
TEST_FILES=$(find tests/api -name "*.test.js" 2>/dev/null)

# 统计测试文件数量和测试用例数量
TEST_FILE_COUNT=$(echo "$TEST_FILES" | grep -v '^$' | wc -l)
TEST_CASE_COUNT=$(grep -cE "^\s+(it|test)\('" tests/api/*.test.js 2>/dev/null | awk -F: '{sum+=$2} END{print sum+0}')
COVERAGE_COUNT=$(grep -cE "^  describe\('" tests/api/*.test.js 2>/dev/null | awk -F: '{sum+=$2} END{print sum+0}')

echo "  测试文件数: $TEST_FILE_COUNT"
echo "  describe 块数（模块级）: $COVERAGE_COUNT"
echo "  测试用例数（it/test）: $TEST_CASE_COUNT"
echo ""

# ---- Step 4: 总结报告 ----
echo "【Step 4】覆盖率统计"
echo "--------------------------------------------------"
printf "  %-30s %s\n" "代码接口数" "$TOTAL"
printf "  %-30s %s\n" "测试用例数" "$TEST_CASE_COUNT"
if [ "$TEST_CASE_COUNT" -ge "$TOTAL" ]; then
  echo "  ✅ 测试覆盖充足"
else
  MISSING=$((TOTAL - TEST_CASE_COUNT))
  echo "  ⚠️  测试覆盖不足，约 $MISSING 个接口缺少测试用例"
fi
echo "--------------------------------------------------"
echo ""

# ---- Step 5: 列出缺少测试的模块（抽样） ----
echo "【Step 5】检查各模块测试覆盖情况..."
echo ""

check_module_coverage() {
  local module=$1
  local test_file="tests/api/${module}.test.js"

  # 文件名可能用连字符（如 test-plan）或下划线（如 test_scene），两者都尝试
  if [ ! -f "$test_file" ]; then
    local alt_file="tests/api/${module//_/-}.test.js"
    if [ -f "$alt_file" ]; then
      test_file="$alt_file"
    fi
  fi

  if [ -f "$test_file" ]; then
    # 统计该模块测试用例数
    cases=$(grep -cE "^\s+(it|test)\('" "$test_file" 2>/dev/null || true)
    echo "  ✅ ${test_file#tests/api/}  (${cases:-0} 个测试)"
  else
    echo "  ❌ ${module}.test.js 不存在"
  fi
}

for module in ops dashboard pipeline pipeline_config ai report detail experience test_scene test_plan_grid monitor resource-pool; do
  check_module_coverage "$module"
done

echo ""
echo "============================================"
echo "  自检完成 $(date '+%Y-%m-%d %H:%M:%S')"
echo "============================================"