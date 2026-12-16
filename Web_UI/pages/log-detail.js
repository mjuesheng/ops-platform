/**
 * 日志详情页面模块
 */

// ==================== 全局状态 ====================
let logDetailInspectionId = null;
let logDetailCurrentLogId = null;
let logDetailCurrentTdTemplate = null;
let logDetailAllLogs = [];        // 当前 tab 的日志
let logDetailAllLogsByType = {};  // 所有 4 类日志的全量缓存，用于 tab 数量显示
let logDetailFromInspectionDetail = false;  // 是否从巡检详情页跳转
let logDetailCurrentTab = 'hci_ulog';       // 当前激活的 tab
let logDetailTabFromUrl = false;            // URL 是否显式指定了 log_type（true 时跳过"自动选第一个非空 tab"）
let logSmartTable = null;

// ==================== SmartTable 列定义（按日志类型分组）====================

// 通用：时间列（所有日志类型共用）
const LOG_COL_DATETIME = { key: 'datetime', label: '时间', width: '160px', sortable: true, filterable: false };

// HCI 操作日志（hci_ulog）：行为、对象、开始时间、错误码、描述（详情展示：对象类型、状态、操作人、结束时间、主机名）
const LOG_COLUMNS_HCI_ULOG = [
    { key: 'type', label: '行为', width: '160px', sortable: false, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.type || '').filter(Boolean))].sort() },
    { key: 'target', label: '对象', width: '180px', sortable: false, filterable: true },
    { key: 'start_time', label: '开始时间', width: '160px', sortable: true, filterable: false },
    { key: 'errcode_tracing', label: '错误码', width: '140px', sortable: false, filterable: true,
        getOptions: (allData) => {
            const opts = new Set();
            allData.forEach(l => {
                const v = (l.errcode_tracing || '').toString().trim();
                opts.add(v || '(无错误码)');
            });
            return [...opts].sort((a, b) => {
                if (a === '(无错误码)') return -1;
                if (b === '(无错误码)') return 1;
                return a.localeCompare(b);
            });
        },
        filterFn: (value, row) => {
            const v = (row.errcode_tracing || '').toString().trim();
            if (value === '(无错误码)') return v === '';
            return v === value;
        }
    },
    { key: 'description', label: '描述', width: '', sortable: false, filterable: true },
    { key: 'actions', label: '操作', width: '180px', sortable: false, filterable: false }
];

// HCI 告警（hci_alert）：主机名、目标、类型、描述、状态、时间
const LOG_COLUMNS_HCI_ALERT = [
    LOG_COL_DATETIME,
    { key: 'hostname', label: '主机名', width: '140px', sortable: false, filterable: true },
    { key: 'target', label: '目标', width: '160px', sortable: false, filterable: true },
    { key: 'type', label: '类型', width: '140px', sortable: false, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.type || '').filter(Boolean))].sort() },
    { key: 'description', label: '描述', width: '', sortable: false, filterable: true },
    { key: 'status', label: '状态', width: '80px', sortable: true, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.status ?? '').filter(v => v !== ''))].sort() },
    { key: 'actions', label: '操作', width: '180px', sortable: false, filterable: false }
];

// SCP 操作日志（scp_ulog）：对象类型、对象名称、操作、描述、状态、错误码、时间
const LOG_COLUMNS_SCP_ULOG = [
    LOG_COL_DATETIME,
    { key: 'object_type', label: '对象类型', width: '120px', sortable: false, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.object_type || '').filter(Boolean))].sort() },
    { key: 'object_name', label: '对象名称', width: '160px', sortable: false, filterable: true },
    { key: 'action', label: '操作', width: '120px', sortable: false, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.action || '').filter(Boolean))].sort() },
    { key: 'description', label: '描述', width: '', sortable: false, filterable: true },
    { key: 'state', label: '状态', width: '80px', sortable: true, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.state ?? '').filter(v => v !== ''))].sort() },
    { key: 'error_code', label: '错误码', width: '120px', sortable: false, filterable: true },
    { key: 'actions', label: '操作', width: '180px', sortable: false, filterable: false }
];

// SCP 告警（scp_alert）：告警名称、告警级别、状态、对象类型、对象名称、描述、时间
const LOG_COLUMNS_SCP_ALERT = [
    LOG_COL_DATETIME,
    { key: 'alarm_name', label: '告警名称', width: '180px', sortable: false, filterable: true },
    { key: 'severity_level', label: '告警级别', width: '100px', sortable: false, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.severity_level ?? '').filter(v => v !== ''))].sort() },
    { key: 'status', label: '状态', width: '80px', sortable: true, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.status ?? '').filter(v => v !== ''))].sort() },
    { key: 'object_type', label: '对象类型', width: '120px', sortable: false, filterable: true, filterType: 'select',
        getOptions: (allData) => [...new Set(allData.map(l => l.object_type || '').filter(Boolean))].sort() },
    { key: 'object_name', label: '对象名称', width: '160px', sortable: false, filterable: true },
    { key: 'description', label: '描述', width: '', sortable: false, filterable: true },
    { key: 'actions', label: '操作', width: '180px', sortable: false, filterable: false }
];

