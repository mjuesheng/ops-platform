/**
 * 流水线巡检页面模块
 * 与"日志巡检"页面同级别，展示本次巡检时间范围内当前环境的流水线失败用例
 * 字段与"测试套-失败分析"对齐，仅过滤当前环境的失败用例
 */

let pipelineInspectionId = null;
let pipelineInspectionData = [];
let pipelineInspectionInspection = null;
let pipelineInspectionSmartTable = null;
let pipelineInspActiveTab = 'failures';
let pipelineInspAiAnalysisData = [];
let pipelineInspAiAnalyzing = false;
let pipelineInspAiStatusTimer = null;

// 复用测试套页面的失败用例列定义（保持字段一致）
const PIPELINE_INSP_COLUMNS = [
    { key: 'pipeline_name',  label: '测试套名称', width: '150px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'case_name',      label: '用例名称',   width: '150px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'failure_reason', label: '失败原因',   width: '200px', sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'failure_count',  label: '失败次数',   width: '80px',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'last_occurrence', label: '构建创建时间', width: '150px', sortable: true, filterable: false, filterType: 'text' },
    { key: 'test_result',    label: '测试结果',   width: '100px', sortable: true,  filterable: true,  filterType: 'select',
        getOptions: () => ['auto_failed','block','debug_successed'],
        filterLabels: { 'auto_failed': '自动化失败', 'block': '阻塞', 'debug_successed': '调试成功' } },
    { key: 'failure_type',   label: '失败分类',   width: '100px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'handle_result',  label: '处理结果',   width: '120px', sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'actions',        label: '操作',       width: '120px', sortable: false, filterable: false, filterType: 'text' }
];
const PIPELINE_INSP_COLUMNS_DEFAULT = ['pipeline_name','case_name','failure_reason','failure_count','last_occurrence','test_result','failure_type','handle_result','actions'];

function initPipelineInspectionPage() {
    const pageParams = getPageParams('pipeline-inspection');
    pipelineInspectionId = pageParams.id;

    if (!pipelineInspectionId) {
        const container = document.getElementById('pipeline-insp-table-container');
        if (container) container.innerHTML = '<div class="empty"><dfx-state data-kind="empty" data-label="缺少巡检ID参数"></dfx-state></div>';
        return;
    }

    loadPipelineInspectionInfo();
    loadPipelineInspectionFailures();
}

function destroyPipelineInspectionPage() {
    pipelineInspectionSmartTable = null;
    pipelineInspectionData = [];
    pipelineInspAiAnalysisData = [];
    pipelineInspActiveTab = 'failures';
    pipelineInspAiAnalyzing = false;
    stopPipelineInspAiStatusPolling();
    const container = document.getElementById('pipeline-insp-table-container');
    if (container) container.innerHTML = '';
}

async function loadPipelineInspectionInfo() {
    try {
        const response = await fetch(`${API_BASE}/api/ops/inspections/${pipelineInspectionId}`);
        const data = await response.json();
        pipelineInspectionInspection = data;

        const idEl = document.getElementById('pipeline-insp-id');
        const envEl = document.getElementById('pipeline-insp-env-ip');
        const typeEl = document.getElementById('pipeline-insp-type');
        const timeEl = document.getElementById('pipeline-insp-time');
        const rangeEl = document.getElementById('pipeline-insp-range');

        if (idEl)  idEl.textContent = data.id;
        if (envEl) envEl.textContent = `${data.env_ip}:${data.port || 443}`;
        if (typeEl) typeEl.textContent = data.env_type || '-';
        if (timeEl) timeEl.textContent = data.start_time ? new Date(data.start_time).toLocaleString('zh-CN') : '-';
        if (rangeEl) {
            // inspect_end_date 优先；end_time 完成时被 NOW() 覆盖为完成时间戳，不能用作结束日期
            const start = data.start_time ? new Date(data.start_time).toLocaleString('zh-CN') : '-';
            const endRaw = data.inspect_end_date || data.end_time;
            const end = endRaw ? new Date(endRaw).toLocaleString('zh-CN') : '-';
            rangeEl.textContent = `${start} ~ ${end}`;
        }
    } catch (error) {
        console.error('加载巡检信息失败:', error);
    }
}

async function loadPipelineInspectionFailures() {
    const container = document.getElementById('pipeline-insp-table-container');
    if (!container) return;

    container.innerHTML = '<div class="loading" style="text-align:center;padding:40px"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';

    try {
        const response = await fetch(`${API_BASE}/api/ops/inspections/${pipelineInspectionId}/pipeline-failures`);
        const result = await response.json();
        pipelineInspectionData = result.data || [];
        pipelineInspectionInspection = result.inspection;

        // 巡检记录不存在时给出友好提示
        if (!result.inspection) {
            container.innerHTML = `<div class="empty" style="text-align:center;padding:40px">
                <div style="font-size:14px;color:var(--t2);margin-bottom:8px">未找到 ID 为 <b>${escapeHtml(String(pipelineInspectionId))}</b> 的巡检记录</div>
                <div style="font-size:12px;color:var(--t3)">请从运维-巡检历史的"查看"按钮进入</div>
                <dfx-button onclick="backToInspectionFromPipeline()" data-kind="default" data-label="返回巡检详情" data-icon="back"></dfx-button>
            </div>`;
            const countEl = document.getElementById('pipeline-insp-count');
            if (countEl) countEl.textContent = '共 0 条';
            return;
        }

        renderPipelineInspectionTable();
    } catch (e) {
        console.error('加载流水线失败用例失败:', e);
        container.innerHTML = '<div class="empty" style="text-align:center;padding:40px;color:var(--r)"><dfx-state data-kind="empty" data-label="加载失败"></dfx-state></div>';
    }
}

function renderPipelineInspectionTable() {
    const container = document.getElementById('pipeline-insp-table-container');
    if (!container) return;

    const countEl = document.getElementById('pipeline-insp-count');

    if (!pipelineInspectionSmartTable) {
        pipelineInspectionSmartTable = new SmartTable({
            containerId: 'pipeline-insp-table-container',
            columns: PIPELINE_INSP_COLUMNS,
            data: pipelineInspectionData,
            pageSize: 50,
            showIndex: false,
            defaultVisibleColumns: PIPELINE_INSP_COLUMNS_DEFAULT,
            storageKey: 'pipeline-insp-fail-cols',
            renderCell: (row, col, idx) => {
                const key = col.key;

                if (key === 'pipeline_name') {
                    return `<td>${escapeHtml(row.pipeline_name || '-')}</td>`;
                }
                if (key === 'case_name') {
                    return `<td>${escapeHtml(row.real_case_name || row.case_name || '-')}</td>`;
                }
                if (key === 'failure_reason') {
                    return `<td style="font-size:12px;color:var(--t2);max-width:300px;overflow:hidden;text-overflow:ellipsis" title="${escapeHtml(row.failure_reason || '')}">${escapeHtml(truncate(row.failure_reason, 50))}</td>`;
                }
                if (key === 'failure_count') {
                    return `<td>${row.failure_count || 1}</td>`;
                }
                if (key === 'last_occurrence') {
                    if (!row.last_occurrence) return `<td style="color:var(--t2)">-</td>`;
                    const d = new Date(row.last_occurrence);
                    if (isNaN(d.getTime())) return `<td style="color:var(--t2)">-</td>`;
                    const pad = n => String(n).padStart(2, '0');
                    return `<td style="font-size:12px;color:var(--t2)">${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}</td>`;
                }
                if (key === 'failure_type') {
                    return `<td>${getPipelineInspFailureTypeTag(row.failure_type)}</td>`;
                }
                if (key === 'test_result') {
                    const trMap = {
                        'auto_failed': { label: '自动化失败', cls: 'status-running' },
                        'block': { label: '阻塞', cls: 'status-warning' },
                        'debug_successed': { label: '调试成功', cls: 'status-success' }
                    };
                    const tr = trMap[row.test_result] || trMap['auto_failed'];
                    return `<td><span class="status-badge ${tr.cls}">${tr.label}</span></td>`;
                }
                if (key === 'handle_result') {
                    return `<td>${getPipelineInspHandleResultTag(row.handle_result || row.process_status)}</td>`;
                }
                if (key === 'actions') {
                    const idx = pipelineInspectionData.indexOf(row);
                    // 没有 case_failure 真实记录（id 形如 tmp-N）时禁用分类按钮
                    const hasFailureRecord = row.id && !String(row.id).startsWith('tmp-');
                    const classifyBtn = hasFailureRecord
                        ? `<button class="action-btn" onclick='openPipelineInspClassifyModal(${idx})'>分类</button>`
                        : `<button class="action-btn" disabled title="无失败分类记录，请到测试套-失败分析页面创建" style="opacity:0.5;cursor:not-allowed">分类</button>`;
                    return `<td>
                        <button class="action-btn" onclick="showPipelineInspDetail(${idx})">详情</button>
                        ${classifyBtn}
                    </td>`;
                }
                return `<td>${escapeHtml(row[key] ?? '-')}</td>`;
            },
            onFilterChange: (filtered) => {
                if (countEl) countEl.textContent = `共 ${filtered.length} 条`;
            }
        });
        pipelineInspectionSmartTable.sortColumn = 'failure_count';
        pipelineInspectionSmartTable.sortDirection = 'desc';
        pipelineInspectionSmartTable.render();
    } else {
        pipelineInspectionSmartTable.render();
    }

    if (countEl) countEl.textContent = `共 ${pipelineInspectionData.length} 条`;
}

function getPipelineInspFailureTypeTag(type) {
    const typeMap = {
        '待确认': 'tag-pending',
        '产品bug': 'tag-bug',
        '产品变更': 'tag-bug',
        '缺少环境': 'tag-env',
        '基础设施': 'tag-env',
        '测试设计': 'tag-auto',
        '环境故障': 'tag-env',
        '自动化问题': 'tag-auto'
    };
    const cls = typeMap[type] || 'tag-other';
    return `<span class="tag ${cls}">${type || '待确认'}</span>`;
}

function getPipelineInspHandleResultTag(handleResult) {
    const hrMap = {
        'handling': { label: '处理中', cls: 'tag-other' },
        'waiting_bug_to_fixed': { label: '等待bug解决', cls: 'tag-bug' },
        'waiting_resource': { label: '等待资源', cls: 'tag-env' },
        'waiting_others_to_fixed': { label: '等待他人解决', cls: 'tag-env' },
        'rerun_for_local': { label: '本地重跑中', cls: 'tag-auto' },
        'rerun_for_ci': { label: 'CI重跑中', cls: 'tag-auto' },
        'unmodified_and_local_rerun_passed': { label: '未修改&本地重跑通过', cls: 'tag-auto' },
        'unmodified_and_ci_rerun_passed': { label: '未修改&CI重跑通过', cls: 'tag-auto' },
        'modified_and_local_rerun_passed': { label: '修改&本地重跑通过', cls: 'tag-auto' },
        'modified_and_ci_rerun_passed': { label: '修改&CI重跑通过', cls: 'tag-auto' },
        'manual_passed': { label: '人工执行通过', cls: 'tag-auto' },
        'delete_case': { label: '删除用例', cls: 'tag-other' },
        'waiting_modify': { label: '等待测试设计修改', cls: 'tag-env' },
        'unhandle': { label: '未处理', cls: 'tag-pending' }
    };
    const mapped = hrMap[handleResult];
    if (mapped) return `<span class="tag ${mapped.cls}">${mapped.label}</span>`;
    // fallback：旧中文 process_status
    const statusMap = {
        '待确认': 'tag-pending',
        '处理中': 'tag-other',
        '等待bug解决': 'tag-bug',
        '等待资源': 'tag-env',
        '等待他人解决': 'tag-env',
        '本地重跑中': 'tag-auto',
        'CI重跑中': 'tag-auto',
        '人工执行通过': 'tag-auto'
    };
    const cls = statusMap[handleResult] || 'tag-pending';
    return `<span class="tag ${cls}">${handleResult || '待确认'}</span>`;
}

// 返回巡检详情页
function backToInspectionFromPipeline() {
    switchPage('inspection-detail', { id: pipelineInspectionId });
}

// 刷新
function refreshPipelineInspection() {
    loadPipelineInspectionInfo();
    loadPipelineInspectionFailures();
    if (pipelineInspActiveTab === 'ai') {
        loadPipelineInspAiAnalysis();
    }
}

// 详情：从本页数据中查找，避免依赖 test-suite.js 的 testSuiteData
function showPipelineInspDetail(idx) {
    const row = (pipelineInspectionData || [])[idx];
    if (!row) {
        showToast('未找到对应的失败记录', 'error');
        return;
    }
    const pipelineId = row.pipeline_id;
    if (!pipelineId) {
        showToast('该失败记录缺少流水线ID，无法跳转', 'error');
        return;
    }
    // 剥掉 real_case_name 的 (uuid) (env) 后缀，与 pipeline-detail 的 cases/aggregated 聚合 key 对齐
    // pipeline-detail 用 SUBSTRING_INDEX(real_case_name, ' (', 1) 聚合，传完整带后缀的名称会 includes 不到
    const fullCaseName = row.real_case_name || row.case_name || '';
    const caseName = String(fullCaseName).split(' (')[0].trim();
    const reasonFilter = row.failure_reason || row.group_signature || '';
    switchPage('pipeline-detail', {
        pipeline_id: pipelineId,
        case_filter: caseName,
        reason_filter: reasonFilter,
        from_failure: '1'
    });
}

// 分类：调用 test-suite.js 的 openClassifyModal，传入完整 row
function openPipelineInspClassifyModal(idx) {
    const row = (pipelineInspectionData || [])[idx];
    if (!row) {
        showToast('未找到对应的失败记录', 'error');
        return;
    }
    if (typeof openClassifyModal === 'function') {
        openClassifyModal(row.id, row.failure_type || '待确认', row.process_status || '待确认', row);
    } else {
        showToast('分类函数未加载', 'info');
    }
}

// ============ AI 分析 tab ============

function switchPipelineInspTab(tab) {
    pipelineInspActiveTab = tab;
    const failuresPanel = document.getElementById('pipeline-insp-panel-failures');
    const aiPanel = document.getElementById('pipeline-insp-panel-ai');
    const failuresTab = document.getElementById('pipeline-insp-tab-failures');
    const aiTab = document.getElementById('pipeline-insp-tab-ai');
    if (failuresPanel) failuresPanel.style.display = tab === 'failures' ? '' : 'none';
    if (aiPanel) aiPanel.style.display = tab === 'ai' ? '' : 'none';
    if (failuresTab) failuresTab.style.borderBottom = tab === 'failures' ? '2px solid var(--primary)' : '2px solid transparent';
    if (aiTab) aiTab.style.borderBottom = tab === 'ai' ? '2px solid var(--primary)' : '2px solid transparent';
    if (tab === 'ai') {
        loadPipelineInspAiAnalysis();
    } else {
        stopPipelineInspAiStatusPolling();
    }
}

function stopPipelineInspAiStatusPolling() {
    if (pipelineInspAiStatusTimer) {
        clearInterval(pipelineInspAiStatusTimer);
        pipelineInspAiStatusTimer = null;
    }
}

async function checkPipelineInspAiRunning() {
    try {
        const r = await fetch(`${API_BASE}/api/ops/inspections/${pipelineInspectionId}/analyze-status`);
        const result = await r.json();
        return result;
    } catch (e) {
        console.error('查 AI 分析状态失败:', e);
        return { running: false };
    }
}

function renderPipelineInspAiProgress(progress) {
    const container = document.getElementById('pipeline-insp-ai-container');
    if (!container) return;

    const STEP_LABELS = {
        check_existing: '检查已有记录',
        crh_log: '获取 CRH 日志',
        git_fix: '查找修复 commit',
        llm: 'LLM 分析根因',
        db_write: '写入数据库'
    };
    const STATUS_ICON = { start: '⏳', success: '✓', skipped: '↪', failed: '✗' };

    const finished = (progress.analyzed || 0) + (progress.skipped || 0) + (progress.failed || 0);
    const total = progress.total || 0;
    const percent = total > 0 ? Math.round((finished / total) * 100) : 0;
    const elapsedMs = progress.startedAt ? Date.now() - new Date(progress.startedAt).getTime() : 0;
    const elapsedSec = Math.floor(elapsedMs / 1000);

    const groupsHtml = (progress.currentGroups || []).map(g => {
        const label = STEP_LABELS[g.step] || g.step;
        const icon = STATUS_ICON[g.stepStatus] || '⏳';
        return `<div style="font-size:12px;color:var(--t2);padding:4px 0;border-bottom:1px solid var(--bd)">
            <span style="display:inline-block;width:24px">${icon}</span>
            <strong>${escapeHtml(g.case_name || g.signature || '')}</strong>
            <span style="color:var(--t3)"> — ${label}</span>
            ${g.extra && g.extra.error ? `<div style="color:var(--r);font-size:11px;margin-left:24px">${escapeHtml(g.extra.error)}</div>` : ''}
        </div>`;
    }).join('');

    container.innerHTML = `
        <div style="margin-bottom:12px;display:flex;gap:12px;align-items:center;flex-wrap:wrap">
            <span class="tag tag-pending">分析中</span>
            <span style="font-size:13px"><strong>${finished}</strong> / ${total} (${percent}%)</span>
            <span style="font-size:12px;color:var(--t3)">已耗时 ${elapsedSec}s</span>
        </div>
        <div style="height:4px;background:var(--bd);border-radius:2px;overflow:hidden;margin-bottom:12px">
            <div style="width:${percent}%;height:100%;background:var(--primary);transition:width .3s"></div>
        </div>
        <div style="margin-bottom:8px;font-size:12px;color:var(--t2)">新增 ${progress.analyzed || 0}，跳过 ${progress.skipped || 0}，失败 ${progress.failed || 0}</div>
        <div>${groupsHtml || '<div style="font-size:12px;color:var(--t3)">准备中...</div>'}</div>
    `;
}

async function loadPipelineInspAiAnalysis() {
    const container = document.getElementById('pipeline-insp-ai-container');
    if (!container) return;

    // 先查是否在跑
    const status = await checkPipelineInspAiRunning();
    if (status.running && status.progress) {
        pipelineInspAiAnalyzing = true;
        renderPipelineInspAiProgress(status.progress);
        startPipelineInspAiStatusPolling();
        return;
    }

    stopPipelineInspAiStatusPolling();
    pipelineInspAiAnalyzing = false;
    container.innerHTML = '<div class="loading" style="text-align:center;padding:40px"><dfx-state data-kind="loading" data-label="加载中..."></dfx-state></div>';
    try {
        const r = await fetch(`${API_BASE}/api/ops/inspections/${pipelineInspectionId}/ai-analysis`);
        const result = await r.json();
        pipelineInspAiAnalysisData = result.data || [];
        renderPipelineInspAiAnalysis();
    } catch (e) {
        console.error('加载 AI 分析失败:', e);
        container.innerHTML = '<div class="empty" style="text-align:center;padding:40px;color:var(--r)"><dfx-state data-kind="empty" data-label="加载失败"></dfx-state></div>';
    }
}

function startPipelineInspAiStatusPolling() {
    stopPipelineInspAiStatusPolling();
    pipelineInspAiStatusTimer = setInterval(async () => {
        if (pipelineInspActiveTab !== 'ai') {
            stopPipelineInspAiStatusPolling();
            return;
        }
        const status = await checkPipelineInspAiRunning();
        if (status.running && status.progress) {
            renderPipelineInspAiProgress(status.progress);
        } else {
            // 跑完了，刷新结果列表
            stopPipelineInspAiStatusPolling();
            pipelineInspAiAnalyzing = false;
            try {
                const r = await fetch(`${API_BASE}/api/ops/inspections/${pipelineInspectionId}/ai-analysis`);
                const result = await r.json();
                pipelineInspAiAnalysisData = result.data || [];
                renderPipelineInspAiAnalysis();
                showToast('AI 分析完成', 'success');
            } catch (e) {
                console.error('刷新 AI 分析结果失败:', e);
                showToast('AI 分析已完成，但结果拉取失败，请手动刷新', 'error');
                const c = document.getElementById('pipeline-insp-ai-container');
                if (c) c.innerHTML = '<div class="empty" style="text-align:center;padding:40px;color:var(--r)"><dfx-state data-kind="empty" data-label="结果拉取失败"></dfx-state></div>';
            }
        }
    }, 2000);
}

function renderPipelineInspAiAnalysis() {
    const container = document.getElementById('pipeline-insp-ai-container');
    if (!container) return;

    if (pipelineInspAiAnalysisData.length === 0) {
        container.innerHTML = `<div class="empty" style="text-align:center;padding:40px">
            <div style="margin-bottom:8px">暂无 AI 分析结果</div>
            <button class="btn btn-primary" onclick="triggerPipelineInspAiAnalysis(false)">AI 分析失败</button>
        </div>`;
        return;
    }

    container.innerHTML = `
        <div style="margin-bottom:12px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <button class="btn btn-primary" onclick="triggerPipelineInspAiAnalysis(false)">AI 分析失败</button>
            <dfx-button onclick="triggerPipelineInspAiAnalysis(true)" data-kind="default" data-label="重新分析" data-icon="refresh"></dfx-button>
            <span style="font-size:12px;color:var(--t2)">共 ${pipelineInspAiAnalysisData.length} 条</span>
        </div>
        <div id="pipeline-insp-ai-cards"></div>
    `;
    const cardsEl = document.getElementById('pipeline-insp-ai-cards');
    cardsEl.innerHTML = pipelineInspAiAnalysisData.map(renderPipelineInspAiCard).join('');
}

function renderPipelineInspAiCard(item) {
    const fixStatusBadge = item.fix_status === 'fixed'
        ? '<span class="tag tag-auto">已修复</span>'
        : item.fix_status === 'unfixed'
            ? '<span class="tag tag-bug">未修复</span>'
            : '<span class="tag tag-warn">未知</span>';
    const analysisBadge = item.analysis_status === 'failed'
        ? `<span class="tag tag-bug" title="${escapeHtml(item.error_msg || '')}">分析失败</span>`
        : item.analysis_status === 'success'
            ? '<span class="tag tag-auto">分析成功</span>'
            : '<span class="tag tag-pending">待分析</span>';

    const fmtTime = (t) => {
        if (!t) return '-';
        const d = new Date(t);
        if (isNaN(d.getTime())) return String(t);
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    };

    const fixDateStr = fmtTime(item.fix_date);
    const analysisTimeStr = fmtTime(item.analysis_time);

    return `
        <div class="card" style="margin-bottom:12px;padding:16px;background:var(--bg)">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;flex-wrap:wrap;gap:8px">
                <strong style="font-size:15px">${escapeHtml(item.case_name || '-')}</strong>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <span class="tag tag-bug">失败 ${item.failure_count || 0} 次</span>
                    ${fixStatusBadge}
                    ${analysisBadge}
                </div>
            </div>
            <div style="font-size:13px;color:var(--t2);margin-bottom:8px">
                <strong>失败原因:</strong>
                <span title="${escapeHtml(item.failure_reason || '')}">${escapeHtml(truncate(item.failure_reason || '', 200))}</span>
            </div>
            ${item.suspected_root_cause ? `<div style="font-size:13px;margin-bottom:8px"><strong>🤖 根因分析:</strong> ${escapeHtml(item.suspected_root_cause)}</div>` : ''}
            ${item.error_type ? `<div style="font-size:12px;color:var(--t2);margin-bottom:6px"><strong>异常类型:</strong> <code>${escapeHtml(item.error_type)}</code></div>` : ''}
            ${item.test_file ? `<div style="font-size:12px;color:var(--t2);margin-bottom:6px"><strong>测试文件:</strong> ${escapeHtml(item.test_file)}${item.last_step_line ? `:${item.last_step_line}` : ''}${item.last_step_desc ? ` (${escapeHtml(item.last_step_desc)})` : ''}</div>` : ''}
            ${item.test_method ? `<div style="font-size:12px;color:var(--t2);margin-bottom:6px"><strong>测试方法:</strong> <code>${escapeHtml(item.test_method)}</code></div>` : ''}
            ${item.fix_commit ? `<div style="font-size:12px;color:var(--t2);margin-bottom:6px"><strong>修复 commit:</strong> <code>${escapeHtml(item.fix_commit.substring(0, 8))}</code> ${escapeHtml(item.fix_commit_message || '')} (${escapeHtml(item.fix_author || '')}, ${fixDateStr})</div>` : ''}
            ${item.test_repo ? `<div style="font-size:12px;color:var(--t3);margin-bottom:6px"><strong>仓库:</strong> ${escapeHtml(item.test_repo)} ${item.test_branch ? `(${escapeHtml(item.test_branch)})` : ''}</div>` : ''}
            <div style="font-size:11px;color:var(--t3);margin-top:6px">分析时间: ${analysisTimeStr}</div>
            ${item.error_msg && item.analysis_status === 'failed' ? `<div style="font-size:12px;color:var(--r);margin-top:6px">错误: ${escapeHtml(item.error_msg)}</div>` : ''}
        </div>
    `;
}

async function triggerPipelineInspAiAnalysis(force) {
    if (pipelineInspAiAnalyzing) {
        showToast('当前正在分析中，请等待完成', 'info');
        return;
    }
    pipelineInspAiAnalyzing = true;

    try {
        const r = await fetch(`${API_BASE}/api/ops/inspections/${pipelineInspectionId}/analyze-failures`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ force: !!force })
        });
        const result = await r.json();
        if (!r.ok) {
            showToast('AI 分析失败: ' + (result.error || r.statusText), 'error');
            pipelineInspAiAnalyzing = false;
            await loadPipelineInspAiAnalysis();
            return;
        }
        if (result.already_running) {
            showToast('该巡检的分析正在后台运行，进入进度视图', 'info');
            renderPipelineInspAiProgress(result.progress);
            startPipelineInspAiStatusPolling();
            return;
        }
        // 同步返回，分析已跑完（小批量时可能秒回）
        const toastType = result.failed > 0 ? 'warn' : 'success';
        const msg = `分析完成: 新增 ${result.analyzed || 0}，跳过 ${result.skipped || 0}，失败 ${result.failed || 0}，共 ${result.total || 0} 组`;
        showToast(msg, toastType);
        pipelineInspAiAnalyzing = false;
        await loadPipelineInspAiAnalysis();
    } catch (e) {
        console.error('触发 AI 分析失败:', e);
        showToast('AI 分析失败: ' + e.message, 'error');
        pipelineInspAiAnalyzing = false;
        await loadPipelineInspAiAnalysis();
    }
}
