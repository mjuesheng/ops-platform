/**
 * 环境健康检查模块
 * 定时检查所有环境的健康状态，替代原 alert_monitor.js
 *
 * - 监控环境 (monitor_enabled=1): exporter 检查 + 自动恢复 + 连通性 + 存储告警
 * - 非监控环境: SSH/ping 连通性检查 + 存储告警
 * - 离线节点 DIM 通知（24 小时节流）
 */

const { exec } = require('child_process');
const { promisify } = require('util');
const execAsync = promisify(exec);

const logger = require('../utils/logger');
const log = logger.createLogger('env_health');
const alert = require('./alert');
const ssh = require('../api_server/modules/ssh');
const scpService = require('./scp');
const hciStorage = require('./hci/storage');
const hciClient = require('./hci/client');
const config = require('../../config');

// 依赖注入（通过 start() 传入）
let opsDb = null;       // platform_db
let hardwareDb = null;  // hardware_db
let monitorModule = null; // monitor.js（checkNode, getEnvNodes）

// SSH 失败退避追踪器
const sshFailTracker = new Map(); // nodeIp -> { failCount, lastFailTime, backoffUntil }
const SSH_BACKOFF_MAX_MINUTES = 120;

// 离线告警通知节流追踪器
const offlineNotifyTracker = new Map(); // clusterIp -> { lastNotifyTime, failedNodes }
const OFFLINE_NOTIFY_COOLDOWN_MS = 24 * 60 * 60 * 1000; // 24 小时

const PING_TIMEOUT = 2000; // 2 秒

// 定时器
let healthCheckTimer = null;
let healthCheckStartupTimer = null;
let healthCheckIntervalMs = 5 * 60 * 1000;

// ========== SSH 退避机制 ==========

function isSshBackoffActive(nodeIp, checkIntervalMs) {
    const record = sshFailTracker.get(nodeIp);
    if (!record) return false;
    return Date.now() < record.backoffUntil;
}

function recordSshFailure(nodeIp, checkIntervalMs, exitCode) {
    const now = Date.now();
    const record = sshFailTracker.get(nodeIp) || { failCount: 0, lastFailTime: 0, backoffUntil: 0 };

    // 距上次失败超过 1 小时，重置计数
    if (now - record.lastFailTime > 60 * 60 * 1000) {
        record.failCount = 0;
    }

    record.failCount++;
    record.lastFailTime = now;

    const backoffPeriods = Math.min(Math.pow(2, record.failCount - 1), SSH_BACKOFF_MAX_MINUTES / (checkIntervalMs / 60000));
    const backoffMs = Math.min(backoffPeriods * checkIntervalMs, SSH_BACKOFF_MAX_MINUTES * 60 * 1000);
    record.backoffUntil = now + backoffMs;

    sshFailTracker.set(nodeIp, record);

    const backoffMin = Math.round(backoffMs / 60000);
    log.warn(`[环境健康] SSH 退避：${nodeIp} 连续失败 ${record.failCount} 次(exit=${exitCode})，退避 ${backoffMin} 分钟`);
}

function resetSshFailure(nodeIp) {
    const record = sshFailTracker.get(nodeIp);
    if (record && record.failCount > 0) {
        log.info(`[环境健康] SSH 退避重置：${nodeIp} 连接成功，清除 ${record.failCount} 次失败记录`);
    }
    sshFailTracker.delete(nodeIp);
}

// ========== SSH 退避期间尝试开启 SCP SSH 端口 ==========

/**
 * 对 SCP 节点，在退避期间通过 SCP API 尝试开启 SSH 端口
 * 成功则重置退避，后续正常重试 SSH 连接
 * @param {string} nodeIp - 节点 IP
 * @param {object} auth - 认证信息 { ssh_user, password, productType }
 * @returns {boolean} 是否成功开启了 SSH 端口
 */