const LOG_COLUMNS_BY_TYPE = {
    hci_ulog: LOG_COLUMNS_HCI_ULOG,
    hci_alert: LOG_COLUMNS_HCI_ALERT,
    scp_ulog: LOG_COLUMNS_SCP_ULOG,
    scp_alert: LOG_COLUMNS_SCP_ALERT
};

const LOG_COLUMNS_DEFAULT_BY_TYPE = {
    hci_ulog: LOG_COLUMNS_HCI_ULOG.map(c => c.key),
    hci_alert: LOG_COLUMNS_HCI_ALERT.filter(c => c.key !== 'description').map(c => c.key),
    scp_ulog: LOG_COLUMNS_SCP_ULOG.filter(c => c.key !== 'description').map(c => c.key),
    scp_alert: LOG_COLUMNS_SCP_ALERT.filter(c => c.key !== 'description').map(c => c.key)
};

const LOG_STORAGE_KEY_BY_TYPE = {
    hci_ulog: 'log-detail-visible-columns-hci-ulog',
    hci_alert: 'log-detail-visible-columns-hci-alert',
    scp_ulog: 'log-detail-visible-columns-scp-ulog',
    scp_alert: 'log-detail-visible-columns-scp-alert'
};

// ==================== 页面初始化 ====================

/**
 * 日志区提示文案。
 * 表格容器在 SmartTable 首次渲染后会被替换成 log-detail-smart-table-container，
 * 两个 id 都要认；#log-detail-body 已从 app.html 删除，不能再往里写。
 */
function logDetailShowTableMessage(text) {
    // 提示会顶掉表格 DOM，实例跟着作废，否则下次刷新只 setData 不重建表格
    if (logSmartTable) {
        const uid = logSmartTable._uid;
        if (window[uid]) delete window[uid];
        logSmartTable = null;
    }
    const box = document.getElementById('log-detail-table-container')
        || document.getElementById('log-detail-smart-table-container');
    if (box) {
        box.innerHTML = `<p class="empty" style="padding:40px;text-align:center;color:var(--t2)">${_escHtml(text)}</p>`;
        return;
    }
    if (typeof showToast === 'function') showToast(text, 'error');
}

function initLogDetailPage() {
    // 优先从 hash 参数获取巡检ID（如 #log-detail?id=123）
    const pageParams = getPageParams('log-detail');
    logDetailInspectionId = pageParams.id;
    logDetailFromInspectionDetail = pageParams.from === 'inspection-detail' || document.referrer.includes('inspection-detail');

    // 兼容旧的查询参数方式（如 ?id=123）
    if (!logDetailInspectionId) {
        const params = new URLSearchParams(window.location.search);
        logDetailInspectionId = params.get('id');
    }

    if (!logDetailInspectionId) {
        logDetailShowTableMessage('缺少巡检ID参数');
        return;
    }

    // 从 URL 参数读取初始 tab（hci_ulog/hci_alert/scp_ulog/scp_alert）
    // 若 URL 未指定，先用默认 hci_ulog，等 4 类日志计数拉完后在 loadLogDetailLogs 末尾
    // 自动切到第一个数量不为 0 的 tab（避免首次打开看到空 tab，而问题其实在别的 tab）
    if (pageParams.log_type && LOG_COLUMNS_BY_TYPE[pageParams.log_type]) {
        logDetailCurrentTab = pageParams.log_type;
        logDetailTabFromUrl = true;
    } else {
        logDetailTabFromUrl = false;
    }

    // 设置当前 tab 激活态
    document.querySelectorAll('.log-detail-tab').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.logType === logDetailCurrentTab);
    });

    loadLogDetailInspectionInfo();
    loadLogDetailLogs();
}

function destroyLogDetailPage() {
    if (logSmartTable) {
        // 清理全局注册
        const uid = logSmartTable._uid;
        if (window[uid]) delete window[uid];
        logSmartTable = null;
    }
    // 清空 smart 容器内容，但保留 ID，下次进入复用同一容器
    const smartContainer = document.getElementById('log-detail-smart-table-container');
    if (smartContainer) smartContainer.innerHTML = '';
}

// ==================== 信息加载 ====================

// 返回巡检详情页
function backToInspectionDetail() {
    switchPage('inspection-detail', { id: logDetailInspectionId });
}

