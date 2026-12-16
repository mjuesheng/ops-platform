/**
 * 批量操作功能（供运维页面调用）
 * 复用 environments.js 中的 envDataCache
 */

// 已选环境集合
// 结构: Map<clusterIp, {}>  选中为键值对，未选中无条目
let boSelectedEnvs = new Map();
let boUploadSelectedEnvs = new Map();
let boEnvCache = [];  // 从 environments 页面复用环境数据
let boCurrentTab = 'execute';
let boExecTarget = 'controller';      // 执行命令 Tab 的执行目标
let boUploadExecTarget = 'controller'; // 上传脚本 Tab 的执行目标
let boResultSelectedEnvs = new Map();  // 结果勾选：Map<clusterIp, Set<nodeIp>>

// ==================== 弹窗控制 ====================
function openBatchOpsModal() {
    // boEnvCache 有数据就直接用，没有则异步加载
    boCurrentTab = 'execute';

    const modal = document.getElementById('batch-ops-modal');
    if (!modal) return;

    // 重置状态
    document.getElementById('bo-results').style.display = 'none';
    boSwitchTab('execute');

    modal.classList.add('on');

    if (boEnvCache.length > 0) {
        // 已有数据，刷新版本下拉后渲染
        boFilterChange();
        boRenderUploadEnvList();
    } else {
        // 没有数据，从 API 加载
        const container = document.getElementById('bo-env-list');
        const uploadContainer = document.getElementById('bo-upload-env-list');
        if (container) container.innerHTML = '<div style="color:var(--t2);font-size:12px">加载中...</div>';
        if (uploadContainer) uploadContainer.innerHTML = '<div style="color:var(--t2);font-size:12px">加载中...</div>';

        fetch(`${API_BASE}/api/envs`)
            .then(r => r.json())
            .then(result => {
                boEnvCache = result.data || [];
                boFilterChange();  // 填充版本下拉 + 渲染列表
                boRenderUploadEnvList();
            })
            .catch(() => {
                if (container) container.innerHTML = '<div style="color:var(--t2);font-size:12px">加载失败</div>';
                if (uploadContainer) uploadContainer.innerHTML = '<div style="color:var(--t2);font-size:12px">加载失败</div>';
            });
    }
}

function closeBatchOpsModal() {
    document.getElementById('batch-ops-modal')?.classList.remove('on');
}

// ==================== 标签切换 ====================
function boSwitchTab(tab) {
    boCurrentTab = tab;
    const execBtn = document.getElementById('bo-tab-execute');
    const uploadBtn = document.getElementById('bo-tab-upload');
    const mysqlBtn = document.getElementById('bo-tab-mysql');
    const execPanel = document.getElementById('bo-execute-panel');
    const uploadPanel = document.getElementById('bo-upload-panel');
    const mysqlPanel = document.getElementById('bo-mysql-panel');

    execBtn.className = tab === 'execute' ? 'btn btn-primary' : 'btn btn-secondary';
    uploadBtn.className = tab === 'upload' ? 'btn btn-primary' : 'btn btn-secondary';
    if (mysqlBtn) mysqlBtn.className = tab === 'mysql' ? 'btn btn-primary' : 'btn btn-secondary';
    execPanel.style.display = tab === 'execute' ? 'block' : 'none';
    uploadPanel.style.display = tab === 'upload' ? 'block' : 'none';
    if (mysqlPanel) mysqlPanel.style.display = tab === 'mysql' ? 'block' : 'none';

    if (tab === 'mysql') {
        boRenderMysqlEnvList();
        if (boEnvCache.length === 0) boLoadEnvCache();
    }
    document.getElementById('bo-results').style.display = 'none';
    boResultSelectedEnvs.clear();
    const applyBtn = document.getElementById('bo-apply-results-btn');
    if (applyBtn) applyBtn.style.display = 'none';
}

// ==================== 渲染环境列表（执行命令） ====================
// 判断 env 是否属于指定环境类型（基于 env.group_info 字段）
// type: '稳定性' | '可靠性' | '性能' | '未分组' | ...（环境页"类型"列展示的值）
function _boEnvMatchesType(env, type) {
    const group = env.group_info || '未分组';
    return group === type;
}

// 读取指定 Tab 当前选择的环境类型；'' 表示不限
function _boGetTypeFilter(tab) {
    const id = tab === 'upload' ? 'bo-upload-env-type-filter' : 'bo-env-type-filter';
    return document.getElementById(id)?.value || '';
}

function boRenderEnvList() {
    const container = document.getElementById('bo-env-list');
    const filter = document.getElementById('bo-env-filter');
    const versionFilter = document.getElementById('bo-env-version-filter');
    const countEl = document.getElementById('bo-env-count');
    if (!container || !boEnvCache.length) {
        if (container) container.innerHTML = '<div style="color:var(--t2);font-size:12px">请先在环境管理页面加载数据</div>';
        return;
    }

    const filterType = filter?.value || '';
    const filterVersion = versionFilter?.value || '';
    const opsTypes = _boGetTypeFilter('select');
    const filtered = boEnvCache.filter(e => {
        if (filterType && !(e.product || 'hci').toLowerCase().includes(filterType)) return false;
        if (filterVersion) {
            const envVersion = e.version || '';
            if (!envVersion.startsWith(filterVersion)) return false;
        }
        if (opsTypes && !_boEnvMatchesType(e, opsTypes)) return false;
        return true;
    });

    if (!filtered.length) {
        container.innerHTML = '<div style="color:var(--t2);font-size:12px">无环境</div>';
        if (countEl) countEl.textContent = '';
        return;
    }

    container.innerHTML = filtered.map(env => {
        const ip = env.cluster_ip;
        const envData = boSelectedEnvs.get(ip);
        const isSelected = !!envData;
        const totalNodes = env.node_count || 1;
        const selectedCount = isSelected ? (boExecTarget === 'all_nodes' ? totalNodes : 1) : 0;
        const type = (env.product || 'HCI').toUpperCase();
        const tooltip = boBuildEnvTooltip(env, boExecTarget);
        return `<label style="display:flex;align-items:center;gap:4px;padding:4px 8px;background:var(--surface-2);border-radius:4px;cursor:pointer;border:1px solid ${isSelected ? 'var(--c)' : 'var(--bd)'}">
            <input type="checkbox" ${isSelected ? 'checked' : ''} onchange="boToggleEnv('${ip}', 'select')" style="accent-color:var(--c)">
            <span style="color:var(--c);font-size:12px">${selectedCount}/${totalNodes}</span>
            <span style="color:var(--c);font-size:12px;cursor:help" title="${tooltip.replace(/"/g, '&quot;')}">${ip}</span>
            <span style="color:var(--t2);font-size:10px">${type}</span>
        </label>`;
    }).join('');

    if (countEl) {
        const totalClusters = boSelectedEnvs.size;
        const totalNodes = Array.from(boSelectedEnvs.keys()).reduce((sum, ip) => {
            const env = boEnvCache.find(e => e.cluster_ip === ip);
            const nodeCount = env?.node_count || 1;
            return sum + (boExecTarget === 'all_nodes' ? nodeCount : 1);
        }, 0);
        countEl.textContent = `已选 ${totalClusters} 个集群 ${totalNodes} 个节点`;
    }
}

