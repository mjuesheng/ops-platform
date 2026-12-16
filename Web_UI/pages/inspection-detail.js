/**
 * 巡检详情页面模块
 * 展示每次巡检的各巡检项状态和结果概览
 */

// 全局状态
let inspectionDetailId = null;
let inspectionDetailData = null;
let inspectionDetailItems = [];
let itemTypesCache = [];  // 缓存巡检项类型

function initInspectionDetailPage() {
    // 从 hash 参数获取巡检ID
    const pageParams = getPageParams('inspection-detail');
    inspectionDetailId = pageParams.id;

    if (!inspectionDetailId) {
        document.getElementById('insp-detail-items-container').innerHTML = '<div class="empty"><dfx-state data-kind="empty" data-label="缺少巡检ID参数"></dfx-state></div>';
        return;
    }

    // 先加载巡检基本信息，再加载巡检项（确保 inspectionDetailData 先准备好）
    loadInspectionDetailInfo().then(() => {
        loadInspectionDetailItems();
        loadInspectionPipelineFailureCount();
    });

    // 绑定弹窗关闭事件
    bindModalEvents();
}

function destroyInspectionDetailPage() {}

// 加载巡检关联的流水线失败用例数（用于在 pipeline_check 卡片上显示）
async function loadInspectionPipelineFailureCount() {
    try {
        const response = await fetch(`${API_BASE}/api/ops/inspections/${inspectionDetailId}/pipeline-failures`);
        const result = await response.json();
        const count = result.total || 0;
        // 找到 pipeline_check 卡片并把 result_count 注入
        const pipelineItem = inspectionDetailItems.find(item => item.item_code === 'pipeline_check');
        if (pipelineItem) pipelineItem.result_count = count;
        // 直接更新 DOM 上的对应元素（如果存在）
        const card = document.querySelector('[data-pipeline-check-card]');
        if (card) {
            const countEl = card.querySelector('[data-pipeline-fail-count]');
            if (countEl) {
                countEl.textContent = count;
                countEl.style.color = count > 0 ? 'var(--r)' : 'var(--g)';
            }
        }
    } catch (e) {
        console.error('加载流水线失败用例数失败:', e);
    }
}

// 加载巡检基本信息
async function loadInspectionDetailInfo() {
    try {
        const response = await fetch(`${API_BASE}/api/ops/inspections/${inspectionDetailId}`);
        inspectionDetailData = await response.json();

        document.getElementById('insp-detail-id').textContent = inspectionDetailData.id;
        document.getElementById('insp-detail-env-ip').textContent = `${inspectionDetailData.env_ip}:${inspectionDetailData.port || 443}`;

        // 状态显示
        const statusEl = document.getElementById('insp-detail-status');
        const status = inspectionDetailData.status || 'unknown';
        const statusMap = {
            'running': { text: '进行中', color: 'var(--c)' },
            'completed': { text: '已完成', color: 'var(--g)' },
            'failed': { text: '失败', color: 'var(--r)' }
        };
        const statusInfo = statusMap[status] || { text: status, color: 'var(--t2)' };
        statusEl.textContent = statusInfo.text;
        statusEl.style.color = statusInfo.color;

        document.getElementById('insp-detail-type').textContent = inspectionDetailData.env_type || '-';
        document.getElementById('insp-detail-time').textContent = inspectionDetailData.create_time ?
            new Date(inspectionDetailData.create_time).toLocaleString('zh-CN') : '-';

        // 失败原因：从 report JSON 解析，仅在失败时显示
        const errorRow = document.getElementById('insp-detail-error-row');
        const errorEl = document.getElementById('insp-detail-error');
        if (errorRow && errorEl) {
            let errorMsg = '';
            if (status === 'failed') {
                const raw = inspectionDetailData.report || inspectionDetailData.error_message || '';
                if (raw) {
                    try {
                        const r = typeof raw === 'string' ? JSON.parse(raw) : raw;
                        if (r.login_failed) {
                            errorMsg = '前台登录失败（用户名或密码错误）';
                            if (r.login_user)       errorMsg += `\n登录账号：${r.login_user}`;
                            if (r.login_password)   errorMsg += `\n登录密码：${r.login_password}`;
                        } else if (r.ssh_failed) {
                            errorMsg = 'SSH 连接失败';
                            if (r.ssh_user)         errorMsg += `\nSSH 账号：${r.ssh_user}`;
                            if (r.ssh_password)     errorMsg += `\nSSH 密码：${r.ssh_password}`;
                        } else if (r.timeout)      errorMsg = '巡检超时';
                        else if (r.network_error) errorMsg = '网络错误：' + r.network_error;
                        else if (r.error)        errorMsg = String(r.error);
                        else if (r.message)      errorMsg = String(r.message);
                        else if (r.errorMsg)     errorMsg = String(r.errorMsg);
                        else errorMsg = String(raw);
                    } catch (e) { errorMsg = String(raw); }
                }
                if (!errorMsg) errorMsg = '巡检失败（具体原因未知）';
            }
            if (errorMsg) {
                errorEl.textContent = errorMsg;
                errorRow.style.display = 'block';
            } else {
                errorRow.style.display = 'none';
            }
        }

        // 确认状态按钮显示
        const confirmBtn = document.getElementById('insp-confirm-btn');
        if (confirmBtn) {
            if (inspectionDetailData.confirmed === 0) {
                // 未确认：恢复按钮为可点击的"确认巡检"状态
                confirmBtn.style.display = 'inline-block';
                confirmBtn.style.background = 'rgba(234,179,8,0.15)';
                confirmBtn.style.color = 'var(--y)';
                confirmBtn.style.borderColor = 'var(--y)';
                confirmBtn.textContent = '✓ 确认巡检';
                confirmBtn.disabled = false;
                confirmBtn.onclick = confirmInspectionDetail;
            } else {
                // 已确认：按钮显示"已确认"并禁用
                confirmBtn.style.display = 'inline-block';
                confirmBtn.style.background = 'rgba(16,185,129,0.15)';
                confirmBtn.style.color = 'var(--g)';
                confirmBtn.style.borderColor = 'var(--g)';
                confirmBtn.textContent = '✓ 已确认';
                confirmBtn.disabled = true;
                confirmBtn.onclick = null;
            }
        }

        // 渲染采集日志状态
        renderCollectLogs(inspectionDetailData.collect_logs || []);
    } catch (error) {
        console.error('加载巡检信息失败:', error);
    }
}

