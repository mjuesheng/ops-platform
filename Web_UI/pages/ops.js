/**
 * 运维页面模块 - 完整版
 */

// 环境数据缓存
let opsEnvDataCache = [];
let importClustersData = [];
let importSearch = null;
let importBusy = false;
let importNodeContext = null;
let importFilteredProductCount = 0;
const importSelection = new Map();
const importNodeCache = new Map();
let collectConfigData = [];


// 导入表格
const IMPORT_COLUMNS = [
    { key: 'cluster_ip', label: '环境', sortable: true, filterable: true, getValue: importEnvironmentLabel },
    { key: 'product', label: '产品', sortable: true, filterable: true, filterType: 'select' },
    { key: 'version', label: '版本', sortable: true, filterable: true },
    { key: 'arch', label: '架构', sortable: true, filterable: true, filterType: 'select' },
    { key: 'node_count', label: '节点', sortable: true, filterable: false },
    { key: 'cluster_status', label: '状态', sortable: true, filterable: true, filterType: 'select',
      filterLabels: { idle: '空闲', busy: '使用中', warning: '异常', error: '异常' } },
    { key: 'user_info', label: '使用人', sortable: true, filterable: true },
    { key: 'group_info', label: '归属组', sortable: true, filterable: true },
    { key: 'purpose', label: '用途', sortable: false, filterable: true },
    { key: 'exists', label: '导入状态', sortable: true, filterable: false },
    { key: 'actions', label: '操作', sortable: false, filterable: false },
];
let importSmartTable = null;

// Collect config table columns
const COLLECT_CONFIG_COLUMNS = [
    { key: 'env_ip',      label: '环境IP',       sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'product_type', label: '类型',         sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'version',      label: '版本',         sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'ssh_user',     label: 'SSH用户',      sortable: false, filterable: false, filterType: 'text' },
    { key: 'ssh_port',     label: 'SSH端口',      sortable: true,  filterable: false, filterType: 'text' },
    { key: 'remarks',      label: '备注',         sortable: false, filterable: true,  filterType: 'text' },
    { key: 'collect_enabled', label: '启用采集',  sortable: false, filterable: false, filterType: 'text' },
    { key: 'inspect_enabled', label: '自动巡检',  sortable: false, filterable: false, filterType: 'text' },
    { key: 'notify_enabled',  label: '自动通知',  sortable: false, filterable: false, filterType: 'text' },
    { key: 'actions',      label: '操作',         sortable: false, filterable: false, filterType: 'text' }
];
const COLLECT_CONFIG_COLUMNS_DEFAULT = ['env_ip','product_type','version','ssh_user','ssh_port','remarks','collect_enabled','inspect_enabled','notify_enabled','actions'];
let collectConfigSmartTable = null;

// Collected logs modal table columns
const COLLECTED_LOGS_COLUMNS = [
    { key: 'collect_log_date_range', label: '采集范围', sortable: false, filterable: true,  filterType: 'text' },
    { key: 'create_time',            label: '采集时间', sortable: false, filterable: false, filterType: 'text' },
    { key: 'special_collect_ids',    label: '采集专项', sortable: false, filterable: true,  filterType: 'text' },
    { key: 'core_files',             label: 'Core文件', sortable: false, filterable: false, filterType: 'text' },
    { key: 'process',                label: '进度',     sortable: true,  filterable: false, filterType: 'text' },
    { key: 'status',                 label: '状态',     sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'actions',                label: '操作',     sortable: false, filterable: false, filterType: 'text' }
];
const COLLECTED_LOGS_COLUMNS_DEFAULT = ['collect_log_date_range','create_time','special_collect_ids','core_files','process','status','actions'];
let collectedLogsSmartTable = null;

// 采集记录列表弹窗（全量采集记录）列定义
const COLLECT_LOGS_COLUMNS = [
    { key: 'id',          label: '记录ID',   sortable: true,  filterable: false, filterType: 'text' },
    { key: 'env_ip',      label: '环境IP',   sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'date_range',  label: '采集范围', sortable: false, filterable: true,  filterType: 'text' },
    { key: 'create_time', label: '采集时间', sortable: true,  filterable: false, filterType: 'text' },
    { key: 'core_files',  label: 'Core文件', sortable: false, filterable: false, filterType: 'text' },
    { key: 'process',     label: '进度',     sortable: true,  filterable: false, filterType: 'text' },
    { key: 'status',      label: '状态',     sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'actions',     label: '操作',     sortable: false, filterable: false, filterType: 'text' }
];
const COLLECT_LOGS_PAGE_SIZE = 20;
let collectLogsSmartTable = null;
let collectLogsListData = [];


// ==================== 运维 Tab 状态 ====================
let opsCurrentTab = 'overview'; // 'overview' | 'testclaw' | 'env'
// 运维环境状态
let opsEnvData = [];           // 环境列表全部数据
let tcEnvCronMap = {};          // { env_ip: { stability_cron, reliability_cron } }
let tcDefaultCron = '0 3 * * *'; // TestClaw 默认 cron（从 API 获取后更新）


