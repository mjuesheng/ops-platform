/**
 * 流水线详情页面模块
 */

// 全局状态
let pipelineDetailId = null;
let pipelineDetailPendingIssueData = null;
let pipelineDetailCurrentFailureId = null;
let pipelineDetailAllCases = [];         // 全量用例数据（用于客户端过滤）
let pipelineDetailCaseFilter = '';        // 用例名过滤关键字
let pipelineDetailReasonFilter = '';     // 失败原因过滤（精确匹配 failure_reason）
let pipelineDetailDateRange = 'all';      // 时间范围：all/today/yesterday/7d
let pipelineDetailFilterComposing = false;
let pipelineDetailFilterDebounceTimer = null;
let pipelineDetailFilterFromFailure = false;  // 标记是否从失败分析tab跳转过来
let pipelineDetailReasonOptions = [];     // 失败原因选项列表（后端返回的原始 reason + count）
let pipelineDetailReasonSigMap = [];       // 下拉 index → 归并后 signature 的映射

function initPipelineDetailPage() {
    // 从Hash路由参数或URL参数获取流水线ID
    const hashParams = getPageParams('pipeline-detail');
    // 兼容 switchPage 传 { id } 的调用方（如日志详情"查看流水线"），id 视为 pipeline_id
    pipelineDetailId = hashParams.pipeline_id || hashParams.id;

    // 兼容旧的URL参数方式
    if (!pipelineDetailId) {
        const params = new URLSearchParams(window.location.search);
        pipelineDetailId = params.get('pipeline_id') || (typeof urlParams !== 'undefined' && urlParams.pipeline_id);
    }

    if (!pipelineDetailId) {
        document.getElementById('pipeline-detail-case-list').innerHTML = '<div class="empty"><dfx-state data-kind="empty" data-label="缺少流水线ID参数"></dfx-state></div>';
        return;
    }

    // 从失败分析tab跳转过来时携带的过滤参数
    if (hashParams.case_filter) {
        pipelineDetailCaseFilter = String(hashParams.case_filter);
        pipelineDetailFilterFromFailure = String(hashParams.from_failure || '') === '1' || String(hashParams.from_failure || '') === 'true';
        const inputEl = document.getElementById('pipeline-detail-case-filter');
        if (inputEl) inputEl.value = pipelineDetailCaseFilter;
    }
    // 失败原因过滤参数（从失败分析跳转过来时可带）
    if (hashParams.reason_filter) {
        pipelineDetailReasonFilter = String(hashParams.reason_filter);
    }
    // 时间范围参数
    if (hashParams.date_range) {
        pipelineDetailDateRange = String(hashParams.date_range);
        const drEl = document.getElementById('pipeline-detail-date-range');
        if (drEl) drEl.value = pipelineDetailDateRange;
    }

    loadPipelineDetailInfo();
    loadPipelineDetailEnvStats();
    loadPipelineDetailAllCases();
}

function destroyPipelineDetailPage() {
    // 复位全部筛选/数据状态：避免从上一个流水线跳转过来时带着旧筛选导致列表为空
    pipelineDetailId = null;
    pipelineDetailPendingIssueData = null;
    pipelineDetailCurrentFailureId = null;
    pipelineDetailAllCases = [];
    pipelineDetailCaseFilter = '';
    pipelineDetailReasonFilter = '';
    pipelineDetailDateRange = 'all';
    pipelineDetailFilterComposing = false;
    pipelineDetailFilterFromFailure = false;
    pipelineDetailReasonOptions = [];
    pipelineDetailReasonSigMap = [];
    if (pipelineDetailFilterDebounceTimer) {
        clearTimeout(pipelineDetailFilterDebounceTimer);
        pipelineDetailFilterDebounceTimer = null;
    }
    // 同步清空筛选控件，避免 DOM 上残留上一次的筛选值
    const inputEl = document.getElementById('pipeline-detail-case-filter');
    if (inputEl) inputEl.value = '';
    const reasonEl = document.getElementById('pipeline-detail-reason-filter');
    if (reasonEl) {
        reasonEl.innerHTML = '<option value="">所有失败原因</option>';
        reasonEl.value = '';
    }
    const drEl = document.getElementById('pipeline-detail-date-range');
    if (drEl) drEl.value = 'all';
}

// 加载流水线信息
async function loadPipelineDetailInfo() {
    if (!pipelineDetailId) return;
    try {
        const response = await fetch(`${API_BASE}/api/pipelines/${pipelineDetailId}`);
        const p = await response.json();
        if (p && p.id) {
            document.getElementById('pipeline-detail-info-version').textContent = p.version || '-';
            document.getElementById('pipeline-detail-info-type').textContent = p.suite_type || '-';
            document.getElementById('pipeline-detail-info-tester').textContent = p.tester || '-';
            document.getElementById('pipeline-detail-info-env').textContent = p.env_version || '-';
            // 流水线名称字段：可点击跳转到 CRH 构建列表页（与测试套列表"查看"按钮一致）
            const crhBaseUrl = 'https://crh.sangfor.com/#/ares/test-manage/assembly-line-manage/components/standardlinetab/detail';
            const crhUrl = p.pipeline_id
                ? `${crhBaseUrl}?id=${encodeURIComponent(p.pipeline_id)}&name=${encodeURIComponent(p.name || '')}&tab=LineTable${p.feature ? '&feature=' + encodeURIComponent(p.feature) : ''}&pageTab=buildProcess`
                : '';
            // 标题（h1）支持跳转到 CRH 构建列表
            const titleEl = document.getElementById('pipeline-detail-title');
            if (crhUrl) {
                titleEl.innerHTML = `<a href="${crhUrl}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none" title="点击查看 CRH 构建列表">${escapeHtml(p.name || '流水线')} - 失败分析</a>`;
            } else {
                titleEl.textContent = (p.name || '流水线') + ' - 失败分析';
            }

            const nameEl = document.getElementById('pipeline-detail-info-name');
            if (crhUrl) {
                nameEl.innerHTML = `<a href="${crhUrl}" target="_blank" rel="noopener" style="color:inherit;text-decoration:none;cursor:pointer" title="点击查看 CRH 构建列表">${p.name || '-'}</a>`;
            } else {
                nameEl.textContent = p.name || '-';
            }
        }
        // 同步加载关联的测试任务（千流 Plan）
        loadPipelineDetailTpPlans();
    } catch (e) {
        console.error('加载流水线信息失败', e);
    }
}

