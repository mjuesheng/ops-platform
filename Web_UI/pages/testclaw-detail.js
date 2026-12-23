/**
 * AI 运维详情页面
 * 表格形式展示 anomalies，支持列配置、筛选、排序、分页、行内详情
 */

// 列定义（主键 + 配置）
const TC_COLUMNS = [
    // 问题唯一 ID：页面、会话、回执、下发详情里都用它指代同一个异常，
    // 默认展示，方便人直接念这个号来对齐。
    { key: 'pid',            label: '问题ID',    width: '80px',   sortable: true,  filterable: true,  filterType: 'text' },
    { key: 'source',         label: '来源',      width: '100px',  sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'type',           label: '类型',      width: '130px',  sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'object',         label: '目标/对象', width: '160px',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'occurrence_count', label: '发生次数', width: '70px',   sortable: true,  filterable: false, filterType: 'text' },
    { key: 'description',    label: '描述',      width: '300px',  sortable: false, filterable: false, filterType: 'text' },
    { key: 'verdict',        label: '经验判定',  width: '110px',  sortable: true,  filterable: true,  filterType: 'select' },
    // 定性趋向：AI 排查后"倾向于是/不是产品问题"，和「判定」是两回事，必须并排看，
    // 否则人会以为判定被改了。只有排查过的条目才有值，没排查的是空。
    { key: 'disposition',    label: '诊断结果',  width: '120px',  sortable: true,  filterable: true,  filterType: 'select' },
    // 状态：这条异常现在走到哪了。**只有这一列**。
    // 曾经并排放过「阶段 / 审核 / 闭环」三列，那是把同一个流程的三个内部
    // 快照同时摊给人看：同一条异常会同时显示"待审核 · 诊断后 / 待定夺 / 待处理"，
    // 三句话说的是同一件事，人第一眼就不知道看哪个。现在收成一个字段——
    // 后端 `item_action.deriveStage` 已经是"这条走到哪"的唯一口径，
    // 列表直接读它，翻成中文。
    { key: 'status',         label: '状态',      width: '150px',  sortable: true,  filterable: true,  filterType: 'select' },
    { key: 'uuid',           label: 'UUID',      width: '120px',  sortable: false, filterable: false, filterType: 'text' },
    { key: 'affected_targets', label: '影响对象', width: '160px',  sortable: false, filterable: false, filterType: 'text' },
    { key: 'match_percent',  label: '匹配度',    width: '70px',   sortable: true,  filterable: false, filterType: 'text' },
    { key: 'host',           label: '主机',      width: '120px',  sortable: true,  filterable: false, filterType: 'text' },
    { key: 'risk_level',     label: '风险等级',  width: '80px',   sortable: true,  filterable: false, filterType: 'select' }
];
// 默认展示的列（发生次数默认展示，UUID/影响对象/匹配度/主机/风险等级默认不展示）
// 定性趋向默认展示：这是新方案里人最需要先看的东西（是不是产品问题、审没审）。
const TC_COLUMNS_DEFAULT = ['pid', 'source', 'type', 'object', 'occurrence_count', 'description', 'verdict', 'disposition', 'status'];

let testclawDetailId = null;
let testclawDetailData = null;
let testclawDetailAnomalies = null;
let testclawDetailStats = null;
// 本结果的审核记录，按 anomaly_id 索引（列表列和详情弹窗都要用）
let testclawDetailReviews = {};
// 本结果的纠正记录，按 anomaly_id 索引（非待确认异常被人工推翻）
let testclawDetailCorrections = {};
// 下一步动作清单（后端出，前端不另抄一份，避免两边漂移）
let tcActionCatalog = null;
let testclawDetailSession = null;
// 结果表已改为服务端分页：当前页行 + 全量总数 + 全量汇总计数
let testclawDetailTotal = 0;
let testclawDetailSummary = null;
// 逐条审核/下发预览需要全量行时再按需加载，平时不占内存
let testclawDetailAllAnomalies = null;
let tcDetailFilterOptions = {};
// 与表格默认每页条数保持一致，首次加载和翻页用的是同一个值
const TC_DETAIL_PAGE_SIZE = 20;
// 重拉详情时表格状态（筛选/搜索/排序/页码）要接着用，否则每次操作都被打回第一页
let _tcRestoreState = null;
// 后端 SQL 能排序的列（与 Service/dfx_platform/testclaw.js 的 ANOMALY_SORT_SQL 一致）
const ANOMALY_SERVER_SORTABLE = {
    pid: true, source: true, type: true, verdict: true, disposition: true, status: true,
};

let tcSmartTable = null;
let _tcDetailModal = null;
let _tcCopyMap = {};
// 覆盖重跑成功后延迟刷新详情页的定时器。离开页面时必须清掉：destroy 会把
// testclawDetailId 置空，定时器再醒来就会去请求 /results/null（404）。
let tcRerunRefreshTimer = null;
// 表格里勾选待关闭的问题（存异常 id 字符串，跨分页保留）。
// 只存 id 不存行对象：重新拉数据后行对象全换了，id 才是稳定标识。
let tcSelectedProblems = new Set();
// 勾选模式：平时表格不显示复选框，点「批量关闭」后才进入。
// 避免日常浏览时满屏复选框，也避免人没注意就误点。
let tcBulkMode = false;

// 复制文本到剪贴板（兼容 HTTP 页面）
function copyTc(id) {
    const text = _tcCopyMap[id];
    if (!text) { showToast('无可复制内容', 'error'); return; }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) showToast('已复制到剪贴板', 'success');
    else showToast('复制失败，请重试', 'error');
}

// 初始化
function initTestclawDetailPage() {
    const pageParams = getPageParams('testclaw-detail');
    testclawDetailId = pageParams.id;
    if (!testclawDetailId) {
        const c = document.getElementById('tc-detail-groups');
        if (c) c.innerHTML = '<div class="empty" style="padding:40px;text-align:center"><dfx-state data-kind="empty" data-label="缺少记录ID参数"></dfx-state></div>';
        return;
    }
    closeAnomalyDetailModal();
    _tcCopyMap = {};
    loadTestclawDetailInfo();
}

function destroyTestclawDetailPage() {
    if (tcRerunRefreshTimer) {
        clearTimeout(tcRerunRefreshTimer);
        tcRerunRefreshTimer = null;
    }
    testclawDetailId = null;
    testclawDetailData = null;
    testclawDetailAnomalies = null;
    testclawDetailAllAnomalies = null;
    testclawDetailTotal = 0;
    testclawDetailSummary = null;
    tcDetailFilterOptions = {};
    _tcRestoreState = null;
    // 下次进来是新结果，筛选/页码必须从头开始；不置空会复用上一份表格状态
    tcSmartTable = null;
    testclawDetailStats = null;
    testclawDetailReviews = {};
    testclawDetailCorrections = {};
    testclawDetailSession = null;
    tcSelectedProblems = new Set();
    tcBulkMode = false;
    closeAnomalyDetailModal();
    // 参数小面板是独立挂在 body 上的浮层，不归详情弹窗管。
    // 离开页面时不收掉，它会盖在别的页面上吞点击，且下次打开还留着上次的文案。
    tcCancelParam();
    _tcCopyMap = {};
}

async function loadTestclawDetailInfo() {
    // 延迟刷新/旧定时器可能在页面销毁后才触发，此时没有记录 id，
    // 继续发请求只会打到 /results/null。
    if (!testclawDetailId) return;
    try {
        // 真分页：只取当前页；汇总计数/筛选选项由后端给。
        // 已有表格时按它当前的筛选/排序/页码取数，操作后重拉不会把人打回第一页。
        _tcRestoreState = tcTakeTableState();
        const state = _tcRestoreState || {};
        const qs = new URLSearchParams({
            page: String(state.page || 1),
            limit: String(state.limit || TC_DETAIL_PAGE_SIZE),
        });
        if (state.search) qs.set('search', state.search);
        if (state.sortColumn) {
            qs.set('sortColumn', state.sortColumn);
            qs.set('sortDirection', state.sortDirection || 'asc');
        }
        if (state.filters && Object.keys(state.filters).length) {
            qs.set('filters', JSON.stringify(state.filters));
        }
        const url = `${API_BASE}/api/testclaw/results/${testclawDetailId}?${qs.toString()}&t=${Date.now()}`;
        const response = await fetch(url);
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const result = await response.json();
        if (!result.data) { showToast('获取详情失败', 'error'); return; }

        testclawDetailData = result.data;
        testclawDetailAnomalies = result.anomalies || [];
        testclawDetailTotal = result.total || 0;
        testclawDetailSummary = testclawDetailData.summary || null;
        testclawDetailAllAnomalies = null;
        tcDetailFilterOptions = testclawDetailData.filter_options || {};
        testclawDetailStats = testclawDetailData.stats || {
            total: testclawDetailTotal,
            known_non_bug: 0, suspected_bug: 0, known_bug: 0, pending: 0, actionable_count: 0,
            by_verdict: tcCountVerdicts(testclawDetailAnomalies),
        };
        testclawDetailReviews = {};
        testclawDetailCorrections = {};

        renderTestclawHeader();
        renderTestclawDetailSummary();
        renderEnvContext();
        renderCscRawContent();
        renderErrorMsg();

        // 审核记录单独拉：异常本身是主体，审核只是附加信息，拉不到也要能看图。
        // 拉到后补进数据再重渲染一次（列里要显示审核状态）。
        await tcLoadReviews();
        await tcLoadCorrections();
        // 动作词表决定哪些行显示「纠正」，必须在渲染表格前拿到
        await tcLoadActionCatalog();
        await tcLoadLastBatch();
        renderTcSmartTable();
        tcRefreshReviewBar();
        tcOpenBatchFromUrl();
    } catch (error) {
        console.error('[AI] 加载详情失败:', error);
        showToast('加载详情失败: ' + error.message, 'error');
    }
}

// 解析 raw_data
function parseRaw(raw) {
    if (!raw) return {};
    if (typeof raw === 'string') {
        try { return JSON.parse(raw); } catch { return {}; }
    }
    return raw;
}

// 从 anomaly 提取类型（新格式 type 在 raw_data 内部）
function getAnomalyType(a) {
    if (a.type) return a.type;
    const raw = parseRaw(a.raw_data);
    const innerRaw = raw.raw_log || raw.raw_alert || raw.raw_check || raw;
    const src = a.source || '';
    // SCP 的 /ulogs 没有 type：操作名在 action，对象类型在 object_type；ACG 控制台日志用 api_type
    if (src === '操作日志') return innerRaw.type || innerRaw.otype || innerRaw.alert_type
        || innerRaw.action || innerRaw.api_type || innerRaw.object_type || '';
    if (src === '前台告警') return innerRaw.type || innerRaw.alert_type || innerRaw.object_type || '';
    if (src === '专项检查') return innerRaw['名称'] || innerRaw.name || '';
    return '';
}

// 从 anomaly 提取描述（新格式 description 在 raw_data 内部）
function getAnomalyDesc(a) {
    if (a.description) return a.description;
    const raw = parseRaw(a.raw_data);
    return (raw.all_descriptions || [])[0] || raw.description || '';
}

// 专项检查的 description 是每个失败节点整段输出的拼接（生产上有 1 万字符），
// 直接当标题/列表摘要没人看得下去。统一生成一行人能读的短句。
function tcAnomalyBrief(a, maxLen) {
    const limit = maxLen || 120;
    const raw = parseRaw(a.raw_data);
    if ((a.source || '') === '专项检查') {
        const ck = raw.raw_check || raw;
        const name = ck['名称'] || getAnomalyType(a) || '专项检查';
        const nodes = Array.isArray(ck.nodes) ? ck.nodes : [];
        const failed = nodes.filter(n => n && n.passed === false).length;
        const hasSeq = ck['序号'] !== undefined && ck['序号'] !== null && ck['序号'] !== '';
        const stat = nodes.length ? ` · ${failed}/${nodes.length} 节点未通过` : '';
        return `${hasSeq ? `#${ck['序号']} ` : ''}${name}${stat}`.slice(0, limit);
    }
    const text = String(getAnomalyDesc(a) || '').replace(/\s+/g, ' ').trim();
    return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

// 数组/对象/标量统一转成一行人能读的文本（数组用 / 分隔，对象用「键 值」）
function tcFactText(v) {
    if (Array.isArray(v)) return v.filter(x => x !== null && x !== undefined && x !== '').join(' / ');
    if (v && typeof v === 'object') {
        return Object.entries(v)
            .map(([k, x]) => `${k} ${typeof x === 'string' ? x : JSON.stringify(x)}`)
            .join('；');
    }
    return v === null || v === undefined ? '' : String(v);
}

// 节点输出第一行作为摘要；空输出也要区分“通过”和“没回内容”
function tcNodeFirstLine(n) {
    const text = String((n && (n.error || n.output)) || '').trim();
    if (!text) return n && n.passed === false ? '无输出' : '通过';
    const line = text.split(/\r?\n/).map(s => s.trim()).find(Boolean) || '';
    return line.length > 140 ? `${line.slice(0, 140)}…` : line;
}

// 专项检查的摘要卡：结果、规模、关键事实、逐节点折叠输出。
// 详细字段和完整命令放到折叠区，不默认铺一屏。
function tcRenderCheckSummary(a, raw) {
    const ck = raw.raw_check || raw;
    const nodes = Array.isArray(ck.nodes) ? ck.nodes : [];
    const failed = nodes.filter(n => n && n.passed === false).length;
    const stateBad = ck.all_passed === false || raw.status_text === '失败' || failed > 0;
    const when = raw.time_range || {};
    const meta = [];
    if (nodes.length) meta.push(`${failed}/${nodes.length} 节点未通过`);
    if (Number(raw.occurrence_count) > 1) meta.push(`发生 ${raw.occurrence_count} 次`);
    if (when.first || when.last) {
        const fmt = t => String(t || '').replace(/^\d{4}-/, '');
        meta.push(fmt(when.first) === fmt(when.last) ? fmt(when.first) : `${fmt(when.first)} → ${fmt(when.last)}`);
    } else if (ck.check_time) {
        meta.push(String(ck.check_time));
    }
    const facts = [
        ['环境类型', ck['环境类型']],
        ['测试类型', ck['测试类型']],
        ['工具依赖', ck['工具依赖']],
        ['通过条件', ck['通过条件']],
    ].map(([k, v]) => [k, tcFactText(v)]).filter(([, v]) => v);

    const nodeHtml = nodes.map(n => {
        const ip = escHtml(n && n.node ? n.node : '-');
        if (!n || n.passed !== false) {
            return `<div class="tc-node-ok">✅ ${ip} 通过</div>`;
        }
        return `<details class="tc-node">
            <summary><span class="tc-node-state">❌</span><span class="tc-node-ip">${ip}</span>
            <span class="tc-node-excerpt">${escHtml(tcNodeFirstLine(n))}</span>
            <span class="tc-node-more">展开</span></summary>
            <pre>${escHtml(String(n.error || n.output || '无输出'))}</pre>
        </details>`;
    }).join('');

    const cmd = String(ck['执行指令'] || '').trim();
    // 老记录可能没有 nodes，只有一段拼接后的描述；别把它静默丢掉。
    const desc = nodes.length ? '' : String(a.description || '').trim();
    const seq = ck['序号'] !== undefined && ck['序号'] !== null && ck['序号'] !== '';
    return `<div class="tc-check-summary">
        <div class="tc-check-head">
            <span class="tc-check-state ${stateBad ? 'is-bad' : 'is-ok'}">${stateBad ? '失败' : '通过'}</span>
            <span class="tc-check-name">${escHtml(ck['名称'] || '专项检查')}</span>
            ${seq ? `<span class="tc-check-seq">#${escHtml(String(ck['序号']))}</span>` : ''}
        </div>
        ${meta.length ? `<div class="tc-check-meta">${escHtml(meta.join(' · '))}</div>` : ''}
        ${facts.length ? `<div class="tc-check-facts">${facts.map(([k, v]) =>
            `<span><i>${escHtml(k)}</i> ${escHtml(v)}</span>`).join('')}</div>` : ''}
        ${nodeHtml ? `<div class="tc-check-nodes">
            <div class="tc-check-nodes-h">节点（${nodes.length}）</div>${nodeHtml}
        </div>` : ''}
        ${cmd ? `<details class="tc-check-cmd"><summary>检查命令</summary><pre>${escHtml(cmd)}</pre></details>` : ''}
        ${desc ? `<details class="tc-check-cmd"><summary>异常描述（${desc.length} 字）</summary><pre>${escHtml(desc)}</pre></details>` : ''}
    </div>`;
}

// 获取去重后的类型列表
function getUniqueTypes() {
    return [...new Set(testclawDetailAnomalies.map(a => getAnomalyType(a)))].filter(Boolean).sort();
}

// 数组/对象/标量统一转成一行人能读的文本（数组用 / 分隔，对象用「键 值」）

// 节点输出第一行作为摘要；空输出也要区分“通过”和“没回内容”

// 专项检查的摘要卡：结果、规模、关键事实、逐节点折叠输出。
// 详细字段和完整命令放到折叠区，不默认铺一屏。


// 渲染页头
function renderTestclawHeader() {
    const d = testclawDetailData;
    const raw = d.raw_report ? (typeof d.raw_report === 'string' ? JSON.parse(d.raw_report) : d.raw_report) : {};
    const ctx = raw.env_context || {};

    document.getElementById('tc-detail-id').textContent = `ID: ${d.id}`;
    document.getElementById('tc-detail-env').textContent = ctx.env_name || d.env_name || '-';

    const statusMap = {
        'completed': { text: '已完成', color: 'var(--g)', bg: 'rgba(16,185,129,.14)' },
        'running': { text: '进行中', color: 'var(--y)', bg: 'rgba(245,158,11,.14)' },
        'failed': { text: '失败', color: 'var(--r)', bg: 'rgba(239,68,68,.14)' },
        // 审核下发后由平台置上的状态：这批正在执行机手里处理
        'ai_processing': { text: 'AI 处理中', color: 'var(--c)', bg: 'rgba(0,212,255,.14)' },
    };
    let st = d.env_status;
    try {
        const tx = ctx.test_execution_time || {};
        const endTime = tx.end_time || tx.execution_end;
        const startTime = tx.execution_start || tx.start_time;
        // 审核批次状态优先：报告自身的执行时间推不出"AI 在处理审核结果"这件事，
        // 用推导值覆盖会让刚下发的环境立刻显示回"已完成"。
        if (st === 'ai_processing') { /* 保持平台状态 */ }
        else if (endTime) st = 'completed';
        else if (startTime) st = 'running';
        else if (d.report_time || d.stats?.total > 0) st = 'completed';
    } catch (_) {}
    const si = statusMap[st] || { text: st, color: 'var(--t2)', bg: 'var(--surface-2)' };
    const statusEl = document.getElementById('tc-detail-status');
    statusEl.textContent = si.text;
    statusEl.style.color = si.color;
    statusEl.style.background = si.bg;

    const confirmBtn = document.getElementById('tc-confirm-btn');
    if (confirmBtn) {
        if (d.confirm_status === 'confirmed') {
            confirmBtn.style.display = 'none';
        } else {
            confirmBtn.style.display = 'inline-block';
            confirmBtn.onclick = confirmTestclawDetail;
        }
    }
}

// 后端没返回 stats 时的兜底，规则与 testclaw.js 的 computeVerdictStats 一致
function tcCountVerdicts(anomalies) {
    const out = {
        suspected_bug: 0, pending: 0, known_bug: 0, known_non_bug: 0, manual_processing: 0,
    };
    (anomalies || []).forEach(a => {
        if (!a) return;
        const v = a.verdict || '';
        if (v === 'suspected_bug') out.suspected_bug += 1;
        else if (v === 'known_bug') out.known_bug += 1;
        else if (v === 'known_non_bug') out.known_non_bug += 1;
        else if (v === 'manual_processing') out.manual_processing += 1;
        else out.pending += 1;
    });
    return out;
}

// 节点最多展示 3 个，再多只报总数——整行写 10 个 IP 会把环境行撑成两行
function tcFormatNodes(nodes) {
    if (!Array.isArray(nodes) || !nodes.length) return '';
    const shown = nodes.slice(0, 3).join('、');
    return nodes.length > 3 ? `${shown} 等 ${nodes.length} 个` : shown;
}

function tcFormatVersion(d, ctx) {
    // 真实报告写 ctx.version；早期/mock 数据放在 ctx.product_version，
    // 两个都兜住，否则版本列在有数据的记录上显示成空。
    return d.product_version || ctx.version || ctx.product_version || '';
}

// 首屏横向空间有限：时间压成「MM-DD HH:mm」；构建号保留到秒但去掉年份，
// 完整值放在 title 里
function tcFmtShortTime(v) {
    if (!v) return '';
    const d = new Date(String(v).replace(' ', 'T'));
    if (isNaN(d.getTime())) return String(v);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function tcFmtBuildTime(v) {
    if (!v) return '';
    const d = new Date(String(v).replace(' ', 'T'));
    if (isNaN(d.getTime())) return String(v);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function tcSuiteRunningText(tr) {
    if (!tr || typeof tr !== 'object') return '';
    return (tr.vstone_running || tr.vstone_runc_running) ? '运行中' : '未运行';
}

// 渲染总览：分布条 + 图例 + 环境行。
// 总览按经验判定（verdict）分桶，五类互斥、和等于总数；manual_processing
// 原先漏在四个桶外，是"总数和各项对不上"的根因。表格里的「诊断结果」是
// 另一个维度（disposition），不在总览里混用。
function renderTestclawDetailSummary() {
    const s = testclawDetailStats || {};
    const d = testclawDetailData || {};
    const raw = d.raw_report ? (typeof d.raw_report === 'string' ? JSON.parse(d.raw_report) : d.raw_report) : {};
    const ctx = raw.env_context || {};

    const bv = s.by_verdict || {};
    // 配色与表格「经验判定」列一致：疑似BUG 红、待确认 黄、已知BUG 蓝、
    // 已知非BUG 绿、待人工处理 淡紫
    const buckets = [
        { key: 'suspected_bug', label: '疑似BUG', cls: 'r', n: bv.suspected_bug || 0 },
        { key: 'pending', label: '待确认', cls: 'y', n: bv.pending || 0 },
        { key: 'manual_processing', label: '待人工处理', cls: 'pl', n: bv.manual_processing || 0 },
        { key: 'known_bug', label: '已知BUG', cls: 'b', n: bv.known_bug || 0 },
        { key: 'known_non_bug', label: '已知非BUG', cls: 'g', n: bv.known_non_bug || 0 },
    ];

    const total = s.total || 0;
    document.getElementById('tc-summary-total').textContent = total;

    // 分布条只画非零段；全零时留一条空槽，避免整行塌掉
    const bar = document.getElementById('tc-summary-bar');
    if (bar) {
        const segs = buckets.filter(b => b.n > 0)
            .map(b => `<span class="${b.cls}" style="flex:${b.n}"></span>`);
        bar.innerHTML = segs.join('');
    }

    const legend = document.getElementById('tc-summary-legend');
    if (legend) {
        const dotColor = {
            r: 'var(--r)', y: 'var(--y)', b: 'var(--b)',
            g: 'var(--g)', pl: 'var(--pl)',
        };
        legend.innerHTML = buckets.map(b => `
            <span class="tc-ov-leg">
                <span class="dot" style="background:${dotColor[b.cls] || 'var(--bd)'}"></span>
                ${escHtml(b.label)}<b>${b.n}</b>
            </span>`).join('');
    }

    // 环境行：左对齐、自然宽度、固定顺序。条件字段（测试套）有则出现，
    // 缺项直接不渲染，不参与栅格，因此不会在行中间留洞。
    const kv = [];
    const add = (label, value, opts) => {
        if (value === null || value === undefined || value === '') return;
        kv.push({ label, value: String(value), title: (opts && opts.title) || '' });
    };
    // 环境名在页面副标题已有，首屏不再重复，把横向空间留给真正不同的字段
    add('环境类型', ctx.env_type);
    add('集群', d.cluster_ip || ctx.cluster_ip);
    add('节点', tcFormatNodes(ctx.nodes), { title: (ctx.nodes || []).join('、') });
    add('版本', tcFormatVersion(d, ctx));
    add('构建', tcFmtBuildTime(ctx.build), { title: ctx.build });
    const tkStart = tcFmtShortTime(ctx.check_time_start);
    const tkEnd = tcFmtShortTime(ctx.check_time_end);
    add('检查', tkStart && tkEnd ? `${tkStart} ~ ${tkEnd}` : (tkStart || tkEnd));
    add('报告', tcFmtShortTime(d.report_time));

    // 测试套：类型和运行状态合成一个原子单位，避免出现"有类型没状态"的半截字段
    const tr = ctx.test_suite_running || {};
    const suiteParts = [];
    if (ctx.test_suite_type) suiteParts.push(ctx.test_suite_type);
    const runText = tcSuiteRunningText(tr);
    if (runText) suiteParts.push(runText);
    if (suiteParts.length) add('测试套', suiteParts.join(' · '), { title: tr.details || '' });

    const meta = document.getElementById('tc-info-meta');
    if (meta) {
        meta.innerHTML = kv.map((f, i) => `
            ${i ? '<span class="tc-ov-dot">·</span>' : ''}
            <span class="tc-ov-kv"${f.title ? ` title="${escHtml(f.title)}"` : ''}>
                <span>${escHtml(f.label)}</span>
                <em>${escHtml(f.value)}</em>
            </span>`).join('');
    }

    const statusEl = document.getElementById('tc-summary-confirm');
    if (statusEl) {
        const confirmed = d.confirm_status === 'confirmed';
        statusEl.textContent = confirmed ? '✓ 已确认' : '○ 待确认';
        statusEl.style.color = confirmed ? 'var(--g)' : 'var(--y)';
    }
}

// 环境详情默认收起：低频排查信息，展开后四列键值，长度变化不影响首屏
let tcEnvDetailsOpen = false;
function tcToggleEnvDetails() {
    tcEnvDetailsOpen = !tcEnvDetailsOpen;
    const panel = document.getElementById('tc-env-context-panel');
    const btn = document.getElementById('tc-env-toggle');
    if (panel) panel.style.display = tcEnvDetailsOpen ? 'grid' : 'none';
    if (btn) btn.textContent = tcEnvDetailsOpen ? '环境详情 ⌃' : '环境详情 ⌄';
}

// 渲染环境上下文信息
function renderEnvContext() {
    const panel = document.getElementById('tc-env-context-panel');
    if (!panel) return;
    const d = testclawDetailData;
    const raw = d.raw_report ? (typeof d.raw_report === 'string' ? JSON.parse(d.raw_report) : d.raw_report) : {};
    const ctx = raw.env_context || d.env_context || {};
    if (typeof ctx === 'string') { try { ctx = JSON.parse(ctx); } catch { return; } }
    if (!ctx || Object.keys(ctx).length === 0) { panel.style.display = 'none'; return; }

    const fields = [];
    const add = (label, value) => {
        if (value === null || value === undefined || value === '') return;
        fields.push({ label, value });
    };

    // 只认白名单。env_context 里带 ssh_password / frontend_password /
    // sftp_config 等明文凭据，任何"整块透传"都会把它们送到前端。
    add('环境类型', ctx.env_type);
    add('集群IP', d.cluster_ip || ctx.cluster_ip);
    add('初始IP', ctx.init_ip);
    add('主节点IP', ctx.master_ip);
    add('节点', ctx.nodes?.join('、'));
    add('版本', tcFormatVersion(d, ctx));
    add('构建', ctx.build);
    add('用例类型', ctx.test_suite_type);
    // 注：构建号首屏已展示，这里保留完整原值（含年份）供复制
    const tr = ctx.test_suite_running || {};
    const runText = tcSuiteRunningText(tr);
    if (runText) add('测试套', tr.details ? `${runText}（${tr.details.trim()}）` : runText);
    if (ctx.check_time_start || ctx.check_time_end) {
        add('检查时段', `${ctx.check_time_start || ''} ~ ${ctx.check_time_end || ''}`.trim());
    }
    const te = ctx.test_execution_time || {};
    if (te.execution_start || te.execution_end) {
        add('用例执行时段', `${te.execution_start || ''} ~ ${te.execution_end || ''}`.trim());
    }
    add('检查完整度', ctx.check_completeness);
    add('环境状态', ctx.status);

    const toggle = document.getElementById('tc-env-toggle');
    if (fields.length === 0) {
        panel.style.display = 'none';
        if (toggle) toggle.style.display = 'none';
        return;
    }
    if (toggle) toggle.style.display = '';

    // 默认收起；用户展开过就保持展开，刷新详情不打断阅读
    panel.style.display = tcEnvDetailsOpen ? 'grid' : 'none';
    panel.innerHTML = fields.map(f => {
        const valStr = typeof f.value === 'object' ? JSON.stringify(f.value) : String(f.value);
        // 60 是"这行两列放不下"的经验阈值：IP 列表、时间戳都在 40 字内，
        // 超过就是带换行/多行的长文本（如命令报错），让它独占一行更好读。
        const wide = valStr.length > 60 || valStr.includes('\n');
        return `<div class="tc-env-row${wide ? ' tc-env-wide' : ''}">
            <span class="tc-env-k">${escHtml(f.label)}</span>
            <span class="tc-env-v" title="${escHtml(valStr)}">${escHtml(valStr)}</span>
        </div>`;
    }).join('');
}

// 渲染 CSC 定时巡检原始输出（csc_raw_content）
// 该字段由后端 runSingleCSCInspection 在 csc.chat() 跑完（成功或超时）后写入，
// 与 raw_report（AI 推送上报的正式报告）语义分离，用于排查定时巡检执行过程。
// 仅在失败/超时（env_status=failed/unknown 等非成功状态）时展示；
// 成功（completed/running）时隐藏 —— 成功场景已有 AI 推送的 raw_report 可看，
// csc 原始输出对用户无排查价值。
function renderCscRawContent() {
    const panel = document.getElementById('tc-csc-raw-panel');
    if (!panel) return;
    const d = testclawDetailData;
    const raw = (d && d.csc_raw_content) || '';
    if (!raw) { panel.style.display = 'none'; panel.innerHTML = ''; return; }

    // 成功/进行中状态：不展示 csc 原始输出
    const status = (d.env_status || '').toLowerCase();
    if (status === 'completed' || status === 'running') {
        panel.style.display = 'none';
        panel.innerHTML = '';
        return;
    }

    const rawStr = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
    const charCount = rawStr.length;
    const PREVIEW_LEN = 600;
    const isLong = charCount > PREVIEW_LEN;

    const escapedFull = escHtml(rawStr);
    const id = 'tc-csc-raw-pre';

    panel.style.display = 'block';
    panel.innerHTML = `<div class="control-panel" style="padding:14px 20px">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:10px">
            <span style="font-size:15px;color:var(--c);font-weight:600">🧾 CSC 定时巡检原始输出</span>
            <span style="font-size:12px;color:var(--t2)">${charCount} 字符</span>
            ${isLong ? `<button id="tc-csc-raw-toggle" style="margin-left:auto;font-size:12px;padding:2px 8px;border:1px solid var(--border);border-radius:4px;background:var(--surface-2);color:var(--t);cursor:pointer">展开全部</button>` : ''}
        </div>
        <pre id="${id}" style="margin:0;padding:10px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;max-height:${isLong ? '240px' : '400px'};overflow:auto;font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-all;color:var(--t)">${isLong ? escHtml(rawStr.slice(0, PREVIEW_LEN)) + '...' : escapedFull}</pre>
    </div>`;

    if (isLong) {
        const btn = document.getElementById('tc-csc-raw-toggle');
        const pre = document.getElementById(id);
        let expanded = false;
        btn.onclick = () => {
            expanded = !expanded;
            if (expanded) {
                pre.innerHTML = escapedFull;
                pre.style.maxHeight = '600px';
                btn.textContent = '收起';
            } else {
                pre.innerHTML = escHtml(rawStr.slice(0, PREVIEW_LEN)) + '...';
                pre.style.maxHeight = '240px';
                btn.textContent = '展开全部';
            }
        };
    }
}

// 失败/超时错误详情：CSC/OpenClaw 调用失败时由后端 PATCH status=failed 同时写入 error_msg
// 仅 failed 状态展示；timeout（pending→4h 自动标记）按用户决定暂不展示自动文案
function renderErrorMsg() {
    const panel = document.getElementById('tc-error-msg-panel');
    if (!panel) return;
    const d = testclawDetailData;
    const msg = (d && d.error_msg) || '';
    if (!msg) { panel.style.display = 'none'; panel.innerHTML = ''; return; }

    const status = (d.env_status || '').toLowerCase();
    if (status !== 'failed') {
        panel.style.display = 'none';
        panel.innerHTML = '';
        return;
    }

    panel.style.display = 'block';
    panel.innerHTML = `<div class="control-panel" style="padding:14px 20px;border-left:3px solid var(--r)">
        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
            <span style="font-size:15px;color:var(--r);font-weight:600">⚠️ 失败原因</span>
        </div>
        <pre style="margin:0;padding:10px;background:var(--surface-2);border:1px solid var(--border);border-radius:6px;max-height:240px;overflow:auto;font-size:12px;line-height:1.5;white-space:pre-wrap;word-break:break-all;color:var(--r)">${escHtml(msg)}</pre>
    </div>`;
}

// 关键词高亮
function highlight(text, keyword) {
    if (!keyword || !text) return escHtml(text || '');
    const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(${escaped})`, 'gi');
    return escHtml(text).replace(re, '<mark style="background:rgba(234,179,8,0.3);color:var(--y);border-radius:2px;padding:0 1px">$1</mark>');
}

// ==================== SmartTable 渲染 ====================

/**
 * 哪些行能勾选「批量关闭」。
 *
 * 判据和阶段本身一致：只有还在等人处理的阶段才允许关。已闭环 / 无需处理
 * 没有待办可关；待下发 / AI 处理中的条目执行机那边已经有活了，人在平台上
 * 关掉会造成"平台说关了、执行机还在跑"的竞态，等回执后再处理更安全。
 */
const TC_BULK_CLOSE_STAGES = [
    'review_pending_undiagnosed', 'review_pending_diagnosed',
    'supplement', 'approve_pending', 'reject_fixing',
];

function tcCanBulkClose(row) {
    if (!row) return false;
    const stage = (row.item && row.item.stage) || '';
    // 待人工处理（no_review + manual_processing）是唯一能直接收口的无需处理项，
    // 与后端 closeMany 的放行条件保持一致；普通 no_review 仍然不能批量关。
    const manualDone = stage === 'no_review' && row.verdict === 'manual_processing';
    if (!TC_BULK_CLOSE_STAGES.includes(stage) && !manualDone) return false;
    const rv = tcReviewOf(row.id);
    // 审核行正在处理也算有活在执行机那边
    if (rv && rv.processing_state === 'processing') return false;
    return true;
}

/** 数据换了以后清掉已不可关闭的勾选，避免按钮数字和实际不符 */
function tcPruneSelection() {
    if (!tcSelectedProblems.size) return;
    const source = tcRows();
    const seen = new Set(source.map(a => String(a.id)));
    const ok = new Set(source.filter(tcCanBulkClose).map(a => String(a.id)));
    for (const id of [...tcSelectedProblems]) {
        // 不在本轮可见数据里的（别的页）不能判死：勾选本来就跨页保留，
        // 真正关闭时后端逐条校验
        if (!seen.has(id)) continue;
        if (!ok.has(id)) tcSelectedProblems.delete(id);
    }
}

/** 当前页里可关闭的行（表头全选只作用于这些） */
function tcPageClosableRows() {
    if (!tcSmartTable) return [];
    // serverSide 下 _data 已经是当前页；再按页码切会切空
    const pageRows = tcSmartTable.serverSide
        ? (tcSmartTable._data || [])
        : tcSmartTable.getFilteredData().slice(
            (tcSmartTable.currentPage - 1) * tcSmartTable.pageSize,
            tcSmartTable.currentPage * tcSmartTable.pageSize);
    return pageRows.filter(tcCanBulkClose);
}

/**
 * 把表头全选框的状态和当前页勾选同步。
 *
 * 不重建 DOM 的时候（行勾选、翻页）也必须调：否则全选框会一直显示"未选中"，
 * 用户想"取消全选"时点它反而又触发一次全选。
 */
function tcSyncHeaderCheckbox() {
    const box = document.querySelector('#tc-detail-groups input.st-checkbox-header');
    if (!box) return;
    const rows = tcPageClosableRows();
    const selected = rows.filter(r => tcSelectedProblems.has(String(r.id))).length;
    box.checked = rows.length > 0 && selected === rows.length;
    box.indeterminate = selected > 0 && selected < rows.length;
}

/** 行复选框点击（事件委托到表格容器，重绘后不需要重新绑定） */
function tcOnProblemCheckChange(e) {
    const cb = e.target && e.target.closest
        ? e.target.closest('input.st-checkbox[data-pid]')
        : null;
    if (!cb) return;
    if (cb.checked) tcSelectedProblems.add(String(cb.dataset.pid));
    else tcSelectedProblems.delete(String(cb.dataset.pid));
    tcSyncHeaderCheckbox();
    tcRefreshReviewBar();
}

/** 表头全选框：只作用于**当前页**可关闭的行（跨页全选会让人误删看不见的条目） */
function tcTogglePageSelection(checked) {
    if (!tcSmartTable) return;
    tcPageClosableRows().forEach(row => {
        const id = String(row.id);
        if (checked) tcSelectedProblems.add(id);
        else tcSelectedProblems.delete(id);
    });
    // 重组 DOM 让复选框显示新状态；勾选表本身不持久化
    tcSmartTable.render();
    tcRefreshReviewBar();
}

/**
 * 逐条审核 / 下发预览 / 全量搜索要用到**当前页以外**的行。
 * 平时表格只有当前页，这些动作会先 tcEnsureAllAnomalies() 再读这里。
 */
function tcRows() {
    return testclawDetailAllAnomalies || testclawDetailAnomalies || [];
}

/** 按 id 取异常：跨页的弹窗、待审列表都靠它，不能只看当前页 */
function tcFindAnomaly(anomalyId) {
    return tcRows().find(a => String(a.id) === String(anomalyId)) || null;
}

/** 还有没有能「批量关闭」的条目（跨页口径，用后端的全局汇总） */
function tcHasClosableRows() {
    if (testclawDetailSummary) return testclawDetailSummary.pending > 0;
    return (testclawDetailAnomalies || []).some(tcCanBulkClose);
}

/** 记下表格当前状态，重拉数据时接着用 */
function tcTakeTableState() {
    if (!tcSmartTable) return null;
    return {
        page: tcSmartTable.currentPage || 1,
        limit: tcSmartTable.pageSize || TC_DETAIL_PAGE_SIZE,
        search: tcSmartTable.textSearch || '',
        sortColumn: tcSmartTable.sortColumn || '',
        sortDirection: tcSmartTable.sortDirection || '',
        filters: JSON.parse(JSON.stringify(tcSmartTable.columnFilters || {})),
    };
}

