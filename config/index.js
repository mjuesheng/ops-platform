/**
 * 配置加载模块
 * 从 config/ 目录读取各种配置文件（YAML格式）
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const yaml = require('js-yaml');

// 配置文件路径（YAML格式）
const CONFIG_FILE = path.join(__dirname, 'environment.yaml');
const DATABASE_CONFIG_FILE = path.join(__dirname, 'database.yaml');
const LOG_CONFIG_FILE = path.join(__dirname, 'log.yaml');
const COLLECT_CONFIG_FILE = path.join(__dirname, 'collect.yaml');
const INSPECT_CONFIG_FILE = path.join(__dirname, 'inspect.yaml');
const GITLAB_CONFIG_FILE = path.join(__dirname, 'gitlab.yaml');
const ISSUE_SYNC_CONFIG_FILE = path.join(__dirname, 'issue_sync.yaml');
const CRH_CONFIG_FILE = path.join(__dirname, 'crh.yaml');
const REPORT_CONFIG_FILE = path.join(__dirname, 'report.yaml');
const WEEKLY_REPORT_CONFIG_FILE = path.join(__dirname, 'weekly_report.yaml');
const PIPELINE_CONFIG_FILE = path.join(__dirname, 'pipeline.yaml');
const MONITOR_CONFIG_FILE = path.join(__dirname, 'monitor.yaml');
const PRODUCTS_CONFIG_FILE = path.join(__dirname, 'products.yaml');
const LOCAL_CSC_CONFIG_FILE = path.join(__dirname, 'local_csc.yaml');
const SHENMA_CONFIG_FILE = path.join(__dirname, 'shenma.yaml');
const TEAM_CONFIG_FILE = path.join(__dirname, 'team.yaml');
const ROLES_CONFIG_FILE = path.join(__dirname, 'roles.yaml');
const PRODUCT_KNOWLEDGE_CONFIG_FILE = path.join(__dirname, 'product_knowledge.yaml');
const EXPERIENCE_GIT_CONFIG_FILE = path.join(__dirname, 'experience_git.yaml');
const SPECIAL_CHECK_GIT_CONFIG_FILE = path.join(__dirname, 'special_check_git.yaml');
const PERMISSION_AUTO_APPROVE_CONFIG_FILE = path.join(__dirname, 'permission_auto_approve.yaml');
const SESSION_CLEANUP_CONFIG_FILE = path.join(__dirname, 'session_cleanup.yaml');
const WORKSPACE_AUTO_UPDATE_CONFIG_FILE = path.join(__dirname, 'workspace_auto_update.yaml');
const KNOWLEDGE_INJECT_CONFIG_FILE = path.join(__dirname, 'knowledge_inject.yaml');
const CREDENTIAL_CONFIG_FILE = path.join(__dirname, 'credential.yaml');
const VM_CLEAN_CONFIG_FILE = path.join(__dirname, 'vm_clean.yaml');
const MYSQL_MONITOR_CONFIG_FILE = path.join(__dirname, 'mysql_monitor.yaml');
const PROBE_CONFIG_FILE = path.join(__dirname, 'probe.yaml');
const HARDWARE_API_CONFIG_FILE = path.join(__dirname, 'hardware_api.yaml');
const REQUEST_LIMITS_CONFIG_FILE = path.join(__dirname, 'request_limits.yaml');

// 缓存配置
let configCache = null;
let dbConfigCache = null;
let logConfigCache = null;
let collectConfigCache = null;
let inspectConfigCache = null;
let gitlabConfigCache = null;
let issueSyncConfigCache = null;
// 问题管理设置（DB 值）覆盖 YAML 默认：members / repos / responsibility
let issueSettingsOverrides = { members: undefined, repos: undefined, responsibility: undefined };
let crhConfigCache = null;
let reportConfigCache = null;
let monitorConfigCache = null;
let productsConfigCache = null;
let pipelineConfigCache = null;
let localCscConfigCache = null;
let teamMembersConfigCache = null;
let teamConfigCache = null;
let rolesConfigCache = null;
let productKnowledgeConfigCache = null;
let experienceGitConfigCache = null;
let specialCheckGitConfigCache = null;
let permissionAutoApproveConfigCache = null;
let sessionCleanupConfigCache = null;
let workspaceAutoUpdateConfigCache = null;
let knowledgeInjectConfigCache = null;
let vmCleanConfigCache = null;
let mysqlMonitorConfigCache = null;
let probeConfigCache = null;
let hardwareApiConfigCache = null;
let requestLimitsConfigCache = null;
let localIpCache = null;

// Debug 模式标志
let debugMode = false;

// ==================== 环境配置 ====================

/**
 * 加载YAML配置文件
 * @param {string} filePath - 配置文件路径
 * @param {object} defaultConfig - 默认配置
 * @returns {object} 配置对象
 */
function loadYamlConfig(filePath, defaultConfig = {}) {
    try {
        if (fs.existsSync(filePath)) {
            const content = fs.readFileSync(filePath, 'utf8');
            return yaml.load(content);
        }
        return defaultConfig;
    } catch (error) {
        console.error(`[Config] 加载配置文件失败(${filePath}):`, error.message);
        return defaultConfig;
    }
}

/**
 * 保存YAML配置文件
 * @param {string} filePath - 配置文件路径
 * @param {object} config - 配置对象
 * @returns {boolean} 是否成功
 */
function saveYamlConfig(filePath, config) {
    try {
        const content = yaml.dump(config, { indent: 2, lineWidth: -1 });
        fs.writeFileSync(filePath, content, 'utf8');
        return true;
    } catch (error) {
        console.error(`[Config] 保存配置文件失败(${filePath}):`, error.message);
        return false;
    }
}

/**
 * 加载配置文件
 */
function loadConfig() {
    if (configCache) {
        return configCache;
    }
    configCache = loadYamlConfig(CONFIG_FILE, getDefaultConfig());
    return configCache;
}

/**
 * 获取默认配置
 */
function getDefaultConfig() {
    return {
        mode: 'test',
        port: 80,
        debug_port: 8099,
        hosts: {
            openclaw: { test: '127.0.0.1', production: '127.0.0.1' },
            mysql: { test: '127.0.0.1', production: '127.0.0.1' },
            api_server: { test: '127.0.0.1', production: '127.0.0.1' },
            result_server: { test: '127.0.0.1', production: '127.0.0.1' }
        }
    };
}

function getDefaultRequestLimitsConfig() {
    return {
        json: {
            default: '2mb',
            large: [{ path: '/api/reports/json', limit: '50mb' }]
        },
        urlencoded: { default: '256kb' }
    };
}

function loadRequestLimitsConfig() {
    if (requestLimitsConfigCache) return requestLimitsConfigCache;
    requestLimitsConfigCache = loadYamlConfig(REQUEST_LIMITS_CONFIG_FILE, getDefaultRequestLimitsConfig());
    return requestLimitsConfigCache;
}

function clearRequestLimitsConfigCache() {
    requestLimitsConfigCache = null;
}


/**
 * 获取指定服务的Host地址
 * @param {string} service - 服务名
 * @returns {string} IP地址
 */
function getHost(service) {
    const config = loadConfig();
    const mode = loadConfig().mode || 'test';
    return config.hosts?.[service]?.[mode] || getDefaultConfig().hosts[service][mode];
}

/**
 * 获取本机IP地址
 * @returns {string} 本机IP
 */
function getLocalIp() {
    if (localIpCache) {
        return localIpCache;
    }

    const interfaces = os.networkInterfaces();
    for (const name of Object.keys(interfaces)) {
        for (const iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                localIpCache = iface.address;
                return localIpCache;
            }
        }
    }
    return '127.0.0.1';
}

/**
 * 重新加载配置
 */
function reloadConfig() {
    configCache = null;
    return loadConfig();
}

/**
 * 切换环境模式
 * @param {string} mode - 'test' 或 'production'
 */
function setEnvMode(mode) {
    const config = loadConfig();
    config.mode = mode;
    configCache = config;
    console.log(`[Config] 环境切换为: ${mode}`);
}

// ==================== 数据库配置 ====================

/**
 * 加载数据库配置
 */
function loadDatabaseConfig() {
    if (dbConfigCache) {
        return dbConfigCache;
    }
    dbConfigCache = loadYamlConfig(DATABASE_CONFIG_FILE, getDefaultDatabaseConfig());
    return dbConfigCache;
}

/**
 * 获取默认数据库配置
 */
function getDefaultDatabaseConfig() {
    return {};
}

/**
 * 获取平台数据库配置
 * @returns {Object} 数据库配置对象
 */
function getDatabaseConfig() {
    const dbConfig = loadDatabaseConfig();
    const platformDb = dbConfig.platform_db || {};
    const mode = loadConfig().mode || 'test';

    const envConfig = debugMode ? platformDb.debug : platformDb.production;

    return envConfig;
}


// ==================== 硬件管理 API 配置 ====================

/**
 * 加载硬件管理 API 配置（缺失字段使用默认值）
 */
function loadHardwareApiConfig() {
    if (hardwareApiConfigCache) {
        return hardwareApiConfigCache;
    }
    hardwareApiConfigCache = {
        base_url: 'http://10.103.93.146:80',
        username: '',
        password: '',
        timeout_ms: 30000,
        cache_ttl_ms: 60000,
        page_size: 500,
        ...loadYamlConfig(HARDWARE_API_CONFIG_FILE, {})
    };
    return hardwareApiConfigCache;
}

/**
 * 清除硬件管理 API 配置缓存
 */
function clearHardwareApiConfigCache() {
    hardwareApiConfigCache = null;
}


// ==================== API端口配置 ====================

/**
 * 获取API服务器端口
 * @returns {number} 端口号
 */
function getApiPort() {
    const config = loadConfig();
    if (debugMode) {
        return config.debug_port || 8099;
    }
    return config.port || 80;
}


// ==================== Debug模式 ====================

/**
 * 设置 Debug 模式
 * @param {boolean} debug - 是否调试模式
 */
function setDebugMode(debug) {
    debugMode = debug;
    logConfigCache = null;
}

/**
 * 获取 Debug 模式状态
 * @returns {boolean}
 */
function isDebugMode() {
    return debugMode;
}

// ==================== 平台域名/IP 配置 ====================
const PRODUCTION_DOMAIN = 'cop.sangfor.com';
const PRODUCTION_IP = '198.51.100.46';
const PRODUCTION_HOSTS = [PRODUCTION_DOMAIN, PRODUCTION_IP];

