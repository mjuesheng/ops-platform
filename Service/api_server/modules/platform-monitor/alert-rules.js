'use strict';

/**
 * 告警规则配置：内置主流主机/进程告警，页面可编辑开关、阈值、级别与持续时长。
 *
 * 规则最终写入本机 Prometheus 规则文件（`<rulesDir>/ops-platform.yml`）并调用
 * `/-/reload` 生效；平台数据库只存页面覆盖值（platform_monitor_alert_rule），
 * 未覆盖的规则沿用此处默认值。目录默认取 monitor.yaml 的 targets_dir 同级 rules，
 * 可用环境变量 OPS_MONITOR_RULES_DIR 覆盖。
 */
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');
const config = require('../../../../config');
const logger = require('../../../utils/logger');
const { MonitorError } = require('./client');
const datasource = require('./datasource');

const log = logger.createLogger('platform-monitor');
const RULES_FILE = 'ops-platform.yml';
const GROUP_NAME = 'ops-platform-alerts';
const SEVERITIES = ['warning', 'critical'];
const DURATIONS = ['1m', '5m', '10m', '15m', '30m', '1h'];

/** 内置规则目录：{t} 为页面阈值占位，{ $labels.* } / { $value } 为 Prometheus 模板。 */
const DEFAULT_RULES = [
    {
        key: 'node_down',
        title: '主机采集不可达',
        category: '主机',
        description: '节点主机采集器（9100/9254 端口）连续 1 分钟不可达，可能主机宕机或 node_exporter 异常',
        expr: 'up{instance=~".*:(9100|9254)"} == 0',
        threshold: null,
        severity: 'critical',
        duration: '1m',
        summary: '主机采集不可达：{{ $labels.instance }}',
    },
    {
        key: 'node_cpu_high',
        title: '主机 CPU 使用率过高',
        category: '主机',
        description: '主机 CPU 使用率持续超过阈值',
        expr: t => `(1 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m]))) * 100 > ${t}`,
        threshold: { default: 85, min: 1, max: 100, unit: '%' },
        severity: 'warning',
        duration: '5m',
        summary: '主机 CPU 使用率过高：{{ $labels.instance }} 当前 {{ printf "%.2f" $value }}%（阈值 {t}%）',
    },
    {
        key: 'node_memory_high',
        title: '主机内存使用率过高',
        category: '主机',
        description: '主机内存使用率持续超过阈值',
        expr: t => `(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * 100 > ${t}`,
        threshold: { default: 90, min: 1, max: 100, unit: '%' },
        severity: 'warning',
        duration: '5m',
        summary: '主机内存使用率过高：{{ $labels.instance }} 当前 {{ printf "%.2f" $value }}%（阈值 {t}%）',
    },
    {
        key: 'node_disk_high',
        title: '主机磁盘使用率过高',
        category: '主机',
        description: '主机磁盘分区使用率持续超过阈值（排除 boot/run/容器挂载）',
        expr: t => '(1 - node_filesystem_avail_bytes{fstype=~"ext4|xfs",mountpoint!~"/boot|/run|/var/lib/docker/.+|/var/lib/kubelet/pods/.+"}'
            + ' / node_filesystem_size_bytes{fstype=~"ext4|xfs",mountpoint!~"/boot|/run|/var/lib/docker/.+|/var/lib/kubelet/pods/.+"}) * 100 > ' + t,
        threshold: { default: 85, min: 1, max: 100, unit: '%' },
        severity: 'warning',
        duration: '5m',
        summary: '主机磁盘使用率过高：{{ $labels.instance }} {{ $labels.mountpoint }} 当前 {{ printf "%.2f" $value }}%（阈值 {t}%）',
    },
    {
        key: 'node_load_high',
        title: '主机负载过高',
        category: '主机',
        description: '5 分钟平均负载按 CPU 核数归一后持续超过阈值',
        expr: t => `node_load5 / on (instance) count by (instance) (node_cpu_seconds_total{mode="idle"}) > ${t}`,
        threshold: { default: 2, min: 0.1, max: 64, unit: '核' },
        severity: 'warning',
        duration: '5m',
        summary: '主机负载过高：{{ $labels.instance }} 5 分钟负载 {{ printf "%.2f" $value }} 核（阈值 {t} 核）',
    },
    {
        key: 'node_disk_io_high',
        title: '主机磁盘 IO 繁忙',
        category: '主机',
        description: '磁盘 IO 利用率持续超过阈值',
        expr: t => `avg by (instance) (rate(node_disk_io_time_seconds_total[5m])) * 100 > ${t}`,
        threshold: { default: 90, min: 1, max: 100, unit: '%' },
        severity: 'warning',
        duration: '5m',
        summary: '主机磁盘 IO 繁忙：{{ $labels.instance }} 当前 {{ printf "%.2f" $value }}%（阈值 {t}%）',
    },
    {
        key: 'process_down',
        title: '进程采集不可达',
        category: '进程',
        description: '节点进程采集器（9255/9256/9257 端口）连续 1 分钟不可达',
        expr: 'up{instance=~".*:(9255|9256|9257)"} == 0',
        threshold: null,
        severity: 'warning',
        duration: '1m',
        summary: '进程采集不可达：{{ $labels.instance }}',
    },
    {
        key: 'process_cpu_high',
        title: '进程 CPU 使用率过高',
        category: '进程',
        description: '单个进程 CPU 使用率（占所在主机总 CPU）持续超过阈值',
        expr: t => 'sum by (instance, groupname, nodename) (rate(namedprocess_namegroup_cpu_seconds_total[5m])) * 100'
            + ` / on (nodename) group_left count by (nodename) (node_cpu_seconds_total{mode="idle"}) > ${t}`,
        threshold: { default: 80, min: 1, max: 100, unit: '%' },
        severity: 'warning',
        duration: '5m',
        summary: '进程 CPU 使用率过高：{{ $labels.instance }} {{ $labels.groupname }} 当前 {{ printf "%.2f" $value }}%（占主机总 CPU，阈值 {t}%）',
    },
    {
        key: 'process_memory_high',
        title: '进程内存占用过高',
        category: '进程',
        description: '单个进程常驻内存持续超过阈值',
        expr: t => `sum by (instance, groupname) (namedprocess_namegroup_memory_bytes{memtype="resident"}) / 1024 / 1024 > ${t}`,
        threshold: { default: 2048, min: 16, max: 1048576, unit: 'MB' },
        severity: 'warning',
        duration: '10m',
        summary: '进程内存占用过高：{{ $labels.instance }} {{ $labels.groupname }} 当前 {{ printf "%.2f" $value }} MB（阈值 {t} MB）',
    },
];

