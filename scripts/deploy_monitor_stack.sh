#!/usr/bin/env bash
# 部署运维平台本地监控组件：Prometheus + Grafana + node_exporter + process_exporter。
# 幂等执行：已存在的 Prometheus/Grafana 配置不覆盖（除非 OPS_MONITOR_OVERWRITE_CONFIG=1）。
# 前置：目标机已提供 prometheus 二进制（/usr/local/bin 或 /usr/local/prometheus）与 Grafana（可选，/usr/local/grafana）。
set -euo pipefail

REPO_DIR="${OPS_MONITOR_REPO_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
BIN_DIR="${OPS_MONITOR_BIN_DIR:-/usr/local/bin}"
PROM_DIR="${OPS_MONITOR_PROM_DIR:-/usr/local/prometheus}"
PROM_TARGETS_DIR="${OPS_MONITOR_TARGETS_DIR:-${PROM_DIR}/targets}"
RULES_DIR="${OPS_MONITOR_RULES_DIR:-${PROM_DIR}/rules}"
PROM_DATA_DIR="${OPS_MONITOR_PROM_DATA_DIR:-/data/prometheus/data}"
PROM_PORT="${OPS_MONITOR_PROM_PORT:-9090}"
NODE_PORT="${OPS_MONITOR_NODE_PORT:-9100}"
PROCESS_PORT="${OPS_MONITOR_PROCESS_PORT:-9256}"
PROCESS_CONFIG_DIR="${OPS_MONITOR_PROCESS_CONFIG_DIR:-/etc/process-exporter}"
GRAFANA_HOME="${OPS_MONITOR_GRAFANA_HOME:-/usr/local/grafana}"
OVERWRITE_CONFIG="${OPS_MONITOR_OVERWRITE_CONFIG:-0}"
START_SERVICES="${OPS_MONITOR_START:-1}"

log() { printf '[monitor-stack] %s\n' "$*"; }
die() { printf '[monitor-stack] 错误: %s\n' "$*" >&2; exit 1; }

detect_arch() {
    case "$(uname -m)" in
        aarch64|arm64) echo aarch64 ;;
        x86_64|amd64) echo x86_64 ;;
        *) echo x86_64 ;;
    esac
}

ensure_dir() { mkdir -p "$@"; }

copy_if_changed() {
    local src="$1" dst="$2"
    [ -f "$src" ] || die "缺少文件: $src"
    ensure_dir "$(dirname "$dst")"
    if [ ! -f "$dst" ] || ! cmp -s "$src" "$dst"; then
        install -m 0755 "$src" "$dst"
        log "已安装 $(basename "$dst") -> $dst"
    else
        log "已存在且一致: $dst"
    fi
}

write_if_allowed() {
    local file="$1" mode="$2" body="$3"
    if [ -f "$file" ] && [ "$OVERWRITE_CONFIG" != "1" ]; then
        log "保留已有配置: $file（设置 OPS_MONITOR_OVERWRITE_CONFIG=1 可覆盖）"
        return 0
    fi
    printf '%s' "$body" > "$file"
    chmod "$mode" "$file"
    log "已生成配置: $file"
}

ARCH="$(detect_arch)"
ensure_dir "$PROM_DIR" "$PROM_TARGETS_DIR" "$RULES_DIR" "$PROM_DATA_DIR" "$PROCESS_CONFIG_DIR" "$BIN_DIR"

# 1. 本机采集器：node_exporter（所有节点都要有）+ process-exporter（进程采集）
NODE_BIN="${BIN_DIR}/node_exporter"
PROCESS_BIN="${BIN_DIR}/process-exporter"
NODE_SRC="${REPO_DIR}/exporters/node_exporter_${ARCH}/node_exporter"
if [ ! -f "$NODE_SRC" ]; then NODE_SRC="${REPO_DIR}/exporters/node_exporter/node_exporter"; fi
if [ -f "$NODE_SRC" ]; then
    copy_if_changed "$NODE_SRC" "$NODE_BIN"