/** SmartTable serverSide：按页/筛选/排序取当前页异常 */
async function tcLoadAnomalyPage(params) {
    const qs = new URLSearchParams({
        page: String(params.page || 1),
        limit: String(params.limit || TC_DETAIL_PAGE_SIZE),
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
        const resp = await fetch(
            `${API_BASE}/api/testclaw/results/${testclawDetailId}?${qs.toString()}`);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        const result = await resp.json();
        testclawDetailData = result.data || testclawDetailData;
        testclawDetailAnomalies = result.anomalies || [];
        testclawDetailTotal = result.total || 0;
        testclawDetailSummary = (result.data && result.data.summary) || testclawDetailSummary;
        tcDetailFilterOptions = (result.data && result.data.filter_options) || tcDetailFilterOptions;
        tcPruneSelection();
        tcRefreshReviewBar();
        return { data: testclawDetailAnomalies, total: testclawDetailTotal };
    } catch (e) {
        showToast('加载运维结果失败：' + e.message, 'error');
        testclawDetailAnomalies = [];
        return { data: [], total: 0 };
    }
}

/** 逐条审核/下发预览需要全量行时按需加载（表格平时只有当前页） */
let _tcAllPromise = null;
async function tcEnsureAllAnomalies() {
    if (testclawDetailAllAnomalies) return testclawDetailAllAnomalies;
    // 两个入口几乎同时点（审核/下发）时只发一次请求
    if (_tcAllPromise) return _tcAllPromise;
    _tcAllPromise = (async () => {
        try {
            const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}?t=${Date.now()}`);
            if (!resp.ok) throw new Error('HTTP ' + resp.status);
            const result = await resp.json();
            testclawDetailAllAnomalies = result.anomalies || [];
            return testclawDetailAllAnomalies;
        } catch (e) {
            showToast('加载全部问题失败：' + e.message, 'error');
            return null;
        }
    })();
    try {
        return await _tcAllPromise;
    } finally {
        _tcAllPromise = null;
    }
}

function renderTcSmartTable() {
    const container = document.getElementById('tc-detail-groups');
    if (!container) return;

    if (!testclawDetailAnomalies) testclawDetailAnomalies = [];
    tcPruneSelection();

    const verdictLabels = {
        'known_non_bug': '✅ 已知非BUG', 'suspected_bug': '🟠 疑似BUG',
        'known_bug': '🔴 已知BUG', 'pending': '🟡 待确认'
    };
    const riskLabels = { 0: '无', 1: '低', 2: '中', 3: '高', 4: '严重' };

    // Helper to extract raw values for filtering/sorting
    function getRowValue(row, key) {
        const raw = parseRaw(row.raw_data);
        const innerRaw = raw.raw_log || raw.raw_alert || raw.raw_check || raw;
        switch (key) {
            case 'pid': return String(row.id ?? row.anomaly_id ?? '');
            case 'source': return row.source || '';
            case 'type': return getAnomalyType(row) || '';
            case 'object':
                return innerRaw.target || innerRaw.object_name || innerRaw.object_id || innerRaw.vm ||
                    raw.target || raw.object_name || (raw.affected_targets || [])[0] || '';
            case 'occurrence_count': return raw.occurrence_count || 0;
            case 'description': return getAnomalyDesc(row) || '';
            case 'verdict': return row.verdict || '';
            case 'disposition': return row.disposition || '';
            // 筛选器按人看到的文字匹配，所以 getValue 必须和单元格一致，
            // 不能返回 stage 枚举（那会和 TC_STATUS_LABELS 的 key 对不上）
            case 'status': return tcStatusText(row) || '';
            case 'uuid': return raw.uuid || '';
            case 'affected_targets': return (raw.affected_targets || []).join(', ');
            case 'match_percent': return (row.match_result || raw.match_result || {}).match_percent || 0;
            case 'host': return innerRaw.host || innerRaw.hostname || raw.host || raw.hostname || '';
            case 'risk_level': return innerRaw.risk_level ?? raw.risk_level ?? -1;
            default: return row[key] ?? '';
        }
    }

    // Enhance data with flattened column values so SmartTable text search works on nested fields
    const enhancedData = testclawDetailAnomalies.map(a => {
        const flat = Object.assign({}, a);
        TC_COLUMNS.forEach(col => {
            if (flat[col.key] === undefined || flat[col.key] === null || flat[col.key] === '') {
                flat[col.key] = getRowValue(a, col.key);
            }
        });
        return flat;
    });

    // 重拉同一结果时复用表格实例：分页/筛选/排序状态都在实例上，
    // 每拉一次重建会把用户正在看的页打回第一页。
    if (tcSmartTable) {
        tcSmartTable._data = enhancedData;
        tcSmartTable._serverTotal = testclawDetailTotal;
        tcSmartTable.showCheckboxColumn = tcBulkMode;
        tcApplyRestoreState(tcSmartTable);
        if (tcBulkMode) tcSmartTable.showIndex = true;
        tcSmartTable.render();
        return;
    }

    tcSmartTable = new SmartTable({
        containerId: 'tc-detail-groups',
        columns: TC_COLUMNS.map(col => ({
            key: col.key,
            label: col.label,
            width: col.width,
            // 只有后端能排序的列才给排序箭头：对象/次数/匹配度/主机/风险等级
            // 是从 raw_data 里现算的，SQL 排不了，给了箭头点了也不会变
            sortable: !!col.sortable && !!ANOMALY_SERVER_SORTABLE[col.key],
            filterable: col.filterable,
            filterType: col.filterType || 'select',
            getValue: (row) => getRowValue(row, col.key),
            // 真分页下表格手里只有当前页，选项必须用后端给的全局候选值
            getOptions: col.filterable && (col.filterType || 'select') !== 'text'
                ? () => (tcDetailFilterOptions[col.key] || []).slice()
                : undefined,
            filterLabels: col.key === 'verdict' ? verdictLabels
                : col.key === 'risk_level' ? riskLabels
                : col.key === 'disposition' ? TC_DISPOSITION_LABELS
                : col.key === 'status' ? TC_STATUS_LABELS
                : undefined
        })),
        data: enhancedData,
        // 分页、排序、筛选全部下推后端，前端只渲染当前页
        serverSide: true,
        onPageChange: tcLoadAnomalyPage,
        // 必须与 pageSizeOptions 中的值对应：原来写死 10 且未给选项，
        // 下拉框用默认选项 [20,50,100,200]，显示 20，实际却按 10 切片，
        // 页脚出现「显示 1-10 条」而下拉写着 20 条/页。
        pageSize: TC_DETAIL_PAGE_SIZE,
        pageSizeOptions: [20, 50, 100, 200, 500],
        // 表格自身内部滚动（表头吸顶、分页贴底），外层只给高度，
        // 否则 page-container + 包裹层 + 表格三层各有一条滚动条
        fillContainer: true,
        // 数据少时按内容高度收住，避免表格框一直伸到页面底部留一大片空白
        fitContent: true,
        defaultVisibleColumns: TC_COLUMNS_DEFAULT,
        // key 加了 v3：v2 里没有「问题ID」列，沿用旧设置会让人看不到新列；
        // v3 重新按默认列初始化一次（之后用户自己的勾选照常保存）。
        storageKey: 'tc_visible_columns_v3',
        showIndex: true,
        // 行唯一键：下发详情里的「定位」按它找 <tr data-row-key="<问题ID>">
        rowKey: 'pid',
        // 勾选待关闭的问题：只有进入批量关闭模式才显示复选框列；
        // 行内仍只在等人处理的阶段给框，别的行留空格子。
        // 选择状态放模块级 Set，翻页/排序重绘后按 id 恢复，不会因为重排丢勾选。
        showCheckboxColumn: tcBulkMode,
        renderCheckboxCell: (row) => {
            if (!tcCanBulkClose(row)) {
                return '<td class="st-checkbox-td" style="width:28px;padding:4px 0 4px 6px"></td>';
            }
            const id = String(row.id ?? '');
            const checked = tcSelectedProblems.has(id) ? ' checked' : '';
            return '<td class="st-checkbox-td" style="width:28px;padding:4px 0 4px 6px">'
                + `<input type="checkbox" class="st-checkbox" data-pid="${escHtml(id)}"${checked}`
                + ' style="cursor:pointer;width:13px;height:13px;vertical-align:middle"'
                + ` title="勾选后可批量直接关闭">`
                + '</td>';
        },
        onCheckboxHeaderClick: (checked) => tcTogglePageSelection(checked),
        renderCell: (row, col, idx) => {
            const raw = parseRaw(row.raw_data);
            const innerRaw = raw.raw_log || raw.raw_alert || raw.raw_check || raw;
            const src = row.source || '';
            const vColor = {
                suspected_bug: 'var(--r)', pending: 'var(--y)',
                known_bug: 'var(--b)', known_non_bug: 'var(--g)',
                manual_processing: 'var(--pl)',
            }[row.verdict] || 'var(--t2)';
            const vLabel = row.verdict_label || verdictLabels[row.verdict] || row.verdict || '-';
            const desc = getAnomalyDesc(row) || '-';
            const descTruncated = desc.length > 60 ? desc.substring(0, 60) + '...' : desc;
            const mr = row.match_result || raw.match_result || {};
            const riskLevel = innerRaw.risk_level ?? raw.risk_level ?? null;
            const riskLabel = riskLevel !== null ? (riskLabels[riskLevel] ?? riskLevel) : '-';

            const obj = innerRaw.target || innerRaw.object_name || innerRaw.object_id || innerRaw.vm ||
                raw.target || raw.object_name || (raw.affected_targets || [])[0] ||
                (src === '专项检查' ? (innerRaw['名称'] || innerRaw.name || '-') :
                 src === '前台告警' ? (innerRaw.target || (raw.affected_targets || [])[0] || '-') :
                 src === '测试日志' ? ((innerRaw.log_path || raw.summary?.log_path || '').split('/').pop()?.replace('.log', '') || '-') : '-');
            const itemType = getAnomalyType(row);

            switch (col.key) {
                case 'source': return '<td>' + highlight(row.source || '-', '') + '</td>';
                case 'type': return '<td>' + highlight(itemType || '-', '') + '</td>';
                case 'object': return '<td><span style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all" title="' + escHtml(obj) + '">' + highlight(obj, '') + '</span></td>';
                case 'occurrence_count': return '<td><span style="font-weight:600;color:' + ((raw.occurrence_count || 0) >= 5 ? 'var(--y)' : 'var(--t)') + '">' + (raw.occurrence_count ?? 0) + '</span></td>';
                case 'description': return '<td><span style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all" title="' + escHtml(desc) + '">' + highlight(descTruncated, '') + '</span></td>';
                case 'verdict': return '<td><span style="padding:2px 8px;border-radius:4px;font-size:11px;background:' + vColor + '22;color:' + vColor + '">' + vLabel + '</span></td>';
                case 'disposition': return '<td>' + tcRenderDispositionCell(row) + '</td>';
                case 'status': return '<td>' + tcRenderStatusCell(row) + '</td>';
                case 'uuid': return '<td><span style="font-size:11px;color:var(--t2);font-family:monospace">' + escHtml((raw.uuid || '').substring(0, 12)) + ((raw.uuid || '').length > 12 ? '...' : '') + '</span></td>';
                case 'affected_targets': return '<td><span style="font-size:11px;color:var(--t)">' + escHtml((raw.affected_targets || []).slice(0, 2).join(', ')) + ((raw.affected_targets || []).length > 2 ? '...' : '') + '</span></td>';
                case 'match_percent': return '<td><span style="color:' + ((mr.match_percent || 0) >= 80 ? 'var(--c)' : 'var(--t2)') + '">' + (mr.match_percent != null ? mr.match_percent + '%' : '-') + '</span></td>';
                case 'host': return '<td>' + highlight(innerRaw.host || innerRaw.hostname || raw.host || raw.hostname || '-', '') + '</td>';
                case 'risk_level': return '<td><span style="color:' + (riskLevel >= 3 ? 'var(--r)' : riskLevel >= 2 ? 'var(--y)' : 'var(--t2)') + '">' + riskLabel + '</span></td>';
                default: return '<td>' + escHtml(String(row[col.key] ?? '-')) + '</td>';
            }
        }
    });

    // 把 render 替换成「先原 render 再 patch」：保证每次分页/排序/筛选都重新注入操作列
    // （_origRender 会用 innerHTML 完全重建表格 DOM，所以 patch 不会累积重复）
    const _origRender = tcSmartTable.render.bind(tcSmartTable);
    tcSmartTable.render = function() {
        _origRender();
        patchTcTableExtras();
    };
    tcApplyRestoreState(tcSmartTable);
    // 首次渲染也要带上服务端总数，否则底部只按当前页条数算，分页条直接消失
    tcSmartTable._serverTotal = testclawDetailTotal;
    tcSmartTable.render();
}

/**
 * 把 loadTestclawDetailInfo 记下的筛选/搜索/排序/页码还原到表格实例。
 * 取数已经按这份状态做过了，这里只对齐 UI，不再触发第二次请求。
 */
function tcApplyRestoreState(table) {
    if (!_tcRestoreState) return;
    const state = _tcRestoreState;
    _tcRestoreState = null;
    table.columnFilters = state.filters || {};
    table.textSearch = state.search || '';
    table.sortColumn = state.sortColumn || null;
    table.sortDirection = state.sortDirection || null;
    table.currentPage = state.page || 1;
    if (state.limit && (table.pageSizeOptions || []).includes(state.limit)) {
        table.pageSize = state.limit;
    }
}

function patchTcTableExtras() {
    const container = document.getElementById('tc-detail-groups');
    if (!container) return;
    // 勾选事件委托在容器上：render() 每次重建 innerHTML，绑在行/输入框上会丢
    if (!container.dataset.tcBulkBound) {
        container.dataset.tcBulkBound = '1';
        container.addEventListener('change', tcOnProblemCheckChange);
    }
    // 全选框由 SmartTable 在渲染时插入，等它插完再把状态对齐；
    // 同步和异步两条路都走一遍，避免时序差异导致偶尔对不上。
    tcSyncHeaderCheckbox();
    setTimeout(tcSyncHeaderCheckbox, 0);
    const table = container.querySelector('table');
    if (!table) return;

    // 幂等保护：操作列已注入则跳过（避免重复按钮）
    if (table.querySelector('thead th[data-ops-col]')) return;

    // 注入操作列头（放在列设置按钮之前）
    const thead = table.querySelector('thead tr');
    if (thead) {
        const pickerTh = thead.querySelector('th[title="列设置"]');
        const opsTh = document.createElement('th');
        opsTh.setAttribute('data-ops-col', '1');
        opsTh.style.cssText = 'width:80px;cursor:default';
        opsTh.textContent = '操作';
        if (pickerTh) {
            thead.insertBefore(opsTh, pickerTh);
        } else {
            thead.appendChild(opsTh);
        }
    }

    // 给每个数据行注入操作按钮（详情/Issue/经验）
    const rows = table.querySelectorAll('tbody tr');
    // serverSide 下 _data 就是服务端返回的当前页，不能再按 pageSize 切一次
    // （那样会在第 2 页之后切出空数组，操作列全丢）
    const pageData = tcSmartTable
        ? (tcSmartTable.serverSide
            ? (tcSmartTable._data || [])
            : tcSmartTable.getFilteredData().slice(
                (tcSmartTable.currentPage - 1) * tcSmartTable.pageSize,
                tcSmartTable.currentPage * tcSmartTable.pageSize))
        : (testclawDetailAnomalies || []);

    rows.forEach((tr, idx) => {
        if (idx >= pageData.length) return;
        const item = pageData[idx];
        // SmartTable 的 data-row-key 是行号，跨页「定位」要靠异常 id 找行
        if (item && item.id != null) tr.setAttribute('data-tc-anomaly-id', String(item.id));
        if (tr.querySelector('td[data-ops-col]')) return; // 防御性幂等保护

        const opsTd = document.createElement('td');
        opsTd.setAttribute('data-ops-col', '1');
        // td 绝不能改成 flex：一旦 display 不是 table-cell，这一格就不再按表格
        // 列宽参与布局，整行会错位。按钮排布放内层 div。
        opsTd.style.cssText = 'padding:8px 12px;white-space:nowrap;vertical-align:middle';
        const rv = tcReviewOf(item.id);
        // 「审核」和「详情」是同一个弹窗：审核区就在详情底部，不另开界面。
        // 待审时按钮写「审核」，否则写「详情」——避免两个按钮做同一件事。
        //
        // 判据看**条目自身的阶段**，不能只看审核行：
        // 已闭环 / 无需处理 的条目底下也可能挂着一条 pending 审核行（历史上
        // 报告进库时建的），只按 rv.status 判就会把它们也写成「🧭 审核」，
        // 于是「已闭环」「无需处理」的行配了个「审核」按钮（真实案例：263、264）。
        // 阶段才代表这条现在要不要人裁决。
        const stage = (item.item && item.item.stage) || '';
        const notForReview = stage === 'closed' || stage === 'no_review';
        const pending = !notForReview && rv && rv.status === 'pending';
        // 阶段优先：待提交产物 / 待给指示的条目点进去是取产物或补指示，
        // 写成「审核」会让人以为要审核一个不存在的结论。
        const stageLabel = {
            reject_fixing: '✍️ 给指示',
            queued: '⏳ 待下发',
            ai_processing: '🤖 处理中',
        }[stage];
        const btnLabel = stageLabel || (pending ? '🧭 审核' : '详情');
        const btnClass = (stageLabel || pending) ? 'btn-primary' : 'btn-secondary';
        // 纠正状态直接标在行上：不标的话，人不知道这条已经被自己推翻过、
        // AI 还在查，容易重复提一条。
        const corr = tcCorrectionOf(item.id);
        let corrBadge = '';
        if (corr && tcCanCorrect(item)) {
            const cc = TC_CORRECTION_STATUS_COLORS[corr.status] || 'var(--t2)';
            corrBadge = '<span title="人工纠正：' + escHtml(corr.reason || '') + '（'
                + escHtml(TC_CORRECTION_STATUS_LABELS[corr.status] || corr.status) + '）"'
                + ' style="padding:2px 6px;border-radius:4px;font-size:11px;background:' + cc + '22;color:' + cc + '">✋'
                + escHtml(TC_CORRECTION_STATUS_LABELS[corr.status] || corr.status) + '</span>';
        }
        opsTd.innerHTML =
            '<div style="display:flex;gap:6px;align-items:center">' +
            '<button type="button" class="btn ' + btnClass + '" style="padding:4px 10px;font-size:12px;text-decoration:none" onclick="event.stopPropagation();openAnomalyDetailModal(' + item.id + ')">' +
            btnLabel + '</button>' + corrBadge + '</div>';

        const lastTd = tr.lastElementChild;
        if (lastTd && lastTd.textContent.trim() === '') {
            tr.insertBefore(opsTd, lastTd);
        } else {
            tr.appendChild(opsTd);
        }
    });
}


// 过滤空值，返回要展示的字段列表 [{label, value}]
function getRawFields(src, raw, item) {
    const fields = [];

    const add = (label, value) => {
        if (value === null || value === undefined || value === '' || value === []) return;
        if (Array.isArray(value) && value.length === 0) return;
        fields.push({ label, value });
    };

    // 新格式：raw_data 内嵌 raw_log/raw_alert/raw_check
    // 公共字段（新格式统一）
    add('UUID', raw.uuid);
    add('发生次数', raw.occurrence_count);
    add('影响对象', raw.affected_targets?.join(', '));
    if (raw.time_range) {
        add('首次发生', raw.time_range.first ? (raw.time_range.first.length > 11 ? raw.time_range.first : new Date(raw.time_range.first * 1000).toLocaleString('zh-CN')) : null);
        add('最近发生', raw.time_range.last ? (raw.time_range.last.length > 11 ? raw.time_range.last : new Date(raw.time_range.last * 1000).toLocaleString('zh-CN')) : null);
    }
    add('状态', raw.status_text);
    add('错误码', raw.error_code);
    add('描述列表', raw.all_descriptions?.join('\n'));

    // 提取嵌套的原始数据
    const innerRaw = raw.raw_log || raw.raw_alert || raw.raw_check || raw;

    if (src === '操作日志') {
        const lr = raw.raw_log || innerRaw;
        add('主机', lr.host || lr.hostname || raw.host);
        add('操作用户', lr.user || raw.user);
        add('对象类型', lr.object_type || raw.object_type);
        add('虚拟机ID', lr.vm || raw.vm);
        add('对象名称', lr.object_name || raw.object_name);
        add('操作类型', lr.type || lr.otype || lr.action || raw.otype || raw.action || raw.api_type);
        add('状态', lr.status !== undefined ? ({0:'未知',1:'进行中',2:'已完成',3:'失败'})[lr.status] ?? lr.status : (raw.status_text || null));
        add('风险等级', lr.risk_level || raw.risk_level);
        add('错误码', lr.errcode_tracing || raw.errcode_tracing || raw.error_code);
        add('执行时间', lr.start ? new Date(lr.start * 1000).toLocaleString('zh-CN') : (raw.time_range?.first || null));
        add('结束时间', lr.end ? new Date(lr.end * 1000).toLocaleString('zh-CN') : (raw.time_range?.last || null));
        add('PID', lr.pid || raw.pid);
        add('日志ID', lr.log_id || raw.log_id);
        add('请求ID', lr.request_id || raw.request_id);
        add('主机ID', lr.hostid || raw.hostid);
        add('目标主机', lr.dest_host || raw.dest_host);

    } else if (src === '前台告警') {
        const al = raw.raw_alert || innerRaw;
        add('主机', al.hostname || raw.hostname);
        add('对象类型', al.object_type || raw.object_type);
        add('紧急程度', al.urgent_type === '1' ? '紧急' : al.urgent_type === '2' ? '重要' : al.urgent_type || null);
        add('状态', al.status !== undefined ? ({1:'进行中',2:'已完成',3:'失败'})[al.status] ?? al.status : (raw.status_text || null));
        add('发生时间', al.start ? new Date(al.start * 1000).toLocaleString('zh-CN') : (raw.time_range?.first || null));
        add('结束时间', al.end ? new Date(al.end * 1000).toLocaleString('zh-CN') : (raw.time_range?.last || null));
        if (raw.analysis) {
            const a = raw.analysis;
            add('分析-已知', a.is_known !== undefined ? (a.is_known ? '是' : '否') : null);
            add('分析-严重程度', a.severity);
            add('分析-建议动作', a.suggested_action);
            add('分析-备注', a.notes?.length ? a.notes.join('\n') : null);
        }

    } else if (src === '专项检查') {
        const ck = raw.raw_check || innerRaw;
        add('序号', ck['序号']);
        add('检查时间', ck.check_time ? formatDateTime(ck.check_time) : (raw.time_range?.first || null));
        add('检查结果', ck.all_passed ? '✅ 全部通过' : (raw.status_text || '❌ 有失败'));
        add('检查命令', ck['执行指令'] || ck.check_command);
        add('工具依赖', Array.isArray(ck['工具依赖']) ? ck['工具依赖'].join(', ') : ck['工具依赖']);
        add('测试类型', Array.isArray(ck['测试类型']) ? ck['测试类型'].join(', ') : ck['测试类型']);
        add('环境类型', Array.isArray(ck['环境类型']) ? ck['环境类型'].join(', ') : ck['环境类型']);
        add('通过条件', typeof ck['通过条件'] === 'object' ? JSON.stringify(ck['通过条件']) : ck['通过条件']);

    } else if (src === '测试日志') {
        const sm = raw.summary || {};
        add('日志文件', raw.log_path);
        add('文件大小', sm.file_size ? sm.file_size + ' B' : null);
        add('行数', sm.line_count);
        add('开始时间', sm.time_range?.head ? sm.time_range.head.substring(0, 40) + '...' : null);
        add('结束时间', sm.time_range?.tail ? sm.time_range.tail.substring(0, 40) + '...' : null);
        add('二进制结果', raw.binary_result);
        add('需关注', raw.needs_attention !== undefined ? (raw.needs_attention ? '是' : '否') : null);
        add('结束标记', raw.end_marker_found !== undefined ? (raw.end_marker_found ? '有' : '无') : null);
        if (raw.error_analysis) {
            const ea = raw.error_analysis;
            add('错误数量', ea.error_count);
            add('错误上下文', ea.error_context_lines?.slice(0, 3).join('\n'));
        }
    }

    // 匹配结果（来自 item.match_result 或 raw_data.match_result）
    const matchResult = item?.match_result || raw?.match_result;
    if (matchResult) {
        add('匹配度', matchResult.match_percent != null ? matchResult.match_percent + '%' : null);
        add('经验ID', matchResult.experience_id);
        add('经验描述', matchResult.经验描述);
        add('经验依据', matchResult.经验依据);
        add('结论描述', matchResult.结论描述);
        add('结论类型', matchResult.结论类型);
        add('已匹配', matchResult.matched !== undefined ? (matchResult.matched ? '是' : '否') : null);
        add('判定', item.verdict || raw.verdict || '');
    }

    return fields;
}

// 渲染全部 raw_data 字段
function renderRawDataFields(item, raw) {
    const src = item.source || '';
    const fields = getRawFields(src, raw, item);

    let html = '';

    // 经验信息区（从 item.match_result 或 raw.match_result 取）
    const mrData = item.match_result || raw.match_result || {};
    const hasExpDesc = item.experience_desc || mrData.经验描述;
    const hasExpBasis = item.experience_basis || mrData.经验依据;
    const hasExpConclusion = mrData.结论描述;
    if (hasExpDesc || hasExpBasis || hasExpConclusion) {
        const expDesc = item.experience_desc || mrData.经验描述 || '-';
        const expBasis = item.experience_basis || mrData.经验依据 || '';
        const expConclusion = mrData.结论描述 || '';
        const expText = `【经验描述】${expDesc}${expConclusion ? '\n【经验结论】' + expConclusion : ''}${expBasis ? '\n【经验依据】' + expBasis : ''}`;
        _tcCopyMap[item.id + '_exp'] = expText;
        html += `<div style="background:rgba(88,166,255,0.05);border:1px solid var(--bd);border-radius:6px;padding:12px;margin-bottom:12px">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
                <span style="font-size:13px;color:var(--c);font-weight:600">📖 经验信息</span>
                <button onclick="copyTc('${item.id}_exp')" style="padding:2px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:4px;color:var(--t2);font-size:11px;cursor:pointer">复制</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:6px">
                ${hasExpDesc ? `<div style="font-size:13px;color:var(--t);line-height:1.5"><span style="color:var(--t2);min-width:80px;display:inline-block;font-weight:600">经验描述:</span> ${escHtml(expDesc)}</div>` : ''}
                ${hasExpConclusion ? `<div style="font-size:13px;color:var(--t);line-height:1.5"><span style="color:var(--t2);min-width:80px;display:inline-block;font-weight:600">经验结论:</span> ${escHtml(expConclusion)}</div>` : ''}
                ${hasExpBasis ? `<div style="font-size:13px;color:var(--t2);white-space:pre-wrap;word-break:break-all;line-height:1.6"><span style="color:var(--t2);min-width:80px;display:inline-block;font-weight:600">经验依据:</span> ${escHtml(expBasis)}</div>` : ''}
            </div>
        </div>`;
    }

    // 存储 raw JSON 供复制
    _tcCopyMap[item.id + '_raw'] = typeof item.raw_data === 'string' ? item.raw_data : JSON.stringify(raw, null, 2);

    // 字段区（逐行展示）
    let fieldsHtml = `<div style="display:flex;flex-direction:column;gap:2px">`;
    fields.forEach(f => {
        const valStr = typeof f.value === 'object' ? JSON.stringify(f.value) : String(f.value);
        const isMultiline = valStr.includes('\n');
        fieldsHtml += `<div style="display:flex;gap:8px;padding:5px 0;border-bottom:1px solid var(--hover-bg-2)">
            <span style="color:var(--t2);min-width:90px;flex-shrink:0;font-size:13px;font-weight:600">${escHtml(f.label)}:</span>
            <span style="color:var(--t);word-break:break-all;white-space:${isMultiline ? 'pre-wrap' : 'normal'};font-size:13px;line-height:1.4">${escHtml(valStr)}</span>
        </div>`;
    });
    fieldsHtml += '</div>';
    const copyBtn = `<button onclick="copyTc('${item.id}_raw')" style="padding:2px 10px;background:var(--surface-2);border:1px solid var(--bd);border-radius:4px;color:var(--t2);font-size:11px;cursor:pointer">📋 复制</button>`;

    if (src === '专项检查') {
        // 检查项的字段和命令默认收起：上面摘要卡已经给了结论和逐节点输出，
        // 这里再铺 9 项（含 1.2k 字符的命令）只会把人赶走。
        html += `<details class="tc-raw-fold">
            <summary>📋 原始字段（${fields.length} 项）</summary>
            <div class="tc-raw-fold-body">
                <div style="display:flex;justify-content:flex-end;margin-bottom:6px">${copyBtn}</div>
                ${fieldsHtml}
            </div>
        </details>`;
    } else {
        html += `<div style="margin-top:12px">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px">
                <span style="font-size:13px;color:var(--c);font-weight:600">📋 原始字段（${fields.length} 项）</span>
                ${copyBtn}
            </div>
            ${fieldsHtml}
        </div>`;
    }

    // 测试日志头部/尾部
    if (src === '测试日志' && raw.summary) {
        const sm = raw.summary;
        if (sm.time_range?.head) {
            html += `<div style="margin-top:12px">
                <div style="font-size:13px;color:var(--c);margin-bottom:6px;font-weight:600">📝 日志开头</div>
                <pre style="background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;padding:10px;font-size:13px;color:var(--t2);white-space:pre-wrap;word-break:break-all;max-height:120px;overflow:auto;margin:0">${escHtml(sm.time_range.head)}</pre>
            </div>`;
        }
        if (sm.time_range?.tail) {
            html += `<div style="margin-top:8px">
                <div style="font-size:13px;color:var(--c);margin-bottom:6px;font-weight:600">📝 日志结尾</div>
                <pre style="background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;padding:10px;font-size:13px;color:var(--t2);white-space:pre-wrap;word-break:break-all;max-height:120px;overflow:auto;margin:0">${escHtml(sm.time_range.tail)}</pre>
            </div>`;
        }
        if (raw.error_analysis?.error_context_lines?.length > 0) {
            html += `<div style="margin-top:8px">
                <div style="font-size:13px;color:var(--c);margin-bottom:6px;font-weight:600">⚠️ 错误上下文（前10条）</div>
                <pre style="background:var(--surface-3);border:1px solid var(--bd);border-radius:6px;padding:10px;font-size:13px;color:var(--r);white-space:pre-wrap;word-break:break-all;max-height:200px;overflow:auto;margin:0">${escHtml(raw.error_analysis.error_context_lines.slice(0, 10).join('\n'))}</pre>
            </div>`;
        }
    }

    return html;
}

/**
 * 投递状态徽标。
 *
 * 裁决和投递是两件事：人点按钮就定了，但结论要送到执行机会话，由 codex 去做
 * 后续提交。没送到必须让人看见，不能显示"已通过"就完事——那会让人以为
 * 后续动作在跑了。
 */
function tcDeliveryBadge(rv) {
    const s = rv.delivery_status;
    // 「直接关闭」本来就不过执行机，写"状态未知"会让人以为送达出了问题、
    // 去找重投按钮。如实说不用送。
    if (s === 'not_required') {
        return '<span style="font-size:11px;color:var(--t2)">— 无需下发执行机</span>';
    }
    if (s === 'delivered') {
        const t = rv.delivered_at ? `\n送达时间：${rv.delivered_at}` : '';
        return `<span title="${escHtml('结论已投递到执行机会话' + t)}" style="font-size:11px;color:var(--g);cursor:help">✓ 已送达执行机</span>`;
    }
    if (s === 'failed') {
        return `<span style="font-size:11px;color:var(--r)">⚠ 未送达：${escHtml(rv.delivery_error || '未知原因')}</span>
            <button class="btn btn-secondary" style="font-size:11px;padding:2px 8px" onclick="tcRedeliver(${rv.id})">重投</button>`;
    }
    return `<span style="font-size:11px;color:var(--t2)">投递状态未知</span>`;
}

/** 重投裁决（裁决已落库，只是补一次送达） */
async function tcRedeliver(reviewId) {
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/reviews/${reviewId}/redeliver`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const data = await resp.json();
        if (!resp.ok || !data.success) {
            throw new Error(data.message || data.code || `HTTP ${resp.status}`);
        }
        showToast('已重新投递到执行机会话', 'success');
        await tcLoadReviews();
        renderTcSmartTable();
        closeAnomalyDetailModal();
    } catch (e) {
        showToast(`重投失败: ${e.message}`, 'error');
    }
}

/**
 * 纠正区块：显示这条有没有被人工推翻、处理到哪一步、回执说了什么。
 *
 * 与审核分开渲染，因为两者语义不同：审核是"AI 拿不准、让人判"，
 * 纠正是"AI 判完了、人不服"。同一个异常可能既有审核历史又有纠正历史。
 */
function tcRenderCorrectionBlock(item) {
    const c = tcCorrectionOf(item.id);
    const canAct = !c || (c.status !== 'pending' && c.status !== 'dispatched');
    // 不在可纠正范围（如 pending）就整块不渲染：那是审核的事，
    // 在这里给按钮会让人以为可以绕过诊断直接改结论
    if (!c && !canAct) return '';
    if (!c && !tcCanCorrect(item)) return '';
    // 不再单独画「纠正这条」：右栏已经直接摆出同一组诊断按钮
    // （重新诊断 / 按指定方向重新诊断）。同一个动作两个入口只会让人以为
    // 走了两条不同的链路。这里只保留纠正的**历史**展示。
    if (!c) return '';
    const color = TC_CORRECTION_STATUS_COLORS[c.status] || 'var(--t2)';
    const actLabel = tcDescribeActions(c.next_action);
    let tail = '';
    if (c.status === 'resolved') {
        tail = `<div style="font-size:12px;color:var(--t);line-height:1.6;white-space:pre-wrap;word-break:break-all;max-height:200px;overflow:auto;background:var(--surface-3);border-radius:6px;padding:8px 10px;margin-top:8px">${escHtml(c.result_summary || '（无回执正文）')}</div>`;
    } else if (c.processing_state === 'failed') {
        tail = `<div style="font-size:12px;color:var(--r);margin-top:8px">处理失败：${escHtml(c.process_error || '未知原因')}</div>`;
    }
    const actions = [];
    if (c.delivery_status === 'failed' && c.status === 'pending') {
        actions.push(`<button class="btn btn-secondary" style="font-size:12px" onclick="tcRedispatchCorrection(${c.id},${item.id})">重投</button>`);
    }
    // 已下达但没挂批次 = 早先"点了就单条投"的历史记录。那条消息里没有批次号，
    // 执行机回执时无批次可指，会自己猜地址（拼出 /api/testclaw/actions/result，
    // 404）。只能拉回待下发、随下一批重发。
    const legacyNoBatch = c.status === 'dispatched' && !c.batch_id;
    if (legacyNoBatch) {
        actions.push(`<button class="btn btn-secondary" style="font-size:12px" onclick="tcRequeueCorrection(${c.id},${item.id})">拉回待下发后重发</button>`);
    }
    if (c.status === 'pending' || c.status === 'dispatched') {
        actions.push(`<button class="btn btn-secondary" style="font-size:12px" onclick="tcDismissCorrection(${c.id},${item.id})">撤回</button>`);
    }
    return `<div style="margin-top:12px;border-top:1px dashed var(--bd);padding-top:10px">
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px">
            <b style="font-size:13px;color:var(--t)">✋ 人工纠正</b>
            <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:${color}22;color:${color}">${escHtml(TC_CORRECTION_STATUS_LABELS[c.status] || c.status)}</span>
            <span style="font-size:11px;color:var(--t2)">原判定：${escHtml(c.verdict_snapshot || '-')}</span>
        </div>
        ${c.status === 'pending'
            ? '<div style="font-size:12px;color:var(--c);margin-bottom:4px">尚未下发：点页面上方「🚀 下发整批处理」时，会跟审核条目一起送进执行机</div>'
            : ''}
        ${legacyNoBatch
            ? '<div style="font-size:12px;color:var(--y);margin-bottom:4px">这条是单条下发的（没有批次号），执行机回执时找不到归属、会自己猜地址而失败。点「拉回待下发后重发」，让它随下一批带上正确的回执地址。</div>'
            : ''}
        <div style="font-size:12px;color:var(--t2)">理由：<span style="color:var(--t)">${escHtml(c.reason || '（未填）')}</span></div>
        <div style="font-size:12px;color:var(--t2)">要求动作：<span style="color:var(--t)">${escHtml(actLabel)}</span>${c.next_action_note ? `（${escHtml(c.next_action_note)}）` : ''}</div>
        ${tail}
        ${actions.length ? `<div style="display:flex;gap:8px;margin-top:8px;flex-wrap:wrap">${actions.join('')}</div>` : ''}
    </div>`;
}

/**
 * 取异常上的结构化论证（disposition_argument）。
 *
 * 这个字段是新技能才有的：claim / warrants / hypotheses / coverage / rebuttals /
 * qualifier。旧数据是 NULL，页面继续按原来的"诊断摘要 + 证据链罗列"渲染，
 * 所以这里只在确实有内容时返回对象，避免空壳把旧数据的展示也顶掉。
 */
function tcArgumentOf(item) {
    if (!item) return null;
    let v = item.disposition_argument;
    if (typeof v === 'string') v = parseRaw(v);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
    const arr = k => (Array.isArray(v[k]) ? v[k] : []);
    const cov = (v.coverage && typeof v.coverage === 'object' && !Array.isArray(v.coverage))
        ? v.coverage : {};
    const has = String(v.claim || '').trim()
        || arr('derivation').length || arr('evidence').length
        || arr('warrants').length || arr('hypotheses').length || arr('rebuttals').length
        || (Array.isArray(cov.assumptions) && cov.assumptions.length)
        || (Array.isArray(cov.gaps) && cov.gaps.length);
    return has ? v : null;
}

/** 论证里的条目可能是字符串，也可能是对象；统一取一行主文字 */
function tcArgText(x) {
    if (typeof x === 'string') return x.trim();
    if (x && typeof x === 'object' && !Array.isArray(x)) {
        return String(x.fact || x.statement || x.text || x.condition || x.summary || '').trim();
    }
    return '';
}

function tcArgRefs(v) {
    if (!Array.isArray(v)) return [];
    return v.map(x => String(x || '').trim()).filter(Boolean);
}

function tcArgSection(title, body) {
    if (!body) return '';
    return `<div style="margin-bottom:14px">
        <div style="font-size:12px;color:var(--t2);font-weight:600;margin-bottom:6px">${escHtml(title)}</div>
        ${body}
    </div>`;
}

/** 理论依据：结论成立所依赖的规则/理论，以及它的强度和适用范围 */
function tcRenderWarrants(arg) {
    const ws = (Array.isArray(arg.warrants) ? arg.warrants : [])
        .filter(w => w && typeof w === 'object' && tcArgText(w));
    if (!ws.length) return '';
    const rows = ws.map((w, i) => {
        const id = w.id || ('W' + (i + 1));
        const strength = TC_WARRANT_STRENGTH[w.strength] || w.strength || '';
        const refs = tcArgRefs(w.refs);
        return `<div style="border:1px solid var(--bd);border-radius:6px;padding:8px 10px;margin-bottom:6px;background:var(--surface-2)">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:4px">
                <span style="padding:1px 7px;border-radius:4px;font-size:11px;background:color-mix(in srgb, var(--p) 18%, transparent);color:var(--pl)">${escHtml(id)}</span>
                ${strength ? `<span style="font-size:11px;color:var(--t2)">强度：${escHtml(strength)}</span>` : ''}
                ${refs.length ? `<span style="font-size:11px;color:var(--t2)">引用：${escHtml(refs.join(' / '))}</span>` : ''}
            </div>
            <div style="font-size:12px;color:var(--t);line-height:1.65">${escHtml(tcArgText(w))}</div>
            ${w.basis ? `<div style="font-size:11px;color:var(--t2);margin-top:3px;line-height:1.6">依据：${escHtml(String(w.basis))}</div>` : ''}
            ${w.scope ? `<div style="font-size:11px;color:var(--t2);margin-top:2px;line-height:1.6">适用范围：${escHtml(String(w.scope))}</div>` : ''}
        </div>`;
    }).join('');
    return tcArgSection('理论依据（结论依赖的规则 / 理论）', rows);
}

/** 事实依据：结构化证据优先，旧格式的字符串数组也能展示 */
function tcRenderArgEvidence(arg, item) {
    let evs = Array.isArray(arg.evidence) ? arg.evidence : [];
    if (!evs.length) evs = tcEvidenceList(item.disposition_evidence);
    if (!evs.length) return '';
    const rows = evs.map((ev, i) => {
        const e = (ev && typeof ev === 'object' && !Array.isArray(ev)) ? ev : {};
        const id = e.id || ('E' + (i + 1));
        const fact = tcArgText(ev) || '（空）';
        const tags = [];
        if (e.kind) tags.push(`<span style="padding:1px 6px;border-radius:4px;font-size:10px;background:color-mix(in srgb, var(--t2) 14%, transparent);color:var(--t2)">${escHtml(String(e.kind))}</span>`);
        if (e.reliability) tags.push(`<span style="padding:1px 6px;border-radius:4px;font-size:10px;background:color-mix(in srgb, var(--b) 14%, transparent);color:var(--b)">可靠性 ${escHtml(String(e.reliability))}</span>`);
        const sup = tcArgRefs(e.supports);
        if (sup.length) tags.push(`<span style="padding:1px 6px;border-radius:4px;font-size:10px;background:color-mix(in srgb, var(--g) 14%, transparent);color:var(--g)">支撑 ${escHtml(sup.join('/'))}</span>`);
        const ref = tcArgRefs(e.refutes);
        if (ref.length) tags.push(`<span style="padding:1px 6px;border-radius:4px;font-size:10px;background:color-mix(in srgb, var(--r) 14%, transparent);color:var(--r)">反驳 ${escHtml(ref.join('/'))}</span>`);
        if (e.gap) tags.push(`<span style="padding:1px 6px;border-radius:4px;font-size:10px;background:color-mix(in srgb, var(--y) 16%, transparent);color:var(--y)">缺口 ${escHtml(String(e.gap))}</span>`);
        return `<div style="display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px dashed var(--bd)">
            <span style="flex:none;padding:1px 7px;border-radius:4px;font-size:11px;background:color-mix(in srgb, var(--c) 14%, transparent);color:var(--c)">${escHtml(id)}</span>
            <div style="flex:1;min-width:0">
                <div style="font-size:12px;color:var(--t);line-height:1.65;word-break:break-all">${escHtml(fact)}</div>
                ${tags.length ? `<div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:3px">${tags.join('')}</div>` : ''}
                ${e.raw ? `<details style="margin-top:3px"><summary style="font-size:11px;color:var(--t2);cursor:pointer">原始输出</summary><pre style="font-size:11px;color:var(--t2);white-space:pre-wrap;word-break:break-all;background:var(--surface-2);border-radius:4px;padding:6px;margin:4px 0 0">${escHtml(String(e.raw))}</pre></details>` : ''}
            </div>
        </div>`;
    }).join('');
    return tcArgSection('事实依据', rows);
}

/** 假设与排除：采纳/排除/未验证，各自带支撑证据、判别证据与证伪条件 */
function tcRenderHypotheses(arg) {
    const hs = (Array.isArray(arg.hypotheses) ? arg.hypotheses : [])
        .filter(h => h && typeof h === 'object' && tcArgText(h));
    if (!hs.length) return '';
    const rows = hs.map((h, i) => {
        const id = h.id || ('H' + (i + 1));
        const st = TC_HYPO_STATUS[h.status] || TC_HYPO_STATUS.unverified;
        const support = tcArgRefs(h.support);
        const via = tcArgRefs(h.via);
        const disc = tcArgRefs(h.discriminate);
        const meta = [];
        if (support.length) meta.push(`支撑：${support.join('/')}`);
        if (via.length) meta.push(`依据：${via.join('/')}`);
        if (disc.length) meta.push(`判别证据：${disc.join('/')}`);
        if (h.gap) meta.push(`缺口：${h.gap}`);
        return `<div style="border-left:3px solid ${st.color};background:color-mix(in srgb, ${st.color} 9%, transparent);border-radius:6px;padding:7px 10px;margin-bottom:6px">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:3px">
                <span style="padding:1px 7px;border-radius:4px;font-size:11px;background:color-mix(in srgb, ${st.color} 16%, transparent);color:${st.color}">${escHtml(id)}</span>
                <span style="font-size:11px;color:${st.color};font-weight:600">${escHtml(st.label)}</span>
                <span style="font-size:12px;color:var(--t);line-height:1.6">${escHtml(tcArgText(h))}</span>
            </div>
            ${meta.length ? `<div style="font-size:11px;color:var(--t2);line-height:1.6">${escHtml(meta.join(' · '))}</div>` : ''}
            ${h.reject_reason ? `<div style="font-size:11px;color:var(--t2);line-height:1.6;margin-top:2px">排除理由：${escHtml(String(h.reject_reason))}</div>` : ''}
            ${h.falsify_condition ? `<div style="font-size:11px;color:var(--t2);line-height:1.6;margin-top:2px">证伪条件：${escHtml(String(h.falsify_condition))}</div>` : ''}
        </div>`;
    }).join('');
    return tcArgSection('假设与排除', rows);
}

/**
 * 结论成立的边界：把三类"结论靠不住"的原因分开摆，不再混成一锅。
 *   假设 —— 没验证的前提（蓝）
 *   缺口 —— 没查到 / 查不了的证据（琥珀）
 *   反证 —— 出现即推翻结论的条件（红）
 */
function tcRenderBoundary(arg, item) {
    const cov = (arg.coverage && typeof arg.coverage === 'object' && !Array.isArray(arg.coverage))
        ? arg.coverage : {};
    const block = (color, title, rows) => {
        if (!rows.length) return '';
        return `<div style="border-left:3px solid ${color};background:color-mix(in srgb, ${color} 9%, transparent);border-radius:6px;padding:7px 10px;margin-bottom:6px">
            <div style="font-size:11px;color:${color};font-weight:600;margin-bottom:3px">${escHtml(title)}（${rows.length} 条）</div>
            <div style="font-size:12px;color:var(--t);line-height:1.65">${rows.map(r => `<div>· ${escHtml(r)}</div>`).join('')}</div>
        </div>`;
    };
    const assumptions = (Array.isArray(cov.assumptions) ? cov.assumptions : [])
        .map(a => {
            const t = tcArgText(a);
            if (!t) return '';
            return a && typeof a === 'object' && a.verified === false ? `${t}（未验证）` : t;
        }).filter(Boolean);
    const gaps = (Array.isArray(cov.gaps) ? cov.gaps : []).map(g => {
        const t = tcArgText(g);
        if (!t) return '';
        return (g && typeof g === 'object' && g.impact) ? `${t}；影响：${String(g.impact)}` : t;
    }).filter(Boolean);
    const rebuttals = (Array.isArray(arg.rebuttals) ? arg.rebuttals : []).map(r => {
        if (typeof r === 'string') return r.trim();
        if (!r || typeof r !== 'object') return '';
        const cond = String(r.condition || r.statement || '').trim();
        return cond ? (r.then ? `${cond} → ${String(r.then)}` : cond) : '';
    }).filter(Boolean);
    const body = block('var(--b)', '假设（未验证的前提）', assumptions)
        + block('var(--y)', '证据缺口', gaps)
        + block('var(--r)', '反证条件（出现即结论失效）', rebuttals);
    if (!body) return '';
    const q = (arg.qualifier && typeof arg.qualifier === 'object' && !Array.isArray(arg.qualifier))
        ? arg.qualifier : null;
    const level = (q && q.level) || item.disposition_confidence || '';
    const qual = level
        ? `<div style="font-size:11px;color:var(--t2);line-height:1.6;margin-top:2px">可信度：${escHtml(TC_CONFIDENCE_LABELS[level] || String(level))}${q && q.rationale ? ' · ' + escHtml(String(q.rationale)) : ''}</div>`
        : '';
    return tcArgSection('结论成立的边界', body + qual);
}

/** 推导简述：技能给了 derivation 就用；没给就从假设/证据里提炼，最多 4 步 */
function tcArgDerivationSteps(arg, item) {
    const given = (Array.isArray(arg.derivation) ? arg.derivation : [])
        .map(s => tcArgText(s)).filter(Boolean);
    if (given.length) return given.slice(0, 5);
    const hs = (Array.isArray(arg.hypotheses) ? arg.hypotheses : []).filter(h => h && typeof h === 'object');
    const steps = [];
    hs.filter(h => h.status === 'adopted').slice(0, 2).forEach(h => {
        const ev = tcArgRefs(h.support);
        const via = tcArgRefs(h.via);
        const pre = [ev.length ? '证据 ' + ev.join('/') : '', via.length ? '依据 ' + via.join('/') : '']
            .filter(Boolean).join(' + ');
        steps.push((pre ? pre + ' → ' : '') + tcArgText(h));
    });
    hs.filter(h => h.status === 'rejected').slice(0, 2).forEach(h => {
        const disc = tcArgRefs(h.discriminate);
        steps.push(`排除「${tcArgText(h)}」${disc.length ? '（判别证据 ' + disc.join('/') + '）' : ''}`);
    });
    if (!steps.length) {
        const evs = Array.isArray(arg.evidence) && arg.evidence.length
            ? arg.evidence : tcEvidenceList(item && item.disposition_evidence);
        evs.slice(0, 3).forEach((e, i) => {
            const t = tcArgText(e);
            if (t) steps.push(`证据 ${(e && e.id) || ('E' + (i + 1))}：${t}`);
        });
    }
    return steps.slice(0, 4);
}

/**
 * 结构化论证区块：默认只显示「结论一句话 + 推导简述 + 边界摘要」，
 * 理论依据 / 事实依据 / 假设与排除 / 边界明细全部折叠，点按钮展开。
 * 返回空串表示没有论证数据，调用方继续走旧版罗列。
 */
function tcRenderArgumentBlock(item) {
    const arg = tcArgumentOf(item);
    if (!arg) return '';
    const boxId = 'tc-arg-details-' + item.id;
    const claim = String(arg.claim || '').trim()
        || String(item.diagnosis_note || '').split(/[。\n]/)[0].slice(0, 160).trim();
    const mode = TC_REASONING_LABELS[arg.reasoning_mode] || '';
    const steps = tcArgDerivationSteps(arg, item);
    const cov = (arg.coverage && typeof arg.coverage === 'object') ? arg.coverage : {};
    const assumptions = (Array.isArray(cov.assumptions) ? cov.assumptions : []).length
        + (Array.isArray(arg.hypotheses) ? arg.hypotheses.filter(h => h && h.status === 'unverified').length : 0);
    const gaps = (Array.isArray(cov.gaps) ? cov.gaps : []).length;
    const rebuttals = (Array.isArray(arg.rebuttals) ? arg.rebuttals : []).length;
    const warrants = (Array.isArray(arg.warrants) ? arg.warrants : []).length;
    const evidence = (Array.isArray(arg.evidence) && arg.evidence.length
        ? arg.evidence : tcEvidenceList(item.disposition_evidence)).length;
    const q = (arg.qualifier && typeof arg.qualifier === 'object') ? arg.qualifier : {};
    const level = q.level || item.disposition_confidence || '';
    const chip = (text, color) => `<span style="padding:1px 7px;border-radius:10px;font-size:10px;background:color-mix(in srgb, ${color} 14%, transparent);color:${color}">${escHtml(text)}</span>`;
    const chips = [
        warrants ? chip('理论 ' + warrants, 'var(--p)') : '',
        evidence ? chip('证据 ' + evidence, 'var(--c)') : '',
        assumptions ? chip('假设 ' + assumptions, 'var(--b)') : '',
        gaps ? chip('缺口 ' + gaps, 'var(--y)') : '',
        rebuttals ? chip('反证 ' + rebuttals, 'var(--r)') : '',
        level ? chip('可信度 ' + (TC_CONFIDENCE_LABELS[level] || level).replace('可信', ''), 'var(--t2)') : '',
    ].filter(Boolean).join('');
    const detailBody = tcRenderWarrants(arg)
        + tcRenderArgEvidence(arg, item)
        + tcRenderHypotheses(arg)
        + tcRenderBoundary(arg, item)
        + tcArgSection('诊断摘要（原文）',
            item.diagnosis_note
                ? `<div style="font-size:12px;color:var(--t);line-height:1.65;white-space:pre-wrap;word-break:break-all">${escHtml(item.diagnosis_note)}</div>`
                : '');
    return `<div class="tc-argument" style="border:1px solid var(--bd);border-radius:8px;background:var(--surface-2);padding:10px 12px;margin-bottom:10px">
        <div style="font-size:12px;color:var(--t);line-height:1.65">
            ${claim ? escHtml(claim) : '<span style="color:var(--t2)">（未给出一句话结论）</span>'}
        </div>
        ${mode ? `<div style="font-size:11px;color:var(--t2);margin-top:3px">${escHtml(mode)}</div>` : ''}
        ${steps.length ? `<div style="font-size:12px;color:var(--t2);margin:9px 0 4px">推导简述</div>
            <div>${steps.map((s, i) => `<div style="display:flex;gap:7px;align-items:flex-start;font-size:12px;color:var(--t);line-height:1.6;margin-bottom:3px">
                <span style="flex:none;width:17px;height:17px;border-radius:50%;font-size:10px;line-height:17px;text-align:center;background:color-mix(in srgb, var(--c) 16%, transparent);color:var(--c)">${i + 1}</span>
                <span style="min-width:0;word-break:break-all">${escHtml(s)}</span>
            </div>`).join('')}</div>` : ''}
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:8px">
            ${chips}
            ${detailBody ? `<button type="button" class="btn btn-secondary" style="margin-left:auto;padding:2px 9px;font-size:11px"
                aria-expanded="false" data-target="${escHtml(boxId)}"
                onclick="tcToggleArgDetails(this)">展开详细推导</button>` : ''}
        </div>
        ${detailBody ? `<div id="${escHtml(boxId)}" style="display:none;border-top:1px dashed var(--bd);margin-top:9px;padding-top:11px">${detailBody}</div>` : ''}
    </div>`;
}

/** 折叠/展开论证明细。每次打开弹窗都是新 DOM，不持久化展开状态。 */
function tcToggleArgDetails(btn) {
    if (!btn) return;
    const box = document.getElementById(btn.getAttribute('data-target'));
    if (!box) return;
    const open = box.style.display === 'none';
    box.style.display = open ? 'block' : 'none';
    btn.textContent = open ? '收起详细推导' : '展开详细推导';
    btn.setAttribute('aria-expanded', String(open));
}

/** 详情弹窗里的定性趋向区块：没有趋向就明说"未排查过"，不要留空让人猜 */
function tcRenderDispositionBlock(item) {
    const d = item.disposition;
    const rv = tcReviewOf(item.id);
    if (!d) {
        // pending 却没有趋向：报告说"待确认"，但没带 AI 的定性趋向。
        // 进不了审核队列（审核要求有趋向），但它跟 suspected_bug 那批一样
        // ——经验匹配挑不出结论就交了，现场一次都没查过，所以**可以纠正**。
        if (item.verdict === 'pending') {
            return `<div class="tc-disp-block" style="margin-top:16px;border-top:1px solid var(--bd);padding-top:12px">
                <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
                    <b style="font-size:13px;color:var(--t)">🧭 定性趋向</b>
                    <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:var(--y)22;color:var(--y)">缺失</span>
                </div>
                <div style="font-size:12px;color:var(--t2);line-height:1.7;margin-bottom:4px">
                    这条判定是「待确认」，但报告里没有带 AI 的定性趋向，进不了审核队列
                    （审核要求有趋向）。它没有做过现场诊断——经验匹配给不出结论就直接
                    落成"待确认"。想拿到趋向，可以要求补查。
                </div>
                ${tcRenderCorrectionBlock(item)}
            </div>`;
        }
        // 非 pending 且没有趋向 = 结论是经验匹配直接给的，没进诊断层。
        // 这正是"纠正"的对象：机器说已知非 bug，可能只是几条弱经验压过了现场证据。
        // 也挂 tc-disp-block，这样放在右侧分栏里时会被去掉顶部分隔线。
        return `<div class="tc-disp-block" style="margin-top:16px;border-top:1px solid var(--bd);padding-top:12px">
            <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
                <b style="font-size:13px;color:var(--t)">🧭 定性趋向</b>
                <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:var(--t2)22;color:var(--t2)">经验匹配结论</span>
                <span style="font-size:11px;color:var(--t2)">未做现场诊断</span>
            </div>
            <div style="font-size:12px;color:var(--t2);line-height:1.7;margin-bottom:4px">
                这条异常没有进过诊断层，判定只依据经验库里的相似案例，没有采集过现场证据。
                结论可疑时可以要求补查——执行机会实际去采证，而不是复述现有结论。
            </div>
            ${tcRenderCorrectionBlock(item)}
        </div>`;
    }
    const color = TC_DISPOSITION_COLORS[d] || 'var(--t2)';
    const evidence = tcEvidenceList(item.disposition_evidence);
    // 有结构化论证时用「推导简述 + 展开」，旧数据保持原来的平铺罗列
    const argBlock = tcRenderArgumentBlock(item);
    const rvColor = rv ? (TC_REVIEW_STATUS_COLORS[rv.status] || 'var(--t2)') : 'var(--t2)';
    const pending = rv && rv.status === 'pending';
    return `<div class="tc-disp-block" style="margin-top:16px;border-top:1px solid var(--bd);padding-top:12px">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
            <b style="font-size:13px;color:var(--t)">🧭 定性趋向</b>
            <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:${color}22;color:${color}">${escHtml(TC_DISPOSITION_LABELS[d] || d)}${item.disposition_confidence ? ' · ' + escHtml(TC_CONFIDENCE_LABELS[item.disposition_confidence] || item.disposition_confidence) : ''}</span>
            <span style="font-size:11px;color:var(--t2)">处置路径：${escHtml(TC_DISPOSITION_PATH[d] || '-')}</span>
            ${rv ? `<span style="padding:2px 8px;border-radius:4px;font-size:11px;background:${rvColor}22;color:${rvColor}">审核：${escHtml(TC_REVIEW_STATUS_LABELS[rv.status] || rv.status)}</span>` : ''}
            ${rv && !pending ? tcDeliveryBadge(rv) : ''}
        </div>
        ${argBlock || `<div style="font-size:12px;color:var(--t2);margin-bottom:2px">诊断摘要</div>
        <div style="font-size:12px;color:var(--t);line-height:1.6;white-space:pre-wrap;word-break:break-all;margin-bottom:8px">${escHtml(item.diagnosis_note || '（未给出）')}</div>`}
        ${tcRenderRequestedActions(item)}
        ${argBlock ? '' : `<div style="font-size:12px;color:var(--t2);margin-bottom:2px">证据链（${Array.isArray(evidence) ? evidence.length : 0} 条）</div>
        <div style="font-size:12px;color:var(--t);line-height:1.7;margin-bottom:${pending ? '12px' : '0'}">
            ${Array.isArray(evidence) && evidence.length
                ? evidence.map(e => `<div>· ${escHtml(typeof e === 'string' ? e : JSON.stringify(e))}</div>`).join('')
                : '<span style="color:var(--t2)">（无证据）</span>'}
        </div>`}
        ${pending ? tcRenderReviewActions(item, rv) : (rv ? tcRenderProcessBlock(rv) : tcRenderNoReviewRow(item))}
        ${pending ? '' : tcRenderCorrectionBlock(item)}
    </div>`;
}

/**
 * 详情弹窗右侧栏：**这条异常现在能做什么**。
 *
 * 以前这里不判阶段，只看"有没有趋向、有没有审核行"，结果同一条异常在
 * 不同阶段都长出同一个「纠正这条」按钮——包括还没审核过的、包括已经下发
 * 在执行机手里的。人都懵：这条我压根没审，你让我纠正什么。
 *
 * 现在的规则是：**先看阶段，再决定右栏说什么**。
 *   closed                 → 闭环说明（谁、何时、证据在哪）
 *   ai_processing          → 执行中说明（不用你操作，等回执）
 *   queued                 → 待下发说明（等下发整批）
 *   reject_fixing          → 重新指示入口
 *   有结论（待审核/待提交） → 定性趋向 + 诊断摘要 + 证据链 + 裁决动作
 *   无结论                 → 说清缺什么，并给重新诊断入口
 *
 * 左栏只放异常本身的详情和执行机产物，诊断相关的展示与操作都在这里。
 */
function tcRenderDispSide(item) {
    const stage = tcStageOf(item);

    if (stage === 'closed') return tcRenderClosedPane(item);
    if (stage === 'ai_processing') return tcRenderInFlightPane(item, 'ai_processing');
    if (stage === 'queued') return tcRenderInFlightPane(item, 'queued');
    // approve_pending 不是独立状态（只是诊断刚出了草稿），诊断展示和操作
    // 与 review_pending_diagnosed 完全相同，走下面的通用分支即可。
    if (stage === 'reject_fixing') return tcRenderRejectFixingPane(item);

    // 人这一环，按两个维度分开——
    // 「无需处理」的没有裁决这一步（后端也不给它建审核行），右栏
    // 只该说"结论是什么、不同意可以纠正"，绝不能给通过/驳回。
    if (tcIsNoReviewPane(item)) return tcRenderNoReviewPane(item);
    if (!item.disposition) return tcRenderUndiagnosedPane(item);
    // 没有审核行时也走完整区块（区块内部会挂「待审记录正在生成」）：
    // 定性趋向、诊断摘要、证据都要展示，不能只丢一个「刷新」按钮——
    // 否则用户看到「待审记录正在生成」却完全不知道结论是什么。
    return tcRenderDispositionBlock(item);
}

/**
 * 右栏是否走「无需处理」面板。
 *
 * 例外：重新诊断又产出了待提交草稿时，后端会把条目翻回 pending 并补审核行；
 * 若报告重推让 process_state 又回到 none_needed，只要草稿还在就不能再按
 * 「无需处理」渲染——否则草稿会被这个分支藏起来（结果 6171 的 73535/73537）。
 */
function tcIsNoReviewPane(item) {
    const it = (item && item.item) || {};
    const hasPendingDraft = ((item && item.artifacts) || [])
        .some(a => a && (a.status === 'proposed' || a.status === 'failed'));
    return it.process_state === 'none_needed' && !hasPendingDraft;
}

/**
 * 「待处理 + 还没诊断」的右栏：**只能重新诊断**。
 *
 * 用户明确要求：需要诊断但还没诊断的，直接只能选重新诊断。
 * 这里不给「纠正这条」——纠正的语义是"我不服已有结论，让它重查"，
 * 可这条压根没有结论，谈不上不服；给同一个按钮只会让人以为能跳过诊断
 * 直接定性。也给不了提交/关闭——没结论就提交等于瞎猜。
 *
 * 所以唯一入口就是 tcEnterSupplement，动作集由后端 SUPPLEMENT 阶段给出，
 * 这里不自造按钮（后端加了动作页面上自动出现）。
 */
function tcRenderUndiagnosedPane(item) {
    const it = item.item || {};
    const vLabel = item.verdict_label || _tcVerdictLabels[item.verdict] || item.verdict || '-';
    const diag = TC_DIAG_LABELS[it.diagnose_state] || TC_DIAG_LABELS.none;
    return `<div class="tc-disp-block">
        <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px">
            <b style="font-size:13px;color:#d98a1e">⏳ 待处理 · ${escHtml(diag)}</b>
            <span style="font-size:11px;color:var(--t2)">判定：${escHtml(vLabel)}</span>
        </div>
        <div style="font-size:12px;color:var(--t2);line-height:1.7">
            这条还没有诊断结论——没有采过现场证据、也没有 AI 的定性趋向。
            没有结论就提交 issue / 经验都是猜，所以这里只给一个出口：补诊断。
        </div>
        <div style="margin-top:10px">
            <button class="btn btn-secondary" style="font-size:12px"
                onclick="tcOpenCorrectionById(${item.id})">🔍 重新诊断</button>
        </div>
        <div style="font-size:11px;color:var(--t2);margin-top:6px;line-height:1.6">
            诊断会一并给出结论和对应的草稿（产品问题出 issue 草稿、非产品问题出经验草稿）；
            出完才会出现提交入口。
        </div>
    </div>`;
}

/** 无需处理组的标题：三种判定各说各的，别都叫"无需处理" */
function tcNoReviewTitle(verdict) {
    if (verdict === 'manual_processing') return '待人工处理';
    if (verdict === 'known_non_bug') return '已知非问题';
    if (verdict === 'known_bug') return '已知问题';
    return '无需处理';
}

/** 无需处理组的说明：说清"这条你要不要管" */
function tcNoReviewHint(verdict, vLabel) {
    if (verdict === 'manual_processing') {
        return `AI 判断这种情况它定不了性，需要人工处理（${vLabel}）。`
            + '你自己处理即可，平台不追踪处理状态；如果觉得这个判断不合理，可以重新诊断。';
    }
    return `经验库已给出结论（${vLabel}），不需要人裁决。`
        + '你可以点开看看结论是怎么得出的；只有觉得不合理时才需要重新诊断。';
}

/**
 * 「无需处理」组的右栏：结论已由经验库给出，不需要裁决。
 *
 * 只给一个出口：不同意就纠正。给通过/驳回是错的——那等于要求人
 * 把已知问题重新审一遍，正是这次要废掉的东西。
 */
function tcRenderNoReviewPane(item) {
    const it = item.item || {};
    const vLabel = item.verdict_label || _tcVerdictLabels[item.verdict] || item.verdict || '-';
    const diag = TC_DIAG_LABELS[it.diagnose_state] || TC_DIAG_LABELS.none;
    // 待人工处理是唯一需要人"收口"的无需处理组：不给收口按钮，
    // 这条就只能靠重新诊断回到流程，永远闭环不了。
    const manual = item.verdict === 'manual_processing';
    const doneBtn = manual
        ? `<button class="btn btn-primary" style="font-size:12px"
                onclick="tcMarkManualHandled(${item.id})">✓ 已处理</button>`
        : '';
    return `<div class="tc-disp-block">
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px">
            <b style="font-size:13px;color:#5b8def">🎯 ${escHtml(tcNoReviewTitle(item.verdict))}</b>
            <span style="font-size:11px;color:var(--t2)">${escHtml(diag)}</span>
        </div>
        <div style="font-size:12px;color:var(--t2);line-height:1.7">
            ${escHtml(tcNoReviewHint(item.verdict, vLabel))}
            ${item.disposition ? '<div style="margin-top:6px">AI 趋向：' + escHtml(item.disposition) + '</div>' : ''}
        </div>
        ${tcRenderArgumentBlock(item)}
        <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">
            ${doneBtn}
            <button class="btn btn-secondary" style="font-size:12px"
                onclick="tcEnterSupplement(tcAnomalyById(${item.id}))">🔍 重新诊断</button>
        </div>
        <div style="font-size:11px;color:var(--t2);margin-top:6px;line-height:1.6">
            ${manual
                ? '人工处理完点「已处理」直接闭环；不同意 AI 的判断就重新诊断再走一轮。'
                : '不同意这个结论就重查一遍，AI 会带着新草稿交回来；不占待处理清单。'}
        </div>
    </div>`;
}

/** 闭环：告诉人这条怎么结束的，不再给任何操作按钮 */
function tcRenderClosedPane(item) {
    const lc = item.lifecycle || {};
    // 闭环文案必须由闭环状态自己给，不能借用 lc.reason：
    // lc.reason 是 deriveLifecycle 按当前状态推导出来的一句话，两个状态机
    // 不一致时（stage=closed 但 lifecycle_state 还没写 done）它会算出
    // "1 条待裁决" 这种醒目文案，塞进「✅ 已闭环」框里就自相矛盾。
    // 这里只认 done；拿不到 done 就跳过 reason 那半句。
    const closedText = (item.lifecycle && item.lifecycle.closed && lc.reason)
        ? escHtml(lc.reason)
        : '这条异常已有终局结论，不需要再处理。';
    const evidence = item.issue_url
        ? `<a href="${escHtml(item.issue_url)}" target="_blank" rel="noopener" style="color:var(--c)">issue ↗</a>`
        : item.experience_id
            ? `<span>经验 ${escHtml(item.experience_id)}</span>`
            : lc.reason ? escHtml(lc.reason) : '';
    // 闭环不是单向门：判断可能错。给一个退回重审的入口，但要说明代价——
    // 已提的 issue / 已发的经验不会被收回去，人得自己去那边处理。
    const canReopen = !!item.lifecycle;
    const reopen = canReopen ? `<div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--line)">
        <button type="button" class="btn btn-secondary" style="font-size:12px"
            onclick="tcReopenAnomaly(${item.id})">↩ 重新打开</button>
        <span style="font-size:11px;color:var(--t2);margin-left:8px">
            认为这条不该闭环？退回待审核重新裁决。已提的 issue / 已发的经验不会被收回
        </span>
    </div>` : '';
    return `<div class="tc-disp-block">
        <div style="display:flex;gap:10px;align-items:center;margin-bottom:8px">
            <b style="font-size:13px;color:#2f9e5f">✅ 已闭环</b>
            ${lc.at ? `<span style="font-size:11px;color:var(--t2)">${escHtml(formatDateTime(lc.at))}</span>` : ''}
        </div>
        <div style="font-size:12px;color:var(--t2);line-height:1.7">
            ${closedText}
            ${evidence ? `<div style="margin-top:6px">闭环证据：${evidence}</div>` : ''}
        </div>
        ${tcRenderRequestedActions(item)}
        ${reopen}
    </div>`;
}

/**
 * 重新打开一条已闭环的异常。
 *
 * 不说"撤销闭环"是因为 issue 已经提了、经验已经发了，撤销不回去；
 * 实际发生的是"这一轮的结论退回重审"，别的都留在原地。
 */
async function tcReopenAnomaly(anomalyId) {
    if (!confirm('把这个异常退回待审核？\n\n'
        + '已提交的 issue / 已发布的经验不会被收回，'
        + '之后的结论如果变了，需要你自己去那边处理。')) return;
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/anomalies/${anomalyId}/reopen`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const j = await resp.json();
        if (!resp.ok || !j.success) {
            showToast(j.message || `重新打开失败（HTTP ${resp.status}）`, 'error');
            return;
        }
        showToast('已退回待审核', 'success');
        const opened = j.review ? '已新建待审核记录' : '没有新建审核记录（这条属于无需处理组）';
        showToast(opened, 'info');
        // 弹窗内容是打开时一次性写进 DOM 的，不在 loadTestclawDetailInfo 的重绘
        // 范围里——只刷数据的话，弹窗还停在「已闭环」，看起来像没生效
        // （和 tcUndoActions 同一个坑，同一套修法）。
        const openModal = document.getElementById('tc-anomaly-detail-modal');
        const reopenId = openModal ? Number(openModal.dataset.anomalyId || 0) : 0;
        await loadTestclawDetailInfo();
        await tcLoadReviews();
        if (reopenId) {
            // 重拉后全量快照已清空；目标可能在别的页，先补全量再找
            await tcEnsureAllAnomalies();
            const still = tcFindAnomaly(reopenId);
            if (still) openAnomalyDetailModal(reopenId);
            else closeAnomalyDetailModal();
        }
    } catch (e) {
        showToast(`重新打开失败：${e.message}`, 'error');
    }
}

/** 已下发 / 已排队：你操作也改变不了什么，说清楚等谁、等什么 */
function tcRenderInFlightPane(item, stage) {
    const acts = ((item.item && item.item.actions) || []).filter(x => x.state !== 'cancelled');
    const chips = acts.map(x => {
        const st = TC_ACTION_STATE_LABELS[x.state] || x.state;
        return `<span style="display:inline-flex;gap:5px;padding:2px 8px;border-radius:4px;font-size:11px;
            background:var(--bg2);border:1px solid var(--line);color:var(--t2)">
            ${escHtml(tcActionLabel(x.action))} · ${escHtml(st)}</span>`;
    }).join('');
    const title = stage === 'queued' ? '🕒 已选动作，等待下发' : '⟳ 已下发给执行机';
    const body = stage === 'queued'
        ? '动作已经记下了，点页面顶部的「下发整批」才会送到执行机。在此之前可以撤回重选。'
        : '已经在执行机手里，等回执。回执回来这条会自动进入下一步，不需要你在这里操作。';
    // queued 时这里给撤回按钮：正文刚说完"可以撤回重选"，按钮就得在同一个视区里，
    // 否则人读完说明往下找，什么都没找到。
    const undo = stage === 'queued' ? tcRenderRescindBar(item) : '';
    // 已选动作、还没下发时草稿仍在人手上：标签/仓库/指派人是下发整批那一刻
    // 才念给执行机的，这里必须留编辑入口。已经在执行机手里的（ai_processing）
    // 不给——提示词发出去就改不了了，让人改只会以为这版已经提交。
    const drafts = stage === 'queued' ? tcRenderQueuedDrafts(item) : '';
    return `<div class="tc-disp-block">
        <div style="font-size:13px;color:var(--t);margin-bottom:6px"><b>${title}</b></div>
        <div style="font-size:12px;color:var(--t2);line-height:1.7;margin-bottom:8px">${body}</div>
        ${chips ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px">${chips}</div>` : ''}
        ${drafts}
        ${tcRenderFailedDrafts(item)}
        ${undo}
    </div>`;
}

/**
 * queued 阶段待提交的草稿卡。
 *
 * 结构跟审核区一样（正文 + 原地展开的编辑表单），但不带勾选和提交按钮：
 * 动作已经定了，这里只负责在下发前把标题/正文/标签/仓库/指派人改对。
 */
function tcRenderQueuedDrafts(item) {
    const arts = ((item && item.artifacts) || [])
        .filter(a => a && a.status === 'proposed')
        .sort((x, y) => y.id - x.id);
    if (!arts.length) return '';
    return `<div class="tc-na-group">
        <div class="tc-na-group-h">待提交草稿（下发前还能改）</div>
        ${arts.map(art => `<div class="tc-na-draft" id="tc-draft-${art.id}">
            <div class="tc-na-draft-h">
                <b>${escHtml(TC_ARTIFACT_KIND_LABELS[art.kind] || art.kind)}</b>
                <span class="tc-na-draft-h-right"><span class="tc-na-draft-id">#${art.id}</span></span>
            </div>
            <div class="tc-na-draft-body">${art.kind === 'issue' ? tcDraftSourceHtml(item) : ''}${tcDraftBodyHtml(art)}</div>
            <div class="tc-na-draft-editbox" hidden></div>
            <div class="tc-na-draft-foot">
                <span class="tc-na-draft-meta">${escHtml(tcDraftMetaText(art))}</span>
                <span class="tc-na-draft-acts">
                    <a href="javascript:void(0)" class="tc-na-draft-edit"
                        onclick="tcBeginEditArtifact(${art.id},${item.id})">✎ 手动编辑</a>
                </span>
            </div>
        </div>`).join('')}
    </div>`;
}

/**
 * 提交失败的草稿卡。
 *
 * 提交失败时后端把 artifact 置为 failed（payload 完整保留，可重试），
 * 但待提交草稿只筛 proposed，失败草稿会直接“消失”。这里单独渲染出来，
 * 带上失败原因和重试入口，避免用户以为草稿被删了。
 */
function tcRenderFailedDrafts(item) {
    const arts = ((item && item.artifacts) || [])
        .filter(a => a && a.status === 'failed')
        .sort((x, y) => y.id - x.id);
    if (!arts.length) return '';
    return `<div class="tc-na-group">
        <div class="tc-na-group-h" style="color:var(--r)">提交失败草稿（已保留，可重试）</div>
        ${arts.map(art => `<div class="tc-na-draft" id="tc-draft-${art.id}">
            <div class="tc-na-draft-h">
                <b>${escHtml(TC_ARTIFACT_KIND_LABELS[art.kind] || art.kind)}</b>
                <span class="tc-na-draft-h-right"><span class="tc-na-draft-id">#${art.id}</span></span>
            </div>
            <div class="tc-na-draft-body">${art.kind === 'issue' ? tcDraftSourceHtml(item) : ''}${tcDraftBodyHtml(art)}</div>
            <div class="tc-na-draft-editbox" hidden></div>
            <div class="tc-na-draft-foot">
                <span class="tc-na-draft-meta" style="color:var(--r)">失败原因：${escHtml(art.errorText || '未知错误')}</span>
                <span class="tc-na-draft-acts">
                    <a href="javascript:void(0)" class="tc-na-draft-submit"
                        onclick="tcDirectSubmitIssue(${art.id},${item.id})">⇪ 重试提交</a>
                    <a href="javascript:void(0)" class="tc-na-draft-edit"
                        onclick="tcBeginEditArtifact(${art.id},${item.id})">✎ 手动编辑</a>
                </span>
            </div>
        </div>`).join('')}
    </div>`;
}

/**
 * 执行机这一轮交回了什么。
 *
 * 只显示状态圆点没有用——人看到"失败"之后要判断的下一件事是
 * "AI 到底查到了什么、和我们要求差在哪"，这些都在回执正文里。
 * 正文缺失（老数据 / 老回执没带）时如实说"没有交回内容"，不编。
 */
function tcRenderActionResult(x) {
    const r = x.result || {};
    const lines = [];
    const label = tcActionLabel(x.action);
    const st = TC_ACTION_STATE_LABELS[x.state] || x.state;
    const stColor = TC_ACTION_STATE_COLORS[x.state] || 'var(--t2)';

    if (r.diverged_reason) {
        lines.push(`<div style="margin-top:6px"><b style="color:var(--y)">结论与要求不符：</b>
            <span style="white-space:pre-wrap">${escHtml(r.diverged_reason)}</span></div>`);
    }
    if (r.error) {
        lines.push(`<div style="margin-top:6px"><b style="color:var(--r)">执行机报错：</b>
            <span style="white-space:pre-wrap">${escHtml(r.error)}</span></div>`);
    }
    if (r.summary) {
        lines.push(`<div style="margin-top:6px"><b>交回的结论：</b>
            <div style="white-space:pre-wrap;margin-top:2px">${escHtml(r.summary)}</div></div>`);
    }
    if (r.disposition) {
        lines.push(`<div style="margin-top:6px;color:var(--t2)">本轮定性趋向：
            ${escHtml(TC_DISPOSITION_LABELS[r.disposition] || r.disposition)}</div>`);
    }
    if (Array.isArray(r.evidence) && r.evidence.length) {
        lines.push(`<div style="margin-top:6px"><b>本轮证据（${r.evidence.length} 条）：</b>
            ${r.evidence.map(e => `<div style="margin-top:2px">· ${escHtml(typeof e === 'string' ? e : JSON.stringify(e))}</div>`).join('')}</div>`);
    }
    if (r.blocked_reason) {
        lines.push(`<div style="margin-top:6px;color:var(--t2)">卡在哪：${escHtml(r.blocked_reason)}</div>`);
    }
    // 提交成功但内容不是当前草稿：东西发出去了，人得知道发的是哪一版，
    // 否则会以为自己在页面上改的那版已经提交。
    if (x.draft_stale_reason) {
        lines.push(`<div style="margin-top:6px"><b style="color:var(--y)">注意：</b>
            <span>${escHtml(x.draft_stale_reason)}</span>
            <div style="color:var(--t2);margin-top:2px">当前草稿若已更新，需要重新下发才会按新稿提交。</div></div>`);
    }
    if (!lines.length) {
        lines.push(`<div style="margin-top:6px;color:var(--t2)">${escHtml(x.error_text || '没有交回内容')}</div>`);
    }

    return `<div style="border:1px solid var(--bd);border-radius:8px;padding:10px 12px;margin-bottom:8px;background:var(--surface-2)">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <span style="font-size:12px;color:var(--t)"><b>${escHtml(label)}</b></span>
            <span style="font-size:11px;color:${stColor}">${escHtml(st)}</span>
            ${x.finished_at ? `<span style="font-size:11px;color:var(--t2)">${escHtml(formatDateTime(x.finished_at))}</span>` : ''}
        </div>
        <div style="font-size:12px;color:var(--t);line-height:1.7">${lines.join('')}</div>
    </div>`;
}

/**
 * 执行机没做成：这里是唯一该给「重新指示」的地方。
 *
 * 但只给这句话是没用的——人要判断"下一步让他干嘛"，就得先看清
 * 这一轮到底发生了什么、现在的结论是什么。所以这块必须把三样东西摆出来：
 *   1. 这条异常当前的定性趋向与诊断摘要（上一轮 AI 的结论）
 *   2. 本轮失败/发散动作交回的内容（它查到了什么、差在哪）
 *   3. 整个动作链的历史，看得出之前轮次做过什么
 * 这些数据后端一直在传（`item.diagnose_summary`、动作的 result），
 * 以前前端一个都没读。
 */
function tcRenderRejectFixingPane(item) {
    const it = item.item || {};
    const acts = (it.actions || []).filter(x => x.state !== 'cancelled');
    const d = item.disposition;
    const evidence = tcEvidenceList(item.disposition_evidence);
    const ds = it.diagnose_summary || null;

    // 当前结论：定性 + 处置路径 + 诊断摘要 + 证据
    const dispBlock = d ? `<div style="margin-bottom:10px">
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:4px">
            <span style="font-size:11px;color:var(--t2)">当前定性</span>
            <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:${(TC_DISPOSITION_COLORS[d] || 'var(--t2)')}22;color:${TC_DISPOSITION_COLORS[d] || 'var(--t2)'}">${escHtml(TC_DISPOSITION_LABELS[d] || d)}</span>
            ${ds && ds.disposition && ds.disposition !== d
                ? `<span style="font-size:11px;color:var(--y)">上轮回执给的是 ${escHtml(TC_DISPOSITION_LABELS[ds.disposition] || ds.disposition)}</span>` : ''}
        </div>
        <div style="font-size:12px;color:var(--t2);margin-bottom:2px">诊断摘要</div>
        <div style="font-size:12px;color:var(--t);line-height:1.7;white-space:pre-wrap;word-break:break-all">${escHtml(item.diagnosis_note || (ds && ds.summary) || '（未给出）')}</div>
        ${evidence.length ? `<div style="font-size:12px;color:var(--t2);margin-top:6px">证据链（${evidence.length} 条）</div>
        <div style="font-size:12px;color:var(--t);line-height:1.7">${evidence.map(e => `<div>· ${escHtml(typeof e === 'string' ? e : JSON.stringify(e))}</div>`).join('')}</div>` : ''}
    </div>` : '';

    // 本轮动作 + 交回的内容：失败/发散那几条排在最前，人最需要看的是它们
    const bad = acts.filter(x => x.state === 'failed' || x.state === 'diverged');
    const others = acts.filter(x => x.state !== 'failed' && x.state !== 'diverged');
    const actBlocks = [...bad, ...others].map(tcRenderActionResult).join('');

    return `<div class="tc-disp-block">
        <div style="font-size:13px;color:#e05252;margin-bottom:6px"><b>⚠ 需要你给下一步指示</b></div>
        <div style="font-size:12px;color:var(--t2);line-height:1.7;margin-bottom:12px">
            这一轮执行机没有做成（失败或结论与要求不符），需要你重新选一组动作下发。
            下面是你上一轮的要求、执行机交回的内容，判断完再选动作。
        </div>
        ${dispBlock}
        <div style="font-size:12px;color:var(--t2);margin-bottom:6px">本轮执行记录（${acts.length} 个动作）</div>
        ${actBlocks || '<div style="font-size:12px;color:var(--t2);margin-bottom:10px">（没有动作记录）</div>'}
        <div style="margin-top:10px">
            <button class="btn btn-primary" style="font-size:12px" onclick="tcEnterSupplement(tcAnomalyById(${item.id}))">选动作重新下发</button>
        </div>
    </div>`;
}

/**
 * 有趋向但没有审核行。
 *
 * **正常情况下不该走到这里**：入库时 `report_ingest.ensurePendingReviews` 会给
 * 每个有趋向的异常建待审记录；读列表时后端还会再补一次
 * （`backfillPendingReviews`）。真到这一步，只可能是刚入库/刚补完、页面拿到的是
 * 旧数据，或者是少见的写入失败。
 *
 * 所以这里不给"生成"按钮——那是让人替系统修数据，纯多余。只如实说明，
 * 并给「刷新」这一个动作：数据已经在后端补好了，刷一下就出现裁决区。
 */
function tcRenderNoReviewRow(item) {
    return `<div style="background:var(--surface-2);border-radius:8px;padding:12px">
        <div style="font-size:13px;color:var(--t);margin-bottom:6px"><b>📋 待审记录正在生成</b></div>
        <div style="font-size:12px;color:var(--t2);line-height:1.7;margin-bottom:10px">
            这条已有定性趋向（${escHtml(TC_DISPOSITION_LABELS[item.disposition] || item.disposition || '-')}），
            待审记录由系统自动创建。刷新后即可在这里裁决。
        </div>
        <dfx-button onclick="tcReloadDetailPage()" data-kind="default" data-label="刷新"></dfx-button>
    </div>`;
}

/**
 * 详情弹窗内的审核区：会话 + 提示词 + 裁决。
 *
 * 只针对**这一条**异常。会话仍是整次检查共用的那一个，靠提示词指明审的是谁。
 * 一份报告有多条待审时逐条打开，不在这里列出其他条目——那是详情页顶部
 * 「待审核 N 条」入口的事。
 */
function tcRenderReviewActions(item, rv) {
    // 已选好动作、还没下发时，动作集是空的（STAGE_ACTIONS[queued] = []），
    // 动作面板会渲染成一片空白。人看到的就是"右侧什么都没有"——
    // 这时唯一要做的事是「撤回重选」，就把它放在动作面板的位置。
    const rescind = tcRenderRescindBar(item);
    // 会话条排在最后：它是「在哪个会话里问 / 下发」这个背景信息，
    // 不是要先做的事。前面的草稿和动作才是人此刻要看的，先给结论再给环境。
    return `<div class="tc-na-sections">
        ${rescind}
        <div id="tc-review-action-panel-${item.id}">
            <div style="font-size:12px;color:var(--t2)">正在加载可选动作…</div>
        </div>
        <div class="tc-nas-hint">
            ${rescind
                ? '这一步已经定了，只能撤回重选。动作撤回后审核记录退回待审核，可以重新选。'
                : '点选即处理：选完直接落库并投递到这次检查的会话，由执行机按所选动作执行。'
                  + '「修改后提交」勾了「提交前再复核」的，AI 改完把草稿交回来你确认后再提交；'
                  + '不勾就直接提交。'}
        </div>
        <div class="tc-na-group tc-na-group-session">
            <div class="tc-na-group-h">审核会话</div>
            <div id="tc-review-session-bar" class="tc-nas-text">正在解析审核会话…</div>
            <div class="tc-nas-actions">
                <button type="button" class="tc-nas-ask" onclick="tcContinueReviewInChat(${item.id})">去会话里追问 ↗</button>
            </div>
        </div>
    </div>`;
}

/**
 * 右侧审核区直接摆出**分组动作按钮**，不再有「通过 / 驳回」这两个中间按钮。
 *
 * 用户原话：点开操作 → 又要点通过 → 又要排后续动作顺序，太繁琐。
 * 那三层的本质是：通过/驳回只是**对动作集的分类**，不是一个真实操作。
 * 现在把分类直接画成三块（issue 处理 / 经验处理 / 重新诊断），
 * 点哪个就发哪个。通过 = 选了提交类动作，驳回 = 选了重新诊断，
 * 不再需要先声明"我通过了"再声明"然后干嘛"。
 *
 * 裁决（approved/rejected）仍要落库——审核记录是审计流水，
 * 所以按钮点击时按动作反推：诊断类 → rejected，其余 → approved。
 */
async function tcFillReviewActionPanel(item, rv) {
    const box = document.getElementById(`tc-review-action-panel-${item.id}`);
    if (!box) return;
    const cat = await tcLoadActionCatalog();
    const byKey = {};
    (cat.actions || []).forEach(a => { byKey[a.key] = a; });

    // **按这条真实的阶段取动作集**，不能写死成"诊断后"。
    // 写死过一次：驳回/纠正/无需处理这几条进来看到的仍是提交区，
    // 诊断按钮根本不会出现——用户说的"驳回拆出来的去哪儿了"就是这个。
    const stage = _tcStageOf(item);
    const keys = tcStageActions(stage);
    if (!keys.length) {
        box.innerHTML = '';
        return;
    }

    // 诊断/关闭类：直接一个按钮一个意图，不需要勾选也不需要批量。
    const btnOf = k => {
        const a = byKey[k];
        if (!a) return '';
        return `<button type="button" class="tc-na-act" data-key="${escHtml(k)}"
                    title="${escHtml(a.hint || '')}"
                    onclick="tcReviewAct(${item.id},${rv.id},'${escHtml(k)}','${escHtml(stage)}')">${escHtml(a.label)}${a.need ? '<span class="tc-na-star">*</span>' : ''}</button>`;
    };

    const issueKeys = keys.filter(k => byKey[k] && (byKey[k].group || 'other') === 'issue');
    const expKeys = keys.filter(k => byKey[k] && (byKey[k].group || 'other') === 'experience');
    const diagKeys = keys.filter(k => byKey[k] && (byKey[k].group || 'other') === 'diagnose');
    // 「按我说的提交」是后台两条动作（issue / 经验），前端合成一个入口，
    // 不按普通按钮逐个渲染，所以先从 other 里摘出来。
    const userSubmitKeys = keys.filter(k => USER_SUBMIT_KEYS.includes(k));
    const otherKeys = keys.filter(k => byKey[k] && (byKey[k].group || 'other') === 'other'
        && !USER_SUBMIT_KEYS.includes(k));

    // 三段式：
    //   上  issue / 经验并列的草稿卡（固定高度、各自可勾选）
    //   中  对"勾中的那几份"做同一件事（一起提交 / 一起修改后提交）
    //   下  诊断 + 直接关闭
    //
    // 为什么上段要勾选：两稿并存时"只提 issue 不提经验"是合法组合，
    // 所以不能默认全选也不能只能二选一。勾选让一次动作覆盖多份，
    // 免去"issue 点一次、经验再点一次"两轮下发。
    // 只给**真的有草稿**的那种渲染卡片。
    // issueKeys / expKeys 是按"这一阶段允许哪些动作"派生的，不等于有草稿：
    // approve_pending 阶段本就允许 submit_issue 和 submit_exp 两者，
    // 但这条可能只有 issue 稿、没有经验稿。按 keys 建卡会渲染出一个
    // "这一轮没有经验草稿"的空框，白占半屏、还让人以为漏了什么。
    // 没有就不画，剩下的那种自然撑满整行。
    const draftPanes = [];
    const hasDraft = k => (item.artifacts || [])
        .some(a => a.kind === k && a.status === 'proposed');
    const wantKinds = [
        issueKeys.length && hasDraft('issue') ? 'issue' : null,
        expKeys.length && hasDraft('experience') ? 'experience' : null,
    ].filter(Boolean);
    // 只有一种草稿时默认勾上：没得选，让人先点一下勾选框纯属多余。
    // 两种都在时才留空白让他决定"只提 issue 还是两份一起提"。
    const autoCheck = wantKinds.length === 1;
    if (wantKinds.includes('issue')) {
        draftPanes.push(tcRenderDraftPane(item, 'issue', 'issue 草稿', issueKeys, autoCheck));
    }
    if (wantKinds.includes('experience')) {
        draftPanes.push(tcRenderDraftPane(item, 'experience', '经验草稿', expKeys, autoCheck));
    }

    const both = draftPanes.length > 1;
    const batchBar = draftPanes.length ? `
        <div class="tc-na-batch">
            <div class="tc-na-batch-top">
                <label class="tc-na-batch-pick"><input type="checkbox" id="tc-na-selectall-${item.id}"
                    onchange="tcDraftSelectAll(${item.id},this.checked)"><span>全选</span></label>
                <div class="tc-na-batch-hint" id="tc-na-batch-hint-${item.id}"></div>
            </div>
            <div class="tc-na-batch-btns">
                <button type="button" class="btn btn-primary tc-na-batch-btn"
                    onclick="tcReviewActBatch(${item.id},${rv.id},'${escHtml(stage)}','submit')">让AI直接提交</button>
                <button type="button" class="btn btn-secondary tc-na-batch-btn"
                    onclick="tcReviewActBatch(${item.id},${rv.id},'${escHtml(stage)}','revise')">让AI修改后提交</button>
            </div>
        </div>` : '';

    // 诊断类动作和"结束"类动作合成一个按钮流：本来就在同一块里，
    // 再拆成两个 tc-na-sec 会让「直接关闭」被挤到第二行去，
    // 看起来又变回"独立一组"了。
    // 专项检查的问题，有时候不是这次判错了，而是检查项本身要改（阈值/命令/通过条件）。
    // 给一个带提示词直接进修改会话的入口，人不用自己再拼一遍上下文。
    // 用 tc-na-act 而不是 btn-secondary：这一组的背景就是 surface-2，
    // 而 btn-secondary 背景同为 surface-2，放进来会和背景同色、看起来像置灰禁用。
    const specialModifyBtn = item.source === '专项检查'
        ? `<button type="button" class="tc-na-act"
              onclick="tcOpenSpecialCheckModify(${item.id})"
              title="带提示词打开专项检查修改会话，改完下一轮运维自动读取新配置">✏️ 修改该专项检查</button>`
        : '';
    // 顺序按使用频率排：人已经知道怎么办 → 直接按说的提交；不想管 → 关闭；
    // 只有确实要机器重查时才点重新诊断。
    const userSubmitBtn = userSubmitKeys.length
        ? `<button type="button" class="tc-na-act"
              title="你直接给 issue / 经验内容，跳过重新诊断和草稿生成"
              onclick="tcOpenUserSubmit(${item.id},${rv.id},'${escHtml(stage)}')">按我说的提交</button>`
        : '';
    const lowerBtns = userSubmitBtn
        + [...otherKeys, ...diagKeys].map(btnOf).join('') + specialModifyBtn;
    const lower = lowerBtns
        ? `<div class="tc-na-sec"><div class="tc-na-sec-b">${lowerBtns}</div></div>`
        : '';

    // 已下达但还没执行时，提交动作是禁的——这里要明确告诉人"卡在哪、怎么退"，
    // 否则他只会看到按钮消失、不知道为什么。
    const rescindBar = tcRenderRescindBar(item);

    // 两块，不是三块：
    //
    //   上  处理草稿 —— 草稿卡 + 全选/直接提交/修改后提交，同一个框里。
    //       批量按钮操作的就是上面那几张卡的勾选，它们是**一件事**：
    //       "对这份草稿做个了断"。拆成两段会让人以为"直接提交"和
    //       "重新诊断"是同一层级的三个并列选择。
    //   下  不同意这个结论 —— 重新诊断 / 按方向重查 / 结束。
    //       这组的共同点是"推翻当前结论"，跟提交草稿是两回事。
    //
    // 没有草稿时上块整个不出现（下段独占），而不是留一个空框。
    // failed 草稿不进批量提交（它们需要逐条重试），但必须显示出来。
    const failedBlock = tcRenderFailedDrafts(item);
    box.innerHTML = (draftPanes.length || failedBlock)
        ? `${rescindBar}
           ${draftPanes.length ? `<div class="tc-na-group tc-na-group-drafts">
               <div class="tc-na-group-h tc-na-group-h-accept">✓ 基本认可结论，并处理草稿</div>
               <div class="tc-na-draft-row ${both ? 'two' : 'one'}">${draftPanes.join('')}</div>
               ${batchBar}
           </div>` : ''}
           ${failedBlock}
           ${lower ? `<div class="tc-na-group tc-na-group-lower">
               <div class="tc-na-group-h tc-na-group-h-reject">✕ 不同意这个结论</div>
               ${lower}
           </div>` : ''}`
        : `<div class="tc-na-sections">${rescindBar}${lower || '<div style="font-size:12px;color:var(--r)">当前阶段没有可选动作</div>'}</div>`;

    tcUpdateBatchHint(item.id);
}

/**
 * 「已下达、还没执行」的提示条 + 撤回按钮。
 *
 * 撤回只对 queued 且未被批投递出去的动作开放（服务端 rescindActions 判），
 * 一旦 running 就只提示"已下发、等回执"，不给假按钮。
 */
function tcRenderRescindBar(item) {
    const it = item && item.item;
    if (!it) return '';
    const live = (it.actions || []).filter(x => x.state !== 'cancelled' && x.state !== 'done');
    const queued = live.filter(x => x.state === 'queued');
    const running = live.filter(x => x.state === 'running');

    if (running.length) {
        return `<div class="tc-na-rescind ro">
            <div><b>${escHtml(running.map(x => tcActionLabel(x.action)).join('、'))}</b> 已下发给执行机，等回执；此时不能再改。</div>
            <div class="tc-na-rescind-note">若需中止，请联系执行机侧停掉，或等它回执后按新结论重新处理。</div>
        </div>`;
    }
    if (!queued.length) return '';
    // 撤回按组：一组动作是有先后的（先改草稿再提交），撤一半剩下的那条没法单独执行
    const groups = [...new Set(queued.map(x => x.group_id).filter(Boolean))];
    const arg = groups.length === 1 ? `'${escHtml(groups[0])}'` : "''";
    return `<div class="tc-na-rescind">
        <div><b>${escHtml(queued.map(x => tcActionLabel(x.action)).join('、'))}</b> 已选好、还没下发。</div>
        <div class="tc-na-rescind-note">这一步已经锁定，不能再改；要换做法就撤回。</div>
        <button type="button" class="btn btn-secondary tc-na-rescind-btn"
            onclick="tcUndoActions(${it.id},${arg})">撤回，重新选</button>
    </div>`;
}

/** 草稿正文：按空行分段，纯文本渲染——草稿是给人读的，不做 markdown 解析 */
function tcDraftBodyHtml(art) {
    const p = art.payload || {};
    const title = p.title || '';
    const body = p.body_md || '';
    const paras = body.split(/\n{2,}/).filter(Boolean).map(seg =>
        `<div class="tc-na-draft-p">${escHtml(seg)}</div>`).join('');
    return `<div class="tc-na-draft-t">${escHtml(title)}</div>${paras || '<div class="tc-na-draft-p">（无正文）</div>'}`;
}

/** 经验草稿的操作类型：只有显式 update 才算修改，旧草稿回退为新增 */
function tcDraftOperation(art) {
    const p = art.payload || {};
    return art.kind === 'experience' && p.operation === 'update' ? 'update' : 'create';
}

/** 新增/修改标签（只给经验草稿加） */
function tcDraftOperationBadge(art) {
    if (art.kind !== 'experience') return '';
    const op = tcDraftOperation(art);
    return `<span class="tc-na-draft-op is-${op}">${op === 'update' ? '修改' : '新增'}</span>`;
}

/** 修改点：修改草稿必须展示；旧草稿没有修改点时给出明确提示 */
function tcDraftChangePointsHtml(art) {
    if (art.kind !== 'experience' || tcDraftOperation(art) !== 'update') return '';
    const p = art.payload || {};
    const points = Array.isArray(p.change_points)
        ? p.change_points.map(x => String(x).trim()).filter(Boolean) : [];
    const target = p.target_experience_id || p.experience_id || '';
    const title = '修改点' + (target ? `（目标经验 ${escHtml(target)}）` : '');
    if (!points.length) {
        return `<div class="tc-na-draft-cps is-missing">
            <div class="tc-na-draft-cps-h">${title}</div>
            <div class="tc-na-draft-cps-empty">缺修改点，不能提交；请重新起草并写清改了哪几处。</div>
        </div>`;
    }
    const lis = points.map(pt => `<li>${escHtml(pt)}</li>`).join('');
    return `<div class="tc-na-draft-cps">
        <div class="tc-na-draft-cps-h">${title}</div>
        <ul>${lis}</ul>
    </div>`;
}

/** 草稿卡底部那行元信息：issue 看 labels/repo，经验看适用场景 */
/** 仓库短名：「群组/项目」或末两段，长 URL 不进单行元信息。 */
function tcRepoShortName(repo) {
    if (repo && typeof repo === 'object') {
        if (repo.name) return String(repo.name);
        repo = repo.project || '';
    }
    if (!repo) return '';
    const parts = String(repo).replace(/^https?:\/\/[^/]+\//, '').replace(/\/+$/, '').split('/');
    return parts.slice(-2).join('/');
}

function tcDraftMetaText(art) {
    const p = art.payload || {};
    if (art.kind === 'issue') {
        const parts = [];
        if (Array.isArray(p.labels) && p.labels.length) parts.push('标签：' + p.labels.join(', '));
        const repoName = art.repoName || (p.repo && typeof p.repo === 'object'
            ? (p.repo.name || tcRepoShortName(p.repo.project)) : tcRepoShortName(p.repo));
        if (repoName) parts.push('仓库：' + repoName);
        if (p.assignee_override) parts.push('指派人：' + p.assignee_override);
        else if (art.assignee) parts.push('指派人：' + art.assignee + '（默认）');
        return parts.join(' · ') || '未指定标签/仓库';
    }
    const parts = [];
    if (p.applicable_scenario) parts.push('适用：' + p.applicable_scenario);
    if (p.trigger_condition) parts.push('触发：' + p.trigger_condition);
    return parts.join(' · ') || '经验草稿';
}

/**
 * issue 草稿的来源行：巡检链接 + 异常 ID + 「#序号 检查项 · N/M 节点未通过」。
 * 问题在 GitLab 定位完后，点链接能直接回到原巡检去更新经验。
 */
function tcDraftSourceHtml(anomaly) {
    const a = anomaly || {};
    const brief = tcAnomalyBrief(a);
    const resultNo = (typeof testclawDetailId !== 'undefined' && testclawDetailId) || '';
    const parts = [];
    if (resultNo) {
        parts.push(`巡检 <a href="/#testclaw-detail?id=${encodeURIComponent(resultNo)}"`
            + ` target="_blank">#${escHtml(resultNo)}</a>`);
    }
    if (a.id) parts.push(`异常 #${escHtml(a.id)}`);
    const tail = brief ? ` · ${escHtml(brief)}` : '';
    return `<div class="tc-na-draft-src">来源：${parts.join(' · ') || '本巡检'}${tail}</div>`;
}