// 加载该流水线关联的千流 Plan 列表（从 tp_plan_pipeline_link 表反查）
async function loadPipelineDetailTpPlans() {
    const container = document.getElementById('pipeline-detail-tp-plans');
    if (!container) return;
    try {
        const r = await fetch(`${API_BASE}/api/pipeline/${pipelineDetailId}/tp-plans`);
        const j = await r.json();
        if (j.code !== 0) throw new Error(j.msg);
        const plans = j.data || [];
        if (plans.length === 0) {
            container.innerHTML = '<div style="display:flex;align-items:center;gap:10px;padding:10px;color:var(--t2);font-size:13px">该流水线尚未关联测试任务。前往「<a href="#test-cases" onclick="switchPage(\'test-cases\');return false" style="color:var(--c)">测试用例</a>」页绑定 →</div>';
            return;
        }
        container.innerHTML = `
            <div style="display:flex;flex-wrap:wrap;gap:8px">
                ${plans.map(l => `
                    <div style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;background:rgba(61, 134, 198, 0.08);border:1px solid rgba(61, 134, 198, 0.25);border-radius:16px;font-size:13px">
                        <span>${l.plan_name || 'Plan #' + l.plan_id}</span>
                    </div>
                `).join('')}
            </div>
        `;
    } catch (e) {
        container.innerHTML = `<div class="empty" style="padding:10px;color:var(--t2)">加载关联测试任务失败: ${e.message}</div>`;
    }
}

// 加载环境统计
async function loadPipelineDetailEnvStats() {
    if (!pipelineDetailId) return;
    try {
        const response = await fetch(`${API_BASE}/api/pipelines/${pipelineDetailId}/env-stats`);
        const result = await response.json();
        renderPipelineDetailEnvStats(result.data);
    } catch (e) {
        document.getElementById('pipeline-detail-env-grid').innerHTML = '<div class="stat-card" style="padding:16px"><div class="empty"><dfx-state data-kind="empty" data-label="加载失败"></dfx-state></div></div>';
    }
}

function renderPipelineDetailEnvStats(data) {
    const container = document.getElementById('pipeline-detail-env-grid');
    if (!data.envStats || data.envStats.length === 0) {
        container.innerHTML = '<div class="stat-card" style="padding:16px"><div class="empty"><dfx-state data-kind="empty" data-label="暂无环境数据"></dfx-state></div></div>';
        return;
    }
    container.innerHTML = data.envStats.map(env => `
        <div class="stat-card" style="padding:16px">
            <div style="font-size:15px;font-weight:600;color:var(--c);margin-bottom:8px">${env.env_info}</div>
            <div style="font-size:13px;color:var(--t2)">失败次数: <span style="color:var(--r)">${env.total_failures}</span></div>
        </div>
    `).join('');
}

// 加载所有用例聚合列表
async function loadPipelineDetailAllCases() {
    if (!pipelineDetailId) return;
    try {
        const response = await fetch(`${API_BASE}/api/pipelines/${pipelineDetailId}/cases/aggregated`);
        const result = await response.json();
        pipelineDetailAllCases = result.data || [];
        pipelineDetailReasonOptions = result.failure_reason_options || [];
        renderPipelineDetailReasonOptions();
        // 如果 URL 带了 reason_filter，renderPipelineDetailReasonOptions 内部会归并成 signature
        // 并自动选中对应下拉项 + 设置 pipelineDetailReasonFilter 为 signature
        renderPipelineDetailAllCases(applyPipelineDetailAllFilters(pipelineDetailAllCases));
        updatePipelineDetailStats(pipelineDetailAllCases);
    } catch (e) {
        document.getElementById('pipeline-detail-case-list').innerHTML = '<div class="empty"><dfx-state data-kind="empty" data-label="加载失败"></dfx-state></div>';
    }
}

// 渲染失败原因下拉选项
function renderPipelineDetailReasonOptions() {
    const sel = document.getElementById('pipeline-detail-reason-filter');
    if (!sel) return;

    // 同 signature 归并（IP/UUID/timestamp/数字等噪音归一），让下拉里同类型原因只显示一项
    // 用 index 作 option value，避免 signature 里包含 < > " 等 HTML 特殊字符导致 value 读取异常
    const map = new Map();
    pipelineDetailReasonOptions.forEach(o => {
        const sig = normalizePipelineDetailReason(o.failure_reason || '');
        const cur = map.get(sig);
        if (!cur) {
            map.set(sig, {
                signature: sig,
                representative: o.failure_reason,  // 用第一条作为代表展示
                count: parseInt(o.count, 10) || 0
            });
        } else {
            cur.count += parseInt(o.count, 10) || 0;
        }
    });
    const grouped = Array.from(map.values()).sort((a, b) => b.count - a.count);

    // 保存全局映射：option index → signature
    pipelineDetailReasonSigMap = grouped.map(g => g.signature);

    const opts = grouped.map((o, idx) => {
        const text = (o.representative || '').length > 60
            ? o.representative.substring(0, 60) + '...'
            : (o.representative || '');
        return `<option value="${idx}" title="${escapeHtml(o.representative || '')}">${escapeHtml(text)} (${o.count}次)</option>`;
    }).join('');
    sel.innerHTML = `<option value="">所有失败原因</option>` + opts;

    // 如果 URL 带了 reason_filter，归并成 signature 后查找对应 index 选中
    if (pipelineDetailReasonFilter) {
        const sig = normalizePipelineDetailReason(pipelineDetailReasonFilter);
        const idx = pipelineDetailReasonSigMap.indexOf(sig);
        if (idx >= 0) {
            sel.value = String(idx);
            pipelineDetailReasonFilter = sig;  // 后续比较也用 signature
        } else {
            // signature 没匹配上，清空 reason_filter 避免过滤出 0 条
            console.warn('[pipeline-detail] reason_filter 未匹配到任何下拉项，清空过滤', sig);
            pipelineDetailReasonFilter = '';
            sel.value = '';
        }
    }
}

// 简化的原因归并（IP/UUID/timestamp/数字归一）
function normalizePipelineDetailReason(reason) {
    if (!reason) return '';
    let r = String(reason);
    r = r.replace(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g, '<IP>');           // IP
    r = r.replace(/\b[0-9a-f]{32}\b/gi, '<UUID>');                              // 32-hex UUID
    r = r.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<UUID>');  // 8-4-4-4-12
    r = r.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z?\b/g, '<TS>'); // timestamp
    r = r.replace(/\b\d{10,13}\b/g, '<TS>');                                    // 10-13 位时间戳
    r = r.replace(/\b\d+\b/g, '<N>');                                           // 其他数字
    return r;
}