// 确认巡检记录（详情页）
async function confirmInspectionDetail() {
    if (!confirm('确认此巡检记录的问题已处理？')) return;

    try {
        const username = document.getElementById('current-user-name')?.textContent ||
                        document.querySelector('.user-name')?.textContent || 'admin';

        const response = await fetch(`${API_BASE}/api/ops/inspections/${inspectionDetailId}/confirm`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username })
        });

        const result = await response.json();
        if (result.success) {
            showToast('确认成功', 'success');
            // 改变按钮样式为已确认
            const confirmBtn = document.getElementById('insp-confirm-btn');
            if (confirmBtn) {
                confirmBtn.style.background = 'rgba(16,185,129,0.15)';
                confirmBtn.style.color = 'var(--g)';
                confirmBtn.style.borderColor = 'var(--g)';
                confirmBtn.textContent = '✓ 已确认';
                confirmBtn.disabled = true;
                confirmBtn.onclick = null;
            }
            // 刷新详情
            loadInspectionDetailInfo();
        } else {
            showToast('确认失败: ' + (result.error || '未知错误'), 'error');
        }
    } catch (error) {
        showToast('确认失败: ' + error.message, 'error');
    }
}

// 渲染采集范围状态
function renderCollectLogs(collectLogs) {
    const container = document.getElementById('insp-detail-collect-logs');
    if (!container) return;

    if (collectLogs.length === 0) {
        container.innerHTML = '<div style="color:var(--t2)">巡检范围内无采集记录</div>';
        return;
    }

    container.innerHTML = collectLogs.map(log => {
        const status = log.status || 'unknown';
        let statusHtml = '';
        let linkHtml = '';

        if (status === 'success') {
            statusHtml = `<span style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(16,185,129,0.15);color:var(--g)">✓ 已采集</span>`;
            if (log.download_link) {
                linkHtml = `<a href="${log.download_link}" target="_blank" style="color:var(--c);font-size:12px;text-decoration:none;margin-left:8px">📥 下载链接</a>`;
            }
        } else if (status === 'running') {
            statusHtml = `<span style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(0,212,255,0.15);color:var(--c)">⏳ 采集中 ${log.process || 0}%</span>`;
        } else if (status === 'failed') {
            statusHtml = `<span style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(239,68,68,0.15);color:var(--r)">✗ 采集失败</span>`;
            if (log.error_msg) {
                linkHtml = `<span style="color:var(--t2);font-size:11px;margin-left:8px" title="${log.error_msg}">${log.error_msg.substring(0, 30)}...</span>`;
            }
        } else if (status === 'not_collected') {
            statusHtml = `<span style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(139,156,158,0.15);color:var(--t2)">○ 未采集</span>`;
        } else {
            statusHtml = `<span style="padding:4px 8px;border-radius:6px;font-size:11px;background:rgba(139,156,158,0.15);color:var(--t2)">${status}</span>`;
        }

        // 显示采集时间范围
        const dateRange = log.collect_log_date_range || log.collect_date || '-';

        return `
            <div style="display:flex;align-items:center;gap:8px;padding:10px 16px;background:var(--surface-2);border-radius:8px;border:1px solid var(--bd)">
                <span style="font-size:14px;color:var(--t)">📅 采集范围: ${dateRange}</span>
                ${statusHtml}
                ${linkHtml}
            </div>
        `;
    }).join('');
}