async function tryEnableSshPort(nodeIp, auth) {
    if (!auth || auth.productType !== 'scp') return false;

    try {
        const result = await scpService.ensureSshConnected(nodeIp, auth.password, {
            user: auth.ssh_user || 'sysadm',
            port: auth.ssh_port || 22345,
            cmd: 'echo ok',
            probeTimeoutMs: 5000,
            sshTimeoutMs: 10000,
            retryAfterMs: 3000
        });
        if (result.connected && result.nowEnabled) {
            log.info(`[环境健康] ${nodeIp} SCP SSH 端口已开启（退避期间），重置退避`);
            resetSshFailure(nodeIp);
            return true;
        }
        if (result.connected) {
            // 端口本来就是开的，重置退避
            resetSshFailure(nodeIp);
            return true;
        }
    } catch (scpErr) {
        log.error(`[环境健康] ${nodeIp} 退避期间开启 SCP SSH 端口失败: ${scpErr.message}`);
    }
    return false;
}

// ========== 连通性检测 ==========

async function pingHost(ip) {
    try {
        await execAsync(`ping -c 1 -W ${Math.ceil(PING_TIMEOUT / 1000)} ${ip}`, {
            timeout: PING_TIMEOUT + 1000
        });
        return true;
    } catch {
        return false;
    }
}

async function checkSshConnect(nodeIp, auth) {
    if (auth.productType === 'scp') {
        // SCP：交给公共 ensureSshConnected 统一处理"探测→开端口→重试"
        try {
            const result = await scpService.ensureSshConnected(nodeIp, auth.password, {
                user: auth.ssh_user || 'sysadm',
                port: auth.ssh_port || 22345,
                cmd: 'echo ok',
                probeTimeoutMs: 5000,
                sshTimeoutMs: 10000,
                retryAfterMs: 3000
            });
            if (result.connected) {
                return true;
            }
            throw new Error(`SCP SSH 连接失败（${nodeIp}）`);
        } catch (err) {
            log.error(`[环境健康] ${nodeIp} SCP SSH 端口开启失败: ${err.message}`);
            throw err;
        }
    }

    // 非 SCP：直接探测
    try {
        const result = await ssh.execCommand(nodeIp, auth.ssh_user, auth.password,
            'echo ok', auth.ssh_port, 5000);
        if (result.code !== 0) {
            throw new Error(`SSH exit code=${result.code}`);
        }
        return true;
    } catch (err) {
        throw err;
    }
}

// ========== DIM 通知 ==========

