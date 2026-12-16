/**
 * 监控详情页面 - 多节点版本
 */

// 当前选中的节点
let monitorSelectedNode = null;
let monitorDetailEnv = null;
let monitorRefreshTimer = null;
let monitorEnabledMetrics = ['cpu', 'mem', 'disk'];
let monitorSelectedProcesses = [];  // 用户选择的进程列表
let monitorAllNodeIps = [];  // 所有节点 IP 列表
let monitorNodePort = 9100;  // node_exporter 端口（根据产品类型动态设置）
let monitorProcessPort = 9256;  // process_exporter 端口（根据产品类型动态设置）

// 格式化监控时长
function formatMonitorDuration(enabledAt) {
    if (!enabledAt) return '-';
    const start = new Date(enabledAt);
    const now = new Date();
    const diffMs = now - start;
    if (diffMs < 0) return '-';
    const days = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    if (days > 0) return `${days}天${hours}小时`;
    if (hours > 0) return `${hours}小时`;
    return '<1小时';
}

function initMonitorDetailPage() {
    const params = getPageParams('monitor-detail');
    const clusterIp = params.clusterIp;

    if (!clusterIp) {
        document.getElementById('monitor-detail-body').innerHTML =
            '<div class="empty"><dfx-state data-kind="empty" data-label="缺少环境IP"></dfx-state></div>';
        return;
    }

    loadMonitorDetail(clusterIp);

    // 每 30 秒自动刷新
    monitorRefreshTimer = setInterval(() => {
        if (monitorDetailEnv) loadMonitorMetrics(true);
    }, 30000);
}

function destroyMonitorDetailPage() {
    if (monitorRefreshTimer) {
        clearInterval(monitorRefreshTimer);
        monitorRefreshTimer = null;
    }
    monitorSelectedNode = null;
    monitorDetailEnv = null;
}

async function loadMonitorDetail(clusterIp) {
    const body = document.getElementById('monitor-detail-body');
    if (!body) return;

    body.innerHTML = '<div class="loading"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';

    try {
        // 并行查询状态和统计数据
        const [statusRes, statsRes] = await Promise.all([
            api.getMonitorStatus(clusterIp),
            fetch(`${API_BASE}/api/monitor/stats/${clusterIp}`).then(r => r.json()).catch(() => null)
        ]);

        if (statusRes.code !== 0) {
            body.innerHTML = `<div class="empty">${statusRes.msg}</div>`;
            return;
        }

        // 查询环境基本信息
        const [envRes, metricsRes] = await Promise.all([
            fetch(`${API_BASE}/api/envs`),
            api.getMonitorMetrics(clusterIp).catch(() => null)
        ]);
        const envList = (await envRes.json()).data || [];
        monitorDetailEnv = envList.find(e => e.cluster_ip === clusterIp);

        // 解析主机监控展示项配置
        if (metricsRes?.code === 0 && metricsRes.data?.enabled?.length > 0) {
            monitorEnabledMetrics = metricsRes.data.enabled.map(m => m.key);
        } else {
            monitorEnabledMetrics = ['cpu', 'mem', 'disk'];
        }
        // 记录后端下发的指标单位：unit 为 '' 表示无单位（load/tcp），不能回退成 %
        monitorMetricUnits = {};
        (metricsRes?.data?.all || []).forEach(m => { if (m && m.key) monitorMetricUnits[m.key] = m.unit; });

        if (!monitorDetailEnv) {
            body.innerHTML = '<div class="empty"><dfx-state data-kind="empty" data-label="环境不存在"></dfx-state></div>';
            return;
        }

        const status = statusRes.data;
        const nodesData = status.monitor_nodes || {};
        const nodeList = Object.keys(nodesData).sort();
        monitorAllNodeIps = nodeList;  // 保存所有节点 IP
        monitorNodePort = status.monitor_port || 9100;  // 保存 node_exporter 端口
        monitorProcessPort = status.process_port || 9256;  // 保存 process_exporter 端口

        // 默认选第一个节点
        if (nodeList.length > 0 && !monitorSelectedNode) {
            monitorSelectedNode = nodeList[0];
        }

        // 统计数据
        const statsData = statsRes?.data || {};

        renderMonitorDetailBody(monitorDetailEnv, status, nodeList, nodesData, statsData);

        // 加载指标
        if (monitorSelectedNode) {
            loadMonitorMetrics();
        }

        // 如果有进程配置，解析用户选择的进程列表，并加载进程网格
        if (status.monitor_processes) {
            monitorSelectedProcesses = status.monitor_processes.split(',').map(p => p.trim()).filter(Boolean);
            loadProcessMetrics(monitorSelectedNode);
        } else {
            monitorSelectedProcesses = [];
        }

    } catch (err) {
        body.innerHTML = `<div class="empty">加载失败: ${err.message}</div>`;
    }
}

