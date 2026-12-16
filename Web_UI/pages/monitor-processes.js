/**
 * 监控进程配置页面
 * 支持：模板推荐、全选/取消、搜索过滤、节点覆盖显示、分页保存
 */

// 状态
let mpClusterIp = null;
let mpAllProcesses = [];    // 全量进程（首次加载后缓存）
let mpData = null;          // API返回的元数据
let mpSelected = new Set();     // 当前选中的进程名集合
let mpIsEnableMode = false;   // true=启用新环境, false=编辑已有环境
let mpIsCustomEnv = false;    // true=自定义环境模式
let mpCustomNodes = null;      // 自定义环境的节点信息
let mpHostMetrics = [];       // 主机监控展示项列表
let mpEnabledMetrics = [];     // 当前启用的展示项
let mpTemplateList = {};      // 模板列表 { hci: {...}, scp: {...} }
let mpSelectedTemplate = null; // 当前选中的模板
const MP_HOST_METRICS_ALL = [
    { key: 'cpu', label: 'CPU 使用率', unit: '%' },
    { key: 'mem', label: '内存使用率', unit: '%' },
    { key: 'disk', label: '磁盘使用率', unit: '%' },
    { key: 'net_in', label: '网络入流量', unit: 'MB/s' },
    { key: 'net_out', label: '网络出流量', unit: 'MB/s' },
    { key: 'disk_io', label: '磁盘 IO', unit: '%' },
    { key: 'load', label: '系统负载', unit: '' },
    { key: 'tcp', label: 'TCP 连接数', unit: '' },
];

// SmartTable 列定义
const PROCESS_COLUMNS = [
    { key: 'name',     label: '进程名',   width: '160px', sortable: true, filterable: true,
        getValue: p => p.name },
    { key: 'shortName', label: '短名称',  width: '100px', sortable: true, filterable: true,
        getValue: p => p.shortName },
    { key: 'group',    label: '分组',     width: '120px', sortable: true, filterable: true,
        getValue: p => p.group || '-' },
    { key: 'nodeCount', label: '节点',    width: '80px', sortable: true,
        getValue: p => `${p.nodeCount}/${mpData?.totalNodes || '?'}` },
    { key: 'path',     label: '路径',     width: '200px', sortable: true, filterable: true,
        getValue: p => p.path || '-' },
    { key: 'cmdline',  label: '命令',     width: '200px', sortable: false, filterable: true,
        getValue: p => p.cmdline || '-' },
    { key: 'actions',  label: '操作',     width: '100px', sortable: false, filterable: false },
];

// 默认可见列（隐藏 path、cmdline，保持信息密度）
const PROCESS_COLUMNS_DEFAULT = ['name', 'shortName', 'group', 'nodeCount', 'actions'];

let processSmartTable = null;

// ==================== 初始化 ====================
function initMonitorProcessesPage() {
    const params = getPageParams('monitor-processes');
    mpClusterIp = params.clusterIp;
    mpIsEnableMode = params.isEnable === 'true' || params.isEnable === '1' || params.isEnable === true;
    mpIsCustomEnv = params.isCustomEnv === 'true' || params.isCustomEnv === '1';

    console.log('[mp] init, isEnable:', mpIsEnableMode, ', isCustomEnv:', mpIsCustomEnv);

    // 自定义环境：从 sessionStorage 读取节点信息
    if (mpIsCustomEnv) {
        const storedData = sessionStorage.getItem('customEnvData');
        if (storedData) {
            try {
                const customEnvData = JSON.parse(storedData);
                mpCustomNodes = customEnvData.nodes;
                // 如果页面参数中的 clusterIp 与存储的不一致，使用参数的
                if (mpClusterIp !== customEnvData.cluster_ip) {
                    mpClusterIp = customEnvData.cluster_ip;
                }
            } catch (e) {
                console.error('[mp] 解析 customEnvData 失败:', e);
            }
        }
        // 自定义环境默认是启用模式（用于首次配置进程）
        mpIsEnableMode = true;
    }

    if (!mpClusterIp) {
        document.getElementById('mp-body').innerHTML = '<div class="empty"><dfx-state data-kind="empty" data-label="缺少环境IP参数"></dfx-state></div>';
        return;
    }

    // 每次进入页面重置状态（避免跨环境残留）
    resetMpState();

    loadMpData();
}