// 加载巡检项列表
async function loadInspectionDetailItems() {
    const container = document.getElementById('insp-detail-items-container');
    if (!container) return;
    container.innerHTML = '<div class="loading"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';

    try {
        // 先获取巡检项类型列表
        const typesResponse = await fetch(`${API_BASE}/api/ops/item-types`);
        const typesResult = await typesResponse.json();
        itemTypesCache = typesResult.data || [];

        // 获取本次巡检的巡检项执行记录
        const itemsResponse = await fetch(`${API_BASE}/api/ops/inspections/${inspectionDetailId}/items`);
        const itemsResult = await itemsResponse.json();
        inspectionDetailItems = itemsResult.data || [];

        // 按三大分类分组：平台检查、服务检查、系统检查
        // 平台检查：操作日志+告警日志（合并为日志巡检）
        // 服务检查：core文件检查
        // 系统检查：其他（后台进程、存储、网络等）
        const categories = {
            platform: { name: '平台检查', icon: '🖥️', items: [] },
            service: { name: '服务检查', icon: '⚙️', items: [] },
            system: { name: '系统检查', icon: '🔧', items: [] }
        };

        let logInspectionItem = null;

        itemTypesCache.forEach(type => {
            const executedItem = inspectionDetailItems.find(item => item.item_code === type.code);

            // 兼容旧数据：如果 inspection_items 表没有记录，但巡检已完成且非登录失败，则认为已执行
            // 注意：pipeline_check 必须有 inspection_items 记录才显示卡片
            // （因为日志类巡检在旧数据中可能没有 inspection_items 记录，但 pipeline_check 是后加的功能，必须有记录）
            const inspectionCompleted = inspectionDetailData?.status === 'completed' && !inspectionDetailData?.login_failed;
            const isExecuted = !!executedItem ||
                (inspectionCompleted && (type.code === 'operation_log' || type.code === 'alert_log'));

            // 只显示执行过的巡检项
            if (!isExecuted && !executedItem) {
                return; // 跳过未执行的巡检项
            }

            // 构建完整的巡检项数据
            const itemData = {
                ...type,
                executed: true,
                ...executedItem,
                _itemType: type  // 保存原始类型定义
            };

            if (type.code === 'operation_log' || type.code === 'alert_log') {
                // 合并日志类巡检项到平台检查
                if (!logInspectionItem) {
                    logInspectionItem = {
                        ...itemData,
                        code: 'log_inspection',
                        name: '日志巡检',
                        icon: '📊',
                        description: '操作日志和告警日志分析',
                        status: executedItem?.status || 'completed',
                        _isLogCombined: true
                    };
                    categories.platform.items.push(logInspectionItem);
                }
            } else if (type.code === 'pipeline_check') {
                // 流水线巡检：单独成一项，与日志巡检同级别，跳转到流水线巡检页面
                const pipelineItem = {
                    ...itemData,
                    code: 'pipeline_check',
                    name: '流水线巡检',
                    icon: '🔧',
                    description: '本环境在巡检时间范围内流水线失败用例分析',
                    status: executedItem?.status || 'completed',
                    _isPipelineCheck: true
                };
                categories.platform.items.push(pipelineItem);
            } else if (type.code === 'core_file') {
                // Core文件检查归类到服务检查
                categories.service.items.push(itemData);
            } else if (type.code === 'banner_alert') {
                // 横幅告警归类到平台检查
                categories.platform.items.push(itemData);
            } else {
                // 其他巡检项归类到系统检查
                categories.system.items.push(itemData);
            }
        });

        // 如果没有执行任何巡检项，显示空状态
        const hasAnyItems = categories.platform.items.length > 0 ||
                           categories.service.items.length > 0 ||
                           categories.system.items.length > 0;
        if (!hasAnyItems) {
            container.innerHTML = '<div class="empty"><dfx-state data-kind="empty" data-label="暂无巡检项执行记录"></dfx-state></div>';
            return;
        }

        // 渲染板块
        container.innerHTML = Object.entries(categories).map(([key, category]) => {
            if (category.items.length === 0) return '';
            return `
                <div class="control-panel" style="padding:20px;margin-bottom:16px">
                    <h3 style="margin-bottom:16px;color:var(--c)">${category.icon} ${category.name}</h3>
                    <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:20px">
                        ${renderCategoryItems(category.items)}
                    </div>
                </div>
            `;
        }).join('');

        // 计算进度
        const completedCount = inspectionDetailItems.filter(item => item.status === 'completed').length;
        const totalExecuted = inspectionDetailItems.length;
        document.getElementById('insp-detail-progress').textContent = `${completedCount}/${totalExecuted}`;
    } catch (error) {
        container.innerHTML = `<div class="empty">加载失败: ${error.message}</div>`;
    }
}