function renderMonitorDetailBody(env, status, nodeList, nodesData, statsData) {
    const body = document.getElementById('monitor-detail-body');
    if (!body) return;

    const capacity = status.capacity || {};
    const capPercent = capacity.max > 0 ? capacity.percent : 0;


    // 统计数据
    const processStats = statsData?.processStats || { running: [], missing: [] };
    const nodeLatency = statsData?.nodeLatency || {};
    const events = statsData?.events || [];

    // 数据状态
    const hasEvents = events.length > 0;
    const dataStatusText = hasEvents ? '异常' : '正常';
    const dataStatusColor = hasEvents ? 'var(--y)' : 'var(--g)';

    // 节点标签列表（增加延迟显示）
    const nodeTabsHtml = nodeList.length > 1 ? `
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px">
            ${nodeList.map(ip => {
                const nodeData = nodesData[ip] || {};
                // 写侧状态：安装为 installed，重启后为 success/failed（见 monitor.js 节点状态写入）；
                // 结合 nodeExporter（ok / failed:CODE / backoff / upgrading）判断
                const rawStatus = nodeData.status;
                const exporterStatus = nodeData.nodeExporter || '';
                const nodeStatus = (exporterStatus === 'ok' || rawStatus === 'installed' || rawStatus === 'success')
                    ? 'ok'
                    : (rawStatus === 'failed' || /^failed/.test(exporterStatus) || exporterStatus === 'error')
                        ? 'fail'
                        : 'pend';
                const statusColor = nodeStatus === 'ok' ? 'var(--g)' : nodeStatus === 'fail' ? 'var(--r)' : 'var(--y)';
                const processStatus = nodeData.processExporter === 'ok' ? 'P:✓' : nodeData.processExporter === 'failed' ? 'P:✗' : nodeData.processExporter === 'skipped' ? 'P:-' : '';
                const processColor = nodeData.processExporter === 'ok' ? 'var(--g)' : nodeData.processExporter === 'failed' ? 'var(--r)' : nodeData.processExporter === 'skipped' ? 'var(--y)' : 'var(--t2)';
                const processError = nodeData.processError || nodeData.error || '';
                const isActive = ip === monitorSelectedNode;
                // 延迟显示
                const latency = nodeLatency[ip] || {};
                const latencyText = latency.latency >= 0 ? `${latency.latency}s` : '-';
                const latencyColor = latency.status === 'ok' ? 'var(--g)' : latency.status === 'warn' ? 'var(--y)' : 'var(--r)';
                return `<button onclick="switchMonitorNode('${ip}')" title="${processError ? '进程错误: ' + processError : ip}" style="
                    padding:4px 12px;border-radius:6px;border:1px solid ${isActive ? 'var(--c)' : 'var(--input-border)'};
                    background:${isActive ? 'rgba(59,130,246,0.15)' : 'var(--surface-3)'};
                    color:${isActive ? 'var(--c)' : statusColor};cursor:pointer;font-size:12px;font-weight:500">
                    ${ip}
                    ${nodeStatus === 'ok' ? ' ✓' : nodeStatus === 'fail' ? ' ✗' : ' ...'}
                    <span style="color:${processColor};font-size:11px">${processStatus}</span>
                    <span style="color:${latencyColor};font-size:10px;margin-left:2px">${latencyText}</span>
                </button>`;
            }).join('')}
        </div>` : '';

    // 当前节点状态
    const currentNodeData = monitorSelectedNode ? (nodesData[monitorSelectedNode] || {}) : {};
    const currentNodeStatus = currentNodeData.nodeExporter === 'ok' ? '正常' : currentNodeData.nodeExporter === 'failed' ? '失败' : '未知';
    const nodeStatusColor = currentNodeData.nodeExporter === 'ok' ? 'var(--g)' : currentNodeData.nodeExporter === 'failed' ? 'var(--r)' : 'var(--y)';

    const processes = status.monitor_processes ? status.monitor_processes.split(',').map(p => p.trim()).filter(Boolean) : [];

    // 进程统计
    const configuredCount = (processStats.perProcess && processStats.perProcess.length > 0)
        ? processStats.perProcess.length
        : processes.length;
    const totalNodes = (processStats.perProcess && processStats.perProcess.length > 0)
        ? processStats.perProcess[0]?.totalNodes || nodeList.length
        : nodeList.length;
    const runningInstances = (processStats.perProcess && processStats.perProcess.length > 0)
        ? processStats.perProcess.reduce((sum, p) => sum + (p.runningNodes || 0), 0)
        : (processStats.running ? processStats.running.length : configuredCount);
    const missingProcesses = processStats.missing || [];

    // 动态指标卡（根据用户选择的展示项渲染）
    const DETAIL_METRIC_DEFS = [
        { key: 'cpu', label: 'CPU 使用率', color: 'var(--c)' },
        { key: 'mem', label: '内存使用率', color: 'var(--p)' },
        { key: 'disk', label: '磁盘使用率', color: 'var(--g)' },
        { key: 'net_in', label: '网络入流量', color: 'var(--y)' },
        { key: 'net_out', label: '网络出流量', color: 'var(--o)' },
        { key: 'disk_io', label: '磁盘 IO', color: '#ec4899' },
        { key: 'load', label: '系统负载', color: '#06b6d4' },
        { key: 'tcp', label: 'TCP 连接数', color: '#8fbde8' },
    ];
    const detailMetricCards = monitorEnabledMetrics.map(m => {
        const def = DETAIL_METRIC_DEFS.find(d => d.key === m);
        if (!def) return '';
        return `<div style="background:var(--surface);padding:16px;border-radius:12px;border:1px solid var(--bd)">
            <div style="color:var(--t2);font-size:12px">${def.label}</div>
            <div style="color:${def.color};font-size:28px;font-weight:700;margin-top:8px" id="mc-${m}-value">--</div>
            <div style="color:var(--t2);font-size:11px;margin-top:4px" id="mc-${m}-info">加载中...</div>
        </div>`;
    }).join('');
    const metricsGridHtml = monitorEnabledMetrics.length > 0
        ? `<div id="monitor-metrics-cards" style="display:grid;grid-template-columns:repeat(${Math.min(monitorEnabledMetrics.length, 4)},1fr);gap:16px;margin-bottom:16px">${detailMetricCards}</div>`
        : '';

    // 监控时长格式化
    const monitorDuration = formatMonitorDuration(status.monitor_enabled_at);

    // 预估 series
    const seriesEstimate = status.series_estimate || 0;

    body.innerHTML = `
        <div style="margin-bottom:24px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px">
                <div>
                    <h3 style="color:var(--c)">${env.cluster_ip}</h3>
                    <div style="color:var(--t2);font-size:13px;margin-top:4px">
                        版本: ${env.version || '-'} | 架构: ${env.arch || '-'}
                        | 节点: ${nodeList.length || '-'}
                        | 监控时长: ${monitorDuration}
                        | <span style="color:${dataStatusColor}">数据状态: ${dataStatusText}</span>
                    </div>
                </div>
                <div style="display:flex;gap:8px">
                    <dfx-button onclick="switchPage('monitor')" data-kind="default" data-label="返回"></dfx-button>
                    ${monitorSelectedNode ? `
                    <button class="btn btn-primary" onclick="openGrafana()">
                        在 Grafana 中查看详细图表
                    </button>` : ''}
                </div>
            </div>

            <!-- 异常事件提示 -->
            ${hasEvents ? `
            <div style="margin-bottom:16px;padding:12px;background:rgba(255,193,7,0.1);border-radius:8px;border:1px solid var(--y)">
                <div style="color:var(--y);font-weight:600;margin-bottom:8px">⚠ 近期异常</div>
                ${events.slice(0, 5).map(e => `
                    <div style="font-size:12px;color:var(--t2);margin-bottom:4px">
                        ${e.time} - ${e.node} ${e.type === 'restart' ? '进程重启' : '网络中断'} ${e.detail ? `(${e.detail})` : ''}
                    </div>
                `).join('')}
            </div>
            ` : ''}

            <!-- 节点状态信息 -->
            <div style="display:grid;grid-template-columns:1fr;gap:16px;margin-bottom:16px">
                <div style="background:var(--surface);padding:16px;border-radius:12px;border:1px solid var(--bd)">
                    <div style="color:var(--t2);font-size:12px">当前节点 exporter</div>
                    <div style="color:var(--c);font-size:18px;font-weight:600;margin-top:4px">
                        ${monitorSelectedNode || '-'}:${status.monitor_port || 9100}
                    </div>
                    <div style="color:${nodeStatusColor};font-size:12px;margin-top:4px">${currentNodeStatus}</div>
                    ${currentNodeData.processExporter ? `
                    <div style="color:${currentNodeData.processExporter === 'ok' ? 'var(--g)' : currentNodeData.processExporter === 'failed' ? 'var(--r)' : 'var(--y)'};font-size:12px;margin-top:2px">
                        ${currentNodeData.processExporter === 'ok' ? '进程 exporter: 正常' : currentNodeData.processExporter === 'failed' ? '进程 exporter: 失败' : '进程 exporter: 跳过'}
                        ${currentNodeData.processError ? ` <span style="color:var(--r);font-size:10px">${currentNodeData.processError}</span>` : ''}
                    </div>` : ''}
                    ${seriesEstimate > 0 ? `
                    <div style="color:var(--t2);font-size:11px;margin-top:8px">
                        预估 series: ${seriesEstimate.toLocaleString()}
                    </div>` : ''}
                </div>
            </div>

            ${nodeTabsHtml}

            ${metricsGridHtml}

            <!-- 监控进程分组 -->
            <div style="margin-bottom:16px">
                <h4 style="color:var(--t);margin-bottom:12px">
                    监控进程: ${configuredCount} 个配置, 集群 ${totalNodes} 个节点共 ${runningInstances} 个进程运行中
                </h4>
                ${(processStats.perProcess && processStats.perProcess.length > 0) ? `
                <div style="display:flex;flex-wrap:wrap;gap:6px">
                    ${processStats.perProcess.map(p => {
                        const short = p.short || p.name.split('/').pop();
                        const running = p.runningNodes || 0;
                        const total = p.totalNodes || 1;
                        // 全部节点运行 -> 无色/绿色；部分 -> 黄色；全不在 -> 红色
                        let bgColor, borderColor, textColor;
                        if (running === 0) {
                            bgColor = 'rgba(255,0,0,0.1)'; borderColor = 'var(--r)'; textColor = 'var(--r)';
                        } else if (running < total) {
                            bgColor = 'rgba(255,200,0,0.1)'; borderColor = 'var(--y)'; textColor = 'var(--y)';
                        } else {
                            bgColor = 'var(--hover-bg-2)'; borderColor = 'var(--bd)'; textColor = 'var(--t)';
                        }
                        return `<span style="font-family:monospace;font-size:11px;padding:4px 10px;background:${bgColor};border-radius:4px;border:1px solid ${borderColor};color:${textColor}" title="${p.name}">${short}(${running}/${total})</span>`;
                    }).join('')}
                </div>
                ` : (processes.length > 0 ? `
                <div style="display:flex;flex-wrap:wrap;gap:6px">
                    ${processes.map(p => {
                        const short = p.split('/').pop();
                        const isMissing = missingProcesses.some(m => m === p || m.split('/').pop().toLowerCase() === short.toLowerCase());
                        const bgColor = isMissing ? 'rgba(255,0,0,0.1)' : 'var(--hover-bg-2)';
                        const borderColor = isMissing ? 'var(--r)' : 'var(--bd)';
                        const textColor = isMissing ? 'var(--r)' : 'var(--t)';
                        return `<span style="font-family:monospace;font-size:11px;padding:4px 10px;background:${bgColor};border-radius:4px;border:1px solid ${borderColor};color:${textColor}" title="${p}">${short}</span>`;
                    }).join('')}
                </div>
                ` : '<div style="color:var(--t2);font-size:13px">未配置监控进程</div>')}
            </div>

            <!-- 进程运行状态 -->
            ${status.monitor_processes ? `
            <div style="margin-bottom:16px">
                <h4 style="color:var(--t);margin-bottom:12px">进程运行状态</h4>
                <div id="monitor-processes-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:12px">
                    <div class="loading"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>
                </div>
            </div>` : ''}
        </div>
    `;
}