function defaultRulesDir() {
    if (process.env.OPS_MONITOR_RULES_DIR) return process.env.OPS_MONITOR_RULES_DIR;
    const file = config.loadMonitorConfig();
    if (file.rules_dir) return file.rules_dir;
    const targets = file.targets_dir || '/usr/local/prometheus/targets';
    return path.join(path.dirname(targets), 'rules');
}

function normalizeEnabled(value) {
    if (value === true || value === 1 || value === '1' || value === 'true') return true;
    if (value === false || value === 0 || value === '0' || value === 'false') return false;
    throw new MonitorError(400, '启用状态不合法');
}

function normalizeThreshold(def, value) {
    if (def.threshold === null) {
        if (value !== undefined && value !== null) throw new MonitorError(400, `${def.title}不支持阈值配置`);
        return null;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new MonitorError(400, `${def.title}的阈值必须是数值`);
    }
    if (value < def.threshold.min || value > def.threshold.max) {
        throw new MonitorError(400, `${def.title}的阈值需在 ${def.threshold.min}~${def.threshold.max} 之间`);
    }
    return Math.round(value * 1000) / 1000;
}

function viewOf(def, row) {
    const savedThreshold = row && row.threshold !== null && row.threshold !== undefined && Number.isFinite(Number(row.threshold))
        ? Number(row.threshold)
        : null;
    return {
        key: def.key,
        title: def.title,
        category: def.category,
        description: def.description,
        enabled: row ? Number(row.enabled) === 1 : true,
        threshold: savedThreshold === null ? (def.threshold ? def.threshold.default : null) : savedThreshold,
        threshold_min: def.threshold ? def.threshold.min : null,
        threshold_max: def.threshold ? def.threshold.max : null,
        threshold_unit: def.threshold ? def.threshold.unit : '',
        severity: row && SEVERITIES.includes(row.severity) ? row.severity : def.severity,
        duration: row && DURATIONS.includes(row.duration) ? row.duration : def.duration,
        default_threshold: def.threshold ? def.threshold.default : null,
        default_severity: def.severity,
        default_duration: def.duration,
    };
}