// 运维总览 SmartTable 列定义
const OPS_OVERVIEW_COLUMNS = [
    { key: 'cluster_ip',   label: '环境IP',     width: '130px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'user_info',    label: '使用者',     width: '100px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'product',      label: '产品',       width: '70px',  sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'version',      label: '版本',       width: '110px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'arch',         label: '架构',       width: '70px',  sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'group_info',   label: '巡检类型',   width: '90px',  sortable: false, filterable: true,  filterType: 'select' },
    { key: 'last_result',  label: '最近执行',     width: '60px',  sortable: false, filterable: false },
    { key: 'suspected_bug',label: '疑似Bug',    width: '60px',  sortable: true,  filterable: false },
    { key: 'known_bug',    label: '已知Bug',    width: '60px',  sortable: true,  filterable: false },
    { key: 'pending',      label: '待确认',     width: '60px',  sortable: true,  filterable: false },
    { key: 'actions',      label: '操作',       width: '72px',  sortable: false, filterable: false, pinned: true }
];
const OPS_OVERVIEW_COLUMNS_DEFAULT = ['cluster_ip','user_info','product','version','arch','group_info','last_result','suspected_bug','known_bug','pending','actions'];
// 表格右上角关键筛选项（与环境管理一致：列级漏斗不再显示，只留常用下拉）
const OPS_OVERVIEW_QUICK_FILTER_HTML = `<div class="env-quick-filters">
    <select class="env-quick-select" data-ops-quick-key="product" aria-label="按产品筛选" onchange="setOpsOverviewQuickFilter(\'product\', this.value)">
        <option value="">全部产品</option>
    </select>
    <select class="env-quick-select" data-ops-quick-key="group_info" aria-label="按巡检类型筛选" onchange="setOpsOverviewQuickFilter(\'group_info\', this.value)">
        <option value="">全部巡检类型</option>
    </select>
    <select class="env-quick-select" data-ops-quick-key="last_result" aria-label="按最近执行筛选" onchange="setOpsOverviewQuickFilter(\'last_result\', this.value)">
        <option value="">全部执行结果</option>
    </select>
</div>`;

// 设置运维总览的列筛选（走 SmartTable columnFilters）
function setOpsOverviewQuickFilter(key, value) {
    const table = opsOverviewDataView && opsOverviewDataView.getListView();
    if (!table) return;
    if (value) table.columnFilters[key] = [value];
    else delete table.columnFilters[key];
    table.currentPage = 1;
    table.render();
}

// 表格重渲染后回填下拉选项与当前值（只需要处理「当前视图」那一份）
function syncOpsOverviewQuickFilters() {
    const table = opsOverviewDataView && opsOverviewDataView.getListView();
    if (!table) return;
    const root = document.getElementById('ops-overview-data-view-container');
    if (!root) return;
    root.querySelectorAll('.env-quick-select').forEach(el => {
        const key = el.dataset.opsQuickKey;
        if (!key) return;
        if (!el.dataset.filled) {
            const options = table.getColumnOptions(key) || [];
            el.insertAdjacentHTML('beforeend', options.map(v =>
                `<option value="${escapeHtml(String(v))}">${escapeHtml(String(v))}</option>`
            ).join(''));
            el.dataset.filled = '1';
        }
        el.value = (table.columnFilters[key] || [])[0] || '';
    });
}

let opsOverviewSmartTable = null;
let opsOverviewDataView = null;    // DataView 实例（管理列表/分组切换）
let opsOverviewFilteredData = [];  // DataView 当前过滤后的数据
let opsOverviewEnvStats = [];  // 从 env-stats API 获取的每条环境最新 AI 巡检统计
  // cluster_ip -> anomalies 列表

// 运维总览 DataView 分组维度定义
const OPS_OVERVIEW_GROUP_DIMENSIONS = [
    { key: 'user_info',   label: '使用人',     getValue: env => { const v = env.user_info || '无'; return { key: v, display: v }; } },
    { key: 'version',     label: '版本',       getValue: env => { const m = (env.version || '').match(/(\d+\.\d+\.\d+)/); const v = m ? m[1] : (env.version || '未知版本'); return { key: v, display: v }; } },
    { key: 'group_info',  label: '巡检类型',   getValue: env => { const v = env.group_info || '未配置'; return { key: v, display: v }; } },
    { key: 'last_result', label: '最近执行结果', getValue: env => { const v = env.last_result || '未进行'; return { key: v, display: v }; } }
];
const OPS_OVERVIEW_DEFAULT_DIMENSIONS = ['user_info'];

// ==================== Tab 渲染 ====================

// 渲染运维主 Tab 结构
function renderOpsTabs() {
    const container = document.getElementById('ops-tabs-content');
    if (!container) return;

    const tabHtml = `
        <div class="ops-tabs" style="display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap">
            <button class="tab-btn ${opsCurrentTab === 'overview' ? 'active' : ''}" onclick="switchOpsTab('overview')">运维总览</button>
            <button class="tab-btn ${opsCurrentTab === 'testclaw' ? 'active' : ''}" onclick="switchOpsTab('testclaw')">AI运维</button>
            <button class="tab-btn ${opsCurrentTab === 'env' ? 'active' : ''}" onclick="switchOpsTab('env')">运维配置</button>
        </div>
        <div id="ops-tab-content"></div>
    `;
    container.innerHTML = tabHtml;

    const tabContentEl = document.getElementById('ops-tab-content');
    if (tabContentEl) tabContentEl.classList.toggle('th-fill', opsCurrentTab === 'testclaw');

    // 渲染当前 Tab 内容
    if (opsCurrentTab === 'env') {
        renderEnvTab();
    } else if (opsCurrentTab === 'testclaw') {
        renderTestclawTab();
    } else if (opsCurrentTab === 'overview') {
        renderOpsOverviewTab();
    }
}

function switchOpsTab(tab) {
    if (!['overview', 'testclaw', 'env'].includes(tab)) tab = 'overview';
    // 切换 tab 前，把表单 panel detach 到 body 隐藏，避免被 innerHTML 销毁（保留表单状态）
    const detachPanel = (id) => {
        const panel = document.getElementById(id);
        if (panel && panel.parentElement && panel.parentElement.id !== 'ops-form-detached-pool') {
            const pool = document.getElementById('ops-form-detached-pool') || (() => {
                const p = document.createElement('div');
                p.id = 'ops-form-detached-pool';
                p.style.display = 'none';
                document.body.appendChild(p);
                return p;
            })();
            pool.appendChild(panel);
            panel.style.display = 'none';
        }
    };
    detachPanel('ops-aicheck-form-panel');

    opsCurrentTab = tab;
    // AI运维 tab 用 flex 填充链路（表单固定 + 表格内部滚动），
    // 其它 tab 维持 overflow:auto 兜底
    const tabContentEl = document.getElementById('ops-tab-content');
    if (tabContentEl) tabContentEl.classList.toggle('th-fill', tab === 'testclaw');
    document.querySelectorAll('.ops-tabs .tab-btn').forEach(btn => {
        const tabName = btn.textContent.trim();
        const isActive = (tab === 'overview' && tabName === '运维总览') ||
                         (tab === 'env' && tabName === '运维配置') ||
                         (tab === 'testclaw' && tabName === 'AI运维');
        btn.classList.toggle('active', isActive);
    });

    if (tab === 'env') {
        renderEnvTab();
    } else if (tab === 'testclaw') {
        renderTestclawTab();
    } else if (tab === 'overview') {
        renderOpsOverviewTab();
    }
}

// ==================== 运维总览 Tab（真正的总览）====================
let opsOverviewCurrentRange = 'today';  // 'today' | 'yesterday' | '7days'
let opsOverviewData = null;

function setOpsOverviewRange(range) {
    if (!['today', 'yesterday', '7days'].includes(range)) return;
    opsOverviewCurrentRange = range;
    loadOpsOverview();
}

async function loadOpsOverview() {
    const container = document.getElementById('ops-tab-content');
    if (!container) return;
    container.innerHTML = `<div class="loading" style="text-align:center;padding:60px;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>`;
    try {
        const resp = await fetch(`${API_BASE}/api/ops/overview-stats?range=${opsOverviewCurrentRange}`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        opsOverviewData = await resp.json();
        renderOpsOverview();
    } catch (e) {
        if (opsCurrentTab !== 'overview') return;
        container.innerHTML = `<div class="empty" style="text-align:center;padding:60px;color:var(--r)">加载失败: ${_escHtml(e.message)}</div>`;
    }
}

function renderOpsOverviewTab() {
    loadOpsOverview();
}

// 数字聚合（MySQL SUM 返回 decimal 字符串）
function _toInt(v) { const n = parseInt(v); return isNaN(n) ? 0 : n; }

function renderOpsOverview() {
    const container = document.getElementById('ops-tab-content');
    if (opsCurrentTab !== 'overview' || !container || !opsOverviewData) return;

    const data = opsOverviewData;
    const ranges = (data.ranges || []).map(r => ({
        ...r,
        runs: _toInt(r.runs),
        pass: _toInt(r.pass),
        fail: _toInt(r.fail),
        rate: _toInt(r.rate)
    }));
    const summary = {
        ...data.summary,
        runs: _toInt(data.summary?.runs),
        pass: _toInt(data.summary?.pass),
        fail: _toInt(data.summary?.fail),
        rate: _toInt(data.summary?.rate),
        aiRuns: _toInt(data.summary?.aiRuns),
        envCount: _toInt(data.summary?.envCount),
        expectedEnvs: _toInt(data.summary?.expectedEnvs),
        inspectedEnvs: _toInt(data.summary?.inspectedEnvs),
        uninspectedCount: _toInt(data.summary?.uninspectedCount),
        problemCount: _toInt(data.summary?.problemCount),
        unconfirmedCount: _toInt(data.summary?.unconfirmedCount)
    };
    const failTops = (data.failTops || []).map(t => ({
        env_ip: t.env_ip,
        runs: _toInt(t.runs),
        fail_ulog_total: _toInt(t.fail_ulog_total),
        total_ulog_total: _toInt(t.total_ulog_total),
        last_time: t.last_time
    }));
    const aiRecent = data.aiRecent || [];
    const recentEvents = data.recentEvents || [];
    const maintainerCoverage = (data.maintainerCoverage || []).map(m => ({
        ...m,
        expected: _toInt(m.expected),
        inspected: _toInt(m.inspected),
        problem: _toInt(m.problem),
        unconfirmed: _toInt(m.unconfirmed),
        rate: _toInt(m.rate),
        problemRate: _toInt(m.problemRate)
    }));
    const uninspectedEnvs = data.uninspectedEnvs || [];
    const problemEnvs = data.problemEnvs || [];
    const unconfirmedEnvs = data.unconfirmedEnvs || [];

    const maxFail = failTops.length > 0 ? Math.max(...failTops.map(t => t.fail_ulog_total), 1) : 1;

    container.innerHTML = `
        <div id="ops-overview-root">
            <div class="overview-triplet">
                ${ranges.map(r => {
                    const active = r.key === opsOverviewCurrentRange;
                    return `
                    <button type="button" onclick="setOpsOverviewRange('${r.key}')"
                        style="cursor:pointer;text-align:left;padding:14px 16px;border-radius:10px;border:1px solid ${active ? 'var(--c)' : 'var(--bd)'};
                            background:${active ? 'rgba(0,212,255,0.08)' : 'var(--surface)'};transition:all .15s">
                        <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:10px">
                            <span style="font-size:13px;color:var(--t2);font-weight:500">${_escHtml(r.label)}</span>
                            ${active ? '<span style="font-size:10px;color:var(--c);letter-spacing:.5px">当前视图</span>' : ''}
                        </div>
                        <div style="display:flex;align-items:baseline;gap:14px;font-variant-numeric:tabular-nums">
                            <div>
                                <div style="font-size:28px;font-weight:600;color:var(--c);line-height:1">${r.runs}</div>
                                <div style="font-size:11px;color:var(--t2);margin-top:4px">巡检次数</div>
                            </div>
                            <div style="flex:1;display:flex;flex-direction:column;gap:4px">
                                <div style="display:flex;justify-content:space-between;font-size:12px">
                                    <span style="color:var(--g)">✓ 通过</span>
                                    <span style="color:var(--g);font-weight:500">${r.pass}</span>
                                </div>
                                <div style="display:flex;justify-content:space-between;font-size:12px">
                                    <span style="color:var(--r)">✕ 失败</span>
                                    <span style="color:var(--r);font-weight:500">${r.fail}</span>
                                </div>
                                <div style="display:flex;justify-content:space-between;font-size:12px;padding-top:4px;border-top:1px solid var(--bd)">
                                    <span style="color:var(--t2)">通过率</span>
                                    <span style="color:${r.rate >= 80 ? 'var(--g)' : r.rate >= 50 ? 'var(--o)' : 'var(--r)'};font-weight:600">${r.rate}%</span>
                                </div>
                            </div>
                        </div>
                    </button>`;
                }).join('')}
            </div>

            <div style="display:flex;gap:16px;padding:12px 16px;border:1px solid var(--bd);border-radius:10px;background:var(--surface);font-size:12px;color:var(--t2);margin-bottom:16px;flex-wrap:wrap">
                <span>环境数 <strong style="color:var(--c)">${summary.envCount}</strong></span>
                <span style="color:var(--bd)">|</span>
                <span>当前时段巡检 <strong style="color:var(--c)">${summary.runs}</strong> 次</span>
                <span style="color:var(--bd)">|</span>
                <span>通过 <strong style="color:var(--g)">${summary.pass}</strong></span>
                <span style="color:var(--bd)">|</span>
                <span>失败 <strong style="color:var(--r)">${summary.fail}</strong></span>
                <span style="color:var(--bd)">|</span>
                <span>AI 运维 <strong style="color:var(--c)">${summary.aiRuns}</strong> 次</span>
            </div>

            ${renderOpsCoverageSection(summary, maintainerCoverage, uninspectedEnvs, problemEnvs, unconfirmedEnvs)}

            <div style="display:grid;grid-template-columns:1.4fr 1fr;gap:16px;margin-bottom:16px">
                <div style="border:1px solid var(--bd);border-radius:10px;background:var(--surface);padding:14px 16px">
                    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                        <div style="font-size:14px;font-weight:600;color:var(--t1)">失败操作数 Top 8</div>
                        <div style="font-size:11px;color:var(--t2)">按当前时段 ${_escHtml(ranges.find(r => r.key === opsOverviewCurrentRange)?.label || '')} 聚合</div>
                    </div>
                    ${failTops.length === 0
                        ? `<div style="text-align:center;padding:40px 0;color:var(--t2);font-size:12px">暂无失败数据</div>`
                        : failTops.map(t => {
                            const ratio = t.fail_ulog_total / maxFail;
                            const widthPct = Math.max(2, Math.round(ratio * 100));
                            return `
                            <div style="display:flex;align-items:center;gap:12px;padding:6px 0;font-size:12px">
                                <span style="width:130px;font-family:monospace;color:var(--t1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${_escHtml(t.env_ip)}">${_escHtml(t.env_ip)}</span>
                                <div style="flex:1;height:18px;background:rgba(239,68,68,0.06);border-radius:4px;overflow:hidden;position:relative">
                                    <div style="height:100%;width:${widthPct}%;background:linear-gradient(90deg,rgba(239,68,68,0.7),rgba(239,68,68,0.45));border-radius:4px;transition:width .3s"></div>
                                    <span style="position:absolute;left:8px;top:50%;transform:translateY(-50%);color:var(--t2);font-size:11px">${t.runs} 次巡检</span>
                                </div>
                                <span style="min-width:80px;text-align:right;color:var(--r);font-weight:600;font-variant-numeric:tabular-nums">${t.fail_ulog_total} 失败</span>
                                <span style="min-width:80px;text-align:right;color:var(--t2);font-variant-numeric:tabular-nums">/${t.total_ulog_total} 操作</span>
                            </div>`;
                        }).join('')
                    }
                </div>

            <div style="border:1px solid var(--bd);border-radius:10px;background:var(--surface);padding:14px 16px">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                    <div style="font-size:14px;font-weight:600;color:var(--t1)">最近巡检事件</div>
                </div>
                ${recentEvents.length === 0
                    ? `<div style="text-align:center;padding:40px 0;color:var(--t2);font-size:12px">暂无巡检记录</div>`
                    : recentEvents.map(e => {
                        const st = String(e.status || '').toLowerCase();
                        const isFail = st === 'failed' || st === 'fail';
                        const isRunning = st === 'pending' || st === 'running' || st === 'ai_processing';
                        const dotColor = isFail ? 'var(--r)' : isRunning ? 'var(--c)' : 'var(--g)';
                        const statusText = isFail ? '失败' : isRunning ? '进行中' : '完成';
                        const time = e.create_time ? new Date(e.create_time).toLocaleString('zh-CN') : '-';
                        return `
                        <div style="display:flex;align-items:center;gap:12px;padding:8px 0;font-size:12px;border-bottom:1px dashed var(--bd)">
                            <span style="width:6px;height:6px;border-radius:50%;background:${dotColor};flex-shrink:0"></span>
                            <span style="min-width:140px;color:var(--t2);font-variant-numeric:tabular-nums">${time}</span>
                            <span style="min-width:130px;font-family:monospace;color:var(--t1)">${_escHtml(e.env_ip || '-')}</span>
                            <span style="min-width:70px;color:var(--t2)">${_escHtml(e.test_type || 'AI 巡检')}</span>
                            <span style="min-width:60px;padding:2px 8px;border-radius:6px;font-size:10px;background:${isFail ? 'rgba(239,68,68,0.15)' : isRunning ? 'rgba(0,212,255,0.15)' : 'rgba(16,185,129,0.15)'};color:${dotColor};text-align:center">${statusText}</span>
                            <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--t2)">共 ${_toInt(e.total)} 项 / 疑似BUG ${_toInt(e.suspected_bug)} / 待确认 ${_toInt(e.pending)}</span>
                            <button class="btn btn-secondary" style="padding:2px 8px;font-size:11px" onclick="viewTestclawDetail(${e.id})">详情 →</button>
                        </div>`;
                    }).join('')
                }
            </div>
        </div>
    `;
}


// ==================== 巡检完成度（按使用人）+ 覆盖卡 ====================
function renderOpsCoverageSection(summary, maintainerCoverage, uninspectedEnvs, problemEnvs, unconfirmedEnvs) {
    const rangeLabel = opsOverviewCurrentRange === 'today' ? '今天' : opsOverviewCurrentRange === 'yesterday' ? '昨天' : '近 7 天';

    // 三色覆盖卡（未巡检/有问题/未确认）
    const cardHtml = (kind, count, envs, color, emptyText) => {
        const top5 = envs.slice(0, 5);
        const hasMore = envs.length > 5;
        return `
        <div style="border:1px solid var(--bd);border-left:3px solid ${color};border-radius:10px;background:var(--surface);padding:14px 16px;display:flex;flex-direction:column;min-height:160px">
            <div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px">
                <div style="font-size:13px;color:var(--t2);font-weight:500">${kind === 'uninspected' ? '未巡检环境' : kind === 'problem' ? '巡检有问题' : '待人工确认'}</div>
                <div style="font-size:24px;font-weight:600;color:${color};font-variant-numeric:tabular-nums">${count}</div>
            </div>
            ${top5.length === 0
                ? `<div style="flex:1;display:flex;align-items:center;justify-content:center;color:var(--t2);font-size:12px">${emptyText}</div>`
                : `<div style="flex:1;display:flex;flex-direction:column;gap:5px;font-size:12px">
                    ${top5.map(e => `
                        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:3px 0;border-bottom:1px dashed var(--bd)">
                            <span style="font-family:monospace;color:var(--t1);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${_escHtml(e.env_ip)}">${_escHtml(e.env_ip)}</span>
                            <span style="color:var(--t2);font-size:11px;flex-shrink:0">${_escHtml(e.maintainer || '')}</span>
                        </div>
                    `).join('')}
                </div>
                ${hasMore ? `<button type="button" onclick="filterEnvListByKind('${kind}')" style="margin-top:8px;align-self:flex-start;background:none;border:none;color:var(--c);font-size:11px;cursor:pointer;padding:0">查看全部 ${envs.length} 个 →</button>` : ''}
            `}
        </div>`;
    };

    return `
        <div style="border:1px solid var(--bd);border-radius:10px;background:var(--surface);padding:14px 16px;margin-bottom:16px">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px">
                <div style="font-size:14px;font-weight:600;color:var(--t1)">巡检完成度（按使用人）</div>
                <div style="font-size:11px;color:var(--t2)">应巡 ${summary.expectedEnvs} · 已巡 ${summary.inspectedEnvs} · 有问题 ${summary.problemCount} · 待确认 ${summary.unconfirmedCount}（${rangeLabel}）</div>
            </div>
            ${maintainerCoverage.length === 0
                ? `<div style="text-align:center;padding:30px 0;color:var(--t2);font-size:12px">暂无使用人数据</div>`
                : `
                <div style="overflow-x:auto">
                    <table style="width:100%;border-collapse:collapse;font-size:12px">
                        <thead>
                            <tr style="background:rgba(255,255,255,0.03);color:var(--t2)">
                                <th style="text-align:left;padding:8px 10px;font-weight:500">使用人</th>
                                <th style="text-align:right;padding:8px 10px;font-weight:500">应巡</th>
                                <th style="text-align:right;padding:8px 10px;font-weight:500">已巡</th>
                                <th style="text-align:right;padding:8px 10px;font-weight:500">有问题</th>
                                <th style="text-align:right;padding:8px 10px;font-weight:500">待确认</th>
                                <th style="text-align:left;padding:8px 10px;font-weight:500;width:180px">完成率</th>
                                <th style="text-align:left;padding:8px 10px;font-weight:500;width:180px">问题率</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${maintainerCoverage.map(m => {
                                const rateColor = m.rate >= 100 ? 'var(--g)' : m.rate >= 50 ? 'var(--o)' : 'var(--r)';
                                const probColor = m.problemRate === 0 ? 'var(--g)' : m.problemRate <= 25 ? 'var(--o)' : 'var(--r)';
                                return `
                                <tr style="border-top:1px solid var(--bd)">
                                    <td style="padding:8px 10px;color:var(--t1);font-weight:500">${_escHtml(m.maintainer)}</td>
                                    <td style="padding:8px 10px;text-align:right;font-variant-numeric:tabular-nums;color:var(--t2)">${m.expected}</td>
                                    <td style="padding:8px 10px;text-align:right;font-variant-numeric:tabular-nums;color:var(--c);font-weight:500">${m.inspected}</td>
                                    <td style="padding:8px 10px;text-align:right;font-variant-numeric:tabular-nums;color:${m.problem > 0 ? 'var(--r)' : 'var(--t2)'}">${m.problem}</td>
                                    <td style="padding:8px 10px;text-align:right;font-variant-numeric:tabular-nums;color:${m.unconfirmed > 0 ? 'var(--y)' : 'var(--t2)'}">${m.unconfirmed}</td>
                                    <td style="padding:8px 10px">
                                        <div style="display:flex;align-items:center;gap:8px">
                                            <div style="flex:1;height:6px;background:rgba(255,255,255,0.05);border-radius:3px;overflow:hidden">
                                                <div style="height:100%;width:${m.rate}%;background:${rateColor};border-radius:3px;transition:width .3s"></div>
                                            </div>
                                            <span style="min-width:38px;text-align:right;color:${rateColor};font-weight:500;font-variant-numeric:tabular-nums">${m.rate}%</span>
                                        </div>
                                    </td>
                                    <td style="padding:8px 10px">
                                        <div style="display:flex;align-items:center;gap:8px">
                                            <div style="flex:1;height:6px;background:rgba(255,255,255,0.05);border-radius:3px;overflow:hidden">
                                                <div style="height:100%;width:${m.problemRate}%;background:${probColor};border-radius:3px;transition:width .3s"></div>
                                            </div>
                                            <span style="min-width:38px;text-align:right;color:${probColor};font-weight:500;font-variant-numeric:tabular-nums">${m.problemRate}%</span>
                                        </div>
                                    </td>
                                </tr>`;
                            }).join('')}
                        </tbody>
                    </table>
                </div>`
            }
        </div>

        <div class="overview-triplet">
            ${cardHtml('uninspected', summary.uninspectedCount, uninspectedEnvs, 'var(--r)', '所有应巡环境已巡检')}
            ${cardHtml('problem', summary.problemCount, problemEnvs, 'var(--r)', '当前时段巡检均正常')}
            ${cardHtml('unconfirmed', summary.unconfirmedCount, unconfirmedEnvs, 'var(--y)', '当前时段已全部确认')}
        </div>
    `;
}

// 三色卡"查看全部"按钮：跳转到运维配置页（env tab），并把环境列表过滤到对应 kind
let _envListFilter = null;
function filterEnvListByKind(kind) {
    _envListFilter = kind;
    switchOpsTab('env');
}

// ==================== AI 运维 Tab ====================
let testclawAllData = [];
// AI 运维改为服务端分页：每页只请求当前页，筛选/排序/搜索都下推到后端。
// 筛选下拉的候选值不能从当前页现取，单独从 filter-options 接口加载全量值。
let thFilterOptions = {};
const TESTCLAW_PAGE_SIZE = 20;

// 列配置
// 审核状态过滤项：只开放需要人工处理和正在处理的状态。已闭环是终态、量最大
// 且不需要人工操作，不放快捷过滤（表格里仍显示计数）。
const REVIEW_FILTER_STAGES = ['untouched', 'followup', 'queued', 'processing'];
const REVIEW_STAGE_LABELS = {
    untouched: '未处理', followup: '待跟进', queued: '待下发', processing: 'AI处理中'
};

const TH_COLUMNS = [
    { key: 'test_status',  label: '状态',     width: '76px',  sortable: true,  filterable: true,  filterType: 'select' },
    // 环境多时下拉太长，改用可输入筛选（searchselect，smart-table 同款支持）
    { key: 'cluster_ip',   label: '集群IP',   width: '122px', sortable: true,  filterable: true,  filterType: 'searchselect' },
    // 维护人来自 hardware_db，跨页排序无法在 SQL 里完成，保留筛选但不可排序
    // （「产品」列 2026-11-30 按用户要求移除；产品已由顶部产品选择器限定）
    { key: 'version',      label: '版本',     width: '66px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'test_type',    label: '测试类型', width: '118px',  sortable: true,  filterable: true,  filterType: 'select' },
    // 两个维度，各占一列：
    //   经验判定 = 这条问题"经验上属于哪类"（五类互斥，计数）
    //   审核状态 = "诊断后的人工处理进度"（待处理 / AI处理中 / 已闭环）
    // 原先五个判定计数各占一列，横着吃掉近 400px，合并成一列后只显示非零项。
    { key: 'verdict_counts', label: '经验判定', width: '208px', sortable: true,  filterable: false, filterType: 'text' },
    // 审核状态是逐行现算的多表聚合，不支持跨页排序；筛选由服务端现算后过滤
    // （选项固定为四个「待处理」状态，见 REVIEW_FILTER_STAGES）
    { key: 'review_status',  label: '审核状态', width: '178px', sortable: false, filterable: true,  filterType: 'select' },
    { key: 'total',        label: '总检查项',  width: '70px',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'report_time',  label: '巡检时间', width: '104px', sortable: true,  filterable: true,  filterType: 'daterange' },
    // 维护人来自 hardware_db，跨页排序无法在 SQL 完成
    { key: 'maintainer',   label: '维护人',   width: '76px',  sortable: false, filterable: true,  filterType: 'select' },
    // pinned: true 让 SmartTable 注入 st-pinned-col + sticky，真正固定在右侧
    { key: 'actions',      label: '操作',     width: '124px', sortable: false, filterable: false, filterType: 'text', pinned: true }
];
// 总检查项默认不展示（列定义保留，用户可在列设置里手动开启）
const TH_COLUMNS_DEFAULT = ['test_status','cluster_ip','version','test_type','verdict_counts','review_status','report_time','maintainer','actions'];

// 巡检五个主步骤（与 env-ops 技能 [[OPS_PROGRESS]] 的 stage 对齐）。
const OPS_STEPS = [
    { key: 'all-check',           label: '全量检查' },
    { key: 'experience-match',    label: '经验匹配' },
    { key: 'complex-verify',      label: '复杂验证' },
    { key: 'unmatched-diagnose',  label: '未匹配诊断' },
    { key: 'report',              label: '报告生成' },
];

/** 依据 row 上的进度字段，生成悬停提示：做了哪步/在做哪步/待做哪步。 */
function opsProgressTooltip(row) {
    const stage = row.ops_progress_stage;
    if (!stage || stage === 'init' || row.test_status === 'completed' || row.test_status === 'failed') return '';
    const idx = OPS_STEPS.findIndex(s => s.key === stage);
    if (idx < 0) return '';   // done / failed 或未知阶段不展示
    const done = OPS_STEPS.slice(0, idx).map(s => '✓ ' + s.label);
    const doing = '▶ ' + OPS_STEPS[idx].label + '（进行中）';
    const todo = OPS_STEPS.slice(idx + 1).map(s => '· ' + s.label);
    const lines = [...done, doing, ...todo];
    let tail = '';
    if (row.last_progress_at) {
        const sec = Math.max(0, Math.round((Date.now() - new Date(row.last_progress_at).getTime()) / 1000));
        tail = '\n最后更新：' + (sec < 60 ? sec + ' 秒前' : Math.round(sec / 60) + ' 分钟前');
    }
    if (row.ops_nudge_count > 0) tail += '\n已自动提醒：' + row.ops_nudge_count + ' 次';
    return '巡检进度 ' + (idx + 1) + '/' + OPS_STEPS.length + '\n' + lines.join('\n') + tail;
}

let thSmartTable = null;
let thCurrentUser = null;

// AI 运维历史的两个快捷开关：默认都开；开关状态单独持久化。
// 表格里直接改「维护人 / 上报时间」筛选时，开关会跟着变——两边共用同一份
// columnFilters，不另存一套过滤条件，避免"开关显示开着但表格其实被改过"。
let thQuickPref = null;
// v2：v1 把“我的”错做成维护人筛选，结果经常是空的；换键重来，默认恢复开启。
const TH_QUICK_PREF_KEY = 'ops_testclaw_quick_filters_v2';

function thQuickLoadPref() {
    try {
        localStorage.removeItem('ops_testclaw_quick_filters_v1');
        const v = JSON.parse(localStorage.getItem(TH_QUICK_PREF_KEY) || 'null');
        if (v && typeof v === 'object') {
            return { mine: v.mine !== false, today: v.today !== false };
        }
    } catch (_) { /* 坏数据按默认 */ }
    return { mine: true, today: true };
}

function thQuickSavePref() {
    try {
        localStorage.setItem(TH_QUICK_PREF_KEY, JSON.stringify(thQuickPref));
    } catch (_) { /* 隐私模式写不进去不影响使用 */ }
}

function thTodayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * 当前用户的工号。「我的记录」按记录的执行人（codex_employee_id）算，
 * 不是按硬件库里的环境维护人——环境认领人和实际跑巡检的人经常不是同一个，
 * 用维护人筛会直接筛空。
 */
function thQuickMineValue() {
    const u = thCurrentUser || window.currentUser || {};
    return String(u.userid || u.username || '').trim();
}

function thQuickMineMatches(filters) {
    const mine = thQuickMineValue();
    if (!mine) return false;
    const fv = filters && filters.operator;
    if (Array.isArray(fv)) return fv.length === 1 && String(fv[0]) === mine;
    if (typeof fv === 'string') return fv === mine;
    return false;
}

function thQuickTodayMatches(filters) {
    const fv = filters && filters.report_time;
    if (!fv || typeof fv !== 'object' || Array.isArray(fv)) return false;
    const today = thTodayStr();
    return fv.from === today && fv.to === today;
}

/** 把开关状态写进 SmartTable 的筛选条件（它才是唯一事实来源） */
function thQuickApplyFilters() {
    if (!thSmartTable) return;
    const filters = thSmartTable.columnFilters || (thSmartTable.columnFilters = {});
    const mine = thQuickMineValue();
    if (thQuickPref.mine && mine) {
        filters.operator = [mine];
        // 清掉上一版「只看我的」误写在维护人上的筛选，否则两者取交集还是空
        const u = thCurrentUser || window.currentUser || {};
        const legacy = [String(u.name || '') + String(u.username || ''),
            String(u.username || ''), String(u.name || '')].filter(Boolean);
        const fv = filters.maintainer;
        if (Array.isArray(fv) && fv.length === 1 && legacy.indexOf(String(fv[0])) !== -1) {
            delete filters.maintainer;
        }
    } else {
        delete filters.operator;
        if (thQuickPref.mine && !mine) thQuickPref.mine = false;
    }
    if (thQuickPref.today) {
        const today = thTodayStr();
        filters.report_time = { from: today, to: today };
    } else {
        delete filters.report_time;
    }
    thQuickSavePref();
    thQuickUpdateButtons();
}

/** 表格里改过筛选后，用实际筛选条件反推开关状态 */
function thQuickSyncFromFilters() {
    if (!thSmartTable || !thQuickPref) return;
    const filters = thSmartTable.columnFilters || {};
    const mine = thQuickMineMatches(filters);
    const today = thQuickTodayMatches(filters);
    if (mine === thQuickPref.mine && today === thQuickPref.today) return;
    thQuickPref.mine = mine;
    thQuickPref.today = today;
    thQuickSavePref();
    thQuickUpdateButtons();
}

function thQuickUpdateButtons() {
    const paint = (id, on, label, onTip, offTip) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        btn.classList.toggle('btn-primary', on);
        btn.classList.toggle('btn-secondary', !on);
        btn.textContent = (on ? '✓ ' : '') + label;
        btn.title = on ? onTip : offTip;
        btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    };
    paint('th-quick-mine', !!(thQuickPref && thQuickPref.mine), '只看我的',
        '只看我维护的记录（点击取消）', '当前不限维护人（点击只看我的）');
    paint('th-quick-today', !!(thQuickPref && thQuickPref.today), '只看今天',
        '只看今天上报的记录（点击取消）', '当前不限日期（点击只看今天）');
}

function thToggleQuickFilter(kind) {
    if (!thSmartTable || !thQuickPref) return;
    if (kind === 'mine' && !thQuickPref.mine && !thQuickMineValue()) {
        if (typeof showToast === 'function') showToast('未获取到当前用户，无法按维护人筛选', 'error');
        return;
    }
    thQuickPref[kind] = !thQuickPref[kind];
    thQuickApplyFilters();
    thSmartTable.currentPage = 1;   // 过滤条件变了，回第一页
    thSmartTable._triggerServerLoad();
}

/** 两个开关放进 SmartTable 自己的筛选条，和搜索框同一行 */
function thQuickBarHtml() {
    const pref = thQuickPref || { mine: true, today: true };
    const btn = (id, kind, on, label) => `<button type="button" id="${id}"
        class="btn ${on ? 'btn-primary' : 'btn-secondary'}"
        style="padding:2px 10px;font-size:12px"
        onclick="thToggleQuickFilter('${kind}')" aria-pressed="${on}">${on ? '✓ ' : ''}${label}</button>`;
    return btn('th-quick-mine', 'mine', pref.mine, '只看我的')
        + btn('th-quick-today', 'today', pref.today, '只看今天');
}

function thQuickInit() {
    if (!thSmartTable) return;
    thQuickPref = thQuickPref || thQuickLoadPref();
    thQuickApplyFilters();
    // filterBarHtml 在每次 render 时重新取，保证按钮状态跟偏好一致
    if (!thSmartTable._thQuickRenderHooked) {
        const render = thSmartTable.render.bind(thSmartTable);
        thSmartTable.render = function () {
            thSmartTable.filterBarSuffixHtml = thQuickBarHtml();
            return render();
        };
        thSmartTable._thQuickRenderHooked = true;
    }
    // 任何来源的筛选变化（表头弹层、清空、翻页）都会走到这里：
    // 先把开关状态从真实筛选条件同步回来，再发请求。只包一次，避免页面
    // 重渲染时层层套娃。
    if (!thSmartTable._thQuickHooked) {
        const load = thSmartTable._triggerServerLoad.bind(thSmartTable);
        thSmartTable._triggerServerLoad = function () {
            thQuickSyncFromFilters();
            return load();
        };
        thSmartTable._thQuickHooked = true;
    }
}

async function renderTestclawTab() {
    const container = document.getElementById('ops-tab-content');
    if (!container) return;
    container.innerHTML = `
        <div id="th-form-slot"></div>
        <div id="th-table-container"><div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div></div>
    `;
    // 把 AI 巡检表单 DOM 移动到当前 tab 顶部
    const formPanel = document.getElementById('ops-aicheck-form-panel');
    const formSlot = document.getElementById('th-form-slot');
    if (formPanel && formSlot) {
        formSlot.appendChild(formPanel);
        formPanel.style.display = 'block';
        // 从运维环境数据同步 AI 表单的环境列表
        syncAiEnvSelect();
    }
    await loadTestclawPage();
}

// 服务端分页：只预取筛选选项和产品映射，行数据由 SmartTable 按页请求
async function loadTestclawPage() {
    const container = document.getElementById('th-table-container');
    if (!container) return;
    container.innerHTML = '<div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';
    try {
        // 当前用户用于「只看我的」：和巡检历史用同一份用户信息
        const userPromise = (typeof api !== 'undefined' && api.getUserInfo)
            ? api.getUserInfo().catch(() => window.currentUser || {})
            : Promise.resolve(window.currentUser || {});
        const [optRes, user] = await Promise.all([
            fetch(API_BASE + '/api/testclaw/results/filter-options'),
            userPromise,
        ]);
        // /api/auth/userinfo 返回 { success, data: {...} }，取里面那份
        thCurrentUser = (user && user.data) ? user.data : (user || window.currentUser || {});
        if (optRes.ok) {
            const opt = await optRes.json();
            thFilterOptions = opt || {};
            // 产品列在 renderCell/getValue 里用，随筛选选项一起返回 IP→产品映射
            window._thProductMap = opt.product_by_ip || {};
        } else {
            thFilterOptions = {};
            window._thProductMap = {};
        }
        renderThSmartTable();
    } catch (error) {
        thFilterOptions = {};
        window._thProductMap = {};
        renderThSmartTable();
    }
}

/** SmartTable serverSide：按当前页/筛选/排序请求行数据 */
async function thLoadServerPage(params) {
    const qs = new URLSearchParams({
        page: String(params.page || 1),
        limit: String(params.limit || TESTCLAW_PAGE_SIZE),
    });
    if (params.search) qs.set('search', params.search);
    if (params.sortColumn) {
        qs.set('sortColumn', params.sortColumn);
        qs.set('sortDirection', params.sortDirection || 'asc');
    }
    if (params.filters && Object.keys(params.filters).length) {
        qs.set('filters', JSON.stringify(params.filters));
    }
    try {
        const resp = await fetch(API_BASE + '/api/testclaw/results?' + qs.toString());
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const result = await resp.json();
        // 硬件库不可用时后端降级返回 warnings：非阻塞提示一次，5 分钟内不重复弹，
        // 免得每次翻页都糊一条 toast 盖住列表。
        const hwWarning = (result.warnings || []).find(w => w && w.code === 'HARDWARE_DB_UNAVAILABLE');
        if (hwWarning && typeof showToast === 'function') {
            const now = Date.now();
            if (!window._thHwWarnedAt || now - window._thHwWarnedAt > 5 * 60 * 1000) {
                showToast(hwWarning.message, 'warning');
                window._thHwWarnedAt = now;
            }
        }
        testclawAllData = result.data || [];
        return { data: testclawAllData, total: result.total || 0 };
    } catch (e) {
        if (typeof showToast === 'function') showToast('加载运维历史失败：' + e.message, 'error');
        testclawAllData = [];
        return { data: [], total: 0 };
    }
}

function renderThSmartTable() {
    const container = document.getElementById('th-table-container');
    if (!container) return;

    const statusLabels = {
        'stability': '稳定性', 'reliability': '可靠性',
        'completed': '巡检完成', 'running': '巡检中', 'failed': '失败',
        'pending': '查询中', 'timeout': '超时',
        // 已审核来自 confirm_status，筛选项里也会出现这个值，必须有中文
        'confirmed': '已审核',
        // unknown = 只有记录、从没执行过（无报告、无检查项），不是失败也不是进行中
        'unknown': '未执行', 'ready': '未执行', 'partial': '部分完成'
    };

    thSmartTable = new SmartTable({
        containerId: 'th-table-container',
        columns: TH_COLUMNS.map(col => ({
            key: col.key,
            label: col.label,
            width: col.width,
            sortable: col.sortable,
            filterable: col.filterable,
            filterType: col.filterType || 'select',
            // 必须把 pinned 透传下去：SmartTable 只认列对象上的 pinned=true，
            // 光有 pinnedRightColumns 只影响顺序、不产生固定效果。
            pinned: !!col.pinned,
            getValue: (row) => {
                switch (col.key) {
                    // 排序用等宽数字串：先按"待处理"降序，让活多的排前面。
                    // 退回数字再比较会丢优先级，SmartTable 两种比较器对定长串都安全。
                    case 'verdict_counts': {
                        const sb = row.suspected_bug || 0, pd = row.pending || 0;
                        const mp = row.manual_processing || 0, bg = row.bug || 0, nb = row.not_bug || 0;
                        return String(sb * 1e8 + (sb + pd + mp + bg + nb) * 1e4 + pd * 1e2 + bg).padStart(10, '0');
                    }
                    case 'review_status': {
                        if (row.review_pending == null) return '';
                        return String((row.review_pending * 1e6) + (row.review_processing * 1e3) + row.review_done).padStart(9, '0');
                    }
                    default: return row[col.key] ?? '';
                }
            },
            // 服务端分页后当前页不能代表全量，筛选候选值统一用 filter-options 的结果
            // 服务端分页后当前页不能代表全量，筛选候选值统一用 filter-options 的结果；
            // 审核状态是现算的，选项固定为四个需要处理的状态（服务端同一口径）。
            getOptions: col.key === 'review_status'
                ? () => REVIEW_FILTER_STAGES.slice()
                : (col.filterable && ['select', 'searchselect'].includes(col.filterType || 'select')
                    ? () => (thFilterOptions[col.key] || []).slice()
                    : undefined),
            filterLabels: col.key === 'review_status'
                ? REVIEW_STAGE_LABELS
                : ((col.key === 'test_type' || col.key === 'test_status') ? statusLabels : undefined)
        })),
        data: testclawAllData,
        pageSize: TESTCLAW_PAGE_SIZE,
        pageSizeOptions: [20, 50, 100, 200, 500],
        // 表格内部滚动，避免 tab 内容区再出一条外层滚动条
        fillContainer: true,
        defaultVisibleColumns: TH_COLUMNS_DEFAULT,
        pinnedLeftColumns: ['test_status'],
        pinnedRightColumns: ['actions'],
        // v3：列顺序调整 + 新增「待人工处理」+ 总检查项默认隐藏。
        // SmartTable 恢复本地列设置时会把默认列补进已存列表，沿用 v2 会让
        // 「总检查项默认隐藏」对老用户失效。
        // v4：五个判定计数列合并成「经验判定」、新增「审核状态」。
        // 不升版本的话，老用户的 localStorage 里还存着已经删掉的列 key，
        // 恢复出来会出现"勾了但没这列"的错位。
        // v5：移除「产品」列。老用户 localStorage 里还存着 product 这个 key，
        // 不升版本恢复出来会出现「勾了但没这列」的错位。
        storageKey: 'th_visible_columns_v5',
        persistState: true,   // 持久化筛选/排序/分页状态（追加在 storageKey 后缀 _state）
        // 真分页：行数据按页向后端要，筛选/排序/搜索都由后端处理
        serverSide: true,
        onPageChange: thLoadServerPage,
        showIndex: true,
        renderCell: (row, col, idx) => {
            const labels = {
                'stability': '稳定性', 'reliability': '可靠性',
                'completed': '巡检完成', 'running': '巡检中', 'failed': '失败',
                'pending': '查询中', 'timeout': '超时',
                'confirmed': '已审核',
        // unknown = 只有记录、从没执行过（无报告、无检查项），不是失败也不是进行中
        'unknown': '未执行', 'ready': '未执行', 'partial': '部分完成'
            };
            switch (col.key) {
                case 'cluster_ip': return '<td><span style="color:var(--c)">' + escHtml(row.cluster_ip || row.manage_ip || row.env_name || row.display_name || '-') + '</span></td>';
                case 'version': return '<td>' + escHtml(row.product_version || '-') + '</td>';
                case 'maintainer': return '<td>' + escHtml(row.maintainer || '-') + '</td>';
                case 'test_type': return '<td><span style="color:var(--t2);font-size:12px">' + (labels[row.test_type] || escHtml(row.test_type || '-')) + '</span></td>';
                case 'report_time': return '<td><span style="font-size:12px">' + (row.report_time ? new Date(row.report_time).toLocaleString('zh-CN') : row.create_time ? new Date(row.create_time).toLocaleString('zh-CN') : '-') + '</span></td>';
                case 'test_status': {
                    // 是否确认记录合并进这一列：confirm_status=confirmed 一律显示"已审核"（绿色），
                    // 不管巡检本身是完成还是失败；未确认的按巡检状态显示（完成=蓝色）。
                    const reviewed = row.confirm_status === 'confirmed';
                    const stLabel = reviewed ? '已审核' : (labels[row.test_status] || row.test_status || '-');
                    const color = reviewed ? 'var(--g)'
                        : row.test_status === 'completed' ? 'var(--b)'
                        : row.test_status === 'failed' ? 'var(--r)'
                        : row.test_status === 'running' ? 'var(--y)'
                        : row.test_status === 'pending' ? 'var(--c)'
                        : row.test_status === 'timeout' ? 'var(--o)'
                        : 'var(--t2)';
                    // 查询中/进行中时，悬停状态标签显示巡检进度（做了哪步/在做哪步/待做哪步）
                    const tip = opsProgressTooltip(row) || (reviewed ? '该巡检记录已确认审核' : '');
                    const titleAttr = tip ? ' title="' + escHtml(tip) + '"' : '';
                    return '<td><span style="color:' + color + ';font-weight:600;cursor:' + (tip ? 'help' : 'default') + '"' + titleAttr + '>' + escHtml(stLabel) + '</span></td>';
                }
                case 'verdict_counts':
                    // 固定两排：问题类（还要处理）在上，结论类（已定性）在下。
                    // 位置固定，扫一列时不会因为某行缺一类而错位。
                    return '<td>' + thCountChips([
                        [
                            { n: row.suspected_bug || 0,     label: '疑似BUG',    color: 'var(--r)',  tip: '疑似BUG' },
                            { n: row.pending || 0,           label: '待确认',     color: 'var(--y)',  tip: '待确认' },
                            { n: row.manual_processing || 0, label: '待人工处理', color: 'var(--pl)', tip: '待人工处理' },
                        ],
                        [
                            { n: row.bug || 0,               label: '已知BUG',    color: 'var(--b)',  tip: '已知BUG' },
                            { n: row.not_bug || 0,           label: '已知非BUG',  color: 'var(--g)',  tip: '已知非BUG' },
                        ],
                    ]) + '</td>';
                case 'review_status': {
                    // null = 没算出来（降级），显示 —；0 = 确实为零，不该被当成没数据
                    if (row.review_pending == null) {
                        return '<td><span style="color:var(--t2)">—</span></td>';
                    }
                    const tail = row.review_without_item > 0
                        ? '<span title="' + row.review_without_item + ' 条为早期数据（问题项机制上线前，无处理记录），已按未处理计" style="color:var(--t2);opacity:.6;cursor:help">?</span>'
                        : '';
                    return '<td>' + thCountChips([
                        [
                            { n: row.review_untouched || 0, label: '未处理', color: '#b07a4a', tip: '从没下发过处理，第一次需要人诊断或推进' },
                            { n: row.review_followup || 0,  label: '待跟进', color: 'var(--o)', tip: '下发过处理，又回到人工环节，等你继续' },
                            { n: row.review_queued || 0,    label: '待下发', color: 'var(--p)', tip: '已裁决或已选动作，等待下发执行' },
                        ],
                        [
                            { n: row.review_processing, label: 'AI处理中', color: 'var(--b)', tip: '已下发执行机，等回执' },
                            // 旧接口没有 review_closed/skipped 时退回 done，至少不显示错
                            { n: row.review_closed != null ? row.review_closed : (row.review_done || 0),
                              label: '已闭环', color: 'var(--g)', tip: '经过审核/下发处理流程后结束' },
                            { n: row.review_skipped || 0, label: '无需处理', color: 'var(--t2)',
                              tip: '判定为已知BUG/已知非BUG，从一开始就不需要处理' },
                        ],
                    ], tail) + '</td>';
                }
                case 'total': return '<td>' + escHtml(String(row.total ?? 0)) + '</td>';
                case 'actions': {
                    // 会话入口直接放进操作列：有会话才给链接（非平台下发的检查
                    // 没有原会话，点进去定位不到，宁可不给）。没有会话就不占位。
                    const sessionLink = row.codex_thread_id
                        ? '<a href="' + escHtml(thSessionUrl(row.codex_thread_id)) + '" target="_blank" rel="noopener"'
                            + ' class="btn btn-secondary" style="padding:4px 10px;font-size:12px;color:var(--c);border-color:var(--c);text-decoration:none">会话 ↗</a>'
                        : '';
                    // <td> 本身不能设 display:flex：td 变成 flex 容器后不再是 table-cell，
                    // 行高对齐由内层 div 承担，否则按钮会相对表头和相邻列下移。
                    return '<td><div style="white-space:nowrap;display:flex;gap:6px;align-items:center">' +
                        '<button class="btn btn-secondary" style="padding:4px 10px;font-size:12px" onclick="viewTestclawDetail(' + row.id + ')">查看</button>' +
                        sessionLink + '</div></td>';
                }
                default: return '<td>' + escHtml(String(row[col.key] ?? '-')) + '</td>';
            }
        }
    });
    // 两个快捷开关默认打开：先把筛选条件写进 columnFilters，再渲染/请求，
    // 并把 _triggerServerLoad 包一层，让表头筛选的反向联动生效。
    thQuickInit();
    thSmartTable.render();
    // serverSide 模式下构造/渲染不带数据，需要主动触发一次首页请求
    if (typeof thSmartTable._triggerServerLoad === 'function') {
        thSmartTable._triggerServerLoad();
    }
}

/**
 * 把"n 个某某"排成徽章组（只显示非零项）。
 *
 * 十几个数字挤在一列里，纯文字"疑似BUG 2 · 待确认 1 · ..."扫不过来；
 * 做成彩色徽章后，颜色本身就是分类，数字一眼可比。零值不占位。
 *
 * rows: [[item, ...], [item, ...]] —— 每个内层数组是一排。
 *   经验判定固定两排（三个问题类 / 两个结论类），这样同一类永远在同一位置，
 *   纵向扫一列时不会因为某行少了一类而错位。
 *   审核状态一排。
 * item: { n, label, color, tip }
 * tailHtml: 追加在末尾（审核状态列挂 "/总数" 和缺 item 提示）
 */
function thCountChips(rows, tailHtml) {
    // 每类位置固定：数量为 0 也占位（灰掉），否则同一列里各类会左右错位，
    // 纵向扫一列时很难比对。0 不喧宾夺主，只作为占位锚点。
    const chip = (x) => {
        const zero = !(Number(x.n) > 0);
        const color = zero ? 'var(--t2)' : x.color;
        return '<span title="' + escHtml(x.tip || x.label) + '"'
            + ' style="display:inline-flex;align-items:center;gap:4px;white-space:nowrap;' + (zero ? '' : 'cursor:help;')
            + 'padding:1px 6px;border-radius:9px;font-size:11px;line-height:1.5;'
            + 'border:1px solid ' + color + (zero ? '2e' : '3d') + ';background:' + color + (zero ? '0a' : '14')
            + ';color:' + color + (zero ? ';opacity:.55' : '') + '">'
            + '<span style="opacity:.85">' + escHtml(x.label) + '</span>'
            + '<b style="font-variant-numeric:tabular-nums;font-size:12px">' + Number(x.n || 0) + '</b></span>';
    };

    let anyPositive = false;
    const lines = (rows || []).map(line => {
        const items = line || [];
        items.forEach(x => { if (Number(x.n) > 0) anyPositive = true; });
        // nowrap：表格是 table-layout:auto，th 上写的 width 会被忽略，
        // 只能靠内容不换行把列撑开，否则徽章会一枚一枚竖着堆下去。
        return '<div style="display:flex;gap:4px;flex-wrap:nowrap;margin-bottom:2px;min-height:19px">'
            + items.map(chip).join('') + '</div>';
    });
    const empty = !anyPositive;
    // <td> 不能直接 display:flex（会失去 table-cell，行高对不齐），对齐交给内层 div
    return '<div style="font-size:11px;line-height:1.3">'
        + (empty ? '<span style="color:var(--t2)">—</span>' : lines.join(''))
        + (tailHtml || '') + '</div>';
}

/** AI 会话页定位到某条会话的地址（与审核弹窗「去会话里追问」同一套参数） */
function thSessionUrl(threadId) {
    const q = new URLSearchParams({ tab: 'runtime', thread: threadId });
    return `${location.origin}${location.pathname}#ai-assistant?${q.toString()}`;
}
async function viewTestclawDetail(id) {
    switchPage('testclaw-detail', { id: id });
}

function toggleTcPassword(inputId, btn) {
    const input = document.getElementById(inputId);
    if (input.type === 'password') {
        input.type = 'text';
        setCredentialVisibilityIcon(btn, true);
    } else {
        input.type = 'password';
        setCredentialVisibilityIcon(btn, false);
    }
}

function closeTestclawIssueModal() {
    document.getElementById('testclaw-issue-modal').classList.remove('on');
}

async function _openLeakIssueModal(p) {
    const { clusterIp, nodeIp, days, process: procName, type, rValue, analysis, grafanaUrl } = p;

    // 清空表单
    document.getElementById('tc-issue-gitlab-token').value = '';
    document.getElementById('tc-issue-frontend-user').value = '';
    document.getElementById('tc-issue-frontend-pass').value = '';
    document.getElementById('tc-issue-ssh-user').value = '';
    document.getElementById('tc-issue-ssh-pass').value = '';
    document.getElementById('tc-issue-ssh-port').value = '22';
    document.getElementById('tc-issue-desc').value = '';
    document.getElementById('tc-issue-submit-btn').disabled = true;
    document.getElementById('tc-issue-result-id').value = '';

    // 拉取集群认证信息
    let sshInfo = { ssh_user: 'root', ssh_port: 22, password: null, username: 'admin' };
    try {
        const authRes = await fetch(`${API_BASE}/api/upgrade/auth-info?clusterIp=${encodeURIComponent(clusterIp)}`);
        if (authRes.ok) {
            const authData = await authRes.json();
            if (authData.code === 0) {
                sshInfo = {
                    ssh_user: authData.sshUser || authData.ssh_user || 'root',
                    ssh_port: authData.sshPort || authData.ssh_port || 22,
                    password: authData.password || '',
                    username: authData.username || 'admin'
                };
            }
        }
    } catch (_) {}

    // 拉取GitLab配置
    let gitlabUrl = '', gitlabProject = '00000/dfx-issues';
    try {
        const cfgRes = await fetch(`${API_BASE}/api/gitlab/config`);
        if (cfgRes.ok) {
            const cfg = await cfgRes.json();
            gitlabUrl = cfg.base_url || '';
            gitlabProject = cfg.project || gitlabProject;
        }
    } catch (_) {}

    if (!gitlabUrl) {
        showToast('请先在设置中配置 GitLab 地址', 'error');
        return;
    }

    // 从服务端凭据表取 token（按当前登录人，个人 > 共享）
    const savedToken = typeof resolveCredentialFromServer === 'function'
        ? (await resolveCredentialFromServer(gitlabUrl)
            || (gitlabUrl.includes('mq.')
                ? await resolveCredentialFromServer(gitlabUrl.replace(/^https?:\/\/mq\./, 'http://'))
                : null))
        : null;

    // 填充环境信息（clusterIp 即环境 IP）
    document.getElementById('tc-issue-env-ip').value = clusterIp;

    // 填充账号
    const frontPass = sshInfo.password || '';
    document.getElementById('tc-issue-frontend-user').value = sshInfo.username || '';
    document.getElementById('tc-issue-frontend-pass').value = frontPass;
    document.getElementById('tc-issue-ssh-user').value = sshInfo.ssh_user || 'root';
    document.getElementById('tc-issue-ssh-pass').value = frontPass + 'sangfornetwork';
    document.getElementById('tc-issue-ssh-port').value = sshInfo.ssh_port || 22;

    // 填充GitLab配置
    document.getElementById('tc-issue-gitlab-url').value = gitlabUrl;
    document.getElementById('tc-issue-gitlab-project').value = gitlabProject;
    if (savedToken) document.getElementById('tc-issue-gitlab-token').value = savedToken;

    // 构造"内存泄露"模板（对齐操作日志 ##1~7 标准骨架，2.1/2.2 填真实版本）
    const typeLabel = type === 'memory' ? '内存泄露' : '句柄泄露';
    const sshInfoBlock = `[SSH_INFO]
IP: ${clusterIp}
PORT: ${sshInfo.ssh_port || 22}
USER: ${sshInfo.ssh_user || 'root'}
PASSWORD: ${frontPass ? frontPass.replace(/sangfornetwork$/, '') + 'sangfornetwork' : '-'}
[/SSH_INFO]`;

    // 拉取真实 HCI/SCP 版本信息（复用操作日志 SSH 链路）
    // SSH 不可达时后端已降级为登记版本 + 提示，这里直接透出，避免 Issue 出现 "获取失败: SSH连接超时" 类文案
    let hciVersion = '无法连接环境获取版本信息';
    let scpVersion = '不涉及';
    try {
        const vRes = await fetch(`${API_BASE}/api/issues/env-version?ip=${encodeURIComponent(clusterIp)}`);
        if (vRes.ok) {
            const vData = await vRes.json();
            if (vData.code === 0) {
                hciVersion = vData.data.hci_version || '不涉及';
                scpVersion = vData.data.scp_version || '不涉及';
            }
        }
    } catch (_) {}

    // 3 节问题时间：使用具体监控时间窗口（优先 from_ts/to_ts，退化用检测周期）
    let timeRangeStr = `${days}天检测周期`;
    try {
        if (p.fromTs && p.toTs) {
            const fmt = iso => new Date(iso).toLocaleString('zh-CN', { hour12: false });
            timeRangeStr = `${fmt(p.fromTs)} ~ ${fmt(p.toTs)}`;
        }
    } catch (_) {}

    const rawText = [
        `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：`,
        `否`,
        ``,
        `## 2、环境信息与日志链接（必填）：`,
        `### 2.1、HCI版本信息`,
        hciVersion,
        ``,
        `### 2.2、SCP版本信息`,
        scpVersion,
        ``,
        `### 2.3、环境IP信息或排障日志链接`,
        `集群IP：${clusterIp}`,
        `节点IP：${nodeIp}`,
        ``,
        sshInfoBlock,
        ``,
        `## 3、问题时间（必填）：`,
        timeRangeStr,
        ``,
        `## 4、相关数据（必填）：`,
        `### 4.1 监控数据`,
        `进程：${procName}`,
        `检测周期：${days}天`,
        `泄露判定值 r：${rValue}`,
        ``,
        `### 4.2 监控链接`,
        grafanaUrl,
        ``,
        `## 5、问题现象（必填）：`,
        `${procName}进程疑似${typeLabel}，${days}天内${analysis || '内存/句柄持续增长'}`,
        ``,
        `## 6、期望现象（必填）：`,
        `无资源泄漏趋势`,
        ``,
        `## 7、附件`,
        `请附上 Grafana 趋势截图`
    ].join('\n');

    document.getElementById('tc-issue-desc').value = rawText;
    document.getElementById('tc-issue-raw-data').value = rawText;
    document.getElementById('tc-issue-anomaly-id').value = '';

    document.getElementById('tc-issue-submit-btn').disabled = false;
    document.getElementById('tc-issue-submit-btn').textContent = '提交';
    document.getElementById('testclaw-issue-modal').classList.add('on');
}

async function submitTestclawIssue() {
    const envIp = document.getElementById('tc-issue-env-ip').value;
    const gitlabProject = document.getElementById('tc-issue-gitlab-project').value;
    const frontendUser = document.getElementById('tc-issue-frontend-user').value;
    const frontendPass = document.getElementById('tc-issue-frontend-pass').value;
    const sshUser = document.getElementById('tc-issue-ssh-user').value;
    const sshPass = document.getElementById('tc-issue-ssh-pass').value;
    const sshPort = document.getElementById('tc-issue-ssh-port').value;
    const gitlabToken = document.getElementById('tc-issue-gitlab-token').value;

    if (!envIp) { showToast('环境IP为空', 'error'); return; }
    if (!gitlabProject) { showToast('请填写Issue项目地址', 'error'); return; }

    const rawText = document.getElementById('tc-issue-raw-data').value || '';

    const descContent = rawText || '请描述运维问题...';

    // 更新描述框内容
    document.getElementById('tc-issue-desc').value = descContent;

    // 拼接 AI 确认消息
    const sshInfoBlock = `[SSH_INFO]
IP: ${envIp}
PORT: ${sshPort || 22}
USER: ${sshUser || 'root'}
PASSWORD: ${sshPass || '-'}
[/SSH_INFO]`;

    const msg = `请帮我按照以下信息创建issue，非必要情况不需要向我确认：

环境IP: ${envIp}
前台用户: ${frontendUser || '-'}
前台密码: '${frontendPass || '-'}'
后台用户: ${sshUser || '-'}
后台密码: '${sshPass || '-'}'
SSH端口: ${sshPort || 22}
Issue项目地址: ${gitlabProject}
访问令牌: ${gitlabToken || '-'}
详情信息:
${descContent}

【重要】在生成 issue 描述时，"### 2.3、环境IP信息或排障日志链接" 这一节除了列出环境IP，必须紧接着附上以下 SSH 信息块（保持原样，不要改格式）：

${sshInfoBlock}

即 2.3 节的内容应为：
${envIp}

${sshInfoBlock}`;

    document.getElementById('tc-issue-confirm-text').value = msg;
    document.getElementById('tc-issue-goto-ai').checked = false;
    document.getElementById('tc-issue-confirm-btn').disabled = false;
    document.getElementById('tc-issue-confirm-btn').textContent = '确认';

    // 先打开确认弹窗，再关闭第一个
    document.getElementById('testclaw-issue-confirm-modal').classList.add('on');
    document.getElementById('testclaw-issue-modal').classList.remove('on');
}

function closeTcIssueConfirm() {
    document.getElementById('testclaw-issue-confirm-modal').classList.remove('on');
}

async function confirmTcIssueSend() {
    const msg = document.getElementById('tc-issue-confirm-text').value.trim();
    const gotoAi = document.getElementById('tc-issue-goto-ai').checked;
    const agentSelect = document.getElementById('tc-issue-agent-select');
    const agentId = agentSelect ? agentSelect.value : 'csc_assistant';

    // 不同 agent 的配置校验 + 请求体构造
    let body = { message: msg, stream: true };

    if (agentId === 'csc_assistant') {
        const cscConfig = getCSCConfig();
        if (!cscConfig?.cloudIp || !cscConfig?.password || !cscConfig?.pluginPath) {
            showToast('请先在设置页面配置 CSC 信息（cloud_ip / password / plugin_path）', 'warning');
            return;
        }
        Object.assign(body, {
            agent_id: 'csc_assistant',
            backend: 'csc',
            cloud_ip: cscConfig.cloudIp,
            cloud_password: cscConfig.password,
            plugin_path: cscConfig.pluginPath
        });
    } else if (agentId === 'platform_builtin') {
        Object.assign(body, { backend: 'local_csc' });
    } else {
        // reliability_helper（OpenClaw）
        const baseUrl = getOpenClawBaseUrl();
        const hookToken = getOpenClawHookToken();
        if (!baseUrl || !hookToken) {
            showToast('请先在设置页面配置 OpenClaw 服务地址和认证 Token', 'warning');
            return;
        }
        Object.assign(body, {
            agent_id: agentId,
            base_url: baseUrl,
            hook_token: hookToken
        });
    }

    const btn = document.getElementById('tc-issue-confirm-btn');
    btn.disabled = true;
    btn.textContent = '处理中...';

    // 关闭确认弹窗
    closeTcIssueConfirm();

    if (gotoAi) {
        // 写入队列（AI 页面会读取并显示消息，然后流式回复）
        const msgId = 'tc_' + Date.now();
        const queue = JSON.parse(localStorage.getItem(aiProductStorageKey('ops_testclaw_messages')) || '[]');
        queue.push({
            agentId: agentId,
            msgId,
            messages: [{ role: 'user', content: msg, time: Date.now() }]
        });
        localStorage.setItem(aiProductStorageKey('ops_testclaw_messages'), JSON.stringify(queue));
        localStorage.setItem(aiProductStorageKey('ops_tc_switch_agent'), agentId);
        switchPage('ai-assistant');
    } else {
        // 静默发送：直接 fetch AI 响应，保存到对话历史，弹提示
        const agentLabel = { csc_assistant: 'CSC助手', reliability_helper: '运维助手', platform_builtin: '平台内置助手' }[agentId] || agentId;
        showToast(`消息已发送给 ${agentLabel}`, 'success');
        const historyKey = 'ai-chat-history-' + agentId;

        fetch("/api/ai/chat", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body)
        }).then(r => {
            if (!r.ok) throw new Error("HTTP " + r.status);
            const reader = r.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            let aiContent = "";

            function pump() {
                reader.read().then(({ done, value }) => {
                    if (done) {
                        const now = new Date().toISOString();
                        const newMsgs = [
                            { role: 'user', content: msg, time: now },
                            { role: 'assistant', content: aiContent, time: now }
                        ];
                        try {
                            const existing = JSON.parse(localStorage.getItem(historyKey) || '[]');
                            localStorage.setItem(historyKey, JSON.stringify(existing.concat(newMsgs)));
                        } catch (_) {}
                        return;
                    }
                    buffer += decoder.decode(value, { stream: false });
                    const lines = buffer.split("\n");
                    buffer = lines.pop() || "";
                    for (const line of lines) {
                        if (line.startsWith("data: ")) {
                            const data = line.slice(6);
                            if (data === "{\"done\":true}") continue;
                            try {
                                const json = JSON.parse(data);
                                if (json.content) aiContent += json.content;
                            } catch (_) {}
                        }
                    }
                    pump();
                }).catch(() => {});
            }
            pump();
        }).catch(() => {});
    }
}