function destroyMonitorProcessesPage() {
    mpClusterIp = null;
    mpData = null;
    mpSelected.clear();
}

function resetMpState() {
    mpAllProcesses = [];
    mpData = null;
    mpSelected = new Set();
    if (processSmartTable) {
        processSmartTable = null;
    }
    mpHostMetrics = [];
    mpEnabledMetrics = [];
    mpTemplateList = {};
    mpSelectedTemplate = null;
    // 注意：不重置 mpIsCustomEnv 和 mpCustomNodes，这些在 init 时设置
}

// ==================== 数据加载 ====================
async function loadMpData() {
    const body = document.getElementById('mp-body');

    // 首次加载：从 API 获取全量数据并缓存
    if (mpAllProcesses.length === 0) {
        let loadingMsg = '扫描节点进程，请稍候...';
        if (mpIsEnableMode) {
            // 启用模式：先检查容量
            try {
                const capRes = await api.getMonitorCapacity();
                if (capRes.code === 0 && capRes.data.remaining <= 0) {
                    body.innerHTML = `<div class="empty" style="color:var(--r)">监控容量已满（${capRes.data.used}/${capRes.data.max}套），无法启用新环境</div>`;
                    return;
                }
            } catch {}
        }
        body.innerHTML = `<div class="loading">${loadingMsg}</div>`;
        try {
            // 构建 API 参数
            const apiParams = {
                page: 1, pageSize: 2000, search: '', groupBy: 'all'
            };
            // 自定义环境：传递节点信息给后端
            if (mpIsCustomEnv && mpCustomNodes) {
                apiParams.custom_nodes = JSON.stringify(mpCustomNodes);
                apiParams.product = sessionStorage.getItem('customEnvData') ? JSON.parse(sessionStorage.getItem('customEnvData')).product : 'hci';
            }
            const res = await api.getMonitorProcessesConfig(mpClusterIp, apiParams);
            if (res.code !== 0 || !res.data) {
                // 未找到节点信息且非自定义模式：提示用户重新输入节点凭据（复用自定义环境流程）
                if (!mpIsCustomEnv && res.msg && res.msg.indexOf('没有节点信息') >= 0) {
                    body.innerHTML = `<div class="empty" style="text-align:center;padding:40px 20px">
                        <div style="color:var(--y);font-size:32px;margin-bottom:12px">⚠️</div>
                        <div style="color:var(--c);font-weight:600;margin-bottom:8px">未找到环境节点信息</div>
                        <div style="color:var(--t2);font-size:13px;margin-bottom:20px">环境 ${mpClusterIp} 在 hardware_db 中无节点记录，请重新输入节点 IP 和 SSH 凭据以扫描进程</div>
                        <button class="btn btn-primary" onclick="promptReEnterNodes('${mpClusterIp}')">重新输入节点信息</button>
                    </div>`;
                    return;
                }
                body.innerHTML = `<div class="empty" style="color:var(--r)">加载失败: ${res.msg || '无数据'}</div>`;
                return;
            }
            if (typeof res.data.product !== 'string' || (res.data.processes != null && !Array.isArray(res.data.processes))) {
                body.innerHTML = '<div class="empty" role="status">环境的进程清单不完整。<dfx-button onclick="loadMpData()" data-label="重试"></dfx-button></div>';
                return;
            }
            mpData = res.data;
            mpAllProcesses = res.data.processes || [];

            // 启用模式：从 API 获取节点数做容量二次检查
            if (mpIsEnableMode) {
                const nodeCount = res.data.totalNodes || 1;
                const capRes = await api.getMonitorCapacity().catch(() => null);
                if (capRes?.code === 0 && capRes.data.remaining < nodeCount) {
                    body.innerHTML = `<div class="empty" style="color:var(--r)">容量不足（剩余${capRes.data.remaining}套，需${nodeCount}套），请先清理环境</div>`;
                    return;
                }
                // 加载主机监控展示项配置（启用模式调用时环境尚未启用，后端返回 404，取默认值）
                try {
                    const metricsRes = await api.getMonitorMetrics(mpClusterIp);
                    if (metricsRes.code === 0) {
                        mpHostMetrics = metricsRes.data.all;
                        mpEnabledMetrics = metricsRes.data.enabled.map(m => m.key);
                    } else {
                        mpEnabledMetrics = MP_HOST_METRICS_ALL.map(m => m.key); // 后端无记录时用默认值
                    }
                } catch {
                    mpEnabledMetrics = MP_HOST_METRICS_ALL.map(m => m.key); // 网络错误时也用默认值
                }
            }

            // 已启用编辑模式：预填已选进程
            mpSelected = new Set(res.data.existingProcesses || []);

            // 加载模板列表
            try {
                const tmplRes = await api.getProcessTemplates();
                if (tmplRes.code === 0) {
                    mpTemplateList = tmplRes.data || {};
                    // 默认选中当前产品的第一个模板
                    const product = res.data.product;
                    const productTemplates = mpTemplateList[product] || {};
                    const versions = Object.keys(productTemplates).sort().reverse();
                    if (versions.length > 0) {
                        mpSelectedTemplate = { product, version: versions[0] };
                    }
                }
            } catch {}

            renderMpPage();
        } catch (err) {
            body.innerHTML = `<div class="empty" style="color:var(--r)">加载异常: ${err.message}</div>`;
            return;
        }
    } else {
        // 缓存已有，直接重新渲染
    }

    renderMpPage();
}

