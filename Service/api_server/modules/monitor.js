/**
 * 监控管理 API 模块
 * 基于 Prometheus file_sd 的主机/进程监控功能
 * 支持自动 SSH 远程安装 node_exporter / process_exporter
 * 架构：多节点环境，每个节点独立 exporter 和配置
 */

const productScope = require('../../dfx_platform/inspection_product_scope');
const datasource = require('./platform-monitor/datasource');
const { nodesOf } = require('./platform-monitor/env-nodes');
const { planEnable } = require('./platform-monitor/component-plan');
const { nodeAddresses, permittedExpression } = require('./product_monitor_nodes');
const { canonicalProduct, nameFor, aliasesFor } = require('./product-codes');
const { hardwareProductOf } = require('./hardware-product');

async function productNodeSet() {
    const rows = await query(`SELECT monitor_nodes FROM ${productScope.rows('env_info')}`);
    return new Set(rows.flatMap(nodeAddresses));
}
const express = require('express');
const router = express.Router();
const targets = require('./targets');
const installer = require('./installer');
const ssh = require('./ssh');
const alert = require('../../export_service/alert');
const hciClient = require('../../export_service/hci/client');
const logger = require('../../utils/logger');
const log = logger.createLogger('monitor');
const config = require('../../../config');
const hardwareDb = require('../../export_service/hardware_db');

// 进程列表按短名去重：同一短名只保留一个，优先保留绝对路径（更长更精确）
// 例如 /sf/bin/authsvc 和 authsvc 同时存在时，只保留 /sf/bin/authsvc
function dedupProcessList(processList) {
    const dedupMap = new Map(); // short(小写) -> 进程名
    for (const p of processList) {
        const short = p.split('/').pop().toLowerCase();
        const prev = dedupMap.get(short);
        if (!prev || p.length > prev.length) {
            dedupMap.set(short, p);
        }
    }
    return [...dedupMap.values()];
}

// 数据库连接池
let opsDbPool = null;    // dfx_ops_console - 监控配置表
let hwDbPool = null;     // hardware_db - 环境认证信息
let resourceLeakModule = null;  // 资源泄露检测模块
let envHealthModule = null;     // 环境健康检查模块（注入，避免循环依赖）

// Linux 系统进程黑名单（工具进程 + 内核线程 + 常见系统服务）
const SYSTEM_PROCESS_BLACKLIST = new Set([
    // 工具进程（ps/grep 等）
    'ps', 'grep', 'awk', 'sed', 'tail', 'head', 'sort', 'uniq', 'wc', 'cut', 'cat', 'ls', 'pwd', 'echo',
    'bash', 'sh', 'dash', 'zsh', 'csh', 'tcsh',
    'ssh', 'sshd', 'scp', 'sftp', 'rsync',
    'find', 'xargs', 'dirname', 'basename',
    // 系统守护进程
    'systemd', 'init', 'systemd-journal', 'systemd-logind', 'systemd-networkd',
    'crond', 'atd', 'anacron',
    'rsyslogd', 'rsyslog', 'syslogd', 'klogd',
    'auditd', 'audispd', 'auditctl',
    'dbus-daemon', 'dbus', 'avahi-daemon',
    'NetworkManager', 'network-manager',
    'dhcpcd', 'dhclient', 'wicked',
    'cupsd', 'cups',
    'polkitd', 'polkit',
    'systemd-hostnamed', 'systemd-localed', 'systemd-timedated',
    'systemd-resolved', 'systemd-timesyncd',
    'snapd', 'snap-confine',
    'lxcfs', 'lxc-stop',
    'agetty', 'mingetty', 'getty', 'login',
    'ssh-agent', 'gpg-agent', 'keyringd',
    'irqbalance', 'mcelog', 'microcode',
    'thermald', 'tlp', 'acpid',
    'rngd', 'haveged',
    'plymouthd', 'plymouth',
    'gdm', 'gdm3', 'lightdm', 'sddm', 'xdm', 'kdm',
    'pulseaudio', 'pipewire', 'pipewire-media-session',
    'rtkit-daemon',
    'udisksd', 'udisks2',
    'upowerd', 'thermald',
    'packagekitd', 'packagekit',
    'gnome-shell', 'gnome-session', 'gnome-settings-daemon', 'gnome-terminal',
    'dbus-launch', 'dbus-run-session',
    'gvfsd', 'gvfs-fuse-daemon', 'gvfs-afc-volume-monitor',
    'at-spi2-registry',
    'dconf-service',
    'gnome-keyring-daemon',
    'seahorse-daemon',
    'evolution-alarm-notify',
    'gsd-xsettings', 'gsd-power', 'gsd-media-keys', 'gsd-color',
    'gsd-housekeeping', 'gsd-sound', 'gsd-datetime', 'gsd-clipboard',
    // 容器/k8s
    'dockerd', 'containerd', 'containerd-shim', 'docker-containerd', 'docker-containerd-shim',
    'docker-proxy', 'docker-init',
    'runc', 'runlike',
    'kubelet', 'kube-proxy', 'kube-scheduler', 'kube-controller-manager', 'kube-apiserver', 'etcd',
    'coredns', 'flanneld', 'calico-node', 'calico-felix',
    'pause', 'redis-watch',
    // 网络工具
    'ntpd', 'chronyd', 'ntpdate', 'timedatectl',
    'named', 'bind9', 'dnsmasq', 'unbound',
    'httpd', 'apache2', 'nginx', 'nginx: master', 'traefik', 'caddy',
    'pure-ftpd', 'vsftpd', 'proftpd',
    'postfix', 'sendmail', 'dovecot', 'courier',
    'openssh-server', 'dropbear',
    'snmpd', 'snmptrapd',
    'telnetd', 'rlogind', 'rshd',
    'xinetd', 'inetd',
    // 常见后台进程
    'rpcbind', 'rpc.statd', 'rpc.mountd', 'rpc.idmapd',
    'rpcbind', 'portmap',
    'smartd', 'smartmontools',
    'fail2ban-server', 'fail2ban',
    'clamd', 'clamav-milter', 'freshclam',
    'amavisd-new', 'amavis', 'spamassassin',
    'postgresql', 'postgres', 'postmaster',
    'redis-server',
    // 其他常见噪音
    'sleep', 'watch', 'timeout', 'setsid',
    'strace', 'ltrace', 'lsof', 'netstat', 'ss', 'ip', 'ifconfig',
    'mount', 'umount', 'fuser',
    'tty', 'pts', 'pty',
    'console', 'hvc0',
    // 内核线程（常见名）
    'kworker', 'ksoftirqd', 'kdevtmpfs', 'kthreadd', 'migration',
    'rcu', 'watchdog', 'watchdogd',
    'khelper', 'netns', 'perf',
    'kswapd', 'ksm', 'ksmd', 'khugepaged',
    'crypto', 'bioset', 'xfs', 'btrfs',
    'ata', 'scsi_', 'mpt', 'megaraid',
    'firewire', 'usb', 'uhci', 'ehci', 'xhci',
    'i8042', 'serio', 'vbox', 'vmware',
]);

/**
 * 批量获取监控环境版本映射（clusterIp -> product_version）
 * 避免各 endpoint 重复查询
 */
async function getEnvVersionMap(ips) {
    if (!ips || ips.length === 0) return new Map();
    const rows = await query(
        `SELECT cluster_ip, product_version FROM ${productScope.rows('env_info')} WHERE cluster_ip IN (${ips.map(() => '?').join(',')})`,
        ips
    );
    const versionMap = new Map();
    rows.forEach(r => {
        if (r.product_version) versionMap.set(r.cluster_ip, r.product_version);
    });
    return versionMap;
}

/**
 * 从监控环境列表提取产品+版本分组（供 overview 接口复用）
 */
/**
 * 按环境产品编码取 exporter 端口（HCI 9100/9256、SCP 9254/9255、ACG 9100/9257）。
 * env_info 未记录产品编码时沿用历史 monitor_port 推导：9254→9255，其余→9256。
 * 平台产品 HCI&SCP 合并后，SCP 环境的平台编码也是 hci，调用方需用 hardwareProductOf 传入硬件产品。
 */
function exporterPortsOfEnv(env, fallbackMonitorPort, productOverride) {
    const raw = String(productOverride || env?.platform_product_code || env?.product_code || '').trim().toLowerCase();
    if (raw) return config.getExporterPorts(raw);
    const node = fallbackMonitorPort || env?.monitor_port || 9100;
    return { node, process: node === 9254 ? 9255 : 9256 };
}

function extractGroups(envs, versionMap) {
    const groups = {};
    for (const env of envs) {
        let rawVersion = versionMap.get(env.cluster_ip) || 'unknown';
        let version = rawVersion.split('\n')[0].split(' ')[0].trim();
        const envProduct = canonicalProduct(env.platform_product_code || env.product_code);
        let product = envProduct ? nameFor(envProduct) : 'HCI&SCP';
        let ver = version;

        if (envProduct) {
            // 版本串可能带产品前缀（历史编码或显示名），统一剥掉
            const tokens = [nameFor(envProduct), envProduct, ...aliasesFor(envProduct)]
                .filter(Boolean)
                .sort((a, b) => b.length - a.length)
                .map(v => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
            const matched = tokens.length ? version.match(new RegExp(`^(?:${tokens.join('|')})[-_\\s]?(.*)$`, 'i')) : null;
            if (matched) ver = matched[1] || version;
            else {
                const numeric = version.match(/^[\d.]+/);
                if (numeric) ver = numeric[0];
            }
        } else {
            const match = version.match(/^(HCI|SCP)[-_]?(.*)$/i);
            if (match) { product = nameFor(canonicalProduct(match[1]) || 'hci'); ver = match[2] || version; }
            else if (version.match(/^[\d.]+/)) { product = nameFor('hci'); ver = version.match(/^[\d.]+/)[0]; }
        }
        if (!ver || ver.length < 2) ver = version.substring(0, 10);

        const key = `${product}-${ver}`;
        if (!groups[key]) groups[key] = { product, version: ver, envs: [], nodes: [] };
        groups[key].envs.push(env.cluster_ip);

        // 节点可能记在 monitor_nodes / node_ips / collect_ips 任意一列
        // （HCI/SCP 用 monitor_nodes，ACG 用 node_ips），统一走 nodesOf。
        nodesOf(env.monitor_nodes, env.node_ips, env.collect_ips).forEach(ip => {
            if (!groups[key].nodes.includes(ip)) groups[key].nodes.push(ip);
        });
    }
    return groups;
}

/**
 * 判断是否为系统进程（不可监控）
 */
function isSystemProcess(name) {
    if (SYSTEM_PROCESS_BLACKLIST.has(name)) return true;
    if (/^(kworker|ksoftirqd|migration|rcu|crypto|bioset|xfs|btrfs|ata|scsi_|mpt|megaraid|i2c_|spi_|dwc_|dw_mmc)/.test(name)) return true;
    if (name === 'pause') return true;
    return false;
}

/**
 * 从 Prometheus 查询进程运行状态
 * @param {string} clusterIp - 环境IP
 * @param {string[]} nodeIps - 节点IP列表
 * @param {string[]} configuredProcesses - 配置的进程列表
 * @returns {Promise<{running: string[], missing: string[]}>}
 */
async function queryProcessStats(clusterIp, nodeIps, configuredProcesses) {
    if (!configuredProcesses || configuredProcesses.length === 0) {
        return { running: [], missing: [], perProcess: [] };
    }

    const PROMETHEUS_URL = datasource.url();
    const totalNodes = nodeIps.length;
    // 每个进程名 -> 运行该进程的节点数
    const processNodeCount = new Map();

    // 根据产品类型获取 process_exporter 端口（HCI 9256、SCP 9255、ACG 9257）
    const envRows = await query(`SELECT monitor_port, platform_product_code FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`, [clusterIp]);
    const processProduct = await hardwareProductOf(clusterIp, envRows[0]?.platform_product_code);
    const processPort = exporterPortsOfEnv(envRows[0], undefined, processProduct).process;

    try {
        // 查询所有节点的进程组，记录每个进程在哪些节点运行
        for (const nodeIp of nodeIps) {
            const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(`namedprocess_namegroup_num_threads{instance="${nodeIp}:${processPort}"}`)}`;
            const res = await fetch(url);
            const data = await res.json();

            if (data.status === 'success' && data.data?.result) {
                for (const item of data.data.result) {
                    const groupname = item.metric?.groupname || '';
                    if (groupname) {
                        processNodeCount.set(groupname, (processNodeCount.get(groupname) || 0) + 1);
                    }
                }
            }
        }
    } catch (err) {
        log.warn(`[监控] 查询进程状态失败: ${err.message}`);
    }

    // 构建每个配置进程的节点覆盖信息
    const perProcessRaw = configuredProcesses.map(p => {
        const short = p.split('/').pop().toLowerCase();
        // 在 Prometheus 返回的进程名中查找匹配（groupname 可能是短名或全名）
        let runningNodes = 0;
        for (const [groupname, count] of processNodeCount) {
            const gl = groupname.toLowerCase();
            if (gl === short || gl === p.toLowerCase() || gl.endsWith('/' + short)) {
                runningNodes = count;
                break;
            }
        }
        // .sh 脚本名称无法直接匹配 groupname 时，尝试匹配去掉 -start.sh 后的实际进程名
        // 如 vn-lcp-start.sh → groupname "vn-lcp" 已存在，借用其计数
        if (runningNodes === 0 && short.endsWith('.sh')) {
            const noSh = short.slice(0, -3); // vn-lcp-start
            const lastDash = noSh.lastIndexOf('-');
            const shorter = lastDash > 0 ? noSh.substring(0, lastDash) : noSh; // vn-lcp
            for (const [groupname, count] of processNodeCount) {
                const gl = groupname.toLowerCase();
                if (gl === shorter || gl === noSh || gl.endsWith('/' + shorter)) {
                    runningNodes = count;
                    break;
                }
            }
        }
        return { name: p, short: p.split('/').pop(), runningNodes, totalNodes };
    });

    // 按短名去重：配置中可能同时存在 /sf/bin/authsvc 和 authsvc，
    // 它们的 short 都是 authsvc，会产生重复展示。优先保留路径更长的（信息更完整）
    const seenShorts = new Map(); // short(小写) -> index in perProcess
    const perProcess = [];
    for (const p of perProcessRaw) {
        const key = p.short.toLowerCase();
        const prevIdx = seenShorts.get(key);
        if (prevIdx === undefined) {
            seenShorts.set(key, perProcess.length);
            perProcess.push(p);
        } else if (p.name.length > perProcess[prevIdx].name.length) {
            // 当前项路径更长，替换之前的
            perProcess[prevIdx] = p;
        }
    }

    // 兼容旧字段
    const running = perProcess.filter(p => p.runningNodes > 0).map(p => p.name);
    const missing = perProcess.filter(p => p.runningNodes === 0).map(p => p.name);

    return { running, missing, perProcess };
}

/**
 * 从 Prometheus 查询节点采集延迟
 * @param {string[]} nodeIps - 节点IP列表
 * @returns {Promise<Object>} - { ip: { latency, status } }
 */
async function queryNodeLatency(nodeIps) {
    const PROMETHEUS_URL = datasource.url();
    const latencyMap = {};

    try {
        // 查询 node_exporter 的采集间隔（scrape_duration_seconds）
        const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent('scrape_duration_seconds{job="node_exporter"}')}`;
        const res = await fetch(url);
        const data = await res.json();

        if (data.status === 'success' && data.data?.result) {
            for (const item of data.data.result) {
                const instance = item.metric?.instance || '';
                const ip = instance.replace(/:\d+$/, '');
                const latency = parseFloat(item.value?.[1] || 0);

                if (nodeIps.includes(ip)) {
                    let status = 'ok';
                    if (latency > 60) status = 'error';
                    else if (latency > 30) status = 'warn';

                    latencyMap[ip] = { latency: Math.round(latency), status };
                }
            }
        }

        // 检查未返回数据的节点
        for (const ip of nodeIps) {
            if (!latencyMap[ip]) {
                latencyMap[ip] = { latency: -1, status: 'unknown' };
            }
        }
    } catch (err) {
        log.warn(`[监控] 查询节点延迟失败: ${err.message}`);
        for (const ip of nodeIps) {
            latencyMap[ip] = { latency: -1, status: 'unknown' };
        }
    }

    return latencyMap;
}

/**
 * 查询最近24小时的数据异常事件
 * @param {string} clusterIp - 环境IP
 * @param {string[]} nodeIps - 节点IP列表
 * @returns {Promise<Array>} - 异常事件列表
 */
async function queryDataAnomalies(clusterIp, nodeIps) {
    const PROMETHEUS_URL = datasource.url();
    const events = [];
    const envRows = await query(`SELECT monitor_port, platform_product_code FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`, [clusterIp]);
    const anomalyProduct = await hardwareProductOf(clusterIp, envRows[0]?.platform_product_code);
    const ports = exporterPortsOfEnv(envRows[0], undefined, anomalyProduct);

    try {
        // 查询进程启动时间变化（检测进程重启）
        for (const nodeIp of nodeIps) {
            // 查询最近1小时的进程启动时间变化
            const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(`changes(namedprocess_namegroup_oldest_start_time_seconds{instance="${nodeIp}:${ports.process}"}[1h])`)}`;
            const res = await fetch(url);
            const data = await res.json();

            if (data.status === 'success' && data.data?.result) {
                for (const item of data.data.result) {
                    const changes = parseFloat(item.value?.[1] || 0);
                    if (changes > 0) {
                        const groupname = item.metric?.groupname || 'unknown';
                        events.push({
                            time: new Date().toLocaleString('zh-CN'),
                            type: 'restart',
                            node: nodeIp,
                            detail: groupname
                        });
                    }
                }
            }
        }

        // 查询 up 指标变化（检测采集中断）
        for (const nodeIp of nodeIps) {
            const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(`changes(up{instance="${nodeIp}:${ports.node}"}[24h])`)}`;
            const res = await fetch(url);
            const data = await res.json();

            if (data.status === 'success' && data.data?.result) {
                for (const item of data.data.result) {
                    const changes = parseFloat(item.value?.[1] || 0);
                    if (changes > 0) {
                        events.push({
                            time: new Date().toLocaleString('zh-CN'),
                            type: 'network',
                            node: nodeIp,
                            detail: '采集中断'
                        });
                    }
                }
            }
        }
    } catch (err) {
        log.warn(`[监控] 查询数据异常失败: ${err.message}`);
    }

    return events;
}

/**
 * 扫描集群所有节点进程（共享函数）
 * @param {string} clusterIp - 环境IP
 * @param {Array} customNodes - 可选，自定义节点信息 [{nodeIp, ssh_user, ssh_port, password}]
 * @returns {Promise<{allProcesses: Object, failedNodes: string[]}>}
 *   allProcesses: { processName: { name, path, nodes: [], cmdline, full_cmdline, isSystem } }
 */