/**
 * 获取生产环境域名
 * @returns {string}
 */
function getProductionDomain() {
    return PRODUCTION_DOMAIN;
}

/**
 * 获取生产环境 IP
 * @returns {string}
 */
function getProductionIp() {
    return PRODUCTION_IP;
}

/**
 * 获取所有生产环境标识（域名/IP 列表）
 * @returns {string[]}
 */
function getProductionHosts() {
    return [...PRODUCTION_HOSTS];
}

/**
 * 判断当前环境是否为生产环境（检测本机 IP 是否等于生产 IP）
 * @returns {boolean}
 */
function isProductionEnv() {
    const localIp = getLocalIp();
    return localIp === PRODUCTION_IP || localIp === PRODUCTION_DOMAIN;
}

// ==================== 日志配置 ====================

/**
 * 加载日志配置
 */
function loadLogConfig() {
    if (logConfigCache) {
        return logConfigCache;
    }
    logConfigCache = loadYamlConfig(LOG_CONFIG_FILE, getDefaultLogConfig());
    return logConfigCache;
}

/**
 * 获取默认日志配置
 */
function getDefaultLogConfig() {
    return {
        log_dir: '/var/log/dfx-ops-console',
        debug_log_dir: '/var/log/dfx-ops-console-debug',
        inspection_log_subdir: 'inspections',
        console: true,
        max_size_mb: 100,
        max_files: 5
    };
}


// ==================== 采集配置 ====================

/**
 * 加载采集配置
 */
function loadCollectConfig() {
    if (collectConfigCache) {
        return collectConfigCache;
    }
    collectConfigCache = loadYamlConfig(COLLECT_CONFIG_FILE, getDefaultCollectConfig());
    return collectConfigCache;
}

/**
 * 获取默认采集配置
 */
function getDefaultCollectConfig() {
    return {
        collect_api: {
            base_url: 'http://troubleshoot.sangfor.com'
        },
        schedule: {
            collect_date_offset: -1,
            collect: { enabled: true, cron: '0 2 * * *', description: '每天 02:00 执行' }
        }
    };
}

/**
 * 保存采集配置
 */
function saveCollectConfig(config) {
    try {
        if (!saveYamlConfig(COLLECT_CONFIG_FILE, config)) throw new Error('写入 collect.yaml 失败');
        collectConfigCache = config;
        return true;
    } catch (error) {
        console.error('[Config] 保存采集配置失败:', error.message);
        return false;
    }
}


// ==================== 残留虚拟机清理配置 ====================

/**
 * 加载残留虚拟机清理配置
 */
function loadVmCleanConfig() {
    if (vmCleanConfigCache) {
        return vmCleanConfigCache;
    }
    vmCleanConfigCache = loadYamlConfig(VM_CLEAN_CONFIG_FILE, getDefaultVmCleanConfig());
    return vmCleanConfigCache;
}

/**
 * 获取默认残留虚拟机清理配置
 */
function getDefaultVmCleanConfig() {
    return {
        // 关机提交后，等待虚拟机真正停止的最长时间（毫秒）与轮询间隔（毫秒）
        poweroff_wait_timeout_ms: 60000,
        poweroff_poll_interval_ms: 2000,
        // 删除提交后，等待虚拟机进入回收站的基础最长时间（毫秒）与轮询间隔（毫秒）
        recyclebin_wait_timeout_ms: 60000,
        recyclebin_poll_interval_ms: 2000,
        // 回收站等待超时随台数放宽：每台追加的毫秒数与上限（毫秒）。
        // HCI 删除为后台异步逐批入回收站，台数越多入站越慢，固定 60s 会让大批量清理
        // 整体超时跳过（实测 383 台在 60s 内一台都未进入回收站）。
        recyclebin_wait_per_vm_ms: 10000,
        recyclebin_wait_max_timeout_ms: 3600000
    };
}

/**
 * 清除残留虚拟机清理配置缓存
 */
function clearVmCleanConfigCache() {
    vmCleanConfigCache = null;
}

// ==================== mysql 进程监控配置 ====================

/**
 * 加载 mysql 进程监控配置
 */
function loadMysqlMonitorConfig() {
    if (mysqlMonitorConfigCache) {
        return mysqlMonitorConfigCache;
    }
    mysqlMonitorConfigCache = loadYamlConfig(MYSQL_MONITOR_CONFIG_FILE, getDefaultMysqlMonitorConfig());
    return mysqlMonitorConfigCache;
}

/**
 * 获取默认 mysql 进程监控配置
 */
function getDefaultMysqlMonitorConfig() {
    return {
        schedule: {
            enabled: true,
            // 每天凌晨 5 点检查各节点探针日志
            cron: '00 05 * * *'
        },
        remote_dir: '/sf/data/local/ops_mysql',
        script_path: 'scripts/mysql_monitor/proc_watch.py',
        status_log_dir: '/sf/data/local/ops_mysql/report/log',
        hit_log_file: 'proc_watch.jsonl',
        python_bin: 'python3',
        // 部署/检查时并发的节点数
        node_concurrency: 6,
        // 检查时并发处理的环境数
        env_concurrency: 3,
        ssh_timeout_ms: 60000,
        check_window_hours: 24,
        start_after_deploy: true,
        scan_interval_seconds: 1,
        // 用 systemd 托管探针：节点重启后自动拉起
        systemd: {
            enabled: true,
            service_name: 'proc-watch-mysql',
            restart_sec: 10
        }
    };
}

/**
 * 清除 mysql 进程监控配置缓存
 */
function clearMysqlMonitorConfigCache() {
    mysqlMonitorConfigCache = null;
}

// ==================== 环境探活配置 ====================

/**
 * 加载环境探活定时配置
 */
function loadProbeConfig() {
    if (probeConfigCache) {
        return probeConfigCache;
    }
    probeConfigCache = loadYamlConfig(PROBE_CONFIG_FILE, getDefaultProbeConfig());
    return probeConfigCache;
}

/**
 * 获取默认环境探活配置（文件缺失时不自动探活）
 */
function getDefaultProbeConfig() {
    return {
        env_probe: {
            enabled: false,
            cron: '0 */1 * * *',
            description: ''
        }
    };
}

/**
 * 清除环境探活配置缓存
 */
function clearProbeConfigCache() {
    probeConfigCache = null;
}

// ==================== 巡检配置 ====================

/**
 * 加载巡检配置
 */
function loadInspectConfig() {
    if (inspectConfigCache) {
        return inspectConfigCache;
    }
    inspectConfigCache = loadYamlConfig(INSPECT_CONFIG_FILE, getDefaultInspectConfig());
    return inspectConfigCache;
}

/**
 * 获取默认巡检配置
 */
function getDefaultInspectConfig() {
    return {
        inspect: {
            enabled: true,
            cron: '0 3 * * *',
            description: '每天 03:00 执行',
            prompt_template: `请使用env-ops下的技能根据测试类型进行巡检\n【环境{{index}}】\n环境IP：{{env_ip}}\n产品类型：{{product_type}}\n测试类型：{{test_type}}\n前台账户/密码：{{user}}/{{password}}\n后台账户/密码：{{ssh_user}}/{{full_password}}\n巡检时间范围：{{time_range}}`
        }
    };
}

/**
 * 保存巡检配置
 */
function saveInspectConfig(config) {
    try {
        if (!saveYamlConfig(INSPECT_CONFIG_FILE, config)) throw new Error('写入 inspect.yaml 失败');
        inspectConfigCache = config;
        return true;
    } catch (error) {
        console.error('[Config] 保存巡检配置失败:', error.message);
        return false;
    }
}


/**
 * 清除巡检配置缓存
 */
function clearInspectConfigCache() {
    inspectConfigCache = null;
}

// ==================== 问题同步定时任务 ====================

/**
 * 加载问题同步定时任务配置
 * 与问题管理页右上角「同步」按钮同一动作：把 GitLab 仓库 issue 拉进平台。
 */
function loadIssueSyncConfig() {
    if (issueSyncConfigCache) {
        return issueSyncConfigCache;
    }
    issueSyncConfigCache = loadYamlConfig(ISSUE_SYNC_CONFIG_FILE, {
        issue_sync: {
            enabled: true,
            cron: '0 5 * * *',
            description: '每天同步 GitLab 问题到平台（问题管理-同步）'
        }
    });
    return issueSyncConfigCache;
}

function saveIssueSyncConfig(config) {
    try {
        saveYamlConfig(ISSUE_SYNC_CONFIG_FILE, config);
        issueSyncConfigCache = config;
        return true;
    } catch (error) {
        console.error('[Config] 保存问题同步配置失败:', error.message);
        return false;
    }
}

function clearIssueSyncConfigCache() {
    issueSyncConfigCache = null;
}

// ==================== 监控配置 ====================

/**
 * 加载监控配置
 */
function loadMonitorConfig() {
    if (monitorConfigCache) {
        return monitorConfigCache;
    }
    monitorConfigCache = loadYamlConfig(MONITOR_CONFIG_FILE, getDefaultMonitorConfig());
    return monitorConfigCache;
}

/**
 * 获取默认监控配置
 */
function getDefaultMonitorConfig() {
    return {
        health_check: {
            interval_minutes: 30,
            enabled: true
        },
        // Prometheus 地址
        prometheus_url: 'http://localhost:9090',
        // Prometheus targets 目录
        targets_dir: '/usr/local/prometheus/targets',
        // exporter 远端安装目录
        exporter_install_dir: '/sf/data/local/ops_monitoring_file',
        // node 解释器路径
        node_bin_path: '/usr/local/nodejs/bin/node',
        // 资源泄露检测定时配置
        resource_leak: {
            enabled: true,
            cron: '0 2 * * *',
            days: 7
        }
    };
}


/**
 * 清除监控配置缓存
 */
function clearMonitorConfigCache() {
    monitorConfigCache = null;
}

/**
 * 加载资源泄露检测定时配置
 */
function loadResourceLeakConfig() {
    const monitorConfig = loadMonitorConfig();
    return {
        resource_leak: monitorConfig.resource_leak || {
            enabled: true,
            cron: '0 2 * * *',
            days: 7
        }
    };
}

/**
 * 加载产品类型配置
 */