// ==================== 运维环境 Tab ====================

// 渲染运维环境 Tab
async function renderEnvTab() {
    const container = document.getElementById('ops-tab-content');
    if (!container) return;

    container.innerHTML = '<div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载运维总览..."></dfx-state></div>';

    try {
        const [envRes, cronRes, statsRes] = await Promise.all([
            fetch(`${API_BASE}/api/environments`),
            fetch(`${API_BASE}/api/testclaw/env-crons`),
            fetch(`${API_BASE}/api/testclaw/env-stats`)
        ]);
        opsEnvData = await envRes.json();

        // 加载 cron 配置
        if (cronRes.ok) {
            const cronData = await cronRes.json();
            if (cronData.success) {
                tcDefaultCron = cronData.defaultCron || '0 3 * * *';
                tcEnvCronMap = {};
                (cronData.data || []).forEach(e => {
                    // 优先用 env_key 作为缓存 key（单节点/集群通用），回退到 env_ip
                    const cacheKey = e.env_key || e.env_ip;
                    if (cacheKey) {
                        tcEnvCronMap[cacheKey] = {
                            stability_cron: e.stability_cron,
                            reliability_cron: e.reliability_cron,
                            csc_stability_cron: e.csc_stability_cron,
                            csc_reliability_cron: e.csc_reliability_cron,
                            csc_codex_stability_cron: e.csc_codex_stability_cron,
                            csc_codex_reliability_cron: e.csc_codex_reliability_cron
                        };
                    }
                });
            }
        }

        // 加载 env-stats
        if (statsRes.ok) {
            const statsData = await statsRes.json();
            opsOverviewEnvStats = (statsData.data || []).map(s => ({
                cluster_ip: s.cluster_ip,
                test_type: s.test_type,
                status: s.status,
                suspected_bug: s.suspected_bug || 0,
                bug: s.bug || 0,
                pending: s.pending || 0,
                report_time: s.report_time
            }));
        }

        // 渲染 Tab 内容（无左侧导航，直接全宽 SmartTable）
        renderEnvTabContent();
    } catch (error) {
        container.innerHTML = '<div class="empty" style="padding:40px;text-align:center;color:var(--r)">加载失败: ' + error.message + '</div>';
    }
}