/** 全选 / 全不选 */
function tcDraftSelectAll(anomalyId, on) {
    document.querySelectorAll('#tc-review-action-panel-' + anomalyId + ' .tc-na-draft-cb')
        .forEach(cb => { cb.checked = !!on; });
    tcUpdateBatchHint(anomalyId);
}

/** 读出当前勾了哪几类草稿 */
function tcSelectedDraftKinds(anomalyId) {
    const box = document.getElementById('tc-review-action-panel-' + anomalyId);
    if (!box) return [];
    return [...box.querySelectorAll('.tc-na-draft-cb')]
        .filter(cb => cb.checked)
        .map(cb => cb.dataset.kind);
}

/** 勾选变了就刷新底部提示与按钮可用性 */
function tcUpdateBatchHint(anomalyId) {
    const hint = document.getElementById('tc-na-batch-hint-' + anomalyId);
    const box = document.getElementById('tc-review-action-panel-' + anomalyId);
    if (!box) return;
    const kinds = tcSelectedDraftKinds(anomalyId);
    const all = [...box.querySelectorAll('.tc-na-draft-cb')];
    const allCb = document.getElementById('tc-na-selectall-' + anomalyId);
    if (allCb) allCb.checked = all.length > 0 && kinds.length === all.length;

    box.querySelectorAll('.tc-na-batch-btn').forEach(b => {
        b.disabled = kinds.length === 0;
        b.style.opacity = kinds.length === 0 ? '0.5' : '';
        b.style.cursor = kinds.length === 0 ? 'not-allowed' : 'pointer';
    });
    if (hint) {
        const names = kinds.map(k => TC_ARTIFACT_KIND_LABELS[k] || k);
        hint.textContent = kinds.length
            ? `将处理：${names.join(' + ')}`
            : '勾选上面的草稿后，这里的按钮才会生效';
    }
}