function loadProductsConfig() {
    if (productsConfigCache) {
        return productsConfigCache;
    }
    const defaultConfig = {
        hci: { ssh_user: 'root', ssh_port: 22, front_user: 'admin', node_table: 'node', password_suffix: '', label: 'HCI', exporter_ports: { node: 9100, process: 9256 } },
        scp: { ssh_user: 'sysadm', ssh_port: 22345, front_user: 'admin', node_table: 'vnode', password_suffix: '', label: 'SCP', exporter_ports: { node: 9254, process: 9255 } },
        hci_sec: { ssh_user: 'sysadmin', ssh_port: 22, front_user: 'sysadmin', node_table: 'node', password_suffix: '', label: 'HCI_SEC', exporter_ports: { node: 9100, process: 9256 } }
    };
    productsConfigCache = loadYamlConfig(PRODUCTS_CONFIG_FILE, defaultConfig);
    return productsConfigCache;
}

/**
 * 清除产品配置缓存
 */
function clearProductsConfigCache() {
    productsConfigCache = null;
}

/**
 * 获取指定产品的 exporter 端口
 * @param {string} product - 产品类型
 * @returns {{node: number, process: number}} node_exporter 和 process_exporter 端口
 */
function getExporterPorts(product) {
    const productsConfig = loadProductsConfig();
    const p = product?.toLowerCase();
    const productConfig = productsConfig[p];
    if (productConfig?.exporter_ports) {
        return productConfig.exporter_ports;
    }
    // fallback
    return { node: 9100, process: 9256 };
}

/**
 * 获取产品 SSH 配置
 * @param {string} product - 产品类型
 * @returns {{ssh_user: string, ssh_port: number, node_table: string, password_suffix: string, parent_product: string}} SSH 配置
 */
function getProductSshConfig(product) {
    const productsConfig = loadProductsConfig();
    const p = product?.toLowerCase();
    return productsConfig[p] || productsConfig.hci;
}

/**
 * 获取所有产品类型列表（用于前端下拉选项）
 * @returns {Array<{value: string, label: string, parent_product: string, ssh_user: string, ssh_port: number}>}
 */
function getProductTypes() {
    const productsConfig = loadProductsConfig();
    const products = [];
    for (const [key, cfg] of Object.entries(productsConfig)) {
        products.push({
            value: key,
            label: cfg.label || key.toUpperCase(),
            parent_product: cfg.parent_product || null,
            ssh_user: cfg.ssh_user || 'root',
            ssh_port: cfg.ssh_port || 22
        });
    }
    return products;
}

/**
 * 保存定时任务配置（通用，支持动态字段）
 * @param {Object} scheduleConfig - 定时配置对象
 * @returns {boolean} 是否成功
 */
function getScheduleConfig() {
    const collectConfig = loadCollectConfig();
    const inspectConfig = loadInspectConfig();
    const pipelineConfig = loadPipelineConfig();
    const resourceLeakConfig = loadResourceLeakConfig();

    const issueSyncConfig = loadIssueSyncConfig();

    return {
        ...(collectConfig.schedule || {}),
        ...(inspectConfig || {}),
        ...(pipelineConfig || {}),
        ...(resourceLeakConfig || {}),
        ...(issueSyncConfig || {}),
        ...(loadProbeConfig() || {})
    };
}

function saveScheduleConfig(scheduleConfig) {
    try {
        // 保存采集定时配置到 collect.yaml
        if (scheduleConfig.collect) {
            const collectConfig = loadCollectConfig();
            if (!collectConfig.schedule) {
                collectConfig.schedule = {};
            }
            collectConfig.schedule.collect = {
                enabled: scheduleConfig.collect?.enabled ?? true,
                cron: scheduleConfig.collect?.cron || '0 0 * * *',
                description: scheduleConfig.collect?.description || ''
            };
            saveCollectConfig(collectConfig);
        }

        // 保存巡检定时配置到 inspect.yaml
        if (scheduleConfig.inspect) {
            const oldInspectConfig = loadInspectConfig() || {};
            const oldInspect = oldInspectConfig.inspect || {};
            const inspectConfig = {
                inspect: {
                    enabled: scheduleConfig.inspect?.enabled ?? true,
                    cron: scheduleConfig.inspect?.cron || '0 0 * * *',
                    description: scheduleConfig.inspect?.description || '',
                    // 保留已有 prompt_template（不在 scheduleConfig 中传递）
                    prompt_template: scheduleConfig.inspect?.prompt_template ?? oldInspect.prompt_template ?? null
                }
            };
            saveInspectConfig(inspectConfig);
        }

        // 保存流水线同步定时配置到 pipeline.yaml
        if (scheduleConfig.pipeline_sync) {
            const pipelineConfig = {
                pipeline_sync: {
                    enabled: scheduleConfig.pipeline_sync?.enabled ?? true,
                    cron: scheduleConfig.pipeline_sync?.cron || '0 4 * * *',
                    description: scheduleConfig.pipeline_sync?.description || '',
                    sync_rules: scheduleConfig.pipeline_sync?.sync_rules || getDefaultPipelineConfig().pipeline_sync.sync_rules
                }
            };
            savePipelineConfig(pipelineConfig);
        }

        // 保存资源泄露检测定时配置到 monitor.yaml
        if (scheduleConfig.resource_leak) {
            const monitorConfig = loadMonitorConfig();
            monitorConfig.resource_leak = {
                enabled: scheduleConfig.resource_leak?.enabled ?? true,
                cron: scheduleConfig.resource_leak?.cron || '0 2 * * *',
                days: scheduleConfig.resource_leak?.days || 7,
                description: scheduleConfig.resource_leak?.description || ''
            };
            if (!saveYamlConfig(MONITOR_CONFIG_FILE, monitorConfig)) throw new Error('写入 monitor.yaml 失败');
            monitorConfigCache = monitorConfig;
        }

        // 保存环境探活定时配置到 probe.yaml
        if (scheduleConfig.env_probe) {
            const probeConfig = {
                env_probe: {
                    enabled: scheduleConfig.env_probe?.enabled ?? true,
                    cron: scheduleConfig.env_probe?.cron || '0 */1 * * *',
                    description: scheduleConfig.env_probe?.description || ''
                }
            };
            if (!saveYamlConfig(PROBE_CONFIG_FILE, probeConfig)) throw new Error('写入 probe.yaml 失败');
            probeConfigCache = probeConfig;
        }

        // 保存问题同步定时配置到 issue_sync.yaml
        if (scheduleConfig.issue_sync) {
            saveIssueSyncConfig({
                issue_sync: {
                    enabled: scheduleConfig.issue_sync?.enabled ?? true,
                    cron: scheduleConfig.issue_sync?.cron || '0 5 * * *',
                    description: scheduleConfig.issue_sync?.description || ''
                }
            });
        }

        return true;
    } catch (error) {
        console.error('[Config] 保存定时任务配置失败:', error.message);
        return false;
    }
}

/**
 * 清除采集配置缓存（用于重新加载配置）
 */
function clearCollectConfigCache() {
    collectConfigCache = null;
}

// ==================== GitLab配置 ====================

/**
 * 加载GitLab配置
 */
function loadGitlabConfig() {
    if (gitlabConfigCache) {
        return gitlabConfigCache;
    }
    const base = loadYamlConfig(GITLAB_CONFIG_FILE, getDefaultGitlabConfig());
    gitlabConfigCache = applyIssueReposOverride(base);
    return gitlabConfigCache;
}

/**
 * 用 DB 覆盖值替换 YAML 的 issue_repos，同时保留 YAML 里同仓库的
 * token/未知字段（按 original_project 或 project 对齐）。
 */
function applyIssueReposOverride(cfg) {
    const override = issueSettingsOverrides.repos;
    if (!Array.isArray(override)) return cfg;
    const keyOf = r => String((r && (r.original_project || r.project)) || '')
        .trim().replace(/\/+$/, '').toLowerCase();
    const yamlByKey = new Map();
    for (const r of (Array.isArray(cfg.issue_repos) ? cfg.issue_repos : [])) {
        const key = keyOf(r);
        if (key) yamlByKey.set(key, r);
    }
    const merged = override.map(r => {
        const base = { ...(yamlByKey.get(keyOf(r)) || {}) };
        // 标签已经挪到责任田，YAML 里遗留的 tags/default_assignee 不再向外暴露
        delete base.tags;
        delete base.default_assignee;
        return { ...base, ...r };
    // original_project 只用于上面的 token 对齐，不向外暴露
    }).map(({ original_project, ...rest }) => rest);
    return { ...cfg, issue_repos: merged };
}

/**
 * 加载团队成员唯一来源（config/team.yaml）
 * 所有需要"本团队成员"的功能统一从此处取数
 * @returns {{ team: Array<{code:string,name:string}>, content_template:string }}
 */
function loadTeamConfig() {
    if (teamConfigCache) {
        return teamConfigCache;
    }
    const base = loadYamlConfig(TEAM_CONFIG_FILE, { team: [], content_template: '' });
    teamConfigCache = applyTeamOverrides(base);
    return teamConfigCache;
}

/**
 * 只覆盖页面可编辑的两段（人员、责任田）；settings_admins/content_template
 * 仍以 YAML 为准。
 */
function applyTeamOverrides(cfg) {
    const out = { ...cfg };
    if (Array.isArray(issueSettingsOverrides.members)) out.team = issueSettingsOverrides.members;
    if (Array.isArray(issueSettingsOverrides.responsibility)) out.responsibility = issueSettingsOverrides.responsibility;
    return out;
}

function clearTeamConfigCache() {
    teamConfigCache = null;
}

/**
 * 加载团队成员配置（用于问题页面「仅看团队」过滤）
 * 从 team.yaml 派生：同时产出工号 + 姓名+工号，以匹配 GitLab issue 的
 * author(工号) / author_name(姓名+工号) 两个字段
 * @returns {{ team_members: string[] }}
 */
function loadTeamMembersConfig() {
    if (teamMembersConfigCache) {
        return teamMembersConfigCache;
    }
    const teamCfg = loadTeamConfig();
    const team = Array.isArray(teamCfg.team) ? teamCfg.team : [];
    const members = [];
    for (const m of team) {
        if (!m || !m.code) continue;
        const code = String(m.code).trim();
        const name = m.name ? String(m.name).trim() : '';
        if (code) members.push(code);          // 匹配 GitLab author（工号）
        if (name) members.push(`${name}${code}`); // 匹配 GitLab author_name（姓名+工号）
    }
    teamMembersConfigCache = { team_members: members };
    return teamMembersConfigCache;
}

