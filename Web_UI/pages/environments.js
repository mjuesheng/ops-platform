/**
 * 环境管理页面模块 - 表格式布局
 */

// 数据缓存
let envDataCache = [];
let envFilteredData = [];
let envSelectedKeys = new Set();
let envBatchBusy = false;

// DataView 实例（管理列表/分组切换）
let envDataView = null;

let envDrawerRequest;
let envDrawerOrigin;
let envLinkedIp;

// ==================== 资源池视图（数据源切换） ====================
// envDataSource: 'local'（本地环境，默认） | 'pool'（资源池）
let envDataSource = localStorage.getItem('env_data_source') || 'local';
let resourcePoolDataCache = [];
let resourcePoolFilteredData = [];
let resourcePoolDataView = null;
// 本地视图下记录"已通过 dfx-ops-console 注册到资源池"的 cluster_ip 集合
// 仅用于按钮状态显示（注册到资源池 / 更新资源池），不查远程资源池
let registeredClusterIpsSet = new Set();

// 产品名统一规范化显示（hci/HCI → HCI, scp → SCP, ske_business → SKE）
function normalizeProductName(raw) {
    if (!raw) return 'HCI';
    const lower = raw.toLowerCase();
    if (lower.includes('scp')) return 'SCP';
    if (lower.includes('ske')) return 'SKE';
    if (lower.includes('hci')) return 'HCI';
    return raw.toUpperCase();
}

function envSelectionKey(env) {
    return String(env?.env_key || env?.cluster_ip || env?.manage_ip || '');
}

function isAcgProduct() {
    return String(window.PlatformProduct?.current() || 'hci').toLowerCase() === 'acg';
}

function isAcgEnv(env) {
    return normalizeProductName(env?.product) === 'ACG';
}

// 环境列表列配置
const ENV_COLUMNS = [
    { key: 'cluster_ip', label: '环境', width: '150px', sortable: false, filterable: true,
        searchValue: env => [env.cluster_ip, env.manage_ip, env.env_name, env.display_name].filter(Boolean).join(' '),
        getValue: env => env.cluster_ip || (env.env_type === 'SINGLE' ? (env.display_name || env.manage_ip || env.env_name || `单节点 #${env.env_id || '-'}`) : '-'),
        render: (env, val) => env.cluster_ip
            ? `<td><strong>${escapeHtml(env.cluster_ip)}</strong></td>`
            : `<td><strong style="color:var(--c)">${escapeHtml(env.display_name || env.manage_ip || env.env_name || `单节点 #${env.env_id || '-'}`)}</strong></td>`
    },
    { key: 'product',    label: '产品',    width: '85px', sortable: false, filterable: true,
        getValue: env => normalizeProductName(env.product),
        getOptions: data => [...new Set(data.map(e => normalizeProductName(e.product)))].sort()
    },
    { key: 'version',    label: '版本',    width: '115px', sortable: true, filterable: true,
        getValue: env => extractShortVersion(env.version) || env.version || '未知版本',
        getOptions: data => [...new Set(data.map(e => extractShortVersion(e.version) || '未知版本'))].filter(Boolean).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    },
    { key: 'arch',       label: '架构',    width: '80px',  sortable: true, filterable: true },
    { key: 'node_health',label: '节点状态', width: '100px', sortable: true, filterable: true,
        getValue: env => env.node_health || '-'
    },
    { key: 'status',     label: '状态',    width: '95px', sortable: true, filterable: true,
        getValue: env => upgradingEnvironments[env.cluster_ip] ? '升级中' : (env.status || '未知'),
        getOptions: () => ['使用中', '空闲', '异常', '离线', '升级中'],
        filterLabels: { '使用中': '使用中', '空闲': '空闲', '异常': '异常', '离线': '离线', '升级中': '升级中' }
    },
    { key: 'group_info', label: '类型',    width: '95px', sortable: true, filterable: true,
        // ACG 没有硬件库分组，类型是接入时选的固定分类（性能/稳定性/可靠性/其他），
        // 存在 env_info.env_category；HCI/SCP 仍按硬件库 group_info 分组。
        // 列表的「全部类型」下拉取的就是这一列的 getOptions，因此 ACG 下过滤也自动走类型。
        getValue: env => (isAcgEnv(env) || isAcgProduct()
            ? (env.category || '未分类')
            : (env.group_info || '未分组')),
        getOptions: () => [...new Set(envDataCache.map(e => (isAcgEnv(e) || isAcgProduct()
            ? (e.category || '未分类')
            : (e.group_info || '未分组'))))].sort()
    },
    { key: 'user_info',  label: '使用人',  width: '115px', sortable: true, filterable: true },
    { key: 'purpose',    label: '用途',    width: '200px', sortable: false, filterable: true },
    { key: 'monitor',    label: '监控采集', width: '130px', sortable: true, filterable: true,
        // 与监控看板/接入管理同一判据（后端 monitor_node_count），不再看「启用监控」按钮状态
        getValue: env => Number(env.monitor_node_count) > 0 ? '已采集' : '未采集',
        getOptions: () => ['已采集', '未采集']
    },
    { key: 'actions',    label: '操作',    width: '64px', sortable: false, filterable: false, pinned: true }
];

// 表格右上角的关键筛选项（参考控制台样式：只保留常用下拉，列级筛选按钮不再显示）
// 两个视图的工具栏里各放一份「数据源切换 + 该视图的关键筛选」，切到资源池后也能切回本地
const ENV_DS_SLOT_HTML = '<div class="env-ds-slot" data-env-ds></div>';

const ENV_QUICK_FILTER_HTML = `${ENV_DS_SLOT_HTML}<div class="env-quick-filters">
    <select class="env-quick-select" data-quick-key="group_info" aria-label="按类型筛选" onchange="setEnvQuickFilter(\'group_info\', this.value)">
        <option value="">全部类型</option>
    </select>
    <select class="env-quick-select" data-quick-key="arch" aria-label="按架构筛选" onchange="setEnvQuickFilter(\'arch\', this.value)">
        <option value="">全部架构</option>
    </select>
</div>`;

const RESOURCE_POOL_QUICK_FILTER_HTML = `${ENV_DS_SLOT_HTML}<div class="env-quick-filters">
    <select class="env-quick-select" data-quick-key="is_registered" aria-label="按注册状态筛选" onchange="setPoolQuickFilter(\'is_registered\', this.value)">
        <option value="">全部注册状态</option>
    </select>
    <select class="env-quick-select" data-quick-key="remote_status" aria-label="按资源池状态筛选" onchange="setPoolQuickFilter(\'remote_status\', this.value)">
        <option value="">全部资源池状态</option>
    </select>
</div>`;

// 当前生效的表格（按数据源取）
function activeEnvTable() {
    return envDataSource === 'pool'
        ? (resourcePoolDataView && resourcePoolDataView.getListView())
        : (envDataView && envDataView.getListView());
}

// 生成数据源切换按钮（本地环境 / 资源池），写进两个视图工具栏的占位槽
function renderEnvDsToggle() {
    const html = isAcgProduct() ? '' : `<div class="env-segment" role="group" aria-label="数据来源">
        <button aria-pressed="${envDataSource !== 'pool'}" onclick="switchEnvDataSource('local')">本地环境</button>
        <button aria-pressed="${envDataSource === 'pool'}" onclick="switchEnvDataSource('pool')">资源池</button>
    </div>`;
    document.querySelectorAll('[data-env-ds]').forEach(slot => { slot.innerHTML = html; });
}
// 设置环境清单的列筛选（走 SmartTable 的 columnFilters，与服务端统计保持一致）
function setEnvQuickFilter(key, value) {
    const table = envDataView && envDataView.getListView();
    if (!table) return;
    if (value) table.columnFilters[key] = [value];
    else delete table.columnFilters[key];
    table.currentPage = 1;
    table.render();
}

// 资源池清单的列筛选
function setPoolQuickFilter(key, value) {
    const table = resourcePoolDataView && resourcePoolDataView.getListView();
    if (!table) return;
    if (value) table.columnFilters[key] = [value];
    else delete table.columnFilters[key];
    table.currentPage = 1;
    table.render();
}

// 数据变化后允许重建下拉选项（值集合会随数据变化）
function refreshEnvQuickFilterOptions() {
    document.querySelectorAll('.env-quick-select').forEach(el => {
        el.dataset.filled = '';
        while (el.options.length > 1) el.remove(1);
    });
}