/**
 * 批量动作：把勾中的每种草稿各映射成一个提交类动作，一次 decide 下发。
 *
 * 后端 `planActions` 本来就接受动作数组（只有 close_ignore 排他），
 * 所以「issue + 经验一起提」不需要新接口，一次请求即可。
 *
 * mode:
 *   submit → submit_issue / submit_exp
 *   revise → revise_then_submit_issue / revise_then_submit_exp（需要方向，
 *            弹一次输入框，同一段方向文字用于所有勾选的草稿）
 */
async function tcReviewActBatch(anomalyId, reviewId, stage, mode) {
    const kinds = tcSelectedDraftKinds(anomalyId);
    if (!kinds.length) {
        showToast('先勾选要处理的草稿', 'error');
        return;
    }
    const MAP = {
        submit: { issue: 'submit_issue', experience: 'submit_exp' },
        revise: { issue: 'revise_then_submit_issue', experience: 'revise_then_submit_exp' },
    };
    const actions = kinds.map(k => MAP[mode][k]).filter(Boolean);
    if (!actions.length) return;

    let note = null;
    let reviewBeforeSubmit = false;
    if (mode === 'revise') {
        const picked = await tcPickActionParam({
            title: '修改后提交：告诉 AI 怎么改',
            need: 'note',
            hint: '写清要改什么（比如"补上复现步骤""结论写严谨一点"）。'
                + '勾选的草稿都会按这段方向改。',
            allowReviewCheckbox: true,
        });
        if (!picked) return;
        note = picked.note;
        reviewBeforeSubmit = !!picked.review_before_submit;
        if (!String(note || '').trim()) {
            showToast('要写清改什么，AI 才知道往哪改', 'error');
            return;
        }
    }

    const isDiagnose = actions.some(a => a === 'diagnose');
    await tcSubmitDecide(anomalyId, reviewId, {
        status: isDiagnose ? 'rejected' : 'approved',
        stage: stage || undefined,
        note: note || null,
        action: {
            action: actions,
            note: note || null,
            review_before_submit: reviewBeforeSubmit,
        },
    });
}

/**
 * 一栏草稿：固定高度的正文 + 勾选框 +（单稿时）该稿自己的两个动作。
 *
 * 正文用 fixed 高度滚动，两稿并列时左右顶端对齐、高度一致，
 * 不会因为一边正文长一边短把版面拉歪。
 */
/**
 * 一份草稿卡。调用方已经确认这种 kind 确实有 proposed 草稿——
 * 没有的 kind 根本不建卡（见 tcFillReviewActionPanel），所以这里不再画空态。
 */
function tcRenderDraftPane(item, kind, label, actKeys, checked) {
    const art = (item.artifacts || [])
        .filter(a => a.kind === kind && a.status === 'proposed')
        .sort((x, y) => y.id - x.id)[0];
    if (!art) return '';

    const head = `<div class="tc-na-draft-h">
        <label class="tc-na-draft-pick">
            <input type="checkbox" class="tc-na-draft-cb" data-kind="${kind}"${checked ? ' checked' : ''}
                onchange="tcUpdateBatchHint(${item.id})">
            <b>${escHtml(label)}</b>
        </label>
        <span class="tc-na-draft-h-right">
            ${tcDraftOperationBadge(art)}
            <span class="tc-na-draft-id">#${art.id}</span>
        </span>
    </div>`;

    const bodyHtml = tcDraftBodyHtml(art);
    const changeHtml = tcDraftChangePointsHtml(art);

    // 正文区留成可切换的两态：view 显示渲染结果，edit 是原地展开的编辑表单。
    // 用两次 prompt() 改草稿太糙——不能换行、看不到结构、取消一半还丢输入，
    // 而且标题和正文分开问，人改完正文想回头调标题已经没机会了。
    return `<div class="tc-na-draft" data-kind="${kind}" id="tc-draft-${art.id}">${head}${changeHtml}
        <div class="tc-na-draft-body">${kind === 'issue' ? tcDraftSourceHtml(item) : ''}${bodyHtml}</div>
        <div class="tc-na-draft-editbox" hidden></div>
        <div class="tc-na-draft-foot">
            <span class="tc-na-draft-meta">${escHtml(tcDraftMetaText(art))}</span>
            <span class="tc-na-draft-acts">
                <a href="javascript:void(0)" class="tc-na-draft-edit"
                    onclick="tcBeginEditArtifact(${art.id},${item.id})">✎ 手动编辑</a>
            </span>
        </div>
    </div>`;
}

/**
 * 取这条当前的真实阶段。
 *
 * 详情接口已经现推好 `item.stage`（deriveStage 的结果），优先用它；
 * 兜底按 diagnose_state 估——**绝不能兜成 review_pending_diagnosed**，
 * 那会让未诊断/驳回的条目看到提交按钮并被后端 400 拒掉。
 */
function _tcStageOf(anomaly) {
    const it = (anomaly && anomaly.item) || {};
    if (it.stage) return it.stage;
    return it.diagnose_state === 'settled'
        ? 'review_pending_diagnosed' : 'review_pending_undiagnosed';
}

/**
 * 点了右侧某个动作按钮：需要参数就弹出参数面板，不需要就直接发。
 *
 * 裁决按动作**反推**（不是让人先选）：
 *   诊断类（diagnose）→ rejected（等于"驳回，让 AI 重查"）
 *   其余              → approved
 * 这个反推只影响审核记录的状态字段（审计用），不改变执行链。
 */
async function tcReviewAct(anomalyId, reviewId, key, stage) {
    const cat = await tcLoadActionCatalog();
    const meta = (cat.actions || []).find(a => a.key === key) || {};
    let note = null;
    let targetDisposition = null;
    let reviewBeforeSubmit = false;

    // need 是必填参数，optionalTarget 是选填的方向（只有 diagnose）。
    // 两者都要开面板，区别在面板里方向可不可以不选。
    if (meta.need || meta.optionalTarget) {
        const picked = await tcPickActionParam({
            title: (meta.label || key) + '：补一个信息',
            need: meta.need,
            optionalTarget: !!meta.optionalTarget,
            hint: meta.hint,
            allowReviewCheckbox: REVIEW_CHECKBOX_ACTIONS.includes(key),
        });
        if (!picked) return;
        note = picked.note;
        targetDisposition = picked.target_disposition;
        reviewBeforeSubmit = !!picked.review_before_submit;
    }

    const isDiagnose = key === 'diagnose';
    await tcSubmitDecide(anomalyId, reviewId, {
        status: isDiagnose ? 'rejected' : 'approved',
        // 用这条自己的阶段，不是写死"诊断后"——驳回/纠正/未诊断
        // 的诊断动作会被阶段闸门拒掉（ACTION_NOT_ALLOWED）
        stage: stage || undefined,
        note: note || null,
        action: {
            action: [key],
            note: note || null,
            target_disposition: targetDisposition || null,
            review_before_submit: reviewBeforeSubmit,
        },
    });
}

/**
 * 「按我说的提交」：人来给 issue / 经验的正文和目标，跳过重新诊断和草稿生成。
 *
 * 为什么单独做入口：重新诊断→生成草稿→再审批这条链路适合"让机器查"，但人
 * 已经知道结论和处理办法时，每步都在重复人脑里的东西。这里把人的指令直接
 * 变成下发 note，执行机只负责按内容创建并提交。
 *
 * 两类产物可同时选；勾选后才滑出各自的字段，避免一上来就是一大片表单。
 */
async function tcOpenUserSubmit(anomalyId, reviewId, stage) {
    // 仓库列表来自现有 GitLab 配置，和 issue 草稿编辑用的是同一份
    const cfg = await tcLoadGitlabIssueRepos();
    const repos = (cfg && cfg.repos) || [];
    const repoOpts = repos.length
        ? repos.map(r => `<option value="${escHtml(r.project)}"
              data-assignee="${escHtml(r.default_assignee || '')}">${escHtml(r.name || r.project)}</option>`).join('')
        : '<option value="">（未配置仓库，请先在系统配置里维护 GitLab issue 仓库）</option>';
    const m = document.createElement('div');
    m.id = 'tc-user-submit-modal';
    m.className = 'modal show';
    m.innerHTML = `<div class="mb" style="max-width:780px">
        <div class="mh"><h2><span class="icon">✍️</span> 按我说的提交</h2>
            <button class="tc-modal-close" onclick="tcCloseUserSubmit()" title="关闭">×</button></div>
        <div class="mb2" style="padding:4px 18px 16px">
            <div style="font-size:12px;color:var(--t2);line-height:1.6;margin-bottom:12px">
                直接按你写的内容创建并提交，不再重新诊断、不生成草稿。两类可以同时选。
            </div>
            <div style="display:flex;gap:12px;align-items:flex-start;flex-wrap:wrap">
                <div style="flex:1;min-width:260px;border:1px solid var(--bd);border-radius:8px;padding:10px;background:var(--surface-2)">
                    <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer">
                        <input type="checkbox" id="tc-us-exp" onchange="tcUserSubmitToggle('exp')"> 提交经验
                    </label>
                    <div id="tc-us-exp-fields" style="display:none;margin-top:10px">
                        <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:12px;color:var(--t)">
                            <span style="flex:none">是否临时经验</span>
                            <select id="tc-us-exp-temp" onchange="tcUserSubmitToggle('temp')"
                                style="flex:1;padding:4px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--bg);color:var(--t)">
                                <option value="no" selected>否</option>
                                <option value="yes">是</option>
                            </select>
                        </div>
                        <div id="tc-us-exp-temp-fields" style="display:none;margin-bottom:8px;padding:8px;border:1px dashed var(--bd);border-radius:6px">
                            <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;font-size:12px;color:var(--t)">
                                <span style="flex:none">有效时长</span>
                                <select id="tc-us-exp-weeks"
                                    style="flex:1;padding:4px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--bg);color:var(--t)">
                                    ${[1,2,3,4,6,8,12].map(w => `<option value="${w}"${w === 2 ? ' selected' : ''}>${w} 周</option>`).join('')}
                                </select>
                            </div>
                            <div style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--t)">
                                <span style="flex:none">仅适用当前相关环境</span>
                                <select id="tc-us-exp-env"
                                    style="flex:1;padding:4px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--bg);color:var(--t)">
                                    <option value="yes" selected>是</option>
                                    <option value="no">否</option>
                                </select>
                            </div>
                        </div>
                        <textarea id="tc-us-exp-desc" rows="5" placeholder="经验说明：现象、原因、处理办法、适用条件…"
                            style="width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--bd);border-radius:4px;background:var(--bg);color:var(--t);font-size:12px;line-height:1.6;resize:vertical"></textarea>
                    </div>
                </div>
                <div style="flex:1;min-width:260px;border:1px solid var(--bd);border-radius:8px;padding:10px;background:var(--surface-2)">
                    <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:600;cursor:pointer">
                        <input type="checkbox" id="tc-us-issue" onchange="tcUserSubmitToggle('issue')"> 提交 issue
                    </label>
                    <div id="tc-us-issue-fields" style="display:none;margin-top:10px">
                        <div style="font-size:12px;color:var(--t);margin-bottom:4px">仓库</div>
                        <select id="tc-us-issue-repo" onchange="tcUserSubmitRepoChange(this)"
                            style="width:100%;box-sizing:border-box;padding:5px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--bg);color:var(--t);font-size:12px;margin-bottom:8px">
                            ${repoOpts}
                        </select>
                        <div style="font-size:12px;color:var(--t);margin-bottom:4px">指派人</div>
                        <input id="tc-us-issue-assignee" placeholder="留空则用仓库默认指派人"
                            style="width:100%;box-sizing:border-box;padding:5px 8px;border:1px solid var(--bd);border-radius:4px;background:var(--bg);color:var(--t);font-size:12px;margin-bottom:8px">
                        <div style="font-size:12px;color:var(--t);margin-bottom:4px">说明</div>
                        <textarea id="tc-us-issue-desc" rows="5" placeholder="issue 说明：现象、复现步骤、影响、期望行为…"
                            style="width:100%;box-sizing:border-box;padding:8px;border:1px solid var(--bd);border-radius:4px;background:var(--bg);color:var(--t);font-size:12px;line-height:1.6;resize:vertical"></textarea>
                    </div>
                </div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px">
                <button type="button" class="btn btn-secondary" onclick="tcCloseUserSubmit()">取消</button>
                <button type="button" class="btn btn-primary" id="tc-us-submit"
                    onclick="tcUserSubmitConfirm(${anomalyId},${reviewId},'${escHtml(stage || '')}',this)">确认提交</button>
            </div>
        </div>
    </div>`;
    document.body.appendChild(m);
}

function tcUserSubmitToggle(kind) {
    if (kind === 'exp') {
        const on = document.getElementById('tc-us-exp').checked;
        document.getElementById('tc-us-exp-fields').style.display = on ? 'block' : 'none';
    } else if (kind === 'issue') {
        const on = document.getElementById('tc-us-issue').checked;
        document.getElementById('tc-us-issue-fields').style.display = on ? 'block' : 'none';
    } else if (kind === 'temp') {
        const on = document.getElementById('tc-us-exp-temp').value === 'yes';
        document.getElementById('tc-us-exp-temp-fields').style.display = on ? 'block' : 'none';
    }
}

/** 切仓库时把人没手动改过的指派人带成该仓库默认值 */
function tcUserSubmitRepoChange(sel) {
    const input = document.getElementById('tc-us-issue-assignee');
    const opt = sel.options[sel.selectedIndex];
    const dft = opt ? (opt.getAttribute('data-assignee') || '') : '';
    if (!input.value.trim() || input.dataset.auto === '1') {
        input.value = dft;
        input.dataset.auto = '1';
    }
}

function tcCloseUserSubmit() {
    const m = document.getElementById('tc-user-submit-modal');
    if (m) m.remove();
}