// 运维总览 Tab 内容（全宽 DataView，支持 列表/分组 切换 + 分组维度选择）
function renderEnvTabContent() {
    const container = document.getElementById('ops-tab-content');
    if (!container) return;

    container.innerHTML = `
        <div id="ops-overview-toolbar" style="display:flex;align-items:center;gap:12px;margin-bottom:12px;flex-wrap:wrap"></div>
        <div id="ops-overview-data-view-container" class="table-container"></div>
    `;

    renderOpsOverviewDataView();
}

// 渲染运维总览顶部工具栏（统计 + 列表/分组切换按钮）
function renderOpsOverviewToolbar() {
    const toolbar = document.getElementById('ops-overview-toolbar');
    if (!toolbar) return;
    const mode = opsOverviewDataView ? opsOverviewDataView.getMode() : 'group';
    const viewLabel = mode === 'list' ? '🗂️ 分组' : '📋 列表';
    const nextMode = mode === 'list' ? 'group' : 'list';

    const total = opsOverviewFilteredData.length;
    const successCnt = opsOverviewFilteredData.filter(e => e.last_result === '成功').length;
    const abnormalCnt = opsOverviewFilteredData.filter(e => e.last_result === '异常').length;
    const pendingCnt = opsOverviewFilteredData.filter(e => e.last_result === '未进行').length;

    toolbar.innerHTML = `
        <div class="summary-item"><div class="value">${total}</div><div class="label">环境总数</div></div>
        <div class="summary-item"><div class="value" style="color:var(--g)">${successCnt}</div><div class="label">成功</div></div>
        <div class="summary-item"><div class="value" style="color:var(--r)">${abnormalCnt}</div><div class="label">异常</div></div>
        <div class="summary-item"><div class="value" style="color:var(--t2)">${pendingCnt}</div><div class="label">未进行</div></div>
        <div class="summary-item" style="margin-left:auto;display:flex;align-items:center;padding:0;gap:8px">
            <span style="color:var(--t2);font-size:12px">视图：</span>
            <button class="btn btn-secondary" onclick="switchOpsOverviewViewMode('${nextMode}')" style="font-size:12px;padding:4px 14px;white-space:nowrap">${viewLabel}</button>
        </div>
    `;
}

// 切换运维总览视图模式（list / group）
function switchOpsOverviewViewMode(mode) {
    if (opsOverviewDataView) opsOverviewDataView.switchMode(mode);
    renderOpsOverviewToolbar();
}

// 运维总览单元格渲染（列表模式 SmartTable 与分组模式行内复用）
function renderOpsOverviewCell(row, col) {
    switch (col.key) {
        case 'cluster_ip': {
            const isSingle = row.env_type === 'SINGLE' || (!row.cluster_ip && row.env_key && String(row.env_key).startsWith('single-'));
            // 单节点环境优先用 manage_ip / display_name / env_name，最后才回退到「单节点 #id」
            const singleDisplay = row.display_name || row.manage_ip || row.env_name || (isSingle ? `单节点 #${row.env_id || '-'}` : '-');
            const display = row.cluster_ip || (isSingle ? singleDisplay : '-');
            const target = row.env_key || row.cluster_ip;
            return '<td><span style="color:var(--c);cursor:pointer" onclick="viewEnvDetail(\'' + escHtml(target) + '\')">' + escHtml(display) + '</span></td>';
        }
        case 'user_info': return '<td>' + escHtml(row.user_info || '-') + '</td>';
        case 'version': return '<td><span style="font-size:12px">' + escHtml(row.version || '-') + '</span></td>';
        case 'arch': return '<td>' + escHtml(row.arch || '-') + '</td>';
        case 'group_info': {
            const group = row.group_info || '未配置';
            const color = group === '稳定性' ? '#4f8fcf' : group === '可靠性' ? '#06b6d4' : 'var(--t2)';
            return '<td><span style="color:' + color + '">' + escHtml(group) + '</span></td>';
        }
        case 'last_result': return '<td>' + (row.last_result === '成功' ? '<span style="color:var(--g)">成功</span>' : row.last_result === '异常' ? '<span style="color:var(--r)">异常</span>' : '<span style="color:var(--t2)">未进行</span>') + '</td>';
        case 'suspected_bug': return '<td><span style="color:' + (row.suspected_bug > 0 ? 'var(--r)' : 'var(--t2)') + '">' + (row.suspected_bug ?? 0) + '</span></td>';
        case 'known_bug': return '<td><span style="color:' + (row.known_bug > 0 ? 'var(--o)' : 'var(--t2)') + '">' + (row.known_bug ?? 0) + '</span></td>';
        case 'pending': return '<td><span style="color:' + (row.pending > 0 ? 'var(--o)' : 'var(--t2)') + '">' + (row.pending ?? 0) + '</span></td>';
        case 'actions': return '<td style="font-size:11px"><div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center">' + renderOpsOverviewActionsButtons(row) + '</div></td>';
        default: return '<td>' + escHtml(String(row[col.key] ?? '-')) + '</td>';
    }
}

// 运维总览 actions 按钮组（列表/分组模式共用）
function renderOpsOverviewActionsButtons(row) {
    const groupInfo = row.group_info || '';
    // 优先用 env_key（单节点环境也能正确路由），回退到 cluster_ip（兼容旧数据）
    const envId = row.env_key || row.cluster_ip;
    // 自动采集
    const collectBtn = row.collect_enabled
        ? '<button class="action-btn" style="padding:4px 8px;font-size:11px;background:rgba(16,185,129,0.15);color:var(--g)" onclick="toggleEnvSetting(\'' + envId + '\', \'collect_enabled\', 0)">自动采集</button>'
        : '<button class="action-btn" style="padding:4px 8px;font-size:11px;color:var(--t2)" onclick="toggleEnvSetting(\'' + envId + '\', \'collect_enabled\', 1)">自动采集</button>';
    // 自动巡检
    const inspectBtn = row.inspect_enabled
        ? '<button class="action-btn" style="padding:4px 8px;font-size:11px;background:rgba(16,185,129,0.15);color:var(--g)" onclick="toggleEnvSetting(\'' + envId + '\', \'inspect_enabled\', 0)">自动巡检</button>'
        : '<button class="action-btn" style="padding:4px 8px;font-size:11px;color:var(--t2)" onclick="toggleEnvSetting(\'' + envId + '\', \'inspect_enabled\', 1)">自动巡检</button>';
    // 巡检通知
    const notifyBtn = row.notify_enabled
        ? '<button class="action-btn" style="padding:4px 8px;font-size:11px;background:rgba(16,185,129,0.15);color:var(--g)" onclick="toggleEnvSetting(\'' + envId + '\', \'notify_enabled\', 0)">巡检通知</button>'
        : '<button class="action-btn" style="padding:4px 8px;font-size:11px;color:var(--t2)" onclick="toggleEnvSetting(\'' + envId + '\', \'notify_enabled\', 1)">巡检通知</button>';
    // AI 巡检按钮：所有环境统一提供 1 个「AI巡检」按钮，点开先选通道（TestClaw / CSC / CSC-Codex）再选类型
    // HCI：3 通道 × 2 类型；SCP：3 通道 × 1 类型（稳定性）—— SCP 不支持可靠性
    const productStr = (row.product || '').toLowerCase();
    const isScp = productStr === 'scp';
    const tcStab = row.testclaw_stability_enabled;
    const cscStab = row.csc_stability_enabled;
    const tcReli = row.testclaw_reliability_enabled;
    const cscReli = row.csc_reliability_enabled;
    const codexStab = row.csc_codex_stability_enabled;
    const codexReli = row.csc_codex_reliability_enabled;
    // TestClaw / CSC-SSH 通道已下线，不再参与“已启用”判定与展示。
    // 但历史库里可能残留这两个开关为 1 的行——若完全不认它们，这类环境会显示成
    // 「未启动」，用户以为巡检停了，实际后端也已经不跑。所以单独检出后提示迁移。
    const legacyChannels = [];
    if (tcStab) legacyChannels.push('TestClaw稳定性');
    if (cscStab) legacyChannels.push('CSC稳定性');
    if (tcReli) legacyChannels.push('TestClaw可靠性');
    if (cscReli) legacyChannels.push('CSC可靠性');
    const aiEnabled = codexStab || codexReli;
    const aiStyle = aiEnabled
        ? 'padding:4px 8px;font-size:11px;background:rgba(16,185,129,0.15);color:var(--g)'
        : legacyChannels.length
            ? 'padding:4px 8px;font-size:11px;background:rgba(245,158,11,0.15);color:#f59e0b'
            : 'padding:4px 8px;font-size:11px;color:var(--t2)';
    // 按启用状态显示已配置的巡检类型（可多个，用 / 连接），未启用时仅显示「AI巡检」
    const aiTypeLabels = [];
    if (codexStab) aiTypeLabels.push('CSC-Codex稳定性');
    if (codexReli) aiTypeLabels.push('CSC-Codex可靠性');
    const aiSuffix = aiTypeLabels.length
        ? '(' + aiTypeLabels.join('/') + ')'
        : legacyChannels.length ? '(旧通道已停用:' + legacyChannels.join('/') + ')' : '';
    const aiTitle = legacyChannels.length
        ? ` title="TestClaw / CSC(SSH) 通道已下线，这些开关不再触发巡检，请改用 CSC-Codex"`
        : '';
    const aiBtn = '<button class="action-btn" style="' + aiStyle + '"' + aiTitle + ' onclick="showAIConfigMenu(this, \'' + envId + '\', ' + (isScp ? 1 : 0) + ')">AI巡检' + escHtml(aiSuffix) + '</button>';
    // cron：只看 CSC-Codex 这组开关（其余两通道已下线）
    const cronMap = tcEnvCronMap[envId] || tcEnvCronMap[row.cluster_ip] || {};
    let testType = '';
    let cron = null;
    if (codexStab) { testType = 'csc-codex-stab'; cron = cronMap.csc_codex_stability_cron; }
    else if (!isScp && codexReli) { testType = 'csc-codex-reli'; cron = cronMap.csc_codex_reliability_cron; }
    const anyEnabled = aiEnabled;
    const effectiveCron = cron || (anyEnabled ? tcDefaultCron : null);
    const cronDisplay = effectiveCron ? cronToDesc(effectiveCron) : '未启动';
    const cronColor = cronDisplay === '未启动' ? 'var(--t2)' : 'var(--c)';
    const cronCell = '<button class="action-btn" style="padding:4px 8px;font-size:11px;color:' + cronColor + '" onclick="openTestclawEnvCronModal(\'' + envId + '\', \'' + testType + '\', ' + (anyEnabled ? 1 : 0) + ')">⏰ ' + escHtml(cronDisplay) + '</button>';
    const promptBtn = '<button class="action-btn" style="padding:4px 8px;font-size:11px;color:var(--t2)" onclick="openInspectionPromptModal(\'' + escHtml(row.cluster_ip || row.env_key || '') + '\')" title="配置 AI 巡检提示词">📝提示词</button>';
    return collectBtn + ' ' + inspectBtn + ' ' + notifyBtn + ' ' + aiBtn + ' ' + cronCell + ' ' + promptBtn;
}

// 分组模式行渲染（参考 environments.js renderEnvGroupRow 风格）
function renderOpsOverviewGroupRow(env) {
    const groupInfo = env.group_info || '';
    const groupColor = groupInfo === '稳定性' ? '#4f8fcf' : groupInfo === '可靠性' ? '#06b6d4' : 'var(--t2)';
    const lastResult = env.last_result || '未进行';
    const lastResultColor = lastResult === '成功' ? 'var(--g)' : lastResult === '异常' ? 'var(--r)' : 'var(--t2)';
    const isSingle = env.env_type === 'SINGLE' || (!env.cluster_ip && env.env_key && String(env.env_key).startsWith('single-'));
    // 单节点环境优先用 manage_ip / display_name / env_name，最后才回退到「单节点 #id」
    const singleDisplay = env.display_name || env.manage_ip || env.env_name || (isSingle ? `单节点 #${env.env_id || '-'}` : '-');
    const ipDisplay = env.cluster_ip || (isSingle ? singleDisplay : '-');
    const viewTarget = env.env_key || env.cluster_ip || '';
    return '<div class="env-group-row">' +
        '<span class="env-group-ip" style="cursor:pointer" onclick="viewEnvDetail(\'' + escHtml(viewTarget) + '\')">' + escHtml(ipDisplay) + '</span>' +
        '<span class="env-group-user">' + escHtml(env.user_info || '-') + '</span>' +
        '<span class="env-group-arch">' + escHtml(env.product ? env.product.toUpperCase() : '-') + '</span>' +
        '<span class="env-group-arch">' + escHtml(env.version || '-') + '</span>' +
        '<span class="env-group-arch">' + escHtml(env.arch || '-') + '</span>' +
        '<span style="color:' + groupColor + '">' + escHtml(groupInfo || '未配置') + '</span>' +
        '<span style="color:' + lastResultColor + '">' + escHtml(lastResult) + '</span>' +
        '<span style="color:' + (env.suspected_bug > 0 ? 'var(--r)' : 'var(--t2)') + '" title="疑似BUG：AI 标记为疑似问题的数量">疑似 ' + (env.suspected_bug ?? 0) + '</span>' +
        '<span style="color:' + (env.known_bug > 0 ? 'var(--o)' : 'var(--t2)') + '" title="已知BUG：已确认是真实BUG的数量">已知 ' + (env.known_bug ?? 0) + '</span>' +
        '<span style="color:' + (env.pending > 0 ? 'var(--o)' : 'var(--t2)') + '" title="待确认：AI 还未给出结论的数量">待确认 ' + (env.pending ?? 0) + '</span>' +
        '<span style="font-size:11px;display:flex;flex-wrap:wrap;gap:4px;align-items:center">' + renderOpsOverviewActionsButtons(env) + '</span>' +
    '</div>';
}

// 分组头部渲染
function renderOpsOverviewGroupHeader(groupInfo) {
    const { displayParts, dimensions } = groupInfo;
    return dimensions.map((dim, di) => {
        const val = displayParts[di];
        const dimDef = opsOverviewDataView && opsOverviewDataView.getGroupView() ? opsOverviewDataView.getGroupView().dimensions.find(d => d.key === dim) : null;
        const label = dimDef ? dimDef.label : dim;
        if (dim === 'group_info') {
            const color = val === '稳定性' ? '#4f8fcf' : val === '可靠性' ? '#06b6d4' : 'var(--t2)';
            return '<span style="background:' + color + '20;color:' + color + ';padding:2px 8px;border-radius:8px;font-size:12px">' + escHtml(val) + '</span>';
        }
        if (dim === 'last_result') {
            const color = val === '成功' ? 'var(--g)' : val === '异常' ? 'var(--r)' : 'var(--t2)';
            return '<span style="color:' + color + '">' + escHtml(label) + ': ' + escHtml(val) + '</span>';
        }
        return '<span>' + escHtml(label) + ': ' + escHtml(val) + '</span>';
    }).join('<span style="color:var(--t3);margin:0 2px">·</span>');
}

// 分组状态统计
function renderOpsOverviewGroupStatus(envs) {
    const successCnt = envs.filter(e => e.last_result === '成功').length;
    const abnormalCnt = envs.filter(e => e.last_result === '异常').length;
    const pendingCnt = envs.filter(e => e.last_result === '未进行').length;
    return [
        successCnt > 0 ? '<span style="color:var(--g)">' + successCnt + '成功</span>' : '',
        abnormalCnt > 0 ? '<span style="color:var(--r)">' + abnormalCnt + '异常</span>' : '',
        pendingCnt > 0 ? '<span style="color:var(--t2)">' + pendingCnt + '未进行</span>' : '',
        '<span class="dg-count">' + envs.length + '项</span>'
    ].filter(Boolean).join(' ');
}

// 运维总览 DataView 渲染（取代原 SmartTable-only 方案）
function renderOpsOverviewDataView() {
    const container = document.getElementById('ops-overview-data-view-container');
    if (!container) return;

    // 合并环境数据 + AI巡检统计
    const mergedData = opsEnvData.map(env => {
        const stats = opsOverviewEnvStats.find(s => s.cluster_ip === env.cluster_ip) || {};
        return {
            ...env,
            last_result: stats.status === 'completed' ? '成功' : stats.status ? '异常' : '未进行',
            suspected_bug: stats.suspected_bug || 0,
            known_bug: stats.bug || 0,
            pending: stats.pending || 0
        };
    });

    opsOverviewFilteredData = mergedData;

    if (mergedData.length === 0) {
        container.innerHTML = '<div class="empty" style="padding:40px;text-align:center"><dfx-state data-kind="empty" data-label="暂无环境数据"></dfx-state></div>';
        opsOverviewDataView = null;
        opsOverviewSmartTable = null;
        renderOpsOverviewToolbar();
        return;
    }

    // 销毁旧实例避免重复初始化
    if (opsOverviewDataView) {
        opsOverviewDataView.destroy();
        opsOverviewDataView = null;
        opsOverviewSmartTable = null;
    }

    opsOverviewDataView = new DataView({
        containerId: 'ops-overview-data-view-container',
        data: mergedData,
        listView: {
            columns: OPS_OVERVIEW_COLUMNS.map(col => ({
                key: col.key,
                label: col.label,
                width: col.width,
                sortable: col.sortable,
                filterable: col.filterable,
                filterType: col.filterType || 'select',
                pinned: col.pinned === true,
                getValue: (row) => {
                    switch (col.key) {
                        case 'user_info': return row.user_info || '-';
                        case 'group_info': return row.group_info || '未配置';
                        default: return row[col.key] ?? '';
                    }
                },
                getOptions: col.filterable && (col.filterType || 'select') !== 'text'
                    ? (allData) => {
                        const vals = [...new Set(allData.map(r => {
                            switch (col.key) {
                                case 'user_info': return r.user_info || '-';
                                case 'group_info': return r.group_info || '未配置';
                                default: return r[col.key] ?? '';
                            }
                        }).filter(v => v !== '' && v !== '-'))];
                        return vals.sort((a, b) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }));
                    }
                    : undefined
            })),
            pageSize: 20,
            maxHeight: 'none',
            filterMode: 'none',
            filterBarHtml: OPS_OVERVIEW_QUICK_FILTER_HTML,
            pinnedRightColumns: ['actions'],
            defaultVisibleColumns: OPS_OVERVIEW_COLUMNS_DEFAULT,
            // 旧字段 pinnedColumns 会被 SmartTable 一律排到**末尾**（兼容逻辑），
            // 于是「环境IP」跑到最后一列。改用 pinnedLeftColumns：排到最前且不可隐藏。
            pinnedLeftColumns: ['cluster_ip'],
            storageKey: 'ops_overview_visible_columns',
            showIndex: false,
            renderCell: renderOpsOverviewCell,
            onFilterChange: (filtered) => {
                opsOverviewFilteredData = filtered;
                renderOpsOverviewToolbar();
            }
        },
        groupView: {
            dimensions: OPS_OVERVIEW_GROUP_DIMENSIONS,
            defaultDimensions: OPS_OVERVIEW_DEFAULT_DIMENSIONS,
            rowRender: renderOpsOverviewGroupRow,
            groupHeaderRender: renderOpsOverviewGroupHeader,
            groupStatusRender: renderOpsOverviewGroupStatus,
            storageKey: 'ops_overview_group_dimensions'
        },
        defaultMode: 'group',
        storageKey: 'ops_overview_view_mode',
        onSwitch: () => renderOpsOverviewToolbar()
    });

    // 视图默认列表（与环境管理一致）；渲染后同步右上角下拉
    if (opsOverviewDataView.getMode() !== 'list') opsOverviewDataView.switchMode('list');
    const ovListTable = opsOverviewDataView.getListView();
    if (ovListTable && !ovListTable.__opsQuickWrapped) {
        const originalOvRender = ovListTable.render.bind(ovListTable);
        ovListTable.render = function () { originalOvRender(); syncOpsOverviewQuickFilters(); };
        ovListTable.__opsQuickWrapped = true;
    }
    opsOverviewDataView.render();
    syncOpsOverviewQuickFilters();
    // 保留 opsOverviewSmartTable 引用以兼容 toggleEnvSetting 中的内部数据更新逻辑
    opsOverviewSmartTable = opsOverviewDataView.getListView();
    renderOpsOverviewToolbar();
}