// 加载巡检基本信息
async function loadLogDetailInspectionInfo() {
    try {
        const response = await fetch(`${API_BASE}/api/ops/inspections/${logDetailInspectionId}`);
        const data = await response.json();

        document.getElementById('log-detail-inspection-id').textContent = data.id;
        document.getElementById('log-detail-env-ip').textContent = `${data.env_ip}:${data.port || 443}`;
        document.getElementById('log-detail-info-fail').textContent = data.fail_ulog || 0;
        document.getElementById('log-detail-info-alert').textContent = data.total_alert || 0;
        document.getElementById('log-detail-info-timeout').textContent = data.timeout_ulog || 0;
        document.getElementById('log-detail-info-type').textContent = data.env_type || '-';
        document.getElementById('log-detail-info-time').textContent = data.start_time ? new Date(data.start_time).toLocaleString('zh-CN') : '-';

        if (data.report) {
            document.getElementById('log-detail-report-content').textContent = data.report;
            document.getElementById('log-detail-report-section').style.display = 'block';
        }
    } catch (error) {
        console.error('加载巡检信息失败:', error);
    }
}

// 加载日志列表：一次拉 4 类日志全量数据缓存到前端，切 tab 时不重新请求
async function loadLogDetailLogs() {
    const statusEl = document.getElementById('log-detail-status-filter');
    const status = statusEl ? statusEl.value : '';
    const allTypes = ['hci_ulog', 'hci_alert', 'scp_ulog', 'scp_alert'];

    try {
        // 并行拉 4 类日志的全量数据，缓存到 logDetailAllLogsByType
        const results = await Promise.all(allTypes.map(t => {
            const p = new URLSearchParams({ page: 1, limit: 5000 });
            p.append('log_type', t);
            if (status) p.append('status', status);
            return fetch(`${API_BASE}/api/ops/inspections/${logDetailInspectionId}/logs?${p}`).then(r => r.json()).catch(() => ({ total: 0, data: [] }));
        }));
        allTypes.forEach((t, i) => {
            logDetailAllLogsByType[t] = results[i].data || [];
            const cnt = results[i].total || logDetailAllLogsByType[t].length;
            const badge = document.querySelector(`.log-detail-tab[data-log-type="${t}"] .tab-count`);
            if (badge) badge.textContent = cnt;
        });
    } catch (e) {
        console.error('加载日志失败:', e);
        logDetailShowTableMessage('日志加载失败');
        return;
    }

    // URL 未显式指定 tab 时，自动切到第一个数量不为 0 的 tab（按 hci_ulog → hci_alert → scp_ulog → scp_alert 顺序）
    // 让用户首次打开直接看到有问题的日志，而不是默认 hci_ulog 空白页
    if (!logDetailTabFromUrl) {
        const firstNonEmpty = allTypes.find(t => (logDetailAllLogsByType[t] || []).length > 0);
        if (firstNonEmpty && firstNonEmpty !== logDetailCurrentTab) {
            logDetailCurrentTab = firstNonEmpty;
            document.querySelectorAll('.log-detail-tab').forEach(btn => {
                btn.classList.toggle('active', btn.dataset.logType === logDetailCurrentTab);
            });
        }
    }

    // 渲染当前 tab
    renderCurrentTabData();
}

// 用缓存数据渲染当前 tab（不再发请求）
function renderCurrentTabData() {
    logDetailAllLogs = logDetailAllLogsByType[logDetailCurrentTab] || [];
    const total = logDetailAllLogs.length;
    document.getElementById('log-detail-count-info').textContent = `共 ${total} 条`;

    if (logDetailAllLogs.length === 0) {
        if (logSmartTable) {
            const uid = logSmartTable._uid;
            if (window[uid]) delete window[uid];
            logSmartTable = null;
        }
        const smartContainer = document.getElementById('log-detail-smart-table-container');
        if (smartContainer) smartContainer.innerHTML = '<p class="empty" style="padding:40px;text-align:center;color:var(--t2)">暂无该类型日志</p>';
        return;
    }

    const currentColumnsKey = logSmartTable ? logSmartTable._currentTab : null;
    if (!logSmartTable || currentColumnsKey !== logDetailCurrentTab) {
        renderLogDetailSmartTable();
    } else {
        logSmartTable.setData(logDetailAllLogs);
    }

    loadLogDetailDiagnosisButtons(logDetailAllLogs);
}

// 切换日志类型 tab：只用缓存数据切换，不重新请求
function switchLogDetailTab(logType) {
    if (logDetailCurrentTab === logType) return;
    logDetailCurrentTab = logType;
    document.querySelectorAll('.log-detail-tab').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.logType === logType);    });
    renderCurrentTabData();
}

// ==================== SmartTable 渲染 ====================

