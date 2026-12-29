#!/usr/bin/env bash
# Web_UI 关键锚点校验
#
# 背景：app.html 被整份覆盖过两次（2026-11-25 回退到 console.js?v=20261125c、
# 2026-11-26 14:23 回流把「默认配置」弹窗容器和 test-suite.js 版本号一起回退），
# 两次都是"看起来部署成功、用户点开才发现坏了"。
# 这个脚本把关键锚点固化成断言，部署/回流后立即跑，覆盖事故当场暴露。
#
# 用法：
#   bash scripts/check_webui_anchors.sh          # 只校验
#   bash scripts/check_webui_anchors.sh --quiet  # 只输出失败项
#
# 退出码：0 全部通过；1 有锚点丢失。

set -uo pipefail

cd "$(dirname "$0")/.." || exit 1
APP=Web_UI/app.html
QUIET=0
if [ "${1:-}" = "--quiet" ]; then QUIET=1; fi

fail=0
ok()  { if [ "$QUIET" = "1" ]; then :; else echo "  OK   $1"; fi; }
bad() { echo "  FAIL $1"; fail=1; }

need() {
  local label="$1" pattern="$2"
  if grep -qF -- "$pattern" "$APP"; then ok "$label"; else bad "$label (缺少: $pattern)"; fi
}

need_absent() {
  local label="$1" pattern="$2"
  if grep -qF -- "$pattern" "$APP"; then bad "$label (不该存在: $pattern)"; else ok "$label"; fi
}

need_asset() {
  local label="$1" ref="$2"
  if [ ! -f "Web_UI/$ref" ]; then bad "$label (文件不存在: Web_UI/$ref)"; return; fi
  if grep -qF -- "$ref" "$APP"; then ok "$label"; else bad "$label (app.html 未引用: $ref)"; fi
}

if [ "$QUIET" = "1" ]; then :; else echo "== Web_UI 关键锚点校验 =="; fi

if [ -s "$APP" ] && grep -q '</html>' "$APP"; then ok "app.html 完整"; else bad "app.html 不完整或为空"; fi

need "流水线页面元素" '<dfx-test-suite-page'
need_asset "流水线样式" 'css/pages.css'
need_absent "已迁移 通用 Issue 弹窗脚本" 'pages/issue-shared.js'
need_absent "已迁移 详情动作脚本" 'pages/detail-actions.js'
need_absent "已迁移 批量操作脚本" 'pages/batch-ops.js'
need_absent "已迁移 批量操作弹窗" 'batch-ops-modal'
need_absent "已下线 GitLab Token 弹窗" 'gitlab-token-modal'
need_absent "已迁移 日志详情脚本" 'pages/log-detail.js'
need_absent "已迁移 巡检详情脚本" 'pages/inspection-detail.js'
need_absent "已迁移 日志详情旧弹窗" 'id="detail-info-modal"'
need_absent "已迁移 巡检项详情旧弹窗" 'id="item-detail-modal"'
need "日志详情页元素" '<dfx-log-detail-page'
need "巡检详情页元素" '<dfx-inspection-detail-page'

need "页面容器 运维看板" 'id="page-dashboard"'
need "页面容器 流水线" 'id="page-test-suite"'
need "页面容器 环境管理" 'id="page-environments"'
need "页面容器 环境运维" 'id="page-ops"'
need "页面容器 监控中心" 'id="page-monitor"'
need "页面容器 系统设置" 'id="page-settings"'
need "页面容器 DFX计划" 'id="page-test-plan"'
# 环境升级页已迁为 Vue 路由页面，旧平台桥脚本不得回流
need_absent "已下线 升级桥脚本" 'pages/platform-upgrade.js'
need_absent "已下线 监控桥脚本" 'pages/platform-monitor.js'

need "版本号 pages.css" 'css/pages.css?v='
need "版本号 utils.js" 'common/utils.js?v='

need_absent "已下线 环境下拉" 'id="pipeline-list-env"'
need_absent "已下线 批量管理环境按钮" '批量管理环境'

if [ "$fail" = "0" ]; then
  if [ "$QUIET" = "1" ]; then :; else echo "== 全部通过 =="; fi
else
  echo "== 有锚点丢失，请检查 app.html 是否被整份覆盖 ==" >&2
fi
exit "$fail"