// 每次表格重渲染后：刷新数据源切换 + 同步「当前视图」各下拉的选项与选中值
function syncEnvQuickFilters() {
    renderEnvDsToggle();
    const table = activeEnvTable();
    if (!table) return;
    const root = document.getElementById(envDataSource === 'pool' ? 'env-pool-view-container' : 'env-data-view-container');
    if (!root) return;
    root.querySelectorAll('.env-quick-select').forEach(el => {
        const key = el.dataset.quickKey;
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
// 资源池视图列配置（数据源切换为"资源池"时使用）
// 资源对象由后端 /api/resource-pool/list 返回，结构为 { _id, category, descriptor, status, users, ... }
function resourcePoolStatusDisplay(status) {
    const s = (status || 'idle').toLowerCase();
    const map = { idle: '空闲', using: '使用中', busy: '独占' };
    const cls = s === 'idle' ? 'idle' : s === 'using' ? 'running' : 'error';
    return `<span class="st ${cls}">${map[s] || s}</span>`;
}

// 资源池状态取值归一化：未注册（无远端记录）返回空串，其余取 remote_status 小写，缺省 idle
function resourcePoolStatusKey(r) {
    if (!r || !r.is_registered) return '';
    return (r.remote_status || 'idle').toLowerCase();
}


const RESOURCE_POOL_COLUMNS = [
    { key: 'cluster_ip',     label: '集群IP',     width: '140px', sortable: true, filterable: true,
        getValue: r => r.cluster_ip || '-'
    },
    { key: 'local_status',   label: '本地状态',   width: '100px', sortable: true, filterable: true,
        getValue: r => r.local_status || '-',
        tooltip: '本地硬件库 cluster_status（busy=本地有人占用，非资源池状态）'
    },
    { key: 'local_version',  label: '本地版本',   width: '130px', sortable: true, filterable: true,
        getValue: r => r.local_version || '-'
    },
    { key: 'local_user',     label: '本地负责人', width: '120px', sortable: true, filterable: true,
        getValue: r => r.local_user || '-'
    },
    { key: 'is_registered',  label: '注册状态',   width: '100px', sortable: true, filterable: true,
        getValue: r => r.is_registered ? '已注册' : '未注册',
        getOptions: () => ['已注册', '未注册']
    },
    { key: 'product',        label: '产品类型',  width: '100px', sortable: false, filterable: true,
        getValue: r => {
            const p = (r.local_product || r.remote_product || '').toString().toUpperCase();
            if (!p) return '-';
            // 归一化：HCI* / SCP* 等带后缀的统一显示 HCI / SCP
            if (p.startsWith('HCI')) return 'HCI';
            if (p.startsWith('SCP')) return 'SCP';
            return p;
        },
        getOptions: () => ['HCI', 'SCP'],
        tooltip: '该环境对应的产品类型（来自本地 cluster.product 字段）'
    },
    { key: 'remote_version', label: '资源池版本', width: '130px', sortable: true, filterable: true,
        getValue: r => r.remote_version || '-'
    },
    { key: 'remote_status',  label: '资源池状态', width: '100px', sortable: true, filterable: true,
        getValue: r => (r.remote_status || 'idle').toLowerCase(),
        getOptions: () => ['idle', 'using', 'busy']
    },
    { key: 'actions',        label: '操作',       width: '64px', sortable: false, filterable: false, pinned: true }
];

// 监控容量缓存
let monitorCapacity = { used: 0, max: 100, remaining: 100, percent: 0 };

// 当前 env tab（list / storage / hardware / room）
let envCurrentTab = 'list';

// 机房位置 tab 状态（楼层拓扑 + 存储设备）
let envRoomFloor = null;                  // 当前楼层
let envRoomFloorList = [];                 // 所有可用楼层
let envRoomServers = [];                  // 当前楼层所有 server（含 env 关联）
let envRoomStorages = [];                  // 当前楼层所有存储设备
let roomSelection = '';
let roomTopologyRequest = 0;
let envRoomDetailCache = {};               // server_id → hardware detail（点过的缓存）
let envRoomFilter = '稳定性';               // 过滤关键字（env_name 或 env_purpose 命中即高亮）

// 硬件配件 tab 状态（导入环境硬件对比）
let envHwImportedData = [];               // 所有导入环境的硬件汇总数据
let envHwSubTab = 'nic';                  // 当前子 tab（nic/cpu/memory/hba/disk）
let envHwFilter = '';                     // 文本过滤
let envHwLoaded = false;                  // 是否已加载过

// 存储 SmartTable 列定义
const ENV_STORAGE_COLUMNS = [
    { key: 'asset_code',    label: '资产编号',    width: '140px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'storage_type',   label: '类型',       width: '130px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'manage_ip',      label: '管理IP',      width: '130px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'asset_owner',    label: '资产所有者',  width: '120px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'resource_group', label: '资源组',      width: '120px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'location',       label: '位置',        width: '110px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'status',         label: '状态',       width: '100px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'remark',          label: '备注',       width: '200px', sortable: false, filterable: true,  filterType: 'text' }
];
let envStorageSmartTable = null;
let envStorageData = [];

// 正在升级的环境列表 { clusterIp: { recordId, status } }
let upgradingEnvironments = {};
let upgradingPollInterval = null;

// 生成分组维度选择 HTML（分组视图下替换 SmartTable 筛选栏）
// 当前勾选的分组维度（独立于 DOM 状态，避免重绘丢失）
// 分组维度筛选值：{ dimensionKey: [selectedValues] }
// 分组维度 MultiSelectFilter 实例：{ dimensionKey: MultiSelectFilter }


// ==================== 初始化 ====================
function initEnvironmentsPage() {
    envOpsInit();
    syncAcgProductUi();
    if (isAcgProduct()) envDataSource = 'local';
    const linkedIp = getPageParams('environments').envIp;
    envLinkedIp = typeof linkedIp === 'string' ? linkedIp.trim() : '';
    if (envLinkedIp) {
        envDataSource = 'local';
        switchEnvTab('list');
    }
    const drawer = document.getElementById('env-detail-drawer');
    if (drawer && !drawer.oncancel) {
        drawer.oncancel = event => { event.preventDefault(); closeEnvDrawer(); };
        drawer.onclick = event => { if (event.target === drawer) closeEnvDrawer(); };
    }
    // 恢复数据源选择（容器显隐 + 加载对应数据源）
    const localContainer = document.getElementById('env-data-view-container');
    const poolContainer = document.getElementById('env-pool-view-container');
    if (envDataSource === 'pool') {
        if (localContainer) localContainer.style.display = 'none';
        if (poolContainer) poolContainer.style.display = '';
        loadResourcePoolData();
    } else {
        if (localContainer) localContainer.style.display = '';
        if (poolContainer) poolContainer.style.display = 'none';
        loadEnvData();
    }
    // 每 10 秒轮询升级状态，确保多用户看到一致状态
    upgradingPollInterval = setInterval(loadUpgradingEnvironments, 10000);
}

function syncAcgProductUi() {
    const acg = isAcgProduct();
    const show = (id, visible) => {
        const el = document.getElementById(id);
        if (el) el.hidden = !visible;
    };
    // ACG 不走硬件库：隐藏导入/同步/环境配置，改为 SSH 接入。
    show('env-import-btn', !acg);
    show('env-acg-onboard-btn', acg);
    show('env-sync-info-btn', !acg);
    show('env-config-btn', !acg);
    document.querySelectorAll('.env-tab-btn').forEach(btn => {
        if (btn.dataset.envTab !== 'list') btn.hidden = acg;
    });
}

function acgField(id) {
    return document.getElementById(id);
}

function acgValue(id) {
    return String(acgField(id)?.value || '').trim();
}

function setAcgResult(message, state) {
    const box = document.getElementById('acg-onboard-result');
    if (!box) return;
    box.textContent = message || '';
    if (state) box.dataset.state = state;
    else delete box.dataset.state;
}

function setAcgRequired(required) {
    ['acg-collect-password', 'acg-password'].forEach(id => {
        const el = acgField(id);
        if (!el) return;
        el.required = required;
        el.placeholder = required ? '' : '留空则不修改';
    });
}

function openAcgOnboardModal() {
    if (!isAcgProduct()) {
        showToast('SSH 接入仅在 ACG 产品下可用', 'info');
        return;
    }
    const dialog = document.getElementById('acg-onboard-dialog');
    if (!dialog) return;
    document.getElementById('acg-onboard-form')?.reset();
    acgField('acg-form-mode').value = 'create';
    acgField('acg-form-env-key').value = '';
    acgField('acg-env-type').value = 'CLUSTER';
    acgField('acg-ssh-port').value = '22';
    acgField('acg-ssh-user').value = 'root';
    acgField('acg-username').value = 'admin';
    acgField('acg-front-password').value = 'Admin@123';
    acgField('acg-cluster-ip').readOnly = false;
    acgField('acg-env-key').readOnly = false;
    acgField('acg-env-type').disabled = false;
    setAcgRequired(true);
    document.getElementById('acg-onboard-title').textContent = 'SSH 接入 ACG 环境';
    document.getElementById('acg-onboard-subtitle').textContent = '通过 SSH 采集环境信息，接入后自动探活。';
    document.getElementById('acg-onboard-hint').textContent = '接入后将校验 SSH 凭据并采集架构、版本与节点信息。';
    document.getElementById('acg-onboard-submit').textContent = '接入并探活';
    setAcgResult('');
    dialog.showModal();
}

function closeAcgOnboardModal() {
    document.getElementById('acg-onboard-dialog')?.close();
}

function openAcgEditModal(envKey) {
    const env = envDataCache.find(item => item.env_key === envKey);
    if (!env) {
        showToast('当前产品下找不到该环境', 'info');
        return;
    }
    const dialog = document.getElementById('acg-onboard-dialog');
    if (!dialog) return;
    document.getElementById('acg-onboard-form')?.reset();
    acgField('acg-form-mode').value = 'edit';
    acgField('acg-form-env-key').value = env.env_key || '';
    acgField('acg-cluster-ip').value = env.cluster_ip || '';
    acgField('acg-cluster-ip').readOnly = true;
    acgField('acg-env-key').value = env.env_key || '';
    acgField('acg-env-key').readOnly = true;
    acgField('acg-env-type').value = env.env_type === 'SINGLE' ? 'SINGLE' : 'CLUSTER';
    acgField('acg-env-type').disabled = true;
    acgField('acg-ssh-port').value = String(env.ssh_port || 22);
    acgField('acg-ssh-user').value = env.ssh_user || 'root';
    acgField('acg-username').value = env.acg_username || 'admin';
    // 已登记的 SSH / XASSOS 口令直接回填（2026-11-26 按用户要求不隐藏）；
    // 清空后保存仍表示「不修改」，后端只在有值时才更新口令列
    acgField('acg-collect-password').value = env.collect_password || '';
    acgField('acg-password').value = env.acg_password || '';
    acgField('acg-front-password').value = env.front_password || 'Admin@123';
    acgField('acg-product-version').value = env.version && env.version !== '-' ? env.version : '';
    acgField('acg-env-category').value = env.category || '';
    acgField('acg-env-usage').value = env.purpose || '';
    acgField('acg-env-user').value = env.user_info || '';
    acgField('acg-maintainer').value = env.maintainer || '';
    acgField('acg-log-server-ip').value = env.log_server_ip || '';
    setAcgRequired(false);
    document.getElementById('acg-onboard-title').textContent = '编辑 ACG 环境';
    document.getElementById('acg-onboard-subtitle').textContent = env.env_key || env.cluster_ip || '';
    document.getElementById('acg-onboard-hint').textContent = '密码已填入当前登记值；清空后保存表示不修改，可重新探活。';
    document.getElementById('acg-onboard-submit').textContent = '保存并探活';
    setAcgResult('');
    dialog.showModal();
}

async function submitAcgOnboard() {
    const mode = acgValue('acg-form-mode') || 'create';
    const button = document.getElementById('acg-onboard-submit');
    const payload = {
        cluster_ip: acgValue('acg-cluster-ip'),
        env_type: acgValue('acg-env-type') || 'CLUSTER',
        ssh_port: Number(acgValue('acg-ssh-port') || 22),
        ssh_user: acgValue('acg-ssh-user') || 'root',
        collect_password: acgValue('acg-collect-password'),
        acg_username: acgValue('acg-username') || 'admin',
        acg_password: acgValue('acg-password'),
        front_password: acgValue('acg-front-password'),
        product_version: acgValue('acg-product-version'),
        env_category: acgValue('acg-env-category'),
        env_usage: acgValue('acg-env-usage'),
        env_user: acgValue('acg-env-user'),
        maintainer: acgValue('acg-maintainer'),
        log_server_ip: acgValue('acg-log-server-ip'),
    };
    if (!payload.cluster_ip) return setAcgResult('请填写集群 IP', 'error');
    if (mode === 'create') {
        payload.env_key = acgValue('acg-env-key');
        if (!payload.collect_password) return setAcgResult('请填写 SSH 密码', 'error');
        if (!payload.acg_password) return setAcgResult('请填写 XASSOS 密码', 'error');
    } else {
        payload.probe = true;
    }
    if (button) { button.disabled = true; button.textContent = '处理中…'; }
    setAcgResult('正在接入并探活，请稍候…');
    try {
        const envKey = acgValue('acg-form-env-key');
        const url = mode === 'create'
            ? `${API_BASE}/api/environments/acg`
            : `${API_BASE}/api/environments/acg/${encodeURIComponent(envKey)}`;
        const res = await fetch(url, {
            method: mode === 'create' ? 'POST' : 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
        const probe = data.probe;
        const probeText = probe
            ? (probe.online ? `探活成功：${probe.arch || '-'} · ${probe.node_count ?? 0} 个节点` : `已接入但探活失败：${probe.probe_error || '未知原因'}`)
            : '已保存';
        setAcgResult(probeText, probe?.online === false ? 'warning' : 'success');
        showToast(mode === 'create' ? `ACG 环境 ${data.env_key || envKey} 已接入` : 'ACG 环境已更新', probe?.online === false ? 'warning' : 'success');
        closeEnvDrawer(false);
        await loadEnvData();
        setTimeout(closeAcgOnboardModal, 600);
    } catch (err) {
        setAcgResult('操作失败：' + err.message, 'error');
    } finally {
        if (button) {
            button.disabled = false;
            button.textContent = mode === 'create' ? '接入并探活' : '保存并探活';
        }
    }
}

async function probeAcgEnv(envKey) {
    if (!envKey) return;
    showToast('正在探活…', 'info');
    try {
        const res = await fetch(`${API_BASE}/api/environments/acg/probe`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ env_key: envKey }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) throw new Error(data.error || `HTTP ${res.status}`);
        const item = Array.isArray(data.data) ? data.data[0] : null;
        if (!item) throw new Error('未返回探活结果');
        showToast(item.online ? `探活成功：${item.arch || '-'} · ${item.node_count ?? 0} 个节点` : `探活失败：${item.probe_error || '未知原因'}`, item.online ? 'success' : 'error');
        await loadEnvData();
    } catch (err) {
        showToast('探活失败：' + err.message, 'error');
    }
}

function destroyEnvironmentsPage() {
    envLinkedIp = '';
    closeEnvDrawer(false);
    document.getElementById('room-device-detail')?.close();
    roomTopologyRequest++;
    if (upgradingPollInterval) {
        clearInterval(upgradingPollInterval);
        upgradingPollInterval = null;
    }
    // 清升级日志轮询（用户切走时升级弹窗可能仍在后台跑）
    if (upgradeLogInterval) {
        clearInterval(upgradeLogInterval);
        upgradeLogInterval = null;
    }
    // 清所有 GC 轮询（按 clusterIp 注册的 setInterval，可能多个并存）
    Object.keys(_gcPollMap).forEach(ip => {
        clearInterval(_gcPollMap[ip]);
        delete _gcPollMap[ip];
    });
    // 关掉挂着的 SSE / EventSource（runVmPrecheck 创建的）
    if (_activeEventSources) {
        _activeEventSources.forEach(es => { try { es.close(); } catch (e) {} });
        _activeEventSources.clear();
    }
}

function refreshEnvironmentsPage() {
    loadEnvData();
}

// ==================== 环境 Tab 切换 ====================
function switchEnvTab(tab) {
    if (tab !== 'list') closeEnvDrawer(false);
    envCurrentTab = tab;
    document.querySelectorAll('.env-tab-btn').forEach(btn => {
        const selected = btn.dataset.envTab === tab;
        btn.classList.toggle('active', selected);
        if (selected) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
    });
    document.getElementById('env-tab-list').style.display = tab === 'list' ? '' : 'none';
    document.getElementById('env-tab-storage').style.display = tab === 'storage' ? '' : 'none';
    document.getElementById('env-tab-hardware').style.display = tab === 'hardware' ? '' : 'none';
    document.getElementById('env-tab-room').style.display = tab === 'room' ? '' : 'none';
    if (tab === 'storage') {
        renderEnvStorageTab();
    } else if (tab === 'hardware') {
        renderEnvHardwareTab();
    } else if (tab === 'room') {
        renderEnvRoomTab();
    }
}

async function renderEnvStorageTab() {
    const container = document.getElementById('env-storage-container');
    if (!container) return;
    container.innerHTML = '<div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载存储数据..."></dfx-state></div>';

    try {
        const res = await fetch(`${API_BASE}/api/ops/storage`);
        const result = await res.json();
        // 接口 500 时 result.data 为 undefined，原来会被当成“暂无存储数据”，
        // 把后端故障显示成空列表；这里先看状态码
        if (!res.ok) {
            container.innerHTML = `<div class="empty" style="padding:40px;text-align:center">存储数据加载失败：${escapeHtml(result.error || ('HTTP ' + res.status))}</div>`;
            envStorageSmartTable = null;
            return;
        }
        envStorageData = result.data || [];

        if (envStorageData.length === 0) {
            container.innerHTML = '<div class="empty" style="padding:40px;text-align:center"><dfx-state data-kind="empty" data-label="暂无存储数据"></dfx-state></div>';
            envStorageSmartTable = null;
            return;
        }

        const statusColor = {
            'ONLINE': 'var(--g)', 'OFFLINE': 'var(--t2)',
            'MAINTENANCE': 'var(--y)', 'RETIRED': 'var(--r)'
        };

        envStorageSmartTable = new SmartTable({
            containerId: 'env-storage-container',
            columns: ENV_STORAGE_COLUMNS.map(col => ({
                key: col.key,
                label: col.label,
                width: col.width,
                sortable: col.sortable,
                filterable: col.filterable,
                filterType: col.filterType || 'text',
                getValue: (row) => row[col.key] ?? '',
                getOptions: col.filterable && col.filterType === 'select'
                    ? (allData) => [...new Set(allData.map(r => r[col.key]).filter(v => v !== null && v !== undefined && v !== ''))].sort()
                    : undefined
            })),
            data: envStorageData,
            pageSize: 50,
            pinnedColumns: ['asset_code'],
            storageKey: 'env_storage_visible_columns',
            showIndex: false,
            renderCell: (row, col) => {
                if (col.key === 'status') {
                    const s = row.status || '-';
                    const color = statusColor[s] || 'var(--t2)';
                    return `<td><span style="color:${color}">${escHtml(s)}</span></td>`;
                }
                if (col.key === 'storage_type') {
                    const t = row.storage_type || '-';
                    const color = t === 'EDS' ? 'var(--c)' : t === 'HUAWEI_STORAGE' ? '#4f8fcf' : 'var(--t2)';
                    return `<td><span style="color:${color}">${escHtml(t)}</span></td>`;
                }
                return `<td>${escHtml(String(row[col.key] ?? '-'))}</td>`;
            }
        });
        envStorageSmartTable.render();
    } catch (error) {
        container.innerHTML = `<div class="empty" style="padding:40px;text-align:center;color:var(--r)">加载失败: ${error.message}</div>`;
    }
}

function goMonitorProcesses(clusterIp, isEdit) {
    switchPage('monitor-processes', { clusterIp, isEnable: !isEdit });
}

// ==================== 机房位置 Tab ====================
// ==================== 运维动作状态跟踪 ====================
// 存储垃圾处理 / 部署日志服务器 / 注册资源池都是耗时动作：触发后必须能看到
// 「进行中 / 已完成 / 失败」，且关闭弹窗、刷新页面后仍可查。
// 状态存 localStorage，在环境清单顶部统一展示，点击可查看详情或重新打开进度。
const ENV_OPS_STATE_KEY = 'env_ops_tasks_v1';
const ENV_OPS_KEEP = 12;
let envOpsTasks = [];
let envOpsTimer = null;

// 运维动作按产品隔离：记录归属产品，状态条只显示当前产品的动作
function envOpsProduct() {
    return String(window.PlatformProduct && window.PlatformProduct.current ? window.PlatformProduct.current() : 'hci').toLowerCase();
}

function envOpsLabel(kind) {
    return kind === 'gc' ? '存储垃圾处理'
        : kind === 'log_server' ? '部署日志服务器'
        : kind === 'rp_register' ? '注册资源池'
        : kind;
}

function envOpsLoad() {
    try {
        const raw = localStorage.getItem(ENV_OPS_STATE_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        envOpsTasks = Array.isArray(parsed) ? parsed : [];
    } catch { envOpsTasks = []; }
    // 旧版本记录没有产品归属，直接丢弃，避免一个产品的动作出现在另一个产品下
    const beforeCount = envOpsTasks.length;
    envOpsTasks = envOpsTasks.filter(t => t && t.product);
    if (envOpsTasks.length !== beforeCount) envOpsSave();
    // 刷新后仍处于「进行中」但没有后端任务号的，结果已无从得知，标记为中断
    let changed = false;
    const now = Date.now();
    envOpsTasks.forEach(t => {
        if (t.status === 'running' && !t.taskId && now - (t.startedAt || 0) > 10 * 60 * 1000) {
            t.status = 'failed';
            t.message = '页面刷新或连接中断，执行结果未知，请到环境上核对';
            t.finishedAt = now;
            changed = true;
        }
    });
    if (changed) envOpsSave();
}

function envOpsSave() {
    try { localStorage.setItem(ENV_OPS_STATE_KEY, JSON.stringify(envOpsTasks.slice(0, ENV_OPS_KEEP))); } catch {}
}

function envOpsStart(kind, target, extra) {
    const task = {
        id: 'op-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        kind,
        label: envOpsLabel(kind),
        product: envOpsProduct(),
        target: target || '-',
        status: 'running',
        message: '已下发，等待执行',
        done: 0,
        total: (extra && extra.total) || 0,
        taskId: (extra && extra.taskId) || null,
        items: (extra && extra.items) || null,
        startedAt: Date.now(),
        finishedAt: null,
    };
    envOpsTasks.unshift(task);
    envOpsTasks = envOpsTasks.slice(0, ENV_OPS_KEEP);
    envOpsSave();
    envOpsRender();
    return task.id;
}


function envOpsFinish(id, status, message) {
    const task = envOpsTasks.find(t => t.id === id);
    if (!task) return;
    task.status = status;
    task.message = message || (status === 'success' ? '已完成' : '执行失败');
    task.finishedAt = Date.now();
    envOpsSave();
    envOpsRender();
    showToast(task.label + (status === 'success' ? '完成：' : '失败：') + task.message, status === 'success' ? 'success' : 'error');
}

function envOpsElapsed(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    const s = Math.floor(ms / 1000);
    if (s < 60) return s + 's';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm' + (s % 60) + 's';
    return Math.floor(m / 60) + 'h' + (m % 60) + 'm';
}

// GC 轮询结果同步到跟踪记录（进度与收尾都在这里）
function envOpsSyncGc(clusterIp, task) {
    const rec = envOpsTasks.find(t => t.kind === 'gc' && t.target === clusterIp && t.status === 'running');
    if (!rec) return;
    const items = (task && task.items) || [];
    if (items.length) {
        rec.total = items.length;
        rec.done = items.filter(i => i.step === 'done' || i.step === 'error').length;
        const running = items.find(i => i.step !== 'done' && i.step !== 'error');
        if (running && running.message) rec.message = running.message;
    }
    if (task && task.done) {
        const failed = items.filter(i => i.step === 'error').length;
        const sum = task.summary || {};
        const text = failed
            ? '完成，' + failed + ' 个存储处理失败'
            : (sum.cleaned > 0 ? '清理 ' + sum.cleaned + ' 个文件，释放 ' + (sum.freedMB || 0) + ' MB' : '未发现垃圾文件');
        envOpsFinish(rec.id, failed ? 'failed' : 'success', text);
        return;
    }
    envOpsSave();
    envOpsRender();
}

function envOpsEnsureBar() {
    if (document.getElementById('env-ops-bar')) return;
    const anchor = document.getElementById('env-data-view-container');
    if (!anchor || !anchor.parentElement) return;
    anchor.insertAdjacentHTML('beforebegin', '<div id="env-ops-bar" class="env-ops-bar" hidden></div>');
}

function envOpsRender() {
    const bar = document.getElementById('env-ops-bar');
    if (!bar) return;
    const product = envOpsProduct();
    const mine = envOpsTasks.filter(t => (t.product || '') === product);
    const shown = mine.slice(0, 6);
    bar.hidden = shown.length === 0;
    if (!shown.length) { bar.innerHTML = ''; return; }
    const chips = shown.map(t => {
        const running = t.status === 'running';
        const progress = t.total > 0 ? ' ' + t.done + '/' + t.total : '';
        const suffix = running
            ? envOpsElapsed(Date.now() - (t.startedAt || Date.now()))
            : (t.status === 'success' ? '完成' : '失败');
        const title = t.label + ' · ' + t.target + ' · ' + (t.message || '') +
            (t.finishedAt ? '（' + new Date(t.finishedAt).toLocaleTimeString('zh-CN', { hour12: false }) + '）' : '');
        return '<button type="button" class="env-ops-chip ' + (running ? 'running' : t.status) + '"' +
            ' onclick="envOpsOpen(\'' + t.id + '\')" title="' + escapeHtml(title) + '">' +
            '<span class="env-ops-dot"></span>' + escapeHtml(t.label) + ' ' + escapeHtml(t.target) + progress +
            ' <span class="env-ops-state">' + suffix + '</span></button>';
    }).join('');
    const hasFinished = mine.some(t => t.status !== 'running');
    bar.innerHTML = '<span class="env-ops-title">运维动作</span>' + chips +
        (hasFinished ? '<button type="button" class="env-ops-clear" onclick="envOpsClearFinished()">清除已完成</button>' : '');
}

function envOpsOpen(id) {
    const t = envOpsTasks.find(x => x.id === id);
    if (!t) return;
    // GC 有后端任务号：直接重开进度弹窗，继续轮询
    if (t.kind === 'gc' && t.taskId) {
        _renderGcProgressPhase(t.target, t.taskId, t.items || []);
        return;
    }
    alert(t.label + '\n目标：' + t.target + '\n状态：' + (t.status === 'running' ? '进行中' : t.status === 'success' ? '已完成' : '失败') +
        '\n时间：' + new Date(t.startedAt || Date.now()).toLocaleString('zh-CN') +
        (t.finishedAt ? ' ~ ' + new Date(t.finishedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '') +
        '\n\n' + (t.message || ''));
}

function envOpsClearFinished() {
    const product = envOpsProduct();
    envOpsTasks = envOpsTasks.filter(t => t.status === 'running' || (t.product || '') !== product);
    envOpsSave();
    envOpsRender();
}

function envOpsInit() {
    envOpsEnsureBar();
    envOpsLoad();
    // 刷新后恢复 GC 的后台轮询，保证状态能继续更新
    const product0 = envOpsProduct();
    envOpsTasks.filter(t => (t.product || '') === product0 && t.kind === 'gc' && t.status === 'running' && t.taskId)
        .forEach(t => { if (!_gcPollMap[t.target]) _startGcPoll(t.target, t.taskId); });
    envOpsRender();
    if (envOpsTimer) clearInterval(envOpsTimer);
    // 有进行中的动作时每秒刷新耗时
    envOpsTimer = setInterval(() => {
        if (envOpsTasks.some(t => t.status === 'running')) envOpsRender();
    }, 1000);
}

async function renderEnvRoomTab() {
    const container = document.getElementById('env-tab-room');
    if (!container) return;
    container.innerHTML = `
        <div class="hardware-tab-wrap">
            <div class="hardware-floor-switcher">
                <span class="floor-label">楼层</span>
                <div class="floor-tabs" id="room-floor-tabs"></div>
                <div class="hardware-filter">
                    <input type="text" id="room-filter-input" value="${escapeHtml(envRoomFilter)}" placeholder="按用途/环境名键入关键字，匹配的机架高亮" />
                    <button class="filter-clear" id="room-filter-clear" title="清空" aria-label="清空"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
                </div>
                <div class="hardware-legend">
                    <span class="legend-item"><span class="legend-dot up"></span>节点正常</span>
                    <span class="legend-item"><span class="legend-dot down"></span>节点异常</span>
                    <span class="legend-item"><span class="legend-dot storage"></span>存储设备</span>
                    <span class="legend-item"><span class="legend-dot"></span>未关联节点</span>
                </div>
            </div>
            <div class="rack-area" id="room-rack-area" aria-label="机架分布" aria-live="polite">
                <div class="hardware-loading">加载中...</div>
            </div>
            <dialog id="room-device-detail" aria-labelledby="room-device-title">
                <header class="room-dialog-head">
                    <h2 id="room-device-title">设备详情</h2>
                    <form method="dialog"><button class="btn btn-secondary" type="submit">关闭</button></form>
                </header>
                <div id="room-detail-panel"></div>
            </dialog>
        </div>
    `;

    container.querySelector('#room-rack-area').addEventListener('click', event => {
        const button = event.target.closest('button[data-device-id]');
        if (!button) return;
        const id = Number(button.dataset.deviceId);
        if (button.dataset.deviceType === 'server') void selectRoomServer(id);
        else selectRoomStorage(id);
    });

    // 绑定过滤输入（防抖 300ms，避免连续按键全量重渲染机架网格）
    const filterInput = document.getElementById('room-filter-input');
    const onFilterInput = debounce(() => {
        envRoomFilter = filterInput.value.trim();
        updateRoomFilterClearBtn();
        renderRackGrid();
    }, 300);
    filterInput.addEventListener('input', onFilterInput);
    document.getElementById('room-filter-clear').addEventListener('click', () => {
        envRoomFilter = '';
        filterInput.value = '';
        updateRoomFilterClearBtn();
        renderRackGrid();
    });
    updateRoomFilterClearBtn();

    // 加载楼层列表
    try {
        const resp = await fetch(`${API_BASE}/api/hardware/floors`);
        const result = await resp.json();
        if (!resp.ok) throw new Error(result.error || '楼层数据不可用');
        envRoomFloorList = (result.data || []).map(Number).filter(Number.isSafeInteger);
        if (envRoomFloorList.length === 0) {
            document.getElementById('room-floor-tabs').innerHTML = '<span class="floor-empty">无楼层信息</span>';
            document.getElementById('room-rack-area').innerHTML = '<div class="hardware-empty">硬件库中无楼层位置数据</div>';
            return;
        }
        // 默认第一个楼层
        if (envRoomFloor === null || !envRoomFloorList.includes(envRoomFloor)) {
            envRoomFloor = envRoomFloorList[0];
        }
        renderFloorTabs();
        await loadFloorTopology();
    } catch (e) {
        document.getElementById('room-rack-area').innerHTML = `<div class="hardware-empty">加载楼层失败: ${escapeHtml(e.message)}</div>`;
    }
}

// 保留各楼层拓扑用于实时重算关键字命中数。
function updateRoomFilterClearBtn() {
    const btn = document.getElementById('room-filter-clear');
    if (!btn) return;
    btn.style.display = envRoomFilter ? '' : 'none';
}

function matchesRoomFilter(s) {
    if (!envRoomFilter) return false;
    const kw = envRoomFilter.toLowerCase();
    const name = (s.env_name || '').toLowerCase();
    const purpose = (s.env_purpose || '').toLowerCase();
    return name.includes(kw) || purpose.includes(kw);
}

function renderFloorTabs() {
    const tabsEl = document.getElementById('room-floor-tabs');
    if (!tabsEl) return;
    tabsEl.innerHTML = envRoomFloorList.map(f => `
        <button class="floor-tab-btn ${f === envRoomFloor ? 'active' : ''}" aria-pressed="${f === envRoomFloor}"
                onclick="switchRoomFloor(${f})">${f}F</button>
    `).join('');
}

async function switchRoomFloor(floor) {
    if (floor === envRoomFloor) return;
    envRoomFloor = floor;
    roomSelection = '';
    document.getElementById('room-device-detail')?.close();
    renderFloorTabs();
    await loadFloorTopology();
}

async function loadFloorTopology() {
    const areaEl = document.getElementById('room-rack-area');
    if (!areaEl) return;
    const request = ++roomTopologyRequest;
    const floor = encodeURIComponent(envRoomFloor);
    areaEl.innerHTML = '<div class="hardware-loading">加载拓扑...</div>';
    try {
        // 同时拉 server + storage
        const [serverResp, storageResp] = await Promise.all([
            fetch(`${API_BASE}/api/hardware/topology/${floor}`),
            fetch(`${API_BASE}/api/hardware/storage-topology/${floor}`)
        ]);
        const [serverResult, storageResult] = await Promise.all([serverResp.json(), storageResp.json()]);
        if (request !== roomTopologyRequest) return;
        if (!serverResp.ok) throw new Error(serverResult.error || '主机数据不可用');
        if (!storageResp.ok) throw new Error(storageResult.error || '存储数据不可用');
        envRoomServers = serverResult.data || [];
            envRoomStorages = storageResult.data || [];
        renderRackGrid();
    } catch (e) {
        if (request !== roomTopologyRequest) return;
        areaEl.innerHTML = `<div class="hardware-empty">加载失败: ${escapeHtml(e.message)}</div>`;
    }
}

function renderRackGrid() {
    const areaEl = document.getElementById('room-rack-area');
    if (!areaEl) return;
    // 按列分组，每列下按机架号分组。
    const colMap = Object.create(null);
    const addToColMap = (item, type) => {
        const col = item.rack_column || '?';
        if (!colMap[col]) colMap[col] = Object.create(null);
        const rackNo = item.rack_number || 0;
        if (!colMap[col][rackNo]) colMap[col][rackNo] = [];
        colMap[col][rackNo].push({ ...item, _type: type });
    };
    envRoomServers.forEach(s => addToColMap(s, 'server'));
    envRoomStorages.forEach(s => addToColMap(s, 'storage'));

    const cols = Object.keys(colMap).sort();
    if (cols.length === 0) {
        areaEl.innerHTML = `<div class="hardware-empty">${envRoomFloor}F 暂无主机或存储设备</div>`;
        return;
    }

    areaEl.innerHTML = `
        <div class="rack-grid">
            ${cols.map(col => {
                const rackNos = Object.keys(colMap[col]).map(Number).sort((a,b)=>a-b);
                return `
                    <div class="rack-column" data-col="${escapeHtml(col)}">
                        <h3 class="rack-column-header">${escapeHtml(col)} 列</h3>
                        <div class="rack-column-body">
                            ${rackNos.map(rn => {
                                const items = colMap[col][rn].sort((a,b) => (a.manage_ip||'').localeCompare(b.manage_ip||''));
                                return `
                                    <div class="rack-unit" data-rack="${rn}">
                                        <div class="rack-unit-label"><strong>机架 ${String(rn).padStart(2,'0')}</strong><span>${items.length} 台设备</span></div>
                                        <div class="rack-unit-servers">
                                            ${items.map(item => item._type === 'storage' ? renderStorageCell(item) : renderServerCell(item)).join('')}
                                        </div>
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                `;
            }).join('')}
        </div>
    `;
}

function renderServerCell(s) {
    const isUp = s.is_healthy;
    const statusCls = !s.node_id ? 'no-node' : (isUp === false ? 'down' : 'up');
    const isFiltered = matchesRoomFilter(s);
    const envTag = s.env_name ? `<span class="server-env" title="${escapeHtml(s.env_name)}">${escapeHtml(s.env_name)}</span>` : '';
    const purposeTag = s.env_purpose ? `<span class="server-purpose" title="${escapeHtml(s.env_purpose)}">${escapeHtml(s.env_purpose)}</span>` : '';
    const ipDisplay = s.manage_ip || s.esn || '-';
    return `
        <button type="button" class="server-cell ${statusCls} ${isFiltered ? 'filtered' : ''}"
             data-device-type="server" data-device-id="${Number(s.server_id)}" aria-pressed="${roomSelection === 'server:' + s.server_id}"
             title="${escapeHtml(ipDisplay)} · ${escapeHtml(s.model || '-')}">
            <span class="server-cell-ip">${escapeHtml(ipDisplay)}</span>
            ${envTag}
            ${purposeTag}
            <span class="server-cell-dot" aria-label="${statusCls === 'up' ? '正常' : statusCls === 'down' ? '异常' : '未关联节点'}"></span>
        </button>
    `;
}

function renderStorageCell(s) {
    const isUp = s.status !== 'OFFLINE' && s.status !== 'RETIRED';
    const statusCls = isUp ? 'up' : 'down';
    const storageTypeTag = s.storage_type ? `<span class="server-purpose" title="${escapeHtml(s.storage_type)}">${escapeHtml(s.storage_type)}</span>` : '';
    const ipDisplay = s.manage_ip || s.asset_code || '-';
    return `
        <button type="button" class="server-cell storage ${statusCls}"
             data-device-type="storage" data-device-id="${Number(s.id)}" aria-pressed="${roomSelection === 'storage:' + s.id}"
             title="${escapeHtml(ipDisplay)} · ${escapeHtml(s.storage_type || '-')}${s.asset_code ? ' · ' + escapeHtml(s.asset_code) : ''}">
            <span class="server-cell-ip">${escapeHtml(ipDisplay)}</span>
            <span class="server-env">存储 ${escapeHtml(s.asset_code || '')}</span>
            ${storageTypeTag}
            <span class="server-cell-dot" aria-label="${statusCls === 'up' ? '正常' : statusCls === 'down' ? '异常' : '未关联节点'}"></span>
        </button>
    `;
}

function showRoomDevice(type, id) {
    const dialog = document.getElementById('room-device-detail');
    const panel = document.getElementById('room-detail-panel');
    if (!dialog || !panel) return null;
    roomSelection = type + ':' + id;
    document.querySelectorAll('#room-rack-area .server-cell').forEach(cell => {
        cell.setAttribute('aria-pressed', String(cell.dataset.deviceType + ':' + cell.dataset.deviceId === roomSelection));
    });
    if (!dialog.open) dialog.showModal();
    return panel;
}

async function selectRoomServer(serverId) {
    const panelEl = showRoomDevice('server', serverId);
    if (!panelEl) return;
    panelEl.innerHTML = '<div class="hardware-loading">加载硬件详情...</div>';
    const cached = envRoomDetailCache[serverId];
    if (cached) {
        renderHardwareDetailPanel(cached, panelEl);
        return;
    }
    try {
        const resp = await fetch(`${API_BASE}/api/hardware/server/${serverId}`);
        const result = await resp.json();
        if (!resp.ok || result.error) throw new Error(result.error || '硬件详情不可用');
        if (roomSelection !== 'server:' + serverId) return;
        envRoomDetailCache[serverId] = result.data;
        renderHardwareDetailPanel(result.data, panelEl);
    } catch (e) {
        if (roomSelection === 'server:' + serverId) {
            panelEl.innerHTML = `<div class="hardware-empty">加载失败: ${escapeHtml(e.message)}</div>`;
        }
    }
}

function selectRoomStorage(storageId) {
    const s = envRoomStorages.find(x => Number(x.id) === storageId);
    if (!s) return;
    const panelEl = showRoomDevice('storage', storageId);
    if (!panelEl) return;
    const statusColor = s.status === 'ONLINE' ? 'var(--g)' : (s.status === 'OFFLINE' ? 'var(--t2)' : 'var(--y)');
    panelEl.innerHTML = `
        <div class="hd-head">
            <div class="hd-head-title">存储设备 ${escapeHtml(s.asset_code || '')}</div>
            <div class="hd-head-tags">
                <span class="hd-tag" style="color:${statusColor}">${escapeHtml(s.status || '-')}</span>
                <span class="hd-tag">${escapeHtml(s.storage_type || '-')}</span>
                <span class="hd-tag">${escapeHtml(s.manage_ip || '-')}</span>
                <span class="hd-tag">位置 ${s.floor || '-'}F-${escapeHtml(s.rack_column || '-')}列-${s.rack_number || '-'}</span>
                ${s.asset_owner ? `<span class="hd-tag">所有者 ${escapeHtml(s.asset_owner)}</span>` : ''}
                ${s.resource_group ? `<span class="hd-tag">资源组 ${escapeHtml(s.resource_group)}</span>` : ''}
            </div>
        </div>
        ${s.remark ? `<div class="hd-section"><div class="hd-section-title">备注</div><div>${escapeHtml(s.remark)}</div></div>` : ''}
    `;
}

// 网卡型号有时包含无法解码的硬件字段，只展示可读的型号或厂商名。
function cleanNicText(value) {
    if (typeof value !== 'string' || /[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u.test(value)) return '';
    const text = value.trim().replace(/\s+/gu, ' ');
    return /^(?:[-—]+|n\/?a|unknown|null)$/iu.test(text) ? '' : text;
}

function nicModelLabel(nic) {
    const model = cleanNicText(nic.model);
    if (model) return model;
    const vendor = cleanNicText(nic.vendor);
    return vendor ? vendor + '（型号未识别）' : '型号未识别';
}

// 格式化网卡速率：1000→1Gb/s, 10000→10Gb/s, 25000→25Gb/s, "10Gbps"→原样
function formatNicSpeed(speed) {
    if (!speed) return '-';
    const s = String(speed).trim();
    if (/\D/.test(s)) return s; // 已经带单位
    const n = parseInt(s, 10);
    if (isNaN(n)) return s;
    if (n >= 25000) return (n / 1000) + 'Gb/s';
    if (n >= 1000) return (n / 1000) + 'Gb/s';
    return n + 'Mb/s';
}

function renderHardwareDetailPanel(d, panelEl) {
    if (!d) {
        panelEl.innerHTML = '<div class="hardware-empty">无硬件数据</div>';
        return;
    }
    const s = d.server || {};
    const n = d.node || {};
    const nics = d.nics || [];
    const hbas = d.hbas || [];
    const cpus = d.cpus || [];
    const mems = d.mems || [];
    const disks = d.disks || [];

    // 网卡分类：按速率（10G/25G/1G/HBA 其他）
    // max_speed 可能是 "1000"(Mbps) / "10Gbps" / "25 Gbps" / "25000Mb/s" 等格式
    const nicSpeed = (n) => {
        const m = String(n.max_speed || '').toUpperCase();
        if (m.includes('25G') || m.includes('25000')) return '25g';
        if (m.includes('10G') || m.includes('10000')) return '10g';
        if (m.includes('1G') || m.includes('1000')) return '1g';
        // 纯数字 Mbps
        const num = parseInt(m, 10);
        if (!isNaN(num)) {
            if (num >= 25000) return '25g';
            if (num >= 10000) return '10g';
            if (num >= 1000) return '1g';
        }
        return 'other';
    };
    const nicBySpeed = { '25g': [], '10g': [], '1g': [], 'other': [] };
    nics.forEach(n => nicBySpeed[nicSpeed(n)].push(n));

    const envName = n.env_name && n.cluster_ip ? `<a class="env-link" href="#env-detail-${encodeURIComponent(n.cluster_ip)}" onclick="event.preventDefault(); document.getElementById('room-device-detail').close(); showEnvDetail(decodeURIComponent(this.dataset.ip))" data-ip="${escapeHtml(encodeURIComponent(n.cluster_ip))}">${escapeHtml(n.env_name)}</a>` : '—';
    const envPurpose = n.env_purpose ? escapeHtml(n.env_purpose) : '—';

    const cpuSummary = cpus.length > 0
        ? `${cpus.length}× ${escapeHtml(cpus[0].model || 'CPU')} · ${cpus.reduce((a,c)=>a+(parseInt(c.core_count,10)||0),0)} 核`
        : '—';
    // mems 的 capacity 是 text，可能是 "16GB" 或 "16384MB"，提取数字 + 单位
    const parseCapacity = (cap) => {
        if (!cap) return 0;
        const m = String(cap).toUpperCase().match(/([\d.]+)\s*(GB|MB|TB)/i);
        if (!m) return 0;
        const num = parseFloat(m[1]);
        const unit = m[2].toUpperCase();
        if (unit === 'TB') return num * 1024;
        if (unit === 'MB') return num / 1024;
        return num;
    };
    const memTotal = mems.reduce((a,m)=>a+parseCapacity(m.capacity),0);
    const memSummary = mems.length > 0 ? `${memTotal.toFixed(0)} GB · ${mems.length} 条` : '—';
    const diskTotal = disks.reduce((a,d2)=>a+parseCapacity(d2.capacity),0);
    const diskSummary = disks.length > 0 ? `${diskTotal.toFixed(0)} GB · ${disks.length} 块` : '—';

    const renderNicList = (list, label, cls) => list.length > 0 ? `
        <div class="nic-group ${cls}">
            <div class="nic-group-label">
                <span class="nic-dot"></span>
                ${label} <b>${list.length}</b>
            </div>
            ${list.map(n => {
                const speedDisplay = formatNicSpeed(cleanNicText(String(n.max_speed ?? "")));
                return `
                <div class="nic-item">
                    <span class="nic-name" title="${escapeHtml(cleanNicText(n.dev_name))}">${escapeHtml(nicModelLabel(n))}</span>
                    <span class="nic-meta">${escapeHtml(speedDisplay)} · ${escapeHtml(cleanNicText(n.vendor) || '-')} · ${n.link_status === 'yes' || n.link_status === 'UP' ? '链接' : '未链接'}</span>
                </div>`;
            }).join('')}
        </div>
    ` : '';

    const renderHbaList = () => hbas.length > 0 ? `
        <div class="nic-group hba-group">
            <div class="nic-group-label">
                <span class="nic-dot hba"></span>
                HBA 卡 <b>${hbas.length}</b>
            </div>
            ${hbas.map(h => `
                <div class="nic-item">
                    <span class="nic-name">${escapeHtml(h.model || 'HBA')}</span>
                    <span class="nic-meta">${escapeHtml(h.vendor || '-')} · ${escapeHtml(h.controller_chip_model || '-')} · ${h.link_status === 'yes' || h.link_status === 'UP' ? '链接' : '未链接'}</span>
                </div>
            `).join('')}
        </div>
    ` : '';

    panelEl.innerHTML = `
        <div class="hd-head">
            <div class="hd-head-main">
                <div class="hd-ip">${escapeHtml(s.manage_ip || s.esn || '-')}</div>
                <div class="hd-model">${escapeHtml(s.brand || '')} ${escapeHtml(s.model || '')}</div>
            </div>
            <div class="hd-head-tags">
                <span class="hd-tag">位置 ${s.floor||'-'}F-${escapeHtml(s.rack_column||'-')}${String(s.rack_number||0).padStart(2,'0')}</span>
                ${n.env_name ? `<span class="hd-tag accent">环境 ${envName}</span>` : ''}
                ${n.env_purpose ? `<span class="hd-tag">用途 ${envPurpose}</span>` : ''}
            </div>
        </div>

        <div class="hd-section">
            <div class="hd-section-title">CPU</div>
            <div class="hd-section-value">${cpuSummary}</div>
        </div>
        <div class="hd-section">
            <div class="hd-section-title">内存</div>
            <div class="hd-section-value">${memSummary}</div>
        </div>
        <div class="hd-section">
            <div class="hd-section-title">磁盘</div>
            <div class="hd-section-value">${diskSummary}</div>
        </div>

        <div class="hd-section">
            <div class="hd-section-title">网卡/HBA <span class="hd-section-sub">共 ${nics.length} 网卡 + ${hbas.length} HBA</span></div>
            <div class="hd-nic-list">
                ${renderNicList(nicBySpeed['25g'], '25G 网卡', 'speed-25g')}
                ${renderNicList(nicBySpeed['10g'], '10G 网卡', 'speed-10g')}
                ${renderNicList(nicBySpeed['1g'], '千兆网卡', 'speed-1g')}
                ${renderNicList(nicBySpeed['other'], '其他网卡', 'speed-other')}
                ${renderHbaList()}
            </div>
        </div>
    `;
}

// ==================== 硬件配件 Tab（按导入环境横向对比） ====================
const HW_SUB_TABS = [
    { key: 'nic',     label: '网卡' },
    { key: 'cpu',     label: 'CPU' },
    { key: 'memory',  label: '内存' },
    { key: 'hba',     label: 'HBA 卡' },
    { key: 'disk',    label: '磁盘' }
];

async function renderEnvHardwareTab() {
    const container = document.getElementById('env-tab-hardware');
    if (!container) return;
    container.innerHTML = `
        <div class="hw-compare-wrap">
            <div class="hw-compare-toolbar">
                <div class="hw-sub-tabs" id="hw-sub-tabs">
                    ${HW_SUB_TABS.map(t => `
                        <button class="hw-sub-tab-btn ${t.key === envHwSubTab ? 'active' : ''}"
                                data-sub="${t.key}"
                                onclick="switchHwSubTab('${t.key}')">${t.label}</button>
                    `).join('')}
                </div>
                <input type="text" id="hw-compare-filter" value="${escapeHtml(envHwFilter)}"
                       placeholder="按环境名/用途/IP 过滤" />
                <span class="hw-compare-count" id="hw-compare-count"></span>
                <button class="hw-reload-btn" onclick="envHwLoaded=false; renderEnvHardwareTab()" title="重新加载">↻ 刷新</button>
            </div>
            <div class="hw-compare-table-wrap" id="hw-compare-table-wrap">
                <div class="hardware-loading">加载中...</div>
            </div>
        </div>
    `;

    // 绑定过滤（防抖 300ms，避免连续按键全量重渲染对比表）
    const hwFilterInput = document.getElementById('hw-compare-filter');
    const onHwFilterInput = debounce(() => {
        envHwFilter = hwFilterInput.value.trim();
        renderHwCompareTable();
    }, 300);
    hwFilterInput.addEventListener('input', onHwFilterInput);

    if (!envHwLoaded) {
        await loadHwImportedData();
    } else {
        renderHwCompareTable();
    }
}

async function loadHwImportedData() {
    const wrap = document.getElementById('hw-compare-table-wrap');
    wrap.innerHTML = '<div class="hardware-loading">加载导入环境的硬件配置...</div>';
    try {
        // 1. 先拿所有导入环境的 cluster_ip（从 /api/envs）
        const envsResp = await fetch(`${API_BASE}/api/envs`);
        if (!envsResp.ok) throw new Error(`环境列表接口失败 (HTTP ${envsResp.status})`);
        const envsResult = await envsResp.json();
        if (envsResult.error) throw new Error(envsResult.error);
        if (envsResult.success === false) throw new Error(envsResult.msg || '环境列表接口返回失败');
        const envs = envsResult.data || [];
        const ips = envs.map(e => e.cluster_ip).filter(Boolean);
        if (ips.length === 0) {
            envHwImportedData = [];
            envHwLoaded = true;
            renderHwCompareTable();
            return;
        }
        // 2. 批量拿这些环境的硬件汇总
        const resp = await fetch(`${API_BASE}/api/hardware/imported-summary`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cluster_ips: ips })
        });
        const result = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(result.error || `硬件汇总接口失败 (HTTP ${resp.status})`);
        if (result.error) throw new Error(result.error);
        envHwImportedData = result.data || [];
        // 把 env_info 的 name/purpose 补回去（防止 hardware 库 environment 表里没有）
        const envInfoMap = new Map();
        envs.forEach(e => envInfoMap.set(e.cluster_ip, e));
        envHwImportedData.forEach(item => {
            const envInfo = envInfoMap.get(item.cluster_ip);
            if (envInfo) {
                if (!item.env_name && envInfo.env_name) item.env_name = envInfo.env_name;
                if (!item.env_purpose && envInfo.purpose) item.env_purpose = envInfo.purpose;
            }
        });
        envHwLoaded = true;
        renderHwCompareTable();
    } catch (e) {
        wrap.innerHTML = `<div class="hardware-empty">加载失败: ${escapeHtml(e.message)}</div>`;
    }
}

function switchHwSubTab(sub) {
    if (sub === envHwSubTab) return;
    envHwSubTab = sub;
    document.querySelectorAll('.hw-sub-tab-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.sub === sub);
    });
    renderHwCompareTable();
}

// 网卡速率分类
function nicSpeed(n) {
    const m = String(n.max_speed || '').toUpperCase();
    if (m.includes('25G') || m.includes('25000')) return '25g';
    if (m.includes('10G') || m.includes('10000')) return '10g';
    if (m.includes('1G') || m.includes('1000')) return '1g';
    const num = parseInt(m, 10);
    if (!isNaN(num)) {
        if (num >= 25000) return '25g';
        if (num >= 10000) return '10g';
        if (num >= 1000) return '1g';
    }
    return 'other';
}

function parseCapacityGb(cap) {
    if (!cap) return 0;
    const m = String(cap).toUpperCase().match(/([\d.]+)\s*(GB|MB|TB)/i);
    if (!m) return 0;
    const num = parseFloat(m[1]);
    const unit = m[2].toUpperCase();
    if (unit === 'TB') return num * 1024;
    if (unit === 'MB') return num / 1024;
    return num;
}

function matchesHwFilter(item) {
    if (!envHwFilter) return true;
    const kw = envHwFilter.toLowerCase();
    return (item.env_name || '').toLowerCase().includes(kw)
        || (item.env_purpose || '').toLowerCase().includes(kw)
        || (item.cluster_ip || '').toLowerCase().includes(kw);
}

function renderHwCompareTable() {
    const wrap = document.getElementById('hw-compare-table-wrap');
    const countEl = document.getElementById('hw-compare-count');
    if (!wrap) return;
    const filtered = envHwImportedData.filter(matchesHwFilter);
    // 按环境分组（cluster_ip 相同的节点相邻），用于 rowSpan 合并环境列
    const grouped = groupHwRowsByEnv(filtered);
    if (countEl) {
        const envCount = grouped.length;
        const nodeCount = filtered.length;
        countEl.textContent = `共 ${envCount} 个环境 / ${nodeCount} 个节点`;
    }

    if (filtered.length === 0) {
        wrap.innerHTML = '<div class="hardware-empty">无导入环境的硬件配置数据</div>';
        return;
    }

    let rowsHtml = '';
    if (envHwSubTab === 'nic') {
        rowsHtml = renderHwNicRows(grouped);
    } else if (envHwSubTab === 'cpu') {
        rowsHtml = renderHwCpuRows(grouped);
    } else if (envHwSubTab === 'memory') {
        rowsHtml = renderHwMemoryRows(grouped);
    } else if (envHwSubTab === 'hba') {
        rowsHtml = renderHwHbaRows(grouped);
    } else if (envHwSubTab === 'disk') {
        rowsHtml = renderHwDiskRows(grouped);
    }

    wrap.innerHTML = `<table class="hw-compare-table">${rowsHtml}</table>`;
}

// 按环境分组：同 cluster_ip 的节点相邻，每组的 rowSpan = 节点数
// 返回 [{ env, rows: [node1, node2, ...] }]
function groupHwRowsByEnv(data) {
    const map = new Map();
    data.forEach(item => {
        const k = item.cluster_ip || '_';
        if (!map.has(k)) map.set(k, { env: item, rows: [] });
        map.get(k).rows.push(item);
    });
    return Array.from(map.values());
}

// 渲染环境列：仅第一个节点写 rowSpan，后续节点不重复写
function envCell(group, idx) {
    if (idx > 0) return '';
    const e = group.env;
    return `<td class="col-env" rowspan="${group.rows.length}">
        <a class="env-link" href="#" onclick="event.preventDefault(); switchPage('env-detail', {clusterIp: '${encodeURIComponent(e.cluster_ip || '')}'})">${escapeHtml(e.env_name || '-')}</a>
        <div class="hw-env-ip">IP <span class="mono">${escapeHtml(e.cluster_ip || '-')}</span></div>
        ${e.env_purpose ? `<div class="hw-env-purpose">${escapeHtml(e.env_purpose)}</div>` : ''}
    </td>`;
}

function nodeCell(item) {
    const statusCls = item.is_healthy === false ? 'down' : (item.is_healthy === true ? 'up' : '');
    return `
        <td class="col-node">
            <span class="hw-node-ip mono">${escapeHtml(item.manage_ip || item.esn || '-')}</span>
            ${item.model ? `<div class="hw-node-model">${escapeHtml(item.model)}</div>` : ''}
        </td>
        <td class="col-node-status"><span class="hw-node-status ${statusCls}">${item.is_healthy === false ? '异常' : (item.is_healthy === true ? '正常' : '-')}</span></td>
    `;
}

// 网卡行：每个节点一行，按速率分组列出网卡数量
function renderHwNicRows(grouped) {
    const head = `
        <thead>
            <tr>
                <th class="col-env">环境</th>
                <th class="col-node">节点 IP / 型号</th>
                <th class="col-node-status">状态</th>
                <th>网卡配置（按速率分组）</th>
            </tr>
        </thead>
    `;
    const body = `
        <tbody>
            ${grouped.map(g => g.rows.map((item, idx) => {
                const bySpeed = { '25g': [], '10g': [], '1g': [], 'other': [] };
                item.nics.forEach(n => bySpeed[nicSpeed(n)].push(n));
                const groupTag = (key, label, cls) => {
                    const arr = bySpeed[key];
                    if (arr.length === 0) return '';
                    const modelMap = new Map();
                    arr.forEach(n => {
                        const k = nicModelLabel(n);
                        modelMap.set(k, (modelMap.get(k) || 0) + 1);
                    });
                    const items = Array.from(modelMap.entries()).map(([m, c]) => `${escapeHtml(m)} ×${c}`).join('，');
                    return `<span class="hw-nic-group ${cls}">
                        <span class="hw-nic-label">${label}</span>
                        <span class="hw-nic-count">${arr.length} 张</span>
                        <span class="hw-nic-models">${items}</span>
                    </span>`;
                };
                return `
                    <tr>
                        ${envCell(g, idx)}
                        ${nodeCell(item)}
                        <td class="hw-nic-cell">
                            ${groupTag('25g', '25G', 'speed-25g')}
                            ${groupTag('10g', '10G', 'speed-10g')}
                            ${groupTag('1g', '1G', 'speed-1g')}
                            ${groupTag('other', '其他', 'speed-other')}
                        </td>
                    </tr>
                `;
            }).join('')).join('')}
        </tbody>
    `;
    return head + body;
}

function renderHwCpuRows(grouped) {
    const head = `
        <thead>
            <tr>
                <th class="col-env">环境</th>
                <th class="col-node">节点 IP / 型号</th>
                <th class="col-node-status">状态</th>
                <th>CPU 型号</th>
                <th>颗数</th>
                <th>核数</th>
            </tr>
        </thead>
    `;
    const body = `
        <tbody>
            ${grouped.map(g => g.rows.map((item, idx) => {
                const modelMap = new Map();
                let totalCpus = 0, totalCores = 0;
                item.cpus.forEach(c => {
                    const k = c.model || '-';
                    const entry = modelMap.get(k) || { count: 0, cores: 0 };
                    entry.count += 1;
                    entry.cores += parseInt(c.core_count, 10) || 0;
                    modelMap.set(k, entry);
                    totalCpus += 1;
                    totalCores += parseInt(c.core_count, 10) || 0;
                });
                const models = Array.from(modelMap.entries()).map(([m, e]) =>
                    `<div>${escapeHtml(m)} ×${e.count} (${e.cores} 核)</div>`).join('');
                return `
                    <tr>
                        ${envCell(g, idx)}
                        ${nodeCell(item)}
                        <td>${models || '-'}</td>
                        <td>${totalCpus}</td>
                        <td>${totalCores}</td>
                    </tr>
                `;
            }).join('')).join('')}
        </tbody>
    `;
    return head + body;
}

function renderHwMemoryRows(grouped) {
    const head = `
        <thead>
            <tr>
                <th class="col-env">环境</th>
                <th class="col-node">节点 IP / 型号</th>
                <th class="col-node-status">状态</th>
                <th>内存型号</th>
                <th>总容量</th>
            </tr>
        </thead>
    `;
    const body = `
        <tbody>
            ${grouped.map(g => g.rows.map((item, idx) => {
                const modelMap = new Map();
                let totalGb = 0;
                item.mems.forEach(m => {
                    const k = m.model || '-';
                    const entry = modelMap.get(k) || { count: 0, gb: 0 };
                    entry.count += 1;
                    entry.gb += parseCapacityGb(m.capacity);
                    modelMap.set(k, entry);
                    totalGb += parseCapacityGb(m.capacity);
                });
                const models = Array.from(modelMap.entries()).map(([m, e]) =>
                    `<div>${escapeHtml(m)} ×${e.count}</div>`).join('');
                const totalDisplay = totalGb >= 1024 ? (totalGb / 1024).toFixed(1) + ' TB' : Math.round(totalGb) + ' GB';
                return `
                    <tr>
                        ${envCell(g, idx)}
                        ${nodeCell(item)}
                        <td>${models || '-'}</td>
                        <td>${totalDisplay}</td>
                    </tr>
                `;
            }).join('')).join('')}
        </tbody>
    `;
    return head + body;
}

function renderHwHbaRows(grouped) {
    const head = `
        <thead>
            <tr>
                <th class="col-env">环境</th>
                <th class="col-node">节点 IP / 型号</th>
                <th class="col-node-status">状态</th>
                <th>HBA 型号</th>
                <th>总数</th>
            </tr>
        </thead>
    `;
    const body = `
        <tbody>
            ${grouped.map(g => g.rows.map((item, idx) => {
                const modelMap = new Map();
                item.hbas.forEach(h => {
                    const k = h.model || '-';
                    modelMap.set(k, (modelMap.get(k) || 0) + 1);
                });
                const models = Array.from(modelMap.entries()).map(([m, c]) =>
                    `<div>${escapeHtml(m)} ×${c}</div>`).join('');
                return `
                    <tr>
                        ${envCell(g, idx)}
                        ${nodeCell(item)}
                        <td>${models || '-'}</td>
                        <td>${item.hbas.length}</td>
                    </tr>
                `;
            }).join('')).join('')}
        </tbody>
    `;
    return head + body;
}

function renderHwDiskRows(grouped) {
    const head = `
        <thead>
            <tr>
                <th class="col-env">环境</th>
                <th class="col-node">节点 IP / 型号</th>
                <th class="col-node-status">状态</th>
                <th>磁盘配置（按类型分组）</th>
            </tr>
        </thead>
    `;
    const body = `
        <tbody>
            ${grouped.map(g => g.rows.map((item, idx) => {
                const typeMap = new Map();
                item.disks.forEach(d => {
                    const t = d.type || 'OTHER';
                    const k = `${t}|${d.model || '-'}`;
                    const entry = typeMap.get(k) || { count: 0, capacity: 0, type: t, model: d.model || '-' };
                    entry.count += 1;
                    entry.capacity += parseCapacityGb(d.capacity);
                    typeMap.set(k, entry);
                });
                const groups = Array.from(typeMap.values()).map(e => {
                    const capDisplay = e.capacity >= 1024 ? (e.capacity / 1024).toFixed(1) + 'TB' : Math.round(e.capacity) + 'GB';
                    return `<div class="hw-disk-group">
                        <span class="hw-disk-type">${escapeHtml(e.type)}</span>
                        <span>${escapeHtml(e.model)} ×${e.count}</span>
                        <span class="hw-disk-cap">${capDisplay}</span>
                    </div>`;
                }).join('');
                return `
                    <tr>
                        ${envCell(g, idx)}
                        ${nodeCell(item)}
                        <td>${groups || '-'}</td>
                    </tr>
                `;
            }).join('')).join('')}
        </tbody>
    `;
    return head + body;
}


async function loadEnvData() {
    // 数据源为"资源池"时，本地数据加载转发到资源池加载
    if (envDataSource === 'pool') {
        return loadResourcePoolData();
    }
    const container = document.getElementById('env-data-view-container');
    if (!container) return;

    // 首次渲染时写 loading；已存在 envDataView 时直接更新数据（不清空容器）
    if (!envDataView) {
        container.innerHTML = '<div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';
    }

    try {
        const [envRes, capRes, upgradeRes] = await Promise.all([
            fetch(`${API_BASE}/api/envs`),
            api.getMonitorCapacity().catch(() => ({ code: 0, data: { used: 0, max: 100, remaining: 100, percent: 0 } })),
            loadUpgradingEnvironments()
        ]);

        const envResult = await envRes.json();
        if (!envRes.ok) throw new Error(`环境列表接口失败 (HTTP ${envRes.status})`);
        if (envResult.error) throw new Error(envResult.error);
        if (envResult.success === false) throw new Error(envResult.msg || '环境列表接口返回失败');
        envDataCache = envResult.data || [];
        const staleErrorEl = document.getElementById('env-load-error');
        if (staleErrorEl) staleErrorEl.remove();

        // 加载已注册到资源池的 cluster_ip 集合（按钮状态显示用）
        // 数据源：local-matched 接口（查远程资源池，正确反映已注册状态）
        // 不再依赖 registered-locals（本地映射表只包含通过 dfx-ops-console 注册过的，已注册但其他工具注册的环境会漏）
        registeredClusterIpsSet = new Set();
        for (const product of (isAcgProduct() ? [] : ['hci', 'scp'])) {
            try {
                const res = await fetch(`${API_BASE}/api/resource-pool/local-matched?product=${product}`);
                if (res.ok) {
                    const rj = await res.json();
                    if (rj.success && Array.isArray(rj.data)) {
                        rj.data.forEach(item => {
                            if (item.is_registered && item.cluster_ip) {
                                registeredClusterIpsSet.add(item.cluster_ip);
                            }
                        });
                    }
                }
            } catch (e) { /* 忽略，按钮按"未注册"显示 */ }
        }

        if (capRes.code === 0) {
            monitorCapacity = capRes.data;
        }

        if (typeof detailAllData !== 'undefined') {
            detailAllData.envs = envDataCache;
        }

        envFilteredData = envDataCache;

        // 创建或更新 DataView
        if (!envDataView) {
            envDataView = new DataView({
                containerId: 'env-data-view-container',
                data: envDataCache,
                listView: {
                    columns: ENV_COLUMNS,
                    renderCell: renderEnvTableCell,
                    pageSize: 50,
                    showIndex: false,
                    searchPlaceholder: '搜索环境名称 / IP',
                    filterMode: 'none',
                    filterBarHtml: ENV_QUICK_FILTER_HTML,
                    pinnedRightColumns: ['actions'],
                    // 此页面顶部还有 header+summary+tabs+view-toggle≈400px，
                    // 默认 max-height:calc(100vh-340px) 偏小会让 page-container 也溢出产生第 2 个滚动条，
                    // 这里收紧到 calc(100vh-480px) 让 smart-table-scroll 成为唯一滚动容器
                    // （header 81 + summary 83 + tabs 48 + view-toggle 27 + filterBar 29 + pagination 22 + margins ≈ 480）。
                    maxHeight: 'none',
                    // 默认隐藏"位置"列：用户可通过表头"列设置"手动开启
                    // 环境清单默认展示全部列（“位置”已从列表移除，改在详情抽屉查看）
                    defaultVisibleColumns: ENV_COLUMNS.map(c => c.key),
                    storageKey: 'env_list_visible_columns_v2',
                    rowKey: env => env.env_key || env.cluster_ip || env.manage_ip,
                    onOpenRow: openEnvDrawer,
                    showCheckboxColumn: true,
                    renderCheckboxCell: renderEnvCheckboxCell,
                    onCheckboxHeaderClick: toggleEnvSelectAll,
                    onFilterChange: (filtered) => {
                        envFilteredData = filtered;
                        pruneEnvSelection(filtered);
                        renderEnvSummary();
                        queueMicrotask(updateEnvBatchBar);
                    }
                },
                groupView: {
                    dimensions: [
                        { key: 'product',    label: '产品',  getValue: env => { const d = normalizeProductName(env.product); return { key: d, display: d }; } },
                        { key: 'version',    label: '版本',  getValue: env => { const v = extractShortVersion(env.version) || '未知版本'; return { key: v, display: v }; } },
                        { key: 'group_info', label: '类型',  getValue: env => {
                            const v = (isAcgEnv(env) || isAcgProduct())
                                ? (env.category || '未分类')
                                : (env.group_info || '未分组');
                            return { key: v, display: v };
                        } },
                        { key: 'user_info',  label: '使用人', getValue: env => { const v = env.user_info || '无'; return { key: v, display: v }; } },
                        { key: 'status',     label: '状态',  getValue: env => { if (upgradingEnvironments[env.cluster_ip]) return { key: '__upgrading__', display: '升级中' }; const v = env.status || '未知'; return { key: v, display: v }; } },
                        { key: 'arch',       label: '架构',  getValue: env => { const v = env.arch || '未知'; return { key: v, display: v }; } },
                    ],
                    defaultDimensions: ['product', 'version'],
                    rowRender: renderEnvGroupRow,
                    groupHeaderRender: renderGroupHeader,
                    groupStatusRender: renderGroupStatus,
                    storageKey: 'env_group_dimensions',
                },
                defaultMode: 'list',
                // 视图固定为列表：不再持久化/恢复分组视图
                storageKey: null,
                onSwitch: (mode) => renderEnvSummary(),
            });
        } else {
            envDataView.setData(envDataCache);
        }
        // 视图固定列表 + 每次渲染后同步右上角下拉（SmartTable 每次 render 会重建工具栏 DOM）
        if (envDataView.getMode() !== 'list') envDataView.switchMode('list');
        const envListTable = envDataView.getListView();
        if (envListTable && !envListTable.__envQuickWrapped) {
            const originalRender = envListTable.render.bind(envListTable);
            envListTable.render = function () { originalRender(); syncEnvQuickFilters(); };
            envListTable.__envQuickWrapped = true;
        }
        refreshEnvQuickFilterOptions();
        envOpsRender();

        renderCurrentEnvView();
        renderEnvSummary();
        updateEnvBatchBar();
        if (envLinkedIp) {
            const ip = envLinkedIp;
            envLinkedIp = '';
            const env = envDataCache.find(row => row.cluster_ip === ip || row.manage_ip === ip);
            if (env) openEnvDrawer(env, document.getElementById('env-list-title'));
            else showToast('当前产品下找不到该环境', 'info');
        }
    } catch (error) {
        console.error('[环境] 加载失败:', error);
        renderEnvLoadError(error.message);
    }
}

// 环境列表加载失败：保留已加载数据，在容器内提示原因并提供重试
function renderEnvLoadError(message) {
    const container = document.getElementById('env-data-view-container');
    if (!container) return;
    const stale = document.getElementById('env-load-error');
    if (stale) stale.remove();
    const html = `<div id="env-load-error" class="empty" style="padding:20px;text-align:center;color:var(--r)">加载失败: ${escapeHtml(message || '未知错误')} <button class="action-btn" type="button" onclick="loadEnvData()">重试</button></div>`;
    if (envDataView) container.insertAdjacentHTML('afterbegin', html);
    else container.innerHTML = html;
}

// 加载正在升级的环境，返回升级中的记录列表
async function loadUpgradingEnvironments() {
    try {
        const res = await fetch(`${API_BASE}/api/upgrade/records?status=running`);
        const result = await res.json();
        const newMap = {};
        const runningList = [];
        if (result.records) {
            result.records.forEach(r => {
                newMap[r.cluster_ip] = {
                    recordId: r.id,
                    status: r.status,
                    startTime: r.start_time
                };
                runningList.push(r);
            });
        }
        // 比较是否有变化，有变化则刷新表格
        const changed = JSON.stringify(newMap) !== JSON.stringify(upgradingEnvironments);
        upgradingEnvironments = newMap;
        if (changed) {
            if (envDataView) {
                // Update data in both views when upgrade status changes
                envDataView.setFilteredData(envFilteredData);
            }
        }
        return runningList;
    } catch (e) {
        console.warn('[升级] 加载升级状态失败:', e.message);
        return [];
    }
}

// ==================== 视图切换 ====================
function switchEnvViewMode(mode) {
    // 根据当前数据源切对应的 DataView（本地环境 / 资源池）
    const dv = envDataSource === 'pool' ? resourcePoolDataView : envDataView;
    if (dv?.getMode() !== mode) dv?.switchMode(mode);
    renderEnvSummary();
}

function renderCurrentEnvView() {
    if (envDataSource === 'pool') {
        if (resourcePoolDataView) resourcePoolDataView.render();
    } else {
        if (envDataView) envDataView.render();
    }
}

// ==================== 数据源切换（本地环境 / 资源池） ====================
function switchEnvDataSource(source) {
    if (isAcgProduct() && source === 'pool') return;
    if (source === envDataSource || (source !== 'local' && source !== 'pool')) return;
    closeEnvDrawer(false);
    envDataSource = source;
    localStorage.setItem('env_data_source', source);

    // 切换容器显隐
    const localContainer = document.getElementById('env-data-view-container');
    const poolContainer = document.getElementById('env-pool-view-container');
    if (localContainer) localContainer.style.display = source === 'local' ? '' : 'none';
    if (poolContainer) poolContainer.style.display = source === 'pool' ? '' : 'none';

    // 加载对应数据源
    if (source === 'pool') {
        loadResourcePoolData();
    } else {
        loadEnvData();
    }
    renderEnvSummary();
    if (source === 'pool') {
        envSelectedKeys.clear();
        updateEnvBatchBar();
    }
}

// ==================== 资源池数据加载 ====================
async function loadResourcePoolData() {
    const container = document.getElementById('env-pool-view-container');
    if (!container) return;

    if (!resourcePoolDataView) {
        container.innerHTML = '<div class="loading" style="padding:40px;text-align:center;color:var(--t2)"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';
    }

    try {
        const selected = window.PlatformProduct?.current();
        const products = selected ? [selected] : ['hci', 'scp'];
        const results = await Promise.all(products.map(async (product,index) => {
            try {
                const response = await fetch(`${API_BASE}/api/resource-pool/local-matched?product=${encodeURIComponent(product)}`);
                if (!response.ok) throw Error(`${product.toUpperCase()} 资源池查询失败 (HTTP ${response.status})`);
                const result = await response.json();
                if (!result.success) throw Error(result.error || '资源池查询失败');
                return result.data || [];
            } catch (error) {
                if (index === 0) throw error;
                console.warn('[资源池]', error.message);
                return [];
            }
        }));
        const mergedData = results.flat();

        resourcePoolDataCache = mergedData;
        resourcePoolFilteredData = resourcePoolDataCache;

        if (!resourcePoolDataView) {
            resourcePoolDataView = new DataView({
                containerId: 'env-pool-view-container',
                data: resourcePoolDataCache,
                listView: {
                    columns: RESOURCE_POOL_COLUMNS,
                    renderCell: renderResourcePoolCell,
                    filterMode: 'none',
                    filterBarHtml: RESOURCE_POOL_QUICK_FILTER_HTML,
                    pinnedRightColumns: ['actions'],
                    pageSize: 50,
                    showIndex: false,
                    maxHeight: 'none',
                    onFilterChange: (filtered) => {
                        resourcePoolFilteredData = filtered;
                        renderEnvSummary();
                    }
                },
                groupView: {
                    dimensions: [
                        { key: 'is_registered',  label: '注册状态',  getValue: r => { const v = r.is_registered ? '已注册' : '未注册'; return { key: v, display: v }; } },
                        { key: 'local_user',     label: '本地使用人', getValue: r => { const v = r.local_user || '未分配'; return { key: v, display: v }; } },
                        { key: 'local_status',   label: '本地状态',  getValue: r => { const v = r.local_status || '-'; return { key: v, display: v }; } },
                        { key: 'remote_version', label: '资源池版本', getValue: r => { const v = r.remote_version || '未注册'; return { key: v, display: v }; } },
                        { key: 'remote_status',  label: '资源池状态', getValue: r => { const v = (r.remote_status || '未注册').toLowerCase(); return { key: v, display: v }; } }
                    ],
                    defaultDimensions: ['is_registered'],
                    rowRender: renderResourcePoolGroupRow,
                    storageKey: 'env_pool_group_dimensions'
                },
                defaultMode: 'list',
                storageKey: null,
                onSwitch: () => renderEnvSummary()
            });
        } else {
            resourcePoolDataView.setData(resourcePoolDataCache);
        }
        const poolListTable = resourcePoolDataView.getListView();
        if (poolListTable && !poolListTable.__envQuickWrapped) {
            const originalPoolRender = poolListTable.render.bind(poolListTable);
            poolListTable.render = function () { originalPoolRender(); syncEnvQuickFilters(); };
            poolListTable.__envQuickWrapped = true;
        }
        renderCurrentEnvView();
        renderEnvSummary();
    } catch (error) {
        console.error('[资源池] 加载失败:', error);
        resourcePoolDataView = null;
        if (container) container.innerHTML = `<div class="empty" style="padding:40px;text-align:center;color:var(--r)">资源池加载失败: ${error.message}</div>`;
    }
}

// ==================== 资源池视图 Cell 渲染 ====================
function renderResourcePoolCell(resource, col) {
    const key = col.key;
    if (key === 'is_registered') {
        return `<td><span class="st ${resource.is_registered ? 'ok' : 'idle'}">${resource.is_registered ? '已注册' : '未注册'}</span></td>`;
    }
    if (key === 'local_status') {
        const v = resource.local_status || '-';
        return `<td title="本地硬件库 cluster_status（busy=本地有人占用，非资源池状态）">${v}</td>`;
    }
    if (key === 'remote_status') {
        const statusKey = resourcePoolStatusKey(resource);
        if (!statusKey) return `<td>-</td>`;
        return `<td>${resourcePoolStatusDisplay(statusKey)}</td>`;
    }
    if (key === 'category') {
        const cat = resource.category || '';
        if (!cat) return `<td>-</td>`;
        return `<td><span style="display:inline-block;padding:2px 8px;border-radius:8px;background:var(--bg2);color:var(--c);font-size:12px;font-weight:600" title="${escapeHtml(cat)}">${escapeHtml(cat)}</span></td>`;
    }
    if (key === 'actions') {
        const host = resource.cluster_ip || '';
        // 详情按钮：弹出完整 JSON 串 + 跳转资源池编辑界面链接
        const detailBtn = `<button class="action-btn" onclick='showResourceDetailModal(${JSON.stringify(JSON.stringify(resource)).replace(/'/g, "&#39;")})' title="查看完整 JSON 数据">详情</button>`;
        if (!resource.is_registered) {
            return `<td>
                ${detailBtn}
                <button class="action-btn primary" onclick="showRegisterResourcePoolModal('${host}')" title="SSH 收集群信息后注册到资源池">注册到资源池</button>
            </td>`;
        }
        const id = resource.remote_id || '';
        return `<td>
            ${detailBtn}
            <button class="action-btn" onclick="showResourceRelationsModal('${id}')" title="查看关联资源">关联</button>
            <button class="action-btn" onclick="updateResourcePool('${host}')" title="更新资源池信息">更新</button>
            <button class="action-btn" onclick="unlockResourcePool('${id}')" title="释放资源">释放</button>
            <button class="action-btn danger" onclick="deleteResourcePool('${id}')" title="删除资源">删除</button>
        </td>`;
    }
    // 通用字段
    const c = RESOURCE_POOL_COLUMNS.find(c => c.key === key);
    if (c && c.getValue) {
        return `<td>${c.getValue(resource)}</td>`;
    }
    return `<td>-</td>`;
}

async function showResourceDetailModal(resourceJsonStr) {
    let resource;
    try { resource = JSON.parse(resourceJsonStr); }
    catch (e) {
        showToast('解析资源数据失败: ' + e.message, 'error');
        return;
    }

    // _id 可能是 ObjectId 字符串或带 $oid 的对象，统一提取
    const rawId = resource._id || resource.remote_id || '';
    const idStr = typeof rawId === 'string'
        ? rawId
        : (rawId && rawId.$oid) || (rawId && rawId.toString && rawId.toString()) || '';
    const host = resource.cluster_ip || resource.host || (resource.descriptor && resource.descriptor.cluster_ip) || '';
    // 兼容两种数据来源：
    //   1) CRH 资源池直查：resource.category / resource.descriptor
    //   2) local-matched 接口：resource 没有 category 字段，CRH 数据在 resource.remote_descriptor
    const descriptor = resource.descriptor || resource.remote_descriptor || {};
    const category = resource.category || (descriptor.category || (resource.remote_id ? 'CLUSTER' : ''));
    // 如果是 CLUSTER 但没有 category 字段（local-matched 场景），用 remote_id 推断
    const isCluster = category === 'CLUSTER' || (!!resource.remote_id && !resource.category);
    const clusterResourceForNodes = isCluster ? { descriptor: descriptor, _id: idStr, category: 'CLUSTER' } : resource;
    // Mongo 后台直链：resource_controller_ruby 数据库 resource 集合按 _id 查询
    const mongoUrl = idStr
        ? `http://198.51.100.60:27018/db/resource_controller_ruby/resource/${encodeURIComponent('"'+idStr+'"')}`
        : '';

    // 先弹出框架，再异步拉取原始文档
    const html = `
    <div id="resource-detail-modal" style="position:fixed;top:0;left:0;right:0;bottom:0;background:var(--shadow);display:flex;align-items:center;justify-content:center;z-index:10000">
        <div style="background:var(--surface-2);border:1px solid var(--input-border);border-radius:12px;padding:24px;max-width:780px;width:90%;box-shadow:0 8px 32px var(--overlay);max-height:90vh;overflow:auto">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:14px">
                <div style="font-size:16px;font-weight:600;color:var(--t1)">🔍 资源详情</div>
                <button onclick="document.getElementById('resource-detail-modal').remove()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer;padding:0 8px" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>

            <div style="display:grid;grid-template-columns:auto 1fr;gap:8px 16px;padding:14px 16px;background:var(--bg);border:1px solid var(--bd);border-radius:10px;margin-bottom:14px;font-size:13px">
                <div style="color:var(--t2)">资源 ID</div>
                <div style="font-family:ui-monospace,'SF Mono',monospace;color:var(--t);word-break:break-all">${escapeHtml(idStr || '-')}</div>
                <div style="color:var(--t2)">集群 IP</div>
                <div style="font-family:ui-monospace,'SF Mono',monospace;color:var(--t)">${escapeHtml(host || '-')}</div>
                <div style="color:var(--t2)">Category</div>
                <div><span style="display:inline-block;padding:2px 8px;border-radius:8px;background:var(--bg2);color:var(--c);font-weight:600">${escapeHtml(category || '-')}</span></div>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                <div style="font-size:13px;font-weight:600;color:var(--t)">完整 JSON 数据 <span id="resource-detail-loading" style="color:var(--t2);font-weight:400;margin-left:8px">加载中…</span></div>
                <div style="display:flex;gap:6px">
                    <dfx-button onclick="copyResourceJsonToClipboard()" data-kind="default" data-label="复制" data-icon="checks"></dfx-button>
                    ${mongoUrl ? `<a href="${mongoUrl}" target="_blank" rel="noopener" class="btn btn-primary" style="padding:5px 12px;font-size:12px;text-decoration:none">↗ 在 Mongo 后台编辑</a>` : ''}
                </div>
            </div>

            <textarea id="resource-detail-json" readonly style="width:100%;height:380px;padding:12px;border:1px solid var(--bd);border-radius:8px;background:var(--bg);color:var(--t);font-family:ui-monospace,'SF Mono',monospace;font-size:11.5px;line-height:1.5;box-sizing:border-box;resize:vertical"></textarea>

            <div id="resource-detail-nodes" style="margin-top:14px"></div>

            <div style="margin-top:10px;font-size:11.5px;color:var(--t2);line-height:1.55">
                💡 此 JSON 即「更新」按钮里展示字段的原始数据（CRH 资源池 API 返回的完整 resource 对象，含 <code style="font-family:ui-monospace,'SF Mono',monospace;color:var(--c)">_id / status / update_time / create_time / user / category / user_limit / descriptor / mutex / mode / for_ci</code> 等字段）。
                ${mongoUrl ? `点击「在 Mongo 后台编辑」可在新标签页打开 mongo 后台 <code style="font-family:ui-monospace,'SF Mono',monospace;color:var(--c)">resource_controller_ruby.resource</code> 集合中此资源的编辑页。` : '当前资源未注册到 CRH，无法生成跳转链接。'}
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);

    // 异步拉取原始 CRH 文档（用 _id 直查）
    const textarea = document.getElementById('resource-detail-json');
    const loadingHint = document.getElementById('resource-detail-loading');
    if (!idStr) {
        textarea.value = '// 当前资源未注册到 CRH，无原始文档可拉取\n\n' + JSON.stringify(resource, null, 2);
        if (loadingHint) loadingHint.textContent = '';
        return;
    }
    try {
        const filter = JSON.stringify({ _id: idStr });
        const resp = await fetch(`/api/resource-pool/list?filter=${encodeURIComponent(filter)}`);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const result = await resp.json();
        const list = (result && result.data) || [];
        if (list.length === 0) {
            textarea.value = `// 未在 CRH 资源池中查到 _id=${idStr} 的原始文档\n\n// 传入对象：\n` + JSON.stringify(resource, null, 2);
        } else {
            textarea.value = JSON.stringify(list[0], null, 2);
        }
    } catch (e) {
        textarea.value = `// 拉取原始文档失败：${e.message}\n\n// 传入对象：\n` + JSON.stringify(resource, null, 2);
    }
    if (loadingHint) loadingHint.textContent = '';

    // 关联节点资源：仅 CLUSTER 资源且 descriptor.nodes 非空时展示
    // 对每个 UUID 在 CRH NODE 表里反查，找不到的标红"UUID 不存在"
    renderResourceDetailNodes(clusterResourceForNodes);
}

/**
 * 渲染 CLUSTER 资源的关联 NODE 列表
 * 显示每个 UUID 对应 NODE 资源的 IP（descriptor.host）、状态、是否悬空
 */
async function renderResourceDetailNodes(clusterResource) {
    const container = document.getElementById('resource-detail-nodes');
    if (!container) return;
    // 仅 CLUSTER 类资源有 descriptor.nodes
    if (clusterResource.category !== 'CLUSTER') {
        container.innerHTML = '';
        return;
    }
    const nodes = (clusterResource.descriptor && Array.isArray(clusterResource.descriptor.nodes))
        ? clusterResource.descriptor.nodes
        : null;
    if (!nodes || nodes.length === 0) {
        container.innerHTML = '';
        return;
    }

    container.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
            <div style="font-size:13px;font-weight:600;color:var(--t)">
                🔗 关联节点资源（${nodes.length}）
                <span id="resource-detail-nodes-loading" style="color:var(--t2);font-weight:400;margin-left:8px">加载中…</span>
            </div>
            <div style="font-size:11.5px;color:var(--t2)">
                UUID 来自 cluster.descriptor.nodes[]，反查 NODE 资源表
            </div>
        </div>
        <div id="resource-detail-nodes-list" style="display:flex;flex-direction:column;gap:6px"></div>
    `;
    const listEl = document.getElementById('resource-detail-nodes-list');
    const loadingEl = document.getElementById('resource-detail-nodes-loading');

    try {
        // 批量查 CRH 资源池：filter { _id: { $in: [...] } }
        const filter = JSON.stringify({ _id: { $in: nodes } });
        const resp = await fetch(`/api/resource-pool/list?filter=${encodeURIComponent(filter)}`);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const result = await resp.json();
        const foundList = (result && result.data) || [];
        const foundMap = new Map(foundList.map(n => [n._id, n]));

        // 按 cluster.descriptor.nodes 顺序展示，找不到的标红
        listEl.innerHTML = nodes.map((uuid, idx) => {
            const node = foundMap.get(uuid);
            if (!node) {
                // 悬空 UUID：CRH NODE 表里查不到
                return `
                    <div style="display:grid;grid-template-columns:auto 1fr auto;gap:8px 12px;align-items:center;padding:8px 12px;border:1px solid var(--r);border-radius:8px;background:rgba(220,38,38,.06)">
                        <span style="color:var(--r);font-weight:600">❌ ${idx + 1}</span>
                        <div>
                            <div style="font-family:ui-monospace,'SF Mono',monospace;font-size:11.5px;color:var(--r);word-break:break-all">${escapeHtml(uuid)}</div>
                            <div style="font-size:11px;color:var(--r);margin-top:2px">此节点 UUID 在资源池中不存在（NODE 资源未注册或已被删除）</div>
                        </div>
                        <span style="padding:2px 8px;border-radius:6px;background:var(--r);color:#fff;font-size:11px;font-weight:600">悬空</span>
                    </div>
                `;
            }
            // 找到 NODE 资源
            const ip = (node.descriptor && (node.descriptor.ip || node.descriptor.host || node.descriptor.manage_ip)) || '-';
            const status = node.status || '-';
            const statusColor = status === 'using' ? 'var(--g)' : status === 'idle' ? 'var(--y)' : 'var(--t2)';
            return `
                <div style="display:grid;grid-template-columns:auto 1fr auto;gap:8px 12px;align-items:center;padding:8px 12px;border:1px solid var(--bd);border-radius:8px;background:var(--bg)">
                    <span style="color:var(--g);font-weight:600">✓ ${idx + 1}</span>
                    <div>
                        <div style="font-family:ui-monospace,'SF Mono',monospace;font-size:11.5px;color:var(--t2);word-break:break-all">${escapeHtml(uuid)}</div>
                        <div style="font-size:11px;color:var(--t2);margin-top:2px">节点 IP <span style="color:var(--t);font-family:ui-monospace,'SF Mono',monospace">${escapeHtml(ip)}</span></div>
                    </div>
                    <span style="padding:2px 8px;border-radius:6px;background:var(--bg2);color:${statusColor};font-size:11px;font-weight:600">${escapeHtml(status)}</span>
                </div>
            `;
        }).join('');
    } catch (e) {
        listEl.innerHTML = `<div style="padding:10px;color:var(--r);font-size:12px">节点资源查询失败: ${escapeHtml(e.message)}</div>`;
    }
    if (loadingEl) loadingEl.textContent = '';
}

async function copyResourceJsonToClipboard() {
    const textarea = document.getElementById('resource-detail-json');
    if (!textarea) return;
    textarea.select();
    try {
        // writeText 是异步的，不 await 的话失败也走不到 catch，仍会提示“已复制”
        await navigator.clipboard.writeText(textarea.value);
        showToast('已复制 JSON 到剪贴板', 'success');
    } catch (e) {
        const ok = document.execCommand('copy');
        showToast(ok ? '已复制' : '复制失败，请手动选择后复制', ok ? 'success' : 'error');
    }
}

function renderResourcePoolGroupRow(resource) {
    const host = resource.cluster_ip || '-';

    // 本地状态（busy=本地有人占用，非资源池状态）
    let localStatusDisplay = resource.local_status || '-';
    if (resource.local_status === 'busy') {
        localStatusDisplay = `<span class="st error">本地占用</span>`;
    } else if (resource.local_status === 'idle') {
        localStatusDisplay = `<span class="st idle">空闲</span>`;
    } else if (resource.local_status) {
        localStatusDisplay = `<span class="st">${resource.local_status}</span>`;
    }

    const localVersion = resource.local_version || '-';
    const localUser = resource.local_user || '-';

    // 注册状态
    const isRegistered = !!resource.is_registered;
    const registerDisplay = isRegistered
        ? `<span class="st idle">已注册</span>`
        : `<span class="st" style="background:rgba(79, 143, 207, 0.1);color:#8b949e">未注册</span>`;

    // 资源池版本 + 状态
    const remoteVersion = resource.remote_version || '-';
    const remoteStatusDisplay = isRegistered
        ? resourcePoolStatusDisplay(resource.remote_status)
        : '-';
    // category 字段
    const categoryDisplay = resource.category
        ? `<span style="display:inline-block;padding:2px 7px;border-radius:8px;background:var(--bg2);color:var(--c);font-size:11px;font-weight:600" title="${escapeHtml(resource.category)}">${escapeHtml(resource.category)}</span>`
        : '-';

    // 操作
    let actions;
    const detailBtn = `<button class="action-btn" onclick='showResourceDetailModal(${JSON.stringify(JSON.stringify(resource)).replace(/'/g, "&#39;")})' style="font-size:12px;padding:5px 11px" title="查看完整 JSON 数据">详情</button>`;
    if (!isRegistered) {
        actions = `<button class="action-btn primary" onclick="showRegisterResourcePoolModal('${host}')" style="font-size:12px;padding:5px 11px">注册到资源池</button>`;
    } else {
        const id = resource.remote_id || '';
        actions = `
            <button class="action-btn" onclick="showResourceRelationsModal('${id}')" style="font-size:12px;padding:5px 11px">关联</button>
            <button class="action-btn" onclick="updateResourcePool('${host}')" style="font-size:12px;padding:5px 11px">更新</button>
            <button class="action-btn" onclick="unlockResourcePool('${id}')" style="font-size:12px;padding:5px 11px">释放</button>
            <button class="action-btn danger" onclick="deleteResourcePool('${id}')" style="font-size:12px;padding:5px 11px">删除</button>
        `;
    }

    // 9 列对齐资源池列表视图（集群IP / 本地状态 / 本地版本 / 本地负责人 / 注册状态 / Category / 资源池版本 / 资源池状态 / 操作）
    return `<div class="env-pool-group-row">
        <span>${host}</span>
        <span>${localStatusDisplay}</span>
        <span>${escapeHtml(localVersion)}</span>
        <span>${escapeHtml(localUser)}</span>
        <span>${registerDisplay}</span>
        <span>${categoryDisplay}</span>
        <span>${escapeHtml(remoteVersion)}</span>
        <span>${remoteStatusDisplay}</span>
        <span style="display:flex;gap:6px;justify-content:flex-end">${detailBtn}${actions}</span>
    </div>`;
}