// 切换环境配置状态
async function toggleEnvSetting(envId, field, value) {
    // envId 可以是 env_key（推荐）或回退到 cluster_ip（兼容旧调用）
    // 巡检通道只剩 CSC-Codex：稳定性 / 可靠性两项互相独立，不需要再处理通道互斥。
    // 历史行里可能残留 testclaw_* / csc_* 为 1，这里保留把它们的值写回的能力
    // （mutexFields 为空），但不主动去清零——否则改一个无关开关会顺手改掉旧列。
    const mutexMap = {};
    const mutexFields = value === 1 ? (mutexMap[field] || []) : [];

    // 通过 envId 查找本地 env 行，获取真实 env_key / cluster_ip
    const env = opsEnvData.find(e => (e.env_key && e.env_key === envId) || e.cluster_ip === envId);
    const envKey = env?.env_key || (envId && String(envId).startsWith('cluster-') ? envId : '');
    const clusterIp = env?.cluster_ip || (envId && String(envId).startsWith('cluster-') ? envId.slice('cluster-'.length) : envId);

    const config = {
        env_key: envKey || undefined,
        env_ip: clusterIp || undefined,
        collect_enabled: field === 'collect_enabled' ? value : undefined,
        inspect_enabled: field === 'inspect_enabled' ? value : undefined,
        notify_enabled: field === 'notify_enabled' ? value : undefined,
        testclaw_stability_enabled: field === 'testclaw_stability_enabled' ? value : (mutexFields.includes('testclaw_stability_enabled') ? 0 : undefined),
        testclaw_reliability_enabled: field === 'testclaw_reliability_enabled' ? value : (mutexFields.includes('testclaw_reliability_enabled') ? 0 : undefined),
        csc_stability_enabled: field === 'csc_stability_enabled' ? value : (mutexFields.includes('csc_stability_enabled') ? 0 : undefined),
        csc_reliability_enabled: field === 'csc_reliability_enabled' ? value : (mutexFields.includes('csc_reliability_enabled') ? 0 : undefined),
        csc_codex_stability_enabled: field === 'csc_codex_stability_enabled' ? value : (mutexFields.includes('csc_codex_stability_enabled') ? 0 : undefined),
        csc_codex_reliability_enabled: field === 'csc_codex_reliability_enabled' ? value : (mutexFields.includes('csc_codex_reliability_enabled') ? 0 : undefined)
    };

    try {
        const response = await fetch(`${API_BASE}/api/collect/env-config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ configs: [config] })
        });

        if (response.ok) {
            // 更新本地数据
            if (env) {
                env[field] = value;
                for (const f of mutexFields) env[f] = 0;
            }
            // 同步更新 SmartTable 内部数据（列表模式）
            if (opsOverviewSmartTable) {
                const row = opsOverviewSmartTable._data.find(e => (e.env_key && e.env_key === envId) || e.cluster_ip === envId);
                if (row) {
                    row[field] = value;
                    for (const f of mutexFields) row[f] = 0;
                }
                opsOverviewSmartTable.render();
            }
            // 同步更新 DataView / GroupView（分组模式）
            if (opsOverviewDataView) {
                const gv = opsOverviewDataView.getGroupView();
                if (gv && gv._data) {
                    const gvRow = gv._data.find(e => (e.env_key && e.env_key === envId) || e.cluster_ip === envId);
                    if (gvRow) {
                        gvRow[field] = value;
                        for (const f of mutexFields) gvRow[f] = 0;
                    }
                    gv.render();
                }
                renderOpsOverviewToolbar();
            }
            // 关闭时同步清除本地 cron 缓存
            const cronClearMap = {
                'testclaw_stability_enabled': 'stability_cron',
                'testclaw_reliability_enabled': 'reliability_cron',
                'csc_stability_enabled': 'csc_stability_cron',
                'csc_reliability_enabled': 'csc_reliability_cron',
                'csc_codex_stability_enabled': 'csc_codex_stability_cron',
                'csc_codex_reliability_enabled': 'csc_codex_reliability_cron'
            };
            if (value === 0 && cronClearMap[field]) {
                const cronCacheKey = envKey || clusterIp;
                if (tcEnvCronMap[cronCacheKey]) tcEnvCronMap[cronCacheKey][cronClearMap[field]] = null;
            }
        } else {
            // 非 2xx 时必须提示：否则开关看起来切了，实际没保存，刷新后回弹
            let msg = `HTTP ${response.status}`;
            try {
                const d = await response.json();
                if (d && (d.error || d.message)) msg = d.error || d.message;
            } catch (_) { /* 非 JSON 就用状态码 */ }
            showToast(`切换配置失败：${msg}`, 'error');
        }
    } catch (error) {
        showToast(`切换配置失败：${error.message}`, 'error');
    }
}

// 查看环境详情（暂时留空）
function viewEnvDetail(clusterIp) {
    // TODO: 实现环境详情弹窗
}

// AI 巡检配置菜单弹窗：所有环境统一一个按钮，点开是两级菜单。
// 先选通道（TestClaw / CSC / CSC-Codex），再选类型（稳定性 / 可靠性）。
// 与手工巡检表单的「通道 + 类型」两个下拉一一对应，不再把组合平铺罗列。
// 启用状态打勾，已启用项再点可关闭，未启用项点击启用。
// 同一类型的通道互斥，由 toggleEnvSetting 内部处理
let _aiPickerEl = null;
// 锚点位置（被点按钮的 rect），两级菜单都按它定位
let _aiPickerAnchor = null;
function showAIConfigMenu(btn, envId, isScp) {
    // 移除已有的弹窗
    if (_aiPickerEl) { _aiPickerEl.remove(); _aiPickerEl = null; }

    const rect = btn.getBoundingClientRect();
    _aiPickerAnchor = rect;

    const el = document.createElement('div');
    el.style.cssText = `position:fixed;left:${rect.left}px;top:${rect.bottom + 4}px;z-index:9999;background:var(--surface-solid);border:1px solid var(--bd);border-radius:8px;padding:4px 0;min-width:180px;box-shadow:0 4px 16px var(--overlay)`;
    document.body.appendChild(el);
    _aiPickerEl = el;

    renderAIChannelStep(envId, isScp);

    // 点击其他区域关闭。
    // 注意：菜单项的内联 onclick 会先改 el.innerHTML，把被点的那个节点从文档里摘掉，
    // 之后 e.target 已经不在 el 里，el.contains(e.target) 恒为 false —— 于是二级菜单
    // 一渲染出来就被这里关掉。用「点击坐标是否落在菜单矩形内」判断，才不会误杀。
    const closeHandler = (e) => {
        if (e.target === btn) return;
        const r = el.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right
                    && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) { _closeAIPicker(); document.removeEventListener('click', closeHandler); }
    };
    setTimeout(() => document.addEventListener('click', closeHandler), 0);
}

// 第一级：通道
function renderAIChannelStep(envId, isScp) {
    if (!_aiPickerEl) return;
    // TestClaw 与 CSC（SSH）两个通道已下线：只剩 CSC-Codex 会真实下发。
    // 留着这两项，用户开关打上去永远等不到巡检（后端已不读这两个开关列），
    // 只是白等。库里的列还在，但不再往 UI 暴露。
    const channels = [
        { key: 'csc_codex', icon: '☁️', label: 'CSC-Codex' }
    ];
    const itemsHtml = channels.map(c => {
        const on = describeAIChannelState(envId, c.key, isScp);
        const color = on.count ? 'var(--g)' : 'var(--t)';
        const suffix = on.count ? ` (${on.labels.join('/')})` : '';
        return `<div style="padding:8px 14px;cursor:pointer;font-size:12px;color:${color};display:flex;align-items:center;gap:8px" onmouseenter="this.style.background='var(--surface-hover)'" onmouseleave="this.style.background='transparent'" onclick="renderAITypeStep('${envId}',${isScp ? 1 : 0},'${c.key}')">
            <span style="font-size:14px">${c.icon}</span> ${c.label}${escHtml(suffix)}
            <span style="margin-left:auto;color:var(--t2)">▸</span>
        </div>`;
    }).join('');
    _aiPickerEl.innerHTML = itemsHtml;
    _placeAIPicker();
}

// 第二级：类型（挂到当前通道下）
function renderAITypeStep(envId, isScp, channel) {
    if (!_aiPickerEl) return;
    const types = isScp ? ['stability'] : ['stability', 'reliability'];
    const typeLabel = { stability: '稳定性', reliability: '可靠性' };
    const header = `<div style="padding:4px 14px 6px;font-size:11px;color:var(--t2);display:flex;align-items:center;gap:6px;border-bottom:1px solid var(--bd);margin-bottom:4px">
        <span style="cursor:pointer" onclick="renderAIChannelStep('${envId}',${isScp ? 1 : 0})">‹ 返回</span>
        <span>${aiChannelTitle(channel)}</span>
    </div>`;
    const itemsHtml = types.map(t => {
        const field = aiChannelField(channel, t);
        const checked = _isAITypeEnabled(envId, field);
        return `<div style="padding:8px 14px;cursor:pointer;font-size:12px;color:${checked ? 'var(--g)' : 'var(--t)'};display:flex;align-items:center;gap:8px" onmouseenter="this.style.background='var(--surface-hover)'" onmouseleave="this.style.background='transparent'" onclick="onAIConfigMenuClick('${envId}','${field}');_closeAIPicker()">
            ${typeLabel[t]}${checked ? ' ✅' : ''}
        </div>`;
    }).join('');
    _aiPickerEl.innerHTML = header + itemsHtml;
    _placeAIPicker();
}

// 通道 × 类型 → env_info 开关列。
// 三条通道各有独立的开关列：CSC（SSH）走 csc_*，CSC-Codex 走 csc_codex_*，互不影响。
// 只剩 CSC-Codex 一条通道；旧的 testclaw / csc 分支保留映射仅为兼容外部旧调用，
// UI 里不会再生成这两个 key。
function aiChannelField(channel, type) {
    const isStab = type === 'stability';
    if (channel === 'testclaw') return isStab ? 'testclaw_stability_enabled' : 'testclaw_reliability_enabled';
    if (channel === 'csc') return isStab ? 'csc_stability_enabled' : 'csc_reliability_enabled';
    return isStab ? 'csc_codex_stability_enabled' : 'csc_codex_reliability_enabled';
}

function aiChannelTitle(channel) {
    if (channel === 'csc_codex') return '☁️ CSC-Codex';
    if (channel === 'testclaw') return '⏰ TestClaw（已下线）';
    return '🖥️ CSC（SSH，已下线）';
}

// 某个通道下已启用了哪些类型，用于一级菜单右侧的勾选摘要
function describeAIChannelState(envId, channel, isScp) {
    const types = isScp ? ['stability'] : ['stability', 'reliability'];
    const labels = [];
    for (const t of types) {
        if (_isAITypeEnabled(envId, aiChannelField(channel, t))) {
            labels.push(t === 'stability' ? '稳定性' : '可靠性');
        }
    }
    return { count: labels.length, labels };
}

// 二级菜单比一级菜单宽，位置沿用锚点，避免跳来跳去
function _placeAIPicker() {
    if (!_aiPickerEl || !_aiPickerAnchor) return;
    _aiPickerEl.style.left = _aiPickerAnchor.left + 'px';
    _aiPickerEl.style.top = (_aiPickerAnchor.bottom + 4) + 'px';
}

// 判断某 AI 巡检类型当前是否已启用（兼容旧调用仍指向 showAIInspectionPicker 的场景）
function _isAITypeEnabled(envId, field) {
    const env = opsEnvData.find(e => (e.env_key && e.env_key === envId) || e.cluster_ip === envId);
    const val = env ? env[field] : null;
    return val === 1 || val === true;
}

// AI 配置菜单点击：启用（若未启用）或关闭（若已启用）
async function onAIConfigMenuClick(envId, field) {
    const enabled = _isAITypeEnabled(envId, field);
    await toggleEnvSetting(envId, field, enabled ? 0 : 1);
}

function _closeAIPicker() {
    if (_aiPickerEl) { _aiPickerEl.remove(); _aiPickerEl = null; }
    _aiPickerAnchor = null;
}

// ==================== AI 环境定时配置 ====================

let tcCronEnvIp = '';
let tcCronType = '';
let tcCronGlobal = '';
let tcCronIsReset = false;

const TC_WEEK_DAY_NAMES = ['周日','周一','周二','周三','周四','周五','周六'];

function openTestclawEnvCronModal(clusterIp, testType, isEnabled) {
    if (!isEnabled) {
        showToast('该巡检功能未启动，请先在「配置」列开启', 'info');
        return;
    }
    tcCronEnvIp = clusterIp;
    tcCronType = testType;
    tcCronGlobal = tcDefaultCron;
    tcCronIsReset = false;

    // 自动检测当前启用的后端，确定 cron 字段前缀
    // 兼容 env_key（推荐）和 cluster_ip（旧调用）
    // testType 可能为 stab/csc-stab/csc-codex-stab/reli/csc-reli/csc-codex-reli，先解析类型与通道
    const env = opsEnvData.find(e => (e.env_key && e.env_key === clusterIp) || e.cluster_ip === clusterIp) || {};
    const isStab = testType === 'stab' || testType === 'csc-stab' || testType === 'csc-codex-stab';
    const cronMap = tcEnvCronMap[clusterIp] || tcEnvCronMap[env.cluster_ip] || {};
    // 调用方已按「哪种通道在启用」选出 testType，直接按它取对应 cron 列，
    // 不再靠 tc/csc 两个开关反推（CSC-Codex 会有第三个开关，反推容易串）
    const cronFieldOf = {
        'stab': 'stability_cron',
        'reli': 'reliability_cron',
        'csc-stab': 'csc_stability_cron',
        'csc-reli': 'csc_reliability_cron',
        'csc-codex-stab': 'csc_codex_stability_cron',
        'csc-codex-reli': 'csc_codex_reliability_cron'
    };
    const cronKey = cronFieldOf[testType] || (isStab ? 'stability_cron' : 'reliability_cron');
    const cronExpr = cronMap[cronKey] || null;

    // 保存时按同一个 key 写回
    tcCronType = testType;

    const titleMap = {
        'stab': '稳定性巡检 定时配置',
        'reli': '可靠性巡检 定时配置',
        'csc-stab': 'CSC稳定性巡检 定时配置',
        'csc-reli': 'CSC可靠性巡检 定时配置'
    };
    document.getElementById('tc-cron-modal-title').textContent = titleMap[tcCronType] || '定时配置';
    const displayIp = env.cluster_ip || (env.env_type === 'SINGLE' ? (env.display_name || env.manage_ip || env.env_name || `单节点 #${env.env_id || '-'}`) : clusterIp);
    document.getElementById('tc-cron-env-ip').textContent = displayIp;
    document.getElementById('tc-cron-global-desc').textContent = cronToDesc(tcCronGlobal);

    parseTcCronToUI(cronExpr);
    updateTcCronPreview();

    document.getElementById('testclaw-env-cron-modal').style.display = 'flex';
}

function closeTestclawEnvCronModal() {
    document.getElementById('testclaw-env-cron-modal').style.display = 'none';
}

function onTcCronTypeChange(value) {
    document.getElementById('tc-cron-daily-wrap').style.display = value === 'daily' ? 'flex' : 'none';
    document.getElementById('tc-cron-weekly-wrap').style.display = value === 'weekly' ? 'flex' : 'none';
    document.getElementById('tc-cron-interval-wrap').style.display = value === 'interval' ? 'flex' : 'none';
    updateTcCronPreview();
}

function parseTcCronToUI(cronExpr) {
    onTcCronTypeChange('daily');
    const typeSelect = document.getElementById('tc-cron-type-select');
    if (!cronExpr) {
        typeSelect.value = 'daily';
        onTcCronTypeChange('daily');
        return;
    }
    const parts = cronExpr.trim().split(/\s+/);
    if (parts.length < 5) {
        typeSelect.value = 'daily';
        onTcCronTypeChange('daily');
        return;
    }
    // 兼容旧的 6 段 cron（秒 分 时 日 月 周），取 [1..5] 作为 5 段
    const cron5 = parts.length > 5 ? parts.slice(1, 6) : parts.slice(0, 5);
    const [min, hour, , , dow] = cron5;

    if (min.startsWith('*/')) {
        typeSelect.value = 'interval';
        onTcCronTypeChange('interval');
        document.getElementById('tc-cron-interval-val').value = parseInt(min.substring(2)) || 1;
        document.getElementById('tc-cron-interval-unit').value = 'minutes';
    } else if (hour.startsWith('*/')) {
        typeSelect.value = 'interval';
        onTcCronTypeChange('interval');
        document.getElementById('tc-cron-interval-val').value = parseInt(hour.substring(2)) || 1;
        document.getElementById('tc-cron-interval-unit').value = 'hours';
    } else if (dow && dow !== '*') {
        typeSelect.value = 'weekly';
        onTcCronTypeChange('weekly');
        const timeVal = String(parseInt(hour)||0).padStart(2,'0') + ':' + String(parseInt(min)||0).padStart(2,'0');
        document.getElementById('tc-cron-weekly-time').value = timeVal;
        const days = dow.split(',').map(d => parseInt(d.trim()));
        document.querySelectorAll('#tc-cron-weekly-wrap input[type="checkbox"]').forEach(cb => {
            cb.checked = days.includes(parseInt(cb.value));
        });
    } else {
        typeSelect.value = 'daily';
        onTcCronTypeChange('daily');
        document.getElementById('tc-cron-time').value = String(parseInt(hour)||0).padStart(2,'0') + ':' + String(parseInt(min)||0).padStart(2,'0');
    }
}

function generateTcCronFromUI() {
    const type = document.getElementById('tc-cron-type-select').value;
    if (type === 'daily') {
        const time = document.getElementById('tc-cron-time').value || '03:00';
        const [h, m] = time.split(':');
        return m + ' ' + h + ' * * *';
    } else if (type === 'weekly') {
        const time = document.getElementById('tc-cron-weekly-time').value || '03:00';
        const [h, m] = time.split(':');
        const days = [];
        document.querySelectorAll('#tc-cron-weekly-wrap input[type="checkbox"]:checked').forEach(cb => days.push(parseInt(cb.value)));
        const dow = days.length > 0 ? [...days].sort((a,b)=>a-b).join(',') : '*';
        return m + ' ' + h + ' * * ' + dow;
    } else {
        const val = parseInt(document.getElementById('tc-cron-interval-val').value) || 1;
        const unit = document.getElementById('tc-cron-interval-unit').value;
        return unit === 'minutes' ? '*/' + val + ' * * * *' : '0 */' + val + ' * * *';
    }
}

function updateTcCronPreview(fromReset = false) {
    const preview = document.getElementById('tc-cron-preview');
    if (fromReset && tcCronIsReset) {
        preview.textContent = '使用默认: ' + tcCronGlobal + ' -> ' + cronToDesc(tcCronGlobal);
        return;
    }
    // 用户修改了表单控件，退出"恢复默认"模式
    tcCronIsReset = false;
    const cron = generateTcCronFromUI();
    preview.textContent = 'cron: ' + cron + ' -> ' + cronToDesc(cron);
}

function cronToDesc(cronExpr) {
    if (!cronExpr) return '未启动';
    const parts = cronExpr.trim().split(/\s+/);
    if (parts.length < 5) return cronExpr;
    // 兼容旧的 6 段 cron（秒 分 时 日 月 周），取 [1..5] 作为 5 段
    const cron5 = parts.length > 5 ? parts.slice(1, 6) : parts.slice(0, 5);
    const [min, hour, , , dow] = cron5;
    const time = String(parseInt(hour)||0).padStart(2,'0') + ':' + String(parseInt(min)||0).padStart(2,'0');
    if (min.startsWith('*/')) {
        return '每 ' + min.substring(2) + ' 分钟执行';
    } else if (hour.startsWith('*/')) {
        return '每 ' + hour.substring(2) + ' 小时整点执行';
    } else if (dow !== '*') {
        const days = dow.split(',').map(d => TC_WEEK_DAY_NAMES[parseInt(d)] || d).join('、');
        return '每周 ' + days + ' ' + time + ' 执行';
    }
    return '每天 ' + time + ' 执行';
}

function resetTcCronToGlobal() {
    tcCronIsReset = true;
    document.getElementById('tc-cron-preview').textContent = '使用默认: ' + tcCronGlobal + ' -> ' + cronToDesc(tcCronGlobal);
}

async function saveTestclawEnvCron() {
    const btn = document.getElementById('tc-cron-save-btn');
    btn.disabled = true;
    btn.textContent = '保存中...';
    try {
        const cron = tcCronIsReset ? null : generateTcCronFromUI();
        const cronFieldMap = {
            'stab': 'stability_cron',
            'reli': 'reliability_cron',
            'csc-stab': 'csc_stability_cron',
            'csc-reli': 'csc_reliability_cron',
            'csc-codex-stab': 'csc_codex_stability_cron',
            'csc-codex-reli': 'csc_codex_reliability_cron'
        };
        const cronKey = cronFieldMap[tcCronType] || 'stability_cron';
        // 兼容 env_key（推荐）和旧 env_ip（cluster_ip）
        const isEnvKey = typeof tcCronEnvIp === 'string' && (tcCronEnvIp.startsWith('cluster-') || tcCronEnvIp.startsWith('single-'));
        const update = isEnvKey
            ? { env_key: tcCronEnvIp, [cronKey]: cron }
            : { env_ip: tcCronEnvIp, [cronKey]: cron };
        const updates = [update];

        const res = await fetch(API_BASE + '/api/testclaw/env-crons', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ updates })
        });
        const data = await res.json();
        if (data.success) {
            if (!tcEnvCronMap[tcCronEnvIp]) tcEnvCronMap[tcCronEnvIp] = {};
            tcEnvCronMap[tcCronEnvIp][cronKey] = cron;
            showToast('定时配置已保存', 'success');
            closeTestclawEnvCronModal();
            // 刷新当前可见视图（列表 / 分组），否则分组模式下按钮时间不会更新
            if (opsOverviewDataView) {
                opsOverviewDataView.render();
            } else if (opsOverviewSmartTable) {
                opsOverviewSmartTable.render();
            }
        } else {
            showToast('保存失败: ' + data.message, 'error');
        }
    } catch (err) {
        showToast('保存失败', 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '保存';
    }
}

// ==================== AI 巡检提示词模板 ====================

let promptModalEnvIp = '';
let promptModalTab = 'common';

function openInspectionPromptModal(clusterIp) {
    promptModalEnvIp = clusterIp || '';
    promptModalTab = 'common';
    document.getElementById('prompt-env-label').textContent = promptModalEnvIp ? `环境：${promptModalEnvIp}` : '';
    document.getElementById('prompt-preview-wrap').style.display = 'none';
    document.getElementById('prompt-env-textarea').value = '';
    switchPromptTab('common');
    loadPromptCommon();
    if (promptModalEnvIp) loadPromptEnv();
    document.getElementById('inspection-prompt-modal').style.display = 'flex';
}

function closeInspectionPromptModal() {
    document.getElementById('inspection-prompt-modal').style.display = 'none';
}

function switchPromptTab(tab) {
    promptModalTab = tab;
    const commonBtn = document.getElementById('prompt-tab-common');
    const envBtn = document.getElementById('prompt-tab-env');
    const commonPanel = document.getElementById('prompt-common-panel');
    const envPanel = document.getElementById('prompt-env-panel');
    if (tab === 'common') {
        commonBtn.style.background = 'var(--primary)'; commonBtn.style.color = 'white'; commonBtn.style.border = 'none';
        envBtn.style.background = 'var(--surface-2)'; envBtn.style.color = 'var(--t)'; envBtn.style.border = '1px solid var(--bd)';
        commonPanel.style.display = 'block'; envPanel.style.display = 'none';
    } else {
        envBtn.style.background = 'var(--primary)'; envBtn.style.color = 'white'; envBtn.style.border = 'none';
        commonBtn.style.background = 'var(--surface-2)'; commonBtn.style.color = 'var(--t)'; commonBtn.style.border = '1px solid var(--bd)';
        envPanel.style.display = 'block'; commonPanel.style.display = 'none';
    }
}

async function loadPromptCommon() {
    try {
        const res = await fetch(API_BASE + '/api/ops/inspection-prompt/template');
        const data = await res.json();
        if (data.success) {
            document.getElementById('prompt-common-textarea').value = data.data.template || '';
        } else {
            showToast('读取公共模板失败: ' + data.message, 'error');
        }
    } catch (e) {
        showToast('读取公共模板失败', 'error');
    }
}

