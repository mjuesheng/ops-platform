/**
 * 人员页旧实现（detail.js）退役后保留的动作函数。
 *
 * 原 detail.js 的人员页初始化、Owner 表格、责任人详情等死代码已删除；
 * 这里只保留仍被外部调用的 5 个全局入口及它们依赖的状态/辅助：
 *   - showSuitesForOwner  ← LegacyWidgets.vue（人员页「测试套」跳转）
 *   - showNodeHardware    ← environments.js（节点硬件详情）
 *   - showDetailEnvDetail ← environments.js（环境详情弹窗）
 *   - closeGitLabTokenModal / saveGitLabTokenAndReload ← app.html（GitLab 令牌弹窗）
 *
 * 行为与原实现完全一致，由 tests/api/detail_actions.test.js 锁定。
 */

// environments.js 会通过 `if (typeof detailAllData !== 'undefined') detailAllData.envs = ...` 写入环境缓存
// Vue 环境页（EnvironmentsPage.vue）通过 window.detailAllData 写入同一对象
const detailAllData = { envs: [] };
if (typeof window !== 'undefined') window.detailAllData = detailAllData;

let pendingGitLabUrl = '';

function closeGitLabTokenModal() {
    const modal = document.getElementById('gitlab-token-modal');
    if (modal) modal.classList.remove('on');
    pendingGitLabUrl = '';
}

async function saveGitLabTokenAndReload() {
    const token = document.getElementById('gitlab-token-input')?.value?.trim();
    if (!token) {
        showToast('请输入Token', 'error');
        return;
    }

    if (!pendingGitLabUrl) {
        showToast('无法确定要保存到哪个域名', 'error');
        return;
    }
    try {
        await saveCredentialToServer(pendingGitLabUrl, token);
        showToast('令牌已保存到服务端', 'success');
    } catch (e) {
        showToast('保存失败: ' + e.message, 'error');
        return;
    }

    closeGitLabTokenModal();
}

function getEnvByIp(envIp) {
    return detailAllData.envs.find(e => e.cluster_ip === envIp || e.env_key === envIp);
}

/**
 * 显示环境详情弹窗
 */