// ==================== 渲染 ====================
function renderMpPage() {
    if (!mpData) return;
    document.getElementById('mp-subtitle').textContent =
        `${mpData.product.toUpperCase()} · ${mpData.totalProcesses} 个进程 · ${mpData.totalNodes} 节点`;

    const body = document.getElementById('mp-body');

    // 启用模式 banner
    const enableBanner = mpIsEnableMode
        ? `<div style="margin-bottom:16px;padding:12px;background:var(--surface-2);border-radius:8px;border:1px solid var(--input-border);display:flex;align-items:center;gap:8px">
            <span style="color:var(--y);font-size:18px">📦</span>
            <div>
                <div style="color:var(--c);font-weight:600">${mpData.totalNodes} 个节点</div>
                <div style="color:var(--t2);font-size:12px">平台将自动 SSH 安装 node_exporter + process_exporter</div>
            </div>
           </div>`
        : '';

    // 底部按钮文字
    // 主机监控展示项（仅启用模式）
    const metricsSection = mpIsEnableMode
        ? `<div class="mp-metrics-box">
                <div class="mp-info-title">主机监控展示项</div>
                <div class="mp-metrics-desc">选择在监控详情页展示哪些主机指标</div>
                <div class="mp-metrics-list" id="mp-metrics-list">
                    ${MP_HOST_METRICS_ALL.map(m => {
                        const checked = mpEnabledMetrics.length === 0 || mpEnabledMetrics.includes(m.key);
                        return `<label class="mp-metric-item">
                            <input type="checkbox" class="mp-metric-cb" value="${m.key}" ${checked ? 'checked' : ''} onchange="mpToggleMetric('${m.key}')">
                            <span style="color:var(--t)">${m.label}</span>
                            ${m.unit ? `<span style="color:var(--t2);font-size:11px"> (${m.unit})</span>` : ''}
                        </label>`;
                    }).join('')}
                </div>
            </div>`
        : '';

    const saveBtnText = mpIsEnableMode ? '启用监控' : '保存配置';

    body.innerHTML = `
        <div class="mp-layout">
            ${enableBanner}
            ${metricsSection}
            <div class="mp-toolbar">
                <div class="mp-info-box">
                    <div class="mp-info-title">环境信息</div>
                    <div class="mp-info-row">IP: <strong>${mpData.clusterIp}</strong></div>
                    <div class="mp-info-row">产品: <strong>${mpData.product}</strong></div>
                    <div class="mp-info-row">节点: <strong>${mpData.totalNodes} 台</strong></div>
                </div>

                <div class="mp-template-box">
                    <div class="mp-info-title">
                        模板推荐
                        <select id="mp-template-select" style="margin-left:8px;background:var(--surface-2);color:var(--t);border:1px solid var(--input-border);border-radius:4px;padding:2px 6px;font-size:12px" onchange="mpSelectTemplateByName(this.value)">
                            ${Object.entries(mpTemplateList).map(([product, versions]) =>
                                Object.keys(versions).sort().reverse().map(v =>
                                    `<option value="${product}:${v}" ${mpSelectedTemplate?.product === product && mpSelectedTemplate?.version === v ? 'selected' : ''}>${product.toUpperCase()} ${v}</option>`
                                )
                            ).flat().join('')}
                        </select>
                        <button class="btn btn-xs" style="margin-left:4px" onclick="mpCopyTemplate()">复制</button>
                    </div>
                    <div class="mp-info-desc">${mpData.template?.description || ''}</div>
                    <div class="mp-template-ess">
                        <div class="mp-tmpl-label">核心进程（建议全选）</div>
                        <div class="mp-tmpl-list">${(mpData.template?.essential || []).map(n => `<span class="mp-tmpl-item">${n}</span>`).join('')}</div>
                    </div>
                    <div class="mp-template-opt">
                        <div class="mp-tmpl-label">可选进程</div>
                        <div class="mp-tmpl-list">${(mpData.template?.optional || []).map(n => `<span class="mp-tmpl-item opt">${n}</span>`).join('') || '<span class="mp-tmpl-item">-</span>'}</div>
                    </div>
                </div>

                <div class="mp-actions">
                    <button class="btn btn-sm" onclick="mpSelectAll()">☑ 全选</button>
                    <button class="btn btn-sm" onclick="mpDeselectAll()">☐ 取消全选</button>
                    <button class="btn btn-sm" onclick="mpSelectTemplate()">★ 使用模板</button>
                </div>

                <div class="mp-current-box">
                    <div class="mp-info-title">已选进程 <span id="mp-selected-count" style="color:var(--c)">${mpSelected.size}</span></div>
                    <div class="mp-selected-list" id="mp-selected-list">${renderSelectedTags()}</div>
                </div>

                <button class="btn btn-primary" style="width:100%;margin-top:16px" onclick="mpSave()">${saveBtnText}</button>
                ${mpIsCustomEnv ? '<dfx-button onclick="mpCancelCustomEnv()" data-kind="default" data-label="取消"></dfx-button>' : ''}
            </div>

            <!-- 右侧：进程列表 -->
            <div class="mp-content">
                <div id="mp-table-container"></div>
            </div>
        </div>
    `;

    // 初始化/更新 SmartTable
    initProcessSmartTable();
}