async function sendOfflineNotification(clusterIp, failedNodes, notifyEnabled, isMonitored) {
    try {
        if (!notifyEnabled) {
            log.info(`[环境健康] 离线通知：${clusterIp} 未启用自动通知，跳过`);
            return;
        }

        const alertConfig = alert.loadAlertConfig();
        if (!alertConfig.enabled) {
            log.info(`[环境健康] 离线通知：DIM 告警功能未启用，跳过`);
            return;
        }

        // 节流：24 小时内不重复通知
        const now = Date.now();
        const tracker = offlineNotifyTracker.get(clusterIp);
        if (tracker && (now - tracker.lastNotifyTime) < OFFLINE_NOTIFY_COOLDOWN_MS) {
            const remainMin = Math.round((OFFLINE_NOTIFY_COOLDOWN_MS - (now - tracker.lastNotifyTime)) / 60000);
            log.info(`[环境健康] 离线通知：${clusterIp} 冷却中（剩余 ${remainMin} 分钟），跳过`);
            return;
        }

        // 获取环境维护人
        const clusterInfo = await hardwareDb.getClusterInfo(clusterIp);
        const maintainerName = clusterInfo?.user_info;
        if (!maintainerName) {
            log.warn(`[环境健康] 离线通知：${clusterIp} 未找到维护人，跳过`);
            return;
        }

        // 搜索维护人工号
        const notifyChannelId = alertConfig.modules?.inspection?.notify_channel || alertConfig.default_channel || '';
        let maintainerUsername = null;
        if (notifyChannelId) {
            try {
                const dim = new alert.DimAlert();
                const userInfo = await dim.searchUserInChannel(maintainerName, notifyChannelId);
                if (userInfo) {
                    maintainerUsername = userInfo.username;
                }
            } catch (err) {
                log.error(`[环境健康] 离线通知：搜索用户 ${maintainerName} 失败: ${err.message}`);
            }
        }

        if (!maintainerUsername) {
            log.warn(`[环境健康] 离线通知：${clusterIp} 未找到维护人 ${maintainerName} 的工号，跳过`);
            return;
        }

        // 构建消息
        const nodeDetails = failedNodes.map(n => {
            if (isMonitored) {
                const reasons = [];
                if (n.nodeExporter === 'backoff') reasons.push('SSH退避中（连续认证失败）');
                else if (n.nodeExporter?.startsWith('failed:')) reasons.push(`node_exporter不可达(${n.nodeExporter})`);
                if (n.processExporter === 'backoff') reasons.push('SSH退避中');
                else if (n.processExporter?.startsWith('failed:')) reasons.push(`process_exporter不可达(${n.processExporter})`);
                return `- **${n.ip}**: ${reasons.join('，')}`;
            } else {
                const reason = n.nodeExporter === 'backoff' ? 'SSH退避中（连续认证失败）'
                    : n.nodeExporter === 'ssh_failed' ? 'SSH不可达，ping也不通'
                    : '节点不可达';
                return `- **${n.ip}**: ${reason}`;
            }
        }).join('\n');

        const monitorLabel = isMonitored ? '已启用' : '未启用';
        const message = `### ⚠️ 环境离线告警

**环境IP**: ${clusterIp}
**监控状态**: ${monitorLabel}
**离线节点数**: ${failedNodes.length}

${nodeDetails}

请及时检查环境状态。`;

        const dim = new alert.DimAlert();
        await dim.sendToUser(maintainerUsername, message);
        log.info(`[环境健康] 离线通知：${clusterIp} 通知已发送给 ${maintainerName}(${maintainerUsername})`);

        offlineNotifyTracker.set(clusterIp, { lastNotifyTime: now, failedNodes });
    } catch (err) {
        log.error(`[环境健康] 离线通知：${clusterIp} 发送异常: ${err.message}`);
    }
}

// ========== 监控环境处理 ==========