function boRenderUploadEnvList() {
    const container = document.getElementById('bo-upload-env-list');
    const filter = document.getElementById('bo-upload-env-filter');
    const versionFilter = document.getElementById('bo-upload-env-version-filter');
    const countEl = document.getElementById('bo-upload-env-count');
    if (!container || !boEnvCache.length) {
        if (container) container.innerHTML = '<div style="color:var(--t2);font-size:12px">请先在环境管理页面加载数据</div>';
        return;
    }

    const filterType = filter?.value || '';
    const filterVersion = versionFilter?.value || '';
    const opsTypes = _boGetTypeFilter('upload');
    const filtered = boEnvCache.filter(e => {
        if (filterType && !(e.product || 'hci').toLowerCase().includes(filterType)) return false;
        if (filterVersion) {
            const envVersion = e.version || '';
            if (!envVersion.startsWith(filterVersion)) return false;
        }
        if (opsTypes && !_boEnvMatchesType(e, opsTypes)) return false;
        return true;
    });

    if (!filtered.length) {
        container.innerHTML = '<div style="color:var(--t2);font-size:12px">无环境</div>';
        if (countEl) countEl.textContent = '';
        return;
    }

    container.innerHTML = filtered.map(env => {
        const ip = env.cluster_ip;
        const envData = boUploadSelectedEnvs.get(ip);
        const isSelected = !!envData;
        const totalNodes = env.node_count || 1;
        const selectedCount = isSelected ? (boUploadExecTarget === 'all_nodes' ? totalNodes : 1) : 0;
        const type = (env.product || 'HCI').toUpperCase();
        const tooltip = boBuildEnvTooltip(env, boUploadExecTarget);
        return `<label style="display:flex;align-items:center;gap:4px;padding:4px 8px;background:var(--surface-2);border-radius:4px;cursor:pointer;border:1px solid ${isSelected ? 'var(--c)' : 'var(--bd)'}">
            <input type="checkbox" ${isSelected ? 'checked' : ''} onchange="boToggleEnv('${ip}', 'upload')" style="accent-color:var(--c)">
            <span style="color:var(--c);font-size:12px">${selectedCount}/${totalNodes}</span>
            <span style="color:var(--c);font-size:12px;cursor:help" title="${tooltip.replace(/"/g, '&quot;')}">${ip}</span>
            <span style="color:var(--t2);font-size:10px">${type}</span>
        </label>`;
    }).join('');

    if (countEl) {
        const totalClusters = boUploadSelectedEnvs.size;
        const totalNodes = Array.from(boUploadSelectedEnvs.keys()).reduce((sum, ip) => {
            const env = boEnvCache.find(e => e.cluster_ip === ip);
            const nodeCount = env?.node_count || 1;
            return sum + (boUploadExecTarget === 'all_nodes' ? nodeCount : 1);
        }, 0);
        countEl.textContent = `已选 ${totalClusters} 个集群 ${totalNodes} 个节点`;
    }
}

// 从完整版本字符串中提取纯数字版本
function boExtractVersion(version) {
    if (!version) return '';
    const match = version.match(/^\d+\.\d+\.\d+/);
    return match ? match[0] : '';
}

// 筛选变化时更新版本/类型下拉并重新渲染（统一处理两个 Tab）
function boFilterChange() {
    const verSel = document.getElementById('bo-env-version-filter');
    const uploadVerSel = document.getElementById('bo-upload-env-version-filter');
    const typeSel = document.getElementById('bo-env-type-filter');
    const uploadTypeSel = document.getElementById('bo-upload-env-type-filter');
    const filterVersion = verSel?.value || '';
    const filterType = typeSel?.value || '';

    // 数据加载后首次自动填充版本 + 类型选项
    if (boEnvCache.length > 0 && filterVersion === '' && filterType === '') {
        const versions = [...new Set(boEnvCache.map(e => boExtractVersion(e.version)).filter(Boolean))].sort();
        const types = [...new Set(boEnvCache.map(e => e.group_info || '未分组'))].sort();
        [verSel, uploadVerSel].forEach(sel => {
            if (sel) {
                sel.innerHTML = '<option value="">全部版本</option>' + versions.map(v => `<option value="${v}">${v}</option>`).join('');
            }
        });
        [typeSel, uploadTypeSel].forEach(sel => {
            if (sel) {
                sel.innerHTML = '<option value="">全部类型</option>' + types.map(t => `<option value="${t}">${t}</option>`).join('');
            }
        });
    }

    boRenderEnvList();
    boRenderUploadEnvList();
}

function boToggleEnv(ip, type) {
    if (type === 'select') {
        if (boSelectedEnvs.has(ip)) boSelectedEnvs.delete(ip);
        else boSelectedEnvs.set(ip, {});
        boRenderEnvList();
    } else {
        if (boUploadSelectedEnvs.has(ip)) boUploadSelectedEnvs.delete(ip);
        else boUploadSelectedEnvs.set(ip, {});
        boRenderUploadEnvList();
    }
}