async function loadMonitorMetrics(silent = false) {
    if (!monitorSelectedNode || !monitorDetailEnv) return;

    const ip = monitorSelectedNode;
    const clusterIp = monitorDetailEnv.cluster_ip;
    const np = monitorNodePort;  // node_exporter 端口
    const pp = monitorProcessPort;  // process_exporter 端口

    // 后端 /api/monitor/query 会用 config 中的 prometheus_url 转发查询，避免前端硬编码 localhost:9090
    const METRIC_QUERIES = {
        'cpu': `100 - (avg by (instance) (rate(node_cpu_seconds_total{mode="idle",instance="${ip}:${np}"}[5m]))) * 100`,
        'mem': `(1 - node_memory_MemAvailable_bytes{instance="${ip}:${np}"} / node_memory_MemTotal_bytes{instance="${ip}:${np}"}) * 100`,
        'disk': `(1 - node_filesystem_avail_bytes{instance="${ip}:${np}",fstype=~"ext4|xfs"} / node_filesystem_size_bytes{instance="${ip}:${np}",fstype=~"ext4|xfs"}) * 100`,
        'net_in': `rate(node_network_receive_bytes_total{instance="${ip}:${np}",device!="lo"}[5m]) / 1024 / 1024`,
        'net_out': `rate(node_network_transmit_bytes_total{instance="${ip}:${np}",device!="lo"}[5m]) / 1024 / 1024`,
        'disk_io': `rate(node_disk_io_time_seconds_total{instance="${ip}:${np}"}[5m]) * 100`,
        'load': `node_load1{instance="${ip}:${np}"}`,
        'tcp': `node_netstat_tcp_CurrentEstablishes{instance="${ip}:${np}"}`,
    };
    const METRIC_INFO = {
        'cpu': '最近 5 分钟平均 CPU',
        'mem': '当前内存使用率',
        'disk': '所有文件系统最大值',
        'net_in': '最近 5 分钟入流量均值',
        'net_out': '最近 5 分钟出流量均值',
        'disk_io': '磁盘 IO 利用率',
        'load': '1 分钟系统负载',
        'tcp': '当前 ESTABLISHED 连接数',
    };

    try {
        const metricPromises = monitorEnabledMetrics.map(key =>
            api.queryMonitorMetrics(clusterIp, METRIC_QUERIES[key] || METRIC_QUERIES['cpu'])
                .catch(() => null)
        );
        const procExpr = `sum by (groupname) (rate(namedprocess_namegroup_cpu_seconds_total{instance="${ip}:${pp}"}[5m]))`;
        const procPromise = api.queryMonitorMetrics(clusterIp, procExpr).catch(() => null);

        const allResults = await Promise.all([...metricPromises, procPromise]);
        const procData = allResults[allResults.length - 1];

        for (let i = 0; i < monitorEnabledMetrics.length; i++) {
            const key = monitorEnabledMetrics[i];
            const val = allResults[i]?.data?.result?.[0]?.value?.[1] || null;
            updateMetricCard(`mc-${key}-value`, `mc-${key}-info`, val, METRIC_INFO[key] || key, metricUnit(key));
        }

        const procResults = procData?.data?.result || [];
        renderProcessGrid(procResults);

    } catch (err) {
        if (!silent) {
            console.error('[monitor] 加载指标失败:', err.message);
        }
        renderProcessGrid([]);
    }
}