async function savePromptCommon() {
    const template = document.getElementById('prompt-common-textarea').value;
    try {
        const res = await fetch(API_BASE + '/api/ops/inspection-prompt/template', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ template })
        });
        const data = await res.json();
        if (data.success) showToast('公共模板已保存', 'success');
        else showToast('保存失败: ' + data.message, 'error');
    } catch (e) {
        showToast('保存失败', 'error');
    }
}

async function loadPromptEnv() {
    if (!promptModalEnvIp) return;
    try {
        const res = await fetch(API_BASE + `/api/ops/inspection-prompt/env?cluster_ip=${encodeURIComponent(promptModalEnvIp)}`);
        const data = await res.json();
        if (data.success) {
            document.getElementById('prompt-env-textarea').value = data.data.custom_prompt || '';
        } else {
            showToast('读取环境提示词失败: ' + data.message, 'error');
        }
    } catch (e) {
        showToast('读取环境提示词失败', 'error');
    }
}

async function savePromptEnv() {
    if (!promptModalEnvIp) { showToast('未指定环境', 'error'); return; }
    const custom_prompt = document.getElementById('prompt-env-textarea').value;
    try {
        const res = await fetch(API_BASE + '/api/ops/inspection-prompt/env', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cluster_ip: promptModalEnvIp, custom_prompt })
        });
        const data = await res.json();
        if (data.success) showToast('环境提示词已保存', 'success');
        else showToast('保存失败: ' + data.message, 'error');
    } catch (e) {
        showToast('保存失败', 'error');
    }
}

function clearPromptEnv() {
    document.getElementById('prompt-env-textarea').value = '';
}

async function previewPromptCommon() {
    await previewPrompt(null);
}

async function previewPromptEnv() {
    if (!promptModalEnvIp) { showToast('未指定环境', 'error'); return; }
    const cp = document.getElementById('prompt-env-textarea').value;
    await previewPrompt(cp);
}

async function previewPrompt(customPrompt) {
    if (!promptModalEnvIp) { showToast('预览需指定环境（公共模板预览请打开某个环境的提示词配置）', 'info'); return; }
    try {
        const res = await fetch(API_BASE + '/api/ops/inspection-prompt/preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                cluster_ip: promptModalEnvIp,
                // 不传 test_types：让后端按该环境实际开启的巡检类型渲染。
                // 以前这里写死 ['稳定性检查','可靠性检查']，导致预览出来的
                // 类型跟任何环境的真实配置都对不上，预览完全失去意义。
                custom_prompt: customPrompt
            })
        });
        const data = await res.json();
        if (data.success) {
            document.getElementById('prompt-preview-pre').textContent = data.data.prompt;
            document.getElementById('prompt-preview-wrap').style.display = 'block';
        } else {
            showToast('预览失败: ' + data.message, 'error');
        }
    } catch (e) {
        showToast('预览失败', 'error');
    }
}


// ==================== 初始化 ====================
// ACG 不走采集链路：环境运维页隐藏「采集记录」入口，其它产品保持原样
// 「导入环境」「环境配置」已从运维页移除（统一在环境管理页操作），这里不再处理
function syncOpsProductUi() {
    const acg = String(window.PlatformProduct && window.PlatformProduct.current ? window.PlatformProduct.current() : 'hci').toLowerCase() === 'acg';
    const el = document.getElementById('ops-collect-records-btn');
    if (el) el.hidden = acg;
}

function initOps() {
    syncOpsProductUi();
    // 设置默认日期
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const formatDateTime = (d) => {
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };

    const startDateEl = document.getElementById('ops-collect-start-date');
    const endDateEl = document.getElementById('ops-collect-end-date');
    if (startDateEl) startDateEl.value = formatDateTime(yesterday);
    if (endDateEl) endDateEl.value = formatDateTime(today);

    // AI 巡检表单的时间交给 initOpsAiTimeRange 处理（它会套昨天~今天并同步组件）

    loadOpsEnvironments();
    // 在 renderOpsTabs 重新渲染 ops-tabs-content innerHTML 之前，
    // 把 form panel 移出 ops-tabs-content，避免被 innerHTML 销毁（保留表单状态）
    detachOpsFormPanelsBeforeRender();
    renderOpsTabs();  // 使用新的 Tab 渲染

}

function destroyOps() {}

// ==================== API接口 ====================
async function loadOpsEnvironments() {
    try {
        const response = await fetch(`${API_BASE}/api/ops/environments`);
        const result = await response.json();
        opsEnvDataCache = Array.isArray(result.data) ? result.data : [];

        syncAiEnvSelect();
        syncCollectEnvironments();
        initOpsAiTimeRange();

        // 环境管理页面的表格（如果存在）
        const envTableBody = document.getElementById('env-table-body');
        if (envTableBody && typeof renderEnvManageTable === 'function') {
            renderEnvManageTable();
        }
    } catch (error) {
        console.error('加载环境失败:', error);
    }
}


// AI 巡检提示词模板：用 {{占位符}} 表达变量，下发前再按当前表单值渲染，
// 避免把密码明文塞进预览框。
//
// 占位符口径必须和 Service/dfx_platform/ops.js 的 renderEnvPlaceholders 一致：
// 同一个 custom_prompt 会被这里（手动下发）和后端（定时/预览）分别渲染，
// 两边认的占位符不同的话，用户改好的模板定时任务跑起来一半不生效。
// 支持的：{{index}} {{env_ip}} {{product_type}} {{type_label}} {{test_type}}
//        {{user}} {{password}} {{ssh_user}} {{full_password}} {{time_range}} {{test_suite}}
function buildOpsAiPromptTemplate() {
    const isReliability = getOpsInspectItemCode().endsWith('reliability_check');
    const lines = [
        '请使用env-ops下的技能根据测试类型进行巡检',
        '给这套{{product_type}}集群做一次{{type_label}}运维检查',
        '巡检时间范围：{{time_range}}',
        '',
        '【环境1：{{env_ip}}（{{product_type}}）】',
        '测试类型：{{type_label}}检查',
        '前台账户/密码：{{user}}/{{password}}',
        '后台账户/密码：{{ssh_user}}/{{full_password}}'
    ];
    if (isReliability) lines.push('当前环境执行的测试套类型是：{{test_suite}}');
    return lines.join('\n');
}

// 环境下拉的值可能是 cluster_ip / env_key / 显示名，统一按这三种找记录
function findOpsEnvRecord(envIp) {
    return opsEnvDataCache.find(e =>
        (e.cluster_ip && e.cluster_ip === envIp) ||
        (e.env_key && e.env_key === envIp) ||
        (e.display_name && e.display_name === envIp)
    );
}

// 当前产品：以环境记录的平台归属为准，其次读顶部产品选择器。
// 「高级选项」里原来的「环境类型」下拉已去掉，产品统一跟随当前产品配置。
function opsCurrentProduct() {
    const cur = typeof window !== 'undefined' && window.PlatformProduct && window.PlatformProduct.current
        ? window.PlatformProduct.current() : '';
    return String(cur || 'hci').toLowerCase();
}

function opsEnvProduct(env) {
    const code = (env && (env.platform_product_code || env.product)) || opsCurrentProduct();
    return String(code || 'hci').toLowerCase();
}

// 用当前表单值渲染占位符；未知占位符原样保留
function renderOpsAiPromptTemplate(tpl) {
    const item = getOpsInspectItemCode();
    const typeLabel = item.endsWith('reliability_check') ? '可靠性' : '稳定性';
    const envIp = (document.getElementById('ops-ai-env-select')?.value || '').trim();
    const envRec = findOpsEnvRecord(envIp);
    const product = opsEnvProduct(envRec).toUpperCase();
    const user = document.getElementById('ops-ai-user-input')?.value || 'admin';
    const sshUser = document.getElementById('ops-ai-ssh-user-input')?.value || 'root';
    const password = document.getElementById('ops-ai-password-input')?.value || '';
    // SSH 密码留空时，HCI/SCP 按「前台密码 + 后缀」补齐（老行为）；
    // ACG 的 SSH 口令与前台口令各自登记，互不派生，留空就是没填
    const sshPassword = document.getElementById('ops-ai-ssh-password-input')?.value
        || (password && product !== 'ACG' ? `${password}sangfornetwork` : '');
    return tpl
        // 手动下发只针对单套环境，{{index}} 固定为 1，好让同一份模板在
        // 定时任务（多环境，index 依次 1/2/3…）里也能原样复用
        .replace(/\{\{index\}\}/g, '1')
        .replace(/\{\{env_ip\}\}/g, envIp)
        .replace(/\{\{product_type\}\}/g, product)
        .replace(/\{\{type_label\}\}/g, typeLabel)
        .replace(/\{\{test_type\}\}/g, `${typeLabel}检查`)
        .replace(/\{\{user\}\}/g, user)
        .replace(/\{\{password\}\}/g, password)
        .replace(/\{\{ssh_user\}\}/g, sshUser)
        // 空密码时不加后缀：以前会拼出光秃秃的 'sangfornetwork'，
        // 看着像真凭据其实不是，AI 拿去登录只会反复失败
        .replace(/\{\{full_password\}\}/g, sshPassword)
        .replace(/\{\{time_range\}\}/g, getInspectionTimeRange())
        .replace(/\{\{test_suite\}\}/g, 'vstone.t');
}

