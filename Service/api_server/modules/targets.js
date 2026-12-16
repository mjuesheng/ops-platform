/**
 * Prometheus targets 文件写入工具
 * 通过写入 targets/*.json 实现 file_sd 服务发现（无 Consul）
 */

const fs = require('fs').promises;
const path = require('path');
const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);

const config = require('../../../config');
const TARGETS_DIR = config.loadMonitorConfig().targets_dir || '/usr/local/prometheus/targets';
const datasource = require('./platform-monitor/datasource');

// 容量计算配置（与 monitor.js 保持一致）
const MAX_MEMORY = 60 * 1024 * 1024 * 1024;  // 60GB
const MEM_PER_SERIES = 4 * 1024;              // 每 series 约 4KB
const DEFAULT_SERIES_PER_ENV = 8000;          // 每环境默认 series 数
const SAFE_FACTOR = 0.8;                      // 预留 20% 余量

/**
 * 将 IP 中的 . 替换为 _ 作为文件名后缀
 */
function ipToFileKey(ip) {
    return ip.replace(/\./g, '_');
}

/**
 * 生成 node_exporter 目标文件
 * @param {string} ip - 节点 IP
 * @param {string} envName - 环境名
 * @param {number} port - node_exporter 端口，默认 9100
 */
async function writeNodeTarget(ip, envName, port = 9100) {
    const fileKey = ipToFileKey(ip);
    const file = path.join(TARGETS_DIR, `node_${fileKey}.json`);

    // 确保目录存在
    await fs.mkdir(TARGETS_DIR, { recursive: true });

    const content = JSON.stringify([
        {
            targets: [`${ip}:${port}`],
            labels: {
                env_name: envName,
                job: 'node'
            }
        }
    ], null, 2);

    await fs.writeFile(file, content, 'utf8');
    return file;
}

/**
 * 生成 process_exporter 目标文件
 * @param {string} ip - 节点 IP
 * @param {string} envName - 环境名
 * @param {string} processNames - 进程名列表
 * @param {number} port - process_exporter 端口，默认 9256
 */
async function writeProcessTarget(ip, envName, processNames, port = 9256) {
    const fileKey = ipToFileKey(ip);
    const file = path.join(TARGETS_DIR, `process_${fileKey}.json`);

    await fs.mkdir(TARGETS_DIR, { recursive: true });

    const content = JSON.stringify([
        {
            targets: [`${ip}:${port}`],
            labels: {
                process_names: processNames || '',
                env_name: envName,
                job: 'process'
            }
        }
    ], null, 2);

    await fs.writeFile(file, content, 'utf8');
    return file;
}

/**
 * 读取已有 targets 文件的 labels（不存在或解析失败时返回空对象）。
 * 供「同步采集目标」保留 process_names 等采集侧已有取值。
 */
async function readTarget(ip, kind = 'node') {
    const file = path.join(TARGETS_DIR, `${kind}_${ipToFileKey(ip)}.json`);
    try {
        const parsed = JSON.parse(await fs.readFile(file, 'utf8'));
        return parsed?.[0]?.labels || {};
    } catch {
        return {};
    }
}

/**
 * 删除指定 IP 的所有 targets 文件
 */
async function deleteTarget(ip) {
    const fileKey = ipToFileKey(ip);
    const files = [
        path.join(TARGETS_DIR, `node_${fileKey}.json`),
        path.join(TARGETS_DIR, `process_${fileKey}.json`)
    ];

    await Promise.allSettled(
        files.map(f => fs.unlink(f).catch(() => {}))
    );
}

/**
 * 触发 Prometheus 重新加载配置
 */
async function reloadPrometheus() {
    try {
        const res = await fetch(`${datasource.url()}/-/reload`, {
            method: 'POST'
        });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
        return true;
    } catch (err) {
        // reload 失败不影响主流程（Prometheus 每 30s 自动检测文件变化）
        console.warn(`[targets] Prometheus reload 失败: ${err.message}，将在下次自动检测时生效`);
        return false;
    }
}

/**
 * 获取 Prometheus TSDB 实时状态
 */
async function getTsdbStats() {
    try {
        const res = await fetch(`${datasource.url()}/api/v1/status/tsdb`);
        const data = await res.json();
        if (data.status === 'success') {
            return data.data.headStats;
        }
    } catch (err) {
        console.warn(`[targets] 获取 TSDB 状态失败: ${err.message}`);
    }
    return null;
}