// ==================== 资源池操作 ====================

// 更新已注册环境的资源池信息（本地视图下的"更新资源池"按钮触发）
// 弹模态让用户输入要更新的字段（版本号），调 PUT /api/resource-pool/update
// ==================== 更新资源池：读资源池当前值 → 预填 → 用户改 → 提交 ====================
function updateResourcePool(clusterIp) {
    if (!clusterIp) return;
    const html = `
    <div class="modal" id="update-rp-modal">
        <div class="modal-content" style="max-width:680px">
            <div class="modal-header">
                <h3>更新资源池信息</h3>
                <span class="close" onclick="closeModal('update-rp-modal')">&times;</span>
            </div>
            <div class="modal-body" id="update-rp-body">
                <div style="padding:20px;text-align:center;color:var(--t2)">加载资源池当前数据...</div>
            </div>
            <div class="modal-footer">
                <label style="margin-right:auto;font-size:12px;color:var(--t2);display:flex;align-items:center;gap:6px;cursor:pointer">
                    <input type="checkbox" id="update-rp-force" style="cursor:pointer"> 强制更新（资源被占用时仍修改，会中断占用者）
                </label>
                <dfx-button onclick="closeModal('update-rp-modal')" data-kind="default" data-label="取消"></dfx-button>
                <button class="btn btn-primary" id="update-rp-btn" onclick="submitUpdateResourcePool('${clusterIp}')" disabled>更新</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    document.getElementById('update-rp-modal').classList.add('on');
    loadResourcePoolForUpdate(clusterIp);
}

async function loadResourcePoolForUpdate(clusterIp) {
    try {
        // HCI 集群在远程资源池里 category=CLUSTER，descriptor.cluster_ip 字段（不是 host）
        const filter = { category: 'CLUSTER', 'descriptor.cluster_ip': clusterIp };
        const listRes = await fetch(`${API_BASE}/api/resource-pool/list?filter=${encodeURIComponent(JSON.stringify(filter))}`);
        const listResult = await listRes.json();
        if (!listRes.ok || listResult.error) {
            throw new Error('读取资源池失败: ' + (listResult.error || `HTTP ${listRes.status}`));
        }
        if (!listResult.success || !listResult.data || listResult.data.length === 0) {
            throw new Error('资源池中未找到该集群（cluster_ip=' + clusterIp + '）');
        }
        const d = listResult.data[0].descriptor || {};
        const body = document.getElementById('update-rp-body');
        if (!body) return;

        // 标量字段（可编辑），按远程 descriptor 实际字段顺序
        const scalarFields = [
            { key: 'cluster_ip',    label: '集群 IP' },
            { key: 'version',       label: '版本号' },
            { key: 'arch',          label: 'CPU 架构' },
            { key: 'gateway',       label: '网关' },
            { key: 'netmask',       label: '子网掩码' },
            { key: 'manage_interface', label: '管理接口' },
            { key: 'vs_interface',  label: 'VS 接口' },
            { key: 'vxlan_interface', label: 'VXLAN 接口' },
            { key: 'serial_number', label: '序列号' },
            { key: 'master_node',   label: '主节点 ID' },
            { key: 'user_name',     label: '登录用户名' },
            { key: 'password',      label: '登录密码' },
            { key: 'language',      label: '语言' },
            { key: 'ssh_password',  label: 'SSH 密码' }
        ];
        // 布尔字段
        const boolFields = [
            { key: 'is_virtual', label: '是否虚拟化' },
            { key: 'vs',        label: '启用 VS' }
        ];
        // 结构化字段（只读展示）
        const structFields = [
            { key: 'nodes', label: '节点列表' },
            { key: 'vlans', label: 'VLAN 列表' }
        ];

        const scalarHtml = scalarFields.map(f => renderUpdateField(f.key, f.label, d[f.key])).join('');
        const structHtml = structFields.map(f => renderUpdateStructField(f.key, f.label, d[f.key])).join('');
        const boolHtml = `<div style="display:flex;align-items:center;gap:8px;grid-column:1/3">
            ${boolFields.map(f => `<label><input type="checkbox" id="update-rp-${f.key}" ${d[f.key] ? 'checked' : ''}> ${f.label}</label>`).join('<span style="margin-left:20px"></span>')}
        </div>`;

        body.innerHTML = `
            <input type="hidden" id="update-rp-resource-id" value="${listResult.data[0]._id}">
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
                ${scalarHtml}
                ${boolHtml}
            </div>
            ${structHtml ? `<div style="margin-top:12px">
                <h4 style="margin:0 0 8px 0;font-size:13px;color:var(--t2)">结构化字段（只读）</h4>
                ${structHtml}
            </div>` : ''}
            <div style="margin-top:12px;background:rgba(234,179,8,0.1);border-left:3px solid var(--y);padding:10px 12px;border-radius:4px;font-size:12px;color:var(--t2)">
                只修改填了值的字段，留空字段不更新。结构化字段（nodes/vlans）不支持通过本表单修改。
            </div>`;
        document.getElementById('update-rp-btn').disabled = false;
    } catch (e) {
        const bodyEl = document.getElementById('update-rp-body');
        if (bodyEl) bodyEl.innerHTML = `<div style="padding:20px;text-align:center;color:var(--r)">加载失败: ${e.message}</div>`;
    }
}

function renderUpdateField(id, label, value) {
    return `<div>
        <label style="display:block;margin-bottom:6px;font-weight:600">${label}</label>
        <input type="text" id="update-rp-${id}" value="${value || ''}" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
    </div>`;
}

function renderUpdateStructField(key, label, value) {
    let display;
    if (Array.isArray(value)) {
        display = value.length === 0 ? '（空）' : value.map(v => JSON.stringify(v)).join(', ');
    } else if (value && typeof value === 'object') {
        display = JSON.stringify(value);
    } else {
        display = value || '（无）';
    }
    return `<div style="margin-bottom:8px">
        <label style="display:block;margin-bottom:6px;font-weight:600">${label}</label>
        <div style="padding:8px;border:1px solid var(--input-border);border-radius:6px;background:var(--surface-2);font-family:monospace;font-size:12px;color:var(--t2);max-height:120px;overflow:auto">${display}</div>
    </div>`;
}

async function submitUpdateResourcePool(clusterIp) {
    const resourceId = document.getElementById('update-rp-resource-id').value;
    const btn = document.getElementById('update-rp-btn');
    btn.disabled = true;
    btn.textContent = '更新中...';
    try {
        // 只收集非空字段（与 renderUpdateField 渲染的 scalarFields 一致）
        const descriptor = {};
        ['cluster_ip', 'version', 'arch', 'gateway', 'netmask', 'manage_interface', 'vs_interface',
         'vxlan_interface', 'serial_number', 'master_node', 'user_name', 'password', 'language', 'ssh_password'
        ].forEach(k => {
            const el = document.getElementById('update-rp-' + k);
            if (el && el.value !== null && el.value !== '') descriptor[k] = el.value;
        });
        const isVirtualEl = document.getElementById('update-rp-is_virtual');
        const vsEl = document.getElementById('update-rp-vs');
        if (isVirtualEl) descriptor.is_virtual = !!isVirtualEl.checked;
        if (vsEl) descriptor.vs = !!vsEl.checked;

        if (Object.keys(descriptor).length === 0) {
            throw new Error('未填写任何更新字段');
        }
        const forceEl = document.getElementById('update-rp-force');
        const force = !!(forceEl && forceEl.checked);
        const updateRes = await fetch(`${API_BASE}/api/resource-pool/update`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: resourceId, descriptor, force })
        });
        const updateResult = await updateRes.json();
        if (!updateRes.ok || updateResult.error) {
            // 后端在错误时返回 { error, error_code?, details? }，无 success 字段
            if (updateResult.error_code === 'RESOURCE_IN_USE' && updateResult.details) {
                const d = updateResult.details;
                throw new Error(`资源正被占用，无法修改\n状态: ${d.status}\n占用者: ${d.occupied_by}\n\n${d.hint}`);
            }
            throw new Error(updateResult.error || `更新失败 (HTTP ${updateRes.status})`);
        }
        showToast('资源池信息已更新', 'success');
        closeModal('update-rp-modal');
    } catch (e) {
        showToast('更新失败: ' + e.message, 'error');
        btn.disabled = false;
        btn.textContent = '更新';
    }
}

// 本地环境视图"查看资源池详情"：切换到资源池视图 + 高亮选中行 + 自动打开详情模态
async function viewResourcePoolDetailByIp(clusterIp) {
    if (!clusterIp) return;
    // 1. 切换到资源池视图（如果当前不是）
    if (typeof envDataSource === 'undefined' || envDataSource !== 'pool') {
        if (typeof switchEnvDataSource === 'function') {
            switchEnvDataSource('pool');
        }
    }
    // 2. 等数据加载完（loadResourcePoolData 在 switchEnvDataSource 内部调用）
    if (typeof loadResourcePoolData === 'function') {
        try { await loadResourcePoolData(); } catch (e) { /* 已加载则忽略 */ }
    }
    // 3. 在 resourcePoolDataCache 找匹配的条目（按 cluster_ip / ip 字段）
    let target = null;
    if (Array.isArray(resourcePoolDataCache)) {
        target = resourcePoolDataCache.find(r =>
            r && (r.cluster_ip === clusterIp ||
                 (r.remote_descriptor && (r.remote_descriptor.cluster_ip === clusterIp || r.remote_descriptor.ip === clusterIp)))
        );
    }
    if (!target) {
        showToast('资源池视图中未找到该集群（可能未注册或数据未加载完）', 'error');
        return;
    }
    // 4. 高亮选中行（如果 DataView 支持）
    const rowKey = target.cluster_ip || clusterIp;
    if (typeof envDataView !== 'undefined' && envDataView && typeof envDataView.setSelected === 'function') {
        try { envDataView.setSelected(rowKey); } catch (e) { /* 高亮失败不阻塞 */ }
    }
    // 5. 构造 resource 对象调详情模态（复用资源池视图点详情时的对象结构）
    const resource = {
        _id: target.remote_id,
        category: (target.local_product || '').toUpperCase() === 'SCP' ? 'SCP' : 'CLUSTER',
        descriptor: target.remote_descriptor || {},
        status: target.remote_status,
        users: target.remote_users || [],
        update_time: target.remote_update_time
    };
    if (typeof showResourceDetailModal === 'function') {
        showResourceDetailModal(JSON.stringify(resource));
    } else {
        // 兜底：没有详情模态时退回关联资源模态
        if (typeof showResourceRelationsModal === 'function' && target.remote_id) {
            showResourceRelationsModal(target.remote_id);
        }
    }
}

// 按 cluster_ip 查看资源池详情（关联 NODE/STORAGE）
async function showResourceRelationsByIp(clusterIp) {
    if (!clusterIp) return;
    // 同时尝试 HCI (CLUSTER) 和 SCP 两个 category
    const filters = [
        { category: 'CLUSTER', 'descriptor.cluster_ip': clusterIp },
        { category: 'SCP', 'descriptor.ip': clusterIp }
    ];
    let target = null;
    try {
        for (const filter of filters) {
            const res = await fetch(`${API_BASE}/api/resource-pool/list?filter=${encodeURIComponent(JSON.stringify(filter))}`);
            const result = await res.json();
            if (result.success && result.data && result.data.length > 0) {
                // 取最新 update_time
                target = result.data.reduce((a, b) =>
                    (b.update_time || '') > (a.update_time || '') ? b : a, result.data[0]);
                break;
            }
        }
        if (!target) {
            showToast('资源池中未找到该集群', 'error');
            return;
        }
        // 先弹一个提示模态，让用户选择：查看关联资源 / 跳转到资源池视图
        showResourceRelationsModal(target._id);
    } catch (e) {
        showToast('查询资源池详情失败: ' + e.message, 'error');
    }
}

// 注册本地环境到资源池（本地视图下的"注册到资源池"按钮触发）
// ==================== 注册到资源池：4 步流程 ====================
// 第 1 步：选择产品类型 + 必填字段（HCI 输 SSH 密码 / SCP 填纳管信息 + 可选关联 HCI IP）
// 第 2 步：触发 collect（HCI SSH 收集）或 search-hci（SCP 关联 HCI UUID）
// 第 3 步：预览所有字段，可再次修改
// 第 4 步：确认提交注册（HCI: category=CLUSTER / SCP: category=SCP）

function showRegisterResourcePoolModal(clusterIp, product) {
    if (!clusterIp) return;
    // 默认按 env 的 product 走，没传则默认 HCI
    const p = (product || 'HCI').toUpperCase();
    const isScp = p === 'SCP';

    const html = `
    <div class="modal" id="register-rp-modal">
        <div class="modal-content" style="max-width:760px">
            <div class="modal-header">
                <h3>注册到资源池 - ${p}</h3>
                <span class="close" onclick="closeModal('register-rp-modal')">&times;</span>
            </div>
            <div class="modal-body" id="register-rp-body">
                <input type="hidden" id="rp-cluster-ip" value="${clusterIp}">
                <input type="hidden" id="rp-product" value="${p}">
                ${isScp ? renderScpStep1(clusterIp) : renderHciStep1(clusterIp)}
            </div>
            <div class="modal-footer">
                <dfx-button onclick="closeModal('register-rp-modal')" data-kind="default" data-label="取消"></dfx-button>
                <button class="btn btn-primary" id="rp-next-btn" onclick="rpStepNext()">${isScp ? '预览' : '收集并预览'}</button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    const modal = document.getElementById('register-rp-modal');
    modal.classList.add('on');
}