// 渲染分类内的巡检项卡片
function renderCategoryItems(items) {
    return items.map(item => {
        const status = item.executed ? (item.status || 'pending') : 'pending';
        const statusInfo = getInspectionItemStatusInfo(status);

        // 日志巡检项（合并项）显示详细统计
        let resultHtml = '-';
        if (item._isPipelineCheck && item.executed && (item.status === 'completed' || item.status === 'warning')) {
            // 流水线巡检：显示巡检时间范围内失败用例数（仅 completed/warning 才显示，pending 不显示）
            const failCount = item.result_count || 0;
            resultHtml = `
                <div style="display:flex;gap:16px;font-size:12px;flex-wrap:wrap" data-pipeline-fail-info>
                    <div><span style="color:var(--t2)">失败用例:</span> <span style="color:${failCount > 0 ? 'var(--r)' : 'var(--g)'};font-weight:600" data-pipeline-fail-count>${failCount}</span></div>
                </div>
            `;
        } else if (item._isPipelineCheck && item.executed && item.status === 'pending') {
            // pipeline_check pending：显示"未执行"，不显示失败用例数
            resultHtml = `<div style="color:var(--t2);font-size:12px">未执行</div>`;
        } else if (item._isLogCombined && item.executed) {
            const failUlog = inspectionDetailData?.fail_ulog || 0;
            const timeoutUlog = inspectionDetailData?.timeout_ulog || 0;
            const totalAlert = inspectionDetailData?.total_alert || 0;
            const issueCount = inspectionDetailData?.issue_count || 0;

            resultHtml = `
                <div style="display:flex;gap:16px;font-size:12px;flex-wrap:wrap">
                    <div><span style="color:var(--t2)">失败:</span> <span style="color:${failUlog > 0 ? 'var(--r)' : 'var(--g)'};font-weight:600">${failUlog}</span></div>
                    <div><span style="color:var(--t2)">超时:</span> <span style="color:${timeoutUlog > 0 ? 'var(--y)' : 'var(--t)'};font-weight:600">${timeoutUlog}</span></div>
                    <div><span style="color:var(--t2)">告警:</span> <span style="color:${totalAlert > 0 ? 'var(--y)' : 'var(--t)'};font-weight:600">${totalAlert}</span></div>
                    <div><span style="color:var(--t2)">提单:</span> <span style="color:${issueCount > 0 ? 'var(--c)' : 'var(--t)'};font-weight:600">${issueCount}</span></div>
                </div>
            `;
        } else if (item.code === 'banner_alert' && item.executed && item.result_summary) {
            // 横幅告警：显示总数和忽略数
            try {
                const bannerData = typeof item.result_summary === 'string' ? JSON.parse(item.result_summary) : item.result_summary;
                const totalBanners = item.result_count || 0;
                const ignoredCount = bannerData.ignored_count || 0;
                const activeCount = bannerData.active_count || (totalBanners - ignoredCount);

                resultHtml = `
                    <div style="display:flex;gap:16px;font-size:12px;flex-wrap:wrap">
                        <div><span style="color:var(--t2)">总数:</span> <span style="color:${totalBanners > 0 ? 'var(--y)' : 'var(--g)'};font-weight:600">${totalBanners}</span></div>
                        <div><span style="color:var(--t2)">忽略:</span> <span style="color:var(--t);font-weight:600">${ignoredCount}</span></div>
                    </div>
                `;
            } catch (e) {
                resultHtml = `<span style="color:var(--y)">${item.result_count || 0}</span> 条`;
            }
        } else if (item.code === 'core_file' && item.executed) {
            // Core 文件检查：拆开显示"新 core"和"已忽略"
            // result_count = 总 core 数；从 result_summary 解析 ignored 数（"已忽略N个"）
            const totalCount = item.result_count || 0;
            let ignoredCount = 0;
            if (item.result_summary) {
                // 兼容两种格式："已忽略2个" 和 "已忽略: 2个"
                const m = String(item.result_summary).match(/已忽略[:\s]*(\d+)\s*个/);
                if (m) ignoredCount = parseInt(m[1], 10) || 0;
            }
            const newCount = Math.max(0, totalCount - ignoredCount);
            resultHtml = `
                <div style="display:flex;gap:16px;font-size:12px;flex-wrap:wrap">
                    <div><span style="color:var(--t2)">新 core:</span> <span style="color:${newCount > 0 ? 'var(--r)' : 'var(--g)'};font-weight:600">${newCount}</span></div>
                    <div><span style="color:var(--t2)">已忽略:</span> <span style="color:var(--t);font-weight:600">${ignoredCount}</span></div>
                </div>
            `;
        } else if (item.executed && item.result_count !== undefined && item.result_count !== null) {
            resultHtml = `<span style="color:${item.result_count > 0 ? 'var(--y)' : 'var(--g)'}">${item.result_count}</span> 条`;
        } else if (item.executed && item.result_summary) {
            resultHtml = item.result_summary;
        }

        // 操作按钮
        let actionBtn = '';
        if (item._isPipelineCheck) {
            // 流水线巡检项：查看流水线失败用例
            if (item.executed && (item.status === 'completed' || item.status === 'running' || item.status === 'warning')) {
                actionBtn = `<dfx-button onclick="viewInspectionPipelineFailures()" data-kind="primary" data-label="查看流水线"></dfx-button>`;
            }
        } else if (item._isLogCombined) {
            // 日志巡检项：查看日志按钮
            if (item.executed && (item.status === 'completed' || item.status === 'running')) {
                actionBtn = `<dfx-button onclick="viewInspectionItemLogs('log_inspection')" data-kind="primary" data-label="查看日志"></dfx-button>`;
            }
        } else if (item.code === 'operation_log' || item.code === 'alert_log') {
            // 单独的日志巡检项：查看日志按钮
            if (item.executed && (item.status === 'completed' || item.status === 'running')) {
                actionBtn = `<button class="btn btn-primary" style="padding:6px 12px;font-size:12px" onclick="viewInspectionItemLogs('${item.code}')">查看日志</button>`;
            }
        } else {
            // 其他巡检项：统一显示"查看详情"按钮
            if (item.executed && (item.status === 'completed' || item.status === 'warning')) {
                actionBtn = `<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px" onclick="viewInspectionItemResult('${item.code}')">查看详情</button>`;
            } else if (item.executed && item.status === 'failed') {
                actionBtn = `<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px" onclick="viewInspectionItemResult('${item.code}')">查看错误</button>`;
            } else if (!item.executed) {
                actionBtn = `<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px" onclick="executeInspectionItem('${item.code}')">执行</button>`;
            }
        }

        return `
            <div class="insp-item-card" style="background:var(--surface-solid);border:1px solid var(--bd);border-radius:12px;padding:20px" ${item._isPipelineCheck ? 'data-pipeline-check-card' : ''}>
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px">
                    <div style="display:flex;align-items:center;gap:10px">
                        <span style="font-size:28px">${item.icon || '📋'}</span>
                        <div>
                            <div style="font-weight:600;color:var(--c);font-size:16px">${item.name}</div>
                            <div style="font-size:12px;color:var(--t2);margin-top:2px">${item.description || ''}</div>
                        </div>
                    </div>
                    <span style="padding:6px 12px;border-radius:8px;font-size:12px;background:${statusInfo.bgColor};color:${statusInfo.color}">${statusInfo.text}</span>
                </div>
                <div style="border-top:1px solid var(--bd);padding-top:16px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px">
                    <div style="flex:1;min-width:200px">${resultHtml}</div>
                    ${actionBtn}
                </div>
            </div>
        `;
    }).join('');
}