// ==================== SmartTable 初始化 ====================
function initProcessSmartTable() {
    const container = document.getElementById('mp-table-container');
    if (!container) return;

    if (!processSmartTable) {
        processSmartTable = new SmartTable({
            containerId: 'mp-table-container',
            columns: PROCESS_COLUMNS,
            data: mpAllProcesses,
            pageSize: 50,
            defaultVisibleColumns: PROCESS_COLUMNS_DEFAULT,
            storageKey: 'mp-process-columns',
            showCheckboxColumn: true,
            renderCheckboxCell: (row, idx) => {
                const checked = mpSelected.has(row.name) ? 'checked' : '';
                return `<td class="st-checkbox-td"><input type="checkbox" class="mp-cb" ${checked} onclick="event.stopPropagation();mpToggleProcess('${row.name.replace(/'/g, "\\'")}')"></td>`;
            },
            onCheckboxHeaderClick: (checked) => {
                const data = processSmartTable.data;
                if (checked) {
                    data.forEach(p => mpSelected.add(p.name));
                } else {
                    data.forEach(p => mpSelected.delete(p.name));
                }
                processSmartTable.render();
                updateToolbarState();
            },
            renderCell: (row, col) => {
                if (col.key === 'name') {
                    const recBadge = row.recommended ? `<span class="mp-rec-badge">★ 模板</span>` : '';
                    return `<td style="padding:6px 8px"><div class="mp-process-name">${row.name}</div>${recBadge}</td>`;
                }
                if (col.key === 'shortName') return `<td style="padding:6px 8px;font-size:11px;color:var(--t2)">${row.shortName || '-'}</td>`;
                if (col.key === 'group') return `<td style="padding:6px 8px"><span class="mp-grp-name">${row.group || '-'}</span></td>`;
                if (col.key === 'nodeCount') {
                    const p = row;
                    const label = p.nodeCount === mpData.totalNodes
                        ? `<span style="color:var(--g);font-size:11px">✓ ${p.nodeCount}/${mpData.totalNodes}</span>`
                        : `<span style="color:var(--y);font-size:11px">△ ${p.nodeCount}/${mpData.totalNodes}</span>`;
                    return `<td style="padding:6px 8px">${label}</td>`;
                }
                if (col.key === 'path') return `<td style="padding:6px 8px;font-family:monospace;font-size:11px;color:var(--t2)">${row.path || '-'}</td>`;
                if (col.key === 'cmdline') {
                    const c = row.cmdline || '';
                    return `<td style="padding:6px 8px;font-family:monospace;font-size:11px;color:var(--t2);max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${c}">${c.substring(0, 80)}${c.length > 80 ? '...' : ''}</td>`;
                }
                if (col.key === 'actions') {
                    const enabled = mpSelected.has(row.name);
                    return `<td style="padding:6px 8px">
                        <button class="btn btn-xs" onclick="event.stopPropagation();mpToggleProcess('${row.name.replace(/'/g, "\\'")}')" title="${enabled ? '取消' : '选中'}">
                            ${enabled ? '取消' : '选中'}
                        </button>
                    </td>`;
                }
                return `<td>${row[col.key] ?? '-'}</td>`;
            },
            onFilterChange: (filtered) => {
                // 数据变化时更新已选计数
                const countEl = document.getElementById('mp-selected-count');
                if (countEl) countEl.textContent = mpSelected.size;
                const selList = document.getElementById('mp-selected-list');
                if (selList) selList.innerHTML = renderSelectedTags();
            }
        });
        processSmartTable.render();
    } else {
        processSmartTable._data = mpAllProcesses;
        processSmartTable.render();
    }
}