// HCI 第 1 步：只输 SSH 密码（其他字段 SSH 收集后自动填）
function renderHciStep1(clusterIp) {
    return `
        <div style="margin-bottom:14px">
            <label style="display:block;margin-bottom:6px;font-weight:600">集群 IP</label>
            <input type="text" value="${clusterIp}" readonly style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px;background:var(--surface-2)">
        </div>
        <div style="margin-bottom:14px">
            <label style="display:block;margin-bottom:6px;font-weight:600">SSH 密码 <span style="color:var(--r)">*</span></label>
            <input type="password" id="rp-password" placeholder="HCI 集群登录密码" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
        </div>
        <div style="background:rgba(234,179,8,0.1);border-left:3px solid var(--y);padding:10px 12px;border-radius:4px;font-size:12px;color:var(--t2)">
            1. 通过 SSH 连接集群自动收集信息（约 30 秒）<br>
            2. SSH 收集后会自动查找/创建 NODE 资源（已存在的复用 _id，不存在才创建）<br>
            3. 预览所有字段，可修改后提交注册（category=CLUSTER）
        </div>`;
}

// SCP 第 1 步：用户直接填 SCP 必填字段（无 SSH 收集），可选填关联 HCI IP
function renderScpStep1(clusterIp) {
    return `
        <div style="margin-bottom:14px">
            <label style="display:block;margin-bottom:6px;font-weight:600">SCP IP</label>
            <input type="text" id="rp-scp-ip" value="${clusterIp}" readonly style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px;background:var(--surface-2)">
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            <div>
                <label style="display:block;margin-bottom:6px;font-weight:600">登录用户名 <span style="color:var(--r)">*</span></label>
                <input type="text" id="rp-user_name" value="admin" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-weight:600">登录密码 <span style="color:var(--r)">*</span></label>
                <input type="password" id="rp-scp-password" placeholder="acmp 用户密码" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-weight:600">版本号 <span style="color:var(--r)">*</span></label>
                <input type="text" id="rp-version" placeholder="如 aCMP5.8.5-2018-01-21_02:22:36" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-weight:600">语言 <span style="color:var(--r)">*</span></label>
                <select id="rp-language" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
                    <option value="zh" selected>zh</option>
                    <option value="en">en</option>
                </select>
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-weight:600">序列号类型 <span style="color:var(--r)">*</span></label>
                <select id="rp-serial_number" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
                    <option value="free" selected>free</option>
                    <option value="standard">standard</option>
                    <option value="pro">pro</option>
                </select>
            </div>
        </div>
        <div style="margin-top:14px;padding:10px 12px;background:rgba(99,102,241,0.08);border-left:3px solid #3d86c6;border-radius:4px">
            <div style="font-weight:600;margin-bottom:6px;color:var(--t1)">可选：关联纳管的 HCI 集群</div>
            <div style="display:flex;gap:8px;align-items:flex-end">
                <div style="flex:1">
                    <label style="display:block;margin-bottom:4px;font-size:12px;color:var(--t2)">HCI 集群 IP</label>
                    <input type="text" id="rp-hci-ip" placeholder="如 198.51.100.49" style="width:100%;padding:6px 8px;border:1px solid var(--input-border);border-radius:6px">
                </div>
                <dfx-button onclick="searchHciForScp()" data-kind="default" data-label="查找 UUID"></dfx-button>
            </div>
            <div id="rp-hci-search-result" style="margin-top:6px;font-size:12px;color:var(--t2)"></div>
            <div id="rp-hci-uuids-box" style="margin-top:8px"></div>
        </div>`;
}

// SCP 第 1 步：查找 HCI UUID
async function searchHciForScp() {
    const hciIp = document.getElementById('rp-hci-ip').value.trim();
    if (!hciIp) { showToast('请输入 HCI IP', 'error'); return; }
    const resultBox = document.getElementById('rp-hci-search-result');
    const uuidsBox = document.getElementById('rp-hci-uuids-box');
    resultBox.textContent = '查找中...';
    try {
        const res = await fetch(`${API_BASE}/api/resource-pool/search-hci`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cluster_ip: hciIp })
        });
        const r = await res.json();
        if (!r.success) throw new Error(r.error || '查找失败');
        if (!r.data) {
            resultBox.innerHTML = `<span style="color:var(--r)">未找到该 HCI 集群，请先在资源池注册 HCI</span>`;
            return;
        }
        resultBox.innerHTML = `✓ 找到 HCI：<code>${r.data._id}</code> 版本 ${r.data.version || '-'} 状态 ${r.data.status || '-'}`;
        // 加入已选 UUID 列表（去重）
        const existing = Array.from(document.querySelectorAll('.rp-hci-uuid-chip')).map(c => c.dataset.uuid);
        if (!existing.includes(r.data._id)) {
            const chip = document.createElement('div');
            chip.className = 'rp-hci-uuid-chip';
            chip.dataset.uuid = r.data._id;
            chip.dataset.ip = hciIp;
            chip.style.cssText = 'display:inline-flex;align-items:center;gap:6px;padding:4px 10px;margin:4px 4px 0 0;background:rgba(99,102,241,0.12);border:1px solid rgba(99,102,241,0.3);border-radius:14px;font-size:12px';
            chip.innerHTML = `<span>${hciIp} → ${r.data._id.substring(0, 8)}...</span><span style="cursor:pointer;color:var(--r)" onclick="this.parentElement.remove()">×</span>`;
            uuidsBox.appendChild(chip);
        }
    } catch (e) {
        resultBox.innerHTML = `<span style="color:var(--r)">查找失败: ${e.message}</span>`;
    }
}

// 步骤切换：第 1 步 → 第 2/3 步（HCI 触发 SSH 收集，SCP 直接进预览）
async function rpStepNext() {
    const product = document.getElementById('rp-product').value;
    const btn = document.getElementById('rp-next-btn');
    btn.disabled = true;
    try {
        if (product === 'HCI') {
            await hciCollectAndPreview();
        } else {
            await scpBuildPreview();
        }
    } catch (e) {
        showToast(e.message, 'error');
        btn.disabled = false;
    }
}

// HCI 第 2/3 步：SSH 收集 + 预览
async function hciCollectAndPreview() {
    const clusterIp = document.getElementById('rp-cluster-ip').value.trim();
    const password = document.getElementById('rp-password').value;
    if (!password) { showToast('请输入 SSH 密码', 'error'); return; }

    const btn = document.getElementById('rp-next-btn');
    btn.textContent = '收集中...';
    btn.disabled = true;

    const res = await fetch(`${API_BASE}/api/resource-pool/collect`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cluster_ip: clusterIp, password })
    });
    const result = await res.json();
    if (!result.success) throw new Error(result.error || '收集失败');

    const f = result.data.editable_fields;
    const ci = result.data.cluster_info;
    const body = document.getElementById('register-rp-body');
    body.innerHTML = `
        <input type="hidden" id="rp-cluster-ip" value="${clusterIp}">
        <input type="hidden" id="rp-product" value="HCI">
        <input type="hidden" id="rp-password-h" value="${password}">
        <div style="margin-bottom:10px;padding:10px 12px;background:rgba(34,197,94,0.08);border-left:3px solid var(--ok);border-radius:4px;font-size:12px;color:var(--t2)">
            ✓ 收集成功：节点 ${ci.node_count} 个，VS ${ci.vs_count} 个，原始版本 ${ci.raw_version || '-'}。下面字段可修改后提交注册。
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            ${renderRegisterField('cluster_ip', '集群 IP', f.cluster_ip)}
            ${renderRegisterField('version', '版本号', f.version)}
            ${renderRegisterField('arch', 'CPU 架构', f.arch)}
            ${renderRegisterField('gateway', '网关', f.gateway)}
            ${renderRegisterField('netmask', '子网掩码', f.netmask)}
            ${renderRegisterField('manage_interface', '管理接口', f.manage_interface)}
            ${renderRegisterField('vs_interface', 'VS 接口', f.vs_interface)}
            ${renderRegisterField('vxlan_interface', 'VXLAN 接口', f.vxlan_interface)}
            ${renderRegisterField('serial_number', '序列号', f.serial_number)}
            ${renderRegisterField('master_node', '主节点 ID', f.master_node)}
            ${renderRegisterField('user_name', '登录用户名', f.user_name)}
            ${renderRegisterField('password', '登录密码', f.password)}
            ${renderRegisterField('ssh_password', 'SSH 密码', f.ssh_password)}
            ${renderRegisterField('language', '语言', f.language)}
            <div style="display:flex;align-items:center;gap:8px;grid-column:1/3">
                <label><input type="checkbox" id="rp-is_virtual" ${f.is_virtual ? 'checked' : ''}> 是否虚拟化</label>
                <label style="margin-left:20px"><input type="checkbox" id="rp-vs" ${f.vs ? 'checked' : ''}> 启用 VS</label>
            </div>
        </div>`;
    btn.textContent = '确认注册';
    btn.onclick = submitRegisterResourcePool;
    btn.disabled = false;
}

// SCP 第 2/3 步：直接进预览（无 SSH 收集）
async function scpBuildPreview() {
    const ip = document.getElementById('rp-scp-ip').value.trim();
    const user_name = document.getElementById('rp-user_name').value.trim();
    const password = document.getElementById('rp-scp-password').value;
    const version = document.getElementById('rp-version').value.trim();
    const language = document.getElementById('rp-language').value;
    const serial_number = document.getElementById('rp-serial_number').value;
    if (!password || !version) { throw new Error('请填写必填字段（密码/版本号）'); }

    const clusters = Array.from(document.querySelectorAll('.rp-hci-uuid-chip'))
        .map(c => c.dataset.uuid);
    if (clusters.length === 0) {
        showToast('请至少关联一个 HCI 集群（输入 HCI IP → 查找 UUID）', 'error');
        return;
    }

    const body = document.getElementById('register-rp-body');
    body.innerHTML = `
        <input type="hidden" id="rp-scp-ip" value="${ip}">
        <input type="hidden" id="rp-product" value="SCP">
        <input type="hidden" id="rp-scp-clusters" value="${clusters.join(',')}">
        <div style="margin-bottom:10px;padding:10px 12px;background:rgba(34,197,94,0.08);border-left:3px solid var(--ok);border-radius:4px;font-size:12px;color:var(--t2)">
            ✓ 预览 SCP 资源字段，可修改后提交注册（category=SCP）。关联 HCI UUID 列表只读。
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">
            ${renderRegisterField('scp-ip', 'SCP IP', ip)}
            ${renderRegisterField('user_name', '登录用户名', user_name)}
            ${renderRegisterField('scp-password', '登录密码', password)}
            ${renderRegisterField('version', '版本号', version)}
            <div>
                <label style="display:block;margin-bottom:6px;font-weight:600">语言</label>
                <select id="rp-language" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
                    <option value="zh" ${language==='zh'?'selected':''}>zh</option>
                    <option value="en" ${language==='en'?'selected':''}>en</option>
                </select>
            </div>
            <div>
                <label style="display:block;margin-bottom:6px;font-weight:600">序列号类型</label>
                <select id="rp-serial_number" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
                    <option value="free" ${serial_number==='free'?'selected':''}>free</option>
                    <option value="standard" ${serial_number==='standard'?'selected':''}>standard</option>
                    <option value="pro" ${serial_number==='pro'?'selected':''}>pro</option>
                </select>
            </div>
        </div>
        <div style="margin-top:12px">
            <label style="display:block;margin-bottom:6px;font-weight:600">关联 HCI UUID 列表（只读）</label>
            <div style="padding:10px;background:var(--surface-2);border:1px solid var(--input-border);border-radius:6px;font-size:12px;color:var(--t2);max-height:120px;overflow:auto">
                ${clusters.length ? clusters.map(u => `<div><code>${u}</code></div>`).join('') : '未关联任何 HCI'}
            </div>
        </div>`;
    const btn = document.getElementById('rp-next-btn');
    btn.textContent = '确认注册';
    btn.onclick = submitRegisterResourcePool;
    btn.disabled = false;
}

function renderRegisterField(id, label, value) {
    return `<div>
        <label style="display:block;margin-bottom:6px;font-weight:600">${label}</label>
        <input type="text" id="rp-${id}" value="${value || ''}" style="width:100%;padding:8px;border:1px solid var(--input-border);border-radius:6px">
    </div>`;
}