function boSelectAll() {
    const filter = document.getElementById('bo-env-filter')?.value || '';
    const filterVersion = document.getElementById('bo-env-version-filter')?.value || '';
    const opsTypes = _boGetTypeFilter('select');
    const envs = boEnvCache.filter(e => {
        if (filter && !(e.product || 'hci').toLowerCase().includes(filter)) return false;
        if (filterVersion) {
            const envVersion = e.version || '';
            if (!envVersion.startsWith(filterVersion)) return false;
        }
        if (opsTypes && !_boEnvMatchesType(e, opsTypes)) return false;
        return true;
    });
    envs.forEach(e => boSelectedEnvs.set(e.cluster_ip, {}));
    boRenderEnvList();
}

function boDeselectAll() {
    boSelectedEnvs.clear();
    boRenderEnvList();
}

function boSelectMonitored(type) {
    const filter = (type === 'select'
        ? document.getElementById('bo-env-filter')?.value || ''
        : document.getElementById('bo-upload-env-filter')?.value || '');
    const filterVersion = (type === 'select'
        ? document.getElementById('bo-env-version-filter')?.value || ''
        : document.getElementById('bo-upload-env-version-filter')?.value || '');
    const opsTypes = _boGetTypeFilter(type === 'select' ? 'select' : 'upload');
    const targetMap = type === 'select' ? boSelectedEnvs : boUploadSelectedEnvs;
    const renderFn = type === 'select' ? boRenderEnvList : boRenderUploadEnvList;

    const filtered = boEnvCache.filter(e => {
        if (filter && !(e.product || 'hci').toLowerCase().includes(filter)) return false;
        if (filterVersion) {
            const envVersion = e.version || '';
            if (!envVersion.startsWith(filterVersion)) return false;
        }
        if (opsTypes && !_boEnvMatchesType(e, opsTypes)) return false;
        return true;
    });
    const monitored = filtered.filter(e => e.monitor_enabled === 1);
    monitored.forEach(e => targetMap.set(e.cluster_ip, {}));
    renderFn();

    if (monitored.length > 0) {
        showToast(`已选中 ${monitored.length} 个已启用监控的环境`, 'success');
    } else {
        showToast('无已启用监控的环境', 'warning');
    }
}

function boSetExecTarget(type) {
    const selectEl = type === 'select'
        ? document.getElementById('bo-exec-target')
        : document.getElementById('bo-upload-exec-target');
    if (type === 'select') {
        boExecTarget = selectEl?.value || 'controller';
        boRenderEnvList();
    } else {
        boUploadExecTarget = selectEl?.value || 'controller';
        boRenderUploadEnvList();
    }
}

function boUploadSelectAll() {
    const filter = document.getElementById('bo-upload-env-filter')?.value || '';
    const filterVersion = document.getElementById('bo-upload-env-version-filter')?.value || '';
    const opsTypes = _boGetTypeFilter('upload');
    const envs = boEnvCache.filter(e => {
        if (filter && !(e.product || 'hci').toLowerCase().includes(filter)) return false;
        if (filterVersion) {
            const envVersion = e.version || '';
            if (!envVersion.startsWith(filterVersion)) return false;
        }
        if (opsTypes && !_boEnvMatchesType(e, opsTypes)) return false;
        return true;
    });
    envs.forEach(e => boUploadSelectedEnvs.set(e.cluster_ip, {}));
    boRenderUploadEnvList();
}

function boUploadDeselectAll() {
    boUploadSelectedEnvs.clear();
    boRenderUploadEnvList();
}

let boCurrentController = null;

// ==================== 批量执行命令 ====================
async function doBoExecute() {
    if (boSelectedEnvs.size === 0) {
        showToast('请先选择目标环境', 'error');
        return;
    }
    const command = document.getElementById('bo-command')?.value?.trim();
    if (!command) {
        showToast('请输入命令', 'error');
        return;
    }

    const btn = document.getElementById('bo-execute-btn');
    const cancelBtn = document.getElementById('bo-cancel-btn');
    btn.disabled = true;
    btn.style.display = 'none';
    cancelBtn.style.display = '';
    cancelBtn.disabled = false;

    boCurrentController = new AbortController();

    const resultsDiv = document.getElementById('bo-results');
    const summaryEl = document.getElementById('bo-results-summary');
    const listEl = document.getElementById('bo-results-list');
    resultsDiv.style.display = 'block';
    summaryEl.textContent = '正在执行...';

    listEl.innerHTML = '';  // 清空，让后端结果驱动显示
    boResultSelectedEnvs.clear();
    const applyBtn = document.getElementById('bo-apply-results-btn');
    if (applyBtn) applyBtn.style.display = 'none';

    try {
        const envIps = Array.from(boSelectedEnvs.keys());

        const res = await fetch(`${API_BASE}/api/batch-ops/execute`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: boCurrentController.signal,
            body: JSON.stringify({ env_ips: envIps, command, exec_target: boExecTarget })
        });
        const data = await res.json();

        if (!data.success) {
            showToast('执行失败: ' + data.error, 'error');
            resultsDiv.style.display = 'none';
            return;
        }

        for (const r of data.results) {
            const key = r.node_ip ? `${r.env_ip}-${r.node_ip}`.replace(/\./g, '-') : r.env_ip.replace(/\./g, '-');
            let itemEl = document.getElementById(`bo-item-${key}`);
            if (!itemEl) {
                // 动态创建结果项（含 checkbox）
                const displayIp = r.node_ip || r.env_ip;
                const itemHtml = `<div id="bo-item-${key}" style="padding:10px 14px;background:var(--surface-3);border-radius:6px;border:1px solid var(--bd);margin-bottom:6px">
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
                        <input type="checkbox" class="bo-result-check" data-env-ip="${r.env_ip}" data-node-ip="${r.node_ip || ''}" data-status="${r.status}" onchange="boUpdateResultSelection()" style="accent-color:var(--c)">
                        <span style="color:var(--c);font-size:13px">${displayIp}</span>
                        <span id="bo-status-${key}" style="color:var(--y);font-size:12px">⏳</span>
                        <span id="bo-duration-${key}" style="color:var(--t2);font-size:11px"></span>
                    </div>
                    <div id="bo-output-${key}" style="font-family:monospace;font-size:11px;color:var(--t2);white-space:pre-wrap;word-break:break-all;max-height:150px;overflow:auto;display:none"></div>
                </div>`;
                listEl.insertAdjacentHTML('beforeend', itemHtml);
                itemEl = document.getElementById(`bo-item-${key}`);
            }

            const se = document.getElementById(`bo-status-${key}`);
            const de = document.getElementById(`bo-duration-${key}`);
            const oe = document.getElementById(`bo-output-${key}`);
            if (se) {
                if (r.status === 'success') { se.style.color = 'var(--g)'; se.textContent = '✓'; }
                else if (r.status === 'timeout') { se.style.color = 'var(--y)'; se.textContent = '⏰超时'; }
                else { se.style.color = 'var(--r)'; se.textContent = '✗'; }
            }
            if (de && r.duration_seconds) de.textContent = `${r.duration_seconds}秒`;
            if (oe) {
                oe.style.display = 'block';
                oe.style.color = r.status === 'success' ? 'var(--g)' : 'var(--r)';
                oe.textContent = r.status === 'success' ? (r.output || '(无输出)') : (r.error || '');
            }
        }

        summaryEl.textContent = `${data.success_count}/${data.total} 成功`;
        showToast(`完成: ${data.success_count}/${data.total} 成功`, data.success_count === data.total ? 'success' : 'warning');
    } catch (err) {
        if (err.name === 'AbortError') {
            summaryEl.textContent = '已中止';
            showToast('执行已中止', 'warning');
        } else {
            showToast('请求失败: ' + err.message, 'error');
            resultsDiv.style.display = 'none';
        }
    } finally {
        btn.disabled = false;
        btn.style.display = '';
        cancelBtn.style.display = 'none';
        boCurrentController = null;
    }
}

