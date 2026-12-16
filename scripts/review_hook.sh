#!/bin/bash
# Claude Code Review Hook
# 每次 git commit 前自动触发，扫描变更文件并输出 review 意见
# 不阻塞提交，仅作提醒
#
# 两个检查维度（均为机器可判断的基础检查）：
#   1. 语法检查（所有 JS，node --check）
#   2. 已知反模式扫描（diff 中匹配通用质量/安全规则）
#
# 场景相关的逻辑问题（跨文件影响、参数类型一致性等）
# 由 AI 在代码 review 阶段自行判断，不硬编码 pattern

set +e

cd "$(dirname "$0")/.."

echo "=========================================="
echo "  Claude Code Review"
echo "=========================================="
echo ""

CHANGED_JS=$(git diff --cached --name-only --diff-filter=ACM | grep -E '\.(js|ts)$' || true)
if [ -z "$CHANGED_JS" ]; then
  echo "✅ [review] 无代码变更，跳过 review"
  exit 0
fi

# ---------- 1. 语法检查 ----------
SYNTAX_OK=true
for f in $CHANGED_JS; do
  if ! node --check "$f" 2>/dev/null; then
    echo "❌ [syntax] $f 语法错误"
    SYNTAX_OK=false
  fi
done
$SYNTAX_OK && echo "✅ [syntax] 所有 JS 文件语法检查通过"
echo ""

# ---------- 2. 已知反模式扫描 ----------
DIFF_FILE=$(mktemp /tmp/review_diff_XXXXXX.txt)
REVIEW_SCRIPT=$(mktemp /tmp/review_script_XXXXXX.js)
git diff --cached -- $CHANGED_JS > "$DIFF_FILE"

cat > "$REVIEW_SCRIPT" <<'SCRIPTEOF'
const fs = require('fs');
const ALL_DIFF = fs.readFileSync(process.argv[1], 'utf8') || '';

const patterns = [
  {
    name: 'console.log 残留',
    regex: /console\.(log|debug|info)\s*\(/g,
    severity: 'error',
    desc: '生产代码中不应有 console 输出，请改用 log.info/log.debug'
  },
  {
    name: 'TODO/FIXME 未处理',
    regex: /(\/\/|#)\s*(TODO|FIXME|HACK|XXX)/g,
    severity: 'warning',
    desc: '发现未完成的 TODO，请确认是否需要在本次提交中解决'
  },
  {
    name: '硬编码密码/密钥',
    regex: /(password|secret|token|key)\s*[:=]\s*['"][^'"]{1,50}['"]/gi,
    severity: 'error',
    desc: '禁止在代码中硬编码凭据，请从 config 读取'
  },
  {
    name: '空的 try/catch',
    regex: /try\s*\{[^}]{0,50}\}\s*catch[^}]*\{\s*\}/g,
    severity: 'error',
    desc: 'try/catch 块为空，错误被静默吞掉'
  }
];

let issues = [];
patterns.forEach(({name, regex, severity, desc}) => {
  regex.lastIndex = 0;
  let match;
  while ((match = regex.exec(ALL_DIFF)) !== null) {
    const lineNum = ALL_DIFF.substring(0, match.index).split('\n').length;
    const beforeMatch = ALL_DIFF.substring(0, match.index);
    const lastNewline = beforeMatch.lastIndexOf('\n');
    const lineContent = beforeMatch.substring(lastNewline + 1);
    if (lineContent.startsWith('+')) {
      issues.push({name, severity, desc, line: lineNum});
    }
  }
});

const errors = issues.filter(i => i.severity === 'error');
const warnings = issues.filter(i => i.severity === 'warning');

if (errors.length === 0 && warnings.length === 0) {
  console.log('✅ AI review 通过，未发现问题');
  process.exit(0);
}

if (errors.length) {
  console.log('\n❌ 严重问题（建议修复后再提交）:');
  errors.forEach(i => console.log(`   [${i.name}]${i.line ? ' 第'+i.line+'行' : ''}: ${i.desc}`));
}
if (warnings.length) {
  console.log('\n⚠️  警告:');
  warnings.forEach(i => console.log(`   [${i.name}]${i.line ? ' 第'+i.line+'行' : ''}: ${i.desc}`));
}

process.exit(errors.length > 0 ? 1 : 0);
SCRIPTEOF

node "$REVIEW_SCRIPT" "$DIFF_FILE"
REVIEW_RC=$?

rm -f "$DIFF_FILE" "$REVIEW_SCRIPT"

echo ""
echo "=========================================="
if [ "$REVIEW_RC" -ne 0 ]; then
  echo "⚠️  Review 发现问题，请查看上方详情"
  echo "   （按 Enter 继续提交，或 Ctrl+C 取消）"
else
  echo "✅ Review 完成，未发现阻塞性问题"
fi
echo "=========================================="