// 第 4 步：确认提交注册
async function submitRegisterResourcePool() {
    const product = document.getElementById('rp-product').value;
    const btn = document.getElementById('rp-next-btn');
    btn.disabled = true;
    btn.textContent = '注册中...';
    const rpTarget = product === 'HCI' ? (document.getElementById('rp-cluster-ip') || {}).value : (document.getElementById('rp-scp-ip') || {}).value;
    const rpOpId = envOpsStart('rp_register', rpTarget || '-');
    try {
        let body;
        if (product === 'HCI') {
            const clusterIp = document.getElementById('rp-cluster-ip').value;
            const password = document.getElementById('rp-password-h').value;
            const overrides = {};
            ['cluster_ip', 'version', 'arch', 'gateway', 'netmask', 'manage_interface', 'vs_interface',
             'vxlan_interface', 'serial_number', 'master_node', 'user_name', 'password', 'ssh_password', 'language'
            ].forEach(k => {
                const el = document.getElementById('rp-' + k);
                if (el && el.value !== null && el.value !== '') overrides[k] = el.value;
            });
            const isVirtualEl = document.getElementById('rp-is_virtual');
            const vsEl = document.getElementById('rp-vs');
            if (isVirtualEl) overrides.is_virtual = !!isVirtualEl.checked;
            if (vsEl) overrides.vs = !!vsEl.checked;
            body = { category: 'CLUSTER', descriptor: { product: 'hci', cluster_ip: clusterIp, password, overrides } };
        } else {
            const ip = document.getElementById('rp-scp-ip').value.trim();
            const user_name = document.getElementById('rp-user_name').value.trim();
            const password = document.getElementById('rp-scp-password').value;
            const version = document.getElementById('rp-version').value.trim();
            const language = document.getElementById('rp-language').value;
            const serial_number = document.getElementById('rp-serial_number').value;
            // 预览重建 DOM 时把步骤 1 的 .rp-hci-uuid-chip 整段销毁了，这里不能再按类名查
            // （会永远得到空数组，注册成功但纳管关系静默丢失）。改读预览时写下的隐藏域。
            const clusters = (document.getElementById('rp-scp-clusters')?.value || '')
                .split(',').filter(Boolean);
            body = {
                category: 'SCP',
                descriptor: { ip, user_name, password, version, language, serial_number, clusters }
            };
        }
        const res = await fetch(`${API_BASE}/api/resource-pool/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });
        const result = await res.json();
        if (!result.success) throw new Error(result.error || '注册失败');
        envOpsFinish(rpOpId, 'success', result.message || '注册成功');
        showToast(result.message || '注册成功', 'success');
        closeModal('register-rp-modal');
        loadEnvData();
    } catch (e) {
        envOpsFinish(rpOpId, 'failed', e.message);
        showToast('注册失败: ' + e.message, 'error');
        btn.disabled = false;
        btn.textContent = '确认注册';
    }
}

// 释放资源池中资源
async function unlockResourcePool(resourceId) {
    if (!resourceId) return;
    if (!confirm('确认释放该资源？占用用户将被解除。')) return;
    try {
        const res = await fetch(`${API_BASE}/api/resource-pool/unlock`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ r_ids: resourceId })
        });
        const result = await res.json();
        if (!result.success) throw new Error(result.error || '释放失败');
        showToast(`已释放 ${result.data.total} 个资源`, 'success');
        loadResourcePoolData();
    } catch (e) {
        showToast('释放失败: ' + e.message, 'error');
    }
}

// 删除资源池资源（含 dry-run 二次确认）
async function deleteResourcePool(resourceId) {
    if (!resourceId) return;
    if (!confirm(`确认删除资源 ${resourceId.substring(0, 8)}...？\n如果是 HCI 集群，将级联删除关联的 NODE 与 STORAGE。`)) return;

    try {
        // 1. dry-run 查询关联资源
        const dryRes = await fetch(`${API_BASE}/api/resource-pool/delete?id=${encodeURIComponent(resourceId)}&dry_run=1`, { method: 'DELETE' });
        const dryResult = await dryRes.json();
        if (!dryResult.success) throw new Error(dryResult.error || '查询关联资源失败');

        const data = dryResult.data;
        const summary = [];
        if (data.cluster) {
            summary.push(`集群 ${data.cluster.host || ''} (版本 ${data.cluster.version || '-'})`);
            summary.push(`关联 NODE: ${(data.nodes || []).length} 个`);
            summary.push(`关联 STORAGE: ${(data.storages || []).length} 个`);
        }
        const confirmMsg = `将永久删除以下资源：\n\n${summary.join('\n')}\n\n此操作不可撤销，确认继续？`;
        if (!confirm(confirmMsg)) return;

        // 2. 正式删除
        const delRes = await fetch(`${API_BASE}/api/resource-pool/delete?id=${encodeURIComponent(resourceId)}`, { method: 'DELETE' });
        const delResult = await delRes.json();
        if (!delResult.success) throw new Error(delResult.error || '删除失败');
        showToast('删除成功', 'success');
        loadResourcePoolData();
    } catch (e) {
        showToast('删除失败: ' + e.message, 'error');
    }
}

// 从资源池导入环境到本地（复用现有 /api/environments/import）
async function importFromResourcePool(host, resourceId) {
    if (!host) {
        showToast('资源缺少 host 信息，无法导入', 'error');
        return;
    }
    if (!confirm(`确认将资源池集群 ${host} 导入到本地环境列表？`)) return;
    try {
        const res = await fetch(`${API_BASE}/api/environments/import`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clusters: [{ cluster_ip: host }] })
        });
        const result = await res.json();
        if (result.success || result.code === 0) {
            showToast('导入成功', 'success');
        } else {
            throw new Error(result.error || result.msg || '导入失败');
        }
    } catch (e) {
        showToast('导入失败: ' + e.message, 'error');
    }
}

// 查看关联资源（NODE/STORAGE）
async function showResourceRelationsModal(resourceId) {
    if (!resourceId) return;
    const html = `
    <div class="modal" id="rp-relations-modal">
        <div class="modal-content" style="max-width:640px">
            <div class="modal-header">
                <h3>关联资源</h3>
                <span class="close" onclick="closeModal('rp-relations-modal')">&times;</span>
            </div>
            <div class="modal-body" id="rp-relations-body">
                <div class="loading" style="padding:40px;text-align:center"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>
            </div>
            <div class="modal-footer">
                <dfx-button onclick="closeModal('rp-relations-modal')" data-kind="default" data-label="关闭"></dfx-button>
            </div>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    document.getElementById('rp-relations-modal').classList.add('on');

    try {
        const dryRes = await fetch(`${API_BASE}/api/resource-pool/delete?id=${encodeURIComponent(resourceId)}&dry_run=1`, { method: 'DELETE' });
        const dryResult = await dryRes.json();
        if (!dryResult.success) throw new Error(dryResult.error || '查询失败');

        const data = dryResult.data;
        const body = document.getElementById('rp-relations-body');
        if (!data.cluster) {
            body.innerHTML = '<div class="empty"><dfx-state data-kind="empty" data-label="资源不存在或已被删除"></dfx-state></div>';
            return;
        }
        const nodes = (data.nodes || []).map(id => `<li style="font-family:monospace;font-size:12px;color:var(--t2)">${id}</li>`).join('');
        const storages = (data.storages || []).map(s => `<li>${s.name || s._id} <span style="color:var(--t2);font-size:12px">(${s._id})</span></li>`).join('');
        body.innerHTML = `
            <div style="margin-bottom:14px">
                <strong>集群：</strong>${data.cluster.cluster_ip || data.cluster.host || '-'} <span style="color:var(--t2)">版本 ${data.cluster.version || '-'}</span>
            </div>
            <div style="margin-bottom:14px">
                <strong>关联 NODE (${(data.nodes || []).length})：</strong>
                <ul style="margin-top:6px;max-height:180px;overflow-y:auto">${nodes || '<li style="color:var(--t2)">无</li>'}</ul>
            </div>
            <div>
                <strong>关联 STORAGE (${(data.storages || []).length})：</strong>
                <ul style="margin-top:6px;max-height:180px;overflow-y:auto">${storages || '<li style="color:var(--t2)">无</li>'}</ul>
            </div>`;
    } catch (e) {
        document.getElementById('rp-relations-body').innerHTML = `<div class="empty" style="color:var(--r)">加载失败: ${e.message}</div>`;
    }
}

// 通用模态关闭函数（如不存在则补充）
if (typeof closeModal === 'undefined') {
    window.closeModal = function(modalId) {
        const m = document.getElementById(modalId);
        if (m) m.remove();
    };
}


function renderEnvActionMenuItems(env, product) {
    const monitorEnabled = env.monitor_enabled === 1;
    const key = escapeEnvDrawerAttr(env.env_key || env.cluster_ip || '');
    const ip = escapeEnvDrawerAttr(env.cluster_ip || '');
    if (product === 'ACG') {
        return `<div class="dropdown-item" onclick="openAcgEditModal('${key}')">编辑环境</div>
            <div class="dropdown-item" onclick="probeAcgEnv('${key}')">探活</div>
            <div class="dropdown-item" data-upgrade-ip="${escapeHtml(env.cluster_ip || '')}" onclick="PlatformUpgrade.open(this.dataset.upgradeIp)">升级</div>
            <div class="dropdown-item" onclick="deleteEnvironment('${key}')" style="color:var(--r,#e74c3c)">删除环境</div>`;
    }
    return `<div class="dropdown-item" onclick="showSuitesForEnv('${ip}')">测试套</div>
        ${ip ? `<div class="dropdown-item" onclick="${monitorEnabled ? 'goMonitorProcesses' : 'PlatformMonitor.open'}('${ip}'${monitorEnabled ? ', true' : ''})">
            ${monitorEnabled ? '配置监控' : '接入监控'}
        </div>
        ${monitorEnabled ? `<div class="dropdown-item" onclick="disableMonitor('${ip}')">停用监控</div>` : ''}
        <div class="dropdown-item" data-upgrade-ip="${escapeHtml(env.cluster_ip || '')}" onclick="PlatformUpgrade.open(this.dataset.upgradeIp)">升级</div>
        <div class="dropdown-item" onclick="openGcModal('${ip}')">存储垃圾处理</div>
        ${product === 'HCI' ? `<div class="dropdown-item" onclick="openLogServerModal('${ip}')">部署日志服务器</div>` : ''}
        ${(product === 'HCI' || product === 'SCP') ? (registeredClusterIpsSet.has(env.cluster_ip)
            ? `<div class="dropdown-item" onclick="updateResourcePool('${ip}')">更新资源池</div>
               <div class="dropdown-item" onclick="viewResourcePoolDetailByIp('${ip}')">查看资源池详情</div>`
            : `<div class="dropdown-item" onclick="showRegisterResourcePoolModal('${ip}', '${product}')">注册到资源池</div>`) : ''}` : ''}
        <div class="dropdown-item" onclick="deleteEnvironment('${key}')" style="color:var(--r,#e74c3c)">删除环境</div>`;
}

function renderEnvGroupRow(env) {
    const product = normalizeProductName(env.product);

    // 升级状态
    const upgradeInfo = upgradingEnvironments[env.cluster_ip];
    const isUpgrading = !!upgradeInfo && upgradeInfo.status === 'running';

    let statusDisplay = env.status || '-';
    let statusClass = env.status === '使用中' ? 'running' : env.status === '空闲' ? 'idle' : 'error';
    if (isUpgrading) {
        statusDisplay = `<span style="background:rgba(234,179,8,0.15);color:var(--y);cursor:pointer" onclick="showUpgradeModal('${env.cluster_ip}')" title="点击查看升级日志">● 升级中</span>`;
        statusClass = '';
    } else if (env.status) {
        statusDisplay = `<span class="st ${statusClass}">${env.status}</span>`;
    }

    // 节点健康
    let nodeHealth = '-';
    if (env.node_health && env.node_health !== '-') {
        const [normal, total] = env.node_health.split('/').map(Number);
        const allHealthy = normal === total;
        const healthColor = allHealthy ? 'var(--g)' : (normal > 0 ? 'var(--o)' : 'var(--r)');
        nodeHealth = `<span style="color:${healthColor};font-weight:600">${env.node_health}</span>`;
    }

    // 监控采集：与看板同一判据（有采集节点即为已采集）
    const monitorEnabled = Number(env.monitor_node_count) > 0;
    // 节点数直接用后端同一判据，避免 ACG（节点登记在 node_ips）显示不出节点数
    const monitorNodeCount = Number(env.monitor_node_count) || 0;
    const nodeCountBadge = monitorNodeCount > 0
        ? ` <span style="color:var(--c);font-size:11px">(${monitorNodeCount}节点)</span>` : '';
    const monitorBadge = monitorEnabled
        ? `<span class="st" style="background:rgba(16,185,129,0.15);color:var(--g)">已采集${nodeCountBadge}</span>`
        : `<span class="st" style="background:rgba(79, 143, 207, 0.1);color:#8b949e">未采集</span>`;

    // 告警
    const isHci = (env.product || '').toLowerCase().includes('hci');
    const alerts = env.alerts || {};
    const offlineCount = (alerts.offlineNodes || []).length;
    const storageCount = (alerts.storageAlerts || []).length;
    const hasAlert = isHci && (offlineCount > 0 || storageCount > 0);
    const alertLines = [];
    if (offlineCount > 0) alertLines.push(`【节点离线】${alerts.offlineNodes.join(', ')}`);
    if (storageCount > 0) alertLines.push(`【存储告警】\n${alerts.storageAlerts.join('\n')}`);
    const alertTitle = hasAlert ? alertLines.join('\n') : '';
    const alertBadge = hasAlert
        ? `<span class="env-alert-badge" title="${alertTitle}" style="display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;background:var(--r);border-radius:50%;margin-left:6px;cursor:pointer;font-size:12px;font-weight:bold;color:#fff;line-height:1;animation:alertPulse 2s infinite;flex-shrink:0">!</span>`
        : '';


    return `<div class="env-group-row">
        <button type="button" class="env-group-ip env-group-open" aria-haspopup="dialog" data-env-detail-key="${escapeEnvDrawerAttr(env.env_key || env.cluster_ip || env.manage_ip)}" onclick="openEnvDrawerFromGroup(this)">${escapeHtml(env.cluster_ip || (env.env_type === 'SINGLE' ? (env.display_name || env.manage_ip || env.env_name || `单节点 #${env.env_id || '-'}`) : '-'))}</button>
        <span class="env-group-status">${statusDisplay}${alertBadge}</span>
        <span class="env-group-user">${env.user_info || '-'}</span>
        <span class="env-group-purpose">${env.purpose || '-'}</span>
        <span class="env-group-arch">${env.arch || '-'}</span>
        <span class="env-group-node">${nodeHealth}</span>
        <span class="env-group-monitor">${monitorBadge}</span>
        <span class="env-group-actions">
            <div class="dropdown-wrap" style="display:inline-block;position:relative">
                <button class="action-btn" onclick="toggleDropdown(this)" style="font-size:12px;padding:5px 11px">更多 ▾</button>
                <div class="dropdown-menu" style="display:none">
                    ${renderEnvActionMenuItems(env, product)}
                </div>
            </div>
        </span>
    </div>`;
}

function renderGroupHeader(groupInfo) {
    const { displayParts, dimensions } = groupInfo;
    return dimensions.map((dim, di) => {
        const val = displayParts[di];
        if (dim === 'product') {
            const color = val === 'SCP' ? '#4f8fcf' : val === 'SKE' ? '#f59e0b' : 'var(--g)';
            return `<span class="env-group-product" style="color:${color}">${val}</span>`;
        } else if (dim === 'version') {
            return `<span class="env-group-version">${val}</span>`;
        } else if (dim === 'group_info') {
            const color = val === '稳定性' ? '#3b82f6' : val === '性能' ? 'var(--y)' : val === '可靠性' ? '#4f8fcf' : 'var(--t2)';
            return `<span style="background:${color}20;color:${color};padding:2px 8px;border-radius:8px;font-size:12px">${val}</span>`;
        } else {
            const dimDef = envDataView?.getGroupView()?.dimensions?.find(d => d.key === dim);
            const label = dimDef ? dimDef.label : dim;
            return `<span>${label}: ${val}</span>`;
        }
    }).join('<span style="color:var(--t3);margin:0 2px">·</span>');
}

function renderGroupStatus(envs) {
    const statusCounts = { running: 0, idle: 0, error: 0, upgrading: 0 };
    envs.forEach(env => {
        if (upgradingEnvironments[env.cluster_ip]) statusCounts.upgrading++;
        else if (env.status === '使用中') statusCounts.running++;
        else if (env.status === '空闲') statusCounts.idle++;
        else statusCounts.error++;
    });
    return [
        statusCounts.running > 0 ? `<span style="color:#3b82f6">${statusCounts.running}使用中</span>` : '',
        statusCounts.idle > 0 ? `<span style="color:var(--g)">${statusCounts.idle}空闲</span>` : '',
        statusCounts.error > 0 ? `<span style="color:var(--r)">${statusCounts.error}异常</span>` : '',
        statusCounts.upgrading > 0 ? `<span style="color:var(--y)">${statusCounts.upgrading}升级中</span>` : ''
    ].filter(Boolean).join(' ');
}

// 从完整版本字符串中提取纯数字版本（如 6.12.0_B build 2026-05-11 01:16:47 → 6.12.0）
// 也支持前缀字母的版本（如 SCP6.12.0_B → 6.12.0, SKE2.3.0_Business_P → 2.3.0）
function extractShortVersion(version) {
    if (!version) return '';
    const match = version.match(/(\d+\.\d+\.\d+)/);
    return match ? match[1] : '';
}

// ==================== 批量选择 ====================
function renderEnvCheckboxCell(env) {
    const key = envSelectionKey(env);
    if (!key) return "<td class='st-checkbox-td'></td>";
    const checked = envSelectedKeys.has(key) ? ' checked' : '';
    const label = env.cluster_ip || env.display_name || env.manage_ip || key;
    return `<td class='st-checkbox-td'><input type='checkbox' class='env-batch-cb' data-env-key='${escapeEnvDrawerAttr(key)}'${checked} aria-label='选择环境 ${escapeEnvDrawerAttr(label)}' onchange='onEnvCheckboxChange(this)'></td>`;
}

function onEnvCheckboxChange(checkbox) {
    const key = checkbox.dataset.envKey;
    if (!key) return;
    if (checkbox.checked) envSelectedKeys.add(key);
    else envSelectedKeys.delete(key);
    updateEnvBatchBar();
}

function toggleEnvSelectAll(checked) {
    if (envBatchBusy) return;
    for (const env of envFilteredData) {
        const key = envSelectionKey(env);
        if (!key) continue;
        if (checked) envSelectedKeys.add(key);
        else envSelectedKeys.delete(key);
    }
    document.querySelectorAll('#env-data-view-container .env-batch-cb').forEach(checkbox => {
        checkbox.checked = envSelectedKeys.has(checkbox.dataset.envKey);
    });
    updateEnvBatchBar();
}

function pruneEnvSelection(rows = envFilteredData) {
    const keys = new Set((rows || []).map(envSelectionKey).filter(Boolean));
    for (const key of [...envSelectedKeys]) {
        if (!keys.has(key)) envSelectedKeys.delete(key);
    }
}

function updateEnvBatchBar() {
    // 标题已移空：没有批量操作条时整行隐藏，避免表格上方多出一条空白
    const heading = document.querySelector('#env-tab-list .env-list-heading');
    if (heading) heading.hidden = envSelectedKeys.size === 0;
    const bar = document.getElementById('env-batch-bar');
    if (!bar) return;
    if (envDataSource === 'pool') envSelectedKeys.clear();
    const count = envSelectedKeys.size;
    const total = envFilteredData.length;
    bar.hidden = count === 0;
    const list = document.querySelector('#env-data-view-container .console-list');
    if (list) list.classList.toggle('env-has-selection', count > 0);
    const countEl = document.getElementById('env-batch-count');
    if (countEl) countEl.textContent = `已选 ${count} 个环境`;
    const button = document.getElementById('env-batch-delete-btn');
    if (button) button.disabled = envBatchBusy || count === 0;
    const header = document.querySelector('#env-data-view-container .st-checkbox-header');
    if (header) {
        header.setAttribute('aria-label', '选择全部筛选结果');
        header.disabled = envBatchBusy;
        header.checked = total > 0 && count === total;
        header.indeterminate = count > 0 && count < total;
    }
}

async function deleteSelectedEnvironments() {
    if (envBatchBusy) return;
    const keys = [...envSelectedKeys];
    if (!keys.length) {
        showToast('请先勾选要删除的环境', 'info');
        return;
    }
    const product = window.PlatformProduct?.current();
    const scope = product ? `${product.toUpperCase()} ` : '';
    if (!confirm(`确认批量删除选中的 ${keys.length} 个${scope}环境吗？\n\n仅从当前产品的 env_info 表移除环境记录，历史测试/巡检/升级记录会保留。`)) return;

    envBatchBusy = true;
    updateEnvBatchBar();
    try {
        const res = await fetch(`${API_BASE}/api/environments/batch-remove`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ env_keys: keys })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            throw new Error(data.error || data.message || `HTTP ${res.status}`);
        }
        const removed = Number(data.removed) || 0;
        const failed = Number(data.failed) || 0;
        if (removed) keys.forEach(key => envSelectedKeys.delete(key));
        showToast(`批量删除完成：已删除 ${removed} 个${failed ? `，失败 ${failed} 个` : ''}`, failed ? 'warning' : 'success');
        await loadEnvData();
    } catch (err) {
        showToast('批量删除失败: ' + err.message, 'error');
    } finally {
        envBatchBusy = false;
        updateEnvBatchBar();
    }
}

// ==================== 表格渲染（SmartTable renderCell 回调） ====================
function renderEnvTableCell(env, col) {
    const key = col.key;

    if (key === 'cluster_ip') {
        const address = env.cluster_ip || env.manage_ip;
        const title = env.env_name || env.display_name || address || '单节点';
        const subtitle = address && address !== title ? `<span class="env-list-address">${escapeHtml(address)}</span>` : '';
        return `<td><div class="env-list-identity">
            <span class="env-list-icon">${envDrawerIcon('server')}</span>
            <span><span class="env-list-name" title="${escapeEnvDrawerAttr(title)}">${escapeHtml(title)}</span>${subtitle}</span>
        </div></td>`;
    }

    if (key === 'product') {
        const product = normalizeProductName(env.product);
        const isHci = product === 'HCI';
        const alerts = env.alerts || {};
        const offlineCount = (alerts.offlineNodes || []).length;
        const storageCount = (alerts.storageAlerts || []).length;
        const hasAlert = isHci && (offlineCount > 0 || storageCount > 0);
        const alertLines = [];
        if (offlineCount > 0) alertLines.push(`【节点离线】${alerts.offlineNodes.join(', ')}`);
        if (storageCount > 0) alertLines.push(`【存储告警】\n${alerts.storageAlerts.join('\n')}`);
        const alertTitle = hasAlert ? alertLines.join('\n') : '';
        const alertBadge = hasAlert
            ? `<span class="env-list-alert" title="${escapeEnvDrawerAttr(alertTitle)}" aria-label="${escapeEnvDrawerAttr(alertTitle)}">${envDrawerIcon('alert')}</span>`
            : '';
        return `<td><span class="env-list-product">${escapeHtml(product)}</span>${alertBadge}</td>`;
    }

    if (key === 'status') {
        const upgradeInfo = upgradingEnvironments[env.cluster_ip];
        const isUpgrading = !!upgradeInfo && upgradeInfo.status === 'running';
        let statusDisplay = env.status || '-';
        if (isUpgrading) {
            statusDisplay = `<span class="st upgrading" style="background:rgba(234,179,8,0.15);color:var(--y);cursor:pointer" onclick="showUpgradeModal('${env.cluster_ip}')" title="点击查看升级日志">● 升级中</span>`;
        } else if (env.status) {
            const statusClass = env.status === '使用中' ? 'running' : env.status === '空闲' ? 'idle' : 'error';
            statusDisplay = `<span class="st ${statusClass}">${escapeHtml(env.status)}</span>`;
        }
        return `<td>${statusDisplay}</td>`;
    }

    if (key === 'version') {
        return `<td>${escapeHtml(env.version || '-')}</td>`;
    }

    if (key === 'location') {
        const v = env.location || '-';
        if (v === '-') return `<td style="color:var(--t2)">-</td>`;
        // SCP 位置形如 "198.51.100.49 @ 24-F-A02"，用 cyan 突出 HCI 集群 IP，机架位置用 t2 弱化
        const m = /^([\d.]+)\s*@\s*(.+)$/.exec(v);
        if (m) {
            return `<td><span style="color:var(--c);font-weight:600">${m[1]}</span> <span style="color:var(--t2)">@ ${m[2]}</span></td>`;
        }
        // HCI 多节点位置用 " | " 分隔时，每个位置用淡色分隔符
        const parts = v.split(' | ');
        if (parts.length > 1) {
            return `<td>${parts.map(p => `<span style="color:var(--t)">${p}</span>`).join('<span style="color:var(--t2)"> | </span>')}</td>`;
        }
        return `<td>${v}</td>`;
    }

    if (key === 'node_health') {
        let nodeHealth = '-';
        if (env.node_health && env.node_health !== '-') {
            const [normal, total] = env.node_health.split('/').map(Number);
            const allHealthy = normal === total;
            const healthColor = allHealthy ? 'var(--g)' : (normal > 0 ? 'var(--o)' : 'var(--r)');
            nodeHealth = `<span style="color:${healthColor};font-weight:600">${env.node_health}</span>`;
        }
        return `<td>${nodeHealth}</td>`;
    }

    if (key === 'monitor') {
        const monitorEnabled = Number(env.monitor_node_count) > 0;
        const monitorNodeCount = Number(env.monitor_node_count) || 0;
        const nodeCountBadge = monitorNodeCount > 0
            ? ` <span style="color:var(--c);font-size:11px">(${monitorNodeCount}节点)</span>` : '';
        const monitorBadge = monitorEnabled
            ? `<span class="st" style="background:rgba(16,185,129,0.15);color:var(--g)">已采集${nodeCountBadge}</span>`
            : `<span class="st" style="background:rgba(79, 143, 207, 0.1);color:#8b949e">未采集</span>`;
        return `<td>${monitorBadge}</td>`;
    }

    if (key === 'online') {
        const alerts = env.alerts || {};
        const offlineNodes = alerts.offlineNodes || [];
        if (offlineNodes.length > 0) {
            return `<td><span style="color:var(--r)">❌ ${offlineNodes.length}离线</span></td>`;
        }
        return `<td><span style="color:var(--g)">✅</span></td>`;
    }

    if (key === 'storage') {
        const alerts = env.alerts || {};
        const storageAlerts = alerts.storageAlerts || [];
        if (storageAlerts.length > 0) {
            const first = storageAlerts[0] || '';
            const match = first.match(/(\d+)%/);
            if (match) {
                const pct = parseInt(match[1]);
                const color = pct >= 95 ? 'var(--r)' : pct >= 85 ? 'var(--o)' : 'var(--g)';
                return `<td><span style="color:${color}">${match[0]}</span></td>`;
            }
            return `<td>${first}</td>`;
        }
        return `<td><span style="color:var(--g)">✅</span></td>`;
    }

    if (key === 'upgrade_status') {
        const upgradeInfo = upgradingEnvironments[env.cluster_ip];
        if (upgradeInfo && upgradeInfo.status === 'running') {
            return `<td><span style="color:var(--y)">⏳ 升级中</span></td>`;
        }
        return `<td>—</td>`;
    }

    if (key === 'actions') {
        const product = normalizeProductName(env.product);
        const monitorEnabled = env.monitor_enabled === 1;
        // 单节点环境导入时 cluster_ip 已填 manage_ip，所有按 cluster_ip 走的链路都能用，
        // 这里不再对单节点隐藏操作按钮；"启用监控"放在"更多 ▾"下拉菜单里
        return `<td>
            <div class="dropdown-wrap" style="display:inline-block;position:relative">
                <button type="button" class="action-btn env-more-button" title="更多操作" onclick="toggleDropdown(this)" aria-label="更多操作">${envDrawerIcon('more')}</button>
                <div class="dropdown-menu" style="display:none">
                    ${renderEnvActionMenuItems(env, product)}
                </div>
            </div>
        </td>`;
    }

    // 类型：ACG 走接入时选的固定分类（env_info.env_category），其余产品走硬件库分组。
    // 列表默认渲染取的是 env[col.key]，这里必须显式给值，否则 ACG 下这一列恒为空。
    if (key === 'group_info') {
        const value = (isAcgEnv(env) || isAcgProduct())
            ? (env.category || '未分类')
            : (env.group_info || '未分组');
        return `<td>${escapeHtml(value)}</td>`;
    }

    // 通用字段渲染
    return `<td>${env[key] ?? '-'}</td>`;
}


// ==================== 环境详情抽屉 ====================
function envDrawerIcon(kind) {
    const shapes = {
        server: '<rect x="3" y="3" width="18" height="8" rx="2"/><rect x="3" y="13" width="18" height="8" rx="2"/><path d="M7 7h.01M7 17h.01"/>',
        more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
        alert: '<path d="M12 9v4m0 4h.01M10.3 3.9 2.5 17.5A2 2 0 0 0 4.2 20h15.6a2 2 0 0 0 1.7-2.5L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
    };
    return `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[kind]}</svg>`;
}

function escapeEnvDrawerAttr(value) {
    return escapeHtml(String(value ?? '')).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function openEnvDrawerFromGroup(button) {
    const env = envDataCache.find(row => String(row.env_key || row.cluster_ip || row.manage_ip) === button.dataset.envDetailKey);
    if (env) openEnvDrawer(env, button);
}

function closeEnvDrawer(restoreFocus = true) {
    const dialog = document.getElementById('env-detail-drawer');
    envDrawerRequest?.abort();
    envDrawerRequest = null;
    if (dialog?.open) dialog.close();
    const origin = envDrawerOrigin;
    envDrawerOrigin = null;
    if (restoreFocus && origin) {
        const row = origin.rowKey && document.querySelector(
            `#env-data-view-container tr.st-open-row[data-row-key="${CSS.escape(origin.rowKey)}"]`
        );
        (origin.element?.isConnected ? origin.element : row || document.getElementById('env-list-title'))?.focus({ preventScroll: true });
    }
}

function renderEnvDrawerSummary(container, env, detail = {}) {
    const cluster = detail.cluster || {};
    const info = detail.env || {};
    const fields = [
        ['环境地址', env.cluster_ip || env.manage_ip],
        ['产品', normalizeProductName(env.product || cluster.product)],
        ['状态', env.status || cluster.cluster_status],
        ['版本', env.version || cluster.solutions_version],
        ['环境类型', env.env_type === 'SINGLE' ? '单节点' : cluster.env_type || env.env_type],
        ['架构', env.arch || cluster.arch],
        ['使用人', env.user_info || cluster.user_info],
        ['分组', env.group_info || cluster.group_info],
        ['位置', env.location || cluster.location],
        ['节点数量', cluster.node_count],
        ['节点健康', env.node_health || detail.node_health],
        ['监控采集', Number(env.monitor_node_count) > 0 ? `已采集（${env.monitor_node_count} 个节点）` : '未采集'],
        ['日志服务器', env.log_server_ip || info.log_server_ip],
        ['用途', env.purpose || cluster.purpose],
        ['备注', env.remark || cluster.remark],
        ['解决方案', cluster.solutions],
        ['解决方案版本', cluster.solutions_version !== env.version ? cluster.solutions_version : ''],
        ['组件类型', cluster.component_type],
        ['创建时间', cluster.create_time],
        ['更新时间', cluster.update_time],
    ];
    container.innerHTML = fields.filter(([,value]) => value != null && value !== '' && value !== '-').map(([label, value]) =>
        `<div><dt>${label}</dt><dd>${escapeHtml(String(value))}</dd></div>`
    ).join('');
}

async function envDrawerJson(path, signal, body) {
    const options = body ? {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
    } : { signal };
    const response = await fetch(API_BASE + path, options);
    const data = await response.json();
    if (!response.ok || data.success === false || data.error) {
        throw new Error(data.error || '请求失败（HTTP ' + response.status + '）');
    }
    return data;
}

function parseAcgNodeIps(env) {
    try {
        const value = env?.node_ips;
        if (Array.isArray(value)) return value.filter(Boolean);
        if (typeof value === 'string' && value.trim()) {
            const parsed = JSON.parse(value);
            if (Array.isArray(parsed)) return parsed.filter(Boolean);
        }
    } catch (_) { /* ignore malformed cache */ }
    return [];
}

function renderAcgEnvDrawer(dialog, env, origin) {
    if (!dialog.open) envDrawerOrigin = { element: origin, rowKey: origin?.closest('tr')?.dataset.rowKey, env };
    const name = env.display_name || env.cluster_ip || 'ACG 环境';
    dialog.querySelector('.env-drawer-icon').innerHTML = envDrawerIcon('server');
    dialog.querySelector('#env-drawer-name').textContent = name;
    dialog.querySelector('#env-drawer-address').textContent = env.cluster_ip && env.cluster_ip !== name ? env.cluster_ip : '';
    const body = dialog.querySelector('#env-drawer-content');
    const fields = [
        ['环境地址', env.cluster_ip],
        ['产品', 'ACG'],
        ['状态', env.status],
        ['版本', env.version],
        ['架构', env.arch],
        ['环境类型', env.env_type === 'SINGLE' ? '单节点' : '集群'],
        ['类型', env.category],
        ['节点数量', env.node_count],
        ['使用人', env.user_info],
        ['维护人', env.maintainer],
        ['用途', env.purpose],
        ['日志服务器', env.log_server_ip],
        ['探活结果', env.probe_status === 'online' ? '在线' : env.probe_status === 'offline' ? '离线' : '未探活'],
        ['探活时间', env.probe_at],
        ['探活错误', env.probe_error],
        ['更新时间', env.update_time],
    ];
    const nodes = parseAcgNodeIps(env);
    const key = escapeEnvDrawerAttr(env.env_key || '');
    body.innerHTML = `
        <section class="env-drawer-section">
            <h3>基本信息</h3>
            <dl class="env-drawer-fields">${fields.filter(([, value]) => value != null && value !== '' && value !== '-').map(([label, value]) =>
                `<div><dt>${label}</dt><dd>${escapeHtml(String(value))}</dd></div>`).join('')}</dl>
        </section>
        <section class="env-drawer-section">
            <div class="env-drawer-section-head"><h3>节点清单</h3><span class="env-drawer-node-count">共 ${nodes.length} 个</span></div>
            <div class="env-drawer-nodes">${nodes.length
                ? `<table class="console-list"><thead><tr><th>节点 IP</th></tr></thead><tbody>${nodes.map(ip =>
                    `<tr><td class="env-node-ip">${escapeHtml(String(ip))}</td></tr>`).join('')}</tbody></table>`
                : '<dfx-state data-kind="empty" data-label="暂无节点信息，请先探活"></dfx-state>'}</div>
        </section>
        <section class="env-drawer-section">
            <h3>操作</h3>
            <div class="env-drawer-actions">
                <button type="button" class="action-btn primary" onclick="openAcgEditModal('${key}')">编辑环境</button>
                <button type="button" class="action-btn" onclick="probeAcgEnv('${key}')">探活</button>
                <button type="button" class="action-btn" onclick="PlatformUpgrade.open('${escapeEnvDrawerAttr(env.cluster_ip || '')}')">升级</button>
            </div>
        </section>`;
    body.scrollTop = 0;
    if (!dialog.open) dialog.showModal();
}