/**
 * 获取 Prometheus 自身的 CPU 和内存占用
 */
async function getPrometheusResourceUsage() {
    try {
        const PROMETHEUS_URL = datasource.url();
        // 通过 Prometheus 的 /metrics 接口查找 process_resident_memory_bytes 和 process_cpu_seconds_total
        const res = await fetch(`${PROMETHEUS_URL}/api/v1/query?query=process_resident_memory_bytes{job="prometheus"}`);
        const data = await res.json();
        let memBytes = 0;
        if (data.status === 'success' && data.data.result.length > 0) {
            memBytes = parseFloat(data.data.result[0].value[1]);
        }

        const cpuRes = await fetch(`${PROMETHEUS_URL}/api/v1/query?query=rate(process_cpu_seconds_total{job="prometheus"}[5m])`);
        const cpuData = await cpuRes.json();
        let cpuPercent = 0;
        if (cpuData.status === 'success' && cpuData.data.result.length > 0) {
            cpuPercent = parseFloat(cpuData.data.result[0].value[1]) * 100;
        }

        return {
            memoryMB: Math.round(memBytes / 1024 / 1024),
            cpuPercent: cpuPercent.toFixed(1),
            memoryGB: (memBytes / 1024 / 1024 / 1024).toFixed(1),
        };
    } catch (err) {
        console.warn(`[targets] 获取 Prometheus 资源占用失败: ${err.message}`);
        return { memoryMB: 0, cpuPercent: '0', memoryGB: '0' };
    }
}

/**
 * 计算监控容量
 * @param {object} db - 数据库查询函数 { query, getAll }
 * @returns {object} 容量信息
 */
async function getCapacity(db) {
    let avgSeriesPerEnv = DEFAULT_SERIES_PER_ENV;

    // 查询已启用监控的环境及其预估 series 数
    try {
        const envs = await db.query(
            'SELECT id, cluster_ip, series_estimate FROM env_info WHERE monitor_enabled = 1'
        );

        if (envs.length > 0) {
            // 用已知的 series_estimate 计算平均值
            const estimates = envs.filter(e => e.series_estimate);
            if (estimates.length > 0) {
                avgSeriesPerEnv = estimates.reduce((sum, e) => sum + e.series_estimate, 0) / estimates.length;
            } else {
                // 无预估数据，从 TSDB 反推
                const tsdbStats = await getTsdbStats();
                if (tsdbStats && tsdbStats.numSeries > 0) {
                    avgSeriesPerEnv = Math.round(tsdbStats.numSeries / envs.length);
                    // 回写预估 series 数到数据库
                    for (const env of envs) {
                        db.query(
                            'UPDATE env_info SET series_estimate = ? WHERE id = ?',
                            [Math.round(avgSeriesPerEnv), env.id]
                        ).catch(() => {});
                    }
                }
            }
        }

        const maxEnvs = Math.floor(MAX_MEMORY / (avgSeriesPerEnv * MEM_PER_SERIES));
        const safeMax = Math.floor(maxEnvs * SAFE_FACTOR);
        const enabledCount = (await db.query(
            'SELECT COUNT(*) as cnt FROM env_info WHERE monitor_enabled = 1'
        ))[0]?.cnt || 0;

        const tsdbStats = await getTsdbStats();

        return {
            used: enabledCount,
            max: safeMax,
            remaining: Math.max(0, safeMax - enabledCount),
            currentSeries: tsdbStats?.numSeries || 0,
            avgSeriesPerEnv: Math.round(avgSeriesPerEnv),
        };
    } catch (err) {
        console.error(`[targets] getCapacity 失败: ${err.message}`);
        return {
            used: 0,
            max: Math.floor(MAX_MEMORY / (DEFAULT_SERIES_PER_ENV * MEM_PER_SERIES) * SAFE_FACTOR),
            remaining: -1,
            currentSeries: 0,
            avgSeriesPerEnv: DEFAULT_SERIES_PER_ENV,
        };
    }
}

module.exports = {
    writeNodeTarget,
    writeProcessTarget,
    readTarget,
    deleteTarget,
    reloadPrometheus,
    getTsdbStats,
    getPrometheusResourceUsage,
    getCapacity,
    ipToFileKey,
    TARGETS_DIR,
};