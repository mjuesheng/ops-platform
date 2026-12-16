/**
 * 监控中心：看板、告警、接入与诊断
 */

let monitorAllData = { envs: [], capacity: {} };
let monitorCurrentTab = 'dashboard';
let monitorDiagnosticTab = 'leak';
let monitorCollectorsOpen = false;
let monitorCollectorRequest = 0;

const MONITOR_TABS = ['dashboard', 'alerts', 'access', 'diagnostics'];

const MONITOR_COLUMNS = [
    { key: 'cluster_ip',    label: '环境IP',   width: '130px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'version',       label: '版本',     width: '120px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'arch',          label: '架构',     width: '80px',  sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'nodeCount',     label: '节点监控', width: '80px',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'monitor_status',label: '监控状态', width: '200px', sortable: false, filterable: false, filterType: 'text' },
    { key: 'ssh_status',    label: 'SSH',      width: '80px',  sortable: false, filterable: false, filterType: 'text' },
    { key: 'leak_count',    label: '泄露',     width: '80px',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'last_metric_time', label: '最后采集', width: '150px', sortable: true, filterable: false, filterType: 'text' },
    { key: 'actions',       label: '操作',     width: '180px', sortable: false, filterable: false, filterType: 'text' }
];

const MONITOR_COLUMNS_DEFAULT = ['cluster_ip','version','arch','nodeCount','monitor_status','ssh_status','leak_count','last_metric_time','actions'];

function enhanceMonitorData(envs) {
    return envs.map(env => {
        const ip = env.collect_ips?.split(',')[0]?.trim() || env.cluster_ip || '-';
        let statusText = '-';
        let statusColor = 'var(--t2)';
        try {
            const monitorNodes = typeof env.monitor_nodes === 'string' ? JSON.parse(env.monitor_nodes) : env.monitor_nodes;
            if (monitorNodes?.nodes) {
                const nodes = Object.values(monitorNodes.nodes);
                const total = nodes.length;
                const nodeOk = nodes.filter(n => n.nodeExporter === 'ok').length;
                const nodeFail = nodes.filter(n => n.nodeExporter === 'failed').length;
                const procOk = nodes.filter(n => n.processExporter === 'ok').length;
                const procFail = nodes.filter(n => n.processExporter === 'failed').length;
                const procSkip = nodes.filter(n => n.processExporter === 'skipped').length;
                if (nodeFail > 0 || procFail > 0) {
                    statusText = `node ${nodeOk}/${total} | proc ${procOk}/${total - procSkip} 异常`;
                    statusColor = 'var(--r)';
                } else if (nodeOk === total && (procOk === total || procSkip === total)) {
                    statusText = `node ${nodeOk}/${total} | proc ${procOk}/${total - procSkip} 正常`;
                    statusColor = 'var(--g)';
                } else {
                    statusText = `node ${nodeOk}/${total} | proc ${procOk}/${total - procSkip}`;
                    statusColor = 'var(--y)';
                }
            } else {
                statusText = '未配置节点';
            }
        } catch { /* keep defaults */ }
        return { ...env, display_ip: ip, monitor_status: statusText, monitor_status_color: statusColor };
    });
}

function initMonitor() {
    const tab = getPageParams('monitor').tab;
    switchMonitorTab(tab || monitorCurrentTab);
}

function destroyMonitor() {
    monitorCollectorRequest++;
    document.getElementById('monitor-tab-content')?.replaceChildren();
}

function switchMonitorTab(tab) {
    const diagnosticViews = ['leak', 'mysql', 'storage', 'network'];
    if (diagnosticViews.includes(tab)) {
        monitorDiagnosticTab = tab;
        tab = 'diagnostics';
    } else if (tab === 'env') {
        monitorCollectorsOpen = true;
        tab = 'access';
    }
    monitorCurrentTab = MONITOR_TABS.includes(tab) ? tab : 'dashboard';

    const page = document.getElementById('page-monitor');
    const content = document.getElementById('monitor-tab-content');
    if (!page || !content) return;
    page.querySelectorAll('[data-monitor-tab]').forEach(button => {
        const active = button.dataset.monitorTab === monitorCurrentTab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });

    if (monitorCurrentTab === 'dashboard' || monitorCurrentTab === 'alerts') {
        const widget = document.createElement('dfx-monitor-center');
        widget.dataset.mode = monitorCurrentTab;
        content.replaceChildren(widget);
        return;
    }

    if (monitorCurrentTab === 'access') {
        content.innerHTML = `
            <div class="monitor-access-actions">
                <dfx-button onclick="PlatformMonitor.open()" data-kind="primary" data-label="接入监控" data-icon="plus"></dfx-button>
            </div>
            <dfx-monitor-inventory></dfx-monitor-inventory>
            <details id="monitor-collector-details" class="monitor-collectors" ${monitorCollectorsOpen ? 'open' : ''} ontoggle="openMonitorCollectors(this)">
                <summary>采集器运维</summary>
                <div class="monitor-collector-actions">
                    <dfx-button onclick="loadMonitorData()" data-kind="default" data-label="刷新采集状态" data-icon="refresh"></dfx-button>
                    <dfx-button onclick="showTemplateModal()" data-kind="default" data-label="进程模板"></dfx-button>
                    <dfx-button onclick="showAddCustomEnvDialog()" data-kind="default" data-label="添加自定义环境"></dfx-button>
                </div>
                <div id="monitor-collector-content"></div>
            </details>
        `;
        return;
    }

    content.innerHTML = `
        <nav class="monitor-subnav" aria-label="诊断工具选项">
            <button type="button" class="tab-btn" data-monitor-diagnostic="leak" onclick="switchMonitorDiagnostic('leak')">泄露检测</button>
            <button type="button" class="tab-btn" data-monitor-diagnostic="mysql" onclick="switchMonitorDiagnostic('mysql')">MySQL 进程</button>
            <button type="button" class="tab-btn" data-monitor-diagnostic="storage" onclick="switchMonitorDiagnostic('storage')">存储容量</button>
            <button type="button" class="tab-btn" data-monitor-diagnostic="network" onclick="switchMonitorDiagnostic('network')">网卡诊断</button>
        </nav>
        <div id="monitor-diagnostic-body"></div>
    `;
    switchMonitorDiagnostic(monitorDiagnosticTab);
}