async function processMonitoredEnv(env, envInfo, nodeAuthMap) {
    let monitorNodes = env.monitor_nodes;
    if (typeof monitorNodes === 'string') {
        try { monitorNodes = JSON.parse(monitorNodes); } catch { monitorNodes = {}; }
    }
    const nodesObj = monitorNodes?.nodes || monitorNodes || {};
    const nodeIps = Object.keys(nodesObj);

    if (nodeIps.length === 0) {
        log.warn(`[环境健康] ${env.cluster_ip} monitor_nodes.nodes 为空，跳过 exporter 检查`);
        return { offlineNodes: [], restoredCount: 0 };
    }

    // 检查集群是否正在升级，升级中跳过 exporter 恢复（daemon-reload 会导致升级挂载失败）
    const auth = await hardwareDb.getNodePassword(env.cluster_ip);
    if (auth && auth.password) {
        const cluster = await hardwareDb.getClusterInfo(env.cluster_ip);
        const product = (cluster?.product || 'hci').toLowerCase();
        const productConfig = config.loadProductsConfig()[product] || config.loadProductsConfig().hci;
        // product 无法区分涉密环境（hardware_db 统一返回 hci/scp），
        // 需按前台 sm_mode 实时判定：涉密用 sysadmin，否则用配置的 front_user
        const frontUser = await hciClient.resolveFrontUser(env.cluster_ip, productConfig.front_user);
        const { upgrading, status } = await hciClient.isClusterUpgrading(env.cluster_ip, auth.password, frontUser);
        if (upgrading) {
            log.warn(`[环境健康] ${env.cluster_ip} 正在升级(status=${status})，跳过 exporter 恢复`);
            // 升级中也要更新 lastCheck + 状态='upgrading'，避免显示 6 天前旧 ok 误导
            for (const nodeIp of nodeIps) {
                nodesObj[nodeIp].nodeExporter = 'upgrading';
                nodesObj[nodeIp].processExporter = 'upgrading';
                nodesObj[nodeIp].lastCheck = new Date().toISOString();
            }
            await opsDb.updateEnvironment(env.cluster_ip, {
                monitor_nodes: JSON.stringify(monitorNodes)
            });
            log.info(`[环境健康] ${env.cluster_ip} monitor_nodes 已更新(upgrading)`);
            return { offlineNodes: [], restoredCount: 0 };
        }
    }

    // 用 monitor.js 的 checkNode 检查 exporter
    const NODE_CONCURRENCY = 8;
    const nodeResults = [];
    for (let i = 0; i < nodeIps.length; i += NODE_CONCURRENCY) {
        const batch = nodeIps.slice(i, i + NODE_CONCURRENCY);
        const batchResults = await Promise.all(
            batch.map(nodeIp =>
                monitorModule.checkNode(nodeIp, nodeAuthMap[nodeIp], env.monitor_processes, envInfo.product)
            )
        );
        nodeResults.push(...batchResults);
    }

    const restoredCount = nodeResults.filter(r => r.restored).length;

    // 更新 monitor_nodes 到数据库
    let statusUpdated = false;
    for (let i = 0; i < nodeIps.length; i++) {
        const result = nodeResults[i];
        if (result && nodesObj[nodeIps[i]]) {
            nodesObj[nodeIps[i]].nodeExporter = result.nodeExporter;
            nodesObj[nodeIps[i]].processExporter = result.processExporter;
            nodesObj[nodeIps[i]].lastCheck = new Date().toISOString();
            statusUpdated = true;
        }
    }
    if (statusUpdated) {
        await opsDb.updateEnvironment(env.cluster_ip, {
            monitor_nodes: JSON.stringify(monitorNodes)
        });
        log.info(`[环境健康] ${env.cluster_ip} monitor_nodes 已更新`);
    }

    // 收集离线节点
    const offlineNodes = [];
    for (let i = 0; i < nodeIps.length; i++) {
        const result = nodeResults[i];
        if (result && (result.nodeExporter?.startsWith('failed:') || result.nodeExporter === 'backoff' ||
            result.processExporter?.startsWith('failed:') || result.processExporter === 'backoff')) {
            offlineNodes.push({
                ip: nodeIps[i],
                nodeExporter: result.nodeExporter,
                processExporter: result.processExporter
            });
        }
    }

    return { offlineNodes, restoredCount };
}

// ========== 非监控环境处理 ==========