async function loadProcessMetrics(nodeIp) {
    if (!nodeIp || !monitorDetailEnv) return;
    try {
        const procExpr = `sum by (groupname) (rate(namedprocess_namegroup_cpu_seconds_total{instance="${nodeIp}:${monitorProcessPort}"}[5m]))`;
        const procData = await api.queryMonitorMetrics(monitorDetailEnv.cluster_ip, procExpr);
        const procResults = procData?.data?.result || [];
        renderProcessGrid(procResults);
    } catch (err) {
        renderProcessGrid([]);
    }
}

function switchMonitorNode(ip) {
    monitorSelectedNode = ip;
    loadMonitorDetail(monitorDetailEnv.cluster_ip);
}

// 指标单位：优先用后端 /api/monitor/metrics 返回的 unit（'' 表示无单位），缺失时按 key 内置
const METRIC_DEFAULT_UNITS = {
    cpu: '%', mem: '%', disk: '%',
    net_in: 'MB/s', net_out: 'MB/s', disk_io: 'MB/s',
    load: '', tcp: '',
};
let monitorMetricUnits = {};

function metricUnit(key) {
    const unit = monitorMetricUnits[key];
    if (unit !== undefined && unit !== null) return unit;
    return METRIC_DEFAULT_UNITS[key] || '';
}