function renderLogDetailSmartTable() {
    const containerId = 'log-detail-smart-table-container';

    // 复用已有容器；首次进入页面时把 log-detail-table-container 替换为 smart 容器
    let smartContainer = document.getElementById(containerId);
    if (!smartContainer) {
        const tableContainer = document.getElementById('log-detail-table-container');
        if (tableContainer) {
            smartContainer = document.createElement('div');
            smartContainer.id = containerId;
            tableContainer.replaceWith(smartContainer);
        } else {
            console.error('[log-detail] 找不到表格容器');
            return;
        }
    } else {
        smartContainer.innerHTML = '';
    }

    const columns = LOG_COLUMNS_BY_TYPE[logDetailCurrentTab] || LOG_COLUMNS_HCI_ULOG;
    const visibleKeys = LOG_COLUMNS_DEFAULT_BY_TYPE[logDetailCurrentTab] || columns.map(c => c.key);

    logSmartTable = new SmartTable({
        containerId: containerId,
        columns: columns,
        data: logDetailAllLogs,
        pageSize: 20,
        showIndex: false,
        defaultVisibleColumns: visibleKeys,
        storageKey: LOG_STORAGE_KEY_BY_TYPE[logDetailCurrentTab] || 'log-detail-visible-columns',
        renderCell: (row, col, idx) => {
            const key = col.key;
            if (key === 'datetime') {
                const timeStr = row.time_period || row.create_time || '-';
                return `<td style="padding:12px 8px;white-space:nowrap;font-size:12px;color:var(--t2)">${_escHtml(timeStr)}</td>`;
            }
            if (key === 'start_time' || key === 'end_time') {
                const v = row[key];
                const timeStr = formatDateTime(v);
                return `<td style="padding:12px 8px;white-space:nowrap;font-size:12px;color:var(--t2)">${_escHtml(timeStr)}</td>`;
            }
            if (key === 'status' || key === 'state') {
                const statusVal = row[key] ?? '-';
                let statusText, statusStyle;
                if (statusVal === 0 || statusVal === '正常' || statusVal === '成功') { statusText = '正常'; statusStyle = 'background:rgba(16,185,129,0.15);color:var(--g)'; }
                else if (statusVal === 1 || statusVal === '失败') { statusText = '失败'; statusStyle = 'background:rgba(239,68,68,0.15);color:var(--r)'; }
                else if (statusVal === 2 || statusVal === '超时') { statusText = '超时'; statusStyle = 'background:rgba(245,158,11,0.15);color:var(--y)'; }
                else if (statusVal === 3 || statusVal === '跳过') { statusText = '跳过'; statusStyle = 'background:rgba(100,100,100,0.15);color:var(--t2)'; }
                else if (statusVal === '告警') { statusText = '告警'; statusStyle = 'background:rgba(245,158,11,0.15);color:var(--y)'; }
                else { statusText = String(statusVal || '-'); statusStyle = ''; }
                return `<td style="padding:12px 8px"><span style="padding:3px 8px;border-radius:6px;font-size:11px;${statusStyle}">${_escHtml(statusText)}</span></td>`;
            }
            if (key === 'severity_level') {
                const level = row.severity_level ?? '-';
                let levelStyle = '';
                if (level === '紧急' || level === 'critical') levelStyle = 'background:rgba(239,68,68,0.15);color:var(--r)';
                else if (level === '主要' || level === 'major') levelStyle = 'background:rgba(245,158,11,0.15);color:var(--y)';
                else if (level === '次要' || level === 'minor') levelStyle = 'background:rgba(0,212,255,0.15);color:var(--c)';
                else if (level === '警告' || level === 'warning') levelStyle = 'background:rgba(100,100,100,0.15);color:var(--t2)';
                return `<td style="padding:12px 8px;white-space:nowrap"><span style="padding:3px 8px;border-radius:6px;font-size:11px;${levelStyle}">${_escHtml(String(level))}</span></td>`;
            }
            if (key === 'hostname' || key === 'target' || key === 'object_name' || key === 'object_type' || key === 'alarm_name') {
                const val = row[key] || '-';
                return `<td style="padding:12px 8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px" title="${_escHtml(val)}">${_escHtml(val)}</td>`;
            }
            if (key === 'type' || key === 'action') {
                const val = row[key] || '-';
                // 操作类型徽标，颜色按当前 tab 大类
                const cat = logDetailCurrentTab;
                const badgeStyle = cat === 'hci_ulog' ? 'background:rgba(0,212,255,0.15);color:var(--c)' :
                                   cat === 'hci_alert' ? 'background:rgba(245,158,11,0.15);color:var(--y)' :
                                   cat === 'scp_ulog' ? 'background:rgba(79, 143, 207, 0.15);color:var(--p)' :
                                   'background:rgba(239,68,68,0.15);color:var(--r)';
                return `<td style="padding:12px 8px"><span style="padding:3px 8px;border-radius:6px;font-size:11px;${badgeStyle}" title="${_escHtml(val)}">${_escHtml(val)}</span></td>`;
            }
            if (key === 'errcode_tracing' || key === 'error_code') {
                const val = row[key] || '-';
                return `<td style="padding:12px 8px;white-space:nowrap;font-family:monospace;font-size:11px;color:var(--t2)" title="${_escHtml(String(val))}">${_escHtml(String(val))}</td>`;
            }
            if (key === 'description') {
                const val = row.description || '-';
                return `<td style="padding:12px 8px;white-space:normal;overflow:hidden;text-overflow:ellipsis;max-width:500px" title="${_escHtml(val)}">${_escHtml(val)}</td>`;
            }
            if (key === 'actions') {
                // pipeline_check 类型：显示"查看流水线"按钮，跳转到流水线详情
                // 行的流水线 ID：inspection_log 无 pipeline_id 列，写日志时 log_id 存的就是 pipeline_id
                // （见 Service/export_service/run_inspection.js），故取 pipeline_id/ log_id
                if (row.log_type === 'pipeline_check' && (row.pipeline_id || row.log_id)) {
                    // flex 容器不能是 <td> 本身：td 变成 flex 后不再是 table-cell，整行高度对不齐
                    return `<td style="padding:12px 8px"><div style="white-space:nowrap;display:flex;gap:6px;align-items:center">
                        <button class="action-btn primary" onclick="viewPipelineDetailFromLog('${encodeURIComponent(row.pipeline_id || row.log_id)}')">查看流水线</button>
                    </div></td>`;
                }
                const issueBtn = row.issue_url
                    ? `<button class="action-btn" style="border-color:var(--g);color:var(--g)" onclick="window.open('${row.issue_url}', '_blank')">查看问题</button>`
                    : `<button class="action-btn danger" onclick="createLogDetailIssue(${row.id})">创建问题</button>`;

                const diagBtn = `<button id="diag-btn-${row.id}" class="action-btn" style="display:none;color:var(--y);border-color:var(--y)" onclick="openLogDetailDiagnosisModal(${row.id})">诊断</button>`;

                return `<td style="padding:12px 8px"><div style="white-space:nowrap;display:flex;gap:6px;align-items:center">${diagBtn}
                    <button class="action-btn primary" onclick="viewLogDetailLogDetail(${row.id})">详情</button>
                    ${issueBtn}
                </div></td>`;
            }
            return `<td>${row[key] ?? '-'}</td>`;
        }
    });
    logSmartTable._currentTab = logDetailCurrentTab;
    logSmartTable.render();
}