// 时间为空时取昨天 0 点到今天 0 点。
function getInspectionTimeRange() {
    const start = document.getElementById('ops-ai-start-date')?.value;
    const end = document.getElementById('ops-ai-end-date')?.value;
    if (start && end) return `${start.replace('T', ' ')} ~ ${end.replace('T', ' ')}`;
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
    const today = new Date(y, m, d);
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const pad = n => String(n).padStart(2, '0');
    const fmt = dt => `${dt.getFullYear()}-${pad(dt.getMonth()+1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
    return `${fmt(yesterday)} ~ ${fmt(today)}`;
}

// ==================== AI 巡检 ====================
// 类型组合成任务码。通道固定为 CSC-Codex（TestClaw 与 CSC(SSH) 已下线），
// 所以任务码前缀恒为 csc_codex_。
function getOpsInspectItemCode() {
    const type = document.getElementById('ops-inspect-type-select')?.value || 'stability';
    return `csc_codex_${type}_check`;
}

// 自定义提示词框默认填入占位符模板，用户改动后不再覆盖
let opsAiPromptDirty = false;
function refreshOpsAiPromptPreview() {
    if (opsAiPromptDirty) return;
    const el = document.getElementById('ops-ai-prompt-input');
    if (el) el.value = buildOpsAiPromptTemplate();
}

// 用户手动改过提示词后，不再用模板覆盖
function markOpsAiPromptDirty() {
    opsAiPromptDirty = true;
}

// 密码优先取环境记录自带的 node_password；用户手输过就不再被覆盖
let opsAiPasswordDirty = false;
function markOpsAiPasswordDirty() {
    opsAiPasswordDirty = true;
    refreshOpsAiPromptPreview();
}

// SSH 密码同理：用户手输过就不再被环境记录覆盖
let opsAiSshPasswordDirty = false;
function markOpsAiSshPasswordDirty() {
    opsAiSshPasswordDirty = true;
    refreshOpsAiPromptPreview();
}

// 选中环境后，按环境管理里登记的值预填高级选项（端口 / SSH 用户 / SSH 密码 / 前台用户 / 前台密码），
// 产品取环境自己的平台归属，不再靠「环境类型」下拉。
// 用户手改过的值不覆盖：密码看 dirty 标记，其余按"还是默认值"判断。
function filterTestclawOptionsByEnv(envIp) {
    const env = findOpsEnvRecord(envIp);
    const product = opsEnvProduct(env);
    const isScp = product === 'scp';
    const isAcg = product === 'acg';

    // SCP 不支持可靠性：禁用并隐藏该选项，已选中则回落到稳定性
    const typeSelect = document.getElementById('ops-inspect-type-select');
    if (typeSelect) {
        const relOpt = typeSelect.querySelector('option[value="reliability"]');
        if (relOpt) {
            relOpt.disabled = isScp;
            relOpt.hidden = isScp;
        }
        if (isScp && typeSelect.value === 'reliability') typeSelect.value = 'stability';
    }

    // SSH 端口：优先用环境登记的，没有则按产品默认（SCP 22345，其余 22）
    const portInput = document.getElementById('ops-ai-port-input');
    if (portInput) {
        const registered = env && env.ssh_port ? String(env.ssh_port) : '';
        if (!portInput.value || portInput.value === '22' || portInput.value === '22345') {
            portInput.value = registered || (isScp ? '22345' : '22');
        }
    }

    // SSH 用户：优先用环境登记的，没有则按产品默认（SCP sysadm，其余 root）
    const sshUserInput = document.getElementById('ops-ai-ssh-user-input');
    if (sshUserInput) {
        const registered = env && env.ssh_user ? String(env.ssh_user) : '';
        if (!sshUserInput.value || sshUserInput.value === 'root' || sshUserInput.value === 'sysadm') {
            sshUserInput.value = registered || (isScp ? 'sysadm' : 'root');
        }
    }

    // 前台用户：ACG 用环境登记的 XASSOS 账号，其余 admin
    const userInput = document.getElementById('ops-ai-user-input');
    if (userInput && (!userInput.value || userInput.value === 'admin')) {
        userInput.value = (isAcg && env && env.acg_username) ? String(env.acg_username) : 'admin';
    }

    // 前台密码：ACG 按控制台代际取列（3.2.0_P 起 30991 平台控制台用 front_password，
    // 更低版本 /xos 老控制台用 acg_password），口径与升级执行器 need_new_console() 一致；
    // 其余产品取硬件库 node_password。SSH 密码只有 ACG 单独登记（collect_password）。
    const pwdInput = document.getElementById('ops-ai-password-input');
    if (pwdInput && !opsAiPasswordDirty) {
        const avm = /(\d+)\.(\d+)\.(\d+)(?:_([A-Za-z]+)(\d*))?/.exec(String((env && env.product_version) || ''));
        const avk = avm ? [Number(avm[1]), Number(avm[2]), Number(avm[3]), String(avm[4] || '').toUpperCase(), Number(avm[5] || 0)] : null;
        const acgMinVer = [3, 2, 0, 'P', 0];
        let acgNewConsole = false;
        if (avk) {
            acgNewConsole = true;
            for (let i = 0; i < acgMinVer.length; i += 1) {
                if (avk[i] === acgMinVer[i]) continue;
                acgNewConsole = avk[i] > acgMinVer[i];
                break;
            }
        }
        const acgFrontPwd = String((env && env.front_password) || '');
        const acgLegacyPwd = String((env && env.acg_password) || '');
        pwdInput.value = isAcg
            ? (acgNewConsole ? (acgFrontPwd || acgLegacyPwd) : (acgLegacyPwd || acgFrontPwd))
            : (env && env.node_password ? String(env.node_password) : '');
    }
    const sshPwdInput = document.getElementById('ops-ai-ssh-password-input');
    if (sshPwdInput && !opsAiSshPasswordDirty) {
        sshPwdInput.value = (isAcg && env && env.collect_password) ? String(env.collect_password) : '';
    }

    refreshOpsAiPromptPreview();
}

// AI 巡检启动
async function startTestClawInspection() {
    // AI 巡检用自己的环境输入框 + 时间字段 + 凭据字段（独立 ID，与巡检表单分离）
    // input + datalist：可以选，也可以直接手输 IP
    const envSelect = document.getElementById('ops-ai-env-select');
    const envIp = (envSelect?.value || '').trim();
    if (!envIp) { showToast('请输入或选择环境IP', 'error'); return; }

    const startInput = document.getElementById('ops-ai-start-date')?.value;
    const endInput = document.getElementById('ops-ai-end-date')?.value;
    if (!startInput || !endInput) { showToast('请选择巡检时间范围', 'error'); return; }

    const password = document.getElementById('ops-ai-password-input')?.value;
    if (!password) { showToast('请输入前台密码（在 AI 巡检表单的"高级选项"里填写）', 'error'); return; }

    // ACG 的 SSH 口令单独登记，留空会下发一条没有后台密码的提示词
    const sshPassword = document.getElementById('ops-ai-ssh-password-input')?.value;
    if (!sshPassword && opsEnvProduct(findOpsEnvRecord(envIp)) === 'acg') {
        showToast('ACG 环境请填写 SSH 密码（在"高级选项"里填写）', 'error'); return;
    }

    // 展示名现算（与改造前 option 文本格式一致）；手输的未登记 IP 就原样用
    const envName = opsAiEnvLabel(findOpsEnvRecord(envIp), envIp);

    const item = getOpsInspectItemCode();
    // 通道已固定为 CSC-Codex，不再有分支
    // 框里的模板（默认内置，用户可改）用当前表单值渲染占位符后下发
    const promptEl = document.getElementById('ops-ai-prompt-input');
    const editedTemplate = opsAiPromptDirty ? (promptEl?.value || '').trim() : '';
    const prompt = renderOpsAiPromptTemplate(editedTemplate || buildOpsAiPromptTemplate());

    // 先创建 pending 任务记录，拿到随机 task_id（后端生成 task_<ts>_<8hex>）
    // AI 历史列表立即显示"查询中"，AI 回调 /api/reports/json 后更新为 completed，4h 未回调则被标记 timeout
    let task_id = null;
    try {
        const taskRes = await fetch(`${API_BASE}/api/testclaw/tasks`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                env_name: envName,
                cluster_ip: envIp,
                test_type: {
                    csc_codex_stability_check: 'CSC-Codex稳定性巡检',
                    csc_codex_reliability_check: 'CSC-Codex可靠性巡检'
                }[item] || item,
                init_prompt: prompt,
                trigger_type: 'manual'
            })
        });
        const taskData = await taskRes.json();
        task_id = taskData.task_id || null;
    } catch (e) {
        showToast('创建巡检任务记录失败: ' + e.message, 'error');
    }

    await startCscCodexInspection(prompt, envIp, envName, task_id);
}

// 切换 AI 巡检表单的高级选项折叠状态
function toggleAiAdvancedOptions() {
    const adv = document.getElementById('ops-ai-advanced-options');
    if (!adv) return;
    const willOpen = adv.style.display === 'none';
    adv.style.display = willOpen ? 'block' : 'none';
    if (willOpen) refreshOpsAiPromptPreview();
}

/**
 * 环境下拉的展示文案：`IP (产品 | 版本 | 状态)`。
 *
 * 改成 input + datalist 后，拿不到"选中项的原 option 文本"了，
 * 所以 envName 改为用这条记录现算 —— 输出格式与改造前逐字一致，
 * 保证写进巡检记录的 env_name 不变。
 */
function opsAiEnvLabel(env, fallback) {
    if (!env) return fallback || '';
    // ACG 环境没有硬件库记录，env.product 会被回落成 HCI；平台归属才是准的
    const type = String(env.platform_product_code || env.product || env.product_type || 'hci').toUpperCase();
    const version = String(env.version || '').trim();
    const status = String(env.cluster_status || env.status || '').trim();
    const ip = env.cluster_ip || env.display_name || env.manage_ip || env.env_name || fallback || '-';
    const details = [type, version && version !== '-' && version.toUpperCase() !== type ? version : '', status];
    return `${ip} (${details.filter(Boolean).join(' | ')})`;
}

// ==================== AI 巡检：维护人筛选 + 时间预设（生产 2026-12-04 增强） ====================

function opsAiFormatDateTime(d) {
    const pad = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function opsEnvMaintainer(env) {
    return String((env && (env.user_info || env.maintainer)) || '').trim();
}

function opsEnvKey(env) {
    return String((env && (env.cluster_ip || env.env_key || env.display_name)) || '');
}

/** 时间预设 → [start, end]；custom 返回 null 表示由用户自己填 */
// ==================== 时间范围（naive-ui 选择器桥接） ====================
// 控件本身是 Vue 组件 dfx-ops-time-range，这里只负责把它的变更
// 写进 #ops-ai-start-date / #ops-ai-end-date 两个隐藏 input，
// 让既有的 prompt 生成与下发校验逻辑无需改动。

/** 初始值：昨天 0 点 ~ 今天 0 点（与原手写版的默认一致） */
function defaultOpsAiTimeRange() {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth(), d = now.getDate();
    const today = new Date(y, m, d);
    const yesterday = new Date(today.getTime() - 24 * 60 * 60 * 1000);
    const fmt = dt => {
        const p = n => String(n).padStart(2, '0');
        return `${dt.getFullYear()}-${p(dt.getMonth() + 1)}-${p(dt.getDate())}T${p(dt.getHours())}:${p(dt.getMinutes())}`;
    };
    return { start: fmt(yesterday), end: fmt(today) };
}

/** 把时间写进隐藏 input（唯一载体） */
function setOpsAiTimeValue(start, end) {
    const s = document.getElementById('ops-ai-start-date');
    const e = document.getElementById('ops-ai-end-date');
    if (s) s.value = start || '';
    if (e) e.value = end || '';
}

/** 组件派发的 change 事件处理 */
function onOpsAiTimeChange(ev) {
    const d = (ev && ev.detail) || {};
    setOpsAiTimeValue(d.start, d.end);
    if (typeof refreshOpsAiPromptPreview === 'function') refreshOpsAiPromptPreview();
}

/** 初始化：没有值时套默认，并挂事件监听 */
function initOpsAiTimeRange() {
    const host = document.getElementById('ops-ai-time-range');
    if (!host) return;
    if (!host.__opsAiTimeBound) {
        host.addEventListener('ops-ai-time-change', onOpsAiTimeChange);
        host.__opsAiTimeBound = true;
    }
    const s = document.getElementById('ops-ai-start-date');
    const e = document.getElementById('ops-ai-end-date');
    if (!s || !e || !s.value || !e.value) {
        const def = defaultOpsAiTimeRange();
        setOpsAiTimeValue(def.start, def.end);
        // 同步给组件，避免两边显示不一致
        host.dataset.start = def.start;
        host.dataset.end = def.end;
        host.dataset.preset = 'custom';
    }
}

function opsAiMaintainerFilterValue() {
    const el = document.getElementById('ops-ai-maintainer-filter');
    return el ? el.value : '';
}

function opsAiCurrentMaintainer(values) {
    const uid = typeof thQuickMineValue === 'function' ? thQuickMineValue() : '';
    if (!uid) return '';
    return values.find(v => v === uid || v.endsWith(uid) || v.includes(uid)) || '';
}

/** 当前维护人筛选允许的环境 key 集合；未筛选返回 null */
function aiEnvAllowedValues() {
    const maint = opsAiMaintainerFilterValue();
    if (!maint) return null;
    return new Set(opsEnvDataCache
        .filter(e => opsEnvMaintainer(e) === maint)
        .map(opsEnvKey)
        .filter(Boolean));
}

/**
 * 同步「环境」候选项到 datalist。
 *
 * 用 input + datalist 而不是 select：原生 select 不支持打字，
 * 环境几十个时只能翻列表找；datalist 能边输边过滤，也允许手输未登记的 IP。
 * 与本页「采集 → 环境IP」（#ops-collect-env-ip）同一套做法。
 */
function syncAiEnvSelect() {
    const input = document.getElementById('ops-ai-env-select');
    const list = document.getElementById('ops-ai-env-list');
    if (!input || !list) return;

    const selected = input.value;
    const allowed = aiEnvAllowedValues();
    list.replaceChildren();
    opsEnvDataCache.forEach(env => {
        const value = env.cluster_ip || env.env_key || env.display_name;
        if (!value) return;
        // 选了维护人就只列该维护人的环境
        if (allowed && !allowed.has(value)) return;
        const label = opsAiEnvLabel(env);
        const opt = document.createElement('option');
        opt.value = value;
        // label 给浏览器显示用，textContent 兜底（不同浏览器取其一）
        opt.label = label;
        opt.textContent = label;
        list.appendChild(opt);
    });
    // 刷新候选不该清掉用户已经选/已经输入的值
    if (selected) input.value = selected;
    onOpsAiEnvSelect();
}

function onOpsAiEnvSelect() {
    // 已改成 input：读 value 即可（值可能是 IP，也可能是 env_key / 显示名）
    const input = document.getElementById('ops-ai-env-select');
    const value = (input?.value || '').trim();
    if (value) filterTestclawOptionsByEnv(value);
}

function syncCollectEnvironments() {
    const list = document.getElementById('ops-collect-environments');
    if (!list) return;
    const ips = [...new Set(opsEnvDataCache.map(env => env.cluster_ip || env.manage_ip).filter(Boolean))];
    list.replaceChildren(...ips.map(ip => new Option(ip, ip)));
    const input = document.getElementById('ops-collect-env-ip');
    if (input && !input.value && ips.length) input.value = ips[0];
}

// OpenClaw 巡检（原有逻辑）
// CSC-Codex 巡检（下发到固定预置工作区的运行时会话）
// 与旧 CSC SSH 通道的区别：这里走 /api/ai/sessions，会话落在预置工作区
// （后端 requireRuntime 默认取 is_builtin 模板），技能组由工作区决定。
// 不传 workspace_agent_id，避免误用用户切换过的其他工作区。
// 巡检会话名：环境 IP + 下发时刻。后端定时链路用的是同一格式（buildInspectionSessionTitle），
// 两边保持一致，会话列表里手动与定时的记录才看起来是同一类东西。
function buildInspectionSessionTitle(envIp) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${envIp} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
        + `${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function startCscCodexInspection(prompt, envIp, envName, task_id) {
    const fail = async (msg) => {
        showToast(msg, 'error');
        if (task_id) {
            await fetch(`${API_BASE}/api/testclaw/tasks/${task_id}/status`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ status: 'failed', error_msg: msg })
            }).catch(() => {});
        }
    };

    try {
        // 1. 建会话：目录由后端按运行时绑定注入；task_id 让后端把会话 id 挂到本条巡检记录上。
        // title 按「环境 + 时间」命名，会话列表里才能认出这是哪台环境的哪次巡检。
        const sessionRes = await fetch(`${API_BASE}/api/ai/sessions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(Object.assign(
                task_id ? { task_id } : {},
                { title: buildInspectionSessionTitle(envIp) }
            ))
        });
        const sessionData = await sessionRes.json().catch(() => ({}));
        if (!sessionRes.ok) {
            // 把执行机返回的 detail 一并带出来，否则只剩一句「创建会话失败」
            const deviceErr = sessionData?.detail?.error?.message
                || sessionData?.detail?.error?.code
                || '';
            return fail('CSC-Codex 建会话失败: ' + (deviceErr || sessionData.error || sessionRes.status));
        }
        const cid = sessionData.id || sessionData.session_id || sessionData.cid;
        if (!cid) return fail('CSC-Codex 建会话失败: 未返回会话 id');

        // 2. 发 prompt：task_id 和报告上报地址必须随消息带过去。
        //    技能 SKILL.md 里的 {PLATFORM_BASE} 只是占位符，指望平台把地址给它；
        //    不写就会落到技能内置的默认值（生产根地址），测试环境部署在 /test 下时
        //    报告会被推到生产，那边没有这条 task_id → 409 TASK_NOT_FOUND、报告不入库。
        //    与审核批次回执地址（review_batch.buildBatchPrompt）同一口径：地址由平台给，执行机照抄。
        const reportBase = `${location.origin}${API_BASE || ''}`.replace(/\/+$/, '');
        const reportHint = reportBase
            ? `\n\n【报告上报】报告写完后 POST ${reportBase}/api/reports/json（body 带 task_id 与 content），不要推给其它环境。`
            : '';
        const text = task_id ? `${prompt}${reportHint}\n\ntask_id: ${task_id}` : `${prompt}${reportHint}`;
        const promptRes = await fetch(`${API_BASE}/api/ai/sessions/${encodeURIComponent(cid)}/prompt`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ parts: [{ type: 'text', text }], agent: 'Default' })
        });
        const promptData = await promptRes.json().catch(() => ({}));
        if (!promptRes.ok) {
            const deviceErr = promptData?.detail?.error?.message
                || promptData?.detail?.error?.code
                || '';
            return fail('CSC-Codex 下发失败: ' + (deviceErr || promptData.error || promptRes.status));
        }

        showToast(`CSC-Codex 巡检已下发 - ${envName}`, 'success');
    } catch (err) {
        await fail('CSC-Codex 下发失败: ' + err.message);
    }
}

// CSC 巡检（通过云端 VSCode 环境 SSH 执行）
async function triggerOpsCollect() {
    const envIp = document.getElementById('ops-collect-env-ip')?.value?.trim();
    if (!envIp) { showToast('请输入或选择环境IP', 'error'); return; }

    const startDate = document.getElementById('ops-collect-start-date')?.value?.replace('T', ' ') || '';
    const endDate = document.getElementById('ops-collect-end-date')?.value?.replace('T', ' ') || '';

    if (!startDate || !endDate) { showToast('请选择开始时间和结束时间', 'error'); return; }
    if (startDate > endDate) { showToast('开始时间不能大于结束时间', 'error'); return; }

    const btn = document.getElementById('ops-collect-btn');
    if (btn) { btn.disabled = true; btn.textContent = '⏳ 采集启动中...'; }

    try {
        const response = await fetch(`${API_BASE}/api/collect/trigger`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ env_ip: envIp, start_date: startDate, end_date: endDate })
        });
        const result = await response.json();

        if (result.success) {
            showToast(`采集任务已启动 - ${envIp}`, 'success');
        } else {
            showToast('采集启动失败: ' + result.error, 'error');
        }
    } catch (error) {
        showToast('请求失败: ' + error.message, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = '采集日志'; }
    }
}


// 在 renderOpsTabs 重新渲染 ops-tabs-content innerHTML 之前，
// 把 form panel 移出 ops-tabs-content，避免被 innerHTML 销毁（保留表单状态）
function detachOpsFormPanelsBeforeRender() {
    const panel = document.getElementById('ops-aicheck-form-panel');
    const opsPage = document.getElementById('page-ops');
    if (opsPage && panel && panel.parentElement !== opsPage) opsPage.appendChild(panel);
}

function refreshOpsPage() {
    syncOpsProductUi();
    loadOpsEnvironments();
    detachOpsFormPanelsBeforeRender();
    renderOpsTabs();  // 使用新的 Tab 渲染
}

// ==================== 导入环境功能 ====================
function importEnvironmentKey(row) {
    return row.env_key || (row.cluster_ip ? 'cluster-' + row.cluster_ip : (row.id != null ? 'single-' + row.id : ''));
}

function importEnvironmentLabel(row) {
    return row.cluster_ip || row.manage_ip || row.env_name || importEnvironmentKey(row) || '—';
}

function openImportModal() {
    const dialog = document.getElementById('import-modal');
    if (!dialog || dialog.open) return;
    importSelection.clear();
    importNodeCache.clear();
    dialog.showModal();
    document.getElementById('import-filter-ip')?.focus();
    loadImportClusters();
}

function closeImportModal() {
    if (importBusy) return;
    importSearch?.abort();
    document.getElementById('import-modal')?.close();
}

function setImportResult(message, state = '') {
    const result = document.getElementById('import-result');
    result.textContent = message;
    result.dataset.state = state;
}

function updateImportSelection() {
    const dialog = document.getElementById('import-modal');
    if (!dialog?.open) return;
    const results = importSmartTable?.getFilteredData() || [];
    const rowKeys = results.map(importEnvironmentKey).filter(Boolean);
    const selectedCount = rowKeys.filter(key => importSelection.has(key)).length;
    const header = dialog.querySelector('.st-checkbox-header');
    if (header) {
        header.setAttribute('aria-label', '选择全部筛选结果');
        header.checked = selectedCount > 0 && selectedCount === rowKeys.length;
        header.indeterminate = selectedCount > 0 && !header.checked;
        header.disabled = importBusy;
    }
    const scope = window.PlatformProduct?.current();
    const imported = results.filter(row => row.exists).length;
    const filtered = importFilteredProductCount ? ` · 已过滤 ${importFilteredProductCount} 个非当前产品` : '';
    const count = `${results.length} 个环境 · 未导入 ${results.length - imported}${filtered}`;
    document.getElementById('import-count').textContent = scope ? `${scope.toUpperCase()} · ${count}` : count;
    document.getElementById('import-selected-count').textContent = `已选 ${importSelection.size} 个环境`;
    document.getElementById('import-submit-selected').disabled = importBusy || !importSelection.size;
    document.getElementById('import-remove-selected').disabled = importBusy ||
        !importClustersData.some(row => row.exists && importSelection.has(importEnvironmentKey(row)));
}

function toggleImportSelectAll(checked) {
    if (importBusy) return;
    for (const row of importSmartTable.getFilteredData()) {
        const key = importEnvironmentKey(row);
        if (!key) continue;
        if (checked) {
            if (!importSelection.has(key)) importSelection.set(key, null);
        } else {
            importSelection.delete(key);
        }
    }
    document.querySelectorAll('#import-modal .cluster-checkbox').forEach(checkbox => {
        checkbox.checked = importSelection.has(checkbox.dataset.importKey);
    });
    updateImportSelection();
}

function onImportClusterCheckboxChange(checkbox) {
    const key = checkbox.dataset.importKey;
    if (checkbox.checked) {
        if (!importSelection.has(key)) importSelection.set(key, null);
    } else {
        importSelection.delete(key);
    }
    updateImportSelection();
}

async function loadImportClusters(preserveResult = false) {
    if (importBusy || !document.getElementById('import-modal')?.open) return;
    importSearch?.abort();
    const request = new AbortController();
    importSearch = request;
    const table = document.getElementById('import-table-container');
    table.setAttribute('aria-busy', 'true');
    if (!preserveResult) setImportResult('正在读取环境管理平台…');
    const value = id => document.getElementById(id).value.trim();
    const keyword = value('import-filter-ip').toLowerCase();
    const imported = value('import-filter-imported');
    const params = new URLSearchParams();
    for (const [name, id] of Object.entries({
        user_info: 'import-filter-user', group_info: 'import-filter-group',
        purpose: 'import-filter-purpose', cluster_status: 'import-filter-status',
    })) {
        const field = value(id);
        if (field) params.set(name, field);
    }

    try {
        const response = await fetch(`${API_BASE}/api/hardware/clusters/search?${params}`, { signal: request.signal });
        const result = await response.json();
        if (!response.ok || !Array.isArray(result.data)) throw new Error(result.error || '环境查询失败');
        if (request.signal.aborted || importSearch !== request) return;
        importFilteredProductCount = Number(result.filtered_product_count) || 0;
        importClustersData = result.data.filter(row => {
            if (imported && Boolean(row.exists) !== (imported === 'yes')) return false;
            return !keyword || [row.cluster_ip, row.manage_ip, row.env_name].some(value => String(value || '').toLowerCase().includes(keyword));
        });
        const keys = new Set(importClustersData.map(importEnvironmentKey));
        for (const key of importSelection.keys()) if (!keys.has(key)) importSelection.delete(key);
        if (!importSmartTable) {
            importSmartTable = new SmartTable({
                containerId: 'import-table-container',
                columns: IMPORT_COLUMNS,
                showCheckboxColumn: true,
                showIndex: false,
                pageSize: 20,
                maxHeight: 'min(420px, 46dvh)',
                onFilterChange: () => queueMicrotask(updateImportSelection),
                onCheckboxHeaderClick: toggleImportSelectAll,
                renderCheckboxCell: row => {
                    const key = importEnvironmentKey(row);
                    if (!key) return '<td></td>';
                    const checked = importSelection.has(key) ? 'checked' : '';
                    return `<td><input type="checkbox" class="cluster-checkbox" data-import-key="${escHtml(key)}" aria-label="选择 ${escHtml(importEnvironmentLabel(row))}" ${checked} onchange="onImportClusterCheckboxChange(this)"></td>`;
                },
                renderCell: renderImportEnvironmentCell,
            });
        }
        importSmartTable.setData(importClustersData);
        if (!preserveResult) {
            if (importFilteredProductCount) {
                const scope = window.PlatformProduct?.current();
                const mix = Object.entries(result.filtered_products || {})
                    .map(([code, count]) => `${code === 'unknown' ? '未知' : code.toUpperCase()} ${count}`)
                    .join('、');
                const detail = [mix, scope ? `当前产品 ${scope.toUpperCase()}` : ''].filter(Boolean).join('；');
                setImportResult(`已自动过滤 ${importFilteredProductCount} 个非当前产品环境${detail ? `（${detail}）` : ''}`, 'warning');
            } else {
                setImportResult('');
            }
        }
    } catch (error) {
        if (error.name !== 'AbortError' && importSearch === request) setImportResult(error.message, 'error');
    } finally {
        if (importSearch === request) {
            importSearch = null;
            table.removeAttribute('aria-busy');
            updateImportSelection();
        }
    }
}

function renderImportEnvironmentCell(row, column) {
    const key = escHtml(importEnvironmentKey(row));
    if (column.key === 'cluster_ip') {
        const address = importEnvironmentLabel(row);
        const name = row.env_name && row.env_name !== address ? `<small>${escHtml(row.env_name)}</small>` : '';
        return `<td class="env-import-identity">${escHtml(address)}${name}</td>`;
    }
    if (column.key === 'cluster_status') {
        const status = { idle: '空闲', busy: '使用中', error: '异常', warning: '异常' }[row.cluster_status] || row.cluster_status || '—';
        return `<td>${escHtml(status)}</td>`;
    }
    if (column.key === 'exists') {
        return `<td><span class="env-import-state ${row.exists ? 'is-imported' : ''}">${row.exists ? '已导入' : '未导入'}</span></td>`;
    }
    if (column.key === 'actions') {
        return `<td><div class="env-import-row-actions">
            ${row.id != null ? `<button type="button" class="action-btn" data-import-key="${key}" onclick="openImportNodes(this)">选择节点</button>` : ''}
            ${row.exists ? `<button type="button" class="action-btn" data-import-key="${key}" onclick="removeSingle(this.dataset.importKey)">移除</button>` : ''}
        </div></td>`;
    }
    return `<td>${escHtml(String(row[column.key] ?? '—'))}</td>`;
}

async function openImportNodes(trigger) {
    if (importBusy) return;
    const key = trigger.dataset.importKey;
    const row = importClustersData.find(entry => importEnvironmentKey(entry) === key);
    const dialog = document.getElementById('import-nodes-dialog');
    if (!row || !dialog || dialog.open) return;
    const context = { key, trigger, nodes: [] };
    importNodeContext = context;
    document.getElementById('import-nodes-environment').textContent = importEnvironmentLabel(row);
    document.getElementById('import-nodes-selection-count').textContent = '';
    document.getElementById('import-save-nodes').disabled = true;
    const list = document.getElementById('import-nodes-list');
    list.innerHTML = '<div class="loading"><dfx-state data-kind="loading" data-label="加载节点"></dfx-state></div>';
    dialog.showModal();
    try {
        const lookup = async (path, body) => {
            const response = await fetch(`${API_BASE}/api/environments/${path}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
            });
            const data = await response.json();
            if (!response.ok || !data.success) throw new Error(data.error || '节点查询失败');
            return data;
        };
        let entry = importNodeCache.get(key);
        if (!entry) {
            const [items, imported] = await Promise.all([
                lookup('nodes', { env_id: Number(row.id) }),
                row.exists ? lookup('imported-nodes', { env_key: key }) : null,
            ]);
            entry = {
                nodes: Array.isArray(items.nodes) ? items.nodes : [],
                saved: (imported?.node_ids || []).map(Number),
            };
            if (importNodeContext !== context || !dialog.open) return;
            importNodeCache.set(key, entry);
        }
        if (importNodeContext !== context || !dialog.open) return;
        context.nodes = entry.nodes;
        if (!entry.nodes.length) {
            list.innerHTML = '<dfx-state data-kind="empty" data-label="暂无节点"></dfx-state>';
            return;
        }
        const picked = importSelection.get(key);
        const allIds = entry.nodes.map(node => Number(node.node_id));
        const selected = new Set(Array.isArray(picked) ? (picked.length ? picked : allIds) : (entry.saved.length ? entry.saved : allIds));
        list.innerHTML = `<label class="env-import-node-select-all">
                <input type="checkbox" id="import-node-all" onchange="toggleAllImportNodes(this.checked)">全选节点
            </label>
            <div class="env-import-node-scroll"><table class="console-list">
                <thead><tr><th scope="col">选择</th><th scope="col">管理 IP</th><th scope="col">节点类型</th><th scope="col">品牌型号</th><th scope="col">ESN</th></tr></thead>
                <tbody>${entry.nodes.map(node => {
                    const id = Number(node.node_id);
                    const address = escHtml(node.manage_ip || String(id));
                    return `<tr><td><input type="checkbox" class="node-checkbox" data-node-id="${id}" aria-label="选择节点 ${address}" ${selected.has(id) ? 'checked' : ''} onchange="updateImportNodeCount()"></td>
                        <td class="env-import-identity">${address}</td><td>${escHtml(node.node_type || '—')}${node.is_virtual ? '（虚拟）' : ''}</td>
                        <td>${escHtml([node.brand, node.model].filter(Boolean).join(' ') || '—')}</td>
                        <td>${escHtml(node.esn || '—')}</td></tr>`;
                }).join('')}</tbody></table></div>`;
        updateImportNodeCount();
    } catch (error) {
        if (importNodeContext === context && dialog.open) list.textContent = '节点加载失败：' + error.message;
    }
}

function toggleAllImportNodes(checked) {
    document.querySelectorAll('#import-nodes-list .node-checkbox').forEach(node => { node.checked = checked; });
    updateImportNodeCount();
}

function updateImportNodeCount() {
    const all = document.querySelectorAll('#import-nodes-list .node-checkbox').length;
    const checked = document.querySelectorAll('#import-nodes-list .node-checkbox:checked').length;
    const selectAll = document.getElementById('import-node-all');
    selectAll.checked = all > 0 && all === checked;
    selectAll.indeterminate = checked > 0 && checked < all;
    document.getElementById('import-nodes-selection-count').textContent = `已选 ${checked} / ${all} 个节点`;
    document.getElementById('import-save-nodes').disabled = checked === 0;
}

function saveImportNodes() {
    const selected = Array.from(document.querySelectorAll('#import-nodes-list .node-checkbox:checked'), checkbox => Number(checkbox.dataset.nodeId));
    if (!importNodeContext || !selected.length) return;
    // 空数组表示全量导入，清除过去的子集。null 表示本次未调整节点范围。
    importSelection.set(importNodeContext.key, selected.length === importNodeContext.nodes.length ? [] : selected);
    const checkbox = document.querySelector(`#import-modal .cluster-checkbox[data-import-key="${CSS.escape(importNodeContext.key)}"]`);
    if (checkbox) checkbox.checked = true;
    document.getElementById('import-nodes-dialog').close();
    updateImportSelection();
}

function closeImportNodes() {
    const trigger = importNodeContext?.trigger;
    importNodeContext = null;
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
}

function selectedImportEnvironments() {
    return importClustersData.filter(row => importSelection.has(importEnvironmentKey(row)));
}

async function submitImportChange(path, action, method, body, successMessage) {
    if (importBusy) return;
    importBusy = true;
    updateImportSelection();
    setImportResult(`正在${action}…`);
    try {
        const response = await fetch(`${API_BASE}/api/environments/${path}`, {
            method,
            headers: { 'Content-Type': 'application/json' },
            ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const result = await response.json();
        if (!response.ok || !result.success) throw new Error(result.error || action + '失败');
        setImportResult(successMessage(result), (result.failed || result.filtered) ? 'warning' : 'success');
        importSelection.clear();
        importNodeCache.clear();
        if (document.getElementById('page-environments')?.getClientRects().length) {
            await loadEnvData();
        } else {
            await loadOpsEnvironments();
        }
        importBusy = false;
        await loadImportClusters(true);
    } catch (error) {
        setImportResult(`${action}失败：${error.message}`, 'error');
    } finally {
        importBusy = false;
        updateImportSelection();
    }
}

function importSelected() {
    const selected = selectedImportEnvironments();
    if (!selected.length) return;
    const clusters = selected.map(row => {
        const envKey = importEnvironmentKey(row);
        const nodes = importSelection.get(envKey);
        return {
            env_key: envKey,
            env_id: row.id,
            env_type: row.env_type || row.env_scale || (row.cluster_ip ? 'CLUSTER' : 'SINGLE'),
            cluster_ip: row.cluster_ip || null,
            source_product: row.sourceProduct || row.product || null,
            ...(nodes === null ? {} : { selected_node_ids: nodes }),
        };
    });
    return submitImportChange('import', '导入', 'POST', { clusters }, result => {
        const filtered = result.filtered || 0;
        const names = (result.filtered_items || []).slice(0, 3).map(item => item.env_key).filter(Boolean);
        const detail = filtered && names.length ? `（${names.join('、')}${filtered > names.length ? ' 等' : ''}）` : '';
        return `导入完成 · 新增 ${result.imported || 0} 个 · 更新 ${result.updated || 0} 个`
            + `${filtered ? ` · 自动过滤 ${filtered} 个非当前产品${detail}` : ''}`
            + ` · 失败 ${result.failed || 0} 个`;
    });
}

function removeSelected() {
    const selected = selectedImportEnvironments().filter(row => row.exists);
    if (!selected.length || importBusy || !confirm(`确定要移除选中的 ${selected.length} 个环境吗？`)) return;
    return submitImportChange('batch-remove', '移除', 'POST', { env_keys: selected.map(importEnvironmentKey) }, result =>
        `移除完成 · 已移除 ${result.removed || 0} 个 · 失败 ${result.failed || 0} 个`);
}

function removeSingle(key) {
    if (importBusy || !confirm(`确定要移除环境 ${key} 吗？`)) return;
    return submitImportChange(encodeURIComponent(key), '移除', 'DELETE', null, () => '环境已移除');
}

async function syncEnvironmentInformation(button) {
    if (button.disabled) return;
    const result = document.getElementById('env-sync-info-result');
    button.disabled = true;
    result.dataset.state = '';
    result.textContent = '正在从环境管理平台同步信息…';
    try {
        const response = await fetch(`${API_BASE}/api/hardware/clusters/sync-all`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || data.message || '同步失败');
        const missing = data.missing?.length || 0;
        const reclassified = Number(data.product_updated) || 0;
        const historyUpdated = Number(data.history_updated) || 0;
        result.dataset.state = missing || data.failed ? 'warning' : 'success';
        result.textContent = `已同步 ${data.synced} / ${data.total} 个环境 · 版本更新 ${data.updated} 个` +
            (reclassified ? ` · 产品归属校正 ${reclassified} 个` : '') +
            (historyUpdated ? ` · 运维历史迁移 ${historyUpdated} 条` : '') +
            (missing ? ` · 硬件库无记录 ${missing} 个` : '') +
            (data.failed ? ` · 失败 ${data.failed} 个` : '');
        await loadEnvData();
    } catch (error) {
        result.dataset.state = 'error';
        result.textContent = '同步失败：' + error.message;
    } finally {
        button.disabled = false;
    }
}

// ==================== 环境配置弹窗 ====================
function openCollectModal() {
    document.getElementById('collect-modal')?.classList.add('on');
    loadCollectConfig();
}

function closeCollectModal() {
    document.getElementById('collect-modal')?.classList.remove('on');
}

async function loadCollectConfig() {
    try {
        const configResponse = await fetch(`${API_BASE}/api/collect/env-config`);
        const configResult = await configResponse.json();
        if (!configResponse.ok) throw new Error(configResult.error || `HTTP ${configResponse.status}`);
        collectConfigData = configResult.data || [];

        if (!collectConfigSmartTable) {
            collectConfigSmartTable = new SmartTable({
                containerId: 'collect-config-container',
                columns: COLLECT_CONFIG_COLUMNS.map(col => ({
                    key: col.key,
                    label: col.label,
                    sortable: col.sortable,
                    filterable: col.filterable,
                    filterType: col.filterType || 'text',
                    getValue: (row) => {
                        switch (col.key) {
                            case 'env_ip': return row.env_ip || '';
                            case 'product_type': return (row.product_type || 'hci').toUpperCase();
                            case 'version': return row.version || '';
                            case 'ssh_user': return row.ssh_user || 'root';
                            case 'ssh_port': return String(row.ssh_port || 22);
                            case 'remarks': return buildCollectRemarks(row);
                            case 'collect_enabled': return row.collect_enabled ? '启用' : '禁用';
                            case 'inspect_enabled': return row.inspect_enabled ? '启用' : '禁用';
                            case 'notify_enabled': return row.notify_enabled ? '启用' : '禁用';
                            default: return row[col.key] ?? '';
                        }
                    },
                    getOptions: col.filterable && (col.filterType || 'text') !== 'text'
                        ? (allData) => {
                            const vals = [...new Set(allData.map(r => {
                                switch (col.key) {
                                    case 'product_type': return (r.product_type || 'hci').toUpperCase();
                                    default: return r[col.key] ?? '';
                                }
                            }).filter(v => v !== '' && v !== '-'))];
                            return vals.sort((a, b) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }));
                        }
                        : undefined,
                })),
                data: collectConfigData,
                pageSize: 50,
                defaultVisibleColumns: COLLECT_CONFIG_COLUMNS_DEFAULT,
                showIndex: false,
                renderCell: (row, col, idx) => {
                    switch (col.key) {
                        case 'env_ip': return `<td style="padding:8px 4px"><span style="color:var(--c)">${escHtml(row.env_ip)}</span></td>`;
                        case 'product_type': return `<td style="padding:8px 4px"><span style="color:${row.product_type === 'scp' ? 'var(--p)' : 'var(--g)'}">${escHtml((row.product_type || 'hci').toUpperCase())}</span></td>`;
                        case 'version': return `<td style="padding:8px 4px">${escHtml(row.version || '-')}</td>`;
                        case 'ssh_user': return `<td style="padding:8px 4px">${escHtml(row.ssh_user || 'root')}</td>`;
                        case 'ssh_port': return `<td style="padding:8px 4px">${row.ssh_port || 22}</td>`;
                        case 'remarks': return `<td style="padding:8px 4px"><span style="color:${getCollectRemarkColor(row)};font-size:12px">${escHtml(buildCollectRemarks(row))}</span></td>`;
                        case 'collect_enabled': return `<td style="padding:8px 4px"><input type="checkbox" class="collect-enable-checkbox" data-env-key="${escHtml(row.env_key || row.env_ip || '')}" ${row.collect_enabled ? 'checked' : ''}></td>`;
                        case 'inspect_enabled': return `<td style="padding:8px 4px"><input type="checkbox" class="inspect-enable-checkbox" data-env-key="${escHtml(row.env_key || row.env_ip || '')}" ${row.inspect_enabled ? 'checked' : ''}></td>`;
                        case 'notify_enabled': return `<td style="padding:8px 4px"><input type="checkbox" class="notify-enable-checkbox" data-env-key="${escHtml(row.env_key || row.env_ip || '')}" ${row.notify_enabled ? 'checked' : ''}></td>`;
                        case 'actions': return `<td style="padding:8px 4px"><button class="action-btn" onclick="openCollectedLogsModal('${escHtml(row.env_ip)}')">查看</button></td>`;
                        default: return `<td style="padding:8px 4px">${escHtml(String(row[col.key] ?? '-'))}</td>`;
                    }
                }
            });
        }
        collectConfigSmartTable.setData(collectConfigData);
    } catch (error) {
        const container = document.getElementById('collect-config-container');
        if (container) container.innerHTML = `<div class="empty" style="padding:40px;text-align:center;color:var(--r)">加载失败: ${error.message}</div>`;
    }
}

