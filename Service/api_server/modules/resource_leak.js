/**
 * 资源泄露检测模块（纯 JS 实现，基于本地 Prometheus）
 * 支持数据库持久化和定时任务
 */

const productScope = require('../../dfx_platform/inspection_product_scope');
const { nodesOf, portsOf } = require('./platform-monitor/env-nodes');
const { hardwareProductOf } = require('./hardware-product');
const regression = require('regression');
const logger = require('../../utils/logger');
const log = logger.createLogger('resource-leak');
const hardwareDb = require('../../export_service/hardware_db');
const alert = require('../../export_service/alert');

const datasource = require('./platform-monitor/datasource');

const EXCLUDE_PROCESSES = new Set([
    'kworker/', 'kworker%', 'ksoftirqd/', 'smbd', 'pmxcfs',
    'kworker', 'ksoftirqd', 'migration', 'rcu', 'watchdog',
    'kswapd', 'ksm', 'crypto', 'bioset'
]);

function isExcluded(name) {
    if (EXCLUDE_PROCESSES.has(name)) return true;
    for (const ex of EXCLUDE_PROCESSES) {
        if (name.includes(ex)) return true;
    }
    return false;
}

// 归一化节点 IP 列表：兼容数组与逗号分隔字符串两种输入
// 背景：hardware_db.getClusterNodeIps 返回 join(',') 后的字符串，
//       但本模块历史契约是数组，直接 for...of 字符串会按字符迭代导致 Prometheus 查询无数据
function normalizeIpList(nodeIps) {
    if (Array.isArray(nodeIps)) {
        return nodeIps.map(s => String(s).trim()).filter(Boolean);
    }
    if (typeof nodeIps === 'string') {
        return nodeIps.split(',').map(s => s.trim()).filter(Boolean);
    }
    return [];
}

async function queryPrometheus(query, start, end, step = 3600) {
    const params = new URLSearchParams({ query, start: start.toString(), end: end.toString(), step: step.toString() });
    try {
        const res = await fetch(`${datasource.url()}/api/v1/query_range?${params}`, { signal: AbortSignal.timeout(30000) });
        const data = await res.json();
        if (data.status === 'success') return data.data?.result || [];
        log.warn(`[资源泄露] Prometheus查询失败 status=${data.status}: ${query}`);
        return [];
    } catch (e) {
        log.warn(`[资源泄露] Prometheus查询失败: ${e.message}`);
        return [];
    }
}