async function scanClusterProcesses(clusterIp, customNodes) {
    let envInfo;
    if (customNodes && customNodes.length > 0) {
        // 自定义环境：使用提供的节点信息，统一 password 字段（前端传 ssh_password）
        envInfo = {
            nodes: customNodes.map(n => ({
                nodeIp: n.nodeIp,
                ssh_user: n.ssh_user,
                ssh_port: n.ssh_port || 22,
                password: n.password || n.ssh_password
            }))
        };
    } else {
        envInfo = await getEnvNodes(clusterIp);
    }
    if (!envInfo || envInfo.nodes.length === 0) {
        throw new Error('环境没有节点信息');
    }

    const allProcesses = {};
    const failedNodes = [];
    const nodesWithPassword = envInfo.nodes.filter(n => n.password);

    log.info(`[监控] 扫描集群进程 cluster=${clusterIp}, nodes=${JSON.stringify(nodesWithPassword.map(n => n.nodeIp))}`);

    for (const node of nodesWithPassword) {
        try {
            const result = await installer.listRunningProcesses(
                node.nodeIp, node.ssh_user, node.password, node.ssh_port, [],
                node.productType || envInfo.product, node.hostCommand
            );
            if (result.success) {
                for (const p of result.processes) {
                    const name = p.name;
                    if (!allProcesses[name]) {
                        allProcesses[name] = {
                            name,
                            path: p.path || p.name,
                            nodes: [],
                            cmdline: p.cmdline,
                            full_cmdline: p.full_cmdline,
                            isSystem: isSystemProcess(name),
                        };
                    }
                    allProcesses[name].nodes.push(node.nodeIp);
                }
                log.info(`[监控]   ${node.nodeIp}: 成功 ${result.processes.length} 个进程`);
            } else {
                log.warn(`[监控]   ${node.nodeIp}: 失败 ${result.message}`);
                failedNodes.push(node.nodeIp);
            }
        } catch (err) {
            log.error(`[监控]   ${node.nodeIp}: SSH 异常 ${err.message}`);
            failedNodes.push(node.nodeIp);
        }
    }

    log.info(`[监控] 扫描完成 cluster=${clusterIp}, 汇总=${Object.keys(allProcesses).length} 个进程, 失败=${failedNodes.length}`);
    return { allProcesses, failedNodes, totalNodes: envInfo.nodes.length, nodesWithPassword: nodesWithPassword.length };
}

/**
 * 初始化
 */
function init(pool, hwPool) {
    opsDbPool = pool;
    hwDbPool = hwPool;

    // 监控数据源地址以设置页（数据库）为准，这里注入连接并读一次
    datasource.setPool(pool);
    datasource.refresh().catch(() => {});

    // 定时健康检查已迁移到 env_health.js，由 server.js 在初始化时启动
    // 不再在此处调用 startHealthCheck()

    // 初始化资源泄露检测模块（传入 ops 池和硬件库池）
    // 定时调度已迁移到 ops.js checkScheduledTasks 统一管理
    resourceLeakModule = require('./resource_leak').init(pool, hwPool);

    return router;
}

// SSH 失败退避追踪器已迁移到 env_health.js
// 离线告警通知节流追踪器已迁移到 env_health.js

// SSH 退避函数已迁移到 env_health.js

// 健康检查定时任务已迁移到 env_health.js
// startHealthCheck / doHealthCheck / processEnv / sendOfflineNotification / checkSshConnect
// 不再在 monitor.js 中启动定时器，由 env_health.js 统一管理

// 检查单个节点的 exporter 状态（并行检查 node + process exporter）
// 返回 { restored: boolean, nodeExporter: string, processExporter: string }
async function checkNode(nodeIp, auth, monitorProcesses, product) {
    if (!auth) {
        return { restored: false, nodeExporter: 'skipped', processExporter: 'skipped' };
    }

    // SSH 退避检查：如果节点在退避期内，跳过整个检查（包括端口检测）
    // 但 SCP 节点先尝试通过 SCP API 开启 SSH 端口
    if (!envHealthModule) {
        log.warn(`[监控] 健康检查：envHealthModule 未注入，跳过退避检查`);
    } else if (envHealthModule.isSshBackoffActive(nodeIp, envHealthModule.getHealthCheckIntervalMs())) {
        // SCP 节点：退避期间尝试通过 SCP API 开启 SSH 端口
        const tryAuth = { ssh_user: auth.ssh_user, password: auth.password, productType: product };
        const sshEnabled = await envHealthModule.tryEnableSshPort(nodeIp, tryAuth).catch(() => false);
        if (sshEnabled) {
            // SSH 端口已开启且退避已重置，继续正常检查流程
            log.info(`[监控] 健康检查：${nodeIp} 退避期间 SCP SSH 端口已开启，继续检查`);
        } else {
            const record = envHealthModule.getSshFailTracker().get(nodeIp);
            const remainMin = Math.round((record.backoffUntil - Date.now()) / 60000);
            log.info(`[监控] 健康检查：${nodeIp} SSH 退避中（连续失败 ${record.failCount} 次，剩余 ${remainMin} 分钟），跳过`);
            return { restored: false, nodeExporter: 'backoff', processExporter: 'backoff' };
        }
    }

    try {
        // 根据产品类型获取端口配置
        const ports = config.getExporterPorts(product || 'hci');
        const nodePort = ports.node;
        const processPort = ports.process;

        // 解析监控进程列表
        const processNames = monitorProcesses?.split(',').map(p => p.trim()).filter(Boolean) || [];
        const hasProcessMonitor = processNames.length > 0;

        // 并行检查两个 exporter（如果没有配置进程监控，跳过 process 检测）
        const [nodeStatus, processStatus] = await Promise.all([
            checkNodeExporterStatus(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, 15000, nodePort, auth),
            hasProcessMonitor
                ? checkProcessExporterStatus(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, 15000, processPort, auth)
                : Promise.resolve('skipped')
        ]);

        const nodeFailed = nodeStatus.startsWith('failed:');
        const procFailed = hasProcessMonitor && processStatus.startsWith('failed:');

        if (nodeFailed || procFailed) {
            if (nodeFailed) {
                log.warn(`[监控] 健康检查：${nodeIp} node_exporter 异常(node=${nodeStatus})，尝试恢复`);
            }
            if (procFailed) {
                log.warn(`[监控] 健康检查：${nodeIp} process_exporter 异常(proc=${processStatus})，尝试恢复`);
            }

            // 先测试 SSH 连接是否可达，只有 SSH 可达才执行恢复
            const sshOk = await envHealthModule.checkSshConnect(nodeIp, auth).catch(err => {
                // 提取 exit code 用于退避策略
                const exitCodeMatch = err.message.match(/exit code=(\d+)/);
                const exitCode = exitCodeMatch ? parseInt(exitCodeMatch[1]) : -1;
                envHealthModule.recordSshFailure(nodeIp, envHealthModule.getHealthCheckIntervalMs(), exitCode);
                const hint = exitCode === 5 ? '（认证失败，可能是密码错误或IP被封禁）' : '';
                log.warn(`[监控] 健康检查：${nodeIp} SSH 连接失败(${err.message})${hint}，跳过恢复`);
                return false;
            });

            if (!sshOk) {
                return { restored: false, nodeExporter: nodeStatus, processExporter: processStatus };
            }

            // SSH 连接成功，重置失败记录
            envHealthModule.resetSshFailure(nodeIp);

            const restored = await rebuildExporter(nodeIp, auth, monitorProcesses);
            // 恢复后重新检测最新状态
            const postNodeStatus = await checkNodeExporterStatus(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, 15000, nodePort, auth);
            const postProcessStatus = hasProcessMonitor
                ? await checkProcessExporterStatus(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, 15000, processPort, auth)
                : 'skipped';
            return { restored, nodeExporter: postNodeStatus, processExporter: postProcessStatus };
        }
        // 端口正常，直接返回检测结果
        return { restored: false, nodeExporter: nodeStatus, processExporter: processStatus };
    } catch (err) {
        log.error(`[监控] 健康检查：${nodeIp} 检测异常: ${err.message}`);
        return { restored: false, nodeExporter: 'error', processExporter: 'error' };
    }
}

/**
 * SSH 到节点读取所有进程的 comm/exe/cmdline，构建按 comm 索引的映射表
 * 用于 process_exporter config.yml 生成时使用实际值而非推测值
 * @param {string} nodeIp - 节点 IP
 * @param {object} auth - 认证信息 { ssh_user, ssh_port, password }
 * @returns {Promise<Map<string, {comm: string, exe: string, cmdline: string}>>}
 */
async function discoverProcessInfo(nodeIp, auth) {
    const CMD = `for pid in $(ls /proc/ | grep -E "^[0-9]+$"); do [ -f /proc/$pid/comm ] || continue; comm=$(cat /proc/$pid/comm 2>/dev/null); exe=$(readlink /proc/$pid/exe 2>/dev/null); cmdline=$(cat /proc/$pid/cmdline 2>/dev/null | tr '\\0' ' '); [ -z "$comm" ] && continue; echo "$pid|$comm|$exe|$cmdline"; done`;
    try {
        const result = await ssh.execCommandOnHost(
            nodeIp, auth.ssh_user, auth.password, CMD, auth.ssh_port, 30000,
            auth.productType, auth.hostCommand
        );
        if (result.code !== 0 || !result.output) {
            log.warn(`[监控] ${nodeIp} 读取进程信息失败: code=${result.code}`);
            return null;
        }
        const processMap = new Map(); // comm_lowercase -> [{comm, exe, cmdline}]
        const cmdlineIndex = new Map(); // cmdline_first_word_lowercase -> [{comm, exe, cmdline}]
        const lines = result.output.split('\n');
        for (const line of lines) {
            const sep = line.indexOf('|');
            if (sep < 0) continue;
            const rest = line.substring(sep + 1);
            const sep2 = rest.indexOf('|');
            if (sep2 < 0) continue;
            const comm = rest.substring(0, sep2);
            const rest2 = rest.substring(sep2 + 1);
            const sep3 = rest2.indexOf('|');
            if (sep3 < 0) continue;
            const exe = rest2.substring(0, sep3);
            const cmdline = rest2.substring(sep3 + 1);
            if (!comm || comm.length < 2) continue;
            // 跳过内核线程（comm 含 / 或为空）
            if (comm.startsWith('[') || comm.includes('/')) continue;
            const entry = { comm, exe, cmdline: cmdline.trim() };
            // 按 comm 索引（保留所有，不去重——多个进程可能共享同一截断 comm）
            const commKey = comm.toLowerCase();
            if (!processMap.has(commKey)) processMap.set(commKey, []);
            processMap.get(commKey).push(entry);
            // 按 cmdline 首词索引（cmdline 首词通常是进程的实际名称，能区分截断 comm 无法区分的进程）
            const firstWord = cmdline.trim().split(/\s+/)[0] || '';
            if (firstWord) {
                const cwKey = firstWord.toLowerCase();
                if (!cmdlineIndex.has(cwKey)) cmdlineIndex.set(cwKey, []);
                cmdlineIndex.get(cwKey).push(entry);
                // 如果首词是完整路径，也按短名索引（如 /sf/bin/alert-pushd → alert-pushd）
                const fwShort = firstWord.split('/').pop().toLowerCase();
                if (fwShort && fwShort.length > 1 && fwShort !== cwKey) {
                    if (!cmdlineIndex.has(fwShort)) cmdlineIndex.set(fwShort, []);
                    cmdlineIndex.get(fwShort).push(entry);
                }
            }
            // supervisor 包装的进程：supervisor -w /path/to/script 形式中
            // -w 后面的路径是实际的脚本/程序路径，将其短名也加入 cmdlineIndex
            const wMatch = cmdline.match(/-w\s+(\S+)/);
            if (wMatch && wMatch[1]) {
                const wPath = wMatch[1];
                const wShort = wPath.split('/').pop().toLowerCase();
                if (wShort && wShort.length > 1) {
                    if (!cmdlineIndex.has(wShort)) cmdlineIndex.set(wShort, []);
                    cmdlineIndex.get(wShort).push(entry);
                }
            }
            // bash/sh 包装的脚本：/bin/bash /path/to/script.sh 形式
            // 第二个参数通常是脚本路径，将其短名加入 cmdlineIndex
            if (firstWord === '/bin/bash' || firstWord === '/bin/sh' || firstWord === '/usr/bin/bash' || firstWord === '/usr/bin/sh') {
                const scriptArg = cmdline.trim().split(/\s+/)[1] || '';
                if (scriptArg.startsWith('/') && scriptArg.length > 3) {
                    const scriptShort = scriptArg.split('/').pop().toLowerCase();
                    if (scriptShort && scriptShort.length > 1) {
                        if (!cmdlineIndex.has(scriptShort)) cmdlineIndex.set(scriptShort, []);
                        cmdlineIndex.get(scriptShort).push(entry);
                    }
                }
            }
        }
        log.info(`[监控] ${nodeIp} 发现 ${processMap.size} 个 comm 进程, ${cmdlineIndex.size} 个 cmdline 进程`);
        return { commIndex: processMap, cmdlineIndex };
    } catch (err) {
        log.error(`[监控] ${nodeIp} discoverProcessInfo 异常: ${err.message}`);
        return null;
    }
}

/**
 * 统一的重启 exporter 函数
 * @param {string} nodeIp - 节点 IP
 * @param {object} auth - 认证信息 { ssh_user, ssh_port, password }
 * @param {string[]} processNames - 要监控的进程列表
 * @param {string} [clusterIp] - 集群管理 IP（用于检测升级状态）
 * @returns {Promise<{nodeExporter, processExporter}>}
 */
async function doRestartExporter(nodeIp, auth, processNames, clusterIp, hciPassword) {
    const product = auth.productType || 'hci';
    const hostCommand = auth.hostCommand || 'ssh_host';
    const exec = (cmd, timeout = 120000) =>
        ssh.execCommandOnHost(nodeIp, auth.ssh_user, auth.password, cmd, auth.ssh_port, timeout, product, hostCommand);
    // 检查集群是否正在升级，升级中跳过整个恢复流程
    if (clusterIp && hciPassword) {
        const productConfig = config.loadProductsConfig()[product] || config.loadProductsConfig().hci;
        // product 无法区分涉密环境（hardware_db 统一返回 hci/scp），
        // 需按前台 sm_mode 实时判定：涉密用 sysadmin，否则用配置的 front_user
        const frontUser = await hciClient.resolveFrontUser(clusterIp, productConfig.front_user);
        const { upgrading, status } = await hciClient.isClusterUpgrading(clusterIp, hciPassword, frontUser);
        if (upgrading) {
            log.warn(`[监控] ${nodeIp} 集群 ${clusterIp} 正在升级(status=${status})，跳过 exporter 重启`);
            return { nodeExporter: 'upgrading', processExporter: 'upgrading' };
        }
    }

    const OPS_DIR = config.loadMonitorConfig().exporter_install_dir || '/sf/data/local/ops_monitoring_file';
    const ports = config.getExporterPorts(product);
    const nodePort = ports.node;
    const processPort = ports.process;

    log.info(`[监控] ${nodeIp} 开始重启 exporter (product=${product}, nodePort=${nodePort}, processPort=${processPort})`);

    // 检测远程节点架构
    const archCheck = await exec(`uname -m`, 5000);
    const remoteArch = (archCheck.output || '').trim();
    // file 输出格式与 uname -m 不同：x86_64 机器 file 显示 "x86-64"，需要统一匹配
    const isArmNode = remoteArch === 'aarch64';
    log.info(`[监控] ${nodeIp} 架构: ${remoteArch}`);

    // 放通防火墙端口（使用 grep 精确检查，避免 iptables -C 因宽泛 ACCEPT 规则永远返回 0；
    // 正则用单引号包裹 'dpt:PORT( |$)' ，$ 不被 bash 展开，端口号精确匹配不会误判 9100/19100）
    log.info(`[监控] ${nodeIp} 放通防火墙端口...`);
    const fwCmd = `for port in ${nodePort} ${processPort}; do iptables -L INPUT -n --line-numbers | grep -qE 'dpt:'$port'( |$)' || iptables -I INPUT 1 -p tcp --dport $port -j ACCEPT; done; echo ok`;
    const fwResult = await exec(fwCmd, 15000);
    log.info(`[监控] ${nodeIp} 防火墙规则: code=${fwResult.code}, output=${fwResult.output?.trim()}`);

    // 检查 node_exporter 二进制
    log.info(`[监控] ${nodeIp} 检查 node_exporter...`);
    const nodeBinCheck = await exec(
        `file ${OPS_DIR}/node_exporter/node_exporter 2>/dev/null || echo "NOT_FOUND"`, 10000);

    const nodeBinOutput = (nodeBinCheck.output || '').toLowerCase();
    const nodeNotFound = nodeBinOutput.includes('not_found') || nodeBinOutput.includes('no such file');
    log.info(`[监控] ${nodeIp} node_exporter binary: ${nodeBinCheck.output?.trim() || 'N/A'}`);
    // 架构匹配：ARM 节点要求输出含 aarch64/arm64，x86 节点要求输出含 x86 但不含 aarch64
    const nodeWrongArch = !nodeNotFound && !nodeBinOutput.includes('not_found') &&
        ((isArmNode && !nodeBinOutput.includes('aarch64') && !nodeBinOutput.includes('arm64')) ||
         (!isArmNode && (nodeBinOutput.includes('aarch64') || nodeBinOutput.includes('arm64'))));

    if (nodeNotFound) {
        log.info(`[监控] ${nodeIp} node_exporter 二进制不存在，重新部署`);
        await installer.installNodeExporter(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, product, hostCommand);
    } else if (nodeWrongArch) {
        log.info(`[监控] ${nodeIp} node_exporter 架构错误(${nodeBinCheck.output?.substring(0,50)})，重新部署`);
        await installer.installNodeExporter(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, product, hostCommand);
    } else {
        // 重启 node_exporter（确保二进制可执行）
        log.info(`[监控] ${nodeIp} 停止旧进程并重启...`);
        const nodeServiceFile = `[Unit]
Description=Ops Platform Node Exporter
After=network.target

[Service]
Type=simple
ExecStart=${OPS_DIR}/node_exporter/node_exporter --web.listen-address=:${nodePort}
Restart=always
RestartSec=10s
StartLimitInterval=0

[Install]
WantedBy=multi-user.target`;

        const nodeServiceB64 = Buffer.from(nodeServiceFile).toString('base64');
        const nodeRestartCmd = [
            `systemctl reset-failed node-exporter 2>/dev/null || true`,
            `pkill -9 node-exporter 2>/dev/null || true`,
            `chmod +x ${OPS_DIR}/node_exporter/node_exporter`,
            `echo '${nodeServiceB64}' | base64 -d > /etc/systemd/system/node-exporter.service`,
            `systemctl daemon-reload`,
            `systemctl enable node-exporter`,
            `systemctl restart node-exporter`,
            `sleep 3`,
            `systemctl restart node-exporter && sleep 4 && (ss -tlnp | grep -q ":${nodePort}" && echo "ACTIVE" || echo "FAILED: port ${nodePort} not listening")`,
        ].join('; ');
        const result = await exec(nodeRestartCmd, 30000);
        log.info(`[监控] ${nodeIp} node_exporter restart: code=${result.code}, output=${result.output?.substring(0, 150)}`);
    }

    // process_exporter（即使没有配置监控进程也安装，用默认空配置）
    let processExporter = 'skipped';
    const processBinCheck = await exec(
        `file ${OPS_DIR}/process_exporter/process_exporter 2>/dev/null || echo "NOT_FOUND"`, 10000);

    const processBinOutput = (processBinCheck.output || '').toLowerCase();
    const processNotFound = processBinOutput.includes('not_found') || processBinOutput.includes('no such file');
    log.info(`[监控] ${nodeIp} process_exporter check: notFound=${processNotFound}, output=${processBinCheck.output?.substring(0, 50)}`);
    const processWrongArch = !processNotFound &&
        ((isArmNode && !processBinOutput.includes('aarch64') && !processBinOutput.includes('arm64')) ||
         (!isArmNode && (processBinOutput.includes('aarch64') || processBinOutput.includes('arm64'))));

    if (processNotFound) {
        log.info(`[监控] ${nodeIp} process_exporter 二进制不存在，重新部署`);
        await installer.installProcessExporter(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, processNames, product, hostCommand);
    } else if (processWrongArch) {
        log.info(`[监控] ${nodeIp} process_exporter 架构错误(${processBinCheck.output?.substring(0,50)})，重新部署`);
        await installer.installProcessExporter(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, processNames, product, hostCommand);
    } else {
        // 读取节点实际进程信息（comm/exe/cmdline），用实际值生成配置
        const processInfoMap = await discoverProcessInfo(nodeIp, auth);
        const { config: configContent } = installer.makeProcessServiceFile(processPort, processNames, processInfoMap);
        // 用 SCP 上传 config.yml 而非 base64 内联命令行，避免进程过多时命令行超长（spawn E2BIG）
        await exec(`mkdir -p ${OPS_DIR}/process_exporter`, 10000);
        const configWriteResult = await ssh.writeRemoteFile(nodeIp, auth.ssh_user, auth.password,
            `${OPS_DIR}/process_exporter/config.yml`, configContent, auth.ssh_port, 20000);
        log.info(`[监控] ${nodeIp} config.yml 更新: code=${configWriteResult.code}`);

        // 重启 process_exporter
        const processServiceFile = `[Unit]
Description=Ops Platform Process Exporter
After=network.target

[Service]
Type=simple
ExecStart=${OPS_DIR}/process_exporter/process_exporter --web.listen-address=:${processPort} --config.path ${OPS_DIR}/process_exporter/config.yml
Restart=always
RestartSec=10s
StartLimitInterval=0

[Install]
WantedBy=multi-user.target`;

        const processServiceB64 = Buffer.from(processServiceFile).toString('base64');
        const processRestartCmd = [
            `systemctl reset-failed process-exporter 2>/dev/null || true`,
            `pkill -9 process-exporter 2>/dev/null || true`,
            `chmod +x ${OPS_DIR}/process_exporter/process_exporter`,
            `echo '${processServiceB64}' | base64 -d > /etc/systemd/system/process-exporter.service`,
            `systemctl daemon-reload`,
            `systemctl enable process-exporter`,
            `systemctl restart process-exporter && sleep 4 && (ss -tlnp | grep -q ":${processPort}" && echo "ACTIVE" || echo "FAILED: port ${processPort} not listening")`,
        ].join('; ');
        const processResult = await exec(processRestartCmd, 20000);
        log.info(`[监控] ${nodeIp} process_exporter restart: code=${processResult.code}, output=${processResult.output?.substring(0, 100)}`);
    }

    // 检测状态
    await new Promise(r => setTimeout(r, 2000));
    log.info(`[监控] ${nodeIp} 检测 exporter 状态...`);
    const nodeExporter = await checkNodeExporterStatus(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, 15000, nodePort, auth);
    // process_exporter 总是检测（即使没有配置监控进程，也已安装并运行）
    const processStatus = await checkProcessExporterStatus(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, 15000, processPort, auth);
    log.info(`[监控] ${nodeIp} 状态检测完成: node=${nodeExporter}, process=${processStatus}`);

    // 只要 process_exporter 可用，就同步写入 Prometheus target 文件并重载，
    // 避免 target 文件缺失导致进程数据无法被抓取（修复"进程运行状态无数据"）。
    // 不依赖外层"新增节点"(missingNodeIps) 判定，任何恢复路径都能补齐 target。
    if (processStatus === 'ok' && clusterIp) {
        try {
            await targets.writeProcessTarget(nodeIp, clusterIp, (processNames || []).join(','), processPort);
            await targets.reloadPrometheus();
            log.info(`[监控] ${nodeIp} 已写入/刷新 process target (${processPort})`);
        } catch (err) {
            log.error(`[监控] ${nodeIp} 写入 process target 失败: ${err.message}`);
        }
    }

    return { nodeExporter, processExporter: processStatus };
}