// Helper functions for collect config remarks
function buildCollectRemarks(item) {
    let remarks = [];
    if (!item.password || item.password === '(未找到密码)' || item.password === '(获取失败)') remarks.push('密码获取失败');
    if (item.collect_error) remarks.push(item.collect_error);
    if (item.last_collect_status === 'failed') remarks.push('今日采集失败');
    if (remarks.length === 0) return '-';
    return remarks.join('；');
}

function getCollectRemarkColor(item) {
    if (!item.password || item.password === '(未找到密码)' || item.password === '(获取失败)') return 'var(--r)';
    if (item.collect_error) return 'var(--r)';
    if (item.last_collect_status === 'failed') return 'var(--r)';
    return 'var(--t2)';
}

async function saveCollectConfig() {
    const readState = (selector) => {
        const map = new Map();
        document.querySelectorAll(selector).forEach((el) => {
            if (el.dataset.envKey !== undefined) map.set(el.dataset.envKey, el.checked ? 1 : 0);
        });
        return map;
    };
    const collectState = readState('.collect-enable-checkbox');
    const inspectState = readState('.inspect-enable-checkbox');
    const notifyState = readState('.notify-enable-checkbox');
    const configs = collectConfigData.map((item) => {
        const key = item.env_key || item.env_ip || '';
        // 只更新本次渲染出来的行；未渲染（翻页/被筛掉）的行保持原值，避免被清零
        const pick = (state, fallback) => state.has(key) ? state.get(key) : (fallback ? 1 : 0);
        return {
            env_ip: item.env_ip,
            collect_enabled: pick(collectState, item.collect_enabled),
            inspect_enabled: pick(inspectState, item.inspect_enabled),
            notify_enabled: pick(notifyState, item.notify_enabled)
        };
    });
    try {
        const response = await fetch(`${API_BASE}/api/collect/env-config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ configs })
        });
        const result = await response.json();

        if (result.success) {
            showToast(`保存成功 - 已更新 ${result.updated || 0} 条配置`, 'success');
            loadCollectConfig();
        } else {
            showToast('保存失败: ' + result.error, 'error');
        }
    } catch (error) {
        showToast('请求失败: ' + error.message, 'error');
    }
}

// ==================== 已采集日志弹窗 ====================
function openCollectedLogsModal(envIp) {
    document.getElementById('collect-modal')?.classList.remove('on');
    document.getElementById('collected-logs-modal')?.classList.add('on');
    const envIpEl = document.getElementById('collected-logs-env-ip');
    if (envIpEl) envIpEl.textContent = envIp;
    loadCollectedLogs(envIp);
}

function closeCollectedLogsModal() {
    document.getElementById('collected-logs-modal')?.classList.remove('on');
    document.getElementById('collect-modal')?.classList.add('on');
}

async function loadCollectedLogs(envIp) {
    try {
        const response = await fetch(`${API_BASE}/api/collect/logs?env_ip=${envIp}&limit=50`);
        const result = await response.json();
        // 不判 response.ok 的话，后端 500 时 result.data 为 undefined，
        // 页面会把接口故障渲染成“共 0 条记录”
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        const logs = result.data || [];

        const countEl = document.getElementById('collected-logs-count');
        if (countEl) countEl.textContent = `共 ${logs.length} 条记录`;

        if (!collectedLogsSmartTable) {
            collectedLogsSmartTable = new SmartTable({
                containerId: 'collected-logs-container',
                columns: COLLECTED_LOGS_COLUMNS.map(col => ({
                    key: col.key,
                    label: col.label,
                    sortable: col.sortable,
                    filterable: col.filterable,
                    filterType: col.filterType || 'text',
                    getValue: (row) => {
                        switch (col.key) {
                            case 'collect_log_date_range': return row.collect_log_date_range || row.collect_date || '-';
                            case 'create_time': return row.create_time || '';
                            case 'special_collect_ids': return row.special_collect_ids || '';
                            case 'process': return String(row.process || 0);
                            case 'status': return row.status || '';
                            default: return row[col.key] ?? '';
                        }
                    },
                    getOptions: col.filterable && (col.filterType || 'text') !== 'text'
                        ? (allData) => {
                            const vals = [...new Set(allData.map(r => {
                                switch (col.key) {
                                    case 'status': return r.status || '';
                                    default: return r[col.key] ?? '';
                                }
                            }).filter(v => v !== '' && v !== '-'))];
                            return vals.sort((a, b) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }));
                        }
                        : undefined,
                })),
                data: logs,
                pageSize: 50,
                defaultVisibleColumns: COLLECTED_LOGS_COLUMNS_DEFAULT,
                showIndex: false,
                renderCell: (row, col, idx) => {
                    switch (col.key) {
                        case 'collect_log_date_range': return `<td style="padding:8px 4px">${escHtml(row.collect_log_date_range || row.collect_date || '-')}</td>`;
                        case 'create_time': return `<td style="padding:8px 4px"><span style="font-size:12px">${row.create_time ? new Date(row.create_time).toLocaleString('zh-CN') : '-'}</span></td>`;
                        case 'special_collect_ids': return `<td style="padding:8px 4px">${escHtml(row.special_collect_ids || '-')}</td>`;
                        case 'core_files': {
                            let coreHtml = '-';
                            if (row.core_files) {
                                try {
                                    const coreFiles = typeof row.core_files === 'string' ? JSON.parse(row.core_files) : row.core_files;
                                    if (coreFiles && (coreFiles.app_core || coreFiles.kernel_core)) {
                                        const appFiles = [];
                                        const kernelFiles = [];
                                        if (coreFiles.app_core) {
                                            for (const [hostname, files] of Object.entries(coreFiles.app_core)) {
                                                appFiles.push(...files);
                                            }
                                        }
                                        if (coreFiles.kernel_core) {
                                            for (const [hostname, files] of Object.entries(coreFiles.kernel_core)) {
                                                kernelFiles.push(...files);
                                            }
                                        }
                                        const allFiles = [...appFiles, ...kernelFiles];
                                        if (allFiles.length > 0) {
                                            const displayFiles = allFiles.slice(0, 3);
                                            const remaining = allFiles.length - 3;
                                            const title = allFiles.join('\n');
                                            coreHtml = `<span style="color:var(--c)" title="${escHtml(title)}">${escHtml(displayFiles.join(', '))}${remaining > 0 ? '...' + `(+${remaining})` : ''}</span>`;
                                        }
                                    }
                                } catch (e) {
                                    if (row.collect_core || row.collect_kernel_core) {
                                        const parts = [];
                                        if (row.collect_core) parts.push('应用');
                                        if (row.collect_kernel_core) parts.push('内核');
                                        coreHtml = `<span style="color:var(--c)">${parts.join(',')}core</span>`;
                                    }
                                }
                            } else if (row.collect_core || row.collect_kernel_core) {
                                const parts = [];
                                if (row.collect_core) parts.push('应用');
                                if (row.collect_kernel_core) parts.push('内核');
                                coreHtml = `<span style="color:var(--c)">${parts.join(',')}core</span>`;
                            }
                            return `<td style="padding:8px 4px">${coreHtml}</td>`;
                        }
                        case 'process': return `<td style="padding:8px 4px">${row.process || 0}%</td>`;
                        case 'status': {
                            if (row.status === 'success') return `<td style="padding:8px 4px"><span style="color:var(--g)">✓ 成功</span></td>`;
                            if (row.status === 'failed') return `<td style="padding:8px 4px"><span style="color:var(--r)">✗ 失败</span></td>`;
                            if (row.status === 'timeout') return `<td style="padding:8px 4px"><span style="color:var(--y)">⏱ 超时</span></td>`;
                            if (row.status === 'running') return `<td style="padding:8px 4px"><span style="color:var(--c)">⏳ 进行中</span></td>`;
                            return `<td style="padding:8px 4px"><span style="color:var(--t2)">${escHtml(row.status || '-')}</span></td>`;
                        }
                        case 'actions': {
                            const copyBtn = row.download_link ? `<button class="btn btn-secondary" style="padding:4px 8px;font-size:12px" onclick="copyToClipboard('${escHtml(row.download_link)}')">复制</button>` : '';
                            return `<td style="padding:8px 4px">${copyBtn}</td>`;
                        }
                        default: return `<td style="padding:8px 4px">${escHtml(String(row[col.key] ?? '-'))}</td>`;
                    }
                }
            });
        }
        collectedLogsSmartTable.setData(logs);
    } catch (error) {
        const container = document.getElementById('collected-logs-container');
        if (container) container.innerHTML = `<div class="empty" style="padding:40px;text-align:center;color:var(--r)">加载失败: ${error.message}</div>`;
    }
}

function copyToClipboard(text) {
    // clipboard API 仅在 HTTPS 或 localhost 下可用
    // 使用可选链避免非安全上下文下报错
    if (navigator?.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(() => {
            showToast('链接已复制到剪贴板', 'success');
        }).catch(() => {
            fallbackCopyToClipboard(text);
        });
    } else {
        fallbackCopyToClipboard(text);
    }
}

function fallbackCopyToClipboard(text) {
    // 创建临时textarea元素
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    textarea.style.top = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();

    try {
        const successful = document.execCommand('copy');
        if (successful) {
            showToast('链接已复制到剪贴板', 'success');
        } else {
            showToast('复制失败，请手动复制', 'error');
        }
    } catch (err) {
        showToast('复制失败: ' + err.message, 'error');
    }

    document.body.removeChild(textarea);
}



function openCollectLogsListModal() {
    document.getElementById('collect-logs-list-modal')?.classList.add('on');
    document.getElementById('collect-logs-filter-ip').value = '';
    loadCollectLogsList();
}

function closeCollectLogsListModal() {
    document.getElementById('collect-logs-list-modal')?.classList.remove('on');
}

function searchCollectLogsList() {
    loadCollectLogsList();
}

function resetCollectLogsListFilter() {
    document.getElementById('collect-logs-filter-ip').value = '';
    loadCollectLogsList();
}

async function loadCollectLogsList() {
    const tbody = document.getElementById('collect-logs-list-body');
    if (!tbody) return;
    tbody.innerHTML = '<tr><td colspan="9" class="loading">加载中...</td></tr>';

    const envIp = document.getElementById('collect-logs-filter-ip')?.value?.trim();

    try {
        const params = new URLSearchParams({ limit: 200 });
        if (envIp) params.append('env_ip', envIp);

        const response = await fetch(`${API_BASE}/api/collect/all-logs?${params}`);
        const result = await response.json();
        // 同上：接口失败会显示成“共 0 条记录”，掩盖真实错误
        if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
        collectLogsListData = result.data || [];

        const countEl = document.getElementById('collect-logs-list-count');
        if (countEl) countEl.textContent = `共 ${collectLogsListData.length} 条记录`;

        if (!collectLogsSmartTable) {
            renderCollectLogsListTable();
        }
        if (collectLogsSmartTable) {
            collectLogsSmartTable.setData(collectLogsListData);
        }
    } catch (error) {
        const tb = document.getElementById('collect-logs-list-body');
        if (tb) tb.innerHTML = `<div style="text-align:center;padding:40px;color:var(--r)">加载失败: ${escHtml(error.message)}</div>`;
    }
}

function renderCollectLogsListTable() {
    if (!collectLogsSmartTable) {
        collectLogsSmartTable = new SmartTable({
            containerId: 'collect-logs-list-body',
            columns: COLLECT_LOGS_COLUMNS.map(col => ({
                key: col.key,
                label: col.label,
                sortable: col.sortable,
                filterable: col.filterable,
                filterType: col.filterType || 'text',
                getValue: (row) => {
                    switch (col.key) {
                        case 'env_ip': return row.env_ip || '';
                        case 'date_range': return row.collect_log_date_range || row.collect_date || '-';
                        case 'process': return String(row.process || 0);
                        case 'status': return row.status || '';
                        default: return row[col.key] ?? '';
                    }
                },
                getOptions: col.filterable && (col.filterType || 'text') !== 'text'
                    ? (allData) => {
                        const vals = [...new Set(allData.map(r => {
                            switch (col.key) {
                                case 'status': return r.status || '';
                                default: return r[col.key] ?? '';
                            }
                        }).filter(v => v !== '' && v !== '-'))];
                        return vals.sort((a, b) => String(a).localeCompare(String(b), 'zh-CN', { numeric: true }));
                    }
                    : undefined,
            })),
            data: collectLogsListData,
            pageSize: COLLECT_LOGS_PAGE_SIZE,
            showIndex: false,
            renderCell: (row, col, idx) => {
                switch (col.key) {
                    case 'id': return `<td>${row.id}</td>`;
                    case 'env_ip': return `<td style="color:var(--c)">${escHtml(row.env_ip)}</td>`;
                    case 'date_range': return `<td>${escHtml(row.collect_log_date_range || row.collect_date || '-')}</td>`;
                    case 'create_time': return `<td style="font-size:12px">${row.create_time ? new Date(row.create_time).toLocaleString('zh-CN') : '-'}</td>`;
                    case 'core_files': {
                        let coreHtml = '-';
                        let coreCount = 0;
                        if (row.core_files) {
                            try {
                                const coreFiles = typeof row.core_files === 'string' ? JSON.parse(row.core_files) : row.core_files;
                                if (Array.isArray(coreFiles)) {
                                    coreCount = coreFiles.length;
                                } else if (coreFiles && (coreFiles.app_core || coreFiles.kernel_core)) {
                                    const appFiles = [];
                                    const kernelFiles = [];
                                    if (coreFiles.app_core) {
                                        for (const [, files] of Object.entries(coreFiles.app_core)) {
                                            appFiles.push(...files);
                                        }
                                    }
                                    if (coreFiles.kernel_core) {
                                        for (const [, files] of Object.entries(coreFiles.kernel_core)) {
                                            kernelFiles.push(...files);
                                        }
                                    }
                                    coreCount = appFiles.length + kernelFiles.length;
                                }
                                if (coreCount > 0) {
                                    coreHtml = `<span style="color:var(--c);cursor:pointer" onclick="showCollectCoreFilesDetail(${row.id})">${coreCount}个core</span>`;
                                }
                            } catch (e) {
                                if (row.collect_core || row.collect_kernel_core) {
                                    coreHtml = `<span style="color:var(--y)">有core</span>`;
                                }
                            }
                        } else if (row.collect_core || row.collect_kernel_core) {
                            coreHtml = `<span style="color:var(--y)">有core</span>`;
                        }
                        return `<td>${coreHtml}</td>`;
                    }
                    case 'process': return `<td>${row.process || 0}%</td>`;
                    case 'status': {
                        if (row.status === 'success') return `<td><span style="color:var(--g)">✓ 成功</span></td>`;
                        if (row.status === 'failed') return `<td><span style="color:var(--r)">✗ 失败</span></td>`;
                        if (row.status === 'timeout') return `<td><span style="color:var(--y)">⏱ 超时</span></td>`;
                        if (row.status === 'running') return `<td><span style="color:var(--c)">⏳ 进行中</span></td>`;
                        return `<td><span style="color:var(--t2)">${escHtml(row.status || '-')}</span></td>`;
                    }
                    case 'actions': {
                        const copyBtn = row.download_link ? `<button class="btn btn-secondary" style="padding:4px 8px;font-size:12px" onclick="copyToClipboard('${escHtml(row.download_link)}')">复制</button>` : '';
                        const detailBtn = `<button class="btn btn-secondary" style="padding:4px 8px;font-size:12px;margin-left:4px" onclick="showCollectLogDetail(${row.id})">详情</button>`;
                        return `<td style="white-space:nowrap">${copyBtn}${detailBtn}</td>`;
                    }
                    default: return `<td>${escHtml(String(row[col.key] ?? '-'))}</td>`;
                }
            }
        });
    }
    collectLogsSmartTable.setData(collectLogsListData);
}

// ==================== 采集记录详情弹窗 ====================

// 显示采集记录详情
async function showCollectLogDetail(logId) {
    const log = collectLogsListData.find(l => l.id === logId);
    if (!log) {
        showToast('未找到采集记录', 'error');
        return;
    }

    const coreFiles = typeof log.core_files === 'string' ? JSON.parse(log.core_files || '[]') : (log.core_files || []);

    // 构建弹窗内容
    let contentHtml = `
        <div style="margin-bottom:20px">
            <div style="font-size:14px;color:var(--t);margin-bottom:12px;font-weight:600">基本信息</div>
            <div style="display:grid;grid-template-columns:repeat(2,1fr);gap:12px;font-size:13px">
                <div><span style="color:var(--t2)">记录ID:</span> ${log.id}</div>
                <div><span style="color:var(--t2)">环境IP:</span> <span style="color:var(--c)">${log.env_ip}</span></div>
                <div><span style="color:var(--t2)">采集日期:</span> ${log.collect_log_date_range || log.collect_date || '-'}</div>
                <div><span style="color:var(--t2)">创建时间:</span> ${log.create_time ? new Date(log.create_time).toLocaleString('zh-CN') : '-'}</div>
                <div><span style="color:var(--t2)">状态:</span> ${log.status === 'success' ? '<span style="color:var(--g)">成功</span>' : log.status === 'failed' ? '<span style="color:var(--r)">失败</span>' : '<span style="color:var(--c)">进行中</span>'}</div>
                <div><span style="color:var(--t2)">进度:</span> ${log.process || 0}%</div>
            </div>
        </div>
    `;

    if (log.download_link) {
        contentHtml += `
            <div style="margin-bottom:20px">
                <div style="font-size:14px;color:var(--t);margin-bottom:8px;font-weight:600">下载链接</div>
                <div style="background:var(--surface-2);padding:12px;border-radius:8px;font-size:12px;word-break:break-all">
                    <a href="${log.download_link}" target="_blank" style="color:var(--c)">${log.download_link}</a>
                </div>
            </div>
        `;
    }

    if (log.error_msg) {
        contentHtml += `
            <div style="margin-bottom:20px">
                <div style="font-size:14px;color:var(--r);margin-bottom:8px;font-weight:600">错误信息</div>
                <div style="background:rgba(239,68,68,0.1);padding:12px;border-radius:8px;font-size:13px;color:var(--r)">${log.error_msg}</div>
            </div>
        `;
    }

    // Core文件列表
    if (coreFiles.length > 0) {
        contentHtml += `
            <div style="margin-bottom:20px">
                <div style="font-size:14px;color:var(--t);margin-bottom:12px;font-weight:600">Core文件 (${coreFiles.length}个)</div>
                <div style="background:var(--surface-2);border-radius:8px;overflow:hidden;border:1px solid var(--bd)">
                    ${coreFiles.map((f, idx) => `
                        <div style="display:flex;align-items:center;justify-content:space-between;padding:10px 12px;border-bottom:${idx < coreFiles.length - 1 ? '1px solid var(--bd)' : 'none'}">
                            <div style="flex:1;min-width:0">
                                <div style="font-size:13px;color:var(--t);font-family:monospace">${f.filename}</div>
                                <div style="display:flex;gap:16px;font-size:11px;color:var(--t2);margin-top:4px">
                                    <span>节点: ${f.hostname || '-'}</span>
                                    <span>类型: ${f.type === 'kernel' ? '内核' : '应用'}</span>
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
            </div>
        `;
    }

    // 使用 alert 弹窗或自定义弹窗
    document.getElementById('collect-log-detail-content').innerHTML = contentHtml;
    document.getElementById('collect-log-detail-modal').classList.add('on');
}

// 显示 Core 文件详情
async function showCollectCoreFilesDetail(logId) {
    showCollectLogDetail(logId);
}

function closeCollectLogDetailModal() {
    document.getElementById('collect-log-detail-modal')?.classList.remove('on');
}