// 获取巡检项状态信息
function getInspectionItemStatusInfo(status) {
    const statusMap = {
        'pending': { text: '待执行', color: 'var(--t2)', bgColor: 'rgba(139,156,158,0.15)' },
        'running': { text: '进行中', color: 'var(--c)', bgColor: 'rgba(0,212,255,0.15)' },
        'completed': { text: '已完成', color: 'var(--g)', bgColor: 'rgba(16,185,129,0.15)' },
        'failed': { text: '失败', color: 'var(--r)', bgColor: 'rgba(239,68,68,0.15)' },
        'warning': { text: '警告', color: 'var(--y)', bgColor: 'rgba(234,179,8,0.15)' },
        'skipped': { text: '已跳过', color: 'var(--t2)', bgColor: 'rgba(139,156,158,0.15)' }
    };
    return statusMap[status] || { text: status, color: 'var(--t2)', bgColor: 'rgba(139,156,158,0.15)' };
}

// 查看巡检项日志（跳转到日志详情页）
function viewInspectionItemLogs(itemCode) {
    // 根据巡检项类型设置日志类型筛选
    const logTypeMap = {
        'log_inspection': '',  // 合并项，不预设筛选，显示所有日志
        'operation_log': 'ulog',
        'alert_log': 'alert'
    };
    const logType = logTypeMap[itemCode] || '';

    switchPage('log-detail', { id: inspectionDetailId, item: itemCode, log_type: logType });
}

// 查看巡检关联的流水线失败用例（跳转到流水线巡检页面）
function viewInspectionPipelineFailures() {
    switchPage('pipeline-inspection', { id: inspectionDetailId });
}

// 执行单个巡检项
async function executeInspectionItem(itemCode) {
    showToast(`巡检项 ${itemCode} 执行功能开发中...`, 'info');
    // TODO: 实现单个巡检项执行
}

// ==================== 巡检项详情弹窗 ====================