// ==================== 诊断按钮异步加载 ====================

// 异步加载诊断按钮状态
async function loadLogDetailDiagnosisButtons(logs) {
    for (const log of logs) {
        try {
            const response = await fetch(`${API_BASE}/api/experience/match`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    log_type: log.log_type,
                    description: log.description,
                    type: log.type || log.action
                })
            });
            const result = await response.json();
            const matches = result.data || [];

            const diagBtnEl = document.getElementById(`diag-btn-${log.id}`);
            if (diagBtnEl && matches.length > 0) {
                diagBtnEl.style.display = 'inline-block';
                diagBtnEl.title = `推荐诊断: ${matches.map(m => m.name).join(', ')}`;
                diagBtnEl.dataset.matches = JSON.stringify(matches);
                diagBtnEl.dataset.logData = JSON.stringify({
                    log_type: log.log_type,
                    description: log.description,
                    hostname: log.hostname,
                    target: log.target
                });
            }
        } catch (e) {
            // ignore
        }
    }
}

// ==================== 工具函数 ====================

function formatLogDetailLogType(type) {
    const map = {
        'hci_ulog': 'HCI操作',
        'hci_alert': 'HCI告警',
        'scp_ulog': 'SCP操作',
        'scp_alert': 'SCP告警'
    };
    return map[type] || type;
}