else
    log "仓库缺少 node_exporter 二进制（${ARCH}），跳过本机安装"
fi

if [ "$ARCH" = "aarch64" ]; then
    PROCESS_SRC="${REPO_DIR}/exporters/process_exporter_aarch64/process_exporter"
else
    PROCESS_SRC="${REPO_DIR}/exporters/process_exporter/process_exporter"
fi
if [ -f "$PROCESS_SRC" ]; then
    copy_if_changed "$PROCESS_SRC" "$PROCESS_BIN"
else
    log "仓库缺少 process_exporter 二进制（${ARCH}），跳过本机安装"
fi

# 2. 本机 process-exporter 配置：按进程名聚合全部进程，平台可按需覆盖进程模板
write_if_allowed "${PROCESS_CONFIG_DIR}/config.yml" 0644 'process_names:
  - name: "{{.Comm}}"
    cmdline:
      - ".+"
'

# 3. systemd 单元
write_if_allowed /etc/systemd/system/node_exporter.service 0644 "[Unit]
Description=Node Exporter
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${NODE_BIN} --web.listen-address=:${NODE_PORT}
Restart=on-failure
RestartSec=10s
StartLimitInterval=0

[Install]
WantedBy=multi-user.target
"

write_if_allowed /etc/systemd/system/process-exporter.service 0644 "[Unit]
Description=Process Exporter
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${PROCESS_BIN} -config.path ${PROCESS_CONFIG_DIR}/config.yml -web.listen-address=:${PROCESS_PORT}
Restart=on-failure
RestartSec=10s
StartLimitInterval=0

[Install]
WantedBy=multi-user.target
"

# 4. Prometheus 配置（与生产一致：node/process file_sd + Prometheus 自身）
PROM_BIN=""
if [ -x "${BIN_DIR}/prometheus" ]; then PROM_BIN="${BIN_DIR}/prometheus";
elif [ -x "${PROM_DIR}/prometheus" ]; then PROM_BIN="${PROM_DIR}/prometheus"; fi
if [ -z "$PROM_BIN" ]; then
    log "未找到 prometheus 二进制（${BIN_DIR}/prometheus 或 ${PROM_DIR}/prometheus）；请先安装 Prometheus，再重新执行本脚本"
fi

write_if_allowed "${PROM_DIR}/prometheus.yml" 0644 "global:
  scrape_interval: 30s
  evaluation_interval: 30s

alerting:
  alertmanagers: []

rule_files:
  - ${RULES_DIR}/ops-platform.yml

scrape_configs:
  - job_name: 'node'
    file_sd_configs:
      - files:
          - ${PROM_TARGETS_DIR}/node_*.json
        refresh_interval: 30s
    relabel_configs:
      - source_labels: [__address__]
        target_label: instance
      - source_labels: [__address__]
        regex: '([^:]+):(\\d+)'
        target_label: nodename
      - source_labels: [nodename]
        target_label: job
      - source_labels: [__meta_env_name]
        target_label: env_name

  - job_name: 'process'
    scrape_timeout: 30s
    file_sd_configs:
      - files:
          - ${PROM_TARGETS_DIR}/process_*.json
        refresh_interval: 30s
    metrics_path: /metrics
    relabel_configs:
      - source_labels: [__address__]
        target_label: instance
      - source_labels: [__address__]
        regex: '([^:]+):(\\d+)'
        target_label: nodename
      - source_labels: [nodename]
        target_label: job
      - source_labels: [__meta_process_names]
        target_label: process_names
      - source_labels: [__meta_env_name]
        target_label: env_name

  - job_name: 'prometheus'
    static_configs:
      - targets: ['localhost:${PROM_PORT}']