// 打开巡检项详情弹窗
function viewInspectionItemResult(itemCode) {
    // 找到对应的巡检项数据
    const executedItem = inspectionDetailItems.find(item => item.item_code === itemCode);
    const itemType = itemTypesCache.find(t => t.code === itemCode);

    if (!executedItem && !itemType) {
        showToast(`未找到巡检项: ${itemCode}`, 'error');
        return;
    }

    // 构建弹窗内容
    const modal = document.getElementById('item-detail-modal');
    const modalTitle = document.getElementById('item-detail-title');
    const modalContent = document.getElementById('item-detail-content');

    if (!modal || !modalTitle || !modalContent) {
        showToast('弹窗组件未找到', 'error');
        return;
    }

    // 设置标题
    modalTitle.textContent = `${itemType?.icon || '📋'} ${itemType?.name || itemCode}`;

    // 根据巡检项类型渲染内容
    let contentHtml = '';

    // 基础信息
    const statusInfo = getInspectionItemStatusInfo(executedItem?.status || 'unknown');
    contentHtml += `
        <div style="margin-bottom:20px">
            <div style="display:flex;gap:16px;flex-wrap:wrap;margin-bottom:16px">
                <div style="flex:1;min-width:120px">
                    <div style="font-size:12px;color:var(--t2);margin-bottom:4px">状态</div>
                    <span style="padding:6px 12px;border-radius:8px;font-size:12px;background:${statusInfo.bgColor};color:${statusInfo.color}">${statusInfo.text}</span>
                </div>
                <div style="flex:1;min-width:120px">
                    <div style="font-size:12px;color:var(--t2);margin-bottom:4px">发现数量</div>
                    <div style="font-size:20px;font-weight:600;color:${(executedItem?.result_count || 0) > 0 ? 'var(--y)' : 'var(--g)'}">${executedItem?.result_count || 0}</div>
                </div>
                <div style="flex:1;min-width:120px">
                    <div style="font-size:12px;color:var(--t2);margin-bottom:4px">执行时间</div>
                    <div style="font-size:14px">${executedItem?.start_time ? new Date(executedItem.start_time).toLocaleString('zh-CN') : '-'}</div>
                </div>
            </div>
        </div>
    `;

    // 结果摘要（非 core_file 巡检项才显示）
    if (executedItem?.result_summary && itemCode !== 'core_file' && !executedItem.result_summary.includes('__CORE_FILES_JSON__')) {
        contentHtml += `
            <div style="margin-bottom:20px">
                <div style="font-size:12px;color:var(--t2);margin-bottom:8px">结果摘要</div>
                <div style="background:var(--surface-2);padding:12px;border-radius:8px;font-size:14px">${executedItem.result_summary}</div>
            </div>
        `;
    }

    // 错误信息
    if (executedItem?.error_msg) {
        contentHtml += `
            <div style="margin-bottom:20px">
                <div style="font-size:12px;color:var(--r);margin-bottom:8px">错误信息</div>
                <div style="background:rgba(239,68,68,0.1);padding:12px;border-radius:8px;font-size:13px;color:var(--r)">${executedItem.error_msg}</div>
            </div>
        `;
    }

    // 脚本巡检项：显示 JSON 输出
    if (itemType?.type === 'script') {
        contentHtml += `
            <div style="margin-bottom:20px">
                <div style="font-size:12px;color:var(--t2);margin-bottom:8px">脚本信息</div>
                <div style="background:var(--surface-2);padding:12px;border-radius:8px;font-size:13px">
                    <div style="margin-bottom:8px"><span style="color:var(--t2)">脚本路径:</span> <code style="color:var(--c)">${itemType.script_path || '未配置'}</code></div>
                    <div><span style="color:var(--t2)">脚本参数:</span> <code style="color:var(--t)">${itemType.script_params || '无'}</code></div>
                </div>
            </div>
        `;

        // 如果有 result_summary，尝试解析为 JSON 显示
        if (executedItem?.result_summary) {
            try {
                // 尝试解析 JSON
                const jsonResult = JSON.parse(executedItem.result_summary);
                contentHtml += `
                    <div style="margin-bottom:20px">
                        <div style="font-size:12px;color:var(--t2);margin-bottom:8px">脚本输出</div>
                        <div style="background:var(--surface-3);padding:12px;border-radius:8px;font-family:monospace;font-size:13px;max-height:300px;overflow:auto">
                            <pre style="margin:0;white-space:pre-wrap;word-break:break-all">${JSON.stringify(jsonResult, null, 2)}</pre>
                        </div>
                    </div>
                `;
            } catch (e) {
                // 不是 JSON，当作纯文本显示
                contentHtml += `
                    <div style="margin-bottom:20px">
                        <div style="font-size:12px;color:var(--t2);margin-bottom:8px">脚本输出</div>
                        <div style="background:var(--surface-3);padding:12px;border-radius:8px;font-size:13px;max-height:300px;overflow:auto">
                            <pre style="margin:0;white-space:pre-wrap;word-break:break-all">${executedItem.result_summary}</pre>
                        </div>
                    </div>
                `;
            }
        }
    }

    // 内置巡检项：根据 code 显示特定内容
    if (itemType?.type === 'builtin' || !itemType?.type) {
        if (itemCode === 'core_file') {
            // 解析 result_summary 获取 core 文件列表
            let coreFilesHtml = '';
            let coreFiles = [];

            // 从 result_summary 中解析 JSON 格式的 core 文件列表
            if (executedItem?.result_summary) {
                const jsonMatch = executedItem.result_summary.match(/__CORE_FILES_JSON__:(.+)$/s);
                if (jsonMatch) {
                    try {
                        coreFiles = JSON.parse(jsonMatch[1]);
                    } catch (e) {
                        console.error('解析core文件列表失败:', e);
                    }
                }
            }

            if (coreFiles.length > 0) {
                // 格式化文件大小
                const formatSize = (bytes) => {
                    if (bytes < 1024) return bytes + ' B';
                    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
                    if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
                    return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
                };

                coreFilesHtml = `
                    <div style="margin-bottom:20px">
                        <div style="font-size:14px;color:var(--t);margin-bottom:12px;font-weight:600">Core文件列表</div>
                        <div style="background:var(--surface-2);border-radius:8px;overflow:hidden;border:1px solid var(--bd)">
                                ${coreFiles.map((f, idx) => {
                                    const statusColor = f.status === 'ignored' ? 'var(--t2)' :
                                                       f.status === 'uncollected' ? 'var(--y)' : 'var(--g)';
                                    const statusText = f.status === 'ignored' ? '已忽略' :
                                                       f.status === 'uncollected' ? '未采集' : '已采集';
                                    const fileTime = f.time ? new Date(f.time).toLocaleString('zh-CN') : '-';
                                    const fileSize = formatSize(f.size || 0);
                                    return `
                                        <div style="display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:${idx < coreFiles.length - 1 ? '1px solid var(--bd)' : 'none'}">
                                            <div style="flex:1;min-width:0">
                                                <div style="display:flex;align-items:center;gap:12px;margin-bottom:6px">
                                                    <span style="font-size:13px;color:var(--t);font-family:monospace">${f.name}</span>
                                                    <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:rgba(139,156,158,0.15);color:${statusColor}">${statusText}</span>
                                                </div>
                                                <div style="display:flex;gap:24px;font-size:12px;color:var(--t2);flex-wrap:wrap">
                                                    <span>节点: ${f.hostname}</span>
                                                    <span>大小: ${fileSize}</span>
                                                    <span>时间: ${fileTime}</span>
                                                </div>
                                            </div>
                                            <button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;margin-left:16px;flex-shrink:0" onclick="submitCoreIssue('${f.name}', '${f.path}', '${f.hostname}', '${f.time || ''}', '${f.size || 0}')">提交问题</button>
                                        </div>
                                    `;
                                }).join('')}
                            </div>
                    </div>
                `;
            }
            contentHtml += coreFilesHtml || '<div style="color:var(--t2);padding:20px;text-align:center">无core文件</div>';
        } else if (itemCode === 'process_check') {
            contentHtml += `
                <div style="margin-bottom:20px">
                    <div style="font-size:12px;color:var(--t2);margin-bottom:8px">后台进程检查</div>
                    <div style="background:var(--surface-2);padding:12px;border-radius:8px;font-size:13px">
                        <p style="margin:0 0 8px 0">检查后台关键进程状态。</p>
                        <p style="margin:0;color:var(--t2)">检查包括：数据库服务、Web服务、SSH服务等关键进程。</p>
                    </div>
                </div>
            `;
        } else if (itemCode === 'storage_check') {
            contentHtml += `
                <div style="margin-bottom:20px">
                    <div style="font-size:12px;color:var(--t2);margin-bottom:8px">存储空间检查</div>
                    <div style="background:var(--surface-2);padding:12px;border-radius:8px;font-size:13px">
                        <p style="margin:0 0 8px 0">检查存储空间使用情况。</p>
                        <p style="margin:0;color:var(--t2)">检查各分区使用率，阈值可配置。</p>
                    </div>
                </div>
            `;
        } else if (itemCode === 'network_check') {
            contentHtml += `
                <div style="margin-bottom:20px">
                    <div style="font-size:12px;color:var(--t2);margin-bottom:8px">网络连通检查</div>
                    <div style="background:var(--surface-2);padding:12px;border-radius:8px;font-size:13px">
                        <p style="margin:0 0 8px 0">检查节点网络连通性。</p>
                        <p style="margin:0;color:var(--t2)">检查与关键地址的连通性。</p>
                    </div>
                </div>
            `;
        } else if (itemCode === 'banner_alert') {
            // 横幅告警详情
            let bannerData = { banners: [], ignored_count: 0 };
            if (executedItem?.result_summary) {
                try {
                    bannerData = typeof executedItem.result_summary === 'string'
                        ? JSON.parse(executedItem.result_summary)
                        : executedItem.result_summary;
                } catch (e) {
                    console.error('解析banner数据失败:', e);
                }
            }
            const banners = bannerData.banners || [];

            // 存储 banner 数据供提交问题使用
            currentBannerData = banners;

            if (banners.length > 0) {
                contentHtml += `
                    <div style="margin-bottom:20px">
                        <div style="display:flex;gap:16px;margin-bottom:16px">
                            <div style="flex:1;min-width:120px">
                                <div style="font-size:12px;color:var(--t2);margin-bottom:4px">总数</div>
                                <div style="font-size:20px;font-weight:600;color:var(--y)">${banners.length}</div>
                            </div>
                            <div style="flex:1;min-width:120px">
                                <div style="font-size:12px;color:var(--t2);margin-bottom:4px">忽略</div>
                                <div style="font-size:20px;font-weight:600;color:var(--t)">${bannerData.ignored_count || 0}</div>
                            </div>
                            <div style="flex:1;min-width:120px">
                                <div style="font-size:12px;color:var(--t2);margin-bottom:4px">有效</div>
                                <div style="font-size:20px;font-weight:600;color:${banners.length - (bannerData.ignored_count || 0) > 0 ? 'var(--y)' : 'var(--g)'}">${banners.length - (bannerData.ignored_count || 0)}</div>
                            </div>
                        </div>
                        <div style="font-size:14px;color:var(--t);margin-bottom:12px;font-weight:600">横幅告警列表</div>
                        <div style="background:var(--surface-2);border-radius:8px;overflow:hidden;border:1px solid var(--bd)">
                            ${banners.map((banner, idx) => {
                                const statusColor = banner.isIgnored ? 'var(--t2)' : 'var(--y)';
                                const statusText = banner.isIgnored ? `已忽略: ${banner.ignoreReason || '非bug，未更新规则库'}` : '待处理';
                                return `
                                    <div style="display:flex;align-items:flex-start;justify-content:space-between;padding:12px 16px;border-bottom:${idx < banners.length - 1 ? '1px solid var(--bd)' : 'none'}">
                                        <div style="flex:1;min-width:0">
                                            <div style="display:flex;align-items:center;gap:12px;margin-bottom:6px">
                                                <span style="font-size:13px;color:var(--t);font-family:monospace">${banner.title || banner.content || '(无标题)'}</span>
                                                <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:rgba(139,156,158,0.15);color:${statusColor}">${statusText}</span>
                                            </div>
                                            <div style="display:flex;gap:24px;font-size:12px;color:var(--t2);flex-wrap:wrap">
                                                <span>类型: ${banner.title || '-'}</span>
                                                <span>名称: ${banner.name || '-'}</span>
                                            </div>
                                        </div>
                                        ${!banner.isIgnored ? `<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;margin-left:16px;flex-shrink:0" onclick="submitBannerIssue(${idx})">提交问题</button>` : ''}
                                    </div>
                                `;
                            }).join('')}
                        </div>
                    </div>
                `;
            } else {
                contentHtml += '<div style="color:var(--t2);padding:20px;text-align:center">无横幅告警</div>';
            }
        }
    }

    modalContent.innerHTML = contentHtml;

    // 显示弹窗
    modal.style.display = 'flex';
}