// 综合应用所有过滤条件
function applyPipelineDetailAllFilters(data) {
    const kw = (pipelineDetailCaseFilter || '').trim().toLowerCase();
    const reasonSig = pipelineDetailReasonFilter;
    const dr = pipelineDetailDateRange || 'all';

    // 时间范围 → 时间阈值（与 last_failure_time 比较，与失败分析 tab 一致）
    const dateRange = buildPipelineDetailDateRange(dr);

    return data.filter(item => {
        // 1. 用例名过滤
        const name = (item.real_case_name || item.case_name || '').toLowerCase();
        if (kw && !name.includes(kw)) return false;

        // 2. 失败原因过滤：用例的 failure_details 里必须包含同 signature 的 reason
        if (reasonSig) {
            const fds = item.failure_details || [];
            const matched = fds.some(fd => normalizePipelineDetailReason(fd.failure_reason || '') === reasonSig);
            if (!matched) return false;
        }

        // 3. 时间范围过滤
        // 失败分析 tab 跳转过来时（pipelineDetailFilterFromFailure=true）：后端按 case_failure.last_occurrence
        // 过滤每次失败，前端必须用同样的字段判断"用例在时间范围内是否有失败"。
        // cf_time_list.time 优先用 last_occurrence（真实失败时间），历史数据为 NULL 时回退用 build_details.start_time。
        // 只要任一项落在范围内就保留用例，然后由 filterPipelineDetailItemDetails 在 fd 级精确过滤 cf_time_list / build_details。
        // 否则（普通浏览模式）：按用例级 last_failure_time 过滤，与原行为一致。
        if (dateRange) {
            if (pipelineDetailFilterFromFailure) {
                const fds = item.failure_details || [];
                const hasFailureInRange = fds.some(fd => {
                    const cfTimes = fd.cf_time_list || [];
                    const bdMap = new Map();
                    if (Array.isArray(fd.build_details)) {
                        fd.build_details.forEach(b => { if (b.build_url && !bdMap.has(b.build_url)) bdMap.set(b.build_url, b); });
                    }
                    return cfTimes.some(cf => {
                        let t = cf && (cf.time || (typeof cf === 'string' ? cf : ''));
                        if (!t && cf && Array.isArray(cf.build_urls) && cf.build_urls[0]) {
                            const bd = bdMap.get(cf.build_urls[0]);
                            if (bd && bd.start_time) t = bd.start_time;
                        }
                        const d = parsePipelineDetailTime(t);
                        return d && d >= dateRange.start && d < dateRange.end;
                    });
                });
                if (!hasFailureInRange) return false;
            } else if (item.last_failure_time) {
                const t = parsePipelineDetailTime(item.last_failure_time);
                if (!t || t < dateRange.start || t >= dateRange.end) return false;
            } else {
                // 没有失败时间，按时间过滤时排除
                return false;
            }
        }
        return true;
    }).map(item => {
        // 同时按时间 + 原因过滤 build_details（展开后只显示符合时间的构建记录）
        if (!reasonSig && !dateRange) return item;
        return filterPipelineDetailItemDetails(item, reasonSig, dateRange);
    });
}

// 过滤单个用例展开后的 failure_details 和 build_details
function filterPipelineDetailItemDetails(item, reasonSig, dateRange) {
    const fds = (item.failure_details || []).map(fd => {
        // 失败原因过滤：只保留同 signature 的 reason
        if (reasonSig && normalizePipelineDetailReason(fd.failure_reason || '') !== reasonSig) return null;
        // 时间过滤：build_details 按 start_time 过滤
        let builds = fd.build_details || [];
        if (dateRange) {
            builds = builds.filter(b => {
                const t = parsePipelineDetailTime(b.start_time);
                return t && t >= dateRange.start && t < dateRange.end;
            });
        }
        // 时间过滤 cf_time_list（case_failure 表的失败记录列表，每项是 {time, build_urls, env_info}）
        // time 字段 = case_failure.last_occurrence（来自 case_result.start_time，真实失败时间）
        // 兜底：用 build_url 反查 build_details.start_time（之前 last_occurrence 为 NULL 的历史数据）
        let cfTimes = fd.cf_time_list || [];
        if (dateRange && cfTimes.length > 0) {
            const bdMap = new Map();
            builds.forEach(b => { if (b.build_url && !bdMap.has(b.build_url)) bdMap.set(b.build_url, b); });
            cfTimes = cfTimes.filter(it => {
                let t = it.time || (typeof it === 'string' ? it : '');
                if (!t && Array.isArray(it.build_urls) && it.build_urls[0]) {
                    const bd = bdMap.get(it.build_urls[0]);
                    if (bd && bd.start_time) t = bd.start_time;
                }
                const d = parsePipelineDetailTime(t);
                return d && d >= dateRange.start && d < dateRange.end;
            });
        }
        // 如果时间过滤后 case_result 没有 build_details，但 case_failure 还有 cf_time_list，保留这个 reason（用 cf_time_list 展示）
        if (builds.length === 0 && dateRange && cfTimes.length === 0 && (fd.cf_count || 0) === 0) return null;
        return { ...fd, build_details: builds, cf_time_list: cfTimes, cf_count: cfTimes.length || fd.cf_count };
    }).filter(Boolean);
    return { ...item, failure_details: fds };
}

// 时间范围 → {start, end}
function buildPipelineDetailDateRange(dr) {
    const d = String(dr || 'all').toLowerCase();
    if (d === 'all' || !d) return null;
    const now = new Date();
    const startOfDay = dte => new Date(dte.getFullYear(), dte.getMonth(), dte.getDate());
    let start, end;
    if (d === 'today') {
        start = startOfDay(now);
        end = new Date(now.getTime() + 24 * 3600 * 1000);
    } else if (d === 'yesterday') {
        const y = new Date(now.getTime() - 24 * 3600 * 1000);
        start = startOfDay(y);
        end = startOfDay(now);
    } else if (d === '7d') {
        start = new Date(now.getTime() - 7 * 24 * 3600 * 1000);
        end = new Date(now.getTime() + 24 * 3600 * 1000);
    }
    return start && end ? { start, end } : null;
}