async function openEnvDrawer(env, origin) {
    const dialog = document.getElementById('env-detail-drawer');
    if (!dialog) return;
    envDrawerRequest?.abort();
    if (isAcgEnv(env)) {
        renderAcgEnvDrawer(dialog, env, origin);
        return;
    }
    const request = new AbortController();
    envDrawerRequest = request;
    if (!dialog.open) envDrawerOrigin = { element: origin, rowKey: origin?.closest('tr')?.dataset.rowKey, env };

    const address = env.cluster_ip || env.manage_ip;
    const name = env.env_name || env.display_name || address || '单节点';
    dialog.querySelector('.env-drawer-icon').innerHTML = envDrawerIcon('server');
    dialog.querySelector('#env-drawer-name').textContent = name;
    dialog.querySelector('#env-drawer-address').textContent = address && address !== name ? address : '';
    const body = dialog.querySelector('#env-drawer-content');
    body.innerHTML = `
        <section class="env-drawer-section">
            <h3>基本信息</h3>
            <dl class="env-drawer-fields"></dl>
        </section>
        <section class="env-drawer-section">
            <div class="env-drawer-section-head"><h3>节点清单</h3><span class="env-drawer-node-count"></span></div>
            <div class="env-drawer-nodes"><dfx-state data-kind="loading" data-label="加载节点中..."></dfx-state></div>
        </section>
        <section class="env-drawer-section env-drawer-hardware" hidden>
            <h3>节点硬件详情</h3>
            <div class="env-drawer-hardware-content"></div>
        </section>`;
    const summary = body.querySelector('.env-drawer-fields');
    renderEnvDrawerSummary(summary, env);
    body.scrollTop = 0;
    if (!dialog.open) dialog.showModal();

    const { signal } = request;
    const key = env.env_key || (env.cluster_ip && env.env_type !== 'SINGLE' ? 'cluster-' + env.cluster_ip : '');
    const timer = setTimeout(() => request.abort(), 10000);
    const detailPromise = address && env.env_type !== 'SINGLE'
        ? envDrawerJson('/api/hardware/env/' + encodeURIComponent(address), signal)
        : Promise.resolve({});
    const nodesPromise = key ? envDrawerJson('/api/environments/nodes', signal, { env_key: key }) : Promise.resolve({});
    const importedPromise = key ? envDrawerJson('/api/environments/imported-nodes', signal, { env_key: key }) : Promise.resolve({});
    const [detailResult, nodesResult, importedResult] = await Promise.allSettled([detailPromise, nodesPromise, importedPromise]);
    clearTimeout(timer);
    if (!dialog.open || envDrawerRequest !== request) return;

    const detail = detailResult.value || {};
    renderEnvDrawerSummary(summary, env, detail);
    if (detailResult.status === 'rejected') {
        summary.insertAdjacentHTML('afterend','<p class="env-drawer-note" role="status">暂时无法读取补充信息，已显示列表中的数据。</p>');
    }
    const nodePanel = body.querySelector('.env-drawer-nodes');
    const fallback = Array.isArray(detail.nodes) ? detail.nodes : null;
    const allNodes = Array.isArray(nodesResult.value?.nodes) ? nodesResult.value.nodes : fallback;
    if (!allNodes) {
        nodePanel.innerHTML = '<p class="env-drawer-note" role="status">节点信息暂时无法读取。</p><dfx-button onclick="retryEnvDrawer()" data-label="重试" data-icon="refresh"></dfx-button>';
        return;
    }
    const selected = new Set((Array.isArray(importedResult.value?.node_ids) ? importedResult.value.node_ids : []).map(Number));
    const imported = selected.size ? allNodes.filter(node => selected.has(Number(node.node_id))) : [];
    const nodes = imported.length ? imported : allNodes;
    const hasSubset = imported.length > 0 && imported.length < allNodes.length;
    body.querySelector('.env-drawer-node-count').textContent = hasSubset
        ? `已导入 ${nodes.length} / ${allNodes.length} 个节点`
        : `共 ${nodes.length} 个`;
    renderEnvDrawerNodes(nodePanel, nodes, fallback || [], env);
}

function retryEnvDrawer() {
    if (envDrawerOrigin?.env) openEnvDrawer(envDrawerOrigin.env, envDrawerOrigin.element);
}

function renderEnvDrawerNodes(container, nodes, hardwareNodes, env) {
    if (!nodes.length) {
        container.innerHTML = '<dfx-state data-kind="empty" data-label="暂无节点信息"></dfx-state>';
        return;
    }
    const hardwareByIp = new Map(hardwareNodes.filter(node => node.manage_ip).map(node => [node.manage_ip, node]));
    const format = value => escapeHtml(String(value ?? '—'));
    const isScp = normalizeProductName(env.product) === 'SCP';
    const labels = { online:'在线', offline:'离线', idle:'空闲', in_use:'使用中', normal:'正常', lost:'失联', abnormal:'异常', warning:'告警', retired:'退役', unknown:'未知' };
    const rows = nodes.map(node => {
        const hardware = hardwareByIp.get(node.manage_ip) || {};
        const name = [node.brand, node.model].filter(Boolean).join(' ') || hardware.model;
        const status = hardware.status || node.status;
        const esn = node.esn || hardware.esn;
        return `<tr><td class="env-node-ip">${format(node.manage_ip)}</td>
            <td>${format(node.is_virtual ? '虚拟节点' : node.node_type)}</td>
            <td>${format(name)}</td><td>${format(labels[status] || status)}</td>
            <td>${format(hardware.product_version || node.product_version)}</td>
            <td>${format(hardware.location || node.location)}</td>
            <td>${format(esn)}</td>
            ${isScp ? '' : `<td>${esn && esn !== '-' ? `<button type="button" class="action-btn" data-node-esn="${escapeEnvDrawerAttr(esn)}" onclick="openEnvDrawerHardware(this)">硬件详情</button>` : '—'}</td>`}
        </tr>`;
    }).join('');
    container.innerHTML = `<div class="env-drawer-table-scroll"><table class="console-list env-drawer-node-table" aria-label="环境节点">
        <thead><tr><th scope="col">管理 IP</th><th scope="col">类型</th><th scope="col">品牌型号</th><th scope="col">状态</th>
            <th scope="col">版本</th><th scope="col">位置</th><th scope="col">ESN</th>${isScp ? '' : '<th scope="col">操作</th>'}</tr></thead>
        <tbody>${rows}</tbody>
    </table></div>`;
}

function openEnvDrawerHardware(button) {
    const panel = document.querySelector('#env-detail-drawer .env-drawer-hardware');
    const content = panel.querySelector('.env-drawer-hardware-content');
    const next = document.createElement('div');
    content.replaceChildren(next);
    panel.hidden = false;
    showNodeHardware(button.dataset.nodeEsn, { content: next });
    panel.scrollIntoView({ block: 'nearest' });
}

function renderEnvSummary() {
    if (typeof envOpsRender === 'function') envOpsRender();
    const container = document.getElementById('env-summary');
    if (!container) return;

    // 标题文字已按需求移除（保留占位元素，供抽屉/无障碍聚焦使用）
    const title = document.getElementById('env-list-title');
    if (title) title.textContent = '';

    // 数据源切换按钮由 renderEnvDsToggle 写入两个视图的工具栏，这里只刷新最新状态
    if (typeof renderEnvDsToggle === 'function') renderEnvDsToggle();

    if (envDataSource === 'pool') {
        // 资源池视图统计（local-matched 接口无 status 字段，状态在 remote_status；未注册单独计数）
        const data = resourcePoolFilteredData || [];
        const total = data.length;
        const using = data.filter(r => resourcePoolStatusKey(r) === 'using').length;
        const idle = data.filter(r => resourcePoolStatusKey(r) === 'idle').length;
        const busy = data.filter(r => resourcePoolStatusKey(r) === 'busy').length;
        const unregistered = data.filter(r => !resourcePoolStatusKey(r)).length;

        container.innerHTML = `
            <div class="summary-item"><div class="value">${total}</div><div class="label">资源总数</div></div>
            <div class="summary-item"><div class="value" style="color:#3b82f6">${using}</div><div class="label">使用中</div></div>
            <div class="summary-item"><div class="value" style="color:var(--g)">${idle}</div><div class="label">空闲</div></div>
            <div class="summary-item"><div class="value" style="color:var(--r)">${busy}</div><div class="label">独占</div></div>
            <div class="summary-item"><div class="value" style="color:var(--t2)">${unregistered}</div><div class="label">未注册</div></div>
        `;
        return;
    }

    // ACG 只展示接入与探活相关统计
    if (isAcgProduct()) {
        const total = envFilteredData.length;
        const online = envFilteredData.filter(e => e.status === '在线').length;
        const offline = envFilteredData.filter(e => e.status === '离线').length;
        const unprobed = total - online - offline;
        container.innerHTML = `
            <div class="summary-item"><div class="value">${total}</div><div class="label">环境总数</div></div>
            <div class="summary-item"><div class="value" style="color:var(--g)">${online}</div><div class="label">在线</div></div>
            <div class="summary-item"><div class="value" style="color:var(--r)">${offline}</div><div class="label">离线</div></div>
            <div class="summary-item"><div class="value" style="color:var(--t2)">${unprobed}</div><div class="label">未探活</div></div>
        `;
        return;
    }

    // 本地环境统计
    const running = envFilteredData.filter(e => e.status === '使用中').length;
    const idle = envFilteredData.filter(e => e.status === '空闲').length;
    const error = envFilteredData.filter(e => e.status === '异常' || e.status === '离线').length;
    const monitored = envFilteredData.filter(e => Number(e.monitor_node_count) > 0).length;

    const cap = monitorCapacity;
    const capPercent = cap.max > 0 ? cap.percent : 0;
    const capColor = cap.remaining <= 0 ? 'var(--r)' : capPercent >= 70 ? 'var(--y)' : 'var(--g)';
    const capWidth = Math.min(100, capPercent);

    container.innerHTML = `
        <div class="summary-item"><div class="value">${envFilteredData.length}</div><div class="label">环境总数</div></div>
        <div class="summary-item"><div class="value" style="color:#3b82f6">${running}</div><div class="label">使用中</div></div>
        <div class="summary-item"><div class="value" style="color:var(--g)">${idle}</div><div class="label">空闲</div></div>
        <div class="summary-item"><div class="value" style="color:var(--r)">${error}</div><div class="label">异常</div></div>
        <div class="summary-item"><div class="value" style="color:var(--c)">${monitored}</div><div class="label">已采集</div></div>
        <div class="summary-item" style="min-width:160px">
            <div class="label" style="color:${capColor};margin-bottom:4px">监控容量 ${cap.used ?? '—'}/${cap.max ?? '—'}</div>
            <div style="background:var(--surface-2);border-radius:4px;height:6px;overflow:hidden">
                <div style="width:${capWidth}%;height:100%;background:${capColor};transition:width .3s"></div>
            </div>
        </div>
    `;
}

// ==================== 监控操作 ====================

// 监控配置弹窗（新建/编辑）
let pendingEnableClusterIp = null;
let isEditMonitor = false;

async function showEnableMonitorModal(clusterIp, edit = false) {
    pendingEnableClusterIp = clusterIp;
    isEditMonitor = edit;

    // 编辑模式：获取已选进程列表用于预填
    let existingProcesses = [];
    if (edit) {
        try {
            const statusRes = await api.getMonitorStatus(clusterIp);
            if (statusRes.code === 0 && statusRes.data.monitor_processes) {
                existingProcesses = statusRes.data.monitor_processes.split(',').map(p => p.trim()).filter(Boolean);
            }
        } catch {}
    }

    // 显示节点数 + 容量检查（新建模式需要）
    let nodeCount = 0;
    let cap = null;
    if (!edit) {
        const nodeCountRes = await api.getClusterNodes(clusterIp).catch(() => null);
        nodeCount = nodeCountRes?.code === 0 ? nodeCountRes.data.nodeCount : 0;
        cap = await api.getMonitorCapacity().catch(() => null);
        if (cap && cap.code === 0 && cap.data.remaining < nodeCount && nodeCount > 0) {
            showToast(`监控容量不足（剩余${cap.data.remaining}套，${nodeCount}节点需${nodeCount}套）`, 'error');
            return;
        }
    }

    // 获取所有节点合并后的运行进程列表
    let processResult = null;
    try {
        processResult = await api.getMonitorProcesses(clusterIp, null, true);
    } catch (e) {
        // 网络问题不影响继续
    }

    // processes 格式：[{name, nodes:[], nodeCount, cmdline}]（allNodes=true）或 [string]（单节点）
    const processes = processResult?.code === 0 ? processResult.data.processes : [];
    const totalNodesChecked = processResult?.code === 0 ? (processResult.data.nodes_checked || 1) : 1;
    const allNodesMode = processResult?.code === 0 && Array.isArray(processes) && processes.length > 0 && typeof processes[0] === 'object';

    // 推荐常见进程
    const recommended = ['java', 'apache2', 'httpd', 'mysqld', 'postgres', 'nginx', 'python', 'python3', 'consul', 'redis-server', 'mongod', 'node'];

    const showProcessSection = processes.length > 0;

    // 编辑模式下，始终显示已配置的进程
    const existingConfigSummary = existingProcesses.length > 0
        ? `<div style="margin-bottom:12px;padding:8px 12px;background:rgba(59,130,246,0.08);border-radius:6px;border:1px solid rgba(59,130,246,0.2)">
            <div style="color:var(--c);font-size:11px;margin-bottom:4px">当前已配置监控的进程</div>
            <div style="color:var(--t2);font-size:12px">${existingProcesses.join(', ')}</div>
           </div>`
        : (!edit ? '' : `<div style="margin-bottom:12px;color:var(--t2);font-size:12px">当前未配置进程监控</div>`);

    const modalTitle = edit ? '修改监控配置' : `启用监控${!edit && nodeCount > 1 ? ` (${nodeCount}节点)` : ''}`;
    const confirmBtnText = edit ? '确认修改' : '确认启用';
    const existingSet = new Set(existingProcesses);

    // 节点扫描结果摘要
    const nodeSummary = allNodesMode && processResult?.code === 0
        ? `<div style="margin-bottom:12px;color:var(--t2);font-size:11px">已扫描 ${totalNodesChecked}/${processResult.data.total_nodes} 个节点，发现 ${processes.length} 个不同进程</div>`
        : '';

    let modalHtml = `
        <div id="monitor-enable-modal" class="modal">
            <div class="modal-content" style="max-width:560px">
                <div class="modal-header">
                    <div class="modal-title">${modalTitle}</div>
                    <button onclick="closeEnableMonitorModal()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
                </div>
                <div class="modal-body">
                    ${!edit ? `
                    <div style="margin-bottom:16px;padding:12px;background:var(--surface-2);border-radius:8px;border:1px solid var(--input-border)">
                        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
                            <span style="color:var(--y);font-size:16px">📦</span>
                            <span style="color:var(--c);font-weight:600">${nodeCount > 1 ? `${nodeCount} 个节点` : '单节点'}</span>
                        </div>
                        <div style="color:var(--t2);font-size:12px">平台将自动 SSH 连接到每个节点，安装 node_exporter + 启动 systemd 服务</div>
                    </div>` : `
                    <div style="margin-bottom:16px;padding:12px;background:var(--surface-2);border-radius:8px;border:1px solid var(--input-border)">
                        <div style="display:flex;align-items:center;gap:8px">
                            <span style="color:var(--y);font-size:16px">⚙️</span>
                            <span style="color:var(--c);font-weight:600">修改进程配置</span>
                        </div>
                        <div style="color:var(--t2);font-size:12px;margin-top:4px">修改后平台将重新安装 process_exporter</div>
                    </div>`}
                    ${!edit && cap && cap.code === 0 ? `
                    <div style="margin-bottom:16px;padding:10px 12px;background:rgba(16,185,129,0.08);border-radius:8px;border:1px solid rgba(16,185,129,0.2)">
                        <div style="color:var(--g);font-size:12px">
                            容量：剩余 <strong>${cap.data.remaining}</strong> 套可用（已用 ${cap.data.percent}%）</div>
                    </div>` : ''}
                    ${existingConfigSummary}
                    ${nodeSummary}
                    ${showProcessSection ? `
                    <div style="margin-bottom:16px">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px">
                            <label style="display:block;color:var(--t2);font-size:12px">选择要监控的进程（可选）</label>
                            <span style="color:var(--t2);font-size:11px">${processes.length} 个进程</span>
                        </div>
                        <div id="process-chips" style="display:flex;flex-wrap:wrap;gap:6px;max-height:200px;overflow-y:auto;padding:8px;background:var(--surface-3);border:1px solid var(--input-border);border-radius:6px">` : ''}`;

    // 渲染进程选项
    if (showProcessSection) {
        modalHtml += processes.map(p => {
            const isRecommended = recommended.includes(p.name);
            const isExisting = existingSet.has(p.name);
            const isChecked = isExisting || (isRecommended && !edit);
            const nodeCountLabel = allNodesMode && p.nodeCount !== undefined
                ? `<span style="color:${p.nodeCount === totalNodesChecked ? 'var(--g)' : 'var(--y)'};font-size:10px;margin-left:4px">${p.nodeCount}/${totalNodesChecked}节点</span>`
                : '';
            return `<label style="display:flex;align-items:center;gap:4px;padding:4px 8px;background:var(--surface-2);border-radius:4px;cursor:pointer;font-size:12px;border:1px solid ${isExisting ? 'rgba(59,130,246,0.5)' : isRecommended ? 'rgba(234,179,8,0.4)' : 'var(--input-border)'}">
                <input type="checkbox" class="proc-cb" value="${p.name}" ${isChecked ? 'checked' : ''}>
                <span style="color:${isExisting ? 'var(--c)' : isRecommended ? 'var(--y)' : 'var(--t2)'}">${p.name}${nodeCountLabel}</span>
            </label>`;
        }).join('');

        modalHtml += `</div>
                        <div style="margin-top:8px">
                            <button onclick="selectRecommendedProcesses()" style="background:none;border:1px solid var(--input-border);color:var(--t2);font-size:11px;padding:3px 8px;border-radius:4px;cursor:pointer">推荐进程</button>
                            <button onclick="clearAllProcesses()" style="background:none;border:1px solid var(--input-border);color:var(--t2);font-size:11px;padding:3px 8px;border-radius:4px;cursor:pointer">清除</button>
                        </div>
                    </div>`;
    } else {
        // processes.length === 0：可能是 SSH 失败，也可能是真的没进程
        if (processResult?.code !== 0) {
            modalHtml += `<div style="margin-bottom:12px;padding:8px 12px;background:rgba(234,179,8,0.1);border-radius:6px;border:1px solid rgba(234,179,8,0.3)">
                <div style="color:var(--y);font-size:12px">无法获取进程列表，进程监控将在启用后跳过</div>
            </div>`;
        } else if (allNodesMode) {
            // 扫描成功但没找到进程
            modalHtml += `<div style="margin-bottom:12px;padding:8px 12px;background:rgba(79, 143, 207, 0.08);border-radius:6px;border:1px solid rgba(79, 143, 207, 0.2)">
                <div style="color:var(--t2);font-size:12px">
                    已扫描 ${totalNodesChecked}/${processResult.data.total_nodes} 个节点，未发现运行进程
                    ${processResult.data.failed_nodes?.length > 0 ? `<br><span style="color:var(--y)">部分节点 SSH 失败: ${processResult.data.failed_nodes.join(', ')}</span>` : ''}
                </div>
            </div>`;
        } else {
            modalHtml += `<div style="margin-bottom:12px;padding:8px 12px;background:rgba(79, 143, 207, 0.08);border-radius:6px;border:1px solid rgba(79, 143, 207, 0.2)">
                <div style="color:var(--t2);font-size:12px">未发现运行进程，进程监控将在启用后跳过</div>
            </div>`;
        }
    }

    modalHtml += `</div>
                <div class="modal-footer">
                    <dfx-button onclick="closeEnableMonitorModal()" data-kind="default" data-label="取消"></dfx-button>
                    <button class="btn btn-primary" id="btn-confirm-enable" onclick="confirmEnableMonitor()">${confirmBtnText}</button>
                </div>
            </div>
        </div>`;

    // 移除旧弹窗
    const oldModal = document.getElementById('monitor-enable-modal');
    if (oldModal) oldModal.remove();

    document.body.insertAdjacentHTML('beforeend', modalHtml);
    document.getElementById('monitor-enable-modal').classList.add('on');
}

function closeEnableMonitorModal() {
    const modal = document.getElementById('monitor-enable-modal');
    if (modal) modal.classList.remove('on');
    pendingEnableClusterIp = null;
    isEditMonitor = false;
}

function selectRecommendedProcesses() {
    const recommended = new Set(['java', 'apache2', 'httpd', 'mysqld', 'postgres', 'nginx', 'python', 'python3', 'consul', 'redis-server', 'mongod', 'node', 'memcached', 'rabbitmq']);
    document.querySelectorAll('.proc-cb').forEach(cb => {
        if (recommended.has(cb.value)) cb.checked = true;
    });
}

function clearAllProcesses() {
    document.querySelectorAll('.proc-cb').forEach(cb => cb.checked = false);
}

async function confirmEnableMonitor() {
    if (!pendingEnableClusterIp) return;

    const port = 9100;
    // 收集选中的进程
    const selected = [];
    document.querySelectorAll('.proc-cb:checked').forEach(cb => selected.push(cb.value));
    const processes = selected.join(',');

    const btn = document.getElementById('btn-confirm-enable');
    if (btn) { btn.disabled = true; btn.textContent = isEditMonitor ? '修改中...' : '安装中...'; }

    try {
        const res = await api.enableMonitor(pendingEnableClusterIp, port, processes || null);
        if (res.code === 0) {
            showToast(isEditMonitor ? '监控配置已修改' : `监控启用成功（${res.data.installed_nodes}/${res.data.total_nodes}节点）`, 'success');
            closeEnableMonitorModal();
            loadEnvData();
        } else if (res.code === 2) {
            // 部分节点失败
            showToast(res.msg, 'warning');
            closeEnableMonitorModal();
            loadEnvData();
        } else {
            showToast(res.msg || '启用失败', 'error');
        }
    } catch (err) {
        showToast(isEditMonitor ? '修改失败: ' + err.message : '启用失败: ' + err.message, 'error');
    } finally {
        if (btn) { btn.disabled = false; btn.textContent = isEditMonitor ? '确认修改' : '确认启用'; }
    }
}

// 禁用监控
async function disableMonitor(clusterIp) {
    if (!confirm('确定要停用该环境的监控吗？')) return;

    try {
        const res = await api.disableMonitor(clusterIp);
        if (res.code === 0) {
            showToast('监控已停用', 'success');
            loadEnvData();
        } else {
            showToast(res.msg || '停用失败', 'error');
        }
    } catch (err) {
        showToast('停用失败: ' + err.message, 'error');
    }
}

// 监控详情页
function showMonitorDetail(clusterIp) {
    switchPage('monitor-detail', { clusterIp });
}

// ==================== 详情弹窗 ====================
function showEnvDetail(envIp) {
    if (typeof showDetailEnvDetail === 'function') {
        showDetailEnvDetail(envIp);
    } else {
        showToast('详情页面未加载', 'error');
    }
}

function showSuitesForEnv(envIp) {
    switchPage('test-suite', { tab: 'suite', env: envIp });
}

// ==================== 更多下拉菜单 ====================
function toggleActionDropdown(btn, event) {
    event.stopPropagation();
    // 关闭其他下拉
    document.querySelectorAll('.action-dropdown-menu').forEach(m => {
        if (m !== btn.nextElementSibling) m.style.display = 'none';
    });
    const menu = btn.nextElementSibling;
    if (menu.style.display === 'none' || !menu.style.display) {
        menu.style.display = 'block';
        // 检测是否超出滚动容器，如果超出则向上弹出
        const wrap = btn.closest('.table-container') || btn.closest('.page-container');
        if (wrap) {
            const wrapRect = wrap.getBoundingClientRect();
            const menuRect = menu.getBoundingClientRect();
            if (menuRect.bottom > wrapRect.bottom) {
                menu.style.top = 'auto';
                menu.style.bottom = '100%';
            } else {
                menu.style.top = '100%';
                menu.style.bottom = 'auto';
            }
        }
    } else {
        menu.style.display = 'none';
    }
}

document.addEventListener('click', () => {
    document.querySelectorAll('.action-dropdown-menu').forEach(m => m.style.display = 'none');
});

// ==================== 升级 ====================
let pendingUpgradeClusterIp = null;
let upgradeLogInterval = null;
let upgradeLogRecordId = null;
let upgradePollTimeout = null; // 防止 restoreUpgradeModal 重复调用
let upgradeModalMinimized = false; // 是否最小化
let upgradeModalData = {}; // 保存窗口数据

async function showUpgradeModal(clusterIp, forced = false) {
    pendingUpgradeClusterIp = clusterIp;
    document.querySelectorAll('.action-dropdown-menu').forEach(m => m.style.display = 'none');

    // 优先用内存中的 recordId 恢复（forced 跳过此检查，避免 restoreUpgradeModal 调用时循环）
    if (!forced && upgradeLogRecordId && upgradeModalData.clusterIp === clusterIp) {
        restoreUpgradeModal();
        return;
    }

    // 刷新后从 upgradingEnvironments 恢复运行中的升级（forced=true 时跳过，避免 restoreUpgradeModal 递归死循环）
    if (!forced) {
        const runningInfo = upgradingEnvironments[clusterIp];
        if (runningInfo && runningInfo.status === 'running') {
            upgradeLogRecordId = runningInfo.recordId;
            upgradeLogClusterIp = clusterIp;
            upgradeModalData = { clusterIp };
            restoreUpgradeModal();
            return;
        }

        // upgradingEnvironments 为空时，直接从 API 查询该 IP 的 running 记录
        try {
            const res = await fetch(`${API_BASE}/api/upgrade/records?clusterIp=${encodeURIComponent(clusterIp)}`);
            const data = await res.json();
            if (data.records && data.records.length > 0) {
                const rec = data.records.find(r => r.status === 'running');
                if (rec) {
                    upgradeLogRecordId = rec.id;
                    upgradeLogClusterIp = clusterIp;
                    upgradeModalData = { clusterIp };
                    restoreUpgradeModal();  // 先创建弹窗（loadUpgradeEnvInfo 在其中被调用）
                    return;
                }
            }
        } catch (e) {
            console.warn('[升级] 查询运行中记录失败:', e.message);
        }
    }

    // forced=true 时（来自 restoreUpgradeModal）不执行此处清理，recordId 已在调用前设置
    if (!forced) {
        // 清除之前的升级状态（新环境）
        upgradeLogRecordId = null;
        upgradeModalData = {};
    }

    const modalHtml = `
        <div id="upgrade-modal" class="modal">
            <div class="modal-content" style="max-width:460px">
                <div class="modal-header">
                    <div class="modal-title">HCI 升级</div>
                    <button onclick="closeUpgradeModal()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
                </div>
                <div class="modal-body" id="upgrade-modal-body">
                    <div style="margin-bottom:8px;color:var(--t2);font-size:12px">目标环境：<strong style="color:var(--c)">${clusterIp}</strong></div>

                    <!-- 环境信息加载区 -->
                    <div id="upgrade-env-info" style="margin-bottom:12px;padding:10px 12px;background:var(--surface-2);border-radius:8px;border:1px solid var(--input-border);font-size:12px">
                        <div style="color:var(--t2);margin-bottom:4px">加载环境信息中...</div>
                    </div>

                    <!-- 登录凭据 -->
                    <div style="margin-bottom:16px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
                        <span style="color:var(--t2);font-size:12px">用户名：</span>
                        <input id="upgrade-username" type="text" placeholder="admin" style="width:100px;padding:6px 8px;background:var(--surface-3);border:1px solid var(--input-border);border-radius:4px;color:var(--t1);font-size:12px">
                        <span style="color:var(--t2);font-size:12px">密码：</span>
                        <div style="display:flex;align-items:center;gap:4px">
                            <input id="upgrade-password" type="password" placeholder="必填" style="width:100px;padding:6px 8px;background:var(--surface-3);border:1px solid var(--input-border);border-radius:4px;color:var(--t1);font-size:12px">
                            <button onclick="toggleUpgradePwd(this)" style="padding:4px 6px;background:none;border:1px solid var(--input-border);border-radius:4px;color:var(--t2);cursor:pointer;font-size:12px" aria-label="显示或隐藏凭据"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#eye"></use></svg></button>
                        </div>
                        <span id="auth-warning" style="display:none;color:var(--y);font-size:11px">请输入密码</span>
                    </div>

                    <!-- 文件来源切换Tab -->
                    <div style="display:flex;gap:0;margin-bottom:16px;border:1px solid var(--input-border);border-radius:8px;overflow:hidden">
                        <button id="tab-file" onclick="switchUpgradeTab('file')" style="flex:1;padding:10px;background:#238636;border:none;color:#fff;font-size:13px;cursor:pointer;font-weight:500">本地上传</button>
                        <button id="tab-existing" onclick="switchUpgradeTab('existing')" style="flex:1;padding:10px;background:var(--surface-2);border:none;color:var(--t2);font-size:13px;cursor:pointer;font-weight:500">已有包</button>
                        <button id="tab-url" onclick="switchUpgradeTab('url')" style="flex:1;padding:10px;background:var(--surface-2);border:none;color:var(--t2);font-size:13px;cursor:pointer;font-weight:500">链接下载</button>
                    </div>

                    <!-- 文件选择区（本地） -->
                    <div id="upgrade-file-section" style="margin-bottom:16px">
                        <label style="display:block;color:var(--t2);font-size:12px;margin-bottom:6px">选择升级包 *</label>
                        <div style="display:flex;align-items:center;gap:10px">
                            <input id="upgrade-file-display" type="text" readonly placeholder="未选择文件" style="flex:1;padding:8px 10px;background:var(--surface-3);border:1px solid var(--input-border);border-radius:6px;color:var(--t1);font-size:13px">
                            <input id="upgrade-file-input" type="file" accept=".pkg" style="display:none" onchange="onUpgradeFileSelected(this)">
                            <button onclick="document.getElementById('upgrade-file-input').click()" style="padding:8px 16px;background:#238636;border:none;border-radius:6px;color:#fff;font-size:13px;cursor:pointer;white-space:nowrap">选择文件</button>
                        </div>
                        <div id="upgrade-upload-status" style="margin-top:6px;font-size:11px;color:var(--t2)"></div>
                        <div id="upgrade-file-path" style="display:none"></div>
                    </div>

                    <!-- 已有包选择区 -->
                    <div id="upgrade-existing-section" style="display:none;margin-bottom:16px">
                        <label style="display:block;color:var(--t2);font-size:12px;margin-bottom:6px">选择已有升级包 *</label>
                        <div id="upgrade-existing-list" style="max-height:200px;overflow-y:auto;padding:8px;background:var(--surface-3);border:1px solid var(--input-border);border-radius:6px">
                            <div style="color:var(--t2);font-size:12px">加载中...</div>
                        </div>
                        <div id="upgrade-existing-path" style="display:none"></div>
                    </div>

                    <!-- 链接下载区 -->
                    <div id="upgrade-url-section" style="display:none;margin-bottom:16px">
                        <label style="display:block;color:var(--t2);font-size:12px;margin-bottom:6px">升级包链接 *</label>
                        <div style="display:flex;align-items:center;gap:10px">
                            <input id="upgrade-url-input" type="text" placeholder="http://或https://开头的pkg链接" style="flex:1;padding:8px 10px;background:var(--surface-3);border:1px solid var(--input-border);border-radius:6px;color:var(--t1);font-size:13px">
                            <button id="btn-download-url" onclick="startDownloadFromUrl()" style="padding:8px 16px;background:#238636;border:none;border-radius:6px;color:#fff;font-size:13px;cursor:pointer;white-space:nowrap">下载</button>
                        </div>
                        <div id="upgrade-download-progress" style="margin-top:8px"></div>
                        <div id="upgrade-file-path-url" style="display:none"></div>
                    </div>

                    <!-- 进度条容器 -->
                    <div id="upgrade-progress-bar-container" style="display:none;margin-bottom:16px">
                        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:4px">
                            <span id="upgrade-progress-label" style="font-size:12px;color:var(--t2)">下载中...</span>
                            <span id="upgrade-progress-percent" style="font-size:12px;color:var(--c)">0%</span>
                        </div>
                        <div style="height:6px;background:#21262d;border-radius:3px;overflow:hidden">
                            <div id="upgrade-progress-bar" style="height:100%;background:linear-gradient(90deg,#238636,#2ea043);width:0%;transition:width 0.3s;border-radius:3px"></div>
                        </div>
                    </div>

                    <!-- 隐藏的认证信息（自动从数据库加载） -->
                    <div id="upgrade-auth-info" style="display:none"></div>
                    <div id="upgrade-recent" style="margin-bottom:8px;color:var(--t2);font-size:11px"></div>
                </div>
                <!-- 升级日志区域（升级开始后显示） -->
                <div id="upgrade-log-section" style="display:none;margin:0 16px 16px;border:1px solid var(--input-border);border-radius:8px;overflow:hidden">
                    <div style="padding:8px 12px;background:var(--surface-2);border-bottom:1px solid var(--input-border);display:flex;justify-content:space-between;align-items:center">
                        <span style="font-size:12px;color:var(--t2)">升级日志</span>
                        <div style="display:flex;align-items:center;gap:8px">
                            <span id="upgrade-status-indicator" style="font-size:11px;color:var(--y)">● 运行中</span>
                            <button onclick="minimizeUpgradeModal()" style="background:none;border:none;color:var(--t2);font-size:11px;cursor:pointer">最小化</button>
                            <button onclick="clearUpgradeLog()" style="background:none;border:none;color:var(--t2);font-size:11px;cursor:pointer">清空</button>
                        </div>
                    </div>
                    <div id="upgrade-log-content" style="height:200px;overflow-y:auto;padding:10px 12px;background:var(--surface-3);font-family:monospace;font-size:11px;line-height:1.6;color:var(--t1);white-space:pre-wrap;word-break:break-all"></div>
                </div>
                <div class="modal-footer" id="upgrade-modal-footer">
                    <button class="btn btn-secondary" id="btn-cancel-upgrade" onclick="closeUpgradeModal()">取消</button>
                    <button class="btn btn-primary" id="btn-confirm-upgrade" onclick="confirmStartUpgrade()">确认升级</button>
                </div>
            </div>
        </div>`;

    const oldModal = document.getElementById('upgrade-modal');
    if (oldModal) oldModal.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);
    document.getElementById('upgrade-modal').classList.add('on');

    // forced=true 且有 recordId 时，激活日志显示和轮询（来自 restoreUpgradeModal 调用）
    if (forced && upgradeLogRecordId) {
        restoreUpgradeModal();  // restoreUpgradeModal 内部调用 loadUpgradeEnvInfo
    } else {
        // 正常新建升级流程：弹窗已创建，加载环境/认证/历史信息
        loadUpgradeEnvInfo(clusterIp);  // 弹窗已插入 DOM，可以更新
        Promise.all([
            loadUpgradeAuthInfo(clusterIp),
            loadUpgradeRecentRecords(clusterIp)
        ]);
    }
}