"
# 4.1 默认告警规则文件：由平台模块生成，页面保存后按当前配置重写
NODE_CMD=""
if [ -x /usr/local/nodejs/bin/node ]; then NODE_CMD=/usr/local/nodejs/bin/node;
elif command -v node >/dev/null 2>&1; then NODE_CMD="$(command -v node)"; fi
if [ -n "$NODE_CMD" ] && [ -f "${REPO_DIR}/Service/api_server/modules/platform-monitor/alert-rules.js" ]; then
    if ! OPS_MONITOR_RULES_DIR="$RULES_DIR" "$NODE_CMD" -e "const r=require('${REPO_DIR}/Service/api_server/modules/platform-monitor/alert-rules');console.log('[monitor-stack] 已写入默认告警规则: '+r.writeDefaultRules(process.env.OPS_MONITOR_RULES_DIR));"; then
        log "警告: 写入默认告警规则失败，请检查 Node 依赖"
    fi
else
    log "未找到 Node 或告警规则模块，跳过默认告警规则写入"
fi

if [ -n "$PROM_BIN" ]; then
    write_if_allowed /etc/systemd/system/prometheus.service 0644 "[Unit]
Description=Prometheus Monitoring
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=root
ExecStart=${PROM_BIN} --config.file=${PROM_DIR}/prometheus.yml --storage.tsdb.path=${PROM_DATA_DIR} --storage.tsdb.retention.time=15d --web.enable-lifecycle --web.listen-address=:${PROM_PORT} --query.max-concurrency=8
Restart=on-failure
RestartSec=10s
StartLimitInterval=0

[Install]
WantedBy=multi-user.target
"
fi

# 5. Grafana 服务（已安装 Grafana 时确保开机启动）
GRAFANA_BIN="${GRAFANA_HOME}/bin/grafana"
if [ -x "$GRAFANA_BIN" ]; then
    write_if_allowed /etc/systemd/system/grafana-server.service 0644 "[Unit]
Description=Grafana
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${GRAFANA_BIN} server --config=/etc/grafana/grafana.ini --homepath=${GRAFANA_HOME}
Restart=on-failure
RestartSec=10s
StartLimitInterval=0

[Install]
WantedBy=multi-user.target
"
    if [ -f "${REPO_DIR}/config/monitor.json" ]; then
        ensure_dir /var/lib/grafana/dashboards
        if cmp -s "${REPO_DIR}/config/monitor.json" /var/lib/grafana/dashboards/monitor.json; then
            log "Grafana 仪表板已是归档版本，保持不变"
        else
            cp "${REPO_DIR}/config/monitor.json" /var/lib/grafana/dashboards/monitor.json
            log "已同步 Grafana 仪表板到 /var/lib/grafana/dashboards/monitor.json"
        fi
    else
        log "未发现 config/monitor.json，跳过 Grafana 仪表板同步"
    fi
else
    log "未找到 Grafana（${GRAFANA_BIN}），跳过 Grafana 服务部署"
fi

if [ "$START_SERVICES" = "1" ] && command -v systemctl >/dev/null 2>&1; then
    systemctl daemon-reload
    systemctl enable --now node_exporter.service process-exporter.service >/dev/null 2>&1 || log "警告: 本机采集器服务启动失败，请检查 systemctl status node_exporter / process-exporter"
    if [ -n "$PROM_BIN" ]; then
        systemctl enable --now prometheus.service >/dev/null 2>&1 || log "警告: Prometheus 服务启动失败，请检查 systemctl status prometheus"
    fi
    if [ -x "$GRAFANA_BIN" ]; then
        systemctl enable --now grafana-server.service >/dev/null 2>&1 || log "警告: Grafana 服务启动失败，请检查 systemctl status grafana-server"
    fi
fi

log "完成：targets 目录 ${PROM_TARGETS_DIR}，Prometheus 端口 ${PROM_PORT}，本机 node_exporter ${NODE_PORT}，process_exporter ${PROCESS_PORT}"