async function tcUserSubmitConfirm(anomalyId, reviewId, stage, btn) {
    const expOn = !!(document.getElementById('tc-us-exp') || {}).checked;
    const issueOn = !!(document.getElementById('tc-us-issue') || {}).checked;
    if (!expOn && !issueOn) {
        showToast('至少选择"提交经验"或"提交 issue"其中之一', 'error');
        return;
    }
    const expDesc = (document.getElementById('tc-us-exp-desc') || {}).value?.trim() || '';
    const issueDesc = (document.getElementById('tc-us-issue-desc') || {}).value?.trim() || '';
    if (expOn && !expDesc) { showToast('请填写经验说明', 'error'); return; }
    if (issueOn && !issueDesc) { showToast('请填写 issue 说明', 'error'); return; }

    const actions = [];
    const parts = ['【审核人指定内容·直接提交】不要重新诊断、不要复用旧草稿，按以下内容创建并提交：'];
    if (issueOn) {
        const repo = (document.getElementById('tc-us-issue-repo') || {}).value || '';
        if (!repo) { showToast('请选择 issue 仓库', 'error'); return; }
        const assignee = (document.getElementById('tc-us-issue-assignee') || {}).value?.trim() || '';
        actions.push('submit_user_issue');
        parts.push('[issue]');
        parts.push(`仓库：${repo}`);
        parts.push(`指派人：${assignee || '未指定（使用仓库默认指派人）'}`);
        parts.push('说明：');
        parts.push(issueDesc);
    }
    if (expOn) {
        const temp = (document.getElementById('tc-us-exp-temp') || {}).value === 'yes';
        const weeks = (document.getElementById('tc-us-exp-weeks') || {}).value || '2';
        const envScope = (document.getElementById('tc-us-exp-env') || {}).value !== 'no';
        actions.push('submit_user_exp');
        parts.push('[经验]');
        parts.push(`临时经验：${temp ? `是（有效期 ${weeks} 周）` : '否'}`);
        parts.push(`适用范围：${envScope ? '仅当前相关环境' : '不限环境'}`);
        parts.push('说明：');
        parts.push(expDesc);
    }
    const note = parts.join('\n');

    if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
    const ok = await tcSubmitDecide(anomalyId, reviewId, {
        status: 'approved',
        stage: stage || undefined,
        note,
        action: {
            action: actions,
            note,
            review_before_submit: false,
        },
    });
    if (ok) {
        tcCloseUserSubmit();
    } else if (btn) {
        btn.disabled = false;
        btn.textContent = '确认提交';
    }
}

/**
 * 发一次裁决请求。单动作和批量动作共用，避免两处各写一份 body 拼装。
 *
 * `action.action` 可以是数组：提交 issue 与经验是合法的并行组合，
 * 一次请求就把两条动作都记下，不必分两轮下发。
 */
async function tcSubmitDecide(anomalyId, reviewId, payload) {
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/reviews/${reviewId}/decide`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        const r = await resp.json().catch(() => ({}));
        if (!resp.ok || r.success === false) {
            showToast(r.message || `提交失败（${resp.status}）`, 'error');
            return false;
        }
        // 「直接关闭」不经执行机（后端已落终态并收口 lifecycle），
        // 再写"等整批下发"就是假话——人以为还有后续，其实这条已经完了。
        const acts = (payload.action && payload.action.action) || [];
        const onlyClose = acts.length === 1 && acts[0] === 'close_ignore';
        showToast(onlyClose ? '已关闭，这条不需要执行机处理' : '已记录，等整批下发给执行机',
            'success');
        // 两处都要重拉：详情给动作行（撤回条靠它判断有没有 queued），
        // 审核列表给 pending_actions（下发预览靠它列内容）。
        // 只拉详情的话，预览里会缺刚选的动作，看起来像没记上。
        await loadTestclawDetailInfo();
        await tcLoadReviews();
        // 在哪个窗口裁决的，就留在哪个窗口刷新。这里原来固定开详情弹窗，
        // 在逐条审核里点完动作会叠一层详情，而且两个弹窗都渲染
        // `#tc-review-session-bar` / `#tc-review-action-panel-<id>`，
        // 重复 id 让 getElementById 只填先出现的那个，另一个永远停在
        // 「正在加载可选动作…」。
        await tcRefreshReviewWindows(anomalyId);
        return true;
    } catch (e) {
        showToast(e.message || '提交失败', 'error');
        return false;
    }
}

/**
 * 参数面板（动作已定，只差方向/理由）。
 *
 * 「重新诊断」在所有入口共用这一个：待审核右栏（`tcReviewAct`）、
 * 补充处理/纠正（`tcEnterSupplement`、`tcOpenCorrection`）都是它。
 * 以前还有一套"先选动作再填参数"的两段式（`tcPickNextAction`），
 * 但那些入口的可选动作只有一个，中间那一步没有信息量，已删除。
 */
/** 这几个动作的参数面板上多一个「提交前再复核」勾选框 */
const REVIEW_CHECKBOX_ACTIONS = ['revise_then_submit_issue', 'revise_then_submit_exp'];
// 后台是两条动作，页面只显示一个「按我说的提交」按钮：勾选式弹窗决定提交哪种。
const USER_SUBMIT_KEYS = ['submit_user_issue', 'submit_user_exp'];

/** 参数面板当前选中的方向；null = 不限方向 */
let _tcTargetDisp = null;

function tcPickActionParam(o) {
    return new Promise(resolve => {
        _tcParamResolve = resolve;
        // 三档：必填方向 / 选填方向 / 无方向。选填时默认不选，人点了才带值。
        _tcTargetDisp = o.need === 'disposition' ? 'product_issue' : null;
        const needDisp = o.need === 'disposition';
        const optDisp = !!o.optionalTarget;
        const showDisp = needDisp || optDisp;
        const m = document.createElement('div');
        m.id = 'tc-param-modal';
        m.className = 'modal show';
        m.innerHTML = `<div class="mb" style="max-width:560px">
            <div class="mh"><h2><span class="icon">✏️</span> ${escHtml(o.title || '补充信息')}</h2>
                <button class="tc-modal-close" onclick="tcCancelParam()" title="关闭" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button></div>
            <div class="mb2" style="padding:4px 18px 14px">
                ${o.hint ? `<div style="font-size:12px;color:var(--t2);margin-bottom:10px;line-height:1.6">${escHtml(o.hint)}</div>` : ''}
                ${showDisp ? `<div class="tc-na-param-box">
                    <div class="tc-na-param-t">${needDisp ? '方向' : '方向<span class="tc-na-opt">（选填：不选就自由排查）</span>'}</div>
                    <div class="tc-na-seg">
                        ${optDisp ? `<button type="button" class="tc-na-seg-b${_tcTargetDisp === null ? ' on' : ''}"
                            data-v="" onclick="tcPickDisp('')">不限方向</button>` : ''}
                        <button type="button" class="tc-na-seg-b${_tcTargetDisp === 'product_issue' ? ' on' : ''}"
                            data-v="product_issue" onclick="tcPickDisp('product_issue')">产品问题</button>
                        <button type="button" class="tc-na-seg-b${_tcTargetDisp === 'non_product_issue' ? ' on' : ''}"
                            data-v="non_product_issue" onclick="tcPickDisp('non_product_issue')">非产品问题</button>
                        <button type="button" class="tc-na-seg-b${_tcTargetDisp === 'undetermined' ? ' on' : ''}"
                            data-v="undetermined" onclick="tcPickDisp('undetermined')">定不了，需要补信息</button>
                    </div>
                </div>` : ''}
                <div class="tc-na-note-wrap">
                    <div class="tc-na-note-t">说明${showDisp ? '（选填，AI 会参考）' : '（必填）'}</div>
                    <textarea id="tc-param-note" rows="3" class="tc-na-note"
                        placeholder="具体要改哪里"></textarea>
                </div>
                ${o.allowReviewCheckbox ? `<label class="tc-na-opt tc-na-check" for="tc-param-review"
                    title="勾上：AI 改完先把草稿交回来给你看，你确认后才提交">
                    <input type="checkbox" id="tc-param-review">
                    <span>提交前再复核</span>
                </label>` : ''}
            </div>
            <div class="mf">
                <dfx-button onclick="tcCancelParam()" data-kind="default" data-label="取消"></dfx-button>
                <dfx-button onclick="tcConfirmParam()" data-kind="primary" data-label="确定"></dfx-button>
            </div>
        </div>`;
        document.body.appendChild(m);
        m.addEventListener('click', e => { if (e.target === m) tcCancelParam(); });
        const ta = m.querySelector('#tc-param-note');
        if (ta) ta.focus();
    });
}

let _tcParamResolve = null;

/**
 * 参数面板里的「方向」分段按钮。
 *
 * 面板是用 innerHTML 拼出来的，按钮的 onclick 指向的就是这个函数；
 * 之前漏了这一层，按钮点了直接 `tcPickDisp is not defined`，
 * 方向一直停在默认值上，人以为"方向选项改不了"。
 *
 * 传空串 = 不限方向（把值置回 null，而不是留一个空字符串，
 * 否则提交时会被当成一个真实方向带下去）。
 */
function tcPickDisp(v) {
    _tcTargetDisp = v || null;
    const box = document.querySelector('#tc-param-modal .tc-na-param-box');
    if (!box) return;
    box.querySelectorAll('.tc-na-seg-b').forEach(btn => {
        const on = (btn.dataset.v || '') === (v || '');
        btn.classList.toggle('on', on);
    });
}

function tcCancelParam() {
    const m = document.getElementById('tc-param-modal');
    if (m) m.remove();
    _tcTargetDisp = null;
    const r = _tcParamResolve;
    _tcParamResolve = null;
    if (r) r(null);
}

function tcConfirmParam() {
    const ta = document.getElementById('tc-param-note');
    const note = (ta && ta.value || '').trim();
    // 必填说明的动作才卡空值；带方向的（改定性/诊断）说明本来就可选
    const box = document.querySelector('#tc-param-modal .tc-na-param-box');
    if (!box && !note) { showToast('这个动作需要写清要改什么', 'warning'); return; }
    const cb = document.getElementById('tc-param-review');
    const out = { note: note || null,
        review_before_submit: !!(cb && cb.checked),
        target_disposition: box ? (_tcTargetDisp || null) : null };
    const m = document.getElementById('tc-param-modal');
    if (m) m.remove();
    _tcTargetDisp = null;
    const r = _tcParamResolve;
    _tcParamResolve = null;
    if (r) r(out);
}

/** 详情弹窗打开后填充会话状态条（有原会话复用，没有则如实说明） */
async function tcFillReviewSessionBar() {
    const bar = document.getElementById('tc-review-session-bar');
    if (!bar) return;
    try {
        const s = await tcResolveReviewSession();
        if (s.reused) {
            bar.innerHTML = `<span>复用本次检查的原会话</span>
                <code class="tc-nas-id">${escHtml(s.threadId || '')}</code>
                <span class="tc-nas-note">带完整原始上下文，可先追问再裁决</span>`;
        } else {
            bar.innerHTML = `<span class="tc-nas-warn">⚠ 本次检查不是平台下发，没有可复用的原会话；
                AI 只能依据报告数据回答（无原始上下文）。</span>`;
        }
    } catch (e) {
        bar.innerHTML = `<span style="color:var(--r)">解析审核会话失败：${escHtml(e.message)}</span>`;
    }
}

// ============== 定性趋向 + 审核（新方案） ==============
//
// 三套词严格分开，页面上必须并排显示、不许混：
//   判定 verdict            机器算的（已有）
//   定性趋向 disposition    AI 排查后"倾向于是/不是产品问题"（新）
//   审核 status             人对该趋向的裁决（新）
// 趋向只把不确定往一个方向推一步，不覆盖判定。人不同意就驳回，AI 重查再提审。

const TC_DISPOSITION_LABELS = {
    product_issue: '产品问题',
    non_product_issue: '非产品问题',
    undetermined: '待定',
};
const TC_DISPOSITION_COLORS = {
    product_issue: 'var(--r)',
    non_product_issue: 'var(--g)',
    undetermined: 'var(--y)',
};
// 处置路径：只有"非产品问题"走经验沉淀，其余（产品问题/待定）一律提 issue 让开发排查
const TC_DISPOSITION_PATH = {
    product_issue: '提 issue',
    non_product_issue: '沉淀经验',
    undetermined: '提 issue',
};
const TC_REVIEW_STATUS_LABELS = {
    pending: '待审核',
    approved: '已通过',
    rejected: '已驳回',
    superseded: '已作废',
};
const TC_REVIEW_STATUS_COLORS = {
    pending: 'var(--y)',
    approved: 'var(--g)',
    rejected: 'var(--r)',
    superseded: 'var(--t2)',
};
const TC_CONFIDENCE_LABELS = { high: '高可信', medium: '中可信', low: '低可信' };
// 结构化论证（disposition_argument）里的枚举。技能输出是英文，页面统一转中文，
// 未知值原样展示，不做猜测。
const TC_REASONING_LABELS = {
    deduction: '演绎推理',
    abduction: '溯因推理',
    induction: '归纳推理',
};
const TC_WARRANT_STRENGTH = { strong: '强', moderate: '中', weak: '弱' };
const TC_HYPO_STATUS = {
    adopted: { label: '✓ 采纳', color: 'var(--g)' },
    rejected: { label: '✗ 排除', color: 'var(--t2)' },
    unverified: { label: '? 未验证', color: 'var(--y)' },
};

// 审核裁决之后，执行机处理到哪一步。和审核状态严格分开：
// status 是"人怎么判的"，processing 是"判完之后 AI 干完没有"。
const TC_PROCESS_LABELS = {
    not_required: '未下发',
    pending: '待下发',
    processing: 'AI 处理中',
    done: '已处理',
    failed: '处理失败',
};
const TC_PROCESS_COLORS = {
    not_required: 'var(--t2)',
    pending: 'var(--y)',
    processing: 'var(--c)',
    done: 'var(--g)',
    failed: 'var(--r)',
};

const TC_BATCH_STATUS_LABELS = {
    pending: '待下发',
    processing: 'AI 处理中',
    completed: '已完成',
    partial_failed: '部分失败',
    cancelled: '已取消',
};


/** 本结果的审核记录：同一异常可能有多条（驳回后重审），取最新那条有效记录 */
function tcReviewOf(anomalyId) {
    const list = testclawDetailReviews[anomalyId];
    if (!list || !list.length) return null;
    // 后端已按 pending 优先、id 升序返回；最新一条在最后
    return list[list.length - 1];
}

/** 证据链统一成数组：DB 的 JSON 列取出来是字符串，报告里是数组，两种都要吃 */
function tcEvidenceList(v) {
    if (Array.isArray(v)) return v;
    const parsed = parseRaw(v);
    return Array.isArray(parsed) ? parsed : [];
}

/** 定性趋向单元格：徽标 + 可信度，悬停看证据链与诊断摘要 */
function tcRenderDispositionCell(row) {
    const d = row.disposition;
    if (!d) return '<span style="color:var(--t2)">-</span>';
    const color = TC_DISPOSITION_COLORS[d] || 'var(--t2)';
    const label = TC_DISPOSITION_LABELS[d] || d;
    // 与「状态」列同一个分隔符 ' · '，两列并排读起来是一套格式；
    // 置信度写全（高可信），只写"高"会被当成另一个维度
    const conf = row.disposition_confidence
        ? ` · ${escHtml(TC_CONFIDENCE_LABELS[row.disposition_confidence] || row.disposition_confidence)}`
        : '';
    const evidence = tcEvidenceList(row.disposition_evidence);
    const tip = [
        `趋向：${label}${row.disposition_confidence ? ` · ${TC_CONFIDENCE_LABELS[row.disposition_confidence] || row.disposition_confidence}` : ''}`,
        `处置路径：${TC_DISPOSITION_PATH[d] || '-'}`,
        row.diagnosis_note ? `诊断摘要：${row.diagnosis_note}` : '',
        evidence.length ? `证据：\n- ${evidence.join('\n- ')}` : '',
    ].filter(Boolean).join('\n\n');
    return `<span title="${escHtml(tip)}" style="cursor:help;padding:2px 8px;border-radius:4px;font-size:11px;background:${color}22;color:${color}">${escHtml(label)}${conf}</span>`;
}

// 原「审核」「闭环」两个列表单元格已删除。它们在列表上和「阶段」说的是
// 同一件事，三列并排反而让人不知道该看哪个；现在只保留一个「状态」列
// （见 TC_STAGE_LABELS / tcRenderStatusCell）。


/** 处理状态的悬停说明：失败要说清原因，完成要说清产出了什么 */
function tcProcessTip(rv) {
    const ps = rv.processing_state;
    if (ps === 'failed') return `处理失败：${rv.process_error || '未知原因'}`;
    if (ps === 'done') return `已处理完成${rv.processed_at ? '\n完成时间：' + rv.processed_at : ''}${rv.result_summary ? '\n产出：\n' + rv.result_summary : ''}`;
    if (ps === 'processing') return '执行机正在按处置路径处理，完成后会自动更新';
    if (ps === 'pending') return '已裁决，等待随批次下发给执行机';
    return '';
}

/** 拉本结果的审核记录，按 anomaly_id 归组 */
async function tcLoadReviews() {
    try {
        // 带 t 穿透浏览器缓存：/reviews 体积大（几十 KB），命中 ETag 会回 304，
        // 某些情况下 fetch 拿到的是空 body，json() 抛错后审核列就被清空了
        const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}/reviews?t=${Date.now()}`);
        if (resp.status === 304) return;
        const data = await resp.json();
        const rows = (data && data.reviews) || [];
        const map = {};
        rows.forEach(r => {
            if (r.status === 'superseded') return;   // 作废行不参与展示，历史仍在库里
            (map[r.anomaly_id] = map[r.anomaly_id] || []).push(r);
        });
        testclawDetailReviews = map;
    } catch (e) {
        // 审核服务不在线不该拖垮详情页，只是审核列显示不出来
        console.warn('[AI] 加载审核记录失败:', e.message);
        testclawDetailReviews = {};
    }
}

/**
 * 拉本结果的纠正记录，按 anomaly_id 索引。
 *
 * 纠正针对的是**已定性**的异常（机器判完、人认为判错），与审核是两条线：
 * 审核看 status，纠正看这条是否还在纠正中/已被纠正。两者可以并存
 * （同一异常先被纠正、再重新报上来时变成待审），所以分开存。
 */
async function tcLoadCorrections() {
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}/corrections`);
        const data = await resp.json();
        const rows = (data && data.corrections) || [];
        const map = {};
        // 只留最新的那条（表里按 id DESC，先到先得）
        rows.forEach(c => {
            if (!map[c.anomaly_id]) map[c.anomaly_id] = c;
        });
        testclawDetailCorrections = map;
    } catch (e) {
        console.warn('[AI] 加载纠正记录失败:', e.message);
        testclawDetailCorrections = {};
    }
}

function tcCorrectionOf(anomalyId) {
    return testclawDetailCorrections[anomalyId] || null;
}

/** 按 id 取异常（弹窗里的按钮只能传 id，拿不到闭包里的对象） */
function tcAnomalyById(anomalyId) {
    return tcFindAnomaly(anomalyId);
}

/** 专项检查异常对应的检查项序号/名称（用于定位要改哪一项） */
function tcSpecialCheckMeta(anomaly) {
    const raw = parseRaw(anomaly && anomaly.raw_data);
    const ck = raw.raw_check || raw.raw_log || raw.raw_alert || raw;
    return {
        id: ck['序号'] != null ? ck['序号'] : (ck.id != null ? ck.id : ''),
        name: ck['名称'] || ck.name || '',
    };
}

/**
 * 「修改该专项检查」：复用专项检查页的修改入口。
 *
 * 直接调 `scOpenAiSession` 而不是在这里重拼提示词——两边提示词一旦分叉，
 * 从巡检详情进和从专项检查页进就会得到不同的修改行为。会话页按固定名称
 * 「专项检查修改」完全匹配定位（没有就新建），与专项检查页共用同一条会话。
 */
function tcOpenSpecialCheckModify(anomalyId) {
    const a = tcAnomalyById(anomalyId);
    if (!a) { showToast('找不到这条问题，刷新后重试', 'warning'); return; }
    if (typeof scOpenAiSession !== 'function') {
        showToast('专项检查修改入口未加载，请从专项检查页面进入', 'error');
        return;
    }
    const meta = tcSpecialCheckMeta(a);
    scOpenAiSession(meta.id, meta.name);
}

/**
 * 动作清单（后端出，缓存一份）。
 *
 * 以 `stageActions` 为准：后端 `item_action.allowedActions(stage)` 是什么，
 * 页面就画什么。前端**不再自己维护** stage→动作 的映射表——之前页面用的是
 * review_action 那套旧词表（recollect_log/recheck/change_verdict/
 * close_as_invalid），和状态机里真正在跑的动作是两套，画出来的按钮执行机不认。
 */
async function tcLoadActionCatalog() {
    if (tcActionCatalog) return tcActionCatalog;
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/actions`);
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        if (!Array.isArray(data.actions)) throw new Error('动作目录格式异常');
        tcActionCatalog = {
            actions: data.actions || [],
            stageActions: data.stageActions || {},
            // 分栏标题（issue 处理 / 经验处理 / 诊断 / 其它）也来自后端。
            // 漏了这个键，页面只能退回显示原始 group key（"diagnose"）。
            actionGroups: data.actionGroups || {},
            stageText: data.stageText || {},
            orderBefore: data.orderBefore || {},
            verdicts: data.verdicts || [],
            correctableVerdicts: data.correctableVerdicts || [],
            reviewVerdict: data.reviewVerdict || 'pending',
        };
    } catch (e) {
        // 拉不到就返回空清单：宁可少画按钮，也不要画一套后端不认的。
        showToast('动作清单加载失败：' + e.message, 'error');
        return {
            actions: [], stageActions: {}, actionGroups: {}, stageText: {},
            orderBefore: {}, verdicts: [], correctableVerdicts: [],
            reviewVerdict: 'pending',
        };
    }
    return tcActionCatalog;
}

/** 某阶段可选动作（唯一来源是后端 stageActions） */
function tcStageActions(stage) {
    const m = (tcActionCatalog && tcActionCatalog.stageActions) || {};
    return m[stage] || [];
}

/** 动作的中文名：以后端目录为准，拉不到才用内置兜底 */
const TC_ACTION_LABELS_FALLBACK = {
    diagnose: '让AI重新诊断',
    gen_issue_draft: '按现状生成 issue 草稿',
    gen_exp_draft: '手动输入生成经验草稿',
    revise_then_submit_issue: '修改后提交 issue',
    revise_then_submit_exp: '修改后提交经验',
    submit_issue: '直接提交 issue',
    submit_exp: '直接提交经验',
    change_disposition: '改定性趋向',
    close_ignore: '直接关闭',
};
function tcActionLabel(key) {
    const list = (tcActionCatalog && tcActionCatalog.actions) || [];
    const hit = list.find(a => a.key === key);
    return (hit && hit.label) || TC_ACTION_LABELS_FALLBACK[key] || key;
}

/**
 * 把一个（或一串）动作翻译成人看得懂的文案。
 *
 * 后端存的是 JSON 数组（有序），旧数据是单个字符串。前端也做兼容解析，
 * 不能因为拿到的不是数组就显示空白——那是"已存的指令凭空消失"。
 */
function tcParseActions(raw) {
    if (raw == null) return [];
    if (Array.isArray(raw)) return raw.filter(x => typeof x === 'string' && x);
    const s = String(raw).trim();
    if (!s) return [];
    if (s.startsWith('[')) {
        try {
            const v = JSON.parse(s);
            return Array.isArray(v) ? v.filter(x => typeof x === 'string' && x) : [];
        } catch (e) {
            return [];
        }
    }
    return [s];
}

/**
 * 动作用于展示：单个直接给名字，多个带序号 → 「1) 补充采集日志 → 2) 重跑该检查项」。
 * 序号不是装饰：执行机按这个顺序干活，人也得能一眼看出自己排的链。
 */
function tcDescribeActions(raw) {
    const acts = tcParseActions(raw);
    if (!acts.length) return '-';
    const list = (tcActionCatalog && tcActionCatalog.actions) || [];
    const label = k => {
        const a = list.find(x => x.key === k);
        return a ? a.label : k;
    };
    if (acts.length === 1) return label(acts[0]);
    return acts.map((k, i) => `${i + 1}) ${label(k)}`).join(' → ');
}

/**
 * 能不能纠正：看**进没进过诊断层**，不是看 verdict 的字面值。
 *
 * 这一点跟前端判断"要不要走审核"是同一枚硬币的两面，两边必须一致，
 * 否则会出现按钮能点但后端 409、或者该能点却没按钮。
 */
function tcCanCorrect(item) {
    const cat = tcActionCatalog;
    if (!item) return false;
    const v = item.verdict || null;
    const isReviewVerdict = v === (cat && cat.reviewVerdict ? cat.reviewVerdict : 'pending');
    if (isReviewVerdict) {
        // 无趋向 = 经验匹配挑不出结论就交了，现场没查过 → 可纠正
        if (!tcHasDisposition(item)) return true;
        const rv = tcReviewOf(item.id);
        // 有趋向但还没有审核行 → 这个结论**没人看过**，重查是正当出口。
        // 原来这里走 tcReviewSettled(null) 得到 false，于是纠正一次之后
        // 这条就再也提不了纠正（既没审核行也就没有裁决可"推翻"），
        // 审核和纠正两条路同时关着——#234 就是这样变成死路的。
        if (!rv) return true;
        // 有趋向且审核已完结 → 裁决不等于结论正确，允许推翻重查
        return tcReviewSettled(rv);
    }
    // 清单没拉到时按后端默认值走，不至于所有按钮都消失
    const allowed = (cat && cat.correctableVerdicts && cat.correctableVerdicts.length)
        ? cat.correctableVerdicts
        : ['suspected_bug', 'known_non_bug', 'known_bug', 'manual_processing'];
    return allowed.includes(v);
}

/**
 * 审核是否已完结：人裁过了，且执行机那步要么不用做要么做完了。
 *
 * 必须和后端 REVIEW_SETTLED_* 一致，否则会出现"按钮能点但 409"或
 * "该能点却没按钮"。failed 不算完结（那轮没落地），superseded 也不算
 * （被取代不是"有结论"）。
 */
function tcReviewSettled(rv) {
    if (!rv) return false;
    const settledProc = ['not_required', 'done'];
    return (rv.status === 'approved' || rv.status === 'rejected')
        && settledProc.includes(rv.processing_state);
}

/** 有没有定性趋向（诊断层跑过就会写，哪怕值是 undetermined） */
function tcHasDisposition(item) {
    return !!(item && item.disposition && String(item.disposition).trim());
}

// resolved 用「已重查」而不是「已纠正」：纠正的语义是补做一次现场诊断，
// 做完只代表查完了，不代表这条异常的结论定了。原来叫"已纠正"，放在
// 闭环还写着「需处理」的同一屏里，读起来自相矛盾（真实案例 #234）。
const TC_CORRECTION_STATUS_LABELS = {
    pending: '待下发', dispatched: '已下达', resolved: '已重查', dismissed: '已撤回',
};
const TC_CORRECTION_STATUS_COLORS = {
    pending: 'var(--y)', dispatched: 'var(--c)', resolved: 'var(--g)', dismissed: 'var(--t2)',
};

/** 解析这次检查用哪个会话（有原会话复用，没有则说明要新建） */
async function tcResolveReviewSession(forceReload) {
    if (testclawDetailSession && !forceReload) return testclawDetailSession;
    const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}/review-session`);
    const data = await resp.json();
    if (!resp.ok || !data.success) throw new Error(data.message || '解析审核会话失败');
    testclawDetailSession = data;
    return data;
}

/** 顶部「待审核 N 条」按钮的显示与计数；没有待审就隐藏，不占位置 */
/**
 * 统计审核各阶段的数量。
 * 三个数字同源，页面各处都用它，避免"顶部说 3 条、表格里 5 个审核按钮"这种不一致。
 */
/**
 * 三分类计数：待处理 / AI处理中 / 已闭环。
 *
 * 与列表页那份（后端 Service/dfx_platform/result_stage.js computeStageCounts）
 * 保持同一口径，这样「AI运维历史」表里的数字和详情页顶部对得上。区别只有
 * 一处：这里把 queued（无审核行）和「已裁决未入批」算作待处理，保证
 * 三数之和 = 异常总数，页面上能和"共 N 条"对上账。
 *
 * tcReviewCounts() 另有 dispatchable / undelivered / v2 / corrections 等口径，
 * 那些服务于下发按钮，不要和这里混。
 */
function tcReviewBuckets() {
    const c = { pending: 0, untouched: 0, followup: 0, queued: 0, processing: 0, done: 0 };
    for (const a of tcRows()) {
        const rv = tcReviewOf(a.id);
        const stage = (a.item && a.item.stage) || '';
        // 和 result_stage.classifyStage 同一口径：是否有下发动作是分界线。
        // 没下发过的第一次待办是「未处理」，下发过又回到人工环节才是「待跟进」。
        const dispatched = !!a.dispatched;
        if (stage === 'closed') { c.done++; continue; }
        if (stage === 'ai_processing' || (rv && rv.processing_state === 'processing')) {
            c.processing++;
            continue;
        }
        if (stage === 'no_review') {
            // 非人工类是终态；待人工处理按是否下发过拆成未处理/待跟进
            if (a.verdict !== 'manual_processing') { c.done++; continue; }
            c.pending++;
            if (dispatched) c.followup++;
            else c.untouched++;
            continue;
        }
        if (stage === 'queued') { c.pending++; c.queued++; continue; }
        // 已裁决未入批：人已经审过，只是在等下批下发，不算"从没处理过"
        if (stage === 'review_pending_diagnosed' && rv
                && (rv.status === 'approved' || rv.status === 'rejected') && !rv.batch_id) {
            c.pending++;
            c.queued++;
            continue;
        }
        c.pending++;
        if (!dispatched) { c.untouched++; continue; }
        c.followup++;
    }
    return c;
}


function tcReviewCounts() {
    const list = tcRows();
    const c = { pending: 0, dispatchable: 0, processing: 0, done: 0, closed: 0, skipped: 0,
                undelivered: 0, corrections: 0, v2: 0 };
    for (const a of list) {
        const rv = tcReviewOf(a.id);
        // 阶段最先判：已闭环 / 无需处理的条目没有活要干，**哪一类都不算**。
        //
        // 这一条必须在 status==='pending' 之前。`manual_processing` 归入
        // 无需处理组后，条目阶段已是 no_review，但身上可能还留着一行规则
        // 生效前建的 pending 审核记录；先判 pending 就会把它算进「待审核」，
        // 按钮写「逐条审核（4）」而面板里只有 3 条。
        // 「直接关闭」是同一类问题的另一个方向：审核行 approved、
        // processing_state 停在 pending，只按审核行判会被算成待下发。
        const stage = (a.item && a.item.stage) || '';
        // done 保留合计；closed 走过流程，skipped 是 no_review（一开始就无需处理）
        if (stage === 'closed') { c.done++; c.closed++; continue; }
        if (stage === 'no_review') { c.done++; c.skipped++; continue; }
        // 新动作流没有审核行，按条目阶段计数。
        // 此前这里直接 continue，导致已下发的动作一直显示「处理中 0」——
        // 执行机明明在跑，页面却说没有在处理的东西。
        if (!rv) {
            if (stage === 'ai_processing') c.processing++;
            else if (stage === 'queued') { /* 待下发由下面的 c.v2 统一计 */ }
            else c.pending++; // 未诊断 / 待重新指示 / 待提交产物 / 补充处理：都要人看
            continue;
        }
        if (rv.status === 'pending') { c.pending++; continue; }
        if (rv.processing_state === 'done') { c.done++; continue; }
        if (rv.processing_state === 'processing') { c.processing++; continue; }
        // 已下发的条目算「处理中」，不算「已裁决待执行」。
        //
        // 新动作流把动作交给 `ops_anomaly_action` 后，审核行停在 approved、
        // processing_state 却可能是 'not_required'（不是 'done'），
        // 上面几道都拦不住，刚下发的条目会被算成待下发——数字对不上，
        // 人也会以为还要再发一次（再发就是往同一会话挤第二条提示词）。
        if (stage === 'ai_processing') { c.processing++; continue; }
        // 已裁决、未处理、未挂批次 → 可以下发。
        //
        // 这里允许和 c.v2 重叠计数：c.dispatchable 回答「已裁决待执行的有几条」，
        // c.v2 回答「选好动作的不重复条目有几条」，两者都是**口径**，不是行数。
        // 此前为了让按钮数字等于预览行数，在这里剔掉了有 queued 动作的条目，
        // 结果未选动作的裁决条目（如「驳回到待人工处理」）一起从按钮里消失了。
        // 按钮现在直接数预览行（tcDispatchPreviewItems），不再靠这两个口径相加。
        if ((rv.status === 'approved' || rv.status === 'rejected') && !rv.batch_id) {
            c.dispatchable++;
            if (rv.delivery_status === 'failed') c.undelivered++;
        }
    }
    // 纠正（status='pending'、未挂批次）跟审核条目同一批下发，计数要合在一起：
    // 分开显示会出现"按钮说 3 条、实际发出去 5 条"。
    for (const a of list) {
        const corr = tcCorrectionOf(a.id);
        if (corr && corr.status === 'pending' && !corr.batch_id) c.corrections++;
    }
    // 新动作流（重新诊断/提交草稿）的待下发条目
    c.v2 = tcQueuedV2Count();
    return c;
}

/**
 * 这批要发出去的总条数。
 *
 * 直接数预览行，不拿计数口径相加：tcReviewCounts 里的 dispatchable / v2
 * 允许重叠计数（同一条既有裁决又选了动作），相加会得出比预览多一倍的数字。
 * 按钮、预览标题、确认按钮都取这一个函数，保证三处一致。
 */
function tcDispatchTotal() {
    return tcDispatchPreviewItems().length;
}

/**
 * 刷新表格上方的审核操作栏。
 *
 * 这是审核的**唯一入口**：页头不再放「待审核」按钮——两处入口做同一件事，
 * 会让人以为功能重复，也容易两边数字对不上。操作栏给
 * 「待处理 / 待下发 / 处理中 / 已处理」四个数字 + 逐条审核、整批下发两个按钮。
 *
 * 四个数字是**表格「状态」列的汇总**：待处理 = 待处理·诊断程度 + 可补充处理，
 * 待下发 = 已裁决待执行，处理中 = AI 处理中，已处理 = 无需处理 / 已闭环。
 * 标签必须和表格状态用同一套词，否则人会拿两处数字对不上。
 */
function tcRefreshReviewBar() {
    const c = tcReviewCounts();
    const b = tcReviewBuckets();
    // 真分页后本地只看得到当前页，数字要取后端按全量算的汇总；
    // 没有汇总（旧接口/无分页）时才退回本地计数
    const sum = testclawDetailSummary;

    const stats = document.getElementById('tc-action-stats');
    if (stats) {
        const chip = (n, label, color, tip) =>
            `<span class="tc-chip" style="color:${color}" title="${escHtml(tip)}">`
            + `<b>${n}</b>${label}</span>`;
        const untouched = sum ? (sum.untouched || 0) : b.untouched;
        const followup = sum ? (sum.followup || 0) : b.followup;
        const total = sum ? sum.dispatchable : tcDispatchTotal();
        const processing = sum ? sum.processing : c.processing;
        const done = sum ? sum.done : c.done;
        // 拆开 done：closed 走过审核/下发，skipped 一开始就无需处理（旧接口退回 done）
        const closed = sum ? (sum.closed != null ? sum.closed : done) : c.closed;
        const skipped = sum ? (sum.skipped || 0) : c.skipped;
        const undelivered = sum ? sum.undelivered : c.undelivered;
        const parts = [
            chip(untouched, '未处理', untouched ? '#b07a4a' : 'var(--t2)',
                '从没下发过处理，第一次需要人诊断或推进'),
            chip(followup, '待跟进', followup ? 'var(--y)' : 'var(--t2)',
                '下发过处理，又回到人工环节：等审核裁决 / 提交产物 / 补充处理 / 重新指示'),
            chip(total, '待下发', total ? 'var(--p)' : 'var(--t2)',
                '一条异常一行，点「下发整批处理」可预览这批具体会执行什么'),
            // 默认五个统计排一行；宽度不够时由 flex-wrap 自然换行，不再强制两行
            chip(processing, '处理中', processing ? 'var(--c)' : 'var(--t2)', '执行机正在处理'),
            chip(closed, '已闭环', closed ? 'var(--g)' : 'var(--t2)', '经过审核/下发处理流程后结束'),
            chip(skipped, '无需处理', skipped ? 'var(--t2)' : 'var(--t2)', '判定为已知BUG/已知非BUG，从一开始就不需要处理'),
        ];
        if (undelivered) {
            parts.push(chip(undelivered, '未送达', 'var(--r)', '裁决已记录但没送到执行机，可重投'));
        }
        stats.innerHTML = parts.join('');
    }

    const btns = document.getElementById('tc-action-btns');
    if (!btns) return;
    const out = [];
    // 按钮只开旧审核面板，条数就必须取面板真正会列出的行；
    // 用 c.pending 会把新动作流「待重新诊断 / 提交产物」也算进来，点开是空的。
    const reviewable = sum ? sum.reviewable : tcPendingLists().pending.length;
    if (reviewable) {
        out.push(`<button class="btn btn-secondary" style="font-size:12px;padding:4px 12px" onclick="openPendingList()">逐条审核（${reviewable}）</button>`);
    }
    const dispatchTotal = sum ? sum.dispatchable : tcDispatchTotal();
    const failedBatch = tcFailedV2Batch();
    if (failedBatch) {
        // 有投递失败的批：只留「重投」，新排队的动作由后端并进那一批发。
        // 再给「下发整批」就变成两条路，用户只能二选一、工作被拆两批。
        const extra = tcDispatchTotal();
        out.push(`<button class="btn btn-primary" style="font-size:12px;padding:4px 12px" onclick="tcRedispatchBatch(${failedBatch.id})">🔁 重投${extra ? `（合并新增 ${extra}）` : ''}</button>`);
    } else if (dispatchTotal) {
        out.push(`<button class="btn btn-primary" style="font-size:12px;padding:4px 12px" onclick="tcOpenDispatchPreview()">🚀 下发整批处理（${dispatchTotal}）</button>`);
    }
    // 平时表格不显示复选框，点「批量关闭」进入勾选模式后才出现。
    // 有可关闭的待处理条目才给入口，没有时不占位置。
    if (tcBulkMode) {
        out.push(`<button class="btn btn-danger" style="font-size:12px;padding:4px 12px" onclick="tcBulkCloseSelected()">批量关闭（${tcSelectedProblems.size}）</button>`);
        out.push('<dfx-button onclick="tcExitBulkCloseMode()" data-kind="default" data-label="取消"></dfx-button>');
    } else if (tcHasClosableRows()) {
        out.push('<button class="btn btn-secondary" style="font-size:12px;padding:4px 12px" onclick="tcEnterBulkCloseMode()">☑️ 批量关闭</button>');
    }
    // 批次进度要能在这里看到：之前只在「逐条审核」弹窗里渲染，
    // 没有待审核行时弹窗打不开，撤回/重投根本看不到。
    // 常驻位只放进行中的那批；跑完的收进「历次下发」，不再一直挂着
    // 「批次 已完成 x/y」让人以为还没完。
    const hist = tcRenderBatchHistory();
    if (hist) out.push(hist);
    if (!out.length) {
        out.push('<span style="font-size:12px;color:var(--t2)">没有需要处理的审核</span>');
    }
    btns.innerHTML = out.join('');
}

/** 进入勾选模式：只刷新表格（保留筛选/排序/页码），不重建整个页面 */
function tcEnterBulkCloseMode() {
    tcBulkMode = true;
    tcSelectedProblems = new Set();
    if (tcSmartTable) {
        tcSmartTable.showCheckboxColumn = true;
        tcSmartTable.render();
    }
    tcRefreshReviewBar();
}