// 最小化升级窗口
function minimizeUpgradeModal() {
    upgradeModalMinimized = true;
    const modal = document.getElementById('upgrade-modal');

    // 直接关闭模态框，不替换内容
    if (modal) modal.classList.remove('on');

    showToast('窗口已最小化，升级继续在后台运行', 'info');
}

// 恢复升级窗口
async function restoreUpgradeModal() {
    upgradeModalMinimized = false;

    const modal = document.getElementById('upgrade-modal');
    const modalContent = document.querySelector('#upgrade-modal .modal-content');
    const logSection = document.getElementById('upgrade-log-section');
    const footer = document.getElementById('upgrade-modal-footer');

// 如果弹窗不存在，forced=true 强制走完整流程创建原始弹窗
    if (!modal && upgradeModalData.clusterIp) {
        showUpgradeModal(upgradeModalData.clusterIp, true);
        return;
    }

    // 恢复显示
    if (modal) modal.classList.add('on');
    if (modalContent) modalContent.style.maxWidth = '640px';
    if (logSection) logSection.style.display = 'block';
    if (footer) footer.style.display = 'flex';

    // 升级进行中时，禁用确认按钮（状态在 API 返回后由 updateUpgradeStatusDisplay 处理）

    // 加载环境信息（modal 已存在，不会像 showUpgradeModal(false) 中那样 DOM 不存在）
    if (upgradeModalData.clusterIp) {
        loadUpgradeEnvInfo(upgradeModalData.clusterIp);
    }

    // 获取并显示全部日志
    if (upgradeLogRecordId) {
        try {
            const res = await api.getUpgradeStatus(upgradeLogRecordId);
            if (res.code === 0 && res.data) {
                const record = res.data;
                const logContent = document.getElementById('upgrade-log-content');
                const statusIndicator = document.getElementById('upgrade-status-indicator');

                // 显示全部日志
                if (logContent && record.log_content) {
                    logContent.innerHTML = '';
                    const logs = record.log_content.split('\n').filter(l => l.trim());
                    logs.forEach(line => {
                        let type = 'info';
                        if (line.includes('[错误]') || line.includes('[异常]') || line.includes('error')) {
                            type = 'error';
                        } else if (line.includes('[警告]') || line.includes('[超时]') || line.includes('warn')) {
                            type = 'warn';
                        } else if (line.includes('[成功]') || line.includes('success') || line.includes('完成')) {
                            type = 'success';
                        }
                        appendUpgradeLog(line, type, false);
                    });
                    // 滚动到底部
                    logContent.scrollTop = logContent.scrollHeight;
                }

                // 更新状态指示器
                if (statusIndicator) {
                    if (record.status === 'running') {
                        statusIndicator.textContent = '● 运行中';
                        statusIndicator.style.color = 'var(--y)';
                    } else if (record.status === 'completed') {
                        statusIndicator.textContent = '✓ 完成';
                        statusIndicator.style.color = 'var(--g)';
                    } else if (record.status === 'failed') {
                        statusIndicator.textContent = '✗ 失败';
                        statusIndicator.style.color = 'var(--r)';
                    } else if (record.status === 'paused') {
                        statusIndicator.textContent = '⏸ 已暂停';
                        statusIndicator.style.color = 'var(--y)';
                    } else if (record.status === 'interrupted') {
                        statusIndicator.textContent = '⚠ 中断';
                        statusIndicator.style.color = 'var(--o)';
                    }
                }

                // 更新确认按钮状态
                const confirmBtn = document.getElementById('btn-confirm-upgrade');
                if (confirmBtn) {
                    if (record.status === 'failed') {
                        confirmBtn.disabled = false;
                        confirmBtn.textContent = '重试升级';
                    } else if (record.status === 'running') {
                        confirmBtn.disabled = true;
                        confirmBtn.textContent = '升级中';
                    } else if (record.status === 'completed') {
                        confirmBtn.disabled = true;
                        confirmBtn.textContent = '已完成';
                    } else if (record.status === 'paused' || record.status === 'interrupted') {
                        confirmBtn.disabled = false;
                        confirmBtn.textContent = '继续升级';
                    }
                }
            }
        } catch (err) {
            console.error('获取升级状态失败:', err);
        }

        // 继续轮询日志
        if (!upgradePollTimeout && upgradeLogClusterIp) {
            startUpgradeLogPolling(upgradeLogRecordId, upgradeLogClusterIp);
        }
    }
}

function switchUpgradeTab(tab) {
    const tabFile = document.getElementById('tab-file');
    const tabExisting = document.getElementById('tab-existing');
    const tabUrl = document.getElementById('tab-url');
    const fileSection = document.getElementById('upgrade-file-section');
    const existingSection = document.getElementById('upgrade-existing-section');
    const urlSection = document.getElementById('upgrade-url-section');

    // 切换前清空所有路径选择
    document.getElementById('upgrade-file-path').textContent = '';
    document.getElementById('upgrade-existing-path').textContent = '';
    document.getElementById('upgrade-file-path-url').textContent = '';

    // 重置所有Tab样式
    const resetTabStyle = (t) => {
        t.style.background = 'var(--surface-2)';
        t.style.color = 'var(--t2)';
    };
    const activeTabStyle = (t) => {
        t.style.background = '#238636';
        t.style.color = '#fff';
    };

    resetTabStyle(tabFile);
    resetTabStyle(tabExisting);
    resetTabStyle(tabUrl);
    fileSection.style.display = 'none';
    existingSection.style.display = 'none';
    urlSection.style.display = 'none';

    if (tab === 'file') {
        activeTabStyle(tabFile);
        fileSection.style.display = 'block';
    } else if (tab === 'existing') {
        activeTabStyle(tabExisting);
        existingSection.style.display = 'block';
        // 加载已有包列表
        loadExistingPackages();
    } else {
        activeTabStyle(tabUrl);
        urlSection.style.display = 'block';
    }
}

// 加载已有升级包列表
let existingPackagesCache = null;
async function loadExistingPackages() {
    const container = document.getElementById('upgrade-existing-list');

    // 使用缓存避免重复请求
    if (existingPackagesCache) {
        renderExistingPackages(existingPackagesCache, container);
        return;
    }

    try {
        const res = await api.getUpgradePackages();
        if (res.code === 0) {
            existingPackagesCache = res.packages;
            renderExistingPackages(res.packages, container);
        } else {
            container.innerHTML = `<div style="color:var(--r);font-size:12px">加载失败: ${res.msg}</div>`;
        }
    } catch (e) {
        container.innerHTML = `<div style="color:var(--r);font-size:12px">加载失败: ${e.message}</div>`;
    }
}

function renderExistingPackages(packages, container) {
    if (!packages || packages.length === 0) {
        container.innerHTML = `<div style="color:var(--t2);font-size:12px;text-align:center;padding:20px">暂无可用的升级包</div>`;
        return;
    }

    container.innerHTML = packages.map((pkg, idx) => `
        <div class="existing-pkg-item" id="existing-pkg-${idx}" data-path="${pkg.path}" onclick="selectExistingPackage(${idx}, '${pkg.path}', '${pkg.filename}')"
             style="display:flex;justify-content:space-between;align-items:center;padding:8px 10px;margin-bottom:4px;background:var(--surface-2);border-radius:6px;cursor:pointer;border:1px solid var(--input-border);transition:all 0.2s;position:relative"
             onmouseover="if(!this.classList.contains('selected'))this.style.borderColor='#238636'"
             onmouseout="if(!this.classList.contains('selected'))this.style.borderColor='var(--input-border)'">
            <div style="flex:1;min-width:0">
                <div style="color:var(--t1);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis" title="${pkg.filename}">${pkg.filename}</div>
                <div style="color:var(--t2);font-size:11px;margin-top:2px">${pkg.sizeGB} GB · ${new Date(pkg.mtime).toLocaleDateString('zh-CN')}</div>
            </div>
            <div class="pkg-select-btn" style="color:var(--c);font-size:11px;margin-left:8px;padding:4px 10px;border-radius:4px;border:1px solid var(--c);transition:all 0.2s">选择</div>
        </div>
    `).join('');
}

function selectExistingPackage(idx, path, filename) {
    // 验证文件格式
    if (!filename.toLowerCase().endsWith('.pkg')) {
        showAlert('格式错误', '只支持 .pkg 格式的升级包');
        return;
    }

    // 清除之前选中状态
    document.querySelectorAll('.existing-pkg-item').forEach(item => {
        item.classList.remove('selected');
        item.style.borderColor = 'var(--input-border)';
        item.style.background = 'var(--surface-2)';
        const btn = item.querySelector('.pkg-select-btn');
        if (btn) {
            btn.textContent = '选择';
            btn.style.background = 'transparent';
            btn.style.color = 'var(--c)';
            btn.style.borderColor = 'var(--c)';
        }
    });

    // 标记当前选中
    const el = document.getElementById(`existing-pkg-${idx}`);
    if (el) {
        el.classList.add('selected');
        el.style.borderColor = 'var(--g)';
        el.style.background = 'rgba(16,185,129,0.15)';
        const btn = el.querySelector('.pkg-select-btn');
        if (btn) {
            btn.textContent = '✓ 已选择';
            btn.style.background = 'var(--g)';
            btn.style.color = '#fff';
            btn.style.borderColor = 'var(--g)';
        }
    }

    // 保存路径
    document.getElementById('upgrade-existing-path').textContent = path;

    showToast(`已选择: ${filename}`, 'success');
}

async function loadUpgradeEnvInfo(clusterIp) {
    // 先显示加载中，确保弹窗已创建后再查询
    let container = document.getElementById('upgrade-env-info');
    if (container) container.innerHTML = '<div style="color:var(--t2);font-size:12px">加载环境信息中...</div>';
    try {
        const res = await api.getUpgradeEnvInfo(clusterIp);
        // 重新获取容器（弹窗可能在 await 期间被创建）
        container = document.getElementById('upgrade-env-info');
        if (!container) return;
        if (res.cluster) {
            container.innerHTML = `
                <div style="display:flex;gap:16px;flex-wrap:wrap">
                    <div><span style="color:var(--t2)">产品</span><span style="color:var(--c);margin-left:6px">${res.cluster.product || 'HCI'}</span></div>
                    <div><span style="color:var(--t2)">版本</span><span style="color:var(--c);margin-left:6px">${res.cluster.product_version || '-'}</span></div>
                    <div><span style="color:var(--t2)">节点数</span><span style="color:var(--c);margin-left:6px">${res.cluster.node_count || '-'}</span></div>
                </div>`;
        } else {
            container.innerHTML = '<div style="color:var(--r)">未找到环境信息</div>';
        }
    } catch (e) {
        container = document.getElementById('upgrade-env-info');
        if (container) container.innerHTML = `<div style="color:var(--r)">加载失败: ${e.message}</div>`;
    }
}

// 全局追踪所有活着的 EventSource，便于页面销毁时统一 close
if (typeof _activeEventSources === 'undefined') var _activeEventSources = new Set();
const SSE_TIMEOUT_MS = 5 * 60 * 1000; // SSE 兜底超时 5 分钟，防止服务端脚本卡住时前端连接永驻

// 防抖工具：高频输入事件触发前等待 delay 毫秒，避免主线程被打爆
function debounce(fn, delay) {
    let timer = null;
    return function (...args) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => { timer = null; fn.apply(this, args); }, delay);
    };
}

// 流式预检测挂起虚拟机，通过SSE输出到日志区域
async function runVmPrecheck(clusterIp, username, password) {
    return new Promise((resolve) => {
        let resolved = false;
        const cleanup = () => {
            if (timer) clearTimeout(timer);
            _activeEventSources.delete(es);
            try { es.close(); } catch (e) {}
        };
        const safeResolve = (val) => {
            if (resolved) return;
            resolved = true;
            cleanup();
            resolve(val);
        };
        const es = new EventSource('/api/upgrade/check-vms?' + new URLSearchParams({
            clusterIp, username, password
        }).toString());
        _activeEventSources.add(es);

        const timer = setTimeout(() => {
            appendUpgradeLog('预检测超时（5 分钟），终止 SSE 连接', 'error');
            safeResolve({ code: 1, msg: '预检测超时' });
        }, SSE_TIMEOUT_MS);

        es.addEventListener('message', (e) => {
            const text = e.data.trim();
            if (text) appendUpgradeLog(text, 'info');
        });

        es.addEventListener('done', (e) => {
            try {
                const r = JSON.parse(e.data);
                safeResolve({
                    code: r.error ? 1 : 0,
                    data: {
                        has_suspended_vms: r.hasVms,
                        fixed: r.fixed,
                        vms: r.vms || [],
                        error: r.error
                    }
                });
            } catch {
                safeResolve({ code: 1, msg: '解析结果失败' });
            }
        });

        es.onerror = (err) => {
            appendUpgradeLog('预检测连接中断: ' + (err.message || 'SSE错误'), 'error');
            safeResolve({ code: 1, msg: 'SSE连接失败' });
        };
    });
}

async function loadUpgradeAuthInfo(clusterIp) {
    const container = document.getElementById('upgrade-auth-info');
    const usernameInput = document.getElementById('upgrade-username');
    const passwordInput = document.getElementById('upgrade-password');
    const authWarning = document.getElementById('auth-warning');

    try {
        const res = await api.getUpgradeAuthInfo(clusterIp);
        if (res.code === 0) {
            // 保存原始数据到隐藏容器
            container.innerHTML = `<div style="display:none" data-platform-url="${res.platformUrl || ''}" data-username="${res.username || 'admin'}" data-password="${res.password || ''}"></div>`;

            // 填充输入框
            if (usernameInput) usernameInput.value = res.username || 'admin';
            if (passwordInput) passwordInput.value = res.password || '';

            // 检查是否有密码
            if (!res.password) {
                if (authWarning) authWarning.style.display = 'block';
            } else {
                if (authWarning) authWarning.style.display = 'none';
            }
        }
    } catch (e) {
        console.warn('[升级] 加载认证信息失败:', e.message);
    }
}

// 切换密码显示/隐藏
function toggleUpgradePwd(btn) {
    const input = document.getElementById('upgrade-password');
    if (input) {
        input.type = input.type === 'password' ? 'text' : 'password';
        setCredentialVisibilityIcon(btn, input.type === 'text');
    }
}

async function loadUpgradeRecentRecords(clusterIp) {
    const container = document.getElementById('upgrade-recent');
    try {
        const res = await api.getUpgradeRecords(clusterIp);
        if (res.records && res.records.length > 0) {
            const recent = res.records.slice(0, 3);
            container.innerHTML = '最近升级：' + recent.map(r =>
                `<span style="color:${r.status === 'completed' ? 'var(--g)' : r.status === 'failed' ? 'var(--r)' : 'var(--y)'};margin-right:8px">${r.start_time?.substring(0, 16) || '-'} - ${r.status}</span>`
            ).join('');
        } else {
            container.innerHTML = '暂无升级记录';
        }
    } catch (e) {
        container.innerHTML = '';
    }
}

// URL下载升级包
async function startDownloadFromUrl() {
    const urlInput = document.getElementById('upgrade-url-input');
    const url = urlInput.value.trim();
    const downloadBtn = document.getElementById('btn-download-url');
    const progressContainer = document.getElementById('upgrade-progress-bar-container');
    const progressLabel = document.getElementById('upgrade-progress-label');
    const progressPercent = document.getElementById('upgrade-progress-percent');
    const progressBar = document.getElementById('upgrade-progress-bar');
    const filePathDiv = document.getElementById('upgrade-file-path-url');
    const btn = document.getElementById('btn-confirm-upgrade');

    if (!url) {
        showToast('请输入升级包链接', 'error');
        return;
    }

    if (!url.startsWith('http://') && !url.startsWith('https://')) {
        showToast('链接必须以http://或https://开头', 'error');
        return;
    }

    // 验证 .pkg 格式
    const filename = url.split('/').pop() || '';
    if (!filename.toLowerCase().endsWith('.pkg')) {
        showAlert('格式错误', '链接必须是 .pkg 格式的升级包');
        return;
    }

    // 显示进度条
    progressContainer.style.display = 'block';
    progressLabel.textContent = '正在下载...';
    progressPercent.textContent = '0%';
    progressBar.style.width = '0%';
    downloadBtn.disabled = true;
    downloadBtn.textContent = '下载中...';
    if (btn) { btn.disabled = true; btn.textContent = '准备中...'; }

    try {
        // 开始下载，返回下载任务ID
        const startRes = await api.startDownloadUpgradePkg(url);
        if (startRes.code !== 0) {
            throw new Error(startRes.msg || '启动下载失败');
        }

        const taskId = startRes.task_id;
        filePathDiv.textContent = '';

        // 轮询下载进度
        const pollInterval = setInterval(async () => {
            try {
                const statusRes = await api.getDownloadProgress(taskId);
                if (statusRes.code !== 0) {
                    clearInterval(pollInterval);
                    throw new Error(statusRes.msg || '查询进度失败');
                }

                const { status, progress = 0, downloaded_mb, total_mb, file_path, error } = statusRes.data;

                progressPercent.textContent = `${progress}%`;
                progressBar.style.width = `${progress}%`;

                if (status === 'downloading') {
                    if (total_mb) {
                        progressLabel.textContent = `下载中 ${downloaded_mb}/${total_mb} MB`;
                    } else {
                        progressLabel.textContent = `下载中 ${downloaded_mb} MB`;
                    }
                } else if (status === 'completed') {
                    clearInterval(pollInterval);
                    filePathDiv.textContent = file_path;
                    progressLabel.textContent = '下载完成';
                    progressBar.style.width = '100%';
                    progressBar.style.background = 'linear-gradient(90deg,#238636,#2ea043)';
                    downloadBtn.disabled = false;
                    downloadBtn.textContent = '已完成';
                    if (btn) { btn.disabled = false; btn.textContent = '确认升级'; }
                    showToast('升级包下载完成', 'success');
                } else if (status === 'failed') {
                    clearInterval(pollInterval);
                    progressLabel.textContent = `下载失败: ${error}`;
                    progressBar.style.background = 'linear-gradient(90deg,#f85149,#da3633)';
                    downloadBtn.disabled = false;
                    downloadBtn.textContent = '重试';
                    if (btn) { btn.disabled = false; btn.textContent = '确认升级'; }
                    showToast(`下载失败: ${error}`, 'error');
                }
            } catch (e) {
                clearInterval(pollInterval);
                progressLabel.textContent = `查询进度失败: ${e.message}`;
                downloadBtn.disabled = false;
                downloadBtn.textContent = '重试';
                if (btn) { btn.disabled = false; btn.textContent = '确认升级'; }
            }
        }, 1000);

    } catch (e) {
        progressContainer.style.display = 'none';
        downloadBtn.disabled = false;
        downloadBtn.textContent = '下载';
        if (btn) { btn.disabled = false; btn.textContent = '确认升级'; }
        showToast('启动下载失败: ' + e.message, 'error');
    }
}