// 重建 exporter（服务文件被删除后的恢复）- 现在调用统一的 doRestartExporter
// 返回是否恢复成功
async function rebuildExporter(nodeIp, auth, monitorProcesses) {
    const processNames = monitorProcesses?.split(',').map(p => p.trim()).filter(Boolean) || [];

    try {
        const result = await doRestartExporter(nodeIp, auth, processNames);
        const success = result.nodeExporter === 'ok';
        if (success) {
            log.info(`[监控] ${nodeIp} exporter 恢复成功`);
            return true;
        } else {
            log.error(`[监控] ${nodeIp} exporter 恢复失败，状态: node=${result.nodeExporter}, process=${result.processExporter}`);
            return false;
        }
    } catch (err) {
        log.error(`[监控] ${nodeIp} 恢复失败: ${err.message}`);
        return false;
    }
}

/**
 * 统一查询接口
 */
function query(sql, params) {
    return opsDbPool.query(sql, params).then(([rows]) => rows);
}

/**
 * 从 hardware_db 获取环境所有节点的认证信息
 * @param {string} clusterIp - 集群 IP
 * @returns {Promise<{nodes: [{nodeIp, ssh_user, ssh_port, password}], product, nodeList: string[]}>}
 */
async function getEnvNodes(clusterIp) {
    try {
        // 取集群 product + node_list（收编到封装层）
        let clusterInfo = await hardwareDb.getClusterProductAndNodeList(clusterIp);

        // SINGLE 环境回退：hardware_db.environment.cluster_ip 为 NULL，按 cluster_ip 查不到；
        // 此时 env_info.cluster_ip 实际是 manage_ip，按 manage_ip 反查 environment。
        if (!clusterInfo) {
            const byManageIp = await hardwareDb.getClusterProductAndNodeListByManageIp(clusterIp);
            if (byManageIp) {
                log.info(`[认证] ${clusterIp} 按 cluster_ip 未命中，回退 manage_ip 反查命中（SINGLE 环境）`);
                clusterInfo = byManageIp;
            }
        }
        if (!clusterInfo) return null;

        const product = (clusterInfo.product || 'hci').toLowerCase();
        const nodeList = (() => {
            const raw = clusterInfo.node_list;
            if (!raw) return [];
            if (typeof raw === 'string') {
                try { return JSON.parse(raw); } catch { return raw.split(','); }
            }
            return raw;
        })();

        // 从配置文件获取 SSH 配置
        const sshConfig = config.getProductSshConfig(product);
        if (!sshConfig) {
            log.error(`[认证] 产品类型 ${product} 无 SSH 配置`);
            return null;
        }

        // 查询该集群所有节点（按 product 分流：HCI → node 表，SCP → vnode 表，封装层内部处理）
        let nRows = await hardwareDb.getNodes(product, clusterIp);
        if (nRows.length === 0) {
            // 兜底：尝试另一类型的节点表
            const fallbackProduct = product === 'hci' ? 'scp' : 'hci';
            log.info(`[认证] ${clusterIp} 在 ${product} 节点表无数据，尝试 ${fallbackProduct}`);
            nRows = await hardwareDb.getNodes(fallbackProduct, clusterIp);
        }
        if (nRows.length === 0) {
            log.warn(`[认证] ${clusterIp} 在 node/vnode 表均无节点数据`);
            return null;
        }

        // 密码后缀（某些产品需要加 sangfornetwork）
        // 注意：部分环境数据库中密码已包含后缀，需避免重复添加
        const passwordSuffix = sshConfig?.password_suffix || '';

        const nodes = nRows.map(n => {
            let password = n.manage_pwd;
            if (password && passwordSuffix && !password.endsWith(passwordSuffix)) {
                password = password + passwordSuffix;
            }
            return {
                nodeIp: n.manage_ip,
                ssh_user: sshConfig.ssh_user,
                ssh_port: sshConfig.ssh_port,
                password: password,
                productType: product,
                hostCommand: sshConfig.host_command || 'ssh_host'
            };
        }).filter(n => n.nodeIp);

        return { nodes, product, nodeList };
    } catch (err) {
        log.error(`[认证] 获取环境 ${clusterIp} 节点信息失败: ${err.message}`);
        return null;
    }
}

/**
 * 安装单个节点的 exporter
 * @param {object} node - 节点信息
 * @param {string} envName - 环境名
 * @param {string[]} processList - 该节点要监控的进程名
 * @param {object} options - { monitor_port }
 */
/**
 * 读取产品最新进程模板（目录 Service/api_server/config/process_templates/<product>/*.json）。
 * 环境接入时用于生成默认的 process_exporter 监控进程列表。
 */
function loadLatestProcessTemplate(product) {
    try {
        const fs = require('fs');
        const path = require('path');
        const productDir = path.join(__dirname, '../config/process_templates', product);
        if (!fs.existsSync(productDir)) return null;
        const files = fs.readdirSync(productDir).filter(f => f.endsWith('.json')).sort().reverse();
        if (!files.length) return null;
        return JSON.parse(fs.readFileSync(path.join(productDir, files[0]), 'utf8'));
    } catch (e) {
        log.warn(`[监控] 加载 ${product} 进程模板失败: ${e.message}`);
        return null;
    }
}

async function installNode(node, envName, processList = [], options = {}) {
    const { nodeIp, ssh_user, ssh_port, password, productType } = node;
    const product = productType || 'hci';
    const ports = config.getExporterPorts(product);
    const port = options.monitor_port || ports.node;

    log.info(`[监控] 安装节点 ${nodeIp} user=${ssh_user} port=${ssh_port}`);

    // 按所选组件安装 node_exporter（默认安装，保持旧接口行为）
    let nodeStatus = 'skipped';
    let nodeError = null;
    if (options.install_node !== false) {
        const nodeResult = await installer.installNodeExporter(nodeIp, ssh_user, password, ssh_port, product, node.hostCommand);
        nodeStatus = nodeResult.success ? 'ok' : 'failed';
        nodeError = nodeResult.success ? null : nodeResult.message;
        // 写 node target（使用产品对应的端口）
        await targets.writeNodeTarget(nodeIp, envName, ports.node);
    }

    // 安装 process_exporter（旧调用：配置了进程才装；接入组件显式要求时也装）
    let processStatus = 'skipped';
    let processError = null;
    const shouldInstallProcess = options.install_process === true || processList.length > 0;
    if (shouldInstallProcess && processList.length > 0) {
        const procResult = await installer.installProcessExporter(
            nodeIp, ssh_user, password, ssh_port, processList, product, node.hostCommand
        );
        if (procResult.success) {
            processStatus = 'ok';
            await targets.writeProcessTarget(nodeIp, envName, processList.join(','), ports.process);
        } else {
            processStatus = 'failed';
            processError = procResult.message;
            log.error(`[监控] 节点 ${nodeIp} process_exporter 安装失败: ${processError}`);
        }
    } else if (shouldInstallProcess) {
        processStatus = 'failed';
        processError = '未提供进程名，无法生成进程采集配置';
    }

    return { nodeIp, nodeExporter: nodeStatus, processExporter: processStatus, processError, processes: {}, error: nodeError };
}

/**
 * POST /api/monitor/enable
 * 自动 SSH 安装 node_exporter + process_exporter 到环境所有节点
 * 参数：{ clusterIp, monitor_port, monitor_processes }
 * monitor_processes: 全局进程名逗号分隔，平台会 SSH 到每个节点获取进程后自动匹配
 */
router.post('/api/monitor/enable', async (req, res, next) => {
    try {
        const ip = req.body?.clusterIp;
        if (req.productCode && ip && !await productScope.ownsEnvironments(opsDbPool, [ip])) {
            const envKey = 'cluster-' + ip;
            const evidence = await require('../../export_service/hardware_adapter').getBatchByKeys([envKey]);
            if (canonicalProduct(evidence.get(envKey)?.sourceProduct) === req.productCode) {
                await query(`INSERT INTO env_info (env_key, cluster_ip, env_type, platform_product_code)
                    VALUES (?, ?, 'CLUSTER', ?) ON DUPLICATE KEY UPDATE id=id`, [envKey, ip, req.productCode]);
            }
            if (!await productScope.ownsEnvironments(opsDbPool, [ip])) {
                return res.status(404).json({code: 1, msg: '当前产品下找不到该环境'});
            }
        }
        await handleEnable(req, res);
    } catch (error) { next(error); }
});
            
/**
 * POST /api/monitor/disable
 * 停止所有节点 exporter + 清理 targets
 */