function doBoCancel() {
    if (boCurrentController) {
        boCurrentController.abort();
        boCurrentController = null;
        showToast('正在中止...', 'info');
    }
}

// ==================== SCP 升级快捷操作 ====================
// SCP 环境后台 auto_upgrade.py 可用分支（顺序即下拉展示顺序）
const BO_SCP_BRANCHES = [
    'm-feature-scp-6121', 'develop', 'release', '6.7.0-develop', 'm-feature-700',
    'm-feature-scp-700', 'm-feature-scp-6111', 'm-feature-scp-6112', 'm-feature-scp-6113',
    'm-feature-scp-6120', 'm-feature-scp-vgpu', 'm-feature-scp-700-930', 'm-feature-scp-700-bak',
    'm-feature-scp-700-msc', 'm-feature-scp-700-srm', 'm-feature-scp-700-1130'
];

// 点击「SCP升级」：选择分支 → 填充命令 → 确认后执行
function boScpUpgrade() {
    if (boSelectedEnvs.size === 0) {
        showToast('请先选择目标环境', 'error');
        return;
    }

    const envs = Array.from(boSelectedEnvs.keys())
        .map(ip => boEnvCache.find(e => e.cluster_ip === ip))
        .filter(Boolean);
    const nonScp = envs.filter(e => (e.product || 'hci').toLowerCase() !== 'scp');
    const warnHtml = nonScp.length > 0
        ? `<div style="color:var(--y);font-size:12px;margin-top:8px">⚠ 已选环境中有 ${nonScp.length} 台非 SCP 环境（auto_upgrade.py 可能不存在）：${nonScp.map(e => e.cluster_ip).join('、')}</div>`
        : '';

    const options = BO_SCP_BRANCHES.map(b => `<option value="${b}">${b}</option>`).join('');
    const modalHtml = `
    <div class="modal on" id="bo-scp-modal">
        <div class="modal-content" style="max-width:480px">
            <div class="modal-header">
                <div class="modal-title">⬆ SCP 升级</div>
                <button onclick="document.getElementById('bo-scp-modal').remove()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div class="modal-body">
                <div style="color:var(--t2);font-size:12px;margin-bottom:4px">升级分支:</div>
                <select id="bo-scp-branch" style="width:100%;padding:8px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px" onchange="boUpdateScpCmdPreview()">
                    ${options}
                </select>
                <div style="color:var(--t2);font-size:12px;margin-top:10px">目标环境: ${envs.length} 台</div>
                ${warnHtml}
                <div style="color:var(--t2);font-size:12px;margin-top:10px">将执行命令（升级过程会重启环境）:</div>
                <div id="bo-scp-cmd-preview" style="font-family:monospace;font-size:12px;color:var(--t);background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;padding:8px;margin-top:4px;word-break:break-all">auto_upgrade.py -auto 1 -branch ${BO_SCP_BRANCHES[0]} -reboot 1</div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--bd)">
                <button class="btn btn-secondary" onclick="document.getElementById('bo-scp-modal').remove()">取消</button>
                <button class="btn btn-primary" id="bo-scp-confirm-btn" onclick="boConfirmScpUpgrade()">确认升级</button>
            </div>
        </div>
    </div>`;
    const old = document.getElementById('bo-scp-modal');
    if (old) old.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

// 分支切换时更新命令预览
function boUpdateScpCmdPreview() {
    const branch = document.getElementById('bo-scp-branch')?.value || '';
    const preview = document.getElementById('bo-scp-cmd-preview');
    if (preview) preview.textContent = `auto_upgrade.py -auto 1 -branch ${branch} -reboot 1`;
}

// 确认升级：填充命令框并执行
function boConfirmScpUpgrade() {
    const branch = document.getElementById('bo-scp-branch')?.value;
    if (!branch) {
        showToast('请选择分支', 'error');
        return;
    }
    document.getElementById('bo-scp-modal')?.remove();

    const cmdInput = document.getElementById('bo-command');
    if (cmdInput) cmdInput.value = `auto_upgrade.py -auto 1 -branch ${branch} -reboot 1`;
    doBoExecute();
}

// ==================== 残留虚拟机清理 ====================
// 默认清理名称列表（集成自 vm_clean.py，模糊匹配）
const BO_VM_CLEAN_DEFAULT_NAMES = [
    'SPDK虚拟机克隆混合特性场景测试-克隆',
    '派生混合特性场景测试_派生',
    '混合冷迁移派生虚拟机_派生',
    'rd_',
    '虚拟机克隆混合特性场景测试-克隆',
    '专项-VM快照',
    'data_erase_test'
];


// 点击「残留虚拟机清理」：打开子弹窗，可视化配置后预览/执行
function boVmClean() {
    if (boSelectedEnvs.size === 0) {
        showToast('请先选择目标环境', 'error');
        return;
    }

    const envs = Array.from(boSelectedEnvs.keys())
        .map(ip => boEnvCache.find(e => e.cluster_ip === ip))
        .filter(Boolean);
    const envIps = envs.map(e => e.cluster_ip);

    const nonHci = envs.filter(e => !['hci', 'scp'].includes((e.product || 'hci').toLowerCase()));
    const warnHtml = nonHci.length > 0
        ? `<div style="color:var(--y);font-size:12px;margin-top:8px">⚠ 已选环境中有 ${nonHci.length} 台非 HCI/SCP 环境，可能不支持该操作：${nonHci.map(e => e.cluster_ip).join('、')}</div>`
        : '';

    const modalHtml = `
    <div class="modal on" id="bo-vmclean-modal">
        <div class="modal-content" style="max-width:560px">
            <div class="modal-header">
                <div class="modal-title">🧹 残留虚拟机清理</div>
                <button onclick="document.getElementById('bo-vmclean-modal').remove()" style="background:none;border:none;color:var(--t2);font-size:20px;cursor:pointer" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div class="modal-body">
                <div style="color:var(--t2);font-size:12px;margin-bottom:4px">虚拟机名称（每行一个，默认模糊匹配）:</div>
                <textarea id="bo-vmclean-names" rows="8" style="width:100%;background:var(--surface-3);border:1px solid var(--bd);border-radius:8px;color:var(--t);font-family:monospace;font-size:13px;padding:10px;resize:vertical;box-sizing:border-box;line-height:1.5">${BO_VM_CLEAN_DEFAULT_NAMES.join('\n')}</textarea>

                <div style="display:flex;flex-wrap:wrap;gap:16px;margin-top:10px;font-size:13px;color:var(--t)">
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                        <input type="checkbox" id="bo-vmclean-exact" style="accent-color:var(--c)"> 精确匹配名称
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                        <input type="checkbox" id="bo-vmclean-poweroff" checked style="accent-color:var(--c)"> 开机态先自动关机
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                        <input type="checkbox" id="bo-vmclean-purge" style="accent-color:var(--c)"> 从回收站彻底清除
                    </label>
                    <label style="display:flex;align-items:center;gap:6px;cursor:pointer">
                        <input type="checkbox" id="bo-vmclean-erase" style="accent-color:var(--c)"> 擦除磁盘数据（勾选彻底清除时生效）
                    </label>
                </div>

                <div style="margin-top:10px">
                    <div style="color:var(--t2);font-size:12px;margin-bottom:4px">限定分组（可选，精确匹配 groupname）:</div>
                    <input type="text" id="bo-vmclean-group" placeholder="留空则不限分组" style="width:100%;padding:8px 10px;background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;color:var(--t);font-size:13px;box-sizing:border-box">
                </div>

                <div style="color:var(--t2);font-size:12px;margin-top:10px">目标环境: ${envIps.length} 台（${envIps.join('、')}）</div>
                ${warnHtml}

                <div id="bo-vmclean-preview" style="margin-top:10px;display:none">
                    <div style="color:var(--t2);font-size:12px;margin-bottom:4px">预览结果:</div>
                    <div id="bo-vmclean-preview-body" style="font-size:12px;color:var(--t);background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;padding:8px;max-height:200px;overflow:auto;white-space:pre-wrap;word-break:break-all"></div>
                </div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--bd)">
                <button class="btn btn-secondary" onclick="document.getElementById('bo-vmclean-modal').remove()">关闭</button>
                <button class="btn btn-secondary" id="bo-vmclean-preview-btn" onclick="boVmCleanPreview()">预览</button>
                <button class="btn btn-danger" id="bo-vmclean-exec-btn" onclick="boVmCleanExecute()">执行清理</button>
            </div>
        </div>
    </div>`;
    const old = document.getElementById('bo-vmclean-modal');
    if (old) old.remove();
    document.body.insertAdjacentHTML('beforeend', modalHtml);
}

// 收集弹窗参数；返回 null 表示校验失败
function boVmCleanCollectOpts() {
    const names = (document.getElementById('bo-vmclean-names')?.value || '')
        .split('\n').map(s => s.trim()).filter(Boolean);
    if (names.length === 0) {
        showToast('请输入至少一个虚拟机名称', 'error');
        return null;
    }
    const envIps = Array.from(boSelectedEnvs.keys());
    if (envIps.length === 0) {
        showToast('请先选择目标环境', 'error');
        return null;
    }
    return {
        env_ips: envIps,
        vm_names: names,
        exact: !!document.getElementById('bo-vmclean-exact')?.checked,
        group: document.getElementById('bo-vmclean-group')?.value?.trim() || '',
        power_off: !!document.getElementById('bo-vmclean-poweroff')?.checked,
        purge: !!document.getElementById('bo-vmclean-purge')?.checked,
        erase: !!document.getElementById('bo-vmclean-erase')?.checked,
        confirm: false
    };
}

// 电源/生命周期状态 → 中文标签
const BO_VM_CLEAN_STATUS_LABEL = {
    running: '运行中',
    starting: '启动中',
    stoping: '关闭中',
    stopped: '已关闭',
    suspend: '已挂起',
    lost: '已丢失',
    deleting: '删除中',
    deleted: '已删除'
};

// 按关键字归组环境返回的命中虚拟机，并统计各电源状态台数
function boVmCleanGroupByKeyword(vms, keywords, exact) {
    const groups = keywords.map(kw => ({ keyword: kw, total: 0, states: {} }));
    for (const vm of vms) {
        const name = vm.name || '';
        for (let i = 0; i < keywords.length; i++) {
            const kw = keywords[i];
            if (exact ? name === kw : name.includes(kw)) {
                groups[i].total++;
                const st = vm.status || 'unknown';
                groups[i].states[st] = (groups[i].states[st] || 0) + 1;
            }
        }
    }
    return groups;
}

// 把状态统计对象拼成 "运行中 3 台、已关闭 1 台" 形式
function boVmCleanFormatStates(states) {
    const parts = Object.entries(states)
        .map(([st, n]) => `${BO_VM_CLEAN_STATUS_LABEL[st] || st} ${n} 台`);
    return parts.length ? parts.join('、') : '0 台';
}

// 渲染单次响应（预览/执行共用）：按关键字汇总命中台数与状态分布
function boVmCleanRenderResult(data, keywords, exact) {
    let html = `模式: ${data.mode === 'execute' ? '执行' : '预览'}　`
        + `环境数: ${data.total}　命中: ${data.matched_count}`
        + (data.mode === 'execute' ? `　已删除: ${data.deleted_count}` : '')
        + (data.failed_count ? `　失败环境: ${data.failed_count}` : '')
        + '\n';
    for (const r of (data.results || [])) {
        html += `\n【${r.env_ip}】${r.status}　命中 ${r.matched_count ?? 0} 台`;
        if (r.total !== undefined) html += `　（环境共 ${r.total} 台）`;
        if (r.deleted_count) html += `　删除 ${r.deleted_count} 台`;
        if (r.purged_count) html += `　回收站清除 ${r.purged_count} 台`;
        if (r.power_off_skipped) html += `　关机超时跳过删除 ${r.power_off_skipped} 台`;
        if (r.purge_skipped) html += `　未进回收站跳过 ${r.purge_skipped} 台`;
        if (r.error) html += `　错误: ${r.error}`;
        if (r.purge_error) html += `　清除失败: ${r.purge_error}`;
        html += '\n';

        const groups = boVmCleanGroupByKeyword(r.vms || [], keywords, exact);
        for (const g of groups) {
            html += `  【${g.keyword}】${g.total} 台`
                + (g.total > 0 ? `　（${boVmCleanFormatStates(g.states)}）` : '')
                + '\n';
        }
    }
    return html;
}

async function boVmCleanRequest(confirm) {
    const opts = boVmCleanCollectOpts();
    if (!opts) return;
    opts.confirm = confirm;

    const previewBtn = document.getElementById('bo-vmclean-preview-btn');
    const execBtn = document.getElementById('bo-vmclean-exec-btn');
    const body = document.getElementById('bo-vmclean-preview-body');
    const wrap = document.getElementById('bo-vmclean-preview');
    previewBtn.disabled = true; execBtn.disabled = true;
    wrap.style.display = 'block';
    body.textContent = confirm ? '正在执行清理...' : '正在预览...';

    try {
        const res = await fetch('/api/batch-ops/vm-clean', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(opts)
        });
        const data = await res.json();
        if (!res.ok) {
            body.textContent = `请求失败: ${data.error || res.status}`;
            showToast(data.error || '请求失败', 'error');
            return;
        }
        body.textContent = boVmCleanRenderResult(data, opts.vm_names, opts.exact);
        if (confirm) {
            showToast(`清理完成：命中 ${data.matched_count}，删除 ${data.deleted_count}`, 'success');
        }
    } catch (err) {
        body.textContent = `请求异常: ${err.message}`;
        showToast('请求异常: ' + err.message, 'error');
    } finally {
        previewBtn.disabled = false; execBtn.disabled = false;
    }
}