async function processNonMonitoredEnv(env, envInfo, nodeAuthMap) {
    const offlineNodes = [];
    const nodeIps = envInfo.nodes.map(n => n.nodeIp);

    const NODE_CONCURRENCY = 8;
    for (let i = 0; i < nodeIps.length; i += NODE_CONCURRENCY) {
        const batch = nodeIps.slice(i, i + NODE_CONCURRENCY);
        const results = await Promise.all(
            batch.map(async nodeIp => {
                const auth = nodeAuthMap[nodeIp];
                if (!auth) {
                    // 无密码，仅 ping
                    const pingOk = await pingHost(nodeIp);
                    return { ip: nodeIp, online: pingOk, method: pingOk ? 'ping' : 'offline' };
                }

                // SSH 退避检查
                if (isSshBackoffActive(nodeIp, healthCheckIntervalMs)) {
                    // SCP 节点：退避期间尝试通过 SCP API 开启 SSH 端口
                    const sshEnabled = await tryEnableSshPort(nodeIp, auth);
                    if (sshEnabled) {
                        // SSH 端口已开启，重试连接
                        try {
                            await checkSshConnect(nodeIp, auth);
                            resetSshFailure(nodeIp);
                            return { ip: nodeIp, online: true, method: 'ssh' };
                        } catch (retryErr) {
                            const exitCodeMatch = retryErr.message.match(/exit code=(\d+)/);
                            const exitCode = exitCodeMatch ? parseInt(exitCodeMatch[1]) : -1;
                            recordSshFailure(nodeIp, healthCheckIntervalMs, exitCode);
                            log.warn(`[环境健康] ${nodeIp} SSH 端口已开启但连接仍失败`);
                        }
                    }
                    return { ip: nodeIp, online: false, method: 'backoff' };
                }

                // 尝试 SSH
                try {
                    await checkSshConnect(nodeIp, auth);
                    resetSshFailure(nodeIp);
                    return { ip: nodeIp, online: true, method: 'ssh' };
                } catch (err) {
                    const exitCodeMatch = err.message.match(/exit code=(\d+)/);
                    const exitCode = exitCodeMatch ? parseInt(exitCodeMatch[1]) : -1;
                    recordSshFailure(nodeIp, healthCheckIntervalMs, exitCode);
                }

                // SSH 失败，ping 备用
                const pingOk = await pingHost(nodeIp);
                return { ip: nodeIp, online: pingOk, method: pingOk ? 'ping' : 'offline' };
            })
        );

        for (const r of results) {
            if (!r.online) {
                offlineNodes.push({
                    ip: r.ip,
                    nodeExporter: r.method === 'backoff' ? 'backoff' : 'ssh_failed',
                    processExporter: 'skipped'
                });
            }
        }
    }

    return { offlineNodes };
}

// ========== 存储告警 ==========

async function checkEnvStorage(clusterIp, envInfo) {
    try {
        if (envInfo.nodes.length > 0) {
            const auth = await hardwareDb.getNodePassword(clusterIp);
            if (auth && auth.password) {
                const cluster = await hardwareDb.getClusterInfo(clusterIp);
                const product = (cluster?.product || 'hci').toLowerCase();
                const productConfig = config.loadProductsConfig()[product] || config.loadProductsConfig().hci;
                // product 无法区分涉密环境（hardware_db 统一返回 hci/scp），
                // 需按前台 sm_mode 实时判定：涉密用 sysadmin，否则用配置的 front_user
                const frontUser = await hciClient.resolveFrontUser(clusterIp, productConfig.front_user);
                return await hciStorage.getStorageAlerts(
                    clusterIp, auth.ip || clusterIp, auth.password, frontUser
                );
            }
        }
    } catch (err) {
        log.warn(`[环境健康] ${clusterIp} 存储告警获取失败: ${err.message}`);
    }
    return [];
}

// ========== 版本同步（通过 SSH 获取 /sf/version） ==========