/** 退出勾选模式：清掉勾选、收起复选框列 */
function tcExitBulkCloseMode() {
    tcBulkMode = false;
    tcSelectedProblems = new Set();
    if (tcSmartTable) {
        tcSmartTable.showCheckboxColumn = false;
        tcSmartTable.render();
    }
    tcRefreshReviewBar();
}

/**
 * 批量直接关闭勾选的待处理问题。
 *
 * 语义和单条「直接关闭」一样：判定不需要产出，标成「不是问题」。
 * 只关能关的——后端逐条校验，跑着的条目会返回原因，其余照常关闭，
 * 所以这里不做"有一条失败就整批放弃"的前置判断。
 */
async function tcBulkCloseSelected() {
    const ids = [...tcSelectedProblems].map(Number).filter(n => Number.isInteger(n) && n > 0);
    if (!ids.length) { showToast('先勾选要关闭的问题', 'warning'); return; }
    if (!confirm(`确认直接关闭选中的 ${ids.length} 个待处理问题？\n\n`
        + '关闭表示判定「不是问题」，不再进入审核和下发。'
        + '已处于下发中/执行中的条目会被跳过；如需反悔可在问题详情里重新打开。')) {
        return;
    }
    try {
        const resp = await fetch(
            `${API_BASE}/api/testclaw/results/${testclawDetailId}/anomalies/bulk-close`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ anomaly_ids: ids, note: '人工批量关闭' }),
            });
        const data = await resp.json();
        if (!resp.ok || !data.success) throw new Error(data.message || `HTTP ${resp.status}`);
        const closed = data.closed || [];
        const failed = data.failed || [];
        closed.forEach(c => tcSelectedProblems.delete(String(c.anomaly_id)));
        const detail = failed.length
            ? '；未关闭：' + failed.map(f => `#${f.anomaly_id} ${f.message}`).join('，')
            : '';
        showToast(`已关闭 ${closed.length} 条${detail}`, failed.length ? 'warning' : 'success');
        await loadTestclawDetailInfo();
        // 已经没有可关闭的条目就自动退出勾选模式，别留一列空复选框
        if (!tcHasClosableRows()) tcExitBulkCloseMode();
    } catch (e) {
        showToast(`批量关闭失败：${e.message}`, 'error');
    }
}

/**
 * 单条「待人工处理」→ 已处理。
 *
 * 复用批量直接关闭接口（只传这一条），落同一条 `close_ignore` 动作和闭环记录，
 * 不另写状态更新；处理完这条从「未处理 / 待跟进」里消失。
 */
async function tcMarkManualHandled(anomalyId) {
    // 弹窗内容打开时一次性写进 DOM，不在 loadTestclawDetailInfo 的重绘范围里；
    // 只刷数据的话弹窗还停在「待人工处理」，看起来像没生效。记下 id，重拉后重开。
    const openModal = document.getElementById('tc-anomaly-detail-modal');
    const openId = openModal ? Number(openModal.dataset.anomalyId || 0) : 0;
    try {
        const resp = await fetch(
            `${API_BASE}/api/testclaw/results/${testclawDetailId}/anomalies/bulk-close`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    anomaly_ids: [anomalyId],
                    note: '待人工处理：人工确认已处理',
                }),
            });
        const data = await resp.json();
        if (!resp.ok || !data.success) throw new Error(data.message || `HTTP ${resp.status}`);
        const failed = data.failed || [];
        if (failed.length) {
            throw new Error(failed.map(f => f.message || `#${f.anomaly_id} 关闭失败`).join('；'));
        }
        showToast('已处理，已闭环', 'success');
        await loadTestclawDetailInfo();
        await tcLoadReviews();
        if (openId) {
            // 重拉后全量快照已清空；目标可能在别的页，先补全量再找
            await tcEnsureAllAnomalies();
            const still = tcFindAnomaly(openId);
            if (still) openAnomalyDetailModal(openId);
            else closeAnomalyDetailModal();
        }
        if (!tcHasClosableRows()) tcExitBulkCloseMode();
    } catch (e) {
        showToast(`标记已处理失败：${e.message}`, 'error');
    }
}

/**
 * 顶部「待审核 N 条」入口（报告级）。
 *
 * 这里**只做导航**：列一份待审清单，点哪条就打开那条的异常详情弹窗，
 * 审核本身在详情弹窗里完成（会话 + 提示词 + 通过/驳回）。
 * 不再另造一套审核界面——同一件事只许有一个地方做。
 */
/**
 * 「待人审核」的两组条目。打开面板和改完草稿后就地刷新都走这里，
 * 免得两处各写一份判据、改了一处漏一处。
 */
function tcPendingLists() {
    // 阶段先挡一道：closed / no_review 的条目不属于「待人审核」。
    //
    // 只判审核行 status 是不够的。`manual_processing` 归入无需处理组后，
    // 条目阶段已经是 no_review，但它身上可能还留着一行更早建出来的
    // pending 审核记录（规则生效之前建的）。那条记录不会有人去审——
    // 页面给它的入口是详情里的「重新诊断」，不是审核面板。
    // 不挡就会出现在「待审核异常（4）」里，和真正等人裁决的条目混在一起。
    const inReviewQueue = (a) => {
        const stage = (a.item && a.item.stage) || '';
        return stage !== 'closed' && stage !== 'no_review';
    };
    const rows = tcRows();
    const pending = rows.filter(a => {
        if (!inReviewQueue(a)) return false;
        const rv = tcReviewOf(a.id);
        return rv && rv.status === 'pending';
    });
    const undelivered = rows.filter(a => {
        if (!inReviewQueue(a)) return false;
        const rv = tcReviewOf(a.id);
        return rv && rv.status !== 'pending' && rv.delivery_status === 'failed';
    });
    return { pending, undelivered };
}

async function openPendingList() {
    // 面板要列全量待审条目，当前页不够；先按需拉一次全量
    if (!await tcEnsureAllAnomalies()) return;
    const { pending, undelivered } = tcPendingLists();
    if (!pending.length && !undelivered.length) {
        showToast('没有待审核的异常', 'warning');
        return;
    }

    _tcPendingItems = pending.concat(undelivered);
    // 详情弹窗若还开着，先关掉：两个窗口的审核区用同一批 id，
    // 同时在 DOM 里会让填充函数认错元素（另一个永远停在占位文字上）
    tcCloseOtherWindows('tc-pending-modal');
    const modal = document.createElement('div');
    modal.id = 'tc-pending-modal';
    modal.className = 'modal show';
    modal.innerHTML = `
        <div class="mb" style="max-width:1080px">
            <div class="mh">
                <h2><span class="icon">🧭</span> 待审核异常（${pending.length}）${undelivered.length ? `<span style="font-size:13px;color:var(--r);margin-left:8px">未送达 ${undelivered.length}</span>` : ''}</h2>
                <button class="tc-modal-close" onclick="closePendingList()" title="关闭" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div class="tc-review-split">
                <div class="tc-review-list">
                    ${tcPendingRowList('待审核', pending, false)}
                    ${undelivered.length ? tcPendingRowList('已裁决但未送达执行机', undelivered, true) : ''}
                </div>
                <div class="tc-review-pane" id="tc-pending-pane">
                    <div class="tc-review-empty">← 从左侧选一条查看</div>
                </div>
            </div>
            <div class="mf" style="justify-content:space-between">
                <div id="tc-batch-bar" style="display:flex;gap:10px;align-items:center;font-size:12px;color:var(--t2)">
                    ${tcRenderBatchBar()}
                </div>
                <dfx-button onclick="closePendingList()" data-kind="default" data-label="关闭"></dfx-button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) closePendingList(); });
    // 默认选中第一条，省得点进来还是空白
    if (_tcPendingItems.length) tcSelectPendingItem(_tcPendingItems[0].id);
}

let _tcPendingItems = [];
// 本结果最近一次批次："上次下发处理到哪了"要看得到；
// 但**已结束**的批次不该常驻——见 tcLoadLastBatch 的取舍。
let _tcLastBatch = null;
// 本结果全部批次（新→旧），供「历次下发」展开查看
let _tcBatches = [];

/**
 * 批量栏文案。
 *
 * 这里解决的是"一个人管 10 套环境、每套 15 条怎么审得完"：
 * 不让人逐条点通过，而是把这一环境已裁决的整批一次性交给执行机。
 * 待审核的还得人逐条看（机器判不了才需要人），已裁决的已经攒在待下发里。
 */
function tcRenderBatchBar() {
    const c = tcReviewCounts();
    const parts = [];
    if (c.processing) parts.push(`<span style="color:var(--c)">⏳ ${c.processing} 条在 AI 手中</span>`);
    const hist = tcRenderBatchHistory();
    if (hist) parts.push(hist);
    // 下发入口已经移到表格上方；弹窗里保留一份，方便边审边下
    const total = tcDispatchTotal();
    const failed = tcFailedV2Batch();
    if (failed) {
        // 上一批没送出去：新动作并进去一起重投，不要再走「下发整批」，
        // 否则一次失败投递会被拆成两次下发。
        parts.push(`<button class="btn btn-primary" style="font-size:12px;padding:4px 12px" onclick="tcRedispatchBatch(${failed.id})">🔁 重投${total ? `（合并新增 ${total}）` : ''}</button>`);
    } else if (total) {
        parts.push(`<button class="btn btn-primary" style="font-size:12px;padding:4px 12px" onclick="tcOpenDispatchPreview()">🚀 下发整批处理（${total}）</button>`);
    } else if (!c.processing) {
        parts.push('<span>已裁决的都已处理，没有待下发的</span>');
    }
    return parts.join('<span style="color:var(--bd)">|</span>');
}

/**
 * 最近一个投递失败、还停在「待下发」的 V2 批。
 *
 * 它没送到执行机，所以批里的动作可以和新排队的动作一起发；页面只能有一个
 * 下发入口，避免「重投」和「下发整批」各按一次、把同一轮拆成两批。
 * 老批次（v1）提示词无法并入新动作，不参与合并。
 */
function tcFailedV2Batch() {
    return tcPickFailedV2Batch(_tcBatches);
}

function tcPickFailedV2Batch(batches) {
    return (batches || []).find(b => b && b.model === 'v2'
        && b.status === 'pending' && b.delivery_status === 'failed') || null;
}

/** 批次进度条：总数 / 完成 / 失败 */
function tcRenderBatchProgress(b) {
    const color = b.status === 'completed' ? 'var(--g)'
        : b.status === 'partial_failed' ? 'var(--r)'
        : b.status === 'processing' ? 'var(--c)' : 'var(--t2)';
    const label = TC_BATCH_STATUS_LABELS[b.status] || b.status;
    const pendingExtra = b.status === 'pending' && b.delivery_status === 'failed'
        ? tcDispatchTotal() : 0;
    const detail = b.status === 'pending' && b.delivery_status === 'failed'
        ? ` <button class="btn btn-secondary" style="font-size:11px;padding:2px 8px" onclick="tcRedispatchBatch(${b.id})">重投${pendingExtra ? `（+${pendingExtra} 新增）` : ''}</button>`
        : '';
    // 显式 12px：这段是裸 <span>，所在容器（.tc-action-btns / 弹窗）没设字号，
    // 继承到浏览器默认 16px，成了整页最大的文字。
    // 会话入口统一放页头「跳转AI会话」，这里不再重复挂「会话 ↗」。
    // 批次不提供撤回：撤回只发生在队列里（下发前）。批次一旦建出来，动作要么
    // 已经送到执行机、要么属于一次失败投递，要重来只能在闭环后重新打开。
    return `<span title="批次 #${b.id}（第 ${b.batch_no} 次下发）" style="color:${color};font-size:12px">`
        + `批次 ${label} ${b.done_count || 0}/${b.total || 0}`
        + (b.failed_count ? ` · ${b.failed_count} 失败` : '')
        + detail + '</span>';
}

/** 批次是不是"已经完事、不用再盯着" */
function tcBatchSettled(b) {
    if (!b) return true;
    // 待下发且投递成功——那是刚建好还没送出去的，要等人重投，不算结束
    if (b.status === 'pending' && b.delivery_status !== 'failed') return false;
    // 投递失败要留着让人重投，也不能当结束
    if (b.status === 'pending' && b.delivery_status === 'failed') return false;
    return b.status === 'completed' || b.status === 'partial_failed' || b.status === 'cancelled';
}

/**
 * 拉批次列表。
 *
 * **常驻位只留给"还在跑 / 还没送出去"的那一批**：以前无论状态都把最近一批
 * 钉在操作栏，跑完之后「批次 已完成 3/3」会一直挂着，人分不清那是"上一批
 * 跑完了"还是"这一批还在动"。更糟的是下一批下发时它被直接顶替，前一批的
 * 成败就再也看不到了。
 *
 * 现在的取舍：常驻位显示进行中的批次；全部结束时显示一个可点开的
 * 「历次下发（N）」，默认收起——跑完的批次是历史，不是待办。
 */
async function tcLoadLastBatch() {
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}/batches`);
        const data = await resp.json();
        const list = (data && data.batches) || [];
        _tcBatches = list;
        // 优先显示进行中/待重投的最近一条；没有就取最近一条供折叠历史用
        _tcLastBatch = list.find(b => !tcBatchSettled(b)) || list[0] || null;
    } catch (_) {
        _tcBatches = [];
        _tcLastBatch = null;
    }
}

/**
 * 页头「跳转AI会话」。
 *
 * 优先当前批次实际下发的会话（batch.thread_id，缺省退回 codex_thread_id），
 * 没有批次时退回本次检查复用的会话；都没有就如实提示，不在这里新建——
 * 新建会话只发生在下发时。
 */
async function tcOpenAiSession() {
    let threadId = _tcLastBatch
        ? (_tcLastBatch.thread_id || _tcLastBatch.codex_thread_id || '') : '';
    if (!threadId) {
        try {
            const s = await tcResolveReviewSession();
            threadId = (s && s.threadId) || '';
        } catch (e) {
            showToast(`解析会话失败：${e.message}`, 'error');
            return;
        }
    }
    if (!threadId) {
        showToast('本次检查还没有 AI 会话，下发处理后可在会话里查看', 'info');
        return;
    }
    window.open(thSessionUrl(threadId), '_blank', 'noopener');
}

/** 批次历史：跑完的不占常驻位，点开才列 */
function tcRenderBatchHistory() {
    if (!_tcBatches.length) return '';
    const live = _tcBatches.filter(b => !tcBatchSettled(b));
    const settled = _tcBatches.length - live.length;
    if (live.length) {
        return tcRenderBatchProgress(live[0])
            + (settled ? ` <a href="javascript:void 0" style="font-size:12px;color:var(--t2)"
                onclick="tcShowBatchHistory()">历次下发（${_tcBatches.length}）</a>` : '');
    }
    // 全都结束了：只留一个入口，不再把"已完成 x/y"钉在操作栏
    return settled ? `<a href="javascript:void 0" style="font-size:12px;color:var(--t2)"
        onclick="tcShowBatchHistory()" title="查看本结果历次下发记录">历次下发（${settled}）</a>` : '';
}

/** 弹出历次下发（含已结束的），按时间新→旧 */
/**
 * DIM 通知里的详情链接带 ?batch=<主键>：进来后自动切到批次历史并展开那一条，
 * 省掉「自己找是哪次巡检」这一步。找不到就静默不动，不影响正常打开详情页。
 */
function tcOpenBatchFromUrl() {
    const batchId = Number((getPageParams() || {}).batch);
    if (!batchId) return;
    const batch = (_tcBatches || []).find(b => Number(b.id) === batchId);
    if (!batch) return;
    tcShowBatchHistory();
    const row = document.getElementById(`tc-batch-row-${batchId}`);
    if (!row) return;
    row.style.background = 'rgba(0, 194, 255, 0.10)';
    row.scrollIntoView({ block: 'center' });
    const btn = row.querySelector('button');
    if (btn) tcToggleBatchDetail(batchId, btn);
}

function tcShowBatchHistory() {
    const old = document.getElementById('tc-batch-history');
    if (old) old.remove();
    const rows = _tcBatches.map(b => {
        const color = b.status === 'completed' ? 'var(--g)'
            : b.status === 'partial_failed' ? 'var(--r)'
            : b.status === 'processing' ? 'var(--c)' : 'var(--t2)';
        const label = TC_BATCH_STATUS_LABELS[b.status] || b.status;
        const redispatch = (!tcBatchSettled(b) && b.delivery_status === 'failed')
            ? `<button class="btn btn-secondary" style="font-size:11px;padding:2px 8px"
                 onclick="tcRedispatchBatch(${b.id});document.getElementById('tc-batch-history').remove()">重投</button>`
            : '';
        // 每条批次都能展开看"具体下发了什么、失败的是哪条"；
        // 重投只解决投递失败，不能替代查看失败原因。
        const detail = `<button class="btn btn-secondary" style="font-size:11px;padding:2px 8px"
                 onclick="tcToggleBatchDetail(${b.id}, this)">详情</button>`;
        return `<tr id="tc-batch-row-${b.id}">
            <td style="padding:6px 8px">#${b.id}</td>
            <td style="padding:6px 8px">第 ${b.batch_no} 次</td>
            <td style="padding:6px 8px;color:${color}">${escHtml(label)}</td>
            <td style="padding:6px 8px">${b.done_count || 0}/${b.total || 0}${b.failed_count ? ` · ${b.failed_count} 失败` : ''}</td>
            <td style="padding:6px 8px;color:var(--t2)">${escHtml(formatDateTime(b.create_time))}</td>
            <td style="padding:6px 8px;white-space:nowrap">${detail} ${redispatch}</td>
        </tr>`;
    }).join('');
    const modal = document.createElement('div');
    modal.id = 'tc-batch-history';
    modal.className = 'modal show';
    modal.innerHTML = `
        <div class="mb" style="max-width:760px">
            <div class="mh">
                <h2><span class="icon">🗂</span> 历次下发（${_tcBatches.length}）</h2>
                <button class="tc-modal-close" onclick="document.getElementById('tc-batch-history').remove()" title="关闭" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div class="mb2">
                <table style="width:100%;font-size:12px;border-collapse:collapse">
                    <thead><tr style="background:var(--surface-2);color:var(--t2)">
                        <th style="padding:7px 8px;text-align:left;font-weight:500">批次</th>
                        <th style="padding:7px 8px;text-align:left;font-weight:500">次序</th>
                        <th style="padding:7px 8px;text-align:left;font-weight:500">状态</th>
                        <th style="padding:7px 8px;text-align:left;font-weight:500">完成</th>
                        <th style="padding:7px 8px;text-align:left;font-weight:500">下发时间</th>
                        <th style="padding:7px 8px;text-align:left;font-weight:500">操作</th>
                    </tr></thead>
                    <tbody>${rows || '<tr><td colspan="6" style="padding:12px;color:var(--t2)">还没有下发记录</td></tr>'}</tbody>
                </table>
            </div>
            <div class="mf" style="justify-content:flex-end">
                <button class="btn btn-secondary" onclick="document.getElementById('tc-batch-history').remove()">关闭</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
}

/**
 * 展开/收起某一批的下发明细。
 *
 * 字段来自 GET /api/testclaw/batches/:id 的 actions：问题唯一 ID、动作、
 * 补充说明、状态、失败原因。老批次没有 action 行时退回审核/纠正条目，
 * 至少能看到是哪个问题、为什么失败。
 */
async function tcToggleBatchDetail(batchId, btn) {
    const rowId = `tc-batch-detail-${batchId}`;
    const exist = document.getElementById(rowId);
    if (exist) { exist.remove(); btn.textContent = '详情'; return; }
    const row = document.getElementById(`tc-batch-row-${batchId}`);
    if (!row) return;
    btn.textContent = '收起';

    const tr = document.createElement('tr');
    tr.id = rowId;
    tr.innerHTML = `<td colspan="6" style="padding:10px 12px;background:var(--surface-2);color:var(--t2)">加载中…</td>`;
    row.insertAdjacentElement('afterend', tr);

    let data = null;
    try {
        const r = await fetch(`/api/testclaw/batches/${batchId}`);
        data = await r.json();
        if (!r.ok || !data.success) throw new Error(data.message || `HTTP ${r.status}`);
        data = data.data || data;
    } catch (e) {
        tr.firstElementChild.textContent = `加载失败：${e.message}`;
        return;
    }

    const td = tr.firstElementChild;
    const acts = data.actions || [];
    if (acts.length) {
        const rows = acts.map(a => {
            const failed = a.state === 'failed' || !!a.error;
            const st = TC_ACTION_STATE_LABELS[a.state] || a.state;
            const why = a.error ? escHtml(a.error)
                : (a.diverged ? `结论不符：${escHtml(a.diverged_reason || '与人工要求不一致')}` : '');
            const jump = a.anomaly_id
                ? `<button class="btn btn-secondary" style="font-size:11px;padding:0 6px;margin-left:6px"
                     onclick="tcJumpToProblem('${a.anomaly_id}')">定位</button>`
                : '';
            return `<tr data-anomaly-id="${a.anomaly_id || ''}"
                style="background:${failed ? 'rgba(239,68,68,.08)' : 'transparent'}">
                <td style="padding:4px 6px;white-space:nowrap">#${a.anomaly_id || '?'}${jump}</td>
                <td style="padding:4px 6px">${escHtml(tcActionLabel(a.action))}</td>
                <td style="padding:4px 6px;max-width:260px;overflow:hidden;text-overflow:ellipsis"
                    title="${escHtml(a.note || '')}">${escHtml(a.note || '—')}</td>
                <td style="padding:4px 6px;white-space:nowrap;color:${failed ? 'var(--danger,#ef4444)' : 'var(--t1)'}">${escHtml(st)}</td>
                <td style="padding:4px 6px;color:var(--danger,#ef4444)">${why}</td>
            </tr>`;
        }).join('');
        td.innerHTML = `<table style="width:100%;font-size:12px;border-collapse:collapse">
            <thead><tr style="color:var(--t2)">
                <th style="padding:4px 6px;text-align:left;font-weight:500">问题ID</th>
                <th style="padding:4px 6px;text-align:left;font-weight:500">下发的动作</th>
                <th style="padding:4px 6px;text-align:left;font-weight:500">补充说明</th>
                <th style="padding:4px 6px;text-align:left;font-weight:500">状态</th>
                <th style="padding:4px 6px;text-align:left;font-weight:500">失败/不符原因</th>
            </tr></thead><tbody>${rows}</tbody>
        </table>`;
        return;
    }

    // 老批次（v1 审核/纠正）：没有 action 行，用条目上的错误说明兜底
    const items = [...(data.items || []), ...(data.corrections || [])];
    if (!items.length) { td.textContent = '这一批没有可展示的下发明细'; return; }
    td.innerHTML = items.map(it => {
        const err = it.process_error || it.delivery_error || '';
        const state = it.processing_state || it.delivery_status || '';
        return `<div style="padding:3px 0">
            问题 <b>#${it.anomaly_id || '?'}</b> · ${escHtml(state)}
            ${err ? `<span style="color:var(--danger,#ef4444)"> · ${escHtml(err)}</span>` : ''}
        </div>`;
    }).join('');
}

/**
 * 从下发明细跳到运维结果里的具体问题行：翻到对应页、滚动到中间、
 * 高亮 3 秒后淡出。
 *
 * 目标行可能不在当前页，也可能被搜索/筛选挡住——先按当前过滤结果找，
 * 找不到就清筛选再找，避免出现"点了没反应"。
 */
async function tcJumpToProblem(anomalyId) {
    const modal = document.getElementById('tc-batch-history');
    if (modal) modal.remove();
    const t = tcSmartTable;
    if (!t) {
        showToast('结果列表还没加载完，稍后再试', 'info');
        return;
    }
    const key = String(anomalyId);

    // 表里只有当前页，前端找不到"第几条"；让后端按同一套筛选/排序算排名
    const askPosition = async (withState) => {
        const qs = new URLSearchParams({ limit: String(t.pageSize || TC_DETAIL_PAGE_SIZE) });
        if (withState) {
            if (t.textSearch) qs.set('search', t.textSearch);
            if (t.sortColumn) {
                qs.set('sortColumn', t.sortColumn);
                qs.set('sortDirection', t.sortDirection || 'asc');
            }
            const filters = t.columnFilters || {};
            if (Object.keys(filters).length) qs.set('filters', JSON.stringify(filters));
        }
        const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}`
            + `/anomalies/${encodeURIComponent(key)}/position?${qs.toString()}`);
        if (!resp.ok) throw new Error('HTTP ' + resp.status);
        return resp.json();
    };

    const hasFilterState = () => !!t.textSearch
        || !!t.sortColumn
        || Object.keys(t.columnFilters || {}).length > 0;

    let pos;
    let clearedFilters = false;
    try {
        pos = await askPosition(true);
        // 目标被搜索/筛选挡住：清掉（不额外发请求），按无筛选的位置再问一次
        if (!pos.matched && hasFilterState()) {
            t.clearAllFilters(true);   // skipLoad：接下来 goPage 只发一次请求
            clearedFilters = true;
            pos = await askPosition(false);
        }
    } catch (e) {
        showToast('定位失败：' + e.message, 'error');
        return;
    }
    if (!pos.matched) {
        showToast(`结果列表里没有问题 #${key}（可能已被删除或不属于本次运维）`, 'info');
        return;
    }

    const page = pos.page || 1;
    // 刚清掉筛选时页码可能不变，但数据必须按无筛选重拉
    if (page !== t.currentPage || clearedFilters) await t.goPage(page);

    const paint = (tries = 0) => {
        const row = document.querySelector(`tr[data-tc-anomaly-id="${key}"]`);
        if (!row) {
            // 服务端翻页要等请求回来；最多等 6 秒
            if (tries < 60) { setTimeout(() => paint(tries + 1), 100); return; }
            showToast(`已切到第 ${page} 页，但没找到问题 #${key} 所在行`, 'info');
            return;
        }
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.remove('tc-jump-highlight');
        void row.offsetWidth;            // 强制 reflow，让动画能重播
        row.classList.add('tc-jump-highlight');
        setTimeout(() => row.classList.remove('tc-jump-highlight'), 3000);
    };
    requestAnimationFrame(() => paint());
}

/**
 * 下发整批。
 *
 * 不逐条下发：一次投递整批条目，执行机在同一会话里连续处理，
 * 避免 15 条排 15 次队、人在会话里逐条等。
 */
/**
 * 本批将要下发的条目（与后端筛选条件一致）。
 * 预览和真正下发都用它，避免"预览看到 5 条、实际发了 4 条"。
 */
function tcDispatchableItems() {
    return tcRows().filter(a => {
        // 阶段先挡一道：已闭环 / 无需处理 / 已经在 AI 手里的条目，没有东西要下发。
        //
        // 只判审核行是不够的——「直接关闭」的审核行是 approved，而
        // processing_state 停在 pending（那是老批次回执才置 done 的字段），
        // 于是刚关掉的条目还会挂在「下发整批处理（1）」里、预览里列出来，
        // 让人觉得关了还要再下发一次。审核行记的是"决定了什么"，
        // 条目阶段才代表"现在还有没有活要干"。
        //
        // `ai_processing` 同样必须挡：新动作流下发的条目，审核行停在
        // approved + processing_state='not_required'（新流的中间态不是 'done'），
        // 只看审核行会把「刚下发、正在跑」的条目又列成可下发——
        // 再点一次就会往同一个会话挤第二条提示词，把正在跑的 turn 打断。
        const stage = (a.item && a.item.stage) || '';
        if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') return false;
        const rv = tcReviewOf(a.id);
        if (!rv || rv.processing_state === 'done' || rv.batch_id) return false;
        // 已经有 queued 动作的条目归「已选动作」，这里不再列一遍。
        // 两个来源的过滤条件会同时命中同一批（审核行已裁决 + 动作队列里还有
        // 那段动作），结果预览里同一条出现两行、动作看着像要执行两次；
        // 实际动作只有 ops_anomaly_action 那一份，审核那条路径本身不送动作。
        // 让「已选动作」独占这类条目，审核行只负责还没有动作的裁决。
        //
        // 注意：这条只约束「列表」，不约束计数。计数口径在 tcReviewCounts，
        // 那里不能剔——剔了之后没选动作的裁决（驳回待重查等）会从按钮里一起消失。
        if (((rv.pending_actions) || []).length > 0) return false;
        return rv.status === 'approved' || rv.status === 'rejected';
    });
}

/**
 * 新动作流（item_action + ops_anomaly_action）里已选好、还没入批的动作。
 *
 * 重新诊断 / 提交 issue / 沉淀经验走的都是这张表，不是 ops_anomaly_review。
 * 只统计审核行会让这些动作永远停在「待下发」——页面看不到，也就发不出去。
 */
function tcQueuedV2Actions() {
    const out = [];
    for (const a of tcRows()) {
        const stage = (a.item && a.item.stage) || '';
        // ai_processing 也要挡：这一代只有 `queued` 动作才有资格下发
        // （见下面的判据），阶段已经在跑说明动作已被取走，不该再列。
        if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') continue;
        // 判据与后端 /batches-v2 完全一致：只看动作行 queued 且未入批。
        //
        // 这里曾经多一条"有审核行就跳过"。审核行是**老一代**（/batches）的
        // 载体，动作行才是新一代的真相。那条跳过让同一条在两种下发之间二选一，
        // 而后端不跳：被后端取中、前端却不显示的那条，下发后永远停在「待下发」。
        // 两代是否并存，与"这条发不发得出去"无关。
        const acts = ((a.item && a.item.actions) || [])
            .filter(x => x.state === 'queued' && !x.batch_id);
        if (acts.length) out.push({ a, acts });
    }
    return out;
}

/** 待动作下发的条目数（一条可能带多个动作，按钮按条算） */
function tcQueuedV2Count() {
    return tcQueuedV2Actions().length;
}

/** 这一批里待下发的纠正条目（与后端筛选条件一致：status=pending 且未入批） */
function tcPendingCorrections() {
    return tcRows().filter(a => {
        const c = tcCorrectionOf(a.id);
        return c && c.status === 'pending' && !c.batch_id;
    });
}

/** 预览里的「已选动作」：把审核行上那几条 queued 动作列出来，肉眼看得出这批会干什么 */
function tcRenderPendingActionChips(rv) {
    const acts = (rv && rv.pending_actions) || [];
    if (!acts.length) return '<span style="color:var(--t2)">—</span>';
    return acts.map(a => `<span style="display:inline-block;margin:1px 3px 1px 0;padding:1px 6px;
        border-radius:4px;font-size:11px;background:var(--bg2);border:1px solid var(--line)">
        ${escHtml(tcActionLabel(a.action))}</span>`).join('');
}

/** 预览里的「撤回」：只对真有 queued 动作的行出现，没动作给个占位保持对齐 */
function tcRenderPreviewRescind(anomaly, rv) {
    const acts = (rv && rv.pending_actions) || [];
    if (!acts.length) return '';
    const groupIds = [...new Set(acts.map(a => a.group_id).filter(Boolean))];
    const ids = acts.map(a => a.id).join(',');
    // 一组动作是有先后的（改草稿再提交），撤一半会让剩下的那条执行不下去，
    // 所以按组撤；没有 group_id 的历史数据才退回按 item 撤全部。
    const arg = groupIds.length === 1 ? `'${escHtml(groupIds[0])}'` : "''";
    return `<button type="button" class="btn btn-secondary"
        style="font-size:11px;padding:2px 8px"
        title="撤回这些动作（ID ${escHtml(ids)}），回到选动作之前"
        onclick="tcUndoActions(${anomaly.item ? anomaly.item.id : 0},${arg})">撤回</button>`;
}

/** 预览每一行的「裁决」：只有三种值，且必须是同一维度（人决定了什么） */
function tcVerdictOf(rv, acts) {
    if (!rv) return { text: '未裁决', color: 'var(--t2)' };
    if (rv.status === 'rejected') return { text: '驳回·重查', color: 'var(--r)' };
    const keys = (acts || []).map(x => x.action);
    if (keys.includes('diagnose') || keys.includes('diagnose_with_target')) {
        return { text: '通过·重查', color: 'var(--y)' };
    }
    const issue = keys.some(k => /issue/.test(k));
    const exp = keys.some(k => /exp/.test(k));
    if (issue && exp) return { text: '通过·提 issue+经验', color: 'var(--g)' };
    if (issue) return { text: '通过·提 issue', color: 'var(--g)' };
    if (exp) return { text: '通过·沉淀经验', color: 'var(--g)' };
    // 没有 queued 动作可看时退回定性
    if (rv.disposition === 'non_product_issue') return { text: '通过·沉淀经验', color: 'var(--g)' };
    if (rv.disposition === 'product_issue') return { text: '通过·提 issue', color: 'var(--g)' };
    return { text: '通过·无需处理', color: 'var(--t2)' };
}

/**
 * 本批实际会列出的行（预览行 = 按钮数字 = 确认数字）。
 *
 * 一条异常只出一行：
 *   - 有 queued 动作 → 以动作行为准（exec 用动作 chip）；
 *   - 没有 queued 动作但有已裁决的审核行 → 出裁决行（exec 用文字路径）；
 *   - 有纠正行 → 合并进同一行，exec 追加纠正动作。
 */
function tcDispatchPreviewItems() {
    const queued = new Map();      // anomaly_id -> acts
    for (const { a, acts } of tcQueuedV2Actions()) queued.set(a.id, acts);
    const corrMap = new Map();
    for (const a of tcPendingCorrections()) corrMap.set(a.id, tcCorrectionOf(a.id));

    const out = [];
    for (const a of tcRows()) {
        const stage = (a.item && a.item.stage) || '';
        // 预览与按钮数字同源：已闭环 / 无需处理 / 已在 AI 手里的，
        // 一个都不能出现在"这批会发什么"里。
        if (stage === 'closed' || stage === 'no_review' || stage === 'ai_processing') continue;
        const acts = queued.get(a.id) || [];
        const corr = corrMap.get(a.id) || null;
        const rv = tcReviewOf(a.id);
        // 只有"真的还有活要下发"的条目才进列表：已选动作 / 待下发纠正 /
        // 已裁决但尚未入批的审核行。此前无条件 push，把一条没审过的异常也
        // 算成待下发，导致刚打开详情就显示「下发整批处理（N）」。
        const decidable = !!(rv && (rv.status === 'approved' || rv.status === 'rejected')
            && !rv.batch_id && rv.processing_state !== 'done');
        if (!acts.length && !corr && !decidable) continue;
        out.push({ a, acts, corr, rv });
    }
    return out;
}

async function tcOpenDispatchPreview() {
    // 预览必须列全量：当前页只有一部分，少了条目会真发出去却没预览到
    if (!await tcEnsureAllAnomalies()) return;
    const rowsData = tcDispatchPreviewItems();
    const all = rowsData.length;
    if (!all) { showToast('没有可下发的审核记录、纠正或动作', 'warning'); return; }
    const old = document.getElementById('tc-dispatch-modal');
    if (old) old.remove();

    // 每列语义必须一致：
    //   裁决 = 人决定了什么；将执行 = 真会送出去的动作；
    //   意见 = 人写下的判断依据，没有就是「—」；操作 = 撤回。
    const previewRow = (a, verdict, exec, note, op) => `<tr>
        <td style="padding:6px 8px;color:var(--t2);white-space:nowrap">#${a.id}</td>
        <td style="padding:6px 8px;max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escHtml(tcAnomalyBrief(a, 300))}">${escHtml(getAnomalyType(a) || '-')}</td>
        <td style="padding:6px 8px;white-space:nowrap;color:${verdict.color}">${escHtml(verdict.text)}</td>
        <td style="padding:6px 8px;max-width:340px;color:var(--t2)">${exec}</td>
        <td style="padding:6px 8px;max-width:220px;color:var(--t2)" title="${escHtml(note === '—' ? '' : note)}">${escHtml(note)}</td>
        <td style="padding:6px 8px;white-space:nowrap">${op}</td>
    </tr>`;

    const rows = rowsData.map(({ a, acts, corr, rv }) => {
        const verdict = tcVerdictOf(rv, acts);
        // 将执行：有动作就列动作 chip；纠正合并在同一格；都没有才落文字路径
        const parts = [];
        if (acts.length) parts.push(tcRenderPendingActionChips({ pending_actions: acts }));
        if (corr) {
            const act = tcDescribeActions(corr.next_action);
            parts.push(`<span style="color:var(--c)">补做诊断：${escHtml(act || '未指定动作')}</span>`);
        }
        if (!parts.length && rv) {
            // 只有审核行、没有动作按钮：这条走老 /batches 路径，由执行机按文字指令处理
            const verb = rv.status === 'rejected' ? '按意见重新排查'
                : (rv.disposition === 'non_product_issue' ? '沉淀经验' : '提 issue');
            parts.push(escHtml(verb));
        }
        const exec = parts.join('<br>') || '<span style="color:var(--t2)">—</span>';
        // 意见优先取**这条动作自己的 note**——那才是这次给 AI 的指示。
        // 审核行的 decision_note 是上一轮决策留下的，重新指示之后它不会变；
        // 拿它显示，人看到的是旧意见，会以为自己的新指示没生效。
        const note = (acts.length ? acts.map(x => x.note).filter(Boolean).join('；') : '')
            || (rv && (rv.decision_note || rv.next_action_note))
            || (corr && corr.reason) || '—';
        // 撤回只对真有 queued 动作的行出现；只有审核行/纠正行的由后端批次撤回
        const op = acts.length ? tcRenderPreviewRescind(a, { pending_actions: acts }) : '';
        return previewRow(a, verdict, exec, note, op);
    }).join('');

    const counts = rowsData.reduce((acc, { acts, rv }) => {
        if (rv && rv.status === 'rejected') acc.rediagnose++;
        else if (acts.length) {
            const keys = acts.map(x => x.action);
            if (keys.includes('diagnose') || keys.includes('diagnose_with_target')) acc.rediagnose++;
            else if (keys.some(k => /exp/.test(k)) && !keys.some(k => /issue/.test(k))) acc.experience++;
            else acc.issue++;
        } else if (rv && rv.disposition === 'non_product_issue') acc.experience++;
        else acc.issue++;
        return acc;
    }, { issue: 0, experience: 0, rediagnose: 0 });

    const modal = document.createElement('div');
    modal.id = 'tc-dispatch-modal';
    modal.className = 'modal show';
    modal.innerHTML = `
        <div class="mb" style="max-width:920px">
            <div class="mh">
                <h2><span class="icon">🚀</span> 下发前预览（${all} 条）</h2>
                <button class="tc-modal-close" onclick="document.getElementById('tc-dispatch-modal').remove()" title="关闭" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div class="mb2">
                <div style="font-size:12px;color:var(--t2);line-height:1.7;margin-bottom:10px">
                    下发后由执行机在同一个会话里连续处理，环境状态变为「AI 处理中」，完成后自动回到「已完成」。
                    <br>本批 ${all} 条：<b style="color:var(--y)">提 issue ${counts.issue}</b> ·
                    <b style="color:var(--g)">沉淀经验 ${counts.experience}</b> ·
                    <b style="color:var(--r)">驳回/重查 ${counts.rediagnose}</b>
                    <br>要改某条的做法，在「操作」列点撤回；撤回只影响这一条，不影响整批。
                </div>
                <div style="max-height:46vh;overflow:auto;border:1px solid var(--bd);border-radius:8px">
                    <table style="width:100%;font-size:12px;border-collapse:collapse">
                        <thead><tr style="background:var(--surface-2);color:var(--t2)">
                            <th style="padding:7px 8px;text-align:left;font-weight:500">异常</th>
                            <th style="padding:7px 8px;text-align:left;font-weight:500">类型</th>
                            <th style="padding:7px 8px;text-align:left;font-weight:500">裁决</th>
                            <th style="padding:7px 8px;text-align:left;font-weight:500">将执行</th>
                            <th style="padding:7px 8px;text-align:left;font-weight:500">意见 / 理由</th>
                            <th style="padding:7px 8px;text-align:left;font-weight:500">操作</th>
                        </tr></thead>
                        <tbody>${rows}</tbody>
                    </table>
                </div>
            </div>
            <div class="mf" style="justify-content:flex-end;gap:8px">
                <button class="btn btn-secondary" onclick="document.getElementById('tc-dispatch-modal').remove()">取消</button>
                <button class="btn btn-primary" onclick="tcConfirmDispatch()">确认下发 ${all} 条</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) e.currentTarget.remove(); });
}

/** 预览里点确认才真正下发 */
async function tcConfirmDispatch() {
    const m = document.getElementById('tc-dispatch-modal');
    if (m) m.remove();
    const legacy = tcDispatchableItems().length + tcPendingCorrections().length;
    const v2 = tcQueuedV2Count();
    let ok = true;
    if (legacy) ok = await tcDispatchBatch();
    if (v2) ok = await tcDispatchV2Batch() && ok;
    if (legacy || v2) await tcReloadAfterBatch();
    return ok;
}

/**
 * 接口失败时的可读原因：detail 优先（通常带执行机的原始原因），
 * 其次 message / error。detail 可能是对象，取里面的 message/error 文本。
 */
function tcApiReason(data) {
    if (!data) return '';
    const det = data.detail;
    if (typeof det === 'string' && det.trim()) return det.trim();
    if (det && typeof det === 'object') {
        for (const k of ['message', 'error', 'detail']) {
            if (typeof det[k] === 'string' && det[k].trim()) return det[k].trim();
        }
    }
    const msg = data.message || data.error;
    return typeof msg === 'string' ? msg.trim() : '';
}

/** 失败提示：摘要 + 具体原因（两者不同才拼接，避免重复） */
function tcApiFailText(data, fallback) {
    const msg = (data && (data.message || data.error)) || fallback;
    const reason = tcApiReason(data);
    return reason && reason !== msg ? `${msg}：${reason}` : (msg || fallback);
}

async function tcDispatchBatch() {
    // 审核条目和纠正条目一起发；只数审核会漏掉纠正，人点了"下发 3 条"却是 1 条
    const n = tcDispatchableItems().length + tcPendingCorrections().length;
    if (!n) { showToast('没有可下发的审核记录或纠正', 'warning'); return true; }

    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}/batches`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const data = await resp.json();
        if (!data.success) {
            showToast(tcApiFailText(data, '下发失败'), 'error');
            return false;
        }
        const d = data.delivery || {};
        if (d.status === 'delivered') {
            showToast(`已下发 ${data.batch.total} 条，执行机开始处理`, 'success');
        } else {
            // 投递失败不回滚：批次留着，人工已完成的审核结论不能丢
            showToast(`批次已建（${data.batch.total} 条），但未能送达执行机：${tcApiReason(d) || '未知原因'}`, 'warning');
        }
        return true;
    } catch (e) {
        showToast('下发异常：' + e.message, 'error');
        return false;
    }
}