// ==================== 操作 ====================
function mpToggleProcess(name) {
    if (mpSelected.has(name)) {
        mpSelected.delete(name);
    } else {
        mpSelected.add(name);
    }
    // 刷新 SmartTable 的 checkbox 状态
    if (processSmartTable) {
        processSmartTable.render();
    }
    updateToolbarState();
}

function mpSelectAll() {
    if (!processSmartTable) return;
    processSmartTable.data.forEach(p => mpSelected.add(p.name));
    processSmartTable.render();
    updateToolbarState();
}

function mpDeselectAll() {
    if (!processSmartTable) return;
    processSmartTable.data.forEach(p => mpSelected.delete(p.name));
    processSmartTable.render();
    updateToolbarState();
}

function mpSelectTemplateByName(value) {
    // value 格式: "product:name"
    const [product, name] = value.split(':');
    if (!product || !name) return;

    const template = mpTemplateList[product]?.[name];
    if (!template) return;

    mpSelectedTemplate = { product, version: name };
    mpData.template = template;

    // 重新渲染页面更新显示
    renderMpPage();
}

// 复制模板
async function mpCopyTemplate() {
    if (!mpSelectedTemplate) {
        showToast('请先选择一个模板', 'warn');
        return;
    }

    const { product, version: sourceName } = mpSelectedTemplate;
    const targetName = prompt('请输入新模板名称（如 HCI6.11.3）：', `${sourceName}-copy`);
    if (!targetName) return;

    // 验证名称格式
    if (!/^[a-zA-Z0-9._-]+$/.test(targetName)) {
        showToast('名称只允许字母、数字、点、减号、下划线', 'error');
        return;
    }

    try {
        const res = await api.copyProcessTemplate(product, sourceName, targetName);
        if (res.code === 0) {
            // 更新模板列表
            if (!mpTemplateList[product]) mpTemplateList[product] = {};
            mpTemplateList[product][targetName] = res.data;
            showToast(`模板复制成功：${targetName}`, 'success');
            renderMpPage();
        } else {
            showToast(`复制失败: ${res.msg}`, 'error');
        }
    } catch (err) {
        showToast(`复制异常: ${err.message}`, 'error');
    }
}