function boVmCleanPreview() {
    boVmCleanRequest(false);
}

function boVmCleanExecute() {
    const purge = !!document.getElementById('bo-vmclean-purge')?.checked;
    const tip = purge
        ? '将从回收站彻底清除命中的虚拟机（不可恢复），确认执行？'
        : '将删除命中的虚拟机（进入回收站，可恢复），确认执行？';
    if (!window.confirm(tip)) return;
    boVmCleanRequest(true);
}

// ==================== mysql 进程监控部署 ====================
// 与其它 Tab 不同，这里维护自己的勾选集：只针对 goldenDB 环境，且要显示 ARM/C86 便于筛选。
let boMysqlSelectedEnvs = new Set();
let boMysqlBusy = false;

function boLoadEnvCache() {
    const container = document.getElementById('bo-mysql-env-list');
    if (container) container.innerHTML = '<div style="color:var(--t2);font-size:12px">加载中...</div>';
    fetch(`${API_BASE}/api/envs`)
        .then(r => r.json())
        .then(result => {
            boEnvCache = result.data || [];
            boRenderMysqlEnvList();
        })
        .catch(() => {
            if (container) container.innerHTML = '<div style="color:var(--t2);font-size:12px">加载失败</div>';
        });
}

function boNormalizeArch(arch) {
    const a = String(arch || '').toUpperCase();
    if (a.includes('ARM') || a.includes('AARCH')) return 'ARM';
    if (a.includes('C86') || a.includes('X86') || a.includes('AMD') || a.includes('INTEL')) return 'C86';
    return '';
}