// 显示确认弹窗（需用户主动关闭）
function showAlert(title, message) {
    const existing = document.getElementById('alert-modal');
    if (existing) existing.remove();

    const html = `
    <div id="alert-modal" style="position:fixed;top:0;left:0;right:0;bottom:0;background:var(--shadow);display:flex;align-items:center;justify-content:center;z-index:10000">
        <div style="background:var(--surface-2);border:1px solid var(--input-border);border-radius:12px;padding:24px;max-width:400px;width:90%;box-shadow:0 8px 32px var(--overlay)">
            <div style="font-size:16px;font-weight:600;color:var(--t1);margin-bottom:12px">${title || '提示'}</div>
            <div style="font-size:14px;color:var(--t2);line-height:1.6;margin-bottom:20px">${message}</div>
            <button onclick="document.getElementById('alert-modal').remove()" style="display:block;width:100%;padding:10px;background:#238636;border:none;border-radius:6px;color:#fff;font-size:14px;cursor:pointer">确定</button>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
}

function onUpgradeFileSelected(input) {
    const file = input.files[0];
    if (!file) return;

    // 验证文件格式
    const filename = file.name.toLowerCase();
    if (!filename.endsWith('.pkg')) {
        showAlert('格式错误', '只支持 .pkg 格式的升级包');
        input.value = '';
        return;
    }

    const display = document.getElementById('upgrade-file-display');
    const status = document.getElementById('upgrade-upload-status');
    const filePathDiv = document.getElementById('upgrade-file-path');
    const btn = document.getElementById('btn-confirm-upgrade');

    // 显示文件信息
    const sizeMB = Math.round(file.size / (1024 * 1024) * 100) / 100;
    display.value = file.name;
    display.style.color = 'var(--g)';
    status.innerHTML = `<span style="color:var(--y)">⏳ 正在上传 0/${sizeMB} MB</span>`;
    if (btn) { btn.disabled = true; btn.textContent = '上传中...'; }

    // 上传文件（带进度回调）
    api.uploadUpgradeFile(file, (progress) => {
        status.innerHTML = `<span style="color:var(--y)">⏳ 正在上传 ${progress.loadedMB}/${progress.totalMB} MB (${progress.percent}%)</span>`;
    }).then(res => {
        if (res.code === 0) {
            filePathDiv.textContent = res.path;
            status.innerHTML = `<span style="color:var(--g)">✅ 已上传 (${res.sizeMB} MB)</span>`;
        } else {
            status.innerHTML = `<span style="color:var(--r)">❌ 上传失败: ${res.msg}</span>`;
        }
    }).catch(e => {
        status.innerHTML = `<span style="color:var(--r)">❌ 上传失败: ${e.message}</span>`;
    }).finally(() => {
        if (btn) { btn.disabled = false; btn.textContent = '确认升级'; }
    });
}

// 清空升级日志
function clearUpgradeLog() {
    const logContent = document.getElementById('upgrade-log-content');
    if (logContent) logContent.innerHTML = '';
}

// 追加日志内容
function appendUpgradeLog(text, type = 'info') {
    const logContent = document.getElementById('upgrade-log-content');
    if (!logContent) return;

    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const line = document.createElement('div');

    let color = 'var(--t1)';
    if (type === 'error') color = 'var(--r)';
    else if (type === 'warn') color = 'var(--y)';
    else if (type === 'success') color = 'var(--g)';

    line.innerHTML = `<span style="color:var(--t2)">[${time}]</span> <span style="color:${color}">${escapeHtml(text)}</span>`;
    logContent.appendChild(line);
    logContent.scrollTop = logContent.scrollHeight;
}

// 显示升级中断询问弹窗
let interruptDialogResolve = null;
function showUpgradeInterruptDialog(recordId, record) {
    const step = record.interrupt_step || '?';
    const reason = record.interrupt_reason || '未知原因';
    let options = ['retry'];

    try {
        if (record.interrupt_options) {
            options = typeof record.interrupt_options === 'string'
                ? JSON.parse(record.interrupt_options)
                : record.interrupt_options;
        }
    } catch {}

    const dialogHtml = `
        <div id="upgrade-interrupt-dialog" class="modal on">
            <div class="modal-content" style="max-width:440px">
                <div class="modal-header">
                    <div class="modal-title" style="color:var(--o)">⚠️ 升级中断</div>
                    <button onclick="handleInterruptClose()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
                </div>
                <div class="modal-body">
                    <div style="margin-bottom:12px">
                        <span style="color:var(--r);font-size:14px;font-weight:600">第 ${step} 步失败</span>
                    </div>
                    <div style="color:var(--t2);font-size:13px;margin-bottom:16px;padding:10px;background:var(--surface-2);border-radius:6px;max-height:120px;overflow-y:auto">
                        ${escapeHtml(reason)}
                    </div>
                    <div style="color:var(--t2);font-size:12px;margin-bottom:8px">请选择操作：</div>
                </div>
                <div class="modal-footer" style="flex-wrap:wrap;gap:8px">
                    ${options.includes('retry') ? `
                    <button onclick="handleInterruptAction('retry')" style="flex:1;padding:10px;background:#238636;border:none;border-radius:6px;color:#fff;font-size:13px;cursor:pointer">
                        🔄 重试此步骤
                    </button>
                    ` : ''}
                    <button onclick="handleInterruptAction('skip')" style="flex:1;padding:10px;background:#6e7681;border:none;border-radius:6px;color:#fff;font-size:13px;cursor:pointer">
                        ⏭️ 跳过继续
                    </button>
                    <button onclick="handleInterruptAction('cancel')" style="flex:1;padding:10px;background:#da3633;border:none;border-radius:6px;color:#fff;font-size:13px;cursor:pointer">
                        ✕ 放弃升级
                    </button>
                </div>
            </div>
        </div>
    `;

    document.body.insertAdjacentHTML('beforeend', dialogHtml);
    window.currentInterruptRecordId = recordId;

    return new Promise((resolve) => {
        interruptDialogResolve = resolve;
    });
}

// 处理中断弹窗按钮点击
async function handleInterruptAction(action) {
    const dialog = document.getElementById('upgrade-interrupt-dialog');
    if (dialog) dialog.remove();

    const recordId = window.currentInterruptRecordId;
    window.currentInterruptRecordId = null;

    let resp = null;
    try {
        resp = await api.respondUpgradeInterrupt(recordId, action);
    } catch (e) {
        console.error('[中断] 响应失败:', e);
    }
    if (!resp || resp.code !== 0) {
        showToast('中断响应提交失败: ' + ((resp && resp.msg) || '网络错误') + '，请重新选择', 'error');
        if (dialog) document.body.appendChild(dialog);
        window.currentInterruptRecordId = recordId;
        return;
    }

    if (action === 'retry') {
        showToast('正在重试...', 'info');
        appendUpgradeLog(`[用户] 重新执行步骤`, 'info');
    } else if (action === 'skip') {
        showToast('正在跳过...', 'info');
        appendUpgradeLog(`[用户] 跳过当前步骤`, 'info');
    } else if (action === 'cancel') {
        showToast('已放弃升级', 'error');
        appendUpgradeLog(`[用户] 取消升级`, 'warn');
        clearInterval(upgradeLogInterval);
        if (envDataView) envDataView.render();
    }

    if (interruptDialogResolve) {
        interruptDialogResolve(action);
        interruptDialogResolve = null;
    }
}

// 关闭中断弹窗（不允许直接关闭）
function handleInterruptClose() {
    showToast('请选择一个操作', 'warn');
}

// 启动升级并显示日志
async function confirmStartUpgrade() {
    const clusterIp = pendingUpgradeClusterIp;
    if (!clusterIp) return;

    // 清除旧的轮询定时器，避免新旧记录状态混淆
    if (upgradePollTimeout) {
        clearTimeout(upgradePollTimeout);
        upgradePollTimeout = null;
    }

    // 检查凭据配置（用于 DIM 通知）——从服务端凭据表判断
    let hasGitLabToken = false;
    try {
        const tr = await fetch(`${API_BASE}/api/credentials?provider=gitlab`);
        const tj = await tr.json();
        hasGitLabToken = !!(tj.success && (tj.credentials || []).length);
    } catch (_) { hasGitLabToken = false; }

    if (!hasGitLabToken) {
        const confirmed = confirm('尚未配置 GitLab Token，升级结果将无法发送 DIM 通知。\n\n是否前往「设置」页面配置？');
        if (confirmed) {
            closeUpgradeModal();
            switchPage('settings', { tab: 'gitlab' });
            return;
        }
        // 用户选择继续升级，不做拦截
    }

    // 支持三种来源：本地文件、已有包、URL下载
    const filePathLocal = document.getElementById('upgrade-file-path').textContent.trim();
    const filePathExisting = document.getElementById('upgrade-existing-path').textContent.trim();
    const filePathUrl = document.getElementById('upgrade-file-path-url').textContent.trim();
    const upgradeFile = filePathLocal || filePathExisting || filePathUrl;

    // 从输入框获取用户名密码（用户可修改）
    const usernameInput = document.getElementById('upgrade-username');
    const passwordInput = document.getElementById('upgrade-password');
    const username = usernameInput ? usernameInput.value.trim() || 'admin' : 'admin';
    const password = passwordInput ? passwordInput.value : '';

    const authDiv = document.getElementById('upgrade-auth-info').querySelector('div[data-platform-url]');
    const platformUrl = authDiv ? authDiv.dataset.platformUrl : '';

    if (!upgradeFile) {
        showToast('请先选择、上传或下载升级包', 'error');
        return;
    }

    // 检查是否有密码
    if (!password) {
        showToast('请输入登录密码', 'warn');
        if (passwordInput) passwordInput.focus();
        return;
    }

    const btn = document.getElementById('btn-confirm-upgrade');
    if (btn) { btn.disabled = true; btn.textContent = '升级中'; }

    // 显示日志区域
    const logSection = document.getElementById('upgrade-log-section');
    const logContent = document.getElementById('upgrade-log-content');
    const statusIndicator = document.getElementById('upgrade-status-indicator');
    if (logSection) logSection.style.display = 'block';
    if (logContent) logContent.innerHTML = '';

    // 扩大模态框
    const modalContent = document.querySelector('#upgrade-modal .modal-content');
    if (modalContent) modalContent.style.maxWidth = '640px';

    // 保存窗口数据，供最小化后恢复使用
    upgradeModalData = { clusterIp, upgradeFile, platformUrl, username, password };

    appendUpgradeLog('开始升级...', 'info');

    // 预检测挂起VM（流式输出日志）
    appendUpgradeLog('预检测虚拟机状态...', 'info');
    const checkRes = await runVmPrecheck(clusterIp, username, password);

    if (checkRes.code !== 0) {
        appendUpgradeLog('预检测失败: ' + (checkRes.msg || '未知错误') + '，继续升级...', 'warn');
    } else {
        const d = checkRes.data || {};
        if (d.has_suspended_vms && !d.fixed) {
            const names = (d.vms || []).map(v => v.name).join(', ');
            appendUpgradeLog('存在未修复的挂起虚拟机，无法升级: ' + names, 'error');
            showToast('存在未修复的挂起虚拟机，无法升级: ' + names, 'error');
            if (btn) { btn.disabled = false; }
            return;
        }
        if (d.has_suspended_vms && d.fixed) {
            appendUpgradeLog('挂起VM已自动修复，继续升级...', 'warn');
        }
    }

    try {
        const res = await api.startUpgrade({
            clusterIp,
            upgrade_file: upgradeFile,
            timeout_minutes: 180,
            username,
            password,
            platform_url: platformUrl
        });
        if (res.code === 0 || res.success) {
            const recordId = res.record_id || res.data?.id;
            upgradeLogRecordId = recordId;
            appendUpgradeLog(`升级已启动 (记录ID: ${recordId})`, 'success');
            showToast(`升级已启动 (记录ID: ${recordId})，可点击最小化隐藏窗口`, 'success');

            // 开始轮询日志，传入clusterIp
            startUpgradeLogPolling(recordId, clusterIp);
        } else {
            appendUpgradeLog(`启动失败: ${res.msg || res.error}`, 'error');
            showToast(res.msg || res.error || '启动升级失败', 'error');
        }
    } catch (err) {
        appendUpgradeLog(`启动失败: ${err.message}`, 'error');
        showToast('启动升级失败: ' + err.message, 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
}

// 轮询升级日志
let upgradeLogClusterIp = null; // 记录当前升级的clusterIp
function startUpgradeLogPolling(recordId, clusterIp) {
    // 用局部变量固定 recordId，避免被后续调用覆盖
    const fixedRecordId = recordId;
    const fixedClusterIp = clusterIp || upgradeModalData.clusterIp;
    upgradeLogRecordId = recordId; // 更新全局，供 restoreUpgradeModal 使用
    upgradeLogClusterIp = fixedClusterIp;
    let lastLogIndex = 0;

    if (upgradeLogInterval) {
        clearInterval(upgradeLogInterval);
    }

    // 更新环境升级状态
    if (upgradeLogClusterIp) {
        upgradingEnvironments[upgradeLogClusterIp] = {
            recordId: recordId,
            status: 'running',
            startTime: new Date().toISOString()
        };
        // 刷新环境表格以显示升级中状态
        if (envDataView) envDataView.render();
    }

    upgradeLogInterval = setInterval(async () => {
        if (!fixedRecordId) {
            clearInterval(upgradeLogInterval);
            return;
        }

        try {
            const res = await api.getUpgradeStatus(fixedRecordId);
            if (res.code !== 0) {
                appendUpgradeLog('查询状态失败', 'error');
                return;
            }

            const record = res.data;
            const statusIndicator = document.getElementById('upgrade-status-indicator');
            const confirmBtn = document.getElementById('btn-confirm-upgrade');

            // 更新状态指示器
            if (statusIndicator) {
                if (record.status === 'running') {
                    statusIndicator.textContent = '● 运行中';
                    statusIndicator.style.color = 'var(--y)';
                } else if (record.status === 'completed') {
                    statusIndicator.textContent = '✓ 完成';
                    statusIndicator.style.color = 'var(--g)';
                    appendUpgradeLog('升级已完成', 'success');
                    clearInterval(upgradeLogInterval);
                } else if (record.status === 'failed') {
                    statusIndicator.textContent = '✗ 失败';
                    statusIndicator.style.color = 'var(--r)';
                    appendUpgradeLog(`升级失败: ${record.error_msg || '未知错误'}`, 'error');
                    clearInterval(upgradeLogInterval);
                } else if (record.status === 'paused') {
                    statusIndicator.textContent = '⏸ 已暂停';
                    statusIndicator.style.color = 'var(--y)';
                } else if (record.status === 'interrupted') {
                    statusIndicator.textContent = '⚠ 中断';
                    statusIndicator.style.color = 'var(--o)';
                }
            }

            // 更新按钮状态
            if (confirmBtn) {
                if (record.status === 'failed') {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = '重试升级';
                } else if (record.status === 'running') {
                    confirmBtn.disabled = true;
                    confirmBtn.textContent = '升级中';
                } else if (record.status === 'completed') {
                    confirmBtn.disabled = true;
                    confirmBtn.textContent = '已完成';
                } else if (record.status === 'paused' || record.status === 'interrupted') {
                    confirmBtn.disabled = false;
                    confirmBtn.textContent = '继续升级';
                }
            }

            // 处理中断状态 - 弹出询问弹窗
            if (record.status === 'interrupted') {
                const existingDialog = document.getElementById('upgrade-interrupt-dialog');
                if (!existingDialog) {
                    showUpgradeInterruptDialog(fixedRecordId, record);
                }
            }

            // 更新全局升级状态
            if (fixedClusterIp) {
                upgradingEnvironments[fixedClusterIp] = {
                    recordId: fixedRecordId,
                    status: record.status,
                    startTime: record.start_time
                };
                if (record.status !== 'running' && record.status !== 'paused') {
                    if (envDataView) envDataView.render();
                }
            }

            // 获取并追加日志
            if (record.log_content) {
                const logs = record.log_content.split('\n').filter(l => l.trim());
                for (let i = lastLogIndex; i < logs.length; i++) {
                    const line = logs[i];
                    let type = 'info';
                    if (line.includes('[错误]') || line.includes('[异常]') || line.includes('error')) {
                        type = 'error';
                    } else if (line.includes('[警告]') || line.includes('[超时]') || line.includes('warn')) {
                        type = 'warn';
                    } else if (line.includes('成功') || line.includes('完成') || line.includes('completed')) {
                        type = 'success';
                    }
                    appendUpgradeLog(line, type);
                }
                lastLogIndex = logs.length;
            }
        } catch (e) {
            console.warn('[升级日志] 轮询失败:', e.message);
        }
    }, 3000);
}

function closeUpgradeModal() {
    const modal = document.getElementById('upgrade-modal');
    if (modal) modal.classList.remove('on');
    // 保留窗口数据和轮询状态，只关闭显示
    // pendingUpgradeClusterIp = null;
}

// 关闭升级窗口（真正关闭，停止轮询）
function forceCloseUpgradeModal() {
    const modal = document.getElementById('upgrade-modal');
    if (modal) modal.classList.remove('on');
    pendingUpgradeClusterIp = null;
    upgradeLogRecordId = null;
    upgradeModalMinimized = false;
    upgradeModalData = {};
    if (upgradeLogInterval) {
        clearInterval(upgradeLogInterval);
        upgradeLogInterval = null;
    }
}

// ==================== 下拉菜单 ====================
function toggleDropdown(btn) {
    const menu = btn.nextElementSibling;
    if (!menu) return;
    const isOpen = menu.style.display === 'block';
    closeEnvDropdowns();
    if (isOpen) return;
    // 挂到 body：td 是 position:sticky 且带 z-index，会形成层叠上下文，
    // 菜单留在单元格里时会被后续行的固定列、分页等元素盖住
    menu.__origin = menu.parentElement;
    menu.__btn = btn;
    document.body.appendChild(menu);
    menu.classList.add('open');
    menu.style.position = 'fixed';
    menu.style.right = 'auto';
    menu.style.top = 'auto';
    menu.style.display = 'block';
    btn.setAttribute('aria-expanded', 'true');
    const btnRect = btn.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - menuRect.width - 8, btnRect.right - menuRect.width));
    menu.style.left = left + 'px';
    // 下方空间不足且上方够高时向上弹
    const spaceBelow = window.innerHeight - btnRect.bottom;
    if (spaceBelow < menuRect.height + 8 && btnRect.top > menuRect.height + 8) {
        menu.style.top = (btnRect.top - menuRect.height - 2) + 'px';
    } else {
        menu.style.top = (btnRect.bottom + 2) + 'px';
    }
}

// 统一关闭所有「更多」下拉：把菜单放回原位置，清掉内联定位
function closeEnvDropdowns() {
    document.querySelectorAll('.dropdown-menu').forEach(m => {
        if (m.style.display !== 'block') return;
        m.style.display = 'none';
        m.classList.remove('open');
        if (m.__origin && m.__origin.isConnected) m.__origin.appendChild(m);
        m.__origin = null;
        if (m.__btn) { m.__btn.setAttribute('aria-expanded', 'false'); m.__btn = null; }
    });
}
// 菜单是 fixed 定位，滚动/缩放后不再与按钮对齐，直接关闭
window.addEventListener('scroll', () => closeEnvDropdowns(), true);
window.addEventListener('resize', () => closeEnvDropdowns());

// 点击页面其他地方关闭下拉
document.addEventListener('click', e => {
    if (!e.target.closest('.dropdown-wrap')) {
        closeEnvDropdowns();
    }
});

// ==================== 存储垃圾处理 ====================

// 当前 GC 轮询状态（clusterIp → intervalId）
const _gcPollMap = {};
let _gcModalClusterIp = null;

/**
 * 打开 GC Modal（阶段一：获取存储列表，渲染勾选界面）
 */
async function openGcModal(clusterIp) {
    closeEnvDropdowns();
    _gcModalClusterIp = clusterIp;

    let items = [];
    try {
        const res = await fetch(`${API_BASE}/api/gc/list/${encodeURIComponent(clusterIp)}`);
        const data = await res.json();
        if (data.code !== 0) { showToast(`获取存储列表失败: ${data.msg}`, 'error'); return; }
        items = data.data || [];
    } catch (err) {
        showToast(`获取存储列表失败: ${err.message}`, 'error');
        return;
    }

    if (items.length === 0) { showToast('该集群没有可用存储', 'warn'); return; }

    _renderGcSelectPhase(clusterIp, items);
}

/**
 * 阶段一：渲染存储勾选界面
 */
function _renderGcSelectPhase(clusterIp, items) {
    const rows = items.map(i => {
        const id = `gc-chk-${i.id}`;
        return `<label data-id="${i.id}" data-name="${i.name}" style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--row-border);cursor:pointer">
            <input type="checkbox" id="${id}" checked
                onchange="this.closest('label').style.opacity = this.checked ? 1 : 0.4"
                style="width:15px;height:15px;accent-color:var(--c);flex-shrink:0">
            <span style="flex:1;color:var(--t);font-size:13px">${i.name}</span>
            <span style="color:var(--t2);font-size:11px">${i.type === 'volume' ? '虚拟卷' : '存储'}</span>
        </label>`;
    }).join('');

    const html = `
    <div id="gc-modal" class="modal" style="z-index:200">
        <div class="modal-content" style="max-width:520px">
            <div class="modal-header">
                <div class="modal-title">存储垃圾处理 - ${clusterIp}</div>
                <button onclick="closeGcModal()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div class="modal-body">
                <div style="color:var(--t2);font-size:12px;margin-bottom:10px">选择要处理的存储（默认全部）</div>
                <div id="gc-storage-list" style="max-height:300px;overflow-y:auto;border:1px solid var(--input-border);border-radius:8px;padding:0 12px;background:var(--surface-3)">
                    ${rows}
                </div>
                <div style="margin-top:12px;display:flex;justify-content:flex-end;gap:8px">
                    <dfx-button onclick="closeGcModal()" data-kind="default" data-label="关闭"></dfx-button>
                    <button id="gc-start-btn" class="action-btn primary" onclick="_startGcScan('${clusterIp}')">开始扫描</button>
                </div>
            </div>
        </div>
    </div>`;

    _showGcModal(html);
}

/**
 * 阶段二：渲染进度界面
 */
function _renderGcProgressPhase(clusterIp, taskId, items) {
    const rows = items.map(i => `
        <div id="gc-item-${i.id}" style="display:flex;align-items:center;gap:10px;padding:10px 0;border-bottom:1px solid var(--row-border)">
            <span id="gc-icon-${i.id}" style="font-size:14px;width:18px;text-align:center;color:#555">○</span>
            <span style="flex:1;color:var(--t);font-size:13px">${i.name}</span>
            <span id="gc-msg-${i.id}" style="color:var(--t2);font-size:11px">待处理</span>
        </div>`).join('');

    const html = `
    <div id="gc-modal" class="modal" style="z-index:200">
        <div class="modal-content" style="max-width:520px">
            <div class="modal-header">
                <div class="modal-title">存储垃圾处理 - ${clusterIp}</div>
                <button onclick="closeGcModal()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div class="modal-body">
                <div id="gc-storage-list" style="max-height:300px;overflow-y:auto;border:1px solid var(--input-border);border-radius:8px;padding:0 12px;background:var(--surface-3)">
                    ${rows}
                </div>
                <div id="gc-summary" style="display:none;margin-top:12px;padding:10px 12px;background:rgba(16,185,129,0.08);border-radius:8px;border:1px solid rgba(16,185,129,0.2);color:var(--g);font-size:13px"></div>
                <div style="margin-top:12px;display:flex;justify-content:flex-end">
                    <dfx-button onclick="closeGcModal()" data-kind="default" data-label="结束"></dfx-button>
                </div>
            </div>
        </div>
    </div>`;

    _showGcModal(html);
    _startGcPoll(clusterIp, taskId);
}

/**
 * 开始扫描（从勾选阶段触发）
 */
async function _startGcScan(clusterIp) {
    // 收集勾选项
    const checked = Array.from(document.querySelectorAll('#gc-storage-list label'))
        .filter(l => l.querySelector('input').checked)
        .map(l => ({ id: l.dataset.id, name: l.dataset.name }));

    if (checked.length === 0) { showToast('请至少选择一个存储', 'warn'); return; }

    try {
        const res = await fetch(`${API_BASE}/api/gc/scan`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clusterIp, storageIds: checked.map(i => i.id) })
        });
        const data = await res.json();
        if (data.code !== 0) { showToast(`启动失败: ${data.msg}`, 'error'); return; }

        envOpsStart('gc', clusterIp, { taskId: data.data.taskId, total: checked.length, items: checked });
        _renderGcProgressPhase(clusterIp, data.data.taskId, checked);
    } catch (err) {
        showToast(`请求失败: ${err.message}`, 'error');
    }
}

/**
 * 轮询任务状态
 */
function _startGcPoll(clusterIp, taskId) {
    if (_gcPollMap[clusterIp]) clearInterval(_gcPollMap[clusterIp]);

    function poll() {
        fetch(`${API_BASE}/api/gc/status/${taskId}`)
            .then(r => r.json())
            .then(data => {
                if (data.code !== 0) {
                    clearInterval(_gcPollMap[clusterIp]);
                    delete _gcPollMap[clusterIp];
                    const msg = data.msg || '未知错误';
                    const summaryEl = document.getElementById('gc-summary');
                    if (summaryEl) {
                        summaryEl.textContent = 'GC 任务状态获取失败：' + msg;
                        summaryEl.style.color = 'var(--r)';
                        summaryEl.style.display = 'block';
                    }
                    showToast('GC 任务状态获取失败: ' + msg, 'error');
                    return;
                }

                const task = data.data;
                let allDone = true;

                for (const item of task.items) {
                    const iconEl = document.getElementById(`gc-icon-${item.id}`);
                    const msgEl  = document.getElementById(`gc-msg-${item.id}`);
                    if (!iconEl || !msgEl) continue;

                    const stepMap = {
                        pending:   { icon: '○', color: '#555' },
                        scanning:  { icon: '⟳', color: 'var(--c)', anim: 'spin 1s linear infinite' },
                        querying:  { icon: '⟳', color: 'var(--c)', anim: 'spin 1s linear infinite' },
                        deleting:  { icon: '⟳', color: 'var(--c)', anim: 'spin 1s linear infinite' },
                        done:      { icon: '✓', color: 'var(--g)' },
                        error:     { icon: '✗', color: 'var(--r)' },
                    };
                    const st = stepMap[item.step] || stepMap.pending;
                    iconEl.textContent = st.icon;
                    iconEl.style.color = st.color;
                    if (st.anim) {
                        iconEl.style.animation = st.anim;
                    } else {
                        iconEl.style.animation = '';
                    }
                    msgEl.textContent = item.message;
                    msgEl.style.color = st.color;
                    if (item.step !== 'done' && item.step !== 'error') allDone = false;
                }

                envOpsSyncGc(clusterIp, task);

                // 全部完成
                if (task.done) {
                    clearInterval(_gcPollMap[clusterIp]);
                    delete _gcPollMap[clusterIp];

                    const sum = task.summary;
                    const summaryEl = document.getElementById('gc-summary');
                    if (summaryEl && sum) {
                        if (sum.cleaned > 0) {
                            summaryEl.textContent = `完成：共处理 ${sum.total} 个存储，清理 ${sum.cleaned} 个文件，释放 ${sum.freedMB} MB`;
                            summaryEl.style.color = 'var(--g)';
                        } else {
                            summaryEl.textContent = `完成：共处理 ${sum.total} 个存储，未发现垃圾文件`;
                            summaryEl.style.color = 'var(--t2)';
                        }
                        summaryEl.style.display = 'block';
                    }
                }
            })
            .catch(() => {});
    }

    poll();
    _gcPollMap[clusterIp] = setInterval(poll, 2000);
}

/**
 * 关闭 Modal 并停止轮询
 */
function closeGcModal() {
    const modal = document.getElementById('gc-modal');
    if (modal) { modal.classList.remove('show'); setTimeout(() => modal.remove(), 200); }
    // 有进行中的跟踪任务时保留轮询：关掉弹窗后顶部状态条仍要能更新到完成
    const tracking = _gcModalClusterIp && envOpsTasks.some(t => t.kind === 'gc' && t.target === _gcModalClusterIp && t.status === 'running');
    if (!tracking && _gcModalClusterIp && _gcPollMap[_gcModalClusterIp]) {
        clearInterval(_gcPollMap[_gcModalClusterIp]);
        delete _gcPollMap[_gcModalClusterIp];
    }
    _gcModalClusterIp = null;
}

function _showGcModal(html) {
    const existing = document.getElementById('gc-modal');
    if (existing) existing.remove();
    document.body.insertAdjacentHTML('beforeend', html);
    const modal = document.getElementById('gc-modal');
    modal.classList.add('show');
    // 点击背景关闭
    modal.addEventListener('click', e => {
        if (e.target.id === 'gc-modal') closeGcModal();
    });
}

// ==================== 日志服务器部署 ====================

let _logServerClusterIp = null;
let _logServerDetectedIps = [];

async function openLogServerModal(clusterIp) {
    closeEnvDropdowns();
    _logServerClusterIp = clusterIp;

    // 先检查当前日志服务器配置
    const checkCmd = "container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e \"ls -l /sf/cfg/vs/vst_log_upload_* 2>/dev/null\"'";
    let detectedIps = [];
    let checkOutput = '';
    let probeOk = false;
    try {
        const res = await fetch(`${API_BASE}/api/batch-ops/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ env_ips: [clusterIp], command: checkCmd, exec_target: 'controller' })
        });
        const data = await res.json();
        if (data.success && data.results?.[0]?.status === 'success') {
            probeOk = true;
            const output = data.results[0].output || '';
            checkOutput = output;
            // 提取所有 vst_log_upload_{ip} 中的 IP
            const re = /vst_log_upload_([\d.]+)/g;
            let m;
            while ((m = re.exec(output)) !== null) {
                if (!detectedIps.includes(m[1])) detectedIps.push(m[1]);
            }
        }
    } catch (err) {
        console.error('[日志服务器] 探测失败:', err);
    }

    _logServerDetectedIps = detectedIps;

    // 从数据库缓存读取 log_server_ip 作为补充
    const envFromDb = envDataCache.find(e => e.cluster_ip === clusterIp);
    const dbLogServerIp = envFromDb?.log_server_ip || null;

    // 合并：如果数据库有值但节点检查未发现，添加到列表
    if (dbLogServerIp && !detectedIps.includes(dbLogServerIp)) {
        detectedIps.push(dbLogServerIp);
        _logServerDetectedIps = detectedIps;
    }

    if (!probeOk && !dbLogServerIp) {
        showToast('日志服务器探测失败，无法判断是否已部署，请稍后重试', 'error');
        return;
    }

    // 同步：如果节点检查发现了 IP 但数据库没有记录，同步到数据库
    if (detectedIps.length > 0 && !dbLogServerIp) {
        try {
            await fetch(`${API_BASE}/api/envs/log-server`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cluster_ip: clusterIp, log_server_ip: detectedIps[detectedIps.length - 1] })
            });
            if (envFromDb) envFromDb.log_server_ip = detectedIps[detectedIps.length - 1];
        } catch {}
    }

    _showLogServerModal(detectedIps, checkOutput);
}

function _showLogServerModal(detectedIps, checkOutput) {
    const existing = document.getElementById('log-server-modal');
    if (existing) existing.remove();

    const hasExisting = detectedIps.length > 0;
    const hasMultiple = detectedIps.length > 1;
    const title = hasExisting ? '修改日志服务器' : '部署日志服务器';
    const ipValue = hasExisting ? detectedIps[detectedIps.length - 1] : '';

    let statusHtml = '';
    if (hasMultiple) {
        // 多个日志服务器配置 - 警告
        statusHtml = `<div style="margin-bottom:10px;padding:8px 10px;background:rgba(234,179,8,0.1);border:1px solid rgba(234,179,8,0.3);border-radius:6px;font-size:12px">
            <span style="color:var(--y);font-weight:600">存在 ${detectedIps.length} 个日志服务器配置（残留）</span>
            <div style="margin-top:4px;color:var(--t2)">当前配置: ${detectedIps.join(', ')}</div>
            <div style="margin-top:4px;color:var(--y)">部署新配置前将自动清理残留文件</div>
        </div>`;
    } else if (hasExisting) {
        statusHtml = `<div style="margin-bottom:10px;padding:8px 10px;background:rgba(16,185,129,0.1);border-radius:6px;font-size:12px">
            <span style="color:var(--g)">已部署</span>
            <span style="color:var(--t2);margin-left:6px">当前日志服务器: ${detectedIps[0]}</span>
        </div>`;
    }

    const html = `<div id="log-server-modal" class="modal" onclick="if(event.target.id==='log-server-modal')closeLogServerModal()">
    <div class="modal-content" style="max-width:480px">
        <div class="modal-header">
            <div class="modal-title">${title}</div>
            <button onclick="closeLogServerModal()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
        </div>
        <div class="modal-body">
            <div style="margin-bottom:12px">
                <span style="color:var(--t2);font-size:12px">环境:</span>
                <span style="color:var(--c);font-size:13px;margin-left:4px">${_logServerClusterIp}</span>
            </div>
            ${statusHtml}
            <div style="margin-bottom:12px">
                <div style="color:var(--t2);font-size:12px;margin-bottom:6px">日志服务器 IP:</div>
                <input id="log-server-ip" type="text" value="${ipValue}" placeholder="输入日志服务器 IP 地址"
                    style="width:100%;padding:8px 10px;background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
            </div>
            <div style="font-size:11px;color:var(--t2);line-height:1.6">
                操作说明：在主控节点执行 vs_cluster_cmd.sh e，会在集群所有节点部署日志上传服务。
                ${hasExisting ? '修改 IP 会覆盖现有配置。' : ''}
                ${hasMultiple ? ' 残留文件将在部署时自动清理。' : ''}
            </div>
        </div>
        <div class="modal-footer" style="display:flex;justify-content:flex-end;gap:8px">
            ${hasMultiple ? `<button class="btn btn-secondary" id="log-server-cleanup-btn" onclick="doCleanupLogServer()">清理残留</button>` : ''}
            <dfx-button onclick="closeLogServerModal()" data-kind="default" data-label="取消"></dfx-button>
            <button class="btn btn-primary" id="log-server-deploy-btn" onclick="doDeployLogServer()">部署</button>
        </div>
        <div id="log-server-result" style="display:none;margin-top:12px;padding:10px;background:var(--surface-3);border-radius:6px;border:1px solid var(--bd);font-family:monospace;font-size:11px;white-space:pre-wrap;max-height:200px;overflow:auto;color:var(--t2)"></div>
    </div>
</div>`;

    document.body.insertAdjacentHTML('beforeend', html);
    document.getElementById('log-server-modal').classList.add('show');
}

function closeLogServerModal() {
    const modal = document.getElementById('log-server-modal');
    if (modal) {
        modal.classList.remove('show');
        modal.remove();
    }
}

async function doCleanupLogServer() {
    const btn = document.getElementById('log-server-cleanup-btn');
    const resultDiv = document.getElementById('log-server-result');
    btn.disabled = true;
    btn.textContent = '清理中...';
    resultDiv.style.display = 'block';
    resultDiv.textContent = '正在清理残留日志服务器配置...\n';

    const clusterIp = _logServerClusterIp;

    try {
        const cleanupCmd = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "rm -f /sf/cfg/vs/vst_log_upload_*"'`;
        resultDiv.textContent += `执行: rm -f /sf/cfg/vs/vst_log_upload_*\n`;

        const res = await fetch(`${API_BASE}/api/batch-ops/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ env_ips: [clusterIp], command: cleanupCmd, exec_target: 'controller' })
        });
        const data = await res.json();

        if (data.success && data.results?.[0]?.status === 'success') {
            _logServerDetectedIps = [];
            resultDiv.style.color = 'var(--g)';
            resultDiv.textContent += '残留配置已清理\n';
            showToast('残留配置已清理', 'success');

            // 更新数据库清空日志服务器 IP
            try {
                await fetch(`${API_BASE}/api/envs/log-server`, {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ cluster_ip: clusterIp, log_server_ip: null })
                });
                const env = envDataCache.find(e => e.cluster_ip === clusterIp);
                if (env) env.log_server_ip = null;
            } catch {}

            // 刷新弹窗状态
            closeLogServerModal();
            await openLogServerModal(clusterIp);
        } else {
            const err = data.results?.[0]?.error || data.error || '未知错误';
            resultDiv.style.color = 'var(--r)';
            resultDiv.textContent += `清理失败: ${err}\n`;
            showToast('清理失败', 'error');
        }
    } catch (err) {
        resultDiv.style.color = 'var(--r)';
        resultDiv.textContent += `请求异常: ${err.message}`;
        showToast('请求失败', 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '清理残留';
    }
}

async function doDeployLogServer() {
    const ip = document.getElementById('log-server-ip')?.value?.trim();
    if (!ip || !/^\d+\.\d+\.\d+\.\d+$/.test(ip)) {
        showToast('请输入有效的 IP 地址', 'error');
        return;
    }

    const btn = document.getElementById('log-server-deploy-btn');
    const resultDiv = document.getElementById('log-server-result');
    btn.disabled = true;
    btn.textContent = '部署中...';
    resultDiv.style.display = 'block';
    resultDiv.textContent = '正在部署日志服务器...\n';

    const clusterIp = _logServerClusterIp;
    const needCleanup = _logServerDetectedIps.length > 1;
    const logServerOpId = envOpsStart('log_server', clusterIp);

    try {
        // 步骤0: 清理残留（如果存在多个日志服务器配置）
        if (needCleanup) {
            const cleanupCmd = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "rm -f /sf/cfg/vs/vst_log_upload_*"'`;
            resultDiv.textContent += `\n[1/${needCleanup ? 3 : 2}] 清理残留配置...\n`;

            const cleanupRes = await fetch(`${API_BASE}/api/batch-ops/execute`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ env_ips: [clusterIp], command: cleanupCmd, exec_target: 'controller' })
            });
            const cleanupData = await cleanupRes.json();

            if (cleanupData.success && cleanupData.results?.[0]?.status === 'success') {
                resultDiv.textContent += `残留配置已清理 (${_logServerDetectedIps.join(', ')})\n`;
            } else {
                resultDiv.textContent += `清理残留失败，继续部署...\n`;
            }
        }

        // 步骤1: 部署
        const deployCmd = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "touch /sf/cfg/vs/vst_log_upload_${ip};/sf/vs/bin/vst_log_upload.sh install;/sf/vs/bin/service_ctrl enable vst_log_upload;touch /tmp/vs/99_vs_srv_started.flag"'`;
        resultDiv.textContent += `\n[${needCleanup ? '2/3' : '1/2'}] 执行部署命令...\n`;

        const deployRes = await fetch(`${API_BASE}/api/batch-ops/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ env_ips: [clusterIp], command: deployCmd, exec_target: 'controller' })
        });
        const deployData = await deployRes.json();

        if (!deployData.success || deployData.results?.[0]?.status !== 'success') {
            const err = deployData.results?.[0]?.error || deployData.error || '未知错误';
            resultDiv.style.color = 'var(--r)';
            resultDiv.textContent += `部署失败: ${err}\n`;
            envOpsFinish(logServerOpId, 'failed', err);
            showToast('部署失败', 'error');
            return;
        }
        resultDiv.textContent += `部署命令执行成功\n`;

        // 步骤2: 验证
        const verifyCmd = `container_exec -n vs-c -d -c 'vs_cluster_cmd.sh e "service_ctrl list | grep vst_log_upload"'`;
        resultDiv.textContent += `\n[${needCleanup ? '3/3' : '2/2'}] 验证部署结果...\n`;

        const verifyRes = await fetch(`${API_BASE}/api/batch-ops/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ env_ips: [clusterIp], command: verifyCmd, exec_target: 'controller' })
        });
        const verifyData = await verifyRes.json();

        if (verifyData.success && verifyData.results?.[0]?.status === 'success') {
            const output = verifyData.results[0].output || '';
            const nodeCount = (output.match(/vst_log_upload/g) || []).length;
            resultDiv.style.color = 'var(--g)';
            resultDiv.textContent += `验证成功：${nodeCount} 个节点已启用 vst_log_upload 服务\n\n${output}`;
            envOpsFinish(logServerOpId, 'success', nodeCount + ' 个节点已启用 vst_log_upload');
            showToast('日志服务器部署成功', 'success');
        } else {
            const err = verifyData.results?.[0]?.error || '验证失败';
            resultDiv.style.color = 'var(--y)';
            resultDiv.textContent += `验证步骤失败: ${err}\n（部署命令可能已成功）`;
            envOpsFinish(logServerOpId, 'failed', '验证失败：' + err);
            showToast('验证步骤失败', 'warning');
        }

        // 更新数据库中的日志服务器 IP
        try {
            const r = await fetch(`${API_BASE}/api/envs/log-server`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cluster_ip: clusterIp, log_server_ip: ip })
            });
            const j = await r.json().catch(() => ({}));
            if (!r.ok || j.success !== true) throw new Error(j.error || `HTTP ${r.status}`);
            // 更新前端缓存
            const env = envDataCache.find(e => e.cluster_ip === clusterIp);
            if (env) env.log_server_ip = ip;
        } catch (err) {
            resultDiv.style.color = 'var(--y)';
            resultDiv.textContent += `\n⚠ 数据库记录未更新: ${err.message}（节点已生效，刷新后状态可能回退）\n`;
            showToast('数据库记录更新失败: ' + err.message, 'warning');
        }
    } catch (err) {
        resultDiv.style.color = 'var(--r)';
        resultDiv.textContent += `请求异常: ${err.message}`;
        envOpsFinish(logServerOpId, 'failed', err.message);
        showToast('请求失败', 'error');
    } finally {
        btn.disabled = false;
        btn.textContent = '部署';
    }
}
// ==================== 删除环境 ====================
async function deleteEnvironment(envKey) {
    if (!envKey) return;
    const confirmed = confirm(`确认删除环境 ${envKey} 吗？\n\n仅从 env_info 表移除该环境记录，历史测试/巡检/升级记录会保留。`);
    if (!confirmed) return;
    try {
        const res = await fetch(`${API_BASE}/api/environments/${encodeURIComponent(envKey)}`, { method: 'DELETE' });
        const data = await res.json();
        if (data.success) {
            showToast('已删除环境 ' + envKey, 'success');
            await loadEnvData();
        } else {
            showToast('删除失败: ' + (data.error || '未知错误'), 'error');
        }
    } catch (err) {
        showToast('请求失败: ' + err.message, 'error');
    }
}