function mpSelectTemplate() {
    const essential = mpData.template?.essential || [];
    const optional = mpData.template?.optional || [];
    let essentialSelected = 0;
    let optionalSelected = 0;

    // 辅助函数：在进程列表中查找匹配的进程
    // 模板名称可能是短名称或完整路径，需要兼容两种格式
    function findAndSelect(name) {
        const s = name.toLowerCase();
        const found = mpAllProcesses.find(p =>
            p.name.toLowerCase() === s ||
            (p.shortName && p.shortName.toLowerCase() === s) ||
            (p.path && p.path.toLowerCase() === s)
        );
        if (found) {
            mpSelected.add(found.name);
            return true;
        }
        return false;
    }

    // 只选中 essential，不选 optional
    essential.forEach(n => {
        if (findAndSelect(n)) essentialSelected++;
    });

    // optional：只选 recommended
    optional.forEach(n => {
        const s = n.toLowerCase();
        const found = mpAllProcesses.find(p =>
            p.recommended && (
                p.name.toLowerCase() === s ||
                (p.shortName && p.shortName.toLowerCase() === s) ||
                (p.path && p.path.toLowerCase() === s)
            )
        );
        if (found) {
            mpSelected.add(found.name);
            optionalSelected++;
        }
    });

    if (processSmartTable) processSmartTable.render();
    updateToolbarState();
    showToast(`已按模板选择 ${essentialSelected} 个核心进程，${optionalSelected} 个推荐进程`, 'success');
}

function updateToolbarState() { /* placeholder for future toolbar state sync */ }

// 渲染已选进程的标签列表
function renderSelectedTags() {
    if (mpSelected.size === 0) return '<span style="color:var(--t2);font-size:12px">未选择进程</span>';
    return Array.from(mpSelected).map(n => {
        const p = mpData?.processes?.find(x => x.name === n);
        const label = p?.shortName || (typeof n === 'string' ? n.split('/').pop() : n);
        return `<span class="mp-sel-tag" title="${n}" onclick="mpToggleProcess('${String(n).replace(/'/g, "\\'")}')">${label} ×</span>`;
    }).join('');
}

// ==================== 主机监控展示项 ====================
function mpToggleMetric(key) {
    if (mpEnabledMetrics.length === 0) {
        // 还没初始化过，先初始化为默认全开启
        mpEnabledMetrics = MP_HOST_METRICS_ALL.map(m => m.key);
    }
    const idx = mpEnabledMetrics.indexOf(key);
    if (idx >= 0) {
        mpEnabledMetrics.splice(idx, 1);
    } else {
        mpEnabledMetrics.push(key);
    }
}