function fill(value, thresholdText) {
    return String(value).replaceAll('{t}', thresholdText);
}

function renderRule(def, state) {
    const thresholdText = state.threshold === null ? '' : String(Number(state.threshold));
    return {
        alert: def.title,
        expr: fill(typeof def.expr === 'function' ? def.expr(thresholdText) : def.expr, thresholdText),
        for: state.duration,
        labels: { severity: state.severity, ops_rule: def.key },
        annotations: {
            summary: fill(def.summary, thresholdText),
            description: fill(def.description, thresholdText),
        },
    };
}

function renderRulesYaml(states) {
    const rules = DEFAULT_RULES
        .filter(def => states.find(state => state.key === def.key)?.enabled)
        .map(def => renderRule(def, states.find(state => state.key === def.key)));
    const body = yaml.dump({ groups: [{ name: GROUP_NAME, interval: '30s', rules }] }, { lineWidth: -1, noRefs: true });
    return '# 由运维平台自动生成，请勿手工修改\n' + body;
}

function writeRulesFile(dir, content) {
    const file = path.join(dir, RULES_FILE);
    fs.mkdirSync(dir, { recursive: true });
    const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(temp, content, 'utf8');
    fs.renameSync(temp, file);
    return file;
}

function defaultStates() {
    return DEFAULT_RULES.map(def => viewOf(def, null));
}

/** 写入默认规则文件（部署阶段调用，不读写数据库、不触发重载）。 */
function writeDefaultRules(dir = defaultRulesDir()) {
    return writeRulesFile(dir, renderRulesYaml(defaultStates()));
}