function boRenderMysqlEnvList() {
    const container = document.getElementById('bo-mysql-env-list');
    const countEl = document.getElementById('bo-mysql-env-count');
    if (!container) return;

    if (!boEnvCache.length) {
        container.innerHTML = '<div style="color:var(--t2);font-size:12px">加载中...</div>';
        return;
    }

    // 只列出 ARM / C86 环境（goldenDB 只在这两类架构上部署）
    const envs = boEnvCache
        .filter(e => e.cluster_ip)
        .map(e => ({ env: e, arch: boNormalizeArch(e.arch) }))
        .filter(x => x.arch);

    if (!envs.length) {
        container.innerHTML = '<div style="color:var(--t2);font-size:12px">没有 ARM / C86 环境</div>';
        if (countEl) countEl.textContent = '';
        return;
    }

    container.innerHTML = envs.map(({ env, arch }) => {
        const ip = env.cluster_ip;
        const checked = boMysqlSelectedEnvs.has(ip);
        const type = (env.product || 'HCI').toUpperCase();
        return `<label style="display:flex;align-items:center;gap:5px;padding:4px 8px;background:var(--surface-2);border-radius:4px;cursor:pointer;border:1px solid ${checked ? 'var(--c)' : 'var(--bd)'}">
            <input type="checkbox" ${checked ? 'checked' : ''} onchange="boMysqlToggleEnv('${ip}')" style="accent-color:var(--c)">
            <span style="color:var(--t);font-size:12px;font-family:monospace">${ip}</span>
            <span style="color:var(--c);font-size:10px">${arch}</span>
            <span style="color:var(--t2);font-size:10px">${type}</span>
            <span style="color:var(--t2);font-size:10px">${env.node_count || 1} 节点</span>
        </label>`;
    }).join('');

    if (countEl) countEl.textContent = `已选 ${boMysqlSelectedEnvs.size} 个环境`;
}