async function showDetailEnvDetail(envIp) {
    const env = getEnvByIp(envIp) || {};

    document.getElementById('detail-info-modal-title').textContent = '环境详情';
    document.getElementById('detail-info-modal-content').innerHTML = '<p class="empty">加载中...</p>';
    // 隐藏操作按钮（环境详情不需要）
    const actionBtn = document.getElementById('detail-info-modal-action');
    if (actionBtn) actionBtn.style.display = 'none';
    document.getElementById('detail-info-modal').classList.add('on');

    try {
        const response = await fetch(`${API_BASE}/api/hardware/env/${envIp}`);
        const result = await response.json();

        const cluster = result.cluster || {};
        const nodes = result.nodes || [];
        const product = (cluster.product || 'hci').toLowerCase();
        const isScp = product.includes('scp');

        const clusterFields = [
            { key: 'cluster_ip', label: '集群IP' },
            { key: 'user_info', label: '使用者' },
            { key: 'group_info', label: '分组' },
            { key: 'node_count', label: '节点数量' },
            { key: 'cluster_status', label: '集群状态' },
            { key: 'purpose', label: '用途' },
            { key: 'remark', label: '备注' },
            { key: 'env_type', label: '环境类型' },
            { key: 'component_type', label: '组件类型' },
            { key: 'solutions', label: '解决方案' },
            { key: 'solutions_version', label: '解决方案版本' },
            { key: 'create_time', label: '创建时间' },
            { key: 'update_time', label: '更新时间' }
        ];

        const clusterHtml = clusterFields.map(f => `
            <div class="detail-item">
                <label>${f.label}</label>
                <span>${cluster[f.key] ?? '-'}</span>
            </div>
        `).join('');

        let nodeListHtml = '<p class="empty">暂无节点信息</p>';
        if (nodes.length > 0) {
            let tableHeaders = '';
            let tableRows = '';

            if (isScp) {
                tableHeaders = `
                    <th style="padding:8px;border:1px solid var(--bd)">序号</th>
                    <th style="padding:8px;border:1px solid var(--bd)">管理IP</th>
                    <th style="padding:8px;border:1px solid var(--bd)">状态</th>
                    <th style="padding:8px;border:1px solid var(--bd)">产品版本</th>
                    <th style="padding:8px;border:1px solid var(--bd)">位置</th>
                `;
                tableRows = nodes.map((node, idx) => `
                    <tr>
                        <td style="padding:8px;border:1px solid var(--bd)">${idx + 1}</td>
                        <td style="padding:8px;border:1px solid var(--bd)">${node.manage_ip || '-'}</td>
                        <td style="padding:8px;border:1px solid var(--bd)">${node.status || '-'}</td>
                        <td style="padding:8px;border:1px solid var(--bd)">${node.product_version || '-'}</td>
                        <td style="padding:8px;border:1px solid var(--bd)">${node.location || '-'}</td>
                    </tr>
                `).join('');
            } else {
                tableHeaders = `
                    <th style="padding:8px;border:1px solid var(--bd)">序号</th>
                    <th style="padding:8px;border:1px solid var(--bd)">管理IP</th>
                    <th style="padding:8px;border:1px solid var(--bd)">ESN</th>
                    <th style="padding:8px;border:1px solid var(--bd)">状态</th>
                    <th style="padding:8px;border:1px solid var(--bd)">产品版本</th>
                    <th style="padding:8px;border:1px solid var(--bd)">位置</th>
                    <th style="padding:8px;border:1px solid var(--bd)">操作</th>
                `;
                tableRows = nodes.map((node, idx) => {
                    const status = node.status || 'unknown';
                    const statusMap = {
                        'online': { text: '在线', class: 'success' },
                        'offline': { text: '离线', class: 'error' },
                        'idle': { text: '空闲', class: 'idle' },
                        'in_use': { text: '使用中', class: 'success' },
                        'normal': { text: '正常', class: 'success' },
                        'lost': { text: '失联', class: 'error' },
                        'abnormal': { text: '异常', class: 'pending' },
                        'warning': { text: '告警', class: 'pending' },
                        'retired': { text: '退役', class: 'idle' },
                        'unknown': { text: '未知', class: 'idle' }
                    };
                    const statusInfo = statusMap[status] || { text: status, class: 'idle' };
                    return `<tr>
                        <td style="padding:8px;border:1px solid var(--bd)">${idx + 1}</td>
                        <td style="padding:8px;border:1px solid var(--bd)">${node.manage_ip || '-'}</td>
                        <td style="padding:8px;border:1px solid var(--bd)">${node.esn || '-'}</td>
                        <td style="padding:8px;border:1px solid var(--bd)"><span class="st ${statusInfo.class}">${statusInfo.text}</span></td>
                        <td style="padding:8px;border:1px solid var(--bd)">${node.product_version || '-'}</td>
                        <td style="padding:8px;border:1px solid var(--bd)">${node.location || '-'}</td>
                        <td style="padding:8px;border:1px solid var(--bd)">
                            <button class="action-btn" onclick="showNodeHardware('${node.esn}')">详情</button>
                        </td>
                    </tr>`;
                }).join('');
            }

            nodeListHtml = `
            <div style="margin-top:24px">
                <h4 style="margin-bottom:12px;color:var(--c)">节点列表 (${nodes.length}个)</h4>
                <div style="max-height:300px;overflow-y:auto">
                    <table style="width:100%;border-collapse:collapse;font-size:12px">
                        <thead>
                            <tr style="background:var(--th-bg)">${tableHeaders}</tr>
                        </thead>
                        <tbody>${tableRows}</tbody>
                    </table>
                </div>
            </div>`;
        }

        const logServerIp = env.log_server_ip || null;
        const logServerHtml = logServerIp
            ? `<div class="detail-item"><label>日志服务器</label><span>${logServerIp}</span></div>`
            : '';

        document.getElementById('detail-info-modal-content').innerHTML = `
            <h4 style="margin-bottom:12px;color:var(--c)">集群信息</h4>
            <div class="detail-grid">${clusterHtml}${logServerHtml}</div>
            ${nodeListHtml}
        `;
    } catch (error) {
        document.getElementById('detail-info-modal-content').innerHTML = `<p class="empty" style="color:var(--r)">加载失败: ${error.message}</p>`;
    }
}