function _escHtml(str) {
    if (!str) return '';
    return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ==================== 刷新 ====================

function filterLogDetailLogs() { loadLogDetailLogs(); }

function refreshLogDetail() {
    loadLogDetailInspectionInfo();
    loadLogDetailLogs();
}

// ==================== 日志详情弹窗 ====================

// 从流水线巡检日志跳转到流水线详情页
function viewPipelineDetailFromLog(pipelineId) {
    const id = decodeURIComponent(pipelineId);
    // 入参为流水线 ID，按 pipeline-detail 页面约定的 pipeline_id 参数传递
    switchPage('pipeline-detail', { pipeline_id: id });
}

// 查看日志详情
async function viewLogDetailLogDetail(logId) {
    logDetailCurrentLogId = logId;
    try {
        const response = await fetch(`${API_BASE}/api/ops/logs/${logId}`);
        const log = await response.json();

        logDetailCurrentTdTemplate = log.td_template || '';
        const headers = getLogDetailTableHeaders(log.log_type);

        let detailHtml = `
            <div class="detail-grid">
                <div class="detail-item"><label>日志ID</label><span>${log.id}</span></div>
                <div class="detail-item"><label>日志类型</label><span>${formatLogDetailLogType(log.log_type)}</span></div>
                <div class="detail-item"><label>出现次数</label><span>${log.occurrence_count || 1}</span></div>
                <div class="detail-item"><label>时间段</label><span>${log.time_period || '-'}</span></div>
        `;

        headers.forEach(h => {
            let value = log[h.field];
            if (value === undefined || value === null || value === '') value = '-';
            else if (h.field === 'start_time' || h.field === 'end_time') {
                value = formatDateTime(value);
            }
            const isFull = h.field === 'description' || h.field === 'time_period';
            detailHtml += `<div class="detail-item${isFull ? ' full' : ''}"><label>${h.label}</label><span>${value}</span></div>`;
        });

        if (log.td_template) {
            detailHtml += `<div class="detail-item full"><label>问题模板</label><span>${log.td_template}</span></div>`;
        }

        // 显示相似日志列表
        if (log.similar_logs && log.similar_logs.length > 0) {
            detailHtml += `
                <div class="detail-item full">
                    <label>相似历史日志 (已关联Issue)</label>
                    <div class="similar-info" style="margin-top:8px;padding:12px;background:rgba(245,158,11,0.1);border:1px solid rgba(245,158,11,0.3);border-radius:8px">
                        <div class="similar-list" style="display:flex;flex-direction:column;gap:8px">
                            ${log.similar_logs.map(sl => {
                                const timeStr = sl.create_time ? new Date(sl.create_time).toLocaleString('zh-CN') : '-';
                                return `
                                    <div class="similar-item" style="display:flex;align-items:center;justify-content:space-between;padding:10px;background:var(--surface-2);border-radius:6px;font-size:12px">
                                        <div style="display:flex;align-items:center;gap:8px">
                                            <span style="padding:4px 8px;border-radius:6px;font-size:10px;background:rgba(0,212,255,0.15);color:var(--c)">${formatLogDetailLogType(sl.log_type)}</span>
                                            <span>${sl.hostname || '-'}</span>
                                            <span style="color:var(--t2)">${timeStr}</span>
                                        </div>
                                        <a href="${sl.issue_url}" target="_blank" style="color:var(--c);text-decoration:none;font-size:12px">查看Issue →</a>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                </div>
            `;
        }

        detailHtml += '</div>'; // 关闭 detail-grid
        document.getElementById('detail-info-modal-content').innerHTML = detailHtml;
        document.getElementById('detail-info-modal-title').textContent = '日志详情';

        // 显示"创建问题"按钮（如果没有关联Issue）
        const actionBtn = document.getElementById('detail-info-modal-action');
        if (actionBtn) {
            if (log.issue_url) {
                actionBtn.style.display = 'none';
            } else {
                actionBtn.style.display = 'inline-block';
                actionBtn.textContent = '创建问题';
                actionBtn.onclick = () => {
                    closeDetailInfoModal();
                    createLogDetailIssue(logId);
                };
            }
        }

        document.getElementById('detail-info-modal').classList.add('on');
    } catch (error) {
        alert('获取日志详情失败: ' + error.message);
    }
}

// ==================== 创建问题 ====================

// 创建问题
async function createLogDetailIssue(logId) {
    logDetailCurrentLogId = logId;
    try {
        const logResponse = await fetch(`${API_BASE}/api/ops/logs/${logId}`);
        const log = await logResponse.json();

        const configResponse = await fetch(`${API_BASE}/api/gitlab/config`);
        const gitlabConfig = await configResponse.json();

        logDetailCurrentTdTemplate = log.td_template || '';

        if (log.collect_links && log.collect_links.length > 0) {
            const collectLinksText = log.collect_links.map(item => {
                return `${item.date}日志: ${item.link}`;
            }).join('  \n');
            logDetailCurrentTdTemplate = `**采集日志链接：**  \n${collectLinksText}  \n\n` + logDetailCurrentTdTemplate;
        }

        const opType = log.type || log.action || log.alarm_name || '未知操作';
        let desc = log.description || '';
        const shortDesc = desc.length > 50 ? desc.substring(0, 50) + '...' : desc;
        const title = `[${log.hostname || '未知'}] ${opType}失败: ${shortDesc}`;

        document.getElementById('issue-base-url').value = gitlabConfig.base_url || 'http://code.sangfor.org';
        document.getElementById('issue-project').value = gitlabConfig.project || '';
        document.getElementById('issue-title').value = title;
        document.getElementById('issue-assignee').value = gitlabConfig.assignee || '';
        document.getElementById('issue-labels').value = (gitlabConfig.labels || []).join(', ');
        document.getElementById('issue-description').value = logDetailCurrentTdTemplate || '';
        document.getElementById('issue-failure-id').value = logId;
        document.getElementById('issue-source-type').value = 'log';  // 标记来源为日志

        const btn = document.getElementById('issue-submit-btn');
        btn.disabled = false;
        btn.textContent = '创建';

        document.getElementById('issue-modal').classList.add('on');
    } catch (error) {
        console.error('[LogDetail] 获取数据失败:', error);
        alert('获取数据失败: ' + error.message);
    }
}

// ==================== 诊断弹窗 ====================

let logDetailCurrentDiagLogId = null;
let logDetailCurrentDiagMatches = [];

async function openLogDetailDiagnosisModal(logId) {
    logDetailCurrentDiagLogId = logId;
    const diagBtnEl = document.getElementById(`diag-btn-${logId}`);
    if (!diagBtnEl) return;

    logDetailCurrentDiagMatches = JSON.parse(diagBtnEl.dataset.matches || '[]');

    const modalHtml = `
        <div class="modal on" id="log-diagnosis-modal" style="z-index:2001">
            <div class="mb" style="max-width:700px">
                <div class="mh">
                    <h2>执行诊断脚本</h2>
                    <dfx-button onclick="closeLogDetailDiagnosisModal()" data-kind="default" data-label="关闭"></dfx-button>
                </div>
                <div class="mb2">
                    <div style="margin-bottom:16px">
                        <label style="color:var(--t2);font-size:12px;display:block;margin-bottom:8px">选择诊断脚本</label>
                        <select id="log-diag-script-select" style="width:100%;padding:10px 14px;background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:14px" onchange="onLogDetailDiagScriptChange()">
                            ${logDetailCurrentDiagMatches.map((m, i) => `<option value="${i}">${m.name} - ${m.script_description}</option>`).join('')}
                        </select>
                    </div>
                    <div style="padding:12px;background:var(--surface-2);border-radius:8px;margin-bottom:16px">
                        <div style="font-size:12px;color:var(--t2);margin-bottom:4px">脚本内容：</div>
                        <pre id="log-diag-script-content" style="font-size:12px;color:var(--t);white-space:pre-wrap;word-break:break-all;font-family:monospace;background:var(--surface-3);padding:8px;border-radius:6px;max-height:150px;overflow:auto"></pre>
                    </div>
                    <div style="margin-bottom:16px">
                        <label style="color:var(--t2);font-size:12px;display:block;margin-bottom:8px">执行节点</label>
                        <input type="text" id="log-diag-node-ip" style="width:100%;padding:10px 14px;background:var(--surface-2);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-size:14px" placeholder="节点IP，默认为日志所在主机">
                    </div>
                    <div id="log-diag-result" style="display:none;padding:12px;background:rgba(16,185,129,0.1);border-radius:8px;border:1px solid rgba(16,185,129,0.3)">
                        <h4 style="font-size:14px;color:var(--g);margin-bottom:8px">诊断结果</h4>
                        <pre id="log-diag-output" style="font-size:12px;color:var(--t);white-space:pre-wrap;word-break:break-all;max-height:300px;overflow:auto;background:var(--surface-3);padding:12px;border-radius:6px"></pre>
                    </div>
                    <div id="log-diag-error" style="display:none;padding:12px;background:rgba(239,68,68,0.1);border-radius:8px;border:1px solid rgba(239,68,68,0.3)">
                        <h4 style="font-size:14px;color:var(--r);margin-bottom:8px">执行出错</h4>
                        <pre id="log-diag-error-msg" style="font-size:12px;color:var(--t);white-space:pre-wrap"></pre>
                    </div>
                </div>
                <div class="mf">
                    <dfx-button onclick="closeLogDetailDiagnosisModal()" data-kind="default" data-label="关闭"></dfx-button>
                    <button class="btn btn-primary" id="log-diag-execute-btn" onclick="executeLogDetailDiagnosis()">执行诊断</button>
                </div>
            </div>
        </div>
    `;

    const existingModal = document.getElementById('log-diagnosis-modal');
    if (existingModal) existingModal.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);

    onLogDetailDiagScriptChange();

    const logData = JSON.parse(diagBtnEl.dataset.logData || '{}');
    document.getElementById('log-diag-node-ip').value = logData.hostname || logData.target || '';
}

function closeLogDetailDiagnosisModal() {
    const modal = document.getElementById('log-diagnosis-modal');
    if (modal) modal.remove();
}

function onLogDetailDiagScriptChange() {
    const idx = document.getElementById('log-diag-script-select').value;
    const match = logDetailCurrentDiagMatches[idx];
    if (match) {
        document.getElementById('log-diag-script-content').textContent = match.script_command || '(脚本文件)';
    }
}

async function executeLogDetailDiagnosis() {
    const idx = document.getElementById('log-diag-script-select').value;
    const match = logDetailCurrentDiagMatches[idx];
    const nodeIp = document.getElementById('log-diag-node-ip').value.trim();

    if (!match) return;

    const btn = document.getElementById('log-diag-execute-btn');
    btn.disabled = true;
    btn.textContent = '执行中...';

    document.getElementById('log-diag-result').style.display = 'none';
    document.getElementById('log-diag-error').style.display = 'none';

    let envIp = '';
    try {
        const resp = await fetch(`${API_BASE}/api/ops/inspections/${logDetailInspectionId}`);
        const data = await resp.json();
        envIp = data.env_ip;
    } catch (e) {}

    if (!envIp) {
        showLogDetailDiagError('无法获取环境信息');
        btn.disabled = false;
        btn.textContent = '执行诊断';
        return;
    }

    try {
        const response = await fetch(`${API_BASE}/api/experience/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                experience_id: match.id,
                env_ip: envIp,
                node_ip: nodeIp || undefined,
                inspection_id: logDetailInspectionId,
                log_id: logDetailCurrentDiagLogId
            })
        });

        const result = await response.json();

        if (result.success) {
            document.getElementById('log-diag-result').style.display = 'block';
            document.getElementById('log-diag-output').textContent = result.output || '无输出';
            if (result.error) {
                document.getElementById('log-diag-output').textContent += '\n\n[警告] ' + result.error;
            }
        } else {
            showLogDetailDiagError(result.error || '执行失败');
        }
    } catch (error) {
        showLogDetailDiagError(error.message);
    }

    btn.disabled = false;
    btn.textContent = '执行诊断';
}