function boMysqlToggleEnv(ip) {
    if (boMysqlSelectedEnvs.has(ip)) boMysqlSelectedEnvs.delete(ip);
    else boMysqlSelectedEnvs.add(ip);
    boRenderMysqlEnvList();
}

function boMysqlSelectArch(arch) {
    for (const env of boEnvCache) {
        if (!env.cluster_ip) continue;
        const a = boNormalizeArch(env.arch);
        if (!a) continue;
        if (arch === 'all' || a === arch) boMysqlSelectedEnvs.add(env.cluster_ip);
    }
    boRenderMysqlEnvList();
}

function boMysqlDeselectAll() {
    boMysqlSelectedEnvs.clear();
    boRenderMysqlEnvList();
}

async function doBoMysqlDeploy() {
    if (boMysqlBusy) return;
    if (boMysqlSelectedEnvs.size === 0) {
        showToast('请先勾选要部署的环境', 'error');
        return;
    }

    const envIps = Array.from(boMysqlSelectedEnvs);
    const envMetas = envIps.map(ip => {
        const e = boEnvCache.find(x => x.cluster_ip === ip) || {};
        return { cluster_ip: ip, env_key: e.env_key || null, name: e.name || null, arch: e.arch || null };
    });
    if (!window.confirm(`将向 ${envIps.length} 个环境的每个节点部署并启动 mysql 进程探针，确认执行？`)) return;

    const btn = document.getElementById('bo-mysql-deploy-btn');
    const results = document.getElementById('bo-results');
    const list = document.getElementById('bo-results-list');
    const summary = document.getElementById('bo-results-summary');
    boMysqlBusy = true;
    btn.disabled = true;
    btn.textContent = '部署中...';
    results.style.display = 'block';
    list.innerHTML = '<div style="padding:16px;color:var(--t2);font-size:12px">正在逐环境部署，节点多时耗时较长，请勿关闭页面...</div>';
    summary.textContent = '';

    try {
        const res = await fetch(`${API_BASE}/api/mysql-monitor/deploy`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ env_ips: envIps, env_metas: envMetas })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);

        summary.textContent = `${data.success_count}/${data.total} 个环境全部节点成功（目录 ${data.remote_dir}）`;
        list.innerHTML = (data.results || []).map(r => {
            const ok = r.status === 'success';
            const color = ok ? 'var(--g)' : (r.status === 'partial' ? 'var(--y)' : 'var(--r)');
            const nodes = (r.nodes || []).map(n =>
                `<div style="margin-left:14px;font-size:11px;color:${n.status === 'success' ? 'var(--t2)' : 'var(--r)'}">
                    ${n.node_ip} · ${n.status}${n.error ? ' · ' + n.error : ''}
                </div>`).join('');
            return `<div style="padding:8px 10px;border:1px solid var(--bd);border-radius:8px;margin-bottom:8px;background:var(--surface-2)">
                <div style="font-size:12px;color:${color};font-weight:600">
                    ${r.env_ip} · ${r.status} · ${r.node_count || 0} 个节点
                </div>
                ${r.error ? `<div style="font-size:11px;color:var(--r);margin-top:2px">${r.error}</div>` : ''}
                ${nodes}
            </div>`;
        }).join('');

        showToast(`部署完成：${data.success_count}/${data.total} 个环境成功`, data.success_count === data.total ? 'success' : 'warn');
    } catch (err) {
        list.innerHTML = `<div style="padding:16px;color:var(--r);font-size:12px">部署失败: ${err.message}</div>`;
        showToast('部署失败: ' + err.message, 'error');
    } finally {
        boMysqlBusy = false;
        btn.disabled = false;
        btn.textContent = '部署到所有节点';
    }
}