// 解析时间字符串成 Date 对象
// 兼容三种格式：
// 1. MySQL DATETIME: 'YYYY-MM-DD HH:MM:SS' 或 'YYYY-MM-DD HH:MM:SS.ffffff'（无时区信息，按本地时区处理 — MySQL 服务器时区是本地）
// 2. ISO with T: 'YYYY-MM-DDTHH:MM:SS' 或 'YYYY-MM-DDTHH:MM:SS.fffZ'（带 Z 表示 UTC，必须按 UTC 解析）
// 注意：'2026-07-25T20:20:59.000Z' 是 UTC 时间，对应北京时间 2026-07-26 04:20:59
// new Date(str) 在 Chrome 能正确解析 ISO，但 Safari/Firefox 对老格式 'YYYY-MM-DD HH:MM:SS' 返回 Invalid Date
function parsePipelineDetailTime(s) {
    if (!s) return null;
    const str = String(s);
    // 优先处理 ISO 格式（带 T），用 Date.parse 直接转 UTC
    if (str.includes('T')) {
        const d = new Date(str);
        return isNaN(d.getTime()) ? null : d;
    }
    // MySQL DATETIME 格式（带空格）：手动解析为本地时区（MySQL 服务器时区 = 本地）
    const m = str.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
    if (m) {
        return new Date(
            parseInt(m[1], 10),
            parseInt(m[2], 10) - 1,
            parseInt(m[3], 10),
            parseInt(m[4], 10),
            parseInt(m[5], 10),
            parseInt(m[6], 10)
        );
    }
    // fallback：让浏览器解析
    const d = new Date(str);
    return isNaN(d.getTime()) ? null : d;
}

// 判断时间字符串是否在指定 date_range（today/yesterday/7d）内，与失败分析 tab 语义一致
function isPipelineDetailTimeInRange(timeStr, dateRangeKey) {
    if (!timeStr || !dateRangeKey || dateRangeKey === 'all') return false;
    const range = buildPipelineDetailDateRange(dateRangeKey);
    if (!range) return false;
    const t = parsePipelineDetailTime(timeStr);
    return !!t && t >= range.start && t < range.end;
}

function onPipelineDetailCaseFilterInput(value) {
    pipelineDetailCaseFilter = value || '';
    if (pipelineDetailFilterComposing) return;
    if (pipelineDetailFilterDebounceTimer) clearTimeout(pipelineDetailFilterDebounceTimer);
    pipelineDetailFilterDebounceTimer = setTimeout(() => {
        renderPipelineDetailAllCases(applyPipelineDetailAllFilters(pipelineDetailAllCases));
    }, 500);
}

function onPipelineDetailCaseFilterCompositionStart() {
    pipelineDetailFilterComposing = true;
}

function onPipelineDetailCaseFilterCompositionEnd(value) {
    pipelineDetailFilterComposing = false;
    pipelineDetailCaseFilter = value || '';
    if (pipelineDetailFilterDebounceTimer) clearTimeout(pipelineDetailFilterDebounceTimer);
    renderPipelineDetailAllCases(applyPipelineDetailAllFilters(pipelineDetailAllCases));
}

function onPipelineDetailReasonFilterChange(value) {
    // value 是下拉的 option index（字符串），转回 signature
    const idx = parseInt(value, 10);
    pipelineDetailReasonFilter = (idx >= 0 && idx < pipelineDetailReasonSigMap.length)
        ? pipelineDetailReasonSigMap[idx]
        : '';
    renderPipelineDetailAllCases(applyPipelineDetailAllFilters(pipelineDetailAllCases));
}

function onPipelineDetailDateRangeChange(value) {
    pipelineDetailDateRange = value || 'all';
    renderPipelineDetailAllCases(applyPipelineDetailAllFilters(pipelineDetailAllCases));
}


function clearPipelineDetailAllFilters() {
    pipelineDetailCaseFilter = '';
    pipelineDetailReasonFilter = '';
    pipelineDetailDateRange = 'all';
    const inputEl = document.getElementById('pipeline-detail-case-filter');
    if (inputEl) inputEl.value = '';
    const reasonEl = document.getElementById('pipeline-detail-reason-filter');
    if (reasonEl) reasonEl.value = '';
    const drEl = document.getElementById('pipeline-detail-date-range');
    if (drEl) drEl.value = 'all';
    renderPipelineDetailAllCases(applyPipelineDetailAllFilters(pipelineDetailAllCases));
}