/**
 * 新动作流下发：重新诊断 / 提交草稿走 /batches-v2。
 * 这条路径不经过 ops_anomaly_review，旧的 /batches 发不出去。
 */
async function tcDispatchV2Batch() {
    const n = tcQueuedV2Count();
    if (!n) return true;
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}/batches-v2`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const data = await resp.json();
        if (!data.success) {
            showToast(tcApiFailText(data, '动作下发失败'), 'error');
            return false;
        }
        const d = data.delivery || {};
        const merged = Number(data.merged) || 0;
        if (d.status === 'delivered') {
            showToast(merged
                ? `已把 ${merged} 条新动作并入上次失败的批次，共 ${data.batch.total} 个动作已送达`
                : `已下发 ${data.batch.total} 个动作，执行机开始处理`, 'success');
        } else {
            showToast(`动作批次已建（${data.batch.total} 个），但未送达：${tcApiReason(d) || '未知原因'}`, 'warning');
        }
        return true;
    } catch (e) {
        showToast('动作下发异常：' + e.message, 'error');
        return false;
    }
}

/** 重投失败的批次 */
async function tcRedispatchBatch(batchId) {
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/batches/${batchId}/redispatch`, { method: 'POST' });
        const data = await resp.json();
        // 失败时 message 是摘要（批次已建），detail 才是真正原因
        // （执行机会话还在跑），两个都要给
        if (data.success) {
            const merged = Number(data.merged) || 0;
            showToast(merged
                ? `已合并 ${merged} 条新增动作，重新投递（共 ${data.total || 0} 个动作）`
                : '已重新投递', 'success');
        } else {
            showToast(tcApiFailText(data, '重投失败'), 'warning');
        }
        await tcReloadAfterBatch();
    } catch (e) {
        showToast('重投异常：' + e.message, 'error');
    }
}

async function tcReloadAfterBatch() {
    await tcLoadReviews();
    await tcLoadLastBatch();
    renderTcSmartTable();
    tcRefreshReviewBar();
    const bar = document.getElementById('tc-batch-bar');
    if (bar) bar.innerHTML = tcRenderBatchBar();
    // 环境状态可能已变成 ai_processing，页头要跟着变
    if (typeof loadTestclawDetailInfo === 'function') loadTestclawDetailInfo();
}

/** 待审列表左侧点选：只换右边内容，不关窗、不跳页 */
function tcSelectPendingItem(anomalyId) {
    const item = _tcPendingItems.find(a => a.id === anomalyId);
    const pane = document.getElementById('tc-pending-pane');
    if (!item || !pane) return;
    [...document.querySelectorAll('#tc-pending-modal .tc-review-list-item')]
        .forEach(el => el.classList.toggle('active', Number(el.dataset.anomalyId) === Number(anomalyId)));

    const rv = tcReviewOf(item.id);
    const raw = parseRaw(item.raw_data);
    pane.innerHTML = `
        <div style="padding:14px 16px">
            <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:10px">
                <span style="font-size:13px;color:var(--t2)">#${item.id}</span>
                <span style="font-size:12px;color:var(--t2)">${escHtml(getAnomalyType(item) || '-')}</span>
                <span style="font-size:12px;color:var(--t2)">${escHtml(tcAnomalyBrief(item, 120))}</span>
            </div>
            ${rv && rv.status === 'pending' ? tcRenderDispositionBlock(item) : tcRenderDecidedBlock(item, rv)}
        </div>`;
    if (rv && rv.status === 'pending') {
        tcFillReviewSessionBar();
        tcFillReviewActionPanel(item, rv);
    }
}

/** 已裁决（通过/驳回）的显示：结论 + 投递状态 + 重投 */
function tcRenderDecidedBlock(item, rv) {
    if (!rv) return '<div style="font-size:12px;color:var(--t2)">没有审核记录</div>';
    const color = TC_REVIEW_STATUS_COLORS[rv.status] || 'var(--t2)';
    return `<div style="margin-top:12px">
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:8px">
            <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:${color}22;color:${color}">审核：${escHtml(TC_REVIEW_STATUS_LABELS[rv.status] || rv.status)}</span>
            <span style="font-size:11px;color:var(--t2)">趋向：${escHtml(TC_DISPOSITION_LABELS[rv.disposition] || rv.disposition || '-')}</span>
            ${tcDeliveryBadge(rv)}
        </div>
        ${tcRenderProcessBlock(rv)}
        <div style="font-size:12px;color:var(--t2);line-height:1.6;margin-bottom:6px">审核意见：${escHtml(rv.decision_note || '（无）')}</div>
        ${rv.status === 'rejected' && rv.next_action ? `<div style="font-size:12px;color:var(--t2);line-height:1.6;margin-bottom:6px">要求动作：<span style="color:var(--t)">${escHtml(tcDescribeActions(rv.next_action))}</span>${rv.next_action_note ? `（${escHtml(rv.next_action_note)}）` : ''}</div>` : ''}
        <div style="margin-top:10px">
            <button class="btn btn-secondary" style="font-size:12px" onclick="closePendingList();openAnomalyDetailModal(${item.id})">查看完整详情</button>
        </div>
    </div>`;
}

/**
 * 处理进度与产出预览。
 *
 * 这段是"通过/驳回之后完全看不到后续情况"的补丁：
 * 人点了按钮之后，本来只有一句提示就断了。现在能看到 AI 处理到哪一步，
 * 以及产出的经验草案 / issue 草稿 / 重查后的新趋向——不用回会话里翻。
 */
function tcRenderProcessBlock(rv) {
    const ps = rv.processing_state;
    if (!ps || ps === 'not_required') return '';
    const color = TC_PROCESS_COLORS[ps] || 'var(--t2)';
    const label = TC_PROCESS_LABELS[ps] || ps;
    const head = `<div style="display:flex;gap:8px;align-items:center;margin:8px 0 6px">
        <span style="font-size:11px;color:${color};font-weight:600">● ${escHtml(label)}</span>
        ${rv.processed_at ? `<span style="font-size:11px;color:var(--t2)">${escHtml(rv.processed_at)}</span>` : ''}
    </div>`;

    if (ps === 'failed') {
        return head + `<div style="font-size:12px;color:var(--r);background:var(--r)11;padding:8px;border-radius:6px;line-height:1.6">${escHtml(rv.process_error || '处理失败')}</div>`;
    }
    if (ps === 'processing' || ps === 'pending') {
        return head + `<div style="font-size:12px;color:var(--t2);line-height:1.6">${escHtml(tcProcessTip(rv))}</div>`;
    }
    // done：把产出摊开，能预览就预览
    const summary = rv.result_summary || '';
    if (!summary) {
        return head + '<div style="font-size:12px;color:var(--t2)">已处理完成（无摘要）</div>';
    }
    const isMarkdown = /^#|\n#|\n- /.test(summary);
    return head + `<div style="font-size:12px;color:var(--t);background:var(--surface-2);border:1px solid var(--bd);border-radius:6px;padding:10px;line-height:1.7;${isMarkdown ? 'white-space:pre-wrap;' : ''}max-height:280px;overflow:auto">${escHtml(summary)}</div>`;
}

/** 列表里的一句话摘要：描述可能是整段日志（含换行/时间戳），压成一行再截断 */
function tcShortDesc(a) {
    const d = (getAnomalyDesc(a) || '').replace(/\s+/g, ' ').trim();
    return d.length > 100 ? d.substring(0, 100) + '…' : d;
}

function tcPendingRowList(title, items, isUndelivered) {
    const rows = items.map(a => {
        const rv = tcReviewOf(a.id);
        const d = rv.disposition;
        const color = TC_DISPOSITION_COLORS[d] || 'var(--t2)';
        return `<div class="tc-review-list-item" data-anomaly-id="${a.id}" onclick="tcSelectPendingItem(${a.id})">
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:4px">
                <span style="font-size:12px;color:var(--t2)">#${a.id}</span>
                <span style="padding:1px 6px;border-radius:4px;font-size:11px;background:${color}22;color:${color}">${escHtml(TC_DISPOSITION_LABELS[d] || d || '-')}</span>
                ${isUndelivered ? `<span style="font-size:11px;color:var(--r)">未送达：${escHtml(rv.delivery_error || '未知原因')}</span>` : ''}
            </div>
            <div style="font-size:12px;color:var(--t);line-height:1.5;word-break:break-all">${escHtml(tcShortDesc(a))}</div>
        </div>`;
    }).join('');
    return `<div style="font-size:12px;color:var(--t2);font-weight:600;margin-bottom:6px">${escHtml(title)}（${items.length}）</div>${rows}`;
}

function closePendingList() {
    const m = document.getElementById('tc-pending-modal');
    if (m) m.remove();
    _tcPendingItems = [];
}


/**
 * 打开"纠正"表单：给**没做过现场诊断**的结论补做一次诊断。
 *
 * 与驳回的区别只是起点：驳回发生在待审的趋向上，纠正发生在经验匹配直接给了
 * 结论、没进诊断层的异常上。链路完全一致（给指示 → 下发 → 查 → 回执写回），
 * 所以共用动作表单。
 */
/** 右栏按钮用的入口：按异常 id 找回数据再走同一条纠正路径 */
function tcOpenCorrectionById(anomalyId) {
    const item = tcFindAnomaly(anomalyId);
    if (!item) { showToast('未找到该项记录', 'error'); return; }
    return tcOpenCorrection(item);
}

async function tcOpenCorrection(item) {
    if (!item) return;
    if (!tcCanCorrect(item)) {
        showToast('这条不在可纠正范围（待确认的请走审核）', 'warning');
        return;
    }

    // 新状态机：这条已有问题项时，「纠正」就是把它推进到「补充处理」——
    // 直接给选动作面板，不再走旧的 correction 会话。
    // 两套并存的话，人点同一个按钮会被带到两个不同的流程里。
    if (item.item && item.item.id) {
        return tcEnterSupplement(item);
    }

    const cur = tcCorrectionOf(item.id);
    if (cur && cur.status === 'pending') {
        // 待下发 = 已经记下了但还没随批次发出去。此时再提一遍只会多一条重复纠正，
        // 提示要指回同一个出口（下发整批处理），否则人会反复点以为没生效。
        showToast('这条已提过纠正，正在「待下发」里等随批次送出；要改要点可在下发前撤回重提', 'warning');
        return;
    }
    if (cur && cur.status === 'dispatched') {
        showToast('这条已在纠正中，等这一轮有结论', 'warning');
        return;
    }
    // 纠正也要走参数面板，和「重新诊断」是同一个：纠正能做的动作由后端
    // 阶段闸门决定（supplement 阶段 give diagnose + 两种生成草稿），
    // 但人在这里的诉求永远是"结论不对，重查"——选动作那一步是多余的。
    const actress = await tcPickActionParam({
        title: '重新诊断：补一个信息',
        optionalTarget: true,
        hint: '机器判的是什么、你认为哪里不对（例如：只有两条弱经验就判了非 bug）。'
            + '方向和说明都选填，AI 会参考。',
    });
    if (!actress) return;
    try {
        const resp = await fetch(
            `${API_BASE}/api/testclaw/results/${testclawDetailId}/anomalies/${item.id}/corrections`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    reason: actress.note,
                    action: ['diagnose'],
                    action_note: actress.note,
                    target_disposition: actress.target_disposition,
                    target_verdict: actress.target_verdict,
                }),
            });
        const data = await resp.json();
        if (!resp.ok || !data.success) throw new Error(data.message || `HTTP ${resp.status}`);
        // 纠正不再当场下达：跟审核一样攒进「下发整批处理」，一次投出去。
        // 提示要说清"已经记下了、去哪下发"，否则人以为点了没反应。
        showToast('已记录，已加入待下发；点「下发整批处理」时与审核条目一起送出', 'success');
        const curId = item.id;
        await tcLoadCorrections();
        await tcLoadReviews();
        renderTcSmartTable();
        tcRefreshReviewBar();
        closeAnomalyDetailModal();
        openAnomalyDetailModal(curId);
    } catch (e) {
        showToast(`提纠正失败: ${e.message}`, 'error');
    }
}

/**
 * 进入「补充处理」：滚到选动作面板并聚焦。
 *
 * 这一步刻意什么也不改——阶段仍由动作推导，`supplement` 只是"没有在跑的
 * 动作时还能选动作"的兜底态。如果这条现在是「待审核」，点纠正不该偷偷
 * 改后端状态（会让 `deriveStage` 与库不一致），只把人的视线带到选动作那。
 *
 * 为什么只滚不弹新框：新模型的入口就在详情里，弹框会变成第二套界面。
 */
async function tcEnterSupplement(item) {
    if (!item || !item.item) { showToast('这条还没有问题项，不能选动作', 'warning'); return; }
    const stage = item.item.stage;

    // 在队 / 已闭环阶段没有可选动作，如实说清等谁
    if (stage === 'queued' || stage === 'ai_processing') {
        showToast('这条已经有一组动作在队，等它出结果再选新的', 'warning');
        return;
    }
    if (stage === 'closed') {
        showToast('这条已闭环，要重新处理请先「重新打开」', 'warning');
        return;
    }

    // 这条路径只做一件事：重新诊断，所以直接开参数面板，
    // 和待审核右栏的「重新诊断」是同一个面板、同一套字段。
    const picked = await tcPickActionParam({
        title: `异常 #${item.id}：结论不对，重新诊断`,
        optionalTarget: true,
        // note 不设必填：待审核那条 diagnose 的 note 也是选填，
        // 同一句话两个入口一个必填一个不必填，人会说"这俩不一样"。
        hint: '你认为哪里不对 / 希望 AI 往哪个方向查'
            + '（例如：只有两条弱经验就判了非 bug，请按新证据重查）。方向和说明都选填。',
    });
    if (!picked) return;

    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/items/${item.item.id}/actions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                actions: ['diagnose'],
                note: picked.note || null,
                target_disposition: picked.target_disposition || null,
                target_verdict: picked.target_verdict || null,
            }),
        });
        const r = await resp.json().catch(() => ({}));
        if (!resp.ok || r.success === false) {
            showToast(r.message || `提交失败（${resp.status}）`, 'error');
            return;
        }
        showToast('动作已选定，等「下发整批」送出', 'success');
        // 只重拉详情不够：弹窗右栏是按 stage 渲染的静态 HTML，
        // loadTestclawDetailInfo 只换内存里的 testclawDetailAnomalies，
        // 不重绘 DOM。人看到的就是"点了重新下发，右边还是那句
        // 需要你给下一步指示"，以为没生效。
        // 和裁决后走同一套：重拉审核行 + 按当前打开的窗口重绘。
        await loadTestclawDetailInfo();
        await tcLoadReviews();
        await tcRefreshReviewWindows(item.id);
    } catch (e) {
        showToast(e.message || '提交失败', 'error');
    }
}

/** 重新拉取详情 + 审核记录并重开弹窗（后端补齐待审记录后刷新用） */
async function tcReloadDetailPage() {
    closeAnomalyDetailModal();
    await loadTestclawDetailInfo();
}

/** 纠正投递失败后重投 */
async function tcRedispatchCorrection(correctionId, anomalyId) {
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/corrections/${correctionId}/dispatch`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const data = await resp.json();
        if (!resp.ok || !data.success) throw new Error(data.message || `HTTP ${resp.status}`);
        showToast('已重新下达', 'success');
        await tcLoadCorrections();
        renderTcSmartTable();
        closeAnomalyDetailModal();
        openAnomalyDetailModal(anomalyId);
    } catch (e) {
        showToast(`重投失败: ${e.message}`, 'error');
    }
}

/** 撤回一条纠正（不必等 AI 了） */
async function tcDismissCorrection(correctionId, anomalyId) {
    if (!confirm('撤回这条纠正？执行机不会再按它处理。')) return;
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/corrections/${correctionId}/dismiss`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const data = await resp.json();
        if (!resp.ok || !data.success) throw new Error(data.message || `HTTP ${resp.status}`);
        showToast('已撤回', 'success');
        await tcLoadCorrections();
        renderTcSmartTable();
        closeAnomalyDetailModal();
        openAnomalyDetailModal(anomalyId);
    } catch (e) {
        showToast(`撤回失败: ${e.message}`, 'error');
    }
}

/**
 * 把一条「已下达但没有批次号」的纠正拉回待下发，让它随下一批重发。
 *
 * 这类记录来自早先的"点了就单条投"：消息里没有批次号，执行机回执时
 * 无批次可指，只能自己猜地址（实测拼出 /api/testclaw/actions/result，404）。
 * 提示词修好后只对之后发出的批次有效，已经躺在会话里的那几条不会自己变好。
 */
async function tcRequeueCorrection(correctionId, anomalyId) {
    if (!confirm('拉回这条纠正？它会变成「待下发」，下次点「下发整批处理」时随批重发'
        + '（带上正确的回执地址）。原来那条消息里执行机已经在做的事情，平台收不到回执。')) return;
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/corrections/${correctionId}/requeue`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
        });
        const data = await resp.json();
        if (!resp.ok || !data.success) throw new Error(data.message || `HTTP ${resp.status}`);
        showToast('已拉回待下发，下次下发时随批重发', 'success');
        await tcLoadCorrections();
        renderTcSmartTable();
        closeAnomalyDetailModal();
        openAnomalyDetailModal(anomalyId);
    } catch (e) {
        showToast(`拉回失败: ${e.message}`, 'error');
    }
}

/**
 * 跳到 AI 会话页继续追问。
 *
 * 会话由平台统一管理，本页只负责把「哪条问题、用哪个会话、基础提示词是什么」交过去：
 *   - 有原会话 → tcThread，切到该会话（不新建，保住原始上下文）；
 *   - 没有原会话 → 说明只能按报告数据回答，由会话页新建。
 * 提示词先填进输入框但不自动发送——发不发由人说。
 */
function tcContinueReviewInChat(anomalyId) {
    const rv = tcReviewOf(anomalyId);
    if (!rv) { showToast('未找到审核记录', 'error'); return; }
    const threadId = (testclawDetailSession && testclawDetailSession.reused)
        ? testclawDetailSession.threadId : null;
    // 新标签页：审核详情留着不要被顶掉，人能对照着追问。
    // 待填提示词走 URL 而不是 window._aichatPending——新标签是独立文档，
    // 内存里那个对象过不去，只能序列化进 hash。
    const params = new URLSearchParams({ tab: 'runtime' });
    if (threadId) params.set('thread', threadId);
    if (rv.prompt_used) params.set('prompt', rv.prompt_used);
    params.set('anomaly', String(anomalyId));
    window.open(`${location.origin}${location.pathname}#ai-assistant?${params.toString()}`,
        '_blank', 'noopener');
    showToast(threadId ? '已在新标签页打开对应会话' : '本次审核没有原会话，新标签页会提示新建', 'info');
}

// 之前用展开行（行下方插入 tr.tc-detail-expand-row）展示原始字段，
// 内容多时把整张表格行距撑得很长，分页/排序不直观。改成弹窗形式：
// 点「详情」按钮弹出一个大弹窗（.mb 大弹窗模式，max-width 1200px），
// 顶部摘要 + 完整 renderRawDataFields 内容，.mb2 区内部滚动。

// 与 ops-report classify_anomaly 的 label_map 逐字一致（emoji 也要一致，
// 否则同一条异常在两个页面长得不一样）
const _tcVerdictLabels = {
    'known_non_bug': '✅ 已知非BUG', 'suspected_bug': '🔴 疑似BUG',
    'known_bug': '🐛 已知BUG', 'pending': '⚠️ 待确认',
    'manual_processing': '🟠 待人工处理'
};
const _tcVerdictColors = {
    suspected_bug: 'var(--r)', pending: 'var(--y)',
    known_bug: 'var(--b)', known_non_bug: 'var(--g)',
    manual_processing: 'var(--pl)'
};

function _tcDetailModalEscHandler(e) {
    if (e.key !== 'Escape') return;
    // 正在编辑草稿时，Esc 的意思是"算了不改"，不是"关掉整个弹窗"。
    // 这个监听挂在 document 上，卡片内 textarea 的 preventDefault 拦不住它，
    // 所以必须在这里让路——否则改了一半按 Esc，整个弹窗连同输入一起没了。
    if (document.querySelector('#tc-anomaly-detail-modal .tc-na-draft-editbox:not([hidden])')) return;
    closeAnomalyDetailModal();
}

// 曾经的「闭环状态条」已删除：它和阶段条答的是同一个问题（这条走到哪了），
// 两条并排时人得先分辨哪个才算数。一个状态只有一个来源——右上「状态」列、
// 弹窗阶段条、右侧面板，全部由 item.stage 驱动。

/**
 * 动作状态 → 人话。与后端 `item_action.STATE` 一一对应。
 *
 * 为什么页面自己写一份：后端的 STATE 是机器词汇（`issue_draft_ready`），
 * 直接显示给人看等于把内部枚举漏出去。这里只做翻译，不改语义——
 * 阶段本身仍然完全由后端 `stage` 决定，页面不参与推导。
 */
const TC_ACTION_STATE_LABELS = {
    queued: '待下发',
    running: '执行中',
    diagnosed: '已诊断',
    issue_draft_ready: 'issue 草稿就绪',
    exp_draft_ready: '经验草稿就绪',
    disposition_changed: '已改定性',
    issue_valid: 'issue 已提交',
    issue_invalid: 'issue 无效',
    exp_submitted: '经验已提交',
    ignored: '已忽略',
    failed: '执行失败',
    diverged: '结论不符',
    cancelled: '已撤销',
};

// 动作状态配色：只有"要人管"的两种标红/黄，其余保持中性，避免整片红绿噪音
const TC_ACTION_STATE_COLORS = {
    failed: 'var(--r)',
    diverged: 'var(--y)',
    issue_valid: 'var(--g)',
    exp_submitted: 'var(--g)',
    diagnosed: 'var(--c)',
    issue_draft_ready: 'var(--c)',
    exp_draft_ready: 'var(--c)',
    disposition_changed: 'var(--c)',
};

// 动作中文名统一走 tcActionLabel()（后端目录优先），这里不再单独维护一份。

/**
 * 状态 = 两个维度组合（用户定的表达方式）：
 *   维度一 process_state  待处理 / 无需处理   —— 要不要人管
 *   维度二 diagnose_state 未诊断 / 诊断有结论 / 诊断无结论 —— 诊断到什么程度
 *
 * 页面上显示「待处理 · 诊断有结论」这种组合，而不是一个拼好的枚举。
 * 组合数 = 2 × 3，拼成枚举要维护 6 个常量且每加一维就翻倍。
 *
 * 执行阶段的（待下发 / AI 处理中 / 待提交产物 / 需重新指示 / 已闭环）
 * 是两个维度之外的第三种信息——那已经不是"要不要人管"的问题，是动作流水。
 * 所以 stage 仍然参与：它在执行态时覆盖组合显示。
 */
// 注意：TC_PROCESS_LABELS 已存在（审核裁决后的执行机处理状态），语义不同，
// 这里用 TC_PHASE_* 前缀，避免覆盖。
const TC_PHASE_LABELS = { pending: '待处理', none_needed: '无需处理' };
const TC_DIAG_LABELS = { none: '未诊断', settled: '诊断有结论', undetermined: '诊断无结论' };

/** 阶段的中文名。**页面上唯一一处把 stage 枚举翻成人话的地方。** */
const TC_STAGE_LABELS = {
    supplement: '可补充处理',
    queued: '待下发',
    ai_processing: 'AI 处理中',
    reject_fixing: '需重新指示',
    closed: '已闭环',
};

/**
 * 执行中/已结束的阶段：这些直接显示阶段名，不再叠两个维度。
 *
 * `approve_pending` 故意不在这里：它是"诊断刚出了草稿"，不是另一个流程，
 * 页面必须显示成「待处理 · 诊断有结论」，和重新诊断前一样走审核裁决。
 * 单独叫「待提交产物」会让人以为有第三条流程，实际动作集与
 * review_pending_diagnosed 完全一致。
 */
const TC_STAGE_OVERRIDES = new Set([
    'queued', 'ai_processing', 'reject_fixing', 'closed',
]);

/**
 * 列表筛选用的标签表：筛选器的 key 是单元格里显示的**文字**。
 *
 * 执行态各一条，加上两个维度的全部组合（2 × 3）。
 * supplement 和"待处理 · 未诊断"文字不同但同属尚未决定，放在一张表里
 * 只会让人多一层猜测，所以筛选项按用户看到的东西生成。
 */
const TC_STATUS_LABELS = (() => {
    const out = {};
    // 键必须是单元格里显示的中文：筛选器拿 getRowValue 的返回值去比，
    // 用 stage 枚举当键会出现"选了但一行都过滤不出来"
    for (const s of TC_STAGE_OVERRIDES) out[TC_STAGE_LABELS[s]] = TC_STAGE_LABELS[s];
    out[TC_STAGE_LABELS.supplement] = TC_STAGE_LABELS.supplement;
    out['待人工处理'] = '待人工处理';
    for (const p of ['pending', 'none_needed']) {
        for (const d of ['none', 'settled', 'undetermined']) {
            const text = `${TC_PHASE_LABELS[p]} · ${TC_DIAG_LABELS[d]}`;
            out[text] = text;
        }
    }
    return out;
})();

/**
 * 一条异常该显示什么状态文字。
 *
 * 两个 review_pending_* 阶段现在只是"还没人做决定"的内部表示，
 * 对外一律换成「待处理/无需处理 · 诊断程度」的组合。
 */
function tcStatusText(item) {
    const it = item && item.item;
    if (!it || !it.stage) return null;
    if (TC_STAGE_OVERRIDES.has(it.stage)) return TC_STAGE_LABELS[it.stage] || it.stage;
    // 待人工处理落在 no_review，但不是"无需处理"——它本身就是个待办，
    // 写成「无需处理」再挂「未处理」标签会自相矛盾。
    if (item.verdict === 'manual_processing' && it.stage === 'no_review') return '待人工处理';
    const proc = TC_PHASE_LABELS[it.process_state] || TC_PHASE_LABELS.pending;
    const diag = TC_DIAG_LABELS[it.diagnose_state] || TC_DIAG_LABELS.none;
    return `${proc} · ${diag}`;
}
/** 阶段 → 颜色。等人决定橙，排队黄，执行中蓝，出错红，闭环绿。 */
const TC_STAGE_COLORS = {
    reject_fixing: '#e05252',
    queued: 'var(--p)',
    ai_processing: '#2f7fd6',
    approve_pending: '#e08a2e', // 与 review_pending_diagnosed 同色：它就是"诊断有结论"
    supplement: '#e08a2e',
    review_pending_undiagnosed: '#e08a2e',
    review_pending_diagnosed: '#e08a2e',
    closed: '#2f9e5f',
};

/** 一条异常的 stage；后端没给 item 时返回 null（不猜） */
function tcStageOf(row) {
    return (row && row.item && row.item.stage) || null;
}

/** 这句话在告诉人"现在该谁动手"。悬停用。 */
const TC_STAGE_OWNER = {
    review_pending_undiagnosed: '还没排查。可以按现有判定直接裁决，也可以先让 AI 诊断。',
    review_pending_diagnosed: 'AI 有结论了，等你看完点通过或驳回。',
    supplement: '你可以给这条选动作（看病、出草稿、直接关闭）。',
    queued: '你已经选好动作，等「下发整批」送到执行机。',
    ai_processing: '已经下发给执行机，等回执。此时不用你操作。',
    reject_fixing: '执行机没做成，需要你给下一步指示。',
    closed: '这条已经结束。',
};

/** 两个维度各自的悬停说明，组合显示时拼起来用 */
const TC_PROCESS_OWNER = {
    pending: '机器判不了，需要人处理',
    none_needed: '已知问题或已知非问题，不需要人裁决；不同意可以主动纠正',
};
const TC_DIAG_OWNER = {
    none: '还没有 AI 诊断结论',
    settled: 'AI 已给出确定趋向',
    undetermined: 'AI 诊断过但定不了性，需要补充信息',
};

/** 列表「状态」单元格：中文 + 分组色 + 悬停说明 */
function tcFollowupTag(row) {
    const it = row.item;
    if (!it) return '';
    const stage = it.stage || '';
    // 只在原始状态看不出"要人继续"时才加标签：
    // 「待处理 · 未诊断」已经说明没处理过，「可补充处理 / 需重新指示 / 待下发」
    // 也已经说明下一步，不再重复挂标签。
    // 分界线是**有没有下发过**：没下发过的第一次待办标「未处理」，
    // 下发过又回到人工环节才标「待跟进」。
    const dispatched = !!row.dispatched;
    if (row.verdict === 'manual_processing' && stage === 'no_review') {
        return dispatched ? '待跟进' : '未处理';
    }
    if (stage === 'review_pending_diagnosed' || stage === 'approve_pending') {
        const rv = tcReviewOf(row.id);
        if (stage === 'review_pending_diagnosed' && rv
                && (rv.status === 'approved' || rv.status === 'rejected') && !rv.batch_id) {
            return '待下发';
        }
        return dispatched ? '待跟进' : '未处理';
    }
    return '';
}

function tcRenderStatusCell(row) {
    const s = tcStageOf(row);
    if (!s) return '<span style="color:var(--t2)">-</span>';
    const it = row.item;
    const manual = row.verdict === 'manual_processing' && s === 'no_review';
    const color = manual ? '#e08a2e'
        : (it.process_state === 'none_needed' && !TC_STAGE_OVERRIDES.has(s))
            ? '#5b8def' : (TC_STAGE_COLORS[s] || 'var(--t2)');
    const label = manual ? '待人工处理' : (tcStatusText(row) || s);
    const owner = manual
        ? 'AI 判定需要人工处理；处理完点「已处理」闭环，不同意就重新诊断'
        : TC_STAGE_OVERRIDES.has(s)
            ? (TC_STAGE_OWNER[s] || '')
            : [TC_PROCESS_OWNER[it.process_state], TC_DIAG_OWNER[it.diagnose_state]]
                .filter(Boolean).join('；');
    const tag = tcFollowupTag(row);
    const tagColor = tag === '待跟进' ? 'var(--y)'
        : tag === '待下发' ? 'var(--p)'
            : tag === '未处理' ? '#b07a4a' : 'var(--t2)';
    const tagHtml = tag
        ? `<span title="AI 已处理/未处理的人工跟进口径" style="display:block;width:max-content;margin-top:2px;padding:1px 5px;border-radius:3px;font-size:10px;background:${tagColor}18;color:${tagColor};white-space:nowrap">${tag}</span>`
        : '';
    return `<span title="${escHtml(owner)}" style="padding:2px 8px;border-radius:4px;font-size:11px;background:${color}22;color:${color};white-space:nowrap;cursor:help">${escHtml(label)}</span>${tagHtml}`;
}

/**
 * 阶段 → 可选动作的唯一来源是后端 `item_action.allowedActions`，
 * 经 GET /api/testclaw/actions 的 `stageActions` 下发，用 tcStageActions(stage) 取。
 * 前端不再存副本：存一份必然漂移（之前存的那份把 close_ignore 也挂到了"未诊断"上，
 * 而规格里未诊断/补充处理只能选 生成草稿/经验草稿/重新诊断）。
 */

/**
 * 左栏只留一个东西：这组动作还在队里时，告诉人它到哪了、能不能撤。
 *
 * 为什么保留这一块：从人选完动作到整批下发之间，页面上没有别的地方
 * 能显示"这组还在等下发"。右栏是决定面板（审核/裁决），不是流水；
 * 缺了它，人选完动作关掉弹窗再打开就以为丢了。
 *
 * 选动作本身不在这里——动作只能从右栏进（通过/驳回时选），
 * 左栏出现第二个"给这条选动作"入口，人可以从那里绕过裁决直接下发，
 * 这正是要杜绝的。
 */
function tcRenderInFlightPanel(item) {
    const it = item && item.item;
    if (!it || !it.stage) return '';
    const live = (it.actions || []).filter(x => x.state !== 'cancelled');
    const inFlight = live.find(x => x.state === 'queued' || x.state === 'running');
    if (!inFlight) return '';
    const canUndo = inFlight.state === 'queued';
    return `<div class="tc-action-picker" style="margin-bottom:12px;padding:8px 12px;border-radius:8px;
        background:var(--surface-2)">
        <div style="font-size:12px;color:var(--t2);line-height:1.7">
            这组动作${canUndo ? '已选好、还没下发。等整批下发后才会送到执行机。' : '已下发，等执行机回执。'}
            一组没走完之前不能再选新的（两组并行时回执会互相覆盖）。
            ${canUndo ? '要换做法，在右侧「撤回，重新选」或下发预览里撤回。' : ''}
        </div>
    </div>`;
}

/**
 * 撤回一条上**还没下发**的动作。
 *
 * 不带 groupId 时按 item 撤回全部待执行动作（服务端 `POST /items/:id/actions/rescind`
 * 就是这个语义）；带 groupId 只撤那一组（`DELETE /items/:id/actions/:groupId`）。
 * 两个入口都走同一套服务端校验：running / 批已投递 一律 409，不做静默撤回。
 *
 * 撤回成功后要把当前这一轮界面都刷一遍：详情弹窗、审核表、批次栏。
 * 只刷详情的话，列表里那条仍显示"待下发"，人会以为撤回没生效。
 */
async function tcUndoActions(itemId, groupId) {
    const what = groupId ? '撤销这一组动作' : '撤回这条上还没下发的动作';
    if (!confirm(`${what}？撤回后回到选动作之前，动作记录会保留（标记为已撤回，不删除）。`)) return;
    try {
        const url = groupId
            ? `${API_BASE}/api/testclaw/items/${itemId}/actions/${encodeURIComponent(groupId)}`
            : `${API_BASE}/api/testclaw/items/${itemId}/actions/rescind`;
        const resp = await fetch(url, {
            method: groupId ? 'DELETE' : 'POST',
            headers: groupId ? undefined : { 'Content-Type': 'application/json' },
            body: groupId ? undefined : JSON.stringify({ reason: '人工撤回' }),
        });
        const r = await resp.json().catch(() => ({}));
        if (!resp.ok || r.success === false) {
            showToast(r.message || '撤回失败', 'error');
            // 撤回弹窗里那条也应该关掉：留着会让人以为还能再点一次
            const dm = document.getElementById('tc-dispatch-modal');
            if (dm) dm.remove();
            return;
        }
        showToast('已撤回，回到选动作之前', 'success');
        // 下发预览里点的：预览内容已经过期，直接收起，让人回到列表看清状态
        const dm = document.getElementById('tc-dispatch-modal');
        if (dm) dm.remove();

        // 撤回可能是从异常详情弹窗里点的。弹窗内容是打开时一次性写进 DOM 的，
        // 不在 loadTestclawDetailInfo 的重绘范围里——只刷新数据的话，
        // 弹窗还停在"已选好、撤回重选"，看起来像没生效。所以记下当前开着的是
        // 哪一条，刷完数据按新状态重画一次。
        const openModal = document.getElementById('tc-anomaly-detail-modal');
        const reopenId = openModal ? Number(openModal.dataset.anomalyId || 0) : 0;

        await loadTestclawDetailInfo();
        await tcReloadAfterBatch();

        if (reopenId) {
            await tcEnsureAllAnomalies();
            const still = tcFindAnomaly(reopenId);
            // 数据已经变了（多半从 queued 退回待审核）：重画才能看到撤回后的样子。
            // 找不到这条就让它关着——不该把弹窗留在半截状态。
            if (still) openAnomalyDetailModal(reopenId);
            else closeAnomalyDetailModal();
        }
    } catch (e) {
        showToast(e.message || '撤回失败', 'error');
    }
}

/**
 * 人上次驳回时要求的动作链（chip 形式）。
 *
 * 为什么单独显示：详情里现在已经看不到"我要求它做什么"——
 * 裁决之后只剩一句"已驳回"和一段 result_summary，
 * 执行机回来时无从对照，人也没法核。
 */
function tcRenderRequestedActions(item) {
    const raw = item && item.review_next_action;
    if (!raw) return '';
    const desc = tcDescribeActions(raw);
    if (!desc) return '';
    return `<div class="tc-req-actions" style="margin-bottom:12px;padding:8px 12px;border-radius:8px;
        background:var(--surface-2);font-size:12px;color:var(--t2);line-height:1.6">
        <b style="color:var(--t);font-size:12px">上次要求的动作</b>
        <div style="color:var(--t);white-space:pre-wrap;margin-top:4px">${escHtml(desc)}</div>
    </div>`;
}