function clearTeamMembersConfigCache() {
    teamMembersConfigCache = null;
}

function clearGitlabConfigCache() {
    gitlabConfigCache = null;
}

/**
 * 注入问题设置（DB 值）并清掉派生缓存。
 * env 模块 init 时调用一次；页面保存成功后由 issues 模块再调用。
 */
function applyIssueSettingsOverrides(input) {
    if (!input || typeof input !== 'object') return;
    if (Array.isArray(input.members)) issueSettingsOverrides.members = input.members;
    if (Array.isArray(input.repos)) issueSettingsOverrides.repos = input.repos;
    if (Array.isArray(input.responsibility)) issueSettingsOverrides.responsibility = input.responsibility;
    clearGitlabConfigCache();
    clearTeamConfigCache();
    clearTeamMembersConfigCache();
}

/** 测试用：清掉覆盖值，回到 YAML 默认。 */
function clearIssueSettingsOverrides() {
    issueSettingsOverrides = { members: undefined, repos: undefined, responsibility: undefined };
    clearGitlabConfigCache();
    clearTeamConfigCache();
    clearTeamMembersConfigCache();
}

/**
 * 问题管理页「设置」入口的管理员工号（team.yaml settings_admins）。
 * 缺失时回退到默认两位，避免老配置把入口锁死。
 */
function loadSettingsAdmins() {
    const cfg = loadTeamConfig();
    const list = Array.isArray(cfg.settings_admins) ? cfg.settings_admins : [];
    const ids = list.map(v => String(v == null ? '' : v).trim()).filter(Boolean);
    return ids.length ? ids : ['52253', '59032'];
}

// 写配置前留一份 .bak，再写临时文件 rename，避免写一半把配置写坏
function writeConfigFileSafely(filePath, content) {
    const tmp = `${filePath}.tmp-${process.pid}`;
    try {
        if (fs.existsSync(filePath)) fs.copyFileSync(filePath, `${filePath}.bak`);
        fs.writeFileSync(tmp, content, 'utf8');
        fs.renameSync(tmp, filePath);
        return true;
    } catch (e) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
        console.error(`[Config] 写入 ${path.basename(filePath)} 失败:`, e.message);
        return false;
    }
}