router.post('/api/monitor/disable', async (req, res) => {
    try {
        const { clusterIp } = req.body;

        if (!clusterIp) {
            return res.json({ code: 1, msg: '缺少环境IP' });
        }

        const envRows = await query(
            `SELECT monitor_nodes FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`,
            [clusterIp]
        );
        const env = envRows[0];

        // 获取认证（任一节点密码即可）和节点列表
        const envInfo = await getEnvNodes(clusterIp);
        let nodeIps = [];
        try {
            const nodesData = env?.monitor_nodes ? JSON.parse(env.monitor_nodes) : null;
            nodeIps = nodesData?.nodes ? Object.keys(nodesData.nodes) : [];
        } catch {
            nodeIps = [];
        }

        // 如果 monitor_nodes 节点不全，从 hardware_db 补充缺失的节点
        if (envInfo?.nodes) {
            const hwNodeIps = envInfo.nodes.filter(n => n.password).map(n => n.nodeIp);
            for (const ip of hwNodeIps) {
                if (!nodeIps.includes(ip)) {
                    nodeIps.push(ip);
                    log.info(`[监控] 补充缺失节点 ${ip}（monitor_nodes 中不存在）`);
                }
            }
        }

        if (nodeIps.length === 0) {
            log.warn(`[监控] 禁用监控 cluster=${clusterIp} 无节点信息，跳过卸载`);
            // 仍然清理数据库状态
            await query(`UPDATE env_info SET monitor_enabled = 0, monitor_enabled_at = NULL, monitor_port = 9100, monitor_processes = NULL, monitor_nodes = NULL, series_estimate = NULL WHERE cluster_ip = ?${productScope.writeClause()}`, [clusterIp]);
            return res.json({ code: 0, msg: '监控已禁用（无节点信息）' });
        }

        let firstAuth = null;
        if (envInfo?.nodes.length > 0) {
            firstAuth = envInfo.nodes.find(n => n.password) || envInfo.nodes[0];
        }

        // 卸载每个节点
        for (const nodeIp of nodeIps) {
            if (firstAuth) {
                await installer.uninstallExporter(
                    nodeIp, firstAuth.ssh_user, firstAuth.password, firstAuth.ssh_port, 'all',
                    firstAuth.productType, firstAuth.hostCommand
                );
            }
            await targets.deleteTarget(nodeIp);
        }

        if (firstAuth) {
            await targets.reloadPrometheus();
        }

        // 更新数据库
        await query(
            `UPDATE env_info
             SET monitor_enabled = 0,
                 monitor_enabled_at = NULL,
                 monitor_port = 9100,
                 monitor_processes = NULL,
                 monitor_nodes = NULL,
                 series_estimate = NULL
             WHERE cluster_ip = ?${productScope.writeClause()}`,
            [clusterIp]
        );

        log.info(`[监控] 禁用成功 cluster=${clusterIp} 节点数=${nodeIps.length}`);
        res.json({ code: 0, msg: '监控已禁用' });

    } catch (err) {
        log.error(`[监控] 禁用失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * 重启监控（环境重启后 exporter 退出了，只需重启服务）
 * POST /api/monitor/restart
 */
// 测试用路由
router.post('/api/monitor/restart_test', async (req, res) => {
    res.json({ code: 0, msg: 'restart_test 路由正常' });
});

router.post('/api/monitor/restart', async (req, res) => {
    try {
        const { clusterIp } = req.body;
        if (!clusterIp) {
            return res.json({ code: 1, msg: '缺少 clusterIp' });
        }

        log.info(`[监控] 重启 exporter clusterIp=${clusterIp}`);

        const rows = await query(`SELECT * FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`, [clusterIp]);
        const env = rows[0];

        if (!env) {
            return res.json({ code: 1, msg: '环境不存在' });
        }

        if (!env.monitor_enabled) {
            return res.json({ code: 1, msg: '监控未启用' });
        }

        // 解析 monitor_nodes（可能是 {nodes:{...}} 或直接的 {ip:{...}} 格式）
        let monitorNodesObj = {};
        try {
            const monitorNodes = typeof env.monitor_nodes === 'string' ? JSON.parse(env.monitor_nodes) : env.monitor_nodes;
            // 兼容两种格式：{nodes: {ip: ...}} 或 {ip: ...}
            monitorNodesObj = monitorNodes?.nodes || monitorNodes || {};
        } catch {}

        // 获取节点认证信息（包含所有集群节点，用于检测新节点）
        const envInfo = await getEnvNodes(clusterIp);
        if (!envInfo?.nodes || envInfo.nodes.length === 0) {
            return res.json({ code: 1, msg: '无节点认证信息，请重新启用监控' });
        }

        // 构建认证 map（包含所有集群节点）
        const nodeAuthMap = {};
        for (const node of envInfo.nodes) {
            if (node.password) {
                nodeAuthMap[node.nodeIp] = node;
            }
        }

        // 获取所有集群节点 IP（已有的 + 新检测到的）
        const allNodeIps = Object.keys(nodeAuthMap);
        const existingNodeIps = Object.keys(monitorNodesObj);
        const missingNodeIps = allNodeIps.filter(ip => !existingNodeIps.includes(ip));

        if (missingNodeIps.length > 0) {
            log.info(`[监控] 检测到 ${missingNodeIps.length} 个新节点待添加: ${missingNodeIps.join(', ')}`);
        }

        if (allNodeIps.length === 0) {
            return res.json({ code: 1, msg: '无节点信息，请重新启用监控' });
        }
        const processNames = dedupProcessList(env.monitor_processes?.split(',').map(p => p.trim()).filter(Boolean) || []);

        // 获取 HCI 前台密码（用于检测升级状态）
        let hciPassword = null;
        try {
            const nodeAuth = await hardwareDb.getNodePassword(clusterIp);
            if (nodeAuth && nodeAuth.password) hciPassword = nodeAuth.password;
        } catch (err) {
            log.warn(`[监控] 获取 HCI 密码失败: ${err.message}`);
        }

        // 单节点重启函数（并行执行）
        async function restartNodeParallel(nodeIp) {
            const auth = nodeAuthMap[nodeIp];
            if (!auth) {
                return { nodeIp, status: 'failed', message: '无认证信息' };
            }

            try {
                const result = await doRestartExporter(nodeIp, auth, processNames, clusterIp, hciPassword);
                const nodeOk = result.nodeExporter === 'ok';
                log.info(`[监控] ${nodeIp} 重启结果: ${nodeOk ? '成功' : '失败'} (node=${result.nodeExporter}, process=${result.processExporter})`);
                return {
                    nodeIp,
                    status: nodeOk ? 'success' : 'failed',
                    nodeExporter: result.nodeExporter,
                    processExporter: result.processExporter,
                };
            } catch (err) {
                log.error(`[监控] 重启失败 ${nodeIp}: ${err.message}`);
                return { nodeIp, status: 'failed', message: err.message };
            }
        }

        // 并行执行所有节点重启（错开 500ms 避免并发 SSH 连接过多）
        log.info(`[监控] 开始并行重启 ${allNodeIps.length} 个节点（其中 ${missingNodeIps.length} 个新节点）...`);
        const results = await Promise.all(allNodeIps.map((nodeIp, index) =>
            new Promise(resolve => setTimeout(() => resolve(restartNodeParallel(nodeIp)), index * 500))
        ));
        const successCount = results.filter(r => r.status === 'success').length;
        const failCount = results.filter(r => r.status !== 'success').length;
        log.info(`[监控] 重启完成: ${successCount} 成功, ${failCount} 失败`);

        // 更新数据库中的节点状态
        try {
            let monitorNodes = typeof env.monitor_nodes === 'string' ? JSON.parse(env.monitor_nodes) : (env.monitor_nodes || {});
            // 兼容两种格式：{nodes: {ip: ...}} 或 {ip: ...}
            const nodesObj = monitorNodes.nodes || monitorNodes;
            for (const result of results) {
                // 更新或新增节点状态
                if (!nodesObj[result.nodeIp]) {
                    nodesObj[result.nodeIp] = { status: 'installed', installedAt: new Date().toISOString(), processes: {} };
                }
                nodesObj[result.nodeIp].status = result.status;
                nodesObj[result.nodeIp].nodeExporter = result.nodeExporter;
                nodesObj[result.nodeIp].processExporter = result.processExporter;
                nodesObj[result.nodeIp].lastCheck = new Date().toISOString();
            }
            await query(`UPDATE env_info SET monitor_nodes = ?, monitor_processes = ? WHERE cluster_ip = ?${productScope.writeClause()}`, [JSON.stringify(monitorNodes), processNames.join(','), clusterIp]);
            log.info(`[监控] 更新节点状态 cluster=${clusterIp}，新增 ${missingNodeIps.length} 个节点，进程 ${processNames.length} 个`);

            // 为新节点创建 Prometheus target 文件
            if (missingNodeIps.length > 0) {
                try {
                    const processNames = dedupProcessList(env.monitor_processes?.split(',').map(p => p.trim()).filter(Boolean) || []);
                    const restartPorts = config.getExporterPorts(envInfo.product || 'hci');
                    for (const nodeIp of missingNodeIps) {
                        await targets.writeNodeTarget(nodeIp, env.cluster_ip, restartPorts.node);
                        await targets.writeProcessTarget(nodeIp, env.cluster_ip, processNames.join(','), restartPorts.process);
                        log.info(`[监控] 创建 Prometheus target 文件: ${nodeIp} (node=${restartPorts.node}, process=${restartPorts.process})`);
                    }
                    await targets.reloadPrometheus();
                    log.info(`[监控] Prometheus 配置已重新加载`);
                } catch (err) {
                    log.error(`[监控] 创建 Prometheus target 文件失败: ${err.message}`);
                }
            }
        } catch (err) {
            log.error(`[监控] 更新节点状态失败: ${err.message}`);
        }

        const message = `重启完成：${successCount} 成功，${failCount} 失败`;
        log.info(`[监控] 重启完成 cluster=${clusterIp} ${message}`);

        res.json({
            code: failCount > 0 ? 2 : 0,
            msg: message,
            data: { successCount, failCount, results }
        });

    } catch (err) {
        log.error(`[监控] 重启失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * POST /api/monitor/custom-env
 * 添加自定义环境并启用监控（不依赖 hardware_db）
 * 参数：{ cluster_ip, product, nodes, monitor_port, monitor_processes }
 */
router.post('/api/monitor/custom-env', async (req, res) => {
    try {
        const { cluster_ip, product, nodes, monitor_port, monitor_processes } = req.body;

        if (!cluster_ip) {
            return res.json({ code: 1, msg: '缺少集群IP' });
        }
        if (!nodes || !Array.isArray(nodes) || nodes.length === 0) {
            return res.json({ code: 1, msg: '缺少节点信息' });
        }

        // 校验每个节点的必填字段
        for (const node of nodes) {
            if (!node.nodeIp) {
                return res.json({ code: 1, msg: '节点IP不能为空' });
            }
            if (!node.ssh_password) {
                return res.json({ code: 1, msg: `节点 ${node.nodeIp} 缺少SSH密码` });
            }
        }

        // 创建/更新 env_info 记录
        // env_key 为 NOT NULL + UNIQUE，必须显式赋值，否则默认 '' 会与历史空 env_key 行冲突，
        // 导致 ON DUPLICATE KEY 误命中它而非按 cluster_ip 唯一键工作
        const envKey = `cluster-${cluster_ip}`;
        const productCode = canonicalProduct(product || req.productCode);
        if (req.productCode && req.productCode !== productCode) {
            return res.status(409).json({code: 1, msg: '环境产品与当前选择不一致'});
        }
        await query(
            `INSERT INTO env_info (env_key, cluster_ip, platform_product_code, collect_enabled, inspect_enabled, notify_enabled, monitor_enabled, create_time, update_time)
             VALUES (?, ?, ?, 0, 0, 0, 0, NOW(), NOW())
             ON DUPLICATE KEY UPDATE update_time = IF(? IS NULL OR platform_product_code = ?, NOW(), update_time)`,
            [envKey, cluster_ip, productCode, req.productCode || null, req.productCode || null]
        );

        log.info(`[监控] 添加自定义环境 cluster=${cluster_ip} product=${product || 'hci'} nodes=${nodes.length}`);

        // 复用 handleEnable 安装监控（传入自定义节点信息）
        if (req.productCode && !await productScope.ownsEnvironments(opsDbPool, [cluster_ip, envKey])) {
            return res.status(404).json({code: 1, msg: '当前产品下找不到该环境'});
        }
        req.body.clusterIp = cluster_ip;
        req.body.monitor_port = monitor_port || 9100;
        req.body.monitor_processes = monitor_processes || '';
        req.body.nodes = nodes;
        req.body.product = product || productCode || 'hci';
        await handleEnable(req, res);

    } catch (err) {
        log.error(`[监控] 添加自定义环境失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/product-types
 * 获取产品类型列表（用于前端下拉选项）
 */
router.get('/api/monitor/product-types', async (req, res) => {
    try {
        const productTypes = config.getProductTypes();
        res.json({ code: 0, data: productTypes });
    } catch (err) {
        log.error(`[监控] 获取产品类型失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/status/:clusterIp
 */
router.get('/api/monitor/status/:clusterIp', async (req, res) => {
    try {
        const { clusterIp } = req.params;

        log.info(`[监控] status 查询 clusterIp=${clusterIp}`);
        const rows = await query(
            `SELECT * FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`,
            [clusterIp]
        );
        const env = rows[0];

        if (!env) {
            return res.json({ code: 1, msg: '环境不存在' });
        }

        const capacity = await targets.getCapacity({ query });
        const warning = capacity.remaining <= 0 ? 'critical'
            : capacity.used >= capacity.max * 0.7 ? 'warning'
            : 'ok';

        // 解析 monitor_nodes（mysql2 JSON 类型已自动解析，避免重复 parse）
        let nodeStatus = {};
        try {
            const raw = env.monitor_nodes;
            const nodesData = (typeof raw === 'string') ? JSON.parse(raw)
                : (Buffer.isBuffer(raw) ? JSON.parse(raw.toString()) : raw);
            if (nodesData?.nodes) {
                nodeStatus = nodesData.nodes;
            } else if (nodesData && typeof nodesData === 'object') {
                // 兼容：直接就是 nodes 对象本身
                nodeStatus = nodesData;
            }
        } catch (e) {
            log.warn(`[监控] 解析 monitor_nodes 失败: ${e.message}`);
        }

        // 按硬件产品类型推导 exporter 端口（HCI 9100/9256、SCP 9254/9255、ACG 9100/9257）
        const envProduct = await hardwareProductOf(clusterIp, env.platform_product_code);
        const envPorts = exporterPortsOfEnv(env, undefined, envProduct);
        const nodePort = env.monitor_port || envPorts.node;
        const processPort = envPorts.process;

        res.json({
            code: 0,
            data: {
                monitor_enabled: env.monitor_enabled,
                monitor_enabled_at: env.monitor_enabled_at,
                monitor_port: nodePort,
                process_port: processPort,
                monitor_processes: env.monitor_processes,
                monitor_nodes: nodeStatus,
                last_metric_time: env.last_metric_time,
                capacity: {
                    used: capacity.used,
                    max: capacity.max,
                    remaining: capacity.remaining,
                    percent: capacity.max > 0 ? Math.round(capacity.used / capacity.max * 100) : 0,
                    currentSeries: capacity.currentSeries,
                    avgSeriesPerEnv: capacity.avgSeriesPerEnv,
                    warning,
                },
                series_estimate: env.series_estimate
            }
        });

    } catch (err) {
        log.error(`[监控] 查询状态失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/stats/:clusterIp
 * 获取监控统计数据：进程采集、节点延迟、异常事件
 */
router.get('/api/monitor/stats/:clusterIp', async (req, res) => {
    try {
        const { clusterIp } = req.params;

        const rows = await query(`SELECT monitor_processes, monitor_nodes, monitor_enabled FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`, [clusterIp]);
        const env = rows[0];

        if (!env) {
            return res.json({ code: 1, msg: '环境不存在' });
        }

        // 解析节点列表：优先用 monitor_nodes，但需要合并 hardware_db 中的完整节点列表
        // 场景：安装监控时某节点离线，monitor_nodes 缺少该节点，后续节点上线后应纳入统计
        let nodeIps = [];
        let monitorNodesObj = {};
        try {
            const raw = env.monitor_nodes;
            const nodesData = (typeof raw === 'string') ? JSON.parse(raw)
                : (Buffer.isBuffer(raw) ? JSON.parse(raw.toString()) : raw);
            monitorNodesObj = nodesData?.nodes || nodesData || {};
            nodeIps = Object.keys(monitorNodesObj);
        } catch (e) {
            log.warn(`[监控] 解析 monitor_nodes 失败: ${e.message}`);
        }

        // 从 hardware_db 获取完整节点列表，补充 monitor_nodes 中缺失的节点
        if (env.monitor_enabled) {
            try {
                const envInfo = await getEnvNodes(clusterIp);
                if (envInfo?.nodes) {
                    for (const node of envInfo.nodes) {
                        if (node.password && !nodeIps.includes(node.nodeIp)) {
                            nodeIps.push(node.nodeIp);
                        }
                    }
                }
            } catch (e) {
                log.warn(`[监控] 获取完整节点列表失败: ${e.message}`);
            }
        }

        // 解析配置的进程列表
        const configuredProcesses = dedupProcessList(env.monitor_processes
            ? env.monitor_processes.split(',').map(p => p.trim()).filter(Boolean)
            : []);

        // 并行查询
        const [processStats, nodeLatency, events] = await Promise.all([
            queryProcessStats(clusterIp, nodeIps, configuredProcesses),
            queryNodeLatency(nodeIps),
            queryDataAnomalies(clusterIp, nodeIps)
        ]);

        res.json({
            code: 0,
            data: {
                processStats,
                nodeLatency,
                events
            }
        });

    } catch (err) {
        log.error(`[监控] 查询统计数据失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/capacity
 */
router.get('/api/monitor/capacity', async (req, res) => {
    try {
        const capacity = await targets.getCapacity({ query });
        const resource = await targets.getPrometheusResourceUsage();
        const warning = capacity.remaining <= 0 ? 'critical'
            : capacity.used >= capacity.max * 0.7 ? 'warning'
            : 'ok';

        res.json({
            code: 0,
            data: {
                used: capacity.used,
                max: capacity.max,
                remaining: capacity.remaining,
                percent: capacity.max > 0 ? Math.round(capacity.used / capacity.max * 100) : 0,
                currentSeries: capacity.currentSeries,
                avgSeriesPerEnv: capacity.avgSeriesPerEnv,
                cpuPercent: resource.cpuPercent,
                memoryMB: resource.memoryMB,
                memoryGB: resource.memoryGB,
                warning,
                message: capacity.remaining <= 0
                    ? `容量已满（${capacity.max}套），需扩容或清理`
                    : `剩余 ${capacity.remaining} 套容量`,
            }
        });

    } catch (err) {
        log.error(`[监控] 查询容量失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/query?expr=xxx&clusterIp=xxx&nodeIp=xxx
 */
router.get('/api/monitor/query', async (req, res) => {
    try {
        const { clusterIp, nodeIp, expr } = req.query;

        if (clusterIp && !nodeIp) {
            const envRows = await query(
                `SELECT monitor_enabled, monitor_nodes FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`,
                [clusterIp]
            );
            const env = envRows[0];
            if (!env || env.monitor_enabled !== 1) {
                return res.json({ code: 1, msg: '环境未启用监控' });
            }
        }

        const targetIp = nodeIp;
        const queryExpr = expr || 'up';
        let promExpr = queryExpr;
        if (req.productCode) {
            const [env] = await query(`SELECT monitor_nodes, monitor_port FROM ${productScope.rows('env_info')}
                WHERE cluster_ip = ? AND monitor_enabled = 1`, [clusterIp || null]);
            promExpr = env && permittedExpression(env, queryExpr, nodeIp);
            if (!promExpr) return res.status(400).json({code: 1, msg: '请选择当前产品已启用监控的节点和指标'});
        } else if (targetIp) {
            if (!queryExpr.includes('{') && !queryExpr.includes('[')) {
                // 根据产品类型选择端口
                const defaultPorts = config.getExporterPorts('hci');
                let nodePort = defaultPorts.node;
                if (clusterIp) {
                    try {
                        const auth = await hardwareDb.getClusterAuthInfo(clusterIp);
                        if (auth?.productType) {
                            const ports = config.getExporterPorts(auth.productType);
                            nodePort = ports.node;
                        }
                    } catch (e) {
                        log.warn(`[监控] 查询产品类型失败，使用默认端口: ${e.message}`);
                    }
                }
                promExpr = `${queryExpr}{instance="${targetIp}:${nodePort}"}`;
            }
        }

        const PROMETHEUS_URL = datasource.url();
        const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(promExpr)}`;
        const promRes = await fetch(url);
        const data = await promRes.json();

        res.json({ code: 0, data: data.data, status: data.status });

    } catch (err) {
        log.error(`[监控] 查询指标失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/list
 */
router.get('/api/monitor/list', async (req, res) => {
    try {
        const envs = await query(
            `SELECT id, cluster_ip, collect_ips, monitor_enabled, monitor_port,
                    monitor_processes, monitor_nodes, last_metric_time, product_version
             FROM ${productScope.rows('env_info')}
             WHERE monitor_enabled = 1
             ORDER BY last_metric_time DESC`
        );

        // 直接从 env_info 获取 product_version（避免重复查询），从 hardware_db 获取 arch（通过封装层）
        const ips = envs.map(e => e.cluster_ip);

        // 架构：批量查询（封装层）
        const archMap = ips.length > 0
            ? await hardwareDb.getBatchClusterArch(ips)
            : new Map();

        // 节点数：批量查询 node + vnode（封装层返回 {node_count, vnode_count}）
        const nodeCountInfo = ips.length > 0
            ? await hardwareDb.getBatchNodeCount(ips)
            : new Map();
        const countMap = new Map();
        for (const [ip, info] of nodeCountInfo) {
            countMap.set(ip, (info.node_count || 0) + (info.vnode_count || 0));
        }

        // 兼容旧代码：hwMap.get(ip).arch
        const hwMap = new Map();
        for (const [ip, arch] of archMap) {
            hwMap.set(ip, { cluster_ip: ip, arch: arch || null });
        }

        // 检查并补全 exporter 状态（如果数据库中没有状态数据，自动检测一次）
        const needsCheck = [];
        for (const env of envs) {
            const monitorNodes = typeof env.monitor_nodes === 'string'
                ? JSON.parse(env.monitor_nodes)
                : (env.monitor_nodes || {});
            const nodes = monitorNodes?.nodes || {};

            // 检查是否所有节点都没有 exporter 状态
            const hasNoStatus = Object.keys(nodes).length > 0 &&
                Object.values(nodes).every(n => !n.nodeExporter && !n.processExporter);

            if (hasNoStatus) {
                needsCheck.push({ env, monitorNodes });
            }
        }

        // 并行检测缺失状态的环境（最多 3 个并发）
        if (needsCheck.length > 0) {
            log.info(`[监控] 检测到 ${needsCheck.length} 个环境缺少 exporter 状态，开始检测...`);
            const chunkSize = 3;
            for (let i = 0; i < needsCheck.length; i += chunkSize) {
                const chunk = needsCheck.slice(i, i + chunkSize);
                await Promise.all(chunk.map(async ({ env, monitorNodes }) => {
                    try {
                        const envInfo = await getEnvNodes(env.cluster_ip);
                        if (!envInfo?.nodes) return;

                        const authMap = {};
                        for (const node of envInfo.nodes) {
                            if (node.password) authMap[node.nodeIp] = node;
                        }

                        const nodeIpsFromMonitor = Object.keys(monitorNodes?.nodes || {});
                        // 补充 hardware_db 中有但 monitor_nodes 中缺失的节点
                        const hwNodeIps = Object.keys(authMap);
                        const allCheckIps = [...nodeIpsFromMonitor];
                        for (const ip of hwNodeIps) {
                            if (!allCheckIps.includes(ip)) allCheckIps.push(ip);
                        }
                        await Promise.all(allCheckIps.map(async nodeIp => {
                            const auth = authMap[nodeIp];
                            if (!auth) return;

                            const [nodeStatus, procStatus] = await Promise.all([
                                checkNodeExporterStatus(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, 5000, undefined, auth).catch(() => 'failed'),
                                checkProcessExporterStatus(nodeIp, auth.ssh_user, auth.password, auth.ssh_port, 5000, undefined, auth).catch(() => 'failed'),
                            ]);

                            if (monitorNodes?.nodes?.[nodeIp]) {
                                monitorNodes.nodes[nodeIp].nodeExporter = nodeStatus;
                                monitorNodes.nodes[nodeIp].processExporter = procStatus;
                                monitorNodes.nodes[nodeIp].lastCheck = new Date().toISOString();
                            }
                        }));

                        // 写回数据库（先重新读取最新数据，避免覆盖其他并发写入的新增节点）
                        const [latestRows] = await opsDbPool.query(
                            `SELECT monitor_nodes FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`,
                            [env.cluster_ip]
                        );
                        let latestNodes = latestRows[0]?.monitor_nodes;
                        if (latestNodes) {
                            latestNodes = typeof latestNodes === 'string' ? JSON.parse(latestNodes) : latestNodes;
                            const latestNodesObj = latestNodes.nodes || latestNodes;
                            // 合并：将检测到的节点状态更新到最新数据中
                            const updateObj = monitorNodes?.nodes || {};
                            for (const [ip, status] of Object.entries(updateObj)) {
                                if (latestNodesObj[ip]) {
                                    latestNodesObj[ip].nodeExporter = status.nodeExporter;
                                    latestNodesObj[ip].processExporter = status.processExporter;
                                    latestNodesObj[ip].lastCheck = status.lastCheck;
                                }
                            }
                            latestNodes.nodes = latestNodesObj;
                        }
                        await query(
                            `UPDATE env_info SET monitor_nodes = ? WHERE cluster_ip = ?${productScope.writeClause()}`,
                            [JSON.stringify(latestNodes || monitorNodes), env.cluster_ip]
                        );
                        log.info(`[监控] ${env.cluster_ip} exporter 状态已写入数据库`);
                    } catch (err) {
                        log.error(`[监控] ${env.cluster_ip} 检测失败: ${err.message}`);
                    }
                }));
            }
        }

        const enriched = envs.map(e => {
            const hw = hwMap.get(e.cluster_ip) || {};
            const monitorNodes = typeof e.monitor_nodes === 'string'
                ? JSON.parse(e.monitor_nodes)
                : (e.monitor_nodes || {});
            const monitoredCount = Object.keys(monitorNodes?.nodes || {}).length;
            const totalCount = countMap.get(e.cluster_ip) || 0;
            return {
                ...e,
                version: e.product_version || '-',
                arch: hw.arch || '-',
                nodeCount: `${monitoredCount}/${totalCount}`
            };
        });

        const capacity = await targets.getCapacity({ query });

        res.json({
            code: 0,
            data: enriched,
            capacity: {
                used: capacity.used,
                max: capacity.max,
                remaining: capacity.remaining,
                percent: capacity.max > 0 ? Math.round(capacity.used / capacity.max * 100) : 0,
            }
        });

    } catch (err) {
        log.error(`[监控] 查询列表失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/nodes/:clusterIp
 * 获取环境的所有节点 IP 列表（用于前端显示节点数量）
 */
router.get('/api/monitor/nodes/:clusterIp', async (req, res) => {
    try {
        const { clusterIp } = req.params;
        const envInfo = await getEnvNodes(clusterIp);
        if (!envInfo) {
            return res.json({ code: 1, msg: '环境不存在或无节点信息' });
        }
        res.json({
            code: 0,
            data: {
                nodeCount: envInfo.nodes.length,
                nodes: envInfo.nodes.map(n => n.nodeIp),
                product: envInfo.product
            }
        });
    } catch (err) {
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/metrics/:clusterIp
 * 获取主机监控展示项配置
 */
router.get('/api/monitor/metrics/:clusterIp', async (req, res) => {
    try {
        const { clusterIp } = req.params;
        const rows = await query(`SELECT monitor_metrics FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`, [clusterIp]);
        const env = rows[0];
        if (!env) return res.json({ code: 1, msg: '环境不存在' });

        const saved = env.monitor_metrics || '';
        const enabledMetrics = saved ? saved.split(',').map(m => m.trim()).filter(Boolean) : ['cpu', 'mem', 'disk'];

        // 可选指标列表
        const allMetrics = [
            { key: 'cpu', label: 'CPU 使用率', unit: '%', expr: '100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m]))) * 100' },
            { key: 'mem', label: '内存使用率', unit: '%', expr: '(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * 100' },
            { key: 'disk', label: '磁盘使用率', unit: '%', expr: '(1 - node_filesystem_avail_bytes{fstype=~"ext4|xfs"} / node_filesystem_size_bytes{fstype=~"ext4|xfs"}) * 100' },
            { key: 'net_in', label: '网络入流量', unit: 'MB/s', expr: 'rate(node_network_receive_bytes_total[5m]) / 1024 / 1024' },
            { key: 'net_out', label: '网络出流量', unit: 'MB/s', expr: 'rate(node_network_transmit_bytes_total[5m]) / 1024 / 1024' },
            { key: 'disk_io', label: '磁盘 IO', unit: 'MB/s', expr: 'rate(node_disk_io_time_seconds_total[5m]) * 100' },
            { key: 'load', label: '系统负载', unit: '', expr: 'node_load1' },
            { key: 'tcp', label: 'TCP 连接数', unit: '', expr: 'node_netstat_tcp_CurrentEstablishes' },
        ];

        const enabled = allMetrics.filter(m => enabledMetrics.includes(m.key));

        res.json({ code: 0, data: { saved: enabledMetrics, all: allMetrics, enabled } });
    } catch (err) {
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * PUT /api/monitor/metrics/:clusterIp
 * 保存主机监控展示项配置
 */
router.put('/api/monitor/metrics/:clusterIp', async (req, res) => {
    try {
        const { clusterIp } = req.params;
        const { metrics } = req.body; // ['cpu', 'mem', 'disk'] 或空数组（使用默认）

        const rows = await query(`SELECT monitor_enabled FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`, [clusterIp]);
        if (!rows[0]) return res.json({ code: 1, msg: '环境不存在' });

        const value = (metrics && metrics.length > 0) ? metrics.join(',') : null;
        await query(`UPDATE env_info SET monitor_metrics = ? WHERE cluster_ip = ?${productScope.writeClause()}`, [value, clusterIp]);

        res.json({ code: 0, msg: '主机监控展示项已更新', data: { metrics: metrics || ['cpu', 'mem', 'disk'] } });
    } catch (err) {
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/processes?clusterIp=xxx&nodeIp=xxx
 * GET /api/monitor/processes?clusterIp=xxx&allNodes=true
 * 获取指定节点的运行进程列表，或所有节点合并的进程列表
 */
router.get('/api/monitor/processes', async (req, res) => {
    try {
        const { clusterIp, nodeIp, allNodes } = req.query;

        if (!clusterIp) {
            return res.json({ code: 1, msg: '缺少环境IP' });
        }

        // 所有节点合并模式
        if (allNodes === 'true') {
            const { allProcesses, failedNodes, totalNodes, nodesWithPassword } = await scanClusterProcesses(clusterIp);

            const processList = Object.entries(allProcesses)
                .map(([name, info]) => ({
                    name,
                    nodes: info.nodes,
                    nodeCount: info.nodes.length,
                    cmdline: info.cmdline,
                    full_cmdline: info.full_cmdline,
                }))
                .sort((a, b) => b.nodeCount - a.nodeCount);

            return res.json({
                code: 0,
                data: {
                    cluster_ip: clusterIp,
                    total_nodes: totalNodes,
                    nodes_checked: nodesWithPassword,
                    processes: processList,
                    failed_nodes: failedNodes,
                }
            });
        }

        // 单节点模式
        const envInfo = await getEnvNodes(clusterIp);
        if (!envInfo || envInfo.nodes.length === 0) {
            return res.json({ code: 1, msg: '环境没有节点信息' });
        }

        let targetIp = nodeIp;
        if (!targetIp) {
            const first = envInfo.nodes.find(n => n.password) || envInfo.nodes[0];
            targetIp = first.nodeIp;
        }

        const node = envInfo.nodes.find(n => n.nodeIp === targetIp);
        if (!node || !node.password) {
            return res.json({ code: 1, msg: '节点未配置密码' });
        }

        const result = await installer.listRunningProcesses(
            targetIp, node.ssh_user, node.password, node.ssh_port, [],
            node.productType || envInfo.product, node.hostCommand
        );

        if (!result.success) {
            return res.json({ code: 1, msg: result.message });
        }

        res.json({
            code: 0,
            data: {
                cluster_ip: clusterIp,
                node_ip: targetIp,
                processes: result.processes,
            }
        });

    } catch (err) {
        log.error(`[监控] 获取进程列表失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * 监控进程配置页面数据（公共处理）
 * @param {object} req 请求对象
 * @param {object} res 响应对象
 * @param {object} params 已解析参数（custom_nodes 可为数组或 JSON 字符串）
 */
async function handleProcessesConfig(req, res, params) {
    try {
        const { clusterIp, page, pageSize, search, groupBy, discovery, custom_nodes, product: rawProduct } = params;
        const isDiscovery = discovery === '1' || discovery === 1 || discovery === true;

        if (!clusterIp) {
            return res.json({ code: 1, msg: '缺少环境IP' });
        }

        // 解析自定义节点信息（含节点 SSH 凭据，只接受请求体传入，不走 URL query）
        let customNodes = null;
        if (custom_nodes) {
            try {
                customNodes = typeof custom_nodes === 'string' ? JSON.parse(custom_nodes) : custom_nodes;
                if (!Array.isArray(customNodes)) throw new Error('custom_nodes 不是数组');
            } catch (e) {
                return res.json({ code: 1, msg: 'custom_nodes 格式错误' });
            }
        }

        let envInfo;
        let product;
        let totalNodes;

        if (customNodes && customNodes.length > 0) {
            // 自定义环境：直接使用提供的节点信息
            envInfo = { nodes: customNodes };
            product = rawProduct || 'hci';
            totalNodes = customNodes.length;
        } else {
            envInfo = await getEnvNodes(clusterIp);
            if (!envInfo || envInfo.nodes.length === 0) {
                return res.json({ code: 1, msg: '环境没有节点信息' });
            }
            product = envInfo.product;
            totalNodes = envInfo.nodes.length;
        }

        // discovery 模式下不读取已选进程
        const existingProcesses = isDiscovery ? [] : (
            await query(`SELECT monitor_processes FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`, [clusterIp])
        )[0]?.monitor_processes?.split(',').map(p => p.trim()).filter(Boolean) || [];

        // 扫描所有节点进程（复用共享函数）
        const { allProcesses } = await scanClusterProcesses(clusterIp, customNodes);

        // 从文件加载模板（优先）
        const fs = require('fs');
        const path = require('path');
        const templateDir = path.join(__dirname, '../config/process_templates');
        let productTemplate = null;
        try {
            if (fs.existsSync(templateDir)) {
                const productDir = path.join(templateDir, product);
                if (fs.existsSync(productDir)) {
                    const files = fs.readdirSync(productDir).filter(f => f.endsWith('.json'));
                    if (files.length > 0) {
                        // 使用最新版本
                        const latestVersion = files.sort().reverse()[0];
                        const content = JSON.parse(fs.readFileSync(path.join(productDir, latestVersion), 'utf8'));
                        productTemplate = content;
                    }
                }
            }
        } catch (e) {
            log.warn(`[监控] 加载模板失败: ${e.message}`);
        }
        if (!productTemplate) {
            productTemplate = { essential: [], optional: [], description: '未找到保存的模板' };
        }

        // discovery 模式下不应用模板标签
        const recommended = isDiscovery ? new Set() : new Set([
            ...(productTemplate.essential || []),
            ...(productTemplate.optional || [])
        ]);

        // 构建列表，附加元数据
        let list = Object.values(allProcesses).map(p => ({
            name: p.name,
            shortName: p.name.split('/').pop(),
            path: p.path || p.name,  // 使用完整路径进行分组
            group: getProcessGroup(p.path || p.name),
            nodeCount: p.nodes.length,
            nodePercent: Math.round(p.nodes.length / totalNodes * 100),
            cmdline: p.cmdline,
            full_cmdline: p.full_cmdline,
            // 是否为系统进程
            isSystem: isDiscovery ? isSystemProcess(p.name) : false,
            // 是否在模板推荐列表
            recommended: recommended.has(p.name) || recommended.has(p.name.split('/').pop()),
            // 是否已选中
            selected: existingProcesses.includes(p.name) || existingProcesses.includes(p.name.split('/').pop()),
            // 节点列表
            nodes: p.nodes,
        })).sort((a, b) => {
            // discovery 模式下按节点覆盖降序排；正常模式下模板推荐优先
            if (isDiscovery) {
                if (b.nodeCount !== a.nodeCount) return b.nodeCount - a.nodeCount;
                return a.name.localeCompare(b.name);
            }
            if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
            if (b.nodeCount !== a.nodeCount) return b.nodeCount - a.nodeCount;
            return a.name.localeCompare(b.name);
        });

        // 搜索过滤
        if (search) {
            const s = search.toLowerCase();
            list = list.filter(p =>
                p.name.toLowerCase().includes(s) ||
                p.shortName.toLowerCase().includes(s) ||
                p.full_cmdline.toLowerCase().includes(s)
            );
        }

        // 按组分页
        const pageNum = Math.max(1, parseInt(page) || 1);
        // 不限制 pageSize，返回全部数据（前端做本地分页）
        const size = Math.max(10, parseInt(pageSize) || 500);
        const totalItems = list.length;
        const totalPages = Math.ceil(totalItems / size);
        const start = (pageNum - 1) * size;
        const paged = list.slice(start, start + size);

        // 模板信息
        const template = {
            product,
            essential: productTemplate.essential || [],
            optional: productTemplate.optional || [],
            description: productTemplate.description || '',
        };

        res.json({
            code: 0,
            data: {
                clusterIp,
                product,
                totalNodes,
                totalProcesses: list.length,
                existingProcesses,
                template: isDiscovery ? null : template,
                isDiscovery,
                recommendedCount: isDiscovery ? 0 : list.filter(p => p.recommended).length,
                selectedCount: isDiscovery ? 0 : list.filter(p => p.selected).length,
                processes: paged,
                pagination: { page: pageNum, pageSize: size, totalItems, totalPages },
            }
        });

    } catch (err) {
        log.error(`[监控] 进程配置页面数据失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
}

/**
 * 监控进程配置页面数据
 * GET /api/monitor/processes/config?clusterIp=xxx&page=1&...
 * 返回：进程列表（分页） + 当前已选 + 模板建议
 * 说明：GET 只接受非敏感参数；自定义节点（含 SSH 密码）改走 POST /api/monitor/processes/config/scan
 */
router.get('/api/monitor/processes/config', async (req, res) => {
    const { clusterIp, page, pageSize, search, groupBy, discovery, product } = req.query;
    if (req.query.custom_nodes !== undefined) {
        return res.json({ code: 1, msg: 'custom_nodes 不支持通过 URL 传递，请使用 POST /api/monitor/processes/config/scan' });
    }
    return handleProcessesConfig(req, res, { clusterIp, page, pageSize, search, groupBy, discovery, product });
});

/**
 * 监控进程配置页面数据（自定义环境）
 * POST /api/monitor/processes/config/scan
 * body: { clusterIp, page, pageSize, search, groupBy, discovery, product, custom_nodes }
 */
router.post('/api/monitor/processes/config/scan', async (req, res) => {
    return handleProcessesConfig(req, res, req.body || {});
});

/**
 * 获取进程模板列表（含已保存的 JSON 文件）
 * GET /api/monitor/processes/templates
 */
router.get('/api/monitor/processes/templates', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const templateDir = path.join(__dirname, '../config/process_templates');

        const templates = {};

        // 读取 JSON 文件
        if (fs.existsSync(templateDir)) {
            // 从配置获取所有产品类型，扫描模板目录
            const allProductTypes = config.getProductTypes().map(p => p.value);
            for (const product of allProductTypes) {
                const productDir = path.join(templateDir, product);
                if (fs.existsSync(productDir)) {
                    templates[product] = {};
                    const files = fs.readdirSync(productDir).filter(f => f.endsWith('.json'));
                    for (const file of files) {
                        const version = file.replace('.json', '');
                        try {
                            const content = JSON.parse(fs.readFileSync(path.join(productDir, file), 'utf8'));
                            templates[product][version] = content;
                        } catch (e) {
                            templates[product][version] = { error: '文件解析失败: ' + e.message };
                        }
                    }
                }
            }
        }

        res.json({ code: 0, data: templates });
    } catch (err) {
        log.error(`[监控] 获取进程模板失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * 保存/更新进程模板
 * POST /api/monitor/processes/templates
 * Body: { product, name, essential[], optional[], description }
 * name 支持自定义名称，如 "HCI6.12.0"、"HCI6.11.3"
 */
router.post('/api/monitor/processes/templates', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        // name 优先，version 兼容旧接口
        const { product, name, version, essential, optional, description } = req.body;
        const templateName = name || version;

        if (!product || !templateName) {
            return res.json({ code: 1, msg: '缺少 product 或 name' });
        }

        const validProducts = config.getProductTypes().map(p => p.value);
        if (!validProducts.includes(product)) {
            return res.json({ code: 1, msg: `product 只能是: ${validProducts.join(', ')}` });
        }

        // 模板名称安全检查：只允许字母、数字、点、减号、下划线
        if (!/^[a-zA-Z0-9._-]+$/.test(templateName)) {
            return res.json({ code: 1, msg: '模板名称只允许字母、数字、点、减号、下划线' });
        }

        const templateDir = path.join(__dirname, '../config/process_templates', product);
        fs.mkdirSync(templateDir, { recursive: true });

        const templatePath = path.join(templateDir, `${templateName}.json`);
        const templateData = {
            name: templateName,
            version: templateName,
            product,
            description: description || '',
            essential: essential || [],
            optional: optional || [],
            updatedAt: new Date().toISOString(),
        };

        fs.writeFileSync(templatePath, JSON.stringify(templateData, null, 2), 'utf8');

        log.info(`[监控] 保存进程模板 ${product}/${templateName} 成功`);
        res.json({ code: 0, data: templateData });

    } catch (err) {
        log.error(`[监控] 保存进程模板失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * 复制进程模板
 * POST /api/monitor/processes/templates/copy
 * Body: { product, sourceName, targetName }
 */
router.post('/api/monitor/processes/templates/copy', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        const { product, sourceName, targetName } = req.body;

        if (!product || !sourceName || !targetName) {
            return res.json({ code: 1, msg: '缺少 product、sourceName 或 targetName' });
        }

        const validProducts = config.getProductTypes().map(p => p.value);
        if (!validProducts.includes(product)) {
            return res.json({ code: 1, msg: `product 只能是: ${validProducts.join(', ')}` });
        }

        // 安全检查
        if (!/^[a-zA-Z0-9._-]+$/.test(targetName)) {
            return res.json({ code: 1, msg: '模板名称只允许字母、数字、点、减号、下划线' });
        }

        const templateDir = path.join(__dirname, '../config/process_templates', product);
        const sourcePath = path.join(templateDir, `${sourceName}.json`);
        const targetPath = path.join(templateDir, `${targetName}.json`);

        if (!fs.existsSync(sourcePath)) {
            return res.json({ code: 1, msg: `源模板 ${sourceName} 不存在` });
        }

        if (fs.existsSync(targetPath)) {
            return res.json({ code: 1, msg: `目标模板 ${targetName} 已存在` });
        }

        // 读取源模板并复制
        const sourceData = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
        const newTemplate = {
            ...sourceData,
            name: targetName,
            version: targetName,
            description: `${sourceData.description || sourceName} 的副本`,
            updatedAt: new Date().toISOString(),
        };

        fs.writeFileSync(targetPath, JSON.stringify(newTemplate, null, 2), 'utf8');

        log.info(`[监控] 复制进程模板 ${product}/${sourceName} -> ${product}/${targetName} 成功`);
        res.json({ code: 0, data: newTemplate });

    } catch (err) {
        log.error(`[监控] 复制进程模板失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * 删除进程模板
 * DELETE /api/monitor/processes/templates?product=hci&name=6.12.0
 */
router.delete('/api/monitor/processes/templates', async (req, res) => {
    try {
        const fs = require('fs');
        const path = require('path');
        // name 优先，version 兼容旧接口
        const { product, name, version } = req.query;
        const templateName = name || version;

        if (!product || !templateName) {
            return res.json({ code: 1, msg: '缺少参数' });
        }

        const templatePath = path.join(__dirname, '../config/process_templates', product, `${templateName}.json`);

        if (!fs.existsSync(templatePath)) {
            return res.json({ code: 1, msg: '模板文件不存在' });
        }

        fs.unlinkSync(templatePath);
        res.json({ code: 0, msg: '删除成功' });

    } catch (err) {
        log.error(`[监控] 删除进程模板失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * 保存进程配置
 * POST /api/monitor/processes/config
 * 参数：{ clusterIp, monitor_processes, monitor_port }
 */
router.post('/api/monitor/processes/config', async (req, res) => {
    try {
        const { clusterIp, monitor_processes, monitor_port } = req.body;
        if (!clusterIp) return res.json({ code: 1, msg: '缺少环境IP' });

        // 直接调用 enable 接口（幂等，重复调用只更新配置）
        await handleEnable(req, res);
    } catch (err) {
        log.error(`[监控] 保存进程配置失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * handleEnable - enable 逻辑提取为独立函数供复用
 */
async function handleEnable(req, res) {
    try {
        const { clusterIp, monitor_port, monitor_processes, nodes: customNodes, product: customProduct } = req.body;

        if (!clusterIp) {
            return res.json({ code: 1, msg: '缺少环境IP' });
        }

        // 获取产品类型对应的默认 exporter 端口
        // 优先级：请求传入 > hardware_db 查询 > 默认 hci
        let envInfo;
        if (customNodes && customNodes.length > 0) {
            // 自定义环境：使用用户提供的节点认证信息
            envInfo = {
                product: customProduct || 'hci',
                nodes: customNodes.map(n => ({
                    nodeIp: n.nodeIp,
                    ssh_user: n.ssh_user,
                    ssh_port: n.ssh_port || 22,
                    password: n.ssh_password
                }))
            };
        } else {
            // 正常环境：从 hardware_db 获取（保持向后兼容）
            envInfo = await getEnvNodes(clusterIp);
        }
        const product = customProduct || envInfo?.product || 'hci';
        const defaultPorts = config.getExporterPorts(product);
        const actualMonitorPort = monitor_port || defaultPorts.node;

        // 自定义环境：计算节点数
        let nodeCount = 1;
        if (customNodes && customNodes.length > 0) {
            nodeCount = customNodes.length;
        } else {
            const envRows = await query(`SELECT monitor_nodes FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`, [clusterIp]);
            const env = envRows[0];
            try {
                const nodesData = typeof env?.monitor_nodes === 'string' ? JSON.parse(env.monitor_nodes) : env?.monitor_nodes;
                nodeCount = nodesData?.nodes ? Object.keys(nodesData.nodes).length : 1;
            } catch (e) {
                // 解析失败不能静默退回 1：多节点环境的容量校验会因此形同虚设
                log.warn(`[监控] 解析 monitor_nodes 失败 ${clusterIp}: ${e.message}，按 1 个节点校验`);
                nodeCount = 1;
            }
        }

        const capacity = await targets.getCapacity({ query });
        if (capacity.remaining < nodeCount) {
            return res.json({ code: 1, msg: `监控容量不足（剩余${capacity.remaining}套，环境有${nodeCount}个节点）` });
        }

        if (!envInfo || envInfo.nodes.length === 0) {
            return res.json({ code: 1, msg: `未找到环境节点信息: ${clusterIp}` });
        }

        const firstNode = envInfo.nodes.find(n => n.password);
        if (!firstNode) {
            return res.json({ code: 1, msg: '环境节点均未配置密码，请先在集群信息中配置' });
        }

        const globalProcessList = monitor_processes
            ? monitor_processes.split(',').map(p => p.trim()).filter(Boolean)
            : [];

        // 按短名去重：同一短名只保留一个，优先保留绝对路径的（信息更完整）
        if (globalProcessList.length > 0) {
            const dedupedList = dedupProcessList(globalProcessList);
            if (dedupedList.length < globalProcessList.length) {
                log.info(`[监控] 进程列表去重: ${globalProcessList.length} -> ${dedupedList.length}（移除 ${globalProcessList.length - dedupedList.length} 个重复短名）`);
                globalProcessList.length = 0;
                globalProcessList.push(...dedupedList);
            }
        }

        const envName = `env_${clusterIp.replace(/\./g, '_')}`;
        const monitorNodes = { enabled: true, enabledAt: new Date().toISOString(), nodes: {} };
        const results = [];
        const failedNodes = [];
        const ts = new Date().toISOString();

        for (const node of envInfo.nodes) {
            if (!node.password) {
                monitorNodes.nodes[node.nodeIp] = { status: 'failed', nodeExporter: 'failed', processExporter: 'skipped', processes: {}, error: '节点未配置密码', installedAt: ts };
                failedNodes.push(node.nodeIp);
                continue;
            }

            try {
                let nodeProcessList = [];
                if (globalProcessList.length > 0) {
                    const procResult = await installer.listRunningProcesses(
                        node.nodeIp, node.ssh_user, node.password, node.ssh_port, [],
                        node.productType || envInfo.product, node.hostCommand
                    );
                    if (procResult.success && procResult.processes.length > 0) {
                        const runningSet = new Set(procResult.processes.map(p => p.name.toLowerCase()));
                        nodeProcessList = globalProcessList.filter(p => runningSet.has(p.toLowerCase()));
                    }
                }

                const nodeResult = await installNode(node, envName, nodeProcessList, { monitor_port: actualMonitorPort });

                monitorNodes.nodes[node.nodeIp] = {
                    status: nodeResult.nodeExporter === 'ok' ? 'installed' : 'failed',
                    nodeExporter: nodeResult.nodeExporter,
                    processExporter: nodeResult.processExporter,
                    processError: nodeResult.processError,
                    processes: nodeResult.processes,
                    installedAt: ts,
                    error: nodeResult.error
                };
                results.push(nodeResult);

            } catch (err) {
                log.error(`[监控] 安装节点 ${node.nodeIp} 失败: ${err.message}`);
                monitorNodes.nodes[node.nodeIp] = { status: 'failed', nodeExporter: 'failed', processExporter: 'skipped', processes: {}, error: err.message, installedAt: ts };
                failedNodes.push(node.nodeIp);
            }
        }

        await targets.reloadPrometheus();

        const installedCount = Object.values(monitorNodes.nodes).filter(n => n.status === 'installed').length;

        const monitorProcessesValue = globalProcessList.length > 0 ? globalProcessList.join(',') : null;
        const seriesEstimate = installedCount * 8000;
        const updateResult = await query(
            `UPDATE env_info SET monitor_enabled = 1, monitor_enabled_at = NOW(), monitor_port = ?, monitor_processes = ?, monitor_nodes = ?, series_estimate = ?, last_metric_time = NOW() WHERE cluster_ip = ?${productScope.writeClause()}`,
            [actualMonitorPort, monitorProcessesValue, JSON.stringify(monitorNodes), seriesEstimate, clusterIp]
        );

        // hardware_db 中存在、但 env_info 中尚无记录的环境（如新建 SCP 集群）：
        // 上面的 UPDATE 影响 0 行，需要补一条 INSERT，否则监控装了但平台查不到状态。
        const missing = !updateResult || updateResult.affectedRows === 0;
        if (missing && req.productCode && !await productScope.ownsEnvironments(opsDbPool, [clusterIp])) {
            return res.status(409).json({code: 1, msg: '环境归属已更改，请刷新后重试'});
        }
        if (missing && !req.productCode) {
            const envKey = `cluster-${clusterIp}`;
            const envType = 'CLUSTER';
            let owner = null;
            try {
                const hardware = await require('../../export_service/hardware_adapter').getBatchByKeys([envKey]);
                owner = canonicalProduct(hardware.get(envKey)?.sourceProduct);
            } catch (error) {
                log.warn(`[监控] 读取环境产品归属失败: ${error.message}`);
            }
            await query(
                `INSERT INTO env_info
                    (env_key, cluster_ip, env_type, platform_product_code, monitor_enabled, monitor_enabled_at, monitor_port, monitor_processes, monitor_nodes, series_estimate, last_metric_time, create_time, update_time)
                 VALUES (?, ?, ?, ?, 1, NOW(), ?, ?, ?, ?, NOW(), NOW(), NOW())
                 ON DUPLICATE KEY UPDATE
                    cluster_ip = VALUES(cluster_ip),
                    monitor_enabled = 1,
                    monitor_enabled_at = NOW(),
                    monitor_port = VALUES(monitor_port),
                    monitor_processes = VALUES(monitor_processes),
                    monitor_nodes = VALUES(monitor_nodes),
                    series_estimate = VALUES(series_estimate),
                    last_metric_time = NOW(),
                    update_time = NOW()`,
                [envKey, clusterIp, envType, owner, actualMonitorPort, monitorProcessesValue, JSON.stringify(monitorNodes), seriesEstimate]
            );
            log.info(`[监控] env_info 无记录，已补建环境 cluster=${clusterIp}`);
        }

        const installFailed = failedNodes.length > 0;
        log.info(`[监控] 启用完成 cluster=${clusterIp} 成功=${results.length} 失败=${failedNodes.length}`);

        res.json({
            code: installFailed ? 2 : 0,
            msg: installFailed ? `部分节点安装失败: ${failedNodes.join(', ')}` : '监控启用成功',
            data: {
                cluster_ip: clusterIp,
                node_count: envInfo.nodes.length,
                success_count: results.length,
                failed_count: failedNodes.length,
                failed_nodes: failedNodes,
                monitor_nodes: monitorNodes.nodes
            }
        });

    } catch (err) {
        log.error(`[监控] 启用失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
}

/**
 * 检测 node_exporter 状态（带重试）
 * 返回 'ok' 或 'failed:EXITCODE'（如 'failed:28' 表示连接超时）
 * @param {string} host - 主机 IP
 * @param {string} user - SSH 用户（已废弃，不再使用）
 * @param {string} password - SSH 密码（已废弃，不再使用）
 * @param {number} port - SSH 端口（已废弃，不再使用）
 * @param {number} timeout - 超时时间
 * @param {number} nodePort - node_exporter 端口，默认 9100
 * @param {object} [auth] - 认证信息（SCP 下用于额外校验宿主机 systemd 服务）
 */
async function checkNodeExporterStatus(host, user, password, port = 22, timeout = 15000, nodePort = 9100, auth = null) {
    const net = require('net');
    const maxRetries = 5;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const startTime = Date.now();
        try {
            await new Promise((resolve, reject) => {
                const sock = new net.Socket();
                sock.setTimeout(3000);
                sock.on('connect', () => { sock.destroy(); resolve(); });
                sock.on('timeout', () => { sock.destroy(); reject(new Error('timeout')); });
                sock.on('error', reject);
                sock.connect(nodePort, host);
            });
            // SCP：容器与宿主机共享 net namespace，端口可达不代表服务在宿主机。
            // 额外校验宿主机 systemd 服务确实运行，避免“容器里跑着 exporter”被误判为 ok。
            if (auth && ssh.isScpProduct(auth.productType)) {
                const svcCheck = await ssh.execCommandOnHost(
                    host, auth.ssh_user, auth.password,
                    'systemctl is-active node-exporter 2>/dev/null || systemctl is-active node_exporter 2>/dev/null || true',
                    auth.ssh_port, 8000, auth.productType, auth.hostCommand
                );
                const states = (svcCheck.output || '').trim().split('\n').map(s => s.trim()).filter(Boolean);
                const state = states[states.length - 1] || '';
                if (state !== 'active') {
                    throw new Error(`host service not active: ${state || 'inactive'}`);
                }
            }
            return 'ok';
        } catch (err) {
            const duration = Date.now() - startTime;
            const errCode = err.message === 'timeout' ? 28 : (err.code === 'ECONNREFUSED' ? 0 : -1);
            if (attempt < maxRetries) {
                log.info(`[监控] ${host}:${nodePort} node_exporter 检测异常（第${attempt}次, ${duration}ms）: ${err.message}，重试...`);
                await new Promise(r => setTimeout(r, 3000));
            } else {
                return `failed:${errCode}`;
            }
        }
    }
    return 'failed:-1';
}

/**
 * 检测 process_exporter 状态（带重试）
 * 返回 'ok' 或 'failed:EXITCODE'
 * @param {string} host - 主机 IP
 * @param {string} user - SSH 用户（已废弃，不再使用）
 * @param {string} password - SSH 密码（已废弃，不再使用）
 * @param {number} port - SSH 端口（已废弃，不再使用）
 * @param {number} timeout - 超时时间
 * @param {number} processPort - process_exporter 端口，默认 9256
 * @param {object} [auth] - 认证信息（SCP 下用于额外校验宿主机 systemd 服务）
 */
async function checkProcessExporterStatus(host, user, password, port = 22, timeout = 15000, processPort = 9256, auth = null) {
    const net = require('net');
    const maxRetries = 5;
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const startTime = Date.now();
        try {
            await new Promise((resolve, reject) => {
                const sock = new net.Socket();
                sock.setTimeout(3000);
                sock.on('connect', () => { sock.destroy(); resolve(); });
                sock.on('timeout', () => { sock.destroy(); reject(new Error('timeout')); });
                sock.on('error', reject);
                sock.connect(processPort, host);
            });
            // SCP：额外校验宿主机 process-exporter 服务确实运行。
            if (auth && ssh.isScpProduct(auth.productType)) {
                const svcCheck = await ssh.execCommandOnHost(
                    host, auth.ssh_user, auth.password,
                    'systemctl is-active process-exporter 2>/dev/null || systemctl is-active process_exporter 2>/dev/null || true',
                    auth.ssh_port, 8000, auth.productType, auth.hostCommand
                );
                const states = (svcCheck.output || '').trim().split('\n').map(s => s.trim()).filter(Boolean);
                const state = states[states.length - 1] || '';
                if (state !== 'active') {
                    throw new Error(`host service not active: ${state || 'inactive'}`);
                }
            }
            return 'ok';
        } catch (err) {
            const duration = Date.now() - startTime;
            const errCode = err.message === 'timeout' ? 28 : (err.code === 'ECONNREFUSED' ? 0 : -1);
            if (attempt < maxRetries) {
                log.info(`[监控] ${host}:${processPort} process_exporter 检测异常（第${attempt}次, ${duration}ms）: ${err.message}，重试...`);
                await new Promise(r => setTimeout(r, 3000));
            } else {
                return `failed:${errCode}`;
            }
        }
    }
    return 'failed:-1';
}

/**
 * 根据路径返回进程组分类
 */
function getProcessGroup(path) {
    if (!path) return 'other';
    if (path.startsWith('/sf/bin/')) return '/sf/bin/';
    if (path.startsWith('/sf/vs/')) return '/sf/vs/';
    if (path.startsWith('/sf/sbin/')) return '/sf/sbin/';
    if (path.startsWith('/sf/sdn/')) return '/sf/sdn/';
    if (path.startsWith('/sf/vn/')) return '/sf/vn/';
    if (path.startsWith('/sf/cluster/')) return '/sf/cluster/';
    if (path.startsWith('/sf/mysql/')) return '/sf/mysql/';
    if (path.startsWith('/sf/sgp/')) return '/sf/sgp/';
    if (path.startsWith('/usr/local/sf/')) return '/usr/local/sf/';
    if (path.startsWith('/usr/share/')) return '/usr/share/';
    if (path.startsWith('/usr/')) return '/usr/';
    if (path.startsWith('/sbin/') || path.startsWith('/usr/sbin/')) return '/usr/sbin/';
    if (path.startsWith('/bin/') || path.startsWith('/usr/bin/')) return '/usr/bin/';
    return 'other';
}

/**
 * POST /api/monitor/health-check/trigger
 * 手动触发健康检查（即时执行）
 */
router.post('/api/monitor/health-check/trigger', async (req, res) => {
    try {
        log.info(`[监控] 手动触发健康检查`);
        if (envHealthModule) {
            await envHealthModule.doEnvHealthCheck();
        } else {
            return res.json({ code: 1, msg: 'envHealthModule 未初始化' });
        }
        res.json({ code: 0, msg: '健康检查已触发' });
    } catch (err) {
        log.error(`[监控] 健康检查触发失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/ssh-backoff-status
 * 查看 SSH 退避状态
 */
router.get('/api/monitor/ssh-backoff-status', async (req, res) => {
    try {
        const status = envHealthModule ? envHealthModule.getSshBackoffStatus() : [];
        const nodes = req.productCode ? await productNodeSet() : null;
        res.json({ code: 0, data: nodes ? status.filter(row => nodes.has(row.nodeIp)) : status });
    } catch (err) {
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * POST /api/monitor/ssh-backoff-reset
 * 重置指定节点或全部 SSH 退避记录
 * body: { nodeIp?: string }  不传 nodeIp 则重置全部
 */
router.post('/api/monitor/ssh-backoff-reset', async (req, res) => {
    try {
        const { nodeIp } = req.body || {};
        if (envHealthModule) {
            if (req.productCode) {
                const nodes = await productNodeSet();
                if (nodeIp && !nodes.has(nodeIp)) return res.status(404).json({code: 1, msg: '当前产品下找不到该节点'});
                for (const ip of nodeIp ? [nodeIp] : nodes) envHealthModule.resetSshBackoff(ip);
            } else envHealthModule.resetSshBackoff(nodeIp || null);
            log.info(`[监控] 手动重置 SSH 退避：${nodeIp || '全部'}`);
        }
        res.json({ code: 0, msg: nodeIp ? `${nodeIp} 退避已重置` : '全部退避记录已重置' });
    } catch (err) {
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/process-overview
 * 进程维度总览：按产品+版本分组，聚合展示进程内存统计
 */
router.get('/api/monitor/process-overview', async (req, res) => {
    try {
        const PROMETHEUS_URL = datasource.url();

        const envs = await query(
            `SELECT cluster_ip, monitor_nodes, node_ips, collect_ips, platform_product_code FROM ${productScope.rows('env_info')} WHERE monitor_enabled = 1`
        );

        if (envs.length === 0) {
            return res.json({ code: 0, data: {} });
        }

        const versionMap = await getEnvVersionMap(envs.map(e => e.cluster_ip));
        const groups = extractGroups(envs, versionMap);

        // 4. 批量查询 Prometheus 进程内存
        const result = {};

        for (const [key, group] of Object.entries(groups)) {
            if (group.nodes.length === 0) continue;

            // 并行查询多个进程指标
            const processQueries = {
                // 内存（resident 类型）
                memory: `namedprocess_namegroup_memory_bytes{memtype="resident"}`,
                // 线程数
                threads: `namedprocess_namegroup_num_threads`,
                // 文件描述符数
                fds: `namedprocess_namegroup_open_filedesc`,
                // CPU 使用率（每秒 CPU 时间）
                cpu: `rate(namedprocess_namegroup_cpu_seconds_total[5m])`,
            };

            log.info(`[监控] 进程维度查询 ${key}: ${group.nodes.length} 节点, ${group.envs.length} 环境`);

            try {
                // 并行查询所有指标
                const queryPromises = Object.entries(processQueries).map(async ([metric, expr]) => {
                    const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(expr)}`;
                    const res = await fetch(url);
                    return { metric, data: await res.json() };
                });

                const queryResults = await Promise.all(queryPromises);
                const metricData = {};

                for (const { metric, data } of queryResults) {
                    if (data.status !== 'success' || !data.data?.result) {
                        log.warn(`[监控] ${metric} 查询失败`);
                        continue;
                    }
                    metricData[metric] = data.data.result;
                }

                log.info(`[监控] Prometheus 返回: memory=${metricData.memory?.length || 0}, threads=${metricData.threads?.length || 0}, fds=${metricData.fds?.length || 0}, cpu=${metricData.cpu?.length || 0}`);

                // 构建节点 IP 到环境的映射
                const nodeToEnv = {};
                for (const envIp of group.envs) {
                    const envData = envs.find(e => e.cluster_ip === envIp);
                    if (envData) {
                        try {
                            const mn = typeof envData.monitor_nodes === 'string'
                                ? JSON.parse(envData.monitor_nodes)
                                : envData.monitor_nodes;
                            Object.keys(mn?.nodes || {}).forEach(nodeIp => {
                                nodeToEnv[nodeIp] = envIp;
                            });
                        } catch (e) {}
                    }
                }

                // 按进程名聚合（只统计属于当前分组的节点）
                const processMap = {};
                const groupNodeSet = new Set(group.nodes);

                // 辅助函数：处理单个指标结果
                const processMetricResult = (result, metricName, valueExtractor) => {
                    const instance = result.metric?.instance || '';
                    const nodeIp = instance.replace(/:\d+$/, '');
                    if (!groupNodeSet.has(nodeIp)) return;

                    const groupname = result.metric?.groupname || 'unknown';
                    const value = valueExtractor(result);

                    if (!processMap[groupname]) {
                        processMap[groupname] = {
                            memories: [],
                            threads: [],
                            fds: [],
                            cpus: [],
                            envs: new Set()
                        };
                    }
                    if (value > 0) {
                        processMap[groupname][metricName].push(value);
                    }
                    if (nodeToEnv[nodeIp]) {
                        processMap[groupname].envs.add(nodeToEnv[nodeIp]);
                    }
                };

                // 处理各指标
                for (const item of metricData.memory || []) {
                    processMetricResult(item, 'memories', r => parseFloat(r.value?.[1] || 0));
                }
                for (const item of metricData.threads || []) {
                    processMetricResult(item, 'threads', r => parseFloat(r.value?.[1] || 0));
                }
                for (const item of metricData.fds || []) {
                    processMetricResult(item, 'fds', r => parseFloat(r.value?.[1] || 0));
                }
                for (const item of metricData.cpu || []) {
                    processMetricResult(item, 'cpus', r => parseFloat(r.value?.[1] || 0) * 100); // 转为百分比
                }

                // 计算统计值并转换为数组
                const processes = Object.entries(processMap)
                    .map(([name, data]) => {
                        const memories = data.memories;
                        const threads = data.threads;
                        const fds = data.fds;
                        const cpus = data.cpus;

                        if (memories.length === 0) return null;

                        // 内存统计
                        const avgBytes = memories.reduce((a, b) => a + b, 0) / memories.length;
                        const maxBytes = Math.max(...memories);
                        const minBytes = Math.min(...memories);

                        // 线程统计
                        const avgThreads = threads.length > 0 ? threads.reduce((a, b) => a + b, 0) / threads.length : 0;
                        const maxThreads = threads.length > 0 ? Math.max(...threads) : 0;

                        // FD 统计
                        const avgFds = fds.length > 0 ? fds.reduce((a, b) => a + b, 0) / fds.length : 0;
                        const maxFds = fds.length > 0 ? Math.max(...fds) : 0;

                        // CPU 统计
                        const avgCpu = cpus.length > 0 ? cpus.reduce((a, b) => a + b, 0) / cpus.length : 0;
                        const maxCpu = cpus.length > 0 ? Math.max(...cpus) : 0;

                        return {
                            name,
                            avgMemoryMB: Math.round(avgBytes / 1024 / 1024 * 10) / 10,
                            maxMemoryMB: Math.round(maxBytes / 1024 / 1024 * 10) / 10,
                            minMemoryMB: Math.round(minBytes / 1024 / 1024 * 10) / 10,
                            avgThreads: Math.round(avgThreads * 10) / 10,
                            maxThreads: Math.round(maxThreads),
                            avgFds: Math.round(avgFds),
                            maxFds: Math.round(maxFds),
                            avgCpu: Math.round(avgCpu * 10) / 10,
                            maxCpu: Math.round(maxCpu * 10) / 10,
                            sampleCount: memories.length,
                            environments: Array.from(data.envs)
                        };
                    })
                    .filter(p => p !== null)
                    .sort((a, b) => b.avgMemoryMB - a.avgMemoryMB); // 按内存降序

                if (!result[group.product]) {
                    result[group.product] = {};
                }
                result[group.product][group.version] = {
                    envCount: group.envs.length,
                    nodeCount: group.nodes.length,
                    processes
                };

            } catch (err) {
                log.warn(`[监控] 查询 Prometheus 失败 (${key}): ${err.message}`);
            }
        }

        res.json({ code: 0, data: result });

    } catch (err) {
        log.error(`[监控] 进程维度总览查询失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/node-overview
 * 节点维度总览：按产品+版本分组，展示节点主机指标统计
 */
router.get('/api/monitor/node-overview', async (req, res) => {
    try {
        const PROMETHEUS_URL = datasource.url();

        const envs = await query(
            `SELECT cluster_ip, monitor_nodes, node_ips, collect_ips, platform_product_code FROM ${productScope.rows('env_info')} WHERE monitor_enabled = 1`
        );

        if (envs.length === 0) {
            return res.json({ code: 0, data: {} });
        }

        const versionMap = await getEnvVersionMap(envs.map(e => e.cluster_ip));
        const groups = extractGroups(envs, versionMap);

        // 4. 查询 Prometheus 主机指标
        const result = {};

        for (const [key, group] of Object.entries(groups)) {
            if (group.nodes.length === 0) continue;

            log.info(`[监控] 节点维度查询 ${key}: ${group.nodes.length} 节点`);

            const nodes = [];

            try {
                // 并行查询多个指标
                const queries = {
                    // 系统运行时长（秒）
                    uptime: `node_boot_time_seconds`,
                    // 系统负载
                    load: `node_load1`,
                    // CPU 使用率（100 - idle）
                    cpu: `100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100)`,
                    // 内存使用率
                    mem: `(1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes) * 100`,
                    // Swap 使用率
                    swap: `(1 - node_memory_SwapFree_bytes / node_memory_SwapTotal_bytes) * 100`,
                };

                const queryPromises = Object.entries(queries).map(async ([metric, expr]) => {
                    const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(expr)}`;
                    const res = await fetch(url);
                    return { metric, data: await res.json() };
                });

                const queryResults = await Promise.all(queryPromises);
                const metricData = {};

                for (const { metric, data } of queryResults) {
                    if (data.status !== 'success') continue;
                    metricData[metric] = {};
                    for (const item of data.data.result) {
                        const instance = item.metric?.instance || '';
                        const ip = instance.replace(/:\d+$/, '');
                        const value = parseFloat(item.value?.[1] || 0);
                        if (ip) metricData[metric][ip] = value;
                    }
                }

                // 构建节点列表
                for (const nodeIp of group.nodes) {
                    // 运行时长转换为天+小时
                    const bootTime = metricData['uptime']?.[nodeIp] || 0;
                    const uptimeSeconds = bootTime > 0 ? (Date.now() / 1000 - bootTime) : 0;
                    const uptimeDays = Math.floor(uptimeSeconds / 86400);
                    const uptimeHours = Math.floor((uptimeSeconds % 86400) / 3600);
                    const uptimeStr = uptimeDays > 0 ? `${uptimeDays}天${uptimeHours}时` : `${uptimeHours}小时`;

                    nodes.push({
                        ip: nodeIp,
                        uptime: uptimeStr,
                        uptimeDays: Math.round(uptimeSeconds / 86400 * 10) / 10,
                        load: metricData['load']?.[nodeIp]?.toFixed(2) || '-',
                        cpu: metricData['cpu']?.[nodeIp]?.toFixed(1) || '-',
                        mem: metricData['mem']?.[nodeIp]?.toFixed(1) || '-',
                        swap: metricData['swap']?.[nodeIp]?.toFixed(1) || '-',
                    });
                }

                // 按运行时长排序（运行时间长的在前）
                nodes.sort((a, b) => b.uptimeDays - a.uptimeDays);

            } catch (err) {
                log.warn(`[监控] 节点指标查询失败 (${key}): ${err.message}`);
            }

            if (!result[group.product]) {
                result[group.product] = {};
            }
            result[group.product][group.version] = {
                envCount: group.envs.length,
                nodeCount: group.nodes.length,
                nodes
            };
        }

        res.json({ code: 0, data: result });

    } catch (err) {
        log.error(`[监控] 节点维度总览查询失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/storage-overview
 * 存储维度总览：按产品+版本分组，展示磁盘使用统计
 */
router.get('/api/monitor/storage-overview', async (req, res) => {
    try {
        const PROMETHEUS_URL = datasource.url();

        const envs = await query(
            `SELECT cluster_ip, monitor_nodes, node_ips, collect_ips, platform_product_code FROM ${productScope.rows('env_info')} WHERE monitor_enabled = 1`
        );

        if (envs.length === 0) {
            return res.json({ code: 0, data: {} });
        }

        const versionMap = await getEnvVersionMap(envs.map(e => e.cluster_ip));
        const groups = extractGroups(envs, versionMap);

        const result = {};
        for (const [key, group] of Object.entries(groups)) {
            if (group.nodes.length === 0) continue;

            log.info(`[监控] 存储维度查询 ${key}: ${group.nodes.length} 节点`);

            try {
                // 查询磁盘指标
                const queries = {
                    // 磁盘使用率
                    usage: `(1 - node_filesystem_avail_bytes{fstype=~"ext4|xfs"} / node_filesystem_size_bytes{fstype=~"ext4|xfs"}) * 100`,
                    // 磁盘总大小
                    size: `node_filesystem_size_bytes{fstype=~"ext4|xfs"}`,
                    // 磁盘可用空间
                    avail: `node_filesystem_avail_bytes{fstype=~"ext4|xfs"}`,
                    // 磁盘 inode 使用率
                    inode: `(1 - node_filesystem_files_free{fstype=~"ext4|xfs"} / node_filesystem_files{fstype=~"ext4|xfs"}) * 100`,
                };

                const queryPromises = Object.entries(queries).map(async ([metric, expr]) => {
                    const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(expr)}`;
                    const res = await fetch(url);
                    return { metric, data: await res.json() };
                });

                const queryResults = await Promise.all(queryPromises);
                const metricData = {};

                for (const { metric, data } of queryResults) {
                    if (data.status !== 'success') continue;
                    metricData[metric] = {};
                    for (const item of data.data.result) {
                        const instance = item.metric?.instance || '';
                        const ip = instance.replace(/:\d+$/, '');
                        const mount = item.metric?.mountpoint || '/';
                        const value = parseFloat(item.value?.[1] || 0);
                        if (!metricData[metric][ip]) metricData[metric][ip] = {};
                        metricData[metric][ip][mount] = value;
                    }
                }

                const groupNodeSet = new Set(group.nodes);
                const storageList = [];

                for (const nodeIp of group.nodes) {
                    const usageMap = metricData['usage']?.[nodeIp] || {};
                    const sizeMap = metricData['size']?.[nodeIp] || {};
                    const availMap = metricData['avail']?.[nodeIp] || {};
                    const inodeMap = metricData['inode']?.[nodeIp] || {};

                    if (Object.keys(usageMap).length === 0) {
                        storageList.push({
                            ip: nodeIp,
                            filesystems: []
                        });
                        continue;
                    }

                    const filesystems = Object.keys(usageMap).map(mount => {
                        const usage = usageMap[mount] || 0;
                        const sizeBytes = sizeMap[mount] || 0;
                        const availBytes = availMap[mount] || 0;
                        const inode = inodeMap[mount] || 0;

                        const sizeGB = sizeBytes > 0 ? (sizeBytes / 1024 / 1024 / 1024).toFixed(1) : 0;
                        const availGB = availBytes > 0 ? (availBytes / 1024 / 1024 / 1024).toFixed(1) : 0;

                        return {
                            mount,
                            usage: usage.toFixed(1),
                            sizeGB,
                            availGB,
                            inode: inode.toFixed(1)
                        };
                    }).sort((a, b) => parseFloat(b.usage) - parseFloat(a.usage));

                    storageList.push({ ip: nodeIp, filesystems });
                }

                if (!result[group.product]) result[group.product] = {};
                result[group.product][group.version] = {
                    envCount: group.envs.length,
                    nodeCount: group.nodes.length,
                    storages: storageList
                };

            } catch (err) {
                log.warn(`[监控] 存储指标查询失败 (${key}): ${err.message}`);
            }
        }

        res.json({ code: 0, data: result });

    } catch (err) {
        log.error(`[监控] 存储维度总览查询失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/network-overview
 * 网络维度总览：按产品+版本分组，展示网络流量统计
 */
router.get('/api/monitor/network-overview', async (req, res) => {
    try {
        const PROMETHEUS_URL = datasource.url();

        const envs = await query(
            `SELECT cluster_ip, monitor_nodes, node_ips, collect_ips, platform_product_code FROM ${productScope.rows('env_info')} WHERE monitor_enabled = 1`
        );

        if (envs.length === 0) {
            return res.json({ code: 0, data: {} });
        }

        const versionMap = await getEnvVersionMap(envs.map(e => e.cluster_ip));
        const groups = extractGroups(envs, versionMap);

        const result = {};
        for (const [key, group] of Object.entries(groups)) {
            if (group.nodes.length === 0) continue;

            log.info(`[监控] 网络维度查询 ${key}: ${group.nodes.length} 节点`);

            try {
                // 查询网络指标
                const queries = {
                    // 入流量
                    rxRate: `rate(node_network_receive_bytes_total{device!="lo"}[5m]) / 1024 / 1024`,
                    // 出流量
                    txRate: `rate(node_network_transmit_bytes_total{device!="lo"}[5m]) / 1024 / 1024`,
                    // 接收错误
                    rxErr: `rate(node_network_receive_errs_total{device!="lo"}[5m])`,
                    // 发送错误
                    txErr: `rate(node_network_transmit_errs_total{device!="lo"}[5m])`,
                    // TCP 连接数
                    tcp: `node_netstat_tcp_CurrEstab`,
                };

                const queryPromises = Object.entries(queries).map(async ([metric, expr]) => {
                    const url = `${PROMETHEUS_URL}/api/v1/query?query=${encodeURIComponent(expr)}`;
                    const res = await fetch(url);
                    return { metric, data: await res.json() };
                });

                const queryResults = await Promise.all(queryPromises);
                const metricData = {};

                for (const { metric, data } of queryResults) {
                    if (data.status !== 'success') continue;
                    metricData[metric] = {};
                    for (const item of data.data.result) {
                        const instance = item.metric?.instance || '';
                        const ip = instance.replace(/:\d+$/, '');
                        const device = item.metric?.device || '';
                        const value = parseFloat(item.value?.[1] || 0);
                        if (!metricData[metric][ip]) metricData[metric][ip] = {};
                        if (device) {
                            if (!metricData[metric][ip].interfaces) metricData[metric][ip].interfaces = {};
                            metricData[metric][ip].interfaces[device] = value;
                        } else {
                            metricData[metric][ip].value = value;
                        }
                    }
                }

                const groupNodeSet = new Set(group.nodes);
                const networkList = [];

                for (const nodeIp of group.nodes) {
                    const rxData = metricData['rxRate']?.[nodeIp]?.interfaces || {};
                    const txData = metricData['txRate']?.[nodeIp]?.interfaces || {};
                    const rxErrData = metricData['rxErr']?.[nodeIp]?.interfaces || {};
                    const txErrData = metricData['txErr']?.[nodeIp]?.interfaces || {};
                    const tcpConn = metricData['tcp']?.[nodeIp]?.value || 0;

                    // 计算总流量（排除 lo）
                    let totalRx = 0, totalTx = 0, totalRxErr = 0, totalTxErr = 0;
                    Object.values(rxData).forEach(v => totalRx += v);
                    Object.values(txData).forEach(v => totalTx += v);
                    Object.values(rxErrData).forEach(v => totalRxErr += v);
                    Object.values(txErrData).forEach(v => totalTxErr += v);

                    // 找出流量最大的接口
                    const interfaces = Object.keys(rxData).map(dev => ({
                        device: dev,
                        rx: (rxData[dev] || 0).toFixed(2),
                        tx: (txData[dev] || 0).toFixed(2)
                    })).sort((a, b) => (parseFloat(b.rx) + parseFloat(b.tx)) - (parseFloat(a.rx) + parseFloat(a.tx)));

                    networkList.push({
                        ip: nodeIp,
                        totalRxMBps: totalRx.toFixed(2),
                        totalTxMBps: totalTx.toFixed(2),
                        rxErr: totalRxErr.toFixed(2),
                        txErr: totalTxErr.toFixed(2),
                        tcpConn: Math.round(tcpConn),
                        interfaces: interfaces.slice(0, 3) // 只显示前3个接口
                    });
                }

                if (!result[group.product]) result[group.product] = {};
                result[group.product][group.version] = {
                    envCount: group.envs.length,
                    nodeCount: group.nodes.length,
                    networks: networkList
                };

            } catch (err) {
                log.warn(`[监控] 网络指标查询失败 (${key}): ${err.message}`);
            }
        }

        res.json({ code: 0, data: result });

    } catch (err) {
        log.error(`[监控] 网络维度总览查询失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

// ==================== 资源泄露检测 ====================

// 正在检测中的集群
const leakRunning = new Set();

/**
 * GET /api/monitor/leak-list - 获取泄露检测列表（从数据库）
 * ?clusterIp=&type=all|memory|handle&threshold=0.8
 */
router.get('/api/monitor/leak-list', async (req, res) => {
    try {
        const { clusterIp, type, threshold, minAnnualRise, minDailyRise, minTotalRise } = req.query;
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });

        const allResults = await resourceLeakModule.getAllLatestResults();
        const isRunning = await Promise.all(allResults.map(r =>
            resourceLeakModule.isLeakRunning(r.cluster_ip).then(v => [r.cluster_ip, v])
        )).then(pairs => Object.fromEntries(pairs));

        // 取当前 monitor_enabled 状态（env_info）；product 从 hardware_db 权威获取（与泄露提交版本链路同源）
        const enabledRows = await query(`SELECT cluster_ip, monitor_enabled, platform_product_code FROM ${productScope.rows('env_info')} WHERE cluster_ip IS NOT NULL AND cluster_ip != ''`);
        const enabledMap = new Map();
        const envProductMap = new Map();
        for (const r of enabledRows) {
            enabledMap.set(r.cluster_ip, r.monitor_enabled === 1 || r.monitor_enabled === '1');
            const envProd = canonicalProduct(r.platform_product_code);
            if (envProd) envProductMap.set(r.cluster_ip, envProd);
        }
        const envExistsMap = enabledMap; // 同一份数据也用于判断 env_info 是否还存在该集群

        // product ← hardware_db.environment（getClusterAuthInfo 同源），再以 env_info.platform_product_code 为准
        const productMap = new Map();
        try {
            const prodIps = allResults.map(r => r.cluster_ip)
                .concat(enabledRows.map(r => r.cluster_ip))
                .filter((ip, i, arr) => ip && arr.indexOf(ip) === i);
            const prodRows = await hardwareDb.getBatchClusterProduct(prodIps);
            for (const [ip, prod] of prodRows) productMap.set(ip, canonicalProduct(prod) || (prod || 'hci').toLowerCase());
        } catch (e) {
            log.warn(`[泄露检测] 获取集群产品类型失败: ${e.message}`);
        }
        for (const [ip, prod] of envProductMap) productMap.set(ip, prod);

        // 获取排除的进程列表 + 已知标注列表
        const excludedProcesses = await resourceLeakModule.getExcludedProcesses();
        const excludedSet = new Set(excludedProcesses.filter(p => !p.is_known).map(p => p.pattern));
        const knownMap = new Map();
        for (const p of excludedProcesses) {
            if (p.is_known) knownMap.set(p.pattern, { reason: p.reason, td_id: p.td_id });
        }

        let results = allResults.map(entry => {
            const { data, run_at, run_type, days, cluster_ip } = entry;
            const all_nodes = {};
            for (const node of (data.nodes || [])) {
                // 过滤掉排除的进程；保留已知标注的进程，并附 reason/td_id/is_known 字段供前端展示徽章
                all_nodes[node.node_ip] = (node.all_processes || [])
                    .filter(p => !excludedSet.has(p.process))
                    .map(p => {
                        const k = knownMap.get(p.process);
                        return k ? { ...p, is_known: true, known_reason: k.reason, known_td_id: k.td_id } : p;
                    });
            }
            const totalProcessCount = Object.values(all_nodes).reduce((s, ps) => s + ps.length, 0);
            return {
                cluster_ip,
                run_at,
                run_type,
                days,
                time_range: data.time_range,
                from_ts: data.from_ts,
                to_ts: data.to_ts,
                product: productMap.get(cluster_ip) || 'hci',
                total_process_count: totalProcessCount,
                all_nodes,
                excluded_count: excludedSet.size,
                known_count: knownMap.size,
                _running: isRunning[cluster_ip] || false,
                monitor_enabled: enabledMap.has(cluster_ip) ? enabledMap.get(cluster_ip) : false,
                env_exists: envExistsMap.has(cluster_ip)
            };
        });

        if (clusterIp) results = results.filter(r => r.cluster_ip === clusterIp);
        if (type === 'memory') {
            results = results.map(r => ({
                ...r,
                all_nodes: Object.fromEntries(Object.entries(r.all_nodes).map(([ip, p]) => [ip, p.filter(x => x.type === 'memory')]))
            }));
        } else if (type === 'handle') {
            results = results.map(r => ({
                ...r,
                all_nodes: Object.fromEntries(Object.entries(r.all_nodes).map(([ip, p]) => [ip, p.filter(x => x.type === 'file_handle')]))
            }));
        }
        // 应用 r_value 阈值 + 最小意义涨幅过滤（annual/daily/total，历史无对应字段时跳过）
        const hasRiseFilter = minAnnualRise !== undefined && minAnnualRise !== ''
            || minDailyRise !== undefined && minDailyRise !== ''
            || minTotalRise !== undefined && minTotalRise !== '';
        const t = threshold ? parseFloat(threshold) : 0;
        const riseParams = {
            annual: minAnnualRise !== undefined && minAnnualRise !== '' ? parseFloat(minAnnualRise) : null,
            daily: minDailyRise !== undefined && minDailyRise !== '' ? parseFloat(minDailyRise) : null,
            total: minTotalRise !== undefined && minTotalRise !== '' ? parseFloat(minTotalRise) : null,
        };
        const passRise = (p) => {
            if (!hasRiseFilter) return true;
            // 有字段才按对应阈值过滤；历史无字段的项放行（等下次检测覆盖）
            if (riseParams.annual != null && p.annual_rise != null && p.annual_rise < riseParams.annual) return false;
            if (riseParams.daily != null && p.daily_rise != null && p.daily_rise < riseParams.daily) return false;
            if (riseParams.total != null && p.total_rise != null && p.total_rise < riseParams.total) return false;
            return true;
        };

        const filterNodeProcs = (procs) => procs
            ?.filter(x => (!t || x.r_value >= t) && passRise(x)) || [];

        // Compute status from filtered all_nodes: is_leak = r_value >= threshold 且满足最小意义涨幅
        const effectiveThreshold = threshold ? parseFloat(threshold) : 0.8;
        results = results.map(r => {
            const allNodesWithLeak = Object.fromEntries(
                Object.entries(r.all_nodes).map(([ip, ps]) => [ip, filterNodeProcs(ps).map(p => ({
                    ...p,
                    is_leak: p.r_value >= effectiveThreshold
                }))])
            );
            const allProcs = Object.values(allNodesWithLeak).flat();
            const leakCount = allProcs.filter(p => p.is_leak).length;
            return {
                ...r,
                all_nodes: allNodesWithLeak,
                has_leak: leakCount > 0,
                leak_count: leakCount
            };
        });

        res.json({ code: 0, data: results });
    } catch (err) {
        log.error(`[监控] 获取泄露列表失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/node-process-count - 获取某节点的实际进程数（来自 Prometheus）
 * ?nodeIp=
 */
router.get('/api/monitor/node-process-count', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const { nodeIp } = req.query;
        if (!nodeIp) return res.json({ code: 1, msg: '缺少 nodeIp 参数' });
        if (req.productCode && !(await productNodeSet()).has(nodeIp)) {
            return res.status(404).json({code: 1, msg: '当前产品下找不到该节点'});
        }
        const count = await resourceLeakModule.getNodeProcessCount(nodeIp);
        res.json({ code: 0, data: { node_ip: nodeIp, process_count: count } });
    } catch (err) {
        log.error(`[监控] 获取节点进程数失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/leak-excluded-processes - 获取排除的进程列表
 */
router.get('/api/monitor/leak-excluded-processes', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const list = await resourceLeakModule.getExcludedProcesses();
        res.json({ code: 0, data: list });
    } catch (err) {
        log.error(`[监控] 获取排除进程失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * POST /api/monitor/leak-excluded-processes - 添加排除进程
 * body: { pattern, reason }
 */
router.post('/api/monitor/leak-excluded-processes', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const { pattern, reason } = req.body || {};
        if (!pattern) return res.json({ code: 1, msg: '缺少 pattern 参数' });
        const ok = await resourceLeakModule.addExcludedProcess(String(pattern).trim(), (reason || '').trim());
        res.json({ code: ok ? 0 : 1, msg: ok ? '' : '添加失败' });
    } catch (err) {
        log.error(`[监控] 添加排除进程失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * DELETE /api/monitor/leak-excluded-processes - 删除排除进程
 * body: { pattern }
 */
router.delete('/api/monitor/leak-excluded-processes', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const pattern = req.query.pattern || req.body?.pattern;
        if (!pattern) return res.json({ code: 1, msg: '缺少 pattern 参数' });
        const ok = await resourceLeakModule.removeExcludedProcess(pattern);
        res.json({ code: ok ? 0 : 1, msg: ok ? '' : '删除失败' });
    } catch (err) {
        log.error(`[监控] 删除排除进程失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

// ===== 已知泄露标注（is_known=1，保留显示并打标签） =====

/**
 * GET /api/monitor/leak-known-annotations - 获取已知标注列表
 */
router.get('/api/monitor/leak-known-annotations', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const list = await resourceLeakModule.getKnownAnnotations();
        res.json({ code: 0, data: list });
    } catch (err) {
        log.error(`[监控] 获取已知标注失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * POST /api/monitor/leak-known-annotations - 添加已知标注
 * body: { pattern, reason, td_id }
 */
router.post('/api/monitor/leak-known-annotations', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const { pattern, reason, td_id } = req.body || {};
        if (!pattern) return res.json({ code: 1, msg: '缺少 pattern 参数' });
        const ok = await resourceLeakModule.addKnownAnnotation(
            String(pattern).trim(), (reason || '').trim(), (td_id || '').trim()
        );
        res.json({ code: ok ? 0 : 1, msg: ok ? '' : '添加失败' });
    } catch (err) {
        log.error(`[监控] 添加已知标注失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * PUT /api/monitor/leak-known-annotations - 更新已知标注（原因/TD号）
 * body: { pattern, reason, td_id }
 */
router.put('/api/monitor/leak-known-annotations', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const { pattern, reason, td_id } = req.body || {};
        if (!pattern) return res.json({ code: 1, msg: '缺少 pattern 参数' });
        const ok = await resourceLeakModule.updateKnownAnnotation(
            String(pattern).trim(), (reason || '').trim(), (td_id || '').trim()
        );
        res.json({ code: ok ? 0 : 1, msg: ok ? '' : '更新失败（标注不存在或 DB 错误）' });
    } catch (err) {
        log.error(`[监控] 更新已知标注失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * DELETE /api/monitor/leak-known-annotations - 删除已知标注
 * query: pattern
 */
router.delete('/api/monitor/leak-known-annotations', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const pattern = req.query.pattern || req.body?.pattern;
        if (!pattern) return res.json({ code: 1, msg: '缺少 pattern 参数' });
        const ok = await resourceLeakModule.removeKnownAnnotation(pattern);
        res.json({ code: ok ? 0 : 1, msg: ok ? '' : '删除失败' });
    } catch (err) {
        log.error(`[监控] 删除已知标注失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/resource-leak-check - 手动执行泄露检测
 * ?clusterIp=&days=7
 */
router.get('/api/monitor/resource-leak-check', async (req, res) => {
    const { clusterIp, days } = req.query;
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        if (!clusterIp) return res.json({ code: 1, msg: '缺少 clusterIp 参数' });

        if (leakRunning.has(clusterIp)) {
            return res.json({ code: 1, msg: `${clusterIp} 正在检测中，请稍候` });
        }

        const nodeIps = await resourceLeakModule.getClusterNodeIps(clusterIp);
        if (!nodeIps || nodeIps.length === 0) {
            return res.json({ code: 0, data: { cluster_ip: clusterIp, nodes: [], summary: { total: 0, normal: 0, leak: 0, no_data: 0, error: 0 } } });
        }

        leakRunning.add(clusterIp);
        try {
            const data = await resourceLeakModule.runLeakDetection(nodeIps, clusterIp, parseInt(days) || 7, 1);
            res.json({ code: 0, data });
        } finally {
            leakRunning.delete(clusterIp);
        }
    } catch (err) {
        // clusterIp 已提到 try 之外：原来这里引用 try 内 const，一旦上面的语句抛错，
        // 这里会再抛 ReferenceError，响应就永远不返回
        leakRunning.delete(clusterIp);
        log.error(`[监控] 泄露检测失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

/**
 * GET /api/monitor/processes/all - 获取所有节点的进程名列表（去重），用于排除进程配置自动补全
 */
router.get('/api/monitor/processes/all', async (req, res) => {
    try {
        if (!resourceLeakModule) return res.json({ code: 1, msg: '模块未初始化' });
        const processes = await resourceLeakModule.getAllPrometheusProcesses();
        res.json({ code: 0, data: processes });
    } catch (err) {
        log.error(`[监控] 获取全部进程名失败: ${err.message}`);
        res.json({ code: 1, msg: err.message });
    }
});

// ==================== 监控接入：平台自建（监控中心「接入监控」走这里） ====================
//
// 2026-12-05 起不再调用外部监控平台的 openapi：
//   HCI / SCP：SSH 安装 node_exporter / process_exporter（与 handleEnable 同一套原语）；
//   ACG     ：设备自带 node-exporter(9100) + acg-process-exporter(9257)，只探测登记，不装不卸；
// 结果统一写回 env_info（monitor_enabled / monitor_enabled_at / monitor_nodes）。

/** 探测节点上的 exporter 是否在出数据（本机直连，超时即视为未就绪）。 */
async function probeExporterPort(ip, port, timeoutMs = 4000) {
    try {
        const res = await fetch(`http://${ip}:${port}/metrics`, { signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) return `failed:${res.status}`;
        // 只需要状态码，不等整份抓取结果
        await res.body?.cancel?.();
        return 'ok';
    } catch {
        return 'failed';
    }
}

async function enableEnvMonitoring({ env, components = [], onStep = async () => {} }) {
    const clusterIp = String(env.cluster_ip || '').trim();
    if (!clusterIp) throw new Error('缺少环境 IP');
    const product = await hardwareProductOf(clusterIp, env.product_code || env.platform_product_code);
    const ports = config.getExporterPorts(product);
    let template = product === 'acg' ? null : loadLatestProcessTemplate(product);
    const acgRow = product === 'acg' ? (await query(
        `SELECT ssh_user, ssh_port, collect_password, node_ips, collect_ips, monitor_nodes, monitor_processes
           FROM env_info WHERE cluster_ip = ?${productScope.writeClause()}`,
        [clusterIp]
    ))[0] || {} : {};
    if (product === 'acg' && !template && String(acgRow.monitor_processes || '').trim()) {
        template = { essential: String(acgRow.monitor_processes).split(',') };
    }
    const templateProcesses = [...new Set([...(template?.essential || []).map(p => String(p).trim()).filter(Boolean)])];
    const plan = planEnable({ product, components, processNames: templateProcesses });
    // env_name 标签与「采集目标同步」保持一致，都用环境标识（缺失时才退化成 env_<IP>）。
    const envName = env.env_key || `env_${clusterIp.replace(/\./g, '_')}`;
    const ts = new Date().toISOString();
    const monitorNodes = { enabled: true, enabledAt: ts, nodes: {} };
    for (const step of plan.steps) await onStep(step);

    if (product === 'acg') {
        const acgNodeIps = nodesOf(
            env.monitor_nodes || acgRow.monitor_nodes,
            [env.node_ips, acgRow.node_ips, (Array.isArray(env.nodes) ? env.nodes.join(',') : '')].filter(Boolean).join(','),
            [env.collect_ips, acgRow.collect_ips].filter(Boolean).join(',')
        );
        const nodeIps = acgNodeIps.length ? acgNodeIps : [clusterIp];
        const acgSsh = String(env.collect_password || acgRow.collect_password || '').trim();
        if (acgSsh) {
            await onStep(`ACG：通过 SSH 安装采集器到 ${nodeIps.length} 个节点`);
            for (const nodeIp of nodeIps) {
                const result = await installNode({
                    nodeIp,
                    ssh_user: acgRow.ssh_user || 'root',
                    ssh_port: acgRow.ssh_port || 22,
                    password: acgSsh,
                    productType: 'acg',
                }, envName, plan.canInstallProcess ? templateProcesses : [], {
                    monitor_port: ports.node,
                    install_node: plan.wantNode,
                    install_process: plan.canInstallProcess,
                });
                monitorNodes.nodes[nodeIp] = {
                    status: result.nodeExporter === 'ok' || result.nodeExporter === 'skipped' ? 'installed' : 'failed',
                    nodeExporter: result.nodeExporter,
                    processExporter: result.processExporter,
                    processError: result.processError,
                    processes: result.processes,
                    installedAt: ts,
                    error: result.error,
                };
                await onStep(`${nodeIp}：主机采集器 ${result.nodeExporter === 'ok' ? '安装完成' : result.nodeExporter === 'skipped' ? '未选择' : '安装失败'}`);
            }
        } else {
            await onStep(`ACG：环境未登记采集口令，只探测设备自带采集器（${nodeIps.length} 个节点）`);
            for (const nodeIp of nodeIps) {
                const nodeExporter = plan.wantNode ? await probeExporterPort(nodeIp, ports.node) : 'skipped';
                const processExporter = plan.wantProcess ? await probeExporterPort(nodeIp, ports.process) : 'skipped';
                monitorNodes.nodes[nodeIp] = {
                    status: nodeExporter === 'ok' ? 'installed' : 'failed',
                    nodeExporter, processExporter, processes: {}, installedAt: ts,
                    error: nodeExporter === 'ok' ? null : '采集端口不可达',
                };
                await targets.writeNodeTarget(nodeIp, envName, ports.node);
                if (processExporter !== 'skipped') {
                    const previous = await targets.readTarget(nodeIp, 'process');
                    await targets.writeProcessTarget(nodeIp, envName, previous.process_names || '', ports.process);
                }
                await onStep(`${nodeIp}：采集器 ${nodeExporter === 'ok' ? '正常' : '未就绪'}`);
            }
        }
    } else {
        const envInfo = await getEnvNodes(clusterIp);
        if (!envInfo?.nodes?.length) throw new Error(`未找到环境节点信息: ${clusterIp}`);
        const authNodes = envInfo.nodes.filter(n => n.password);
        if (!authNodes.length) throw new Error('环境节点均未配置密码，请先在集群信息中配置');
        const wantNode = plan.wantNode;
        const canInstallProcess = plan.canInstallProcess;
        for (const node of authNodes) {
            let nodeProcessList = [];
            if (canInstallProcess) {
                const procResult = await installer.listRunningProcesses(
                    node.nodeIp, node.ssh_user, node.password, node.ssh_port, [], product, node.hostCommand
                );
                if (procResult.success && procResult.processes.length > 0) {
                    const runningSet = new Set(procResult.processes.map(p => p.name.toLowerCase()));
                    nodeProcessList = templateProcesses.filter(p => runningSet.has(p.toLowerCase()) || runningSet.has(p.split('/').pop().toLowerCase()));
                }
                // 模板进程当前未运行时仍按模板安装采集器，待进程启动后即可采到数据
                if (!nodeProcessList.length) nodeProcessList = templateProcesses;
            }
            const result = await installNode(node, envName, nodeProcessList, {
                monitor_port: ports.node,
                install_node: wantNode,
                install_process: canInstallProcess,
            });
            monitorNodes.nodes[node.nodeIp] = {
                status: result.nodeExporter === 'ok' || result.nodeExporter === 'skipped' ? 'installed' : 'failed',
                nodeExporter: result.nodeExporter,
                processExporter: result.processExporter,
                processError: result.processError,
                processes: result.processes,
                installedAt: ts,
                error: result.error,
            };
            await onStep(`${node.nodeIp}：主机采集器 ${result.nodeExporter === 'ok' ? '安装完成' : result.nodeExporter === 'skipped' ? '未选择' : '安装失败'}`);
        }
    }

    await targets.reloadPrometheus();

    const nodes = Object.values(monitorNodes.nodes);
    const installed = nodes.filter(n => n.status === 'installed').length;
    const seriesEstimate = installed * 8000;
    const updateResult = await query(
        `UPDATE env_info SET monitor_enabled = 1, monitor_enabled_at = NOW(), monitor_port = ?,
            monitor_nodes = ?, series_estimate = ?, last_metric_time = NOW()
          WHERE cluster_ip = ?${productScope.writeClause()}`,
        [ports.node, JSON.stringify(monitorNodes), seriesEstimate, clusterIp]
    );
    // 与 /api/monitor/enable 一致：库里没有该环境时补一条，避免装了采集却查不到状态。
    if (!updateResult || updateResult.affectedRows === 0) {
        await query(
            `INSERT INTO env_info
                (env_key, cluster_ip, env_type, platform_product_code, monitor_enabled, monitor_enabled_at,
                 monitor_port, monitor_nodes, series_estimate, last_metric_time, create_time, update_time)
             VALUES (?, ?, 'CLUSTER', ?, 1, NOW(), ?, ?, ?, NOW(), NOW(), NOW())
             ON DUPLICATE KEY UPDATE monitor_enabled = 1, monitor_enabled_at = NOW(),
                 monitor_port = VALUES(monitor_port), monitor_nodes = VALUES(monitor_nodes),
                 series_estimate = VALUES(series_estimate), last_metric_time = NOW(), update_time = NOW()`,
            [`cluster-${clusterIp}`, clusterIp, product, ports.node, JSON.stringify(monitorNodes), seriesEstimate]
        );
    }

    log.info(`[监控] 接入完成 cluster=${clusterIp} product=${product} 节点=${installed}/${nodes.length}`);
    return { total: nodes.length, installed, failed: nodes.length - installed, nodes: monitorNodes.nodes, port: ports.node };
}

/**
 * 停止监控：只移除本机采集目标并清空 env_info 的监控状态，
 * **不在设备上卸载任何采集器**（前端「解除绑定」提示的就是采集器仍将运行）。
 */
async function disableEnvMonitoring({ env, onStep = async () => {} }) {
    const clusterIp = String(env.cluster_ip || '').trim();
    if (!clusterIp) throw new Error('缺少环境 IP');
    const rows = await query(
        `SELECT monitor_nodes, node_ips FROM env_info WHERE cluster_ip = ?${productScope.writeClause()}`,
        [clusterIp]
    );
    let nodeIps = nodesOf(rows[0]?.monitor_nodes, rows[0]?.node_ips, '');
    if (!nodeIps.length) nodeIps = [clusterIp];
    for (const nodeIp of nodeIps) await targets.deleteTarget(nodeIp);
    await targets.reloadPrometheus();
    await query(
        `UPDATE env_info SET monitor_enabled = 0, monitor_enabled_at = NULL, monitor_port = 9100,
            monitor_processes = NULL, monitor_nodes = NULL, series_estimate = NULL
          WHERE cluster_ip = ?${productScope.writeClause()}`,
        [clusterIp]
    );
    await onStep(`已移除 ${nodeIps.length} 个采集目标，设备上的采集器未做改动`);
    log.info(`[监控] 停止监控 cluster=${clusterIp} 目标=${nodeIps.length}`);
    return { nodes: nodeIps.length };
}

module.exports = {
    init, checkNode, getEnvNodes, setEnvHealthModule, doRestartExporter,
    enableEnvMonitoring, disableEnvMonitoring,
    extractGroups, exporterPortsOfEnv, queryDataAnomalies,
};

/**
 * 注入环境健康检查模块引用（避免循环依赖）
 * server.js 在初始化 env_health 后调用
 */
function setEnvHealthModule(mod) {
    envHealthModule = mod;
}