function showLogDetailDiagError(msg) {
    document.getElementById('log-diag-error').style.display = 'block';
    document.getElementById('log-diag-error-msg').textContent = msg;
}

// ==================== 兼容旧代码 ====================

// getLogDetailTableHeaders 仍被 viewLogDetailLogDetail 使用
function getLogDetailTableHeaders(logType) {
    if (logType === 'hci_ulog') return LOG_DETAIL_DISPLAY_FIELDS_HCI_ULOG;
    if (logType === 'hci_alert') return LOG_DETAIL_DISPLAY_FIELDS_HCI_ALERT;
    if (logType === 'scp_ulog') return LOG_DETAIL_DISPLAY_FIELDS_SCP_ULOG;
    if (logType === 'scp_alert') return LOG_DETAIL_DISPLAY_FIELDS_SCP_ALERT;
    return LOG_DETAIL_DISPLAY_FIELDS_HCI_ULOG;
}

// 显示字段定义（仍被 viewLogDetailLogDetail 使用）
const LOG_DETAIL_DISPLAY_FIELDS_HCI_ULOG = [
    {field: 'type', label: '行为', flex: 1, minWidth: 70},
    {field: 'target', label: '对象', flex: 1.5, minWidth: 120},
    {field: 'object_type', label: '对象类型', flex: 1, minWidth: 80},
    {field: 'operator', label: '操作人', flex: 1, minWidth: 80},
    {field: 'hostname', label: '主机名', flex: 1, minWidth: 100},
    {field: 'start_time', label: '开始时间', flex: 1.4, minWidth: 140},
    {field: 'end_time', label: '结束时间', flex: 1.4, minWidth: 140},
    {field: 'status', label: '状态', flex: 0.8, minWidth: 60},
    {field: 'errcode_tracing', label: '错误码', flex: 1.2, minWidth: 100, truncate: 15},
    {field: 'description', label: '描述', flex: 4, minWidth: 300},
    {field: 'time_period', label: '时间段', flex: 1.5, minWidth: 140}
];