async function queryInstant(query) {
    try {
        const res = await fetch(`${datasource.url()}/api/v1/query?query=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(30000) });
        const data = await res.json();
        if (data.status === 'success') return data.data?.result || [];
        return [];
    } catch (e) {
        return [];
    }
}

function analyzeLeak(values, startTs, endTs, monType = 'memory', ratioSeries = null) {
    if (!values || values.length === 0) return { isLeak: false, r2: 0, n: 0, analysis: '' };
    if ((endTs - startTs) <= 3600 * 12) return { isLeak: false, r2: 0, n: 0, analysis: '' };
    const newList = values.filter((v, i) => i === 0 || v !== values[i - 1]);
    if (newList.length <= 20) return { isLeak: false, r2: 0, n: 0, analysis: '' };

    const R_THRESHOLD = 0.8;
    // 最小意义泄露门槛（中等严格）：三个任一满足即认为有价值
    const isHandle = monType === 'file_handle';
    const MIN_ANNUAL_RISE = 0.5;                       // 年化相对涨幅 ≥ 50%
    const MIN_DAILY_RISE = isHandle
        ? 50                                         // 句柄：每日新增 ≥ 50 个 fd
        : 5 * 1024 * 1024;                          // 内存：每日绝对涨幅 ≥ 5MB
    const MIN_TOTAL_RISE = 0.05;                      // 全程相对涨幅 ≥ 5%
    const totalSpanSec = Math.max(1, endTs - startTs);
    const dailyUnit = isHandle ? '个' : 'MB';
    const fmtDaily = v => isHandle ? Math.round(v).toString() : (v / 1024 / 1024).toFixed(2);
    // 句柄距撞上限阈值（90 天内会撞 RLIMIT_NOFILE 即认为严重泄露，比内存更严格）
    // 上限来源：优先用 namedprocess_namegroup_worst_fd_ratio 时序回归（每进程自己的 RLIMIT_NOFILE，容器/裸机自适应）；
    // 缺失时回退硬编码 1024（宿主机典型值，偏保守）
    const HANDLE_HARD_LIMIT_FALLBACK = 1024;
    const HANDLE_DAYS_TO_LIMIT = 90;

    // 计算幂级/时间换算派生指标：slope 为每池化样本增量，换算成每日/每年绝对涨幅与相对涨幅
    const deriveRise = (slope, meanY, divisor) => {
        if (!(meanY > 0)) return { dailyRise: 0, annualRise: 0, totalRise: 0 };
        const secPerSample = (divisor * totalSpanSec) / newList.length;
        const samplesPerDay = 86400 / secPerSample;
        const dailyRise = slope * samplesPerDay;
        const annualRise = dailyRise * 365 / meanY;
        return { dailyRise, annualRise, totalRise: 0 };
    };

    // 句柄专属：对 worst_fd_ratio 时序做线性回归，预测距撞 ratio=1.0 的天数
    // ratio 时序按时间戳对齐 values 时序（用相同时间窗 + 同步采样），meanY/currentRatio 取末值
    let ratioDailySlope = 0, ratioCurrent = 0;
    if (isHandle && ratioSeries && ratioSeries.length > 20) {
        try {
            const rData = ratioSeries.map((v, i) => [i, v]);
            const r = regression.linear(rData);
            const slope = r.equation[0];
            const samplesPerDay = (ratioSeries.length / totalSpanSec) * 86400;
            ratioDailySlope = slope * samplesPerDay;
            ratioCurrent = ratioSeries[ratioSeries.length - 1];
        } catch (e) { /* ignore */ }
    }

    let bestR2 = 0, bestN = 0, bestData = null, bestMetrics = null;
    let n = 0;
    while (true) {
        const divisor = Math.pow(2, n);
        const remainder = newList.length % divisor;
        let padded = [...newList];
        if (remainder !== 0) {
            padded = [...newList, ...Array(divisor - remainder).fill(newList[newList.length - 1])];
        }
        const minValues = [];
        for (let i = 0; i < padded.length; i += divisor) {
            minValues.push(Math.min(...padded.slice(i, i + divisor)));
        }
        if (minValues.length < 20) break;
        const data = minValues.map((v, i) => [i, v]);
        const result = regression.linear(data);
        const slope = result.equation[0];
        const meanY = data.reduce((s, r) => s + r[1], 0) / data.length;
        const totalRise = meanY > 0 ? (data[data.length - 1][1] - data[0][1]) / meanY : 0;
        const { dailyRise, annualRise } = deriveRise(slope, meanY, divisor);
        const metrics = { slope, dailyRise, annualRise, totalRise };
        if (result.r2 > bestR2) {
            bestR2 = result.r2;
            bestN = n;
            bestData = data;
            bestMetrics = metrics;
        }
        // 必须单调上升 + 拟合好，且满足最小意义泄露之一（OR，防漏报）
        // 句柄特殊：另加 daysToLimit —— 优先用 worst_fd_ratio 回归预测（自适应每进程的真实 RLIMIT_NOFILE），
        // 缺失时回退 (HANDLE_HARD_LIMIT_FALLBACK - currentVal) / dailyRise
        const currentVal = data[data.length - 1][1];
        let daysToLimit = Infinity;
        if (isHandle) {
            if (ratioCurrent >= 1) {
                // ratio 已撞顶（或被截顶），认为是严重泄露
                daysToLimit = 0;
            } else if (ratioDailySlope > 0 && ratioCurrent > 0) {
                daysToLimit = (1 - ratioCurrent) / ratioDailySlope;
            } else if (dailyRise > 0 && currentVal < HANDLE_HARD_LIMIT_FALLBACK) {
                // 回退：无 ratio 时序时用硬编码 1024
                daysToLimit = (HANDLE_HARD_LIMIT_FALLBACK - currentVal) / dailyRise;
            }
        }
        const passMinRise = annualRise >= MIN_ANNUAL_RISE
            || dailyRise >= MIN_DAILY_RISE
            || totalRise >= MIN_TOTAL_RISE
            || (isHandle && daysToLimit <= HANDLE_DAYS_TO_LIMIT);
        if (result.r2 >= R_THRESHOLD && slope > 0 && passMinRise) {
            const days = totalSpanSec / (3600 * 24);
            const handleSeg = isHandle && isFinite(daysToLimit)
                ? `, 距撞RLIMIT_NOFILE=${daysToLimit.toFixed(1)}天(<=${HANDLE_DAYS_TO_LIMIT}天)`
                : '';
            const analysis = `r=${result.r2.toFixed(3)}, slope=${slope.toFixed(0)}/样本, 年化涨幅=${(annualRise * 100).toFixed(0)}%, 每日涨幅=${fmtDaily(dailyRise)}${dailyUnit}, 全程涨幅=${(totalRise * 100).toFixed(1)}%, 数据点=${values.length}, 天数=${days.toFixed(1)}天${handleSeg}`;
            return { isLeak: true, r2: result.r2, slope, dailyRise, annualRise, totalRise, daysToLimit: isHandle ? daysToLimit : undefined, n, analysis, isHandle };
        }
        n++;
        if (Math.pow(2, n) > values.length) break;
    }
    // No level reached thresholds: return best r² found, mark not leak
    if (bestR2 > 0 && bestData) {
        const days = totalSpanSec / (3600 * 24);
        const analysis = `r=${bestR2.toFixed(3)}, slope=${bestMetrics.slope.toFixed(0)}/样本, 年化涨幅=${(bestMetrics.annualRise * 100).toFixed(0)}%, 每日涨幅=${fmtDaily(bestMetrics.dailyRise)}${dailyUnit}, 全程涨幅=${(bestMetrics.totalRise * 100).toFixed(1)}%, 数据点=${values.length}, 天数=${days.toFixed(1)}天`;
        return { isLeak: false, r2: bestR2, slope: bestMetrics.slope, dailyRise: bestMetrics.dailyRise, annualRise: bestMetrics.annualRise, totalRise: bestMetrics.totalRise, n: bestN, analysis, isHandle };
    }
    return { isLeak: false, r2: 0, n: 0, analysis: '' };
}

async function getProcessList(nodeIp, processPort = 9256) {
    const memResults = await queryInstant(`namedprocess_namegroup_memory_bytes{instance="${nodeIp}:${processPort}"}`);
    const handleResults = await queryInstant(`namedprocess_namegroup_open_filedesc{instance="${nodeIp}:${processPort}"}`);
    const allResults = [...memResults, ...handleResults];
    const processNames = new Set();
    for (const item of allResults) {
        const groupname = item.metric?.groupname || '';
        const baseName = groupname.split('/').pop().split('#')[0];
        if (!groupname || !baseName) continue;
        if (isExcluded(baseName)) continue;
        processNames.add(groupname);
    }
    return Array.from(processNames);
}

async function getAllPrometheusProcesses() {
    // 进程采集器端口按产品不同：HCI 9256、SCP 9255、ACG 9257。
    const results = await queryInstant(`count by (groupname) (namedprocess_namegroup_memory_bytes{instance=~".+:925[567]", memtype="proportionalResident"})`);
    const names = new Set();
    for (const item of results) {
        const groupname = item.metric?.groupname || '';
        if (!groupname) continue;
        const baseName = groupname.split('/').pop().split('#')[0];
        if (isExcluded(baseName)) continue;
        names.add(groupname);
    }
    return Array.from(names).sort();
}

async function getMetricSeries(nodeIp, monType, processName, startTs, endTs, processPort = 9256) {
    const step = Math.max(20, Math.floor((endTs - startTs) / 86400 / 2 * 20));
    let query;
    if (monType === 'memory') {
        query = `namedprocess_namegroup_memory_bytes{instance="${nodeIp}:${processPort}", groupname="${processName}", memtype="proportionalResident"}`;
    } else if (monType === 'fd_ratio') {
        query = `namedprocess_namegroup_worst_fd_ratio{instance="${nodeIp}:${processPort}", groupname="${processName}"}`;
    } else {
        query = `namedprocess_namegroup_open_filedesc{instance="${nodeIp}:${processPort}", groupname="${processName}"}`;
    }
    const results = await queryPrometheus(query, startTs, endTs, step);
    if (!results || results.length === 0) return null;

    const allPoints = {};
    for (const item of results) {
        for (const [ts, val] of item.values || []) {
            const t = parseFloat(ts);
            const v = parseFloat(val);
            if (!allPoints[t] || v > allPoints[t]) allPoints[t] = v;
        }
    }
    const sorted = Object.keys(allPoints).map(Number).sort((a, b) => a - b);
    if (sorted.length < 2) return null;
    const values = sorted.map(t => allPoints[t]);
    return { values, start: sorted[0], end: sorted[sorted.length - 1] };
}

async function checkNode(nodeIp, startTs, endTs, processPort = 9256) {
    const result = { node_ip: nodeIp, status: 'normal', all_processes: [], memory_leaks: [], handle_leaks: [] };
    const processes = await getProcessList(nodeIp, processPort);
    if (processes.length === 0) {
        result.status = 'no_data';
        return result;
    }

    for (const proc of processes) {
        const memSeries = await getMetricSeries(nodeIp, 'memory', proc, startTs, endTs, processPort);
        if (memSeries) {
            const { isLeak, r2, slope, dailyRise, annualRise, totalRise, n, analysis } = analyzeLeak(memSeries.values, memSeries.start, memSeries.end, 'memory');
            const r2Val = Math.round(r2 * 1000) / 1000;
            result.all_processes.push({ process: proc, base: proc, type: 'memory', r_value: r2Val, is_leak: isLeak, slope, daily_rise: dailyRise, annual_rise: annualRise, total_rise: totalRise, analysis });
            if (isLeak) result.memory_leaks.push({ process: proc, base: proc, r_value: r2Val, n_value: n, daily_rise: dailyRise, annual_rise: annualRise, total_rise: totalRise, analysis });
        }

        const handleSeries = await getMetricSeries(nodeIp, 'file_handle', proc, startTs, endTs, processPort);
        if (handleSeries) {
            // 额外拉 worst_fd_ratio 时序，用于按每进程真实 RLIMIT_NOFILE 预测 daysToLimit
            const ratioSeries = await getMetricSeries(nodeIp, 'fd_ratio', proc, startTs, endTs, processPort);
            const ratioValues = ratioSeries ? ratioSeries.values : null;
            const { isLeak, r2, slope, dailyRise, annualRise, totalRise, daysToLimit, n, analysis } = analyzeLeak(handleSeries.values, handleSeries.start, handleSeries.end, 'file_handle', ratioValues);
            const r2Val = Math.round(r2 * 1000) / 1000;
            result.all_processes.push({ process: proc, base: proc, type: 'file_handle', r_value: r2Val, is_leak: isLeak, slope, daily_rise: dailyRise, annual_rise: annualRise, total_rise: totalRise, days_to_limit: daysToLimit, analysis });
            if (isLeak) result.handle_leaks.push({ process: proc, base: proc, r_value: r2Val, n_value: n, daily_rise: dailyRise, annual_rise: annualRise, total_rise: totalRise, days_to_limit: daysToLimit, analysis });
        }
    }

    if (result.memory_leaks.length > 0 || result.handle_leaks.length > 0) {
        result.status = 'leak';
    }
    return result;
}

async function checkResourceLeaks(nodeIps, clusterIp, days = 7, processPort = 9256) {
    const ipList = normalizeIpList(nodeIps);
    const endTs = Date.now() / 1000;
    const startTs = endTs - days * 24 * 3600;
    const startStr = new Date(startTs * 1000).toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-').slice(0, 19);
    const endStr = new Date(endTs * 1000).toLocaleString('zh-CN', { hour12: false }).replace(/\//g, '-').slice(0, 19);
    const timeRange = `${startStr}/${endStr}`;
    // 保留检测时刻的具体 UTC 时间窗口，供前端 Grafana 链接跳转固定时间段（而非相对 now-Xd）
    const fromTs = new Date(startTs * 1000).toISOString();
    const toTs = new Date(endTs * 1000).toISOString();

    const summary = { total: ipList.length, normal: 0, leak: 0, no_data: 0, error: 0 };
    const nodes = [];

    for (const nodeIp of ipList) {
        try {
            const nodeResult = await checkNode(nodeIp, startTs, endTs, processPort);
            nodes.push(nodeResult);
            summary[nodeResult.status] = (summary[nodeResult.status] || 0) + 1;
        } catch (e) {
            log.warn(`[资源泄露] 节点 ${nodeIp} 检测异常: ${e.message}`);
            nodes.push({ node_ip: nodeIp, status: 'error', memory_leaks: [], handle_leaks: [], error: e.message });
            summary.error++;
        }
    }

    return { cluster_ip: clusterIp, time_range: timeRange, days, from_ts: fromTs, to_ts: toTs, nodes, summary };
}

// ==================== 数据库 ====================

let opsDbPool = null;
let hwDbPool = null;

async function setLeakRunning(clusterIp) {
    if (!opsDbPool) return;
    try {
        await opsDbPool.query('INSERT IGNORE INTO resource_leak_running (cluster_ip) VALUES (?)', [clusterIp]);
    } catch (e) {
        log.warn('[资源泄露] 写入 running 失败: ' + e.message);
    }
}

async function clearLeakRunning(clusterIp) {
    if (!opsDbPool) return;
    try {
        await opsDbPool.query('DELETE FROM resource_leak_running WHERE cluster_ip = ?', [clusterIp]);
    } catch (e) {
        log.warn('[资源泄露] 清除 running 失败: ' + e.message);
    }
}

async function clearLeakRunningAll() {
    if (!opsDbPool) return;
    try {
        await opsDbPool.query('DELETE FROM resource_leak_running');
    } catch (e) {
        log.warn('[资源泄露] 清空 running 失败: ' + e.message);
    }
}

async function isLeakRunning(clusterIp) {
    if (!opsDbPool) return false;
    try {
        const [rows] = await opsDbPool.query(`SELECT 1 FROM ${productScope.rows('resource_leak_running')} WHERE cluster_ip = ? LIMIT 1`, [clusterIp]);
        return rows.length > 0;
    } catch (e) {
        return false;
    }
}

async function saveLeakResult(clusterIp, data, runType = 0, days = 7) {
    if (!opsDbPool) return;
    const { summary } = data;
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const runAt = `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    try {
        await opsDbPool.query(
            `INSERT INTO resource_leak_result (cluster_ip, run_at, run_type, days, result_json, summary_normal, summary_leak, summary_no_data, summary_error)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [clusterIp, runAt, runType, days, JSON.stringify(data),
             summary.normal || 0, summary.leak || 0, summary.no_data || 0, summary.error || 0]
        );
        log.info(`[资源泄露] 保存结果 cluster=${clusterIp} type=${runType} days=${days}`);
    } catch (e) {
        log.error(`[资源泄露] 保存结果失败: ${e.message}`);
    }
}

async function getLatestResult(clusterIp) {
    if (!opsDbPool) return null;
    try {
        const [rows] = await opsDbPool.query(
            `SELECT id, cluster_ip, run_at, DATE_FORMAT(run_at, '%Y-%m-%d %H:%i:%s') as run_at_str,
                    run_type, days, result_json, summary_normal, summary_leak, summary_no_data, summary_error
             FROM ${productScope.rows('resource_leak_result')} WHERE cluster_ip = ? ORDER BY run_at DESC LIMIT 1`, [clusterIp]
        );
        if (rows.length > 0) {
            const r = rows[0];
            return {
                id: r.id, cluster_ip: r.cluster_ip, run_at: r.run_at_str,
                run_type: r.run_type, days: r.days,
                data: JSON.parse(r.result_json || '{}'),
                summary: {
                    total: r.summary_normal + r.summary_leak + r.summary_no_data + r.summary_error,
                    normal: r.summary_normal, leak: r.summary_leak,
                    no_data: r.summary_no_data, error: r.summary_error
                }
            };
        }
    } catch (e) {
        log.error(`[资源泄露] 获取最新结果失败: ${e.message}`);
    }
    return null;
}

async function getAllLatestResults() {
    if (!opsDbPool) return [];
    try {
        const [rows] = await opsDbPool.query(
            `SELECT r.id, r.cluster_ip, DATE_FORMAT(r.run_at, '%Y-%m-%d %H:%i:%s') as run_at_str,
                    r.run_type, r.days, r.result_json, r.summary_normal, r.summary_leak,
                    r.summary_no_data, r.summary_error
             FROM ${productScope.rows('resource_leak_result', 'r')}
             INNER JOIN (SELECT cluster_ip, MAX(run_at) as max_run_at FROM ${productScope.rows('resource_leak_result')} GROUP BY cluster_ip) t
             ON r.cluster_ip = t.cluster_ip AND r.run_at = t.max_run_at`
        );
        return rows.map(r => {
            const runAtStr = r.run_at_str;
            return {
                id: r.id, cluster_ip: r.cluster_ip, run_at: runAtStr,
                run_type: r.run_type, days: r.days,
                data: JSON.parse(r.result_json || '{}'),
                summary: {
                    total: r.summary_normal + r.summary_leak + r.summary_no_data + r.summary_error,
                    normal: r.summary_normal, leak: r.summary_leak,
                    no_data: r.summary_no_data, error: r.summary_error
                }
            };
        });
    } catch (e) {
        log.error(`[资源泄露] 获取所有最新结果失败: ${e.message}`);
        return [];
    }
}

/**
 * 环境在本平台的监控配置：硬件库没有 ACG 记录时，节点以 env_info 为准；
 * 进程采集器端口统一取 config/products.yaml 的 exporter_ports（HCI 9256、SCP 9255、ACG 9257）。
 */
async function envMonitorInfo(clusterIp) {
    if (!opsDbPool || !clusterIp) return null;
    try {
        const [rows] = await opsDbPool.query(
            'SELECT monitor_nodes, node_ips, platform_product_code FROM env_info WHERE cluster_ip = ? LIMIT 1', [clusterIp]);
        const row = rows[0];
        if (!row) return null;
        const product = await hardwareProductOf(clusterIp, row.platform_product_code);
        return {
            nodes: nodesOf(row.monitor_nodes, row.node_ips, ''),
            processPort: portsOf(product).process,
        };
    } catch (e) {
        log.warn(`[资源泄露] 读取环境 ${clusterIp} 监控配置失败: ${e.message}`);
        return null;
    }
}

async function getClusterNodeIps(clusterIp) {
    try {
        const joined = await hardwareDb.getClusterNodeIps(clusterIp);
        if (normalizeIpList(joined).length) return joined;
    } catch (e) {
        log.error(`[资源泄露] 获取集群节点失败 ${clusterIp}: ${e.message}`);
    }
    const info = await envMonitorInfo(clusterIp);
    return info ? info.nodes.join(',') : [];
}

/**
 * 获取某节点在 Prometheus 中的实际进程数
 */
/**
 * 解析节点所属环境的进程采集器端口（HCI 9256、SCP 9255、ACG 9257），未匹配到环境时回退 9256。
 */
async function resolveProcessPortForNode(nodeIp) {
    if (!opsDbPool) return 9256;
    try {
        const [rows] = await opsDbPool.query(
            `SELECT cluster_ip, monitor_nodes, node_ips, collect_ips, platform_product_code FROM ${productScope.rows('env_info')}`);
        const matched = rows.find(r => nodesOf(r.monitor_nodes, r.node_ips, r.collect_ips).includes(nodeIp));
        if (!matched) return 9256;
        const product = await hardwareProductOf(matched.cluster_ip, matched.platform_product_code);
        return portsOf(product).process;
    } catch (e) {
        log.warn(`[资源泄露] 按节点解析进程采集端口失败 ${nodeIp}: ${e.message}`);
        return 9256;
    }
}

async function getNodeProcessCount(nodeIp, processPort = null) {
    const port = processPort || await resolveProcessPortForNode(nodeIp);
    try {
        const [mem, handle] = await Promise.all([
            queryInstant(`count by (groupname) (namedprocess_namegroup_memory_bytes{instance="${nodeIp}:${port}", memtype="proportionalResident"})`),
            queryInstant(`count by (groupname) (namedprocess_namegroup_open_filedesc{instance="${nodeIp}:${port}"})`)
        ]);
        const memCount = mem.length > 0 ? mem.length : 0;
        const handleCount = handle.length > 0 ? handle.length : 0;
        return Math.max(memCount, handleCount);
    } catch (e) {
        return 0;
    }
}

// 收集检测结果中所有泄露进程（去重），并过滤掉已在排除表/已知标注表中登记过的进程
// 标注语义参照 resource_leak_excluded_processes：is_known=1 表示「已知泄露/排查中」，
// 有记录（无论 known 还是 excluded）都视为用户已标注，不再重复通知；
// 未标注的泄露进程，用户没有干预就一直通知。
async function getUnnotifiedLeakProcesses(clusterIp, data) {
    if (!data || !data.nodes || data.nodes.length === 0) return [];

    const leakProcs = new Set();
    for (const node of data.nodes) {
        if (node.status !== 'leak') continue;
        for (const l of node.memory_leaks || []) leakProcs.add(l.process);
        for (const l of node.handle_leaks || []) leakProcs.add(l.process);
    }
    if (leakProcs.size === 0) return [];

    // 查该环境涉及的「已标注进程」（精确匹配 process_pattern）
    let annotated = new Set();
    if (opsDbPool) {
        try {
            const [rows] = await opsDbPool.query(
                'SELECT process_pattern FROM resource_leak_excluded_processes'
            );
            for (const r of rows) annotated.add(r.process_pattern);
        } catch (e) {
            log.warn(`[资源泄露] 查询已标注进程失败: ${e.message}`);
        }
    }

    return [...leakProcs].filter(p => !annotated.has(p));
}

/**
 * 泄露检测完成后给环境维护人发 DIM 通知（私聊）
 * 只在存在「未标注」的泄露进程时才通知；已标注（已知/排查中）的不重复打扰
 */
async function notifyLeakToMaintainer(clusterIp, data) {
    try {
        const alertConfig = alert.loadAlertConfig();
        if (!alertConfig.enabled) {
            log.info(`[资源泄露] 告警功能未启用，跳过通知`);
            return;
        }
        const leakModuleConfig = alertConfig.modules?.resource_leak || {};
        if (leakModuleConfig.enabled === false) {
            log.info(`[资源泄露] 该模块通知未启用，跳过通知`);
            return;
        }

        const unnotified = await getUnnotifiedLeakProcesses(clusterIp, data);
        if (unnotified.length === 0) {
            log.info(`[资源泄露] 环境 ${clusterIp} 无未标注泄露，或均已标注，跳过通知`);
            return;
        }

        // 沿用巡检/采集的做法：先查环境是否启用自动通知
        let notifyEnabled = false;
        if (opsDbPool) {
            try {
                const [envRows] = await opsDbPool.query(
                    `SELECT notify_enabled FROM ${productScope.rows('env_info')} WHERE cluster_ip = ?`,
                    [clusterIp]
                );
                notifyEnabled = !!(envRows.length && envRows[0].notify_enabled);
            } catch (e) {
                log.warn(`[资源泄露] 查询环境通知开关失败: ${e.message}`);
            }
        }
        if (!notifyEnabled) {
            log.info(`[资源泄露] 环境 ${clusterIp} 未启用自动通知，跳过`);
            return;
        }

        // 获取环境维护人（姓名+工号 拼接串，与巡检模块一致）
        const clusterInfo = await hardwareDb.getClusterInfo(clusterIp);
        const maintainerName = clusterInfo?.user_info || null;
        if (!maintainerName) {
            log.warn(`[资源泄露] 环境 ${clusterIp} 未找到维护人，跳过通知`);
            return;
        }

        // 在通知频道中按姓名搜索维护人工号
        const notifyChannelId = leakModuleConfig.notify_channel
            || alertConfig.modules?.inspection?.notify_channel
            || alertConfig.default_channel || '';
        let maintainerUsername = null;
        if (notifyChannelId) {
            try {
                const dim = new alert.DimAlert();
                const userInfo = await dim.searchUserInChannel(maintainerName, notifyChannelId);
                if (userInfo) {
                    maintainerUsername = userInfo.username;
                    log.info(`[资源泄露] 找到维护人 ${maintainerName} -> 工号: ${maintainerUsername}`);
                }
            } catch (err) {
                log.error(`[资源泄露] 搜索维护人工号失败:`, err.message);
            }
        }
        if (!maintainerUsername) {
            log.warn(`[资源泄露] 环境 ${clusterIp} 未找到维护人工号，跳过通知`);
            return;
        }

        const leakList = unnotified.map(p => `- ${p}`).join('\n');
        const message = `### ⚠️ 环境资源泄露告警

**环境IP**: ${clusterIp}
**泄露进程（未标注）**:
${leakList}

请及时排查；若确认为已知问题，可在资源泄露页标记为「已知/排除」以避免重复通知。`;

        const dim = new alert.DimAlert();
        await dim.sendToUser(maintainerUsername, message);
        log.info(`[资源泄露] 环境 ${clusterIp} 通知维护人成功: ${maintainerUsername}`);
    } catch (err) {
        log.error(`[资源泄露] 环境 ${clusterIp} 通知发送失败:`, err.message);
    }
}

async function runLeakDetection(nodeIps, clusterIp, days = 7, runType = 0) {
    const ipList = normalizeIpList(nodeIps);
    // 进程采集器端口按产品取（HCI 9256、SCP 9255、ACG 9257），取不到时保持生产的 9256。
    const processPort = (await envMonitorInfo(clusterIp))?.processPort || 9256;
    log.info(`[资源泄露] 开始检测 cluster=${clusterIp} nodes=${ipList.length} days=${days} type=${runType} port=${processPort}`);
    try {
        await setLeakRunning(clusterIp);
        const data = await checkResourceLeaks(ipList, clusterIp, days, processPort);
        await saveLeakResult(clusterIp, data, runType, days);
        // 检测完成后若发现未标注的泄露，通知环境维护人（定时/手动都通知）
        await notifyLeakToMaintainer(clusterIp, data);
        return data;
    } catch (e) {
        log.error(`[资源泄露] 检测失败 cluster=${clusterIp}: ${e.message}`);
        throw e;
    } finally {
        await clearLeakRunning(clusterIp);
    }
}

function init(pool, hwPool) {
    opsDbPool = pool;
    hwDbPool = hwPool;
    clearLeakRunningAll().catch(() => {});
    log.info('[资源泄露] 模块初始化完成');
    return {
        getLatestResult,
        getAllLatestResults,
        runLeakDetection,
        isLeakRunning,
        getClusterNodeIps,
        getNodeProcessCount,
        getExcludedProcesses,
        addExcludedProcess,
        removeExcludedProcess,
        clearExcludedProcesses,
        getKnownAnnotations,
        addKnownAnnotation,
        updateKnownAnnotation,
        removeKnownAnnotation,
        getAllPrometheusProcesses
    };
}

async function getExcludedProcesses() {
    if (!opsDbPool) return [];
    try {
        const [rows] = await opsDbPool.query(
            'SELECT process_pattern, reason, is_known, td_id, excluded_at, updated_at FROM resource_leak_excluded_processes ORDER BY excluded_at DESC'
        );
        return rows.map(r => ({
            pattern: r.process_pattern,
            reason: r.reason || '',
            is_known: !!r.is_known,
            td_id: r.td_id || '',
            excluded_at: r.excluded_at,
            updated_at: r.updated_at
        }));
    } catch (e) {
        log.error(`[资源泄露] 获取排除进程失败: ${e.message}`);
        return [];
    }
}

// 「已知标注」CRUD：is_known=1 的行
async function getKnownAnnotations() {
    if (!opsDbPool) return [];
    try {
        const [rows] = await opsDbPool.query(
            `SELECT process_pattern, reason, td_id, updated_at
             FROM resource_leak_excluded_processes
             WHERE is_known = 1
             ORDER BY updated_at DESC`
        );
        return rows.map(r => ({
            pattern: r.process_pattern,
            reason: r.reason || '',
            td_id: r.td_id || '',
            updated_at: r.updated_at
        }));
    } catch (e) {
        log.error(`[资源泄露] 获取已知标注失败: ${e.message}`);
        return [];
    }
}

async function addKnownAnnotation(pattern, reason = '', tdId = '') {
    if (!opsDbPool) return false;
    try {
        // INSERT ... ON DUPLICATE KEY UPDATE：若该 pattern 已存在（不管是排除还是已知），升级为已知并覆盖原因/TD
        await opsDbPool.query(
            `INSERT INTO resource_leak_excluded_processes (process_pattern, reason, td_id, is_known)
             VALUES (?, ?, ?, 1)
             ON DUPLICATE KEY UPDATE reason = VALUES(reason), td_id = VALUES(td_id), is_known = 1`,
            [pattern, reason, tdId]
        );
        return true;
    } catch (e) {
        log.error(`[资源泄露] 添加已知标注失败: ${e.message}`);
        return false;
    }
}

async function updateKnownAnnotation(pattern, reason = '', tdId = '') {
    if (!opsDbPool) return false;
    try {
        const [r] = await opsDbPool.query(
            `UPDATE resource_leak_excluded_processes
             SET reason = ?, td_id = ?, is_known = 1
             WHERE process_pattern = ?`,
            [reason, tdId, pattern]
        );
        return r.affectedRows > 0;
    } catch (e) {
        log.error(`[资源泄露] 更新已知标注失败: ${e.message}`);
        return false;
    }
}

async function removeKnownAnnotation(pattern) {
    if (!opsDbPool) return false;
    try {
        await opsDbPool.query('DELETE FROM resource_leak_excluded_processes WHERE process_pattern = ?', [pattern]);
        return true;
    } catch (e) {
        log.error(`[资源泄露] 删除已知标注失败: ${e.message}`);
        return false;
    }
}

async function addExcludedProcess(pattern, reason = '') {
    if (!opsDbPool) return false;
    try {
        await opsDbPool.query(
            'INSERT IGNORE INTO resource_leak_excluded_processes (process_pattern, reason, is_known) VALUES (?, ?, 0)',
            [pattern, reason]
        );
        return true;
    } catch (e) {
        log.error(`[资源泄露] 添加排除进程失败: ${e.message}`);
        return false;
    }
}

async function removeExcludedProcess(pattern) {
    if (!opsDbPool) return false;
    try {
        await opsDbPool.query('DELETE FROM resource_leak_excluded_processes WHERE process_pattern = ?', [pattern]);
        return true;
    } catch (e) {
        log.error(`[资源泄露] 删除排除进程失败: ${e.message}`);
        return false;
    }
}

async function clearExcludedProcesses() {
    if (!opsDbPool) return false;
    try {
        await opsDbPool.query('DELETE FROM resource_leak_excluded_processes');
        return true;
    } catch (e) {
        log.error(`[资源泄露] 清空排除进程失败: ${e.message}`);
        return false;
    }
}

module.exports = { init, checkResourceLeaks, getClusterNodeIps };