function mpGetEnabledMetrics() {
    // 返回用户实际选择的指标；如果没操作过（长度等于默认值 3）也返回空让后端用默认
    if (mpEnabledMetrics.length === 0 || mpEnabledMetrics.length === MP_HOST_METRICS_ALL.length) return null;
    return mpEnabledMetrics;
}

// ==================== 保存 ====================

// 各产品 node_exporter 默认端口，与后端 config/index.js 的
// loadProductsConfig().exporter_ports 保持一致（hci 9100 / scp 9254 / hci_sec 9100）
const MP_DEFAULT_MONITOR_PORT = { hci: 9100, scp: 9254, hci_sec: 9100 };

// 本次启用/保存使用的 node_exporter 端口：
// 已启用环境取后端 monitor_port，自定义环境取表单端口，最后按产品默认端口
async function mpResolveMonitorPort() {
    if (!mpIsEnableMode) {
        try {
            const statusRes = await api.getMonitorStatus(mpClusterIp);
            if (statusRes.code === 0 && statusRes.data?.monitor_port) return statusRes.data.monitor_port;
        } catch {}
    }
    if (mpIsCustomEnv) {
        try {
            const port = JSON.parse(sessionStorage.getItem('customEnvData') || '{}').monitor_port;
            if (port) return port;
        } catch {}
    }
    return MP_DEFAULT_MONITOR_PORT[(mpData?.product || '').toLowerCase()] || MP_DEFAULT_MONITOR_PORT.hci;
}

async function mpSave() {
    const processes = Array.from(mpSelected).join(',');
    const btn = document.querySelector('#mp-body .btn-primary');
    if (btn) { btn.disabled = true; btn.textContent = '处理中...'; }

    try {
        let res;
        const monitorPort = await mpResolveMonitorPort();
        if (mpIsEnableMode) {
            // 启用模式：先保存主机监控展示项，再启用监控
            const metrics = mpGetEnabledMetrics();
            await api.saveMonitorMetrics(mpClusterIp, metrics);

            if (mpSelected.size === 0) {
                showToast('请至少选择一个进程', 'warn');
                return;
            }

            // 自定义环境模式
            if (mpIsCustomEnv && mpCustomNodes) {
                const customEnvData = JSON.parse(sessionStorage.getItem('customEnvData') || '{}');
                res = await fetch(`${API_BASE}/api/monitor/custom-env`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        cluster_ip: mpClusterIp,
                        product: customEnvData.product || 'hci',
                        nodes: mpCustomNodes,
                        monitor_port: monitorPort,
                        monitor_processes: processes
                    })
                }).then(r => r.json());
            } else {
                res = await api.enableMonitor(mpClusterIp, monitorPort, processes);
            }

            if (res.code === 0 || res.code === 2) {
                showToast(`监控启用成功（${res.data?.installed_nodes || 0}/${res.data?.total_nodes || mpData.totalNodes}节点）`, 'success');
                // 自定义环境：返回到监控总览页
                if (mpIsCustomEnv) {
                    sessionStorage.removeItem('customEnvData');
                    switchPage('monitor');
                } else {
                    switchPage('environments');
                }
            } else {
                showToast(`启用失败: ${res.msg}`, 'error');
            }
        } else {
            // 编辑模式：只更新进程配置
            res = await api.saveMonitorProcessesConfig(mpClusterIp, processes, monitorPort);
            if (res.code === 0 || res.code === 2) {
                showToast(`配置保存成功（${res.data?.success_count || 0}/${res.data?.node_count || 0} 节点已更新）`, 'success');
            } else {
                showToast(`保存失败: ${res.msg}`, 'error');
            }
        }
    } catch (err) {
        showToast(`操作异常: ${err.message}`, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = mpIsEnableMode ? '启用监控' : '保存配置'; }
    }
}

// 取消自定义环境配置，返回到添加自定义环境对话框
function mpCancelCustomEnv() {
    sessionStorage.removeItem('customEnvData');
    switchPage('monitor');
}