function updateMetricCard(valueId, infoId, rawValue, infoText, unit) {
    const valueEl = document.getElementById(valueId);
    const infoEl = document.getElementById(infoId);
    if (!valueEl) return;

    if (rawValue && rawValue !== 'NaN') {
        const val = parseFloat(rawValue);
        if (!isNaN(val)) {
            const u = unit || '';
            const isPercent = u === '%';
            // 百分比类追加 %，其它指标按自身量纲显示（MB/s、load、连接数）
            valueEl.textContent = isPercent ? `${val.toFixed(1)}%` : (u ? `${val.toFixed(1)} ${u}` : val.toFixed(1));
            // 只有百分比类指标按 90/70 阈值告警着色，其余保留卡片自身配色
            if (isPercent) {
                valueEl.style.color = val > 90 ? 'var(--r)' : val > 70 ? 'var(--y)' : 'var(--g)';
            }
            if (infoEl) infoEl.textContent = infoText;
            return;
        }
    }
    valueEl.textContent = '--';
    if (infoEl) infoEl.textContent = '暂无数据';
}

function renderProcessGrid(procResults) {
    const container = document.getElementById('monitor-processes-grid');
    if (!container) return;

    // 过滤：只显示用户选择的进程
    const filtered = monitorSelectedProcesses.length > 0
        ? procResults.filter(p => {
            const name = p.metric?.groupname || p.metric?.group || '';
            // 用户选择的进程名可能是完整路径（如 /sf/bin/xxx）或纯名称（如 xxx）
            // 需要匹配两种格式
            const shortName = name.split('/').pop().toLowerCase();
            return monitorSelectedProcesses.some(s => {
                const sShort = s.split('/').pop().toLowerCase();
                return name.toLowerCase() === s.toLowerCase() || shortName === sShort;
            });
        })
        : procResults;

    if (filtered.length === 0) {
        container.innerHTML = `<div style="color:var(--t2);font-size:13px;padding:12px">暂无进程监控数据（可能进程未运行或未选择进程）</div>`;
        return;
    }

    container.innerHTML = filtered.map(p => {
        const name = p.metric?.groupname || p.metric?.group || 'unknown';
        const cpu = parseFloat(p.value?.[1] || 0);

        return `<div style="background:var(--surface);padding:12px 16px;border-radius:8px;border:1px solid var(--bd);display:flex;justify-content:space-between;align-items:center">
            <div>
                <div style="color:var(--t);font-weight:500">${name}</div>
                <div style="color:var(--t2);font-size:11px">进程 CPU 速率</div>
            </div>
            <div style="text-align:right">
                <div style="color:${cpu > 1 ? 'var(--y)' : 'var(--g)'};font-size:18px;font-weight:600">${cpu.toFixed(3)}</div>
                <div style="color:var(--t2);font-size:11px">cores/s</div>
            </div>
        </div>`;
    }).join('');
}