async function syncEnvVersion(env, envInfo, nodeAuthMap) {
    let sshFailed = true;
    for (const node of envInfo.nodes) {
        const auth = nodeAuthMap[node.nodeIp];
        if (!auth) continue;

        // SSH 退避检查：退避中的节点跳过
        if (isSshBackoffActive(node.nodeIp, healthCheckIntervalMs)) continue;

        try {
            const result = await ssh.execCommand(
                node.nodeIp, auth.ssh_user, auth.password,
                'cat /sf/version 2>/dev/null || echo ""',
                auth.ssh_port, 5000
            );
            if (result.code === 0) {
                const version = (result.output || '').trim();
                if (version && version !== env.product_version) {
                    await opsDb.batchUpdateEnvVersion(new Map([[env.cluster_ip, version]]));
                    log.info(`[环境健康] ${env.cluster_ip} 版本已更新: ${version.split('\n')[0]}`);
                } else if (!version) {
                    log.warn(`[环境健康] ${env.cluster_ip} /sf/version 为空`);
                }
                sshFailed = false;
                return; // 成功获取一个节点的版本即可
            }
        } catch (err) {
            log.warn(`[环境健康] ${env.cluster_ip} ${node.nodeIp} SSH获取版本失败: ${err.message}`);
        }
    }

    // SSH 全部失败：若 env_info.product_version 为空，尝试从硬件平台 version 回填一次
    if (sshFailed && !env.product_version && typeof hardwareDb?.getClusterInfo === 'function') {
        try {
            const cluster = await hardwareDb.getClusterInfo(env.cluster_ip);
            if (cluster && cluster.version) {
                await opsDb.batchUpdateEnvVersion(new Map([[env.cluster_ip, cluster.version]]));
                log.info(`[环境健康] ${env.cluster_ip} SSH 全部失败，从 hardware_db 回填版本: ${cluster.version}`);
            }
        } catch (err) {
            log.warn(`[环境健康] ${env.cluster_ip} 从 hardware_db 回填版本失败: ${err.message}`);
        }
    }
}

// ========== 核心：单环境健康检查 ==========

async function processEnvHealth(env) {
    try {
        const envInfo = await monitorModule.getEnvNodes(env.cluster_ip);
        if (!envInfo?.nodes) {
            log.warn(`[环境健康] ${env.cluster_ip} getEnvNodes 返回空（hardware_db 查不到 cluster_ip/manage_ip 或无节点表数据），跳过`);
            return;
        }

        const nodeAuthMap = {};
        for (const node of envInfo.nodes) {
            if (node.password) nodeAuthMap[node.nodeIp] = node;
        }

        // 通过 SSH 获取 /sf/version 并更新 env_info.product_version
        await syncEnvVersion(env, envInfo, nodeAuthMap);

        let offlineNodes = [];
        let restoredCount = 0;

        if (env.monitor_enabled === 1) {
            // 监控环境：exporter 检查 + 恢复
            const result = await processMonitoredEnv(env, envInfo, nodeAuthMap);
            offlineNodes = result.offlineNodes;
            restoredCount = result.restoredCount;
        } else {
            // 非监控环境：连通性检查
            const result = await processNonMonitoredEnv(env, envInfo, nodeAuthMap);
            offlineNodes = result.offlineNodes;
        }

        // 存储告警（所有环境）— 临时关闭：HciSession._fetchPage 无超时，遇到 web 挂掉的环境会无限阻塞整轮检查
        // const storageAlerts = await checkEnvStorage(env.cluster_ip, envInfo);
        const storageAlerts = [];

        // 更新 env_info.alerts
        const alertData = {
            offlineNodes: offlineNodes.map(n => n.ip || n),
            storageAlerts,
            updatedAt: new Date().toISOString()
        };
        await opsDb.updateEnvironment(env.cluster_ip, {
            alerts: JSON.stringify(alertData)
        });

        // 离线通知
        if (offlineNodes.length > 0) {
            sendOfflineNotification(env.cluster_ip, offlineNodes, env.notify_enabled, env.monitor_enabled === 1).catch(err => {
                log.error(`[环境健康] 离线通知失败: ${err.message}`);
            });
        } else if (offlineNotifyTracker.has(env.cluster_ip)) {
            offlineNotifyTracker.delete(env.cluster_ip);
            log.info(`[环境健康] ${env.cluster_ip} 节点已恢复，清除通知记录`);
        }

        if (restoredCount > 0) {
            log.info(`[环境健康] ${env.cluster_ip} 恢复了 ${restoredCount} 个节点`);
        }
    } catch (err) {
        log.error(`[环境健康] ${env.cluster_ip} 处理异常: ${err.message}`);
    }
}

// ========== 主循环 ==========

let healthCheckRunning = false;