function createAlertRules(options = {}) {
    const pool = options.pool || null;
    const rulesDir = options.rulesDir || defaultRulesDir();
    const fetchImpl = options.fetchImpl || globalThis.fetch;
    const baseUrl = options.baseUrl || (() => datasource.url());
    const file = path.join(rulesDir, RULES_FILE);

    async function readRows() {
        if (!pool) return [];
        try {
            const [rows] = await pool.query(
                `SELECT rule_key, enabled, threshold, severity, duration, updated_by, updated_at
                   FROM platform_monitor_alert_rule`
            );
            return Array.isArray(rows) ? rows : [];
        } catch (e) {
            log.error('[告警规则] 读取失败', e);
            throw new MonitorError(500, '读取告警规则失败');
        }
    }

    async function list() {
        const rows = await readRows();
        const byKey = new Map(rows.map(row => [row.rule_key, row]));
        let updatedBy = '';
        let updatedAt = null;
        for (const row of rows) {
            const at = row.updated_at ? new Date(row.updated_at) : null;
            if (at && (!updatedAt || at > updatedAt)) {
                updatedAt = at;
                updatedBy = row.updated_by || '';
            }
        }
        return {
            rules: DEFAULT_RULES.map(def => viewOf(def, byKey.get(def.key))),
            updated_by: updatedBy,
            updated_at: updatedAt ? updatedAt.toISOString() : null,
            rules_file: file,
        };
    }

    async function reload() {
        let url;
        try {
            const base = new URL(baseUrl());
            url = new URL(base);
            url.pathname = base.pathname.replace(/\/+$/, '') + '/-/reload';
            url.search = '';
            url.hash = '';
        } catch {
            throw new Error('Prometheus 地址无效');
        }
        const response = await fetchImpl(url, {
            method: 'POST',
            signal: AbortSignal.timeout(8000),
            redirect: 'error',
        });
        if (!response.ok) {
            let text = '';
            try { text = typeof response.text === 'function' ? await response.text() : ''; } catch { text = ''; }
            throw new Error(text.trim().slice(0, 200) || `HTTP ${response.status}`);
        }
    }

    async function save(input, actor) {
        if (!input || typeof input !== 'object' || !Array.isArray(input.rules)) {
            throw new MonitorError(400, '请提交告警规则列表');
        }
        const current = await list();
        const byKey = new Map(current.rules.map(rule => [rule.key, { ...rule }]));
        const seen = new Set();
        for (const item of input.rules) {
            if (!item || typeof item !== 'object') throw new MonitorError(400, '告警规则格式不合法');
            const def = DEFAULT_RULES.find(rule => rule.key === item.key);
            if (!def) throw new MonitorError(400, `未知的告警规则：${String(item.key)}`);
            if (seen.has(def.key)) throw new MonitorError(400, `告警规则重复：${def.title}`);
            seen.add(def.key);
            const next = byKey.get(def.key);
            if ('enabled' in item) next.enabled = normalizeEnabled(item.enabled);
            if ('threshold' in item) next.threshold = normalizeThreshold(def, item.threshold);
            if ('severity' in item) {
                if (!SEVERITIES.includes(item.severity)) throw new MonitorError(400, `${def.title}的级别不合法`);
                next.severity = item.severity;
            }
            if ('duration' in item) {
                if (!DURATIONS.includes(item.duration)) throw new MonitorError(400, `${def.title}的持续时长不合法`);
                next.duration = item.duration;
            }
            byKey.set(def.key, next);
        }
        const states = DEFAULT_RULES.map(def => byKey.get(def.key));
        try {
            writeRulesFile(rulesDir, renderRulesYaml(states));
        } catch (e) {
            log.error('[告警规则] 写入规则文件失败', e);
            throw new MonitorError(500, '写入告警规则文件失败');
        }
        if (pool) {
            try {
                for (const state of states) {
                    await pool.query(
                        `INSERT INTO platform_monitor_alert_rule
                            (rule_key, enabled, threshold, severity, duration, updated_by)
                         VALUES (?,?,?,?,?,?)
                         ON DUPLICATE KEY UPDATE
                            enabled=VALUES(enabled), threshold=VALUES(threshold),
                            severity=VALUES(severity), duration=VALUES(duration),
                            updated_by=VALUES(updated_by)`,
                        [state.key, state.enabled ? 1 : 0, state.threshold, state.severity, state.duration, actor]
                    );
                }
            } catch (e) {
                log.error('[告警规则] 保存失败', e);
                throw new MonitorError(500, '保存告警规则失败');
            }
        }
        let applied = true;
        let applyError = '';
        try {
            await reload();
        } catch (e) {
            applied = false;
            applyError = e instanceof Error ? e.message : 'Prometheus 重载失败';
            log.warn(`[告警规则] Prometheus 重载失败：${applyError}`);
        }
        const view = await list();
        return { ...view, applied, apply_error: applyError };
    }

    return { list, save };
}

module.exports = {
    createAlertRules,
    writeDefaultRules,
    defaultRulesDir,
    renderRulesYaml,
    DEFAULT_RULES,
    RULES_FILE,
    SEVERITIES,
    DURATIONS,
};