/**
 * 显示节点硬件详情
 */
async function showNodeHardware(esn, view) {
    if (!esn || esn === '-') {
        showToast('该节点无ESN信息', 'error');
        return;
    }

    const content = view?.content || document.getElementById('detail-info-modal-content');
    if (!view) document.getElementById('detail-info-modal-title').textContent = `节点硬件详情 - ESN: ${esn}`;
    content.innerHTML = '<dfx-state data-kind="loading" data-label="加载硬件信息..."></dfx-state>';

    try {
        const response = await fetch(`${API_BASE}/api/hardware/node/${encodeURIComponent(esn)}`);
        const result = await response.json();

        if (result.error) {
            content.innerHTML = `<p class="empty" style="color:var(--r)">${escapeHtml(result.error)}</p>`;
            return;
        }

        const hwNames = {
            'cpu': 'CPU', 'memory': '内存', 'disk': '磁盘', 'nic': '网卡',
            'gpu': 'GPU', 'ex_storage': '外接存储', 'hba': 'HBA卡', 'power': '电源', 'raid': 'RAID卡'
        };

        const fieldNames = {
            'slot': '插槽', 'model': '型号', 'vendor': '厂商', 'core_count': '核数',
            'thread_count': '线程数', 'max_speed': '最大频率', 'microcode': '微代码',
            'arch': '架构', 'cpu_clock_speed': '时钟频率', 'l2_cache': 'L2缓存',
            'comp_status': '状态', 'collected_at': '采集时间', 'size': '大小',
            'type': '类型', 'speed': '速度', 'capacity': '容量', 'interface_type': '接口类型',
            'part_number': '零件号', 'serial_number': '序列号', 'firmware_version': '固件版本',
            'mac_address': 'MAC地址', 'ip_address': 'IP地址', 'port_count': '端口数'
        };

        let html = `<div${view ? '' : ' style="max-height:500px;overflow-y:auto"'}>`;

        for (const [hwType, hwName] of Object.entries(hwNames)) {
            const items = result[hwType];
            if (!items || items.length === 0) continue;

            html += `<div style="margin-bottom:20px">
                <h5 style="color:var(--c);margin-bottom:12px;border-bottom:1px solid var(--bd);padding-bottom:8px">${hwName} (${items.length})</h5>`;

            items.forEach((item, idx) => {
                html += `<div style="background:var(--surface-2);padding:12px;margin-bottom:8px;border-radius:8px">
                    <div style="font-weight:500;margin-bottom:8px">${hwName} ${idx + 1}</div>
                    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px">`;
                for (const [field, label] of Object.entries(fieldNames)) {
                    if (item[field] !== undefined && item[field] !== null) {
                        html += `<div><span style="color:var(--t2)">${label}:</span> <span>${escapeHtml(String(hwType === 'nic' && field === 'model' ? nicModelLabel(item) : item[field]))}</span></div>`;
                    }
                }
                html += `</div></div>`;
            });

            html += `</div>`;
        }

        html += `</div>`;
        content.innerHTML = html;
    } catch (error) {
        content.innerHTML = `<p class="empty" style="color:var(--r)">加载失败: ${escapeHtml(error.message)}</p>`;
    }
}

function showSuitesForOwner(ownerName) {
    switchPage('test-suite');
    setTimeout(() => {
        testSuiteSwitchTab('suite');
        if (testSuiteSuiteAllData.length > 0) {
            const ownerFilter = document.getElementById('ts-suite-owner-filter');
            if (ownerFilter) {
                ownerFilter.value = ownerName;
                loadTestSuiteSuiteData();
            }
        }
    }, 100);
}