// 关闭弹窗
function closeItemDetailModal() {
    const modal = document.getElementById('item-detail-modal');
    if (modal) {
        modal.style.display = 'none';
    }
}

// 通用打开 Issue 弹窗函数
// options: { title, description, sourceType, recordId }
async function openInspectionIssueModal(options) {
    const envIp = inspectionDetailData?.env_ip || '';
    const envType = inspectionDetailData?.env_type || 'hci';

    try {
        // 先关闭巡检项详情弹窗
        closeItemDetailModal();

        const configResponse = await fetch(`${API_BASE}/api/gitlab/config`);
        const gitlabConfig = await configResponse.json();

        // 生成 title 和 description（支持函数或字符串模板）
        let title = options.title;
        let description = options.description;

        if (typeof title === 'function') {
            title = title({ envIp, envType });
        } else if (typeof title === 'string') {
            // 简单模板替换：{envIp}, {envType}
            title = title.replace('{envIp}', envIp).replace('{envType}', envType);
        }

        if (typeof description === 'function') {
            description = description({ envIp, envType });
        }

        document.getElementById('issue-base-url').value = gitlabConfig.base_url || 'http://code.sangfor.org';
        document.getElementById('issue-project').value = gitlabConfig.project || '';
        document.getElementById('issue-title').value = title;
        document.getElementById('issue-assignee').value = gitlabConfig.assignee || '';
        document.getElementById('issue-labels').value = (gitlabConfig.labels || []).join(', ');
        document.getElementById('issue-description').value = description;
        document.getElementById('issue-failure-id').value = options.recordId || '';
        document.getElementById('issue-source-type').value = options.sourceType || 'failure';

        const btn = document.getElementById('issue-submit-btn');
        btn.disabled = false;
        btn.textContent = '创建';

        document.getElementById('issue-modal').classList.add('on');
    } catch (error) {
        console.error('获取GitLab配置失败:', error);
        showToast('获取GitLab配置失败: ' + error.message, 'error');
    }
}