async function doEnvHealthCheck() {
    if (healthCheckRunning) {
        log.warn(`[环境健康] 上一轮检查仍在进行中，跳过本轮（避免 tick 互相饿死）`);
        return;
    }
    healthCheckRunning = true;
    const startedAt = Date.now();
    try {
        const envs = await opsDb.getEnvironments();
        log.info(`[环境健康] 查询到 ${envs.length} 个环境`);

        // 版本同步已改为在 processEnvHealth 中通过 SSH 获取 /sf/version

        const ENV_CONCURRENCY = 3;
        for (let i = 0; i < envs.length; i += ENV_CONCURRENCY) {
            const chunk = envs.slice(i, i + ENV_CONCURRENCY);
            await Promise.all(chunk.map(env => processEnvHealth(env)));
        }
    } catch (err) {
        log.error(`[环境健康] 检查失败: ${err.message}`);
    } finally {
        const elapsedSec = Math.round((Date.now() - startedAt) / 1000);
        log.info(`[环境健康] 本轮检查完成，耗时 ${elapsedSec}s`);
        healthCheckRunning = false;
    }
}

// ========== SSH 退避状态 API（供 monitor.js 端点调用） ==========

function getSshBackoffStatus() {
    const status = [];
    for (const [nodeIp, record] of sshFailTracker) {
        const now = Date.now();
        const isActive = now < record.backoffUntil;
        status.push({
            nodeIp,
            failCount: record.failCount,
            lastFailTime: new Date(record.lastFailTime).toISOString(),
            backoffUntil: new Date(record.backoffUntil).toISOString(),
            isActive,
            remainMinutes: isActive ? Math.round((record.backoffUntil - now) / 60000) : 0
        });
    }
    return status;
}

function resetSshBackoff(nodeIp) {
    if (nodeIp) {
        sshFailTracker.delete(nodeIp);
    } else {
        sshFailTracker.clear();
    }
}

// ========== 启动 ==========

function configure(db, hwDb, monModule) {
    opsDb = db;
    hardwareDb = hwDb;
    monitorModule = monModule;
}

function start(db, hwDb, monModule) {
    if (healthCheckTimer || healthCheckStartupTimer) {
        log.info('[环境健康] 已经启动，跳过重复初始化');
        return;
    }
    configure(db, hwDb, monModule);

    const monitorConfig = config.loadMonitorConfig();
    const healthCheckConfig = monitorConfig.health_check || {};
    const intervalMinutes = healthCheckConfig.interval_minutes || 5;
    const enabled = healthCheckConfig.enabled !== false;

    if (!enabled) {
        log.info('[环境健康] 已禁用（配置 health_check.enabled = false）');
        return;
    }

    healthCheckIntervalMs = intervalMinutes * 60 * 1000;

    // 重启后立即触发首轮检查，避免重启后要等一个周期才开始
    healthCheckStartupTimer = setTimeout(() => {
        healthCheckStartupTimer = null;
        void doEnvHealthCheck();
    }, 3000);
    healthCheckTimer = setInterval(doEnvHealthCheck, healthCheckIntervalMs);
    log.info(`[环境健康] 已启动（每 ${intervalMinutes} 分钟，重启后 3s 触发首轮）`);
}

function stop() {
    if (healthCheckStartupTimer) clearTimeout(healthCheckStartupTimer);
    if (healthCheckTimer) clearInterval(healthCheckTimer);
    healthCheckStartupTimer = null;
    healthCheckTimer = null;
    log.info('[环境健康] 已停止');
}

module.exports = {
    configure,
    start,
    stop,
    doEnvHealthCheck,
    getSshBackoffStatus,
    resetSshBackoff,
    // 供 monitor.js checkNode() 调用
    isSshBackoffActive,
    recordSshFailure,
    resetSshFailure,
    checkSshConnect,
    tryEnableSshPort,
    getHealthCheckIntervalMs: () => healthCheckIntervalMs,
    getSshFailTracker: () => sshFailTracker
};