// 重启监控 exporter
async function restartMonitorAgents() {
    if (!monitorDetailEnv?.cluster_ip) return;

    if (!confirm('将重启所有节点的 exporter 进程，继续？')) return;

    const btn = document.querySelector('[onclick="restartMonitorAgents()"]');
    if (btn) { btn.disabled = true; btn.textContent = '重启中...'; }

    try {
        const res = await api.restartMonitor(monitorDetailEnv.cluster_ip);
        if (res.code === 0 || res.code === 2) {
            showToast(`重启完成：${res.data?.successCount || 0} 成功，${res.data?.failCount || 0} 失败`, res.code === 2 ? 'warn' : 'success');
            // 刷新状态
            await loadMonitorDetail(monitorDetailEnv.cluster_ip);
        } else {
            showToast(`重启失败: ${res.msg}`, 'error');
        }
    } catch (err) {
        showToast(`重启异常: ${err.message}`, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '重启监控'; }
    }
}

function openGrafana() {
    const base = window.location.origin.replace(/:\d+$/, '');
    // Grafana 多值变量格式：多个 var-job=value 参数
    const jobParams = monitorAllNodeIps.map(ip => `var-job=${ip}`).join('&');
    const processParams = monitorSelectedProcesses.map(p => `var-process=${encodeURIComponent(p)}`).join('&');
    let url = `${base}:3000/d/monitor-node-process?${jobParams}&refresh=30s`;
    if (processParams) {
        url += `&${processParams}`;
    }
    window.open(url, '_blank');
}