// 提交 core 文件问题（复用 issue-modal 弹窗）
function submitCoreIssue(fileName, filePath, hostname, fileTime, fileSize) {
    const timeStr = fileTime ? new Date(fileTime).toLocaleString('zh-CN') : '-';

    // 格式化文件大小
    const formatSize = (bytes) => {
        bytes = parseInt(bytes) || 0;
        if (bytes < 1024) return bytes + ' B';
        if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
        if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + ' MB';
        return (bytes / 1024 / 1024 / 1024).toFixed(2) + ' GB';
    };
    const sizeStr = formatSize(fileSize);

    openInspectionIssueModal({
        title: `[Core文件] ${fileName} - {envIp}`,
        description: ({ envIp, envType }) => `**环境信息**
- IP: ${envIp}
- 类型: ${envType}
- 节点: ${hostname}

**Core文件信息**
- 文件名: ${fileName}
- 路径: ${filePath}
- 大小: ${sizeStr}
- 时间: ${timeStr}

**问题描述**
请填写core文件分析结果或问题描述...`,
        sourceType: 'core_file'
    });
}

// 提交横幅告警问题（复用 issue-modal 弹窗）
let currentBannerData = [];  // 暂存当前 banner 数据

function submitBannerIssue(idx) {
    const banner = currentBannerData[idx];
    if (!banner) {
        showToast('未找到横幅告警数据', 'error');
        return;
    }

    openInspectionIssueModal({
        title: `[横幅告警] ${banner.title || banner.content || '(无标题)'} - {envIp}`,
        description: ({ envIp, envType }) => `**环境信息**
- IP: ${envIp}
- 类型: ${envType}

**横幅告警信息**
- 标题: ${banner.title || '-'}
- 内容: ${banner.content || '-'}
- 名称: ${banner.name || '-'}
- 类型: ${banner.category || '-'}

**问题描述**
请填写横幅告警分析结果或问题描述...`,
        sourceType: 'banner_alert'
    });
}

// 刷新巡检详情
function refreshInspectionDetail() {
    loadInspectionDetailInfo().then(() => {
        loadInspectionDetailItems();
    });
}

// ==================== 弹窗相关 ====================

// 绑定弹窗事件
function bindModalEvents() {
    const closeBtn = document.getElementById('item-detail-close');
    const overlay = document.getElementById('item-detail-overlay');

    if (closeBtn) {
        closeBtn.onclick = closeItemDetailModal;
    }
    if (overlay) {
        overlay.onclick = closeItemDetailModal;
    }

    // ESC 键关闭弹窗
    document.onkeydown = function(e) {
        if (e.key === 'Escape') {
            closeItemDetailModal();
        }
    };
}