// 只替换某个顶层 key 的 YAML 段落，保留文件里其他配置和注释
function replaceTopLevelSection(filePath, sectionKey, sectionText) {
    let text = '';
    try { text = fs.readFileSync(filePath, 'utf8'); } catch (e) { text = ''; }
    const lines = text.split('\n');
    const startRe = new RegExp(`^${sectionKey}\\s*:\\s*(#.*)?$`);
    const start = lines.findIndex(line => startRe.test(line));
    const blockLines = sectionText.replace(/\n+$/, '').split('\n');
    if (start < 0) {
        const prefix = text && !text.endsWith('\n') ? '\n\n' : (text ? '\n' : '');
        return writeConfigFileSafely(filePath, `${text}${prefix}${blockLines.join('\n')}\n`);
    }
    // 段尾只到最后一个缩进内容行：后面的空行和注释可能属于下一个 key，
    // 不能一起替换掉（否则 settings_admins / issue_sync 的说明会被删）
    let end = start + 1;
    for (let i = start + 1; i < lines.length; i++) {
        if (/^[^\s#]/.test(lines[i])) break;
        if (lines[i].trim() && /^\s/.test(lines[i])) end = i + 1;
    }
    const out = [...lines.slice(0, start), ...blockLines, ...lines.slice(end)].join('\n');
    return writeConfigFileSafely(filePath, out.endsWith('\n') ? out : `${out}\n`);
}

function buildTeamSection(team) {
    const q = v => JSON.stringify(String(v == null ? '' : v));
    const lines = ['team:'];
    (team || []).forEach(m => {
        const extra = m.gitlab_username ? `, gitlab_username: ${q(m.gitlab_username)}` : '';
        lines.push(`  - { code: ${q(m.code)}, name: ${q(m.name)}${extra} }`);
    });
    return lines.join('\n') + '\n';
}

function buildIssueReposSection(repos) {
    const q = v => JSON.stringify(String(v == null ? '' : v));
    const known = new Set(['name', 'project', 'description', 'tags']);
    const lines = ['issue_repos:'];
    (repos || []).forEach((r, idx) => {
        if (idx > 0) lines.push('');
        lines.push(`  - name: ${q(r.name)}                     # 仓库显示名称`);
        lines.push(`    project: ${q(r.project)}  # 仓库项目URL`);
        lines.push(`    description: ${q(r.description || '')}                  # 仓库描述`);
        const tags = Array.isArray(r.tags) ? r.tags.filter(Boolean) : [];
        lines.push(`    tags: ${JSON.stringify(tags)}          # 命中这些标签的问题优先提交到本仓库（AI 判断）`);
        // 保留 token/domain 等未知字段，避免界面保存时把已有配置丢掉
        Object.keys(r).forEach(k => {
            if (known.has(k)) return;
            const v = r[k];
            if (v == null || v === '') return;
            lines.push(`    ${k}: ${q(v)}`);
        });
    });
    return lines.join('\n') + '\n';
}

function buildResponsibilitySection(list) {
    const q = v => JSON.stringify(String(v == null ? '' : v));
    const lines = ['responsibility:'];
    (list || []).forEach(r => {
        const owner = r.owner ? `, owner: ${q(r.owner)}` : '';
        lines.push(`  - { l1: ${q(r.l1)}, l2: ${q(r.l2)}${owner} }`);
    });
    return lines.join('\n') + '\n';
}

// 人员/仓库/责任田的设置保存：只改对应段落，保留注释、token、其他配置
function saveTeamMembers(members) {
    const list = (Array.isArray(members) ? members : [])
        .map(m => String(m && m.code != null ? m.code : '').trim() && String(m && m.name != null ? m.name : '').trim()
            ? (() => {
                const item = { code: String(m.code).trim(), name: String(m.name).trim() };
                if (m.gitlab_username) item.gitlab_username = String(m.gitlab_username).trim();
                return item;
            })()
            : null)
        .filter(Boolean);
    if (!replaceTopLevelSection(TEAM_CONFIG_FILE, 'team', buildTeamSection(list))) {
        throw new Error('写入 team.yaml 失败');
    }
    const cfg = loadTeamConfig();
    teamConfigCache = { ...cfg, team: list };
    teamMembersConfigCache = null;
    return list;
}

function saveTeamResponsibility(list) {
    const cleaned = (Array.isArray(list) ? list : [])
        .map(r => {
            const l1 = String(r && r.l1 != null ? r.l1 : '').trim();
            const l2 = String(r && r.l2 != null ? r.l2 : '').trim();
            const owner = String(r && r.owner != null ? r.owner : '').trim();
            if (!l1 || !l2) return null;
            return owner ? { l1, l2, owner } : { l1, l2 };
        })
        .filter(Boolean);
    if (!replaceTopLevelSection(TEAM_CONFIG_FILE, 'responsibility', buildResponsibilitySection(cleaned))) {
        throw new Error('写入 team.yaml 责任田失败');
    }
    const cfg = loadTeamConfig();
    teamConfigCache = { ...cfg, responsibility: cleaned };
    return cleaned;
}

function saveGitlabIssueRepos(repos) {
    const cfg = loadGitlabConfig();
    const existing = Array.isArray(cfg.issue_repos) ? cfg.issue_repos : [];
    const byProject = new Map(existing.map(r => [String(r.project || '').replace(/\/+$/, ''), r]));
    const list = (Array.isArray(repos) ? repos : []).map(r => {
        const project = String(r && r.project != null ? r.project : '').trim().replace(/\/+$/, '');
        const key = String(r && r.original_project ? r.original_project : project).replace(/\/+$/, '');
        const base = byProject.get(key) || {};
        const item = {
            ...base,
            name: String(r && r.name != null ? r.name : '').trim(),
            project,
            description: String(r && r.description != null ? r.description : '').trim(),
            tags: Array.isArray(r && r.tags)
                ? r.tags.map(t => String(t).trim()).filter(Boolean)
                : [],
        };
        // 不再使用默认指派人，旧配置里的字段一并清掉
        delete item.default_assignee;
        return item;
    }).filter(r => r.name && r.project);
    if (!replaceTopLevelSection(GITLAB_CONFIG_FILE, 'issue_repos', buildIssueReposSection(list))) {
        throw new Error('写入 gitlab.yaml 失败');
    }
    gitlabConfigCache = { ...cfg, issue_repos: list };
    return list;
}

/**
 * 获取默认GitLab配置
 */
function getDefaultGitlabConfig() {
    return {
        gitlab: {
            base_url: '',
            project: '',
            token: '',
            assignee: '',
            labels: [],
            milestone: ''
        },
        issue_repos: [],
        default_repo_rules: []
    };
}


/**
 * 根据条件获取默认仓库
 * @param {Object} context - 匹配条件 { product_type, log_type, env_ip }
 * @returns {Object|null} 匹配的仓库配置 { name, project }
 */
function getDefaultIssueRepo(context) {
    const gitlabConfig = loadGitlabConfig();
    const rules = gitlabConfig.default_repo_rules || [];
    const repos = gitlabConfig.issue_repos || [];

    // 遍历规则，找到匹配的
    for (const rule of rules) {
        const match = rule.match || {};
        let matched = true;

        // 检查每个匹配条件
        for (const [key, value] of Object.entries(match)) {
            // 支持 product_type 和 log_type 的匹配
            // product_type 支持数组形式，匹配多个产品类型
            if (key === 'product_type') {
                const ctxProductType = (context.product_type || '').toLowerCase();
                if (Array.isArray(value)) {
                    matched = value.some(v => v.toLowerCase() === ctxProductType);
                } else {
                    matched = value.toLowerCase() === ctxProductType;
                }
            } else if (key === 'log_type') {
                const ctxLogType = (context.log_type || '').toLowerCase();
                matched = value.toLowerCase() === ctxLogType;
            } else if (context[key] !== value) {
                matched = false;
            }

            if (!matched) break;
        }

        if (matched) {
            // 找到对应的仓库
            const repo = repos.find(r => r.name === rule.repo);
            if (repo) {
                return repo;
            }
        }
    }

    // 没有匹配规则，返回第一个仓库或null
    return repos[0] || null;
}

// ==================== CRH配置 ====================

/**
 * 加载CRH配置
 */
function loadCrhConfig() {
    if (crhConfigCache) {
        return crhConfigCache;
    }
    crhConfigCache = loadYamlConfig(CRH_CONFIG_FILE, getDefaultCrhConfig());
    return crhConfigCache;
}

/**
 * 获取默认CRH配置
 */
function getDefaultCrhConfig() {
    return {
        authorization: '',
        ipd_token: '',
        user_id: ''
    };
}


// ==================== 报告配置 ====================

/**
 * 加载报告配置
 */
function loadReportConfig() {
    if (reportConfigCache) {
        return reportConfigCache;
    }
    reportConfigCache = loadYamlConfig(REPORT_CONFIG_FILE, getDefaultReportConfig());
    return reportConfigCache;
}

/**
 * 获取默认报告配置
 */
function getDefaultReportConfig() {
    return {
        report_dir: '/var/dfx-ops-console/reports',
        max_file_size_mb: 50,
        retention_days: 30
    };
}

// ==================== 周报配置 ====================

let weeklyReportConfigCache = null;

/**
 * 加载周报配置
 */
function loadWeeklyReportConfig() {
    if (weeklyReportConfigCache) {
        return weeklyReportConfigCache;
    }
    weeklyReportConfigCache = loadYamlConfig(WEEKLY_REPORT_CONFIG_FILE, getDefaultWeeklyReportConfig());
    return weeklyReportConfigCache;
}

/**
 * 获取默认周报配置
 */
function getDefaultWeeklyReportConfig() {
    return {
        template_dir: '/var/dfx-ops-console/weekly-templates',
        default_template: '周报模版.docx',
    };
}

/**
 * 保存周报配置
 */
function saveWeeklyReportConfig(config) {
    try {
        if (!saveYamlConfig(WEEKLY_REPORT_CONFIG_FILE, config)) throw new Error('写入 weekly_report.yaml 失败');
        weeklyReportConfigCache = config;
        return true;
    } catch (error) {
        console.error('[Config] 保存周报配置失败:', error.message);
        return false;
    }
}

/**
 * 清除周报配置缓存
 */
function clearWeeklyReportConfigCache() {
    weeklyReportConfigCache = null;
}




// ==================== 流水线同步配置 ====================

/**
 * 加载流水线同步配置
 */
function loadPipelineConfig() {
    if (pipelineConfigCache) {
        return pipelineConfigCache;
    }
    pipelineConfigCache = loadYamlConfig(PIPELINE_CONFIG_FILE, getDefaultPipelineConfig());
    return pipelineConfigCache;
}

/**
 * 获取默认流水线同步配置
 */
function getDefaultPipelineConfig() {
    return {
        pipeline_sync: {
            enabled: true,
            cron: '0 4 * * *',
            description: '每天凌晨4点同步流水线和构建',
            // 同步构建历史的窗口（天）：只同步最近 N 天的构建，已同步过的 build_id 跳过
            build_history_days: 3,
            sync_rules: [
                { product: 'HCI', version: '6.12.0', paths: ['官方/20-性能', '官方/21-稳定性'] },
                { product: 'HCI', version: '6.11.3', paths: ['官方/20-性能', '官方/21-稳定性'] }
            ]
        },
        // 批量编辑流水线的并发数：同时处理多条流水线（各自独立的 CRH 编辑锁，可安全并行）
        batch_edit_concurrency: 20,
    };
}

/**
 * 保存流水线同步配置
 */
function savePipelineConfig(config) {
    try {
        if (!saveYamlConfig(PIPELINE_CONFIG_FILE, config)) throw new Error('写入 pipeline.yaml 失败');
        pipelineConfigCache = config;
        return true;
    } catch (error) {
        console.error('[Config] 保存流水线配置失败:', error.message);
        return false;
    }
}

// ==================== TestClaw 定时巡检配置 ====================

const TESTCLAW_CONFIG_FILE = path.join(__dirname, 'testclaw.yaml');
let testclawConfigCache = null;

function loadTestclawConfig() {
    if (testclawConfigCache) return testclawConfigCache;
    testclawConfigCache = loadYamlConfig(TESTCLAW_CONFIG_FILE, {
        testclaw: { default_cron: '0 3 * * *' }
    });
    return testclawConfigCache;
}

function clearTestclawConfigCache() {
    testclawConfigCache = null;
}

// ==================== 升级配置 ====================

/**
 * 获取升级配置
 * @returns {Object} { maxConcurrent, defaultTimeout, maxFileSizeGB, logSaveInterval }
 */
function getUpgradeConfig() {
    return {
        maxConcurrent: parseInt(process.env.UPGRADE_MAX_CONCURRENT) || 3,
        defaultTimeout: parseInt(process.env.UPGRADE_DEFAULT_TIMEOUT) || 180,
        maxFileSizeGB: parseInt(process.env.UPGRADE_MAX_FILE_SIZE_GB) || 10,
        logSaveInterval: parseInt(process.env.UPGRADE_LOG_SAVE_INTERVAL) || 30000
    };
}

// ==================== 升级包路径配置 ====================

let upgradePkgConfigCache = null;

function loadUpgradePkgConfig() {
    if (upgradePkgConfigCache) return upgradePkgConfigCache;
    const UPGRADE_PKG_CONFIG_FILE = path.join(__dirname, 'upgrade.yaml');
    upgradePkgConfigCache = loadYamlConfig(UPGRADE_PKG_CONFIG_FILE, {
        upgrade_pkg: {
            unc_path: '',
            mount_path: '/var/dfx-ops-console/upgrade_pkg',
            username: '',
            password: ''
        }
    });
    return upgradePkgConfigCache;
}




// ==================== IDTrust 配置 ====================

const IDTRUST_CONFIG_FILE = path.join(__dirname, 'idtrust.yaml');
let idtrustConfigCache = null;

/**
 * 加载 IDTrust 配置
 */
function loadIdtrustConfig() {
    if (idtrustConfigCache) {
        return idtrustConfigCache;
    }
    idtrustConfigCache = loadYamlConfig(IDTRUST_CONFIG_FILE, getDefaultIdtrustConfig());
    return idtrustConfigCache;
}

/**
 * 获取默认 IDTrust 配置
 */
function getDefaultIdtrustConfig() {
    return {
        server_url: 'https://idtrust.atrust.sangfor.com',
        client_id: '',
        client_secret: '',
        redirect_uri: '',
        scope: 'get_user_info',
        enabled: true
    };
}


/**
 * 检查 IDTrust 登录是否启用
 * @returns {boolean}
 */
function isIdtrustEnabled() {
    const raw = loadIdtrustConfig(); const cfg = raw.idtrust || raw;
    return cfg.enabled === true;
}


// ==================== 导出 ====================

// ==================== AI / OpenClaw 配置 ====================

const AI_CONFIG_FILE = path.join(__dirname, 'ai.yaml');
const RESOURCE_POOL_CONFIG_FILE = path.join(__dirname, 'resource_pool.yaml');
let aiConfigCache = null;

function loadAiConfig() {
    if (aiConfigCache) return aiConfigCache;
    aiConfigCache = loadYamlConfig(AI_CONFIG_FILE, {});
    return aiConfigCache;
}

/**
 * 清除 AI 配置缓存（技能配置写回 ai.yaml 后调用）
 */
function clearAiConfigCache() {
    aiConfigCache = null;
}

/** agent 标识：只允许字母数字开头，便于在 UI/URL 中稳定引用。 */
const AGENT_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
/** hub 技能 slug：小写字母数字与连字符，不能以连字符开头结尾。 */
const SKILL_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/** 技能声明：只记录名称与可选用途说明，不存内容、不存版本。 */
function normalizeAgentSkill(entry) {
    const raw = typeof entry === 'string' ? { name: entry } : (entry || {});
    const name = String(raw.name || '').trim();
    return {
        name,
        note: raw.note ? String(raw.note).trim() : ''
    };
}

/**
 * 校验技能声明。返回错误列表（空 = 通过）。
 * 只校验「名称」与重复，不查 hub——可用性在执行时由 runtime 校验。
 */
function validateAgentSkills(skills) {
    const errors = [];
    if (skills === undefined) return errors;
    if (!Array.isArray(skills)) {
        return ['skills 必须是数组'];
    }
    const seen = new Set();
    skills.forEach((entry, i) => {
        const s = normalizeAgentSkill(entry);
        if (!s.name) {
            errors.push(`第 ${i + 1} 项缺少技能名`);
            return;
        }
        if (!SKILL_SLUG_RE.test(s.name)) {
            errors.push(`技能名不合法: ${s.name}（只允许小写字母、数字、连字符）`);
        }
        if (seen.has(s.name)) {
            errors.push(`技能重复: ${s.name}`);
        }
        seen.add(s.name);
    });
    return errors;
}

/**
 * 写回 agents 配置（只有 agents 段变，其它段保持原样）。
 *
 * 按 id 浅合并：传 null 的 id 删除；未传的 id 保持原值。
 * 校验失败抛错（带 errors 数组），不落盘。
 *
 * @param {Object<string, {name?:string, description?:string, backend?:string, skills?:Array}|null>} patch
 * @returns {{success:true, agents:object}}
 */
function updateAiAgents(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        throw new Error('agents 必须是对象');
    }
    const cfg = loadAiConfig();
    const agents = { ...(cfg.agents || {}) };

    for (const [id, def] of Object.entries(patch)) {
        if (def === null) {
            delete agents[id];
            continue;
        }
        if (!AGENT_ID_RE.test(id)) {
            throw new Error(`agent 标识不合法: ${id}`);
        }
        const cur = agents[id] || {};
        const next = { ...cur };
        if (def.name !== undefined) next.name = String(def.name).trim();
        if (def.description !== undefined) next.description = String(def.description).trim();
        if (def.backend !== undefined) next.backend = def.backend || undefined;
        if (def.skills !== undefined) {
            const errs = validateAgentSkills(def.skills);
            if (errs.length) {
                const err = new Error(`agent ${id} 技能配置不合法`);
                err.errors = errs;
                throw err;
            }
            next.skills = (def.skills || []).map(normalizeAgentSkill);
        }
        agents[id] = next;
    }

    const nextCfg = { ...cfg, agents };
    if (!writeAgentsSection(AI_CONFIG_FILE, nextCfg, agents)) {
        throw new Error('写入 ai.yaml 失败');
    }
    aiConfigCache = nextCfg;
    return { success: true, agents };
}

/**
 * 只替换 ai.yaml 的 agents 段，保留其余内容（含注释、键顺序、自定义格式）。
 *
 * 不能整份 `yaml.dump` 重写：ai.yaml 是人工维护的，整份序列化会把注释和键顺序冲掉
 * （实测过一次，连 openclaw 段的位置都变了）。做法是按顶层键切块，
 * 把 agents 这一块换成新的序列化结果，其余原样拼回。
 */
function writeAgentsSection(filePath, fullCfg, agents) {
    let raw = '';
    try {
        raw = fs.readFileSync(filePath, 'utf8');
    } catch (e) {
        // 文件不存在 → 退化为整份写入
        return saveYamlConfig(filePath, fullCfg);
    }
    const block = yaml.dump({ agents }, { indent: 2, lineWidth: -1 }).replace(/\n$/, '');
    const lines = raw.split('\n');
    const start = lines.findIndex(l => /^agents:\s*$/.test(l));
    if (start < 0) {
        // 没有 agents 段 → 追加到末尾（先补一个空行）
        const body = raw.replace(/\n*$/, '');
        return (() => {
            try {
                fs.writeFileSync(filePath, `${body}\n\n${block}\n`, 'utf8');
                return true;
            } catch (error) {
                console.error(`[Config] 写入 agents 段失败(${filePath}):`, error.message);
                return false;
            }
        })();
    }
    // agents 段到下一个「顶格非空、非续行」的行为止
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
        const l = lines[i];
        if (l && !/^\s/.test(l) && !/^#/.test(l)) { end = i; break; }
    }
    const next = [...lines.slice(0, start), ...block.split('\n'), '', ...lines.slice(end)]
        .join('\n')
        .replace(/\n{3,}/g, '\n\n');
    try {
        fs.writeFileSync(filePath, next.replace(/\n*$/, '\n'), 'utf8');
        return true;
    } catch (error) {
        console.error(`[Config] 写入 agents 段失败(${filePath}):`, error.message);
        return false;
    }
}

/** 某个 agent 声明的技能名列表（无配置 → 空数组）。 */
function getAgentSkillNames(agentId) {
    const agents = loadAiConfig().agents || {};
    const a = agents[agentId];
    if (!a || !Array.isArray(a.skills)) return [];
    return a.skills.map(s => normalizeAgentSkill(s).name).filter(Boolean);
}

// ==================== 个人月度计划配置 ====================

let personalPlanConfigCache = null;

/**
 * 加载个人月度计划配置（人员列表 + 模板）
 * 人员列表从团队唯一来源 team.yaml 派生，模板取 team.yaml 的 content_template
 * @returns {{ personnel: Array<{code:string,name:string}>, content_template: string }}
 */
function loadPersonalPlanConfig() {
    if (personalPlanConfigCache) return personalPlanConfigCache;
    const teamCfg = loadTeamConfig();
    personalPlanConfigCache = {
        personnel: Array.isArray(teamCfg.team) ? teamCfg.team : [],
        content_template: teamCfg.content_template || ''
    };
    return personalPlanConfigCache;
}

/**
 * 清除个人月度计划配置缓存
 */
function clearPersonalPlanConfigCache() {
    personalPlanConfigCache = null;
}

// ==================== 告警通知配置 ====================

const ALERT_CONFIG_FILE = path.join(__dirname, 'alert.yaml');
let alertConfigCache = null;

/**
 * 加载告警配置
 */
function loadAlertConfig() {
    if (alertConfigCache) return alertConfigCache;
    alertConfigCache = loadYamlConfig(ALERT_CONFIG_FILE, {
        enabled: false,
        dim: {
            bot_id: '',
            bot_token: '',
            dim_url: 'https://dim2.sangfor.com',
            get_user_id_uri: '/api/v4/users/username/{username}',
            create_meet_uri: '/api/v4/channels/direct',
            send_message_uri: '/api/v4/posts'
        },
        default_receivers: [],
        default_channel: '',
        retry_times: 3,
        retry_interval: 3000
    });
    return alertConfigCache;
}

/**
 * 清除告警配置缓存
 */
function clearAlertConfigCache() {
    alertConfigCache = null;
}

// ==================== 平台内置助手（本地 csc）配置 ====================

/**
 * 加载本地 csc 配置（平台内置助手）
 */
function loadLocalCscConfig() {
    if (localCscConfigCache) return localCscConfigCache;
    const defaults = {
        enabled: true,
        csc_path: '/usr/local/nodejs/bin/csc',
        cwd: '/root/workspace/dfx-ops-console',
        assistant_home: '/var/lib/dfx-ops-console/assistant',
        api_base: 'http://localhost:80',
        timeout_ms: 1800000,
        db_ro_dsn: 'ops_assistant_ro:AssistantRO@2026@localhost/dfx_ops_console',
        // agent 技能来源：skillhub 把技能装到这里的共享目录
        skill_source_dir: '~/.codex/skills'
    };
    localCscConfigCache = loadYamlConfig(LOCAL_CSC_CONFIG_FILE, defaults);
    return localCscConfigCache;
}

function clearLocalCscConfigCache() {
    localCscConfigCache = null;
}

// ==================== CoStrict 云平台（shenma）配置 ====================

let shenmaConfigCache = null;

/**
 * 加载 shenma（CoStrict 云平台）配置
 * 用于 csc 运行时绑定 + AI 会话 cloud proxy 转发
 */
function loadShenmaConfig() {
    if (shenmaConfigCache) return shenmaConfigCache;
    const defaults = {
        base_url: 'https://shenma.sangfor.com.cn',
        workspace_name: 'dfx_env_ops',
        workspace_dir: '/config/data/ops',
        // 下发前同步的技能（hub 上的 slug）。执行机侧用 cs-cloud skillhub 安装这些技能。
        sync_skills: ['env-ops'],
        // 预置模板首次建库时声明的环境变量（之后以数据库为准，改这里不影响已有模板）。
        // COLLECT_TOKEN 给 dfx-collect-log 用：无人值守的批次里脚本走到 input() 会卡死。
        required_env_vars: [
            {
                env_var: 'COLLECT_TOKEN',
                description: '排障平台（troubleshoot.sangfor.com）采集接口的 JWT Token，dfx-collect-log 用',
                type: 'codex_env',
            },
            // GitLab 不同实例的 token 互不通用，按域名各一个（名称由 host 规范化而来）
            {
                env_var: 'GITLAB_TOKEN_GIT_SANGFOR_COM',
                description: 'GitLab（https://git.sangfor.com）Personal Access Token，dfx-submit-product-issue 提交 issue 用',
                type: 'codex_env',
            },
            {
                env_var: 'GITLAB_TOKEN_MQ_CODE_SANGFOR_COM',
                description: 'GitLab（http://mq.code.sangfor.org）Personal Access Token，dfx-submit-product-issue 提交 issue 用',
                type: 'codex_env',
            },
            // 经验库 / 检查库写入 token（人工填）；身份三项由平台按 aTrust 登录态注入
            {
                env_var: 'OPS_WIKI_TOKEN',
                description: '经验库访问 token （https://git-common-shenma.sangfor.com.cn）',
                type: 'codex_env',
            },
            {
                env_var: 'OPS_CHECK_GIT_TOKEN',
                description: '检查库写入 token（https://git-common-shenma.sangfor.com.cn）',
                type: 'codex_env',
            },
            {
                env_var: 'OPS_USER_NAME',
                description: '提交人姓名（平台按 aTrust 登录态提供，无需配置）',
                type: 'codex_env',
                source: 'platform',
                platform: 'employee_name',
            },
            {
                env_var: 'OPS_USER_EMAIL',
                description: '提交人邮箱（平台按 aTrust 登录态提供，工号@域）',
                type: 'codex_env',
                source: 'platform',
                platform: 'employee_email',
            },
            {
                env_var: 'OPS_USER_ID',
                description: '提交人工号（平台按 aTrust 登录态提供）',
                type: 'codex_env',
                source: 'platform',
                platform: 'employee_id',
            },
        ],
        // 执行机上探测命令用的 PATH 前置目录（非交互 SSH 不加载 shell 配置，
        // 只写进 .bashrc 的安装路径在这里看不见，会把"装了"误判成"没装"）。
        // 家目录相关的写 `~`，由远端 shell 展开，不绑死某个账号。
        remote_path_prepend: [
            '~/.costrict/bin',
            // 有的机器 CoStrict 装在 /config 下（HOME=/config），root 登录时 $HOME 是 /root，
            // 按 ~ 推出来的路径就找不到 cs-cloud；这里固定补一条，见 10.103.93.186
            '/config/.costrict/bin',
            '/usr/local/nodejs/bin',
            '/config/.local/nodejs/bin',
            '/usr/local/bin',
            '/usr/bin'
        ],
        // 额外 source 的登录脚本（相对家目录）。nvm/asdf 追加的 PATH 在
        // .bashrc 尾部，非交互 shell 读不到，会报 "npm: command not found"。
        remote_shell_rc: ['.nvm/nvm.sh', '.asdf/asdf.sh'],
        auth_json_paths: [
            '/config/.costrict/share/auth.json',
            '/root/.costrict/share/auth.json'
        ],
        device_json_paths: [
            '/config/.costrict/share/device_v2.json',
            '/root/.costrict/share/device_v2.json'
        ],
        devices_api: '/cloud-api/api/devices',
        workspaces_api: '/cloud-api/api/workspaces',
        device_proxy_prefix: '/cloud-api/cloud/device',
        refresh_api: '/oidc-auth/api/v1/plugin/login/token',
        refresh_provider: 'casdoor',
        costrict_header: '1',
        http_timeout_ms: 15000,
        ssh_timeout_ms: 20000,
        // codex app-server 的 stdout 读取循环断掉后，所有会话请求都会 503。
        // 平台识别到该错误后自动 restart-agent（只重启 codex 子进程）并重试一次；
        // cooldown 防止请求风暴反复拉起 agent，wait/poll 控制恢复等待。
        codex_recovery_enabled: true,
        codex_recovery_cooldown_ms: 15000,
        codex_recovery_wait_ms: 20000,
        codex_recovery_poll_interval_ms: 2000,
        // 同步技能到执行机（SSH 执行 cs-cloud skillhub）：一次可能要装多个技能
        skill_sync_timeout_ms: 180000,
        // hub 对逐条资产下载有限流（429）。大技能 references 下几百个文件，
        // 必然触发；退避重试次数与基数（毫秒）在这里配，别写死在代码里。
        skill_sync_install_retry: 3,
        skill_sync_retry_backoff_ms: 5000,
        // cs-cloud 的 --agent 是**后端类型**，不是工作区名：
        // 有效值 csc / opencode / codex / dsh / "dsh[acp]"。
        // 用 codex：它的 capabilityDirectory 是 ~/.codex，技能落在 ~/.codex/skills；
        // 用 csc 会落到 ~/.costrict/skills，不是 codex 实际读的目录。
        skill_sync_agent: 'codex',
        // 剩余有效期小于该值时刷新。必须小于 token 实际有效期（约 2.5h），
        // 否则每次请求都刷新，会和执行机本地 cs-cloud 的轮换互相打掉。
        refresh_skew_ms: 300000,
        // 平台自身的对外地址，只用于**写进下发给执行机的提示词**里：
        // 执行机要回调 /api/testclaw/batches/:id/receipt，它不知道平台在哪，
        // 技能里的 {PLATFORM_BASE} 也只是占位符。以前提示词只说"调用动作回执
        // 接口"、不给地址，执行机自己拼了个 /api/testclaw/actions/result（404）。
        // 这里填平台的可达地址（比如 http://10.x.x.x），留空则提示词里不写地址，
        // 退回"按技能文档的 {PLATFORM_BASE} 约定"。
        dfx_ops_console_base_url: '',
        // AI 草案生成
        ai_prompt_file: 'config/prompts/experience_draft_v2.md',
        ai_agent: 'Default',
        ai_prompt_timeout_ms: 120000,
        ai_poll_interval_ms: 2000,
        ai_poll_max_attempts: 60,
        ai_max_context_chars: 4000
    };
    shenmaConfigCache = loadYamlConfig(SHENMA_CONFIG_FILE, defaults);
    return shenmaConfigCache;
}

function clearShenmaConfigCache() {
    shenmaConfigCache = null;
}

// ==================== 角色与权限配置（方案 §527） ====================

/**
 * 加载角色允许列表配置。fail-closed：默认全空。
 * @returns {{roles: Object, allowed_product_ids: string[], allowed_targets: string[]}}
 */
function loadRolesConfig() {
    if (rolesConfigCache) return rolesConfigCache;
    const defaults = {
        roles: {
            feedback_writer: [],
            reviewer: [],
            outcome_recorder: [],
            target_maintainer: [],
            product_knowledge_reviewer: [],
            experience_library_editor: []
        },
        allowed_product_ids: [],
        allowed_targets: []
    };
    rolesConfigCache = loadYamlConfig(ROLES_CONFIG_FILE, defaults);
    return rolesConfigCache;
}

function clearRolesConfigCache() {
    rolesConfigCache = null;
}

// ==================== 产品知识维护配置（P11 / S11） ====================

/**
 * 加载产品知识维护配置。fail-closed：默认白名单与身份全空/空串。
 */
function loadProductKnowledgeConfig() {
    if (productKnowledgeConfigCache) return productKnowledgeConfigCache;
    const defaults = {
        product_ids: ['hci', 'scp', 'ske'],
        operations: ['import', 'update', 'withdraw', 'restore'],
        source_roles: ['official_whitepaper', 'product_doc', 'release_note'],
        allowed_download_hosts: [],
        builder_version: '',
        builder_artifact_hash: '',
        renderer_version: '',
        renderer_artifact_hash: '',
        publish_targets: [],
        source_check_scope: 'full',
        approval_identity_assurance: 'idtrust_verified'
    };
    productKnowledgeConfigCache = loadYamlConfig(PRODUCT_KNOWLEDGE_CONFIG_FILE, defaults);
    return productKnowledgeConfigCache;
}

function clearProductKnowledgeConfigCache() {
    productKnowledgeConfigCache = null;
}

// ==================== 经验库 git 工作副本配置（经验共享方案） ====================

/**
 * 加载经验库 git 配置。凭证只读环境变量/文件路径，不落配置文件与日志。
 */
function loadExperienceGitConfig() {
    if (experienceGitConfigCache) return experienceGitConfigCache;
    const defaults = {
        experience_git: {
            repo_url: '',
            branch: 'reliability_helper',
            remote: 'origin',
            work_dir: path.join(os.tmpdir(), 'dfx-ops-console-experience-repo'),
            experience_rel_path: 'reliability_helper/skills/ops-experience-match/references/experience',
            product_rel_path: 'product',
            index_files: {
                category: '00_ops_exp',
                main: '00_经验库索引.md',
                query: '经验查询.md'
            },
            auth_key_path: '',
            auth_token_env: '',
            user_name: 'dfx-ops-console',
            user_email: 'ops-platform@sangfor.com',
            timeout_ms: 60000
        }
    };
    const loaded = loadYamlConfig(EXPERIENCE_GIT_CONFIG_FILE, defaults);
    experienceGitConfigCache = Object.assign({}, defaults, loaded);
    experienceGitConfigCache.experience_git = Object.assign(
        {}, defaults.experience_git, (loaded && loaded.experience_git) || {});
    return experienceGitConfigCache;
}

function clearExperienceGitConfigCache() {
    experienceGitConfigCache = null;
}

// ==================== 专项检查配置仓库（只读） ====================

/**
 * 专项检查配置的只读副本：数据源是 ops-all-check 仓库的
 * references/check-items.json，供页面展示；写入一律走 AI + 管理技能。
 */
function loadSpecialCheckGitConfig() {
    if (specialCheckGitConfigCache) return specialCheckGitConfigCache;
    const defaults = {
        special_check_git: {
            repo_url: 'https://git-common-shenma.sangfor.com.cn/t-114c2bf3/wiki-ops-special-checks.git',
            branch: 'release',
            remote: 'origin',
            work_dir: path.join(os.tmpdir(), 'dfx-ops-console-special-check-repo'),
            items_rel_path: 'references/check-items.json',
            auth_token: '',
            auth_token_env: '',
            timeout_ms: 120000,
            sync_ttl_seconds: 120
        }
    };
    const loaded = loadYamlConfig(SPECIAL_CHECK_GIT_CONFIG_FILE, defaults);
    specialCheckGitConfigCache = Object.assign({}, defaults, loaded);
    specialCheckGitConfigCache.special_check_git = Object.assign(
        {}, defaults.special_check_git, (loaded && loaded.special_check_git) || {});
    return specialCheckGitConfigCache;
}

function clearSpecialCheckGitConfigCache() {
    specialCheckGitConfigCache = null;
}

// ==================== codex 权限自动接收配置 ====================

/**
 * 平台侧轮询执行机桥接服务权限接口并自动回复。
 * shenma 起 codex 时会覆盖 config.toml 的审批设置，无人值守运维只能靠这个。
 */
function loadPermissionAutoApproveConfig() {
    if (permissionAutoApproveConfigCache) return permissionAutoApproveConfigCache;
    const defaults = {
        enabled: true,
        interval_ms: 2000,
        device_ttl_ms: 2 * 60 * 60 * 1000,
        decision: 'always',
        request_timeout_ms: 5000,
        conversations_cache_ms: 5000,
        owned_retention_days: 30
    };
    const loaded = loadYamlConfig(PERMISSION_AUTO_APPROVE_CONFIG_FILE, { permission_auto_approve: defaults });
    const raw = (loaded && loaded.permission_auto_approve) || loaded || {};
    const merged = Object.assign({}, defaults, raw);
    merged.enabled = merged.enabled !== false && merged.enabled !== 'false';
    merged.interval_ms = Math.max(500, Number(merged.interval_ms) || defaults.interval_ms);
    merged.device_ttl_ms = Math.max(60000, Number(merged.device_ttl_ms) || defaults.device_ttl_ms);
    merged.request_timeout_ms = Math.max(1000, Number(merged.request_timeout_ms) || defaults.request_timeout_ms);
    merged.conversations_cache_ms = Math.max(1000, Number(merged.conversations_cache_ms) || defaults.conversations_cache_ms);
    merged.owned_retention_days = Math.max(1, Number(merged.owned_retention_days) || defaults.owned_retention_days);
    // 页面按钮实际下发 once/always；兼容早期写成 accept/acceptForSession 的配置
    if (merged.decision === 'accept') merged.decision = 'once';
    else if (merged.decision === 'acceptForSession') merged.decision = 'always';
    if (!['once', 'always', 'reject'].includes(merged.decision)) {
        merged.decision = defaults.decision;
    }
    permissionAutoApproveConfigCache = merged;
    return merged;
}

function clearPermissionAutoApproveConfigCache() {
    permissionAutoApproveConfigCache = null;
}

// ==================== csc-codex 运行时会话过期清理 ====================

/**
 * 读取过期清理配置。保留时长最小粒度是天（小于 1 按 1 天），
 * 每次定时任务执行前会清一次缓存，改 yaml 不用重启服务。
 */
function loadSessionCleanupConfig() {
    if (sessionCleanupConfigCache) return sessionCleanupConfigCache;
    const defaults = {
        enabled: true,
        retention_days: 7,
        interval_ms: 60 * 60 * 1000,
        startup_delay_ms: 5 * 60 * 1000,
        max_delete_per_run: 200,
        delete_interval_ms: 300,
        request_timeout_ms: 20000
    };
    const loaded = loadYamlConfig(SESSION_CLEANUP_CONFIG_FILE, { session_cleanup: defaults });
    const raw = (loaded && loaded.session_cleanup) || loaded || {};
    const merged = Object.assign({}, defaults, raw);
    merged.enabled = merged.enabled !== false && merged.enabled !== 'false';
    merged.retention_days = Math.max(1,
        Math.floor(Number(merged.retention_days) || defaults.retention_days));
    merged.interval_ms = Math.max(60000,
        Number(merged.interval_ms) || defaults.interval_ms);
    const startupDelay = Number(merged.startup_delay_ms);
    merged.startup_delay_ms = Number.isFinite(startupDelay) && startupDelay >= 0
        ? startupDelay : defaults.startup_delay_ms;
    merged.max_delete_per_run = Math.max(1,
        Math.floor(Number(merged.max_delete_per_run) || defaults.max_delete_per_run));
    merged.delete_interval_ms = Math.min(10000, Math.max(0,
        Math.floor(Number(merged.delete_interval_ms) || 0)));
    merged.request_timeout_ms = Math.max(1000,
        Number(merged.request_timeout_ms) || defaults.request_timeout_ms);
    sessionCleanupConfigCache = merged;
    return merged;
}

function clearSessionCleanupConfigCache() {
    sessionCleanupConfigCache = null;
}

// ==================== 工作区能力自动更新 ====================

/**
 * 自动更新扫描器的部署级参数。**每人每工作区**的开关与间隔存在
 * ops_workspace_agent_runtime，本文件只控制扫描频率和间隔上下限。
 * 页面只读展示 limits，不允许改这里。
 */
function loadWorkspaceAutoUpdateConfig() {
    if (workspaceAutoUpdateConfigCache) return workspaceAutoUpdateConfigCache;
    const defaults = {
        enabled: true,
        scan_interval_ms: 60 * 1000,
        startup_delay_ms: 3 * 60 * 1000,
        max_runs_per_scan: 5,
        min_interval_hours: 1,
        max_interval_hours: 168,
        default_interval_hours: 12
    };
    const loaded = loadYamlConfig(WORKSPACE_AUTO_UPDATE_CONFIG_FILE,
        { workspace_auto_update: defaults });
    const raw = (loaded && loaded.workspace_auto_update) || loaded || {};
    const merged = Object.assign({}, defaults, raw);
    merged.enabled = merged.enabled !== false && merged.enabled !== 'false';
    merged.scan_interval_ms = Math.max(60000,
        Number(merged.scan_interval_ms) || defaults.scan_interval_ms);
    const startupDelay = Number(merged.startup_delay_ms);
    merged.startup_delay_ms = Number.isFinite(startupDelay) && startupDelay >= 0
        ? startupDelay : defaults.startup_delay_ms;
    merged.max_runs_per_scan = Math.max(1,
        Math.floor(Number(merged.max_runs_per_scan) || defaults.max_runs_per_scan));
    merged.min_interval_hours = Math.max(1,
        Math.floor(Number(merged.min_interval_hours) || defaults.min_interval_hours));
    merged.max_interval_hours = Math.max(merged.min_interval_hours,
        Math.floor(Number(merged.max_interval_hours) || defaults.max_interval_hours));
    merged.default_interval_hours = Math.min(merged.max_interval_hours,
        Math.max(merged.min_interval_hours,
            Math.floor(Number(merged.default_interval_hours) || defaults.default_interval_hours)));
    workspaceAutoUpdateConfigCache = merged;
    return merged;
}

function clearWorkspaceAutoUpdateConfigCache() {
    workspaceAutoUpdateConfigCache = null;
}

// ==================== 知识库 token 注入配置 ====================

/**
 * 加载「初始化执行机时注入知识库 token」的配置。
 * 只描述**注入到哪里、用哪条凭据**；token 本身每次从 ops_credential 现取，
 * 不在本配置文件里出现。
 */
function loadKnowledgeInjectConfig() {
    if (knowledgeInjectConfigCache) return knowledgeInjectConfigCache;
    const defaults = {
        knowledge_inject: {
            env_var: 'OPS_WIKI_TOKEN',
            provider: 'gitlab',
            label: '',
            repo_url: '',
            codex_home: '/root/.codex'
        }
    };
    const loaded = loadYamlConfig(KNOWLEDGE_INJECT_CONFIG_FILE, defaults);
    knowledgeInjectConfigCache = Object.assign({}, defaults, loaded);
    knowledgeInjectConfigCache.knowledge_inject = Object.assign(
        {}, defaults.knowledge_inject, (loaded && loaded.knowledge_inject) || {});
    return knowledgeInjectConfigCache;
}

function clearKnowledgeInjectConfigCache() {
    knowledgeInjectConfigCache = null;
}

// ==================== GitLab Token 配置 ====================

let credentialConfigCache = null;

/**
 * 加载 GitLab Token 配置。
 *
 * `shared_editors` 是能维护**平台共享凭据**的工号列表——共享凭据影响所有人
 * （自动同步、无人值守推送），不能让任意用户覆盖，所以单独列名单。
 */
function loadCredentialConfig() {
    if (credentialConfigCache) return credentialConfigCache;
    const defaults = {
        credential: {
            shared_editors: [],
            default_provider: 'gitlab',
            default_host: 'git-common-shenma.sangfor.com.cn'
        }
    };
    const loaded = loadYamlConfig(CREDENTIAL_CONFIG_FILE, defaults);
    credentialConfigCache = Object.assign({}, defaults, loaded);
    credentialConfigCache.credential = Object.assign(
        {}, defaults.credential, (loaded && loaded.credential) || {});
    return credentialConfigCache;
}

function clearCredentialConfigCache() {
    credentialConfigCache = null;
}

// ==================== 资源池配置 ====================

let resourcePoolConfigCache = null;

/**
 * 加载资源池配置（资源管理 API 地址 + SSH 收集超时）
 * 对应 testclaw/.claude/skills/resource-helper 的 RESOURCE_API_URL/HCI_PASSWORD_SUFFIX 配置
 */
function loadResourcePoolConfig() {
    if (resourcePoolConfigCache) return resourcePoolConfigCache;
    resourcePoolConfigCache = loadYamlConfig(RESOURCE_POOL_CONFIG_FILE, {
        resource_pool: {
            api_url: 'http://atest.sangfor.com/api/tools/resource',
            request_timeout: 30000,
            ssh_timeout: 30000
        }
    });
    return resourcePoolConfigCache;
}

/**
 * 清除资源池配置缓存
 */
function clearResourcePoolConfigCache() {
    resourcePoolConfigCache = null;
}


module.exports = {
    // 环境配置
    loadConfig,
    getHost,
    getLocalIp,
    reloadConfig,
    setEnvMode,
    // 数据库配置
    loadDatabaseConfig,
    getDatabaseConfig,
    // 硬件管理 API 配置
    loadHardwareApiConfig,
    clearHardwareApiConfigCache,
    // API配置
    getApiPort,
    // Debug模式
    setDebugMode,
    isDebugMode,
    // 日志配置
    loadLogConfig,
    // 采集配置
    loadCollectConfig,
    saveCollectConfig,
    clearCollectConfigCache,
    // 巡检配置
    loadInspectConfig,
    saveInspectConfig,
    clearInspectConfigCache,
    // 流水线同步配置
    loadPipelineConfig,
    savePipelineConfig,
    // 定时任务配置（统一保存到各自配置文件）
    saveScheduleConfig,
    getScheduleConfig,
    // 问题同步定时任务
    loadIssueSyncConfig,
    saveIssueSyncConfig,
    clearIssueSyncConfigCache,
    // TestClaw 默认配置
    loadTestclawConfig,
    clearTestclawConfigCache,
    // GitLab配置
    loadGitlabConfig,
    clearGitlabConfigCache,
    getDefaultIssueRepo,
    // 团队成员唯一来源
    loadTeamConfig,
    clearTeamConfigCache,
    // 团队成员配置（派生自 team.yaml，用于问题页面过滤）
    loadTeamMembersConfig,
    clearTeamMembersConfigCache,
    // 问题管理页设置入口的权限与配置写回
    loadSettingsAdmins,
    saveTeamMembers,
    saveTeamResponsibility,
    saveGitlabIssueRepos,
    applyIssueSettingsOverrides,
    clearIssueSettingsOverrides,
    // 段落级 YAML 写回（导出供测试用临时文件验证）
    replaceTopLevelSection,
    buildTeamSection,
    buildResponsibilitySection,
    buildIssueReposSection,
    // CRH配置
    loadCrhConfig,
    // 报告配置
    loadReportConfig,
    // 周报配置
    loadWeeklyReportConfig,
    saveWeeklyReportConfig,
    clearWeeklyReportConfigCache,
    // 监控配置
    loadMonitorConfig,
    clearMonitorConfigCache,
    // 资源泄露检测配置
    loadResourceLeakConfig,
    // 产品类型配置
    loadProductsConfig,
    clearProductsConfigCache,
    getExporterPorts,
    getProductSshConfig,
    getProductTypes,
    // 升级配置
    loadUpgradePkgConfig,
    getUpgradeConfig,
    // AI / OpenClaw 配置
    loadAiConfig,
    clearAiConfigCache,
    updateAiAgents,
    validateAgentSkills,
    getAgentSkillNames,
    // 个人月度计划配置
    loadPersonalPlanConfig,
    clearPersonalPlanConfigCache,
    // 告警通知配置
    loadAlertConfig,
    clearAlertConfigCache,
    // IDTrust 配置
    loadIdtrustConfig,
    isIdtrustEnabled,
    // 资源池配置
    loadResourcePoolConfig,
    clearResourcePoolConfigCache,
    // 本地 csc 配置（平台内置助手）
    loadLocalCscConfig,
    clearLocalCscConfigCache,
    // CoStrict 云平台（shenma）配置
    loadShenmaConfig,
    clearShenmaConfigCache,
    // 角色与权限配置（方案 §527）
    loadRolesConfig,
    clearRolesConfigCache,
    // 产品知识维护配置（P11 / S11）
    loadProductKnowledgeConfig,
    clearProductKnowledgeConfigCache,
    // 经验库 git 工作副本配置（经验共享方案）
    loadExperienceGitConfig,
    clearExperienceGitConfigCache,
    loadSpecialCheckGitConfig,
    clearSpecialCheckGitConfigCache,
    // codex 权限自动接收
    loadPermissionAutoApproveConfig,
    clearPermissionAutoApproveConfigCache,
    // csc-codex 运行时会话过期清理
    loadSessionCleanupConfig,
    clearSessionCleanupConfigCache,
    // 工作区能力自动更新
    loadWorkspaceAutoUpdateConfig,
    clearWorkspaceAutoUpdateConfigCache,
    // 知识库 token 注入配置
    loadKnowledgeInjectConfig,
    clearKnowledgeInjectConfigCache,
    loadCredentialConfig,
    clearCredentialConfigCache,
    // 残留虚拟机清理配置
    loadVmCleanConfig,
    clearVmCleanConfigCache,
    loadMysqlMonitorConfig,
    clearMysqlMonitorConfigCache,
    loadProbeConfig,
    clearProbeConfigCache,
    // HTTP 请求体限制
    loadRequestLimitsConfig,
    clearRequestLimitsConfigCache,
    // 平台域名/IP 配置
    getProductionDomain,
    getProductionIp,
    getProductionHosts,
    isProductionEnv
};