function switchMonitorDiagnostic(tab) {
    const renderers = {
        leak: renderLeakTab,
        mysql: renderMysqlProcTab,
        storage: renderStorageTab,
        network: renderNetworkTab,
    };
    if (!Object.hasOwn(renderers, tab)) return;
    const host = document.getElementById('monitor-diagnostic-body');
    if (!host) return;
    monitorDiagnosticTab = tab;
    document.querySelectorAll('[data-monitor-diagnostic]').forEach(button => {
        const active = button.dataset.monitorDiagnostic === tab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    const content = document.createElement('div');
    content.className = 'monitor-diagnostic-panel';
    host.replaceChildren(content);
    renderers[tab](content);
}

function openMonitorCollectors(details) {
    if (!details.isConnected) return;
    monitorCollectorsOpen = details.open;
    if (!details.open || details.dataset.loaded) return;
    details.dataset.loaded = 'true';
    loadMonitorData();
}

async function loadMonitorData() {
    const content = document.getElementById('monitor-collector-content');
    if (!content) return;

    const request = ++monitorCollectorRequest;
    content.innerHTML = '<div class="monitor-state"><dfx-state data-kind="loading" data-label="加载采集状态…"></dfx-state></div>';
    try {
        const [list, capacity] = await Promise.all([
            api.getMonitorList(),
            api.getMonitorCapacity().catch(() => null),
        ]);
        if (!content.isConnected || request !== monitorCollectorRequest) return;
        if (list.code !== 0) throw new Error(list.msg || '采集状态加载失败');
        monitorAllData.envs = list.data || [];
        monitorAllData.capacity = capacity?.code === 0 ? capacity.data : null;
        renderMonitorEnvTab(content);
    } catch (err) {
        if (!content.isConnected || request !== monitorCollectorRequest) return;
        content.innerHTML = `<div class="monitor-state" role="alert">${escapeHtml(err.message || '采集状态加载失败')}</div>`;
    }
}

// 独立采集器的状态和维护操作
function renderMonitorEnvTab(container) {
    container.innerHTML = `
        <!-- 容量概况 -->
        <div id="monitor-env-capacity-summary" style="margin-bottom:16px"></div>
        <!-- 异常聚合标签 -->
        <div id="monitor-env-anomaly-tags" style="margin-bottom:12px"></div>
        <div id="monitor-smart-table-container"></div>
    `;

    const envs = monitorAllData.envs;

    // 渲染容量概况
    const capSummary = document.getElementById('monitor-env-capacity-summary');
    if (capSummary) {
        const cap = monitorAllData.capacity || {};
        const capPercent = cap.max > 0 ? cap.percent : 0;
        const capColor = cap.remaining <= 0 ? 'var(--r)' : capPercent >= 70 ? 'var(--o)' : 'var(--g)';
        const capWidth = Math.min(100, capPercent);
        const enabledCount = envs.filter(e => e.monitor_enabled === 1 || e.monitor_enabled === '1').length;
        const promStatus = cap.prometheus_status === 'ok' ? '🟢' : cap.prometheus_status === 'error' ? '🔴' : '🟡';

        capSummary.innerHTML = monitorAllData.capacity ? `
            <div class="monitor-collector-status">
                <div style="display:flex;align-items:center;gap:8px">
                    <span style="font-size:12px;color:var(--t2)">容量</span>
                    <span style="font-size:16px;font-weight:700;color:${capColor}">${cap.used || 0}/${cap.max || 0}</span>
                    <div style="background:var(--surface-2);border-radius:4px;height:6px;overflow:hidden;width:80px">
                        <div style="width:${capWidth}%;height:100%;background:${capColor};border-radius:4px"></div>
                    </div>
                    <span style="font-size:12px;color:${capColor}">${capPercent}%</span>
                </div>
                <div style="font-size:12px;color:var(--t2)">已启用 <strong style="color:var(--c)">${enabledCount}</strong> 套</div>
                <div style="font-size:12px;color:var(--t2)">${promStatus} Prometheus</div>
            </div>
        ` : '<div class="monitor-collector-status">监控容量暂不可用</div>';
    }

    // 渲染异常标签
    const anomalyTags = document.getElementById('monitor-env-anomaly-tags');
    if (anomalyTags) {
        const nodeExporterFail = envs.filter(e => {
            try {
                const nodes = typeof e.monitor_nodes === 'string' ? JSON.parse(e.monitor_nodes) : e.monitor_nodes;
                if (!nodes?.nodes) return false;
                return Object.values(nodes.nodes).some(n => n.nodeExporter === 'failed');
            } catch { return false; }
        }).length;

        const collectTimeout = envs.filter(e => {
            if (!e.last_metric_time) return true;
            const diff = Date.now() - new Date(e.last_metric_time).getTime();
            return diff > 5 * 60 * 1000; // 超过5分钟未采集
        }).length - nodeExporterFail;

        const notEnabled = envs.filter(e => e.monitor_enabled !== 1 && e.monitor_enabled !== '1').length;

        const tags = [];
        if (nodeExporterFail > 0) tags.push(`<span style="display:inline-block;background:rgba(239,68,68,0.15);color:var(--r);padding:3px 10px;border-radius:6px;font-size:12px;margin-right:6px">⚠️ Node Exporter失败 ${nodeExporterFail}</span>`);
        if (collectTimeout > 0) tags.push(`<span style="display:inline-block;background:rgba(245,158,11,0.15);color:var(--o);padding:3px 10px;border-radius:6px;font-size:12px;margin-right:6px">⏱️ 采集超时 ${collectTimeout}</span>`);
        if (notEnabled > 0) tags.push(`<span style="display:inline-block;background:rgba(107,114,128,0.15);color:var(--t2);padding:3px 10px;border-radius:6px;font-size:12px;margin-right:6px">⏸️ 未启用 ${notEnabled}</span>`);

        anomalyTags.innerHTML = tags.join('');
    }

    const enhancedEnvs = enhanceMonitorData(monitorAllData.envs);

    if (!enhancedEnvs.length) {
        document.getElementById('monitor-smart-table-container').innerHTML =
            '<div class="monitor-state"><dfx-state data-kind="empty" data-label="暂无已启用的采集器"></dfx-state></div>';
        return;
    }

    const table = new SmartTable({
        containerId: 'monitor-smart-table-container',
        columns: MONITOR_COLUMNS,
        data: enhancedEnvs,
        pageSize: 20,
        showIndex: false,
        storageKey: 'monitor_visible_columns',
        defaultVisibleColumns: MONITOR_COLUMNS_DEFAULT,
        renderCell: (row, col) => {
            switch (col.key) {
                case 'cluster_ip':
                    return `<td><strong style="color:var(--c)">${row.display_ip || row.cluster_ip || '-'}</strong></td>`;
                case 'version':
                    return `<td>${row.version || '-'}</td>`;
                case 'arch':
                    return `<td>${row.arch || '-'}</td>`;
                case 'nodeCount':
                    return `<td>${row.nodeCount || '-'}</td>`;
                case 'monitor_status':
                    return `<td><span style="color:${row.monitor_status_color || 'var(--t2)'};font-size:11px">${row.monitor_status || '-'}</span></td>`;
                case 'ssh_status': {
                    // 后端只写 nodeExporter/processExporter（ok / failed:CODE / backoff / upgrading），
                    // 无 ssh 字段；SSH 不通常表现为 nodeExporter 为 failed:* 或 backoff
                    let sshStatus = '✅';
                    let sshColor = 'var(--g)';
                    try {
                        const monitorNodes = typeof row.monitor_nodes === 'string' ? JSON.parse(row.monitor_nodes) : row.monitor_nodes;
                        const nodes = Object.values(monitorNodes?.nodes || {});
                        if (nodes.length > 0) {
                            const isNodeFailed = n => {
                                const s = n.nodeExporter;
                                return typeof s === 'string' && (s.startsWith('failed') || s === 'backoff' || s === 'error');
                            };
                            const sshFailCount = nodes.filter(isNodeFailed).length;
                            const sshOkCount = nodes.filter(n => n.nodeExporter === 'ok').length;
                            if (sshFailCount > 0) {
                                sshStatus = `❌ ${sshFailCount}`;
                                sshColor = 'var(--r)';
                            } else if (sshOkCount === nodes.length) {
                                sshStatus = '✅';
                                sshColor = 'var(--g)';
                            } else {
                                sshStatus = `⚠️`;
                                sshColor = 'var(--o)';
                            }
                        }
                    } catch {}
                    return `<td style="color:${sshColor}">${sshStatus}</td>`;
                }
                case 'leak_count': {
                    // 从 env_leak 缓存获取泄露计数
                    const leaks = window._leakCache?.[row.cluster_ip];
                    const count = leaks ? leaks.total : 0;
                    return `<td style="color:${count > 0 ? 'var(--r)' : 'var(--t2)'}">${count > 0 ? count : '—'}</td>`;
                }
                case 'last_metric_time':
                    return `<td>${row.last_metric_time ? new Date(row.last_metric_time).toLocaleString('zh-CN') : '-'}</td>`;
                case 'actions': {
                    if (!row.cluster_ip) return '<td>—</td>';
                    const cluster = escapeHtml(row.cluster_ip).replace(/"/g, '&quot;');
                    return `<td><div class="monitor-collector-row-actions" data-cluster="${cluster}">
                        <button class="action-btn" onclick="switchPage('monitor-detail', {clusterIp: this.parentElement.dataset.cluster})">采集详情</button>
                        <button class="action-btn" onclick="restartMonitorFromList(this.parentElement.dataset.cluster)">重启</button>
                        <button class="action-btn" onclick="goMonitorProcesses(this.parentElement.dataset.cluster, true)">配置进程</button>
                        <button class="action-btn danger" onclick="disableMonitorFromList(this.parentElement.dataset.cluster)">停用</button>
                    </div></td>`;
                }
                default:
                    return `<td>${row[col.key] ?? '-'}</td>`;
            }
        }
    });

    table.render();
}

async function disableMonitorFromList(clusterIp) {
    if (!confirm('确定要停用该环境的监控吗？')) return;
    try {
        const res = await api.disableMonitor(clusterIp);
        if (res.code === 0) {
            showToast('监控已停用', 'success');
            loadMonitorData();
        } else {
            showToast(res.msg || '停用失败', 'error');
        }
    } catch (err) {
        showToast('停用失败: ' + err.message, 'error');
    }
}

async function restartMonitorFromList(clusterIp) {
    if (!confirm('将重启所有节点的 exporter 进程，继续？')) return;
    try {
        const res = await api.restartMonitor(clusterIp);
        if (res.code === 0 || res.code === 2) {
            showToast(`重启完成：${res.data?.successCount || 0} 成功，${res.data?.failCount || 0} 失败`, res.code === 2 ? 'warn' : 'success');
            loadMonitorData();
        } else {
            showToast(`重启失败: ${res.msg}`, 'error');
        }
    } catch (err) {
        showToast(`重启异常: ${err.message}`, 'error');
    }
}

// ==================== 进程模板管理 ====================

let tmplData = {}; // { hci: { '6.12.0': {...} }, scp: {...} }
let tmplExpanded = {}; // 'hci-6.12.0' -> true/false
let tmplScanEnv = ''; // 扫描用的环境IP
let tmplScanResults = []; // 扫描结果进程列表
let tmplEnvs = []; // 最近一次渲染用的环境列表（刷新失败时回落）

async function showTemplateModal() {
    const modal = document.getElementById('template-modal');
    const content = document.getElementById('template-modal-content');
    if (!modal || !content) return;

    modal.classList.add('on');
    content.innerHTML = '<div class="loading" style="padding:40px;text-align:center"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';

    try {
        // 确保产品类型配置已加载
        if (productTypesConfig.length === 0) {
            try {
                const ptRes = await fetch(`${API_BASE}/api/monitor/product-types`);
                const ptResult = await ptRes.json();
                if (ptResult.code === 0 && ptResult.data) productTypesConfig = ptResult.data;
            } catch {}
        }

        const res = await api.getProcessTemplates();
        tmplData = res.code === 0 ? res.data : {};

        // 获取所有已监控环境列表（用于扫描）
        const listRes = await api.getMonitorList();
        const envs = listRes.code === 0 ? listRes.data : [];
        tmplEnvs = envs;

        renderTemplateModal(envs);
    } catch (err) {
        content.innerHTML = `<div class="tmpl-empty" style="color:var(--r)">加载失败: ${err.message}</div>`;
    }
}

function closeTemplateModal() {
    const modal = document.getElementById('template-modal');
    if (modal) modal.classList.remove('on');
}

function renderTemplateModal(envs) {
    const content = document.getElementById('template-modal-content');
    if (!content) return;

    // 从配置获取产品类型（复用自定义环境的配置）
    const products = productTypesConfig.length > 0 ? productTypesConfig.map(p => p.value) : Object.keys(tmplData || {});
    const productNames = productTypesConfig.length > 0
        ? Object.fromEntries(productTypesConfig.map(p => [p.value, p.label]))
        : { hci: 'HCI', scp: 'SCP' };

    // 获取已配置的版本
    const existingVersions = {};
    products.forEach(p => {
        existingVersions[p] = Object.keys(tmplData[p] || {}).filter(v => !tmplData[p][v].error);
    });


    content.innerHTML = `
        <!-- 扫描区 -->
        <div class="tmpl-scan-bar">
            <select class="tmpl-env-select" id="tmpl-env-select">
                <option value="">选择已监控的环境（扫描进程）</option>
                ${envs.map(e => `<option value="${e.cluster_ip}">${e.cluster_ip} - ${e.product || '未知'}</option>`).join('')}
            </select>
            <dfx-button onclick="tmplScan()" data-kind="default" data-label="扫描进程"></dfx-button>
            <dfx-button onclick="tmplScanClear()" data-kind="default" data-label="清除结果"></dfx-button>
        </div>
        <div id="tmpl-scan-results" style="margin-bottom:16px"></div>

        <!-- 已有模板 -->
        ${products.map(product => `
            <div style="margin-bottom:16px">
                <div style="font-weight:600;font-size:14px;margin-bottom:8px;color:var(--c)">${productNames[product]}</div>
                ${existingVersions[product].length > 0 ? existingVersions[product].map(version => renderTemplateSection(product, version, tmplData[product][version])).join('') : '<div class="tmpl-empty">暂无模板（下方添加）</div>'}
            </div>
        `).join('')}

        <!-- 添加新模板 -->
        <div style="border:1px dashed var(--bd);border-radius:8px;padding:16px;margin-top:8px">
            <div style="font-weight:600;margin-bottom:12px">+ 添加新模板版本</div>
            <div style="display:flex;gap:8px;margin-bottom:12px;flex-wrap:wrap">
                <select id="tmpl-new-product" class="tmpl-env-select" style="flex:none;width:140px">
                    ${productTypesConfig.length > 0 ? productTypesConfig.map(p => `<option value="${p.value}">${p.label}</option>`).join('') : '<option value="hci">HCI</option><option value="scp">SCP</option>'}
                </select>
                <select id="tmpl-new-version" class="tmpl-env-select" style="flex:none;width:140px">
                    <option value="">选择版本</option>
                    ${['6.12.0', '6.11.6', '6.11.3'].map(v => `<option value="${v}">${v}</option>`).join('')}
                </select>
                <dfx-button onclick="tmplNewFromScan()" data-kind="default" data-label="从扫描结果创建"></dfx-button>
                <dfx-button onclick="tmplNewEmpty()" data-kind="default" data-label="创建空模板"></dfx-button>
            </div>
        </div>
    `;
}

function renderTemplateSection(product, version, data) {
    const key = `${product}-${version}`;
    const expanded = tmplExpanded[key] === true;

    if (data.error) {
        return `<div class="tmpl-empty" style="color:var(--r)">${data.error}</div>`;
    }

    const essentialCount = (data.essential || []).length;
    const optionalCount = (data.optional || []).length;
    const badge = data.note ? `<span class="note" style="color:var(--t2);font-size:11px;margin-left:8px">${data.note}</span>` : '';

    return `
        <div style="margin-bottom:8px">
            <div class="tmpl-header ${expanded ? 'open' : ''}" onclick="tmplToggleSection('${key}')">
                <div style="display:flex;align-items:center">
                    <span style="color:var(--t2);margin-right:8px">${expanded ? '▼' : '▶'}</span>
                    <span class="tmpl-title">${product.toUpperCase()} ${version}</span>
                    ${badge}
                </div>
                <div style="display:flex;align-items:center;gap:8px">
                    <span class="tmpl-badge essential">核心 ${essentialCount}</span>
                    <span class="tmpl-badge optional">可选 ${optionalCount}</span>
                    <span style="color:var(--t2);font-size:11px">${data.updatedAt ? new Date(data.updatedAt).toLocaleDateString('zh-CN') : ''}</span>
                </div>
            </div>
            ${expanded ? `
                <div class="tmpl-body">
                    ${data.description ? `<div class="tmpl-desc">${data.description}</div>` : ''}
                    <div style="margin-bottom:12px">
                        <div class="label" style="color:var(--r);font-size:11px;margin-bottom:4px">核心进程</div>
                        <div class="tmpl-proc-list">
                            ${(data.essential || []).length > 0
                                ? data.essential.map(p => `<span class="tmpl-proc ${product}">${shortName(p)}${p.note ? `<span class="note">(${p.note})</span>` : ''}</span>`).join('')
                                : '<span class="tmpl-empty">-</span>'}
                        </div>
                    </div>
                    <div>
                        <div class="label" style="color:var(--g);font-size:11px;margin-bottom:4px">可选进程</div>
                        <div class="tmpl-proc-list">
                            ${(data.optional || []).length > 0
                                ? data.optional.map(p => `<span class="tmpl-proc ${product}">${shortName(p)}${p.note ? `<span class="note">(${p.note})</span>` : ''}</span>`).join('')
                                : '<span class="tmpl-empty">-</span>'}
                        </div>
                    </div>
                    <div style="margin-top:12px;display:flex;gap:8px">
                        <button class="btn btn-sm" onclick="tmplExport('${product}', '${version}')">导出 JSON</button>
                        <button class="btn btn-sm" onclick="tmplEdit('${product}', '${version}')">编辑</button>
                        <button class="btn btn-sm" style="color:var(--r)" onclick="tmplDelete('${product}', '${version}')">删除</button>
                    </div>
                </div>
            ` : ''}
        </div>`;
}

function tmplToggleSection(key) {
    tmplExpanded[key] = tmplExpanded[key] === false ? true : false;
    api.getMonitorList()
        .then(r => {
            if (r.code !== 0) showToast(r.msg || '刷新环境列表失败，已用缓存展开', 'warn');
            else tmplEnvs = r.data || [];
            renderTemplateModal(tmplEnvs);
        })
        .catch(err => {
            showToast(`刷新失败: ${err.message}`, 'error');
            renderTemplateModal(tmplEnvs);
        });
}

async function tmplScan() {
    const envIp = document.getElementById('tmpl-env-select').value;
    if (!envIp) { showToast('请先选择环境', 'warn'); return; }

    const container = document.getElementById('tmpl-scan-results');
    container.innerHTML = '<div style="padding:8px;color:var(--t2);font-size:12px">扫描中，请稍候...</div>';
    tmplScanEnv = envIp;

    try {
        const res = await api.getMonitorProcessesConfig(envIp, { discovery: 1, pageSize: 500 });
        if (res.code !== 0) {
            container.innerHTML = `<div style="padding:8px;color:var(--r);font-size:12px">扫描失败: ${res.msg}</div>`;
            return;
        }

        tmplScanResults = res.data.processes || [];
        const sysCount = tmplScanResults.filter(p => p.isSystem).length;
        const svcCount = tmplScanResults.filter(p => !p.isSystem).length;

        container.innerHTML = `
            <div style="background:var(--row-border);border:1px solid var(--bd);border-radius:8px;padding:12px">
                <div style="margin-bottom:8px">
                    <span style="color:var(--g)">✓ 扫描完成</span>
                    <span style="color:var(--t2);font-size:12px;margin-left:12px">共 ${res.data.totalProcesses} 个进程，服务进程 ${svcCount} 个</span>
                    ${sysCount > 0 ? `<span style="color:var(--t2);font-size:12px;margin-left:8px">（已过滤 ${sysCount} 个系统进程）</span>` : ''}
                </div>
                <div style="display:flex;gap:8px;margin-bottom:8px">
                    <input type="text" id="tmpl-scan-search" class="filter-input" style="flex:1" placeholder="搜索进程..." onkeydown="if(event.key==='Enter')tmplRenderScanResults()">
                    <dfx-button onclick="tmplRenderScanResults()" data-kind="default" data-label="过滤"></dfx-button>
                </div>
                <div id="tmpl-scan-list" style="max-height:300px;overflow-y:auto"></div>
            </div>`;
        tmplRenderScanResults();
    } catch (err) {
        container.innerHTML = `<div style="padding:8px;color:var(--r);font-size:12px">扫描异常: ${err.message}</div>`;
    }
}

// 保存用户已选择的进程（跨过滤条件累积）
let tmplSelectedSet = new Set();

function tmplRenderScanResults() {
    const list = document.getElementById('tmpl-scan-list');
    const search = (document.getElementById('tmpl-scan-search')?.value || '').toLowerCase();
    if (!list) return;

    const filtered = tmplScanResults.filter(p => {
        if (p.isSystem) return false;
        if (search) {
            const matchName = p.name.toLowerCase().includes(search);
            const matchShort = p.shortName.toLowerCase().includes(search);
            const matchPath = (p.path || '').toLowerCase().includes(search);
            const matchGroup = (p.group || '').toLowerCase().includes(search);
            if (!matchName && !matchShort && !matchPath && !matchGroup) return false;
        }
        return true;
    });

    // 保存过滤结果供全选使用
    window._tmplFiltered = filtered;

    if (filtered.length === 0) {
        list.innerHTML = '<div class="tmpl-empty">无结果</div>';
        return;
    }

    list.innerHTML = `
        <div style="display:flex;gap:8px;margin-bottom:8px">
            <button class="btn btn-sm" onclick="tmplSelectAllFiltered()">☑ 全选 (${filtered.length})</button>
            <button class="btn btn-sm" onclick="tmplSelectAllSf()">☑ 全选 /sf/</button>
            <button class="btn btn-sm" onclick="tmplDeselectAll()">☐ 取消全选</button>
            <span style="color:var(--t2);font-size:12px;margin-left:8px">已选 ${tmplSelectedSet.size} 个</span>
        </div>
        ${filtered.map(p => `
        <div class="tmpl-proc-row">
            <input type="checkbox" class="tmpl-scan-cb" value="${p.name}" id="scan-${btoa(p.name).replace(/=/g, '')}" ${tmplSelectedSet.has(p.name) ? 'checked' : ''} onclick="tmplToggleOne('${btoa(p.name).replace(/=/g, '')}', '${p.name.replace(/'/g, "\\'")}')">
            <label for="scan-${btoa(p.name).replace(/=/g, '')}" class="pname">${p.name}</label>
            <span class="pnote">${p.nodeCount} 节点 · ${p.cmdline.substring(0, 60)}...</span>
        </div>`).join('')}`;
}

function tmplToggleOne(id, name) {
    const cb = document.getElementById('scan-' + id);
    if (cb.checked) {
        tmplSelectedSet.add(name);
    } else {
        tmplSelectedSet.delete(name);
    }
    // 更新已选计数
    const span = document.querySelector('#tmpl-scan-list ~ div button + span, #tmpl-scan-list + div button + span');
    if (span) span.textContent = `已选 ${tmplSelectedSet.size} 个`;
}

function tmplSelectAllFiltered() {
    const filtered = window._tmplFiltered || [];
    filtered.forEach(p => {
        const cb = document.getElementById('scan-' + btoa(p.name).replace(/=/g, ''));
        if (cb) cb.checked = true;
        tmplSelectedSet.add(p.name);
    });
    tmplRenderScanResults(); // 刷新显示
}

function tmplSelectAllSf() {
    const filtered = window._tmplFiltered || [];
    filtered.filter(p => (p.path || '').startsWith('/sf/')).forEach(p => {
        const cb = document.getElementById('scan-' + btoa(p.name).replace(/=/g, ''));
        if (cb) cb.checked = true;
        tmplSelectedSet.add(p.name);
    });
    tmplRenderScanResults();
}

function tmplDeselectAll() {
    tmplSelectedSet.clear();
    tmplRenderScanResults();
}

function tmplScanClear() {
    tmplScanResults = [];
    tmplSelectedSet.clear();
    tmplScanEnv = '';
    const container = document.getElementById('tmpl-scan-results');
    if (container) container.innerHTML = '';
}

async function tmplNewFromScan() {
    const product = document.getElementById('tmpl-new-product').value;
    const versionEl = document.getElementById('tmpl-new-version');
    const version = versionEl.value;

    if (!version) { showToast('请选择版本', 'warn'); return; }

    // 从 tmplSelectedSet 获取选中的进程
    const checked = Array.from(tmplSelectedSet);

    if (checked.length === 0) { showToast('请先扫描环境并选择进程', 'warn'); return; }

    const res = await api.saveProcessTemplate(product, version, {
        description: `从 ${tmplScanEnv} 扫描创建（${checked.length} 个进程）`,
        essential: checked,
        optional: [],
    });

    if (res.code === 0) {
        showToast('模板创建成功', 'success');
        tmplScanClear();
        showTemplateModal();
    } else {
        showToast('创建失败: ' + res.msg, 'error');
    }
}

async function tmplNewEmpty() {
    const product = document.getElementById('tmpl-new-product').value;
    const versionEl = document.getElementById('tmpl-new-version');
    const version = versionEl.value;

    if (!version) { showToast('请选择版本', 'warn'); return; }

    const res = await api.saveProcessTemplate(product, version, {
        description: '',
        essential: [],
        optional: [],
    });

    if (res.code === 0) {
        showToast('模板创建成功', 'success');
        showTemplateModal();
    } else {
        showToast('创建失败: ' + res.msg, 'error');
    }
}

function tmplEdit(product, version) {
    const data = tmplData[product]?.[version];
    if (!data || data.error) return;

    const essentialStr = (data.essential || []).map(p => typeof p === 'string' ? p : p.name).join('\n');
    const optionalStr = (data.optional || []).map(p => typeof p === 'string' ? p : p.name).join('\n');

    const modal = document.getElementById('template-modal');
    const content = document.getElementById('template-modal-content');

    content.innerHTML = `
        <div style="padding:16px">
            <div style="font-weight:600;margin-bottom:16px">编辑 ${product.toUpperCase()} ${version}</div>
            <div class="mb2">
                <label style="display:block;margin-bottom:4px;font-size:12px">描述</label>
                <input type="text" id="tmpl-edit-desc" class="filter-input" style="width:100%" value="${data.description || ''}">
            </div>
            <div class="mb2">
                <label style="display:block;margin-bottom:4px;font-size:12px">核心进程（一行一个）</label>
                <textarea id="tmpl-edit-essential" class="filter-input" style="width:100%;height:150px;font-family:monospace;font-size:12px">${essentialStr}</textarea>
            </div>
            <div class="mb2">
                <label style="display:block;margin-bottom:4px;font-size:12px">可选进程（一行一个）</label>
                <textarea id="tmpl-edit-optional" class="filter-input" style="width:100%;height:150px;font-family:monospace;font-size:12px">${optionalStr}</textarea>
            </div>
            <div style="display:flex;gap:8px">
                <button class="btn btn-primary" onclick="tmplSaveEdit('${product}', '${version}')">保存</button>
                <dfx-button onclick="showTemplateModal()" data-kind="default" data-label="取消"></dfx-button>
            </div>
        </div>`;
}

async function tmplSaveEdit(product, version) {
    const description = document.getElementById('tmpl-edit-desc').value;
    const essential = document.getElementById('tmpl-edit-essential').value.split('\n').map(s => s.trim()).filter(Boolean);
    const optional = document.getElementById('tmpl-edit-optional').value.split('\n').map(s => s.trim()).filter(Boolean);

    const res = await api.saveProcessTemplate(product, version, { description, essential, optional });
    if (res.code === 0) {
        showToast('保存成功', 'success');
        showTemplateModal();
    } else {
        showToast('保存失败: ' + res.msg, 'error');
    }
}

function tmplExport(product, version) {
    const data = tmplData[product]?.[version];
    if (!data || data.error) return;

    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `process_template_${product}_${version}.json`;
    a.click();
    URL.revokeObjectURL(url);
}

async function tmplDelete(product, version) {
    if (!confirm(`确定要删除 ${product.toUpperCase()} ${version} 模板吗？`)) return;

    const res = await api.deleteProcessTemplate(product, version);
    if (res.code === 0) {
        showToast('已删除', 'success');
        showTemplateModal();
    } else {
        showToast('删除失败: ' + res.msg, 'error');
    }
}

function shortName(path) {
    return path.split('/').pop();
}

// ==================== 存储维度 SmartTable ====================

const STORAGE_COLUMNS = [
    { key: 'product',     label: '产品',     width: '70px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'version',     label: '版本',     width: '80px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'ip',        label: '节点 IP',    width: '140px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'mount',     label: '挂载点',      width: '180px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'usage',     label: '使用率',      width: '90px',  sortable: true,  filterable: false },
    { key: 'sizeGB',    label: '大小',       width: '90px',  sortable: true,  filterable: false },
    { key: 'availGB',   label: '可用空间',    width: '100px', sortable: true,  filterable: false },
    { key: 'inode',     label: 'inode使用',   width: '100px', sortable: true,  filterable: false },
];

const STORAGE_COLUMNS_DEFAULT = ['product', 'version', 'ip', 'mount', 'usage', 'sizeGB', 'availGB', 'inode'];

async function renderStorageTab(container) {
    container.innerHTML = '<div id="storage-table-container"></div><div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载存储数据..."></dfx-state></div>';

    try {
        const res = await api.getStorageOverview();
        if (res.code !== 0) {
            container.innerHTML = '<div id="storage-table-container"></div><div class="empty" style="padding:40px;text-align:center;color:var(--r)">加载失败: ' + res.msg + '</div>';
            return;
        }
        if (container.isConnected) renderStorageTableContent(container, res.data || {});
    } catch (err) {
        container.innerHTML = '<div id="storage-table-container"></div><div class="empty" style="padding:40px;text-align:center;color:var(--r)">加载异常: ' + err.message + '</div>';
    }
}

function renderStorageTableContent(container, data) {
    let tableData = [];
    const products = Object.keys(data);
    for (const product of products) {
        const versions = Object.keys(data[product] || {});
        for (const version of versions) {
            const group = data[product][version];
            if (group && group.storages) {
                tableData.push(...group.storages.flatMap(node =>
                    (node.filesystems || []).map(fs => ({
                        product,
                        version,
                        ip: node.ip,
                        mount: fs.mount,
                        usage: fs.usage + '%',
                        sizeGB: fs.sizeGB + ' GB',
                        availGB: fs.availGB + ' GB',
                        inode: fs.inode + '%',
                        usage_raw: parseFloat(fs.usage) || 0,
                        inode_raw: parseFloat(fs.inode) || 0,
                    }))
                ));
            }
        }
    }

    if (tableData.length === 0) {
        container.innerHTML = '<div id="storage-table-container"></div><div class="empty" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="empty" data-label="暂无存储监控数据"></dfx-state></div>';
        return;
    }

    const table = new SmartTable({
        containerId: 'storage-table-container',
        columns: STORAGE_COLUMNS,
        data: tableData,
        pageSize: 50,
        defaultVisibleColumns: STORAGE_COLUMNS_DEFAULT,
        renderCell: (row, col) => {
            const val = row[col.key];
            switch (col.key) {
                case 'ip':
                    return '<td><span style="font-family:monospace;font-size:12px;color:var(--c)">' + val + '</span></td>';
                case 'usage':
                    return '<td style="color:' + (parseFloat(row.usage_raw) > 80 ? 'var(--r)' : parseFloat(row.usage_raw) > 60 ? 'var(--y)' : 'var(--g)') + '">' + val + '</td>';
                case 'inode':
                    return '<td style="color:' + (parseFloat(row.inode_raw) > 80 ? 'var(--r)' : parseFloat(row.inode_raw) > 60 ? 'var(--y)' : 'var(--t)') + '">' + val + '</td>';
                default:
                    return '<td>' + (val ?? '-') + '</td>';
            }
        }
    });
    table.render();
}

// ==================== 网络维度 SmartTable ====================

const NETWORK_COLUMNS = [
    { key: 'product',     label: '产品',     width: '70px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'version',     label: '版本',     width: '80px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'ip',        label: '节点 IP',    width: '140px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'totalRxMBps', label: '入流量',    width: '100px', sortable: true,  filterable: false },
    { key: 'totalTxMBps', label: '出流量',    width: '100px', sortable: true,  filterable: false },
    { key: 'rxErr',     label: '入错误',      width: '80px',  sortable: true,  filterable: false },
    { key: 'txErr',     label: '出错误',      width: '80px',  sortable: true,  filterable: false },
    { key: 'tcpConn',   label: 'TCP连接',      width: '90px',  sortable: true,  filterable: false },
    { key: 'interfaces',label: '主要接口',      width: '250px', sortable: false, filterable: false },
];

const NETWORK_COLUMNS_DEFAULT = ['product', 'version', 'ip', 'rxErr', 'txErr', 'interfaces'];

async function renderNetworkTab(container) {
    container.innerHTML = '<div id="network-table-container"></div><div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载网络数据..."></dfx-state></div>';

    try {
        const res = await api.getNetworkOverview();
        if (res.code !== 0) {
            container.innerHTML = '<div id="network-table-container"></div><div class="empty" style="padding:40px;text-align:center;color:var(--r)">加载失败: ' + res.msg + '</div>';
            return;
        }
        if (container.isConnected) renderNetworkTableContent(container, res.data || {});
    } catch (err) {
        container.innerHTML = '<div id="network-table-container"></div><div class="empty" style="padding:40px;text-align:center;color:var(--r)">加载异常: ' + err.message + '</div>';
    }
}

function renderNetworkTableContent(container, data) {
    let tableData = [];
    const products = Object.keys(data);
    for (const product of products) {
        const versions = Object.keys(data[product] || {});
        for (const version of versions) {
            const group = data[product][version];
            if (group && group.networks) {
                tableData.push(...group.networks.map(n => ({
                    product,
                    version,
                    ip: n.ip,
                    totalRxMBps: n.totalRxMBps + ' MB/s',
                    totalTxMBps: n.totalTxMBps + ' MB/s',
                    rxErr: n.rxErr,
                    txErr: n.txErr,
                    tcpConn: n.tcpConn,
                    interfaces: (n.interfaces || []).map(i => i.device + ': ' + i.rx + '/' + i.tx).join('<br>'),
                    rxErr_raw: parseFloat(n.rxErr) || 0,
                    txErr_raw: parseFloat(n.txErr) || 0,
                })));
            }
        }
    }

    if (tableData.length === 0) {
        container.innerHTML = '<div id="network-table-container"></div><div class="empty" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="empty" data-label="暂无网络监控数据"></dfx-state></div>';
        return;
    }

    const table = new SmartTable({
        containerId: 'network-table-container',
        columns: NETWORK_COLUMNS,
        data: tableData,
        pageSize: 50,
        defaultVisibleColumns: NETWORK_COLUMNS_DEFAULT,
        renderCell: (row, col) => {
            const val = row[col.key];
            switch (col.key) {
                case 'ip':
                    return '<td><span style="font-family:monospace;font-size:12px;color:var(--c)">' + val + '</span></td>';
                case 'totalRxMBps':
                    return '<td style="color:var(--g)">' + val + '</td>';
                case 'totalTxMBps':
                    return '<td style="color:var(--c)">' + val + '</td>';
                case 'rxErr':
                    return '<td style="color:' + (parseFloat(row.rxErr_raw) > 0 ? 'var(--r)' : 'var(--t2)') + '">' + val + '</td>';
                case 'txErr':
                    return '<td style="color:' + (parseFloat(row.txErr_raw) > 0 ? 'var(--r)' : 'var(--t2)') + '">' + val + '</td>';
                case 'interfaces':
                    return '<td style="font-size:11px;color:var(--t2)">' + val + '</td>';
                default:
                    return '<td>' + (val ?? '-') + '</td>';
            }
        }
    });
    table.render();
}

// ==================== 资源泄露检测 Tab ====================
let leakListData = [];
let leakListRequest = 0;
let leakFilter = { type: 'all', threshold: 0.9, onlyLeak: true, search: '', minAnnualRise: 50, minTotalRise: 5 };
let expandedClusters = new Set();
let leakRunningClusters = new Map();
const _leakInstancesCache = new Map();
const _nodeProcessCountCache = new Map();
let leakSelectedClusterIp = null;   // 右侧详情面板当前选中集群

function showLeakConfirm(msg) {
    const overlay = document.getElementById('leak-confirm-overlay');
    const msgEl = document.getElementById('leak-confirm-msg');
    if (overlay && msgEl) {
        msgEl.textContent = msg;
        overlay.style.display = 'flex';
    }
}

function hideLeakConfirm() {
    const overlay = document.getElementById('leak-confirm-overlay');
    if (overlay) overlay.style.display = 'none';
}

function openLeakInstancesModal(key) {
    const instances = _leakInstancesCache.get(key);
    if (!instances) return;
    const parts = key.split('::');
    const mode = parts[2];
    const nodeIp = parts[1];
    const days = parseInt(parts[3]) || 7;
    const fromTs = parts[4] || '';
    const toTs = parts[5] || '';
    const product = parts[6] || 'hci';
    const modal = document.getElementById('leak-instances-modal');
    const title = document.getElementById('leak-modal-title');
    const content = document.getElementById('leak-modal-content');
    if (!modal || !title || !content) return;

    title.textContent = nodeIp + ' · ' + (mode === 'leak' ? '泄露实例' : '全部实例') + ' (' + instances.length + ')';

    const rows = instances.map(p => {
        const typeLabel = p.type === 'memory' ? '内存' : '句柄';
        const isLeak = p.is_leak;
        const rColor = p.r_value >= 0.9 ? 'var(--r)' : p.r_value >= 0.85 ? 'var(--y)' : p.r_value >= 0.8 ? 'var(--o)' : 'var(--t2)';
        const leakTag = isLeak
            ? '<span style="background:rgba(239,68,68,0.12);color:var(--r);padding:2px 6px;border-radius:4px;font-size:11px">泄露</span>'
            : '<span style="color:var(--t2);font-size:11px">正常</span>';
        const rowStyle = isLeak ? 'background:rgba(239,68,68,0.04)' : '';
        const viewPanel = 'panel-' + (p.type === 'memory' ? 21 : 23);
        const hasSpecificWindow = fromTs && toTs;
        const timeRange = hasSpecificWindow
            ? (fromTs + '&to=' + toTs)
            : ('now-' + days + 'd&to=now');
        const grafanaUrl = window.location.protocol + '//' + window.location.hostname + ':3000/d/monitor-node-process/e4b8bb-e69cba-e4b88e-e8bf9b-e7a88b-e79b91-e68ea7?var-job=' + encodeURIComponent(nodeIp) + '&var-process=' + encodeURIComponent(p.process) + '&panelId=21&orgId=1&from=' + timeRange + '&timezone=browser&refresh=30s&viewPanel=' + viewPanel;
        const linkText = p.type === 'memory' ? '查看内存' : '查看句柄';
        const linkHtml = isLeak
            ? '<a href="' + grafanaUrl + '" target="_blank" style="color:#60a5fa;font-size:12px;text-decoration:none;background:rgba(59,130,246,0.1);border:1px solid rgba(59,130,246,0.3);border-radius:4px;padding:2px 10px;display:inline-block">' + linkText + '</a>'
            : '<span style="color:var(--t2);font-size:11px">-</span>';
        const knownReason = p.known_reason || '';
        const knownTdId = p.known_td_id || '';
        const knownTooltip = '已知泄露\\n原因: ' + (knownReason || '(未填写)') + '\\nTD: ' + (knownTdId || '(未填写)');
        const knownBadge = p.is_known
            ? '<span style="background:rgba(14,165,233,0.12);color:#0ea5e9;padding:2px 6px;border-radius:4px;font-size:11px;margin-left:6px" title="' + escHtml(knownTooltip) + '">已知</span>'
            : '';
        const annotateBtn = p.is_known
            ? '<button class="btn btn-sm" onclick="openLeakKnownEditModal(' + JSON.stringify(p.process) + ',' + JSON.stringify(knownReason) + ',' + JSON.stringify(knownTdId) + ')" style="font-size:11px;padding:2px 8px">编辑标注</button>'
            : '<button class="btn btn-sm" onclick="openLeakKnownEditModal(' + JSON.stringify(p.process) + ',\'\',\'\')" style="font-size:11px;padding:2px 8px;color:#0ea5e9;border-color:rgba(14,165,233,0.3);background:rgba(14,165,233,0.06)">标注为已知</button>';
        const issuePayload = { clusterIp: parts[0], nodeIp, days, process: p.process, type: p.type, rValue: p.r_value, analysis: p.analysis || '', grafanaUrl, product, fromTs, toTs };
        window._leakIssuePayloads = window._leakIssuePayloads || {};
        const payloadId = 'leak_' + Math.random().toString(36).slice(2, 10);
        window._leakIssuePayloads[payloadId] = issuePayload;
        const issueBtn = isLeak
            ? '<button class="btn btn-sm" onclick="event.stopPropagation();openLeakIssueModal(\'' + payloadId + '\')" style="font-size:11px;padding:2px 8px">Issue</button>'
            : '<span style="color:var(--t2);font-size:11px">-</span>';
        return '<tr style="' + rowStyle + '">' +
            '<td style="padding:8px;font-family:monospace;font-size:12px">' + typeLabel + '</td>' +
            '<td style="padding:8px;font-family:monospace;font-size:12px;color:var(--c)">' + escHtml(p.process) + knownBadge + '</td>' +
            '<td style="padding:8px;font-size:12px">' + leakTag + '</td>' +
            '<td style="padding:8px;font-family:monospace;font-size:12px;color:' + rColor + ';font-weight:600">r=' + p.r_value + '</td>' +
            '<td style="padding:8px;font-size:11px;color:var(--t2);max-width:180px;word-break:break-all">' + (p.analysis || '-') + '</td>' +
            '<td style="padding:8px">' + linkHtml + '</td>' +
            '<td style="padding:8px">' + annotateBtn + '</td>' +
            '<td style="padding:8px">' + issueBtn + '</td></tr>';
    }).join('');

    content.innerHTML = '<table class="data-table" style="font-size:12px">' +
        '<thead><tr><th style="width:70px">类型</th><th style="width:200px">进程实例</th><th style="width:60px">状态</th><th style="width:80px">r值</th><th style="width:200px">分析</th><th style="width:90px">趋势图</th><th style="width:90px">标注</th><th style="width:80px">Issue</th></tr></thead>' +
        '<tbody>' + rows + '</tbody></table>';

    modal.classList.add('on');
}

function openLeakIssueModal(payloadId) {
    const payload = (window._leakIssuePayloads || {})[payloadId];
    if (!payload) { showToast('Issue 数据已失效，请重新打开列表', 'error'); return; }
    if (typeof _openLeakIssueModal === 'function') _openLeakIssueModal(payload);
    else showToast('Issue 模块未加载', 'error');
}

function closeLeakInstancesModal() {
    const modal = document.getElementById('leak-instances-modal');
    if (modal) modal.classList.remove('on');
}

// ==================== mysql 进程监控 Tab ====================
// 数据来源：各节点常驻探针 proc_watch.py 的命中日志，由平台每天 05:00 汇总入库。
// 与其它维度不同，这里展示的是「离散事实」（该环境有没有出现过 mysql 进程），
// 不是 Prometheus 时序指标。

const MYSQL_PROC_STATUS_META = {
    ok:      { label: '有 mysql 进程', color: 'var(--r)' },
    absent:  { label: '无',            color: 'var(--g)' },
    unknown: { label: '未就绪',        color: 'var(--y)' },
    error:   { label: '检查失败',      color: 'var(--y)' }
};

async function renderMysqlProcTab(container) {
    container.innerHTML = `
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:12px">
            <button class="btn btn-primary" id="mp-check-btn" onclick="renderMysqlProcTabCheck()">立即检查</button>
            <span id="mp-run-at" style="color:var(--t2);font-size:12px"></span>
            <span style="margin-left:auto;color:var(--t2);font-size:11px">
                每天 05:00 自动检查；只检查已在「批量操作 → mysql 进程监控」中部署过的环境
            </span>
        </div>
        <div id="mp-content" class="loading" style="padding:40px;text-align:center;color:var(--t2)">加载中...</div>
    `;

    try {
        const res = await fetch(`${API_BASE}/api/mysql-monitor/overview`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        if (container.isConnected) renderMysqlProcContent(data);
    } catch (err) {
        const box = container.querySelector('#mp-content');
        if (box) box.innerHTML = `<div style="padding:40px;text-align:center;color:var(--r)">加载失败: ${err.message}</div>`;
    }
}

async function renderMysqlProcTabCheck() {
    const btn = document.getElementById('mp-check-btn');
    const box = document.getElementById('mp-content');
    if (btn) btn.disabled = true;
    if (box) box.innerHTML = '<div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="正在逐节点读取探针日志..."></dfx-state></div>';
    try {
        const res = await fetch(`${API_BASE}/api/mysql-monitor/check`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
        const s = data.summary || {};
        showToast(`检查完成：${s.total || 0} 个环境，有 mysql ${s.hit || 0} 个`, (s.hit ? 'warn' : 'success'));
        const panel = box?.closest('.monitor-diagnostic-panel');
        if (panel?.isConnected) await renderMysqlProcTab(panel);
    } catch (err) {
        showToast('检查失败: ' + err.message, 'error');
        if (box) box.innerHTML = `<div style="padding:40px;text-align:center;color:var(--r)">检查失败: ${err.message}</div>`;
    } finally {
        if (btn?.isConnected) btn.disabled = false;
    }
}

function renderMysqlProcContent(data) {
    const box = document.getElementById('mp-content');
    if (!box) return;

    const runAtEl = document.getElementById('mp-run-at');
    if (runAtEl) {
        runAtEl.textContent = data.run_at ? `最近检查：${data.run_at}` : '尚未执行过检查';
    }

    const envs = data.envs || [];
    const targets = data.targets || [];

    if (envs.length === 0) {
        const tHtml = targets.length
            ? `<div style="color:var(--t2);font-size:12px;margin-top:12px">已部署 ${targets.length} 个环境，尚无检查结果</div>`
            : '';
        box.innerHTML = `
            <div style="padding:48px 0;text-align:center">
                <div style="font-size:40px;margin-bottom:12px">🐬</div>
                <div style="color:var(--t);font-size:15px;margin-bottom:8px">暂无 mysql 进程监控数据</div>
                <div style="color:var(--t2);font-size:13px">
                    先到「批量操作 → 🐬 mysql 进程监控」勾选环境并发起部署，探针跑起来后这里才会有数据
                </div>
                ${tHtml}
            </div>`;
        return;
    }

    const count = { ok: 0, absent: 0, unknown: 0 };
    envs.forEach(e => { if (count[e.status] !== undefined) count[e.status] += 1; });

    const rows = envs.map(e => {
        const meta = MYSQL_PROC_STATUS_META[e.status] || MYSQL_PROC_STATUS_META.unknown;
        const nodeInfo = e.status === 'ok'
            ? e.hit_nodes.join('、')
            : (e.unknown_nodes.length ? `未就绪：${e.unknown_nodes.join('、')}` : `${e.total_nodes} 个节点`);
        return `<tr>
            <td style="padding:8px 10px;font-family:monospace;font-size:12px">${e.cluster_ip}</td>
            <td style="padding:8px 10px;font-size:12px">${e.env_name || '-'}</td>
            <td style="padding:8px 10px;font-size:12px">${e.arch || '-'}</td>
            <td style="padding:8px 10px;font-size:12px;color:${meta.color};font-weight:600">${meta.label}</td>
            <td style="padding:8px 10px;font-size:12px">${nodeInfo}</td>
            <td style="padding:8px 10px;font-size:11px;color:var(--t2);font-family:monospace;max-width:420px;word-break:break-all">${e.sample || e.error_msg || '-'}</td>
        </tr>`;
    }).join('');

    box.innerHTML = `
        <div style="display:flex;gap:18px;flex-wrap:wrap;padding:8px 14px;margin-bottom:10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:10px;font-size:12px;color:var(--t2)">
            <span>环境 <b style="color:var(--t)">${envs.length}</b></span>
            <span style="color:var(--r)">有 mysql 进程 <b>${count.ok}</b></span>
            <span style="color:var(--g)">无 <b>${count.absent}</b></span>
            <span style="color:var(--y)">未就绪 <b>${count.unknown}</b></span>
            <span class="sep">|</span>
            <span>已部署目标 <b style="color:var(--t)">${targets.length}</b></span>
        </div>
        <div style="border:1px solid var(--bd);border-radius:10px;overflow:auto">
            <table style="width:100%;border-collapse:collapse">
                <thead>
                    <tr style="background:var(--surface-2);text-align:left">
                        <th style="padding:8px 10px;font-size:12px;font-weight:600">环境IP</th>
                        <th style="padding:8px 10px;font-size:12px;font-weight:600">环境名称</th>
                        <th style="padding:8px 10px;font-size:12px;font-weight:600">架构</th>
                        <th style="padding:8px 10px;font-size:12px;font-weight:600">mysql 进程</th>
                        <th style="padding:8px 10px;font-size:12px;font-weight:600">命中节点</th>
                        <th style="padding:8px 10px;font-size:12px;font-weight:600">命中样本 / 原因</th>
                    </tr>
                </thead>
                <tbody>${rows}</tbody>
            </table>
        </div>
    `;
}

async function renderLeakTab(container) {
    container.innerHTML = `
        <style>
            .leak-filter-bar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin-bottom:12px; }
            .leak-type-btn { padding:5px 14px; border-radius:6px; border:1px solid var(--bd); background:var(--bg2); color:var(--t2); font-size:12px; cursor:pointer; }
            .leak-type-btn.active { background:rgba(59,130,246,0.15); border-color:var(--c); color:var(--c); }
            .leak-threshold-inp { background:var(--bg2); color:var(--t); border:1px solid var(--bd); border-radius:6px; padding:5px 10px; font-size:13px; width:70px; }
            .leak-search-inp { background:var(--bg2); color:var(--t); border:1px solid var(--bd); border-radius:6px; padding:6px 12px; font-size:13px; width:200px; }
            .leak-toggle { display:inline-flex; align-items:center; gap:6px; cursor:pointer; font-size:12px; color:var(--t2); user-select:none; }
            .leak-toggle input { accent-color: var(--r); }
            .leak-toggle.on { color:var(--r); }

            /* 两栏布局：左密集网格 + 右详情 */
            .leak-layout { display:grid; grid-template-columns: minmax(0, 42fr) minmax(0, 58fr); gap:12px; align-items:flex-start; }
            .leak-list-panel, .leak-detail-panel {
                background: var(--surface-2); border:1px solid var(--bd); border-radius:10px;
                padding: 10px; min-height: 480px;
            }
            .leak-detail-panel { position: sticky; top: 8px; }

            /* 左侧统计条（顶部 KPI） */
            .leak-stat-strip {
                display: flex; gap: 18px; align-items: center; flex-wrap: wrap;
                padding: 8px 14px; margin-bottom: 10px;
                background: var(--surface-2); border:1px solid var(--bd); border-radius:10px;
                font-size: 12px; color: var(--t2);
            }
            .leak-stat-strip b { color: var(--t); font-weight: 600; font-family: monospace; font-size: 13px; }
            .leak-stat-strip .r b { color: var(--r); }
            .leak-stat-strip .g b { color: var(--g); }
            .leak-stat-strip .y b { color: var(--y); }
            .leak-stat-strip .b b { color: #60a5fa; }
            .leak-stat-strip .sep { color: var(--bd); }
            .leak-stat-strip .filter-hint { margin-left:auto; color: var(--t2); font-size: 11px; }

            /* 列表网格（替代原分组展开列表） */
            .leak-grid {
                display: grid;
                grid-template-columns: repeat(auto-fill, minmax(148px, 1fr));
                gap: 6px;
            }

            /* 卡片项 */
            .leak-item {
                display: flex; flex-direction: column; gap: 4px;
                padding: 8px 10px; cursor: pointer; border-radius: 7px;
                border: 1px solid var(--bd); background: var(--bg);
                transition: background .12s, border-color .12s, transform .08s;
                position: relative;
                min-height: 56px;
            }
            .leak-item:hover { background: var(--bg2); border-color: var(--c); }
            .leak-item.selected { background: rgba(59,130,246,0.10); border-color: rgba(59,130,246,0.55); }
            .leak-item.running { border-left: 3px solid var(--y); padding-left: 8px; }
            .leak-item.has-leak { border-color: rgba(239,68,68,.40); background: rgba(239,68,68,.04); }
            .leak-item.has-leak.selected { background: rgba(239,68,68,.08); border-color: var(--r); }

            .leak-item-row1 { display:flex; align-items:center; gap:6px; }
            .leak-item-ip { font-family: monospace; font-size: 12.5px; color: var(--t); flex: 1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-weight: 500; }
            .leak-item.normal .leak-item-ip { color: var(--t2); font-weight: 400; }
            .leak-item-row2 { display:flex; align-items:center; gap:6px; font-size: 11px; color: var(--t2); }
            .leak-item-meta { display:inline-flex; align-items:center; gap:4px; }
            .leak-item-meta .num-leak { color: var(--r); font-weight: 600; }
            .leak-item-meta .num-ok { color: var(--g); }
            .leak-item-meta .num-nodes { color: var(--t2); }

            /* 环境状态标签：已停用 / 已删除 */
            .leak-env-tag {
                padding: 1px 6px; border-radius: 4px; font-size: 10px; font-weight: 500;
                line-height: 1.4; border: 1px solid;
            }
            .leak-env-tag.disabled { background: rgba(234,179,8,.10); color: var(--y); border-color: rgba(234,179,8,.30); }
            .leak-env-tag.removed { background: rgba(148,163,184,.10); color: #94a3b8; border-color: rgba(148,163,184,.30); }

            /* 4 格风险条 */
            .leak-risk-bars { display: inline-flex; gap: 2px; align-items: flex-end; height: 14px; }
            .leak-risk-bars .bar { width: 3px; background: var(--bd); border-radius: 1px; }
            .leak-risk-bars .bar.h1 { height: 4px; background: var(--y); }
            .leak-risk-bars .bar.h2 { height: 7px; background: #f59e0b; }
            .leak-risk-bars .bar.h3 { height: 10px; background: #ef4444; }
            .leak-risk-bars .bar.h4 { height: 13px; background: var(--r); animation: leakPulse 1.2s ease-in-out infinite; }
            .leak-risk-bars .bar.dim { opacity: .25; background: var(--bd); }
            .leak-item.normal .leak-risk-bars .bar { background: var(--g); opacity: .35; height: 4px; }
            @keyframes leakPulse { 0%,100% { opacity: 1; } 50% { opacity: .45; } }

            /* 右侧详情 */
            .leak-detail-empty { padding: 60px 20px; text-align:center; color: var(--t2); font-size:13px; }
            .leak-detail-head { padding: 4px 4px 12px; border-bottom: 1px solid var(--bd); margin-bottom: 12px; }
            .leak-detail-ip { font-family: monospace; font-size: 16px; font-weight: 700; color: var(--t); }
            .leak-detail-tags { display:flex; gap:6px; flex-wrap:wrap; margin-top:6px; }
            .leak-detail-tag { padding: 2px 8px; border-radius: 6px; font-size: 11px; background: var(--bg2); color: var(--t2); }
            .leak-detail-tag.r { background: rgba(239,68,68,.12); color: var(--r); }
            .leak-detail-tag.g { background: rgba(34,197,94,.10); color: var(--g); }
            .leak-detail-tag.b { background: rgba(59,130,246,.12); color: #60a5fa; }
            .leak-detail-tag.y { background: rgba(234,179,8,.15); color: var(--y); }

            .leak-nodes { display: flex; flex-direction: column; gap: 6px; }
            .leak-node-card {
                border: 1px solid var(--bd); border-radius: 8px; padding: 10px 12px;
                background: var(--bg);
            }
            .leak-node-card.has-leak { border-color: rgba(239,68,68,.35); background: rgba(239,68,68,.04); }
            .leak-node-head { display: flex; align-items: center; gap: 10px; }
            .leak-node-ip { font-family: monospace; font-size: 12.5px; color: var(--c); }
            .leak-node-counts { font-size: 11px; color: var(--t2); }
            .leak-node-counts .leak-num { color: var(--r); font-weight: 600; }

            @keyframes leakSpin { to { transform: rotate(360deg); } }
        </style>

        <div id="leak-confirm-overlay" style="display:none;position:fixed;inset:0;background:var(--shadow);z-index:9998;align-items:center;justify-content:center">
            <div style="background:var(--surface-2);border:1px solid var(--bd);border-radius:12px;padding:28px 36px;max-width:380px;width:90%;text-align:center;box-shadow:0 8px 32px var(--overlay)">
                <div style="font-size:36px;margin-bottom:14px">⚠️</div>
                <div id="leak-confirm-msg" style="color:var(--t);font-size:14px;line-height:1.7;margin-bottom:24px"></div>
                <button onclick="hideLeakConfirm()" style="background:#60a5fa;color:#fff;border:none;border-radius:8px;padding:9px 36px;font-size:14px;cursor:pointer">确定</button>
            </div>
        </div>

        <div class="leak-stat-strip" id="leak-stat-strip" style="display:none"></div>

        <div class="control-panel" style="padding:10px 16px;margin-bottom:10px">
            <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">
                <input type="text" id="leak-search" class="leak-search-inp" placeholder="🔍 搜索 IP / 产品 / 版本" oninput="onLeakSearchInput(this.value)" value="${leakFilter.search || ''}">
                <span style="font-size:12px;color:var(--t2);margin-left:6px">类型:</span>
                <button class="leak-type-btn active" id="leak-type-all" onclick="setLeakType('all')">全部</button>
                <button class="leak-type-btn" id="leak-type-memory" onclick="setLeakType('memory')">内存</button>
                <button class="leak-type-btn" id="leak-type-handle" onclick="setLeakType('handle')">句柄</button>
                <span style="font-size:12px;color:var(--t2);margin-left:6px;margin-right:4px">相关系数 ≥</span>
                <input type="number" id="leak-threshold" class="leak-threshold-inp" value="0.9" min="0" max="1" step="0.01" oninput="if(this.value>1)this.value=1" onkeydown="if(event.key==='Enter')loadLeakList()">
                <span style="font-size:12px;color:var(--t2);margin-left:6px;margin-right:4px">年涨幅 ≥</span>
                <input type="number" id="leak-min-annual" class="leak-threshold-inp" value="${leakFilter.minAnnualRise}" min="0" max="1000" step="10" onkeydown="if(event.key==='Enter')loadLeakList()">
                <span style="font-size:11px;color:var(--t2)">%</span>
                <span style="font-size:12px;color:var(--t2);margin-left:6px;margin-right:4px">全程涨幅 ≥</span>
                <input type="number" id="leak-min-total" class="leak-threshold-inp" value="${leakFilter.minTotalRise}" min="0" max="100" step="1" onkeydown="if(event.key==='Enter')loadLeakList()">
                <span style="font-size:11px;color:var(--t2)">%</span>
                <dfx-button onclick="loadLeakList()" data-kind="default" data-label="筛选"></dfx-button>
                <label class="leak-toggle ${leakFilter.onlyLeak ? 'on' : ''}" id="leak-only-toggle">
                    <input type="checkbox" ${leakFilter.onlyLeak ? 'checked' : ''} onchange="toggleLeakOnly(this.checked)"> 仅看有泄露
                </label>
                <dfx-button onclick="showAllLeakClusters()" data-kind="default" data-label="一键列出所有泄露" data-icon="checks"></dfx-button>
                <button class="btn btn-sm" onclick="openLeakExcludeModal()" id="leak-exclude-btn" style="font-size:12px">排除进程</button>
                <button class="btn btn-sm" onclick="openLeakKnownModal()" id="leak-known-btn" style="font-size:12px">已知标注</button>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;padding-top:8px;border-top:1px dashed var(--bd)">
                <span style="font-size:12px;color:var(--t2)">手动检测:</span>
                <select id="leak-cluster-select" style="background:var(--surface-2);color:var(--t);border:1px solid var(--bd);border-radius:6px;padding:5px 10px;min-width:200px;font-size:12px">
                    <option value="">加载中...</option>
                </select>
                <select id="leak-days-select" style="background:var(--surface-2);color:var(--t);border:1px solid var(--bd);border-radius:6px;padding:5px 10px;font-size:12px">
                    <option value="1">1天</option>
                    <option value="3">3天</option>
                    <option value="7" selected>7天</option>
                </select>
                <button class="btn btn-primary" id="leak-run-btn" onclick="runLeakCheck()" style="font-size:12px;padding:5px 14px">检测</button>
                <span id="leak-status" style="color:var(--y);font-size:12px"></span>
            </div>
        </div>

        <div class="leak-layout">
            <div class="leak-list-panel" id="leak-list-section">
                <div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>
            </div>
            <div class="leak-detail-panel" id="leak-detail-section">
                <div class="leak-detail-empty">点击左侧集群查看详情</div>
            </div>
        </div>
    `;

    await loadLeakList();
}

let _leakSearchDebounce = null;
function onLeakSearchInput(v) {
    leakFilter.search = (v || '').trim();
    clearTimeout(_leakSearchDebounce);
    _leakSearchDebounce = setTimeout(() => { renderLeakList(); }, 150);
}

function toggleLeakOnly(checked) {
    leakFilter.onlyLeak = !!checked;
    const t = document.getElementById('leak-only-toggle');
    if (t) t.classList.toggle('on', checked);
    renderLeakList();
}

async function loadLeakList() {
    const section = document.getElementById('leak-list-section');
    if (!section) return;
    const request = ++leakListRequest;
    const raw = document.getElementById('leak-threshold')?.value;
    const parsed = parseFloat(raw === '' || raw == null ? 0.9 : raw);
    const thresh = Math.min(1, Math.max(0, isNaN(parsed) ? 0.9 : parsed));
    leakFilter.threshold = thresh;

    // 最小意义涨幅（年涨幅%、全程涨幅%）
    const rawAnnual = document.getElementById('leak-min-annual')?.value;
    const annualNum = parseFloat(rawAnnual === '' || rawAnnual == null ? 50 : rawAnnual);
    leakFilter.minAnnualRise = Math.min(1000, Math.max(0, isNaN(annualNum) ? 50 : annualNum));
    const rawTotal = document.getElementById('leak-min-total')?.value;
    const totalNum = parseFloat(rawTotal === '' || rawTotal == null ? 5 : rawTotal);
    leakFilter.minTotalRise = Math.min(100, Math.max(0, isNaN(totalNum) ? 5 : totalNum));

    section.innerHTML = '<div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';
    try {
        const res = await api.getLeakList('', leakFilter.type, leakFilter.threshold, {
            annualRise: leakFilter.minAnnualRise / 100,   // % → 0.xx
            totalRise: leakFilter.minTotalRise / 100
        });
        if (!section.isConnected || request !== leakListRequest) return;
        if (res.code !== 0) { section.innerHTML = `<div class="empty" style="color:var(--r);padding:20px">加载失败: ${res.msg || '接口暂不可用'}</div>`; return; }
        leakListData = Array.isArray(res.data) ? res.data : [];

        // Prefetch node process counts from Prometheus for expanded clusters (parallel)
        const expandedIps = new Set();
        for (const c of leakListData) {
            if (expandedClusters.has(c.cluster_ip)) {
                Object.keys(c.all_nodes || {}).forEach(ip => expandedIps.add(ip));
            }
        }
        if (expandedIps.size > 0) {
            await Promise.allSettled([...expandedIps].map(ip =>
                api.getNodeProcessCount(ip).then(r => {
                    _nodeProcessCountCache.set(ip, r.data?.process_count || 0);
                }).catch(() => {})
            ));
        }

        if (!section.isConnected || request !== leakListRequest) return;

        // Populate cluster dropdown from loaded data
        const select = document.getElementById('leak-cluster-select');
        if (select && leakListData.length > 0) {
            const currentVal = select.value;
            select.innerHTML = leakListData.map(c =>
                `<option value="${c.cluster_ip}">${c.cluster_ip}</option>`
            ).join('');
            if (currentVal) select.value = currentVal;
        } else if (select) {
            // 该环境还没有检测记录（如刚接入/ACG）时，退回已接入监控的环境清单，
            // 否则下拉框会一直停在「加载中...」，手动检测无从选择。
            await fillLeakSelectFromMonitorList(select);
        }

        renderLeakList();
    } catch (err) {
        section.innerHTML = `<div class="empty" style="color:var(--r);padding:20px">加载失败: ${err.message}</div>`;
    }
}

/**
 * 用本产品已接入监控的环境填手动检测下拉框（无泄露历史时的数据源）。
 * 只保留登记了节点的环境，和「接入管理」同源。
 */
async function fillLeakSelectFromMonitorList(select) {
    try {
        const list = await api.getMonitorList();
        const envs = list.code === 0 ? (list.data || []) : [];
        const ips = envs.filter(env => {
            let nodes = env.monitor_nodes;
            if (typeof nodes === 'string') {
                try { nodes = JSON.parse(nodes); } catch { nodes = null; }
            }
            return Object.keys(nodes?.nodes || {}).length > 0;
        }).map(env => env.cluster_ip).filter(Boolean);
        const unique = [...new Set(ips)];
        select.innerHTML = unique.length
            ? unique.map(ip => `<option value="${ip}">${ip}</option>`).join('')
            : '<option value="">暂无可检测环境</option>';
    } catch {
        select.innerHTML = '<option value="">暂无可检测环境</option>';
    }
}

function renderLeakList() {
    const section = document.getElementById('leak-list-section');
    const detailEl = document.getElementById('leak-detail-section');
    const statEl = document.getElementById('leak-stat-strip');
    if (!section) return;

    if (leakListData.length === 0) {
        section.innerHTML = `
            <div class="empty" style="padding:30px;text-align:center;color:var(--t2)">
                <div style="font-size:32px;margin-bottom:8px">📊</div>
                <div>暂无检测记录</div>
                <div style="font-size:12px;margin-top:4px">点击「检测」发起资源泄露分析</div>
            </div>`;
        if (detailEl) detailEl.innerHTML = '<div class="leak-detail-empty">点击左侧集群查看详情</div>';
        if (statEl) statEl.style.display = 'none';
        return;
    }

    const totalClusters = leakListData.length;
    const totalLeaks = leakListData.filter(c => c.has_leak).length;
    const totalLeakProcesses = leakListData.reduce((sum, c) => sum + (c.leak_count || 0), 0);
    const totalProcesses = leakListData.reduce((sum, c) => sum + (c.total_process_count || 0), 0);
    const totalNormal = totalClusters - totalLeaks;

    // 搜索过滤
    const q = (leakFilter.search || '').toLowerCase();
    let filtered = q
        ? leakListData.filter(c => {
            const ip = (c.cluster_ip || '').toLowerCase();
            const product = (c.product || '').toLowerCase();
            const version = (c.version || '').toLowerCase();
            return ip.includes(q) || product.includes(q) || version.includes(q);
        })
        : leakListData.slice();

    // 仅看有泄露 → 隐藏正常
    if (leakFilter.onlyLeak) {
        filtered = filtered.filter(c => c.has_leak);
    }

    // 排序：有泄露优先 → 泄露进程数降序 → 启用监控优先 → IP 升序
    filtered.sort((a, b) => {
        if (!!a.has_leak !== !!b.has_leak) return a.has_leak ? -1 : 1;
        const d = (b.leak_count || 0) - (a.leak_count || 0);
        if (d !== 0) return d;
        const ae = a.monitor_enabled === false ? 0 : 1;
        const be = b.monitor_enabled === false ? 0 : 1;
        if (ae !== be) return be - ae;
        return (a.cluster_ip || '').localeCompare(b.cluster_ip || '');
    });

    // 渲染风险条（4 格，按 leak_count 0/1/2/3/4+ 映射）
    function riskBars(leakCount) {
        const n = Math.min(4, Math.max(0, leakCount || 0));
        const cls = ['', 'h1', 'h2', 'h3', 'h4'][n];
        let html = '<div class="leak-risk-bars">';
        for (let i = 1; i <= 4; i++) {
            html += `<div class="bar ${i <= n ? cls : 'dim'}"></div>`;
        }
        return html + '</div>';
    }

    // 卡片渲染
    const nodeCount = c => Object.keys(c.all_nodes || {}).filter(k => k.includes('.')).length;
    function itemHtml(c) {
        const ip = c.cluster_ip;
        const isRunning = !!(c._running || leakRunningClusters.has(ip));
        const selected = leakSelectedClusterIp === ip ? 'selected' : '';
        const leakCount = c.leak_count || 0;
        const isLeak = !!c.has_leak;
        const cls = ['leak-item', isLeak ? 'has-leak' : 'normal', selected, isRunning ? 'running' : ''].filter(Boolean).join(' ');
        const meta = isLeak
            ? `<span class="num-leak">⚠ ${leakCount} 泄露</span><span class="num-nodes">· ${nodeCount(c)} 节点</span>`
            : `<span class="num-ok">✓ 正常</span><span class="num-nodes">· ${nodeCount(c)} 节点</span>`;
        const runningTag = isRunning
            ? `<span style="display:inline-block;animation:leakSpin .8s linear infinite;color:var(--y);font-size:11px" title="正在检测">⟳</span>`
            : '';
        // 状态标签
        let envStatusTag = '';
        if (c.env_exists === false) {
            envStatusTag = `<span class="leak-env-tag removed" title="该环境已从环境列表中移除">删</span>`;
        } else if (c.monitor_enabled === false) {
            envStatusTag = `<span class="leak-env-tag disabled" title="该环境当前未启用监控">停</span>`;
        }
        const runTypeTag = c.run_type === 1 ? '<span style="color:var(--y);font-size:10px" title="手动检测">M</span>' : '';
        return `
            <div class="${cls}" onclick="selectLeakCluster('${ip}')">
                <div class="leak-item-row1">
                    ${riskBars(leakCount)}
                    <span class="leak-item-ip">${ip}</span>
                    ${runningTag}${runTypeTag}
                </div>
                <div class="leak-item-row2">
                    <span class="leak-item-meta">${meta}</span>
                    ${envStatusTag}
                </div>
            </div>`;
    }

    // 网格渲染（替代原分组展开列表）
    let html = '';
    if (filtered.length > 0) {
        html = `<div class="leak-grid">${filtered.map(itemHtml).join('')}</div>`;
    } else {
        const reason = leakFilter.onlyLeak
            ? '当前过滤条件下无有泄露集群，可取消「仅看有泄露」查看全部'
            : (q ? '无匹配集群' : '暂无数据');
        html = `<div class="empty" style="padding:30px;text-align:center;color:var(--t2);font-size:12px">${reason}</div>`;
    }
    section.innerHTML = html;

    // 顶部统计带
    if (statEl) {
        statEl.style.display = 'flex';
        const enabledCount = leakListData.filter(c => c.monitor_enabled === true).length;
        const removedCount = leakListData.filter(c => c.env_exists === false).length;
        const disabledCount = leakListData.filter(c => c.env_exists !== false && c.monitor_enabled === false).length;
        const historyHint = enabledCount < totalClusters
            ? `<span title="当前未启用监控的环境（含已停用 / 已删除）">历史 <b>${totalClusters - enabledCount}</b></span>`
            : '';
        const envStatusHint = (disabledCount > 0 || removedCount > 0) && enabledCount < totalClusters
            ? `<span class="filter-hint" style="margin:0">（停用 ${disabledCount} / 删除 ${removedCount}）</span>`
            : '';
        statEl.innerHTML = `
            <span class="g">启用监控 <b>${enabledCount}</b></span>
            ${historyHint} ${envStatusHint}
            <span class="sep">|</span>
            <span>已检测 <b>${totalClusters}</b></span>
            <span class="r">有泄露 <b>${totalLeaks}</b></span>
            <span class="y">泄露进程 <b>${totalLeakProcesses}</b></span>
            <span class="b">检测进程 <b>${totalProcesses}</b></span>
            <span class="g">正常 <b>${totalNormal}</b></span>
            ${(q || leakFilter.onlyLeak) ? `<span class="filter-hint">筛选 ${filtered.length}/${totalClusters}</span>` : ''}
        `;
    }

    // 默认选中：若当前未选中或选中项已被过滤掉，则自动选第一个（泄露优先排序后第一个就是最严重的）
    const currentSelectedVisible = leakSelectedClusterIp && filtered.find(c => c.cluster_ip === leakSelectedClusterIp);
    if (!currentSelectedVisible) {
        leakSelectedClusterIp = filtered.length > 0 ? filtered[0].cluster_ip : null;
        if (leakSelectedClusterIp) {
            section.querySelectorAll('.leak-item').forEach(el => {
                el.classList.toggle('selected', el.getAttribute('onclick').includes(`'${leakSelectedClusterIp}'`));
            });
        }
    }
    renderLeakDetail();
}

function selectLeakCluster(ip) {
    leakSelectedClusterIp = ip;
    // 同步选中样式
    document.querySelectorAll('#leak-list-section .leak-item').forEach(el => {
        const onclick = el.getAttribute('onclick') || '';
        el.classList.toggle('selected', onclick.includes(`'${ip}'`));
    });
    renderLeakDetail();
}

function renderLeakDetail() {
    const el = document.getElementById('leak-detail-section');
    if (!el) return;
    if (!leakSelectedClusterIp) {
        el.innerHTML = '<div class="leak-detail-empty">当前无有泄露集群<br><span style="font-size:11px;opacity:.7">取消「仅看有泄露」可查看全部</span></div>';
        return;
    }
    const cluster = leakListData.find(c => c.cluster_ip === leakSelectedClusterIp);
    if (!cluster) {
        el.innerHTML = '<div class="leak-detail-empty">未找到集群数据</div>';
        return;
    }

    const hasLeak = !!cluster.has_leak;
    const timeStr = cluster.run_at ? new Date(cluster.run_at.replace(' ', 'T')).toLocaleString('zh-CN', { hour12: false }) : '—';
    const typeTag = cluster.run_type === 1 ? '手动' : '自动';
    const leakTag = hasLeak
        ? `<span class="leak-detail-tag r">⚠ ${cluster.leak_count || 0} 个泄露进程</span>`
        : `<span class="leak-detail-tag g">✓ 无泄露</span>`;

    // 节点卡片渲染
    const nodeIps = Object.keys(cluster.all_nodes || {});
    let nodesHtml = '';
    if (nodeIps.length === 0) {
        nodesHtml = '<div style="padding:20px;text-align:center;color:var(--t2);font-size:12px">无节点数据</div>';
    } else {
        // 预取缺失的进程数
        const missingIps = nodeIps.filter(ip => !_nodeProcessCountCache.has(ip));
        if (missingIps.length > 0) {
            Promise.allSettled(missingIps.map(ip =>
                api.getNodeProcessCount(ip).then(r => {
                    _nodeProcessCountCache.set(ip, r.data?.process_count || 0);
                    const span = document.querySelector(`[data-leak-node="${ip}"] [data-total-count]`);
                    if (span) span.textContent = r.data?.process_count || 0;
                }).catch(() => {})
            ));
        }
        nodesHtml = '<div class="leak-nodes">' + nodeIps.map(nodeIp => {
            const allProcs = cluster.all_nodes[nodeIp] || [];
            const leakProcs = allProcs.filter(p => p.is_leak);
            const totalCount = _nodeProcessCountCache.get(nodeIp) || 0;
            const leakKey = cluster.cluster_ip + '::' + nodeIp + '::leak::' + (cluster.days || 7) + '::' + (cluster.from_ts || '') + '::' + (cluster.to_ts || '') + '::' + (cluster.product || 'hci');
            _leakInstancesCache.set(leakKey, leakProcs);

            const leakBtn = leakProcs.length > 0
                ? `<button class="btn btn-sm" onclick="openLeakInstancesModal('${leakKey}')" style="font-size:11px;background:rgba(239,68,68,0.1);color:var(--r);border-color:rgba(239,68,68,0.3);margin-left:auto">查看泄露进程 (${leakProcs.length})</button>`
                : '';

            return `
                <div class="leak-node-card ${leakProcs.length > 0 ? 'has-leak' : ''}" data-leak-node="${nodeIp}">
                    <div class="leak-node-head">
                        <span class="leak-node-ip">${nodeIp}</span>
                        <span class="leak-node-counts">
                            全部 <span data-total-count>${totalCount || '—'}</span>
                            ${leakProcs.length > 0 ? `· <span class="leak-num">泄露 ${leakProcs.length}</span>` : '· <span style="color:var(--g)">无泄露</span>'}
                        </span>
                        ${leakBtn}
                    </div>
                </div>`;
        }).join('') + '</div>';
    }

    el.innerHTML = `
        <div class="leak-detail-head">
            <div class="leak-detail-ip">${cluster.cluster_ip}</div>
            <div class="leak-detail-tags">
                ${leakTag}
                <span class="leak-detail-tag b">${typeTag}</span>
                <span class="leak-detail-tag">${cluster.days || 7}天</span>
                ${cluster.time_range ? `<span class="leak-detail-tag">${cluster.time_range}</span>` : ''}
                <span class="leak-detail-tag" style="background:transparent;color:var(--t2);border:1px dashed var(--bd)">${timeStr}</span>
            </div>
        </div>
        <div style="font-size:11px;color:var(--t2);margin-bottom:6px;text-transform:uppercase;letter-spacing:.5px">节点 (${nodeIps.length})</div>
        ${nodesHtml}
    `;
}

function setLeakType(type) {
    leakFilter.type = type;
    ['all','memory','handle'].forEach(t => {
        const btn = document.getElementById('leak-type-' + t);
        if (btn) btn.classList.toggle('active', t === type);
    });
    const raw = document.getElementById('leak-threshold')?.value;
    const parsed = parseFloat(raw === '' || raw == null ? 0.9 : raw);
    const thresh = Math.min(1, Math.max(0, isNaN(parsed) ? 0.9 : parsed));
    leakFilter.threshold = thresh;
    // Clear node process count cache so new expanded clusters get fresh counts
    _nodeProcessCountCache.clear();
    loadLeakList();
}

function showAllLeakClusters() {
    const raw = document.getElementById('leak-threshold')?.value;
    const parsed = parseFloat(raw === '' || raw == null ? 0.9 : raw);
    const thresh = Math.min(1, Math.max(0, isNaN(parsed) ? 0.9 : parsed));
    leakFilter.threshold = thresh;
    leakFilter.onlyLeak = true;
    const t = document.getElementById('leak-only-toggle');
    if (t) t.classList.add('on');
    const cb = t?.querySelector('input');
    if (cb) cb.checked = true;
    setLeakType('all');
}

async function runLeakCheck() {
    const clusterIp = document.getElementById('leak-cluster-select').value;
    const days = parseInt(document.getElementById('leak-days-select').value);
    if (!clusterIp) { showLeakConfirm('请先选择一个集群'); return; }

    const localRunning = leakRunningClusters.has(clusterIp);
    const backendRunning = leakListData.some(c => c.cluster_ip === clusterIp && (c._running || c.running));
    if (localRunning || backendRunning) {
        showLeakConfirm(clusterIp + ' 正在检测中，请稍候（可检测其他集群）');
        return;
    }

    const statusEl = document.getElementById('leak-status');
    const btn = document.getElementById('leak-run-btn');
    leakRunningClusters.set(clusterIp, { statusEl });
    statusEl.textContent = '';
    delete statusEl.dataset.state;

    let completed = false;
    const entry = leakListData.find(c => c.cluster_ip === clusterIp);
    if (entry) {
        entry._running = true;
    } else {
        leakListData.unshift({ cluster_ip: clusterIp, days, _running: true, _placeholder: true, all_nodes: {}, nodes: [] });
    }
    renderLeakList();

    try {
        const res = await api.getResourceLeakCheck(clusterIp, days);
        if (res.code === 1 && (res.msg || '').includes('正在检测')) {
            showLeakConfirm(clusterIp + ' 正在检测中，请稍候（可检测其他集群）');
            leakRunningClusters.delete(clusterIp);
            const d = leakListData.find(c => c.cluster_ip === clusterIp);
            if (d) d._running = false;
            if (!d) leakListData.shift();
            statusEl.textContent = '';
            renderLeakList();
            return;
        }
        if (res.code !== 0) {
            statusEl.style.color = 'var(--r)';
            statusEl.dataset.state = 'error';
            statusEl.textContent = '⚠ ' + clusterIp + ' 失败: ' + res.msg;
            return;
        }
        completed = true;
        statusEl.style.color = '';
        statusEl.dataset.state = 'ok';
        statusEl.innerHTML = '<span style="color:var(--g)">✓ ' + clusterIp + ' 检测完成</span>';
        await loadLeakList();
        renderLeakList();
    } catch (err) {
        statusEl.style.color = 'var(--r)';
        statusEl.dataset.state = 'error';
        statusEl.textContent = '⚠ ' + clusterIp + ' 失败: ' + err.message;
    } finally {
        leakRunningClusters.delete(clusterIp);
        // 检测失败时移除占位集群，避免无数据的集群被当成正常结果显示
        const phIdx = leakListData.findIndex(c => c.cluster_ip === clusterIp && c._placeholder);
        if (phIdx >= 0) leakListData.splice(phIdx, 1);
        const d = leakListData.find(c => c.cluster_ip === clusterIp);
        if (d) d._running = false;
        if (completed) {
            statusEl.textContent = '';
            delete statusEl.dataset.state;
        }
        renderLeakList();
    }
}

// ===== 资源泄露 - 排除进程配置 =====
let _leakExcludeProcesses = null;
let _leakExcludeListenersSetup = false;
let _leakExcludeCurrentMatches = [];
let _leakExcludeHighlightIdx = -1;
let _leakExcludeSelected = false; // 标记当前输入是否来自下拉选中
let _leakExcludePatternSet = new Set(); // 已排除的进程名集合

async function openLeakExcludeModal() {
    const modal = document.getElementById('leak-exclude-modal');
    modal.style.display = 'flex';
    await renderLeakExcludeList();

    if (!_leakExcludeProcesses) {
        try {
            const res = await api.getAllPrometheusProcesses();
            _leakExcludeProcesses = (res.code === 0 && res.data) ? res.data : [];
        } catch (e) {
            _leakExcludeProcesses = [];
        }
    }

    if (!_leakExcludeListenersSetup) {
        setupLeakExcludeListeners();
        _leakExcludeListenersSetup = true;
    }

    // 每次打开时重置状态
    _leakExcludeSelected = false;
    document.getElementById('leak-exclude-pattern').value = '';
    hideLeakExcludeSuggest();
}

function closeLeakExcludeModal() {
    document.getElementById('leak-exclude-modal').style.display = 'none';
    hideLeakExcludeSuggest();
    if (monitorCurrentTab === 'diagnostics' && monitorDiagnosticTab === 'leak') loadLeakList();
}

function hideLeakExcludeSuggest() {
    const s = document.getElementById('leak-exclude-suggest');
    if (s) { s.style.display = 'none'; _leakExcludeCurrentMatches = []; _leakExcludeHighlightIdx = -1; }
}

function selectLeakExcludeItem(pattern) {
    document.getElementById('leak-exclude-pattern').value = pattern;
    _leakExcludeSelected = true;
    hideLeakExcludeSuggest();
}

function setupLeakExcludeListeners() {
    const input = document.getElementById('leak-exclude-pattern');
    const suggest = document.getElementById('leak-exclude-suggest');

    // 阻止 blur 导致下拉选项点击失败
    suggest.addEventListener('mousedown', e => e.preventDefault());

    input.addEventListener('input', async () => {
        _leakExcludeSelected = false;
        const val = input.value.trim();
        if (!val) { hideLeakExcludeSuggest(); return; }

        if (!_leakExcludeProcesses) {
            try {
                const res = await api.getAllPrometheusProcesses();
                _leakExcludeProcesses = (res.code === 0 && res.data) ? res.data : [];
            } catch (e) {
                _leakExcludeProcesses = [];
            }
        }

        const lower = val.toLowerCase();
        _leakExcludeCurrentMatches = _leakExcludeProcesses.filter(p => p.toLowerCase().includes(lower));
        _leakExcludeHighlightIdx = -1;
        if (_leakExcludeCurrentMatches.length === 0) { hideLeakExcludeSuggest(); return; }
        suggest.innerHTML = _leakExcludeCurrentMatches.slice(0, 50).map((p, i) =>
            `<div class="leak-suggest-item" data-idx="${i}" style="padding:7px 12px;font-size:12px;font-family:monospace;cursor:pointer;border-bottom:1px solid var(--bd);word-break:break-all;transition:background 0.1s">${escHtml(p)}</div>`
        ).join('');
        suggest.style.display = 'block';
        updateLeakExcludeHighlight();
    });

    input.addEventListener('keydown', e => {
        const count = _leakExcludeCurrentMatches.length;
        if (e.key === 'ArrowDown') { e.preventDefault(); _leakExcludeHighlightIdx = (_leakExcludeHighlightIdx + 1) % count; updateLeakExcludeHighlight(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); _leakExcludeHighlightIdx = (_leakExcludeHighlightIdx - 1 + count) % count; updateLeakExcludeHighlight(); }
        else if (e.key === 'Enter') {
            if (_leakExcludeHighlightIdx >= 0 && _leakExcludeCurrentMatches[_leakExcludeHighlightIdx]) {
                selectLeakExcludeItem(_leakExcludeCurrentMatches[_leakExcludeHighlightIdx]);
            } else {
                addLeakExclude();
            }
        }
        else if (e.key === 'Escape') hideLeakExcludeSuggest();
    });

    // 点击下拉选项
    suggest.addEventListener('click', e => {
        const item = e.target.closest('.leak-suggest-item');
        if (!item) return;
        const idx = parseInt(item.getAttribute('data-idx'), 10);
        if (_leakExcludeCurrentMatches[idx]) selectLeakExcludeItem(_leakExcludeCurrentMatches[idx]);
    });

    // 点击弹窗背景关闭建议（不在输入框/建议区时）
    document.getElementById('leak-exclude-modal').addEventListener('click', e => {
        const target = e.target;
        const inputWrapper = document.querySelector('#leak-exclude-modal [style*="position:relative"]');
        if (inputWrapper && (inputWrapper.contains(target) || target === inputWrapper)) return;
        hideLeakExcludeSuggest();
    });
}

function updateLeakExcludeHighlight() {
    const suggest = document.getElementById('leak-exclude-suggest');
    suggest.querySelectorAll('.leak-suggest-item').forEach((item, i) => {
        item.style.background = (i === _leakExcludeHighlightIdx) ? 'rgba(0,212,255,0.15)' : '';
        item.style.color = (i === _leakExcludeHighlightIdx) ? 'var(--c)' : '';
    });
}

async function renderLeakExcludeList() {
    const list = document.getElementById('leak-exclude-list');
    try {
        const res = await api.getLeakExcludedProcesses();
        // 更新本地已排除进程缓存
        _leakExcludePatternSet = new Set((res.data || []).map(item => item.pattern));
        if (res.code !== 0 || !res.data) {
            list.innerHTML = `
            <table style="width:100%;border-collapse:collapse">
                <thead><tr style="font-size:12px;color:var(--t2);font-weight:500;text-align:left">
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd)">进程名</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:160px">原因</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:120px">添加时间</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:50px"></th>
                </tr></thead>
                <tbody><tr><td colspan="4" style="color:var(--r);padding:16px;text-align:center;font-size:13px">加载失败${res.msg ? ': ' + escHtml(res.msg) : ''}</td></tr></tbody>
            </table>`;
            return;
        }
        const items = res.data;
        if (items.length === 0) {
            list.innerHTML = `
            <table style="width:100%;border-collapse:collapse">
                <thead><tr style="font-size:12px;color:var(--t2);font-weight:500;text-align:left">
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd)">进程名</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:160px">原因</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:120px">添加时间</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:50px"></th>
                </tr></thead>
                <tbody><tr><td colspan="4" style="color:var(--t2);padding:16px;text-align:center;font-size:13px">暂无排除进程</td></tr></tbody>
            </table>`;
            return;
        }
        list.innerHTML = `
            <table style="width:100%;border-collapse:collapse">
                <thead><tr style="font-size:12px;color:var(--t2);font-weight:500;text-align:left">
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd)">进程名</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:160px">原因</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:120px">添加时间</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:50px"></th>
                </tr></thead>
                <tbody>
                    ${items.map(item => `
                    <tr data-pattern="${attrEscape(item.pattern)}">
                        <td style="padding:6px 8px;font-family:monospace;font-size:12px;word-break:break-all;border-bottom:1px solid var(--bd)">${escHtml(item.pattern)}</td>
                        <td style="padding:6px 8px;color:var(--t2);font-size:12px;word-break:break-word;border-bottom:1px solid var(--bd)">${escHtml(item.reason) || '-'}</td>
                        <td style="padding:6px 8px;color:var(--t2);font-size:11px;border-bottom:1px solid var(--bd)">${item.excluded_at ? item.excluded_at.slice(0, 16) : ''}</td>
                        <td style="padding:6px 8px;border-bottom:1px solid var(--bd)"><button class="btn btn-sm btn-remove-exclude" style="color:var(--r);font-size:11px;padding:2px 6px">移除</button></td>
                    </tr>`).join('')}
                </tbody>
            </table>`;
        // 事件委托：点击移除按钮
        list.querySelectorAll('.btn-remove-exclude').forEach(btn => {
            btn.addEventListener('click', () => {
                const row = btn.closest('[data-pattern]');
                const pattern = row ? row.getAttribute('data-pattern') : '';
                if (pattern) removeLeakExclude(pattern);
            });
        });
    } catch (e) {
        list.innerHTML = `
            <table style="width:100%;border-collapse:collapse">
                <thead><tr style="font-size:12px;color:var(--t2);font-weight:500;text-align:left">
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd)">进程名</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:160px">原因</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:120px">添加时间</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:50px"></th>
                </tr></thead>
                <tbody><tr><td colspan="4" style="color:var(--r);padding:16px;text-align:center;font-size:13px">加载失败: ${escHtml(e.message)}</td></tr></tbody>
            </table>`;
    }
}

async function addLeakExclude() {
    const patternInput = document.getElementById('leak-exclude-pattern');
    const reasonInput = document.getElementById('leak-exclude-reason');
    const pattern = patternInput.value.trim();
    if (!pattern) { alert('请选择或输入进程名'); return; }
    if (!_leakExcludeSelected) { alert('请从下拉列表选择一个进程名，禁止手动输入'); return; }
    if (_leakExcludePatternSet.has(pattern)) { alert(`进程「${pattern}」已在排除列表中，无需重复添加`); return; }
    const reason = reasonInput.value.trim();
    try {
        const res = await api.addLeakExcludedProcess(pattern, reason);
        if (res.code === 0) {
            patternInput.value = '';
            reasonInput.value = '';
            hideLeakExcludeSuggest();
            await renderLeakExcludeList();
        } else {
            alert('添加失败: ' + (res.msg || '未知错误'));
        }
    } catch (e) {
        alert('添加失败: ' + e.message);
    }
}

async function removeLeakExclude(pattern) {
    try {
        const res = await api.removeLeakExcludedProcess(pattern);
        if (res.code === 0) {
            await renderLeakExcludeList();
        } else {
            alert('移除失败: ' + (res.msg || '未知错误'));
        }
    } catch (e) {
        alert('移除失败: ' + e.message);
    }
}

// ===== 资源泄露 - 已知泄露标注（is_known=1，保留显示并打标签用于人工对比）=====
let _leakKnownPatternSet = new Set();

let _leakKnownListenersSetup = false;
let _leakKnownCurrentMatches = [];
let _leakKnownHighlightIdx = -1;

async function openLeakKnownModal() {
    const modal = document.getElementById('leak-known-modal');
    modal.style.display = 'flex';
    await renderLeakKnownList();

    if (!_leakExcludeProcesses) {
        try {
            const res = await api.getAllPrometheusProcesses();
            _leakExcludeProcesses = (res.code === 0 && res.data) ? res.data : [];
        } catch (e) {
            _leakExcludeProcesses = [];
        }
    }

    if (!_leakKnownListenersSetup) {
        setupLeakKnownListeners();
        _leakKnownListenersSetup = true;
    }

    document.getElementById('leak-known-pattern').value = '';
    document.getElementById('leak-known-reason').value = '';
    document.getElementById('leak-known-tdid').value = '';
    hideLeakKnownSuggest();
}

function closeLeakKnownModal() {
    document.getElementById('leak-known-modal').style.display = 'none';
    hideLeakKnownSuggest();
    if (monitorCurrentTab === 'diagnostics' && monitorDiagnosticTab === 'leak') loadLeakList();
}

function hideLeakKnownSuggest() {
    const s = document.getElementById('leak-known-suggest');
    if (s) { s.style.display = 'none'; _leakKnownCurrentMatches = []; _leakKnownHighlightIdx = -1; }
}

function selectLeakKnownItem(pattern) {
    document.getElementById('leak-known-pattern').value = pattern;
    hideLeakKnownSuggest();
}

function updateLeakKnownHighlight() {
    const suggest = document.getElementById('leak-known-suggest');
    suggest.querySelectorAll('.leak-suggest-item').forEach((item, i) => {
        item.style.background = (i === _leakKnownHighlightIdx) ? 'rgba(14,165,233,0.15)' : '';
        item.style.color = (i === _leakKnownHighlightIdx) ? '#0ea5e9' : '';
    });
}

function setupLeakKnownListeners() {
    const input = document.getElementById('leak-known-pattern');
    const suggest = document.getElementById('leak-known-suggest');

    suggest.addEventListener('mousedown', e => e.preventDefault());

    input.addEventListener('input', async () => {
        const val = input.value.trim();
        if (!val) { hideLeakKnownSuggest(); return; }
        if (!_leakExcludeProcesses) {
            try {
                const res = await api.getAllPrometheusProcesses();
                _leakExcludeProcesses = (res.code === 0 && res.data) ? res.data : [];
            } catch (e) {
                _leakExcludeProcesses = [];
            }
        }
        const lower = val.toLowerCase();
        _leakKnownCurrentMatches = _leakExcludeProcesses.filter(p => p.toLowerCase().includes(lower));
        _leakKnownHighlightIdx = -1;
        if (_leakKnownCurrentMatches.length === 0) { hideLeakKnownSuggest(); return; }
        suggest.innerHTML = _leakKnownCurrentMatches.slice(0, 50).map((p, i) =>
            `<div class="leak-suggest-item" data-idx="${i}" style="padding:7px 12px;font-size:12px;font-family:monospace;cursor:pointer;border-bottom:1px solid var(--bd);word-break:break-all;transition:background 0.1s">${escHtml(p)}</div>`
        ).join('');
        suggest.style.display = 'block';
        updateLeakKnownHighlight();
    });

    input.addEventListener('keydown', e => {
        const count = _leakKnownCurrentMatches.length;
        if (e.key === 'ArrowDown') { e.preventDefault(); if (count) { _leakKnownHighlightIdx = (_leakKnownHighlightIdx + 1) % count; updateLeakKnownHighlight(); } }
        else if (e.key === 'ArrowUp') { e.preventDefault(); if (count) { _leakKnownHighlightIdx = (_leakKnownHighlightIdx - 1 + count) % count; updateLeakKnownHighlight(); } }
        else if (e.key === 'Enter') {
            if (_leakKnownHighlightIdx >= 0 && _leakKnownCurrentMatches[_leakKnownHighlightIdx]) {
                selectLeakKnownItem(_leakKnownCurrentMatches[_leakKnownHighlightIdx]);
            } else { addLeakKnown(); }
        }
        else if (e.key === 'Escape') hideLeakKnownSuggest();
    });

    suggest.addEventListener('click', e => {
        const item = e.target.closest('.leak-suggest-item');
        if (!item) return;
        const idx = parseInt(item.getAttribute('data-idx'), 10);
        if (_leakKnownCurrentMatches[idx]) selectLeakKnownItem(_leakKnownCurrentMatches[idx]);
    });

    document.getElementById('leak-known-modal').addEventListener('click', e => {
        const inputWrapper = document.querySelector('#leak-known-modal [style*="position:relative"]');
        if (inputWrapper && (inputWrapper.contains(e.target) || e.target === inputWrapper)) return;
        hideLeakKnownSuggest();
    });
}

async function renderLeakKnownList() {
    const list = document.getElementById('leak-known-list');
    try {
        const res = await api.getLeakKnownAnnotations();
        _leakKnownPatternSet = new Set((res.data || []).map(item => item.pattern));
        if (res.code !== 0 || !res.data) {
            list.innerHTML = `<div style="color:var(--r);padding:16px;text-align:center;font-size:13px">加载失败${res.msg ? ': ' + escHtml(res.msg) : ''}</div>`;
            return;
        }
        const items = res.data;
        if (items.length === 0) {
            list.innerHTML = `<div style="color:var(--t2);padding:16px;text-align:center;font-size:13px">暂无已知标注</div>`;
            return;
        }
        list.innerHTML = `
            <table style="width:100%;border-collapse:collapse">
                <thead><tr style="font-size:12px;color:var(--t2);font-weight:500;text-align:left">
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd)">进程名</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:160px">原因</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:100px">TD号</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:120px">更新时间</th>
                    <th style="padding:6px 8px;border-bottom:2px solid var(--bd);width:50px"></th>
                </tr></thead>
                <tbody>
                    ${items.map(item => `
                    <tr data-pattern="${attrEscape(item.pattern)}">
                        <td style="padding:6px 8px;font-family:monospace;font-size:12px;word-break:break-all;border-bottom:1px solid var(--bd)">${escHtml(item.pattern)}</td>
                        <td style="padding:6px 8px;color:var(--t2);font-size:12px;word-break:break-word;border-bottom:1px solid var(--bd)">${escHtml(item.reason) || '-'}</td>
                        <td style="padding:6px 8px;font-family:monospace;font-size:11px;color:var(--c);border-bottom:1px solid var(--bd)">${escHtml(item.td_id) || '-'}</td>
                        <td style="padding:6px 8px;color:var(--t2);font-size:11px;border-bottom:1px solid var(--bd)">${item.updated_at ? item.updated_at.slice(0, 16) : ''}</td>
                        <td style="padding:6px 8px;border-bottom:1px solid var(--bd)"><button class="btn btn-sm btn-remove-known" style="color:var(--r);font-size:11px;padding:2px 6px">移除</button></td>
                    </tr>`).join('')}
                </tbody>
            </table>`;
        list.querySelectorAll('.btn-remove-known').forEach(btn => {
            btn.addEventListener('click', () => {
                const row = btn.closest('[data-pattern]');
                const pattern = row ? row.getAttribute('data-pattern') : '';
                if (pattern) removeLeakKnown(pattern);
            });
        });
    } catch (e) {
        list.innerHTML = `<div style="color:var(--r);padding:16px;text-align:center;font-size:13px">加载失败: ${escHtml(e.message)}</div>`;
    }
}

async function addLeakKnown() {
    const patternInput = document.getElementById('leak-known-pattern');
    const reasonInput = document.getElementById('leak-known-reason');
    const tdidInput = document.getElementById('leak-known-tdid');
    const pattern = patternInput.value.trim();
    if (!pattern) { alert('请输入或选择进程名'); return; }
    const reason = reasonInput.value.trim();
    const td_id = tdidInput.value.trim();
    try {
        const res = await api.addLeakKnownAnnotation(pattern, reason, td_id);
        if (res.code === 0) {
            patternInput.value = '';
            reasonInput.value = '';
            tdidInput.value = '';
            hideLeakKnownSuggest();
            await renderLeakKnownList();
        } else {
            alert('添加失败: ' + (res.msg || '未知错误'));
        }
    } catch (e) {
        alert('添加失败: ' + e.message);
    }
}

async function removeLeakKnown(pattern) {
    if (!confirm('确认移除「' + pattern + '」的已知标注？')) return;
    try {
        const res = await api.removeLeakKnownAnnotation(pattern);
        if (res.code === 0) {
            await renderLeakKnownList();
        } else {
            alert('移除失败: ' + (res.msg || '未知错误'));
        }
    } catch (e) {
        alert('移除失败: ' + e.message);
    }
}

function openLeakKnownEditModal(process, reason, tdId) {
    const modal = document.getElementById('leak-known-edit-modal');
    document.getElementById('leak-known-edit-pattern').value = process || '';
    document.getElementById('leak-known-edit-pattern-display').textContent = process || '';
    document.getElementById('leak-known-edit-reason').value = reason || '';
    document.getElementById('leak-known-edit-tdid').value = tdId || '';
    modal.style.display = 'flex';
}

function closeLeakKnownEditModal() {
    document.getElementById('leak-known-edit-modal').style.display = 'none';
}

async function submitLeakKnownEdit() {
    const pattern = document.getElementById('leak-known-edit-pattern').value.trim();
    const reason = document.getElementById('leak-known-edit-reason').value.trim();
    const td_id = document.getElementById('leak-known-edit-tdid').value.trim();
    if (!pattern) { alert('进程名为空，无法标注'); return; }
    try {
        const res = await api.addLeakKnownAnnotation(pattern, reason, td_id);
        if (res.code === 0) {
            closeLeakKnownEditModal();
            await loadLeakList();
            // 刷新当前打开的泄露实例弹窗
            const openModal = document.getElementById('leak-instances-modal');
            if (openModal && openModal.classList.contains('on')) {
                for (const [key, instances] of _leakInstancesCache.entries()) {
                    const updated = instances.map(p =>
                        p.process === pattern
                            ? { ...p, is_known: true, known_reason: reason, known_td_id: td_id }
                            : p
                    );
                    _leakInstancesCache.set(key, updated);
                }
                const title = document.getElementById('leak-modal-title')?.textContent || '';
                const keyMatch = title.match(/(\d+\.\d+\.\d+\.\d+)\s*·\s*(泄露实例|全部实例)/);
                if (keyMatch) {
                    const nodeIp = keyMatch[1];
                    const mode = keyMatch[2] === '泄露实例' ? 'leak' : 'all';
                    for (const [key, instances] of _leakInstancesCache.entries()) {
                        const parts = key.split('::');
                        if (parts[1] === nodeIp && parts[2] === mode) {
                            openLeakInstancesModal(key);
                            break;
                        }
                    }
                }
            }
        } else {
            alert('标注失败: ' + (res.msg || '未知错误'));
        }
    } catch (e) {
        alert('标注失败: ' + e.message);
    }
}
function attrEscape(str) {
    if (str == null) return '';
    return String(str).replace(/"/g, '&quot;');
}

// ==================== 自定义环境 ====================

// 存储产品类型配置（用于表单自动填充）
let productTypesConfig = [];

function showAddCustomEnvDialog() {
    const dialog = document.getElementById('add-custom-env-dialog');
    if (!dialog) {
        // 动态创建弹窗
        const dialogHtml = `
        <div id="add-custom-env-dialog" style="display:none;position:fixed;top:0;left:0;right:0;bottom:0;background:var(--shadow);z-index:1000;align-items:center;justify-content:center">
            <div style="background:var(--bg2);border:1px solid var(--bd);border-radius:12px;padding:24px;width:480px;max-width:90vw;max-height:90vh;overflow-y:auto">
                <h3 style="margin:0 0 20px 0;font-size:16px">添加自定义环境</h3>
                <form id="custom-env-form">
                    <div style="margin-bottom:16px">
                        <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">集群 IP *</label>
                        <input type="text" name="cluster_ip" required placeholder="例如：198.51.100.12" style="width:100%;padding:8px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                    </div>
                    <div style="margin-bottom:16px">
                        <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">产品类型 *</label>
                        <select id="custom-env-product-select" name="product" required style="width:100%;padding:8px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                            <option value="">加载中...</option>
                        </select>
                    </div>
                    <div style="margin-bottom:16px">
                        <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">节点 IP 列表 *（逗号分隔）</label>
                        <input type="text" name="node_ips" required placeholder="例如：198.51.100.145,198.51.100.167" style="width:100%;padding:8px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                    </div>
                    <div style="display:flex;gap:12px;margin-bottom:16px">
                        <div style="flex:1">
                            <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">SSH 用户名 *</label>
                            <input type="text" name="ssh_user" required placeholder="root" style="width:100%;padding:8px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                        </div>
                        <div style="width:100px">
                            <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">SSH 端口 *</label>
                            <input type="number" name="ssh_port" value="22" required style="width:100%;padding:8px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                        </div>
                    </div>
                    <div style="margin-bottom:16px">
                        <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">SSH 密码 *</label>
                        <input type="password" name="ssh_password" required placeholder="输入 SSH 密码" style="width:100%;padding:8px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                    </div>
                    <div style="display:flex;gap:12px;margin-bottom:16px">
                        <div style="flex:1">
                            <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">node_exporter 端口</label>
                            <input type="number" name="monitor_port" value="9100" style="width:100%;padding:8px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                        </div>
                        <div style="flex:1">
                            <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">process_exporter 端口</label>
                            <input type="number" name="process_port" value="9256" style="width:100%;padding:8px 12px;background:var(--bg);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                        </div>
                    </div>
                    <div style="margin-bottom:20px">
                        <label style="display:block;margin-bottom:6px;font-size:13px;color:var(--t2)">监控进程配置</label>
                        <input type="hidden" name="monitor_processes" id="custom-env-monitor-processes" value="">
                        <button type="button" class="btn" onclick="openCustomEnvProcessConfig()" style="width:100%">配置监控进程</button>
                        <div id="custom-env-processes-preview" style="margin-top:8px;font-size:12px;color:var(--t2)"></div>
                    </div>
                    <div style="display:flex;gap:12px;justify-content:flex-end">
                        <button type="button" class="btn" onclick="closeAddCustomEnvDialog()">取消</button>
                        <button type="submit" class="btn btn-primary">确认添加</button>
                    </div>
                </form>
            </div>
        </div>
        `;
        document.body.insertAdjacentHTML('beforeend', dialogHtml);

        // 绑定表单提交事件
        document.getElementById('custom-env-form').addEventListener('submit', async function(e) {
            e.preventDefault();
            await submitCustomEnvForm(this);
        });

        // 监听产品类型变化自动填充 SSH 用户名和端口
        document.getElementById('custom-env-product-select').addEventListener('change', function() {
            const selectedProduct = productTypesConfig.find(p => p.value === this.value);
            if (selectedProduct) {
                document.querySelector('#custom-env-form input[name="ssh_user"]').value = selectedProduct.ssh_user || 'root';
                document.querySelector('#custom-env-form input[name="ssh_port"]').value = selectedProduct.ssh_port || 22;
            }
        });
    }
    // 显示前获取产品类型列表
    fetchProductTypesForCustomEnv();
    document.getElementById('add-custom-env-dialog').style.display = 'flex';
}

// 重新输入节点信息：复用自定义环境对话框，预填集群 IP
function promptReEnterNodes(clusterIp) {
    showAddCustomEnvDialog();
    const dialog = document.getElementById('add-custom-env-dialog');
    if (dialog) {
        const clusterInput = dialog.querySelector('input[name="cluster_ip"]');
        if (clusterInput) {
            clusterInput.value = clusterIp || '';
            clusterInput.readOnly = true;
            clusterInput.style.opacity = '0.6';
            clusterInput.title = '集群 IP 已锁定';
        }
    }
}

// 获取产品类型列表用于自定义环境表单
async function fetchProductTypesForCustomEnv() {
    try {
        const response = await fetch(`${API_BASE}/api/monitor/product-types`);
        const result = await response.json();
        if (result.code === 0 && result.data) {
            productTypesConfig = result.data;
            const select = document.getElementById('custom-env-product-select');
            if (select) {
                select.innerHTML = result.data.map(p => `<option value="${p.value}">${p.label}</option>`).join('');
                // 选中第一个并触发自动填充
                if (result.data.length > 0) {
                    select.value = result.data[0].value;
                    select.dispatchEvent(new Event('change'));
                }
            }
        }
    } catch (err) {
        console.error('获取产品类型失败:', err);
    }
}

// 打开自定义环境的监控进程配置页面
function openCustomEnvProcessConfig() {
    const form = document.getElementById('custom-env-form');
    if (!form) return;

    const formData = new FormData(form);
    const nodeIps = formData.get('node_ips').split(',').map(ip => ip.trim()).filter(Boolean);

    if (!formData.get('cluster_ip')) {
        showToast('请先填写集群IP', 'warn');
        return;
    }
    if (nodeIps.length === 0) {
        showToast('请先填写节点IP列表', 'warn');
        return;
    }

    // 保存表单数据到 sessionStorage
    const customEnvData = {
        cluster_ip: formData.get('cluster_ip'),
        product: formData.get('product'),
        nodes: nodeIps.map(ip => ({
            nodeIp: ip,
            ssh_user: formData.get('ssh_user'),
            ssh_port: parseInt(formData.get('ssh_port')) || 22,
            ssh_password: formData.get('ssh_password')
        })),
        monitor_port: parseInt(formData.get('monitor_port')) || 9100,
        process_port: parseInt(formData.get('process_port')) || 9256
    };
    sessionStorage.setItem('customEnvData', JSON.stringify(customEnvData));

    // 跳转到进程配置页面，传递 isCustomEnv 标记
    switchPage('monitor-processes', {
        clusterIp: formData.get('cluster_ip'),
        isCustomEnv: 'true'
    });
}

function closeAddCustomEnvDialog() {
    const dialog = document.getElementById('add-custom-env-dialog');
    if (dialog) dialog.style.display = 'none';
}

async function submitCustomEnvForm(form) {
    const formData = new FormData(form);
    const nodeIps = formData.get('node_ips').split(',').map(ip => ip.trim()).filter(Boolean);

    const data = {
        cluster_ip: formData.get('cluster_ip'),
        product: formData.get('product'),
        nodes: nodeIps.map(ip => ({
            nodeIp: ip,
            ssh_user: formData.get('ssh_user'),
            ssh_port: parseInt(formData.get('ssh_port')) || 22,
            ssh_password: formData.get('ssh_password')
        })),
        monitor_port: parseInt(formData.get('monitor_port')) || 9100,
        monitor_processes: formData.get('monitor_processes') || ''
    };

    try {
        const response = await fetch(`${API_BASE}/api/monitor/custom-env`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(data)
        });
        const result = await response.json();
        if (result.code === 0 || result.code === 2) {
            showToast(result.msg || '自定义环境添加成功', 'success');
            closeAddCustomEnvDialog();
            loadMonitorData();
        } else {
            showToast(result.msg || '添加失败', 'error');
        }
    } catch (err) {
        showToast('添加失败: ' + err.message, 'error');
    }
}