/**
 * 执行机交回的产物：issue / 经验草稿。
 *
 * 为什么要有按钮：此前回执的 `kind=issue` 只把 markdown 塞进
 * result_summary，页面当纯文本渲染，草稿停在那儿就结束了——没有出口。
 * 这里给每条产物一个确定动作：提交到 GitLab / 丢弃。
 *
 * 提交不可逆（issue 进 GitLab、经验进仓库），所以：
 *   - 只在 `proposed` 状态显示按钮，已提交的只显示链接；
 *   - 点之前二次确认；
 *   - 失败就如实显示错误，不改状态、不假装成功。
 */
const TC_ARTIFACT_KIND_LABELS = { issue: 'issue 草稿', experience: '经验草稿' };


/**
 * 人直接改草稿：展开标题 + 正文两个输入框，保存后**直接提交**。
 *
 * 用户原话："改完再提交是交给 AI 改的，人不一定会动草稿；人改草稿的情况下
 * 改完就让直接提交了。" 所以这里不走复核，人改的就是最终稿。
 */
/**
 * 「直接改」：把草稿卡的正文区原地切成编辑表单。
 *
 * 为什么不弹窗、不用 prompt()：草稿正文是 Markdown，常常十几行。
 * 弹框要么塞不进（prompt 单行）、要么把人从上下文里拽走（看不清原来的
 * 标题、标签、适用场景）。原地展开能一边看着卡片头部的元信息一边改，
 * 保存后卡片就地更新成新内容，不需要确认"到底存上没有"。
 */
/** 仓库白名单只在服务端 gitlab.yaml 里，前端下拉直接读同一个接口（页面生命周期内缓存一次） */
let _tcGitlabIssueReposPromise = null;
function tcLoadGitlabIssueRepos() {
    if (!_tcGitlabIssueReposPromise) {
        _tcGitlabIssueReposPromise = fetch('/api/ops/gitlab/config')
            .then(r => r.json())
            .then(d => {
                const g = d.default_gitlab || {};
                return {
                    repos: Array.isArray(d.issue_repos) ? d.issue_repos : [],
                    defaultProject: g.project || '',
                    defaultLabels: Array.isArray(g.labels) ? g.labels : [],
                };
            })
            .catch(() => ({ repos: [], defaultProject: '', defaultLabels: [] }));
    }
    return _tcGitlabIssueReposPromise;
}

/** payload.repo 可能是 `{project}` 对象，也可能已经是字符串 */
function tcDraftRepoName(p) {
    const r = p && p.repo;
    if (!r) return '';
    return typeof r === 'string' ? r : (r.project || r.name || '');
}

async function tcBeginEditArtifact(artifactId, anomalyId) {
    const item = tcFindAnomaly(anomalyId);
    const art = ((item && item.artifacts) || []).find(x => x.id === artifactId);
    const card = document.getElementById(`tc-draft-${artifactId}`);
    if (!art || !card) { showToast('没找到这条草稿', 'error'); return; }

    const p = art.payload || {};
    const bodyBox = card.querySelector('.tc-na-draft-body');
    const editBox = card.querySelector('.tc-na-draft-editbox');
    const foot = card.querySelector('.tc-na-draft-foot');
    if (!bodyBox || !editBox || !foot || !editBox.hidden) return;   // 已在编辑态

    const isIssue = art.kind === 'issue';
    // issue 的标签/仓库是提交前的最终决定，手动编辑必须能改——AI 给的常常
    // 是通用标签、仓库也可能选错。仓库用下拉而不是自由文本：submitIssue
    // 只认 gitlab.yaml 的 issue_repos 白名单，手打一个不在表里的地址只会到
    // 提交时才失败。
    const labels = Array.isArray(p.labels) ? p.labels : [];
    const curRepo = tcDraftRepoName(p);
    let repoField = '';
    let assigneeField = '';
    let defaultAssignee = '';
    // 指派人下拉绑定在 if 块外，默认仓库/默认指派人得先提到外层作用域
    let defaultRepo = '';
    let defaultRepoAssignee = '';
    let labelsPlaceholder = '用逗号分隔';
    if (isIssue) {
        const cfg = await tcLoadGitlabIssueRepos();
        if (cfg.defaultLabels.length) {
            labelsPlaceholder = `用逗号分隔，例如：${cfg.defaultLabels.join(', ')}`;
        }
        const norm = s => String(s || '').trim().replace(/\/+$/, '').toLowerCase();
        // 草稿里的 repo 常是 group/name（52253/dfx-issues），配置里是完整 URL
        const shortOf = s => {
            const parts = norm(s).split('/').filter(Boolean);
            return parts.length >= 2 ? parts.slice(-2).join('/') : norm(s);
        };
        // 草稿没写 repo 时提交用的是默认仓库，所以「默认指派人」和成员搜索
        // 都按默认仓库来。否则空 repo 会被当成"没有仓库"：默认指派人不显示、
        // 搜索直接返回，人看到的就是"指派人根本没法改/搜不出来"。
        const repoLike = curRepo || cfg.defaultProject || '';
        const hit = cfg.repos.find(r => norm(r.project) === norm(repoLike)
            || norm(r.name) === norm(repoLike)
            || shortOf(r.project) === shortOf(repoLike));
        const defHit = cfg.repos.find(r => norm(r.project) === norm(cfg.defaultProject)
            || norm(r.name) === norm(cfg.defaultProject)
            || shortOf(r.project) === shortOf(cfg.defaultProject));
        defaultRepo = cfg.defaultProject || '';
        defaultRepoAssignee = defHit ? (defHit.default_assignee || '') : '';
        const opts = [`<option value="" data-assignee="${escHtml(defaultRepoAssignee)}">默认仓库${cfg.defaultProject ? '（' + escHtml(cfg.defaultProject) + '）' : ''}</option>`];
        // 现有值不在白名单里也要显示出来，不能默默变成"默认仓库"
        if (curRepo && !hit) {
            opts.push(`<option value="${escHtml(curRepo)}" selected>${escHtml(curRepo)}（不在白名单，提交会被拒）</option>`);
        }
        for (const r of cfg.repos) {
            const sel = hit && hit === r ? ' selected' : '';
            opts.push(`<option value="${escHtml(r.project)}" title="${escHtml(r.project)}" data-assignee="${escHtml(r.default_assignee || '')}"${sel}>${escHtml(r.name || r.project)}</option>`);
        }
        repoField = `
            <label class="tc-draft-edit-l">仓库</label>
            <select class="tc-draft-edit-in tc-draft-edit-repo">${opts.join('')}</select>`;
        // 指派人：留空就用仓库默认（52253 仓库默认肖延峰27952）。
        // 输入框带下拉，用当前用户自己的 GitLab 凭据按姓名/工号搜成员。
        defaultAssignee = hit ? (hit.default_assignee || '') : '';
        assigneeField = `
            <label class="tc-draft-edit-l">指派人</label>
            <div class="tc-assignee-combo">
                <input type="text" class="tc-draft-edit-in tc-draft-edit-assignee"
                    value="${escHtml(p.assignee_override || '')}"
                    placeholder="${escHtml(defaultAssignee
                        ? `搜索姓名或工号；留空用仓库默认：${defaultAssignee}`
                        : '搜索姓名或工号；留空不指派')}"
                    autocomplete="off">
                <div class="tc-assignee-menu" hidden></div>
            </div>`
            + `<div class="tc-draft-edit-hint">${escHtml(defaultAssignee
                ? `默认指派人：${defaultAssignee}（留空时使用）`
                : '这个仓库没有默认指派人（留空则不指派）')}</div>`;
    }
    const labelsField = isIssue ? `
            <label class="tc-draft-edit-l">标签（逗号分隔）</label>
            <input type="text" class="tc-draft-edit-in tc-draft-edit-labels"
                value="${escHtml(labels.join(', '))}"
                placeholder="${escHtml(labelsPlaceholder)}">` : '';

    editBox.innerHTML = `
        <div class="tc-draft-edit">
            <label class="tc-draft-edit-l">标题</label>
            <input type="text" class="tc-draft-edit-in tc-draft-edit-title"
                value="${escHtml(p.title || '')}" maxlength="200"
                placeholder="${isIssue ? 'issue 标题' : '经验标题'}">
            ${labelsField}
            ${repoField}
            ${assigneeField}
            <label class="tc-draft-edit-l">正文（Markdown）</label>
            <textarea class="tc-draft-edit-in tc-draft-edit-body"
                spellcheck="false" placeholder="支持 Markdown：## 小标题、- 列表、\`代码\`">${escHtml(p.body_md || '')}</textarea>
            <div class="tc-draft-edit-bar">
                <span class="tc-draft-edit-note">保存只更新草稿内容，不会自动提交；提不提交仍在下面按钮决定。</span>
                <span class="tc-draft-edit-btns">
                    <button type="button" class="btn btn-secondary tc-draft-edit-cancel"
                        onclick="tcCancelEditArtifact(${artifactId})">取消</button>
                    <button type="button" class="btn btn-primary tc-draft-edit-save"
                        onclick="tcSaveArtifactEdit(${artifactId},${anomalyId},this)">保存</button>
                </span>
            </div>
        </div>`;

    bodyBox.hidden = true;
    editBox.hidden = false;
    // 底部那句"✎ 直接改 / 标签 / 仓库"在编辑时没有意义，收起来省视觉噪音
    foot.hidden = true;

    const ta = editBox.querySelector('.tc-draft-edit-body');
    // 正文长、光标放开头反而要人滚到底才能看到自己要改的地方；
    // 直接定位末尾，人接着往下写最顺手。
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.style.height = 'auto';
    ta.style.height = Math.max(140, ta.scrollHeight) + 'px';

    // Esc 退出编辑态：表单里按 Esc 一般就是"算了不改"。
    // 必须 stopPropagation：document 上那个关弹窗的监听会在同一轮里再跑一次，
    // 那时 editbox 已经 hidden，它就查不到了，于是连整个弹窗一起关掉。
    ta.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            e.preventDefault(); e.stopPropagation();
            tcCancelEditArtifact(artifactId);
        }
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            tcSaveArtifactEdit(artifactId, anomalyId, editBox.querySelector('.tc-draft-edit-save'));
        }
    });
    const ti = editBox.querySelector('.tc-draft-edit-title');
    ti.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
            e.preventDefault(); e.stopPropagation();
            tcCancelEditArtifact(artifactId);
        }
        if (e.key === 'Enter') {
            e.preventDefault();
            editBox.querySelector('.tc-draft-edit-body').focus();
        }
    });
    tcBindAssigneeCombo(editBox, defaultRepo, defaultRepoAssignee);
}

/**
 * 指派人搜索按哪个仓库查：下拉选了就用它，没选（草稿没写 repo）就用默认仓库。
 * 提交时同样按默认仓库解析，所以搜索范围与实际指派范围一致。
 */
function tcAssigneeRepo(selectedRepo, defaultRepo) {
    return String(selectedRepo || '').trim() || String(defaultRepo || '').trim();
}

/**
 * 指派人下拉：输入框获得焦点/输入时，用当前登录用户的 GitLab 凭据
 * 查目标仓库成员（后端 /api/testclaw/gitlab/users），支持搜索。
 * 选中后把「姓名+工号」填进输入框；留空仍表示用仓库默认。
 */
function tcBindAssigneeCombo(editBox, defaultRepo, defaultRepoAssignee) {
    const input = editBox.querySelector('.tc-draft-edit-assignee');
    const menu = editBox.querySelector('.tc-assignee-menu');
    const repoSel = editBox.querySelector('.tc-draft-edit-repo');
    const hint = editBox.querySelector('.tc-draft-edit-hint');
    if (!input || !menu) return;

    let timer = null;
    let seq = 0;
    const close = () => { menu.hidden = true; menu.innerHTML = ''; };

    // 当前下拉选中的仓库的默认指派人；空值表示"默认仓库"。
    const repoAssignee = () => {
        const v = repoSel ? repoSel.value : '';
        if (!v) return defaultRepoAssignee || '';
        const opt = repoSel.selectedOptions && repoSel.selectedOptions[0];
        return (opt && opt.dataset.assignee) || '';
    };
    const syncHint = () => {
        const a = repoAssignee();
        if (hint) {
            hint.textContent = a
                ? `默认指派人：${a}（留空时使用）`
                : '这个仓库没有默认指派人（留空则不指派）';
        }
        input.placeholder = a
            ? `搜索姓名或工号；留空用仓库默认：${a}`
            : '搜索姓名或工号；留空不指派';
    };
    syncHint();

    const load = async () => {
        const repo = tcAssigneeRepo(repoSel ? repoSel.value : '', defaultRepo);
        if (!repo) {
            menu.innerHTML = '<div class="tc-assignee-empty">没有可用仓库，无法搜索成员；可直接手填姓名工号</div>';
            menu.hidden = false;
            return;
        }
        const q = input.value.trim();
        const defAsg = repoAssignee();
        const my = ++seq;
        menu.innerHTML = '<div class="tc-assignee-empty">搜索中…</div>';
        menu.hidden = false;
        try {
            const url = `/api/testclaw/gitlab/users?repo=${encodeURIComponent(repo)}`
                + `&q=${encodeURIComponent(q)}`;
            const r = await fetch(url);
            const d = await r.json();
            if (my !== seq) return;
            if (!r.ok || !d.success) {
                menu.innerHTML = `<div class="tc-assignee-empty">${escHtml(d.message || '搜索失败')}</div>`;
                return;
            }
            const items = (d.users || []).map(u => `
                <div class="tc-assignee-item" data-name="${escHtml(u.name || u.username)}">
                    <span class="tc-assignee-name">${escHtml(u.name || u.username)}</span>
                    <span class="tc-assignee-user">@${escHtml(u.username)}</span>
                </div>`);
            if (defAsg && !q) {
                items.unshift(`
                    <div class="tc-assignee-item" data-name="">
                        <span class="tc-assignee-name">使用仓库默认</span>
                        <span class="tc-assignee-user">${escHtml(defAsg)}</span>
                    </div>`);
            }
            menu.innerHTML = items.join('') || '<div class="tc-assignee-empty">没有匹配的用户</div>';
            menu.hidden = false;
        } catch (e) {
            if (my === seq) {
                menu.innerHTML = '<div class="tc-assignee-empty">搜索失败，可手动输入</div>';
            }
        }
    };

    // 换仓库后默认指派人和搜索范围都跟着变；菜单开着时立刻重查一次。
    if (repoSel) {
        repoSel.addEventListener('change', () => {
            syncHint();
            if (!menu.hidden) load();
        });
    }
    input.addEventListener('focus', () => { load(); });
    input.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(load, 250);
    });
    input.addEventListener('keydown', e => {
        if (e.key === 'Escape') { close(); e.stopPropagation(); }
    });
    // mousedown 阻止默认，避免 input blur 先把菜单收掉导致点不中
    menu.addEventListener('mousedown', e => e.preventDefault());
    menu.addEventListener('click', e => {
        const item = e.target.closest('.tc-assignee-item');
        if (!item) return;
        input.value = item.dataset.name || '';
        close();
    });
    input.addEventListener('blur', () => setTimeout(close, 160));
}

/** 放弃编辑：表单内容直接丢掉，卡片回到原样（不请求后端） */
function tcCancelEditArtifact(artifactId) {
    const card = document.getElementById(`tc-draft-${artifactId}`);
    if (!card) return;
    const bodyBox = card.querySelector('.tc-na-draft-body');
    const editBox = card.querySelector('.tc-na-draft-editbox');
    const foot = card.querySelector('.tc-na-draft-foot');
    editBox.innerHTML = '';
    editBox.hidden = true;
    if (bodyBox) bodyBox.hidden = false;
    if (foot) foot.hidden = false;
}

/** 保存编辑：只提交标题和正文，其余字段由后端原样保留 */
/**
 * 草稿改完后的刷新：**在哪个窗口改的，就在哪个窗口刷新**。
 *
 * 早先这里固定 `openAnomalyDetailModal(anomalyId)`——在「逐条审核」里改草稿
 * 保存后，会在审核弹窗上面再叠一个异常详情弹窗，人得先关掉它才能继续审下一条。
 * 审核弹窗读 `testclawDetailAnomalies` 缓存，数据不重拉就是旧的，所以必须
 * 刷新，但刷新不等于重开窗口。
 */
async function tcRefreshAfterArtifactChange(anomalyId) {
    // 数据总得重拉：弹窗都读 `testclawDetailAnomalies` 缓存
    await loadTestclawDetailInfo();
    // 重拉只带回当前页；审核/详情弹窗要按全量重算，否则列表会少条目
    if (document.getElementById('tc-pending-modal')
        || document.getElementById('tc-anomaly-detail-modal')) {
        await tcEnsureAllAnomalies();
    }
    await tcRefreshReviewWindows(anomalyId);
}

const _tcDirectSubmitInFlight = new Set();

/**
 * 直接把一条 issue 草稿提交到 GitLab（重试失败的草稿用）。
 *
 * 不经过 AI，直接调 POST /api/testclaw/artifacts/:id/submit：
 * 成功 → 草稿变 published、记录 issue 链接；失败 → 草稿保持 failed，
 * 重新刷新后仍显示在「提交失败草稿」里，可以再点一次重试。
 */
async function tcDirectSubmitIssue(artifactId, anomalyId) {
    const key = String(artifactId);
    if (_tcDirectSubmitInFlight.has(key)) return;
    if (!confirm('直接把这条 issue 草稿提交到 GitLab？会创建真实 issue，提交后不能撤回。')) return;
    _tcDirectSubmitInFlight.add(key);
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/artifacts/${artifactId}/submit`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: '{}',
        });
        const r = await resp.json().catch(() => ({}));
        if (!resp.ok || !r.success) {
            showToast(r.message || `提交失败（${resp.status}）`, 'error');
            // 失败草稿状态/原因可能刚被后端更新，刷新窗口让新的失败原因可见
            await loadTestclawDetailInfo();
            await tcRefreshReviewWindows(anomalyId);
            return;
        }
        const url = r.issue_url || (r.artifact && r.artifact.issue_url);
        showToast(url ? `issue 已提交：${url}` : 'issue 已提交', 'success');
        await loadTestclawDetailInfo();
        await tcLoadReviews();
        await tcRefreshReviewWindows(anomalyId);
    } catch (e) {
        showToast('提交失败: ' + (e && e.message ? e.message : e), 'error');
    } finally {
        _tcDirectSubmitInFlight.delete(key);
    }
}

/**
 * 数据重拉后，按当前开着的窗口就地刷新。
 *
 * 只允许一个窗口存在：详情弹窗和审核弹窗都渲染同一批 id
 * （`tc-review-session-bar`、`tc-review-action-panel-<id>`、`tc-draft-<id>`），
 * 同时在 DOM 里时 `getElementById` 只认先出现的那个，另一个的占位文字
 * 永远填不上——表现为「一直卡在正在加载可选动作… / 正在解析审核会话…」。
 *
 * @param {number} anomalyId 优先保持选中的条目
 */
async function tcRefreshReviewWindows(anomalyId) {
    // 裁决/改草稿后的 loadTestclawDetailInfo 只带回当前页，并把全量缓存置空。
    // 审核弹窗、详情弹窗都按全量重算，不先补齐的话「待审核」会被算成当前页
    // 的子集（常见就是 0），只能关掉重开才恢复。
    const all = await tcEnsureAllAnomalies();
    if (!all) return;   // 全量拉取失败时保持弹窗原样，别误刷成 0
    const reviewModal = document.getElementById('tc-pending-modal');
    if (reviewModal) {
        // 重算两组，条目可能刚被裁决掉（pending → approved，不再待审）
        const { pending, undelivered } = tcPendingLists();
        _tcPendingItems = pending.concat(undelivered);

        const listEl = reviewModal.querySelector('.tc-review-list');
        if (listEl) {
            listEl.innerHTML = tcPendingRowList('待审核', pending, false)
                + (undelivered.length
                    ? tcPendingRowList('已裁决但未送达执行机', undelivered, true) : '');
        }
        const h = reviewModal.querySelector('.mh h2');
        if (h) {
            h.innerHTML = `<span class="icon">🧭</span> 待审核异常（${pending.length}）`
                + (undelivered.length
                    ? `<span style="font-size:13px;color:var(--r);margin-left:8px">未送达 ${undelivered.length}</span>`
                    : '');
        }

        // 原条目还在（比如只是改了草稿）就留在它上面；已被裁决掉就顺延下一条
        const stillThere = _tcPendingItems.find(a => a.id === anomalyId);
        const next = stillThere || _tcPendingItems[0];
        if (next) {
            tcSelectPendingItem(next.id);
        } else {
            const pane = document.getElementById('tc-pending-pane');
            if (pane) pane.innerHTML = '<div class="tc-review-empty">没有待审核的异常了</div>';
        }
        return;
    }

    if (document.getElementById('tc-anomaly-detail-modal') && typeof openAnomalyDetailModal === 'function') {
        openAnomalyDetailModal(anomalyId);
    }
}

/** 同一时间只留一个详情类弹窗，避免重复 id。 */
function tcCloseOtherWindows(keepId) {
    for (const id of ['tc-pending-modal', 'tc-anomaly-detail-modal']) {
        if (id === keepId) continue;
        const el = document.getElementById(id);
        if (el) el.remove();
    }
}

async function tcSaveArtifactEdit(artifactId, anomalyId, btn) {
    const card = document.getElementById(`tc-draft-${artifactId}`);
    if (!card) return;
    const ti = card.querySelector('.tc-draft-edit-title');
    const ta = card.querySelector('.tc-draft-edit-body');
    const title = (ti.value || '').trim();
    const body = ta.value || '';
    if (!title && !body.trim()) { showToast('标题和正文不能都为空', 'warning'); ti.focus(); return; }

    const patch = { title, body_md: body };
    // 只有 issue 的编辑表单有这几个字段；经验草稿不带，后端会按 WRONG_KIND 拒掉
    const labelsIn = card.querySelector('.tc-draft-edit-labels');
    if (labelsIn) {
        patch.labels = labelsIn.value.split(/[,，]/).map(x => x.trim()).filter(Boolean);
    }
    const repoIn = card.querySelector('.tc-draft-edit-repo');
    if (repoIn) patch.repo = repoIn.value;
    // 空串 = 恢复仓库默认指派
    const assigneeIn = card.querySelector('.tc-draft-edit-assignee');
    if (assigneeIn) patch.assignee_override = assigneeIn.value.trim();

    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
        const r = await fetch(`/api/testclaw/artifacts/${artifactId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
        });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || d.success === false) throw new Error(d.message || `保存失败（HTTP ${r.status}）`);
        // 已有一份提交动作在跑时，执行机手上仍是改之前那版正文——
        // 提示词发出去就不会变。必须点明"要重新下发"，否则人以为改完就生效了。
        if (d.inflight_submit) {
            showToast('已保存。但这条已有下发中的提交任务，AI 仍按旧稿提交；需要重新下发才会用新稿', 'warning');
        } else {
            showToast('已保存', 'success');
        }
        await tcRefreshAfterArtifactChange(anomalyId);
    } catch (e) {
        showToast('保存失败：' + e.message, 'error');
        if (btn) { btn.disabled = false; btn.textContent = '保存'; }
    }
}

/** 异常的产物区（详情弹窗用） */


function openAnomalyDetailModal(anomalyId) {
    const item = tcFindAnomaly(anomalyId);
    if (!item) { showToast('未找到该项记录', 'error'); return; }

    closeAnomalyDetailModal(); // 兜底关闭上一个
    tcCloseOtherWindows('tc-anomaly-detail-modal'); // 审核弹窗同理会撞 id

    const raw = parseRaw(item.raw_data);
    const title = tcAnomalyBrief(item, 200) || `#${item.id}` || '详情';
    const src = item.source || '-';
    const isCheck = src === '专项检查';
    const type = getAnomalyType(item) || '-';
    const vLabel = item.verdict_label || _tcVerdictLabels[item.verdict] || item.verdict || '-';
    const vColor = _tcVerdictColors[item.verdict] || 'var(--t2)';

    // 分栏规则：**右侧是不是有明确的"下一步"要给人**。
    //
    // 以前的判据是 `!!disposition || tcCanCorrect(item) || verdict==='pending'`，
    // 而 `tcCanCorrect` 在"没有审核行"时恒为真——几乎每条异常都满足，于是
    // 每条都分栏、每条右栏都在喊「纠正这条」，包括还没审核的、包括正在
    // 执行机手里的。这是用户直接骂的那句"还没审核的纠正你妈啊"。
    //
    // 现在的判据跟右侧面板的实现绑死：`tcRenderDispSide` 对每个 stage 都
    // 给一个说得清的答复（闭环/执行中/待下发/待提交/需指示/裁决），所以
    // 只要有 item 就分栏；右侧永远是"这条现在该干什么"，不再是万能纠正按钮。
    const stage = tcStageOf(item);
    const split = !!stage || !!item.disposition || item.verdict === 'pending';

    // 弹窗顶部带上当前记录的集群IP，避免同一页看多条异常时分不清环境
    const detail = (typeof testclawDetailData !== 'undefined' && testclawDetailData) || {};
    let detailRaw = detail.raw_report;
    if (typeof detailRaw === 'string') {
        try { detailRaw = JSON.parse(detailRaw); } catch (e) { detailRaw = {}; }
    }
    const detailCtx = (detailRaw && detailRaw.env_context) || {};
    const clusterIp = detail.cluster_ip || (detailRaw && detailRaw.cluster_ip)
        || detailCtx.cluster_ip || detail.env_name || '-';

    const modal = document.createElement('div');
    modal.id = 'tc-anomaly-detail-modal';
    modal.className = 'modal show';
    // 记住这是哪一条：撤回/编辑之后要按新数据把同一个弹窗重画一遍，
    // 不记就只能在刷新后把它关掉，人还得自己再点一遍。
    modal.dataset.anomalyId = String(anomalyId);
    modal.innerHTML = `
        <div class="mb" style="${split ? 'max-width:1280px' : ''};display:flex;flex-direction:column">
            <div class="mh">
                <h2><span class="icon">📋</span> AI 运维详情记录</h2>
                <button class="tc-modal-close" onclick="closeAnomalyDetailModal()" title="关闭" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div class="${split ? 'tc-detail-split' : 'mb2'}">
                <div class="${split ? 'tc-detail-split-main' : ''}">
                    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:12px;padding:10px 12px;background:var(--surface-2);border-radius:8px">
                        <span style="font-size:13px;color:var(--t2)">来源:</span><b style="color:var(--t);font-size:13px">${escHtml(src)}</b>
                        <span style="color:var(--bd)">|</span>
                        <span style="font-size:13px;color:var(--t2)">集群IP:</span><b style="color:var(--t);font-size:13px">${escHtml(clusterIp)}</b>
                        <span style="color:var(--bd)">|</span>
                        <span style="font-size:13px;color:var(--t2)">类型:</span><b style="color:var(--t);font-size:13px">${escHtml(type)}</b>
                        <span style="color:var(--bd)">|</span>
                        <span style="font-size:13px;color:var(--t2)">判定:</span>
                        <span style="padding:2px 8px;border-radius:4px;font-size:11px;background:${vColor}22;color:${vColor}">${escHtml(vLabel)}</span>
                    </div>
                    ${tcRenderInFlightPanel(item)}
                    ${isCheck
                        ? tcRenderCheckSummary(item, raw)
                        : `<div style="font-size:14px;color:var(--t);font-weight:600;margin-bottom:12px;line-height:1.5;word-break:break-word">${escHtml(title)}</div>`}
                    ${renderRawDataFields(item, raw)}
                    ${split ? '' : tcRenderDispositionBlock(item)}
                </div>
                ${split ? `<div class="tc-detail-split-side">${tcRenderDispSide(item)}</div>` : ''}
            </div>
            <div class="mf">
                <dfx-button onclick="closeAnomalyDetailModal()" data-kind="default" data-label="关闭"></dfx-button>
            </div>
        </div>
    `;
    document.body.appendChild(modal);
    _tcDetailModal = modal;
    window._tcCurrentAnomalyId = item.id;

    // 待审时填充会话状态条（有原会话复用，没有如实说明无原始上下文）
    const rv = tcReviewOf(item.id);
    if (rv && rv.status === 'pending') {
        tcFillReviewSessionBar();
        // 动作按钮按后端的阶段动作集渲染——前端不自己维护"这个阶段能干什么"
        tcFillReviewActionPanel(item, rv);
    }

    // 弹窗内容全部填完后，给正文里经验库登记过的 8 位 ID 加跳转链接
    // （如「属于经验 99a46443 的已知问题范围」）。
    tcLinkExperienceIds(modal, item);

    // 点击 overlay 空白处关闭；点到经验ID链接则跳经验详情
    modal.addEventListener('click', (e) => {
        const expLink = e.target.closest && e.target.closest('.tc-exp-id');
        if (expLink) {
            e.preventDefault();
            tcOpenExperienceDetail(expLink.dataset.expId);
            return;
        }
        if (e.target === modal) closeAnomalyDetailModal();
    });

    // ESC 关闭
    document.addEventListener('keydown', _tcDetailModalEscHandler);
}

function closeAnomalyDetailModal() {
    const m = document.getElementById('tc-anomaly-detail-modal');
    if (m) m.remove();
    document.removeEventListener('keydown', _tcDetailModalEscHandler);
    _tcDetailModal = null;
}

function escHtml(s) {
    if (!s && s !== 0) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------- 正文里的经验ID跳转 ----------
//
// 报告正文常写「属于经验 99a46443 的已知问题范围」，但 8 位 hex 也可能是
// commit / thread / uuid 的片段。只有**经验库索引里登记过**的 ID 才加链接，
// 再加上本条异常自己匹配到的经验ID，避免把无关 hex 误标成入口。
let tcExperienceIdPromise = null;   // Promise<Set<string>>，按页面生命周期缓存一次
let tcExperienceIdIndex = null;     // 已解析的 Set，供同步判断

function tcLoadExperienceIds() {
    if (!tcExperienceIdPromise) {
        tcExperienceIdPromise = fetch(`${API_BASE}/api/testclaw/experience-library/ids`)
            .then(r => r.json())
            .then(d => {
                const set = new Set(Object.keys((d && d.ids) || {}));
                tcExperienceIdIndex = set;
                return set;
            })
            .catch(() => new Set()); // 拉不到索引就只认本条异常自带的ID，不影响详情
    }
    return tcExperienceIdPromise;
}

/** 本条异常自己带的经验ID（匹配结果里的），永远是可信的。 */
function tcItemExperienceIds(item) {
    const out = new Set();
    const add = v => {
        const s = String(v || '').trim().toLowerCase();
        if (/^[0-9a-f]{8}$/.test(s)) out.add(s);
    };
    add(item && item.experience_id);
    const mr = (item && item.match_result) || {};
    add(mr.experience_id);
    return out;
}

/**
 * 把弹窗里命中白名单的 8 位 ID 包成 .tc-exp-id。
 * 索引没就绪时先用异常自带的ID，索引回来后（同一弹窗仍在）再补全一次。
 */
function tcLinkExperienceIds(modal, item) {
    if (!modal || !modal.querySelectorAll) return;
    const known = tcItemExperienceIds(item);
    if (tcExperienceIdIndex) {
        for (const id of tcExperienceIdIndex) known.add(id);
        tcWrapExperienceIds(modal, known);
        return;
    }
    tcWrapExperienceIds(modal, known);
    tcLoadExperienceIds().then(set => {
        if (!set.size || !document.body.contains(modal)) return;
        for (const id of set) known.add(id);
        tcWrapExperienceIds(modal, known);
    });
}

function tcWrapExperienceIds(root, known) {
    if (!known.size) return;
    const SKIP = new Set(['INPUT', 'TEXTAREA', 'BUTTON', 'SELECT', 'A', 'SCRIPT', 'STYLE', 'PRE', 'CODE', 'MARK']);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            if (!node.nodeValue || !/[0-9a-f]{8}/i.test(node.nodeValue)) {
                return NodeFilter.FILTER_REJECT;
            }
            for (let p = node.parentElement; p && p !== root; p = p.parentElement) {
                if (SKIP.has(p.tagName)) return NodeFilter.FILTER_REJECT;
            }
            return NodeFilter.FILTER_ACCEPT;
        },
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (const node of nodes) tcReplaceExpIdsInNode(node, known);
}

function tcReplaceExpIdsInNode(node, known) {
    const text = node.nodeValue;
    const re = /\b([0-9a-f]{8})\b/gi;
    let m, last = 0, frag = null;
    while ((m = re.exec(text))) {
        const id = m[1].toLowerCase();
        if (!known.has(id)) continue;
        if (!frag) frag = document.createDocumentFragment();
        if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
        const a = document.createElement('a');
        a.className = 'tc-exp-id';
        a.dataset.expId = id;
        a.setAttribute('role', 'link');
        a.setAttribute('tabindex', '0');
        a.title = `打开经验 ${id}`;
        a.textContent = m[1];
        frag.appendChild(a);
        last = m.index + m[0].length;
    }
    if (!frag) return;
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
}

/** 新标签页打开经验库并定位到该ID（前端页面读 expId 后展开对应文件并高亮）。 */
function tcOpenExperienceDetail(id) {
    const expId = String(id || '').trim().toLowerCase();
    if (!/^[0-9a-f]{8}$/.test(expId)) return;
    const base = location.href.split('#')[0];
    window.open(`${base}#experience-library?expId=${encodeURIComponent(expId)}`, '_blank', 'noopener');
}

// 确认
async function confirmTestclawDetail() {
    if (!confirm('确认此运维记录的问题已处理？')) return;
    try {
        const response = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}/confirm`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ confirmed: 1 })
        });
        // 网关/代理超时可能返回非 JSON，先兜住再判断
        const result = await response.json().catch(() => ({}));
        if (!response.ok || !result.success) {
            showToast(result.error || result.message || `确认失败（${response.status}）`, 'error');
            return;
        }
        showToast('确认成功', 'success');
        // 点「确认记录」时详情可能还在加载/已被重置，testclawDetailData 为 null；
        // 成功回调里直接赋值会把已成功的结果报成「确认失败」。
        if (testclawDetailData) testclawDetailData.confirm_status = 'confirmed';
        const btn = document.getElementById('tc-confirm-btn');
        if (btn) btn.style.display = 'none';
        const se = document.getElementById('tc-summary-confirm');
        if (se) { se.textContent = '✓ 已确认'; se.style.color = 'var(--g)'; }
    } catch (e) { showToast('确认失败: ' + e.message, 'error'); }
}

// 表格行内的"提交Issue"按钮 — 跳转到运维列表页的Issue弹窗
// ==================== 重新执行运维 ====================
// 有的巡检结果明显不对（环境当时不通、AI 理解偏了），需要原样再跑一遍。
//
// 提示词不由前端重发：记录里的 init_prompt 在收到报告时已被回填成摘要，
// 不是当初下发的原文。后端会按 cluster_ip 重新取凭据、用与定时任务相同的
// 逻辑渲染，所以这里只传"哪条记录 + 新建还是覆盖"。
function tcRerunInspection() {
    if (!testclawDetailId) { showToast('缺少记录ID', 'error'); return; }
    const d = testclawDetailData || {};
    const envLabel = d.env_name || d.cluster_ip || '该环境';
    const typeLabel = d.test_type || '巡检';

    const modal = document.createElement('div');
    modal.id = 'tc-rerun-modal';
    modal.className = 'modal show';
    modal.innerHTML = `
        <div class="mb" style="max-width:560px">
            <div class="mh">
                <h2><span class="icon">↻</span> 重新执行运维</h2>
                <button class="tc-modal-close" onclick="tcCloseRerunModal()" title="关闭" aria-label="关闭"><svg class="console-line-icon" width="14" height="14" aria-hidden="true" focusable="false"><use href="common/nav-icons.svg#x"></use></svg></button>
            </div>
            <div style="padding:18px 20px">
                <div style="font-size:13px;line-height:1.9;color:var(--t1);margin-bottom:16px">
                    环境：<b>${escHtml(envLabel)}</b><br>
                    类型：<b>${escHtml(typeLabel)}</b>
                </div>
                <div style="font-size:12px;color:var(--t2);margin-bottom:14px;line-height:1.7">
                    提示词会按该环境<b>当前配置</b>重新生成（不是复用上次的原文），
                    凭据由后端从环境配置读取。
                </div>
                <label style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--line);border-radius:6px;cursor:pointer;margin-bottom:8px">
                    <input type="radio" name="tc-rerun-mode" value="new" checked style="margin-top:3px">
                    <span style="font-size:13px;line-height:1.6">
                        <b>新建一条记录</b><span style="color:var(--t2)">（推荐）</span><br>
                        <span style="font-size:12px;color:var(--t2)">保留下本条记录用于对比，新记录会标注来源</span>
                    </span>
                </label>
                <label style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border:1px solid var(--line);border-radius:6px;cursor:pointer">
                    <input type="radio" name="tc-rerun-mode" value="overwrite" style="margin-top:3px">
                    <span style="font-size:13px;line-height:1.6">
                        <b>覆盖原记录</b><br>
                        <span style="font-size:12px;color:var(--r)">会清空现有结果并退回待执行，原报告将不可恢复</span>
                    </span>
                </label>
            </div>
            <div class="mf" style="justify-content:flex-end;gap:10px">
                <dfx-button onclick="tcCloseRerunModal()" data-kind="default" data-label="取消"></dfx-button>
                <button id="tc-rerun-submit" class="btn" onclick="tcSubmitRerun()">开始执行</button>
            </div>
        </div>`;
    document.body.appendChild(modal);
    modal.addEventListener('click', (e) => { if (e.target === modal) tcCloseRerunModal(); });
}

function tcCloseRerunModal() {
    const m = document.getElementById('tc-rerun-modal');
    if (m) m.remove();
}

async function tcSubmitRerun() {
    const picked = document.querySelector('input[name="tc-rerun-mode"]:checked');
    const mode = picked && picked.value === 'overwrite' ? 'overwrite' : 'new';
    const btn = document.getElementById('tc-rerun-submit');
    if (btn) { btn.disabled = true; btn.textContent = '下发中…'; }
    try {
        const resp = await fetch(`${API_BASE}/api/testclaw/results/${testclawDetailId}/rerun`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode })
        });
        const out = await resp.json();
        if (!out.success) {
            showToast(out.message || '重新执行失败', 'error');
            if (btn) { btn.disabled = false; btn.textContent = '开始执行'; }
            return;
        }
        tcCloseRerunModal();
        if (mode === 'overwrite') {
            showToast('已重新下发，本页即将刷新', 'success');
            // 覆盖模式记录还是同一条，稍等一会刷新一次让状态变成"执行中"。
            // 用户可能在这 1.5 秒内返回列表：定时器要能被 destroy 取消，
            // 回调里再确认一次记录仍在，避免请求 /results/null。
            if (tcRerunRefreshTimer) clearTimeout(tcRerunRefreshTimer);
            tcRerunRefreshTimer = setTimeout(() => {
                tcRerunRefreshTimer = null;
                if (!testclawDetailId) return;
                loadTestclawDetailInfo();
            }, 1500);
        } else {
            showToast('已新建巡检记录并下发，可在运维列表查看', 'success');
        }
    } catch (e) {
        showToast('重新执行失败: ' + e.message, 'error');
        if (btn) { btn.disabled = false; btn.textContent = '开始执行'; }
    }
}