// ==================== 批量上传脚本 ====================
async function doBoUpload() {
    if (boUploadSelectedEnvs.size === 0) {
        showToast('请先选择目标环境', 'error');
        return;
    }
    const fileInput = document.getElementById('bo-file-input');
    const remotePath = document.getElementById('bo-remote-path')?.value?.trim();
    const runAfter = document.getElementById('bo-run-after')?.checked;

    if (!fileInput.files?.length) {
        showToast('请选择文件', 'error');
        return;
    }
    if (!remotePath) {
        showToast('请输入远程路径', 'error');
        return;
    }

    const file = fileInput.files[0];
    const reader = new FileReader();

    reader.onload = async () => {
        const btn = document.getElementById('bo-upload-btn');
        const cancelBtn = document.getElementById('bo-upload-cancel-btn');
        btn.disabled = true;
        btn.style.display = 'none';
        cancelBtn.style.display = '';
        cancelBtn.disabled = false;

        boCurrentController = new AbortController();

        const resultsDiv = document.getElementById('bo-results');
        const summaryEl = document.getElementById('bo-results-summary');
        const listEl = document.getElementById('bo-results-list');
        resultsDiv.style.display = 'block';
        summaryEl.textContent = '正在上传...';

        boResultSelectedEnvs.clear();
        const applyBtn = document.getElementById('bo-apply-results-btn');
        if (applyBtn) applyBtn.style.display = 'none';

        listEl.innerHTML = Array.from(boUploadSelectedEnvs.keys()).map(ip => {
            const key = ip.replace(/\./g, '-');
            return `<div id="bo-item-${key}" style="padding:10px 14px;background:var(--surface-3);border-radius:6px;border:1px solid var(--bd);margin-bottom:6px">
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
                    <input type="checkbox" class="bo-result-check" data-env-ip="${ip}" data-node-ip="" data-status="pending" onchange="boUpdateResultSelection()" style="accent-color:var(--c)">
                    <span style="color:var(--c);font-size:13px">${ip}</span>
                    <span id="bo-status-${key}" style="color:var(--y);font-size:12px">⏳ 上传</span>
                    <span id="bo-duration-${key}" style="color:var(--t2);font-size:11px"></span>
                </div>
                <div id="bo-output-${key}" style="font-family:monospace;font-size:11px;color:var(--t2);white-space:pre-wrap;word-break:break-all;max-height:150px;overflow:auto;display:none"></div>
            </div>`;
        }).join('');

        try {
            const base64 = reader.result.split(',')[1];
            const res = await fetch(`${API_BASE}/api/batch-ops/upload`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: boCurrentController.signal,
                body: JSON.stringify({
                    env_ips: Array.from(boUploadSelectedEnvs.keys()),
                    remote_path: remotePath,
                    run_after_upload: runAfter,
                    file_name: file.name,
                    file_content: base64
                })
            });
            const data = await res.json();

            if (!data.success) {
                showToast('上传失败: ' + data.error, 'error');
                return;
            }

            for (const r of data.results) {
                const key = r.env_ip.replace(/\./g, '-');
                const se = document.getElementById(`bo-status-${key}`);
                const de = document.getElementById(`bo-duration-${key}`);
                const oe = document.getElementById(`bo-output-${key}`);
                // 更新 checkbox 的 data-status
                const check = document.querySelector(`#bo-item-${key} .bo-result-check`);
                if (check) check.dataset.status = r.status;
                if (se) {
                    if (r.status === 'success') {
                        se.style.color = 'var(--g)';
                        se.textContent = runAfter && r.exec_result ? (r.exec_result.status === 'success' ? '✓ 已执行' : '✓ 已上传') : '✓';
                    } else {
                        se.style.color = 'var(--r)';
                        se.textContent = '✗ 失败';
                    }
                }
                if (de && r.duration_seconds) de.textContent = `${r.duration_seconds}秒`;
                if (oe) {
                    oe.style.display = 'block';
                    if (r.status === 'success' && runAfter && r.exec_result) {
                        oe.style.color = r.exec_result.status === 'success' ? 'var(--g)' : 'var(--y)';
                        oe.textContent = r.exec_result.status === 'success' ? (r.exec_result.output || '执行成功') : (r.exec_result.error || '执行失败');
                    } else if (r.status === 'success') {
                        oe.style.color = 'var(--g)';
                        oe.textContent = '上传成功';
                    } else {
                        oe.style.color = 'var(--r)';
                        oe.textContent = r.upload_error || '';
                    }
                }
            }

            summaryEl.textContent = `${data.success_count}/${data.total} 成功`;
            showToast(`完成: ${data.success_count}/${data.total} 成功`, data.success_count === data.total ? 'success' : 'warning');
        } catch (err) {
            if (err.name === 'AbortError') {
                summaryEl.textContent = '已中止';
                showToast('上传已中止', 'warning');
            } else {
                showToast('请求失败: ' + err.message, 'error');
            }
        } finally {
            btn.disabled = false;
            btn.style.display = '';
            cancelBtn.style.display = 'none';
            boCurrentController = null;
        }
    };

    reader.onerror = () => showToast('读取文件失败', 'error');
    reader.readAsDataURL(file);
}

// ==================== 结果勾选与继续操作 ====================

function boUpdateResultSelection() {
    const checks = document.querySelectorAll('.bo-result-check:checked');
    boResultSelectedEnvs.clear();
    checks.forEach(cb => {
        const envIp = cb.dataset.envIp;
        const nodeIp = cb.dataset.nodeIp || '';
        if (!boResultSelectedEnvs.has(envIp)) {
            boResultSelectedEnvs.set(envIp, new Set());
        }
        if (nodeIp) {
            boResultSelectedEnvs.get(envIp).add(nodeIp);
        }
    });

    const btn = document.getElementById('bo-apply-results-btn');
    if (btn) {
        if (boResultSelectedEnvs.size > 0) {
            btn.style.display = '';
            btn.textContent = `📋 用选中环境继续操作 (${boResultSelectedEnvs.size})`;
        } else {
            btn.style.display = 'none';
        }
    }
}

function boResultSelectAll() {
    document.querySelectorAll('.bo-result-check').forEach(cb => cb.checked = true);
    boUpdateResultSelection();
}

function boResultDeselectAll() {
    document.querySelectorAll('.bo-result-check').forEach(cb => cb.checked = false);
    boUpdateResultSelection();
}

function boResultSelectFailed() {
    document.querySelectorAll('.bo-result-check').forEach(cb => {
        const status = cb.dataset.status || '';
        cb.checked = (status === 'failed' || status === 'timeout');
    });
    boUpdateResultSelection();
}

function boApplyResultSelection() {
    if (boResultSelectedEnvs.size === 0) {
        showToast('请先勾选结果', 'error');
        return;
    }

    // 根据当前 Tab 确定目标 Map
    const targetMap = boCurrentTab === 'execute' ? boSelectedEnvs : boUploadSelectedEnvs;
    const renderFn = boCurrentTab === 'execute' ? boRenderEnvList : boRenderUploadEnvList;

    // 替换目标环境为勾选的结果环境
    targetMap.clear();
    for (const [envIp] of boResultSelectedEnvs) {
        targetMap.set(envIp, {});
    }

    // 清空结果区域
    document.getElementById('bo-results').style.display = 'none';
    document.getElementById('bo-results-list').innerHTML = '';
    boResultSelectedEnvs.clear();

    const btn = document.getElementById('bo-apply-results-btn');
    if (btn) btn.style.display = 'none';

    // 重新渲染环境列表
    renderFn();

    showToast(`已将 ${targetMap.size} 个环境设为目标`, 'success');
}

// ==================== 环境标签 Tooltip ====================

function boBuildEnvTooltip(env, execTarget) {
    const clusterIp = env.cluster_ip;
    let tooltip = `主控: ${clusterIp}`;

    if (execTarget === 'mysql_master') {
        tooltip += `\n执行: mysql-master`;
    } else if (execTarget === 'all_nodes') {
        if (env.nodes && env.nodes.length > 0) {
            const otherNodes = env.nodes.map(n => n.manage_ip).filter(ip => ip && ip !== clusterIp);
            if (otherNodes.length > 0) {
                tooltip += `\n节点: ${otherNodes.join(', ')}`;
            }
        }
    }

    return tooltip;
}