const LOG_DETAIL_DISPLAY_FIELDS_HCI_ALERT = [
    {field: 'hostname', label: '主机名', flex: 1, minWidth: 100},
    {field: 'target', label: '目标', flex: 1.5, minWidth: 120},
    {field: 'type', label: '类型', flex: 1, minWidth: 70},
    {field: 'description', label: '描述', flex: 4, minWidth: 300},
    {field: 'status', label: '状态', flex: 0.8, minWidth: 60},
    {field: 'time_period', label: '时间段', flex: 1.5, minWidth: 140}
];

const LOG_DETAIL_DISPLAY_FIELDS_SCP_ULOG = [
    {field: 'object_type', label: '对象类型', flex: 1, minWidth: 80},
    {field: 'object_name', label: '对象名称', flex: 1.2, minWidth: 100},
    {field: 'action', label: '操作', flex: 1, minWidth: 70},
    {field: 'description', label: '描述', flex: 4, minWidth: 300},
    {field: 'state', label: '状态', flex: 0.8, minWidth: 60},
    {field: 'error_code', label: '错误码', flex: 1.2, minWidth: 100, truncate: 15},
    {field: 'time_period', label: '时间段', flex: 1.5, minWidth: 140}
];

const LOG_DETAIL_DISPLAY_FIELDS_SCP_ALERT = [
    {field: 'alarm_name', label: '告警名称', flex: 1.2, minWidth: 100},
    {field: 'severity_level', label: '告警级别', flex: 1, minWidth: 80},
    {field: 'status', label: '状态', flex: 0.8, minWidth: 60},
    {field: 'object_type', label: '对象类型', flex: 1, minWidth: 80},
    {field: 'object_name', label: '对象名称', flex: 1.2, minWidth: 100},
    {field: 'description', label: '描述', flex: 4, minWidth: 300},
    {field: 'time_period', label: '时间段', flex: 1.5, minWidth: 140}
];