function renderPipelineDetailAllCases(data) {
    const container = document.getElementById('pipeline-detail-case-list');
    const kw = (pipelineDetailCaseFilter || '').trim();
    const reason = pipelineDetailReasonFilter;
    const dr = pipelineDetailDateRange || 'all';
    const hasAnyFilter = kw || reason || dr !== 'all';

    if (data.length === 0) {
        const reasons = [];
        if (kw) reasons.push(`用例名「${kw}」`);
        if (reason) reasons.push(`失败原因包含"${reason.substring(0, 40)}${reason.length > 40 ? '...' : ''}"`);
        if (dr !== 'all') reasons.push(`时间范围${dr === 'today' ? '今天' : dr === 'yesterday' ? '昨天' : '最近7天'}`);
        container.innerHTML = reasons.length
            ? `<div class="empty">没有匹配的用例（${reasons.join(' + ')}）</div>`
            : '<div class="empty"><dfx-state data-kind="empty" data-label="暂无用例记录"></dfx-state></div>';
        return;
    }

    // 顶部提示条：显示当前所有过滤条件 + 清除按钮
    const filterHintParts = [];
    if (kw) filterHintParts.push(`用例名「<strong>${escapeHtml(kw)}</strong>」`);
    if (reason) {
        // 用 signature 反查代表 reason 文本
        const opt = pipelineDetailReasonOptions.find(o => normalizePipelineDetailReason(o.failure_reason || '') === reason);
        const reasonText = opt ? (opt.failure_reason.length > 40 ? opt.failure_reason.substring(0, 40) + '...' : opt.failure_reason) : reason.substring(0, 40);
        filterHintParts.push(`失败原因「<strong>${escapeHtml(reasonText)}</strong>」`);
    }
    if (dr !== 'all') {
        const drText = dr === 'today' ? '今天' : dr === 'yesterday' ? '昨天' : '最近7天';
        filterHintParts.push(`时间范围「<strong>${drText}</strong>」`);
    }
    const filterHint = hasAnyFilter
        ? `<div style="padding:8px 12px;background:rgba(59,130,246,0.08);border:1px solid rgba(59,130,246,0.2);border-radius:6px;margin-bottom:12px;font-size:13px;color:var(--c)">
            已过滤：${filterHintParts.join(' + ')} 显示 ${data.length} / ${pipelineDetailAllCases.length} 条
            <a href="javascript:void(0)" onclick="clearPipelineDetailAllFilters()" style="color:var(--c);margin-left:8px;text-decoration:underline">清除所有过滤</a>
          </div>`
        : '';

    container.innerHTML = filterHint + data.map((item, idx) => {
        const failCount = parseInt(item.fail_count) || 0;
        const passRate = item.total_runs > 0 ? Math.round(parseInt(item.pass_count) / item.total_runs * 100) : 0;
        // 时间过滤生效时，统计 case_failure 表中符合时间范围的失败次数（与失败分析tab语义一致）
        // cf_time_list.time 优先用 last_occurrence（真实失败时间），NULL 时回退用 build_details.start_time
        let cfTodayCount = 0;
        if (dr !== 'all' && item.failure_details) {
            item.failure_details.forEach(fd => {
                if (fd.cf_time_list && fd.cf_time_list.length > 0) {
                    const bdMap = new Map();
                    if (Array.isArray(fd.build_details)) {
                        fd.build_details.forEach(b => { if (b.build_url && !bdMap.has(b.build_url)) bdMap.set(b.build_url, b); });
                    }
                    fd.cf_time_list.forEach(cf => {
                        let t = cf.time || (typeof cf === 'string' ? cf : '');
                        if (!t && Array.isArray(cf.build_urls) && cf.build_urls[0]) {
                            const bd = bdMap.get(cf.build_urls[0]);
                            if (bd && bd.start_time) t = bd.start_time;
                        }
                        if (isPipelineDetailTimeInRange(t, dr)) cfTodayCount++;
                    });
                }
            });
        }
        const isSuccess = failCount === 0 && cfTodayCount === 0;
        const showCfCount = dr !== 'all' && cfTodayCount > 0 && cfTodayCount !== failCount;
        const statusTag = isSuccess
            ? '<span class="tag tag-auto">✓ 成功</span>'
            : showCfCount
                ? `<span class="tag tag-bug">✗ 失败 ${failCount}次（时间范围内 ${cfTodayCount}次）</span>`
                : `<span class="tag tag-bug">✗ 失败 ${failCount}次</span>`;

        // 从失败分析tab跳转过来且匹配到失败用例时，高亮显示用例名
        const caseName = item.real_case_name || '未知用例';
        const caseNameHtml = kw
            ? highlightKeyword(caseName, kw)
            : escapeHtml(caseName);

        return `
            <div style="border-bottom:1px solid var(--bd);${isSuccess ? 'background:rgba(16,185,129,0.05)' : 'background:rgba(239,68,68,0.05)'}" id="pipeline-case-${idx}">
                <div style="display:flex;align-items:center;justify-content:space-between;padding:16px 20px;cursor:pointer" onclick="togglePipelineDetailCase(${idx})">
                    <div style="font-size:15px;font-weight:500;color:var(--c);flex:1">${caseNameHtml}</div>
                    <div style="font-size:14px;color:var(--r);font-weight:600;margin-right:16px">
                        ${statusTag}
                        <span style="margin-left:8px;color:var(--t2)">执行${item.total_runs}次 | 通过率${passRate}%</span>
                    </div>
                    <span style="color:var(--t2)" id="pipeline-case-arrow-${idx}">▶</span>
                </div>
                <div style="display:none;background:var(--th-bg);padding:0 20px 16px" id="pipeline-case-details-${idx}">
                    ${isSuccess
                        ? `<div style="padding:16px;color:var(--g)">✓ 所有执行均通过，无失败记录</div>`
                        : item.failure_details.map(d => renderPipelineDetailFailureDetail(d, item.real_case_name)).join('')
                    }
                </div>
            </div>
        `;
    }).join('');

    // 从失败分析tab跳转过来且有过滤时，自动展开匹配到的失败用例
    if (pipelineDetailFilterFromFailure && kw && data.length > 0) {
        data.forEach((item, idx) => {
            if (parseInt(item.fail_count) > 0) {
                togglePipelineDetailCase(idx);
            }
        });
        // 滚动到第一个匹配项
        setTimeout(() => {
            const first = document.getElementById('pipeline-case-0');
            if (first) first.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 100);
    }
}

// 高亮关键字
function highlightKeyword(text, kw) {
    const safe = escapeHtml(text);
    const safeKw = escapeHtml(kw);
    if (!safeKw) return safe;
    const re = new RegExp(safeKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    return safe.replace(re, m => `<mark style="background:rgba(250,204,21,0.4);padding:0 2px;border-radius:2px">${m}</mark>`);
}

function renderPipelineDetailFailureDetail(d, caseName) {
    const failureReason = d.failure_reason || '未知错误';
    const envInfos = d.env_infos || '';
    const buildDetails = d.build_details || [];
    const cfCount = parseInt(d.cf_count, 10) || 0;
    const cfTimeList = d.cf_time_list || [];
    const cfLastTime = d.cf_last_time || null;
    const failureId = d.failure_id;
    const issueUrl = d.issue_url;
    const failureType = d.failure_type || '待确认';
    const processStatus = d.process_status || '待确认';
    const testResult = d.test_result || 'auto_failed';
    const handleResult = d.handle_result || 'unhandle';
    const resultDesc = d.result_desc || '';
    const testResultDetail = d.test_result_detail || '';
    const dataAttr = encodeURIComponent(JSON.stringify({
        buildDetails, envInfos, caseName, failureReason,
        cfCount, cfTimeList, cfLastTime
    }));

    const issueBtn = issueUrl
        ? `<button class="action-btn" style="border-color:var(--g);color:var(--g)" onclick="window.open('${issueUrl}', '_blank')">查看Issue</button>`
        : `<button class="action-btn primary" data-case="${encodeURIComponent(caseName)}" data-reason="${encodeURIComponent(failureReason.substring(0, 100))}" data-failure-id="${failureId}" onclick="openPipelineDetailIssueFromBtn(this)">提交Issue</button>`;

    const rowData = JSON.stringify({test_result: testResult, handle_result: handleResult, result_desc: resultDesc, test_result_detail: testResultDetail ? (typeof testResultDetail === 'string' ? testResultDetail : JSON.stringify(testResultDetail)) : ''}).replace(/"/g, '&quot;');
    const classifyBtn = `<button class="action-btn secondary" data-failure-id="${failureId}" data-failure-type="${failureType}" data-process-status="${processStatus}" data-pipeline-id="${pipelineDetailId}" data-case-name="${encodeURIComponent(caseName)}" data-reason="${encodeURIComponent(failureReason.substring(0, 500))}" data-row='${rowData}' onclick="openPipelineDetailClassifyFromBtn(this)">分类</button>`;

    // 按钮文字：合并后弹窗里只显示"构建记录 + 失败次数"层级结构，按钮文字以构建记录数为主
    const buildCountForBtn = buildDetails.length > 0 ? buildDetails.length : (cfCount > 0 ? cfCount : 0);
    const detailBtnText = buildCountForBtn > 0 ? `详情(${buildCountForBtn})` : '详情';

    return `
        <div style="background:var(--surface);border-radius:8px;padding:16px;margin-bottom:12px;border:1px solid var(--bd)">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;margin-bottom:12px">
                <div style="flex:1;font-size:14px;line-height:1.6;white-space:pre-wrap;word-break:break-all">${escapeHtml(failureReason)}</div>
                <div style="display:flex;gap:8px;flex-shrink:0">
                    ${classifyBtn}
                    <button class="action-btn secondary" data-detail="${dataAttr}" onclick="showPipelineDetailFailureDetailFromBtn(this)">${detailBtnText}</button>
                    ${issueBtn}
                </div>
            </div>
            <div style="display:flex;gap:16px;align-items:center;margin-bottom:12px;font-size:13px;flex-wrap:wrap">
                <span style="color:var(--y);font-weight:600">该原因失败 ${d.count} 次${buildDetails.length > 0 && cfCount !== d.count ? `（构建记录 ${buildDetails.length} 条）` : ''}</span>
                <span style="color:var(--t2)">环境: ${escapeHtml(envInfos)}</span>
                <span class="tag ${getPipelineDetailTagClass(failureType)}">${escapeHtml(failureType)}</span>
                ${handleResult && handleResult !== 'unhandle' ? getHandleResultTag(handleResult) : `<span style="color:var(--t2);font-size:12px">${escapeHtml(processStatus)}</span>`}
                ${cfLastTime ? `<span style="color:var(--t2);font-size:12px">最近失败: ${formatPipelineDetailDateTime(cfLastTime)}</span>` : ''}
            </div>
        </div>
    `;
}

function togglePipelineDetailCase(idx) {
    const detailsEl = document.getElementById(`pipeline-case-details-${idx}`);
    const arrowEl = document.getElementById(`pipeline-case-arrow-${idx}`);
    if (detailsEl.style.display === 'none') {
        detailsEl.style.display = 'block';
        arrowEl.textContent = '▼';
    } else {
        detailsEl.style.display = 'none';
        arrowEl.textContent = '▶';
    }
}

function showPipelineDetailFailureDetailFromBtn(btn) {
    const data = JSON.parse(decodeURIComponent(btn.dataset.detail));
    showPipelineDetailFailureDetail(data);
}

function showPipelineDetailFailureDetail(data) {
    const { buildDetails, envInfos, caseName, failureReason, cfCount, cfTimeList, cfLastTime } = data;
    document.getElementById('detail-info-modal-title').textContent = caseName + ' - 失败详情';

    let content = `<div style="margin-bottom:16px"><strong>失败原因:</strong><br><pre style="white-space:pre-wrap;word-break:break-all;color:var(--r);margin-top:8px">${(failureReason || '未知错误').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</pre></div>`;
    content += `<div style="margin-bottom:16px"><strong>涉及环境:</strong> ${envInfos || '-'}</div>`;

    // 用 case_result 表的 build_details 建 build_url → 构建明细索引（start_time/end_time/env_info 比 case_failure 更准）
    const buildDetailMap = new Map();
    if (Array.isArray(buildDetails)) {
        buildDetails.forEach(item => {
            if (!item.build_url) return;
            if (buildDetailMap.has(item.build_url)) return;
            buildDetailMap.set(item.build_url, item);
        });
    }

    // 以 cf_time_list 为主构建分组（按 build_url[0] 分组得到构建记录，组内每个 case_failure 行是一次失败）
    // 同一 build_url 多次失败属于同一构建，归到同一组；不同 build_url 视为不同构建记录
    // 时间优先用 case_result 表的 start_time（真实构建时间），cf_time_list.time 作为回退
    // 用例名称取 cf_time_list[].full_case_name（含末尾环境括号），回退到外层 caseName
    const groupCaseName = (Array.isArray(cfTimeList) && cfTimeList[0] && cfTimeList[0].full_case_name)
        ? cfTimeList[0].full_case_name
        : caseName;
    const groupMap = new Map();
    let totalFailures = 0;
    if (Array.isArray(cfTimeList)) {
        cfTimeList.forEach(item => {
            const buildUrls = Array.isArray(item.build_urls) ? item.build_urls : [];
            const firstUrl = buildUrls[0] || '';
            // 没有 build_url 的失败记录归到一个特殊的"未知构建"组
            const key = firstUrl || `__no_url__${item.case_id || ''}`;
            // 用 buildDetailMap 找真实构建开始时间（cf_time_list.time 是 case_failure 同步刷表时间，不准）
            const bd = firstUrl ? buildDetailMap.get(firstUrl) : null;
            const realStart = bd && bd.start_time ? bd.start_time : null;
            const itemTime = realStart || item.time;
            if (!groupMap.has(key)) {
                groupMap.set(key, {
                    build_urls: buildUrls,
                    env_info: item.env_info || '',
                    time: itemTime,
                    failures: []  // 该构建下每次失败的明细列表
                });
            }
            const slot = groupMap.get(key);
            slot.failures.push({
                case_id: item.case_id || '',
                env_info: item.env_info || '',
                time: itemTime,
                case_name: item.full_case_name || caseName || ''
            });
            totalFailures += 1;
            // 取最早的 time 作为构建的代理时间（构建开始时间应当 ≤ 任意一次失败时间）
            const curT = slot.time ? parsePipelineDetailTime(slot.time) : null;
            const candT = itemTime ? parsePipelineDetailTime(itemTime) : null;
            if (candT && (!curT || candT < curT)) slot.time = itemTime;
        });
    }

    // 用 buildDetailMap 补充每个分组的 start_time/end_time（case_result 表的时间更准确）
    groupMap.forEach((g, key) => {
        if (key.startsWith('__no_url__')) return;
        const bd = buildDetailMap.get(key);
        if (bd) {
            g.start_time = bd.start_time;
            g.end_time = bd.end_time;
            if (!g.env_info && bd.env_info) g.env_info = bd.env_info;
        }
    });

    // 按 start_time 倒序（优先用 case_result 的 start_time，否则用 cf_time_list 的 create_time）
    const groups = Array.from(groupMap.values()).sort((a, b) => {
        const ta = parsePipelineDetailTime(a.start_time || a.time);
        const tb = parsePipelineDetailTime(b.start_time || b.time);
        return (tb?.getTime() || 0) - (ta?.getTime() || 0);
    });

    if (groups.length === 0 && cfCount === 0) {
        content += `<div style="color:var(--t2);padding:16px 0">无失败记录</div>`;
    } else if (groups.length === 0) {
        // case_failure 有 cfCount 但 cf_time_list 为空（极端情况）
        content += `<div style="color:var(--t2);padding:16px 0">失败 ${cfCount} 次，但失败记录列表为空。</div>`;
    } else {
        const buildCount = groups.length;
        const totalText = `共 ${buildCount} 个构建记录 / ${totalFailures} 次失败${cfLastTime ? `（最近: ${formatPipelineDetailDateTime(cfLastTime)}）` : ''}`;
        content += `<div style="margin-bottom:8px;color:var(--t2);font-size:13px">${totalText}</div>`;
        content += `<div style="max-height:500px;overflow-y:auto;border:1px solid var(--bd);border-radius:4px">`;

        groups.forEach((g, idx) => {
            const buildUrls = g.build_urls || [];
            const startTime = g.start_time ? formatPipelineDetailDateTime(g.start_time) : '';
            const cfTime = g.time ? formatPipelineDetailDateTime(g.time) : '';
            const envInfo = g.env_info || '';
            // 取该构建组下任意一条失败的 case_name（同一 group 内 case_name 相同）
            const caseNameForGroup = (g.failures[0] && g.failures[0].case_name) || groupCaseName || '';
            let buildId = '';
            if (buildUrls.length > 0) {
                const m = buildUrls[0].match(/[?&]id=([^&]+)/);
                if (m) buildId = decodeURIComponent(m[1]);
            }
            const label = buildId || envInfo || `#${idx + 1}`;
            const failCount = g.failures.length;
            const timeText = startTime ? `开始: ${startTime}` : (cfTime ? `失败时间: ${cfTime}` : '');
            let linkHtml = '';
            if (buildUrls.length > 0) {
                linkHtml = buildUrls.map(u =>
                    `<a style="color:var(--c);text-decoration:none;background:rgba(0,212,255,0.1);padding:4px 8px;border-radius:4px;font-size:12px" href="${u}" target="_blank">查看构建</a>`
                ).join('');
            }

            // 构建记录头部
            content += `
                <div style="padding:10px 12px;border-bottom:1px solid var(--bd)">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <span style="color:var(--t2);min-width:30px;font-weight:500">#${idx + 1}</span>
                        <span style="color:var(--c);font-family:monospace;font-size:12px;font-weight:500">${escapeHtml(label)}</span>
                        ${caseNameForGroup ? `<span style="color:var(--c);font-size:12px;font-weight:500;background:var(--th-bg);padding:2px 8px;border-radius:4px;max-width:480px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeHtml(caseNameForGroup)}">${escapeHtml(caseNameForGroup)}</span>` : ''}
                        ${envInfo ? `<span style="color:var(--t2);font-size:11px">环境: ${escapeHtml(envInfo)}</span>` : ''}
                        ${timeText ? `<span style="color:var(--t2);font-size:11px">${timeText}</span>` : ''}
                        <span style="color:var(--bug);font-weight:500;font-size:12px">失败 ${failCount} 次</span>
                        ${linkHtml}
                    </div>
            `;
            // 该构建下的每次失败明细（只有失败次数 > 1 或 case_id 存在时才展开）
            if (failCount > 0) {
                content += `<div style="margin-top:6px;padding-left:32px">`;
                g.failures.forEach((f, fi) => {
                    const cidShort = f.case_id ? String(f.case_id).replace(/-/g, '').slice(-8) : '';
                    const fEnv = f.env_info || '';
                    const fTime = f.time ? formatPipelineDetailDateTime(f.time) : '';
                    content += `
                        <div style="padding:4px 0;color:var(--t2);font-size:11px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                            <span style="color:var(--t2)">└─ 失败 ${fi + 1}:</span>
                            ${fEnv ? `<span>环境: ${escapeHtml(fEnv)}</span>` : ''}
                            ${fTime ? `<span>时间: ${fTime}</span>` : ''}
                            ${cidShort ? `<span style="font-family:monospace;color:var(--warn,#f59e0b);background:rgba(255,159,67,0.12);padding:1px 6px;border-radius:3px">#${cidShort}</span>` : ''}
                        </div>
                    `;
                });
                content += `</div>`;
            }
            content += `</div>`;
        });
        content += '</div>';
    }

    document.getElementById('detail-info-modal-content').innerHTML = content;
    document.getElementById('detail-info-modal').classList.add('on');
}

function formatPipelineDetailDateTime(dateStr) {
    if (!dateStr) return '-';
    const d = new Date(dateStr);
    const pad = n => n.toString().padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function openPipelineDetailIssueFromBtn(btn) {
    const caseName = decodeURIComponent(btn.dataset.case);
    const failureReason = decodeURIComponent(btn.dataset.reason);
    const failureId = btn.dataset.failureId;
    openPipelineDetailIssue(caseName, failureReason, failureId);
}

async function openPipelineDetailIssue(caseName, failureReason, failureId) {
    pipelineDetailCurrentFailureId = failureId;

    try {
        // 获取GitLab配置
        const configResponse = await fetch(`${API_BASE}/api/gitlab/config`);
        const gitlabConfig = await configResponse.json();

        // 如果没有failure_id，先创建一条case_failure记录
        let actualFailureId = failureId;
        if (!actualFailureId || actualFailureId === 'null' || actualFailureId === 'undefined') {
            const createResponse = await fetch(`${API_BASE}/api/failures/new`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    pipeline_id: pipelineDetailId,
                    case_name: caseName,
                    real_case_name: caseName,
                    failure_reason: failureReason.substring(0, 500)
                })
            });
            const createResult = await createResponse.json();
            if (createResult.success && createResult.id) {
                actualFailureId = createResult.id;
                pipelineDetailCurrentFailureId = actualFailureId;
            } else {
                throw new Error('创建失败记录失败');
            }
        }

        // 获取已存储的模板数据（包含采集日志补充）
        const templateResponse = await fetch(`${API_BASE}/api/pipelines/failures/${actualFailureId}/issue-template`);
        const templateData = await templateResponse.json();

        // 使用数据库中的模板（已补充采集日志）
        let description = templateData.td_template || generatePipelineIssueTemplate(templateData);

        const title = `${templateData.pipeline_name}失败：${caseName} - ${failureReason.substring(0, 50)}${failureReason.length > 50 ? '...' : ''}`;

        document.getElementById('issue-base-url').value = gitlabConfig.base_url || 'http://code.sangfor.org';
        document.getElementById('issue-project').value = gitlabConfig.project || '';
        document.getElementById('issue-title').value = title;
        document.getElementById('issue-assignee').value = gitlabConfig.assignee || '';
        document.getElementById('issue-labels').value = (gitlabConfig.labels || []).join(', ');
        document.getElementById('issue-description').value = description;
        document.getElementById('issue-failure-id').value = actualFailureId;

        const btn = document.getElementById('issue-submit-btn');
        btn.disabled = false;
        btn.textContent = '创建';

        document.getElementById('issue-modal').classList.add('on');
    } catch (error) {
        alert('获取数据失败: ' + error.message);
    }
}

function generatePipelineIssueTemplate(data) {
    let template = `## 1、是否阻塞，如果阻塞请填写阻塞了什么测试活动与影响面（必填）：
否

## 2、环境信息与日志链接（必填）：
### 2.1、HCI版本信息
SSH获取版本信息

### 2.2、SCP版本信息
不涉及

### 2.3、环境IP信息或排障日志链接 （日志收集指引：VT-HCI6.12.0-排障平台收集日志指引 - VT - WiKi文档协同平台）
${data.env_info}`;

    if (data.collect_log_links) {
        template += `\n\n**采集日志链接：**\n${data.collect_log_links}`;
    }

    template += `

## 3、问题时间（必填）：
共出现${data.problem_count}次
>>>
${data.problem_times}
>>>

## 4、执行操作和参数（必填）：
### 4.1【给出参数，虚拟机id、名称等创建、编辑参数】
流水线名称：${data.pipeline_name}
失败用例：${data.case_name}

### 4.2 【流水线报错】（复制页面日志的文字） 备注：能贴文字就不要贴图片
\`\`\`
${data.failure_reason}
\`\`\`

## 5、问题现象（必填）：
${data.case_name} 执行失败：${data.failure_reason.substring(0, 200)}${data.failure_reason.length > 200 ? '...' : ''}

## 6、期望现象（必填）：
用例应该执行成功`;

    return template;
}

async function openPipelineDetailClassifyFromBtn(btn) {
    const failureId = btn.dataset.failureId;
    const failureType = btn.dataset.failureType || '待确认';
    const processStatus = btn.dataset.processStatus || '待确认';
    const btnPipelineId = btn.dataset.pipelineId;
    const caseName = btn.dataset.caseName ? decodeURIComponent(btn.dataset.caseName) : '';
    const failureReason = btn.dataset.reason ? decodeURIComponent(btn.dataset.reason) : '';
    let rowData = null;
    try { rowData = btn.dataset.row ? JSON.parse(btn.dataset.row) : null; } catch(e) {}

    window._classifyContext = { pipelineId: btnPipelineId, caseName, failureReason };
    await openClassifyModal(failureId || 'new', failureType, processStatus, rowData);
}

// closeClassifyModal 由 test-suite.js 统一提供

function getPipelineDetailTagClass(type) {
    const classes = {
        '待确认': 'tag-pending',
        '产品bug': 'tag-bug',
        '产品变更': 'tag-bug',
        '缺少环境': 'tag-env',
        '基础设施': 'tag-env',
        '测试设计': 'tag-auto',
        '环境故障': 'tag-env',
        '自动化问题': 'tag-auto'
    };
    return classes[type] || 'tag-other';
}

function updatePipelineDetailStats(data) {
    let totalCases = data.length;
    let failedCases = data.filter(d => d.fail_count > 0).length;
    let passedCases = totalCases - failedCases;
    let issueCount = data.reduce((sum, d) => {
        const details = d.failure_details || [];
        return sum + details.length;
    }, 0);
    let createdIssueCount = data.reduce((sum, d) => {
        const details = d.failure_details || [];
        return sum + details.filter(det => det.issue_url).length;
    }, 0);

    document.getElementById('pipeline-detail-stat-total').textContent = totalCases;
    document.getElementById('pipeline-detail-stat-pending').textContent = failedCases;
    document.getElementById('pipeline-detail-stat-classified').textContent = passedCases;
    document.getElementById('pipeline-detail-stat-issues').textContent = createdIssueCount > 0 ? `${createdIssueCount}/${issueCount}` : issueCount;
}

async function syncPipelineDetailBuilds() {
    if (!pipelineDetailId) {
        alert('未找到流水线ID');
        return;
    }
    if (!confirm('确定要同步该流水线的构建任务和失败用例吗？')) return;

    try {
        const response = await fetch(`${API_BASE}/api/pipelines/${pipelineDetailId}/sync-builds`, { method: 'POST' });
        const result = await response.json();

        let msg = `同步完成！\n构建数: ${result.builds || 0}\n用例结果: ${result.cases || 0}\n失败记录: ${result.failures || 0}`;
        if (result.errors && result.errors.length > 0) {
            msg += `\n\n错误: ${result.errors.map(e => e.error || e).join('; ')}`;
        }
        if (result.error) {
            msg += `\n\n提示: ${result.error}`;
        }
        alert(msg);

        loadPipelineDetailEnvStats();
        loadPipelineDetailAllCases();
    } catch (e) {
        alert('同步失败: ' + e.message);
    }
}